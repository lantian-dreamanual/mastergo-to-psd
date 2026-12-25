#target photoshop

// MasterGo 转 PSD：读 JSON，重建文字 / 纯色形状 / 图片图层，保存 PSD。
// 运行：文件 > 脚本 > 浏览，选择本文件。

// 基线补偿按字号线性计算，12/20/36px 三档实测拟合，适用范围 12-36px。
var BASELINE_K = 0.42;
var BASELINE_B = -1.2;
function baselineOffsetFor(fontSize) {
  return Math.round(BASELINE_K * fontSize + BASELINE_B);
}

var PLACE_BASELINE = true; // 是否置入整页基准图供目视比对
var STOP_ON_ERROR = false; // 单节点失败时 false 跳过继续（失败清单写入进度文件），true 立即中断
var NODE_RANGE_START = 0; // 只重建 [START, END] 区间的节点，全量重建保持 0 和大数即可
var NODE_RANGE_END = 999999;
var SCRIPT_DIR = File($.fileName).parent;
var OUT_ROOT = new Folder(SCRIPT_DIR.fsName + '/outputs');
var PROGRESS_PATH = OUT_ROOT.fsName + '/rebuild-ps.log';
var IMG_ROOT = null; // 解压目录下的 padded/ 绝对路径（整幅画布尺寸的定位图层），选中 design.json 后填充
var DESIGN_ROOT = null; // design.json 所在目录（img/ 原始快照用）
var IMAGE_LINK = false; // 面板“图片外链”：置入为链接智能对象，图片复制到稿件同级 img/
var ICON_KEEP = true; // 面板“图标保留可编辑”：图标组置入整体 SVG 矢量智能对象，取消时置入位图快照
var LINK_IMG_DIR = null; // 当前稿外链图片目录绝对路径（拆分/合并稿各自设置）
var LINK_PREFIX = ''; // 外链图片文件名前缀（单板模式恒为空，保留以兼容置入路径）
var CANVAS_W = 0;
var CANVAS_H = 0;
// 剪贴蒙版配对（placeSnapshot 收集，attachClipBases 在组层级重组后统一挂底）：
// { layer: 原图智能对象, idx: 图片索引, cb: clippedBounds, name: 节点名 }
var CLIP_PAIRS = [];
var clipExtra = {}; // 圆角容器推断裁剪（pad_layers 产出 clip-extras.json，run() 里加载，placeSnapshot 引用）

var progressFile = null;
function logProgress(message) {
  try {
    if (!OUT_ROOT.exists) OUT_ROOT.create();
    if (!progressFile) progressFile = new File(PROGRESS_PATH);
    progressFile.encoding = 'UTF-8';
    progressFile.open('a');
    progressFile.write(message + '\n');
    progressFile.close();
  } catch (e) {
    // 进度写入失败不阻断重建
  }
}

// 字体 PostScript 名映射。缺字体的字号／基线会变，交付时附字体清单。
var FONT_MAP = {
  "Source Han Sans|Heavy": "SourceHanSansSC-Heavy",
  "Source Han Sans|Regular": "SourceHanSansSC-Regular",
  "Source Han Sans|Bold": "SourceHanSansSC-Bold",
  "Source Han Sans|Medium": "SourceHanSansSC-Medium",
  "Source Han Sans|Light": "SourceHanSansSC-Light",
  // MasterGo 对思源黑体 CN 变体上报的族名（工单画板 Title 实测）
  "SourceHanSansCN-Revision|Medium": "SourceHanSansSC-Medium",
  // 苹方是 macOS 自带字体，PostScript 名去空格（本机 system_profiler 实测）
  "PingFang SC|Regular": "PingFangSC-Regular",
  "PingFang SC|Semibold": "PingFangSC-Semibold",
  "PingFang SC|Medium": "PingFangSC-Medium",
  "PingFang SC|Light": "PingFangSC-Light",
  "PingFang SC|Thin": "PingFangSC-Thin",
  "PingFang SC|Ultralight": "PingFangSC-Ultralight"
};

// MG→PS 混合模式映射（枚举对照 developers.mastergo.com/types/blend 于
// 2026-12 核对）：MG 共 19 个枚举，16 个有 PS 对应；PLUS_DARKER/PLUS_
// LIGHTER 在 PS 无对应模式（applyBlend 记 BLEND-UNSUPPORTED 保持正常）。
// 值用 PS DOM BlendMode 枚举成员名，运行时 BlendMode[prop] 解析——裸
// 字符串赋值（'colorDodge' 等）从未实测，枚举引用是文档保证的路径
var BLEND_PROP = {
  NORMAL: 'NORMAL',
  DARKEN: 'DARKEN',
  MULTIPLY: 'MULTIPLY',
  COLOR_BURN: 'COLORBURN',
  LIGHTEN: 'LIGHTEN',
  SCREEN: 'SCREEN',
  COLOR_DODGE: 'COLORDODGE',
  OVERLAY: 'OVERLAY',
  SOFT_LIGHT: 'SOFTLIGHT',
  HARD_LIGHT: 'HARDLIGHT',
  DIFFERENCE: 'DIFFERENCE',
  EXCLUSION: 'EXCLUSION',
  HUE: 'HUE',
  SATURATION: 'SATURATION',
  COLOR: 'COLORBLEND',
  LUMINOSITY: 'LUMINOSITY'
};

// PS 2026（27.8）实测：BlendMode 枚举成员名与 Adobe 文档不一致——Color
// 混合模式的成员是 COLORBLEND 而非 COLOR（COLOR 赋值报「无效枚举值」，
// 2026-12-06 诊断实验二次实证：COLORBLEND 成功、COLOR/COLORBLENDMODE/
// COLORBLEND2 全拒）。AM setd（Md /BlnM，含 stringID 与 charID 两种形）
// 在 27.8 全模式报「常规 Photoshop 错误」，不可用——DOM 枚举是唯一通道

// 阴影类效果（DROP_SHADOW）的混合模式映射：MG Effect.blendMode 枚举 →
// PS 图层效果混合模式的 stringID（与图层混合模式不同通道：图层效果
// 走 layerEffects setd，混合模式直接放枚举值；DOM 枚举不适用于效果）。
// PASS_THROUGH 对阴影无意义、PLUS_* 在 PS 图层效果混合模式下拉中无对应，
// 未命中时降级 multiply 并记 SHADOW-BLEND-UNSUPPORTED（与图层混合模式
// 的降级策略一致），见 applyDropShadow
var SHADOW_BLEND = {
  NORMAL: 'normal',
  DARKEN: 'darken',
  MULTIPLY: 'multiply',
  COLOR_BURN: 'colorBurn',
  LINEAR_BURN: 'linearBurn',
  LIGHTEN: 'lighten',
  SCREEN: 'screen',
  COLOR_DODGE: 'colorDodge',
  LINEAR_DODGE: 'linearDodge',
  OVERLAY: 'overlay',
  SOFT_LIGHT: 'softLight',
  HARD_LIGHT: 'hardLight',
  DIFFERENCE: 'difference',
  EXCLUSION: 'exclusion',
  HUE: 'hue',
  SATURATION: 'saturation',
  COLOR: 'color',
  LUMINOSITY: 'luminosity'
};

app.bringToFront();
app.displayDialogs = DialogModes.NO;
var savedUnits = app.preferences.rulerUnits;
app.preferences.rulerUnits = Units.PIXELS;
var STAGE = '启动';
var BOARD_LABEL = '';

try {
  // 单板模式：rebuild-ps-one.jsx 在 #include 本文件前置 MG_PICK_ONE=true，
  // 跳过自动探测直接弹文件选择框（同一套管线，2026-12-07 发布版改造）
  if (typeof MG_PICK_ONE !== 'undefined' && MG_PICK_ONE) {
    var pickedOne = File.openDialog('选择要重建画板的 design.json');
    if (pickedOne) {
      try {
        pickedOne.encoding = 'UTF-8'; pickedOne.open('r');
        var pdata = eval('(' + pickedOne.read() + ')'); pickedOne.close();
        IMAGE_LINK = !!(pdata.options && pdata.options.imageLink);
        ICON_KEEP = !(pdata.options && pdata.options.iconKeep === false);
      } catch (ePickOpt) { IMAGE_LINK = false; ICON_KEEP = true; }
      try {
        if (!OUT_ROOT.exists) OUT_ROOT.create();
        progressFile = new File(PROGRESS_PATH);
        progressFile.encoding = 'UTF-8';
        progressFile.open('w');
        progressFile.close();
      } catch (eResetOne) { /* 不阻断 */ }
      STAGE = '定位画板目录';
      var oneSummary = rebuildOne(pickedOne, false);
      alert('重建完成\n' + oneSummary);
    }
  } else {
    run();
  }
} catch (err) {
  var failMsg = '重建失败（阶段：' + STAGE + (BOARD_LABEL ? '，画板：' + BOARD_LABEL : '') + '）\n' + err.message;
  if (!/[\u4e00-\u9fa5]/.test(String(err.message))) failMsg += '（Photoshop 原始错误，完整记录见日志文件）';
  if (typeof err.line !== 'undefined') failMsg += '\n脚本行号：' + err.line;
  failMsg += '\n详细日志：' + PROGRESS_PATH;
  try { logProgress('FATAL [' + STAGE + '] ' + BOARD_LABEL + ' ' + err.message); } catch (eLog) { /* 不阻断 */ }
  alert(failMsg);
} finally {
  app.preferences.rulerUnits = savedUnits;
  app.displayDialogs = DialogModes.ALL;
}

function run() {
  // 进度文件每轮重置：只保留本轮轨迹（此前跨轮追加，需按 'node 1/N' 截取）
  try {
    if (!OUT_ROOT.exists) OUT_ROOT.create();
    progressFile = new File(PROGRESS_PATH);
    progressFile.encoding = 'UTF-8';
    progressFile.open('w');
    progressFile.close();
  } catch (eReset) { /* 不阻断 */ }

  STAGE = '定位画板目录';
  // 自动探测：脚本目录下的 design/design.json（单画板扁平结构）或
  // design/*/design.json（多画板批量结构）；都不存在才弹选择框兜底
  var jsonFiles = discoverArtboards();
  if (!jsonFiles.length) {
    var picked = File.openDialog('选择解压后的 design.json');
    if (!picked) return;
    jsonFiles = [picked];
  }
  var multi = jsonFiles.length > 1;
  var summaryLines = [];

  // 一次导出共用同一组面板开关；单板入口恒为独立文件
  var imageLink = false;
  var iconKeep = true;
  try {
    var firstJf = jsonFiles[0];
    firstJf.encoding = 'UTF-8'; firstJf.open('r');
    var firstTxt = firstJf.read(); firstJf.close();
    var firstData = eval('(' + firstTxt + ')');
    imageLink = !!(firstData.options && firstData.options.imageLink);
    iconKeep = !(firstData.options && firstData.options.iconKeep === false);
  } catch (eOpt) { imageLink = false; iconKeep = true; }
  IMAGE_LINK = imageLink;
  ICON_KEEP = iconKeep;
  logProgress('OPTIONS imageLink=' + imageLink + ' iconKeep=' + iconKeep);

  var failCount = 0;
  for (var ai = 0; ai < jsonFiles.length; ai++) {
    if (multi) logProgress('=== 画板 ' + (ai + 1) + '/' + jsonFiles.length + ' ===');
    BOARD_LABEL = '';
    try {
      summaryLines.push(rebuildOne(jsonFiles[ai], multi));
    } catch (eBoard) {
      failCount++;
      logProgress('BOARD-FAIL ' + jsonFiles[ai].fsName + ' ' + eBoard.message);
      var failName = jsonFiles[ai].parent.name;
      try { failName = decodeURIComponent(failName); } catch (eDec) { /* 保留原值 */ }
      summaryLines.push('✗ ' + failName + '：' + eBoard.message);
    }
  }
  var doneText = '重建完成（' + jsonFiles.length + ' 个画板' + (failCount ? '，' + failCount + ' 个失败' : '') + '）\n' + summaryLines.join('\n');
  if (failCount) doneText += '\n\n详细日志：' + PROGRESS_PATH;
  alert(doneText);
}

// 画板发现：扁平 design/design.json 优先；否则收集 design/*/design.json
// （按目录名排序，产出与导出包结构一致）
function discoverArtboards() {
  var out = [];
  try {
    var scriptDir = File($.fileName).parent;
    var designRoot = new Folder(scriptDir.fsName + '/design');
    var flat = new File(designRoot.fsName + '/design.json');
    if (flat.exists) return [flat];
    var subs = designRoot.getFiles(function (f) {
      return f instanceof Folder && new File(f.fsName + '/design.json').exists;
    });
    subs.sort(function (a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); });
    for (var i = 0; i < subs.length; i++) {
      out.push(new File(subs[i].fsName + '/design.json'));
    }
  } catch (eGuess) { /* 探测失败走弹窗兜底 */ }
  return out;
}

