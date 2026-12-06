#!/usr/bin/env python3
"""合成阴影混合模式测试板：验证 rebuild 对 MG Effect.blendMode 的消费。

产出 photoshop/design/shadow-test/：
  design.json          扁平节点列表（schema 与插件导出一致，纯 ASCII）
  padded/baseline.png  预期渲染结果（W3C Compositing 公式逐像素计算）
  padded/expected.json 每格预期色值 + 采样点（供验收比对）

画布 900x800，底色 #336699（bg 矩形 NORMAL 全覆盖），测试格 200x140：
  行0: NORMAL MULTIPLY SCREEN DARKEN
  行1: LIGHTEN OVERLAY SOFT_LIGHT HARD_LIGHT
  行2: COLOR_DODGE COLOR_BURN DIFFERENCE EXCLUSION
  行3: HUE SATURATION COLOR LUMINOSITY
  行4: ALPHA50（NORMAL 投影、颜色 alpha 0.5，验证透明度管道）

每格 = 形状矩形 120x80（#FF8000）+ DROP_SHADOW：offset(20,20)、
blur=0、spread=0（硬边阴影，预期值无需模拟高斯模糊）、投影色
#FF0080 alpha 1（ALPHA50 格 0.5）。投影向右下偏移 20px，暴露区
（右条+下条）直接对底色按投影混合模式合成——与 gen_blend_test 的
W3C blend() 同一公式。被形状覆盖的投影区显示形状色。

混合函数直接复用 gen_blend_test.py（同目录 import），保证两块
测试板的公式实现同源。
"""
import json
import os
import struct
import sys
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gen_blend_test import blend, to_byte  # noqa: E402

BG = (51, 102, 153)      # #336699
FG = (255, 128, 0)       # #FF8000 形状填充
SC = (255, 0, 128)       # #FF0080 投影色
CANVAS_W, CANVAS_H = 900, 800
CELL_W, CELL_H = 200, 140
SHAPE_W, SHAPE_H = 120, 80
OFF_X, OFF_Y = 20, 20
X0, Y0, DX, DY = 20, 20, 220, 155

ROWS = [
    ['NORMAL', 'MULTIPLY', 'SCREEN', 'DARKEN'],
    ['LIGHTEN', 'OVERLAY', 'SOFT_LIGHT', 'HARD_LIGHT'],
    ['COLOR_DODGE', 'COLOR_BURN', 'DIFFERENCE', 'EXCLUSION'],
    ['HUE', 'SATURATION', 'COLOR', 'LUMINOSITY'],
    ['ALPHA50'],
]


def rect_node(nid, name, parent, x, y, w, h, color, effects):
    return {
        'id': nid, 'name': name, 'type': 'RECTANGLE', 'parentId': parent,
        'visible': True,
        'absoluteBoundingBox': {'x': x, 'y': y, 'width': w, 'height': h},
        'absoluteRenderBounds': {'x': x, 'y': y, 'width': w, 'height': h},
        'rotation': 0, 'opacity': 1, 'blendMode': 'NORMAL', 'isMask': False,
        'cornerRadius': 0,
        'fills': [{'type': 'SOLID', 'visible': True, 'opacity': 1,
                   'color': {'r': color[0] / 255, 'g': color[1] / 255,
                             'b': color[2] / 255, 'a': 1}}],
        'strokes': [], 'strokeWeight': 1, 'strokeAlign': 'INSIDE',
        'hasImage': False, 'effects': effects, 'imagePath': None,
    }


