"""生成一本用于回归测试的 EPUB 3 样书（内容自撰，无版权问题）。

用法：
    python scripts/make-test-book.py

输出：
    test-books/ayreader-sample.epub

它刻意覆盖了排版最容易出问题的几处：
    - 中英混排段落（断行、标点挤压、字体回退）
    - 脚注（epub:type="footnote" 的 aside）
    - 插图与封面
    - 两级目录（含锚点跳转）
    - 足够长的正文（9 章、约 40+ 页）

最后一条不是凑数：一章只有一页的样书会让进度条一步跳 40%，
既看不出分页表现，也无法验证"进度记忆"。样书必须像一本真书。
"""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "test-books"
OUT = OUT_DIR / "ayreader-sample.epub"

TITLE = "The Quiet Harbor"
AUTHOR = "Lin Yu"
LANG = "en"

CONTAINER = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"""

STYLE = """html { font-size: 100%; }
body { margin: 0; padding: 1.2em 1.6em; line-height: 1.6; }
h1 { font-size: 1.5em; margin: 1.4em 0 .8em; }
h2 { font-size: 1.2em; margin: 1.2em 0 .6em; }
p { margin: 0 0 .9em; text-indent: 1.5em; }
p.first { text-indent: 0; }
figure { margin: 1.2em 0; text-align: center; }
img { max-width: 100%; height: auto; }
aside[epub|type~="footnote"] {
  font-size: .85em; color: #555; text-indent: 0;
  border-left: 3px solid #ddd; padding-left: .8em; margin: 1em 0;
}
a.fnref { vertical-align: super; font-size: .75em; text-decoration: none; }
"""

# ---- 正文素材：三组中英混排段落，循环分配到各章 ----
SET_A = [
    "七月的海面像一块摊开的铁皮，反着白得刺眼的光。她站在码头顶端，听见潮水在下面拍打木桩，一下，又一下，"
    "像谁在耐心地数着什么。",
    "The ferry was late. It usually was. She had learned to arrive ten minutes after the printed time, "
    "so that the waiting would feel like her own decision rather than something done to her.",
    "她把行李箱立在脚边，箱子上贴满了褪色的标签——Lisbon, Trieste, 还有一张只剩半个字的 Osaka。"
    "每一个地名都是一次逃离，而这次她终于没有再买下一张票。",
    "Above the harbour the town climbed in crooked stairs and whitewashed walls. Nets hung drying between "
    "the houses. Somewhere a radio played a song she almost remembered, the kind that sounds familiar "
    "because it was written to be forgotten.",
    "“你不该来的。”身后有人说。她没有回头，因为她早就听出了那个声音，也早就知道自己会听见。",
    "The tide came in with the patience of something that had never once been in a hurry. It filled the "
    "hollows between the rocks, then the whole of them, then crept up the concrete steps toward her shoes "
    "as if it had an appointment to keep.",
    "她终于转过身。",
    "He was older than she remembered, which was a dull and obvious thing to notice, and yet it was the "
    "only thing she could think of. His coat was the same colour as the water. He held his hat in both "
    "hands, the way people do at funerals, or at the edge of something they are afraid to say aloud.",
    "“船要开了。”他说。她点点头，却没有动。远处有人在收网，动作很慢，像在收拾一件不愿意收拾的东西。",
    "The gulls had gone quiet. That was the strange part. In every memory she had of this harbour there "
    "had been gulls, and now there were none, and the silence where their noise should have been made "
    "the whole afternoon feel borrowed from someone else's life.",
    "她想起二十岁那年的夏天，也是这样一个下午，也是这样一块被晒得发白的码头。那时候她以为离开"
    "是一件需要勇气的事；后来才明白，留下来才是。",
    "“我以为你会写信。”她终于说。声音比自己预想的要平静，像是从很远的地方传过来，经过水面，"
    "经过那些年月，才落到两个人中间。",
    "He laughed, once, without much humour. “I wrote eleven,” he said. “I posted two.” He did not explain "
    "which two, and she did not ask, because some arithmetic is better left unfinished.",
    "潮水退了一点，露出木桩上深色的水痕。她低头看那条线，发现它比记忆里低了很多——原来连海也在"
    "一年一年地往后退。",
    "They stood there until the ferry sounded its horn a second time. Then he put his hat on, and she "
    "picked up her suitcase, and neither of them said the thing that had been waiting all afternoon to "
    "be said.",
    "她走上舷梯的时候回头看了一眼。他还站在原地，没有挥手。她想，这样就很好；有些告别不需要手势，"
    "只需要一个人肯站着，看另一个人走远。",
]

SET_B = [
    "灯是那种老式的白炽灯，灯罩上积了一层薄灰，光落在桌面上变成软的圆。",
    "She put the box down and opened it. Inside were letters, folded twice, the way people used to fold "
    "them when paper was expensive and words were not.",
    "“这些是你的。”她说，“我一直没扔。”",
    "He did not answer at once. He turned one envelope over, read the postmark, and put it back. "
    "Some objects, she thought, are not memories but witnesses.",
    "窗外的雨开始下了，很轻，落在铁皮雨棚上像有人在楼上慢慢地走。她把两把椅子拉开，让他坐下，"
    "自己坐在对面，中间隔着那盏灯和整整二十年的沉默。",
    "“那年你为什么不告而别？”她问。问完就后悔了，因为这个问题她已经问过自己一百次，每一次的答案"
    "都不一样，每一次都比上一次更不像答案。",
    "He looked at the lamp instead of at her. “Because if I had told you,” he said, “you would have come "
    "with me, and you would have been unhappy, and I would have watched you be unhappy, and that would "
    "have been worse than being alone.”",
    "“你怎么知道我会不高兴。”",
    "“I didn't,” he said. “That's the whole trouble with deciding things for other people. You never find "
    "out what they would have chosen.”",
    "雨大起来了，风把水从窗缝里挤进来，在窗台上积成细细的一条。她起身去关窗，回来的时候顺手给他"
    "倒了一杯热水，杯子是同一个牌子的，二十年前也是这个牌子。",
    "They read the letters together, out of order, the way you read a life when you have already lived it. "
    "Some of them were short. One of them was four pages and said almost nothing. The last one was "
    "dated a year after she had stopped waiting.",
    "“这封你寄了吗？”",
    "“没有。”他说，“写完就不敢寄了。怕你已经搬走，怕你没搬走。”",
    "灯丝轻微地响了一下。她想，原来所有的错过都不是因为太远，而是因为太近——近到不敢伸手，"
    "近到一伸手就会碰到对方身上的刺。",
    "She closed the box. Outside, the rain had settled into the steady kind that lasts until morning. "
    "Neither of them moved to leave, and after a while it became clear that this, too, was a decision.",
    "雨停的时候天已经黑透了。她送他到门口，看见巷子里积着水，倒映着对面窗户的一小块黄。",
]

SET_C = [
    "退潮之后，滩上留下一些东西：一段绳子、半只玻璃瓶、一只还活着的蟹。",
    "The crab walked a slow circle and then went sideways toward the water, as though it had decided "
    "that the whole business of being stranded had been a misunderstanding.",
    "她把瓶子捡起来，对着光看了看。里面什么都没有，只有一点潮气，和她自己的一小片倒影。",
    "It is a strange thing to be a grown person and still hope that the sea will return something you "
    "lost to it. Yet she closed her fingers around the bottle and put it in her pocket, and walked up "
    "the steps without looking back.",
    "镇子在早晨显得比夜里诚实。晾在阳台上的衣服、门口脱了漆的椅子、墙上用粉笔写的电话号码——"
    "所有这些白天看见的东西，都在提醒她：这里确实有人生活，而且生活了很久。",
    "She bought bread and two peaches from a shop that had no name, only a doorway and a smell. The woman "
    "behind the counter counted her change twice, which is what people do in places where everyone knows "
    "everyone and no one is quite trusted.",
    "“你回来了。”卖面包的女人说。用的是陈述句，不是问句。",
    "“回来看看。”",
    "That, she understood, was the only honest answer available. Not “I came back” — that would have "
    "implied an intention she could not defend — and not “I am just visiting”, which would have been a "
    "lie told politely.",
    "她沿着海岸线走了很远，走到手机没有信号的地方。海一直是那个海，颜色没有变，声音没有变，"
    "变的只是站在岸上的人的耐心。",
    "By the time she turned around, the tide had begun to come back in. It erased her footprints first, "
    "then the place where the bottle had been, then the line she had drawn with a stick and never "
    "explained to anyone.",
    "回程的渡轮上只有她一个乘客。船工问她在哪一站下，她说了小时候住的镇名，船工点点头，说那里"
    "现在没有人家了，只有一座灯塔还亮着。",
    "“那也去。”她说。",
    "The boat pulled away from the harbour at a speed that made the town look like it was retreating "
    "rather than herself. She sat at the stern and watched the wake, which closed behind her as if "
    "nothing had ever passed through, and she found that this did not sadden her at all.",
    "灯塔在很远的雾里亮了一下，又灭了，隔了很久才亮第二次。她数着那两次光之间的间隔，"
    "数到第七次的时候，船靠岸了。",
]

CHAPTER_TITLES = [
    "一 · The Crossing",
    "二 · 灯下",
    "三 · What the Tide Left",
    "四 · 归途",
    "五 · A Room with Two Chairs",
    "六 · 潮线",
    "七 · What the Boat Left",
    "八 · 冬天的信",
    "九 · The Lighthouse",
]

SETS = [SET_A, SET_B, SET_C]

ANCHOR_EXTRA = """
  <h2 id="anchor">七月的海面</h2>
  <p class="first">这一段用来验证锚点跳转：目录里的二级条目应该能直接跳到这个小标题。</p>
