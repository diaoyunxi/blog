---
title: 本地跑文本 AI MoE 稀疏模型时，CPU 推理占用 Swap 与按需加载权重两种方案对比
date: 2026-12-20
lang: zh-CN
tags: [MoE, 稀疏模型, CPU推理, Swap, mmap, llama.cpp]
summary: 以 llama.cpp 为引擎，对比 CPU 推理 MoE 稀疏模型时「让权重参与 Swap」与「按需加载权重（mmap）」两种策略的机制、速度、稳定性与适用场景
source_issue: https://github.com/diaoyunxi/blog/issues/39
---

## 背景：为什么 MoE 稀疏模型在 CPU 上会"卡内存"

MoE（Mixture of Experts）稀疏架构的核心特征是：**每个 token 只激活少量专家（expert）**，而非全部参数。例如 Qwen3-MoE-30B-A3B 有 30B 总参数但每 token 仅激活 3B。这让它在 GPU 上推理速度快、显存需求可控；但在纯 CPU 场景下却面临一个尴尬问题——

**所有专家的权重都必须驻留在某处（物理内存或磁盘），即使每 token 只用其中 10% 的专家。**

当物理内存不足时，操作系统只能把部分权重换出到 Swap（磁盘）。推理时每个 token 都要访问当前路由到的专家权重，一旦该专家被换出，就需要从磁盘读回（major page fault），单次 page fault 延迟约 0.5–2 ms（NVMe SSD）到 10–50 ms（HDD），导致解码速度骤降甚至不可用。

llama.cpp 默认通过 **mmap（memory-mapped file）** 加载模型权重文件，让操作系统页缓存来管理权重页的换入换出，这正是本文要对比的两种方案之一。

---

## 两种方案的本质区别

| 维度 | 方案 A：权重参与 Swap（默认 mmap） | 方案 B：按需加载权重（关闭 mmap，堆内存一次性读入） |
|---|---|---|
| 底层机制 | `open()` + `mmap()` 模型文件为 `MAP_PRIVATE`，页由 OS 按需分配、由页缓存管理；内存不足时页可被换出到 Swap 分区/文件 | `fread()` 把整个 `.gguf` 文件读入 `malloc` 堆内存，进程独占；OS 不再介入该段内存的换页策略 |
| llama.cpp 参数 | 默认（不加任何 flag）；或显式 `-mmap` | `-no-mmap` |
| 内存行为 | 物理内存充足时：页缓存在 RAM，访问速度等同堆内存；不足时：页可被换出，推理时再换入 | 加载阶段一次性占用全部堆内存，加载完成后该段常驻，**不会**被 OS 换出（除非系统 OOM 或 cgroup 限制触发） |
| Swap 占用 | 会占用 Swap 空间（被换出的权重页） | 不占用 Swap 空间（堆内存不参与默认 Swap 策略，除非内存极度紧张触发 OOM killer） |
| 首次加载耗时 | 快（mmap 是懒加载，只映射不读盘） | 慢（需把整个文件从磁盘读入 RAM，大 MoE 模型 20–40 GB 需要数分钟） |
| 运行期速度（内存充足） | 与方案 B 几乎相同 | 与方案 A 几乎相同 |
| 运行期速度（内存不足、触发 Swap） | **极慢**：major page fault，速度可能降至 0.1–0.5 tok/s 甚至更低 | **快（相对）**：堆内存不被换出，但前提是它装得下；装不下则 OOM 崩溃 |

---

## 方案 A：mmap + Swap（默认行为）

### 工作机制

1. llama.cpp 启动时 `mmap` 模型文件到进程地址空间；
2. 首次访问某页时触发 minor page fault，OS 从磁盘（或页缓存）读一页（4 KB）进 RAM；
3. 随着推理进行，越来越多的专家权重页被映射进 RAM；
4. 若系统物理内存（含页缓存）不足以容纳所有被访问的页，OS 把冷页（长时间未访问）换出到 Swap；
5. 再次访问被换出的页时触发 **major page fault**，从磁盘读回（比首次慢，因为页缓存已被污染）。

### 适用场景

- 模型大小 > 可用物理内存，但你**必须跑完**，能接受速度骤降；
- 系统有充裕的 Swap 空间（建议 ≥ 模型大小的 50%），且 SSD 随机 I/O 尚可；
- 短期交互（几十 token），大部分被换出的权重来不及被再次访问，实际体验可接受；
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

## 方案 B：`-no-mmap`（一次性读入堆内存）

### 工作机制

