---
title: 本地跑文本 AI MoE 稀疏模型时，CPU 推理占用 Swap 与按需加载权重两种方案对比
date: 2026-12-20
lang: zh-CN
tags: [MoE, 稀疏模型, CPU推理, Swap, mmap, llama.cpp]
summary: 以 llama.cpp 为引擎，对比 CPU 推理 MoE 稀疏模型时「让权重参与 Swap」与「按需加载专家层权重（mmap）」两种策略的机制、速度、稳定性与适用场景
source_issue: https://github.com/diaoyunxi/blog/issues/39
---

## 背景：为什么 MoE 稀疏模型在 CPU 上会"卡内存"

MoE（Mixture of Experts）稀疏架构的核心特征是：**每个 token 只激活少量专家（expert）**，而非全部参数。例如 Qwen3-MoE-30B-A3B 有 30B 总参数但每 token 仅激活 3B。这让它在 GPU 上推理速度快、显存需求可控；但在纯 CPU 场景下却面临一个尴尬问题——

**所有专家的权重都必须驻留在某处（物理内存或磁盘），即使每 token 只用其中 10% 的专家。**

当物理内存不足时，操作系统只能把部分权重换出到 Swap（磁盘）。推理时每个 token 都要访问当前路由到的专家权重，一旦该专家被换出，就需要从磁盘读回（major page fault），单次 page fault 延迟约 0.5–2 ms（NVMe SSD）到 10–50 ms（HDD），导致解码速度骤降甚至不可用。

llama.cpp 默认通过 **mmap（memory-mapped file）** 加载模型权重文件，让操作系统页缓存来管理权重页的换入换出，这正是本文要对比的两种方案之一。

---

## 两种方案的本质区别

| 维度 | 方案 A：权重参与 Swap（默认 mmap） | 方案 B：按需加载权重（mmap，非专家层常驻，专家层用时再读） |
|---|---|---|
| 底层机制 | `open()` + `mmap()` 模型文件为 `MAP_PRIVATE`，页由 OS 按需分配、由页缓存管理；内存不足时页可被换出到 Swap 分区/文件，换出范围覆盖整个模型文件（包括非专家层与专家层） | 模型文件被拆成两类处理：非专家层（attention、FFN 的共享部分、路由层等）一次性读入堆内存常驻；专家层保持 mmap 映射，OS 页缓存在内存紧张时只换出专家层，推理时用时再从磁盘读回 |
| 实现方式 | llama.cpp 默认行为（不加任何 flag，或显式 `-mmap`） | 需按层拆分加载：非专家层 `-no-mmap` 读入堆；专家层单独用 `--layers-offload` / 自定义 loader 或 llama.cpp 的 mmap + `--cache-type` 组合，使只有专家页可被 OS 换出 |
| 内存行为 | 物理内存充足时：全部页缓存在 RAM，访问速度等同堆内存；不足时：非专家层与专家层都可能被换出 | 非专家层常驻堆内存，永不被换出；专家层在内存紧张时被换出到 Swap，访问时再从磁盘读回 |
| Swap 占用 | 会占用 Swap 空间（被换出的非专家层 + 专家层权重页） | 只占用专家层的 Swap 空间；非专家层不占 Swap，省出一块确定性 RAM |
| 首次加载耗时 | 快（mmap 是懒加载，只映射不读盘） | 较慢：非专家层需 `fread` 一次性读入堆；专家层仍走 mmap 懒加载 |
| 运行期速度（内存充足） | 与方案 B 几乎相同 | 与方案 A 几乎相同 |
| 运行期速度（内存不足、触发 Swap） | 非专家层也被换出，路由、attention 都发生 major fault，速度抖动最严重 | 只有专家层 major fault，非专家层路径稳定；整体速度比方案 A 高，但比"全部常驻堆"慢 |
| 稳定性 | 低：任何一页被换出都会拖慢对应层的计算 | 中：非专家层确定驻留，专家层按访问局部性换入换出，抖动范围可控 |

> **方案 B 的核心思想**：MoE 的非专家层参数量远小于专家层。以 30B-A3B 为例，非专家层（embedding、attention、shared FFN、router）大约只有 2–3B 参数（Q4 量化后 1–2 GB），而专家层占了剩余的 17+ GB。方案 B 把这 1–2 GB 钉死在 RAM，让 17 GB 专家层在 Swap 里"按需读取"，相当于把"最不稳定的部分"留给 OS 换页，把"必须稳定的部分"锁死。

---

## 方案 A：权重参与 Swap（默认 mmap）

### 工作机制

1. llama.cpp 启动时 `mmap` 整个模型文件（非专家层 + 专家层）到进程地址空间；
2. 首次访问某页时触发 minor page fault，OS 从磁盘（或页缓存）读一页（4 KB）进 RAM；
3. 随着推理进行，越来越多的权重页被映射进 RAM；
4. 若系统物理内存（含页缓存）不足以容纳所有被访问的页，OS 把冷页（长时间未访问）换出到 Swap；
5. 再次访问被换出的页时触发 **major page fault**，从磁盘读回（比首次慢，因为页缓存已被污染）。

