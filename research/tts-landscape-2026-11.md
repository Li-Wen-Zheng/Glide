# 语音模型全网复核（2026-11-30）

> 与 `research/tts-2026.md`（初版，D40 之前）的关系：初版回答「怎么从 SAPI 换到神经音色」；本篇回答「D40/D52 之后，下一个引擎该是谁」，并补齐初版没覆盖的三件事：**词级时间戳的全厂商对比**、**长文稳定性证据**、**2026 下半年新模型与离线方案复核**。
>
> 数据口径：价格取 2026-11-30 公开页原价（美元/人民币不换算）；榜单为当日镜像快照（AA 官网与 HF Space 直连失败，见 §9）；标注「未确认」的一律没有编数字。

---

## 0. 结论

1. **真正的硬约束只有三条**：词级时间戳、可商用、单句 <1s。按这三条筛，全球同时达标的不到十家：Azure、Amazon Polly、ElevenLabs、Cartesia、Hume、MiniMax、腾讯云、火山（字级）、阿里 CosyVoice（部分音色）。**OpenAI、Google Chirp 3 HD / Gemini TTS、Deepgram、讯飞、PlayHT（已关停）、LMNT（已关停）直接出局。**
2. **现有架构最大的缺口不是音色，是「发布版 Azure 只有整句高亮」**。Azure 的 WordBoundary 只有 Speech SDK / WebSocket 有，REST 没有——这就是 D52 里搁置的「方案 B」。补上它是 1–2 天的事，收益比换任何引擎都大。
3. **音质档不要选 Qwen**。Qwen-Audio-3.1-Plus 在 AA 榜第 4、Controlled Voice 美式英语第一，但词级时间戳按音色给、且是字级；Qwen3-TTS 长文 WER 高达 35%。要「更好听 + 词级 + 可商用」，ElevenLabs Flash（字符级时间戳，可聚合到词）或 Cartesia（原生 word timestamps）更对。
4. **离线档可以重新开案**。piper-plus（MIT、38MB、原生词级时间戳、Windows 预编译）是这半年最大的变量；Kokoro 桌面 RTF 三方数据都在 0.09–0.16，D40 实测的 1.0 很可能是渲染进程 WASM 单线程数字，值得用 `onnxruntime-node` 复测半天。
5. **竞品验证了架构而不是推翻了它**：Readest 默认 Edge + 逐词、系统语音退句级、按章离线音频；Readwise 直接买 Unreal Speech 的 word boundary；微信读书靠「下一句预取 + 缓存命中 >95%」把云成本打下来。AYreader 的预取/缓存/降级链已经对，缺的是发布版逐词、整章听书的分块与预渲染。

---

## 1. 项目侧硬约束（来自 D40 / D48 / D52）

| 约束 | 现状 | 对新引擎的含义 |
|---|---|---|
| 逐词高亮 | Edge 有 `WordBoundary`（sidecar `.words.json`）；Azure 只有整句 | 新引擎必须能产出 `{text, offsetMs, durationMs}`，或可低成本对齐 |
| 商用 | Edge 非官方（D48），发布走 Azure | 必须是官方授权；免费档只能自用/开发者 |
| 延迟 | 点读：缓存 14–126ms、未命中 1.3–1.9s | 单句首包 <1s 才有意义；长文可摊销 |
| 成本 | Azure F0 50 万字符/月免费 | 点读日均 200 句内免费；整章听书按本计费 |
| 形态 | Electron 主进程、Node、无 GPU 假设 | 要 HTTP/WS 可直调；本地模型必须 CPU 可跑 |
| 语言 | 英文书为主，中文只影响 AI 回答 | 英文自然度与专名准确度优先 |

**成本直觉（按 60 万字符 ≈ 一本 10 万词英文书）**：Edge/piper/Kokoro ¥0；腾讯 ¥60；Qwen3-TTS ¥44；Qwen-Audio-3.0-flash ¥60；Azure ≈ ¥65；Polly ≈ ¥70；ElevenLabs Flash ≈ ¥215；Cartesia ≈ ¥210；MiniMax ≈ ¥210。

---

## 2. 云端矩阵

