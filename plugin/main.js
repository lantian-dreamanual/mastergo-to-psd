mg.showUI(__html__, { width: 420, height: 640 });

mg.ui.onmessage = function (msg) {
  if (msg && msg.type === 'export') {
    runExport(msg.scope, !!msg.genL, msg.iconKeep !== false, !!msg.bgKeep);
  }
};

async function runExport(scope, genL, iconKeep, bgKeep) {
  try {
    var page = mg.document.currentPage;
    var frames = findFrames(page, scope);

    if (!frames.length) {
      post({
        type: 'error',
        message: '未找到可导出的画板。请选中画板、组件或画板内的图层。'
      });
      return;
    }

    // 批量导出：遍历全部命中画板，每画板一份 payload/images/baseline，
    // ZIP 由 ui.html 按画板名分子目录组装（单画板保持根目录扁平结构）
    var artboards = [];
    for (var fi = 0; fi < frames.length; fi++) {
      var frame = frames[fi];
      var frameBox = frame.absoluteBoundingBox;
      if (!frameBox) {
        post({ type: 'status', message: '画板「' + (frame.name || fi) + '」缺少尺寸信息，已跳过' });
        continue;
      }

      var origin = { x: frameBox.x, y: frameBox.y };
      post({ type: 'status', message: '正在读取画板「' + (frame.name || '未命名') + '」（' + (fi + 1) + '/' + frames.length + '）' });

      var nodes = [];
      var images = [];
      // 画板根自身填充 → 合成垫底背景节点。此前只收 children，根填充不落
      // JSON：组件/编组作导出根时底色画在根节点上，重建后整块丢底色
      //（2026-12-08 预警详情组件实测）。合成节点放数组第 0 位，rebuild 层
      // 序按数组序自底向上，天然垫底；圆角随根节点，syntheticBg 标记供
      // rebuild 走形状通道（SOLID/渐变均支持）
      var rootFills = serializePaints(frame.fills);
      var hasVisibleRootFill = false;
      for (var rf = 0; rf < rootFills.length; rf++) {
        if (rootFills[rf].visible !== false) { hasVisibleRootFill = true; break; }
      }
      if (hasVisibleRootFill) {
        var pageW = Math.round(frameBox.width);
        var pageH = Math.round(frameBox.height);
        nodes.push({
          id: String(frame.id) + ':bg',
          name: '背景',
          type: 'RECTANGLE',
          parentId: null,
          visible: true,
          absoluteBoundingBox: { x: 0, y: 0, width: pageW, height: pageH },
          absoluteRenderBounds: { x: 0, y: 0, width: pageW, height: pageH },
          rotation: 0,
          opacity: 1,
          blendMode: 'NORMAL',
          isMask: false,
          clipsContent: false,
          cornerRadius: typeof frame.cornerRadius === 'number' ? round(frame.cornerRadius) : 0,
          fills: rootFills,
          strokes: [],
          strokeWeight: 0,
          strokeAlign: 'INSIDE',
          hasImage: false,
          syntheticBg: true
        });
      }
      // 失败收集：逐节点导出失败/空快照不再静默，画板级汇总后在 UI 展示
      //（与 rebuild-ps.jsx NODE-FAIL 日志风格对齐）
      var warnings = [];
      var children = frame.children ? frame.children.slice() : [];
      for (var i = 0; i < children.length; i++) {
        await collect(children[i], null, nodes, images, origin, false, warnings);
      }

      // 合并容器（图标/背景）后代 PNG 裁剪：与重建脚本的合并规则保持一致
      var merged = trimMergedDescendants(nodes, images, bgKeep, iconKeep);

      // 矢量 SVG：图标命名组导整体 SVG 供 PS 智能对象，独立矢量节点导 SVG 供 AI 逐层重建
      var svgStat = await collectVectorSvgs(frame, nodes, merged, warnings, bgKeep, iconKeep);
      if (svgStat.ok || svgStat.fail) {
        post({
          type: 'status',
          message: '画板“' + (frame.name || '未命名') + '”矢量 SVG：成功 ' + svgStat.ok +
            '，失败 ' + svgStat.fail + '，' + Math.round(svgStat.bytes / 1024) + 'KB'
        });
      }

      // 容器裁剪：clipsContent 祖先与节点渲染矩形求交，写 clippedBounds
      var clippedCount = computeClippedBounds(nodes);

      var payload = {
        version: 1,
        source: 'mastergo',
        exportedAt: new Date().toISOString(),
        page: {
          name: frame.name || 'MasterGo',
          width: Math.round(frameBox.width),
          height: Math.round(frameBox.height),
          origin: origin
        },
        nodes: nodes,
        baselinePngDataUri: null
      };

      var baselineBytes = await safeExport(frame);
      if (!baselineBytes || !baselineBytes.length) {
        warnings.push('画板整幅快照导出失败，重建时外观可能存在差异');
      }
      artboards.push({
        name: frame.name || ('画板' + (fi + 1)),
        payload: payload,
        images: images,
        baseline: baselineBytes,
        warnings: warnings
      });
    }

    if (artboards.length) {
      post({ type: 'result', artboards: artboards, genL: genL });
    }
  } catch (err) {
    post({ type: 'error', message: String((err && err.message) || err) });
  }
}

