#!/usr/bin/env python3
"""合成混合模式测试板：19 个 MG BlendMode 枚举全覆盖。

产出 photoshop/design/blend-test/：
  design.json          扁平节点列表（schema 与插件导出一致，纯 ASCII）
  padded/baseline.png  预期渲染结果（W3C Compositing 公式逐格计算）
  padded/expected.json 每个测试格的预期色值（供验收脚本比对）

画布 900x800，底色 #336699（bg 矩形 NORMAL 全覆盖），测试格 200x140：
  行0: DARKEN MULTIPLY COLOR_BURN LIGHTEN
  行1: SCREEN COLOR_DODGE OVERLAY SOFT_LIGHT
  行2: HARD_LIGHT DIFFERENCE EXCLUSION HUE
  行3: SATURATION COLOR LUMINOSITY PLUS_DARKER(预期降级 normal)
  行4: 组NORMAL(内含DIFFERENCE子层) 组PASS_THROUGH(内含DIFFERENCE子层)
       叶子NORMAL PLUS_LIGHTER(预期降级 normal)

前景统一 #FF8000。组语义差异：隔离组内 DIFFERENCE 对透明底混合=子层原色；
穿透组内 DIFFERENCE 直接对画布底色混合。
"""
import json
import math
import os
import struct
import sys
import zlib

BG = (51, 102, 153)      # #336699
FG = (255, 128, 0)       # #FF8000
CANVAS_W, CANVAS_H = 900, 800
CELL_W, CELL_H = 200, 140
X0, Y0, DX, DY = 20, 20, 220, 155

ROW0 = ['DARKEN', 'MULTIPLY', 'COLOR_BURN', 'LIGHTEN']
ROW1 = ['SCREEN', 'COLOR_DODGE', 'OVERLAY', 'SOFT_LIGHT']
ROW2 = ['HARD_LIGHT', 'DIFFERENCE', 'EXCLUSION', 'HUE']
ROW3 = ['SATURATION', 'COLOR', 'LUMINOSITY', 'PLUS_DARKER']
ROW4 = ['GROUP_NORMAL_DIFF', 'GROUP_PASSTHROUGH_DIFF', 'NORMAL', 'PLUS_LIGHTER']


def lum(c):
    return 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]


def clip_color(c):
    l = lum(c)
    mn, mx = min(c), max(c)
    out = []
    for v in c:
        if mn < 0:
            v = l + (v - l) * l / (l - mn) if l != mn else l
        if mx > 1:
            v = l + (v - l) * (1 - l) / (mx - l) if mx != l else l
        out.append(min(1.0, max(0.0, v)))
    return tuple(out)


def set_lum(c, l):
    d = l - lum(c)
    return clip_color((c[0] + d, c[1] + d, c[2] + d))


def sat(c):
    return max(c) - min(c)


def set_sat(c, s):
    idx = sorted(range(3), key=lambda i: c[i])  # [min, mid, max]
    out = [0.0, 0.0, 0.0]
    cmin, cmid, cmax = c[idx[0]], c[idx[1]], c[idx[2]]
    if cmax > cmin:
        out[idx[1]] = (cmid - cmin) * s / (cmax - cmin)
        out[idx[2]] = s
    return tuple(out)


def soft_light_d(x):
    if x <= 0.25:
        return ((16 * x - 12) * x + 4) * x
    return math.sqrt(x)


