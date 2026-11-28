"""生成 AYreader 应用图标（可重复执行）。

用法：
    python scripts/make-icon.py

输出：
    build/icon.png   1024×1024，供 mac/Linux 与文档使用
    build/icon.ico   多尺寸，供 Windows 安装包使用

设计：深墨色圆角方块 + 米白 “AY” 字标 + 琥珀色下划线。
只用系统自带字体，不引入外部资源，保证任何人 clone 后都能重新生成。
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"
SIZE = 1024
RADIUS = 224

INK = (23, 27, 36, 255)
PAPER = (245, 239, 227, 255)
AMBER = (232, 179, 74, 255)

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    r"C:\Windows\Fonts\calibrib.ttf",
]


def load_font(size: int) -> ImageFont.FreeTypeFont:
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    raise FileNotFoundError("找不到可用的粗体字体，请手动指定字体路径")


def draw_mark() -> Image.Image:
    canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    draw.rounded_rectangle((0, 0, SIZE - 1, SIZE - 1), radius=RADIUS, fill=INK)

    font = load_font(430)
    text = "AY"
    box = draw.textbbox((0, 0), text, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]

    bar_w, bar_h, gap = 250, 26, 72

    # 字标与下划线作为一个整体垂直居中，而不是各自居中
    group_h = th + gap + bar_h
    top = (SIZE - group_h) / 2
    draw.text(((SIZE - tw) / 2 - box[0], top - box[1]), text, font=font, fill=PAPER)

    bar_y = top + th + gap
    bar_x = (SIZE - bar_w) / 2
    draw.rounded_rectangle(
        (bar_x, bar_y, bar_x + bar_w, bar_y + bar_h), radius=bar_h / 2, fill=AMBER
    )
    return canvas


def main() -> None:
    BUILD.mkdir(parents=True, exist_ok=True)
    mark = draw_mark()
    png_path = BUILD / "icon.png"
    mark.save(png_path)

    ico_path = BUILD / "icon.ico"
    mark.save(
        ico_path,
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print(f"wrote {png_path} ({png_path.stat().st_size} bytes)")
    print(f"wrote {ico_path} ({ico_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
