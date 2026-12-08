"""生成 Glide（通阅溯源）应用图标（可重复执行，只依赖 Pillow）。

用法（需安装 Pillow：`pip install pillow`）：

    python scripts/make-icon.py

输入：
    build/icon-source.png
        Glide 图标透明背景源图（高清 RGBA 原图）。
    build/icon.ico
        Windows 多档 ICO；默认保留原文件不覆盖，加 --rebuild-ico 时才重生成。

输出：
    build/icon.png                  1024×1024 RGBA 透明背景（桌面/窗口图标，与 Windows ICO 一致）
    build/icon-preview.png          目检图：白底/深底各一组 ICO 档位 + 圆角图标预览
    （可选 --with-ios 输出 iOS 图标与启动图）
"""

from __future__ import annotations

import argparse
import math
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"
SOURCE = BUILD / "icon-source.png"
IOS_APPICON = (
    ROOT / "ios" / "App" / "App" / "Assets.xcassets" / "AppIcon.appiconset" / "AppIcon-512@2x.png"
)
IOS_SPLASH_DIR = ROOT / "ios" / "App" / "App" / "Assets.xcassets" / "Splash.imageset"
IOS_SPLASH_FILES = (
    "splash-2732x2732.png",
    "splash-2732x2732-1.png",
    "splash-2732x2732-2.png",
)

SIZE = 1024
SS = 2  # 超采样倍数：2048 画布 → LANCZOS 缩到目标尺寸
S = SIZE * SS
CX = SIZE / 2.0
RADIUS = 224

# 深墨星空底（与新图标的深蓝山峦 + 暖金星路呼应）
INK_TOP = (0x16, 0x1D, 0x2B)
INK_BOTTOM = (0x0E, 0x12, 0x1A)

AMBER = (0xD9, 0xA4, 0x41)
STAR_GLOW = (0xFF, 0xDC, 0x7A)
WARM_LIGHT = (0xF7, 0xF1, 0xE6)
PAPER_BG = (0xF7, 0xF1, 0xE6)
SHADOW_COLOR = (3, 5, 10)

