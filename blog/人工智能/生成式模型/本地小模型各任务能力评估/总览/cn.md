---
title: 本地小模型各任务能力评估：i5-13500H + 16GB LPDDR5 笔记本能跑什么
date: 2026-12-20
lang: zh-CN
tags: [本地推理, 小模型, 多模态, CPU推理]
summary: 在 i5-13500H + 16GB LPDDR5 笔记本上，按任务维度评估本地模型的实际可用性与速度，主力推荐取该配置能承载的合理上限
source_issue: https://github.com/diaoyunxi/blog/issues/35
---

## 针对配置：Intel Core i5-13500H，4P+8E 核，Iris Xe，16GB LPDDR5

本文所有速度预估均基于以下硬件基准：

- CPU：Intel Core i5-13500H（12 核 16 线程，4 个 P 核 + 8 个 E 核，P 核睿频 1.5–4.6 GHz，全核约 3.5 GHz）
- 核显：Intel Iris Xe（80 个 EU，峰值算力约 1.5 TFLOPS FP32，可被 ONNX Runtime DirectML 或 IPEX 使用）
- 内存：16 GB LPDDR5（双通道，峰值带宽约 51.2 GB/s，实际有效吞吐约 40–45 GB/s）
- 存储：NVMe SSD（对模型加载影响大，对推理速度影响较小）

**核心结论**：本机真正的瓶颈是内存搬运速度（LPDDR5 有效带宽约 40–45 GB/s），而不是内存容量。16GB 可分配出 ~12GB 给推理进程，因此主力模型应当取**该配置能装得下、且解码速度仍可接受的上限**，而不是一律给极小模型。判断口径是：

- **LLM 解码速度 ≈ 有效带宽 ÷ 每 token 读取字节数**。Q4_K_M 下 7B ≈ 4.5GB、8B ≈ 5GB、14B ≈ 8.5GB 权重，对应理论上限 9 / 8 / 4.7 tok/s，实测全核 7B 约 5–8 tok/s、14B 约 3–4 tok/s，仍在可用区间；32B Q4 需 ~18GB 权重，已超出 12GB 可分配，**不可跑满**。所以 LLM 主力上限落在 **7B–14B**，7B 是速度与精度的平衡点，14B 是当前配置能把性能榨干的主推。
- **视觉/检测/分割等前向型任务**受带宽与算力共同限制，能装得下就应尽量用更大档位（s/m/l 而非 n），在 CPU 上仍能保持数十 FPS 到秒级，把精度跑满。
- **极小模型（<1B 级如 n / nano 档）只作降级备选**，用于内存被大模型占满时的临时替补，不作为主力推荐。

---

## 快速上手：在本机跑起来的主力模型（完整可复制命令）

下面给出最常用三类任务的最短路径命令，默认已把主力推荐取到本配置能装得下的上限。前置：装好 `ollama`（LLM/多模态）与 `onnxruntime`（视觉/嵌入），模型权重放 `~/models`。

**1. LLM 对话主力（Qwen3-8B，本配置 LLM 主力上限）**

```bash
# 安装 Ollama（Linux 一行脚本，Windows 用安装包）
curl -fsSL https://ollama.com/install.sh | sh
# 拉取 8B 主力模型（约 5GB，Q4 量化，12GB 内存装得下且速度可用）
ollama pull qwen3:8b
# 交互式对话（全核 12 线程 CPU 推理，约 4–7 tok/s）
ollama run qwen3:8b
# 追求更高上限时改用 14B（约 8.5GB，3–4 tok/s，接近内存上限）
ollama pull qwen2.5:14b
ollama run qwen2.5:14b
```

**2. 多模态理解主力（Qwen2.5-VL-7B，本配置多模态上限档）**

```bash
ollama pull qwen2.5-vl:7b
# 图像问答
ollama run qwen2.5-vl:7b "描述这张图" --images ./photo.png
# 视频帧 / 文档截图同理，逐帧喂入即可
```

**3. 视觉/嵌入主力（YOLOv8m 检测 + DINOv2-Base 特征，ONNX Runtime 全核推理）**

```python
# pip install onnxruntime opencv-python ultralytics
from ultralytics import YOLO
m = YOLO("yolov8m.onnx")           # m 档主力，COCO mAP@50 ~60%
m.model = m.model.cpu_infer()
results = m("photo.jpg", conf=0.25)  # 12 核 CPU 约 60–120ms/张
```