function rebuildOne(jsonFile, multi) {
  // 整幅定位图层在解压目录的 padded/ 下（由 tools/pad_layers.js 从 img/ 生成）
  IMG_ROOT = jsonFile.parent.fsName + '/padded';
  DESIGN_ROOT = jsonFile.parent.fsName;
  CLIP_PAIRS = [];

  STAGE = '读取 JSON 文件';
  jsonFile.encoding = 'UTF-8';
  jsonFile.open('r');
  var text = jsonFile.read();
  jsonFile.close();

  STAGE = '解析 JSON';
  var data;
  try {
    data = eval('(' + text + ')');
  } catch (e) {
    throw new Error('JSON 解析失败：' + e.message);
  }

  var page = data.page || { name: 'MasterGo', width: 0, height: 0 };
  BOARD_LABEL = page.name || '';
  STAGE = '检查画板尺寸';
  if (!(page.width > 0) || !(page.height > 0)) {
    throw new Error('画板尺寸异常（' + page.width + '×' + page.height + ' px），design.json 可能不完整，请重新导出。');
  }
  if (page.width > 300000 || page.height > 300000) {
    throw new Error('画板尺寸 ' + Math.round(page.width) + '×' + Math.round(page.height) + ' px 超出 Photoshop 文档上限（单边 300000 px）。请缩小画板后重新导出。');
  }
  var width = Math.max(1, Math.round(page.width));
  var height = Math.max(1, Math.round(page.height));
  CANVAS_W = width;
  CANVAS_H = height;

  // 图片外链：确定本稿输出目录 <稿名>/img/，placeFull 置入前必须就绪。
  var linkStem = '';
  var outSub = null;
  if (IMAGE_LINK) {
    if (!OUT_ROOT.exists) OUT_ROOT.create();
    linkStem = sanitizeFileName(page.name || 'MasterGo');
    outSub = new Folder(OUT_ROOT.fsName + '/' + linkStem);
    if (!outSub.exists) outSub.create();
    LINK_IMG_DIR = outSub.fsName + '/img';
    var linkDir = new Folder(LINK_IMG_DIR);
    if (!linkDir.exists) linkDir.create();
    LINK_PREFIX = '';
  } else {
    LINK_IMG_DIR = null;
    LINK_PREFIX = '';
  }

  // 覆盖率清单（pad_layers.js 生成）：{cov: 不透明占比, fill: 填充真实性
  // 得分}。JSON 填充与实际渲染存在不符（卡片真渲染、胶囊没渲染），基准图
  // 是唯一地面真值；fill 得分低的容器跳过形状重建（2026-12-05 胶囊白块实测）。
  // 清单缺失时视为全高（不启用该闸门）。
  STAGE = '读取覆盖率清单';
  var coverage = {};
  var covFile = new File(IMG_ROOT + '/manifest.json');
  if (covFile.exists) {
    covFile.encoding = 'UTF-8';
    covFile.open('r');
    var covText = covFile.read();
    covFile.close();
    try { coverage = eval('(' + covText + ')'); } catch (e) { coverage = {}; }
  }

  // 圆角容器推断裁剪（pad_layers 产出 clip-extras.json，见其头部注释）：
  // MG 对 clipsContent 字段缺失的圆角 INSTANCE/COMPONENT 同样裁剪子内容
  // （我的板 banner 实测），这类节点的 clippedBounds 不在 design.json 里，
  // 按「节点序号 → clippedBounds」合并进裁剪管线
  // 覆盖率清单（pad_layers.js 生成）与圆角容器推断裁剪（clip-extras.json）
  // 都是全局态——placeSnapshot 等顶层函数要引用，不能声明成 run() 局部变量
  //（2026-12-07 13 板实测教训：局部 clipExtra 在 placeSnapshot 里报
  // 「clipExtra 未定义」，22+14 个节点假失败）
  clipExtra = {};
  var cexFile = new File(IMG_ROOT + '/clip-extras.json');
  if (cexFile.exists) {
    cexFile.encoding = 'UTF-8';
    cexFile.open('r');
    var cexText = cexFile.read();
    cexFile.close();
    try { clipExtra = eval('(' + cexText + ')'); } catch (e) { clipExtra = {}; }
  }

  STAGE = '创建文档 ' + width + 'x' + height;
  var doc = app.documents.add(
    width,
    height,
    72,
    page.name,
    NewDocumentMode.RGB,
    DocumentFill.WHITE
  );

  var nodes = data.nodes || [];

  // 预处理：布尔组后代跳过集合。布尔组自身置入整幅快照（快照已是布尔
  // 运算的正确视觉），后代（联集/减去的子形状）若再重建会互相覆盖，
  // 齿轮类图标会丢齿形和中心孔（2026-12-04 状态栏/处理中图标实测）。
  // 判定：沿 parentId 上溯祖先链，遇到 BOOLEAN_OPERATION 即为布尔后代。
  STAGE = '预处理布尔后代';
  var byId = {};
  for (var ni = 0; ni < nodes.length; ni++) {
    if (nodes[ni].id) byId[nodes[ni].id] = nodes[ni];
  }
  var skipBool = {};
  for (var nj = 0; nj < nodes.length; nj++) {
    var anc = nodes[nj].parentId ? byId[nodes[nj].parentId] : null;
    var guard = 0;
    while (anc && guard < 200) {
      if (anc.type === 'BOOLEAN_OPERATION') {
        skipBool[nodes[nj].id] = true;
        break;
      }
      anc = anc.parentId ? byId[anc.parentId] : null;
      guard++;
    }
  }

  // 预处理：装饰背景组。容器 renderBounds 起点在画布外（x/y 为负）说明
  // 是溢出画布的装饰组（渐变光晕背景），其视觉含组级效果，子形状重建
  // 无法重现（纯色椭圆会变生硬色块），改为整组置入快照、后代跳过。
  // 画布内起点、仅底部溢出的容器（导航栏项等）不受影响。
  var skipDecor = {};
  var decorRoot = {};
  for (var nk = 0; nk < nodes.length; nk++) {
    var n0 = nodes[nk];
    if (n0.type !== 'GROUP' && n0.type !== 'FRAME' && n0.type !== 'INSTANCE') continue;
    var rb0 = n0.absoluteRenderBounds;
    if (!rb0 || (rb0.x >= 0 && rb0.y >= 0)) continue;
    decorRoot[n0.id] = true;
    var desc2 = byId[n0.id];
    var descList = [];
    for (var nm = 0; nm < nodes.length; nm++) {
      var cur2 = nodes[nm].parentId ? byId[nodes[nm].parentId] : null;
      var guard2 = 0;
      while (cur2 && guard2 < 200) {
        if (cur2.id === n0.id) { descList.push(nodes[nm]); break; }
        cur2 = cur2.parentId ? byId[cur2.parentId] : null;
        guard2++;
      }
    }
    for (var nd = 0; nd < descList.length; nd++) skipDecor[descList[nd].id] = true;
  }

  // 预处理：隐藏祖先与蒙版祖先。可见性与蒙版性都随祖先链继承，只查节点
  // 自身会漏两类：祖先隐藏但自身 visible=true 的节点（导航栏隐藏项的
  // 图标/文字被误导入 PSD，21 个）；蒙版形状（isMask 组）的后代（状态栏
  // 白色矩形被当形状画出，白块来源）。
  var skipHidden = {};
  var skipMaskDesc = {};
  for (var nq = 0; nq < nodes.length; nq++) {
    var anc3 = nodes[nq].parentId ? byId[nodes[nq].parentId] : null;
    var guard3 = 0;
    while (anc3 && guard3 < 200) {
      if (anc3.visible === false) { skipHidden[nodes[nq].id] = true; break; }
      if (anc3.isMask) { skipMaskDesc[nodes[nq].id] = true; break; }
      anc3 = anc3.parentId ? byId[anc3.parentId] : null;
      guard3++;
    }
  }

  // 预处理：快照填充容器（图片或非线性的渐变）的后代。这类容器的背景
  // 无法用形状层重建，只能置入整幅快照，快照已含全部子内容，后代重建即重复。
  // 线性渐变容器不在此列：走形状通道（渐变形状层 + 子节点各自重建）。
  var skipSubtree = {};
  for (var nr = 0; nr < nodes.length; nr++) {
    var n1 = nodes[nr];
    if (n1.type !== 'GROUP' && n1.type !== 'FRAME' && n1.type !== 'INSTANCE') continue;
    var fills1 = n1.fills || [];
    var hasVis = false;
    for (var nf = 0; nf < fills1.length; nf++) {
      if (fills1[nf].visible === false) continue;
      hasVis = true;
      break;
    }
    if (!hasVis || allFillsVector(n1)) continue;
    for (var ns = 0; ns < nodes.length; ns++) {
      var cur3 = nodes[ns].parentId ? byId[nodes[ns].parentId] : null;
      var guard4 = 0;
      while (cur3 && guard4 < 200) {
        if (cur3.id === n1.id) { skipSubtree[nodes[ns].id] = true; break; }
        cur3 = cur3.parentId ? byId[cur3.parentId] : null;
        guard4++;
      }
    }
  }

  // 预处理：合并容器。两类合并：
  // ① icon-/bg- 前缀强制合并（bgKeep 开启时 bg 豁免）；
  // ② 纯矢量容器兜底（后代无文字、无实心矩形/椭圆，与尺寸无关）。
  // 命中的容器自身置入一张快照（智能对象层），后代不拆层。外层优先。
  var iconRoot = {};
  var skipIconDesc = {};

  // 子树索引（纯矢量判定用）
  var kidsMap = {};
  for (var nv = 0; nv < nodes.length; nv++) {
    var pvid = nodes[nv].parentId;
    if (pvid && byId[pvid]) {
      if (!kidsMap[pvid]) kidsMap[pvid] = [];
      kidsMap[pvid].push(nodes[nv]);
    }
  }
  function hasTextOrSolid(id, depth) {
    var list = kidsMap[id] || [];
    for (var kx = 0; kx < list.length; kx++) {
      var cx = list[kx];
      if (cx.type === 'TEXT') return true;
      if (cx.type === 'RECTANGLE' || cx.type === 'ELLIPSE') {
        var fxs = cx.fills || [];
        for (var ky = 0; ky < fxs.length; ky++) {
          if (fxs[ky].visible !== false && fxs[ky].type === 'SOLID') return true;
        }
      }
      // 非实心填充（图片/渐变）后代阻断合并：地图 image + 定位 icon 都是
      // IMAGE 填充、不算实心形，容器 121 被纯矢量兜底误判整体烙成快照
      //（2026-12-05 维修工程师信息卡片实测），内容应各自成层
      var fxs2 = cx.fills || [];
      for (var kz = 0; kz < fxs2.length; kz++) {
        if (fxs2[kz].visible !== false && fxs2[kz].type !== 'SOLID') return true;
      }
      if (depth < 50 && hasTextOrSolid(cx.id, depth + 1)) return true;
    }
    return false;
  }

  var bgKeep = !!(data.options && data.options.bgKeep);
  for (var nt = 0; nt < nodes.length; nt++) {
    var n2 = nodes[nt];
    if (n2.type !== 'GROUP' && n2.type !== 'FRAME' && n2.type !== 'INSTANCE') continue;
    var wantMerge = mergeForced(n2.name, bgKeep) ||
      (!hasTextOrSolid(n2.id, 0) && kidsMap[n2.id] && kidsMap[n2.id].length > 0);
    if (!wantMerge) continue;
    if (skipIconDesc[n2.id]) continue; // 已被外层合并容器吞并
    if (!n2.imagePath && !(ICON_KEEP && n2.vectorSvg)) continue; // 快照与 SVG 均缺失时不能吞并后代（否则图标整体消失）
    iconRoot[n2.id] = true;
    for (var nu = 0; nu < nodes.length; nu++) {
      if (nu === nt) continue;
      var cur5 = nodes[nu].parentId ? byId[nodes[nu].parentId] : null;
      var guard6 = 0;
      while (cur5 && guard6 < 200) {
        if (cur5.id === n2.id) { skipIconDesc[nodes[nu].id] = true; break; }
        cur5 = cur5.parentId ? byId[cur5.parentId] : null;
        guard6++;
      }
    }
  }

  // 预处理：蒙版容器。MasterGo 蒙版语义：容器直接子节点里有 isMask 节点时，
  // 其余兄弟子节点被该蒙版形状裁剪。容器自身的导出快照已应用蒙版（渲染器
  // 语义），所以整图置入容器快照、后代全跳过——与布尔组同构。合并容器
  // 优先（icon-状态栏 内的蒙版组由合并快照承担，蒙版语义无机会触发）；
  // 快照缺失的容器回退到现行行为（内容兄弟逐层渲染、无裁剪）。
  var maskRoot = {};
  for (var nv = 0; nv < nodes.length; nv++) {
    var n4 = nodes[nv];
    if (n4.type !== 'GROUP' && n4.type !== 'FRAME' && n4.type !== 'INSTANCE') continue;
    if (iconRoot[n4.id] || skipIconDesc[n4.id]) continue;
    var kids4 = kidsMap[n4.id] || [];
    var hasMaskChild = false;
    for (var nw = 0; nw < kids4.length; nw++) {
      if (kids4[nw].isMask) { hasMaskChild = true; break; }
    }
    if (!hasMaskChild) continue;
    if (!n4.imagePath) continue; // 快照缺失：不启用蒙版语义，内容兄弟按现行规则渲染
    maskRoot[n4.id] = true;
    for (var nx = 0; nx < nodes.length; nx++) {
      if (nx === nv) continue;
      var cur7 = nodes[nx].parentId ? byId[nodes[nx].parentId] : null;
      var guard8 = 0;
      while (cur7 && guard8 < 200) {
        if (cur7.id === n4.id) { skipMaskDesc[nodes[nx].id] = true; break; }
        cur7 = cur7.parentId ? byId[cur7.parentId] : null;
        guard8++;
      }
    }
  }

  var failures = [];
  var madeByNode = {}; // nodeId -> 创建的图层（组层级重组的输入）
  for (var i = 0; i < nodes.length; i++) {
    STAGE = '重建节点 ' + i + ' ' + (nodes[i].type || '');
    if (i < NODE_RANGE_START || i > NODE_RANGE_END) continue;
    logProgress('node ' + (i + 1) + '/' + nodes.length + ' : ' + (nodes[i].type || '') + ' ' + (nodes[i].name || ''));
    try {
      var made = buildNode(doc, nodes[i], i, skipBool, skipDecor, decorRoot, skipHidden, skipMaskDesc, skipSubtree, iconRoot, skipIconDesc, maskRoot, coverage);
      if (made && nodes[i].id) madeByNode[nodes[i].id] = made;
      // 图层清单写入轨迹，用于离线分析图层重复与缺失
      if (made) logProgress('LAYER ' + (made.kind == LayerKind.TEXT ? 'T' : (made.typename == 'ArtLayer' && made.kind == LayerKind.SMARTOBJECT ? 'S' : 'P')) + ' ' + made.name);
    } catch (nodeErr) {
      if (STOP_ON_ERROR) throw nodeErr;
      // STAGE 带出失败时的阶段（buildNode 内部会改写），供日志定位
      logProgress('NODE-FAIL ' + i + ' ' + (nodes[i].name || '') + ' STAGE=' + STAGE + ' : ' + nodeErr.message);
      failures.push('节点 ' + i + ' ' + (nodes[i].name || '') + '：' + nodeErr.message);
    }
  }

  STAGE = '重建图层组层级';
  // 组重组失败不阻断主流程：PSD/快照照常产出（降级为平铺）
  try {
    restructureGroups(doc, nodes, byId, kidsMap, madeByNode, skipBool, skipDecor, decorRoot, skipHidden, skipMaskDesc, skipSubtree, iconRoot, skipIconDesc, maskRoot);
  } catch (eGroup) {
    logProgress('GROUP-FAIL ' + eGroup.message);
    failures.push('图层组重组：' + eGroup.message);
  }

  STAGE = '挂剪贴蒙版底图';
  // 剪贴蒙版必须在组层级重组后挂：R 底图 move 到原图正下方（同组内），
  // 若重组前挂会被 placeLayer 单趟归位拆散配对
  try {
    attachClipBases(doc);
  } catch (eClipAll) {
    logProgress('CLIP-ALL-FAIL ' + eClipAll.message);
  }

  if (PLACE_BASELINE && data.baselinePath) {
    STAGE = '置入基准图';
    logProgress('baseline placing');
    var baselineFile = imageFile('baseline.png');
    if (baselineFile) {
      var baselineLayer = placeFull(doc, baselineFile, '__BASELINE__');
      baselineLayer.opacity = 50;
      // 默认隐藏：50% 整页比对底图，可见会压住重建结果并随 PSD 保存。
      // 目视比对时在图层面板手动点亮即可
      baselineLayer.visible = false;
      // 组层级重组后 activeLayer 可能已位于某个组内，Plc 置入的新层会
      // 落在组里；基准图必须是最顶层叠加。临时锚组（layerSets.add()
      // 必落在文档最顶）作参照，PLACEBEFORE 它即精确置顶，随后删除
      var topAnchor = doc.layerSets.add();
      topAnchor.name = '__MG_TOPANCHOR__';
      try {
        baselineLayer.move(topAnchor, ElementPlacement.PLACEBEFORE);
      } catch (eBase) {
        logProgress('BASELINE-MOVE-FAIL ' + eBase.message);
      }
      try { topAnchor.remove(); } catch (eAnchor2) { /* 不阻断 */ }
    }
  }

  STAGE = '写字体清单';
  var psdDir = OUT_ROOT;
  if (!psdDir.exists) psdDir.create();
  // 清单失败不阻断：PSD/快照照常产出
  try {
    writeFontManifest(nodes, page, psdDir, width, height);
  } catch (eFont) {
    logProgress('FONT-MANIFEST-FAIL ' + eFont.message);
  }

  STAGE = '自动保存 PSD';
  // 保存到解压目录的 outputs/，文件名 = 画板名，免手动保存。
  // 直接 saveAs（PS 2026 ExtendScript 无 PSDSaveOptions 构造函数实测），
  // 扩展名 .psd 即存为 PSD 格式
  // 外链保存到 outputs/<稿名>/<稿名>.psd（图片在同级 img/）
  var psdFile = IMAGE_LINK
    ? new File(outSub.fsName + '/' + linkStem + '.psd')
    : new File(psdDir.fsName + '/' + sanitizeFileName(page.name || 'MasterGo') + '.psd');
  doc.saveAs(psdFile);
  logProgress('PSD ' + psdFile.fsName);

  STAGE = '导出校验快照';
  var suffix = multi ? '_' + sanitizeFileName(page.name || 'artboard') : '';
  var verify = '';
  try { verify = runVerify(doc, suffix); } catch (eVerify) { verify = 'VERIFY-FAIL ' + eVerify.message; }
  logProgress(verify);

  var summary = '✓ ' + (page.name || 'MasterGo') + '：' + psdFile.fsName;
  if (failures.length) {
    summary += '（' + failures.length + ' 个节点失败）\n  ' + failures.slice(0, 3).join('\n  ');
  }
  logProgress('done' + (failures.length ? ' , ' + failures.length + ' failed' : ''));
  if (failures.length) {
    logProgress('failed nodes:\n' + failures.join('\n'));
  }
  return summary;
}

