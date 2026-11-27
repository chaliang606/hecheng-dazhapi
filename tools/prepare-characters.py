#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Prepare the 11 local character images and matching collision circles.

Requires Pillow and NumPy. Original files are read only.
  python tools/prepare-characters.py path/to/source-art
  python tools/prepare-characters.py path/to/source-art --preview work/preview.jpg
"""
import argparse
from collections import deque
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parents[1]
SIZE = 512
FILL = 0.92
SCALE = SIZE * FILL / 2
TIERS = [
    ('蚁人.png', 'antman', '蚁人', 17),
    ('小浣熊.jpeg', 'raccoon', '小浣熊', 22),
    ('mj.jpeg', 'mj', 'MJ', 31),
    ('小丑.jpeg', 'joker', '小丑', 38),
    ('古一.png', 'ancient-one', '古一', 47),
    ('美队.jpeg', 'captain', '美队', 57),
    ('钢铁侠.jpeg', 'ironman', '钢铁侠', 68),
    ('雷神.png', 'thor', '雷神', 80),
    ('绿巨人.png', 'hulk', '绿巨人', 93),
    ('灭霸.png', 'thanos', '灭霸', 107),
    ('大专.png', 'dazhuan', '大专', 124),
]


def remove_black_background(im):
    """Only remove near-black pixels connected to an image edge.

    Dark eyes, clothing and other enclosed details retain their original color.
    Work at <=1024px; the shipped version only needs a 512px canvas.
    """
    im = ImageOps.contain(im.convert('RGB'), (1024, 1024))
    rgb = np.asarray(im)
    h, w = rgb.shape[:2]
    near_black = rgb.max(axis=2) <= 30
    outside = np.zeros((h, w), dtype=bool)
    todo = deque()
    for x in range(w):
        if near_black[0, x]:
            outside[0, x] = True
            todo.append((0, x))
        if near_black[h - 1, x]:
            outside[h - 1, x] = True
            todo.append((h - 1, x))
    for y in range(1, h - 1):
        if near_black[y, 0]:
            outside[y, 0] = True
            todo.append((y, 0))
        if near_black[y, w - 1]:
            outside[y, w - 1] = True
            todo.append((y, w - 1))
    while todo:
        y, x = todo.popleft()
        for yy, xx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= yy < h and 0 <= xx < w and near_black[yy, xx] and not outside[yy, xx]:
                outside[yy, xx] = True
                todo.append((yy, xx))
    alpha = np.where(outside, 0, 255).astype(np.uint8)
    out = im.convert('RGBA')
    out.putalpha(Image.fromarray(alpha))
    return out


def normalize(path):
    im = ImageOps.exif_transpose(Image.open(path))
    im = im.convert('RGBA') if 'A' in im.getbands() else remove_black_background(im)
    alpha = np.asarray(im.getchannel('A'))
    ys, xs = np.nonzero(alpha > 16)
    if not len(xs):
        raise ValueError('Image has no visible pixels: ' + str(path))
    im = im.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    ratio = round(SIZE * FILL) / max(im.size)
    im = im.resize((max(1, round(im.width * ratio)), max(1, round(im.height * ratio))), Image.Resampling.LANCZOS)
    out = Image.new('RGBA', (SIZE, SIZE))
    out.alpha_composite(im, ((SIZE - im.width) // 2, (SIZE - im.height) // 2))
    return out


def distance_field(mask):
    """Conservative 8-neighbour distance transform, using only NumPy.

    Chamfer can overestimate Euclidean distance by ~8%; subtracting that margin
    keeps the resulting disks inside the opaque outline.
    """
    h, w = mask.shape
    d = np.where(mask, 1e6, 0).astype(np.float32)
    idx = np.arange(w, dtype=np.float32)
    diag = math.sqrt(2)
    for y in range(h):
        row = d[y]
        if y:
            prev = d[y - 1]
            np.minimum(row, prev + 1, out=row)
            np.minimum(row[1:], prev[:-1] + diag, out=row[1:])
            np.minimum(row[:-1], prev[1:] + diag, out=row[:-1])
        row[:] = np.minimum(row, np.minimum.accumulate(row - idx) + idx)
    for y in range(h - 1, -1, -1):
        row = d[y]
        if y < h - 1:
            nxt = d[y + 1]
            np.minimum(row, nxt + 1, out=row)
            np.minimum(row[1:], nxt[:-1] + diag, out=row[1:])
            np.minimum(row[:-1], nxt[1:] + diag, out=row[:-1])
        row[:] = np.minimum(row, np.minimum.accumulate((row + idx)[::-1])[::-1] - idx)
    return np.maximum(0, d * 0.92 - 1)


def build_circles(im):
    mask = np.asarray(im.getchannel('A')) > 128
    dt = distance_field(mask)
    yy, xx = np.mgrid[:SIZE, :SIZE]
    covered = np.zeros_like(mask)
    circles = []
    for _ in range(16):
        candidates = np.where(mask & ~covered, dt, 0)
        y, x = np.unravel_index(np.argmax(candidates), mask.shape)
        rad = float(dt[y, x])
        if rad < 3:
            break
        # Check the actual rasterized circle, then shrink if rounding reaches
        # a transparent pixel. No invisible collision outside the picture.
        disk = (xx - x) ** 2 + (yy - y) ** 2 <= rad * rad
        while np.any(disk & ~mask) and rad > 1:
            rad -= 0.5
            disk = (xx - x) ** 2 + (yy - y) ** 2 <= rad * rad
        circles.append([round((x + 0.5 - SIZE / 2) / SCALE, 5),
                        round((y + 0.5 - SIZE / 2) / SCALE, 5),
                        round(rad / SCALE, 5)])
        covered |= disk
    if not circles:
        raise ValueError('Could not create collision circles')
    recall = (covered & mask).sum() / mask.sum()
    return circles, float(recall), covered


def palette(im):
    rgba = np.asarray(im)
    pixels = rgba[:, :, :3][rgba[:, :, 3] > 192]
    rgb = np.median(pixels, axis=0)
    def color(v):
        return '#' + ''.join('%02x' % int(x) for x in np.clip(v, 0, 255))
    return [color(rgb), color(rgb * 0.65), color(rgb + (255 - rgb) * 0.6)]


def write_data(rows):
    header = '''/* Character textures and alpha-derived collision circles.
 * Generated by tools/prepare-characters.py. Canvas: 512px; subject fill: 0.92.
 * The renderer draws the canvas into a 2r / 0.92 square.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FruitData = factory();
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const RAW = '''
    body = json.dumps(rows, ensure_ascii=False, indent=2)
    footer = ''';

  const MERGE_SCORE = [0, 1, 3, 6, 10, 15, 21, 28, 36, 45, 55];
  const SPAWN_TIERS = [0, 1, 2, 3, 4];
  const SPAWN_WEIGHTS = [0.28, 0.24, 0.20, 0.16, 0.12];
  const FRUITS = RAW.map(function (f, tier) {
    let bound = 0, area = 0, left = 0, right = 0, top = 0, bottom = 0;
    for (let i = 0; i < f.circles.length; i++) {
      const c = f.circles[i];
      bound = Math.max(bound, Math.sqrt(c[0] * c[0] + c[1] * c[1]) + c[2]);
      area += c[2] * c[2];
      left = Math.max(left, c[2] - c[0]);
      right = Math.max(right, c[2] + c[0]);
      top = Math.max(top, c[2] - c[1]);
      bottom = Math.max(bottom, c[2] + c[1]);
    }
    return {
      tier: tier, name: f.name, r: f.r, sprite: f.sprite,
      circles: f.circles, art: f.art, burst: f.burst,
      bound: bound, area: area,
      left: left * f.r, right: right * f.r, top: top * f.r, bottom: bottom * f.r,
      width: (left + right) * f.r, height: (top + bottom) * f.r
    };
  });

  return { FRUITS: FRUITS, MERGE_SCORE: MERGE_SCORE, SPAWN_TIERS: SPAWN_TIERS,
           SPAWN_WEIGHTS: SPAWN_WEIGHTS, MAX_TIER: FRUITS.length - 1, ASSET_FILL: 0.92 };
});
'''
    (ROOT / 'js/core/fruits.js').write_text(header + body + footer, encoding='utf-8')


def preview(items, target):
    font_path = Path('C:/Windows/Fonts/msyh.ttc')
    font = ImageFont.truetype(str(font_path), 17) if font_path.exists() else ImageFont.load_default()
    sheet = Image.new('RGB', (1200, 690), '#fff3e0')
    draw = ImageDraw.Draw(sheet)
    for i, (im, cover, name) in enumerate(items):
        x = (i % 6) * 200
        y = (i // 6) * 345
        sheet.paste(im.resize((190, 190), Image.Resampling.LANCZOS), (x + 5, y + 5), im.resize((190, 190), Image.Resampling.LANCZOS))
        draw.text((x + 8, y + 200), '%02d %s' % (i + 1, name), font=font, fill='#4a3524')
        coverage = Image.new('RGBA', (SIZE, SIZE))
        coverage.putalpha(Image.fromarray((cover * 180).astype(np.uint8)))
        coverage.paste((64, 170, 90), (0, 0, SIZE, SIZE), coverage)
        thumb = Image.alpha_composite(im, coverage).resize((108, 108), Image.Resampling.LANCZOS)
        sheet.paste(thumb, (x + 46, y + 228), thumb)
    target.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(target)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('source', nargs='?', type=Path, default=ROOT / 'source-art',
                    help='Source image directory (default: source-art/ in the project)')
    ap.add_argument('--preview', type=Path)
    args = ap.parse_args()
    missing = [name for name, *_ in TIERS if not (args.source / name).is_file()]
    if missing:
        ap.error('Missing source images in %s: %s' % (args.source, ', '.join(missing)))
    out = ROOT / 'assets/characters'
    out.mkdir(parents=True, exist_ok=True)
    rows, pictures = [], []
    total = 0
    for i, (source, slug, name, radius) in enumerate(TIERS):
        im = normalize(args.source / source)
        filename = '%02d-%s.webp' % (i + 1, slug)
        dst = out / filename
        im.save(dst, 'WEBP', quality=90, method=6)
        circles, recall, cover = build_circles(im)
        colors = palette(im)
        rows.append(dict(name=name, r=radius, sprite='assets/characters/' + filename,
                         circles=circles,
                         art=dict(kind='portrait', top=colors[2], bottom=colors[0], line=colors[1]),
                         burst=colors))
        pictures.append((im, cover, name))
        size = dst.stat().st_size
        total += size
        print('%02d %-12s %5d bytes  %2d circles  coverage %.1f%%' %
              (i + 1, slug, size, len(circles), recall * 100))
    write_data(rows)
    print('TOTAL: %d bytes (%0.1f KiB)' % (total, total / 1024))
    if args.preview:
        preview(pictures, args.preview)
        print('Preview: ' + str(args.preview))


if __name__ == '__main__':
    main()
