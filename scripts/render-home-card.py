"""Regenerate src/juicescan-card.png with Pillow 12.3 and Menlo (regular and bold)."""
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont

SRC = Path(__file__).resolve().parents[1] / "src"
FONT = "/System/Library/Fonts/Menlo.ttc"
PAPER, INK, TEAL = "#f6c9c0", "#2c2018", "#0b6262"

card = Image.new("RGB", (1200, 630), PAPER)
draw = ImageDraw.Draw(card)


def word(text, x, y, width, height):
    mask = Image.new("L", (950, 250))
    font = ImageFont.truetype(FONT, size=180, index=1)
    ImageDraw.Draw(mask).text((0, 0), text, font=font, fill=255, stroke_width=1)
    mask = mask.crop(mask.getbbox()).resize((width, height), Image.Resampling.LANCZOS)
    card.paste(INK, (x, y, x + width, y + height), mask)


for i, color in enumerate([TEAL, "#2a6144", "#88152d", INK, "#88401d"]):
    draw.rectangle((71 + i * 28, 65, 90 + i * 28, 84), fill=color)
word("JUICE", 64, 124, 562, 143)
word("SCAN", 67, 294, 457, 143)
draw.text((70, 507), "Juicebox V6 explorer", font=ImageFont.truetype(FONT, 39), fill=INK)

for x in range(725, 1139, 42):
    for y in range(94, 544, 42):
        draw.rectangle((x, y, x + 2, y + 2), fill="#dfb0a3")

# Extract the brand peach from the first frame of the existing animation.
peach = Image.open(SRC / "jblogo.gif").convert("RGB").crop((301, 25, 702, 467))
peach = peach.resize((365, 402), Image.Resampling.LANCZOS)
paper = Image.new("RGB", peach.size, PAPER)
contrast = ImageChops.difference(peach, paper).convert("L")
mask = contrast.point(lambda value: 255 if value > 3 else 0)
card.paste(peach, (738, 110), mask)

for x, y, dx, dy in [(702, 80, 1, 1), (1142, 80, -1, 1), (702, 541, 1, -1), (1142, 541, -1, -1)]:
    draw.line((x, y + dy * 34, x, y, x + dx * 34, y), fill=TEAL, width=4)

# Below the beam, expose the same silhouette as a staggered halftone.
lower = (0, 237, 365, 402)
card.paste(Image.blend(peach, paper, 0.75).crop(lower), (738, 347), mask.crop(lower))
dots = Image.new("L", peach.size)
dot_draw = ImageDraw.Draw(dots)
for y in range(237, 402, 7):
    for x in range((y // 7 % 2) * 3, 365, 7):
        if mask.getpixel((x, y)):
            size = 2 if contrast.getpixel((x, y)) > 45 else 1
            dot_draw.rectangle((x, y, x + size, y + size), fill=255)
card.paste(TEAL, (738, 110, 1103, 512), dots)
draw.line((685, 346, 1157, 346), fill=TEAL, width=3)
draw.rectangle((679, 339, 687, 353), fill=TEAL)
draw.rectangle((1156, 339, 1164, 353), fill=TEAL)
card.quantize(colors=80, dither=Image.Dither.NONE).save(SRC / "juicescan-card.png", optimize=True)