// 文件名清洗：MasterGo 画板名可能含 / 等文件系统非法字符
function sanitizeFileName(name) {
  var s = String(name);
  var out = '';
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    if (ch === '/' || ch === '\\' || ch === ':' || ch === '\0') out += '-';
    else out += ch;
  }
  return out || 'MasterGo';
}

// 内置校验（原 verify-doc.jsx 逻辑）：隐藏基准图 → 存快照 → 图层 dump。
// 批量模式下快照/dump 文件名带画板名后缀（避免逐板覆盖）；均写系统临时目录
//（Folder.temp），不依赖 /tmp。诊断失败不阻断已保存的 .psd。
function runVerify(doc, suffix) {
  var out = [];
  out.push('DOC ' + doc.width + 'x' + doc.height);

  // 枚举顶层图层（doc.layers 在 PS 2026 部分版本上返回 undefined 或
  // .length 抛错，回退 layerSets + artLayers 按 itemIndex 排序）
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

  // 隐藏基准图后存快照，再还原可见性
  var tmpDir = Folder.temp;
  var baseline = findLayer(topLayers, '__BASELINE__');
  var baselineWasVisible = false;
  if (baseline) {
    baselineWasVisible = baseline.visible;
    baseline.visible = false;
  }
  var snap = new File(tmpDir.fsName + '/mg_doc_snapshot' + (suffix || '') + '.png');
  try {
    doc.saveAs(snap, new PNGSaveOptions(), true, Extension.LOWERCASE);
    out.push('SNAPSHOT saved ' + snap.fsName);
  } catch (eSnap) {
    out.push('SNAPSHOT-FAIL ' + eSnap.message);
  }
  if (baseline) baseline.visible = baselineWasVisible;

  try {
    dumpSet(topLayers, 0, out);
  } catch (eDump) {
    out.push('DUMP-FAIL ' + eDump.message);
  }

  var dump = new File(tmpDir.fsName + '/mg_layers_dump' + (suffix || '') + '.txt');
  try {
    dump.encoding = 'UTF-8';
    dump.open('w');
    dump.write(out.join('\n'));
    dump.close();
  } catch (eDumpW) { /* 诊断文件写失败不阻断 */ }
  return '快照 ' + snap.fsName + '，dump ' + out.length + ' 行';
}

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
      var bm = '?';
      try { bm = String(layer.blendMode); } catch (eBm) { /* 读不到保持 ? */ }
      out.push(
        depth + '|' + layer.typename + '|' + layer.name +
        '|v=' + layer.visible + '|bm=' + bm + '|' + bounds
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

// ===== 合并容器命名判定（与 plugin/main.js 保持一致）=====
// icon/bg 只认 icon-/icon_、bg-/bg_ 前缀（不区分大小写）。
function hasNamePrefix(name, word) {
  var s = String(name || '').toLowerCase();
  return s.indexOf(word + '-') === 0 || s.indexOf(word + '_') === 0;
}

// 强制合并：名字以 icon-/icon_ 或 bg-/bg_ 开头
// bgKeep 开启时，bg 前缀容器不再强制合并为位图。
// icon 前缀容器始终作为一个整体图层：ICON_KEEP 开启且有整体 SVG 时置入矢量智能对象，
// 否则置入位图快照（见 buildNode 的 iconRoot 分支）。
function isBgMergeName(name) {
  return hasNamePrefix(name, 'bg');
}
function mergeForced(name, bgKeep) {
  if (hasNamePrefix(name, 'icon')) return true;
  if (bgKeep && isBgMergeName(name)) return false;
  return isBgMergeName(name);
}

// ===== 图层组层级重组（平铺建层之后的后处理 pass）=====
// 建层阶段所有图层都落在文档顶层（保持既有 z 序与创建配方不动），
// 本 pass 按 parentId 建 LayerSet 并 move 归位。正确性依据：
// 1. 节点数组是自底向下（collect 深度优先，父先于子），平铺栈顶序即数组
//    倒序；对每个目标容器按数组序 move 到 PLACEATBEGINNING（容器顶），
//    组内相对 z 序与平铺时完全一致；
// 2. 整容器快照代表的容器（图标合并/蒙版/装饰/布尔/非纯色填充子树）
//    不建组——快照层名即容器名，同名再套一层组是纯噪音；
// 3. 每个有图层的节点，其直接父容器必然建组或为画板根（快照容器后代
//    全部被跳过，不存在中间悬空层级），targetContainer 沿祖先链爬升兜底。
function restructureGroups(doc, nodes, byId, kidsMap, madeByNode, skipBool, skipDecor, decorRoot, skipHidden, skipMaskDesc, skipSubtree, iconRoot, skipIconDesc, maskRoot) {
  // 后代图层数（数组倒序遍历 = 子先于父，直接累加），用于建组判定
  var madeCount = {};
  for (var i = nodes.length - 1; i >= 0; i--) {
    var n = nodes[i];
    if (!n.id) continue;
    madeCount[n.id] = madeByNode[n.id] ? 1 : 0;
    var kids = kidsMap[n.id] || [];
    for (var k = 0; k < kids.length; k++) {
      madeCount[n.id] += madeCount[kids[k].id] || 0;
    }
  }

  // 统一归位 pass：按节点序（=z 序，自底向上）一趟完成建组与图层入组。
  // 不变量：任一容器内，已处理项全部位于未处理项之下。组在自身节点的
  // 回合就地创建——parentSet.layerSets.add() 必落父容器当前最顶，而此时
  // 键更小的项已就位、键更大的项尚未处理，槽位天然正确。全程对组零
  // move（LayerSet.move 在 PS 2026 三轮实测全灭，本方案不碰它）。
  // 容器自身图层（卡片背景）先于自己的组入组 → 天然垫在组下方。
  // lastPlaced[容器节点id|'doc'] = 容器当前最顶项。图层入组：容器已有
  // 顶项 → PLACEBEFORE 其上（ArtLayer 主语 + PLACEBEFORE 为实测可用
  // 组合，基准图置顶即此配方）；容器为空 → PLACEATBEGINNING（组内尚
  // 无交错项，序必然正确）。画板根直层不走 doc 目标 move（实测非法）：
  // 最底直层保持原位，其余在文档出现顶层项后逐个 PLACEBEFORE 链入。
  var setByNode = {};
  var lastPlaced = {};

  // 图层入组单步（闭包 lastPlaced）
  function placeLayer(ly, targetSet, containerKey, label) {
    try {
      if (lastPlaced[containerKey]) {
        ly.move(lastPlaced[containerKey], ElementPlacement.PLACEBEFORE);
      } else {
        ly.move(targetSet, ElementPlacement.PLACEATBEGINNING);
      }
      lastPlaced[containerKey] = ly;
    } catch (eMove) {
      logProgress('MOVE-FAIL ' + label + ' : ' + eMove.message);
    }
  }

  for (var j = 0; j < nodes.length; j++) {
    var nd = nodes[j];
    if (!nd.id) continue;

    // 1) 容器自身图层先进目标容器（落在自己组的下方）
    var ly = madeByNode[nd.id];
    if (ly) {
      var anc = targetContainer(byId, setByNode, nd);
      if (anc) {
        placeLayer(ly, setByNode[anc.id], anc.id, nd.name);
      } else if (lastPlaced['doc']) {
        // 画板根直层：文档已有顶层项（组或先前链入层）→ 链到其上
        try {
          ly.move(lastPlaced['doc'], ElementPlacement.PLACEBEFORE);
          lastPlaced['doc'] = ly;
        } catch (eDoc) {
          logProgress('MOVE-FAIL ' + nd.name + ' : ' + eDoc.message);
        }
      }
      // 其余情况：最底直层保持原位（创建序即正确序）
    }

    // 2) 建组（就地嵌套，判定规则与前版一致）
    var t = nd.type;
    if ((t === 'GROUP' || t === 'FRAME' || t === 'INSTANCE') &&
        nd.visible !== false &&
        !(skipHidden && skipHidden[nd.id]) &&
        !iconRoot[nd.id] && !maskRoot[nd.id] && !decorRoot[nd.id] &&
        !(hasVisibleFill(nd) && !allFillsVector(nd)) && // 快照填充容器不建组
        (madeCount[nd.id] || 0) > (madeByNode[nd.id] ? 1 : 0)) {
      var parentSet = null;
      var ancNode = targetContainer(byId, setByNode, nd);
      if (ancNode) parentSet = setByNode[ancNode.id];
      var set;
      try {
        set = parentSet ? parentSet.layerSets.add() : doc.layerSets.add();
      } catch (eSet) {
        // 嵌套创建失败降级为文档顶层（层级降一级但结构可用）
        logProgress('SET-CREATE-FAIL ' + nd.name + ' : ' + eSet.message);
        try { set = doc.layerSets.add(); } catch (eSet2) { continue; }
      }
      set.name = nd.name || ('组 ' + j);
      applyBlend(doc, set, nd.blendMode);
      setByNode[nd.id] = set;
      lastPlaced[parentSet ? ancNode.id : 'doc'] = set;
    }
  }
}

function setCount(map) {
  var c = 0;
  for (var k in map) {
    if (map.hasOwnProperty(k)) c++;
  }
  return c;
}

// 节点的归属容器：沿祖先链找最近的建组容器节点；到根都没有则返回 null
//（归文档顶层，经锚组归位）
function targetContainer(byId, setByNode, node) {
  var cur = node.parentId ? byId[node.parentId] : null;
  var guard = 0;
  while (cur && guard < 200) {
    if (setByNode[cur.id]) return cur;
    cur = cur.parentId ? byId[cur.parentId] : null;
    guard++;
  }
  return null;
}

function buildNode(doc, node, idx, skipBool, skipDecor, decorRoot, skipHidden, skipMaskDesc, skipSubtree, iconRoot, skipIconDesc, maskRoot, coverage) {
  if (node.visible === false) return null;
  // MG 节点级不透明度 0 = 渲染为空（含整个子树），与隐藏同等跳过。
  // 2026-12-07 线上营业厅 icon-返回（INSTANCE opacity=0）实测：不跳过时
  // exportAsync 的全透明快照置入 PS 报「最初的定界矩形是空的」
  if (node.opacity === 0) return null;
  // 祖先隐藏：可见性随祖先链继承，隐藏子树的节点不进 PSD
  if (skipHidden && node.id && skipHidden[node.id]) return null;
  // 蒙版祖先：蒙版形状（isMask 组）的后代不渲染（白色矩形即白块来源）
  if (node.isMask) return null;
  if (skipMaskDesc && node.id && skipMaskDesc[node.id]) return null;
  // 布尔组后代：视觉由布尔组自身快照承担，不再单独重建
  if (skipBool && node.id && skipBool[node.id]) return null;
  // 装饰背景组后代：视觉由装饰组整幅快照承担
  if (skipDecor && node.id && skipDecor[node.id] && !(decorRoot && decorRoot[node.id])) return null;
  // 非纯色填充容器的后代：容器整幅快照已含全部子内容
  if (skipSubtree && node.id && skipSubtree[node.id]) return null;
  // 命名约定图标容器的后代：视觉由图标容器自身快照承担（图标不拆层）
  if (skipIconDesc && node.id && skipIconDesc[node.id]) return null;

  var box = node.absoluteBoundingBox;
  var zeroBox = !box || box.width <= 0 || box.height <= 0;
  // 零尺寸 bbox（45° 直线等）不直接丢弃：有快照时走 placeSnapshot（按
  // renderBounds/整幅 pad 定位），没有快照才跳过（2026-12-05 直线 1 实测）
  if (zeroBox && !node.imagePath) return null;

  var layer;
  var shapeFillOpacity = null; // 形状分支取首个可见 SOLID 填充的不透明度，终值与节点透明度相乘

  if (node.type === 'BOOLEAN_OPERATION') {
    // 布尔组置入快照，保住布尔运算（联集/减去）的视觉
    layer = placeSnapshot(doc, node, idx, node.name);
    if (!layer) return null;
  } else if (node.type === 'TEXT' && node.text) {
    layer = buildText(doc, node, box);
  } else if (decorRoot && node.id && decorRoot[node.id]) {
    // 装饰背景组：置入快照垫底（含渐变光晕等组级视觉）
    layer = placeSnapshot(doc, node, idx, node.name);
    if (!layer) return null;
  } else if (iconRoot && node.id && iconRoot[node.id]) {
    // 合并容器：iconKeep 开启且有整体 SVG 时置入矢量智能对象，否则置入位图快照；
    // 后代已在 skipIconDesc 跳过。快照即地面真值，不走填充闸门
    if (ICON_KEEP && node.vectorSvg) layer = placeSvgSmart(doc, node, node.name);
    if (!layer) layer = placeSnapshot(doc, node, idx, node.name);
    if (!layer) return null;
  } else if (maskRoot && node.id && maskRoot[node.id]) {
    // 蒙版容器：直接子节点含 isMask → 容器快照已由 MasterGo 渲染器
    // 应用蒙版裁剪，整图置入；后代（蒙版形状 + 被裁内容）已在
    // skipMaskDesc 跳过。快照缺失的容器不进 maskRoot（预处理保证）
    layer = placeSnapshot(doc, node, idx, node.name);
    if (!layer) return null;
  } else if (node.type === 'GROUP' || node.type === 'FRAME' || node.type === 'INSTANCE') {
    // 容器：无可见填充且无可见描边 → 子节点承担渲染，跳过快照；填充全为
    // SOLID → 圆角矩形形状层（可编辑），子节点各自渲染，不再置入整幅快照
    // （快照会连文字/图标一起烙进去，与子层重复，"已完成"文字双份实测）；
    // 线性渐变填充 → 同样走形状通道（渐变形状层 + 子节点各自重建）；
    // 图片/非线性渐变填充 → 快照垫底，后代已在 skipSubtree 里跳过。
    // 无填充但有描边 → 仅描边形状层（容器108 胶囊：fill 隐藏、渐变描边可见，
    // 2026-12-07 搜索2 实测）
    if (!hasVisibleFill(node) && !hasVisibleStroke(node)) return null;
    if (allFillsSolid(node)) {
      // 填充真实性闸门：JSON 填充与 MasterGo 实际渲染存在不符（卡片白填充
      // 真实渲染、胶囊白填充实际没渲染，二者 JSON 都是白色 opacity 1）。
      // 双信号联合判定：fill=基准差贡献（白卡片落在白底上贡献恒 0，会
      // 误杀，实测容器 27），cov=pad PNG 不透明覆盖率（假填充导出全透明
      // 必为 0）。二者皆低才判定假填充跳过；仅 fill 低而 cov 高说明填充
      // 真实存在，照常建形状
      var cov = coverage && coverage[String(idx)];
      var fillScore = cov && typeof cov === 'object' ? cov.fill : null;
      var covScore = cov && typeof cov === 'object' ? cov.cov : null;
      if (typeof fillScore === 'number' && fillScore < 0.5 &&
          (typeof covScore !== 'number' || covScore < 0.5)) {
        logProgress('FILL-SKIP ' + idx + ' ' + node.name + ' fill=' + fillScore + ' cov=' + covScore);
        return null;
      }
      layer = buildSolidShape(doc, node, box, idx, cornerRadiusOf(node), true);
      shapeFillOpacity = firstFillOpacity(node);
    } else if (!hasVisibleFill(node) && hasVisibleStroke(node)) {
      // 仅描边容器（fill 隐藏）：走同一条形状通道，fillEnabled=false
      layer = buildSolidShape(doc, node, box, idx, cornerRadiusOf(node), true);
    } else if (hasVisibleFill(node) && allFillsVector(node)) {
      // 线性渐变容器（如搜索按钮胶囊 FRAME）：与纯色容器一样走形状通道，
      // 渐变填充由 mgGradCore 重建，子节点各自渲染（文字可编辑）
      layer = buildSolidShape(doc, node, box, idx, cornerRadiusOf(node), true);
      shapeFillOpacity = firstFillOpacity(node);
    } else {
      // 图片/非线性渐变填充：快照垫底（后代已在 skipSubtree 里跳过）
      layer = placeSnapshot(doc, node, idx, node.name);
      if (!layer) return null;
    }
  } else if (isSolidShape(node) && !node.rotation) {
    layer = buildSolidShape(doc, node, box, idx, cornerRadiusOf(node), false);
    shapeFillOpacity = firstFillOpacity(node);
  } else if (node.syntheticBg) {
    // 合成画板背景：导出器把画板根自身填充（SOLID/渐变）合成为垫底
    // RECTANGLE（组件/编组作导出根时根填充此前不落 JSON，整块丢底色）。
    // 走形状通道保可编辑性，圆角随画板根
    layer = buildSolidShape(doc, node, box, idx, cornerRadiusOf(node), false);
    shapeFillOpacity = firstFillOpacity(node);
  } else if (node.imagePath) {
    // 旋转的纯色形状也走这里：MasterGo 按 renderBounds 导出快照、已含旋转
    // 外观（45° 矩形实测 PNG 205×205 vs bbox 166×123），原生形状只能按轴
    // 对齐 bbox 建、无法从现有数据还原旋转角度
    layer = placeSnapshot(doc, node, idx, node.name);
    if (!layer) return null;
  } else if (isSolidShape(node)) {
    // 旋转纯色形状但快照缺失：降级为轴对齐形状（丢失旋转，已知边界）
    layer = buildSolidShape(doc, node, box, idx, cornerRadiusOf(node), false);
    shapeFillOpacity = firstFillOpacity(node);
  } else {
    return null;
  }

  applyBlend(doc, layer, node.blendMode);
  layer.opacity = Math.round((node.opacity == null ? 1 : node.opacity) *
    (shapeFillOpacity == null ? 1 : shapeFillOpacity) * 100);

  return layer;
}

function firstFillOpacity(node) {
  var fills = node.fills || [];
  for (var i = 0; i < fills.length; i++) {
    var f = fills[i];
    if (f.visible !== false && f.type === 'SOLID') {
      // MG 颜色透明度在 color.a，与 paint.opacity 是两层独立因子
      return (typeof f.opacity === 'number' ? f.opacity : 1) *
        (f.color && typeof f.color.a === 'number' ? f.color.a : 1);
    }
  }
  return 1;
}

function allFillsSolid(node) {
  var fills = node.fills || [];
  var any = false;
  for (var i = 0; i < fills.length; i++) {
    if (fills[i].visible === false) continue;
    any = true;
    if (fills[i].type !== 'SOLID') return false;
  }
  return any;
}

// 可见填充全为形状通道可还原的类型（SOLID 或线性渐变）：
// 渐变容器与纯色容器同样走形状层 + 子层各自重建，不再整组置入快照。
function allFillsVector(node) {
  var fills = node.fills || [];
  var any = false;
  for (var i = 0; i < fills.length; i++) {
    if (fills[i].visible === false) continue;
    any = true;
    if (fills[i].type !== 'SOLID' && fills[i].type !== 'GRADIENT_LINEAR') return false;
  }
  return any;
}

// 首个可用填充 paint（SOLID 带 color 或 GRADIENT 带 stops），按 MG 数组序
function firstVisiblePaint(fills) {
  for (var i = 0; i < fills.length; i++) {
    var f = fills[i];
    if (f.visible !== false &&
        ((f.type === 'SOLID' && f.color) ||
         ((f.type || '').indexOf('GRADIENT') === 0 && f.gradientStops && f.gradientStops.length))) {
      return f;
    }
  }
  return null;
}

function firstGradientFill(fills) {
  if (!fills) return null;
  for (var i = 0; i < fills.length; i++) {
    var f = fills[i];
    if (f.visible !== false && (f.type || '').indexOf('GRADIENT') === 0 &&
        f.gradientStops && f.gradientStops.length) {
      return f;
    }
  }
  return null;
}

function cornerRadiusOf(node) {
  return typeof node.cornerRadius === 'number' ? node.cornerRadius : 0;
}

function hasVisibleFill(node) {
  var fills = node.fills || [];
  for (var i = 0; i < fills.length; i++) {
    if (fills[i].visible !== false) return true;
  }
  return false;
}

function buildText(doc, node, box) {
  var seg = node.text.segments && node.text.segments[0];
  var chars = node.text.characters || '';
  var size = (seg && seg.fontSize) || 12;
  var leading = (seg && seg.lineHeightByPx) || size * 1.5;
  var fontName = (seg && seg.fontName) || null;
  // 文字渐变填充（2026-12-07 补：问问小知等 5 处文字渐变此前 fallback
  // 成 firstSolid 取色或黑色）：挂渐变叠加渲染真渐变，ti.color 用首个
  // 色标保底（样式面板可见近似色）
  var gradPaint = firstGradientFill(seg && seg.fills) || firstGradientFill(node.fills) || null;
  var color = (gradPaint && gradPaint.gradientStops && gradPaint.gradientStops[0] && gradPaint.gradientStops[0].color) ||
              (seg && seg.fills && firstSolid(seg.fills)) ||
              firstSolid(node.fills) ||
              { r: 0, g: 0, b: 0, a: 1 };

  var layer = doc.artLayers.add();
  layer.name = node.name;
  // 先设 kind=TEXT 再写 contents：探针 T1/P1 实测在干净文档成功；只写
  // contents 不设 kind 会报「该图层不是文本图层」（探针 T2）。
  layer.kind = LayerKind.TEXT;
  var ti = layer.textItem;
  ti.contents = toPsNewlines(chars);

  ti.kind = TextType.PARAGRAPHTEXT;
  ti.width = Math.max(1, Math.round(box.width));
  ti.height = Math.max(1, Math.round(box.height));
  ti.position = [
    Math.round(box.x),
    Math.round(box.y + baselineOffsetFor(size))
  ];

  try {
    ti.font = psFontName(fontName);
  } catch (e) {
    // 字体缺失时保留 PS 默认字体，交付清单里标注替换风险
  }
  ti.size = size;
  ti.useAutoLeading = false;
  ti.leading = leading;
  ti.color = solidColor(color);
  ti.justification = textJustification(node.text.textAlignHorizontal);

  if (chars && !ti.contents) {
    throw new Error('文字写入失败：内容为空');
  }

  // 墨迹自校正：文字图层的 bounds 是字形墨迹边界，与 MasterGo 的
  // absoluteRenderBounds 同语义。实测平移对齐后，位置不再依赖
  // baselineOffsetFor 公式与具体字体的度量（公式只作初始落点）。
  var target = node.absoluteRenderBounds;
  if (target && target.height > 0 && target.width > 0) {
    var ink = descBounds();
    if (ink && !isNaN(ink.l)) {
      var dx = target.x - ink.l;
      var dy = target.y - ink.t;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        layer.translate(dx, dy);
        // 复测一次，仍不齐说明墨迹读数或平移有异常，记入轨迹
        var ink2 = descBounds();
        if (ink2) {
          var err = Math.max(Math.abs(ink2.l - target.x), Math.abs(ink2.t - target.y));
          logProgress('TEXT ' + node.name + ' ink-corrected d=' + dx.toFixed(1) + ',' + dy.toFixed(1) + ' e=' + err.toFixed(1));
        }
      }
    }
  }

  // 渐变叠加在墨迹校正后挂载（参照图层最终 bbox≈节点 bbox）
  if (gradPaint) {
    try {
      applyGradientOverlay(layer, gradPaint, node.absoluteBoundingBox);
    } catch (eGrad) {
      logProgress('TEXT-GRAD-FAIL ' + node.name + ' : ' + eGrad.message);
    }
  }

  return layer;
}