| 厂商 / 型号 | 英文单价（每百万字符） | 免费额度 | 词级时间戳 | 首包 | 商用 | 大陆直连 | 一本 60 万字符 |
|---|---|---|---|---|---|---|---|
| **Azure AI Speech**（Neural / Dragon HD Omni） | $15 / $22 | 50 万字符/月（F0） | **Y**，WordBoundary：`AudioOffset`(100ns ticks)+`Duration`+`TextOffset` | <300ms | 是 | △ 全球版可连、延迟高 | ≈¥65 |
| **Amazon Polly**（Neural） | $16（Generative $30） | 12 个月 100 万神经字符 | **Y**，SpeechMarks `word`：`{time,type,start,end,value}` | 未确认 | 是 | △ 需海外 region | ≈¥70 |
| **ElevenLabs**（Flash v2.5 / v4） | $50 / $100 | 1 万 credits/月（不可商用） | **Y**，字符级 `character_start/end_times`，按词聚合 | ~75ms（Flash） | 付费档含商用 | ✗ | ≈¥215/$30 |
| **Cartesia**（Sonic 3.6） | ≈$49（Scale ≈$37） | 2 万 credits/月 | **Y**，WS `words[] + start[]/end[]`（秒） | <90ms | Pro 起含商用 | ✗ | ≈¥210 |
| **Hume**（Octave 2） | $87.5 | 1 万字符/月 | **Y**，`word`/`phoneme` 级 | 未确认 | 付费档 | ✗ | 不划算 |
| **MiniMax**（Speech 2.8 HD） | ¥350 | 未确认 | **Y**，`timestamped_words[]`（字符位 + ms） | 未确认 | 是 | ✓ | ≈¥210 |
| **腾讯云 TTS**（大模型音色） | ¥100（量大 ¥40） | 大模型 10 万字符 | **Y**，`subtitles[]`：`Text/BeginTime/EndTime/BeginIndex/EndIndex/Phoneme` | ~300–400ms | 是 | ✓ | ≈¥60 |
| **火山 豆包**（Seed-TTS 3.0） | ¥150 | 未确认 | **Y（字级）**，`enable_timestamp` | 未确认 | 是 | ✓ | ≈¥90 |
| **阿里 Qwen-Audio-3.1-Plus** | ≈$19.3（¥1.4/万字符） | 无（3.0 起无免费额度） | **部分 Y**，流式 `words`，字级、按音色 | <200ms（flash） | 是 | ✓ | ≈¥85 |
| **阿里 CosyVoice v3.5** | ≈$11.6–26 | 1 万字符 | **部分 Y**，`getWords()`，按音色 | 未确认 | 是 | ✓ | ≈¥50–110 |
| **Google Cloud TTS**（Chirp 3 HD） | $30 | 100 万字符/月 | **部分**：仅 Standard/WaveNet 的 `<mark>` timepoints；Chirp 3 HD / Gemini TTS **无** | 未确认 | 是 | ✗ | ≈¥130 |
| **OpenAI**（gpt-4o-mini-tts） | ≈$20 | 无 | **N** | 未确认 | 是 | ✗ | 不达标 |
| **Deepgram Aura-2 / Rime / 讯飞** | $30 / — / ¥92 | — | **N**（讯飞只有字符进度/音素） | — | 是 | ✓(讯飞) | 不达标 |

---

## 3. 词级时间戳专项

**三种形态**，AYreader 的 `lib/tts-highlight.ts` 都能吃（它只要 `{text, offsetMs}` 序列，再做 Segmenter 对齐）：

1. **事件流**：Azure `WordBoundary`、Polly `SpeechMarks`、Edge `audio.metadata`。工程上最稳，时间基准是音频自己的时钟。
2. **字符级数组**：ElevenLabs `/with-timestamps`。需要按空格/标点聚合到词，聚合规则要和 Segmenter 的切词一致，否则对齐率掉。
3. **词数组**：Cartesia `words[]`、MiniMax `timestamped_words[]`、腾讯 `subtitles[]`。最省事，直接喂。

**坑**：

- **字级 ≠ 词级**。火山、阿里给的粒度是「字」，英文下实际是 token/子词，不能假设等于词边界；接之前必须用 20 句英文实测。
- **标点与数字**。`Nov. 3rd`、`$1,299`、`U.S.` 在多数引擎里会拆成多个事件。D52 已有「一条边界覆盖多个词」的容错，但引擎切换后要重跑一遍命中率（阈值 85%）。
- **CJK 别硬做逐词**。Readest 的选择是「CJK 一律句级」，AYreader 若上中文书照抄即可。
- **SSML 会改变返回**。Azure `mstts:express-as` / `<phoneme>` 下 WordBoundary 仍按文本走，但插入的 `<break>` 可能产生零长度事件，需要过滤。

---

## 4. 长文稳定性（2026 下半年证据）

公开榜单全测短句，**没有任何榜单测「一小时英文书」**。可用的证据只有三类，结论比榜单更硬：