function findFrames(page, scope) {
  var result = [];
  if (scope === 'page') {
    // 区域只是组织容器，不能作为导出对象：穿透区域收集其中的画板
    collectFramesDeep(page.children, result);
    return result;
  }
  var selection = page.selection.slice();
  for (var i = 0; i < selection.length; i++) {
    var node = selection[i];
    if (node.type === 'SECTION') {
      if (node.children) collectFramesDeep(node.children, result);
      continue;
    }
    var frame = nearestFrame(node, true);
    if (frame && result.indexOf(frame) < 0) {
      result.push(frame);
    }
  }
  return result;
}

// 递归收集画板：画板命中后不再向下（其子画板属于内部结构），
// 区域（可嵌套）继续展开，画布上散放的组件/编组/图层不纳入
function collectFramesDeep(list, out) {
  if (!list) return;
  for (var i = 0; i < list.length; i++) {
    var node = list[i];
    if (isFrame(node)) {
      if (out.indexOf(node) < 0) out.push(node);
      continue;
    }
    if (node.type === 'SECTION') {
      collectFramesDeep(node.children, out);
    }
  }
}

function nearestFrame(node, allowLoose) {
  if (isFrame(node)) return node;

  // 画布上独立放置的组件/实例/编组（父级直接是 PAGE）自身作为导出对象：
  // 它们没有外层画板，原逻辑走到 PAGE 即返回 null 导致「未找到画板」
  if (allowLoose && node.parent && node.parent.type === 'PAGE' &&
      (node.type === 'COMPONENT' || node.type === 'INSTANCE' || node.type === 'GROUP')) {
    return node;
  }

  var parent = node.parent;
  var guard = 0;
  while (parent && guard++ < 50) {
    if (isFrame(parent)) return parent;
    if (parent.type === 'PAGE' || parent.type === 'DOCUMENT') return null;
    parent = parent.parent;
  }
  return null;
}

function isFrame(node) {
  return !!node && (node.type === 'FRAME' || node.type === 'ARTBOARD');
}