**注意：方案 A 下非专家层与专家层一视同仁，都可能在内存紧张时被换出。** 路由层（router）一旦被换出，每个 token 的第一次前向计算就会 stall，速度崩得比专家层被换出还惨。

### 适用场景

- 模型大小 > 可用物理内存，但你**必须跑完**，能接受速度骤降；
- 系统有充裕的 Swap 空间（建议 ≥ 模型大小的 50%），且 SSD 随机 I/O 尚可；
- 短期交互（几十 token），大部分权重来不及被再次换出，实际体验可接受；
- 没有多余物理内存、也无法缩小模型量化档位时的"保底"方案。

### 速度预估（i5-13500H + 16 GB，跑 30B-A3B Q4_K_M ≈ 19 GB）

- 内存充足时（12 GB 可分配，装不下 19 GB → 触发 Swap）：
  - 解码速度约 **0.3–1.0 tok/s**（NVMe SSD + 32 GB Swap），
  - 每 100 token 等待 2–5 分钟；
- HDD 机械硬盘：速度进一步降至 **0.05–0.2 tok/s**，基本不可用。

### 排查与优化

```bash
# 查看当前 Swap 使用与 page fault 统计
cat /proc/swaps
cat /proc/vmstat | grep -E "pswpin|pswpout|pgmajfault"

# 推理前预热（把模型文件读进页缓存，减少首次 major fault）
cat /path/to/model.gguf > /dev/null

# 提升 Swap 优先级（仅对 mmap 方案有效）
sudo swapon -p 32 /swapfile

# llama.cpp 启动时不额外限制
./llama-cli -m model.gguf --threads 12
# 默认就是 mmap + 参与 Swap，无需任何 flag
```

---

## 方案 B：非专家层常驻 + 专家层按需加载（mmap）

### 工作机制

1. 把 `.gguf` 模型文件按张量类型拆成两段：
   - **非专家层**（embedding、attention 的 QKV/Output 投影、shared FFN、router 权重）——总量小（Q4 量化后约 1–2 GB）；
   - **专家层**（每个 expert 的 gate/up/down 矩阵）——总量大（Q4 量化后 17+ GB）。
2. 非专家层用 `fread` 一次性读入 `malloc` 堆内存，进程独占，**OS 不管理这段内存的换页策略**，内存再紧也不会被换出；
3. 专家层保留 mmap 映射，OS 页缓存正常管理：物理内存够就全在 RAM，不够就按 LRU 把冷专家换出到 Swap；
4. 推理时每个 token：
   - 走 attention、router 等共享层 → 直接命中常驻堆，无 page fault；
   - router 选出 top-k 专家 → 只读那 2–4 个专家的权重 → 大概率已在 RAM（热专家），不在则触发一次 major fault，从 Swap 读回。

### 与方案 A 的量化收益（30B-A3B，16 GB 物理 + 32 GB Swap）

| 指标 | 方案 A（全 mmap） | 方案 B（非专家常驻 + 专家 mmap） |
|---|---|---|
| 堆内确定性驻留 | 0 GB | ~1.5 GB（非专家层） |
| 可被换出的部分 | 19 GB（全部） | ~17.5 GB（仅专家） |
| 路由层 major fault | 会发生 | **不会**（router 常驻） |
| 热专家命中率 | 取决于页缓存 LRU | 更高（热专家页被访问频率高，LRU 不易淘汰） |
| 短 prompt 速度 | 0.3–1.0 tok/s | 0.5–1.5 tok/s（路由稳定 + 热专家命中） |
| 长生成速度 | 0.1–0.3 tok/s | 0.3–0.8 tok/s（专家反复访问但 LRU 更稳定） |

**收益的核心不是"省了多少 RAM"，而是"把最不稳定的路由层从 Swap 池里摘出来了"**——路由在每个 token 都要走一次，被换出的代价远高于专家层（专家每 token 只走 top-k 个，且热度分布不均）。

### 实现方式（llama.cpp 层面）

llama.cpp 目前**没有**一个开箱即用的 flag 直接实现"非专家层堆驻留 + 专家层 mmap"。可用的组合手段：

1. **`--layers-offload` / 自定义 split 加载**：把模型拆成两个 `.gguf`（`shared.gguf` 与 `experts.gguf`），`shared` 用 `-no-mmap` 加载，`experts` 用默认 mmap；
2. **`--cache-type` + 页锁**：对非专家层页 `mlock()`，强制钉在 RAM，专家层保持可换出；
3. **社区 patch / 自定义 loader**：llama.cpp 的 `llama_model_load_internal` 里按 `tensor->ne[0]` / 名称前缀区分 expert 张量，分别走 `mmap` 或 `fread`；
4. **Docker / cgroup 下**：给非专家层所在 cgroup 设 `memory.high` 保护，专家层走默认 Swap。

> 如果不想自己 patch，最接近的现成做法是：模型量化时把非专家层用 **Q8_0**、专家层用 **Q4_K_M** 混合量化，再 `-no-mmap` 整体读入堆；非专家层因为精度更高、体量更小，优先被 CPU 缓存命中，专家层 Q4 部分即使走 mmap 也最容易被 OS 换出——近似复现方案 B 的效果。

