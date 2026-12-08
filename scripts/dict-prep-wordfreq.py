#!/usr/bin/env python3
"""导出 wordfreq 词频原始表（开发期一次性工具，产物进 .cache，不进仓库）。

为什么要用 Python：wordfreq 的语料数据是 msgpack 格式，Node 侧解析成本高。
本脚本只做一件事——把 wordfreq 的英语词表按 zipf 频次导出成 TSV，
词形归并/词元化由 build-dict.mjs 统一处理（避免两套形态学逻辑）。

用法：
  python -m pip install wordfreq
  python scripts/dict-prep-wordfreq.py                 # 默认 top 80000
  python scripts/dict-prep-wordfreq.py --top 120000

数据来源与许可：
  wordfreq 4.x, Robyn Speer, CC BY-SA 4.0
  https://github.com/rspeer/wordfreq
"""
import argparse
import pathlib
import re
import sys

try:
    from wordfreq import top_n_list, zipf_frequency
except ImportError:
    sys.exit("缺少 wordfreq：python -m pip install wordfreq")

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "scripts" / ".cache" / "freq-raw.tsv"

# 只保留纯字母（允许内部连字符/撇号）的小写词，滤掉数字、符号、多词短语。
# 单字母词（a / i）必须保留：wordfreq 的 top_n_list 里它们排名很前，
# 旧正则要求「首尾都是字母且至少 2 字符」，把 a / i 漏掉了，词库里就少了两个最常用的词。
WORD_RE = re.compile(r"^[a-z](?:[a-z'\-]*[a-z])?$")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--top", type=int, default=80000)
    ap.add_argument("--out", default=str(OUT))
    args = ap.parse_args()

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)

    rows = 0
    with out.open("w", encoding="utf-8", newline="\n") as f:
        f.write("# word\tzipf\twordfreq-4.x\tCC BY-SA 4.0\n")
        for word in top_n_list("en", args.top):
            if not WORD_RE.match(word):
                continue
            zipf = zipf_frequency(word, "en")
            if zipf <= 0:
                continue
            f.write(f"{word}\t{zipf:.2f}\n")
            rows += 1

    print(f"写出 {rows} 条 → {out}")


if __name__ == "__main__":
    main()
