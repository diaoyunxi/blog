---
title: 用 Transformer 生图会怎样？与生成文本的区别
date: 2026-12-19
lang: zh-CN
tags: [Transformer, 文生图, DiT, 自回归, 扩散模型, 注意力机制]
summary: 对比 Transformer 用于文本生成与图像生成时的 token 化、位置编码、推理范式、规模算力等差异，并剖析自回归与扩散两条路线的取舍
source_issue: https://github.com/diaoyunxi/blog/issues/30
---

# 用 Transformer 生图会怎样？与生成文本的区别

## 背景

Transformer 最早为序列建模而设计（Vaswani 等人 2017 年的《Attention is All You Need》），随后 GPT 系列把它用在文本自回归生成上，效果惊人。但同一套架构直接搬到图像上并不顺畅：图像是二维像素阵列，既不是离散 token，也不是天然等长的序列。把"语言模型"的思路强套到图像上会出现三个不匹配——离散词表缺失、二维结构被拉平、生成目标从分类变成连续回归。于是工程上出现两条主要路线：**自回归图像生成**（VQ-VAE + GPT 式，代表 DALL·E 1、Parti）和**扩散 Transformer**（DiT，代表 SD 3、Flux、Sora）。本文系统对比两条路线与文本生成中 Transformer 的角色、结构差异与常见坑。

## 核心区别一：token 化与词表

| 维度 | 文本生成 | 图像生成（自回归） | 图像生成（扩散 DiT） |
|------|---------|------------------|---------------------|
| 输入单元 | 字符 / 词元 | VQ 码本里的离散 token | 连续 latent patch |
| 词表大小 | 数万 | 数千到数万（码本） | 无词表 |
| 序列长度 | 数百到数万 | 512²=256×256=65536 | latent patch 数（如 32×32=1024）|
| 输出分布 | softmax 分类 | softmax 分类 | 高斯均值（预测噪声或干净 latent）|

文本天然是离散符号，词表化几乎零成本。图像侧要么走 **VQ 量化**（用向量量化自编码器把连续特征映射到离散码本，再像 GPT 一样逐个 token 自回归生成），要么走 **DiT 路线**（把 VAE 潜向量切成 patch，用 Transformer 直接回归连续值，全程不经过离散码本）。前者保留 LLM 的自回归范式，后者保留扩散模型的连续回归范式，两条路线的差异决定了后续所有结构选择。

## 核心区别二：位置编码

文本是一维序列，绝对位置编码或旋转位置编码（RoPE）足够。图像是二维网格，必须让模型感知每个 patch 在行列上的相对位置：

- **自回归方案**（DALL·E 1、Parti）使用 2D 相对位置偏置；
- **DiT 方案**多用 2D 正弦位置编码，或将 patch 坐标展平后套用一维 RoPE 的变体；
- 位置信息一旦丢失，输出会出现"猫腿长到天上""文字方向错乱"这类空间不一致。

## 核心区别三：架构角色与条件注入

| 角色 | 文本侧 | 图像侧 |
|------|--------|--------|
| 主干 | decoder-only GPT 类 | DiT 可以是 encoder-only、decoder-only 或 encoder-decoder |
| 条件注入 | 无（纯自回归） | 文本 embedding 通过 cross-attention 或 MMDiT 双流注入 |
| 推理范式 | 逐 token 自回归 | 多步扩散采样（20~50 步） |

文本生成是**条件自回归**：每一步只看前文与当前隐状态。图像扩散是**多步去噪**：每一步都对整张噪声 latent 做一次完整 forward，文本条件在每一步都参与；使用 CFG 时还要做一次无条件 + 一次有条件的双前向外插。因此同样参数规模下，DiT 单次出图的计算量远大于 LLM 生成等长文本。

## 核心区别四：规模、算力与 KV cache

