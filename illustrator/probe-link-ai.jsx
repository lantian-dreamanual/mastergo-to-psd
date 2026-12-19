#target illustrator

// probe-link-ai.jsx v4 — 验证 Illustrator 外链图片「整目录搬走后重开不断链」
// 前置：测试目录与素材已由终端预置
//       /Users/lantian/mgprobe_ai/case/{img/asset.png}
// 本探针零目录创建、零文件复制：置入 → 保存 → 整目录改名 → 重开 → 报告
// 日志：/tmp/mg_link_probe_ai.txt；快照：case/before.png 与 case-moved/after.png

var LOG = [];
function clearLog() {
  try { var f = new File('/tmp/mg_link_probe_ai.txt'); f.encoding = 'UTF-8'; f.open('w'); f.write(''); f.close(); } catch (e) {}
}
function log(s) {
  LOG.push(String(s));
  try {
    var lf = new File('/tmp/mg_link_probe_ai.txt');
    lf.encoding = 'UTF-8'; lf.open('a'); lf.write(String(s) + '\n'); lf.close();
  } catch (e) {}
}
function flush() {
  try {
    var f = new File('/tmp/mg_link_probe_ai.txt');
    f.encoding = 'UTF-8'; f.open('w'); f.write(LOG.join('\n')); f.close();
  } catch (e) {}
}

// 读外链状态：file 路径 + 是否存在（嵌入图 file 为 null）
function linkState(pi) {
  var s = { path: '(null)', exists: false, err: '' };
  try {
    var f = pi.file;
    if (f) { s.path = f.fsName; s.exists = f.exists; }
  } catch (e) { s.err = 'file-read:' + e.message; }
  return s;
}
function dumpPlaced(doc, tag) {
  log('-- ' + tag + ' placedItems=' + doc.placedItems.length);
  for (var i = 0; i < doc.placedItems.length; i++) {
    var pi = doc.placedItems[i];
    var st = linkState(pi);
    log('  [' + i + '] name=' + pi.name + ' path=' + st.path +
        ' exists=' + st.exists + ' w=' + Math.round(pi.width) + ' h=' + Math.round(pi.height) +
        (st.err ? ' ERR=' + st.err : ''));
  }
}
function exportPng(doc, file) {
  try {
    var opt = new ExportOptionsPNG24();
    opt.artBoardClipping = true;
    opt.horizontalScale = 100;
    opt.verticalScale = 100;
    doc.exportFile(file, ExportType.PNG24, opt);
    return true;
  } catch (e) { log('PNG-ERR ' + e.message); return false; }
}

clearLog();
var prevUIL = null;
try {
  prevUIL = app.userInteractionLevel;
  app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS;

  log('=== AI EXTERNAL LINK PROBE v4 ===');
  var caseDir = new Folder('/Users/lantian/mgprobe_ai/case');
  var movedDir = new Folder('/Users/lantian/mgprobe_ai/case-moved');
  // 重复运行：上次已改名则先改回
  if (!caseDir.exists && movedDir.exists) log('RESET rename=' + movedDir.rename('case'));
  if (!caseDir.exists) throw new Error('测试目录未就绪：/Users/lantian/mgprobe_ai/case 不存在');

  var asset = new File(caseDir.fsName + '/img/asset.png');
  if (!asset.exists || asset.length < 1) throw new Error('素材未就绪：' + asset.fsName);
  log('ASSET ' + asset.fsName + ' bytes=' + asset.length);

  // 新建文档，置入外链图片（pi.file 赋值，不调用 embed）
  var doc = app.documents.add(DocumentColorSpace.RGB, 400, 400);
  var pi = doc.placedItems.add();
  pi.file = new File(asset.fsName);
  if (pi.width > 360) { pi.height = pi.height * 360 / pi.width; pi.width = 360; }
  pi.position = [(400 - pi.width) / 2, (400 + pi.height) / 2];
  pi.name = '外链素材';
  log('PLACE with file=' + asset.fsName + ' (no embed)');
  dumpPlaced(doc, 'BEFORE-SAVE');

  var aiFile = new File(caseDir.fsName + '/case.ai');
  doc.saveAs(aiFile);
  log('SAVED ' + aiFile.fsName + ' exists=' + aiFile.exists);
  exportPng(doc, new File(caseDir.fsName + '/before.png'));
  doc.close(SaveOptions.DONOTSAVECHANGES);

  // 整目录搬走：case → case-moved（.ai 与 img/ 相对结构不变）
  var renamed = caseDir.rename('case-moved');
  log('MOVE rename=' + renamed + ' to=' + movedDir.fsName);
  var movedAi = new File(movedDir.fsName + '/case.ai');
  log('MOVED-AI exists=' + movedAi.exists);

  // 从新路径重开，检查外链
  app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS;
  var doc2 = app.open(movedAi);
  dumpPlaced(doc2, 'AFTER-MOVE');
  var pi2 = doc2.placedItems.length ? doc2.placedItems[0] : null;
  if (pi2) {
    var st2 = linkState(pi2);
    if (st2.exists && /case-moved/.test(st2.path)) {
      log('RESULT LINK-OK：重开后链接指向新目录且文件存在（相对路径生效）');
    } else if (st2.exists) {
      log('RESULT LINK-PATH-OLD：链接有效但指向旧路径');
    } else {
      log('RESULT LINK-BROKEN：重开后链接失效（file.exists=false）');
    }
  } else {
    log('RESULT NO-PLACED：重开后无置入项');
  }
  exportPng(doc2, new File(movedDir.fsName + '/after.png'));
  doc2.close(SaveOptions.DONOTSAVECHANGES);

  log('DONE');
  try { alert('外链探针完成\n结果见 /tmp/mg_link_probe_ai.txt'); } catch (eA) {}
} catch (fatal) {
  log('FATAL ' + fatal.message);
  try { alert('探针失败：' + fatal.message); } catch (eA) {}
} finally {
  try { app.userInteractionLevel = prevUIL; } catch (eR) {}
  flush();
}
