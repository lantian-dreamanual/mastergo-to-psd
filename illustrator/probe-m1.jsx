#target illustrator

// M1 探针 v4：字体改 app.textFonts，颜色改 RGB 文档 + typename 探测，补 leading。
// 运行：文件 > 脚本 > 浏览，选本文件。结果写 /tmp/mg_ai_probe.txt（UTF-8）。

var OUT = '/tmp/mg_ai_probe.txt';
var lines = [];
function L(s) { lines.push(String(s)); }
function P(label, fn) {
  try { L(label + '=' + fn()); }
  catch (e) { L(label + '=ERR ' + e.message); }
}
function h(b) { return b ? '[' + b.join(',') + ']' : 'null'; }
function flush() {
  var f = new File(OUT);
  f.encoding = 'UTF-8';
  f.open('w');
  f.write(lines.join('\n') + '\n----END----\n');
  f.close();
}

L('=== ENV ===');
P('version', function () { return app.version; });
P('JSON', function () { return typeof JSON; });

var doc = null;
P('add(RGB)', function () {
  try { doc = app.documents.add(DocumentColorSpace.RGB); return doc ? 'OK' : 'NULL'; }
  catch (e) { doc = app.documents.add(); return 'RGB-ERR:' + e.message + ' fallback OK'; }
});

if (doc) {
  P('colorSpace', function () { return doc.documentColorSpace; });

  L('=== FONT (app.textFonts) ===');
  P('textFonts.count', function () { return app.textFonts.length; });
  P('textFonts[0]', function () {
    var f = app.textFonts[0];
    return 'name=' + f.name + ' ps=' + f.postScriptName;
  });
  P('getByName(Arial)', function () {
    var f = app.textFonts.getByName('Arial');
    return 'name=' + f.name + ' ps=' + f.postScriptName;
  });
  P('getByName(PingFangSC-Regular)', function () {
    var f = app.textFonts.getByName('PingFangSC-Regular');
    return 'name=' + f.name + ' ps=' + f.postScriptName;
  });
  P('getByName(PingFang SC)', function () {
    var f = app.textFonts.getByName('PingFang SC');
    return 'name=' + f.name + ' ps=' + f.postScriptName;
  });
  P('getByName(SourceHanSansSC-Regular)', function () {
    var f = app.textFonts.getByName('SourceHanSansSC-Regular');
    return 'name=' + f.name + ' ps=' + f.postScriptName;
  });
  P('fonts match CJK first 15', function () {
    var out = [];
    for (var i = 0; i < app.textFonts.length; i++) {
      var f = app.textFonts[i];
      var nm = (f.name || '') + '|' + (f.postScriptName || '');
      if (/PingFang|SourceHan|HanSans|Hei|YaHei|Song/i.test(nm)) {
        out.push(f.name + '|' + f.postScriptName);
        if (out.length >= 15) break;
      }
    }
    return out.length ? out.join(' ; ') : 'NONE';
  });

  L('=== FONT ASSIGN ===');
  P('textFont=Arial', function () {
    var tf = doc.textFrames.add();
    tf.contents = 'Ag';
    tf.textRange.characterAttributes.size = 20;
    var f = app.textFonts.getByName('Arial');
    tf.textRange.characterAttributes.textFont = f;
    return 'set=' + tf.textRange.characterAttributes.textFont.name;
  });

  L('=== LEADING ===');
  P('charAttrs.leading', function () {
    var tf = doc.textFrames.add();
    tf.contents = 'Ag测试';
    var ca = tf.textRange.characterAttributes;
    var out = [];
    var keys = ['leading', 'autoLeading', 'size', 'tracking', 'baselineShift', 'verticalAlignment'];
    for (var i = 0; i < keys.length; i++) {
      try { out.push(keys[i] + '=' + ca[keys[i]]); }
      catch (e) { out.push(keys[i] + '=NA'); }
    }
    return out.join(' ; ');
  });

  L('=== COLOR (RGB doc) ===');
  P('RGBColor construct', function () {
    var c = new RGBColor(); c.red = 255; c.green = 128; c.blue = 0;
    return 'r=' + c.red + ' g=' + c.green + ' b=' + c.blue + ' type=' + c.typename;
  });
  P('rect.fill RGB readback', function () {
    var r = doc.pathItems.rectangle(200, 100, 40, 40);
    var c = new RGBColor(); c.red = 255; c.green = 0; c.blue = 0;
    r.fillColor = c;
    var fc = r.fillColor;
    return 'type=' + fc.typename + ' r=' + fc.red + ' g=' + fc.green + ' b=' + fc.blue;
  });
  P('rect.stroke RGB readback', function () {
    var r = doc.pathItems.rectangle(260, 100, 40, 40);
    var c = new RGBColor(); c.red = 0; c.green = 255; c.blue = 0;
    r.strokeColor = c; r.strokeWidth = 2;
    var sc = r.strokeColor;
    return 'type=' + sc.typename + ' r=' + sc.red + ' g=' + sc.green + ' b=' + sc.blue;
  });

  P('close', function () { doc.close(SaveOptions.DONOTSAVECHANGES); return 'ok'; });
}

L('DONE');
flush();
alert('M1 探针 v4 完成，结果已写入 ' + OUT);