def main(out_root):
    design_dir = os.path.join(out_root, 'shadow-test')
    padded_dir = os.path.join(design_dir, 'padded')
    os.makedirs(padded_dir, exist_ok=True)

    bg01 = tuple(v / 255 for v in BG)
    sc01 = tuple(v / 255 for v in SC)

    cells = []  # (name, cx, cy, expected_shadow_rgb)
    for r, row in enumerate(ROWS):
        for i, name in enumerate(row):
            cx, cy = X0 + i * DX, Y0 + r * DY
            if name == 'ALPHA50':
                a = 0.5
                mode = 'NORMAL'
                exp = [to_byte(0.5 * b + 0.5 * s) for b, s in zip(bg01, sc01)]
            else:
                a = 1.0
                mode = name
                exp = [to_byte(v) for v in blend(bg01, sc01, mode)]
            cells.append((name, cx, cy, exp, a, mode))

    nodes = []
    # 根画板：纯结构（空 fills，无快照 → 不建层不合并）
    nodes.append({
        'id': 'test:root', 'name': 'shadow-test', 'type': 'FRAME', 'parentId': None,
        'visible': True,
        'absoluteBoundingBox': {'x': 0, 'y': 0, 'width': CANVAS_W, 'height': CANVAS_H},
        'absoluteRenderBounds': {'x': 0, 'y': 0, 'width': CANVAS_W, 'height': CANVAS_H},
        'rotation': 0, 'opacity': 1, 'blendMode': 'PASS_THROUGH', 'isMask': False,
        'cornerRadius': 0, 'fills': [], 'strokes': [], 'strokeWeight': 1,
        'strokeAlign': 'INSIDE', 'hasImage': False, 'effects': [], 'imagePath': None,
        'clipsContent': True,
    })
    nodes.append(rect_node('test:bg', 'bg', 'test:root', 0, 0, CANVAS_W, CANVAS_H, BG, []))

    expected = {}
    for seq, (name, cx, cy, exp, alpha, mode) in enumerate(cells):
        fx = [{'type': 'DROP_SHADOW', 'visible': True, 'radius': 0, 'spread': 0,
               'blendMode': mode,
               'color': {'r': SC[0] / 255, 'g': SC[1] / 255, 'b': SC[2] / 255, 'a': alpha},
               'offset': {'x': OFF_X, 'y': OFF_Y}}]
        nodes.append(rect_node('test:s%d' % seq, 'shadow-' + name, 'test:root',
                               cx, cy, SHAPE_W, SHAPE_H, FG, fx))
        # 采样点：右条暴露区（cx+130, cy+60）、下条暴露区（cx+80, cy+90）、
        # 形状内部（cx+60, cy+40）、格内纯底（cx+180, cy+120）
        expected[name] = {
            'shadow': list(exp),
            'alpha': alpha,
            'samples': {
                'shadowA': [cx + 130, cy + 60],
                'shadowB': [cx + 80, cy + 90],
                'shape': [cx + 60, cy + 40],
                'bg': [cx + 180, cy + 120],
            },
        }

    data = {
        'version': 'test', 'source': 'synthetic', 'exportedAt': '2026-12-06',
        'page': {'name': 'shadow-test', 'width': CANVAS_W, 'height': CANVAS_H},
        'nodes': nodes,
        'baselinePath': 'baseline.png',
    }
    with open(os.path.join(design_dir, 'design.json'), 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)

    # 预期基准图：形状矩形 → 形状色；暴露投影区 → 投影预期色；其余 → 底色
    img = bytearray()
    for py in range(CANVAS_H):
        img.append(0)  # filter type 0
        for px in range(CANVAS_W):
            c = BG
            for name, cx, cy, exp, _a, _m in cells:
                if cx <= px < cx + SHAPE_W and cy <= py < cy + SHAPE_H:
                    c = FG
                    break
                if cx + OFF_X <= px < cx + OFF_X + SHAPE_W and \
                   cy + OFF_Y <= py < cy + OFF_Y + SHAPE_H:
                    c = exp
                    break
            img.extend(bytes(c))
    png = b'\x89PNG\r\n\x1a\n'
    for chunk_type, payload in [
        (b'IHDR', struct.pack('>IIBBBBB', CANVAS_W, CANVAS_H, 8, 2, 0, 0, 0)),
        (b'IDAT', zlib.compress(bytes(img), 9)),
        (b'IEND', b''),
    ]:
        png += struct.pack('>I', len(payload)) + chunk_type + payload
        png += struct.pack('>I', zlib.crc32(chunk_type + payload) & 0xFFFFFFFF)
    with open(os.path.join(padded_dir, 'baseline.png'), 'wb') as f:
        f.write(png)

    with open(os.path.join(padded_dir, 'expected.json'), 'w', encoding='utf-8') as f:
        json.dump({'bg': list(BG), 'fg': list(FG), 'shadow': list(SC),
                   'cells': expected}, f, indent=1)

    print('画板节点数:', len(nodes))
    print('%-14s %s' % ('cell', 'expected shadow RGB'))
    for name, _cx, _cy, exp, _a, _m in cells:
        print('%-14s %s' % (name, exp))


if __name__ == '__main__':
    target = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), '..', 'photoshop', 'design')
    main(target)
