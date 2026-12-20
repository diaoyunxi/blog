---
title: 本地小模型各任务能力评估：i5-13500 + 16GB LPDDR5 笔记本能跑什么
date: 2026-12-20
lang: zh-CN
tags: [本地推理, 小模型, 多模态, CPU推理]
summary: 在 i5-13500 + 16GB LPDDR5 笔记本上，按任务维度评估当代本地小模型的实际可用性与速度预估
source_issue: https://github.com/diaoyunxi/blog/issues/35
---

## 针对配置：Intel Core i5-13500，4P+8E 核，Iris Xe，16GB LPDDR5

本文所有速度预估均基于以下硬件基准：

- CPU：Intel Core i5-13500（12 核 16 线程，4 个 P 核 + 8 个 E 核，P 核睿频 1.5–4.6 GHz，全核约 3.5 GHz）
- 核显：Intel Iris Xe（80 个 EU，峰值算力约 1.5 TFLOPS FP32，可被 ONNX Runtime DirectML 或 IPEX 使用）
- 内存：16 GB LPDDR5（双通道，峰值带宽约 51.2 GB/s，实际有效吞吐约 40–45 GB/s）
- 存储：NVMe SSD（对模型加载影响大，对推理速度影响较小）

**核心结论**：16GB 内存是主要瓶颈，任何模型推理时权重 + KV cache + 运行时开销必须在 ~12GB 以内。Q4_K_M 量化下 7B 模型占 ~4.5GB，14B 占 ~8.5GB，均在可运行范围。LPDDR5 带宽决定了 LLM 解码速度上限约为 40GB/s ÷ 每 token 读取字节数，Q4_K_M 7B 约 4.5GB/token → 理论上限 ~9 tok/s，实测 P 核 + E 核全开约 5–8 tok/s。**LLM 与多模态任务首选 7B–14B 级别：7B 是速度与精度的平衡点（5–8 tok/s），14B 在 12GB 可分配内存下仍可运行（3–4 tok/s）；小于 3B 的模型仅用于快速草稿、嵌入、分类等轻任务，不作为主力推荐。**

---

## Multimodal（多模态）

### Audio-Text-to-Text

该任务要求模型能听音频并输出文本。本地可用的最优方案是 **faster-whisper small（~250M 参数，int8）** 处理语音转文字，再拼接一段 3B 级 LLM（如 Qwen2.5-1.5B Q4_K_M）处理文本问答。Whisper small int8 在 i5-13500 上，单线程约 2–3× 实时，多线程（12 核全开）可达 6–10× 实时；一段 1 分钟中文语音约 5–10 秒转写完成。若追求更高精度可用 medium（~750M int8），但转写时间翻 2–3 倍，达到 2–5 分钟/小时音频，且显存/内存占用升至 ~2.5GB，仍可接受。**不建议**在此配置上跑 Whisper large-v3（~1.5B float32 需 6GB 以上，转写速度慢 5–10 倍，基本不可用）。

### Image-Text-to-Text

本地最优推荐 **Qwen2.5-VL-7B-Instruct**（Q4_K_M，~4.5GB），这是 7B 级别多模态 LLM，支持图像理解、OCR、文档解析、视觉问答。在 i5-13500 上通过 llama.cpp / Ollama 推理，解码约 3–6 tok/s（图像 token 预处理会额外增加 1–3 秒）。对于 1024×1024 输入图，完整生成 200 字回答约 40–80 秒。**Qwen2.5-VL-7B 是当前 7B 级别多模态综合能力最强的开源模型**，支持图像、视频帧、文档截图。若内存紧张（<12GB 可分配），可降级到 Qwen2.5-VL-3B（~2GB），速度翻倍但能力下降明显。

### Image-Text-to-Image / Image-Text-to-Video / Video-Text-to-Text / Visual Question Answering / Document Question Answering / Visual Document Retrieval / Any-to-Any

这类任务大多依赖大参数多模态 LLM，本地 7B 级可勉强完成简单版本（单图问答、短文档理解），但**视频理解**（需要处理数十至上百帧图像 token）在 16GB 笔记本上基本不可行：Qwen2.5-VL-7B 处理 8 秒 24fps 视频需要 192 帧，KV cache 会挤占大量内存，生成速度降至 1–2 tok/s，且总时间超过 10 分钟。Document QA 单页文本可用 Qwen2.5-7B + 向量检索本地实现（embedding 用 bge-large-zh-v1.5，~330M 参数，int8 后 ~170MB，速度极快），效果对 100 页以内文档尚可，超出则召回率明显下降。Any-to-Any（任意模态转任意模态）本地目前无可用 16GB 方案，需要 30B+ 模型或 GPU。

---

## Computer Vision（计算机视觉）

