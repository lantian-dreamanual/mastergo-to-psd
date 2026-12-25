#target illustrator

// MasterGo 转 AI：读 design.json，重建文字 / 纯色形状 / 快照，一文件多画板，存 .ai。
// 运行：文件 > 脚本 > 浏览，选本文件。自动探测同目录 design/，否则弹窗选 design.json。
// 判定层与 photoshop/rebuild-ps.jsx 对齐：预处理（合并容器/装饰组/蒙版/布尔/隐藏）、
// 分派、填充闸门、圆角、描边对齐几何补偿。实测依据见 docs/AI-PITFALLS.md。

var PX_TO_PT = 1;                          // MasterGo px → AI pt（1:1 数值映射，按 AI 原生 72ppi 导出对等）
var SCRIPT_DIR = File($.fileName).parent;
var OUTPUT_DIR = new Folder(SCRIPT_DIR.fsName + '/outputs');
var PROGRESS_PATH = OUTPUT_DIR.fsName + '/rebuild-ai.log';
var STOP_ON_ERROR = false;
var logLines = [];

function log(s) {
  logLines.push(String(s));
  try { flushLog(); } catch (e) { /* 日志写失败不阻断 */ }
}
function flushLog() {
  if (!OUTPUT_DIR.exists) OUTPUT_DIR.create();
  var f = new File(PROGRESS_PATH);
  f.encoding = 'UTF-8';
  f.open('w');
  f.write(logLines.join('\n') + '\n');
  f.close();
}
function bstr(b) { return b ? '[' + b.join(',') + ']' : 'null'; }

// 字体：AI 的 getByName 命中 PostScript 名，族名不命中（AI-PITFALLS 实测）。
// 复用 PS 侧 FONT_MAP 的 PostScript 输出，并对 MasterGo 族名变体做归一化。
function aiFontName(fontName) {
  if (!fontName) return null;
  var fam = String(fontName.family || '');
  var sty = String(fontName.style || 'Regular');
  var key = fam.replace(/\s*CN$/, '') + '|' + sty;
  var map = {
    'Source Han Sans|Heavy': 'SourceHanSansSC-Heavy',
    'Source Han Sans|Regular': 'SourceHanSansSC-Regular',
    'Source Han Sans|Bold': 'SourceHanSansSC-Bold',
    'Source Han Sans|Medium': 'SourceHanSansSC-Medium',
    'Source Han Sans|Light': 'SourceHanSansSC-Light',
    'PingFang SC|Regular': 'PingFangSC-Regular',
    'PingFang SC|Semibold': 'PingFangSC-Semibold',
    'PingFang SC|Medium': 'PingFangSC-Medium',
    'PingFang SC|Light': 'PingFangSC-Light',
    'PingFang SC|Thin': 'PingFangSC-Thin',
    'PingFang SC|Ultralight': 'PingFangSC-Ultralight'
  };
  if (map[key]) return map[key];
  return fam.replace(/\s/g, '') + '-' + sty.replace(/\s/g, '');
}
function setFont(tf, psName) {
  if (!psName) return false;
  try {
    tf.textRange.characterAttributes.textFont = app.textFonts.getByName(psName);
    return true;
  } catch (e) {
    log('FONT-MISS ' + psName + ' ' + e.message);
    return false;
  }
}

function firstVisiblePaint(paints) {
  for (var i = 0; i < (paints || []).length; i++) {
    var p = paints[i];
    if (p.visible !== false && p.type === 'SOLID' && p.color) return p;
  }
  return null;
}
function hasVisibleFill(node) {
  var fs = node.fills || [];
  for (var i = 0; i < fs.length; i++) if (fs[i].visible !== false) return true;
  return false;
}
function allFillsSolid(node) {
  var fs = node.fills || [], any = false;
  for (var i = 0; i < fs.length; i++) {
    if (fs[i].visible === false) continue;
    any = true;
    if (fs[i].type !== 'SOLID') return false;
  }
  return any;
}
function allFillsVector(node) {
  var fs = node.fills || [], any = false;
  for (var i = 0; i < fs.length; i++) {
    if (fs[i].visible === false) continue;
    any = true;
    if (fs[i].type !== 'SOLID' && fs[i].type !== 'GRADIENT_LINEAR') return false;
  }
  return any;
}
function firstFillOpacity(node) {
  var fs = node.fills || [];
  for (var i = 0; i < fs.length; i++) {
    if (fs[i].visible !== false && fs[i].type === 'SOLID') {
      var f = fs[i];
      // MG 颜色透明度在 color.a，与 paint.opacity 是两层独立因子
      return (typeof f.opacity === 'number' ? f.opacity : 1) *
        (f.color && typeof f.color.a === 'number' ? f.color.a : 1);
    }
  }
  return 1;
}
function cornerRadiusOf(node) {
  return typeof node.cornerRadius === 'number' ? node.cornerRadius : 0;
}
function visibleStroke(node) {
  var st = node.strokes || [];
  if (!(node.strokeWeight > 0)) return null;
  for (var i = 0; i < st.length; i++) {
    var s = st[i];
    if (s.visible !== false && (s.type === 'SOLID' || String(s.type || '').indexOf('GRADIENT') === 0) &&
        (s.color || (s.gradientStops && s.gradientStops.length))) {
      return { weight: node.strokeWeight, paint: s };
    }
  }
  return null;
}
function hasVisibleStroke(node) { return visibleStroke(node) != null; }

// 形状测试：SOLID 填充或渐变填充的矩形/椭圆（AI 侧原生支持渐变）
function isShapeNode(node) {
  if (node.type !== 'RECTANGLE' && node.type !== 'ELLIPSE') return false;
  var fills = node.fills || [];
  for (var i = 0; i < fills.length; i++) {
    if (fills[i].visible !== false && fills[i].type === 'SOLID') return true;
  }
  return firstGradientPaint(node.fills) != null;
}

function rgb(color) {
  var c = new RGBColor();
  c.red = Math.round((color && color.r || 0) * 255);
  c.green = Math.round((color && color.g || 0) * 255);
  c.blue = Math.round((color && color.b || 0) * 255);
  return c;
}
function justification(align) {
  if (align === 'CENTER') return Justification.CENTER;
  if (align === 'RIGHT') return Justification.RIGHT;
  if (align === 'JUSTIFIED') return Justification.FULLJUSTIFY;
  return Justification.LEFT;
}

// ===== 合并容器命名判定（与 plugin/main.js、rebuild-ps.jsx 保持一致）=====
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
  // 勾选保留可编辑的前缀组不强制合并：icon 逐层搭建，bg 逐层搭建
  if (iconKeep && isIconMergeName(name)) return false;
  if (bgKeep && isBgMergeName(name)) return false;
  return isMergeName(name);
}

// ===== 混合模式 / 渐变 / 投影 detection / 颜色管理 =====

// AI 正确属性是 blendingMode（不是 blendMode），类型 BlendModes 枚举。
// PASS_THROUGH 是 MG 的穿透（图层组语义）不在 BlendModes 枚举里，必须跳过。
// 枚举成员用方括号访问在 ExtendScript 里遇到不存在的成员会抛
// 「Invalid enumeration value」，查找与赋值都要包在 try 里。
var BLEND_ALIASES = {
  COLOR_BURN: ['COLORBURN'],
  LINEAR_BURN: ['LINEARBURN'],
  COLOR_DODGE: ['COLORDODGE'],
  LINEAR_DODGE: ['LINEARDODGE'],
  SOFT_LIGHT: ['SOFTLIGHT'],
  HARD_LIGHT: ['HARDLIGHT'],
  COLOR: ['COLORBLEND', 'COLOR']
};
function setBlend(item, mode, name) {
  if (!mode || mode === 'NORMAL' || mode === 'PASS_THROUGH') return;
  if (typeof BlendModes === 'undefined') { log('BLEND-NO-ENUM ' + name); return; }
  var candidates = BLEND_ALIASES[mode] || [mode];
  for (var i = 0; i < candidates.length; i++) {
    try {
      var en = BlendModes[candidates[i]];
      if (en === undefined) continue;
      item.blendingMode = en;
      if (item.blendingMode === en) return; // 读回校验通过
    } catch (e) { /* 试下一个拼写 */ }
  }
  log('BLEND-UNSUPPORTED ' + name + ' ' + mode);
}

// 找第一个可见的渐变填充 paint。
function firstGradientPaint(paints) {
  for (var i = 0; i < (paints || []).length; i++) {
    var p = paints[i];
    if (p.visible !== false && String(p.type || '').indexOf('GRADIENT') === 0 &&
        p.gradientStops && p.gradientStops.length) return p;
  }
  return null;
}

// 渐变方向：GradientColor.angle/length/origin/matrix 与 item.gradientVector
// 赋值都不生效（Adobe 已知 bug，读回正常但渲染/导出不变）。唯一可行路径是
// item.rotate(deg, false, false, true, false, Transformation.CENTER)——第 4 参
// changeFillGradients=true 只旋转渐变不转形状。deg 由 MG handles 方向换算：
// MG y 向下、AI rotate 正角逆时针，角度 = atan2(-dy, dx)。
function rotateGradient(item, paint) {
  var h = paint.gradientHandlePositions;
  if (!h || h.length < 2) return 0;
  var dx = h[1].x - h[0].x, dy = h[1].y - h[0].y;
  if (dx === 0 && dy === 0) return 0;
  var deg = Math.atan2(-dy, dx) * 180 / Math.PI;
  if (Math.abs(deg) > 0.01) item.rotate(deg, false, false, true, false, Transformation.CENTER);
  return deg;
}

// 造一个渐变色赋给 item.fillColor。doc.gradients.add() 建可编辑渐变对象，
// 绑定 GradientColor.gradient，写 stops（rampPoint/color），再旋转渐变定方向。
var gradNameSeq = 0;
function applyGradient(doc, item, paint, r, name) {
  try {
    var g = doc.gradients.add();
    // 渐变名在文档内唯一：同节点多处渐变（SVG defs 多个）或同名节点复用，重名时加序号
    var gBase = 'MG-' + safeName(name);
    try {
      g.name = gBase;
    } catch (eName) {
      gradNameSeq++;
      g.name = gBase + '-' + gradNameSeq;
    }
    var stops = g.gradientStops;
    var src = paint.gradientStops;
    while (stops.length < src.length) stops.add();
    for (var i = 0; i < src.length && i < stops.length; i++) {
      var s = stops[i], sg = src[i];
      s.rampPoint = Math.max(0, Math.min(100, (sg.position || 0) * 100));
      var c = new RGBColor();
      c.red = Math.round((sg.color && sg.color.r || 0) * 255);
      c.green = Math.round((sg.color && sg.color.g || 0) * 255);
      c.blue = Math.round((sg.color && sg.color.b || 0) * 255);
      s.color = c;
      s.opacity = Math.round((sg.color && sg.color.a != null ? sg.color.a : 1) * 100);
    }
    var gc = new GradientColor();
    gc.gradient = g;
    item.fillColor = gc;
    try { rotateGradient(item, paint); } catch (e) { log('GRAD-ROT-FAIL ' + name + ' ' + e.message); }
    return true;
  } catch (e) {
    log('GRADIENT-FAIL ' + name + ' ' + e.message);
    return false;
  }
}