function toPsNewlines(text) {
  var out = String(text == null ? '' : text);
  out = out.split('\r\n').join('\r');
  out = out.split('\n').join('\r');
  return out;
}

function buildSolidShape(doc, node, box, idx, radius, forceRect) {
  // 填充取首个可见 paint（SOLID 或 GRADIENT；均无=仅描边形状）
  var fillPaint = firstVisiblePaint(node.fills || []);
  var gradFill = fillPaint && fillPaint.type !== 'SOLID'
    ? mgGradCore(fillPaint, node.absoluteBoundingBox) : null;
  var color = (fillPaint && fillPaint.type === 'SOLID' && fillPaint.color) || { r: 0, g: 0, b: 0, a: 1 };
  // 键名与结构照抄探针实验 6 验证成功的全 stringID 组合（probe-shape.jsx mkStringID）：
  // charID 版（'Mk  '+'null'/'Usng'/'Shp '/'Top '…）在 PS 2026 上报非法参数，
  // 且与文档状态无关（新文档同样失败）；全 stringID 版（'make'+'target'/'using'/
  // 'shape'/'rectangle'/'pixelsUnit'）在污染文档上实测成功（2026-12-04 23:41 探针）。
  var shapeClass = stringIDToTypeID(forceRect || node.type !== 'ELLIPSE' ? 'rectangle' : 'ellipse');
  var stroke = visibleStroke(node);
  // 描边对齐用几何补偿实现：PS 对 strokeStyleAlignment 键接受但按 CENTER
  // 渲染（圆形 16 实测，make 成功且无降级标记）。等价几何：INSIDE = 路径
  // 内缩 w/2 后居中描边（描边外沿恰回到 bbox），OUTSIDE = 外扩 w/2，
  // CENTER = 原路径；圆角按描边中线修正 R−w/2
  var pathBox = { x: box.x, y: box.y, width: box.width, height: box.height };
  var pathRadius = radius;
  if (stroke) {
    var align = node.strokeAlign || 'INSIDE';
    var w2 = stroke.weight / 2;
    var off = align === 'INSIDE' ? w2 : (align === 'OUTSIDE' ? -w2 : 0);
    if (off !== 0) {
      pathBox = { x: box.x + off, y: box.y + off, width: box.width - off * 2, height: box.height - off * 2 };
      pathRadius = Math.max(0, radius - off);
      if (pathBox.width < 1 || pathBox.height < 1) {
        // 描边宽超过几何框：路径钳制到 1px，居中描边仍覆盖整个 bbox
        pathBox.x = box.x + box.width / 2 - 0.5;
        pathBox.y = box.y + box.height / 2 - 0.5;
        pathBox.width = 1;
        pathBox.height = 1;
      }
    }
  }
  // 描述符工厂：二次尝试必须重建（ActionDescriptor 无法移除已放入的键）
  function buildDesc(includeStroke) {
    var d = new ActionDescriptor();
    var r = new ActionReference();
    r.putClass(stringIDToTypeID('contentLayer'));
    d.putReference(stringIDToTypeID('target'), r);

    var c = new ActionDescriptor();
    var ft = new ActionDescriptor();
    if (fillPaint && fillPaint.type === 'SOLID') {
      var rgb2 = new ActionDescriptor();
      rgb2.putDouble(stringIDToTypeID('red'), color.r * 255);
      rgb2.putDouble(stringIDToTypeID('green'), color.g * 255);
      rgb2.putDouble(stringIDToTypeID('blue'), color.b * 255);
      ft.putObject(stringIDToTypeID('color'), stringIDToTypeID('RGBColor'), rgb2);
      c.putObject(stringIDToTypeID('type'), stringIDToTypeID('solidColorLayer'), ft);
    } else if (gradFill) {
      // 渐变填充形状（2026-12-07 补：此前渐变形状全靠快照兜底）
      c.putObject(stringIDToTypeID('type'), stringIDToTypeID('gradientLayer'), gradFill);
    } else {
      // 仅描边形状（容器108 胶囊等）：make 配方里「无 type 键 + fillEnabled=
      // false」在 27.8 报「程序错误」（2026-12-07 六节点 SHAPE-FAIL 实测）——
      // make 必须带 solidColorLayer（原验证配方），假填充颜色用描边色，
      // make 成功后 DOM fillOpacity=0 达到仅描边效果（见本函数尾部）
      var stub = new ActionDescriptor();
      var sc = (stroke && stroke.paint && stroke.paint.type === 'SOLID') ? stroke.paint.color : { r: 0, g: 0, b: 0, a: 1 };
      stub.putDouble(stringIDToTypeID('red'), sc.r * 255);
      stub.putDouble(stringIDToTypeID('green'), sc.g * 255);
      stub.putDouble(stringIDToTypeID('blue'), sc.b * 255);
      ft.putObject(stringIDToTypeID('color'), stringIDToTypeID('RGBColor'), stub);
      c.putObject(stringIDToTypeID('type'), stringIDToTypeID('solidColorLayer'), ft);
    }

    var sh = new ActionDescriptor();
    sh.putInteger(stringIDToTypeID('unitValueQuadVersion'), 1);
    sh.putUnitDouble(stringIDToTypeID('top'), stringIDToTypeID('pixelsUnit'), pathBox.y);
    sh.putUnitDouble(stringIDToTypeID('left'), stringIDToTypeID('pixelsUnit'), pathBox.x);
    sh.putUnitDouble(stringIDToTypeID('bottom'), stringIDToTypeID('pixelsUnit'), pathBox.y + pathBox.height);
    sh.putUnitDouble(stringIDToTypeID('right'), stringIDToTypeID('pixelsUnit'), pathBox.x + pathBox.width);
    // 圆角：radius>0 时才加四键（探针实验 6 验证的是无圆角键组合，
    // radius=0 时保持原样配方不动；圆角键组合若失败会走降级置入）
    if (pathRadius > 0) {
      sh.putUnitDouble(stringIDToTypeID('topLeft'), stringIDToTypeID('pixelsUnit'), pathRadius);
      sh.putUnitDouble(stringIDToTypeID('topRight'), stringIDToTypeID('pixelsUnit'), pathRadius);
      sh.putUnitDouble(stringIDToTypeID('bottomLeft'), stringIDToTypeID('pixelsUnit'), pathRadius);
      sh.putUnitDouble(stringIDToTypeID('bottomRight'), stringIDToTypeID('pixelsUnit'), pathRadius);
    }
    if (includeStroke) {
      // 描边最小键集（对齐由路径几何承担，见 buildSolidShape 顶部说明）
      var strokeDesc = new ActionDescriptor();
      strokeDesc.putBoolean(stringIDToTypeID('strokeEnabled'), true);
      strokeDesc.putBoolean(stringIDToTypeID('fillEnabled'), true);
      strokeDesc.putUnitDouble(stringIDToTypeID('strokeStyleLineWidth'), stringIDToTypeID('pixelsUnit'), stroke.weight);
      if (stroke.paint.type === 'SOLID') {
        var strokeClr = new ActionDescriptor();
        strokeClr.putDouble(stringIDToTypeID('red'), stroke.paint.color.r * 255);
        strokeClr.putDouble(stringIDToTypeID('green'), stroke.paint.color.g * 255);
        strokeClr.putDouble(stringIDToTypeID('blue'), stroke.paint.color.b * 255);
        var strokeFill = new ActionDescriptor();
        strokeFill.putObject(stringIDToTypeID('color'), stringIDToTypeID('RGBColor'), strokeClr);
        strokeDesc.putObject(stringIDToTypeID('strokeStyleContent'), stringIDToTypeID('solidColorLayer'), strokeFill);
      } else {
        // 渐变描边（2026-12-07 问小知胶囊实测需求）
        var gradStroke = mgGradCore(stroke.paint, node.absoluteBoundingBox);
        strokeDesc.putObject(stringIDToTypeID('strokeStyleContent'), stringIDToTypeID('gradientLayer'), gradStroke);
      }
      strokeDesc.putInteger(stringIDToTypeID('strokeStyleVersion'), 2);
      c.putObject(stringIDToTypeID('strokeStyle'), stringIDToTypeID('strokeStyle'), strokeDesc);
    }
    c.putObject(stringIDToTypeID('shape'), shapeClass, sh);
    d.putObject(stringIDToTypeID('using'), stringIDToTypeID('contentLayer'), c);
    return d;
  }
  try {
    executeAction(stringIDToTypeID('make'), buildDesc(!!stroke), DialogModes.NO);
  } catch (err) {
    if (stroke) {
      // 二次尝试：去掉 strokeStyle 再 make 一次（描边键集不受信时的保险）
      try {
        executeAction(stringIDToTypeID('make'), buildDesc(false), DialogModes.NO);
        logProgress('SHAPE-NOSTROKE ' + idx + ' ' + node.name);
        return afterShapeMade(doc, node, false);
      } catch (err2) {
        err = err2;
      }
    }
    // 形状图层失败时降级为该节点的整幅 pad 图（padded/L{idx}.png），图层名带出原因供实测定位
    logProgress('SHAPE-FAIL ' + idx + ' ' + node.type + ' [' + box.x + ',' + box.y + ' ' + box.width + 'x' + box.height + '] ' + err.message + ' | activeKind=' + (function () { try { return doc.activeLayer.kind; } catch (e2) { return 'n/a'; } })());
    var pngFile = idx == null ? null : imageFile('L' + idx + '.png');
    if (pngFile) {
      try {
        var fallbackLayer = placeFull(doc, pngFile, node.name);
        fallbackLayer.name = node.name + ' [形状降级:' + String(err.message).slice(0, 60) + ']';
        return fallbackLayer;
      } catch (err3) {
        logProgress('FALLBACK-FAIL ' + idx + ' ' + err3.message);
        throw err3;
      }
    }
    logProgress('FALLBACK-SKIP ' + idx + ' no png');
    throw err;
  }

  var made = afterShapeMade(doc, node, stroke);
  if (!fillPaint) {
    // 仅描边形状：假填充归零（DOM fillOpacity 活跃通道，2026-12-07）
    try { made.fillOpacity = 0; } catch (eFo) { logProgress('FILL-OP-FAIL ' + idx + ' ' + eFo.message); }
  }
  return made;
}

