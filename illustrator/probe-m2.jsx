#target illustrator

// M2 探针 v3：渐变最后一次。v2 误判——new GradientColor() 其实成功，
// 报错在 g.gradientStops.length，说明 stops 属性名不对或需先绑 gradient。
// 本轮：列 GradientColor 真实属性、试绑定 doc.gradients 后取 stops、blendMode 全表。
// 结果写 /tmp/mg_ai_probe_m2.txt（UTF-8）。每项独立容错。

var OUT = '/tmp/mg_ai_probe_m2.txt';
var lines = [];
function L(s) { lines.push(String(s)); }
function P(label, fn) {
  try { L(label + '=' + fn()); }
  catch (e) { L(label + '=ERR ' + (e && e.message ? e.message : e)); }
}
function h(b) { return b ? '[' + b.join(',') + ']' : 'null'; }
function flush() {
  var f = new File(OUT);
  f.encoding = 'UTF-8';
  f.open('w');
  f.write(lines.join('\n') + '\n----END----\n');
  f.close();
}

var doc = null;
try { doc = app.documents.add(DocumentColorSpace.RGB); } catch (e) { doc = app.documents.add(); }
var gp = doc.pathItems.rectangle(0, 0, 100, 40);
var gc = null;

L('=== ENV ===');
P('version', function () { return app.version; });

// ---------- blendMode 全表 ----------
L('=== BLEND TABLE ===');
var bp = doc.pathItems.rectangle(0, 0, 10, 10);
var modes = ['NORMAL', 'MULTIPLY', 'SCREEN', 'OVERLAY', 'DARKEN', 'LIGHTEN',
  'COLOR_BURN', 'LINEAR_BURN', 'COLOR_DODGE', 'LINEAR_DODGE', 'SOFT_LIGHT',
  'HARD_LIGHT', 'DIFFERENCE', 'EXCLUSION', 'HUE', 'SATURATION', 'COLOR',
  'LUMINOSITY', 'PASS_THROUGH'];
var bout = [];
for (var mi = 0; mi < modes.length; mi++) {
  (function (m) {
    try { bp.blendMode = m; bout.push(m + ':' + bp.blendMode); }
    catch (e) { bout.push(m + ':ERR'); }
  })(modes[mi]);
}
L('blend.all=' + bout.join(' '));
bp.remove();

// ---------- GradientColor 真实结构 ----------
L('=== GRADIENT CORE ===');
P('new GradientColor', function () {
  gc = new GradientColor();
  return 'typename=' + gc.typename;
});
P('gc props', function () {
  var out = [];
  for (var k in gc) { out.push(k + '(' + typeof gc[k] + ')'); }
  return out.join(' ');
});
P('gc own field reads', function () {
  var keys = ['gradient', 'gradientStops', 'stops', 'type', 'angle', 'rampPoint'];
  var out = [];
  for (var i = 0; i < keys.length; i++) {
    var v = gc[keys[i]];
    out.push(keys[i] + '=' + (v === undefined ? 'undef' : (v.typename || typeof v)));
  }
  return out.join(' ');
});

// ---------- 绑定 doc.gradients 后取 stops ----------
L('=== GRADIENT BIND ===');
P('doc.gradients[0] props', function () {
  var g = doc.gradients[0];
  var out = [];
  for (var k in g) { out.push(k + '(' + typeof g[k] + ')'); }
  return 'name=' + g.name + ' | ' + out.join(' ');
});
P('bind gc.gradient = doc.gradients[0]', function () {
  gc.gradient = doc.gradients[0];
  return 'ok gc.gradient=' + (gc.gradient ? gc.gradient.name : 'null');
});
P('after bind stops read', function () {
  var out = [];
  var keys = ['gradientStops', 'stops', 'gradient'];
  for (var i = 0; i < keys.length; i++) {
    var v = gc[keys[i]];
    if (v && v.length !== undefined) out.push(keys[i] + '.length=' + v.length);
    else out.push(keys[i] + '=' + (v ? v.typename || typeof v : 'undef'));
  }
  return out.join(' ');
});
P('gradient own stops', function () {
  var g = doc.gradients[0];
  var v = g.gradientStops;
  return 'gradientStops=' + (v ? 'len=' + v.length : 'undef');
});
P('assign gc to fill', function () {
  gp.fillColor = gc;
  var f = gp.fillColor;
  return 'fill.typename=' + f.typename + ' fill.gradient=' + (f.gradient ? f.gradient.name : 'undef');
});

flush();
try { doc.close(SaveOptions.DONOTSAVECHANGES); } catch (e) {}