// 可见投影：AI 无法脚本化 live shadow，检测到就交调用方走快照兜底。
function hasDropShadow(node) {
  var list = node.effects || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].visible !== false && list[i].type === 'DROP_SHADOW' && list[i].color) return true;
  }
  return false;
}

// 置入带 ICC 的 PNG 会弹「配置文件不匹配」框阻塞脚本。
// 临时切到「不显示警告」级别，置入后恢复。
function suppressDialogs(on) {
  try {
    app.userInteractionLevel = on ? UserInteractionLevel.DONTDISPLAYALERTS : UserInteractionLevel.DISPLAYALERTS;
  } catch (e) { /* 级别枚举缺失则忽略 */ }
}

// 画布坐标 MasterGo（左上原点、Y 向下）→ AI（左下原点、Y 向上）。
// REF_H 是所有画板 oy+height 的最大值，统一翻转基准（相对关系不受平移影响）。
function aiRect(box, ctx) {
  var l = (ctx.ox + box.x) * PX_TO_PT;
  var t = (ctx.REF_H - ctx.oy - box.y) * PX_TO_PT;
  var w = box.width * PX_TO_PT;
  var h = box.height * PX_TO_PT;
  return { l: l, t: t, w: w, h: h, b: t - h };
}

// ===== 预处理（与 rebuild-ps.jsx 判定层对齐）=====
// 各 skip 集合按节点 id 建表：布尔后代 / 装饰背景组 / 隐藏与蒙版祖先 /
// 非纯色填充容器后代 / 合并容器（icon|bg|纯矢量兜底）/ 蒙版容器 / 投影快照容器。
function markDesc(nodes, byId, rootId, mapObj) {
  for (var i = 0; i < nodes.length; i++) {
    var cur = nodes[i].parentId ? byId[nodes[i].parentId] : null;
    var g = 0;
    while (cur && g < 200) {
      if (cur.id === rootId) { mapObj[nodes[i].id] = true; break; }
      cur = cur.parentId ? byId[cur.parentId] : null;
      g++;
    }
  }
}
function hasTextOrSolid(id, depth, kidsMap) {
  var list = kidsMap[id] || [];
  for (var i = 0; i < list.length; i++) {
    var cx = list[i];
    if (cx.type === 'TEXT') return true;
    if (cx.type === 'RECTANGLE' || cx.type === 'ELLIPSE') {
      var fxs = cx.fills || [];
      for (var k = 0; k < fxs.length; k++) {
        if (fxs[k].visible !== false && fxs[k].type === 'SOLID') return true;
      }
    }
    var fxs2 = cx.fills || [];
    for (var k2 = 0; k2 < fxs2.length; k2++) {
      if (fxs2[k2].visible !== false && fxs2[k2].type !== 'SOLID') return true;
    }
    if (depth < 50 && hasTextOrSolid(cx.id, depth + 1, kidsMap)) return true;
  }
  return false;
}
function buildMaps(nodes, byId, bgKeep, iconKeep) {
  var maps = {
    skipBool: {}, skipDecor: {}, decorRoot: {}, skipHidden: {}, skipMaskDesc: {},
    skipSubtree: {}, iconRoot: {}, skipIconDesc: {}, maskRoot: {},
    shadowRoot: {}, shadowSnap: {}, skipShadowDesc: {}
  };
  var i;
  var kidsMap = {};
  for (i = 0; i < nodes.length; i++) {
    var pid = nodes[i].parentId;
    if (pid && byId[pid]) {
      if (!kidsMap[pid]) kidsMap[pid] = [];
      kidsMap[pid].push(nodes[i]);
    }
  }

  // 布尔后代
  for (i = 0; i < nodes.length; i++) {
    var anc = nodes[i].parentId ? byId[nodes[i].parentId] : null;
    var guard = 0;
    while (anc && guard < 200) {
      if (anc.type === 'BOOLEAN_OPERATION') { maps.skipBool[nodes[i].id] = true; break; }
      anc = anc.parentId ? byId[anc.parentId] : null;
      guard++;
    }
  }

  // 装饰背景组：renderBounds 起点在画布外（x/y 为负）
  for (i = 0; i < nodes.length; i++) {
    var n0 = nodes[i];
    if (n0.type !== 'GROUP' && n0.type !== 'FRAME' && n0.type !== 'INSTANCE') continue;
    var rb0 = n0.absoluteRenderBounds;
    if (!rb0 || (rb0.x >= 0 && rb0.y >= 0)) continue;
    maps.decorRoot[n0.id] = true;
    markDesc(nodes, byId, n0.id, maps.skipDecor);
  }

  // 隐藏祖先与蒙版祖先
  for (i = 0; i < nodes.length; i++) {
    var anc3 = nodes[i].parentId ? byId[nodes[i].parentId] : null;
    var guard3 = 0;
    while (anc3 && guard3 < 200) {
      if (anc3.visible === false) { maps.skipHidden[nodes[i].id] = true; break; }
      if (anc3.isMask) { maps.skipMaskDesc[nodes[i].id] = true; break; }
      anc3 = anc3.parentId ? byId[anc3.parentId] : null;
      guard3++;
    }
  }

  // 快照填充容器（图片或非线性渐变）的后代；线性渐变容器走形状通道，子节点各自重建
  for (i = 0; i < nodes.length; i++) {
    var n1 = nodes[i];
    if (n1.type !== 'GROUP' && n1.type !== 'FRAME' && n1.type !== 'INSTANCE') continue;
    var fills1 = n1.fills || [];
    var hasVis = false;
    for (var nf = 0; nf < fills1.length; nf++) {
      if (fills1[nf].visible === false) continue;
      hasVis = true;
      break;
    }
    if (!hasVis || allFillsVector(n1)) continue;
    markDesc(nodes, byId, n1.id, maps.skipSubtree);
  }

  // 合并容器：icon-/bg- 前缀强制合并（开关开启时豁免）→ 纯矢量容器兜底
  for (i = 0; i < nodes.length; i++) {
    var n2 = nodes[i];
    if (n2.type !== 'GROUP' && n2.type !== 'FRAME' && n2.type !== 'INSTANCE') continue;
    // iconKeep 开启时图标命名组逐层搭建，不进入合并（含纯矢量兜底）
    if (iconKeep && isIconMergeName(n2.name)) continue;
    var wantMerge = mergeForced(n2.name, bgKeep, iconKeep) ||
      (!hasTextOrSolid(n2.id, 0, kidsMap) && kidsMap[n2.id] && kidsMap[n2.id].length > 0);
    if (!wantMerge) continue;
    if (maps.skipIconDesc[n2.id]) continue;
    if (!n2.imagePath) continue;
    maps.iconRoot[n2.id] = true;
    markDesc(nodes, byId, n2.id, maps.skipIconDesc);
  }

  // 蒙版容器：直接子节点含 isMask，且快照存在
  for (i = 0; i < nodes.length; i++) {
    var n4 = nodes[i];
    if (n4.type !== 'GROUP' && n4.type !== 'FRAME' && n4.type !== 'INSTANCE') continue;
    if (maps.iconRoot[n4.id] || maps.skipIconDesc[n4.id]) continue;
    var kids4 = kidsMap[n4.id] || [];
    var hasMaskChild = false;
    for (var nw = 0; nw < kids4.length; nw++) {
      if (kids4[nw].isMask) { hasMaskChild = true; break; }
    }
    if (!hasMaskChild) continue;
    if (!n4.imagePath) continue;
    maps.maskRoot[n4.id] = true;
    markDesc(nodes, byId, n4.id, maps.skipMaskDesc);
  }

  // 投影节点：优先用 applyEffect(LiveEffect XML) 加 live 投影，节点主体仍走矢量/文字重建；
  // 主体无法矢量重建（非纯色填充、复杂效果、被合并/蒙版规则接管）时退回整幅快照，后代不重复建
  for (i = 0; i < nodes.length; i++) {
    var n5 = nodes[i];
    if (!hasDropShadow(n5)) continue;
    var liveOk = shadowBaseIsVector(n5) && dropShadowXmls(n5) != null &&
      !maps.iconRoot[n5.id] && !maps.maskRoot[n5.id] && !maps.decorRoot[n5.id] &&
      !maps.skipIconDesc[n5.id] && !maps.skipHidden[n5.id] && !maps.skipMaskDesc[n5.id];
    if (liveOk) {
      maps.shadowRoot[n5.id] = true;
      continue;
    }
    if (!n5.imagePath) continue;
    maps.shadowRoot[n5.id] = true;
    maps.shadowSnap[n5.id] = true;
    markDesc(nodes, byId, n5.id, maps.skipShadowDesc);
  }

  return maps;
}

function buildText(doc, node, ctx) {
  var seg = node.text && node.text.segments && node.text.segments[0];
  var box = node.absoluteBoundingBox;
  if (!box) return null;
  var sizePx = (seg && seg.fontSize) || 12;
  var r = aiRect(box, ctx);

  var tf = doc.textFrames.add();
  tf.name = node.name;
  tf.contents = String(node.text.characters || '').split('\r\n').join('\n').split('\r').join('\n');

  try { tf.textRange.characterAttributes.size = sizePx * PX_TO_PT; } catch (e) { log('SIZE-FAIL ' + node.name + ' ' + e.message); }

  var lhPx = (seg && seg.lineHeightByPx) || sizePx * 1.5;
  try {
    tf.textRange.characterAttributes.autoLeading = false;
    tf.textRange.characterAttributes.leading = lhPx * PX_TO_PT;
  } catch (e) { log('LEAD-FAIL ' + node.name + ' ' + e.message); }

  setFont(tf, aiFontName(seg && seg.fontName));

  var paint = (seg && firstVisiblePaint(seg.fills)) || firstVisiblePaint(node.fills);
  if (paint) {
    try { tf.textRange.characterAttributes.fillColor = rgb(paint.color); }
    catch (e) { log('TEXT-FILL-FAIL ' + node.name + ' ' + e.message); }
  }
  try { tf.textRange.paragraphAttributes.justification = justification(node.text.textAlignHorizontal); } catch (e) { /* 对齐失败用默认 */ }

  tf.position = [r.l, r.t];

  // 墨迹自校正：geometricBounds 是字形墨迹边界，对标 MasterGo absoluteRenderBounds。
  var rb = node.absoluteRenderBounds;
  if (rb && rb.width > 0 && rb.height > 0) {
    var ink = tf.geometricBounds;
    var tx = (ctx.ox + rb.x) * PX_TO_PT;
    var ty = (ctx.REF_H - ctx.oy - rb.y) * PX_TO_PT;
    var dx = tx - ink[0], dy = ty - ink[1];
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      tf.position = [tf.position[0] + dx, tf.position[1] + dy];
      log('TEXT-INK ' + node.name + ' d=' + dx.toFixed(1) + ',' + dy.toFixed(1));
    }
  }
  tf.opacity = node.opacity == null ? 100 : Math.round(node.opacity * 100);
  setBlend(tf, node.blendMode, node.name);
  return tf;
}

