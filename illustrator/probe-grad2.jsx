// probe-grad2.jsx — 渐变方向探针 v2：验证 rotate 只旋转渐变（changeFillGradients）
// 社区定案：GradientColor.angle/matrix/length/origin 写入不生效（2008 起的 bug），
// 唯一可行路径是 item.rotate(angle, false, false, true, false, Transformation.CENTER)
// 只旋转渐变填充（第 4 参 changeFillGradients=true）。本探针验证方向、跨度与非方形行为。
var here = File($.fileName).parent;
var LOGF = '/tmp/mg_grad_probe2.txt';
var lines = [];
function log(s) {
  lines.push(s);
  var f = new File(LOGF);
  f.encoding = 'UTF-8';
  f.open('w'); f.write(lines.join('\n')); f.close();
}
function mat(k, m) {
  return k + ' m=[' + m.mValueA.toFixed(3) + ',' + m.mValueB.toFixed(3) + ',' +
    m.mValueC.toFixed(3) + ',' + m.mValueD.toFixed(3) + ',' +
    m.mValueTX.toFixed(1) + ',' + m.mValueTY.toFixed(1) + ']';
}
try {
  var doc = app.documents.add(DocumentColorSpace.RGB);
  doc.artboards[0].artboardRect = [0, 600, 800, 0];
  log('START');

  var red = new RGBColor(); red.red = 255; red.green = 0; red.blue = 0;
  var blue = new RGBColor(); blue.red = 0; blue.green = 0; blue.blue = 255;

  function mkGrad(name) {
    var g = doc.gradients.add();
    g.name = name;
    try { g.type = GradientType.LINEAR; } catch (e) { log('GTYPE-FAIL ' + e.message); }
    var st = g.gradientStops;
    st[0].rampPoint = 0; st[0].color = red;
    st[1].rampPoint = 100; st[1].color = blue;
    return g;
  }
  function mk(name, top, left, w, h, deg, scale) {
    var p = doc.pathItems.rectangle(top, left, w, h);
    p.stroked = false;
    var gc = new GradientColor();
    gc.gradient = mkGrad(name);
    p.fillColor = gc;
    try { log(mat(name + ' before', p.fillColor.matrix)); } catch (e) { log(name + ' pre-err ' + e.message); }
    if (deg) {
      try { p.rotate(deg, false, false, true, false, Transformation.CENTER); }
      catch (e) { log(name + ' rot-err ' + e.message); }
    }
    if (scale) {
      try {
        var sm = app.concatenateScaleMatrix(app.getIdentityMatrix(), scale, scale);
        p.transform(sm, false, false, true, false, Transformation.CENTER);
      } catch (e2) { log(name + ' scale-err ' + e2.message); }
    }
    try { log(mat(name + ' after', p.fillColor.matrix)); } catch (e3) { log(name + ' post-err ' + e3.message); }
  }

  // 方向：向下 / 右下 / 左下 / 向左 / 基线向右
  mk('R1-down', 500, 60, 100, 100, -90, 0);
  mk('R2-drd', 500, 200, 100, 100, -45, 0);
  mk('R3-dld', 500, 340, 100, 100, -135, 0);
  mk('R4-left', 500, 480, 100, 100, 180, 0);
  mk('R5-right0', 500, 620, 100, 100, 0, 0);
  // 非方形跨度：300x60 横向条上做垂直渐变
  mk('R6-strip-down', 360, 60, 300, 60, -90, 0);
  // 斜向 + 缩放 0.7
  mk('R7-diag-scaled', 360, 420, 120, 120, -45, 0.7);

  var out = new File(here.fsName + '/outputs/probe-grad2.ai');
  doc.saveAs(out, new IllustratorSaveOptions());
  log('SAVED ' + out.fsName);
} catch (err) {
  log('FATAL ' + err.message);
}