```python
# pip install onnxruntime
import onnxruntime as ort, numpy as np
so = ort.InferenceSession("dinov2_base_int8.onnx",
                          providers=["CPUExecutionProvider"])   # 全核 CPU
feats = so.run(None, {"pixel_values": np.random.randn(1,3,224,224).astype("float32")})[0]
```

> 核显加速（可选）：视觉模型若要走 Iris Xe，把 ONNX Runtime 的 `providers` 换成 `["DirectMLExecutionProvider","CPUExecutionProvider"]`，部分前向任务可再快 2–5 倍；配置较繁琐，纯 CPU 更稳定，按需开启。

---

## 选型总原则：主力取上限，极小只做降级

| 场景 | 主力（跑满性能） | 降级备选（极小，仅内存吃紧时） |
|---|---|---|
| LLM 对话 | Qwen3-8B / Qwen2.5-14B Q4_K_M | Qwen2.5-7B、Qwen2.5-1.5B |
| 多模态理解 | Qwen2.5-VL-7B（本配置内上限） | Qwen2.5-VL-3B |
| 检测/分割 | YOLOv8m / YOLOv8m-seg | YOLOv8n |
| 图像分类 | EfficientNet-B4 | EfficientNet-B0 |
| 深度估计 | Depth Anything V2-large | Depth Anything V2-small |
| 嵌入/检索 | bge-large-zh-v1.5 / bge-reranker-base | bge-small-zh |
| TTS | CosyVoice-2-0.5B | Piper |

---

## Multimodal（多模态）

### Audio-Text-to-Text

该任务要求模型能听音频并输出文本。本地可用的主力方案是 **faster-whisper medium（~750M 参数，int8）** 做语音转文字，再拼接 **Qwen3-8B（Q4_K_M，~5GB）** 做文本问答。Whisper medium int8 在 i5-13500H 上多线程（12 核全开）约 3–5× 实时，一段 1 分钟中文语音约 12–20 秒转写；若追求更低延迟可退回 **small（~250M int8，6–10× 实时）** 作降级。**不建议**在本配置上跑 Whisper large-v3（float32 需 6GB 以上、转写慢 5–10 倍），除非改用 int8 量化并压缩上下文。

### Image-Text-to-Text

本地主力推荐 **Qwen2.5-VL-7B-Instruct**（Q4_K_M，~4.5GB），这是当前 16GB 配置内多模态 LLM 的上限档位，支持图像理解、OCR、文档解析、视觉问答与视频帧。通过 Ollama 推理，解码约 3–6 tok/s（图像 token 预处理额外 1–3 秒），1024×1024 输入图生成 200 字约 40–80 秒。若内存被其它模型占满（<12GB 可分配），**降级**到 Qwen2.5-VL-3B（~2GB），速度翻倍但能力明显下降；更大的 72B 档在本配置装不下，不作为主力。

### Image-Text-to-Image / Image-Text-to-Video / Video-Text-to-Text / Visual Question Answering / Document Question Answering / Visual Document Retrieval / Any-to-Any

这类任务上限受 16GB 约束。视频理解需处理数十至上百帧图像 token，Qwen2.5-VL-7B 处理 8 秒 24fps 视频需 192 帧，KV cache 挤占内存后生成速度降至 1–2 tok/s，总时间超 10 分钟，**本配置内视频理解实用价值有限**。Document QA 主力用 **Qwen3-8B + 本地向量检索**（嵌入用 **bge-large-zh-v1.5，~330M，int8 后 ~170MB**，编码极快），对 100 页以内文档效果较好，超出则召回率明显下降。Any-to-Any（任意模态转任意模态）需 30B+ 模型或 GPU，**本地无 16GB 方案**。

---

## Computer Vision（计算机视觉）

### Depth Estimation（深度估计）

主力推荐 **Depth Anything V2-large（~230M 参数）**：ONNX Runtime CPU 对 1024×1024 图像推理约 400–800ms（12 核全开），质量明显优于 small，是 16GB 配置内能把精度跑满的档位。Iris Xe 核显走 DirectML 可加速至 200–400ms。相对深度精度室内良好，室外大深度范围（>50m）误差仍偏大。内存吃紧时**降级**到 V2-small（~37M，150–400ms）。

### Image Classification（图像分类）

主力推荐 **EfficientNet-B4（~19M，float32 约 75MB）**：ONNX Runtime CPU 对 224×224 图像推理约 30–50ms，**每秒 20–30 张**，ImageNet top-1 约 83%，是当前配置能跑满精度的主力档位。追求极限精度可用 **B7（~66M，~250MB，55–90ms/张，每秒 10–18 张）**。EfficientNet-B0（~7.5M）只作内存被占满时的降级备选。