function buildShape(doc, node, ctx, forceRect, fillEnabled) {
  var box = node.absoluteBoundingBox;
  if (!box || box.width <= 0 || box.height <= 0) return null;
  var radius = cornerRadiusOf(node);
  var stroke = visibleStroke(node);

  // 描边对齐几何补偿：AI 只有居中描边，INSIDE/OUTSIDE 通过路径内缩/外扩
  // 等价实现（与 PS 侧同一公式）。圆角按描边中线修正 R − off。
  var align = node.strokeAlign || 'INSIDE';
  var pbox = { x: box.x, y: box.y, width: box.width, height: box.height };
  var prad = radius;
  if (stroke) {
    var w2 = stroke.weight / 2;
    var off = 0;
    if (align === 'INSIDE') off = w2;
    else if (align === 'OUTSIDE') off = -w2;
    if (off !== 0) {
      pbox = { x: box.x + off, y: box.y + off, width: box.width - off * 2, height: box.height - off * 2 };
      prad = Math.max(0, radius - off);
      if (pbox.width < 1 || pbox.height < 1) {
        pbox.x = box.x + box.width / 2 - 0.5;
        pbox.y = box.y + box.height / 2 - 0.5;
        pbox.width = 1;
        pbox.height = 1;
      }
    }
  }
  var r = aiRect(pbox, ctx);
  var radPt = Math.max(0, Math.min(prad * PX_TO_PT, Math.min(r.w, r.h) / 2));

  var item;
  try {
    if (node.type === 'ELLIPSE' && !forceRect) {
      item = doc.pathItems.ellipse(r.t, r.l, r.w, r.h);
    } else if (radPt > 0.05) {
      item = doc.pathItems.roundedRectangle(r.t, r.l, r.w, r.h, radPt, radPt);
    } else {
      item = doc.pathItems.rectangle(r.t, r.l, r.w, r.h);
    }
  } catch (e) {
    log('SHAPE-FAIL ' + node.name + ' ' + e.message);
    return null;
  }

  var grad = firstGradientPaint(node.fills);
  var fill = firstVisiblePaint(node.fills);
  if (fillEnabled === false) {
    try { item.filled = false; } catch (e) { /* 忽略 */ }
  } else if (grad) {
    if (!applyGradient(doc, item, grad, r, node.name) && fill) {
      try { item.fillColor = rgb(fill.color); } catch (e) { log('FILL-FAIL ' + node.name + ' ' + e.message); }
    }
  } else if (fill) {
    try { item.fillColor = rgb(fill.color); } catch (e) { log('FILL-FAIL ' + node.name + ' ' + e.message); }
  } else {
    try { item.filled = false; } catch (e) { /* 忽略 */ }
  }

  if (stroke) {
    try {
      if (stroke.paint.color) item.strokeColor = rgb(stroke.paint.color);
      item.strokeWidth = stroke.weight * PX_TO_PT;
      item.stroked = true;
    } catch (e) { log('STROKE-FAIL ' + node.name + ' ' + e.message); }
  } else {
    try { item.stroked = false; } catch (e) { /* 忽略 */ }
  }

  item.name = node.name;
  var op = node.opacity == null ? 1 : node.opacity;
  if (fillEnabled !== false) op = op * firstFillOpacity(node);
  item.opacity = Math.round(op * 100);
  setBlend(item, node.blendMode, node.name);
  return item;
}

// 容器裁剪（clippedBounds）：快照节点若带 clippedBounds，说明原图被父容器
// 裁过（例如地图 952x698 的原图落在 626x315 的圆角框里），置入的是完整原图，
// 必须按 clippedBounds 裁切。AI 用剪切组：组内最上层放矢量剪切路径（圆角取
// 最近 clipsContent 祖先的 cornerRadius），下层是原图，groupItem.clipped = true。
function clipCornerRadius(node, ctx) {
  var cur = node.parentId ? ctx.byId[node.parentId] : null;
  var g = 0;
  while (cur && g < 200) {
    if (cur.clipsContent && typeof cur.cornerRadius === 'number' && cur.cornerRadius > 0) {
      return cur.cornerRadius;
    }
    cur = cur.parentId ? ctx.byId[cur.parentId] : null;
    g++;
  }
  return 0;
}
function clipSnapshot(doc, pi, node, cb, ctx) {
  var cr = aiRect(cb, ctx);
  var radPx = clipCornerRadius(node, ctx);
  var radPt = Math.min(radPx * PX_TO_PT, Math.min(cr.w, cr.h) / 2);
  var mask;
  if (radPt > 0.05) mask = doc.pathItems.roundedRectangle(cr.t, cr.l, cr.w, cr.h, radPt, radPt);
  else mask = doc.pathItems.rectangle(cr.t, cr.l, cr.w, cr.h);
  mask.filled = false;
  mask.stroked = false;
  mask.name = node.name + '-剪切';
  var grp = doc.activeLayer.groupItems.add();
  pi.move(grp, ElementPlacement.PLACEATEND);
  mask.move(grp, ElementPlacement.PLACEATBEGINNING);
  grp.clipped = true;
  grp.name = node.name;
  log('CLIP-OK ' + node.name + ' ' + Math.round(cb.width) + 'x' + Math.round(cb.height) +
      ' r=' + radPx + ' clipped=' + grp.clipped);
  return grp;
}

// 二进制复制图片到外链目录。ExtendScript 的 File.copy 对中文目标路径不可靠，
// 改用 BINARY 读写（源路径含中文时读取已验证可用）。失败返回 false 由调用方回退。
function copyBinary(src, dst) {
  try {
    src.encoding = 'BINARY'; src.open('r');
    var bytes = src.read(); src.close();
    if (!bytes || bytes.length < 1) return false;
    dst.encoding = 'BINARY'; dst.open('w');
    dst.write(bytes); dst.close();
    return dst.exists && dst.length > 0;
  } catch (e) {
    log('COPY-FAIL ' + src.fsName + ' -> ' + dst.fsName + ' ' + e.message);
    return false;
  }
}

// 外链模式下本稿的输出子目录名（合并=共用稿名，拆分=各板名）
function outStem(boards, OPT, bj) {
  return safeName(OPT.mergeOne
    ? (boards.length === 1 ? boards[0].page.name : 'mastergo-all')
    : boards[bj].page.name);
}

function buildSnapshot(doc, node, ctx) {
  var ip = node.imagePath;
  if (!ip) return null;
  var f = new File(ctx.designRoot + '/' + ip);
  if (!f.exists) { log('IMG-MISS ' + ip); return null; }
  var box = node.absoluteRenderBounds || node.absoluteBoundingBox;
  if (!box) return null;
  var r = aiRect(box, ctx);
  var pi = null;
  try {
    suppressDialogs(true);
    try {
      pi = doc.placedItems.add();
      if (ctx.linkDir) {
        // 外链：复制到稿件同级 img/，指向副本，不嵌入
        var dst = new File(ctx.linkDir + '/' + ctx.linkPrefix + f.name);
        if (!dst.exists && copyBinary(f, dst)) {
          log('IMGLINK ' + f.name + ' -> ' + dst.fsName);
          pi.file = dst;
        } else {
          log('IMGLINK-FAIL ' + f.name + '，回退原位引用');
          pi.file = f;
        }
      } else {
        // 默认：嵌入，稿件自包含
        pi.file = f;
      }
      pi.position = [r.l, r.t];
      if (r.w > 0) pi.width = r.w;
      if (r.h > 0) pi.height = r.h;
      pi.opacity = node.opacity == null ? 100 : Math.round(node.opacity * 100);
      setBlend(pi, node.blendMode, node.name);
      if (!ctx.linkDir) {
        // embed() 后 PlacedItem 作废，由新建的 RasterItem 取代：embed 前设临时名，
        // embed 后按名找回新物品重新落位（embed 前设的几何/属性不会带到新物品）
        ctx.embedSeq = (ctx.embedSeq || 0) + 1;
        var tmpName = '__mg_embed_' + ctx.embedSeq;
        pi.name = tmpName;
        try { pi.embed(); } catch (eEmbed) { log('EMBED-FAIL ' + f.name + ' ' + eEmbed.message); }
        var emb = null;
        try { emb = doc.pageItems.getByName(tmpName); } catch (eGet) { emb = null; }
        if (emb) {
          pi = emb;
          pi.position = [r.l, r.t];
          if (r.w > 0) pi.width = r.w;
          if (r.h > 0) pi.height = r.h;
        } else {
          log('EMBED-LOST ' + f.name + ' ' + tmpName);
          return null;
        }
      }
      pi.name = node.name;
      pi.opacity = node.opacity == null ? 100 : Math.round(node.opacity * 100);
      setBlend(pi, node.blendMode, node.name);
    } finally {
      suppressDialogs(false);
    }
  } catch (e) {
    log('PLACE-FAIL ' + node.name + ' ' + e.message);
    return null;
  }

  var cb = node.clippedBounds;
  if (cb && cb.width > 0 && cb.height > 0) {
    try {
      return clipSnapshot(doc, pi, node, cb, ctx);
    } catch (eClip) {
      log('CLIP-FAIL ' + node.name + ' ' + eClip.message);
    }
  }
  return pi;
}

// ===== 图标矢量 SVG 重建 =====
// 插件对图标容器导出节点级 SVG（design/svg/*.svg）：M/L/H/V/Q/C/Z 路径、rect/
// ellipse、linearGradient、rect 形状的 clipPath/mask、g 的 transform/opacity。
// 解析成 AI 原生路径项（组/复合路径/剪切组）；超出支持集抛错回退 PNG 快照。