async function collect(node, parentId, nodes, images, origin, inheritedSkip, warnings) {
  var box = node.absoluteBoundingBox || {
    x: node.x || 0,
    y: node.y || 0,
    width: node.width || 0,
    height: node.height || 0
  };
  var rb = node.absoluteRenderBounds;

  var item = {
    id: String(node.id),
    name: node.name,
    type: node.type,
    parentId: parentId,
    visible: node.isVisible !== false,
    absoluteBoundingBox: {
      x: round(box.x - origin.x),
      y: round(box.y - origin.y),
      width: round(box.width),
      height: round(box.height)
    },
    absoluteRenderBounds: rb
      ? {
          x: round(rb.x - origin.x),
          y: round(rb.y - origin.y),
          width: round(rb.width),
          height: round(rb.height)
        }
      : null,
    rotation: round(node.rotation || 0),
    opacity: typeof node.opacity === 'number' ? round(node.opacity) : 1,
    blendMode: node.blendMode || 'NORMAL',
    isMask: !!node.isMask,
    clipsContent: node.type === 'FRAME' ? node.clipsContent !== false : undefined,
    cornerRadius: typeof node.cornerRadius === 'number' ? round(node.cornerRadius) : 0,
    fills: serializePaints(node.fills),
    strokes: serializePaints(node.strokes),
    strokeWeight: round(node.strokeWeight || 0),
    strokeAlign: node.strokeAlign || 'INSIDE',
    hasImage: false
  };

  if (node.type === 'TEXT') {
    item.text = {
      characters: node.characters,
      textAlignHorizontal: node.textAlignHorizontal || 'LEFT',
      textAlignVertical: node.textAlignVertical || 'TOP',
      textAutoResize: node.textAutoResize || 'NONE',
      hasMissingFont: !!node.hasMissingFont,
      segments: (node.textStyles || []).map(function (s) {
        var ts = s.textStyle || {};
        return {
          start: s.start,
          end: s.end,
          fontName: ts.fontName
            ? { family: ts.fontName.family, style: String(ts.fontName.style) }
            : null,
          fontSize: ts.fontSize,
          fontWeight: ts.fontWeight,
          lineHeight: ts.lineHeight || null,
          lineHeightByPx: ts.lineHeightByPx || null,
          letterSpacing: ts.letterSpacing || null,
          fills: serializePaints(s.fills)
        };
      })
    };
  }

  // PNG 导出裁剪：rebuild 不会用到的快照不导出，消除 img/ 里的重复素材。
  // 跳过：文字（PS 里按文字层重建）、自身隐藏、蒙版形状及其后代（重建时
  // 跳过）、祖先隐藏（可见性随祖先链继承）、布尔组后代（由布尔组自身
  // 快照承担视觉）。布尔组自身保留快照。图标/背景合并容器的后代由
  // 收集后的 trimMergedDescendants 统一处理（需全局树信息）。
  var skipImg = inheritedSkip || !item.visible || item.isMask || node.type === 'TEXT';
  if (!skipImg) {
    var bytes = await safeExport(node);
    if (bytes) {
      images.push({ id: item.id, bytes: bytes });
      item.hasImage = true;
    } else {
      // 可见节点导不出快照（零尺寸 bbox 等）：记录警告，rebuild 端按
      // imagePath=null 走矢量重建路径
      warnings.push('节点「' + item.name + '」（' + item.type + '）快照导出为空：重建后该节点可能缺失');
    }
  }
  item.effects = serializeEffects(node.effects);

  nodes.push(item);

  if (node.children) {
    var childSkip = inheritedSkip || !item.visible || item.isMask || node.type === 'BOOLEAN_OPERATION';
    for (var j = 0; j < node.children.length; j++) {
      await collect(node.children[j], item.id, nodes, images, origin, childSkip, warnings);
    }
  }
}

// ===== 合并容器命名判定（与重建脚本保持一致）=====
// icon/bg 只认 icon-/icon_、bg-/bg_ 前缀（不区分大小写）。
function hasNamePrefix(name, word) {
  var s = String(name || '').toLowerCase();
  return s.indexOf(word + '-') === 0 || s.indexOf(word + '_') === 0;
}

// 强制合并：名字以 icon-/icon_ 或 bg-/bg_ 开头
function isMergeName(name) {
  return hasNamePrefix(name, 'icon') || hasNamePrefix(name, 'bg');
}
// bgKeep/iconKeep 开启时对应前缀组不强制合并为位图，逐层输出。
function isBgMergeName(name) {
  return hasNamePrefix(name, 'bg');
}
function isIconMergeName(name) {
  return hasNamePrefix(name, 'icon');
}
function mergeForced(name, bgKeep, iconKeep) {
  // 勾选保留可编辑的前缀组不强制合并：icon 供 AI 逐层 / PS 整体 SVG，bg 逐层
  if (iconKeep && isIconMergeName(name)) return false;
  if (bgKeep && isBgMergeName(name)) return false;
  return isMergeName(name);
}

