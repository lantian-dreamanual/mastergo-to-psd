# Illustrator 2026（30.8.2）实测踩坑记录

> 全部条目来自 M1 落点实测探针（`illustrator/probe-m1.jsx` v1–v4，2026-12-16，macOS + AI 30.8.2）。
> 写重建脚本前先查这里。与 `PS2026-PITFALLS.md` 对齐。
>
> **单位口径（2026-12-25 定案）**：`PX_TO_PT = 1`，MasterGo px 数值与 AI 内部 pt 数值 1:1 对应，画板、坐标、字号、描边、圆角、阴影、网格全部不再乘 0.75。AI 中 1px = 1pt（1/72 英寸，72ppi 硬连线），按 AI 原生 72ppi 导出 PNG 与 MasterGo 像素对等；按 96ppi 导出会放大 1.333 倍。下文 2026-12-16 各条实测记录中的 `×0.75` 均为改口径前的留档数据，不再作为现行判据。

## 环境

- 版本 30.8.2（Adobe Illustrator 2026）。脚本顶行 `#target illustrator`。
- **ExtendScript 无原生 JSON**：`typeof JSON === 'undefined'`，与 PS 侧同款。解析 design.json 用 `eval('(' + text + ')')`，非 ASCII 需插件侧转义 `\uXXXX`（复用插件现有转义口径）。
- `app.preferences.rulerUnits` 在 AI 里读回 undefined，不要照搬 PS 的单位设置。
- 🔴 **ExtendScript 不支持嵌套三元**：`a ? b ? c : d : e` 报 `Error 25: 应为 ::`，且是解析期错误——整段脚本一行都不执行（M2 探针 v1 踩过，node --check 不会报）。多层判断一律写显式 `if/else`；条件里的 `&&`（如 `v && v.length==2 ? ...`）是单层三元，可用。

## 文档与坐标

- `app.documents.add()` 无参数建 Letter 文档，尺寸 612×792，单位 **pt**。带数字参数（`add(480,240)`）报「Illegal argument - Enumerated value expected」，建指定尺寸须 `add(DocumentColorSpace.RGB)` 后改画板 rect。
- `doc.documentColorSpace` 用 `DocumentColorSpace.RGB` / `CMYK` 建文档。**渐变/颜色探针必须在 RGB 文档下做**：CMYK 文档里 RGBColor 读回的 `red/green/blue` 全是 undefined（v3 踩过），RGB 文档下正常读回。
- **坐标单位 pt**：`pathItems.rectangle(100,100,40,40)` → `geometricBounds=[100,100,140,60]`，width/height=40。**现行口径 1:1**：MasterGo px 数值直接写入 AI pt，不做 0.75 换算（见文首单位口径）。
- **Y 轴原点左下、向上为正**：`artboardRect[0]=[0,792,612,0]`（top=792 > bottom=0）。MasterGo 原点左上、向下为正。换算：`aiTop = pageH_pt − mgY_pt`，`aiBottom = aiTop − mgH_pt`。
- `artboardRect` 格式 `[left, top, right, bottom]`，**必须 top > bottom**，写反（如 `[0,0,240,120]`）报 `MRAP` 错误（v2 踩过）。

## 多画板（核心能力 ✅）

- `doc.artboards.add([left, top, right, bottom])` 正常创建，返回 Artboard，`count` 自增。一文件多画板成立，AI 脚本按「一文件多画板重建器」定位。
- `doc.artboards[0].name = '画板A'` 中文名正常写入读回。
- `doc.artboards.setActiveArtboardIndex(1)` 可用。
- 单板入口 `rebuild-ai-one.jsx`：复用 `#include` 后，只重建选中画板进单画板文档（待实现时确认 `#include` 在 AI 的行为）。
- **画布边界（AOoC）**：`documents.add(DocumentColorSpace.RGB)` 的默认画布约 16383pt 见方（以原点为中心），且在坐标系中的位置随文档偏移；`artboards.add` / `artboardRect` 超出画布范围报 `1095724867 ('AOoC')`。画板从原点向右上铺时，宽或高超过约 8191pt（约 10922px）就会越界——2026-12-18 实测 27 板合并网格 11160×9390pt，首板顶边 9390pt 即越界；拆分模式（不勾合并、`-one` 单板）从原点铺单板，单板宽或高超过约 10922px 同样越界。脚本用 `aiCanvasBounds`（临时文字帧矩阵读画布范围）配合 `aiCenterShift` 把合并网格与每块拆分单板都整体居中放入画布，读不到画布时回退以原点居中；单板超过画布或合并总画布超 16000×16000px 时在创建前抛中文错误，建画板报 AOoC 时按合并/单板分别翻译成带尺寸与处理办法的提示。居中后 `REF_H` 取 0，画板坐标相对原点对称。
- **合并网格间距**：按所有画板的最大宽高（`cellW`/`cellH`）+ 40px 划网格，每板放各自单元格左上角。因此板间视觉间距 = 40px + 单元格内剩余空间（窄板旁间距更大），并非每块统一 40px；好处是网格行列对齐、总尺寸可预估（27 板 6 列 14880×12520px）。

