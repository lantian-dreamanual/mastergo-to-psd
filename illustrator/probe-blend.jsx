#target illustrator

// 混合模式决定性探针：测各种写法的赋值→当场读回→保存→重开→读回。
// 结果写 /tmp/mg_ai_probe_blend.txt（UTF-8）。每项独立容错。

var OUT = '/tmp/mg_ai_probe_blend.txt';
var TMPAI = '/tmp/mg_ai_blend_test.ai';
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

var doc = app.documents.add(DocumentColorSpace.RGB);
var c = new RGBColor(); c.red = 255; c.green = 0; c.blue = 0;

// 每种写法建一个独立矩形，命名带标签，便于重开后按名识别
var cases = [
  ['UPPER', 'MULTIPLY'],
  ['lower', 'multiply'],
  ['Title', 'Multiply'],
  ['PascalNoUS', 'COLORBURN'],
  ['bogus', 'FOOBARBAZ']
];
for (var i = 0; i < cases.length; i++) {
  (function (tag, val) {
    P('set.' + tag, function () {
      var it = doc.pathItems.rectangle(0, 0, 20, 20);
      it.name = 'BM_' + tag;
      it.fillColor = c;
      try { it.blendMode = val; } catch (e) { return 'ASSIGN-ERR ' + e.message; }
      return 'assigned readNow=' + it.blendMode;
    });
  })(cases[i][0], cases[i][1]);
}

// 当场读回全部
L('=== BEFORE SAVE ===');
for (var b = 0; b < doc.pathItems.length; b++) {
  var it = doc.pathItems[b];
  L(it.name + '.blend=' + it.blendMode);
}

// 保存并重开
P('save', function () { doc.saveAs(new File(TMPAI)); return 'OK'; });
try { doc.close(SaveOptions.DONOTSAVECHANGES); } catch (e) {}
L('=== AFTER REOPEN ===');
var doc2 = null;
P('open', function () { doc2 = app.open(new File(TMPAI)); return doc2 ? 'OK items=' + doc2.pathItems.length : 'NULL'; });
if (doc2) {
  for (var d = 0; d < doc2.pathItems.length; d++) {
    var it2 = doc2.pathItems[d];
    L(it2.name + '.blend=' + it2.blendMode);
  }
  try { doc2.close(SaveOptions.DONOTSAVECHANGES); } catch (e) {}
}

flush();