// 合并容器后代 PNG 裁剪（收集完成后调用，需全局树）。
// 合并规则：① icon-/bg- 前缀强制合并（iconKeep/bgKeep 开启时各自豁免）；
// ② 纯矢量容器兜底合并（后代无文字、无实心矩形/椭圆）。外层优先。
function trimMergedDescendants(nodes, images, bgKeep, iconKeep) {
  var byId = {};
  var kids = {};
  for (var i = 0; i < nodes.length; i++) {
    byId[nodes[i].id] = nodes[i];
    var pid = nodes[i].parentId;
    if (pid && byId[pid]) {
      (kids[pid] = kids[pid] || []).push(nodes[i]);
    }
  }

  function hasTextOrSolid(id, depth) {
    var list = kids[id] || [];
    for (var k = 0; k < list.length; k++) {
      var c = list[k];
      if (c.type === 'TEXT') return true;
      if (c.type === 'RECTANGLE' || c.type === 'ELLIPSE') {
        var fs = c.fills || [];
        for (var k2 = 0; k2 < fs.length; k2++) {
          if (fs[k2].visible !== false && fs[k2].type === 'SOLID') return true;
        }
      }
      // 非实心填充（图片/渐变）后代阻断合并：地图 image + 定位 icon 都是
      // IMAGE 填充、不算实心形，容器 121 被纯矢量兜底误判整体烙成快照
      //（2026-12-05 维修工程师信息卡片实测），内容应各自成层
      var fs2 = c.fills || [];
      for (var k3 = 0; k3 < fs2.length; k3++) {
        if (fs2[k3].visible !== false && fs2[k3].type !== 'SOLID') return true;
      }
      if (depth < 50 && hasTextOrSolid(c.id, depth + 1)) return true;
    }
    return false;
  }

  var mergedRoot = {};
  var mergedDesc = {};
  for (var m = 0; m < nodes.length; m++) {
    var n = nodes[m];
    if (n.type !== 'GROUP' && n.type !== 'FRAME' && n.type !== 'INSTANCE') continue;
    // iconKeep 开启时图标命名组逐层保留，不进入合并（含纯矢量兜底）
    if (iconKeep && isIconMergeName(n.name)) continue;
    var want = mergeForced(n.name, bgKeep, iconKeep) ||
      (!hasTextOrSolid(n.id, 0) && (kids[n.id] || []).length > 0);
    if (!want) continue;
    if (mergedDesc[n.id]) continue; // 已被外层合并容器吞并
    mergedRoot[n.id] = true;
    // 标记全部后代
    for (var q = 0; q < nodes.length; q++) {
      var cur = nodes[q].parentId ? byId[nodes[q].parentId] : null;
      var guard = 0;
      while (cur && guard < 200) {
        if (cur.id === n.id) { mergedDesc[nodes[q].id] = true; break; }
        cur = cur.parentId ? byId[cur.parentId] : null;
        guard++;
      }
    }
  }

  // 移除被合并后代的导出数据
  var removed = 0;
  for (var r = 0; r < nodes.length; r++) {
    if (mergedDesc[nodes[r].id]) {
      if (nodes[r].hasImage) { nodes[r].hasImage = false; removed++; }
    }
  }
  if (removed) {
    var dropped = {};
    for (var s = 0; s < nodes.length; s++) {
      if (mergedDesc[nodes[s].id]) dropped[nodes[s].id] = true;
    }
    var kept = [];
    for (var t = 0; t < images.length; t++) {
      if (!dropped[images[t].id]) kept.push(images[t]);
    }
    images.length = 0;
    for (var u = 0; u < kept.length; u++) images.push(kept[u]);
  }
  return { root: mergedRoot, desc: mergedDesc };
}