### 适用场景

- 模型的非专家层 ≤ 可用物理内存的 20%（保证常驻后仍有空间给 KV cache 与专家热页）；
- 需要**路由稳定**（长对话、多轮工具调用），不能接受 router 被换出；
- 物理内存 + 大 Swap 的组合，且 Swap 在 NVMe SSD 上；
- 模型文件可被拆分或 patch 引擎（能接受一次性改造成本）。

### 速度预估（同配置，非专家层 ~1.5 GB 常驻 + 专家层 17.5 GB mmap）

- 12 GB 可分配 RAM：非专家 1.5 GB + 热专家 ~4 GB 常驻，剩余专家在 Swap；
- 解码速度约 **0.5–1.5 tok/s**（NVMe + 32 GB Swap，热专家命中率 > 80%）；
- HDD 下仍不可用（major fault 延迟是瓶颈，不是命中率）。

### 关键限制

- **需要拆分或 patch**：开箱即用的 llama.cpp 不直接支持，工程成本比方案 A 高；
- **非专家层装不下就没意义**：若非专家层本身就 > 可用 RAM，方案 B 退化为方案 A；
- **专家层全冷时仍会 stall**：长生成且专家热度均匀分布时，热命中率下降，收益缩水。

### 排查

```bash
# 确认非专家层确实常驻（mlock 后 VmLck 非 0）
pid=$(pgrep -f "llama-cli.*model")
awk '/VmLck|VmRSS/{print}' /proc/$pid/status

# 看专家层的 major fault 频率
watch -n 1 'grep -E "pgmajfault|pswpin" /proc/vmstat'

# 验证 Swap 只被专家层占（对比 Swap 使用量与专家层大小）
swapon --show
# Swap used ≈ 专家层 Q4 大小 × 换出比例，而非全模型 19 GB
```

---

## 核心结论：怎么选

| 你的情况 | 推荐方案 | 理由 |
|---|---|---|
| 模型 ≤ 可用物理内存 | **全部 `-no-mmap`（非专家 + 专家都堆驻留）** | 零 page fault，速度最快、延迟最稳定 |
| 模型 > 物理内存，且能接受改造（拆模型 / patch） | **方案 B（非专家常驻 + 专家 mmap）** | 路由稳定，专家按热度换出，比方案 A 快 50%–100% |
| 模型 > 物理内存，只想开箱即用 | **方案 A（默认 mmap + Swap）** | 最简单，短 prompt 体验可接受 |
| 模型 > 物理内存，且需要长对话 / 长生成 | **两个都不行**，必须减模型或加内存 | 长生成时专家反复被访问，Swap 抖动让速度崩到 0.1 tok/s 以下 |
| 追求可复现的 benchmark | **全部 `-no-mmap`** | Swap 引入不可控变量，benchmark 结果无法复现 |

**一句话总结**：方案 A 是"能活"的保底方案；方案 B 是"把最不稳的路由层钉死、让专家层承担换页"的折中方案，工程成本更高但速度更稳；模型装得下就用全 `-no-mmap`，装不下但能改造就上方案 B，装不下且不想改造就认了方案 A 的代价——同时**把 Swap 放在 SSD 上、预留 ≥ 专家层一半容量**。

---

## 常见坑

1. **HDD + Swap 跑大模型**：major page fault 延迟 ~20 ms，速度 < 0.1 tok/s，不如换小模型；
2. **cgroup memory limit 触发 OOM**：Docker / systemd 服务里跑 `-no-mmap` 非专家层，limit 比 RSS 小 → 直接被杀，需把 limit 设到 ≥ 非专家层大小 + KV cache + 1 GB buffer；
3. **Swap 写满**：推理中 Swap 满了触发 OOM killer，进程被杀且无日志，先 `swapon --show` 确认剩余空间；
4. **mmap 的页缓存污染**：跑完模型后 `free` 里 available 仍显示低，因为页缓存未释放（可手动 `sync && echo 3 > /proc/sys/vm/drop_caches`，但生产环境慎用）；
5. **方案 B 拆错层**：把 router 误归入专家层一起 mmap，会导致路由层也被换出，收益归零；必须保证 router 权重在常驻堆里；
6. **`mlock` 未生效**：`ulimit -l` 默认 0，需 `ulimit -l unlimited` 或 systemd 里 `LimitMEMLOCK=infinity`，否则非专家层"常驻"只是口头上的。

---

## 参考

- llama.cpp 官方仓库（默认使用 mmap 加载模型，`-no-mmap` 关闭）：
  https://github.com/ggml-org/llama.cpp
- llama-cpp-python（Python 绑定，`Llama` 类支持 `use_mmap` 参数）：
  https://github.com/abetlen/llama-cpp-python
- Linux mmap(2) man page（`MAP_PRIVATE` 页可换出、`mlock` 钉页）：
  https://man7.org/linux/man-pages/man2/mmap.2.html
- Linux Swap 机制与 page fault 延迟分析（社区基准）：
  https://blog.cloudflare.com/operational-considerations-for-large-scale-distributed-systems/（major fault 0.5–2 ms on NVMe，HDD 更高）