"""

FOOTNOTE_EXTRA = """
  <p class="first">她把信摊开，读到一半，忽然想起一个词：<a class="fnref" href="#fn1" id="fnref1">1</a></p>
  <figure>
    <img src="images/figure.png" alt="Harbour at dusk"/>
    <figcaption>港口，退潮时分。</figcaption>
  </figure>
  <aside epub:type="footnote" id="fn1">
    <p class="first">这是个脚注。foliate-js 会把它折叠成弹窗，而不是正文里的段落。</p>
  </aside>
"""


def build_chapters() -> list[tuple[str, str, list[str], str]]:
    chapters: list[tuple[str, str, list[str], str]] = []
    for index, title in enumerate(CHAPTER_TITLES):
        chapter_id = f"ch{index + 1}"
        paragraphs = SETS[index % len(SETS)]
        extra = ""
        if index == 0:
            extra = ANCHOR_EXTRA
        elif index == 1:
            extra = FOOTNOTE_EXTRA
        chapters.append((title, chapter_id, paragraphs, extra))
    return chapters


def opf(chapters: list[tuple[str, str, list[str], str]]) -> str:
    manifest_items = [
        '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
        '    <item id="css" href="style.css" media-type="text/css"/>',
        '    <item id="cover-image" href="images/cover.png" media-type="image/png" properties="cover-image"/>',
        '    <item id="figure" href="images/figure.png" media-type="image/png"/>',
    ]
    spine_items = []
    for _title, chapter_id, _paras, _extra in chapters:
        manifest_items.append(
            f'    <item id="{chapter_id}" href="{chapter_id}.xhtml" media-type="application/xhtml+xml"/>'
        )
        spine_items.append(f'    <itemref idref="{chapter_id}"/>')

    return f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:ayreader-sample-0001</dc:identifier>
    <dc:title>{TITLE}</dc:title>
    <dc:creator>{AUTHOR}</dc:creator>
    <dc:language>{LANG}</dc:language>
    <dc:publisher>AYreader Testbench</dc:publisher>
    <meta property="dcterms:modified">2026-11-28T00:00:00Z</meta>
    <meta name="cover" content="cover-image"/>
  </metadata>
  <manifest>
{chr(10).join(manifest_items)}
  </manifest>
  <spine>
{chr(10).join(spine_items)}
  </spine>
</package>
"""