// 矢量 SVG 候选：
// ① iconKeep 开启时，图标命名容器仍保留逐层子节点，额外导整体 SVG 供 PS 置入矢量智能对象；
// ② 独立 PEN / BOOLEAN_OPERATION 节点导出 SVG，供 AI 逐层重建（图标组内同样适用）；
// ③ 纯矢量兜底合并容器（无开关控制，沿用现行规则）导整体 SVG 供 AI 解析成路径；
// ④ 取消保留可编辑时图标组已合并为位图，bg 合并容器含位图，均不导 SVG。
function svgTargets(nodes, merged, bgKeep, iconKeep) {
  var byId = {};
  for (var i = 0; i < nodes.length; i++) byId[nodes[i].id] = nodes[i];
  function hasBlockedAncestor(n, allowSelfRoot) {
    var cur = n.parentId ? byId[n.parentId] : null;
    var guard = 0;
    while (cur && guard++ < 200) {
      if (!allowSelfRoot && merged.root[cur.id]) return true;
      if (cur.visible === false || cur.isMask || cur.type === 'BOOLEAN_OPERATION') return true;
      cur = cur.parentId ? byId[cur.parentId] : null;
    }
    return false;
  }
  var out = [];
  for (var j = 0; j < nodes.length; j++) {
    var n = nodes[j];
    if (!n.visible) continue;
    var box = n.absoluteBoundingBox;
    if (!box || box.width <= 0 || box.height <= 0) continue;
    if (iconKeep && isIconMergeName(n.name) &&
        (n.type === 'GROUP' || n.type === 'FRAME' || n.type === 'INSTANCE')) {
      if (merged.desc && merged.desc[n.id]) continue;
      if (hasBlockedAncestor(n, true)) continue;
      out.push(n);
      continue;
    }
    if (merged.root[n.id]) {
      if (mergeForced(n.name, bgKeep, iconKeep)) continue;
      if (hasBlockedAncestor(n, true)) continue;
      out.push(n);
    } else if (n.type === 'PEN' || n.type === 'BOOLEAN_OPERATION') {
      if (merged.desc && merged.desc[n.id]) continue;
      if (hasBlockedAncestor(n, true)) continue;
      out.push(n);
    }
  }
  return out;
}

function indexNodeRefs(node, map) {
  if (!node) return;
  map[String(node.id)] = node;
  var kids = null;
  try { kids = node.children; } catch (e0) { kids = null; }
  if (kids && kids.length) {
    for (var i = 0; i < kids.length; i++) indexNodeRefs(kids[i], map);
  }
}

async function collectVectorSvgs(frame, nodes, merged, warnings, bgKeep, iconKeep) {
  var stat = { ok: 0, fail: 0, bytes: 0 };
  var targets = svgTargets(nodes, merged, bgKeep, iconKeep);
  if (!targets.length) return stat;
  var refs = {};
  indexNodeRefs(frame, refs);
  for (var i = 0; i < targets.length; i++) {
    var n = targets[i];
    var ref = refs[n.id];
    if (!ref) { stat.fail++; continue; }
    var text = null;
    try {
      var svg = await ref.exportAsync({ format: 'SVG' });
      if (typeof svg === 'string') text = svg;
      else if (svg && svg.length) text = decodeUtf8Bytes(svg);
    } catch (e1) {
      text = null;
    }
    if (text && text.length) {
      n.vectorSvgData = text;
      stat.ok++;
      stat.bytes += text.length;
    } else {
      stat.fail++;
    }
  }
  if (stat.fail) {
    warnings.push('图标矢量 SVG 导出失败 ' + stat.fail + ' 个，这些节点仍以快照重建');
  }
  return stat;
}

function decodeUtf8Bytes(bytes) {
  var s = '';
  for (var i = 0; i < bytes.length; i++) {
    var c = bytes[i];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c < 0xE0) { s += String.fromCharCode(((c & 0x1F) << 6) | (bytes[++i] & 0x3F)); }
    else if (c < 0xF0) { s += String.fromCharCode(((c & 0x0F) << 12) | ((bytes[++i] & 0x3F) << 6) | (bytes[++i] & 0x3F)); }
    else {
      var cp = ((c & 0x07) << 18) | ((bytes[++i] & 0x3F) << 12) | ((bytes[++i] & 0x3F) << 6) | (bytes[++i] & 0x3F);
      cp -= 0x10000;
      s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
    }
  }
  return s;
}