- **重复才是杀手，不是长度**：arXiv 2609.36974 测「含重复句的文本」k≥6 时仅 18.2% 完全正确，字数匹配的对照文本 94.3% 正确。书的排比、副歌、重复人名正好踩这个坑。
- **Qwen3-TTS 长文翻车有硬数据**：>1500 词提示下 worst-of-N WER **35.2%**（短句 5.4%）；GitHub #239 用户实测「超过 100 字符后语速一路加快到结尾」。**Qwen3-TTS 只适合短句。**
- **Eleven v4 是目前唯一把长文写进产品能力的**：单请求 10,000 字符 + context stitching；2026-11 六模型有声书盲测综合第一、Turbo 性价比第一。但专名仍会错（爱尔兰名字 Ní Fhaoláin 读错），必须配发音词典。
- **其他坏例**：Inworld Realtime TTS-2（>1 分钟含糊/重复）、Chatterbox（社区惯例切 250–280 字符，超 1000 字符漂移）、MiniMax 2.8（专名读错、最贵）。
- **Kokoro** 的口碑是「能连听几小时不累」——质量中游但稳定，这正是长文最需要的。

**对 AYreader 的推论**：点读（一次一句）不碰长文问题；**整章听书必须按 300–500 字符切块 + 句级衔接 + 段间淡入淡出**，并且切块要在句号处切，不能按字数硬切。

---

## 5. 离线方案复核

D40 的结论「离线没有许可干净 + 速度可用」在 2026-11 需要修正：

| 模型 | 许可 | 英文质量 | CPU RTF | 体积 | 词级时间戳 |
|---|---|---|---|---|---|
| **piper-plus**（Piper 的 MIT 分支） | **MIT** ✅，已移除 espeak-ng | VITS 级「清楚但不真人」 | **0.078**（Xeon 48 核 P50 27ms） | 38MB | ✅ **原生**（duration → 音素 → 词，JSON/TSV/SRT） |
| **Kokoro-82M** | Apache-2.0 ✅ | Open TTS 榜英文第 1（WER 1.46） | 0.09（Ryzen 6 线程）/ 0.12（M2 Max）/ 0.62–1.13（移动端） | 82M，int8 ~50MB | ❌ 需对齐 |
| **Supertonic 3** | 权重 OpenRAIL-M ⚠️ | 榜第 2（WER 1.54） | 0.20（官方，16 线程） | ~400MB | ❌ 未确认 |
| **pocket-tts**（Kyutai） | CC-BY-4.0 ✅（需署名，音色另授权） | 榜第 5 | ~0.17–0.20（2 核 6×） | 100M | ✅ fork 实测 |
| **sherpa-onnx** | 顶层 Apache，**TTS 二进制内嵌 GPL espeak-ng** ❌ | 取决于模型 | 0.075 | 60MB/模型 | 有对齐组件 |

**结论**：`piper-plus` 是唯一「MIT + CPU 快 + 原生词级时间戳」三项全过的，且能直接喂现有 `.words.json` 管线；`Kokoro` 是「许可 + 质量」最优，代价是时间戳要对齐。D40 的 Kokoro RTF≈1.0 需要在 `onnxruntime-node` 原生推理下复测——如果落到 0.1 量级，离线档就从「不做」变成「可做」。

---

## 6. 竞品做法（可借鉴）

| 产品 | 引擎 | 高亮 | 关键做法 |
|---|---|---|---|
| **Readest**（Tauri，与 AYreader 最同构） | Edge（默认）/ 系统 / 自建 Readest Voice / OpenAI 兼容 | 逐词（Edge），CJK 与系统语音逐句 | 按章「Offline Audio」下载、跨设备同步、lyric 式 transcript |
| **Readwise Reader** | Unreal Speech（英）+ Azure（非英） | 逐词（买供应商 word boundary） | 曾因整篇当一个段落导致 20s 起播，后改按句 |
| **微信读书** | 自研（Tacotron + Parallel WaveNet） | 句级/实时 | 下一句预取、热门书离线预合成、`md5(text)` 缓存、命中率 >95% |
| **Calibre** | 本地 Piper + Kokoro | 逐词（native）/ 按句（本地模型） | 可给 EPUB 预生成 SMIL 音频覆盖 |
| **Speechify** | 自研 Simba 3.5 | 逐词（API speech marks） | TTFB 116ms、按句 chunk |
| **KOReader 插件** | Piper / 系统 TTS | 逐词 | 端侧跑 Piper 的现成样本 |

**三条可抄**：① 句为单位的预取 + 缓存（微信读书）；② 有 timestamps 才逐词、否则老实整句（Readest）；③ 章节级「预下载/预渲染」把长文首次播放的卡顿挪到用户等待之外（Readest / Calibre）。

---

## 7. 建议路线（按 ROI 排序）

### P0 · 补上发布版逐词（1–2 天）
用 Azure Speech **WebSocket** 拿 `WordBoundary`，替掉 D52 的「Azure 只能整句」。
- 方案 A（推荐）：自写薄 WS 客户端（`issueToken` → `wss://<region>.tts.speech.microsoft.com/cognitiveservices/v1`，`speech.config` + SSML），约 300 行，零新依赖；错误映射自己控制。
- 方案 B：引 `microsoft-cognitiveservices-speech-sdk`（818 文件 / 5.61MB，+9.44MB raw），省协议细节但体积大。
- 同时把音色切到 **Dragon HD Omni**（若账号可用），音质提升零工程；但需实测它是否仍返回 ms 级 WordBoundary（未确认）。