## 文字

- `textFrames.add()` + `tf.contents` + `tf.textRange.characterAttributes.size`。`tf.position=[x,y]` 与 `geometricBounds` 联动。
- **字号单位 pt 且线性**：14pt→28pt，文字框宽 43.79→87.58、高 15.88→31.75，正好翻倍。MasterGo `fontSize`(px) 1:1 写入（现行口径，见文首单位口径）。
- `tf.textRange.baseline` 不存在（undefined）。AI 没有直接 baseline 属性，行距走 `characterAttributes.leading`。
- `characterAttributes` 实测可用键：`size`、`tracking`、`horizontalScale`、`verticalScale`、`baselineShift`、`capitalization`（枚举 `FontCapsOption.NORMALCAPS`）。`kerning`、`ligatures`、`verticalAlignment` 读回 undefined。
- `paragraphAttributes`：`justification`（枚举 `Justification.LEFT`）、`spaceBefore`、`spaceAfter`、`firstLineIndent` 可用；**`leading` 不在 paragraphAttributes**（undefined）。
- `characterAttributes.leading` 实测可读（默认 12pt 字 → 14.4pt leading，`autoLeading=true`）。**设自定义行距须先关 `autoLeading` 再赋 `leading`**：M1 实设 `autoLeading=false; leading=30×0.75=22.5pt` 生效——PDF 文本矩阵含 15pt 缩放，`Td 0 -1.5`（22.5/15）即 22.5pt 行距，验收对上。对标 PS 侧 `useAutoLeading=false` 铁律。
- **墨迹校正**：`tf.geometricBounds` 是字形墨迹边界，语义对标 MasterGo `absoluteRenderBounds`，可照搬 PS 侧墨迹自校正思路（`dx=target.x−ink.l`，`dy=target.y−ink.t` 后平移）。

## 字体

- **集合是 `app.textFonts`**（不是 `app.fonts`，后者 undefined）。count=1156。
- `app.textFonts.getByName(name)` 命中 **PostScript 名**，族名不命中：`getByName('PingFangSC-Regular')` ✅、`getByName('SourceHanSansSC-Regular')` ✅、`getByName('PingFang SC')` ❌、`getByName('Arial')` ❌（No such element，此机无 Arial）。→ 复用 PS 侧 `FONT_MAP` 的 PostScript 名输出即可命中。
- `TextFont.postScriptName` 读回 undefined（只有 `name` 可信），不要依赖 postScriptName 字段。
- 中文字体清单（partial）：`PingFangSC-Regular/Medium/Semibold/...`（本机族名前缀 `PingFangSC`）、`SourceHanSansSC-Regular` 等。

## 颜色

- `new RGBColor()` 构造 + `r.fillColor = c`、`r.strokeColor = c` 均生效；RGB 文档下 readback `type=RGBColor r=255 g=0 b=0` 正常。
- MasterGo `color{r,g,b,a}` 是 0–1 浮点，AI RGBColor 是 0–255，换算 `v*255`。alpha 走 `opacity` 属性（fillColor 无 alpha 通道，待实设验证）。

## M2 实测（2026-12-16，探针 probe-m2.jsx v1–v3）