// 容器裁剪（2026-12-05 新增）：MasterGo 的 absoluteRenderBounds 不含容器
// 裁剪（地图 image 952×698 的 rb==bbox，实际渲染被 clipsContent 容器裁到
// 626×315），重建侧无法从 rb 察觉。此处按祖先链逐级求交：节点的可见
// 范围 = 渲染矩形 ∩ 所有 clipsContent=true 的 FRAME 祖先 bbox，交集明显
// 小于原矩形（>0.5px）时写 node.clippedBounds，pad_layers 据此把裁剪区外
// 像素置零并产出紧裁剪 PNG，rebuild 按交集矩形 tight 落位。
function computeClippedBounds(nodes) {
  var byId = {};
  for (var i = 0; i < nodes.length; i++) byId[nodes[i].id] = nodes[i];

  function rectsIntersect(a, b) {
    var x1 = Math.max(a.x, b.x);
    var y1 = Math.max(a.y, b.y);
    var x2 = Math.min(a.x + a.width, b.x + b.width);
    var y2 = Math.min(a.y + a.height, b.y + b.height);
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  }
  function differs(a, b) {
    return Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5 ||
      Math.abs(a.width - b.width) > 0.5 || Math.abs(a.height - b.height) > 0.5;
  }

  var count = 0;
  for (var m = 0; m < nodes.length; m++) {
    var n = nodes[m];
    if (!n.hasImage || !n.visible) continue;
    var rect = n.absoluteRenderBounds || n.absoluteBoundingBox;
    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
    var base = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };

    var cur = n.parentId ? byId[n.parentId] : null;
    var guard = 0;
    while (cur && guard++ < 100) {
      if (cur.type === 'FRAME' && cur.clipsContent === true && cur.absoluteBoundingBox) {
        rect = rectsIntersect(rect, cur.absoluteBoundingBox);
        if (rect.width <= 0 || rect.height <= 0) break; // 完全被裁掉
      }
      cur = cur.parentId ? byId[cur.parentId] : null;
    }

    if (rect.width > 0 && rect.height > 0 && differs(rect, base)) {
      n.clippedBounds = {
        x: round(rect.x),
        y: round(rect.y),
        width: round(rect.width),
        height: round(rect.height)
      };
      count++;
    }
  }
  return count;
}

async function safeExport(node) {
  // rb 与 bbox 尺寸不一致说明描边/效果超出几何框（旋转线、零尺寸 bbox 等），
  // 按 bbox 导出会裁掉描边外沿（45° 斜线导出 209px vs rb 216px 实测）。
  // 此场景优先按 renderBounds 导出：PNG 尺寸与 rb 一致，pad_layers/placeTight
  // 都按 rb 定位，天然对齐
  var preferRb = false;
  try {
    var bb = node.absoluteBoundingBox;
    var rb = node.absoluteRenderBounds;
    if (rb && bb) {
      preferRb =
        Math.abs((rb.width || 0) - (bb.width || 0)) > 0.5 ||
        Math.abs((rb.height || 0) - (bb.height || 0)) > 0.5 ||
        Math.abs((rb.x || 0) - (bb.x || 0)) > 0.5 ||
        Math.abs((rb.y || 0) - (bb.y || 0)) > 0.5;
    }
  } catch (e0) { /* 边界缺失时维持原路径 */ }
  if (preferRb) {
    var rbFirst = await exportPng(node, true);
    if (rbFirst && rbFirst.length) return rbFirst;
  }
  var bytes = await exportPng(node, false);
  if (bytes && bytes.length) return bytes;
  // 零尺寸 bbox（如 0.005px 高的纯描边矢量线）导不出内容，改用
  // renderBounds 重导（PNG 尺寸与 renderBounds 一致，pad_layers 按 rb 定位）
  var rbBytes = await exportPng(node, true);
  if (rbBytes && rbBytes.length) return rbBytes;
  return null;
}