### P1 · 离线档复测（半天）
1. `piper-plus` 跑 20 句英文，确认 `words.json` 能进 `lib/tts-highlight.ts`，量 RTF 与听感；
2. `Kokoro` 用 `onnxruntime-node`（不是 kokoro-js 的 WASM）测同一批句子，量 RTF；
3. 通过标准：RTF < 0.3、对齐命中率 ≥ 85%、听感不输 Edge。
两条都过 → 离线档作为「无网/隐私/零成本」第三档；只过 piper-plus → 只上 piper-plus（38MB 可接受）。

### P2 · 音质档（可选，BYO Key）
加第三个 provider `elevenlabs`（Flash + `/with-timestamps`），只在「精听/整章」用；缓存键加 provider 段。理由：字符级时间戳可聚合、$50/M 比 v4 便宜一半、大陆需代理 → 定位成用户自带 Key 的可选项，不做默认。

### P3 · 中文/国内（暂缓）
等中文书或国内分发再做。只选有**官方词级 JSON** 的：腾讯 `subtitles[]`、MiniMax `timestamped_words[]`、CosyVoice 指定音色。Qwen 系列留作「短句 + 方言 + 实时对话」场景，不进朗读主链路。

---

## 8. 验收清单（照 D52 的写法）

- Azure WS：20 句英文（含 `&`、引号、`Nov. 3rd`、`$1,299`）全部拿到 words，对齐命中率 ≥85%，`±1 词` 推进；
- 缓存：mp3 + sidecar 同 key 落盘，命中读 sidecar，LRU 一起淘汰；
- 降级：Azure WS 401/超时 → 现有 REST 整句 → 系统语音，三层各有 toast 且不阻塞阅读；
- 离线档：断网播放本地模型音频，`words` 走同一份 sidecar；
- 长文：整章 300–500 字符切块，段间无爆音、无重复句（用 arXiv 那套重复句做回归）。

---

## 9. 未确认 / 数据可信度

- AA 官网、HF TTS Arena Space 在 2026-11-30 直连失败，榜单数字来自 TrustTheBench / quelleia / The Known Good 的镜像快照，**可能偏差**；AA Provider 榜前两名（Eleven v4 1343 / v4 Turbo 1340）在误差内并列。
- Azure Dragon HD Omni 是否返回 ms 级词边界、是否计入 F0 免费额度：未确认，P0 里实测。
- Polly 首包延迟、MiniMax/火山/Qwen 的首包与限流：官方未公开或未取到。
- piper-plus 的 0.078 RTF 来自 Xeon 48 核，消费级 6 核会慢 2–4 倍，需本机复测。
- Kokoro 的「桌面 0.09」来自三方汇总，D40 的 1.0 来自本机 WASM 实测，两者测量条件不同，不能直接比。

---

## 10. 主要来源

- Azure：<https://azure.microsoft.com/pricing/details/speech/>、<https://learn.microsoft.com/azure/ai-services/speech-service/high-definition-voices>
- Polly：<https://aws.amazon.com/polly/pricing/>
- ElevenLabs：<https://elevenlabs.io/pricing/api>、<https://elevenlabs.io/docs/capabilities/timestamps>
- Cartesia：<https://www.cartesia.ai/pricing>、<https://docs.cartesia.ai/>
- MiniMax：<https://platform.minimaxi.com/docs/guides/pricing>
- 腾讯云：<https://cloud.tencent.com/document/product/1073/34112>
- 火山：<https://docs.volcengine.com/docs/doubao-voice/billing-instructions>
- 阿里：<https://help.aliyun.com/zh/model-studio/model-pricing>、<https://www.alibabacloud.com/help/zh/model-studio/qwen-audio-tts-http-api>
- Google：<https://cloud.google.com/text-to-speech/pricing>
- 榜单：<https://artificialanalysis.ai/text-to-speech/leaderboard/provider-voice>（镜像：<https://trustthebench.com/audio>）
- 长文：<https://arxiv.org/abs/2609.16989>（Taming Long-form TTS）、<https://arxiv.org/abs/2609.36974>（Repetition, Not Length）
- 离线：<https://github.com/ayutaz/piper-plus>、<https://github.com/hexgrad/kokoro>、<https://github.com/MSKazemi/yazses/commit/0fe8663308b51bf6c24078094e9f6d083cf95f21>（sherpa-onnx 打包审计）
- 竞品：<https://readest.com/docs/listen>、<https://github.com/readest/readest/pull/4807>、<https://blog.readwise.io/update-dec2023/>、<https://cloud.tencent.cn/developer/article/1866891>
