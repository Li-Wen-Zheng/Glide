"""生成 AYreader 应用图标（可重复执行，只依赖 Pillow）。

用法（Windows 上系统 python 没有 Pillow，必须用仓库捆绑的 Python）：

    & "C:\\Users\\b1986\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe" `
        scripts\\make-icon.py

输入：
    build/icon-source.png
        用户提供的 3D 摊开书渲染图（1254×1254 RGBA，透明背景）。
        脚本只读取这个文件，不联网、不重画；源图更新后重跑即可套用新书。

输出：
    build/icon.png                  1024×1024 RGBA，圆角外透明（桌面/窗口图标）
    build/icon.ico                  16/20/24/32/40/48/64/128/256 九档 ICO
    build/icon-preview.png          目检图：白底/深底各一组 16/32/48/256 + 小尺寸放大
    ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png
                                    1024×1024 不透明 RGB 满出血正方形（iOS 自己切圆角）

设计：
    深墨圆角方块：放射前先铺 #151922 → #10141b 纵向渐变（半径 224/1024，外圈透明），
    顶部叠一道极淡白光、内侧压 1px 渐隐高光、四角轻微压暗；书本背后加两圈极淡
    暖琥珀径向光晕（#d9a441），让米白书页从深墨里浮出来。

    书本身直接取自 build/icon-source.png（只做裁切/缩放，不重绘、不调色），居中、
    约 80% 宽、垂直略偏上；书下方再叠两层柔和深色投影。正常尺寸与 64px 以上
    的 ICO 帧用这套构图；16–48px 帧换成「书约占 90% 宽 + 减少光晕留白」的紧
    裁切变体，保证 16px 下仍能读出一本打开的书。

    所有图层按 4× 超采样（4096）绘制，最后用 LANCZOS 缩到目标尺寸，边缘质量
    优先；PNG/ICO 输出完全由固定输入 + 固定 Pillow 版本决定，重复执行结果稳定。
"""

from __future__ import annotations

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

SIZE = 1024  # 图标边长（1024 坐标系）
SS = 4  # 超采样倍数：4096 画布 → LANCZOS 缩到目标尺寸
S = SIZE * SS
CX = SIZE / 2.0
RADIUS = 224  # 圆角半径（1024 坐标系，和旧图标一致）

# 深墨背景（与 docs/12 的视觉语言一致）
INK_TOP = (0x15, 0x19, 0x22)  # #151922
INK_BOTTOM = (0x10, 0x14, 0x1B)  # #10141b

# 品牌暖色
AMBER = (0xD9, 0xA4, 0x41)  # #d9a441，与应用内 --gold 一致
WARM_LIGHT = (0xF7, 0xF1, 0xE6)  # 米白，与应用内纸色一致
SHADOW_COLOR = (3, 5, 9)  # 书下柔和投影的冷黑（深墨底上是一层很轻的压暗）

ICO_SIZES = [(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)]
PREVIEW_SIZES = (16, 32, 48, 256)
SMALL_MAX = 48  # 该边长及以下的 ICO 帧使用紧裁切的小尺寸变体
BOOK_ALPHA_FLOOR = 8  # 裁切书本时忽略低于该 alpha 的极淡边缘（避免把整张画布裁进来）


# --------------------------------------------------------------------------- #
# 构图参数：正常尺寸 / 小尺寸两套
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Layout:
    """一套 1024 坐标系下的图标构图参数。"""

    book_width: float  # 书（含自带柔影）的裁切宽度占图标宽度的比例
    center_y: float  # 书中心的纵向位置占图标高度的比例（< 0.5 即略偏上）
    glow_inner: int  # 书本背后暖琥珀光晕（内圈）最大 alpha
    glow_outer: int  # 暖琥珀光晕（外圈，更淡更散）最大 alpha
    top_glow: int  # 顶部高光最大 alpha
    vignette: int  # 四角压暗最大 alpha
    ring_top: int  # 1px 内侧高光在顶部的 alpha
    ring_bottom: int  # 1px 内侧高光在底部的 alpha
    shadow_wide: tuple[int, int, int]  # 大投影（下移, 模糊, 强度）单位 1024 坐标系
    shadow_tight: tuple[int, int, int]  # 贴身投影（下移, 模糊, 强度）单位 1024 坐标系