async function exportPng(node, useRenderBounds) {
  try {
    var bytes = await node.exportAsync({
      format: 'PNG',
      constraint: { type: 'SCALE', value: 1 },
      useRenderBounds: useRenderBounds
    });
    if (bytes instanceof Uint8Array) bytes = new Uint8Array(bytes);
    return bytes;
  } catch (err) {
    return null;
  }
}

function serializeEffects(effects) {
  if (!effects || !effects.length) return [];
  return effects.map(function (e) {
    var out = {
      type: e.type,
      // MG Effect 类型定义的可见性字段是 isVisible（developers.mastergo.com/
      // types/effect），不存在 visible 字段——2026-12-07 搜索2 实测：画布上
      // 已禁用的阴影导出 visible=true（e.visible 恒 undefined），导致 rebuild
      // 渲染出 MG 里根本没有的阴影
      visible: e.isVisible !== false,
      radius: typeof e.radius === 'number' ? round(e.radius) : 0,
      spread: typeof e.spread === 'number' ? round(e.spread) : 0
    };
    // MG Effect 带 blendMode（developers.mastergo.com/types/effect）；阴影
    // 类效果的 blendMode 已由 rebuild 消费（SHADOW_BLEND 映射，2026-12-07
    // 合成板实测 68/68 PASS），数据保持原样导出
    if (e.blendMode) {
      out.blendMode = e.blendMode;
    }
    if (e.color) {
      out.color = { r: e.color.r || 0, g: e.color.g || 0, b: e.color.b || 0, a: typeof e.color.a === 'number' ? e.color.a : 1 };
    }
    if (e.offset) {
      out.offset = { x: e.offset.x || 0, y: e.offset.y || 0 };
    }
    return out;
  });
}

function serializePaints(paints) {
  if (!paints) return [];
  return paints.map(function (p) {
    var out = {
      type: p.type,
      // MG Paint 的可见性字段是 isVisible（同 Effect；deepwiki 3.3 Styling
      // System），不存在 visible——恒 undefined 导致隐藏 fill 全部导出为可见
      //（2026-12-07 搜索2 问问小知按钮：画布 fill 已禁用仍导出实心蓝）
      visible: p.isVisible !== false,
      opacity: typeof p.opacity === 'number' ? round(p.opacity) : 1
    };
    if (p.color) {
      out.color = {
        r: round(p.color.r),
        g: round(p.color.g),
        b: round(p.color.b),
        a: typeof p.color.a === 'number' ? round(p.color.a) : 1
      };
    }
    // 渐变参数导出：此前 GRADIENT_* 类型只留 type 空壳（stops/handles 全丢），
    // rebuild 无从渲染渐变。gradientHandlePositions 为相对节点 bbox 的归一化
    // 坐标（Figma 同规范）；transform 兼容两种字段名（gradientTransform/transform）
    var pt = String(p.type || '');
    if (pt.indexOf('GRADIENT') === 0) {
      out.gradientStops = (p.gradientStops || []).map(function (s) {
        var c = s.color || {};
        return {
          position: typeof s.position === 'number' ? round(s.position) : 0,
          color: {
            r: c.r || 0,
            g: c.g || 0,
            b: c.b || 0,
            a: typeof c.a === 'number' ? round(c.a) : 1
          }
        };
      });
      if (p.gradientHandlePositions) {
        out.gradientHandlePositions = p.gradientHandlePositions.map(function (h) {
          return { x: round(h.x), y: round(h.y) };
        });
      }
      var gt = p.gradientTransform || p.transform;
      if (gt) {
        out.gradientTransform = gt;
      }
    }
    return out;
  });
}

function round(n) {
  return Math.round(n * 1000) / 1000;
}

function post(msg) {
  mg.ui.postMessage(msg);
}