def blend(cb, cs, mode):
    """cb/cs 为 0..1 三元组，返回混合结果 0..1 三元组（W3C Compositing）。"""
    r, g, b = cb
    s_r, s_g, s_b = cs
    if mode == 'NORMAL':
        return cs
    if mode == 'DARKEN':
        return (min(r, s_r), min(g, s_g), min(b, s_b))
    if mode == 'MULTIPLY':
        return (r * s_r, g * s_g, b * s_b)
    if mode == 'COLOR_BURN':
        def burn(x, y):
            if x == 1:
                return 1.0
            if y == 0:
                return 0.0
            return 1 - min(1.0, (1 - x) / y)
        return (burn(r, s_r), burn(g, s_g), burn(b, s_b))
    if mode == 'LIGHTEN':
        return (max(r, s_r), max(g, s_g), max(b, s_b))
    if mode == 'SCREEN':
        return (s_r + r - r * s_r, s_g + g - g * s_g, s_b + b - b * s_b)
    if mode == 'COLOR_DODGE':
        def dodge(x, y):
            if x == 0:
                return 0.0
            if y == 1:
                return 1.0
            return min(1.0, x / (1 - y))
        return (dodge(r, s_r), dodge(g, s_g), dodge(b, s_b))
    if mode == 'OVERLAY':
        def ovl(x, y):
            return 2 * x * y if x <= 0.5 else 1 - 2 * (1 - x) * (1 - y)
        return (ovl(r, s_r), ovl(g, s_g), ovl(b, s_b))
    if mode == 'SOFT_LIGHT':
        def soft(x, y):
            if y <= 0.5:
                return x - (1 - 2 * y) * x * (1 - x)
            return x + (2 * y - 1) * (soft_light_d(x) - x)
        return (soft(r, s_r), soft(g, s_g), soft(b, s_b))
    if mode == 'HARD_LIGHT':
        def hard(x, y):
            return 2 * y * x if y <= 0.5 else 1 - 2 * (1 - y) * (1 - x)
        return (hard(r, s_r), hard(g, s_g), hard(b, s_b))
    if mode == 'DIFFERENCE':
        return (abs(r - s_r), abs(g - s_g), abs(b - s_b))
    if mode == 'EXCLUSION':
        return (r + s_r - 2 * r * s_r, g + s_g - 2 * g * s_g, b + s_b - 2 * b * s_b)
    if mode == 'HUE':
        return set_lum(set_sat(cs, sat(cb)), lum(cb))
    if mode == 'SATURATION':
        return set_lum(set_sat(cb, sat(cs)), lum(cb))
    if mode == 'COLOR':
        return set_lum(cs, lum(cb))
    if mode == 'LUMINOSITY':
        return set_lum(cb, lum(cs))
    # PLUS_DARKER / PLUS_LIGHTER：PS 无对应，rebuild 降级 normal
    if mode in ('PLUS_DARKER', 'PLUS_LIGHTER'):
        return cs
    raise ValueError('unknown mode ' + mode)


def to_byte(v):
    return int(round(min(1.0, max(0.0, v)) * 255))


def rect_node(nid, name, parent, x, y, w, h, color, mode='PASS_THROUGH', ntype='RECTANGLE'):
    # GROUP 是纯结构节点：fills 必须为空（真实插件导出中无填充容器即如此），
    # 否则 rebuild 会按「实心填充容器」给它建形状层，污染组语义测试格
    fills = [] if ntype == 'GROUP' else [
        {'type': 'SOLID', 'visible': True, 'opacity': 1,
         'color': {'r': color[0] / 255, 'g': color[1] / 255, 'b': color[2] / 255, 'a': 1}}]
    return {
        'id': nid, 'name': name, 'type': ntype, 'parentId': parent,
        'visible': True,
        'absoluteBoundingBox': {'x': x, 'y': y, 'width': w, 'height': h},
        'absoluteRenderBounds': {'x': x, 'y': y, 'width': w, 'height': h},
        'rotation': 0, 'opacity': 1, 'blendMode': mode, 'isMask': False,
        'cornerRadius': 0,
        'fills': fills,
        'strokes': [], 'strokeWeight': 1, 'strokeAlign': 'INSIDE',
        'hasImage': False, 'effects': [], 'imagePath': None,
    }