LAYOUT_FULL = Layout(
    book_width=0.80,
    center_y=0.468,
    glow_inner=34,
    glow_outer=14,
    top_glow=26,
    vignette=28,
    ring_top=34,
    ring_bottom=9,
    shadow_wide=(34, 46, 185),
    shadow_tight=(9, 14, 110),
)

# 16–48px：书放大到约 90% 宽、整体略下移居中，光晕/高光减弱，减少深墨留白
LAYOUT_SMALL = Layout(
    book_width=0.90,
    center_y=0.49,
    glow_inner=18,
    glow_outer=8,
    top_glow=16,
    vignette=20,
    ring_top=26,
    ring_bottom=7,
    shadow_wide=(18, 24, 160),
    shadow_tight=(5, 8, 95),
)


# --------------------------------------------------------------------------- #
# 基础工具（1024 坐标 → 4096 超采样）
# --------------------------------------------------------------------------- #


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
    """alpha 强度 LUT：v * strength / 255（C 层查表，比逐像素 lambda 快得多）。

    strength > 255 时夹到 255；允许用负数表达「削弱」之外的真实强度。
    """
    return [max(0, min(255, v * strength // 255)) for v in range(256)]


def _vertical_gradient(top: tuple[int, int, int], bottom: tuple[int, int, int]) -> Image.Image:
    """y=0 → y=SIZE 的纵向线性渐变，返回 S×S RGBA。"""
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
    """椭圆径向光晕（中心最亮、边缘透明），1024 坐标；返回 S×S RGBA。"""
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
    """四角轻微压暗，1024 坐标；返回 S×S RGBA。"""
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
    """1024 坐标系圆角方块蒙版，返回 S×S L。"""
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, S - 1, S - 1), radius=RADIUS * SS, fill=255)
    return mask


# --------------------------------------------------------------------------- #
# 书本：裁切源图 → 缩放到目标位置（不重绘、不调色）
# --------------------------------------------------------------------------- #

_BOOK_CACHE: tuple[Image.Image, tuple[int, int, int, int]] | None = None


def load_book() -> tuple[Image.Image, tuple[int, int, int, int]]:
    """读取 build/icon-source.png 并裁到书本（含自带暖色柔影）的包围盒。"""
    global _BOOK_CACHE
    if _BOOK_CACHE is not None:
        return _BOOK_CACHE
    if not SOURCE.exists():
        raise SystemExit(f"缺少源图：{SOURCE}\n（用户提供的 3D 摊开书渲染图需要先复制到 build/icon-source.png）")

    src = Image.open(SOURCE).convert("RGBA")
    opaque_enough = src.getchannel("A").point(lambda v: 255 if v >= BOOK_ALPHA_FLOOR else 0)
    bbox = opaque_enough.getbbox()
    if bbox is None:
        raise SystemExit(f"源图几乎完全透明，无法取出书本：{SOURCE}")

    pad = 2  # 带上 8 以下那圈极淡抗锯齿边
    box = (
        max(0, bbox[0] - pad),
        max(0, bbox[1] - pad),
        min(src.width, bbox[2] + pad),
        min(src.height, bbox[3] + pad),
    )
    _BOOK_CACHE = (src.crop(box), box)
    return _BOOK_CACHE


def render_book(layout: Layout) -> Image.Image:
    """把源图书本按 layout 缩放、摆到 S×S 透明画布上。"""
    crop, _ = load_book()
    cw, ch = crop.size
    book_w = int(round(layout.book_width * SIZE))
    book_h = int(round(book_w * ch / cw))
    target = crop.resize((book_w * SS, book_h * SS), Image.LANCZOS)

    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    x = (S - target.width) // 2
    y = int(round(layout.center_y * SIZE)) * SS - target.height // 2
    layer.paste(target, (x, y))
    return layer


def _blurred_alpha(alpha: Image.Image, down: int, blur: int) -> Image.Image:
    """只在实际有像素的区域做「下移 + 高斯模糊」，返回 S×S L，避免整幅 4096² 模糊。"""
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
    shifted.paste(sub, (0, down))  # 扩边已留够 down + 模糊余量，不会截断
    blurred = shifted.filter(ImageFilter.GaussianBlur(blur))
    out = Image.new("L", (S, S), 0)
    out.paste(blurred, (box[0], box[1]))
    return out


def render_shadow(book: Image.Image, layout: Layout) -> Image.Image:
    """书下方两层柔和投影：大范围环境影 + 贴身接触影，取较亮者后统一着色。"""
    alpha = book.getchannel("A")
    down1, blur1, strength1 = layout.shadow_wide
    down2, blur2, strength2 = layout.shadow_tight
    wide = _blurred_alpha(alpha, down1 * SS, blur1 * SS).point(_strength_lut(strength1))
    tight = _blurred_alpha(alpha, down2 * SS, blur2 * SS).point(_strength_lut(strength2))
    return _colorize(SHADOW_COLOR, ImageChops.lighter(wide, tight))


# --------------------------------------------------------------------------- #
# 背景与总装
# --------------------------------------------------------------------------- #


def render_background(layout: Layout, rounded: bool) -> Image.Image:
    """深墨底：渐变 + 顶部高光 + 书后暖琥珀光晕 + 四角压暗（+ 1px 内侧高光）。"""
    bg = _vertical_gradient(INK_TOP, INK_BOTTOM)
    center = (CX, layout.center_y * SIZE)

    # 顶部极淡高光
    bg.alpha_composite(
        _radial_glow((255, 255, 255), center=(CX, -40.0), radii=(620.0, 340.0), max_alpha=layout.top_glow, power=2.0)
    )
    # 书本背后的暖琥珀径向光晕：内圈集中、外圈很散，保证「极淡」但有一层暖底
    bg.alpha_composite(
        _radial_glow(AMBER, center=center, radii=(510.0, 390.0), max_alpha=layout.glow_inner, power=2.4)
    )
    bg.alpha_composite(
        _radial_glow(AMBER, center=center, radii=(690.0, 520.0), max_alpha=layout.glow_outer, power=2.0)
    )
    # 四角轻微压暗，让圆角方块的体积感更整
    bg.alpha_composite(_vignette(center=(CX, 500.0), radii=(760.0, 760.0), inner=0.55, max_alpha=layout.vignette))

    if rounded:
        # 1px 内侧高光（顶部亮、向下渐隐）
        ring = Image.new("L", (S, S), 0)
        ImageDraw.Draw(ring).rounded_rectangle(
            (4, 4, S - 5, S - 5), radius=RADIUS * SS - 4, outline=255, width=4
        )
        fade = Image.new("L", (1, S))
        fade_px = fade.load()
        for y in range(S):
            fade_px[0, y] = int(round(_lerp(layout.ring_top, layout.ring_bottom, y / (S - 1))))
        fade = fade.resize((S, S), Image.BILINEAR)
        bg.alpha_composite(_colorize(WARM_LIGHT, ImageChops.multiply(ring, fade)))
    return bg


def render_master(
    layout: Layout,
    *,
    square: bool,
    book: Image.Image | None = None,
    shadow: Image.Image | None = None,
) -> Image.Image:
    """总装一张 4096² 母版。

    square=True  → 满出血正方形（iOS 用：不圆角、不画内侧高光）；
    square=False → 圆角方块，四角 alpha=0（桌面 icon.png / ICO 用）。
    """
    book = book if book is not None else render_book(layout)
    shadow = shadow if shadow is not None else render_shadow(book, layout)
    canvas = render_background(layout, rounded=not square)
    canvas.alpha_composite(shadow)
    canvas.alpha_composite(book)
    if not square:
        canvas.putalpha(ImageChops.multiply(canvas.getchannel("A"), _rounded_mask()))
    return canvas


# --------------------------------------------------------------------------- #
# 目检图
# --------------------------------------------------------------------------- #


def _font(size: int) -> ImageFont.ImageFont:
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow < 10.1
        return ImageFont.load_default()


def build_preview(frames: dict[int, Image.Image]) -> Image.Image:
    """白底 / 深底两组 16/32/48/256 + 小尺寸放大行，一次看全所有 ICO 档位。"""
    cell, gap, margin = 288, 28, 36
    cols = len(PREVIEW_SIZES)
    width = margin * 2 + cols * cell + (cols - 1) * gap

    title_h, label_h, row_h, zoom_h = 46, 32, cell + 32, 192 + 32
    height = (
        margin
        + title_h
        + label_h + row_h + 24
        + label_h + row_h + 24
        + label_h + zoom_h
        + margin
    )
    canvas = Image.new("RGBA", (width, height), (232, 232, 234, 255))
    draw = ImageDraw.Draw(canvas)
    title_font, label_font = _font(22), _font(15)

    x0 = margin
    y = margin
    draw.text((x0, y), "AYreader app icon preview", font=title_font, fill=(34, 34, 40))
    y += title_h

    def band(label: str, fill: tuple[int, int, int], height_: int) -> int:
        nonlocal y
        draw.text((x0, y), label, font=label_font, fill=(72, 72, 80))
        y += label_h
        draw.rounded_rectangle((x0, y, width - x0, y + height_ - 1), radius=14, fill=fill)
        top = y
        y += height_ + 24
        return top

    # 白底：看浅色桌面/白色背景下的边缘与透明圆角
    top = band("on white  -  16 / 32 / 48 / 256 px", (255, 255, 255), row_h)
    for i, size in enumerate(PREVIEW_SIZES):
        im = frames[size]
        cell_x = x0 + i * (cell + gap)
        canvas.alpha_composite(im, (cell_x + (cell - size) // 2, top + (row_h - size) // 2))

    # 深底：看深墨桌面下的对比与光晕
    top = band("on dark #10141b  -  16 / 32 / 48 / 256 px", INK_BOTTOM, row_h)
    for i, size in enumerate(PREVIEW_SIZES):
        im = frames[size]
        cell_x = x0 + i * (cell + gap)
        canvas.alpha_composite(im, (cell_x + (cell - size) // 2, top + (row_h - size) // 2))

    # 放大行：NEAREST 放大看 16/24/32/48 的像素级辨识度
    top = band("zoomed (nearest)  -  16px x12 / 24px x8 / 32px x6 / 48px x4", INK_BOTTOM, zoom_h)
    for i, size in enumerate((16, 24, 32, 48)):
        zoom = size * (192 // size)
        im = frames[size].resize((zoom, zoom), Image.NEAREST)
        cell_x = x0 + i * (cell + gap)
        canvas.alpha_composite(im, (cell_x + (cell - zoom) // 2, top + (zoom_h - zoom) // 2))

    return canvas


# --------------------------------------------------------------------------- #
# 输出与校验
# --------------------------------------------------------------------------- #


def verify_icon(icon: Image.Image) -> str:
    if icon.size != (SIZE, SIZE) or icon.mode != "RGBA":
        raise RuntimeError(f"icon.png 应为 {SIZE}×{SIZE} RGBA，实际 {icon.size} {icon.mode}")
    alpha = icon.getchannel("A")
    corners = [alpha.getpixel(p) for p in ((0, 0), (SIZE - 1, 0), (0, SIZE - 1), (SIZE - 1, SIZE - 1))]
    if any(v != 0 for v in corners):
        raise RuntimeError(f"icon.png 四角应透明，实际 alpha={corners}")
    if alpha.getpixel((SIZE // 2, 2)) != 255 or alpha.getpixel((SIZE // 2, SIZE // 2)) != 255:
        raise RuntimeError("icon.png 顶边/中心应完全不透明")
    rgb = icon.convert("RGB")
    bright = rgb.getextrema()[1][1]  # G 通道最大值
    if bright < 200:
        raise RuntimeError("icon.png 里没有找到书页的亮色，检查源图与构图")
    return f"icon.png {icon.size} {icon.mode}，四角 alpha=0，书页亮色 OK"


def verify_ico(path: Path) -> str:
    expected = set(ICO_SIZES)
    with Image.open(path) as ico:
        got = set(ico.info["sizes"])
        if got != expected:
            raise RuntimeError(f"ICO 尺寸不齐：缺少 {sorted(expected - got)}，多出 {sorted(got - expected)}")
        ico_file = ico.ico
        for w, h in ICO_SIZES:
            frame = ico_file.getimage((w, h))
            if frame.size != (w, h):
                raise RuntimeError(f"ICO {w}px 帧尺寸错误：{frame.size}")
            if frame.mode != "RGBA":
                raise RuntimeError(f"ICO {w}px 帧应为 RGBA，实际 {frame.mode}")
            alpha = frame.getchannel("A")
            if alpha.getextrema()[1] != 255:
                raise RuntimeError(f"ICO {w}px 帧完全不透明，书本丢失")
            visible = sum(alpha.histogram()[1:])
            if visible < 150:
                raise RuntimeError(f"ICO {w}px 帧可见像素太少（{visible}），图标是空的")
            if w <= SMALL_MAX:
                # 小尺寸帧要能读出米白书页（G 通道有足够亮的像素）
                if frame.convert("RGB").getextrema()[1][1] < 200:
                    raise RuntimeError(f"ICO {w}px 帧缺少书页亮色")
    return f"icon.ico {len(ICO_SIZES)} 档齐全：{sorted(s[0] for s in ICO_SIZES)}，帧均可见、含书页亮色"


def verify_ios(path: Path) -> str:
    with Image.open(path) as im:
        if im.size != (SIZE, SIZE):
            raise RuntimeError(f"iOS 图标应为 {SIZE}×{SIZE}，实际 {im.size}")
        if im.mode != "RGB" or im.getbands() != ("R", "G", "B"):
            raise RuntimeError(f"iOS 图标必须是不透明 RGB，实际 {im.mode} {im.getbands()}")
        if "transparency" in im.info:
            raise RuntimeError("iOS 图标不能带透明信息")
        if im.getextrema()[1][1] < 200:
            raise RuntimeError("iOS 图标缺少书页亮色")
    return f"iOS 图标 {SIZE}×{SIZE} RGB 不透明、无圆角、满出血"


def main() -> None:
    if not SOURCE.exists():
        raise SystemExit(
            f"缺少源图：{SOURCE}\n"
            "把用户提供的 3D 摊开书渲染图存成 build/icon-source.png 后再运行本脚本。"
        )
    BUILD.mkdir(parents=True, exist_ok=True)
    IOS_APPICON.parent.mkdir(parents=True, exist_ok=True)

    # 1) 正常尺寸母版（圆角，桌面/大尺寸 ICO）：书本与投影在圆角/方形两种总装间复用
    full_book = render_book(LAYOUT_FULL)
    full_shadow = render_shadow(full_book, LAYOUT_FULL)
    master_round = render_master(LAYOUT_FULL, square=False, book=full_book, shadow=full_shadow)

    icon = master_round.resize((SIZE, SIZE), Image.LANCZOS)
    icon_path = BUILD / "icon.png"
    icon.save(icon_path, format="PNG", optimize=True)

    # 2) 小尺寸母版（紧裁切，16–48px ICO 帧）
    small_book = render_book(LAYOUT_SMALL)
    small_shadow = render_shadow(small_book, LAYOUT_SMALL)
    master_small = render_master(LAYOUT_SMALL, square=False, book=small_book, shadow=small_shadow)
    del small_book, small_shadow

    # 3) ICO：<=48px 用紧裁切母版，其余用正常母版
    frames: dict[int, Image.Image] = {}
    for w, h in ICO_SIZES:
        src = master_small if w <= SMALL_MAX else master_round
        frames[w] = src.resize((w, h), Image.LANCZOS)
    ico_path = BUILD / "icon.ico"
    frames[256].save(
        ico_path,
        format="ICO",
        sizes=ICO_SIZES,
        append_images=[frames[w] for w, _ in ICO_SIZES if w != 256],
    )
    del master_small

    # 4) iOS 图标：同款构图、满出血正方形、不透明 RGB
    master_square = render_master(LAYOUT_FULL, square=True, book=full_book, shadow=full_shadow)
    ios_icon = master_square.resize((SIZE, SIZE), Image.LANCZOS).convert("RGB")
    ios_icon.save(IOS_APPICON, format="PNG", optimize=True)
    del master_square

    # 5) 目检图
    preview = build_preview(frames)
    preview_path = BUILD / "icon-preview.png"
    preview.save(preview_path, format="PNG", optimize=True)

    # 6) 校验并汇报
    checks = [verify_icon(icon), verify_ico(ico_path), verify_ios(IOS_APPICON)]
    for label, path in (
        ("icon.png", icon_path),
        ("icon.ico", ico_path),
        ("icon-preview.png", preview_path),
        ("iOS AppIcon", IOS_APPICON),
    ):
        size_kb = path.stat().st_size / 1024
        print(f"wrote {path.relative_to(ROOT)}  ({size_kb:.1f} KB)")
    for line in checks:
        print(f"verify: {line}")
    print(f"preview: {preview.width}×{preview.height}，含白底/深底 16/32/48/256 与小尺寸放大行")


if __name__ == "__main__":
    main()