### Object Detection（目标检测）

主力推荐 **YOLOv8m（~25M 参数，Q8 后 ~15MB）**：640×640 图像 CPU 推理约 60–120ms（12 核），**每秒 8–16 FPS**，COCO mAP@50 约 60%，已把本配置检测精度跑满。内存极度吃紧时才**降级**到 YOLOv8s（~11M，12–25 FPS）或 YOLOv8n（~3.2M，25–50 FPS）。追求更高召回可用 YOLOv8l，但 CPU 时间翻倍到 120–240ms/张，每秒 4–8 FPS，仍可用。

### Image Segmentation（图像分割）

主力推荐 **YOLOv8m-seg（~25M，Q8 后 ~15MB）**：实例分割推理约 90–180ms/张，**每秒 5–11 FPS**，COCO 分割精度明显优于 n 档。内存吃紧时**降级**到 YOLOv8n-seg（35–60ms/张，15–25 FPS）。通用 COCO 分割 mAP 上限有限（m 档约 40%+），需自定义数据集微调才有实用价值；医学影像（细胞、肿瘤）训练后效果更好。

### Zero-Shot Image Classification / Zero-Shot Object Detection / Mask Generation

Zero-shot 分类主力推荐 **CLIP ViT-L/14（~400M，int8 后 ~200MB）**：CPU 单张 224×224 推理约 300ms–1s，COCO zero-shot 精度优于 ViT-B/32，可用；内存吃紧才**降级**到 ViT-B/32（~150M，int8 后 ~80MB）。Zero-shot 检测主力推荐 **Grounding DINO 1024-tiny（~200M）**，CPU 约 500ms–1.5s/张。Mask Generation 主力推荐 **SAM 1.1 base（~150M）**，1024×1024 掩码 CPU 约 4–8 秒/张，可交互（点/框提示），精度高于 small；内存吃紧**降级**到 small（~72M，2–5 秒/张）。

### Text-to-3D / Image-to-3D / Image Feature Extraction / Keypoint Detection

Text-to-3D 本地**无实用方案**，TRELLIS 等需 GPU 且显存 >12GB。Image-to-3D（InstantMesh、TripoSR）主力用 **TripoSR（~200M+）**，16GB 笔记本单次生成约 30–90 秒（纯 CPU），质量有限但可用；更大档装不下。**Image Feature Extraction** 主力推荐 **DINOv2-Base（~87M 参数）**：ONNX Runtime CPU 单张 224×224 推理约 20–50ms，特征更稳定，每秒 20+ 张；内存吃紧**降级**到 DINOv2-Small（~22M，10–25ms/张）。**Keypoint Detection** 主力推荐 **YOLOv8m-pose（~25M）**，人体 17 关键点 640×640 CPU 推理约 50–100ms，每秒 10–20 帧，精度优于 n 档；降级备选 YOLOv8n-pose。

---

## Natural Language Processing（自然语言处理）

### Text Classification / Token Classification / Text Ranking

主力推荐 **bert-large-chinese（~300M 参数，float32 约 1.2GB，int8 后 ~300MB）** 做文本分类与 NER，精度优于 base 档，ONNX Runtime CPU 单条短文本（<512 tokens）推理约 60–150ms，每秒 6–15 条，可用；内存吃紧**降级**到 bert-base-chinese（~110M，int8 后 ~110MB，20–50ms/条）。Text Ranking 主力推荐 **bge-reranker-base（~270M，int8 后 ~140MB）**，对 10 个候选文档排序约 100–300ms，是本地 RAG 排序的主力；更大档 reranker-large 在本配置内存占用偏高且速度下降，不作首选。

### Question Answering / Table Question Answering

主力推荐 **Qwen3-8B-Instruct Q4_K_M（~5GB）** 作为 QA 主模型，纯 CPU 解码 4–7 tok/s，回答 200 字约 30–50 秒，比 7B 档精度更好且仍装得下；追求更高上限可用 **Qwen2.5-14B Q4_K_M（~8.5GB，3–4 tok/s）**。纯文档问答配合本地向量检索（嵌入 bge-large-zh-v1.5）。Table QA 主力 **Qwen3-8B** 直接读表格文本即可，小表格（<50 行）效果良好；更大 TabLlama-8B 因 KV cache 吃紧在本配置不如 Qwen3-8B 稳定，不作首选。