def nav(chapters: list[tuple[str, str, list[str], str]]) -> str:
    items = []
    for index, (title, chapter_id, _paras, _extra) in enumerate(chapters):
        if index == 0:
            items.append(
                f'      <li><a href="{chapter_id}.xhtml">{title}</a>\n'
                f'        <ol><li><a href="{chapter_id}.xhtml#anchor">七月的海面</a></li></ol></li>'
            )
        else:
            items.append(f'      <li><a href="{chapter_id}.xhtml">{title}</a></li>')
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="{LANG}">
<head><meta charset="utf-8"/><title>Contents</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol>
{chr(10).join(items)}
    </ol>
  </nav>
</body>
</html>
"""


def chapter(title: str, chapter_id: str, paragraphs: list[str], extra: str) -> str:
    body = "\n".join(
        f'    <p class="{"first" if i == 0 else ""}">{p}</p>' for i, p in enumerate(paragraphs)
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="{LANG}">
<head><meta charset="utf-8"/><title>{title}</title>
<link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
  <h1 id="{chapter_id}">{title}</h1>
{body}
{extra}
</body>
</html>
"""


def cover_image(path: Path) -> None:
    img = Image.new("RGB", (900, 1200), (28, 38, 50))
    draw = ImageDraw.Draw(img)
    for y in range(1200):
        shade = int(28 + (y / 1200) * 46)
        draw.line([(0, y), (900, y)], fill=(shade, shade + 8, shade + 20))
    draw.ellipse((120, 300, 780, 700), fill=(238, 226, 200))
    draw.rectangle((0, 760, 900, 1200), fill=(22, 30, 40))
    for x in range(0, 900, 60):
        draw.line([(x, 760), (x - 90, 1200)], fill=(30, 40, 52), width=3)
    try:
        font = ImageFont.truetype(r"C:\Windows\Fonts\georgiab.ttf", 74)
    except OSError:
        font = ImageFont.load_default()
    draw.text((450, 900), TITLE, font=font, fill=(240, 234, 220), anchor="mm")
    img.save(path)