- **LLM**：参数 7B~100B+，推理带 KV cache，长文本每新增一个 token 只需 O(1) 计算；
- **DiT**：参数 2B~12B 区间（Flux、SD 3.5 均在此量级），推理无 KV cache 复用，每一步都是完整 attention（复杂度 O(n²)，n 为 patch 数），20~50 步叠加；
- **结果**：同等参数下，生成一张 1024² 图像的耗时比生成 1k 字文本高一到两个数量级。

## 自回归 vs 扩散 Transformer：两条生图路线的取舍

- **自回归图像生成**（DALL·E 1、Parti、GPT-4V 的图像分支）：把图像当作"长句子"逐 token 生成，模型结构几乎就是 GPT。优点是统一（同一套权重处理文本与图像），方便做图像-文本联合推理；缺点是分辨率一上去 token 数平方级爆炸，且 VQ 量化损失不可逆，细节纹理偏弱。
- **扩散 Transformer**（SD 3、Flux、Sora 类）：保留扩散的连续值回归，只把 U-Net 换成 Transformer。规模上限高，与 LLM 训练工具链（AdamW、bf16、FSDP）兼容，是当前文生图主流。Sora 进一步把 3D 视频视作时空 patch 序列，把 DiT 思路推到了视频生成。

## 常见坑

1. **分辨率平方爆炸**：自回归图像生成 512² 需要 256 token，面积翻 4 倍 token 也翻 4 倍，注意力 O(n²) 直接撑爆显存；
2. **空间一致性**：缺少好的 2D 位置编码时，生成物肢体比例、文字方向容易乱；
3. **条件漏配**：cross-attention 权重若只连文本、没连时间步 embedding，去噪会退化成无条件生成；
4. **CFG 过大**：guidance_scale 超过 15 时色彩过饱和、伪影频出；
5. **与 LLM 直觉相反**：扩散模型"看不到前文"——它没有"上文"概念，只有"当前噪声 + 时间步 + 条件"三样东西，推理逻辑与 LLM 完全不同。

## 实操示例

用 diffusers 跑 SD 3（DiT 架构）做一次对比感受：

```python
from diffusers import StableDiffusion3Pipeline
import torch

pipe = StableDiffusion3Pipeline.from_pretrained(
    "stabilityai/stable-diffusion-3-medium",
    torch_dtype=torch.float16,
).to("cuda")

image = pipe(
    prompt="a cat sitting on a windowsill, watercolor",
    guidance_scale=7.0,
    num_inference_steps=30,
).images[0]
image.save("cat.png")
```

`num_inference_steps=30` 意味着 30 次完整的 DiT forward；而 LLM 生成 30 个 token 只需要 30 次 decode step（KV cache 加速），单次成本差距非常大。这就是"生图比生文贵"的根源。

## 小结

把 Transformer 拿来生图，真正变了的不是"注意力"本身，而是四个维度：**token 化**（离散词表 vs latent patch）、**位置编码**（一维 RoPE vs 二维偏置）、**推理范式**（自回归逐 token vs 多步去噪）、**算力模型**（KV cache 复用 vs 每步全量 attention）。理解这四条差异，就能解释"为什么 GPT 不能直接出图"、"为什么 DiT 是当下文生图主流"，以及"为什么视频生成（Sora）只是把 patch 再扩展一维"。

## 参考

- Vaswani et al. *Attention is All You Need*. 2017. https://arxiv.org/abs/1706.03762
- Peebles & Xie. *Scalable Diffusion Models with Transformers* (DiT). 2023. https://arxiv.org/abs/2212.04585
- Esser et al. *Scaling Rectified Flow Transformers for High-Resolution Image Synthesis* (Flux). 2024. https://arxiv.org/abs/2406.03768
- Sauer et al. *Adaptive Diffusion Distillation* (SD 3). 2024. https://arxiv.org/abs/2403.07987
- 已有姊妹篇：`人工智能/生成式模型/文生图扩散原理`
