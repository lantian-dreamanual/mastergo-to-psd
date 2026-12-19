#!/usr/bin/env python3
"""本地模拟 rebuild-ps.jsx 的 pad 合成规则，对比当前规则与修复规则的差异。

用法: python3 tools/simulate_rebuild.py <design_dir>
输出: <design_dir>/sim_current.png / sim_fixed.png 及差异统计
"""
import json
import os
import sys

from PIL import Image, ImageChops, ImageDraw

W, H = 750, 1625


def load_nodes(design_dir):
    with open(os.path.join(design_dir, 'design.json'), encoding='utf-8') as f:
        return json.load(f)['nodes']


def load_canvas(design_dir):
    """画布尺寸从 design.json 读，画板尺寸随导出变化。"""
    with open(os.path.join(design_dir, 'design.json'), encoding='utf-8') as f:
        p = json.load(f).get('page') or {}
    return max(1, int(round(p.get('width', 750)))), max(1, int(round(p.get('height', 1625))))


def visible_fills(node):
    return [f for f in (node.get('fills') or []) if f.get('visible') is not False]


def is_solid_shape(node):
    if node['type'] not in ('RECTANGLE', 'ELLIPSE'):
        return False
    return any(f.get('type') == 'SOLID' for f in visible_fills(node))


def build_skip_descendants(nodes):
    """布尔组后代 skip 集合：布尔组自身渲染快照，其全部后代（含嵌套布尔组）跳过。
    判定方式：沿 parentId 上溯祖先链，遇到 BOOLEAN_OPERATION 即为布尔后代。"""
    by_id = {n['id']: n for n in nodes}
    skip = set()
    for n in nodes:
        cur = by_id.get(n.get('parentId'))
        depth = 0
        while cur is not None and depth < 100:
            if cur['type'] == 'BOOLEAN_OPERATION':
                skip.add(n['id'])
                break
            cur = by_id.get(cur.get('parentId'))
            depth += 1
    return skip


def build_decor_sets(nodes):
    """装饰背景组：容器 renderBounds 起点在画布外（x/y<0）→ 整组置入快照、
    后代跳过。返回 (decorRoot 集合, 后代 skip 集合)。"""
    by_id = {n['id']: n for n in nodes}
    children_of = {}
    for n in nodes:
        pid = n.get('parentId')
        if pid:
            children_of.setdefault(pid, []).append(n)
    root, skip = set(), set()
    for n in nodes:
        if n['type'] not in ('GROUP', 'FRAME', 'INSTANCE'):
            continue
        rb = n.get('absoluteRenderBounds') or {}
        if rb.get('x', 0) >= 0 and rb.get('y', 0) >= 0:
            continue
        root.add(n['id'])
        stack = list(children_of.get(n['id'], []))
        while stack:
            c = stack.pop()
            skip.add(c['id'])
            stack.extend(children_of.get(c['id'], []))
    return root, skip


def build_ancestor_sets(nodes):
    """返回 (skip_hidden, skip_mask_desc, skip_subtree)。
    hidden: 祖先 visible=false；mask_desc: 祖先 isMask=true（蒙版形状后代）；
    subtree: 含非 SOLID 可见填充的容器的全部后代（快照已含子内容）。"""
    by_id = {n['id']: n for n in nodes}
    skip_hidden, skip_mask, skip_sub = set(), set(), set()
    for n in nodes:
        cur = by_id.get(n.get('parentId'))
        depth = 0
        while cur is not None and depth < 200:
            if cur.get('visible') is False:
                skip_hidden.add(n['id'])
                break
            if cur.get('isMask'):
                skip_mask.add(n['id'])
                break
            cur = by_id.get(cur.get('parentId'))
            depth += 1
    for n in nodes:
        if n['type'] not in ('GROUP', 'FRAME', 'INSTANCE'):
            continue
        fills = [f for f in (n.get('fills') or []) if f.get('visible') is not False]
        if not fills or all(f.get('type') == 'SOLID' for f in fills):
            continue
        stack = list(n.get('children') or [])
        while stack:
            c = stack.pop()
            skip_sub.add(c['id'])
            stack.extend(c.get('children') or [])
    return skip_hidden, skip_mask, skip_sub


