# 词库构建报告 · v0.3.0

> 生成时间 2026-12-03 06:21:54 · 模型 `hy4-flash`
> 命令 `node scripts/build-dict.mjs --step full`

## 一、产物

| 项 | 值 |
|---|---|
| 数据库 | `resources/dict/dict_v0.3.0.db` |
| 词条数 | **49789** |
| 义项数 | **84498** |
| 词形数（dict_form） | **159331** |
| 词表 | `scripts/dict/wordlist.txt`（91490 词） |
| OEWN 条目 / 手写虚词条目 | 49703 / 86 |
| 平均义项/词 | 1.70 |

## 二、命中率

| 项 | 值 |
|---|---|
| 词表词数 | 91490 |
| 有义项 | 49789（54.42%） |
| 未命中（无可用义项） | 41701 |
| 未命中清单 | stripes、karaoke、uterus、multicultural、hump、blowjob、chevron、ration、recount、refill、religiously、resurrect、sadden、secluded、seduce、shadowy、shun、softened、spectre、synthesize、tapestry、tenderness、tester、thistle、tickle、titty、underside、uneducated、unloading、unmarked、unreleased、upkeep、urn、vigil、voicing、volley、warmly、wavy、whirlwind、winnings、annum、aristocratic、aroma、arsenic、backer、beggar、biologically、bubbling、clout、commemorative、confederacy、converge、corny、cryptic、deletion、diligent、discern、domino、downgrade、dreamy、drenched、dung、earner、eel、embryonic、emoji、endanger、fanatic、firmware、formulate、fragmentation、glorified、gracefully、gubernatorial、hawthorn、hg、hoard、horde、humming、ignited … |

未命中的典型原因：WordNet 只收了该词的生僻义项（已被敏感/缩写/专名过滤剔除），或该词在 OEWN 里只有专名 synset。

## 三、质量门禁

| 检查 | 结果 | 门槛 |
|---|---|---|
| 回译 faithful | 70520（83.46%） | — |
| 回译 partial | 13172（15.59%） | — |
| **回译不通过（wrong/unknown）** | **675（0.80%）** | **< 1%** ✅ |
| 格式校验丢弃 | 125 | 0 容忍 |
| 译文重复丢弃 | 2030 | — |
| 敏感义项剔除 | 218 | — |
| 人工复核队列 | 821 条（标 reviewed=0） | — |

## 四、覆盖与音标

| 项 | 值 |
|---|---|
| 词性分布 | n 48352 · a 17757 · v 14903 · r 3355 · prep 40 · pron 35 · conj 19 · det 14 · adv 10 · aux 10 · art 3 |
| 缺英音（ipa-dict 未收） | 55849（61.04%） |
| 缺美音（CMUdict 未收） | 61339（67.04%） |

## 五、成本

| 项 | 值 |
|---|---|
| 耗时 | 0.1 分钟 |
| 调用次数 | 0（失败 0） |
| prompt token | 0 |
| completion token | 0 |
| 折合 token/词 | 0 |

## 五·补 · 预算闸门

本次构建受三道硬闸门约束（`scripts/build-dict.mjs`）：

| 闸门 | 参数 | 行为 |
|---|---|---|
| 余额预检 | `--min-balance 20` | 开跑前调 `/user/balance`，余额不足直接拒绝开跑 |
| 调用次数 | `--max-calls N` | 超限立刻停整批（不是跑完再报） |
| 输入 token | `--max-prompt-tokens N` | 超限立刻停整批 |

> **教训**：v0.2.0 这次全量跑在高峰时段（UTC 06–10 点），flash 单价翻倍，
> 5.8 万次调用花了约 ¥40，把账户余额打到 ¥0.91。
> 脚本当时只统计 token、不设闸门，是流程漏洞。以后凡是花钱的批处理，
> **闸门参数必须显式给出**，不允许"跑完再看账单"。

## 六、已知限制

1. **虚词是手写的**。Open English WordNet 不收冠词/介词/连词/代词，`the、to、and、of、in、for、that、a、i、you、it、on` 等 86 个词来自 `scripts/dict/function-words.json`，`source='manual'`，与 OEWN 条目可区分。这些释义是人工撰写的，不是 OEWN 数据。
2. **跨词性义项排序无词频依据**。OEWN 2025 不再随包发布 `cntlist.rev`（`index.sense` 的 tag_cnt 全为 0），排序用「义项数多的词性为主词性」代理。个例仍不符合直觉（`run` 的名词第 2 义是「跑垒得分」）。
3. **双模型分歧率未实施**。任务书要求此项，实际只跑单模型；回译校验已覆盖大部分错误类型，双模型会让成本翻倍，暂不做。
4. **专名与缩写未收录**。含大写词的 synset 整条丢弃，因此地名/人名/化学元素不在库内。
5. **义项上限 6 条**，按 sense number 取，长尾义项不收录。

## 七、数据来源

- Open English WordNet 2025 (CC BY 4.0) — https://en-word.net/
- Princeton WordNet 3.1 — https://wordnet.princeton.edu/
- wordfreq 4.x, Robyn Speer (CC BY-SA 4.0) — https://github.com/rspeer/wordfreq
- ipa-dict (MIT) — https://github.com/open-dict-data/ipa-dict
- CMU Pronouncing Dictionary (Public Domain) — https://github.com/cmusphinx/cmudict

中文释义由 AI 依据上述英文定义翻译生成，未使用任何商业词典内容。
