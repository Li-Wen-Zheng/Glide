"""生成 AYreader 应用图标（可重复执行，只依赖 Pillow）。

用法：
    python scripts/make-icon.py                  # 默认：纯白书页
    python scripts/make-icon.py --variant=gold   # 白书 + 极细金色书脊线（可选）

输出（--variant=plain，默认）：
    build/icon.png            1024×1024 应用图标（圆角外透明）
    build/icon.ico            16/20/24/32/40/48/64/128/256 多尺寸 Windows 图标
    build/icon-preview.png    16/32/48/256 四宫格预览（透明底，便于目检）
--variant=gold 时输出 build/icon-gold.*，不覆盖默认图标。

设计：
    深墨圆角方块（#151922 → #10141b 纵向渐变，顶部极淡高光 + 1px 内侧高光）；
    纯白书页（渐变中点即 #F7F1E4）居中偏上展开，带底部页厚、中心书脊阴影、
    下方柔和投影和一圈极淡暖光。只有左页参与绘制，右页由左页水平翻转合成，
    因此左右严格镜像（逐像素 0 误差）。

    先按 4× 超采样在 4096 画布上绘制，再 LANCZOS 缩到目标尺寸；16~40 的小尺寸
    使用略深中心缺口的“小尺寸版”几何，保证 16px 下仍能读出是一本打开的书。
"""

from __future__ import annotations

import argparse
import math
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"

SIZE = 1024
SS = 4  # 超采样倍数
S = SIZE * SS
CX = SIZE / 2

RADIUS = 224  # 圆角半径（1024 坐标系）

# 深墨背景
INK_TOP = (0x15, 0x19, 0x22)  # #151922
INK_BOTTOM = (0x10, 0x14, 0x1B)  # #10141b

# 书页 / 页厚 / 金色（PAPER_TOP 与 PAPER_BOTTOM 的渐变中点即 #F7F1E4）
PAPER_TOP = (0xFC, 0xF8, 0xEF)
PAPER_BOTTOM = (0xF2, 0xEA, 0xDA)
PAPER_LIGHT = (0xFF, 0xFD, 0xF7)
PAGE_THICK_TOP = (0xDF, 0xD4, 0xC0)
PAGE_THICK_BOTTOM = (0xB7, 0xA9, 0x91)
GOLD = (0xD9, 0xA4, 0x41)  # #d9a441，与应用内 --gold 一致

ICO_SIZES = [(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)]
PREVIEW_SIZES = [16, 32, 48, 256]
SMALL_HINT_BELOW = 48  # 小于该边长的 ICO 帧使用小尺寸版几何


@dataclass(frozen=True)
class Geometry:
    """1024 坐标系下的书本几何（只描述左页，右页镜像）。"""

    outer_x: float = 205.0  # 书外沿，书总宽 614 ≈ 画面 60%
    outer_top_y: float = 336.0
    inner_top_x: float = CX - 26.0  # 中心缺口半宽
    inner_top_y: float = 416.0
    inner_bottom_x: float = CX - 26.0
    inner_bottom_y: float = 620.0
    outer_bottom_y: float = 622.0
    top_curve: tuple[tuple[float, float], tuple[float, float]] = ((330.0, 336.0), (460.0, 362.0))
    bottom_curve: tuple[tuple[float, float], tuple[float, float]] = ((430.0, 638.0), (300.0, 634.0))
    corner_top_r: float = 30.0
    corner_bottom_r: float = 22.0
    corner_inner_top_r: float = 9.0
    page_thick: float = 16.0  # 页厚（底部浅褐灰层）


GEOMETRY = Geometry()
# 小尺寸（16~40）：中心缺口更深、缝更宽，缩到 16px 后仍能看出是打开的书
GEOMETRY_SMALL = Geometry(
    inner_top_x=CX - 30.0,
    inner_bottom_x=CX - 30.0,
    inner_top_y=456.0,
    top_curve=((300.0, 336.0), (430.0, 384.0)),
)