def bbox_coverage(design_dir, i, n, pad_cache):
    """bbox 内不透明像素占比（与 pad_layers manifest 同口径，阈值 alpha>8）"""
    path = os.path.join(design_dir, 'padded', 'L%d.png' % i)
    if not os.path.exists(path):
        return None
    img = pad_cache.get(i)
    if img is None:
        img = Image.open(path).convert('RGBA')
        pad_cache[i] = img
    b = n.get('absoluteBoundingBox') or {}
    if not b:
        return None
    x0 = max(0, int(b['x'])); y0 = max(0, int(b['y']))
    x1 = min(W, int(b['x'] + img.size[0])); y1 = min(H, int(b['y'] + img.size[1]))
    w = max(0, x1 - x0); h = max(0, y1 - y0)
    if w == 0 or h == 0:
        return None
    # 只取与画布相交区域对应的 pad 像素
    px = img.crop((x0, y0, x1, y1)).getdata()
    opaque = sum(1 for p in px if p[3] > 8)
    return opaque / (w * h)


def split_name_tokens(name):
    s = str(name or '')
    out, cur = [], ''
    for ch in s:
        if ch in '-_ /.':
            if cur:
                out.append(cur)
            cur = ''
        else:
            cur += ch
    if cur:
        out.append(cur)
    return out


def has_ascii_word(name, words):
    toks = split_name_tokens(name)
    return any(t.lower() in words for t in toks)


def has_cjk_key(name, keys):
    s = str(name or '')
    return any(k in s for k in keys)


def is_keep_name(name):
    return has_ascii_word(name, {'keep'}) or has_cjk_key(name, ('保留',))


def is_merge_name(name):
    return has_ascii_word(name, {'icon', 'bg'}) or has_cjk_key(name, ('图标', '背景'))


def has_text_or_solid(nodes, kids, nid, depth=0):
    for c in kids.get(nid, []):
        if c['type'] == 'TEXT':
            return True
        if c['type'] in ('RECTANGLE', 'ELLIPSE'):
            if any(f.get('visible') is not False and f.get('type') == 'SOLID'
                   for f in (c.get('fills') or [])):
                return True
        # 非实心填充（图片/渐变）后代阻断合并（与 rebuild-ps.jsx 同步）：
        # 地图 image + 定位 icon 都是 IMAGE 填充，容器 121 曾被纯矢量兜底
        # 误判整体烙成快照（2026-12-05 维修工程师信息卡片实测）
        if any(f.get('visible') is not False and f.get('type') != 'SOLID'
               for f in (c.get('fills') or [])):
            return True
        if depth < 50 and has_text_or_solid(nodes, kids, c['id'], depth + 1):
            return True
    return False


def build_icon_sets(nodes):
    """合并容器判定（与 rebuild-ps.jsx 保持一致）：
    ① keep/保留 豁免；② icon/bg/图标/背景 强制合并；③ 纯矢量容器兜底。
    返回 (icon_root, skip_icon_desc)。"""
    by_id = {n['id']: n for n in nodes}
    kids = {}
    for n in nodes:
        pid = n.get('parentId')
        if pid and pid in by_id:
            kids.setdefault(pid, []).append(n)
    icon_root, skip_desc = set(), set()
    for n in nodes:
        if n['type'] not in ('GROUP', 'FRAME', 'INSTANCE'):
            continue
        if is_keep_name(n.get('name')):
            continue
        want = is_merge_name(n.get('name')) or (
            not has_text_or_solid(nodes, kids, n['id'])
            and bool(kids.get(n['id'])))
        if not want:
            continue
        if n['id'] in skip_desc:
            continue  # 已被外层合并容器吞并
        if not n.get('imagePath'):
            continue  # 快照缺失时不能吞并后代
        icon_root.add(n['id'])
        for m in nodes:
            if m is n:
                continue
            cur = by_id.get(m.get('parentId'))
            guard = 0
            while cur is not None and guard < 200:
                if cur['id'] == n['id']:
                    skip_desc.add(m['id'])
                    break
                cur = by_id.get(cur.get('parentId')) if cur.get('parentId') else None
                guard += 1
    return icon_root, skip_desc