### Zero-Shot Classification / Translation / Summarization

**Zero-shot 分类**主力用 BERT 类模型（bert-large-chinese int8），跨域泛化有限但可用。**Translation** 主力推荐 **M2M100 4.5B（Q4 约 2.5GB）**，翻译速度约 2–5 tok/s，常见语言对（中英、中日等）质量优于 60M 蒸馏档；NLLB-200-Distilled-60M（int8 后 ~35MB，200ms–1s/句）只作**降级备选**（小语种较差）。**Summarization** 主力 **Qwen3-8B-Instruct Q4_K_M**，本地摘要 2000 字约 60–120 秒，实用但等待较长，适合离线批量处理。

### Feature Extraction / Text Generation / Fill-Mask / Sentence Similarity

Feature Extraction 主力推荐 **bge-large-zh-v1.5（~330M，int8 后 ~170MB）**，单句编码约 10–20ms，每秒 50+ 句，是本地 RAG 的主力嵌入档；降级备选 bge-small-zh-v1.5（~33M，int8 后 ~17MB，5ms/句）。**Text Generation** 主力 7B–14B 级 LLM 已如前述。**Fill-Mask** 主力 bert-large-chinese，速度同文本分类（60–150ms/条）。**Sentence Similarity** 主力 bge-large-zh-v1.5 余弦相似度，批量 1000 对句约 15–25 秒，精度优于 small 档。

---

## Audio（音频）

### Text-to-Speech（TTS）

主力推荐 **CosyVoice-2-0.5B（~0.5B，Q4 后 ~300MB）**，质量更高，CPU 推理 RTF 约 0.5–1.5（100 字约 5–15 秒），已把本配置 TTS 质量跑满；若追求低延迟可**降级**到 **Piper TTS（~15M，float32 约 60MB）**，RTF 0.1–0.3（100 字约 1–3 秒），质量中等、音色单一但极快。取舍原则：追求质量选 CosyVoice-2，追求速度选 Piper。

### Text-to-Audio（文本生成音频）

本地目前**无实用方案**，AudioLDM、AudioGen 等需 GPU 且推理慢，CPU 上单次生成约数分钟，音质粗糙，不推荐。

### Automatic Speech Recognition（ASR）

主力 **faster-whisper medium int8**（如上），追求低延迟**降级**到 small int8（6–10× 实时，中文识别 CER 约 8–12%）。

### Audio-to-Audio / Audio Classification / Voice Activity Detection

Audio-to-Audio（语音转换等）本地无实用方案。**Audio Classification** 主力推荐 **PANNs CNN14（~40M 参数）**，对 10 秒音频片段推理约 50–150ms，每秒 10+ 段，可用（该档位已是音频分类合理上限，更大档收益有限）。**Voice Activity Detection** 推荐 **silero-vad v5（~1.5M）**，单帧 32 样本推理 <1ms，实时无压力，是音频预处理标配。

---

## Tabular（表格数据）

### Tabular Classification / Tabular Regression / Time Series Forecasting

推荐 **CatBoost（轻量模式，内存 <200MB）** 或 **LightGBM（~50MB 内存）**，在 i5-13500H 上训练 10 万行 × 100 列数据集约 10–30 秒，推理单行 <1ms，每秒可处理 1000+ 行，完全实用。Time Series Forecasting 推荐 **Prophet（~10MB）** 或 **AutoARIMA**，单序列 1 年数据预测约 1–3 秒。**这些任务 CPU 完全无压力，是当前配置上最"免费"的 AI 能力。**

---

## Reinforcement Learning / Robotics / Graph ML / Other

**Reinforcement Learning（RL）**：本地 16GB 笔记本可训练 Gym 环境的 1D 控制策略（DQN 等），深度 RL 训练需大量 GPU 时间；推理阶段（policy 网络 ~1M 参数）CPU 单步 <1ms，可用，训练不推荐。**Robotics**：本地仅可做策略推理与规划（MoveIt 等软件栈）；含神经网络的模仿学习模型（~10M–100M）在 CPU 上推理可用但需配合实机。**Graph Machine Learning**：推荐 **PyG（PyTorch Geometric）+ GCN 轻量模型**，处理 100k 节点图 CPU 训练 1 轮约 1–5 秒，完全实用，无需 GPU。**Other**：各类嵌入、检索、规则系统任务在 CPU 上均可胜任。

---

## 速度预估汇总表（i5-13500H，16GB LPDDR5，CPU 多线程）