- 🔴 **ExtendScript 是 ES3**：数组没有 `forEach` / `map`，一律用 `for` 循环（v1 踩过，`["a"].forEach 不是函数`）。
- 🔴 **混合模式属性名是 `blendingMode`，不是 `blendMode`**：`item.blendMode = 'MULTIPLY'` 是往不存在的属性赋值，ExtendScript 静默吞掉（乱值 `FOOBARBAZ` 也不报错、当场读回的只是赋值表达式返回值），文件里不留任何混合数据——这个假象骗过了 v1/v2 探针（一度误判"字符串直传成功"）。正确写法 `item.blendingMode = BlendModes.MULTIPLY`（Adobe 官方 `PageItem.blendingMode`，类型 `BlendModes` 枚举）。全局 `BlendMode`（单数）不存在，`BlendModes`（复数）才是枚举。MG 大写枚举成员名与 AI 基本一致；`COLOR_BURN` 等 AI 用连写成员名 `COLORBURN`。赋值后读回校验可堵住静默失败。
- 🔴 **`PASS_THROUGH` 必须跳过，且枚举查找要包 try**：MasterGo 导出的节点 `blendMode` 默认全是 `PASS_THROUGH`（真实稿 186/186），它不在 `BlendModes` 枚举里。ExtendScript 用方括号访问不存在的枚举成员会直接抛 `Invalid enumeration value`，异常若在 try 外会逃逸到节点循环，导致每个走 `setBlend` 的节点全部 NODE-FAIL（真实稿实测 `made=0 fail=54`）。修法：`setBlend` 开头把 `PASS_THROUGH` 与 `NORMAL` 一并 return，`BlendModes[candidates[i]]` 查找与赋值都包进 try。M2 测试包只有 MULTIPLY/OVERLAY，没覆盖该默认值，故当时全绿。
- **投影曾误判为无法脚本化（已推翻）**：`EffectDropShadow` / `Effect` 全局类确实不存在，`applyEffect()` 也存在，初探用裸名称或空 XML 调用全拒，一度按快照兜底。后经 `probe-shadow.jsx` 实测：正确姿势是传入完整 LiveEffect XML（见下节），`applyEffect()` 可用；无公开属性可读回参数，只能在保存后的 PDF 兼容层看渲染结果确认。
- **描边对齐无原生**：无全局 `StrokeAlignment`，`pathItem.strokeAlignment` 读回 undefined。→ 走几何补偿等价实现（与 PS 侧同公式）：INSIDE 路径内缩 `strokeWeight/2`、OUTSIDE 外扩同量、圆角 `R − off`；`strokeWidth` 可设。
- **图片置入**：`placedItems.add()` + `pi.file = new File(png)` 成功，`pi.position` 可设，`pi.embed()` 无错（embedded 属性读回 undefined 但方法生效）。SVG 被拒（`无法置入的格式`），必须用 PNG/RGBA。置入 120px PNG 读回 40pt（按 72dpi，px×1/3），需按 payload 目标尺寸设 width/height。
- 🔴 **置入带 ICC 的 PNG 会弹「嵌入的配置文件不匹配」对话框**（每张一次，v2 弹 3 次阻塞脚本）。→ 实现时须在置入前关闭颜色管理提示，或快照导出去掉 ICC profile；否则批量置入卡死。
- **剪贴组**：`groupItem.clipped = true` 需组内至少两个 pageItem（报 `There must be at least two page items in a group to create a mask`），补足后 false→true ✅。
- **画板**：`artboards.add([0,120,240,0])`（top>bottom）✅；`doc.artboards` 可多板共存。
- **保存**：`saveAs` 到中文路径 OK（非 ASCII 无坑）。合并多画板**不要**设 `IllustratorSaveOptions.saveMultipleArtboards = true`：画板属于文档本身，普通 `saveAs` 即把全部画板写入一个 .ai；设 true 会在主文件之外额外按画板各存一份 `<文件名>_<画板名>.ai`（27 板实测多出 27 个单板文件）。
- **渐变**：`new GradientColor()` 成功（v2 误判为构造器缺失，实为 `g.gradientStops` 属性名不对）。`doc.gradients` 有 5 个内置渐变（集合在 doc 不在 app）。M2 实现确认可用路径：`doc.gradients.add()` 建渐变 → 设 `gc.name` → 写入 stops（`GradientStop` 的 `color`/`rampPosition`）→ 绑定 `item.fillColor = gc` → 方向见下节「渐变方向」，PDF 内容流出现 `BX /Sh0 sh EX` shading 填充即成功。

## M1 实现验收补记（2026-12-16）