function svgParseXml(text) {
  var root = null, stack = [], pos = 0, len = text.length;
  while (pos < len) {
    var lt = text.indexOf('<', pos);
    if (lt < 0) break;
    var gt = text.indexOf('>', lt);
    if (gt < 0) break;
    var raw = text.substring(lt + 1, gt);
    pos = gt + 1;
    if (raw.length === 0) continue;
    if (raw.charAt(0) === '?' || raw.charAt(0) === '!') continue;
    if (raw.charAt(0) === '/') {
      if (stack.length) stack.pop();
      continue;
    }
    var selfClose = false;
    if (raw.charAt(raw.length - 1) === '/') {
      selfClose = true;
      raw = raw.substring(0, raw.length - 1);
    }
    var sp = raw.search(/\s/);
    var tagName, attrStr;
    if (sp < 0) { tagName = raw; attrStr = ''; }
    else { tagName = raw.substring(0, sp); attrStr = raw.substring(sp + 1); }
    var attrs = {};
    var reAttr = /([A-Za-z_:][\w:.\-]*)\s*=\s*"([^"]*)"/g;
    var ma;
    while ((ma = reAttr.exec(attrStr)) !== null) attrs[ma[1]] = ma[2];
    var nd = { tag: tagName, attrs: attrs, children: [] };
    if (stack.length) stack[stack.length - 1].children.push(nd);
    else if (!root) root = nd;
    if (!selfClose) stack.push(nd);
  }
  return root;
}

function svgOptNumber(v, dflt) {
  if (v == null || v === '') return dflt;
  var n = parseFloat(String(v));
  return isNaN(n) ? dflt : n;
}
function svgFrac(v, dflt) {
  if (v == null || v === '') return dflt;
  var s = String(v);
  var n = parseFloat(s);
  if (isNaN(n)) return dflt;
  if (s.indexOf('%') >= 0) return n / 100;
  return n;
}
function svgColor(hex) {
  if (!hex) return null;
  var s = String(hex).replace(/^\s+|\s+$/g, '');
  if (s.charAt(0) !== '#') return null;
  s = s.substring(1);
  if (s.length === 3) {
    s = s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2);
  }
  if (s.length < 6) return null;
  var r = parseInt(s.substring(0, 2), 16) / 255;
  var g = parseInt(s.substring(2, 4), 16) / 255;
  var b = parseInt(s.substring(4, 6), 16) / 255;
  if (isNaN(r) || isNaN(g) || isNaN(b)) return null;
  return { r: r, g: g, b: b };
}
function svgStyleOpacity(attrs) {
  var st = attrs && attrs.style;
  if (!st) return 1;
  var m = /(?:^|;)\s*opacity\s*:\s*([0-9.]+)/i.exec(st);
  return m ? parseFloat(m[1]) : 1;
}

// 矩阵 [a,b,c,d,e,f]：x' = a*x + c*y + e，y' = b*x + d*y + f
function svgMulMatrix(p, l) {
  return [
    p[0] * l[0] + p[2] * l[1],
    p[1] * l[0] + p[3] * l[1],
    p[0] * l[2] + p[2] * l[3],
    p[1] * l[2] + p[3] * l[3],
    p[0] * l[4] + p[2] * l[5] + p[4],
    p[1] * l[4] + p[3] * l[5] + p[5]
  ];
}
function svgParseTransform(t) {
  var m = [1, 0, 0, 1, 0, 0];
  if (!t) return m;
  var re = /(matrix|translate|scale)\s*\(([^)]*)\)/g;
  var mm, rest = String(t);
  while ((mm = re.exec(t)) !== null) {
    var f = mm[2].split(/[\s,]+/);
    var nums = [];
    for (var i = 0; i < f.length; i++) if (f[i] !== '') nums.push(parseFloat(f[i]));
    var lm;
    if (mm[1] === 'matrix' && nums.length >= 6) {
      lm = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else if (mm[1] === 'translate') {
      lm = [1, 0, 0, 1, nums[0] || 0, nums.length > 1 ? nums[1] : 0];
    } else if (mm[1] === 'scale') {
      var sxx = nums[0] == null ? 1 : nums[0];
      var syy = nums.length > 1 ? nums[1] : sxx;
      lm = [sxx, 0, 0, syy, 0, 0];
    } else {
      throw new Error('SVG-UNSUPPORTED transform ' + mm[1]);
    }
    m = svgMulMatrix(m, lm);
  }
  rest = rest.replace(re, '').replace(/\s+/g, '');
  if (rest.length) throw new Error('SVG-UNSUPPORTED transform-part ' + rest);
  return m;
}

function svgParseGradient(el) {
  var a = el.attrs || {};
  if (a.gradientUnits && a.gradientUnits !== 'objectBoundingBox') throw new Error('SVG-UNSUPPORTED gradientUnits');
  if (a.gradientTransform) throw new Error('SVG-UNSUPPORTED gradientTransform');
  if (a['xlink:href'] || a.href) throw new Error('SVG-UNSUPPORTED gradientHref');
  var g = {
    x1: svgFrac(a.x1, 0), y1: svgFrac(a.y1, 0),
    x2: svgFrac(a.x2, 1), y2: svgFrac(a.y2, 0),
    stops: []
  };
  for (var i = 0; i < el.children.length; i++) {
    var st = el.children[i];
    if (st.tag !== 'stop') continue;
    var off = svgFrac(st.attrs.offset, 0);
    var col = svgColor(st.attrs['stop-color']);
    if (!col) col = { r: 0, g: 0, b: 0 };
    var op = st.attrs['stop-opacity'] != null ? svgFrac(st.attrs['stop-opacity'], 1) : 1;
    g.stops.push({ position: off, color: { r: col.r, g: col.g, b: col.b, a: op } });
  }
  if (!g.stops.length) throw new Error('SVG-GRAD-NOSTOP');
  return g;
}

function svgParseClip(el) {
  var rects = 0, other = 0, r = null;
  for (var i = 0; i < el.children.length; i++) {
    var c = el.children[i];
    if (c.tag === 'rect') { rects++; r = c.attrs; }
    else other++;
  }
  if (other || rects !== 1) return null;
  var rx = svgOptNumber(r.rx, 0);
  var ry = svgOptNumber(r.ry, rx);
  return {
    x: svgOptNumber(r.x, 0), y: svgOptNumber(r.y, 0),
    w: svgOptNumber(r.width, 0), h: svgOptNumber(r.height, 0),
    rx: ry > 0 ? Math.min(rx || ry, ry) : rx
  };
}

function svgCollectDefs(el, defs) {
  if (el.tag === 'linearGradient') {
    if (el.attrs && el.attrs.id) defs.gradients[el.attrs.id] = svgParseGradient(el);
    return;
  }
  if (el.tag === 'clipPath' || el.tag === 'mask') {
    if (el.attrs && el.attrs.id) defs.clips[el.attrs.id] = svgParseClip(el);
    return;
  }
  for (var i = 0; i < el.children.length; i++) svgCollectDefs(el.children[i], defs);
}

function svgParsePathData(d) {
  if (!d) throw new Error('SVG-EMPTY-D');
  var tokens = [];
  var re = /([A-Za-z])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  var m;
  while ((m = re.exec(d)) !== null) {
    if (m[1]) tokens.push(m[1]);
    else tokens.push(parseFloat(m[2]));
  }
  var subpaths = [], cur = null, cmd = '', i = 0;
  var cx = 0, cy = 0, sx0 = 0, sy0 = 0;
  function makePt(x, y) { return { a: [x, y], l: [x, y], r: [x, y] }; }
  function readN() {
    if (i >= tokens.length || typeof tokens[i] === 'string') throw new Error('SVG-D-BAD');
    return tokens[i++];
  }
  while (i < tokens.length) {
    if (typeof tokens[i] === 'string') {
      cmd = tokens[i++];
      if (cmd === 'Z' || cmd === 'z') {
        if (!cur) throw new Error('SVG-D-Z');
        cur.closed = true;
        cx = sx0;
        cy = sy0;
        continue;
      }
    }
    if (!cmd) throw new Error('SVG-D-NOCMD');
    var rel = (cmd >= 'a' && cmd <= 'z');
    var C = rel ? cmd.toUpperCase() : cmd;
    var x, y, x1, y1, x2, y2;
    if (C === 'M') {
      x = readN(); y = readN();
      if (rel) { x += cx; y += cy; }
      cur = { points: [makePt(x, y)], closed: false };
      subpaths.push(cur);
      cx = x; cy = y; sx0 = x; sy0 = y;
      cmd = rel ? 'l' : 'L';
    } else if (C === 'L') {
      x = readN(); y = readN();
      if (rel) { x += cx; y += cy; }
      if (!cur) throw new Error('SVG-D-NOSUB');
      cur.points.push(makePt(x, y));
      cx = x; cy = y;
    } else if (C === 'H') {
      x = readN();
      if (rel) x += cx;
      if (!cur) throw new Error('SVG-D-NOSUB');
      cur.points.push(makePt(x, cy));
      cx = x;
    } else if (C === 'V') {
      y = readN();
      if (rel) y += cy;
      if (!cur) throw new Error('SVG-D-NOSUB');
      cur.points.push(makePt(cx, y));
      cy = y;
    } else if (C === 'C') {
      x1 = readN(); y1 = readN(); x2 = readN(); y2 = readN(); x = readN(); y = readN();
      if (rel) { x1 += cx; y1 += cy; x2 += cx; y2 += cy; x += cx; y += cy; }
      if (!cur) throw new Error('SVG-D-NOSUB');
      var prev = cur.points[cur.points.length - 1];
      prev.r = [x1, y1];
      var np = makePt(x, y);
      np.l = [x2, y2];
      cur.points.push(np);
      cx = x; cy = y;
    } else if (C === 'Q') {
      x1 = readN(); y1 = readN(); x = readN(); y = readN();
      if (rel) { x1 += cx; y1 += cy; x += cx; y += cy; }
      if (!cur) throw new Error('SVG-D-NOSUB');
      var prevq = cur.points[cur.points.length - 1];
      var a0 = prevq.a;
      var c1x = a0[0] + (2 / 3) * (x1 - a0[0]);
      var c1y = a0[1] + (2 / 3) * (y1 - a0[1]);
      var c2x = x + (2 / 3) * (x1 - x);
      var c2y = y + (2 / 3) * (y1 - y);
      prevq.r = [c1x, c1y];
      var npq = makePt(x, y);
      npq.l = [c2x, c2y];
      cur.points.push(npq);
      cx = x; cy = y;
    } else {
      throw new Error('SVG-UNSUPPORTED d-cmd ' + cmd);
    }
  }
  var out = [];
  for (var si = 0; si < subpaths.length; si++) {
    var sp = subpaths[si];
    if (sp.closed && sp.points.length > 1) {
      var f0 = sp.points[0];
      var f1 = sp.points[sp.points.length - 1];
      if (Math.abs(f0.a[0] - f1.a[0]) < 0.001 && Math.abs(f0.a[1] - f1.a[1]) < 0.001) {
        f0.l = f1.l;
        sp.points.pop();
      }
    }
    if (sp.points.length >= 2) out.push(sp);
  }
  if (!out.length) throw new Error('SVG-D-EMPTY');
  return out;
}