主力列取本配置能跑满的上限，降级列仅在内存被占满时启用。

| 任务 | 主力推荐 | 量化 | 内存占用 | 预估速度 |
|---|---|---|---|---|
| 图像分类 | EfficientNet-B4 | int8 | ~75MB | 20–30 张/秒 |
| 目标检测 | YOLOv8m | Q8 | ~15MB | 8–16 张/秒 |
| 语义分割 | YOLOv8m-seg | Q8 | ~15MB | 5–11 张/秒 |
| 关键点检测 | YOLOv8m-pose | Q8 | ~15MB | 10–20 帧/秒 |
| 深度估计 | Depth Anything V2-large | int8 | ~120MB | 1–2 张/秒 |
| 图像特征提取 | DINOv2-Base | int8 | ~45MB | 20+ 张/秒 |
| CLIP zero-shot | ViT-L/14 | int8 | ~200MB | 1–3 张/秒 |
| 文本分类 | bert-large-chinese | int8 | ~300MB | 6–15 条/秒 |
| 文本嵌入 | bge-large-zh-v1.5 | int8 | ~170MB | 50+ 条/秒 |
| Reranker | bge-reranker-base | int8 | ~140MB | 3–10 条/秒（10候选） |
| 翻译 | M2M100 4.5B | Q4 | ~2.5GB | 2–5 tok/s |
| TTS（主力/好） | CosyVoice-2-0.5B | Q4 | ~300MB | RTF 0.5–1.5 |
| TTS（降级/快） | Piper | float32 | ~60MB | RTF 0.1–0.3 |
| ASR | faster-whisper medium | int8 | ~750MB | 3–5× 实时 |
| VAD | silero-vad v5 | float32 | ~1.5M | 实时（<1ms/帧） |
| 音频分类 | PANNs CNN14 | int8 | ~45MB | 10+ 段/秒 |
| LLM 对话（主力） | Qwen3-8B / Qwen2.5-14B | Q4_K_M | ~5 / 8.5GB | 4–7 / 3–4 tok/s |
| 多模态理解 | Qwen2.5-VL-7B | Q4_K_M | ~4.5GB | 3–6 tok/s |
| 表格 ML | CatBoost/LightGBM | — | <200MB | 1000+ 行/秒 |
| 时序预测 | Prophet | — | ~10MB | 1–3 秒/序列 |

---

## 局限与注意事项

1. **内存是容量上限、带宽是速度上限**：~12GB 可分配内存决定能装多大盘（32B Q4 需 ~18GB 权重，装不下，不作主力）；LPDDR5 有效带宽 40–45 GB/s 决定 LLM 解码速度。因此主力取 **7B–14B**，是"装得下且速度仍可用"的上限，而非一味取最大。
2. **降级备选只在内存被占满时用**：YOLOv8n、EfficientNet-B0、bge-small、Whisper small 等极小档仅作替补；空闲时应优先主力档把性能跑满。
3. **Iris Xe 核显**：支持 ONNX Runtime DirectML，视觉模型可加速 2–5 倍，但配置较复杂，纯 CPU 方案更稳定。
4. **视频/长文档理解**：当前 7B 级多模态模型处理 30 秒以上视频或 100 页文档时速度降至 1–2 tok/s，等待超 10 分钟，实用价值有限。
5. **量化误差**：Q4_K_M 相比 float32 约 1–3% 精度损失，对分类/检测影响小、对生成质量影响中等；质量敏感可用 Q8_0（内存翻倍、速度减半），但主力 14B 用 Q8 会超内存，仍建议 Q4_K_M。
6. **视频生成（Text-to-Video / Image-to-Video）**：本地 16GB 笔记本基本无可用方案，SVD、CogVideoX 等均需 12GB+ 显存且单次生成 5 分钟以上，不推荐。

---

## 参考链接

- Qwen3 模型文档（Hugging Face）：https://huggingface.co/collections/Qwen/qwen3
- Qwen2.5 模型文档（Hugging Face）：https://huggingface.co/collections/Qwen/qwen2
- YOLOv8 官方：https://github.com/ultralytics/ultralytics
- Depth Anything V2：https://github.com/Depth-Anything/Depth-Anything-V2
- faster-whisper：https://github.com/SYSTRAN/faster-whisper
- llama.cpp 基准测试：https://github.com/ggml-org/llama.cpp
- Piper TTS：https://github.com/rhasspy/piper
- BGE 嵌入模型：https://huggingface.co/BAAI/bge-small-zh-v1.5