- `samples/min-model.json` 端到端跑通：`illustrator/rebuild-ai.jsx` → `illustrator/outputs/阶段0最小模型.ai`，`nodes=2 made=2 fail=0`。
- 解包 .ai 的 PDF 内容流逐值核对：画板 360×180pt、实心形状 `re 30 90 195 -30`/`rg 0.929 0.31 0.278`、文字 `15 0 0 15 30 …`/`rg 0.122…` 全部对上。
- 色值 0.12→0.122、0.28→0.278 系 PDF 导出累进偏差（约 0.002），可接受。
- 单板失败隔离、快照置入未在 M1 验证（最小模型无图片节点）。

## M2 实现验收补记（2026-12-16）

- M2 测试包（`illustrator/design/design.json`：文字 + 水平红蓝渐变 + MULTIPLY/OVERLAY 两图形）端到端跑通，解包 .ai 的 PDF 内容流逐项核对通过。
- **渐变落盘成功**：渐变矩形 `re 30 202.5 225 -45` + `BX /Sh0 sh EX` shading 填充（非降级纯色）。
- **混合模式落盘成功**：ExtGState 定义 `GS0=Normal / GS1=Multiply / GS2=Overlay`，内容流里文字用 `/GS0 gs`、渐变矩形用裁剪+shading、正片叠底圆 `/GS1 gs` + `/Fm0 Do`、叠加矩形 `/GS2 gs` + `/Fm1 Do`。全文可搜到 `Multiply`/`Overlay` 字样。修 `blendingMode` 属性名前全文只有 `/BM /Normal`，修后三模式齐全。
- 画板 `360×270pt` = 480×360px×0.75；文字 15pt@(30,234.3)、`rg 0.122` 回归通过。

## 真实稿验收：工单详情-已完成（2026-12-16）

- 真实 MasterGo 导出包（186 节点、750×1625px）经单板入口 `rebuild-ai-one.jsx` 端到端跑通：`nodes=186 made=43 fail=0`，输出 `illustrator/outputs/工单详情-已完成.ai`（489KB）。
- 实机 `made=43` 与 Python 同口径模拟值完全一致：text 21、合并容器快照 13、形状 7、投影/图片快照 2；其余按 PS 规则跳过（合并容器后代 54、无填充容器 38、隐藏 21、布尔后代 18 等）。
- 解包核对：MediaBox `562.5×1218.75pt` = 750×1625px ×0.75 ✅；`c` 曲线 66 段（圆角矩形）、绘制算子齐全；文字 21 条全部落盘（`Tj` 22 条含换行拆条）；15 处快照置入无弹窗阻塞。
- 🔴 **真实包 blendMode 全量是 `PASS_THROUGH`**（层组专用穿透模式，不在 `BlendModes` 枚举里）。`BlendModes['PASS_THROUGH']` 方括号访问在 ExtendScript 抛 `Invalid enumeration value`，逃逸出 try 会令调用 `setBlend` 的每个节点 fail（`made=0 fail=54`）。修法：`setBlend` 开头与 `NORMAL` 一并跳过，枚举查找移入 try。**测试包必须包含真实包的默认值**，自造包只测了 MULTIPLY/OVERLAY 漏掉了最常见情况。
- 真实包预处理层与 `rebuild-ps.jsx` 对齐：合并容器（icon/bg/图标/背景 + 纯矢量兜底，keep/保留豁免）、装饰背景组、蒙版容器、隐藏/蒙版祖先、布尔后代、非纯色子树、投影快照容器、填充真实性闸门（`padded/manifest.json`）、圆角（`pathItems.roundedRectangle`，包内 29 处）、描边对齐几何补偿（INSIDE 133 / CENTER 52 / OUTSIDE 1）。

## 收起版蒙版验收：工单详情-收起（2026-12-16）

