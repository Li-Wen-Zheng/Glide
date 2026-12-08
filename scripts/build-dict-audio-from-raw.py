#!/usr/bin/env python3
"""
从 out_all_raw.zip（Chatterbox Turbo 原始 WAV）后处理并组装 Glide 离线发音词包。

流程：
  1. 从 zip 读取 meta.jsonl（按 word 去重）与对应 24kHz mono 16-bit WAV；
  2. 裁静音（SIL_DB=-45 相对峰值，HEAD_KEEP=30ms，TAIL_KEEP=50ms，MIN_DUR=120ms，
     并在 >=120ms 有效发音后若出现 >=350ms 静音断层则截断尾部重复/残响）；
  3. 响度归一（目标 RMS -20 dBFS，峰值上限 -1 dBFS，增益限幅 [-6, +12] dB）；
  4. 按 batch 批量调用 ffmpeg-static 编码为 Ogg Opus 24kbps mono 24kHz；
  5. 写入 resources/dict-audio/dict_audio_v0.4.0.db（与 src/main/services/dictAudio.ts schema 一致），
     并更新 manifest.json、LICENSE、ATTRIBUTIONS.md、scripts/dict-audio-report.md。
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import wave
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent


def find_ffmpeg(explicit: str) -> str:
    if explicit:
        return explicit
    env = os.environ.get("FFMPEG_PATH", "").strip()
    if env and Path(env).exists():
        return env
    static_bin = ROOT / "node_modules" / "ffmpeg-static" / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    if static_bin.exists():
        return str(static_bin)
    return "ffmpeg"


def process_wav_bytes(raw: bytes) -> tuple[bytes, int, int, float, float, float]:
    """裁静音 + 响度归一，返回 (wav_bytes, sr, duration_ms, gain_db, peak_db, rms_db)."""
    with wave.open(io.BytesIO(raw), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        n = wf.getnframes()
        frames = wf.readframes(n)
    if ch != 1 or sw != 2:
        raise ValueError(f"只支持 mono 16-bit PCM，实际 ch={ch} sw={sw}")

    pcm = np.frombuffer(frames, dtype="<i2")
    if pcm.size == 0:
        raise ValueError("空音频")

    peak = int(np.max(np.abs(pcm.astype(np.int32))))
    if peak == 0:
        raise ValueError("全静音")

    peak_db = 20.0 * math.log10(peak / 32768.0)
    thr_amp = 32768.0 * (10.0 ** ((peak_db - 45.0) / 20.0))
    win = max(1, int(sr * 0.01))  # 10ms 窗

    pad_len = (-pcm.size) % win
    padded = np.abs(pcm.astype(np.float32))
    if pad_len:
        padded = np.pad(padded, (0, pad_len), mode="constant")
    means = padded.reshape(-1, win).mean(axis=1)
    active = means > thr_amp

    active_indices = np.flatnonzero(active)
    if active_indices.size == 0:
        first_idx = 0
        last_idx = active.size - 1
    else:
        first_idx = int(active_indices[0])
        last_idx = int(active_indices[-1])
        # 若首段 >=120ms 有效发音后出现 >=350ms 连续静音，截断后续重复词/残响（如 the/their/thing）
        sil_run = 0
        last_active_before_gap = first_idx
        for idx in range(first_idx, active.size):
            if active[idx]:
                if sil_run >= 35 and (last_active_before_gap - first_idx + 1) >= 12:
                    last_idx = last_active_before_gap
                    break
                sil_run = 0
                last_active_before_gap = idx
            else:
                sil_run += 1

    head_keep = int(0.03 * sr)
    tail_keep = int(0.05 * sr)
    min_samp = int(0.12 * sr)
    start = max(0, first_idx * win - head_keep)
    end = min(pcm.size, (last_idx + 1) * win + tail_keep)
    if end - start < min_samp:
        end = min(pcm.size, start + min_samp)
        if end - start < min_samp and start > 0:
            start = max(0, end - min_samp)

    trimmed = pcm[start:end].astype(np.float64)
    rms = float(np.sqrt(np.mean(trimmed * trimmed))) / 32768.0
    rms_db = 20.0 * math.log10(rms) if rms > 0 else -999.0
    t_peak = float(np.max(np.abs(trimmed))) / 32768.0
    t_peak_db = 20.0 * math.log10(t_peak) if t_peak > 0 else -999.0

    gain_db = max(-6.0, min(12.0, -20.0 - rms_db))
    if t_peak_db + gain_db > -1.0:
        gain_db -= t_peak_db + gain_db + 1.0

    factor = 10.0 ** (gain_db / 20.0)
    scaled = np.clip(np.rint(trimmed * factor), -32768, 32767).astype("<i2")

    out_rms = float(np.sqrt(np.mean(scaled.astype(np.float64) ** 2))) / 32768.0
    out_peak = float(np.max(np.abs(scaled.astype(np.int32)))) / 32768.0
    out_rms_db = 20.0 * math.log10(out_rms) if out_rms > 0 else -999.0
    out_peak_db = 20.0 * math.log10(out_peak) if out_peak > 0 else -999.0

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(scaled.tobytes())

    duration_ms = round(scaled.size / sr * 1000)
    return buf.getvalue(), sr, duration_ms, gain_db, out_peak_db, out_rms_db


def encode_batch(ffmpeg: str, tmp_root: Path, batch_idx: int, items: list[tuple[int, bytes]]) -> list[tuple[int, bytes]]:
    bdir = tmp_root / f"b_{batch_idx}"
    bdir.mkdir(parents=True, exist_ok=True)
    try:
        cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y"]
        in_paths: list[Path] = []
        out_paths: list[tuple[int, Path]] = []
        for idx, (row_idx, wav_bytes) in enumerate(items):
            inp = bdir / f"{idx}.wav"
            outp = bdir / f"{idx}.opus"
            inp.write_bytes(wav_bytes)
            in_paths.append(inp)
            out_paths.append((row_idx, outp))
            cmd += ["-i", str(inp)]
        for idx, (_, outp) in enumerate(out_paths):
            cmd += [
                "-map", f"{idx}:a",
                "-ac", "1",
                "-ar", "24000",
                "-c:a", "libopus",
                "-b:a", "24k",
                "-application", "audio",
                "-frame_duration", "20",
                "-map_metadata", "-1",
                "-fflags", "+bitexact",
                str(outp),
            ]
        proc = subprocess.run(cmd, capture_output=True)
        if proc.returncode != 0:
            raise RuntimeError(f"ffmpeg batch {batch_idx} failed ({proc.returncode}): {proc.stderr.decode('utf-8', 'replace')[:400]}")
        return [(row_idx, outp.read_bytes()) for row_idx, outp in out_paths]
    finally:
        shutil.rmtree(bdir, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--zip", default=str(ROOT / "out_all_raw.zip"))
    parser.add_argument("--dict", default=str(ROOT / "resources" / "dict" / "dict_v0.3.0.db"))
    parser.add_argument("--out", default=str(ROOT / "resources" / "dict-audio"))
    parser.add_argument("--version", default="v0.4.0")
    parser.add_argument("--ffmpeg", default="")
    parser.add_argument("--jobs", type=int, default=8)
    parser.add_argument("--batch", type=int, default=64)
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    zip_path = Path(args.zip)
    dict_path = Path(args.dict)
    out_dir = Path(args.out)
    ffmpeg = find_ffmpeg(args.ffmpeg)

    if not zip_path.exists():
        raise FileNotFoundError(f"找不到音频压缩包: {zip_path}")
    if not dict_path.exists():
        raise FileNotFoundError(f"找不到词库: {dict_path}")

    subprocess.run([ffmpeg, "-version"], check=True, capture_output=True)
    print(f"[audio-build] ffmpeg: {ffmpeg}")

    # 读取词库音标与词频
    dconn = sqlite3.connect(str(dict_path))
    dict_rows = dconn.execute(
        "SELECT lemma, phonetic_us, freq_rank, dict_version FROM dict_entry"
    ).fetchall()
    dconn.close()
    dict_info: dict[str, tuple[str | None, int | None]] = {}
    dict_version = "v0.3.0"
    for lemma, us, rank, dv in dict_rows:
        dict_info[lemma] = (us, rank)
        if dv:
            dict_version = dv
    m = re.search(r"v\d+\.\d+\.\d+", dict_path.name)
    if m:
        dict_version = m.group(0)

    t0 = time.time()
    z = zipfile.ZipFile(zip_path, "r")
    names = set(z.namelist())
    meta_lines = z.read("out_all/meta.jsonl").decode("utf-8").splitlines()

    entries: list[tuple[str, str]] = []
    seen: set[str] = set()
    skipped_missing_wav = 0
    for line in meta_lines:
        if not line.strip():
            continue
        r = json.loads(line)
        word = r.get("word", "").strip()
        if not word or word in seen:
            continue
        seen.add(word)
        zname = "out_all/" + r["file"]
        if zname not in names:
            skipped_missing_wav += 1
            continue
        entries.append((word, zname))

    if args.limit > 0:
        entries = entries[: args.limit]

    print(f"[audio-build] zip 待处理词数: {len(entries)} (meta 缺 wav: {skipped_missing_wav})")

    # 主线程顺序从 zip 解压并做 numpy 后处理，batch 交给多线程 ffmpeg 编码
    tmp_root = Path(tempfile.mkdtemp(prefix="glide_opus_"))
    results: list[dict] = [None] * len(entries)  # type: ignore
    failures: list[tuple[str, str]] = []

    try:
        futures = {}
        current_batch: list[tuple[int, bytes]] = []
        batch_idx = 0

        with ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
            for idx, (word, zname) in enumerate(entries):
                try:
                    raw_wav = z.read(zname)
                    wav_bytes, sr, dur_ms, gain_db, peak_db, rms_db = process_wav_bytes(raw_wav)
                    phonetic, rank = dict_info.get(word, (None, None))
                    results[idx] = {
                        "word": word,
                        "duration_ms": dur_ms,
                        "phonetic": phonetic,
                        "rank": rank,
                        "gain_db": gain_db,
                        "peak_db": peak_db,
                        "rms_db": rms_db,
                        "opus": b"",
                    }
                    current_batch.append((idx, wav_bytes))
                except Exception as exc:
                    failures.append((word, str(exc)))
                    continue

                if len(current_batch) >= args.batch:
                    fut = pool.submit(encode_batch, ffmpeg, tmp_root, batch_idx, current_batch)
                    futures[fut] = batch_idx
                    batch_idx += 1
                    current_batch = []

                if (idx + 1) % 5000 == 0:
                    print(f"[audio-build] 已预处理 {idx + 1}/{len(entries)} ({time.time() - t0:.1f}s)")

            if current_batch:
                fut = pool.submit(encode_batch, ffmpeg, tmp_root, batch_idx, current_batch)
                futures[fut] = batch_idx

            completed_batches = 0
            total_batches = len(futures)
            for fut in as_completed(futures):
                for row_idx, opus_bytes in fut.result():
                    results[row_idx]["opus"] = opus_bytes
                completed_batches += 1
                if completed_batches % 50 == 0 or completed_batches == total_batches:
                    print(f"[audio-build] ffmpeg 编码批次 {completed_batches}/{total_batches} ({time.time() - t0:.1f}s)")
    finally:
        z.close()
        shutil.rmtree(tmp_root, ignore_errors=True)

    valid_rows = [r for r in results if r is not None and r["opus"]]
    print(f"[audio-build] 编码完成: 成功 {len(valid_rows)}, 失败 {len(failures)}, 总耗时 {time.time() - t0:.1f}s")

    # 写入 SQLite 词包
    out_dir.mkdir(parents=True, exist_ok=True)
    db_file = out_dir / f"dict_audio_{args.version}.db"
    if db_file.exists():
        db_file.unlink()

    conn = sqlite3.connect(str(db_file))
    try:
        conn.execute("PRAGMA journal_mode = OFF")
        conn.execute("PRAGMA synchronous = OFF")
        conn.executescript(
            """
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE audio (
              word        TEXT PRIMARY KEY,
              opus        BLOB NOT NULL,
              mime        TEXT NOT NULL,
              duration_ms INTEGER NOT NULL,
              phonetic    TEXT,
              voice       TEXT NOT NULL,
              engine      TEXT NOT NULL,
              license     TEXT NOT NULL
            );
            """
        )
        conn.execute("BEGIN")
        conn.executemany(
            "INSERT OR REPLACE INTO audio (word, opus, mime, duration_ms, phonetic, voice, engine, license) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    r["word"],
                    r["opus"],
                    "audio/ogg",
                    r["duration_ms"],
                    r["phonetic"],
                    "chatterbox-turbo-default",
                    "chatterbox-turbo",
                    "MIT",
                )
                for r in valid_rows
            ],
        )
        audio_bytes = sum(len(r["opus"]) for r in valid_rows)
        created_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        meta = {
            "format": "glide-dict-audio",
            "pack_version": args.version,
            "dict_version": dict_version,
            "engine": "chatterbox-turbo",
            "voice": "chatterbox-turbo-default",
            "sample_rate": "24000",
            "codec": "opus",
            "bitrate": "24k",
            "license": "MIT",
            "words": str(len(valid_rows)),
            "audio_bytes": str(audio_bytes),
            "created_at": created_at,
        }
        conn.executemany(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
            list(meta.items()),
        )
        conn.commit()
    finally:
        conn.close()

    db_bytes = db_file.stat().st_size
    sha256 = hashlib.sha256(db_file.read_bytes()).hexdigest()
    durations = sorted(r["duration_ms"] for r in valid_rows)
    q = lambda p: durations[min(len(durations) - 1, int(len(durations) * p))] if durations else 0
    avg_dur = round(sum(durations) / len(durations)) if durations else 0

    manifest = {
        "format": "glide-dict-audio",
        "packVersion": args.version,
        "dictVersion": dict_version,
        "dictFile": dict_path.name,
        "words": len(valid_rows),
        "bytes": db_bytes,
        "sha256": sha256,
        "engine": "chatterbox-turbo",
        "voice": "chatterbox-turbo-default",
        "codec": "opus",
        "sampleRate": 24000,
        "bitrate": "24k",
        "license": "MIT",
        "durationMs": {
            "p50": q(0.5),
            "p90": q(0.9),
            "p99": q(0.99),
            "avg": avg_dur,
            "max": durations[-1] if durations else 0,
        },
        "generatedAt": created_at,
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    (out_dir / "LICENSE").write_text(
        f"""本词包（dict_audio_{args.version}.db）是 Glide 的离线发音资源，由 Chatterbox Turbo 合成。

