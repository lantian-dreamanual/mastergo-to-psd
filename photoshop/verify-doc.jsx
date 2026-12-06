// verify-doc.jsx — 地面真值校验：导出当前文档快照 + 全图层边界 dump
// 用法：在 PS 里打开重建好的文档后，文件 > 脚本 > 浏览 运行本脚本
// 产出：/tmp/mg_doc_snapshot.png（隐藏基准图后的画布快照）
//       /tmp/mg_layers_dump.txt（全部图层名称/类型/可见性/边界）

app.bringToFront();
app.displayDialogs = DialogModes.NO;
var savedUnits = app.preferences.rulerUnits;
app.preferences.rulerUnits = Units.PIXELS;

try {
  var doc = app.activeDocument;
  var out = [];
  out.push('DOC ' + doc.width + 'x' + doc.height);

  // 1. 枚举顶层图层（doc.layers 在 PS 2026 部分版本上返回 undefined 或
  //    .length 抛错，dump 恒为 2 行、__BASELINE__ 隐藏失效即此因）
  var topLayers = null;
  var layerSrc = '';
  try {
    var raw = doc.layers;
    if (!raw || typeof raw.length !== 'number') throw new Error('doc.layers=' + raw);
    topLayers = raw;
    layerSrc = 'doc.layers len=' + raw.length;
  } catch (le) {
    topLayers = childLayers(doc);
    layerSrc = 'fallback(' + le.message + ') len=' + topLayers.length;
  }
  out.push('LAYERSRC ' + layerSrc);

  // 2. 隐藏基准图
  var baseline = findLayer(topLayers, '__BASELINE__');
  var baselineWasVisible = false;
  if (baseline) {
    baselineWasVisible = baseline.visible;
    baseline.visible = false;
  }

  // 3. 导出快照（地面真值第一优先）
  var snap = new File('/tmp/mg_doc_snapshot.png');
  var opt = new PNGSaveOptions();
  doc.saveAs(snap, opt, true, Extension.LOWERCASE);
  out.push('SNAPSHOT saved ' + snap.fsName);

  if (baseline) baseline.visible = baselineWasVisible;

  // 4. 图层 dump（防御式：单个图层或空组出错不中断整体）
  dumpSet(topLayers, 0, out);

  var dump = new File('/tmp/mg_layers_dump.txt');
  dump.encoding = 'UTF-8';
  dump.open('w');
  dump.write(out.join('\n'));
  dump.close();
  alert('校验完成：快照已保存，dump ' + out.length + ' 行');
} catch (err) {
  alert('校验失败：' + err.message);
} finally {
  app.preferences.rulerUnits = savedUnits;
  app.displayDialogs = DialogModes.ALL;
}

// 容器子图层枚举：优先 .layers 集合，异常或结构异常时回退
// layerSets + artLayers（按 itemIndex 排序还原 z 序）
function childLayers(container) {
  try {
    var ls = container.layers;
    if (ls && typeof ls.length === 'number' && ls.length > 0) return ls;
    if (ls && typeof ls.length === 'number' && ls.length === 0) return [];
  } catch (e1) { /* 落到回退 */ }
  var out = [];
  try {
    var n = container.layerSets.length;
    for (var i = 0; i < n; i++) out.push(container.layerSets[i]);
  } catch (e2) { /* 无子组 */ }
  try {
    var m = container.artLayers.length;
    for (var j = 0; j < m; j++) out.push(container.artLayers[j]);
  } catch (e3) { /* 无普通层 */ }
  out.sort(function (a, b) {
    try { return a.itemIndex - b.itemIndex; } catch (e4) { return 0; }
  });
  return out;
}

function dumpSet(set, depth, out) {
  for (var i = 0; i < set.length; i++) {
    try {
      var layer = set[i];
      var bounds = 'none';
      try {
        var b = layer.bounds;
        bounds = [Math.round(Number(b[0])), Math.round(Number(b[1])),
                  Math.round(Number(b[2])), Math.round(Number(b[3]))].join(',');
      } catch (e2) { /* 无边界（空组等） */ }
      out.push(
        depth + '|' + layer.typename + '|' + layer.name +
        '|v=' + layer.visible + '|' + bounds
      );
      if (layer.typename === 'LayerSet') {
        dumpSet(childLayers(layer), depth + 1, out);
      }
    } catch (e3) {
      out.push(depth + '|ERROR|' + e3.message);
    }
  }
}

function findLayer(set, name) {
  for (var i = 0; i < set.length; i++) {
    var layer = set[i];
    if (layer.name === name) return layer;
    if (layer.typename === 'LayerSet') {
      var found = findLayer(childLayers(layer), name);
      if (found) return found;
    }
  }
  return null;
}
