# 词包构建报告 · v0.4.0

> 生成时间 2026/12/04 10:54:35 · chatterbox-turbo · jobs=10
> 命令 `python scripts/build-dict-audio-from-raw.py --jobs 10`

## 产物

| 项 | 值 |
|---|---|
| 词包 | `resources/dict-audio/dict_audio_v0.4.0.db` |
| 词数 | **44226** |
| 数据库体积 | **165.9 MB**（Opus 24kbps mono 24kHz，纯音频 106.6 MB） |
| 单词语音 p50 / p90 / p99 / max | 760 / 1010 / 1280 / 2200 ms |
| 平均时长 | 780 ms |
| sha256 | `a7c942ba06e440ba641764c677fca612820adf19c161f34018d1f56114144bef` |

## 覆盖

| 项 | 值 |
|---|---|
| 词库总词条 / 单词 | 49789 / 44538 |
| 已写入 | 44226 |
| 失败 | 0 |
| 增益范围 | -1.5 … 12.0 dB（目标 RMS -20 dBFS，峰值上限 -1 dBFS） |