// SVG 局部坐标 → MG 画布 px → AI 文档 pt（Y 轴翻转）
function svgMapPoint(x, y, st, M) {
  var lx = M[0] * x + M[2] * y + M[4];
  var ly = M[1] * x + M[3] * y + M[5];
  var px = st.box.x + (lx - st.vbX) * st.sx;
  var py = st.box.y + (ly - st.vbY) * st.sy;
  return [
    (st.ctx.ox + px) * PX_TO_PT,
    (st.ctx.REF_H - st.ctx.oy - py) * PX_TO_PT
  ];
}

function svgFillPathPoints(pth, msp) {
  var anchors = [];
  var i;
  for (i = 0; i < msp.points.length; i++) anchors.push(msp.points[i].a);
  pth.setEntirePath(anchors);
  var pp = pth.pathPoints;
  for (i = 0; i < msp.points.length; i++) {
    var dst = pp[i], src = msp.points[i];
    dst.pointType = PointType.CORNER;
    dst.leftDirection = src.l;
    dst.rightDirection = src.r;
  }
  pth.closed = msp.closed;
}

function svgStylePath(item, a, st) {
  var mainTarget = item;
  if (item.typename === 'CompoundPathItem') mainTarget = item.pathItems[0];

  var fillAttr = a.fill != null ? a.fill : st.fill;
  var strokeAttr = a.stroke != null ? a.stroke : st.stroke;
  var hasFill = false, gradId = null, fillColor = null;
  if (fillAttr && fillAttr !== 'none') {
    var gm = /url\(#([^)]+)\)/.exec(String(fillAttr));
    if (gm) {
      gradId = gm[1];
      hasFill = true;
    } else {
      fillColor = svgColor(fillAttr);
      if (!fillColor) throw new Error('SVG-BAD-FILL ' + fillAttr);
      hasFill = true;
    }
  }
  var hasStroke = false, strokeColor = null;
  if (strokeAttr && strokeAttr !== 'none') {
    strokeColor = svgColor(strokeAttr);
    if (!strokeColor) throw new Error('SVG-BAD-STROKE ' + strokeAttr);
    hasStroke = true;
  }
  var fillOp = a['fill-opacity'] != null ? svgFrac(a['fill-opacity'], 1) : st.fillOpacity;
  var strokeOp = a['stroke-opacity'] != null ? svgFrac(a['stroke-opacity'], 1) : st.strokeOpacity;

  if (hasFill) {
    if (gradId) {
      var g = st.defs.gradients[gradId];
      if (!g) throw new Error('SVG-MISS-GRAD ' + gradId);
      var paint = {
        gradientStops: g.stops,
        gradientHandlePositions: [{ x: g.x1, y: g.y1 }, { x: g.x2, y: g.y2 }]
      };
      if (!applyGradient(st.doc, mainTarget, paint, null, st.node.name)) {
        throw new Error('SVG-GRAD-FAIL');
      }
    } else {
      mainTarget.fillColor = rgb(fillColor);
    }
    mainTarget.filled = true;
  } else {
    try { mainTarget.filled = false; } catch (eF) { /* 忽略 */ }
  }

  if (hasStroke) {
    var det = Math.abs(st.M[0] * st.M[3] - st.M[1] * st.M[2]);
    var sc = Math.sqrt(det);
    var sw = svgOptNumber(a['stroke-width'], 1) * sc * st.sx * PX_TO_PT;
    mainTarget.strokeColor = rgb(strokeColor);
    mainTarget.strokeWidth = sw;
    mainTarget.stroked = true;
    var cap = String(a['stroke-linecap'] || '').toLowerCase();
    if (cap === 'round') mainTarget.strokeCap = StrokeCap.ROUNDENDCAP;
    else if (cap === 'square') mainTarget.strokeCap = StrokeCap.PROJECTINGENDCAP;
    else mainTarget.strokeCap = StrokeCap.BUTTENDCAP;
    var join = String(a['stroke-linejoin'] || '').toLowerCase();
    if (join === 'round') mainTarget.strokeJoin = StrokeJoin.ROUNDENDJOIN;
    else if (join === 'bevel') mainTarget.strokeJoin = StrokeJoin.BEVELENDJOIN;
    else mainTarget.strokeJoin = StrokeJoin.MITERENDJOIN;
  } else {
    try { mainTarget.stroked = false; } catch (eS) { /* 忽略 */ }
  }

  if (a['fill-rule'] === 'evenodd') {
    try { mainTarget.evenodd = true; } catch (eEo) { log('SVG-EVENODD-FAIL ' + st.node.name + ' ' + eEo.message); }
  }

  var eff = st.opacity * svgStyleOpacity(a);
  if (hasFill && hasStroke) eff = eff * Math.min(fillOp, strokeOp);
  else if (hasFill) eff = eff * fillOp;
  else if (hasStroke) eff = eff * strokeOp;
  item.opacity = Math.max(0, Math.min(100, Math.round(eff * 100)));
  item.name = st.node.name;
}

function svgStyleFromAttrs(el, st) {
  var a = el.attrs || {};
  var M = st.M;
  if (a.transform) M = svgMulMatrix(M, svgParseTransform(a.transform));
  var grpOp = svgOptNumber(a.opacity, 1) * svgStyleOpacity(a);
  var sub = {
    doc: st.doc, node: st.node, ctx: st.ctx, box: st.box,
    sx: st.sx, sy: st.sy, vbX: st.vbX, vbY: st.vbY, defs: st.defs,
    M: M,
    opacity: st.opacity * grpOp,
    fill: a.fill != null ? a.fill : st.fill,
    stroke: a.stroke != null ? a.stroke : st.stroke,
    fillOpacity: a['fill-opacity'] != null ? svgFrac(a['fill-opacity'], 1) : st.fillOpacity,
    strokeOpacity: a['stroke-opacity'] != null ? svgFrac(a['stroke-opacity'], 1) : st.strokeOpacity
  };
  return sub;
}

function svgWrapClip(doc, items, clip, M, st, name) {
  if (!clip || !(clip.w > 0) || !(clip.h > 0)) throw new Error('SVG-BAD-CLIP');
  var c0 = svgMapPoint(clip.x, clip.y, st, M);
  var c1 = svgMapPoint(clip.x + clip.w, clip.y + clip.h, st, M);
  var left = Math.min(c0[0], c1[0]);
  var right = Math.max(c0[0], c1[0]);
  var top = Math.max(c0[1], c1[1]);
  var bottom = Math.min(c0[1], c1[1]);
  var w = right - left, h = top - bottom;
  var rad = Math.min(clip.rx * st.sx * PX_TO_PT, Math.min(w, h) / 2);
  var mask;
  if (rad > 0.02) mask = doc.pathItems.roundedRectangle(top, left, w, h, rad, rad);
  else mask = doc.pathItems.rectangle(top, left, w, h);
  mask.filled = false;
  mask.stroked = false;
  mask.name = name;
  var grp = doc.activeLayer.groupItems.add();
  grp.name = name.replace(/-剪切$/, '');
  for (var i = 0; i < items.length; i++) items[i].move(grp, ElementPlacement.PLACEATBEGINNING);
  mask.move(grp, ElementPlacement.PLACEATBEGINNING);
  grp.clipped = true;
  return grp;
}

function svgRenderPath(el, st) {
  var a = el.attrs || {};
  if (a['clip-path'] || a.mask) throw new Error('SVG-UNSUPPORTED shape-clip');
  var subpaths = svgParsePathData(a.d);
  var mapped = [];
  var si, pi;
  for (si = 0; si < subpaths.length; si++) {
    var sp = subpaths[si];
    var msp = { points: [], closed: sp.closed };
    for (pi = 0; pi < sp.points.length; pi++) {
      var p = sp.points[pi];
      msp.points.push({
        a: svgMapPoint(p.a[0], p.a[1], st, st.M),
        l: svgMapPoint(p.l[0], p.l[1], st, st.M),
        r: svgMapPoint(p.r[0], p.r[1], st, st.M)
      });
    }
    mapped.push(msp);
  }
  var item;
  if (mapped.length === 1) {
    item = st.doc.activeLayer.pathItems.add();
    svgFillPathPoints(item, mapped[0]);
  } else {
    item = st.doc.activeLayer.compoundPathItems.add();
    for (si = 0; si < mapped.length; si++) {
      var pth = item.pathItems.add();
      svgFillPathPoints(pth, mapped[si]);
    }
  }
  svgStylePath(item, a, st);
  return item;
}

function svgRenderRect(el, st) {
  var a = el.attrs || {};
  if (a['clip-path'] || a.mask) throw new Error('SVG-UNSUPPORTED shape-clip');
  var x = svgOptNumber(a.x, 0), y = svgOptNumber(a.y, 0);
  var w = svgOptNumber(a.width, 0), h = svgOptNumber(a.height, 0);
  if (!(w > 0 && h > 0)) throw new Error('SVG-BAD-RECT');
  var rx = svgOptNumber(a.rx, 0), ry = svgOptNumber(a.ry, rx);
  var c0 = svgMapPoint(x, y, st, st.M);
  var c1 = svgMapPoint(x + w, y + h, st, st.M);
  var left = Math.min(c0[0], c1[0]);
  var right = Math.max(c0[0], c1[0]);
  var top = Math.max(c0[1], c1[1]);
  var bottom = Math.min(c0[1], c1[1]);
  var wPt = right - left, hPt = top - bottom;
  var rad = Math.min(rx, ry) * st.sx * PX_TO_PT;
  rad = Math.min(rad, Math.min(wPt, hPt) / 2);
  var item;
  if (rad > 0.02) item = st.doc.pathItems.roundedRectangle(top, left, wPt, hPt, rad, rad);
  else item = st.doc.pathItems.rectangle(top, left, wPt, hPt);
  svgStylePath(item, a, st);
  return item;
}

function svgRenderEllipse(el, st) {
  var a = el.attrs || {};
  if (a['clip-path'] || a.mask) throw new Error('SVG-UNSUPPORTED shape-clip');
  var cx = svgOptNumber(a.cx, 0), cy = svgOptNumber(a.cy, 0);
  var rx = svgOptNumber(a.rx, svgOptNumber(a.r, 0));
  var ry = svgOptNumber(a.ry, svgOptNumber(a.r, 0));
  if (!(rx > 0 && ry > 0)) throw new Error('SVG-BAD-ELLIPSE');
  var c0 = svgMapPoint(cx - rx, cy - ry, st, st.M);
  var c1 = svgMapPoint(cx + rx, cy + ry, st, st.M);
  var left = Math.min(c0[0], c1[0]);
  var right = Math.max(c0[0], c1[0]);
  var top = Math.max(c0[1], c1[1]);
  var bottom = Math.min(c0[1], c1[1]);
  var item = st.doc.pathItems.ellipse(top, left, right - left, top - bottom);
  svgStylePath(item, a, st);
  return item;
}

function svgRenderPoly(el, st) {
  var a = el.attrs || {};
  if (a['clip-path'] || a.mask) throw new Error('SVG-UNSUPPORTED shape-clip');
  var nums = [];
  function pushNum(v) { if (v !== '') nums.push(parseFloat(v)); }
  if (el.tag === 'line') {
    pushNum(a.x1); pushNum(a.y1); pushNum(a.x2); pushNum(a.y2);
  } else {
    var parts = String(a.points || '').replace(/^\s+|\s+$/g, '').split(/[\s,]+/);
    for (var i = 0; i < parts.length; i++) if (parts[i] !== '') nums.push(parseFloat(parts[i]));
  }
  if (nums.length < 4 || nums.length % 2 !== 0) throw new Error('SVG-BAD-POLY');
  var msp = { points: [], closed: el.tag === 'polygon' };
  for (var j = 0; j < nums.length; j += 2) {
    var q = svgMapPoint(nums[j], nums[j + 1], st, st.M);
    msp.points.push({ a: q, l: q, r: q });
  }
  var item = st.doc.activeLayer.pathItems.add();
  svgFillPathPoints(item, msp);
  svgStylePath(item, a, st);
  return item;
}

function svgRenderChildren(el, st) {
  var items = [];
  for (var i = 0; i < el.children.length; i++) {
    var child = el.children[i];
    var tag = child.tag;
    var a = child.attrs || {};
    if (tag === 'defs' || tag === 'title' || tag === 'desc') continue;
    var produced;
    if (tag === 'g' || tag === 'svg') {
      var sub = svgStyleFromAttrs(child, st);
      produced = svgRenderChildren(child, sub);
      var clipAttr = a['clip-path'] || a.mask;
      if (clipAttr) {
        var idm = /url\(#([^)]+)\)/.exec(String(clipAttr));
        if (!idm) throw new Error('SVG-UNSUPPORTED clipref');
        var clip = st.defs.clips[idm[1]];
        if (!clip) throw new Error('SVG-UNSUPPORTED clip-shape ' + idm[1]);
        produced = [svgWrapClip(st.doc, produced, clip, sub.M, sub, st.node.name + '-剪切')];
      }
    } else if (tag === 'path') {
      produced = [svgRenderPath(child, st)];
    } else if (tag === 'rect') {
      produced = [svgRenderRect(child, st)];
    } else if (tag === 'ellipse' || tag === 'circle') {
      produced = [svgRenderEllipse(child, st)];
    } else if (tag === 'line' || tag === 'polyline' || tag === 'polygon') {
      produced = [svgRenderPoly(child, st)];
    } else {
      throw new Error('SVG-UNSUPPORTED tag ' + tag);
    }
    for (var j = 0; j < produced.length; j++) if (produced[j]) items.push(produced[j]);
  }
  return items;
}

function svgApplyContainerProps(item, node, ctx) {
  item.opacity = node.opacity == null ? 100 : Math.round(node.opacity * 100);
  setBlend(item, node.blendMode, node.name);
}

// 返回 GroupItem 或 null（null 时调用方回退 PNG 快照）。渲染在临时图层进行，
// 任意一步失败整层删除，不留半成品路径。
function buildVectorSvg(doc, node, ctx) {
  var rel = node.vectorSvg;
  if (!rel) return null;
  var prevLayer = doc.activeLayer;
  var tmpLayer = null;
  try {
    var f = new File(ctx.designRoot + '/' + rel);
    if (!f.exists) { log('SVG-MISS ' + node.name + ' ' + rel); return null; }
    f.encoding = 'UTF-8';
    f.open('r');
    var text = f.read();
    f.close();
    if (/<(text|image|filter|pattern|foreignObject|radialGradient|use)\b/.test(text)) {
      log('SVG-FALLBACK ' + node.name + ' unsupported-tag');
      return null;
    }
    var root = svgParseXml(text);
    if (!root || root.tag !== 'svg') { log('SVG-FALLBACK ' + node.name + ' bad-root'); return null; }
    var box = node.absoluteBoundingBox;
    var rb = node.absoluteRenderBounds;
    var hasBox = box && box.width > 0 && box.height > 0;
    var hasRb = rb && rb.width > 0 && rb.height > 0;
    if (!hasBox && !hasRb) { log('SVG-FALLBACK ' + node.name + ' zero-box'); return null; }
    var vbp = String(root.attrs.viewBox || '').split(/[\s,]+/);
    if (vbp.length < 4) { log('SVG-FALLBACK ' + node.name + ' no-viewBox'); return null; }
    var vbX = parseFloat(vbp[0]), vbY = parseFloat(vbp[1]);
    var vbW = parseFloat(vbp[2]), vbH = parseFloat(vbp[3]);
    if (!(vbW > 0 && vbH > 0)) { log('SVG-FALLBACK ' + node.name + ' bad-viewBox'); return null; }

    // 落位与尺寸：MG 导出的 SVG 按渲染边界（含描边）裁切，固有宽高即最终像素尺寸。
    // BOOLEAN_OPERATION 的 bbox 是布尔操作数并集、PEN 的 bbox 不含描边宽度，二者都不能
    // 用来定尺寸/左上角；用 absoluteRenderBounds 的中心点对齐 SVG 固有尺寸居中落位。
    var wRaw = String(root.attrs.width || ''), hRaw = String(root.attrs.height || '');
    var wAttr = /%$/.test(wRaw) ? NaN : parseFloat(wRaw);
    var hAttr = /%$/.test(hRaw) ? NaN : parseFloat(hRaw);
    var tw = wAttr > 0 ? wAttr : vbW;
    var th = hAttr > 0 ? hAttr : vbH;
    var anchor = hasRb ? rb : box;
    var placeBox = {
      x: anchor.x + anchor.width / 2 - tw / 2,
      y: anchor.y + anchor.height / 2 - th / 2,
      width: tw, height: th
    };

    var defs = { gradients: {}, clips: {} };
    svgCollectDefs(root, defs);

    tmpLayer = doc.layers.add();
    tmpLayer.name = '__svg_tmp';
    doc.activeLayer = tmpLayer;

    var st = {
      doc: doc, node: node, ctx: ctx, box: placeBox,
      sx: tw / vbW, sy: th / vbH,
      vbX: vbX, vbY: vbY, defs: defs,
      M: [1, 0, 0, 1, 0, 0],
      opacity: 1, fill: 'none', stroke: 'none', fillOpacity: 1, strokeOpacity: 1
    };
    if (root.attrs.fill != null) st.fill = root.attrs.fill;
    if (root.attrs.stroke != null) st.stroke = root.attrs.stroke;

    var items = svgRenderChildren(root, st);
    if (!items.length) throw new Error('no-items');

    var grp;
    if (items.length === 1 && items[0].typename === 'GroupItem') {
      grp = items[0];
    } else {
      grp = doc.activeLayer.groupItems.add();
      for (var k = 0; k < items.length; k++) items[k].move(grp, ElementPlacement.PLACEATBEGINNING);
    }
    grp.name = node.name;
    svgApplyContainerProps(grp, node, ctx);
    grp.move(prevLayer, ElementPlacement.PLACEATBEGINNING);
    doc.activeLayer = prevLayer;
    tmpLayer.remove();
    tmpLayer = null;
    log('SVG-OK ' + node.name + ' shapes=' + items.length + ' bytes=' + text.length);
    return grp;
  } catch (e) {
    if (tmpLayer) {
      try { doc.activeLayer = prevLayer; } catch (eL) { /* 忽略 */ }
      try { tmpLayer.remove(); } catch (eR) { /* 忽略 */ }
      tmpLayer = null;
    }
    log('SVG-FALLBACK ' + node.name + ' ' + e.message);
    return null;
  }
}

// ===== 投影（LiveEffect XML）=====
// AI 无公开投影属性，唯一通道是 pageItem.applyEffect(xmlString)（未公开文档的 LiveEffect XML）。
// 字段：blnd 混合模式(0=Normal)、opac 0..1、horz/vert/blur 单位 pt、csrc 0=用 sclr 颜色、
// dark 100、pair 1；sclr 用 '5 r g b'（RGB 归一化）。探针 probe-shadow.jsx 已验证 AI 30.8.2 生效。
function num3(v) { return Math.round(v * 1000) / 1000; }
function dropShadowXmls(node) {
  var list = node.effects || [], out = [];
  for (var i = 0; i < list.length; i++) {
    var e = list[i];
    if (!e || e.visible === false) continue;
    if (e.type !== 'DROP_SHADOW' || !e.color) return null;
    if (e.spread) return null;
    var c = e.color;
    var a = typeof c.a === 'number' ? c.a : 1;
    var ox = (e.offset && typeof e.offset.x === 'number') ? e.offset.x : 0;
    var oy = (e.offset && typeof e.offset.y === 'number') ? e.offset.y : 0;
    var rad = typeof e.radius === 'number' ? e.radius : 0;
    var col = '5 ' + num3(c.r || 0) + ' ' + num3(c.g || 0) + ' ' + num3(c.b || 0);
    out.push('<LiveEffect name="Adobe Drop Shadow"><Dict data="I blnd 0 R opac ' + num3(a) +
      ' R horz ' + num3(ox * PX_TO_PT) + ' R vert ' + num3(oy * PX_TO_PT) +
      ' R blur ' + num3(rad * PX_TO_PT) + ' B usePSLBlur 1 I csrc 0 R dark 100 B pair 1 ">' +
      '<Entry name="sclr" valueType="F"><Fill color="' + col + '"/></Entry></Dict></LiveEffect>');
  }
  return out.length ? out : null;
}
function shadowBaseIsVector(n) {
  var t = n.type;
  if (t === 'RECTANGLE' || t === 'ELLIPSE') {
    return allFillsSolid(n) && !n.rotation;
  }
  if (t === 'FRAME' || t === 'GROUP' || t === 'INSTANCE') {
    return !n.clipsContent && hasVisibleFill(n) && allFillsSolid(n) && !n.rotation;
  }
  return false;
}
function applyDropShadow(item, node) {
  var xmls = dropShadowXmls(node);
  if (!xmls) return false;
  try {
    for (var i = 0; i < xmls.length; i++) item.applyEffect(xmls[i]);
    return true;
  } catch (e) {
    log('SHADOW-ERR ' + node.name + ' ' + e.message);
    return false;
  }
}

// 节点分派：与 rebuild-ps.jsx 的 buildNode 判定顺序一致。
function buildNode(doc, node, idx, ctx) {
  var maps = ctx.maps;
  if (node.visible === false) return null;
  if (node.opacity === 0) return null;
  if (maps.skipHidden[node.id]) return null;
  if (node.isMask) return null;
  if (maps.skipMaskDesc[node.id]) return null;
  if (maps.skipBool[node.id]) return null;
  if (maps.skipDecor[node.id] && !maps.decorRoot[node.id]) return null;
  if (maps.skipSubtree[node.id]) return null;
  if (maps.skipIconDesc[node.id]) return null;
  if (maps.skipShadowDesc[node.id]) return null;

  var box = node.absoluteBoundingBox;
  var zeroBox = !box || box.width <= 0 || box.height <= 0;
  if (zeroBox && !node.imagePath) return null;

  var type = node.type;

  if (maps.shadowRoot[node.id]) {
    if (maps.shadowSnap[node.id]) return buildSnapshot(doc, node, ctx);
    var isContainerShadow = (type === 'GROUP' || type === 'FRAME' || type === 'INSTANCE');
    // 容器填充真实性闸门（与普通容器分支同口径）
    if (isContainerShadow) {
      var covS = ctx.coverage && ctx.coverage[String(idx)];
      var fS = (covS && typeof covS === 'object') ? covS.fill : null;
      var cS = (covS && typeof covS === 'object') ? covS.cov : null;
      if (typeof fS === 'number' && fS < 0.5 && (typeof cS !== 'number' || cS < 0.5)) {
        log('SHADOW-FALLBACK ' + node.name + ' fill-gate');
        return buildSnapshot(doc, node, ctx);
      }
    }
    var shBase = buildShape(doc, node, ctx, isContainerShadow, true);
    if (shBase && applyDropShadow(shBase, node)) {
      log('SHADOW-OK ' + node.name);
      return shBase;
    }
    if (shBase) { try { shBase.remove(); } catch (eShR) { /* 忽略 */ } }
    log('SHADOW-FALLBACK ' + node.name + ' base-fail');
    return buildSnapshot(doc, node, ctx);
  }
  if (type === 'BOOLEAN_OPERATION') {
    if (node.vectorSvg) {
      var vgB = buildVectorSvg(doc, node, ctx);
      if (vgB) return vgB;
    }
    return buildSnapshot(doc, node, ctx);
  }
  if (type === 'TEXT' && node.text) return buildText(doc, node, ctx);
  if (maps.decorRoot[node.id]) return buildSnapshot(doc, node, ctx);
  if (maps.iconRoot[node.id]) {
    if (node.vectorSvg) {
      var vgI = buildVectorSvg(doc, node, ctx);
      if (vgI) return vgI;
    }
    return buildSnapshot(doc, node, ctx);
  }
  if (maps.maskRoot[node.id]) return buildSnapshot(doc, node, ctx);

  if (type === 'GROUP' || type === 'FRAME' || type === 'INSTANCE') {
    if (!hasVisibleFill(node) && !hasVisibleStroke(node)) return null;
    if (allFillsSolid(node)) {
      // 填充真实性闸门：fill=基准差贡献、cov=pad PNG 覆盖率，二者皆低判假填充
      var cov = ctx.coverage && ctx.coverage[String(idx)];
      var fillScore = (cov && typeof cov === 'object') ? cov.fill : null;
      var covScore = (cov && typeof cov === 'object') ? cov.cov : null;
      if (typeof fillScore === 'number' && fillScore < 0.5 &&
          (typeof covScore !== 'number' || covScore < 0.5)) {
        log('FILL-SKIP ' + idx + ' ' + node.name + ' fill=' + fillScore + ' cov=' + covScore);
        return null;
      }
      return buildShape(doc, node, ctx, true);
    }
    if (!hasVisibleFill(node) && hasVisibleStroke(node)) {
      return buildShape(doc, node, ctx, true, false);
    }
    // 渐变容器（如搜索按钮胶囊 FRAME）：与纯色容器一样走矢量形状，子文字/图形各自重建
    if (hasVisibleFill(node) && allFillsVector(node)) {
      return buildShape(doc, node, ctx, true);
    }
    return buildSnapshot(doc, node, ctx);
  }

  if (isShapeNode(node) && !node.rotation) return buildShape(doc, node, ctx, false);
  if (node.syntheticBg) return buildShape(doc, node, ctx, false);
  if (type === 'PEN' && node.vectorSvg) {
    var vgP = buildVectorSvg(doc, node, ctx);
    if (vgP) return vgP;
  }
  if (node.imagePath) return buildSnapshot(doc, node, ctx);
  if (isShapeNode(node)) return buildShape(doc, node, ctx, false);
  return null;
}

function discoverArtboards(scriptDir) {
  var out = [];
  try {
    var designRoot = new Folder(scriptDir.fsName + '/design');
    var flat = new File(designRoot.fsName + '/design.json');
    if (flat.exists) return [flat];
    var subs = designRoot.getFiles(function (f) {
      return f instanceof Folder && new File(f.fsName + '/design.json').exists;
    });
    subs.sort(function (a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); });
    for (var i = 0; i < subs.length; i++) out.push(new File(subs[i].fsName + '/design.json'));
  } catch (e) { /* 探测失败走弹窗兜底 */ }
  return out;
}
function safeName(name) {
  return String(name || 'artboard').replace(/[\/\\:*?"<>|]/g, '_');
}

// 读取当前文档可放置画板的画布范围（pt，top > bottom）。
// 新建临时文字帧的矩阵平移值即画布一角，16383pt 见方；按默认画板落在画布内
// 这一条件确定方向，读不到时返回 null 由调用方回退居中布局。
function aiCanvasBounds(d) {
  var tmp = null;
  try {
    tmp = d.textFrames.add();
    var mx = tmp.matrix.mValueTX, my = tmp.matrix.mValueTY;
    tmp.remove();
    tmp = null;
    if (typeof mx !== 'number' || typeof my !== 'number') return null;
    var SIZE = 16383;
    var ab = d.artboards[0].artboardRect;
    var xs = [[mx, mx + SIZE], [mx - SIZE, mx]];
    var ys = [[my - SIZE, my], [my, my + SIZE]];
    var fx = null, fy = null;
    for (var i = 0; i < xs.length; i++) {
      if (xs[i][0] <= ab[0] && xs[i][1] >= ab[2]) fx = xs[i];
    }
    for (var j = 0; j < ys.length; j++) {
      if (ys[j][0] <= ab[3] && ys[j][1] >= ab[1]) fy = ys[j];
    }
    if (!fx || !fy) return null;
    return { left: fx[0], right: fx[1], bottom: fy[0], top: fy[1] };
  } catch (e) {
    if (tmp) { try { tmp.remove(); } catch (e2) { /* 忽略清理失败 */ } }
    return null;
  }
}

// 把左上角在 (0,0)、尺寸 wPx×hPx 的画板/网格平移到画布中心（px）。
// cb 为 aiCanvasBounds 结果；读不到画布时按原点居中回退。
function aiCenterShift(wPx, hPx, cb) {
  if (!cb) return { sx: -wPx / 2, sy: -hPx / 2 };
  var midX = (cb.left + cb.right) / 2, midY = (cb.top + cb.bottom) / 2;
  return { sx: midX / PX_TO_PT - wPx / 2, sy: -midY / PX_TO_PT - hPx / 2 };
}

var STAGE = '启动';
try {
  log('=== MG AI REBUILD START ===');
  var scriptDir = File($.fileName).parent;
  STAGE = '定位画板';
  var jsonFiles;
  if (typeof MG_PICK_ONE !== 'undefined' && MG_PICK_ONE) {
    var pickedOne = File.openDialog('选择要重建画板的 design.json');
    jsonFiles = pickedOne ? [pickedOne] : [];
    if (!pickedOne) log('CANCEL');
  } else {
    jsonFiles = discoverArtboards(scriptDir);
    if (!jsonFiles.length) {
      var picked = File.openDialog('选择 design.json');
      if (!picked) { log('CANCEL'); flushLog(); }
      else jsonFiles = [picked];
    }
  }

  if (jsonFiles.length) {
    STAGE = '读取全部画板';
    var boards = [];
    var OPT = { iconKeep: true, bgKeep: false, mergeOne: true, imageLink: false };
    for (var bi = 0; bi < jsonFiles.length; bi++) {
      var jf = jsonFiles[bi];
      jf.encoding = 'UTF-8';
      jf.open('r');
      var txt = jf.read();
      jf.close();
      var data;
      try { data = eval('(' + txt + ')'); }
      catch (e) { throw new Error('JSON 解析失败 ' + jf.name + ': ' + e.message); }
      var pg = data.page || { name: 'MasterGo', width: 0, height: 0, origin: { x: 0, y: 0 } };
      var ox = pg.origin && typeof pg.origin.x === 'number' ? pg.origin.x : 0;
      var oy = pg.origin && typeof pg.origin.y === 'number' ? pg.origin.y : 0;
      // 选项取首板为准：一次导出共用同一组面板开关
      if (bi === 0 && data.options) {
        OPT.iconKeep = data.options.iconKeep !== false;
        OPT.bgKeep = !!data.options.bgKeep;
        // 单板 pick-one 入口无合并语义，恒为单文件；多板按面板开关
        OPT.mergeOne = (typeof MG_PICK_ONE !== 'undefined' && MG_PICK_ONE)
          ? false : (data.options.mergeOne !== false);
        OPT.imageLink = !!data.options.imageLink;
      }
      boards.push({ data: data, page: pg, ox: ox, oy: oy, dir: jf.parent.fsName });
    }
    log('OPTIONS iconKeep=' + OPT.iconKeep + ' bgKeep=' + OPT.bgKeep + ' mergeOne=' + OPT.mergeOne + ' imageLink=' + OPT.imageLink);

    // 多板合并用归一化坐标 + 紧密排，避免原始画布跨度过大触发 AI 大画布
    //（大画布在 24.0 以下版本会缩小 10 倍、部分功能受限）。列数取画板数
    // 平方根上取整，网格近似方形；间距 40px。
    var GAP = 40;
    var COLS = Math.max(1, Math.ceil(Math.sqrt(boards.length)));
    var cellW = 0, cellH = 0;
    for (var ci = 0; ci < boards.length; ci++) {
      cellW = Math.max(cellW, boards[ci].page.width);
      cellH = Math.max(cellH, boards[ci].page.height);
    }
    var maxX = 0, maxY = 0;
    for (var gi = 0; gi < boards.length; gi++) {
      var col = gi % COLS, row = Math.floor(gi / COLS);
      // 归一化：把每板 origin 替换为网格位置（px 单位，节点坐标同基准）
      boards[gi].ox = col * (cellW + GAP);
      boards[gi].oy = row * (cellH + GAP);
      maxX = Math.max(maxX, boards[gi].ox + boards[gi].page.width);
      maxY = Math.max(maxY, boards[gi].oy + boards[gi].page.height);
    }
    // 所有画板都必须落在 Illustrator 默认画布内（约 16383pt 见方，以文档原点为中心）。
    // 画板坐标从原点向右上铺时，宽或高超过约 8191pt（约 10922px）就报 AOoC
    //（Artboard Out of Canvas，错误码 1095724867）。合并网格与拆分后的单板
    // 都要整体居中放进画布，并在越界前给出中文尺寸说明。
    var REF_H = 0;
    if (OPT.mergeOne) {
      STAGE = '检查画布';
      log('LAYOUT boards=' + boards.length + ' cols=' + COLS + ' size=' + Math.round(maxX) + 'x' + Math.round(maxY) + 'px (' + Math.round(maxX * PX_TO_PT) + 'x' + Math.round(maxY * PX_TO_PT) + 'pt)');
      if (maxX > 16000 || maxY > 16000) {
        throw new Error('合并后的总画布约 ' + Math.round(maxX) + '×' + Math.round(maxY) + ' px，超过合并建议上限 16000×16000 px（共 ' + boards.length + ' 块画板）。请关闭“多画板合并为一个文件”后重新导出，改为每块画板各自生成 .ai。');
      }
    }

    STAGE = '创建文档';
    var outDir = OUTPUT_DIR;
    if (!outDir.exists) outDir.create();
    var doc = null;
    var canvas = null;
    if (OPT.mergeOne) {
      doc = app.documents.add(DocumentColorSpace.RGB);
      canvas = aiCanvasBounds(doc);
      var wPt = maxX * PX_TO_PT, hPt = maxY * PX_TO_PT;
      if (canvas) {
        var canvasW = canvas.right - canvas.left, canvasH = canvas.top - canvas.bottom;
        log('CANVAS bounds=' + Math.round(canvas.left) + ',' + Math.round(canvas.top) + ' ' + Math.round(canvasW) + 'x' + Math.round(canvasH) + 'pt');
        if (wPt > canvasW - 20 || hPt > canvasH - 20) {
          throw new Error('合并后的总画布 ' + Math.round(wPt) + '×' + Math.round(hPt) + ' pt（' + Math.round(maxX) + '×' + Math.round(maxY) + ' px）超出 Illustrator 当前文档可容纳的画布（约 ' + Math.round(canvasW) + '×' + Math.round(canvasH) + ' pt），共 ' + boards.length + ' 块画板。请关闭“多画板合并为一个文件”后重新导出，改为每块画板各自生成 .ai；或减少一次导出的画板数量。');
        }
      }
      var mShift = aiCenterShift(maxX, maxY, canvas);
      for (var si = 0; si < boards.length; si++) {
        boards[si].ox += mShift.sx;
        boards[si].oy += mShift.sy;
      }
    }
    var firstBoard = true;
    var T_DOC = (new Date()).getTime();
    var savedFiles = [];

    for (var bj = 0; bj < boards.length; bj++) {
      var tBoard = (new Date()).getTime();
      var b = boards[bj];
      var bwPx = b.page.width, bhPx = b.page.height;
      if (!(bwPx > 0) || !(bhPx > 0)) {
        throw new Error('画板“' + b.page.name + '”的尺寸异常（' + bwPx + '×' + bhPx + ' px），design.json 可能不完整，请重新导出。');
      }
      // 合并模式用网格内已居中的坐标；拆分/单板模式每板独立文档，同样居中立进画布
      var boardREF_H, boardOX, boardOY;
      if (OPT.mergeOne) {
        boardREF_H = REF_H; boardOX = b.ox; boardOY = b.oy;
      } else {
        STAGE = '创建文档 ' + b.page.name;
        doc = app.documents.add(DocumentColorSpace.RGB);
        if (!canvas) canvas = aiCanvasBounds(doc);
        if (canvas) {
          var oneW = canvas.right - canvas.left, oneH = canvas.top - canvas.bottom;
          if (bwPx * PX_TO_PT > oneW - 20 || bhPx * PX_TO_PT > oneH - 20) {
            throw new Error('画板“' + b.page.name + '”尺寸 ' + Math.round(bwPx) + '×' + Math.round(bhPx) + ' px（' + Math.round(bwPx * PX_TO_PT) + '×' + Math.round(bhPx * PX_TO_PT) + ' pt），超出 Illustrator 单个画板可容纳的范围（约 ' + Math.round(oneW) + '×' + Math.round(oneH) + ' pt）。请缩小该画板后重新导出。');
          }
        }
        var bShift = aiCenterShift(bwPx, bhPx, canvas);
        boardREF_H = 0; boardOX = bShift.sx; boardOY = bShift.sy;
      }

      // 外链：本稿输出子目录 = outputs/<稿名>/，图片副本放其 img/。
      // 拆分模式每板一份目录；合并模式所有板共用一份目录，图片加板序号前缀防撞名。
      var stem = outStem(boards, OPT, bj);
      var outSub = OPT.imageLink ? new Folder(outDir.fsName + '/' + stem) : outDir;
      var ctx = { ox: boardOX, oy: boardOY, REF_H: boardREF_H, designRoot: b.dir };
      if (OPT.imageLink) {
        if (!outSub.exists) outSub.create();
        var linkDir = new Folder(outSub.fsName + '/img');
        if (!linkDir.exists) linkDir.create();
        ctx.linkDir = linkDir.fsName;
        // 合并多板时同一 img/ 目录，文件名需带板序号；单板无需前缀
        ctx.linkPrefix = (OPT.mergeOne && boards.length > 1) ? ('b' + (bj + 1) + '_') : '';
      }
      var nodes = b.data.nodes || [];
      ctx.byId = {};
      for (var ni = 0; ni < nodes.length; ni++) if (nodes[ni].id) ctx.byId[nodes[ni].id] = nodes[ni];

      STAGE = '预处理 ' + b.page.name;
      ctx.maps = buildMaps(nodes, ctx.byId, OPT.bgKeep, OPT.iconKeep);
      ctx.coverage = {};
      try {
        var covFile = new File(b.dir + '/padded/manifest.json');
        if (covFile.exists) {
          covFile.encoding = 'UTF-8';
          covFile.open('r');
          var covText = covFile.read();
          covFile.close();
          ctx.coverage = eval('(' + covText + ')');
        }
      } catch (eCov) { ctx.coverage = {}; }

      STAGE = '建画板 ' + (bj + 1) + '/' + boards.length + ' ' + b.page.name;
      var L = boardOX * PX_TO_PT;
      var T = (boardREF_H - boardOY) * PX_TO_PT;
      var R = (boardOX + b.page.width) * PX_TO_PT;
      var B = (boardREF_H - boardOY - b.page.height) * PX_TO_PT;
      var ab;
      try {
        if (firstBoard) { ab = doc.artboards[0]; ab.artboardRect = [L, T, R, B]; firstBoard = false; }
        else { ab = doc.artboards.add([L, T, R, B]); }
        ab.name = safeName(b.page.name);
      } catch (eAb) {
        var rawAb = String((eAb && eAb.message) || eAb);
        if (/1095724867|AOoC|CoOA/i.test(rawAb)) {
          if (OPT.mergeOne) {
            throw new Error('无法创建画板“' + b.page.name + '”：合并后的画布约 ' + Math.round(maxX * PX_TO_PT) + '×' + Math.round(maxY * PX_TO_PT) + ' pt，超出 Illustrator 单个文档可容纳的画布范围（约 16383×16383 pt）。请关闭“多画板合并为一个文件”后重新导出，改为每块画板各自生成 .ai；或减少一次导出的画板数量。Illustrator 原始错误：' + rawAb);
          }
          throw new Error('无法创建画板“' + b.page.name + '”：画板尺寸 ' + Math.round(bwPx) + '×' + Math.round(bhPx) + ' px，超出 Illustrator 单个画板可容纳的范围（单边约 16383 pt，约 21844 px）。请缩小该画板后重新导出。Illustrator 原始错误：' + rawAb);
        }
        throw new Error('无法创建画板“' + b.page.name + '”：' + rawAb);
      }

      STAGE = '重建节点 ' + b.page.name;
      var made = 0, failed = 0;
      for (var k = 0; k < nodes.length; k++) {
        try {
          if (buildNode(doc, nodes[k], k, ctx)) made++;
        } catch (eNode) {
          failed++;
          log('NODE-FAIL ' + k + ' ' + nodes[k].name + ' ' + eNode.message);
          if (STOP_ON_ERROR) throw eNode;
        }
      }
      log('BOARD ' + b.page.name + ' nodes=' + nodes.length + ' made=' + made + ' fail=' + failed + ' ms=' + ((new Date()).getTime() - tBoard));

      // 拆分模式：本板重建完成即保存独立 .ai，关文档；下一板重建新文档
      if (!OPT.mergeOne) {
        STAGE = '保存 .ai ' + b.page.name;
        var oneFile = new File(outSub.fsName + '/' + stem + '.ai');
        var oneOpts = new IllustratorSaveOptions();
        oneOpts.saveMultipleArtboards = false;
        try { doc.saveAs(oneFile, oneOpts); }
        catch (eOne) { log('SAVEOPTS-FAIL ' + eOne.message + ' fallback'); doc.saveAs(oneFile); }
        log('SAVED ' + oneFile.fsName);
        savedFiles.push(oneFile.fsName);
        try { doc.close(SaveOptions.DONOTSAVECHANGES); } catch (eClose) { /* 不阻断 */ }
      }
    }

    STAGE = '保存 .ai';
    if (OPT.mergeOne) {
      var mergedStem = outStem(boards, OPT, 0);
      var mergedDir = OPT.imageLink ? new Folder(outDir.fsName + '/' + mergedStem) : outDir;
      var outFile = new File(mergedDir.fsName + '/' + mergedStem + '.ai');
      // 合并保存只存一个文件：画板属于文档本身，普通 saveAs 即写入全部画板。
      // 不要设 saveMultipleArtboards=true，AI 会额外按画板各存一份 *_<画板名>.ai。
      var saveOpts = new IllustratorSaveOptions();
      try { doc.saveAs(outFile, saveOpts); }
      catch (eSave) { log('SAVEOPTS-FAIL ' + eSave.message + ' fallback'); doc.saveAs(outFile); }
      log('SAVED ' + outFile.fsName);
      savedFiles.push(outFile.fsName);
    }
    log('TIME total=' + ((new Date()).getTime() - T_DOC) + 'ms boards=' + boards.length + ' files=' + savedFiles.length);
    alert('重建完成（' + boards.length + ' 个画板，' + savedFiles.length + ' 个文件）\n' + savedFiles.join('\n'));
  }
} catch (err) {
  var errMsg = (err && err.message) ? err.message : String(err);
  if (!/[\u4e00-\u9fa5]/.test(errMsg)) errMsg += '（Illustrator 原始错误，完整记录见日志文件）';
  log('FATAL [' + STAGE + '] ' + errMsg);
  alert('重建失败（阶段：' + STAGE + '）\n' + errMsg + '\n\n详细日志：' + PROGRESS_PATH);
} finally {
  flushLog();
}