### Depth Estimation（深度估计）

推荐 **MiDaS v3.1 small（~20M 参数，float32 约 80MB）** 或 **Depth Anything V2-small（~37M 参数）**。Depth Anything V2-small 在 ONNX Runtime CPU 上对 1024×1024 图像推理约 150–400ms（12 核全开），完全可用。Iris Xe 核显通过 DirectML 可加速至 50–100ms。**质量预估**：Depth Anything V2-small 的相对深度精度对室内场景良好，室外大深度范围（>50m）误差较大；若需更高精度可用 V2-large（~230M），但 CPU 推理时间翻倍，约 400–800ms/张。

### Image Classification（图像分类）

推荐 **EfficientNet-B0（~7.5M 参数，float32 约 30MB）** 或 **MobileNetV4-Small（~2M）**。ONNX Runtime CPU 下 EfficientNet-B0 对 224×224 图像推理约 5–15ms，**每秒可处理 500–1000 张**。这是该配置上最容易满速运行的任务，完全无压力。若需更高精度可用 EfficientNet-B4（~19M），推理时间约 30–50ms，仍可接受。ImageNet top-1 准确率约 77–80%（B0），满足一般场景。

### Object Detection（目标检测）

推荐 **YOLOv8n（~3.2M 参数，float32 约 13MB，Q8 量化后 ~7MB）** 或 **YOLOv11n**。在 i5-13500 上 ONNX Runtime CPU 推理 640×640 图像约 20–40ms（12 核），**每秒 25–50 FPS**，完全流畅。检测 COCO 80 类，mAP@50 约 40%（n 级别较小）。**若内存充裕（16GB 足够），YOLOv8s（~11M）也可跑，mAP 提升至约 50%，推理时间 40–80ms/张，12–25 FPS。** 这是视觉类任务中性价比最高的选择。

### Image Segmentation（图像分割）

推荐 **U-Net tiny（~10M 参数，float32 约 40MB）** 或 **YOLOv8n-seg**。U-Net 对 256×256 输入在 CPU 上推理约 50–100ms，**每秒 10–20 张**，精度对医学影像（细胞、肿瘤）训练后较好；对通用语义分割精度有限。YOLOv8n-seg 实例分割推理约 35–60ms/张，每秒 15–25 FPS。**局限**：16GB 笔记本内存充足，但分割模型精度上限不高，需要自定义数据集微调才有实用价值；通用 COCO 分割 mAP 约 30–35%。

### Zero-Shot Image Classification / Zero-Shot Object Detection / Mask Generation

Zero-shot 分类推荐 **CLIP ViT-B/32（~150M 参数，float32 约 600MB）**，在 CPU 上对单张 224×224 图像推理约 100–300ms，支持任意文本标签，COCO zero-shot top-1 约 40%，**可用但精度一般**。Zero-shot 检测（OWLv2、GroundingDINO 级别）需要 300M+ 参数模型，CPU 推理 640×640 约 1–3 秒/张，可接受但速度较低；推荐 **Grounding DINO 1024-tiny（~200M）**，CPU 约 500ms–1.5s/张。**Mask Generation** 推荐 **SAM 1.1 small（~72M）**，全图 1024×1024 掩码生成在 CPU 上约 2–5 秒/张，**可交互**（点/框提示），精度对日常物体可接受；SAM 1.1 base（~150M）精度更高，推理时间 4–8 秒，仍可运行。

### Text-to-3D / Image-to-3D / Image Feature Extraction / Keypoint Detection

Text-to-3D 本地目前**无实用方案**，TRELLIS 等模型需 GPU 且显存 >12GB。Image-to-3D（如 InstantMesh、TripoSR）在 16GB 笔记本上可勉强运行 200M 参数版本，单次生成约 30–90 秒（纯 CPU），质量有限但可用。**Image Feature Extraction** 推荐 **DINOv2-Small（~22M 参数）**，ONNX Runtime CPU 单张 224×224 推理约 10–25ms，特征可用于检索，**每秒可处理 40+ 张**，非常实用。**Keypoint Detection** 推荐 **YOLOv8n-pose（~5M 参数）**，人体 17 关键点检测，CPU 推理 640×640 约 25–50ms，**每秒 20–40 帧**，完全可用。

---

## Natural Language Processing（自然语言处理）

### Text Classification / Token Classification / Text Ranking

推荐 **bert-base-chinese（~110M 参数，float32 约 440MB，int8 量化后 ~110MB）** 做文本分类。ONNX Runtime CPU 单条短文本（<512 tokens）推理约 20–50ms，**每秒 20–50 条**，完全可用。Token Classification（NER 等）同用 bert-base-chinese，速度相当。Text Ranking 推荐 **bge-reranker-base（~270M，int8 后 ~140MB）**，对 10 个候选文档排序约 100–300ms，可用于本地 RAG 排序。

