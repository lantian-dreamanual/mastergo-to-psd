#target illustrator

// M2 验证：打开成品 .ai，读回每个对象的 blendMode / fillColor 类型，
// 确认混合模式与渐变是否真的落上。结果写 /tmp/mg_ai_verify_m2.txt。

var OUT = '/tmp/mg_ai_verify_m2.txt';
var AI = '/Users/lantian/Downloads/本地项目/MasterGo转PSD工具/illustrator/outputs/M2效果验证.ai';
var lines = [];
function L(s) { lines.push(String(s)); }
function P(label, fn) {
  try { L(label + '=' + fn()); }
  catch (e) { L(label + '=ERR ' + (e && e.message ? e.message : e)); }
}
function flush() {
  var f = new File(OUT);
  f.encoding = 'UTF-8';
  f.open('w');
  f.write(lines.join('\n') + '\n----END----\n');
  f.close();
}

var doc = app.open(new File(AI));
L('=== OPENED ' + doc.name + ' ===');
L('pathItems=' + doc.pathItems.length + ' textFrames=' + doc.textFrames.length +
  ' gradients=' + doc.gradients.length);

function dumpItem(it, tag) {
  var blend = '?', fill = '?';
  try { blend = it.blendingMode; } catch (e) { blend = 'ERR'; }
  try {
    var c = it.fillColor;
    fill = c ? c.typename : 'none';
    if (c && c.typename === 'GradientColor' && c.gradient) fill += ':' + c.gradient.name;
  } catch (e) { fill = 'ERR'; }
  var gv = '?';
  try { var v = it.gradientVector; if (v && v.length == 2) gv = '[' + v[0].join(',') + ']->[' + v[1].join(',') + ']'; }
  catch (e) { gv = 'ERR'; }
  L(tag + ' name=' + it.name + ' blend=' + blend + ' fill=' + fill + ' gradVec=' + gv);
}

for (var i = 0; i < doc.pathItems.length; i++) dumpItem(doc.pathItems[i], 'PATH' + i);
for (var j = 0; j < doc.textFrames.length; j++) dumpItem(doc.textFrames[j], 'TEXT' + j);

// 渐变 stops 细节
if (doc.gradients.length) {
  var g = doc.gradients[0];
  L('=== GRADIENT ' + g.name + ' stops=' + g.gradientStops.length + ' ===');
  for (var k = 0; k < g.gradientStops.length; k++) {
    var s = g.gradientStops[k];
    var col = s.color;
    L('stop' + k + ' ramp=' + s.rampPoint + ' op=' + s.opacity +
      ' rgb=' + (col ? col.red + ',' + col.green + ',' + col.blue : 'none'));
  }
}

flush();
try { doc.close(SaveOptions.DONOTSAVECHANGES); } catch (e) {}