- 现象：收起版快照容器带 `clippedBounds`，整幅 PNG 置入后四角露出方角（蒙版为圆角矩形）。
- 实现：`clipSnapshot`（`rebuild-ai.jsx`）——原图按原始尺寸置入，另建同 `clippedBounds` 的圆角矩形矢量路径作剪切路径（`clipCornerRadius` 向上找 `clipsContent` 且 `cornerRadius>0` 的祖先取半径），`group.clipped = true`；失败记 `CLIP-FAIL` 回退原图置入。
- 实机验收：`nodes=235 made=78 fail=0`，日志 `CLIP-OK image 626x315 r=8 clipped=true`，输出 `illustrator/outputs/工单详情-收起.ai`（1031KB），用户确认视觉正常。
- PDF 解包核对：内容流为圆角路径（`m` + 圆角 `c` ×8 + `h`）→ `W n` → `q 714 0 0 523.5 -75.75 150 cm /Im13 Do Q` → `Q`；剪切框 469.5×236.25pt = 626×315px×0.75、圆角 6pt = 8px×0.75，原图 952×698 被裁后仅露中间区域，后续对象（Im14 等）在 `Q` 外不受影响。剪切蒙版在 AI 中保留为原生可释放剪切组。

## 渐变方向实测定案（2026-12-16，probe-grad / probe-grad2）

- 🔴 **方向只有 `item.rotate(..., changeFillGradients=true)` 一条路**：`item.gradientVector` 赋值后能读回（`110,500,110,450`）但 PDF 里渲染不变；`GradientColor.angle / length / origin / matrix` 赋值读回全是默认值（angle=0、length=100、origin=bbox 左下）。两者都同 blendingMode 的坑：写进去不报错、不生效。Adobe 社区确认 `GradientColor.angle` 自 2008 年起是已知 bug；有效写法是 `item.rotate(deg, false, false, true, false, Transformation.CENTER)`（第 4 参 `changeFillGradients=true`，只旋转渐变）。
- **角度换算**：MG handles y 向下、AI rotate 正角逆时针（y 向上）→ `deg = atan2(-(h1.y-h0.y), h1.x-h0.x) × 180/π`。`rebuild-ai.jsx` 的 `rotateGradient()` 用此式，失败记 `GRAD-ROT-FAIL`。
- **跨度自动铺满 bbox**：rotate 后 AI 把渐变按方向投影到 bbox 全长——300×60 横条做垂直渐变 cm 长 60（高度）、120×120 斜 45° cm 长 `√(120²+120²)`（对角线）。方向对了就不必设 length；MG handles 不满幅（如只在 0..0.5）时跨度会与 MG 有差，属精度项。
- `item.transform(matrix, …, 0, Transformation.CENTER)` 第 6 参须是数字占位 `0`（社区写法），直接传 `Transformation.CENTER` 报 `Illegal argument - argument 6`；缩放渐变未验证、当前不需要。

## 多画板 / 画板裁剪 / 性能实测（2026-12-16，tests/01-渐变方向 + tests/02-压力性能）

- 新测试包：`illustrator/tests/01-渐变方向/`（4 个 120×120 渐变矩形：向下/右下/左下/向左）、`illustrator/tests/02-压力性能/`（263 节点：200 矩形含圆角、30 圆、30 文本、标题 + 2 个越界矩形，origin `(700,0)`）。跑法：把子目录放进 `design/`（主脚本 `discoverArtboards` 扫子目录），或用户在弹窗选单板包。
- 主脚本多板跑通：`9/9`、`263/263 fail=0`，输出 `outputs/mastergo-all.ai`（2 页）；`saveMultipleArtboards=true` 另会生成 AI 副产物（`mastergo-all_压力性能.ai` / `mastergo-all_渐变方向对拍.ai`）。
- 性能：首次跑 `TIME total=420ms`（其中压力板 52ms）；第二次重跑同一路径 `5866ms`（疑为覆盖已有文件/文档状态所致，非节点量问题）。千级节点量级无压力。
- **画板裁剪天然成立**：每页 MediaBox = 画板尺寸（渐变板 450×300、压力板 600×900pt）；跨出画板的矩形被画板 `re W n` 包围裁剪，完全板外的矩形不进 PDF 兼容层。无需脚本处理。
- **渐变方向对拍通过**：修复 `rotateGradient` 后 4 个矩形 shading 矩阵与方向一一对应：向下 `[0,-90,-90,0]`、右下 `[90,-90,-90,-90]`、左下 `[-90,-90,-90,90]`、向左 `[-90,0,0,90]`。

## TEXT-INK 偏移对账（2026-12-16）