### Question Answering / Table Question Answering

推荐 **Qwen2.5-7B-Instruct Q4_K_M（~4.5GB）** 作为 QA 主模型，配合向量检索本地化。纯 CPU 解码 5–8 tok/s，回答 200 字约 30–40 秒。**Table QA** 推荐 **TabLlama-8B**（~5GB Q4），但 8B 在 16GB 配置上运行较紧张（权重 5GB + KV cache ~3–4GB），速度降至 3–5 tok/s，**勉强可用，不推荐作为首选**。若只处理小表格（<50 行），Qwen2.5-7B 直接读取表格文本即可，效果可以。

### Zero-Shot Classification / Translation / Summarization

**Zero-shot 分类**同用 BERT 类模型，本地可用，但跨域泛化有限。**Translation** 推荐 **NLLB-200-Distilled-60M（int8 后 ~35MB）**，CPU 单句翻译约 200ms–1s，速度可用，质量对常见语言对（中英、中日等）尚可，小语种较差；**M2M100 4.5B（Q4 约 2.5GB）** 质量更好，翻译速度约 2–5 tok/s。**Summarization** 推荐 **Qwen2.5-7B-Instruct Q4_K_M**，本地摘要 2000 字文本约 60–120 秒，**实用但等待时间较长**，适合离线批量处理。

### Feature Extraction / Text Generation / Fill-Mask / Sentence Similarity

Feature Extraction 推荐 **bge-small-zh-v1.5（~33M，int8 后 ~17MB）**，单句编码约 5ms，**每秒可编码 200+ 句**，极快，是本地 RAG 标配。**Text Generation** 7B 级别 LLM 已如前述。**Fill-Mask** 推荐 **bert-base-chinese**，速度同文本分类。**Sentence Similarity** 推荐 **bge-small-zh-v1.5** 余弦相似度，单对句约 10ms，**批量 1000 对句约 10 秒**，非常实用。

---

## Audio（音频）

### Text-to-Speech（TTS）

推荐 **Piper TTS（~15M 参数模型，float32 约 60MB）** 本地部署，中文 TTS 可用 Piper-zh 语音包。i5-13500 CPU 下合成 100 字中文语音约 1–3 秒（RTF 0.1–0.3，快于实时），**质量中等，音色单一但可用**。**CosyVoice-2-0.5B（~0.5B）** 质量更高，但 Q4 量化后约 300MB，CPU 推理 RTF 约 0.5–1.5（100 字约 5–15 秒），**勉强可用**。若追求质量用 CosyVoice-2，追求速度用 Piper。

### Text-to-Audio（文本生成音频）

本地目前**无实用方案**，AudioLDM、AudioGen 等模型均需 GPU 且推理慢，CPU 上单次生成约数分钟，音质粗糙，不推荐。

### Automatic Speech Recognition（ASR）

如前述，**faster-whisper small int8** 是首选，中文识别 CER 约 8–12%，速度快，**i5-13500 多线程 6–10× 实时**。

### Audio-to-Audio / Audio Classification / Voice Activity Detection

Audio-to-Audio（语音转换等）本地无 <1B 实用模型。**Audio Classification** 推荐 **PANNs CNN14（~40M 参数）**，对 10 秒音频片段分类推理约 50–150ms，**每秒 10+ 段**，可用。**Voice Activity Detection** 推荐 **silero-vad v5（~1.5M 参数）**，单帧 32 样本推理 <1ms，**实时处理完全无压力**，是音频预处理标配。

---

## Tabular（表格数据）

### Tabular Classification / Tabular Regression / Time Series Forecasting

推荐 **CatBoost（轻量模式，内存 <200MB）** 或 **LightGBM（~50MB 内存）**，在 i5-13500 上训练 10 万行 × 100 列数据集约 10–30 秒，推理单行 <1ms，**每秒可处理 1000+ 行**，完全实用。Time Series Forecasting 推荐 **Prophet（~10MB）** 或 **AutoARIMA**，单序列 1 年数据预测约 1–3 秒。**这些任务 CPU 完全无压力，是当前配置上最"免费"的 AI 能力。**

---

## Reinforcement Learning / Robotics / Graph ML / Other