def build_mask_sets(nodes, icon_root, skip_icon):
    """蒙版容器：直接子节点含 isMask 的容器 → 整图置入快照（MasterGo 渲染器
    导出容器快照时已应用蒙版），后代全跳过。合并容器优先（其快照已含蒙版
    效果）；快照缺失的容器不启用（内容兄弟按现行规则渲染、无裁剪）。
    返回 (mask_root, skip_mask_desc)。"""
    by_id = {n['id']: n for n in nodes}
    kids = {}
    for n in nodes:
        kids.setdefault(n.get('parentId'), []).append(n)
    mask_root, skip_desc = set(), set()
    for n in nodes:
        if n['type'] not in ('GROUP', 'FRAME', 'INSTANCE'):
            continue
        if n['id'] in icon_root or n['id'] in skip_icon:
            continue
        children = kids.get(n['id'], [])
        if not any(c.get('isMask') for c in children):
            continue
        if not n.get('imagePath'):
            continue
        mask_root.add(n['id'])
        for m in nodes:
            if m is n:
                continue
            cur = by_id.get(m.get('parentId'))
            guard = 0
            while cur is not None and guard < 200:
                if cur['id'] == n['id']:
                    skip_desc.add(m['id'])
                    break
                cur = by_id.get(cur.get('parentId')) if cur.get('parentId') else None
                guard += 1
    return mask_root, skip_desc


def composite(nodes, rules, design_dir, W, H):
    canvas = Image.new('RGBA', (W, H), (255, 255, 255, 255))
    skip_desc = build_skip_descendants(nodes)
    decor_root, skip_decor = build_decor_sets(nodes)
    skip_hidden, skip_mask, skip_sub = build_ancestor_sets(nodes)
    icon_root, skip_icon = build_icon_sets(nodes)
    mask_root, skip_mask_desc = build_mask_sets(nodes, icon_root, skip_icon)
    pad_cache = {}
    # 与 rebuild 同口径：读 pad_layers manifest 的 fill 真实性得分
    manifest = {}
    mpath = os.path.join(design_dir, 'padded', 'manifest.json')
    if os.path.exists(mpath):
        with open(mpath, encoding='utf-8') as f:
            manifest = json.load(f)
    clip_extras = {}
    cepath = os.path.join(design_dir, 'padded', 'clip-extras.json')
    if os.path.exists(cepath):
        with open(cepath, encoding='utf-8') as f:
            clip_extras = json.load(f)
    placed = []
    for i, n in enumerate(nodes):
        if n.get('visible') is False or n['id'] in skip_hidden:
            continue
        box = n.get('absoluteBoundingBox') or {}
        zero_box = not box or box.get('width', 0) <= 0 or box.get('height', 0) <= 0
        if zero_box and not n.get('imagePath'):
            continue  # 零尺寸且无快照（45° 直线等有快照时走 place）
        ctx = {
            'desc_skip': n['id'] in skip_desc,
            'decor_root': n['id'] in decor_root,
            'decor_skip': n['id'] in skip_decor,
            'mask_skip': n.get('isMask') or n['id'] in skip_mask or n['id'] in skip_mask_desc,
            'mask_root': n['id'] in mask_root,
            'sub_skip': n['id'] in skip_sub,
            'icon_root': n['id'] in icon_root,
            'icon_skip': n['id'] in skip_icon,
            'fill_score': manifest.get(str(i), {}).get('fill'),
        }
        action = rules(n, ctx)
        if action == 'skip':
            continue
        # text/shape/place 模拟：优先用 pad 的整幅 L 图（genL 兼容模式导出）；
        # 插件默认导出不含 L 图 → 回退节点快照 img/{i}.png 按 rebuild 同口径
        # 定位（rb/b 尺寸匹配 → 旋转 90° 重试 → 中心兜底），近似度足够做
        # 合成正确性验证
        path = os.path.join(design_dir, 'padded', 'L%d.png' % i)
        if os.path.exists(path):
            layer = Image.open(path).convert('RGBA')
        else:
            ipath = os.path.join(design_dir, 'img', '%d.png' % i)
            if not os.path.exists(ipath):
                continue
            img = Image.open(ipath).convert('RGBA')
            rb = n.get('absoluteRenderBounds') or {}
            box_use = None
            for cand in (rb, box):
                if cand and abs(cand.get('width', 0) - img.size[0]) <= 2 \
                        and abs(cand.get('height', 0) - img.size[1]) <= 2:
                    box_use = cand
                    break
            if box_use is None:
                img = img.transpose(Image.ROTATE_90)
                for cand in (rb, box):
                    if cand and abs(cand.get('width', 0) - img.size[0]) <= 2 \
                            and abs(cand.get('height', 0) - img.size[1]) <= 2:
                        box_use = cand
                        break
            if box_use is None:
                c = rb or box or {}
                cx = c.get('x', W / 2.0) + c.get('width', 0) / 2.0
                cy = c.get('y', H / 2.0) + c.get('height', 0) / 2.0
                box_use = {'x': cx - img.size[0] / 2.0, 'y': cy - img.size[1] / 2.0}
            layer = Image.new('RGBA', (W, H), (0, 0, 0, 0))
            layer.alpha_composite(img, (int(round(box_use['x'])), int(round(box_use['y']))))
            # 裁剪对齐 rebuild 口径：clippedBounds（clipsContent 容器）‖
            # clip-extras（圆角容器推断）。有 R 图（蒙版亮度）时按逐像素
            # alpha 相乘（保住圆角），否则矩形置零
            cb = n.get('clippedBounds') or clip_extras.get(str(i))
            if cb:
                cx0 = max(0, int(round(cb['x'])))
                cy0 = max(0, int(round(cb['y'])))
                cx1 = min(W, int(round(cb['x'] + cb['width'])))
                cy1 = min(H, int(round(cb['y'] + cb['height'])))
                if cx1 > cx0 and cy1 > cy0:
                    rect_mask = Image.new('L', (W, H), 0)
                    ImageDraw.Draw(rect_mask).rectangle([cx0, cy0, cx1 - 1, cy1 - 1], fill=255)
                    rpath = os.path.join(design_dir, 'padded', 'R%d.png' % i)
                    if os.path.exists(rpath):
                        rimg = Image.open(rpath).convert('RGBA').split()[3]
                        rect_mask.paste(rimg, (cx0, cy0))
                    layer.putalpha(ImageChops.multiply(layer.split()[3], rect_mask))
        canvas.alpha_composite(layer)
        placed.append((i, action, n['type'], n.get('name')))
    return canvas, placed


