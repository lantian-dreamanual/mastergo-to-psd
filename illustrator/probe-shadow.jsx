// probe-shadow.jsx — 验证 PageItem.applyEffect(LiveEffect XML) 能否给 item 加上可编辑的投影
// 跑法：Illustrator → 文件 → 脚本 → 其他脚本 → 选本文件
// 产出：/tmp/mg_shadow_probe.txt、illustrator/outputs/probe-shadow.ai、probe-shadow.png
#target illustrator

(function () {
  var LOG = [];
  function log(s) { LOG.push(s); }
  function flush() {
    var f = new File('/tmp/mg_shadow_probe.txt');
    f.encoding = 'UTF-8';
    f.open('w');
    f.write(LOG.join('\n'));
    f.close();
  }

  // 拼 Drop Shadow 的 LiveEffect XML。
  // blnd: 0=Normal 1=Multiply…; opac 0..1; horz/vert/blur 单位 pt;
  // colr: RGB 归一化三通道（LE.formatColor 的 '5 r g b' 形式）
  function dropShadowXml(blnd, opac, horz, vert, blur, r, g, b) {
    var col = '5 ' + r + ' ' + g + ' ' + b;
    return '<LiveEffect name="Adobe Drop Shadow"><Dict data="I blnd ' + blnd +
      ' R opac ' + opac + ' R horz ' + horz + ' R vert ' + vert + ' R blur ' + blur +
      ' B usePSLBlur 1 I csrc 0 R dark 100 B pair 1 "><Entry name="sclr" valueType="F"><Fill color="' + col +
      '"/></Entry></Dict></LiveEffect>';
  }

  function whiteRect(doc, top, left, w, h, rad) {
    var p = doc.pathItems.roundedRectangle(top, left, w, h, rad, rad);
    var c = new RGBColor(); c.red = 255; c.green = 255; c.blue = 255;
    p.filled = true; p.fillColor = c; p.stroked = false;
    p.name = 'rect-' + left;
    return p;
  }

  var prevLevel = app.userInteractionLevel;
  try {
    app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS;
    var doc = app.documents.add(DocumentColorSpace.RGB);
    doc.artboards[0].artboardRect = [0, 240, 460, 0];

    // MG 投影映射（容器 84 的实际参数）：radius 10px、offset(0,4)px、#4C82FD @25%
    // pt：blur 7.5、vert 3、opac 0.25、色 #4C82FD → 76/255,130/255,253/255
    var sh = { blnd: 0, opac: 0.25, horz: 0, vert: 3, blur: 7.5, r: 0.298, g: 0.51, b: 0.992 };

    var r1 = whiteRect(doc, 210, 30, 110, 80, 12);
    var xml1 = dropShadowXml(sh.blnd, sh.opac, sh.horz, sh.vert, sh.blur, sh.r, sh.g, sh.b);
    log('A typeof applyEffect=' + (typeof r1.applyEffect));
    try { r1.applyEffect(xml1); log('A applyEffect OK'); } catch (e1) { log('A applyEffect ERR ' + e1.message); }

    var r2 = whiteRect(doc, 210, 170, 110, 80, 12);
    var xml2 = dropShadowXml(1, sh.opac, sh.horz, sh.vert, sh.blur, sh.r, sh.g, sh.b);
    try { r2.applyEffect(xml2); log('B applyEffect OK (Multiply)'); } catch (e2) { log('B applyEffect ERR ' + e2.message); }

    // C：组（圆角矩形 + 文字）整体加投影，验证 group 是否支持
    var r3 = whiteRect(doc, 100, 30, 110, 80, 12);
    var tf = doc.textFrames.add();
    tf.contents = '返回';
    tf.position = [65, 70];
    try {
      var ca = new RGBColor(); ca.red = 51; ca.green = 51; ca.blue = 51;
      tf.textRange.characterAttributes.fillColor = ca;
    } catch (eT) { log('C text style note ' + eT.message); }
    var grp = doc.groupItems.add();
    r3.move(grp, ElementPlacement.PLACEATEND);
    tf.move(grp, ElementPlacement.PLACEATBEGINNING);
    grp.name = '返回按钮组';
    var r3shadow = whiteRect(doc, 100, 170, 110, 80, 12);
    // 复制一组参数但用普通灰色观察（可区分）
    try { grp.applyEffect(dropShadowXml(sh.blnd, sh.opac, sh.horz, sh.vert, sh.blur, sh.r, sh.g, sh.b)); log('C group applyEffect OK'); } catch (e3) { log('C group applyEffect ERR ' + e3.message); }

    // D：大 blur + 深色，确认视觉上真的有效果
    var r4 = whiteRect(doc, 100, 310, 110, 80, 12);
    try { r4.applyEffect(dropShadowXml(0, 0.6, 0, 6, 12, 0, 0, 0)); log('D applyEffect OK (big blur)'); } catch (e4) { log('D applyEffect ERR ' + e4.message); }

    log('items paths=' + doc.pathItems.length + ' groups=' + doc.groupItems.length + ' texts=' + doc.textFrames.length);

    var outDir = new Folder('/Users/lantian/Downloads/本地项目/MasterGo转PSD工具/illustrator/outputs');
    var outFile = new File(outDir.fsName + '/probe-shadow.ai');
    var so = new IllustratorSaveOptions();
    try { doc.saveAs(outFile, so); log('SAVED ' + outFile.fsName); } catch (eS) { log('SAVE ERR ' + eS.message); }

    try {
      var po = new ExportOptionsPNG24();
      po.artBoardClipping = true; po.transparency = false; po.antiAliasing = true;
      po.horizontalScale = 200; po.verticalScale = 200;
      var pngFile = new File(outDir.fsName + '/probe-shadow.png');
      doc.exportFile(pngFile, ExportType.PNG24, po);
      log('PNG ' + pngFile.fsName);
    } catch (eP) { log('PNG ERR ' + eP.message); }
  } catch (err) {
    log('FATAL ' + err.message);
    alert('探针失败：' + err.message);
  } finally {
    try { app.userInteractionLevel = prevLevel; } catch (eR) {}
    flush();
  }
})();