# --------------------------------------------------------------------------- #
# 基础工具
# --------------------------------------------------------------------------- #


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _mix(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return tuple(int(round(_lerp(a, b, t))) for a, b in zip(c1, c2))


def _smoothstep(t: float) -> float:
    t = 0.0 if t < 0.0 else 1.0 if t > 1.0 else t
    return t * t * (3.0 - 2.0 * t)


def _sc(p: tuple[float, float]) -> tuple[float, float]:
    return (p[0] * SS, p[1] * SS)


def _bezier(p0, c1, c2, p1, steps: int = 72) -> list[tuple[float, float]]:
    pts = []
    for i in range(steps + 1):
        t = i / steps
        u = 1.0 - t
        pts.append(
            (
                u**3 * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t**3 * p1[0],
                u**3 * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t**3 * p1[1],
            )
        )
    return pts


def _quad(p0, c, p1, steps: int = 36) -> list[tuple[float, float]]:
    pts = []
    for i in range(steps + 1):
        t = i / steps
        u = 1.0 - t
        pts.append(
            (
                u * u * p0[0] + 2 * u * t * c[0] + t * t * p1[0],
                u * u * p0[1] + 2 * u * t * c[1] + t * t * p1[1],
            )
        )
    return pts


def _line(p0, p1, steps: int = 8) -> list[tuple[float, float]]:
    return [(_lerp(p0[0], p1[0], i / steps), _lerp(p0[1], p1[1], i / steps)) for i in range(steps + 1)]


def _add(a, b):
    return (a[0] + b[0], a[1] + b[1])


def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1])


def _mul(v, k):
    return (v[0] * k, v[1] * k)


def _unit(v):
    n = math.hypot(v[0], v[1]) or 1.0
    return (v[0] / n, v[1] / n)


def _vertical_gradient(top: tuple[int, int, int], bottom: tuple[int, int, int], smooth: bool = True) -> Image.Image:
    """y=0 → y=SIZE 的纵向渐变，返回 4096² RGBA。"""
    strip = Image.new("RGBA", (1, S))
    px = strip.load()
    for y in range(S):
        t = y / (S - 1)
        if smooth:
            t = _smoothstep(t)
        px[0, y] = _mix(top, bottom, t) + (255,)
    return strip.resize((S, S), Image.BILINEAR)


def _band_gradient(
    start: tuple[int, int, int, int],
    end: tuple[int, int, int, int],
    lo: float,
    hi: float,
    horizontal: bool,
) -> Image.Image:
    """lo→hi 的线性渐变（两端外取端点色），返回 4096² RGBA。"""
    strip = Image.new("RGBA", (S, 1) if horizontal else (1, S))
    px = strip.load()
    for i in range(S):
        t = _smoothstep((i / SS - lo) / (hi - lo))
        rgba = tuple(int(round(_lerp(a, b, t))) for a, b in zip(start, end))
        if horizontal:
            px[i, 0] = rgba
        else:
            px[0, i] = rgba
    return strip.resize((S, S), Image.BILINEAR)


def _radial_glow(
    color: tuple[int, int, int],
    center: tuple[float, float],
    radii: tuple[float, float],
    max_alpha: int,
    power: float = 2.2,
) -> Image.Image:
    """椭圆径向光晕（中心最亮、边缘透明），返回 4096² RGBA。"""
    n = 256
    alpha = Image.new("L", (n, n), 0)
    px = alpha.load()
    for y in range(n):
        fy = (y + 0.5) / n * SIZE
        for x in range(n):
            fx = (x + 0.5) / n * SIZE
            d = math.hypot((fx - center[0]) / radii[0], (fy - center[1]) / radii[1])
            if d < 1.0:
                px[x, y] = int(round(max_alpha * (1.0 - d) ** power))
    alpha = alpha.resize((S, S), Image.BICUBIC)
    layer = Image.new("RGBA", (S, S), color + (0,))
    layer.putalpha(alpha)
    return layer


def _vignette(center: tuple[float, float], radii: tuple[float, float], inner: float, max_alpha: int) -> Image.Image:
    """四角轻微压暗，返回 4096² RGBA。"""
    n = 256
    alpha = Image.new("L", (n, n), 0)
    px = alpha.load()
    for y in range(n):
        fy = (y + 0.5) / n * SIZE
        for x in range(n):
            fx = (x + 0.5) / n * SIZE
            d = math.hypot((fx - center[0]) / radii[0], (fy - center[1]) / radii[1])
            px[x, y] = int(round(max_alpha * _smoothstep((d - inner) / (1.0 - inner))))
    alpha = alpha.resize((S, S), Image.BICUBIC)
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    layer.putalpha(alpha)
    return layer


def _mask(points: list[tuple[float, float]]) -> Image.Image:
    """1024 坐标多边形 → 4096² L 蒙版。"""
    img = Image.new("L", (S, S), 0)
    ImageDraw.Draw(img).polygon([_sc(p) for p in points], fill=255)
    return img