def rules_current(n, ctx):
    """旧规则（本轮修复前）：TEXT -> 文字层；isSolidShape -> 形状层；有 imagePath -> place。"""
    if n['type'] == 'TEXT':
        return 'text'
    if is_solid_shape(n):
        return 'shape'
    if n.get('imagePath'):
        return 'place'
    return 'skip'


def rules_fixed(n, ctx):
    if ctx['mask_skip']:
        return 'skip'  # 蒙版形状本体与后代不渲染（白块来源）
    if ctx['desc_skip']:
        return 'skip'  # 布尔组后代：由布尔组自身快照承担视觉
    if ctx['decor_skip'] and not ctx['decor_root']:
        return 'skip'  # 装饰背景组后代：由装饰组整幅快照承担
    if ctx['sub_skip']:
        return 'skip'  # 非纯色填充容器的后代：容器整幅快照已含子内容
    if ctx['icon_skip']:
        return 'skip'  # 图标容器后代：由图标容器自身快照承担
    if n['type'] == 'BOOLEAN_OPERATION':
        return 'place'  # 布尔组置入快照，保住布尔运算视觉
    if ctx['decor_root']:
        return 'place'  # 装饰背景组整幅快照垫底（含组级光晕视觉）
    if ctx['icon_root']:
        return 'place'  # 命名约定图标容器：整图标一张快照（智能对象）
    if ctx['mask_root']:
        return 'place'  # 蒙版容器：快照已含蒙版裁剪，整图置入
    if n['type'] == 'TEXT':
        return 'text'
    if n['type'] in ('GROUP', 'FRAME', 'INSTANCE'):
        # 容器：填充全为 SOLID → 圆角矩形形状层（可编辑），子节点各自渲染；
        # 覆盖率 < 0.55 说明 MasterGo 未真实渲染该填充（胶囊白块实测）→ 跳过；
        # 含非 SOLID 填充 → 快照垫底（后代已跳过）；无填充 → 跳过
        fills = visible_fills(n)
        if not fills:
            return 'skip'
        if all(f.get('type') == 'SOLID' for f in fills):
            score = ctx.get('fill_score')
            if score is not None and score < 0.5:
                return 'skip'
            return 'shape'
        return 'place'
    if is_solid_shape(n):
        # 旋转的纯色形状走快照（PNG 已含旋转外观，原生形状只能按轴对齐
        # bbox 建、无法还原旋转）
        return 'place' if n.get('rotation') else 'shape'
    if n.get('imagePath'):
        return 'place'
    return 'skip'


