"""Glide 宣传片配乐与音效：用 genny（纯合成，无采样、无 AI 音频模型）生成。

    python audio/compose.py          # 写出 audio/score.json 与 audio/sfx.json
    genny render audio/score.json    # -> public/audio/music.wav
    genny render audio/sfx.json      # -> public/audio/sfx/*.wav

或直接在 promo/ 下运行 `npm run audio`。

节拍网格与视频完全对齐：120 BPM，一拍 0.5 s = 15 帧（30 fps），一小节 2 s = 60 帧。
曲式（小节号从 1 开始）：
  1-2   前奏：玻璃铺底 + 上升噪声 + 渐强军鼓
  3-10  A 段：四踩底鼓、拍手、反拍开镲、八分贝斯、十六分琶音、弦乐和弦（Am F C G）
  11-18 B 段：加入主旋律与十六分闭镲
  19-20 间奏：抽掉底鼓，钟琴动机 + 上升噪声
  21-22 C 段：律动回归
  23-24 高潮：主旋律再现，F -> G 收束 + 军鼓滚奏
  25-27 尾声：C 大和弦落地、余响淡出
"""
from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
BPM = 120
TOTAL_BARS = 27
BEATS = TOTAL_BARS * 4

CYCLE = ["Am", "F", "C", "G"]
CHORD = {"Am": "A3,C4,E4", "F": "A3,C4,F4", "C": "G3,C4,E4", "G": "G3,B3,D4"}
ROOT = {"Am": ("A1", "A2"), "F": ("F1", "F2"), "C": ("C2", "C3"), "G": ("G1", "G2")}
ARP = {
    "Am": ["A4", "C5", "E5", "C5"],
    "F": ["F4", "A4", "C5", "A4"],
    "C": ["G4", "C5", "E5", "C5"],
    "G": ["G4", "B4", "D5", "B4"],
}


def beat(bar: int) -> int:
    """bar number (1-based) -> start beat."""
    return (bar - 1) * 4


def chords_of(bar: int) -> list[tuple[str, float]]:
    """(chord, beats) pairs for one bar."""
    if bar == 24:
        return [("F", 2), ("G", 2)]
    return [(CYCLE[(bar - 3) % 4], 4)]


class Line:
    """One instrument's steps string for the whole piece; rests are filled in automatically."""

    def __init__(self) -> None:
        self.tokens: list[str] = []
        self.pos = 0.0

    def rest_to(self, b: float) -> None:
        if b > self.pos + 1e-9:
            self.tokens.append(f"-:{b - self.pos:g}")
            self.pos = b

    def add(self, note: str, dur: float, vel: float | None = None) -> None:
        tok = f"{note}:{dur:g}"
        if vel is not None:
            tok += f"@{vel:g}"
        self.tokens.append(tok)
        self.pos += dur

    def raw(self, text: str, beats: float) -> None:
        self.tokens.append(text)
        self.pos += beats

    def text(self) -> str:
        return " ".join(self.tokens)


def groove_bars() -> list[int]:
    return list(range(3, 19)) + list(range(21, 25))


# ---------------------------------------------------------------- music parts
def strings() -> Line:
    ln = Line()
    for bar in range(3, 25):
        ln.rest_to(beat(bar))
        for ch, d in chords_of(bar):
            ln.add(f"[{CHORD[ch]}]", d)
    ln.rest_to(beat(25))
    ln.add("[G3,C4,E4,G4]", 6)
    return ln


def pad() -> Line:
    ln = Line()
    ln.add("[A3,C4,E4]", 4)
    ln.add("[G3,B3,D4]", 4)
    ln.rest_to(beat(19))
    ln.add("[A3,C4,E4,A4]", 4)
    ln.add("[A3,C4,F4,A4]", 4)
    ln.rest_to(beat(25))
    ln.add("[C4,E4,G4,D5]", 9)
    return ln


def bass() -> Line:
    ln = Line()
    for bar in groove_bars():
        ln.rest_to(beat(bar))
        for ch, d in chords_of(bar):
            lo, hi = ROOT[ch]
            for i in range(int(d * 2)):
                ln.add(hi if i % 4 == 3 else lo, 0.5, 0.95 if i % 2 == 0 else 0.75)
        if bar == 18:
            ln.rest_to(beat(19))
            ln.add("A1", 4, 0.7)
            ln.add("F1", 4, 0.7)
    ln.rest_to(beat(25))
    ln.add("C2", 6)
    return ln


def arp(bars: list[int]) -> Line:
    ln = Line()
    for bar in bars:
        ln.rest_to(beat(bar))
        for ch, d in chords_of(bar):
            pat = ARP[ch]
            for i in range(int(d * 4)):
                ln.add(pat[i % 4], 0.25, 0.9 if i % 4 == 0 else 0.7)
    return ln


def intro_arp() -> Line:
    ln = Line()
    for bar, ch in ((1, "Am"), (2, "G")):
        ln.rest_to(beat(bar))
        for i in range(16):
            ln.add(ARP[ch][i % 4], 0.25, round(0.55 + 0.02 * i, 2))
    return ln


