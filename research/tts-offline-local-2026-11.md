# 离线 / 可本地部署 TTS 复核（2026-11-30）

> 目的：核实 2026 上半年「离线朗读无许可干净 + 速度可用方案」的结论是否仍成立。
> 结论：**已部分失效**。Kokoro 的 RTF≈1.0 是 WASM/移动端的数字，桌面 x86 实测 0.09–0.16；
> Piper 出现 MIT 继任者且移除了 espeak-ng；sherpa-onnx 内嵌 GPL 这条不变。
> 日期：2026-11-30。

## 一、总表

| 模型 | 许可（可商用?） | 英文质量 | CPU RTF | 体积 | 词级时间戳 | 备注 |
|---|---|---|---|---|---|---|
| **Kokoro-82M / kokoro-js** | Apache-2.0 ✅ | **Open TTS 榜英文第 1，WER 1.46** | **0.088（Ryzen 7 9700X 6 线程 = 11.4× 实时）**；0.12（M2 Max）；0.62–1.13（iPad / Exynos） | 82M；ONNX int8 ~50MB，fp32 ~310MB | ❌ 模型不输出，需对齐（DeepPhonemizer / whisper / MFA） | G2P 的 espeak-ng 依赖已有 MIT/Apache 替代路径 |
| **piper-plus**（Piper 的 MIT 继任） | **MIT** ✅ 无 espeak-ng | VITS 级「清楚但不真人」，未上 WER 榜 | **0.078**（Xeon E5-2650 v4 48 核，P50 27ms） | 38MB / 19.6M 参数 | ✅ **原生**（VITS duration → 音素→词，JSON/TSV/SRT） | 8 语言 G2P，Windows x64 预编译 + npm WASM |
| **Supertonic 3** | 权重 OpenRAIL-M ⚠️非 OSI；代码 MIT | **榜第 2，WER 1.54** | **0.200**（CPU 16 线程 = 5× 实时，官方数据） | 99M；3 个 ONNX ~400MB，有 int8 | ❌ 未确认 | 31 语言；无流式，首音 ~1.9s |
| **pocket-tts**（Kyutai） | **CC-BY-4.0** ✅（需署名；音色单独授权） | 榜第 5，WER 1.62 | **~0.17–0.20**（6× 实时只用 2 核 / M4 Air；6 线程 5.02×） | 100M；英文最小可到 1.9M | ✅ 有 `pocket-tts-timestamped` fork；attention tap 实测 | 7 语言，**无中文**；流式首音 69–200ms |
| Chatterbox / Turbo（Resemble） | MIT ✅ | 榜第 7，WER 1.70 | 未确认（GPU RTX 3080 RTF 0.58） | 0.5–0.8B；GGUF ~1.7GB | ❌ | CPU 不实用 |
| VibeVoice（微软） | MIT ✅（Realtime-0.5B） | 榜第 10，WER 1.82 | 未确认（LiteRT 端侧 48ms/step） | 0.5B | ❌ | 大会话/多说话人向 |
| **sherpa-onnx** | 顶层 Apache-2.0，**TTS 二进制内嵌 GPL-3.0 espeak-ng** ❌ | 取决于模型 | 0.075（VITS Piper 格式） | 60MB/模型 | 有 alignment 附加组件（wav2vec2 CTC） | 2026-10 仍存在；可用 `-no-tts` 构建规避 |
| IndexTTS-2.5 | Bilibili 许可（<1 亿 MAU 可商用）⚠️ | 中文强项 | **3.16**（M5 Pro 4 线程） | 3.6GB（fp16） | ❌ | CPU 不可用 |
| F5-TTS | 代码 MIT，**权重 CC-BY-NC-4.0** ❌ | — | — | — | — | 不可商用 |
| Fish Speech / OpenAudio S2 Pro | Fish Audio Research License ❌ | 榜第 3，WER 1.58 | — | 4.95B | — | 商用需单独授权 |
| MegaTTS3 | 代码 Apache-2.0，README 写「学术用途」 | — | DiT，CPU 不可用 | — | — | — |
| CosyVoice 3（Fun 0.5B） | Apache-2.0 ✅ | 榜第 6，WER 1.68 | 未确认（GPU RTFx 5.88） | 0.5B | — | 中文最好的一档 |
| Ming-3.0-TTS | MIT ✅ | — | 未确认（有 MNN CPU 移植） | 0.5B | — | 中文可关注 |
| Sesame CSM / Zonos / Dia | 均 Apache-2.0 ✅ | — | 1B–1.6B Llama/DiT 主干，CPU 不可用 | — | ❌ | — |
| Orpheus | 代码/权重 Apache-2.0，**底座 Llama-3.2 社区许可** ⚠️ | — | 「not a CPU model」 | 3B | — | — |
| Higgs Audio v2 / v3 | v2 商用但 <10 万 MAU；v3 非商用（仅创作者授权） | — | 建议 24GB GPU | 4B+ | ❌ | 不进 App |