def diff_stats(a, b, regions):
    from PIL import ImageChops
    d = ImageChops.difference(a.convert('RGB'), b.convert('RGB'))
    px = d.load()
    w, h = a.size
    total = w * h
    out = {}
    for name, (x0, y0, x1, y1) in regions.items():
        x1 = min(x1, w)
        y1 = min(y1, h)
        bad = 0
        area = 0
        for y in range(y0, y1):
            for x in range(x0, x1):
                area += 1
                r, g, bl = px[x, y]
                if r + g + bl > 45:
                    bad += 1
        out[name] = (bad, area, bad / area * 100 if area else 0)
    return out


def notable_regions(nodes):
    """动态生成对比区域：全图 + 蒙版容器/旋转/零尺寸节点 bbox 外扩 16px。
    这些节点类型是已知边界与新增语义的触发点。"""
    regions = {}
    kids = {}
    for n in nodes:
        kids.setdefault(n.get('parentId'), []).append(n)
    for n in nodes:
        flag = None
        if any(c.get('isMask') for c in kids.get(n['id'], [])):
            flag = '蒙版'
        if n.get('rotation') and not flag:
            flag = '旋转'
        b = n.get('absoluteBoundingBox') or {}
        if b and (b.get('width', 1) < 0.5 or b.get('height', 1) < 0.5):
            flag = '零尺寸'
        if not flag:
            continue
        x0 = max(0, int(b['x']) - 16)
        y0 = max(0, int(b['y']) - 16)
        x1 = int(b['x'] + max(b.get('width', 1), 24)) + 16
        y1 = int(b['y'] + max(b.get('height', 1), 24)) + 16
        regions['%s:%s' % (flag, n.get('name', '?'))] = (x0, y0, x1, y1)
    return regions


def run_one(design_dir):
    nodes = load_nodes(design_dir)
    W, H = load_canvas(design_dir)
    baseline = Image.open(os.path.join(design_dir, 'img', 'baseline.png')).convert('RGBA')

    cur, placed_cur = composite(nodes, rules_current, design_dir, W, H)
    cur.save(os.path.join(design_dir, 'sim_current.png'))

    fixed, placed_fixed = composite(nodes, rules_fixed, design_dir, W, H)
    fixed.save(os.path.join(design_dir, 'sim_fixed.png'))

    regions = {'全图': (0, 0, W, H)}
    regions.update(notable_regions(nodes))

    print('画布 %dx%d' % (W, H))
    print('当前规则 place 层数:', len(placed_cur), ' 修复规则 place 层数:', len(placed_fixed))
    print('\n[当前规则 vs 基准图]')
    for k, v in diff_stats(cur, baseline, regions).items():
        print('  %s: %d/%d px (%.2f%%)' % (k, v[0], v[1], v[2]))
    print('\n[修复规则 vs 基准图]')
    for k, v in diff_stats(fixed, baseline, regions).items():
        print('  %s: %d/%d px (%.2f%%)' % (k, v[0], v[1], v[2]))

    # 关注区域放大对比图（上=基准 下=重建），供目检
    for k, (x0, y0, x1, y1) in regions.items():
        if k == '全图':
            continue
        x1, y1 = min(x1, W), min(y1, H)
        w, h = x1 - x0, y1 - y0
        if w <= 0 or h <= 0:
            continue
        scale = max(1, min(4, 320 // max(1, w)))
        canvas = Image.new('RGB', (w * scale, h * 2 * scale + 6), (255, 0, 0))
        canvas.paste(baseline.crop((x0, y0, x1, y1)).resize((w * scale, h * scale), Image.NEAREST), (0, 0))
        canvas.paste(fixed.crop((x0, y0, x1, y1)).resize((w * scale, h * scale), Image.NEAREST), (0, h * scale + 6))
        safe = k.replace(':', '_').replace('/', '_')
        canvas.save(os.path.join(design_dir, 'sim_cmp_%s.png' % safe))


if __name__ == '__main__':
    arg = sys.argv[1] if len(sys.argv) > 1 else '/Users/lantian/Downloads/design'
    # 目录自身含 design.json → 单画板；否则遍历一级子目录（多画板批量）
    if os.path.exists(os.path.join(arg, 'design.json')):
        run_one(arg)
    else:
        subs = sorted(
            os.path.join(arg, name) for name in os.listdir(arg)
            if os.path.isdir(os.path.join(arg, name))
            and os.path.exists(os.path.join(arg, name, 'design.json'))
        )
        if not subs:
            sys.exit('未找到 design.json（%s 自身或一级子目录均无）' % arg)
        for sub in subs:
            print('===== %s =====' % sub)
            run_one(sub)
        print('共模拟 %d 个画板目录' % len(subs))