1. llama.cpp 用 `fopen` + `fread` 把整个 `.gguf` 文件读入 `malloc` 分配的堆内存；
2. 加载完成后，该段堆内存由进程独占，OS 的页缓存**不再管理**它；
3. 即使系统内存紧张，这段堆内存也**不会**被默认策略换出（除非触发 OOM 或 cgroup memory limit）；
4. 推理时访问专家权重 = 直接访问堆内存，速度等同 L1/L2/L3 缓存 + DRAM 带宽（无 page fault 开销）。

### 适用场景

- 模型大小 **≤** 可用物理内存（含 KV cache 与激活内存）；
- 对延迟敏感（交互对话、实时 API）；
- 系统 Swap 较小或 SSD 已接近满（写放大、掉速）；
- 跑批处理（长文本生成数百到数千 token），避免运行中触发 page fault 导致速度抖动。

### 速度预估（同配置，但模型必须装得下，如 8B Q4 ≈ 5 GB）

- 解码速度约 **5–8 tok/s**（12 核 CPU，LPDDR5 有效带宽 ~40 GB/s）；
- 30B-A3B 在 16 GB 物理内存下装不下 → **方案 B 不可行**（OOM 或 cgroup 杀进程）。

### 关键限制

`-no-mmap` 在内存不够时不是"慢一点"，而是**直接失败**：

```bash
# 启动 19 GB 模型到 12 GB 可用内存的机器
./llama-cli -m model-30b-a3b-Q4_K_M.gguf -no-mmap --threads 12
# 结果：
#   Malloc failed / OOM killer / 进程被 cgroup 杀死
#   没有任何"降级运行"的中间状态
```

### 排查

```bash
# 确认模型实际内存占用（加载后 RSS）
./llama-cli -m model.gguf -no-mmap --threads 12 &
sleep 10
pid=$(pgrep -f "llama-cli.*model")
awk '/VmRSS/{print $2/1024/1024 " GB"}' /proc/$pid/status

# 若 RSS 已接近系统可用内存上限，不要继续加大 context / batch
```

---

## 核心结论：怎么选

| 你的情况 | 推荐方案 | 理由 |
|---|---|---|
| 模型 ≤ 可用物理内存 | **方案 B（`-no-mmap`）** | 零 page fault，速度最快、延迟最稳定 |
| 模型 > 物理内存，但有充足 SSD Swap，只需短交互 | **方案 A（默认 mmap + Swap）** | 能跑完，短 prompt 下多数专家未被换出，体感尚可 |
| 模型 > 物理内存，且需要长对话 / 长生成 | **两个都不行**，必须减模型或加内存 | 长生成时所有专家反复被访问，Swap 抖动让速度崩到 0.1 tok/s 以下 |
| 追求可复现的 benchmark | **方案 B** | Swap 引入不可控变量，benchmark 结果无法复现 |

**一句话总结**：`mmap + Swap` 是"能活"的保底方案，`-no-mmap` 是"能跑快"的正解方案；模型装得下就用 `-no-mmap`，装不下就只能接受 Swap 的代价，同时**把 Swap 放在 SSD 上、预留 ≥ 模型一半容量**，否则体验极差。

---

## 常见坑

1. **HDD + Swap 跑大模型**：major page fault 延迟 ~20 ms，速度 < 0.1 tok/s，不如换小模型；
2. **cgroup memory limit 触发 OOM**：Docker / systemd 服务里跑 `-no-mmap` 大模型，limit 比 RSS 小 → 直接被杀，需把 limit 设到 ≥ 模型大小 + 1 GB buffer；
3. **Swap 写满**：推理中 Swap 满了触发 OOM killer，进程被杀且无日志，先 `swapon --show` 确认剩余空间；
4. **mmap 的页缓存污染**：跑完模型后 `free` 里 available 仍显示低，因为页缓存未释放（可手动 `sync && echo 3 > /proc/sys/vm/drop_caches`，但生产环境慎用）。

---

## 参考

- llama.cpp 官方仓库（默认使用 mmap 加载模型，`-no-mmap` 关闭）：
  https://github.com/ggml-org/llama.cpp
- Linux mmap(2) man page（`MAP_PRIVATE` 页可换出）：
  https://man7.org/linux/man-pages/man2/mmap.2.html
- Linux Swap 机制与 page fault 延迟分析（社区基准）：
  https://blog.cloudflare.com/operational-considerations-for-large-scale-distributed-systems/（major fault 0.5–2 ms on NVMe，HDD 更高）