LEAD_B = [
    "A4:.5 C5:.5 E5:1 D5:.5 C5:.5 E5:1",   # Am
    "F5:1.5 E5:.5 C5:1 A4:1",              # F
    "G4:.5 C5:.5 E5:1 G5:1 E5:1",          # C
    "D5:1.5 B4:.5 D5:1 G5:1",              # G
    "A5:1 G5:.5 E5:.5 A5:1 C6:1",          # Am
    "A5:1.5 G5:.5 F5:1 C5:1",              # F
    "E5:.5 G5:.5 C6:1 B5:.5 G5:.5 E5:1",   # C
    "D5:2 B4:1 -:1",                       # G
]
LEAD_PEAK = [
    "A5:1 C6:1 B5:.5 A5:.5 E5:1",          # Am
    "F5:1 A5:1 G5:1 B5:1",                 # F | G
]


def lead() -> Line:
    ln = Line()
    ln.rest_to(beat(11))
    ln.raw(" ".join(LEAD_B), 32)
    ln.rest_to(beat(23))
    ln.raw(" ".join(LEAD_PEAK), 8)
    ln.add("[G4,C5,E5]", 6)
    return ln


def bell() -> Line:
    ln = Line()
    ln.rest_to(beat(19))
    ln.raw("E5:1 A5:1 C6:1 B5:1 | A5:1.5 G5:.5 F5:1 C5:1", 8)
    ln.rest_to(beat(25))
    ln.add("[C5,E5,G5,C6]", 6, 0.7)
    return ln


def seq(inst: str, ln: Line, gain: float, **extra) -> dict:
    layer = {"type": "seq", "inst": inst, "step": 1, "steps": ln.text(), "gain": gain}
    layer.update(extra)
    return layer


def pattern(kind: str, steps: str, at_bar: int, bars: int, gain: float, **extra) -> dict:
    layer = {"type": "pattern", "kind": kind, "steps": steps, "at": beat(at_bar), "bars": bars, "gain": gain}
    layer.update(extra)
    return layer


def score() -> dict:
    layers: list[dict] = [
        seq("glass_pad", pad(), 0.32, params={"attack": 0.6, "release": 2.0}),
        seq("string_machine", strings(), 0.36),
        seq("bass", bass(), 0.8, legato=0.8, params={"cutoff": 950}),
        seq("synth_pluck", arp(groove_bars()), 0.3,
            params={"decay": 0.22, "bright": 0.9},
            fx=[{"type": "delay", "time": 0.375, "feedback": 0.28, "mix": 0.22}]),
        seq("synth_pluck", intro_arp(), 0.3,
            params={"decay": 0.2, "bright": 0.8},
            fx=[{"type": "sweep", "kind": "lowpass", "start": 350, "end": 5000, "q": 1.5},
                {"type": "delay", "time": 0.375, "feedback": 0.3, "mix": 0.25}]),
        seq("lead", lead(), 0.5,
            params={"cutoff": 2800},
            fx=[{"type": "chorus", "mix": 0.3},
                {"type": "delay", "time": 0.375, "feedback": 0.25, "mix": 0.18}]),
        seq("bell", bell(), 0.34, params={"bright": 0.6, "decay": 1.6}),
    ]

    four = "x---x---x---x---"
    # kicks
    layers += [
        pattern("kick909", four, 2, 1, 0.85),
        pattern("kick909", four, 3, 16, 1.0),
        pattern("kick909", four, 21, 4, 1.0),
        {"type": "drum", "kind": "kick", "at": beat(3), "gain": 0.9, "params": {"tune": 42, "decay": 1.0}},
        {"type": "drum", "kind": "kick", "at": beat(25), "gain": 1.0, "params": {"tune": 40, "decay": 1.4}},
    ]
    # claps / hats
    for start, n in ((3, 16), (21, 4)):
        layers += [
            pattern("clap", "----x-------x---", start, n, 0.62),
            pattern("openhat", "--x---x---x---x-", start, n, 0.22, params={"decay": 0.14}),
        ]
    for start, n in ((11, 8), (23, 2)):
        layers.append(pattern("hihat", "xoxoxoxoxoxoxoxo", start, n, 0.2, params={"tone": 7500}))
    # rolls and fills
    layers += [
        pattern("snare", "o---o---x-x-xxXX", 2, 1, 0.5),
        {"type": "pattern", "kind": "tom", "steps": "x-x-xxxx", "at": beat(18) + 2, "gain": 0.4,
         "params": {"tune": 140}},
        {"type": "pattern", "kind": "snare", "steps": "oooxxxxXXXXXXXXX", "step": 0.125,
         "at": beat(20) + 2, "gain": 0.45},
        {"type": "pattern", "kind": "snare", "steps": "oooxxxxXXXXXXXXX", "step": 0.125,
         "at": beat(24) + 2, "gain": 0.5},
    ]
    # crashes on every section downbeat
    for bar in (3, 7, 11, 15, 21, 23, 25):
        layers.append({"type": "drum", "kind": "crash", "at": beat(bar), "gain": 0.4,
                       "params": {"decay": 2.2 if bar == 25 else 1.5}})
    # risers
    layers += [
        {"type": "sfx", "kind": "riser", "at": 0, "gain": 0.3,
         "params": {"dur": 4.0, "start": 150, "end": 3200}},
        {"type": "sfx", "kind": "riser", "at": beat(19), "gain": 0.25,
         "params": {"dur": 4.0, "start": 200, "end": 3000}},
        {"type": "sfx", "kind": "riser", "at": beat(24) - 2, "gain": 0.22,
         "params": {"dur": 3.0, "start": 300, "end": 3500}},
    ]

    return {
        "out": "public/audio/music.wav",
        "bpm": BPM,
        "beats": BEATS,
        "tail": 0,
        "layers": layers,
        "fx": [
            {"type": "reverb", "mix": 0.15, "size": 0.55, "damp": 0.5},
            {"type": "compressor", "threshold": -16, "ratio": 2.5},
            {"type": "fade", "in": 0.0, "out": 3.0},
        ],
        "normalize": -1.0,
    }