// 形状 make 成功后的收尾：命名 + 投影图层效果（描边键集失败时已去描边，
// 边框缺失属可接受降级，图层名可追溯）
function afterShapeMade(doc, node, stroke) {
  var layer = doc.activeLayer;
  layer.name = node.name;
  var fx = visibleDropShadow(node);
  if (fx) {
    try {
      applyDropShadow(fx);
    } catch (fxErr) {
      logProgress('FX-FAIL ' + node.name + ' ' + fxErr.message);
    }
  }
  return layer;
}

function visibleSolidStroke(node) {
  var sp = visibleStroke(node);
  return sp && sp.paint && sp.paint.type === 'SOLID'
    ? { weight: sp.weight, color: sp.paint.color }
    : null;
}

// 首个可见描边（SOLID 或 GRADIENT）：MG 一个节点可挂多支描边，取数组序
// 第一个可见的（2026-12-07 问问小知胶囊：渐变描边在前、SOLID 备用在后，
// 旧版只认 SOLID 会错取备用色）。返回 {weight, paint}，paint 原样透传
function visibleStroke(node) {
  var st = node.strokes || [];
  if (!(node.strokeWeight > 0)) return null;
  for (var i = 0; i < st.length; i++) {
    var s = st[i];
    if (s.visible !== false && (s.type === 'SOLID' || (s.type || '').indexOf('GRADIENT') === 0) &&
        (s.color || (s.gradientStops && s.gradientStops.length))) {
      return { weight: node.strokeWeight, paint: s };
    }
  }
  return null;
}