def main(out_root):
    design_dir = os.path.join(out_root, 'blend-test')
    padded_dir = os.path.join(design_dir, 'padded')
    os.makedirs(padded_dir, exist_ok=True)

    nodes = []
    expected = {}

    # 根画板：纯结构（空 fills，无快照 → 不建层不合并）
    nodes.append({
        'id': 'test:root', 'name': 'blend-test', 'type': 'FRAME', 'parentId': None,
        'visible': True,
        'absoluteBoundingBox': {'x': 0, 'y': 0, 'width': CANVAS_W, 'height': CANVAS_H},
        'absoluteRenderBounds': {'x': 0, 'y': 0, 'width': CANVAS_W, 'height': CANVAS_H},
        'rotation': 0, 'opacity': 1, 'blendMode': 'PASS_THROUGH', 'isMask': False,
        'cornerRadius': 0, 'fills': [], 'strokes': [], 'strokeWeight': 1,
        'strokeAlign': 'INSIDE', 'hasImage': False, 'effects': [], 'imagePath': None,
        'clipsContent': True,
    })
    # 背景矩形（底层，NORMAL）
    nodes.append(rect_node('test:bg', 'bg', 'test:root', 0, 0, CANVAS_W, CANVAS_H, BG))

    # 叶子模式格
    leaf_rows = [ROW0, ROW1, ROW2, ROW3, ROW4]
    seq = 0
    for r, row in enumerate(leaf_rows):
        for i, mode in enumerate(row):
            x = X0 + i * DX
            y = Y0 + r * DY
            if mode == 'GROUP_NORMAL_DIFF' or mode == 'GROUP_PASSTHROUGH_DIFF':
                gmode = 'NORMAL' if mode == 'GROUP_NORMAL_DIFF' else 'PASS_THROUGH'
                gid = 'test:g%d' % seq
                nodes.append(rect_node(gid, 'grp-' + mode, 'test:root', x, y, CELL_W, CELL_H,
                                       FG, mode=gmode, ntype='GROUP'))
                seq += 1
                cid = 'test:c%d' % seq
                seq += 1
                nodes.append(rect_node(cid, 'diff-in-' + mode, gid, x, y, CELL_W, CELL_H,
                                       FG, mode='DIFFERENCE'))
                if gmode == 'NORMAL':
                    # 隔离组：子层对组内透明底混合 → 原色直出
                    exp = FG
                else:
                    # 穿透组：子层直接对底色混合
                    exp = tuple(to_byte(v) for v in blend(
                        tuple(v / 255 for v in BG), tuple(v / 255 for v in FG), 'DIFFERENCE'))
                expected[mode] = list(exp)
            else:
                nid = 'test:m%d' % seq
                seq += 1
                nodes.append(rect_node(nid, 'bm-' + mode, 'test:root', x, y, CELL_W, CELL_H,
                                       FG, mode=mode))
                expected[mode] = [to_byte(v) for v in blend(
                    tuple(v / 255 for v in BG), tuple(v / 255 for v in FG), mode)]

    data = {
        'version': 'test', 'source': 'synthetic', 'exportedAt': '2026-12-06',
        'page': {'name': 'blend-test', 'width': CANVAS_W, 'height': CANVAS_H},
        'nodes': nodes,
        'baselinePath': 'baseline.png',
    }
    with open(os.path.join(design_dir, 'design.json'), 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)

    # 预期基准图
    img = bytearray()
    bg_b = BG  # 已是 8-bit，勿再过 to_byte（其输入约定 0..1）
    for py in range(CANVAS_H):
        img.append(0)  # filter type 0
        for px in range(CANVAS_W):
            cell = None
            for r, row in enumerate(leaf_rows):
                for i, mode in enumerate(row):
                    cx, cy = X0 + i * DX, Y0 + r * DY
                    if cx <= px < cx + CELL_W and cy <= py < cy + CELL_H:
                        cell = mode
            c = expected[cell] if cell else bg_b
            img.extend(bytes(c))
    png = b'\x89PNG\r\n\x1a\n'
    for chunk_type, payload in [
        (b'IHDR', struct.pack('>IIBBBBB', CANVAS_W, CANVAS_H, 8, 2, 0, 0, 0)),
        (b'IDAT', zlib.compress(bytes(img), 9)),
        (b'IEND', b''),
    ]:
        png += struct.pack('>I', len(payload)) + chunk_type + payload
        png += struct.pack('>I', zlib.crc32(chunk_type + payload) & 0xFFFFFFFF)
    for tgt in (os.path.join(padded_dir, 'baseline.png'),):
        with open(tgt, 'wb') as f:
            f.write(png)

    with open(os.path.join(padded_dir, 'expected.json'), 'w', encoding='utf-8') as f:
        json.dump({'bg': list(bg_b), 'fg': list(FG), 'cells': expected}, f, indent=1)

    print('画板节点数:', len(nodes))
    print('%-24s %s' % ('cell', 'expected RGB'))
    for k, v in expected.items():
        print('%-24s %s' % (k, v))


if __name__ == '__main__':
    target = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), '..', 'photoshop', 'design')
    main(target)