- 已完成稿 PDF 中「受理中 / 处理中 / 已完成」`Tm.x` = 56.25 / 255 / 454.5pt，等于 `absoluteRenderBounds.x × 0.75`（75 / 340 / 606px）——墨迹校正后无残差。
- dx 大小 =（box 宽 − 墨迹宽）÷ 2 × 0.75：受理中 box 96 / 墨迹 69 → 差 13.5px≈10pt（实测 9.8）；处理中 box 72 / 墨迹 69 → 0.8。说明 AI 点文本初放按 position 左锚，CENTER 对齐没在初始位置体现，墨迹校正一次拉回；dy=-5.2 为全体一致的字体基线偏移。非残差，闭环。


## 投影 LiveEffect 验收（2026-12-16，probe-shadow / tests/03）

- **可用写法**：`item.applyEffect('<LiveEffect name="Adobe Drop Shadow"><Dict data="I blnd 0 R opac 0.25 R horz 0 R vert 3 R blur 7.5 B usePSLBlur 1 I csrc 0 R dark 100 B pair 1 "><Entry name="sclr" valueType="F"><Fill color="5 0.298 0.51 0.992"/></Entry></Dict></LiveEffect>')`。AI 30.8.2 实机生效：`horz`/`vert`/`blur` 单位 pt（现行口径与 px 1:1），`opac` = MG 投影色 `color.a`，`csrc 0` 表示用 `sclr` 颜色，`sclr` 的 color 串为 `5 r g b`（归一化 RGB）；`blnd` 枚举值未探测，当前一律写 0（Normal）。group、path、text 均可应用；参数无法读回，`doc` 序列化只在 PDF 兼容层看到渲染结果（软蒙版图像），AI 原生文件里保存为活效果。
- 探针 4 用例（`illustrator/probe-shadow.jsx` → `outputs/probe-shadow.ai/.png`）确认：偏移/模糊/颜色/透明度与组上应用均生效。
- **脚本接入**（`rebuild-ai.jsx`）：`dropShadowXmls()` 只接受 `DROP_SHADOW` 且 `spread` 为 0；`shadowBaseIsVector()` 限定主体为纯色填充、无旋转、无裁剪的 RECTANGLE/ELLIPSE/FRAME/GROUP/INSTANCE；`applyDropShadow()` 失败记 `SHADOW-ERR`。主体不可矢量或无法加效果时整节点回退快照并记 `SHADOW-FALLBACK`，适用时记 `SHADOW-OK`。投影节点子级照常重建，不再整幅快照。
- **真实稿验收**（`illustrator/tests/03-矢量图标/design.json` 单板入口）：`SHADOW-OK 容器 84`（FRAME 88×88，radius 10px、offset(0,4)px、#4C82FD @25%）、`SVG-OK icon-返回 shapes=2 bytes=3707`、`TEXT-INK 返回 d=0.8,-1.5`，`BOARD 矢量图标测试 nodes=186 made=45 fail=0 ms=249`，`TIME total=517ms boards=1`，输出 `outputs/矢量图标测试.ai`（570KB）。
- 解包对比上一轮（490KB）：图像 `Do` 4→3（只剩整页背景与 2 张小图，返回按钮的 181.png 快照消失），`f*` 14→16（返回箭头复合路径），Shading 3、`sh` 4 不变；PDF 出现 464×464 软蒙版灰阶图（LiveEffect 阴影模糊核的渲染），按钮本体为矢量路径 + 可编辑文字。PyMuPDF 渲染与基线逐像素裁切对比：按钮及投影区平均绝对差 2.26/255（p95=6），按钮位置无偏移，投影色略深约 2 个灰阶，视觉一致。
- **限制**：只处理 `DROP_SHADOW` 且 `spread=0`；投影混合模式统一按 Normal；`INNER_SHADOW`、`spread≠0`、多层投影中任一项不满足即整节点回退快照。

## 未闭环（后续里程碑）

- 描边对齐走快照兜底（AI 无原生，探针已确认）——真实包已用几何补偿处理 INSIDE/OUTSIDE。
- 投影仅覆盖 `DROP_SHADOW` 常规参数（`spread=0`、Normal 混合）；`INNER_SHADOW` 与非 Normal 投影混合模式未验证，遇到即回退快照。
- MG 渐变 handles 不满幅时的跨度精度（方向与满幅 span 已对拍通过；整体缩放的 handles 会被 AI 拉伸铺满 bbox）。

## 真实多画板端到端验收（2026-12-16）