# ---------------------------------------------------------------- transition sfx
def keyboard_burst(n: int, every: float) -> list[dict]:
    keys = ["normal", "normal", "normal", "space", "normal"]
    return [
        {"type": "sfx", "kind": "keyboard", "at": round(i * every + (0.012 if i % 3 == 1 else 0), 3),
         "gain": 0.8 if i % 4 else 1.0, "params": {"key": keys[i % len(keys)], "seed": 11 + i}}
        for i in range(n)
    ]


def sfx() -> dict:
    room = [{"type": "reverb", "mix": 0.12, "size": 0.35}]
    return {
        "out_dir": "public/audio/sfx",
        "normalize": -1.0,
        "sounds": [
            {"out": "whoosh.wav", "layers": [
                {"type": "sfx", "kind": "whoosh", "params": {"dur": 0.45, "low": 250, "high": 5200, "direction": "up"}}],
             "fx": room},
            {"out": "whoosh_down.wav", "layers": [
                {"type": "sfx", "kind": "whoosh", "params": {"dur": 0.5, "low": 200, "high": 4200, "direction": "down"}}],
             "fx": room},
            {"out": "swoosh.wav", "layers": [{"type": "sfx", "kind": "swoosh", "params": {"dur": 0.22}}], "fx": room},
            {"out": "impact.wav", "layers": [
                {"type": "drum", "kind": "kick", "params": {"tune": 38, "decay": 1.1, "punch": 1.0}},
                {"type": "sfx", "kind": "hit", "gain": 0.6, "params": {"dur": 0.35, "tone": 90, "crunch": 0.25}},
                {"type": "sfx", "kind": "whoosh", "gain": 0.4,
                 "params": {"dur": 0.6, "low": 150, "high": 2500, "direction": "down"}}],
             "fx": [{"type": "reverb", "mix": 0.25, "size": 0.8}]},
            {"out": "pop.wav", "layers": [
                {"type": "sfx", "kind": "pop", "params": {"freq": 720}},
                {"type": "sfx", "kind": "click", "gain": 0.3, "params": {"tone": 2600}}], "fx": room},
            {"out": "click.wav", "layers": [{"type": "sfx", "kind": "switch", "params": {"state": "on", "seed": 3}}]},
            {"out": "tick.wav", "layers": [{"type": "sfx", "kind": "click", "params": {"tone": 1800}}]},
            {"out": "page.wav", "layers": [{"type": "sfx", "kind": "paper", "params": {"action": "turn", "seed": 5}}],
             "fx": room},
            {"out": "flip.wav", "layers": [{"type": "sfx", "kind": "card", "params": {"action": "flip", "seed": 4}}],
             "fx": room},
            {"out": "typing.wav", "layers": keyboard_burst(14, 0.095), "fx": room},
            {"out": "chime.wav", "layers": [
                {"type": "seq", "inst": "bell", "steps": "E5:0.09 B5:0.5", "vel": 0.7,
                 "params": {"bright": 0.6, "decay": 1.2}}],
             "fx": [{"type": "reverb", "mix": 0.3, "size": 0.5}]},
            {"out": "sparkle.wav", "layers": [
                {"type": "sfx", "kind": "magic", "params": {"dur": 1.0, "density": 14, "freq": "C6"}}],
             "fx": [{"type": "reverb", "mix": 0.3, "size": 0.6}]},
        ],
    }


def main() -> None:
    (HERE / "score.json").write_text(json.dumps(score(), indent=1, ensure_ascii=False), encoding="utf-8")
    (HERE / "sfx.json").write_text(json.dumps(sfx(), indent=1, ensure_ascii=False), encoding="utf-8")
    print("wrote", HERE / "score.json", "and", HERE / "sfx.json")


if __name__ == "__main__":
    main()
