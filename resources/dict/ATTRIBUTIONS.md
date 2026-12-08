# 词库数据来源与许可

本目录的 dict_v0.3.0.db 由 scripts/build-dict.mjs 生成，dict_v0.4.0.db / dict_v0.4.1.db 由 scripts/build-dict-v2.mjs 生成；
义项骨架与英文定义来自 Open English WordNet，中文释义由 AI 依据英文定义翻译而成，未使用任何商业词典内容。
v0.4.1 起不再包含英式音标：en_UK 上游为 ipacards（GPL-3.0），商用分发前移除。

| 数据 | 用途 | 许可 | 出处 |
|---|---|---|---|
| Open English WordNet 2025 | 义项骨架、英文定义、同义词、词形变化表 | CC BY 4.0 | https://en-word.net/ |
| Princeton WordNet 3.1 | OEWN 的语义骨架来源 | WordNet License | https://wordnet.princeton.edu/ |
| wordfreq 4.x | 词序、词频 | CC BY-SA 4.0 | https://github.com/rspeer/wordfreq |
| ipa-dict | 美式音标（v0.4.1 起只用 en_US） | MIT / ISC | https://github.com/open-dict-data/ipa-dict |
| CMU Pronouncing Dictionary | 美式音标（ARPAbet 转 IPA） | BSD-2-Clause | https://github.com/cmusphinx/cmudict |

Unicode 音标字符由系统字体渲染，未嵌入任何字体文件。