function hasVisibleStroke(node) {
  return visibleStroke(node) != null;
}

// MG 渐变 paint → PS 渐变描述符。结构照抄 2026-12-07 probe-gradient3 二分
// 探针验证成功的 V3 形式（charID 全形式），裁决三条铁律：
// ① colorStop 的 Type 枚举（Clry/UsrS）不能省（V7 缺它 FAIL）
// ② gs99 是 PS 内部存储键，写入必须不带（V4/V5 带它 FAIL）
// ③ gradient 对象类是 Grdn、色标类 Clrt、透明标类 TrnS（stringID 'gradient'/
//    'colorStop'/'transferSpec' 未验证过，v1 配方疑因此翻车）
// 坐标换算：gradientHandlePositions 是相对节点 bbox 的归一化坐标（Figma 同
// 规范），handle[0]=起点(handle 值 0 色标)、handle[1]=终点；PS 线性渐变只有
// angle+scale 且以图层中心对称（MG 起终点中点≈中心时可用）：
// angle=atan2(-dy,dx)（PS 0°=右、90°=上），scale=渐变长度/bbox 沿渐变轴投影×100
// 拆两层：mgGradCore = 形状填充/描边的 gradientLayer 内容（V2 验证键集）；
// mgGradientLayerDesc = 文字渐变叠加的 layerEffects gradientFill（V3 全键形式）
function mgGradStops(paint) {
  var stops = paint.gradientStops || [];
  var colorList = new ActionList();
  var transList = new ActionList();
  for (var i = 0; i < stops.length; i++) {
    var s = stops[i];
    var cd = new ActionDescriptor();
    cd.putDouble(charIDToTypeID('Rd  '), (s.color ? s.color.r : 0) * 255);
    cd.putDouble(charIDToTypeID('Grn '), (s.color ? s.color.g : 0) * 255);
    cd.putDouble(charIDToTypeID('Bl  '), (s.color ? s.color.b : 0) * 255);
    var sd = new ActionDescriptor();
    sd.putObject(charIDToTypeID('Clr '), charIDToTypeID('RGBC'), cd);
    sd.putEnumerated(charIDToTypeID('Type'), charIDToTypeID('Clry'), charIDToTypeID('UsrS'));
    sd.putInteger(charIDToTypeID('Lctn'), Math.round((s.position || 0) * 4096));
    sd.putInteger(charIDToTypeID('Mdpn'), 50);
    colorList.putObject(charIDToTypeID('Clrt'), sd);
    var td = new ActionDescriptor();
    td.putUnitDouble(charIDToTypeID('Opct'), stringIDToTypeID('percentUnit'), (s.color ? s.color.a : 1) * 100);
    td.putInteger(charIDToTypeID('Lctn'), Math.round((s.position || 0) * 4096));
    td.putInteger(charIDToTypeID('Mdpn'), 50);
    transList.putObject(charIDToTypeID('TrnS'), td);
  }
  return { colors: colorList, trans: transList, n: stops.length };
}

function mgGradCore(paint, box) {
  var stops = mgGradStops(paint);
  if (!stops.n) return null;
  var g = new ActionDescriptor();
  g.putString(charIDToTypeID('Nm  '), 'MG-Gradient');
  g.putEnumerated(charIDToTypeID('GrdF'), charIDToTypeID('GrdF'), charIDToTypeID('CstS'));
  g.putInteger(charIDToTypeID('Intr'), 4096);
  g.putList(charIDToTypeID('Clrs'), stops.colors);
  g.putList(charIDToTypeID('Trns'), stops.trans);
  var geo = gradientAngleScale(paint, box);
  var out = new ActionDescriptor();
  out.putObject(charIDToTypeID('Grad'), charIDToTypeID('Grdn'), g);
  out.putUnitDouble(charIDToTypeID('Angl'), stringIDToTypeID('angleUnit'), geo.angle);
  out.putEnumerated(charIDToTypeID('Type'), charIDToTypeID('GrdT'), charIDToTypeID('Lnr '));
  out.putBoolean(charIDToTypeID('Rvrs'), false);
  out.putBoolean(charIDToTypeID('Dthr'), false);
  out.putBoolean(charIDToTypeID('Algn'), true);
  out.putUnitDouble(charIDToTypeID('Scl '), stringIDToTypeID('percentUnit'), geo.scale);
  var o = new ActionDescriptor();
  o.putUnitDouble(charIDToTypeID('Hrzn'), stringIDToTypeID('percentUnit'), 0);
  o.putUnitDouble(charIDToTypeID('Vrtc'), stringIDToTypeID('percentUnit'), 0);
  out.putObject(charIDToTypeID('Ofst'), charIDToTypeID('Pnt '), o);
  return out;
}

// 效果级（layerEffects.gradientFill）：V3 验证形式 = V2 核心 + enabled 三件套
// + 混合模式 + 顶层不透明度。键按各自类型直写——不能用「拷贝 core 键统一
// putObject」的写法（Angl/Scl 是 unit、Type 是 enum、Rvrs/Dthr/Algn 是 bool，
// putObject 对非对象键产出坏描述符，2026-12-07 搜索2 TEXT-GRAD-FAIL 实测）
function mgGradientLayerDesc(paint, box) {
  var stops = mgGradStops(paint);
  if (!stops.n) return null;
  var geo = gradientAngleScale(paint, box);
  var g = new ActionDescriptor();
  g.putString(charIDToTypeID('Nm  '), 'MG-Gradient');
  g.putEnumerated(charIDToTypeID('GrdF'), charIDToTypeID('GrdF'), charIDToTypeID('CstS'));
  g.putInteger(charIDToTypeID('Intr'), 4096);
  g.putList(charIDToTypeID('Clrs'), stops.colors);
  g.putList(charIDToTypeID('Trns'), stops.trans);
  var d = new ActionDescriptor();
  d.putBoolean(stringIDToTypeID('enabled'), true);
  d.putBoolean(stringIDToTypeID('present'), true);
  d.putBoolean(stringIDToTypeID('showInDialog'), true);
  d.putEnumerated(charIDToTypeID('Md  '), charIDToTypeID('BlnM'), charIDToTypeID('Nrml'));
  d.putUnitDouble(charIDToTypeID('Opct'), stringIDToTypeID('percentUnit'), 100);
  d.putObject(charIDToTypeID('Grad'), charIDToTypeID('Grdn'), g);
  d.putUnitDouble(charIDToTypeID('Angl'), stringIDToTypeID('angleUnit'), geo.angle);
  d.putEnumerated(charIDToTypeID('Type'), charIDToTypeID('GrdT'), charIDToTypeID('Lnr '));
  d.putBoolean(charIDToTypeID('Rvrs'), false);
  d.putBoolean(charIDToTypeID('Dthr'), false);
  d.putBoolean(charIDToTypeID('Algn'), true);
  d.putUnitDouble(charIDToTypeID('Scl '), stringIDToTypeID('percentUnit'), geo.scale);
  var o = new ActionDescriptor();
  o.putUnitDouble(charIDToTypeID('Hrzn'), stringIDToTypeID('percentUnit'), 0);
  o.putUnitDouble(charIDToTypeID('Vrtc'), stringIDToTypeID('percentUnit'), 0);
  d.putObject(charIDToTypeID('Ofst'), charIDToTypeID('Pnt '), o);
  return d;
}

function gradientAngleScale(paint, box) {
  var h = paint.gradientHandlePositions;
  if (!h || h.length < 2 || !box || !(box.width > 0) || !(box.height > 0)) {
    return { angle: 90, scale: 100 };
  }
  var dx = (h[1].x - h[0].x) * box.width;
  var dy = (h[1].y - h[0].y) * box.height;
  if (dx === 0 && dy === 0) return { angle: 90, scale: 100 };
  var angle = Math.atan2(-dy, dx) * 180 / Math.PI;
  var rad = angle * Math.PI / 180;
  var proj = box.width * Math.abs(Math.cos(rad)) + box.height * Math.abs(Math.sin(rad));
  var len = Math.sqrt(dx * dx + dy * dy);
  return { angle: angle, scale: proj > 0 ? len / proj * 100 : 100 };
}

// 文字层渐变叠加：layerEffects set 通道（与 dropShadow 同配方结构，
// 2026-12-07 阴影管线验证通）。仅文字层用——形状层渐变走 strokeStyleContent/
// 形状填充，快照兜底其余
function applyGradientOverlay(layer, paint, box) {
  var gf = mgGradientLayerDesc(paint, box);
  if (!gf) return;
  var fxAll = new ActionDescriptor();
  fxAll.putObject(stringIDToTypeID('gradientFill'), stringIDToTypeID('gradientFill'), gf);
  fxAll.putBoolean(stringIDToTypeID('layerFXVisible'), true);
  var ref = new ActionReference();
  ref.putEnumerated(stringIDToTypeID('layer'), stringIDToTypeID('ordinal'), stringIDToTypeID('targetEnum'));
  var setDesc = new ActionDescriptor();
  setDesc.putReference(charIDToTypeID('null'), ref);
  setDesc.putObject(charIDToTypeID('T   '), stringIDToTypeID('layerEffects'), fxAll);
  executeAction(stringIDToTypeID('set'), setDesc, DialogModes.NO);
}

function visibleDropShadow(node) {
  var list = node.effects || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].visible !== false && list[i].type === 'DROP_SHADOW' && list[i].color) {
      return list[i];
    }
  }
  return null;
}