def _colorize(color: tuple[int, int, int], alpha: Image.Image) -> Image.Image:
    layer = Image.new("RGBA", (S, S), color + (0,))
    layer.putalpha(alpha)
    return layer


def _masked(img: Image.Image, alpha: Image.Image) -> Image.Image:
    out = img.copy()
    out.putalpha(ImageChops.multiply(img.getchannel("A"), alpha))
    return out


# --------------------------------------------------------------------------- #
# 书本轮廓：只定义左页，右页镜像
# --------------------------------------------------------------------------- #


def left_page_outline(geo: Geometry) -> tuple[list[tuple[float, float]], list[tuple[float, float]]]:
    """左页轮廓（顺时针）：外上圆角 → 上边缘 → 内上圆角 → 竖直书脊边 → 下边缘 → 外下圆角 → 竖直外沿。

    返回 (闭合轮廓点列, 上边缘点列)；上边缘点列用于受光细节。"""
    a = (geo.outer_x, geo.outer_top_y)
    b = (geo.inner_top_x, geo.inner_top_y)
    c = (geo.inner_bottom_x, geo.inner_bottom_y)
    d = (geo.outer_x, geo.outer_bottom_y)

    d_in_a = (0.0, -1.0)  # 沿外沿向上到达 a
    d_out_a = _unit(_sub(geo.top_curve[0], a))  # 从 a 进入上边缘
    d_in_b = _unit(_sub(b, geo.top_curve[1]))  # 沿上边缘到达内上角 b
    d_out_b = (0.0, 1.0)  # 从 b 沿书脊边竖直向下
    d_in_d = _unit(_sub(d, geo.bottom_curve[1]))  # 沿下边缘到达 d
    d_out_d = (0.0, -1.0)  # 从 d 沿外沿向上

    a_in = _sub(a, _mul(d_in_a, geo.corner_top_r))
    a_out = _add(a, _mul(d_out_a, geo.corner_top_r))
    b_in = _sub(b, _mul(d_in_b, geo.corner_inner_top_r))
    b_out = _add(b, _mul(d_out_b, geo.corner_inner_top_r))
    d_in = _sub(d, _mul(d_in_d, geo.corner_bottom_r))
    d_out = _add(d, _mul(d_out_d, geo.corner_bottom_r))

    shift = _sub(a_out, a)
    top = _bezier(a_out, _add(geo.top_curve[0], shift), geo.top_curve[1], b_in)
    corner_inner_top = _quad(b_in, b, b_out, steps=16)
    inner = _line(b_out, c)  # 竖直书脊边
    bottom = _bezier(c, geo.bottom_curve[0], geo.bottom_curve[1], d_in)
    corner_top = _quad(a_in, a, a_out, steps=24)
    corner_bottom = _quad(d_in, d, d_out, steps=20)

    # 闭合边：d_out → a_in 为竖直外沿
    pts = corner_top + top[1:] + corner_inner_top[1:] + inner[1:] + bottom[1:] + corner_bottom[1:]
    rim = corner_top + top[1:] + corner_inner_top[1:]
    return pts, rim


# --------------------------------------------------------------------------- #
# 渲染
# --------------------------------------------------------------------------- #


def render_background() -> Image.Image:
    bg = _vertical_gradient(INK_TOP, INK_BOTTOM, smooth=False)

    # 顶部极淡高光
    bg.alpha_composite(
        _radial_glow((255, 255, 255), center=(CX, -40.0), radii=(560.0, 330.0), max_alpha=20, power=2.0)
    )
    # 书本背后的暖色微光，让书从深墨上浮起来
    bg.alpha_composite(
        _radial_glow((247, 241, 228), center=(CX, 470.0), radii=(430.0, 300.0), max_alpha=12, power=2.6)
    )
    # 四角轻微压暗
    bg.alpha_composite(_vignette(center=(CX, 500.0), radii=(760.0, 760.0), inner=0.5, max_alpha=30))

    # 1px 内侧高光（顶部亮、向下渐隐）
    ring = Image.new("L", (S, S), 0)
    ImageDraw.Draw(ring).rounded_rectangle(
        (4, 4, S - 5, S - 5), radius=RADIUS * SS - 4, outline=255, width=4
    )
    fade = Image.new("L", (1, S))
    fade_px = fade.load()
    for y in range(S):
        fade_px[0, y] = int(round(_lerp(34.0, 9.0, y / (S - 1))))
    fade = fade.resize((S, S), Image.BILINEAR)
    bg.alpha_composite(_colorize((255, 255, 255), ImageChops.multiply(ring, fade)))
    return bg