- 合成模型：Chatterbox Turbo（MIT）https://github.com/resemble-ai/chatterbox
- 词表与音标：Open English WordNet 2025（CC BY 4.0）、ipa-dict（MIT）
- 词频排序：wordfreq（CC BY-SA 4.0）

合成音频为上述模型的输出，随本项目按 MIT 许可分发；不再单独授予其它权利。
""",
        encoding="utf-8",
    )

    (out_dir / "ATTRIBUTIONS.md").write_text(
        f"""# 词包来源与许可

| 数据/模型 | 用途 | 许可 | 出处 |
|---|---|---|---|
| Chatterbox Turbo | 语音合成 | MIT | https://github.com/resemble-ai/chatterbox |
| Open English WordNet 2025 | 词表、英文定义 | CC BY 4.0 | https://en-word.net |
| ipa-dict | 英美音标 | MIT | https://github.com/open-dict-data/ipa-dict |
| wordfreq | 词频排序 | CC BY-SA 4.0 | https://github.com/rspeer/wordfreq |

本目录的 `dict_audio_{args.version}.db` 由 `scripts/build-dict-audio-from-raw.py` 从预生成 WAV 后处理组装，未使用任何商业词典音频。
""",
        encoding="utf-8",
    )

    single_count = sum(1 for lemma in dict_info if " " not in lemma)
    min_gain = min(r["gain_db"] for r in valid_rows) if valid_rows else 0.0
    max_gain = max(r["gain_db"] for r in valid_rows) if valid_rows else 0.0
    report_lines = [
        f"# 词包构建报告 · {args.version}",
        "",
        f"> 生成时间 {datetime.now().strftime('%Y/%m/%d %H:%M:%S')} · chatterbox-turbo · jobs={args.jobs}",
        f"> 命令 `python scripts/build-dict-audio-from-raw.py --jobs {args.jobs}`",
        "",
        "## 产物",
        "",
        "| 项 | 值 |",
        "|---|---|",
        f"| 词包 | `resources/dict-audio/dict_audio_{args.version}.db` |",
        f"| 词数 | **{len(valid_rows)}** |",
        f"| 数据库体积 | **{db_bytes / 1024 / 1024:.1f} MB**（Opus 24kbps mono 24kHz，纯音频 {audio_bytes / 1024 / 1024:.1f} MB） |",
        f"| 单词语音 p50 / p90 / p99 / max | {q(0.5)} / {q(0.9)} / {q(0.99)} / {durations[-1] if durations else 0} ms |",
        f"| 平均时长 | {avg_dur} ms |",
        f"| sha256 | `{sha256}` |",
        "",
        "## 覆盖",
        "",
        "| 项 | 值 |",
        "|---|---|",
        f"| 词库总词条 / 单词 | {len(dict_info)} / {single_count} |",
        f"| 已写入 | {len(valid_rows)} |",
        f"| 失败 | {len(failures)} |",
        f"| 增益范围 | {min_gain:.1f} … {max_gain:.1f} dB（目标 RMS -20 dBFS，峰值上限 -1 dBFS） |",
        "",
    ]
    if failures:
        report_lines += ["## 失败条目", ""] + [f"- {w}：{err}" for w, err in failures[:50]] + [""]
    (ROOT / "scripts" / "dict-audio-report.md").write_text("\n".join(report_lines), encoding="utf-8")

    print(f"[audio-build] 产物: {db_file} ({db_bytes / 1024 / 1024:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