- 真实多板包 `/Users/lantian/Downloads/design/design/`：`工单详情-已完成`（origin 6717,-633，750×1625，186 节点）+ `工单详情-收起`（origin 5807,-633，750×2082，235 节点），两板右侧间距 160px、顶部对齐。把两子目录放入 `illustrator/design/` 后主脚本自动扫到（`discoverArtboards`）。
- 实机结果：`BOARD 工单详情-已完成 nodes=186 made=43 fail=0 ms=174`、`BOARD 工单详情-收起 nodes=235 made=78 fail=0 ms=255`、`TIME total=3481ms boards=2`、`CLIP-OK image 626x315 r=8 clipped=true`；两板 made 与各自单跑完全一致，无 NODE-FAIL。
- 解包 `outputs/mastergo-all.ai`（1133KB，2 页）：
  - 页序按目录名字符串排序：页 1 = 已完成（MediaBox `0 0 562.5 1218.75` = 750×1625×0.75），页 2 = 收起（MediaBox `0 0 562.5 1561.5` = 750×2082×0.75）。
  - 每页内容流统计与各自单板 `.ai` 逐字节同量级：已完成 `(len 4846, TJ 22, Im 15, c 55)`、收起 `(len 10943, TJ 32, Im 21, c 175)`，全部相同。
  - AI 的 PDF 兼容层每页以画板自身为 0,0 坐标系，origin 的大坐标/负坐标不进 PDF 内容；画板在 AI 画布上的相对布局由 `artboardRect` 承载（L=ox×0.75、T=(REF_H−oy)×0.75）。
- `saveMultipleArtboards=true` 副产物：`mastergo-all_工单详情-已完成.ai`、`mastergo-all_工单详情-收起.ai`（各自 1 页，内容与主文件分页一致）。
- 结论：AI「一文件多画板」在真实多板包上跑通，真实包 9 处渐变均在被快照覆盖的容器内，本次无 live 渐变节点。

## 图标矢量 SVG 重建验收（2026-12-16）

- 探测（真实稿已完成画板，`plugin/main.js` 临时 VPROBE）：`PEN` 32 个 `penPaths` 全空、`penNetwork` 可用、同步 `export({format:'SVG'})` 可用；`BOOLEAN_OPERATION` 9 个无 `penPaths`，`exportAsync(SVG)` 直接返回已运算单 path（无 mask/clip/image）；`INSTANCE` 19 个 SVG 可用但可能带 mask/clipPath。定案：统一节点级 SVG 导出，不在 AI 侧解析 penNetwork、不复刻布尔。
- 插件侧：`main.js` 新增 `collectVectorSvgs`，对图标合并容器（icon / 图标）与容器外独立 PEN、BOOLEAN 节点导出 SVG 写 `node.vectorSvgData`；`ui.html` 写入 zip `design/svg/<i>.svg` 并置 `node.vectorSvg`。真实包 12 个节点（连接线两节点共用一个 SVG），SVG 标签仅 svg/defs/linearGradient/clipPath/mask/g/path/rect/ellipse，命令仅 M/L/H/V/Q/C/Z。
- AI 侧（`rebuild-ai.jsx` 约 600 行）：XML 解析、linearGradient/rect clipPath/mask、路径命令（Q 转三次贝塞尔）；单子路径写 `PathItem`，多子路径写 `CompoundPathItem` + evenodd；rect（圆角）/ellipse 用原生图元；`g` 的矩阵/透明度/剪切用剪切组；渐变复用 `applyGradient` + `rotateGradient`；渲染在临时活动图层，失败整层删除并记 `SVG-FALLBACK` 回退 PNG 快照。
- 🔴 首跑 1 处失败：`icon-受理中` 的 SVG 有 2 个 `linearGradient`，`applyGradient` 用 `'MG-'+节点名` 命名，第二个撞名报 `the name is in use` → 整图标回退快照。修复：命名 try/catch，重名追加 `gradNameSeq` 序号后缀。
- 复跑实机：`nodes=186 made=43 fail=0 ms=182`，11 行 `SVG-OK`、无 `SVG-FALLBACK`，`TIME total=402ms`。解包 `outputs/矢量图标测试.ai`（490KB）：图像 `Do` 15→4（仅剩背景与阴影快照），内容流 4846→54638B，`f*` 0→14（evenodd 镂空落盘），Shading 3 处、`sh` 4 次（含 `cm` 旋转矩阵）。旧版 `工单详情-已完成.ai` 保留作对照。