def render_left_page(geo: Geometry) -> Image.Image:
    """左页：页厚 + 纸面 + 书脊阴影 + 上边缘受光。返回整幅 4096² 图层（右半透明）。"""
    outline, rim_edge = left_page_outline(geo)
    page_mask = _mask(outline)
    thick_mask = _mask([(x, y + geo.page_thick) for x, y in outline])

    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    # 页厚：底部浅褐灰层
    thick_grad = _band_gradient(
        PAGE_THICK_TOP + (255,),
        PAGE_THICK_BOTTOM + (255,),
        geo.inner_bottom_y - 4,
        geo.inner_bottom_y + geo.page_thick + 8,
        False,
    )
    layer.alpha_composite(_masked(thick_grad, thick_mask))
    # 书脊底座：两页之间的页厚在底部连成一体（只画左半，右半由镜像补全）
    bridge_pts = [
        (geo.inner_bottom_x, geo.inner_bottom_y),
        (CX, geo.inner_bottom_y),
        (CX, geo.inner_bottom_y + geo.page_thick),
        (geo.inner_bottom_x, geo.inner_bottom_y + geo.page_thick),
    ]
    bridge_mask = _mask(bridge_pts)
    layer.alpha_composite(_masked(thick_grad, bridge_mask))
    fold = _band_gradient(
        (43, 34, 23, 0), (43, 34, 23, 60), CX - 18, CX, horizontal=True
    ).filter(ImageFilter.GaussianBlur(10))
    layer.alpha_composite(_masked(fold, bridge_mask))
    # 纸面：上亮下暖的极淡渐变
    paper = _vertical_gradient(PAPER_TOP, PAPER_BOTTOM, smooth=True)
    layer.alpha_composite(_masked(paper, page_mask))
    # 中心书脊阴影：越靠内越暗，形成柔和的书脊凹槽
    gutter = _band_gradient(
        (43, 34, 23, 0),
        (43, 34, 23, 95),
        CX - 88,
        CX - 30,
        horizontal=True,
    ).filter(ImageFilter.GaussianBlur(28))
    layer.alpha_composite(_masked(gutter, page_mask))
    # 上边缘受光：一条很细的内侧亮边
    rim = Image.new("L", (S, S), 0)
    ImageDraw.Draw(rim).line([_sc(p) for p in rim_edge], fill=120, width=3 * SS, joint="curve")
    rim = rim.filter(ImageFilter.GaussianBlur(1.5 * SS))
    layer.alpha_composite(_colorize(PAPER_LIGHT, ImageChops.multiply(rim, page_mask)))
    return layer


def render_book(geo: Geometry, variant: str) -> Image.Image:
    left = render_left_page(geo)
    right = left.transpose(Image.FLIP_LEFT_RIGHT)  # 严格镜像
    book = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    book.alpha_composite(left)
    book.alpha_composite(right)
    if variant == "gold":
        gold = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        ImageDraw.Draw(gold).rounded_rectangle(
            (CX * SS - 2.5, (geo.inner_top_y + 14) * SS, CX * SS + 2.5, (geo.inner_bottom_y + geo.page_thick - 4) * SS),
            radius=2.5,
            fill=GOLD + (232,),
        )
        book.alpha_composite(gold)
    return book


def render_shadow(book: Image.Image) -> Image.Image:
    alpha = book.getchannel("A")
    res = Image.new("L", (S, S), 0)
    for offset, blur, strength in ((28 * SS, 34 * SS, 190), (9 * SS, 12 * SS, 110)):
        shifted = Image.new("L", (S, S), 0)
        shifted.paste(alpha, (0, offset))
        blurred = shifted.filter(ImageFilter.GaussianBlur(blur))
        res = ImageChops.lighter(res, blurred.point(lambda v, k=strength: int(v * k / 255)))
    return _colorize((5, 7, 10), res)


def render_halo(book: Image.Image) -> Image.Image:
    """书页外缘一圈极淡暖光，让书本从深墨背景上浮起来。"""
    alpha = book.getchannel("A").filter(ImageFilter.GaussianBlur(30 * SS))
    return _colorize((247, 241, 228), alpha.point(lambda v: int(v * 15 / 255)))