def figure_image(path: Path) -> None:
    img = Image.new("RGB", (800, 500), (232, 236, 240))
    draw = ImageDraw.Draw(img)
    draw.rectangle((0, 360, 800, 500), fill=(180, 196, 210))
    for i in range(12):
        x = 40 + i * 64
        draw.line([(x, 300), (x, 390)], fill=(120, 132, 145), width=4)
    draw.ellipse((560, 60, 660, 160), fill=(246, 238, 214))
    img.save(path)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    tmp_cover = OUT_DIR / "_cover.png"
    tmp_figure = OUT_DIR / "_figure.png"
    cover_image(tmp_cover)
    figure_image(tmp_figure)

    chapters = build_chapters()

    with ZipFile(OUT, "w") as z:
        # mimetype 必须是第一个条目且不压缩，否则阅读器会拒绝识别
        z.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
        z.writestr("META-INF/container.xml", CONTAINER, compress_type=ZIP_DEFLATED)
        z.writestr("OEBPS/content.opf", opf(chapters), compress_type=ZIP_DEFLATED)
        z.writestr("OEBPS/nav.xhtml", nav(chapters), compress_type=ZIP_DEFLATED)
        z.writestr("OEBPS/style.css", STYLE, compress_type=ZIP_DEFLATED)
        z.writestr("OEBPS/images/cover.png", tmp_cover.read_bytes(), compress_type=ZIP_DEFLATED)
        z.writestr("OEBPS/images/figure.png", tmp_figure.read_bytes(), compress_type=ZIP_DEFLATED)
        for title, chapter_id, paragraphs, extra in chapters:
            z.writestr(
                f"OEBPS/{chapter_id}.xhtml",
                chapter(title, chapter_id, paragraphs, extra),
                compress_type=ZIP_DEFLATED,
            )

    tmp_cover.unlink()
    tmp_figure.unlink()
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes, {len(chapters)} chapters)")


if __name__ == "__main__":
    main()