function applyDropShadow(fx) {
  var ox = fx.offset ? fx.offset.x : 0;
  var oy = fx.offset ? fx.offset.y : 0;
  // PS 效果角度约定：90°=光从正上（影向正下），offset_screen=(−dist·cos a,
  // dist·sin a)。由 MG offset 反解 a=atan2(oy,−ox)（2026-12-07 阴影测试板
  // 实证；旧式 atan2(−oy,ox) 得 −45° 会渲染到左上）
  var angle = Math.atan2(oy, -ox) * 180 / Math.PI;
  var dist = Math.sqrt(ox * ox + oy * oy);
  // 阴影混合模式：消费 MG Effect.blendMode（2026-12-06 接通，此前硬编码
  // multiply），未命中映射降级 multiply 并记日志
  var sm = 'multiply';
  if (fx.blendMode) {
    if (SHADOW_BLEND[fx.blendMode]) {
      sm = SHADOW_BLEND[fx.blendMode];
    } else {
      logProgress('SHADOW-BLEND-UNSUPPORTED ' + fx.blendMode + ' → multiply');
    }
  }
  var ds = new ActionDescriptor();
  ds.putBoolean(stringIDToTypeID('enabled'), true);
  ds.putEnumerated(stringIDToTypeID('mode'), stringIDToTypeID('blendMode'), stringIDToTypeID(sm));
  var rgb = new ActionDescriptor();
  rgb.putDouble(stringIDToTypeID('red'), fx.color.r * 255);
  rgb.putDouble(stringIDToTypeID('green'), fx.color.g * 255);
  rgb.putDouble(stringIDToTypeID('blue'), fx.color.b * 255);
  ds.putObject(stringIDToTypeID('color'), stringIDToTypeID('RGBColor'), rgb);
  ds.putUnitDouble(stringIDToTypeID('opacity'), stringIDToTypeID('percentUnit'), (fx.color.a == null ? 1 : fx.color.a) * 100);
  // 键名以 PS 实存描述符为准（2026-12-07 键集诊断）：useGlobalAngle /
  // localLightingAngle / chokeMatte——旧名 useGlobalLight / angle / choke
  // PS 不识别，静默落默认值（全局光 90° 正下方），投影位置全错
  ds.putBoolean(stringIDToTypeID('useGlobalAngle'), false);
  ds.putUnitDouble(stringIDToTypeID('localLightingAngle'), stringIDToTypeID('angleUnit'), angle);
  ds.putUnitDouble(stringIDToTypeID('distance'), stringIDToTypeID('pixelsUnit'), dist);
  ds.putUnitDouble(stringIDToTypeID('chokeMatte'), stringIDToTypeID('pixelsUnit'), fx.spread || 0);
  ds.putUnitDouble(stringIDToTypeID('blur'), stringIDToTypeID('pixelsUnit'), fx.radius || 0);
  var fxAll = new ActionDescriptor();
  fxAll.putObject(stringIDToTypeID('dropShadow'), stringIDToTypeID('dropShadow'), ds);
  fxAll.putBoolean(stringIDToTypeID('layerFXVisible'), true);
  var ref = new ActionReference();
  ref.putEnumerated(stringIDToTypeID('layer'), stringIDToTypeID('ordinal'), stringIDToTypeID('targetEnum'));
  var setDesc = new ActionDescriptor();
  setDesc.putReference(charIDToTypeID('null'), ref);
  setDesc.putObject(charIDToTypeID('T   '), stringIDToTypeID('layerEffects'), fxAll);
  executeAction(stringIDToTypeID('set'), setDesc, DialogModes.NO);
}

function isSolidShape(node) {
  if (node.type !== 'RECTANGLE' && node.type !== 'ELLIPSE') return false;
  var fills = node.fills || [];
  for (var i = 0; i < fills.length; i++) {
    if (fills[i].visible !== false && fills[i].type === 'SOLID') return true;
  }
  return false;
}

function firstSolid(paints) {
  var list = paints || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].visible !== false && list[i].type === 'SOLID' && list[i].color) {
      return list[i].color;
    }
  }
  return null;
}

function solidColor(color) {
  var sc = new SolidColor();
  sc.rgb.red = color.r * 255;
  sc.rgb.green = color.g * 255;
  sc.rgb.blue = color.b * 255;
  return sc;
}

function psFontName(fontName) {
  if (!fontName) return 'Arial';
  var key = fontName.family + '|' + fontName.style;
  if (FONT_MAP[key]) return FONT_MAP[key];
  if (FONT_MAP[fontName.family]) return FONT_MAP[fontName.family];
  // 通用兜底：PostScript 名不含空格（PingFang SC-Semibold 匹配不到，PingFangSC-Semibold 可以）
  var fam = String(fontName.family).split(' ').join('');
  var style = String(fontName.style || '').toLowerCase();
  if (!style || style === 'regular' || style === 'normal' || style === '400') {
    return fam + '-Regular';
  }
  return fam + '-' + fontName.style;
}

function textJustification(align) {
  if (align === 'CENTER') return Justification.CENTER;
  if (align === 'RIGHT') return Justification.RIGHT;
  if (align === 'JUSTIFIED') return Justification.FULL;
  return Justification.LEFT;
}

// ── 字体清单 ──────────────────────────────────────────────────
// 聚合文本节点 segments → 按「family|style」统计。psName 与 rebuild
// 实际写字层用的是同一映射（psFontName），清单即交付对账单
function collectFontStats(nodes) {
  var stats = {};
  for (var i = 0; i < nodes.length; i++) {
    var t = nodes[i] && nodes[i].text;
    if (!t) continue;
    var chars = String(t.characters || '');
    var segs = (t.segments && t.segments.length) ? t.segments : null;
    if (!segs) continue;
    for (var s = 0; s < segs.length; s++) {
      var fn = segs[s].fontName;
      if (!fn || !fn.family) continue;
      var key = fn.family + '|' + (fn.style || 'Regular');
      if (!stats[key]) stats[key] = { family: fn.family, style: fn.style || 'Regular', count: 0, sizes: {}, sample: '', mgMissing: 0, layers: {} };
      var st = stats[key];
      st.count++;
      if (segs[s].fontSize) st.sizes[String(segs[s].fontSize)] = 1;
      if (t.hasMissingFont) st.mgMissing++;
      if (st.sample.length < 20 && chars.length) st.sample += chars;
      if (nodes[i].name) st.layers[nodes[i].name] = 1;
    }
  }
  return stats;
}

// 系统字体字典：PostScript 名 + 族名都收（PS Font.name = PostScript 名）。
// 读不到字体库返回 null（清单状态列标「未知」，不阻断主流程）
function installedFontDict() {
  var d = {};
  try {
    for (var i = 0; i < app.fonts.length; i++) {
      d[app.fonts[i].name] = 1;
      if (app.fonts[i].family) d[app.fonts[i].family] = 1;
    }
  } catch (e) {
    return null;
  }
  return d;
}

function pad2(n) { return (n < 10 ? '0' : '') + n; }

// 清单落盘：PSD 同目录「<画板名>-fonts.txt」，UTF-8 BOM（记事本兼容）。
// 清单是纯交付物——只列字体信息，不含任何「本机」状态（本机安装状态
// 只反映生成者机器，对接收方无意义；缺字自检走 FONT-MISSING 日志）。
// 逐画板一份，文件名与 PSD 对应
function writeFontManifest(nodes, page, psdDir, canvasW, canvasH) {
  var stats = collectFontStats(nodes);
  var keys = [];
  for (var k in stats) keys.push(k);
  keys.sort();
  var textNodeCount = 0;
  for (var ni = 0; ni < nodes.length; ni++) if (nodes[ni] && nodes[ni].text) textNodeCount++;
  // 本机比对只用于生成者自检（映射失效/本机校对可信度），进日志不进清单
  var installed = installedFontDict();

  var d = new Date();
  var lines = [
    '字体清单 | ' + (page.name || 'MasterGo'),
    '生成时间 ' + d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) +
      ' | 画布 ' + canvasW + 'x' + canvasH + ' | 文本节点 ' + textNodeCount + ' | 字体变体 ' + keys.length,
    '打开这份 PSD 前请先安装以下字体（按 PostScript 名安装）。',
    ''
  ];
  for (var ki = 0; ki < keys.length; ki++) {
    var st = stats[keys[ki]];
    var psName = psFontName({ family: st.family, style: st.style });
    if (installed && !installed[psName] && !installed[st.family]) {
      logProgress('FONT-MISSING ' + st.family + '|' + st.style + ' → ' + psName + '（' + st.count + ' 处）| 本机未检出：映射可能失效或字体未装，本机打开 PSD 校对时文字可能已变形');
    }
    var sizeParts = [];
    for (var sz in st.sizes) sizeParts.push(sz);
    lines.push('[' + st.family + ' | ' + st.style + ']  PostScript: ' + psName);
    lines.push('  使用 ' + st.count + ' 段 · 字号 ' + (sizeParts.sort(function (a, b) { return Number(a) - Number(b); }).join('/') || '-') +
      ' · 图层 ' + (function () { var arr = []; for (var ln in st.layers) arr.push(ln); return arr.slice(0, 6).join('、') + (arr.length > 6 ? ' 等' + arr.length + '个' : ''); })());
    lines.push('  字符样本: ' + (st.sample.substring(0, 20) || '-') + (st.mgMissing ? '  [MasterGo 侧缺字 ' + st.mgMissing + ' 段]' : ''));
    lines.push('');
  }

  var f = new File(psdDir.fsName + '/' + sanitizeFileName(page.name || 'MasterGo') + '-fonts.txt');
  f.encoding = 'UTF8';
  f.open('w');
  f.write('\uFEFF' + lines.join('\n'));
  f.close();
  logProgress('字体清单 ' + f.fsName + '（' + keys.length + ' 个变体）');
}

// 混合模式挂载：组（LayerSet）与叶子图层语义不同——PS 组默认是「穿透」，
// MG 组 NORMAL（隔离组）必须显式设 normal，否则嵌套组的透明度合成语义
// 静默改变；MG PASS_THROUGH 对组=PS 默认（显式设 PASSTHROUGH 不依赖默
// 认值），对叶子图层无意义直接跳过。全函数外层兜底 try：任何未预期异常
// 记 BLEND-FAIL 并保持正常模式，不中断节点创建（bm-COLOR 第二次实测：
// 异常逃出 applyBlend 导致整个节点失败、图层滞留文档根）
function applyBlend(doc, layer, mode) {
  try {
    var isSet = layer.typename === 'LayerSet';
    if (!mode || mode === 'PASS_THROUGH') {
      if (isSet) {
        try {
          layer.blendMode = BlendMode.PASSTHROUGH;
        } catch (ePt) {
          logProgress('BLEND-FAIL ' + layer.name + ' PASS_THROUGH : ' + ePt.message);
        }
      }
      return;
    }
    var prop = BLEND_PROP[mode];
    if (!prop) {
      logProgress('BLEND-UNSUPPORTED ' + layer.name + ' ' + mode + ' → 保持正常模式');
      return;
    }
    doc.activeLayer = layer;
    try {
      layer.blendMode = BlendMode[prop];
    } catch (e) {
      logProgress('BLEND-FAIL ' + layer.name + ' ' + mode + ' : ' + e.message);
    }
  } catch (eBlendAll) {
    logProgress('BLEND-FAIL ' + (layer && layer.name) + ' ' + mode + ' : ' + eBlendAll.message);
  }
}

function descBounds() {
  // 用 ActionDescriptor 通道读边界，绕开 DOM layer.bounds 的缓存；
  // 实测：置入后立即读 DOM 边界会拿到未提交的旧值（同一张 PNG 时而 750×192 时而 714×139）
  var ref = new ActionReference();
  ref.putEnumerated(charIDToTypeID('Lyr '), charIDToTypeID('Ordn'), charIDToTypeID('Trgt'));
  var d = executeActionGet(ref);
  if (!d.hasKey(stringIDToTypeID('bounds'))) return null;
  var b = d.getObjectValue(stringIDToTypeID('bounds'));
  var val = function (key) {
    var t = b.getType(key);
    if (t == DescValueType.UNITDOUBLE) return b.getUnitDoubleValue(key);
    if (t == DescValueType.DOUBLETYPE) return b.getDoubleValue(key);
    if (t == DescValueType.INTEGERTYPE) return b.getIntegerValue(key);
    return NaN;
  };
  return {
    l: val(stringIDToTypeID('left')),
    t: val(stringIDToTypeID('top')),
    r: val(stringIDToTypeID('right')),
    b: val(stringIDToTypeID('bottom'))
  };
}

// 二进制复制图片到外链目录（File.copy 对中文目标路径不可靠，BINARY 读写已验证）
function copyBinary(src, dst) {
  try {
    src.encoding = 'BINARY'; src.open('r');
    var bytes = src.read(); src.close();
    if (!bytes || bytes.length < 1) return false;
    dst.encoding = 'BINARY'; dst.open('w');
    dst.write(bytes); dst.close();
    return dst.exists && dst.length > 0;
  } catch (e) {
    logProgress('COPY-FAIL ' + src.fsName + ' -> ' + dst.fsName + ' ' + e.message);
    return false;
  }
}