def render_master(geo: Geometry, variant: str) -> Image.Image:
    bg = render_background()
    book = render_book(geo, variant)
    bg.alpha_composite(render_shadow(book))
    bg.alpha_composite(render_halo(book))
    bg.alpha_composite(book)

    # 圆角方块蒙版（角落透明）
    square = Image.new("L", (S, S), 0)
    ImageDraw.Draw(square).rounded_rectangle((0, 0, S - 1, S - 1), radius=RADIUS * SS, fill=255)
    bg.putalpha(ImageChops.multiply(bg.getchannel("A"), square))
    return bg


# --------------------------------------------------------------------------- #
# 输出与校验
# --------------------------------------------------------------------------- #


def build_preview(images: dict[int, Image.Image]) -> Image.Image:
    cell, gap, margin = 288, 16, 24
    span = margin * 2 + cell * 2 + gap
    canvas = Image.new("RGBA", (span, span), (0, 0, 0, 0))
    slots = [
        (margin, margin),
        (margin + cell + gap, margin),
        (margin, margin + cell + gap),
        (margin + cell + gap, margin + cell + gap),
    ]
    for size, (x, y) in zip(PREVIEW_SIZES, slots):
        im = images[size]
        canvas.alpha_composite(im, (x + (cell - size) // 2, y + (cell - size) // 2))
    return canvas


def _check_symmetry(icon: Image.Image) -> str:
    diff = ImageChops.difference(icon, icon.transpose(Image.FLIP_LEFT_RIGHT))
    box = diff.getbbox()
    if box is None:
        return "exact (0 diff)"
    hist = diff.getchannel("R").histogram()
    return f"NOT exact (diff bbox={box}, nonzero red px={sum(hist[1:])})"


def _verify_ico(path: Path) -> set[tuple[int, int]]:
    with Image.open(path) as ico:
        got = set(ico.info["sizes"])
    expected = set(ICO_SIZES)
    if got != expected:
        raise RuntimeError(
            f"ICO 尺寸不齐：缺少 {sorted(expected - got)}，多出 {sorted(got - expected)}"
        )
    return got


def main() -> None:
    parser = argparse.ArgumentParser(description="生成 AYreader 应用图标")
    parser.add_argument(
        "--variant",
        choices=("plain", "gold"),
        default="plain",
        help="默认 plain 纯白书页；gold = 白书 + 极细金色书脊线",
    )
    args = parser.parse_args()

    BUILD.mkdir(parents=True, exist_ok=True)
    suffix = "" if args.variant == "plain" else "-gold"

    master = render_master(GEOMETRY, args.variant)
    small_master = render_master(GEOMETRY_SMALL, args.variant)

    icon = master.resize((SIZE, SIZE), Image.LANCZOS)
    png_path = BUILD / f"icon{suffix}.png"
    icon.save(png_path, format="PNG", optimize=True)

    frames: dict[int, Image.Image] = {}
    for w, h in ICO_SIZES:
        src = small_master if w < SMALL_HINT_BELOW else master
        frames[w] = src.resize((w, h), Image.LANCZOS)
    ico_path = BUILD / f"icon{suffix}.ico"
    frames[256].save(
        ico_path,
        format="ICO",
        sizes=ICO_SIZES,
        append_images=[frames[w] for w, _ in ICO_SIZES if w != 256],
    )
    ico_sizes = _verify_ico(ico_path)

    preview = build_preview(frames)
    preview_path = BUILD / f"icon{suffix}-preview.png"
    preview.save(preview_path, format="PNG", optimize=True)

    print(f"variant: {args.variant}")
    print(f"wrote {png_path.relative_to(ROOT)}  {SIZE}x{SIZE}  {png_path.stat().st_size} bytes")
    print(
        f"wrote {ico_path.relative_to(ROOT)}  sizes={sorted(s[0] for s in ico_sizes)}  "
        f"{ico_path.stat().st_size} bytes"
    )
    print(f"wrote {preview_path.relative_to(ROOT)}  {preview.width}x{preview.height}  {preview_path.stat().st_size} bytes")
    print(f"verify: ICO 尺寸齐全 = {sorted(s[0] for s in ico_sizes)}")
    print(f"verify: PNG = {icon.size}，左右对称 = {_check_symmetry(icon)}")
    print(f"verify: ICO 16px 左右对称 = {_check_symmetry(frames[16])}")


if __name__ == "__main__":
    main()