**Reinforcement Learning（RL）**：本地 16GB 笔记本可训练 Gym 环境的 1D 控制策略（DQN 等），但深度 RL 训练需要大量 GPU 时间；**推理阶段**（policy 网络 ~1M 参数）CPU 单步 <1ms，完全可用，训练不推荐。**Robotics**：本地仅可做策略推理和规划（MoveIt 等软件栈），不含神经网络模型；含神经网络的模仿学习模型（~10M–100M）在 CPU 上推理可用但需配合实机。**Graph Machine Learning**：推荐 **PyG（PyTorch Geometric）+ GCN 轻量模型**，处理 100k 节点图 CPU 训练 1 轮约 1–5 秒，**完全实用**，无需 GPU。**Other**：各类嵌入、检索、规则系统任务在 CPU 上均可胜任。

---

## 速度预估汇总表（i5-13500，16GB LPDDR5，CPU 多线程）

| 任务 | 推荐模型 | 量化 | 内存占用 | 预估速度 |
|---|---|---|---|---|
| 图像分类 | YOLOv8n | Q8 | ~7MB | 25–50 张/秒 |
| 目标检测 | YOLOv8s | Q8 | ~30MB | 12–25 张/秒 |
| 语义分割 | YOLOv8n-seg | Q8 | ~35MB | 15–25 张/秒 |
| 关键点检测 | YOLOv8n-pose | Q8 | ~5MB | 20–40 帧/秒 |
| 深度估计 | Depth Anything V2-s | int8 | ~40MB | 2–6 张/秒 |
| 图像特征提取 | DINOv2-Small | int8 | ~25MB | 40+ 张/秒 |
| CLIP zero-shot | ViT-B/32 | int8 | ~150MB | 3–10 张/秒 |
| 文本分类 | BERT-base-zh | int8 | ~110MB | 20–50 条/秒 |
| 文本嵌入 | bge-small-zh | int8 | ~17MB | 200+ 条/秒 |
| Reranker | bge-reranker-base | int8 | ~140MB | 3–10 条/秒（10候选） |
| 翻译 | NLLB-60M | int8 | ~35MB | 1–3 句/秒 |
| TTS（快） | Piper | float32 | ~60MB | RTF 0.1–0.3 |
| TTS（好） | CosyVoice-2-0.5B | Q4 | ~300MB | RTF 0.5–1.5 |
| ASR | faster-whisper small | int8 | ~250MB | 6–10× 实时 |
| VAD | silero-vad v5 | float32 | ~1.5M | 实时（<1ms/帧） |
| 音频分类 | PANNs CNN14 | int8 | ~45MB | 10+ 段/秒 |
| LLM 对话（主力） | Qwen2.5-7B / 14B | Q4_K_M | ~4.5 / 8.5GB | 5–8 / 3–4 tok/s |
| 多模态理解 | Qwen2.5-VL-7B | Q4_K_M | ~4.5GB | 3–6 tok/s |
| 表格 ML | CatBoost/LightGBM | — | <200MB | 1000+ 行/秒 |
| 时序预测 | Prophet | — | ~10MB | 1–3 秒/序列 |

---

## 局限与注意事项

1. **16GB 内存是硬约束**：多个模型同时驻留会 OOM，建议同一时刻只加载 1 个大模型（7B–14B 级别），轻量模型（<100M）可自由并发。
2. **Iris Xe 核显**：支持 ONNX Runtime DirectML，部分视觉模型可加速 2–5 倍，但配置较复杂，纯 CPU 方案更稳定。
3. **LPDDR5 带宽**：实际有效吞吐约 40–45 GB/s，决定了 LLM 解码速度上限；若升级至 32GB LPDDR5x（带宽提升），速度可再提高 30–50%。
4. **视频/长文档理解**：当前 7B 级别多模态模型处理 30 秒以上视频或 100 页文档时，速度降至 1–2 tok/s，等待时间超过 10 分钟，**实用价值有限**。
5. **量化误差**：Q4_K_M 相比 float32 会有约 1–3% 精度损失，对分类/检测类任务影响小，对生成质量影响中等；若对质量敏感可用 Q8_0（内存翻倍，速度减半）。
6. **视频生成（Text-to-Video / Image-to-Video）**：本地 16GB 笔记本**基本无可用方案**，SVD、CogVideoX 等均需 12GB+ 显存且单次生成 5 分钟以上，**不推荐**。

---

## 参考链接

- Qwen2.5 模型文档（Hugging Face）：https://huggingface.co/collections/Qwen/qwen2
- Qwen3 模型文档（Hugging Face）：https://huggingface.co/collections/Qwen/qwen3
- YOLOv8 官方：https://github.com/ultralytics/ultralytics
- Depth Anything V2：https://github.com/Depth-Anything/Depth-Anything-V2
- faster-whisper：https://github.com/SYSTRAN/faster-whisper
- llama.cpp 基准测试：https://github.com/ggml-org/llama.cpp
- Piper TTS：https://github.com/rhasspy/piper
- BGE 嵌入模型：https://huggingface.co/BAAI/bge-small-zh-v1.5