function placeFull(doc, file, name, noLink) {
  // 置入整幅画布尺寸的 pad 图：内容已按正确像素位置合成在图内，
  // Plc 以 100% 置入且画布中心=图像中心，天然对齐。
  // 刻意不做任何缩放/平移/边界读取——PS 2026 上智能对象的边界读取
  // 会返回未提交的旧值（快照逐像素对比实测），靠它修正反而引入错位。
  // 图片外链：复制图片到稿件同级 img/，置入副本并标记 linked=true；
  // 默认（内置）：原样置入并嵌入（QCSa，无 linked）。noLink 强制嵌入（图标 SVG 用）。
  var placeFile = file;
  var isLinked = false;
  if (!noLink && IMAGE_LINK && LINK_IMG_DIR && file && file.exists) {
    var dst = new File(LINK_IMG_DIR + '/' + LINK_PREFIX + file.name);
    if (!dst.exists && copyBinary(file, dst)) {
      placeFile = dst;
      isLinked = true;
      logProgress('IMGLINK ' + file.name + ' -> ' + dst.fsName);
    } else {
      logProgress('IMGLINK-FAIL ' + file.name + '，改为嵌入置入');
    }
  }
  var desc = new ActionDescriptor();
  desc.putPath(charIDToTypeID('null'), placeFile);
  desc.putEnumerated(charIDToTypeID('FTcs'), charIDToTypeID('QCSt'), charIDToTypeID('QCSa'));
  if (isLinked) desc.putBoolean(stringIDToTypeID('linked'), true);
  var offset = new ActionDescriptor();
  offset.putUnitDouble(charIDToTypeID('Hrzn'), charIDToTypeID('#Pxl'), 0);
  offset.putUnitDouble(charIDToTypeID('Vrtc'), charIDToTypeID('#Pxl'), 0);
  desc.putObject(charIDToTypeID('Ofst'), charIDToTypeID('Ofst'), offset);
  executeAction(charIDToTypeID('Plc '), desc, DialogModes.NO);

  var layer = doc.activeLayer;
  layer.name = name;
  return layer;
}

// 图标矢量智能对象：把插件导出的整体图标 SVG（node.vectorSvg，相对 DESIGN_ROOT）
// 置入为嵌入智能对象，按节点 bbox 中心平移到画布对应位置。Plc 以 100% 居中置入，
// 与 placeTight 同款数学定位（不读智能对象边界）；SVG 体积小且保持矢量，恒嵌入，
// 不随“图片外链”外置。
function placeSvgSmart(doc, node, name) {
  if (!node.vectorSvg || !DESIGN_ROOT) return null;
  var svgFile = new File(DESIGN_ROOT + '/' + node.vectorSvg);
  if (!svgFile.exists) return null;
  var box = node.absoluteBoundingBox;
  if (!box || box.width <= 0 || box.height <= 0) return null;
  var layer = placeFull(doc, svgFile, name, true);
  // SVG 固有尺寸 = 节点 bbox；超画布时 Plc 自动缩到画布内，规则同 placeTight
  var fit = Math.min(CANVAS_W / box.width, CANVAS_H / box.height, 1);
  if (fit < 1) {
    logProgress('SVG-ICON-FIT ' + name + ' fit=' + fit.toFixed(4));
    layer.resize(100 / fit, 100 / fit, AnchorPosition.MIDDLECENTER);
  }
  var dx = (box.x + box.width / 2) - CANVAS_W / 2;
  var dy = (box.y + box.height / 2) - CANVAS_H / 2;
  if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) layer.translate(dx, dy);
  logProgress('SVG-ICON ' + name + ' ' + node.vectorSvg);
  return layer;
}

// 读 PNG IHDR 宽高（大端）：二进制模式按字节读前 24 字节，
// 8 字节签名 + 8 字节 IHDR 头 + 8 字节宽高
function readPngSize(file) {
  file.encoding = 'BINARY';
  file.open('r');
  var head = file.read(24);
  file.close();
  file.encoding = 'UTF8';
  if (!head || head.length < 24) return null;
  var w = 0;
  var h = 0;
  for (var i = 0; i < 4; i++) w = w * 256 + head.charCodeAt(16 + i);
  for (var j = 0; j < 4; j++) h = h * 256 + head.charCodeAt(20 + j);
  if (w <= 0 || h <= 0) return null;
  return { w: w, h: h };
}

function nearSize(a, b) {
  return a && b && Math.abs(a - b) <= 2;
}

// 置入节点原始快照（img/{i}.png，尺寸=导出边界），并数学平移到目标中心。
// 图层边界=图标容器本身（整幅 pad 置入的图层边界是整个画板，交付不友好
// ——2026-12-05 用户反馈）。不读 PS 边界：Plc 恒以 100% 置入且图像中心=
// 画布中心，平移量全部由 design.json 的 bounds 算出，pad 方案的数学前提
// 不变。PNG 尺寸与 rb/bbox 都对不上（旋转等）返回 null，调用方回退整幅 pad。
function placeTight(doc, node, name) {
  if (!node.imagePath || !DESIGN_ROOT) return null;
  var raw = new File(DESIGN_ROOT + '/' + node.imagePath);
  if (!raw.exists) return null;
  var size = readPngSize(raw);
  if (!size) return null;
  var rb = node.absoluteRenderBounds;
  var bbox = node.absoluteBoundingBox;
  var target = null;
  if (rb && nearSize(rb.width, size.w) && nearSize(rb.height, size.h)) {
    target = rb;
  } else if (bbox && nearSize(bbox.width, size.w) && nearSize(bbox.height, size.h)) {
    target = bbox;
  }
  if (!target) return null;

  var layer = placeFull(doc, raw, name);
  // Plc 自动缩放（实测确认）：图像超画布时 Place 缩到画布内，规则 =
  // min(画布宽/图宽, 画布高/图高, 1)（952×698 → 750×550 精确吻合）。
  // 「置入时缩放图像」偏好对脚本 Plc 无效（resizeImageDuringPlace=false
  // 实测无效），智能对象边界读数又返回未提交的自然尺寸（检出不了缩放，
  // PLACE-FIX 兜底失效实测）——只能按已知规则确定性反向 resize。智能
  // 对象源内容仍是完整原图，resize 只修正显示变换
  var fit = Math.min(CANVAS_W / size.w, CANVAS_H / size.h, 1);
  if (fit < 1) {
    logProgress('PLACE-SCALE-FIT ' + name + ' fit=' + fit.toFixed(4) + ' → resize ' + Math.round(100 / fit) + '%');
    layer.resize(100 / fit, 100 / fit, AnchorPosition.MIDDLECENTER);
  }
  var dx = (target.x + target.width / 2) - CANVAS_W / 2;
  var dy = (target.y + target.height / 2) - CANVAS_H / 2;
  if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
    layer.translate(dx, dy);
  }
  return layer;
}

// 快照置入统一入口：容器裁剪节点优先「完整原图 img/{i}.png tight 置入 +
// 原生剪贴蒙版」（配对登记进 CLIP_PAIRS，组层级重组后由 attachClipBases
// 统一挂 R{i}.png 圆角底图层并 grouped=true——智能对象内容保留完整原图
// 双击可取回全图，圆角由底图层承载；AM 位图蒙版配方三轮全灭，剪贴蒙版
// 全 DOM 零 AM）。原图置入失败回退紧裁剪 C{i}.png（尺寸=clippedBounds，
// 视觉硬裁剪正确）→ 原始尺寸 tight → 回退整幅 pad 图
function placeSnapshot(doc, node, idx, name) {
  // 裁剪框来源二选一：插件计算的 node.clippedBounds（design.json）或
  // pad_layers 圆角容器推断（clip-extras.json，键 = 节点序号）
  var cbounds = node.clippedBounds || (clipExtra && clipExtra[String(idx)]) || null;
  if (cbounds) {
    var orig = placeTight(doc, node, name);
    if (orig) {
      CLIP_PAIRS.push({ layer: orig, idx: idx, cb: cbounds, name: name });
      return orig;
    }
    var clipFile = imageFile('C' + idx + '.png');
    if (clipFile) {
      var cs = readPngSize(clipFile);
      var cb = cbounds;
      if (cs && nearSize(cb.width, cs.w) && nearSize(cb.height, cs.h)) {
        var cl = placeFull(doc, clipFile, name);
        var cdx = (cb.x + cb.width / 2) - CANVAS_W / 2;
        var cdy = (cb.y + cb.height / 2) - CANVAS_H / 2;
        if (Math.abs(cdx) > 0.01 || Math.abs(cdy) > 0.01) cl.translate(cdx, cdy);
        return cl;
      }
    }
  }
  var tight = placeTight(doc, node, name);
  if (tight) return tight;
  var padded = imageFile('L' + idx + '.png');
  if (!padded) return null;
  return placeFull(doc, padded, name);
}

function imageFile(name) {
  // PNG 由插件打包进 ZIP、用户解压得到，PS 只读现成文件：
  // ExtendScript 的 base64 解码在大字符串上慢到不可用（探针2 实测），二进制写入会截断
  if (!IMG_ROOT || !name) return null;
  var f = new File(IMG_ROOT + '/' + name);
  return f.exists ? f : null;
}

// 原生剪贴蒙版挂底：R{i}.png（圆角白形，尺寸=clippedBounds）置入 → 平移
// 到裁剪中心 → move 到原图正下方（ArtLayer+PLACEAFTER，move 矩阵实测
// 可用）→ 原图层 grouped=true。全 DOM 零 AM——AM 位图蒙版配方三轮全灭
// （At/Ordn、Nw+Usng 变体均报常规错误，2026-12-05 实测踩坑）。R 缺失或
// 挂底失败时回退：紧裁剪 C{i}.png 原位替换原图（丢圆角不丢内容与位置）
function attachClipBases(doc) {
  for (var p = 0; p < CLIP_PAIRS.length; p++) {
    var pair = CLIP_PAIRS[p];
    var cb = pair.cb;
    try {
      var rFile = imageFile('R' + pair.idx + '.png');
      if (!rFile) throw new Error('R' + pair.idx + '.png 缺失');
      var base = placeFull(doc, rFile, pair.name + '-蒙版');
      var dx = (cb.x + cb.width / 2) - CANVAS_W / 2;
      var dy = (cb.y + cb.height / 2) - CANVAS_H / 2;
      if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) base.translate(dx, dy);
      base.move(pair.layer, ElementPlacement.PLACEAFTER);
      // 剪贴蒙版建立：DOM grouped=true 在 PS 2026 对此场景静默无效（无抛
      // 错、读回 false、快照溢出实测）——先试 DOM，读回 false 则走 AM
      // groupEvent（Layer > 创建剪贴蒙版菜单命令的标准 Listener 配方）
      doc.activeLayer = pair.layer;
      var groupedState = false;
      try {
        pair.layer.grouped = true;
        groupedState = pair.layer.grouped == true;
      } catch (eGrp) {
        logProgress('CLIP-GRP-ERR ' + pair.idx + ' ' + eGrp.message);
      }
      if (!groupedState) {
        var gDesc = new ActionDescriptor();
        var gRef = new ActionReference();
        gRef.putEnumerated(charIDToTypeID('Lyr '), charIDToTypeID('Ordn'), charIDToTypeID('Trgt'));
        gDesc.putReference(charIDToTypeID('null'), gRef);
        executeAction(stringIDToTypeID('groupEvent'), gDesc, DialogModes.NO);
        try { groupedState = pair.layer.grouped == true; } catch (eGrp2) {}
      }
      logProgress('CLIP-GROUPED ' + pair.idx + ' ' + pair.name + ' grouped=' + groupedState);
      // 父子关系诊断：base 必须与原图同组且紧邻其下，否则剪贴无从建立
      try {
        var baseParent = base.parent && base.parent.typename == 'LayerSet' ? base.parent.name : 'DOC-ROOT';
        var mapParent = pair.layer.parent && pair.layer.parent.typename == 'LayerSet' ? pair.layer.parent.name : 'DOC-ROOT';
        logProgress('CLIP-TREE ' + pair.idx + ' base父=' + baseParent + ' map父=' + mapParent);
      } catch (eTree) {}
      logProgress('CLIP-OK ' + pair.idx + ' ' + pair.name);
    } catch (eClip) {
      logProgress('CLIP-FAIL ' + pair.idx + ' ' + pair.name + ' ' + eClip.message + ' | 回退紧裁剪');
      try {
        var clipFile = imageFile('C' + pair.idx + '.png');
        if (clipFile) {
          var cs = readPngSize(clipFile);
          if (cs && nearSize(cb.width, cs.w) && nearSize(cb.height, cs.h)) {
            var cl = placeFull(doc, clipFile, pair.name);
            var cdx = (cb.x + cb.width / 2) - CANVAS_W / 2;
            var cdy = (cb.y + cb.height / 2) - CANVAS_H / 2;
            if (Math.abs(cdx) > 0.01 || Math.abs(cdy) > 0.01) cl.translate(cdx, cdy);
            cl.move(pair.layer, ElementPlacement.PLACEBEFORE);
            pair.layer.remove();
            logProgress('CLIP-FALLBACK ' + pair.idx + ' ' + pair.name);
          }
        }
      } catch (eFb) {
        logProgress('CLIP-FALLBACK-FAIL ' + pair.idx + ' ' + eFb.message);
      }
    }
  }
  CLIP_PAIRS = [];
}
