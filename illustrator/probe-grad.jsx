// probe-grad.jsx — 渐变方向 API 探针（M2 遗留：渐变方向未生效）
// 同一渐变（红→蓝），5 种写法各画一个 100x100 方块，读回状态并保存 ai 供解包对拍。
// A: item.gradientVector 直接赋值（现 rebuild-ai.jsx 方案）
// B: GradientColor.angle/length/origin 属性设好再赋 fillColor
// C: 取回 fillColor 改 angle 再赋回
// D: GradientColor.matrix = app.getRotationMatrix(-90)
// E: 先 gradientVector 后重赋 fillColor
var here = File($.fileName).parent;
var LOGF = '/tmp/mg_grad_probe.txt';
var lines = [];
function log(s) {
  lines.push(s);
  var f = new File(LOGF);
  f.encoding = 'UTF-8';
  f.open('w'); f.write(lines.join('\n')); f.close();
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
  function rect(x) {
    var p = doc.pathItems.rectangle(500, x, 100, 100);
    p.stroked = false;
    return p;
  }
  function state(it, tag) {
    try {
      var fc = it.fillColor;
      log(tag + ' fillType=' + fc.typename + ' angle=' + fc.angle + ' length=' + fc.length +
          ' origin=' + fc.origin + ' hiliteAngle=' + fc.hiliteAngle + ' hiliteLength=' + fc.hiliteLength);
    } catch (e) { log(tag + ' state-err ' + e.message); }
    try { log(tag + ' gradientVector=' + it.gradientVector); } catch (e) { log(tag + ' gv-err ' + e.message); }
  }

  // A: gradientVector 直接赋值（向下：(130,500) -> (130,450)）
  var pA = rect(60);
  var gcA = new GradientColor(); gcA.gradient = mkGrad('GA');
  pA.fillColor = gcA;
  try { pA.gradientVector = [[110, 500], [110, 450]]; } catch (e) { log('A set-err ' + e.message); }
  state(pA, 'A');

  // B: GradientColor.angle/length/origin 设好再赋
  var pB = rect(200);
  var gcB = new GradientColor(); gcB.gradient = mkGrad('GB');
  try { gcB.angle = -90; gcB.length = 100; gcB.origin = [250, 550]; } catch (e) { log('B set-err ' + e.message); }
  pB.fillColor = gcB;
  state(pB, 'B');

  // C: 取回 fillColor 改 angle 再赋回
  var pC = rect(340);
  var gcC = new GradientColor(); gcC.gradient = mkGrad('GC');
  pC.fillColor = gcC;
  try { var fcC = pC.fillColor; fcC.angle = -90; fcC.length = 100; pC.fillColor = fcC; } catch (e) { log('C set-err ' + e.message); }
  state(pC, 'C');

  // D: GradientColor.matrix
  var pD = rect(480);
  var gcD = new GradientColor(); gcD.gradient = mkGrad('GD');
  pD.fillColor = gcD;
  try { gcD.matrix = app.getRotationMatrix(-90); pD.fillColor = gcD; } catch (e) { log('D set-err ' + e.message); }
  state(pD, 'D');

  // E: 先 gradientVector 后重赋 fillColor
  var pE = rect(620);
  var gcE = new GradientColor(); gcE.gradient = mkGrad('GE');
  try { pE.fillColor = gcE; pE.gradientVector = [[670, 500], [670, 450]]; pE.fillColor = pE.fillColor; } catch (e) { log('E set-err ' + e.message); }
  state(pE, 'E');

  var out = new File(here.fsName + '/outputs/probe-grad.ai');
  doc.saveAs(out, new IllustratorSaveOptions());
  log('SAVED ' + out.fsName);
} catch (err) {
  log('FATAL ' + err.message);
}