> RTF 不可跨行横比：数字来自不同机器（Xeon 48 核 / Ryzen 6 线程 / M2 Max / M4 / Exynos）。

## 二、2026 年底的「许可干净 + CPU 能跑 + 英文够听」

有，四组：

1. **piper-plus（MIT，38MB，RTF 0.08，原生词级时间戳）** — 唯一「许可、速度、时间戳」三项全过的一步到位方案；代价是音色停留在 VITS 水平。
2. **Kokoro-82M + espeak-free G2P** — Apache-2.0 全家桶可行：DeepPhonemizer（MIT，en_us_cmudict_forward）、litert-omni 的自带 C++ 前端（9 语言，默认关掉 espeak-ng）。英文质量榜第一，桌面 0.09–0.16 RTF。代价：词级时间戳要额外对齐一步。
3. **pocket-tts（Kyutai，CC-BY-4.0）** — 2 核 6× 实时、流式首音 ~69ms、词级时间戳有 fork。代价：无中文，音色（reference wav）逐个授权，需署名。
4. **Supertonic 3（OpenRAIL-M）** — 质量第 2、RTF 0.2、31 语言含中文；许可非 OSI，需法务过 use restrictions。

## 三、被推翻 / 成立的原判断

| 原判断（2026 H1） | 今天 | 证据 |
|---|---|---|
| piper 上游归档 → 继任转 GPL-3.0 | **不再成立**：存在 MIT 分支 piper-plus，且不依赖 espeak-ng | 仓库 README |
| Kokoro CPU RTF≈1.0 | **不成立（桌面）**：桌面 x86 0.09–0.16；1.0 是移动端 / WASM 单线程数字 | 榜 CPU 列 6.21×、第三方 6 线程 11.36×、VoicePing 移动端 0.62–1.13 |
| Kokoro G2P 依赖 espeak-ng | **可绕过**：DeepPhonemizer（MIT）/ C++ 前端 | LiteRT-LM 文档、Kokoro-G2P-LiteRT |
| sherpa-onnx TTS 二进制内嵌 GPL espeak-ng | **仍成立** | 2026-10-21 的打包审计 |

## 四、来源

- Open TTS Leaderboard（HF，2026-09-30）与逐模型许可核查：<https://www.creativeainews.com/articles/open-tts-leaderboard-license-cpu-test-2026/>；榜单 <https://huggingface.co/spaces/hf-audio/open_tts_leaderboard>
- Kokoro-82M：<https://huggingface.co/hexgrad/Kokoro-82M>
- Kokoro 无 espeak-ng 的 Apache 栈：<https://github.com/google-ai-edge/litert-lm/blob/95df4c2a932b4917ace66fcfef6c154e8d2a6699/omni/docs/Kokoro-82M.README.md>
- DeepPhonemizer(MIT) 版 Kokoro G2P：<https://huggingface.co/mlboydaisuke/Kokoro-G2P-en-US-LiteRT>
- Kokoro 默认仍走 espeak-ng(GPL) 的证据：<https://huggingface.co/spaces/mrfakename/kokoro-cloning/blame/main/kokoro_cloning/THIRD_PARTY_LICENSES.md>
- piper-plus（MIT）：<https://github.com/ayutaz/piper-plus/blob/dev/README_EN.md>；timing 模块 <https://docs.rs/piper-plus/0.4.0/piper_plus/timing/>
- pocket-tts：<https://github.com/kyutai-labs/pocket-tts>；CC-BY-4.0 复述 <https://huggingface.co/EryriLabs/pocket-tts-GGUF>；时间戳 fork <https://github.com/dpm63/pocket-tts-timestamped>
- Supertonic 3 官方基准与许可：<https://supertonic3.github.io/>；int8 ONNX <https://huggingface.co/soniqo/Supertonic-3-ONNX-INT8>
- 移动端 RTF 对照：<https://voiceping.net/en/blog/research-offline-tts-eval/>
- sherpa-onnx 内嵌 espeak-ng：<https://github.com/MSKazemi/yazses/commit/0fe8663308b51bf6c24078094e9f6d083cf95f21>
- sherpa-onnx 的 PocketTTS 支持：<https://github.com/k2-fsa/sherpa-onnx/pull/3162>
- Chatterbox MIT：<https://www.resemble.ai/learn/models/chatterbox>
- IndexTTS-2.5 MNN CPU RTF：<https://pypi.org/project/index-tts-2.5-mnn/>
- F5-TTS 权重 CC-BY-NC：<https://github.com/SWivid/F5-TTS/discussions/997>
- Fish S2 许可：<https://fish.audio/blog/what-we-mean-by-open-source-for-s2/>
- Orpheus「不是 CPU 模型」：<https://huggingface.co/OpenVoiceOS/phoonnx-orpheus>
- MegaTTS3：<https://github.com/bytedance/MegaTTS3>