ICO_SIZES = [(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
PREVIEW_SIZES = (16, 32, 48, 256)
ALPHA_FLOOR = 6


@dataclass(frozen=True)
class Layout:
    book_width: float
    center_y: float
    glow_inner: int
    glow_outer: int
    star_glow: int
    top_glow: int
    vignette: int
    ring_top: int
    ring_bottom: int
    shadow_wide: tuple[int, int, int]
    shadow_tight: tuple[int, int, int]


LAYOUT_IOS = Layout(
    book_width=0.80,
    center_y=0.50,
    glow_inner=38,
    glow_outer=16,
    star_glow=44,
    top_glow=20,
    vignette=30,
    ring_top=32,
    ring_bottom=9,
    shadow_wide=(28, 40, 170),
    shadow_tight=(8, 12, 100),
)


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _mix(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return tuple(int(round(_lerp(a, b, t))) for a, b in zip(c1, c2))


def _smoothstep(t: float) -> float:
    t = 0.0 if t < 0.0 else 1.0 if t > 1.0 else t
    return t * t * (3.0 - 2.0 * t)


def _colorize(color: tuple[int, int, int], alpha: Image.Image) -> Image.Image:
    layer = Image.new("RGBA", alpha.size, color + (0,))
    layer.putalpha(alpha)
    return layer


def _strength_lut(strength: int) -> list[int]:
    return [max(0, min(255, v * strength // 255)) for v in range(256)]


def _vertical_gradient(top: tuple[int, int, int], bottom: tuple[int, int, int]) -> Image.Image:
    strip = Image.new("RGBA", (1, S))
    px = strip.load()
    for y in range(S):
        t = y / (S - 1)
        px[0, y] = _mix(top, bottom, t) + (255,)
    return strip.resize((S, S), Image.BILINEAR)


def _radial_glow(
    color: tuple[int, int, int],
    center: tuple[float, float],
    radii: tuple[float, float],
    max_alpha: int,
    power: float = 2.2,
) -> Image.Image:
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
    return _colorize(color, alpha.resize((S, S), Image.BICUBIC))


def _vignette(center: tuple[float, float], radii: tuple[float, float], inner: float, max_alpha: int) -> Image.Image:
    n = 256
    alpha = Image.new("L", (n, n), 0)
    px = alpha.load()
    for y in range(n):
        fy = (y + 0.5) / n * SIZE
        for x in range(n):
            fx = (x + 0.5) / n * SIZE
            d = math.hypot((fx - center[0]) / radii[0], (fy - center[1]) / radii[1])
            px[x, y] = int(round(max_alpha * _smoothstep((d - inner) / (1.0 - inner))))
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    layer.putalpha(alpha.resize((S, S), Image.BICUBIC))
    return layer


def _rounded_mask() -> Image.Image:
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, S - 1, S - 1), radius=RADIUS * SS, fill=255)
    return mask


def load_source() -> Image.Image:
    if not SOURCE.exists():
        raise SystemExit(f"缺少源图：{SOURCE}")
    src = Image.open(SOURCE).convert("RGBA")
    opaque = src.getchannel("A").point(lambda v: 255 if v >= ALPHA_FLOOR else 0)
    bbox = opaque.getbbox()
    if bbox is None:
        raise SystemExit(f"源图几乎完全透明：{SOURCE}")
    pad = 2
    box = (
        max(0, bbox[0] - pad),
        max(0, bbox[1] - pad),
        min(src.width, bbox[2] + pad),
        min(src.height, bbox[3] + pad),
    )
    return src.crop(box)


def render_emblem(crop: Image.Image, width_ratio: float, center_y: float) -> Image.Image:
    cw, ch = crop.size
    book_w = int(round(width_ratio * SIZE))
    book_h = int(round(book_w * ch / cw))
    target = crop.resize((book_w * SS, book_h * SS), Image.LANCZOS)
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    x = (S - target.width) // 2
    y = int(round(center_y * SIZE)) * SS - target.height // 2
    layer.paste(target, (x, y))
    return layer


def _blurred_alpha(alpha: Image.Image, down: int, blur: int) -> Image.Image:
    bbox = alpha.getbbox()
    if bbox is None:
        return Image.new("L", (S, S), 0)
    pad = blur * 3 + down + 8
    box = (
        max(0, bbox[0] - pad),
        max(0, bbox[1] - pad),
        min(S, bbox[2] + pad),
        min(S, bbox[3] + pad),
    )
    sub = alpha.crop(box)
    shifted = Image.new("L", sub.size, 0)
    shifted.paste(sub, (0, down))
    blurred = shifted.filter(ImageFilter.GaussianBlur(blur))
    out = Image.new("L", (S, S), 0)
    out.paste(blurred, (box[0], box[1]))
    return out


def render_shadow(emblem: Image.Image, layout: Layout) -> Image.Image:
    alpha = emblem.getchannel("A")
    down1, blur1, strength1 = layout.shadow_wide
    down2, blur2, strength2 = layout.shadow_tight
    wide = _blurred_alpha(alpha, down1 * SS, blur1 * SS).point(_strength_lut(strength1))
    tight = _blurred_alpha(alpha, down2 * SS, blur2 * SS).point(_strength_lut(strength2))
    return _colorize(SHADOW_COLOR, ImageChops.lighter(wide, tight))


def render_badge(crop: Image.Image, layout: Layout, *, square: bool) -> Image.Image:
    emblem = render_emblem(crop, layout.book_width, layout.center_y)
    shadow = render_shadow(emblem, layout)

    bg = _vertical_gradient(INK_TOP, INK_BOTTOM)
    center = (CX, layout.center_y * SIZE)
    bg.alpha_composite(
        _radial_glow((255, 255, 255), center=(CX, -30.0), radii=(600.0, 320.0), max_alpha=layout.top_glow, power=2.0)
    )
    bg.alpha_composite(
        _radial_glow(STAR_GLOW, center=(CX, SIZE * 0.28), radii=(320.0, 260.0), max_alpha=layout.star_glow, power=2.3)
    )
    bg.alpha_composite(
        _radial_glow(AMBER, center=center, radii=(510.0, 390.0), max_alpha=layout.glow_inner, power=2.3)
    )
    bg.alpha_composite(
        _radial_glow(AMBER, center=center, radii=(690.0, 520.0), max_alpha=layout.glow_outer, power=2.0)
    )
    bg.alpha_composite(_vignette(center=(CX, 500.0), radii=(760.0, 760.0), inner=0.55, max_alpha=layout.vignette))

    if not square:
        ring = Image.new("L", (S, S), 0)
        ImageDraw.Draw(ring).rounded_rectangle(
            (2 * SS, 2 * SS, S - 2 * SS - 1, S - 2 * SS - 1),
            radius=RADIUS * SS - 2 * SS,
            outline=255,
            width=2 * SS,
        )
        fade = Image.new("L", (1, S))
        fade_px = fade.load()
        for y in range(S):
            fade_px[0, y] = int(round(_lerp(layout.ring_top, layout.ring_bottom, y / (S - 1))))
        fade = fade.resize((S, S), Image.BILINEAR)
        bg.alpha_composite(_colorize(WARM_LIGHT, ImageChops.multiply(ring, fade)))

    bg.alpha_composite(shadow)
    bg.alpha_composite(emblem)
    if not square:
        bg.putalpha(ImageChops.multiply(bg.getchannel("A"), _rounded_mask()))
    return bg.resize((SIZE, SIZE), Image.LANCZOS)


def render_splash_image(badge_rgba: Image.Image) -> Image.Image:
    splash_size = 2732
    badge_size = 456
    canvas = Image.new("RGBA", (splash_size, splash_size), PAPER_BG + (255,))
    badge = badge_rgba.resize((badge_size, badge_size), Image.LANCZOS)

    shadow_alpha = badge.getchannel("A")
    shadow_pad = 96
    s_canvas = Image.new("L", (badge_size + shadow_pad * 2, badge_size + shadow_pad * 2), 0)
    s_canvas.paste(shadow_alpha, (shadow_pad, shadow_pad + 18))
    s_canvas = s_canvas.filter(ImageFilter.GaussianBlur(28)).point(_strength_lut(58))
    shadow = _colorize((34, 28, 20), s_canvas)

    bx = (splash_size - badge_size) // 2
    by = (splash_size - badge_size) // 2
    canvas.alpha_composite(shadow, (bx - shadow_pad, by - shadow_pad))
    canvas.alpha_composite(badge, (bx, by))
    return canvas.convert("RGB")


def _font(size: int) -> ImageFont.ImageFont:
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def build_preview(frames: dict[int, Image.Image], ios_badge: Image.Image) -> Image.Image:
    cell, gap, margin = 288, 28, 36
    cols = len(PREVIEW_SIZES)
    width = margin * 2 + cols * cell + (cols - 1) * gap
    title_h, label_h, row_h, zoom_h = 46, 32, cell + 32, 192 + 32
    height = margin + title_h + (label_h + row_h + 24) * 2 + (label_h + zoom_h) + margin

    canvas = Image.new("RGBA", (width, height), (232, 232, 234, 255))
    draw = ImageDraw.Draw(canvas)
    title_font, label_font = _font(22), _font(15)

    x0 = margin
    y = margin
    draw.text((x0, y), "Glide app icon preview", font=title_font, fill=(34, 34, 40))
    y += title_h

    def band(label: str, fill: tuple[int, int, int], height_: int) -> int:
        nonlocal y
        draw.text((x0, y), label, font=label_font, fill=(72, 72, 80))
        y += label_h
        draw.rounded_rectangle((x0, y, width - x0, y + height_ - 1), radius=14, fill=fill)
        top = y
        y += height_ + 24
        return top

    top = band("Windows ICO on white  -  16 / 32 / 48 / 256 px", (255, 255, 255), row_h)
    for i, size in enumerate(PREVIEW_SIZES):
        im = frames[size]
        cell_x = x0 + i * (cell + gap)
        canvas.alpha_composite(im, (cell_x + (cell - size) // 2, top + (row_h - size) // 2))

    top = band("Windows ICO on dark #0e121a  -  16 / 32 / 48 / 256 px", INK_BOTTOM, row_h)
    for i, size in enumerate(PREVIEW_SIZES):
        im = frames[size]
        cell_x = x0 + i * (cell + gap)
        canvas.alpha_composite(im, (cell_x + (cell - size) // 2, top + (row_h - size) // 2))

    top = band("iOS squircle preview + zoomed 16 / 32 / 48", INK_BOTTOM, zoom_h)
    badge_thumb = ios_badge.resize((192, 192), Image.LANCZOS)
    canvas.alpha_composite(badge_thumb, (x0 + (cell - 192) // 2, top + (zoom_h - 192) // 2))
    for i, size in enumerate((16, 32, 48), start=1):
        zoom = size * (192 // size)
        im = frames[size].resize((zoom, zoom), Image.NEAREST)
        cell_x = x0 + i * (cell + gap)
        canvas.alpha_composite(im, (cell_x + (cell - zoom) // 2, top + (zoom_h - zoom) // 2))

    return canvas


def main() -> None:
    parser = argparse.ArgumentParser(description="生成 Glide 应用图标资产")
    parser.add_argument("--rebuild-ico", action="store_true", help="从 icon-source.png 重新生成 build/icon.ico")
    parser.add_argument("--with-ios", action="store_true", help="同时生成 iOS AppIcon 与启动图")
    args = parser.parse_args()

    crop = load_source()
    BUILD.mkdir(parents=True, exist_ok=True)

    # 1) build/icon.png: 1024x1024 transparent PNG matching Windows icon
    icon_png = render_emblem(crop, 0.92, 0.50).resize((SIZE, SIZE), Image.LANCZOS)
    icon_path = BUILD / "icon.png"
    icon_png.save(icon_path, format="PNG", optimize=True)

    # 2) build/icon.ico: keep original icon.ico unless --rebuild-ico
    ico_path = BUILD / "icon.ico"
    if args.rebuild_ico or not ico_path.exists():
        ico_frames = [
            render_emblem(crop, 0.94 if w <= 48 else 0.92, 0.50).resize((w, h), Image.LANCZOS)
            for w, h in ICO_SIZES
        ]
        ico_frames[-1].save(ico_path, format="ICO", sizes=ICO_SIZES, append_images=ico_frames[:-1])

    # 3) Rounded badge (and optional iOS assets)
    ios_badge = render_badge(crop, LAYOUT_IOS, square=False)
    outputs = [icon_path, ico_path]
    if args.with_ios:
        IOS_APPICON.parent.mkdir(parents=True, exist_ok=True)
        IOS_SPLASH_DIR.mkdir(parents=True, exist_ok=True)
        ios_icon = render_badge(crop, LAYOUT_IOS, square=True).convert("RGB")
        ios_icon.save(IOS_APPICON, format="PNG", optimize=True)
        splash_rgb = render_splash_image(ios_badge)
        for fname in IOS_SPLASH_FILES:
            splash_rgb.save(IOS_SPLASH_DIR / fname, format="PNG", optimize=True)
        outputs.extend([IOS_APPICON, IOS_SPLASH_DIR / IOS_SPLASH_FILES[0]])

    # 4) Preview sheet from actual build/icon.ico
    with Image.open(ico_path) as ico:
        frames = {size: ico.ico.getimage((size, size)).convert("RGBA") for size in PREVIEW_SIZES}
    preview = build_preview(frames, ios_badge)
    preview_path = BUILD / "icon-preview.png"
    preview.save(preview_path, format="PNG", optimize=True)
    outputs.insert(2, preview_path)

    for path in outputs:
        print(f"ok: {path.relative_to(ROOT)} ({path.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
