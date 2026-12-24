#!/usr/bin/env python3
"""Turns JetBrains Mono into a pixel font whose square dots match the dithering.

Usage: make-pixel-font.py JetBrainsMono.ttf output.ttf
Needs fontTools and Pillow. The result is a modified version under the same OFL licence.
Crisp at font sizes that are multiples of 16px.
"""
import sys

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from PIL import Image, ImageDraw, ImageFont

EM = 16  # dots per em
DOT = 64  # font units per dot
WIDTH = 9  # dots per character
ASCENT, DESCENT = 13, 4
CHARS = [chr(code) for code in range(0x20, 0x7F)] + list("·×–—…−°")


def outline(dots):
    """Traces dots into closed loops, so neighbouring squares share no edge that could show as a seam."""
    edges = {}
    for x, y in dots:
        for start, end, neighbour in (
            ((x, y), (x, y + 1), (x - 1, y)),
            ((x, y + 1), (x + 1, y + 1), (x, y + 1)),
            ((x + 1, y + 1), (x + 1, y), (x + 1, y)),
            ((x + 1, y), (x, y), (x, y - 1)),
        ):
            if neighbour not in dots:
                edges.setdefault(start, []).append(end)
    while edges:
        start = next(iter(edges))
        loop, point, previous = [start], start, None
        while True:
            options = edges[point]
            # Where two dots touch only at a corner, turn right to keep their loops apart.
            if previous and len(options) > 1:
                dx, dy = point[0] - previous[0], point[1] - previous[1]
                options.sort(key=lambda end: (end[0] - point[0], end[1] - point[1]) != (dy, -dx))
            following = options.pop(0)
            if not options:
                del edges[point]
            if following == start:
                break
            loop.append(following)
            previous, point = point, following
        yield [
            p
            for i, p in enumerate(loop)
            if (loop[i - 1][0] - p[0]) * (loop[(i + 1) % len(loop)][1] - p[1])
            != (loop[i - 1][1] - p[1]) * (loop[(i + 1) % len(loop)][0] - p[0])
        ]


def main(source, target):
    font = ImageFont.truetype(source, EM)
    font.set_variation_by_axes([600])
    glyphs, widths = {".notdef": TTGlyphPen(None).glyph()}, {".notdef": (WIDTH * DOT, 0)}
    names, cmap = [".notdef"], {}
    for char in CHARS:
        image = Image.new("1", (EM * 2, EM * 2))
        draw = ImageDraw.Draw(image)
        draw.fontmode = "1"
        left = round((WIDTH - font.getlength(char)) / 2)
        draw.text((left + EM // 2, ASCENT), char, font=font, fill=1, anchor="ls")
        dots = {
            (x - EM // 2, ASCENT - 1 - y)
            for x in range(image.width)
            for y in range(image.height)
            if image.getpixel((x, y))
        }
        pen = TTGlyphPen(None)
        for loop in outline(dots):
            pen.moveTo((loop[0][0] * DOT, loop[0][1] * DOT))
            for x, y in loop[1:]:
                pen.lineTo((x * DOT, y * DOT))
            pen.closePath()
        name = f"uni{ord(char):04X}"
        names.append(name)
        cmap[ord(char)] = name
        glyphs[name] = pen.glyph()
        widths[name] = (WIDTH * DOT, min((x for x, _ in dots), default=0) * DOT)
    builder = FontBuilder(EM * DOT, isTTF=True)
    builder.setupGlyphOrder(names)
    builder.setupCharacterMap(cmap)
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics(widths)
    builder.setupHorizontalHeader(ascent=ASCENT * DOT, descent=-DESCENT * DOT)
    builder.setupNameTable(
        {
            "familyName": "Visux Mono",
            "styleName": "Regular",
            "copyright": "Pixelated from JetBrains Mono. Copyright 2020 The JetBrains Mono Project Authors",
            "licenseDescription": "SIL Open Font License, Version 1.1",
            "licenseInfoURL": "https://openfontlicense.org",
        }
    )
    builder.setupOS2(sTypoAscender=ASCENT * DOT, sTypoDescender=-DESCENT * DOT, usWinAscent=ASCENT * DOT, usWinDescent=DESCENT * DOT)
    builder.setupPost(isFixedPitch=1)
    builder.save(target)


main(*sys.argv[1:])
