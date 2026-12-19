# Illustrator 重建脚本 开工定稿

> 用处：AI 脚本开工前的执行清单。说明对象：实现这份脚本的人。读完要做什么：按第四节逐项改名，按第五节外层流程实现，按第七节顺序实测。
> 两个已定结论：① 脚本名两侧对称，宿主标识进文件名；② AI 脚本定位为「一文件多画板重建器」，外层流程与 PS 不同，画板内部逻辑复用。

## 一、命名定稿

| 宿主 | 全部画板 | 单个画板 |
|---|---|---|
| PS | `rebuild-ps.jsx` | `rebuild-ps-one.jsx` |
| AI | `rebuild-ai.jsx` | `rebuild-ai-one.jsx` |

保留 `rebuild` 词根。并排放置时按 host 分组，一眼可辨。`-one` 表示单板，语义两侧一致：PS 产出单份 PSD，AI 产出只含一个画板的 .ai。

## 二、复用边界

`plugin/` 导出端整体不动。它产出的 JSON 是宿主无关的矢量中间模型。新增工作只有一份 `illustrator/rebuild-ai.jsx`（单板入口 `rebuild-ai-one.jsx` 用 `#include` 复用）+ 文档同步。

## 三、AI 与 PS 的外层流程差异

| 环节 | PS 现状（`rebuild.jsx`） | AI 目标 |
|---|---|---|
| 文档创建 | `run()` 发现 N 份 design.json，逐板调用 `rebuildOne()`，每板一次 `app.documents.add()`（:258） | 一次 `app.documents.add()`，遍历 N 份 design.json |
| 画板落位 | 每板坐标归一化到 0,0，`page.origin` 被丢弃 | 用每份 JSON 的 `page.origin` 建 artboard，还原画布原始排版 |
| 保存 | 每板一次 `saveAs`（:518），产出 N 份 PSD | 整份文档一次 `saveAs(.ai)`，产出单个多画板文件 |
| 日志 | `/tmp/mg_rebuild_progress.txt` | 独立路径 `/tmp/mg_ai_rebuild_progress.txt`，避免与 PS 串扰 |

画板内部重建（文字、实心形状、快照置入、渐变、混合模式、裁剪）与宿主无关，逻辑照搬。

## 四、改名连带项（逐项）

### 4.1 代码字符串（必须改，漏改会运行失败）

| # | 文件/位置 | 原值 → 新值 | 理由 |
|---|---|---|---|
| 1 | `photoshop/rebuild.jsx` 文件名 | → `photoshop/rebuild-ps.jsx` | 命名定稿 |
| 2 | `photoshop/rebuild-one.jsx` 文件名 | → `photoshop/rebuild-ps-one.jsx` | 命名定稿 |
| 3 | `photoshop/rebuild-one.jsx:6` | `#include 'rebuild.jsx'` → `#include 'rebuild-ps.jsx'` | 指向改名后的主脚本 |
| 4 | `tools/embed_scripts.js:20` | `{ sel: 'rebuild', src: 'photoshop/rebuild.jsx' }` → `{ sel: 'rebuild-ps', src: 'photoshop/rebuild-ps.jsx' }` | 注入源同步 |
| 5 | `tools/embed_scripts.js:21` | `{ sel: 'rebuild-one', src: 'photoshop/rebuild-one.jsx' }` → `{ sel: 'rebuild-ps-one', src: 'photoshop/rebuild-ps-one.jsx' }` | 注入源同步 |
| 6 | `tools/embed_scripts.js` TARGETS | 新增 `rebuild-ai` / `rebuild-ai-one` 两条，src 指向 `illustrator/` 下两个文件 | 新脚本纳入分发 |
| 7 | `plugin/ui.html:80` | `data-embed="rebuild"` → `data-embed="rebuild-ps"` | 占位块与 sel 对齐 |
| 8 | `plugin/ui.html:83` | `data-embed="rebuild-one"` → `data-embed="rebuild-ps-one"` | 占位块与 sel 对齐 |
| 9 | `plugin/ui.html` 内嵌区 | 新增两个占位块 `data-embed="rebuild-ai"` / `data-embed="rebuild-ai-one"` | 承载新脚本 base64 |
| 10 | `plugin/ui.html:768` | `['rebuild','rebuild-one','readme']` → `['rebuild-ps','rebuild-ps-one','rebuild-ai','rebuild-ai-one','readme']` | zip 打包枚举 |
| 11 | `plugin/ui.html:774` | 文件名数组同步为 5 项，新增 `rebuild-ai.jsx` / `rebuild-ai-one.jsx` | zip 内文件名 |

执行顺序坑：先改 7/8/9 的占位块名，再改 4/5/6 的 TARGETS，最后重跑 `node tools/embed_scripts.js`。顺序颠倒会在注入时因找不到旧占位块报错。

### 4.2 用户可见文档（必须改，否则说明与实物不符）

| # | 文件/位置 | 原值 → 新值 | 理由 |
|---|---|---|---|
| 12 | `README.md:8,9,10,31` | 三处脚本名 + 目录说明表 | 对外说明 |
| 13 | `plugin/ui.html:41,54,55,781,782` | 使用步骤文案 | 插件面板可见 |
| 14 | `plugin/ui.html:76-78` | 内嵌区注释里的脚本名 | 维护指引 |
| 15 | `plugin/embed/README.txt:1,4,5,11,13` | 包内说明 | 随 zip 分发给用户 |
| 16 | `samples/README.md:10` | 示例运行说明 | 示例可复现 |
| 17 | `plugin/ui.html:87` readme 内嵌块 | 改 15 后重新注入 | base64 内容同步 |

AI 分支的文案要点：第三步说明「AI 运行 `rebuild-ai.jsx` 产出单个 .ai，内含全部画板」，与 PS 的「N 份 PSD」明确区分。`README.txt` 的「MG 转 PSD」标题与结果说明补 AI 一行。

### 4.3 注释性引用（建议同步，保证注释指向准确）

| # | 文件/位置 | 说明 |
|---|---|---|
| 18 | `photoshop/rebuild.jsx:122`、`rebuild-one.jsx:1,2,4` | 注释里的旧脚本名 |
| 19 | `tools/simulate_rebuild.py:2,176,188` 等 | 注释里的 `rebuild.jsx` 引用 |
| 20 | `tools/pad_layers.js:2`、`gen_shadow_test.py:2`、`gen_blend_test.py:138,150` | 同上 |

仅修正名字指向，不新增变更记录类注释。

## 五、可直接复用（与宿主无关）

- JSON 结构：`plugin/main.js` 的 payload，字段不动。
- 节点分派决策树：`rebuild.jsx:829 buildNode` 的判定顺序（布尔/图标/蒙版容器走快照，实心走形状，旋转走快照）。
- 合并容器命名判定：`rebuild.jsx:660-707` 五个函数整段复制。
- 填充真实性闸门：`rebuild.jsx:888-901` fill/cov 双信号，依赖 pad 覆盖率数据。
- 混合模式 MG 侧 key：`rebuild.jsx:63 BLEND_PROP`、`:94 SHADOW_BLEND` 保留 key，只换右侧目标枚举。
- 字体映射表：`rebuild.jsx:41 FONT_MAP`，AI 侧核对字体名格式。
- 画板发现：`rebuild.jsx:171 discoverArtboards`，File/Folder 逻辑通用。
- 字体清单落盘、进度日志：纯文件 IO，照搬（路径按第三节改）。

## 六、必须重写（PS 专属 API → AI DOM）

| PS 现状 | AI 做法 | 风险 |
|---|---|---|
| `buildText:1000` 段落文字 + 基线公式 + 墨迹自校正 | `textFrames.add` + `TextRange.characterAttributes` | 字体度量不同，基线/墨迹要重新拟合，不能直接套 `BASELINE_K/B` |
| `buildSolidShape:1084` + `buildDesc:1119` 的 AM setd | `pathItems.rectangle/ellipse` + `fillColor/strokeColor` | 圆角 AI 无原生方法，需路径点构造；描边对齐实测 |
| `applyGradientOverlay:1386` 的 setd 铁律 | `GradientColor.gradientStops` + 渐变向量 | stops/handles 到向量的换算待实测 |
| `applyBlend:1599` DOM 枚举 | `pathItem.blendMode = BlendMode.XXX` | AI 枚举成员名与 PS 不同，须重新对照 |
| `applyDropShadow:1410` 图层效果 | 优先 AI 原生效果脚本，不稳则快照兜底 | 最可能降级为快照，先按快照设计 |
| `placeSnapshot/placeTight/attachClipBases` | `placedItems.add` + `groupItem.clipped` | 定位语义、嵌入与链接实测 |
| `restructureGroups:718` | AI `Layer` / `GroupItem` 模型 | 层级语义差异大，z 序重验 |
| `saveAs PSD` | `IllustratorSaveOptions` 存 .ai | 输出格式变了，文档同步 |

## 七、待实测项（按顺序）

### M1 最小闭环（先定落点，再往下写）

用 `samples/min-model.json` + 一块已知尺寸的画板。两项必须最先定死：

1. **坐标单位换算**。MasterGo 用 px，AI 文档坐标用 pt。两条实现路径二选一：所有坐标乘 0.75（72/96），或建文档时设 px 单位规避（需确认 artboardRect 是否跟随）。实测定死后再写任何落点代码。
2. **Y 轴方向**。MasterGo 原点左上 Y 向下，AI `artboardRect` 原点左下 Y 向上。换算需 `aiTop = pageH - mgY`，画板内节点坐标同步翻转。用已知尺寸画板实测验证。

落点定死后实现：文字、实心形状、快照置入、存 .ai。

### M2 效果与语义

3. 多画板 origin 定位：多份 design.json 各自 origin 汇总到同一文档，还原画布排版。
4. 画板裁剪：`clipsContent` 与 AI artboard 边界行为对照，决定是否走原生裁剪或快照兜底。
5. 渐变向量换算、混合模式枚举对照、描边对齐、投影是否可脚本化。
6. 图片置入定位与嵌入、剪贴组蒙版语义。
7. 失败隔离：单板数据校验失败留空画板并记日志，不终止整份文档。
8. 大文档性能：数十画板、上千 pathItems 集中单文档时 `saveAs` 与快照比对耗时，必要时提供分批模式。
9. ExtendScript 有无原生 JSON、非 ASCII 文件名与 UTF-8（PS 侧 ZIP 坑大概率复现）、`.ai` 保存选项。

以上实测结论写入新文件 `docs/AI-PITFALLS.md`，与 `docs/PS2026-PITFALLS.md` 对齐。

### M3 分发

重跑 `node tools/embed_scripts.js` 注入全部内嵌块，`node tools/embed_scripts.js --check` 校验，README 与包内说明定稿，打包进 design.zip。

## 八、里程碑授权点

M1、M2、M3 各自独立，每阶段完成后单独确认再进入下一阶段。

### M1 落点实测（2026-12-16 已完成，结论见 `docs/AI-PITFALLS.md`）

探针 `illustrator/probe-m1.jsx` v1–v4 跑通，坐标与文字落点全部定死：

- 单位 pt，px×0.75；Y 原点左下向上，`aiTop = pageH_pt − mgY_pt`。
- 多画板 `artboards.add` ✅、中文命名 ✅、`setActiveArtboardIndex` ✅——一文件多画板定位成立。
- 字体走 `app.textFonts.getByName(PostScript 名)`，族名不命中；复用 PS 侧 `FONT_MAP`。
- 颜色须 RGB 文档；`RGBColor` 0–255，MG 浮点×255。
- JSON 无原生，eval 解析。
- 墨迹校正可照搬（`geometricBounds` 对标 MG `absoluteRenderBounds`）。

### M1 实现（2026-12-16 已完成并验收）

`illustrator/rebuild-ai.jsx` 主体跑通，最小模型 `samples/min-model.json` 端到端验证通过：`nodes=2 made=2 fail=0`，输出 `illustrator/outputs/阶段0最小模型.ai`。

解包 PDF 内容流逐值核对落点（全部对上）：

- 画板 MediaBox `0 0 360 180` pt = MG 480×240px ×0.75 ✅。
- 实心形状 `re 30 90 195 -30`、`rg 0.929 0.31 0.278` = MG `(40,120,260,40)`、`#ED4F47` ✅。
- 文字 `15 0 0 15 30 …`、`rg 0.122…` = MG fontSize20px/x40、`#1F1F1F` ✅。
- 行距 `Td 0 -1.5`：PDF 文本矩阵已含 15pt 缩放，实际行距 = 1.5×15 = 22.5pt = `lineHeightByPx 30 × 0.75` ✅，关 autoLeading 后赋 leading 生效。
- 颜色 0.12→0.122、0.28→0.278 的 0.002 偏差系 PDF 导出色值累进，肉眼无差，可接受。

M1 范围限定为文字 / 实心形状 / 多画板建文档 / 存 .ai；**快照置入未纳入本次验证**（最小模型无图片节点），渐变 / 混合模式 / 描边对齐留 M2。

### M2 效果层（2026-12-16 已完成并验收）

`illustrator/rebuild-ai.jsx` 扩到渐变 / 混合模式 / 投影快照兜底 / 保存选项。M2 测试包（`illustrator/design/design.json`：文字 + 水平红蓝渐变 + MULTIPLY/OVERLAY 两图形）端到端跑通：`nodes=4 made=4 fail=0`，输出 `illustrator/outputs/M2效果验证.ai`。

解包 PDF 内容流逐项核对（全部落盘生效）：

- 渐变矩形 `re 30 202.5 225 -45` + `BX /Sh0 sh EX` shading 填充——渐变真生成，非降级纯色 ✅。
- 混合模式 ExtGState `GS0=Normal / GS1=Multiply / GS2=Overlay`；内容流里圆 `/GS1 gs`+`/Fm0 Do`、矩形 `/GS2 gs`+`/Fm1 Do` 各带正确状态切换，全文可搜 `Multiply`/`Overlay` ✅。
- 🔴 关键修正：AI 属性是 `blendingMode` + `BlendModes` 枚举（非 `blendMode`+字符串）。旧写法是往不存在属性赋值，ExtendScript 静默吞掉、文件里只留 `/BM /Normal`；这一坑骗过多轮探针，已固化到 `AI-PITFALLS.md`。
- 画板 `360×270pt` = 480×360px×0.75、文字 15pt@(30,234.3)、`rg 0.122` 回归通过 ✅。

M2 未闭环项（投影快照置入端到端、ICC 弹窗屏蔽、剪贴组落位、渐变方向与 MG handles 数值对拍、大文档性能）已列入 `AI-PITFALLS.md` 末节，不阻断本阶段验收。

### M3 分发（2026-12-16 已完成）

改名与分发链路全部落地：

- 四个脚本对称命名：`photoshop/rebuild-ps.jsx` / `rebuild-ps-one.jsx`、`illustrator/rebuild-ai.jsx` / `rebuild-ai-one.jsx`。新建 AI 单板入口（`#include` 复用主脚本 + `MG_PICK_ONE` 分支）。
- `embed_scripts.js` TARGETS 扩到 5 条（4 脚本 + README.txt）；`ui.html` 占位块同步改名并新增两个 AI 块；zip 打包枚举与文件名数组扩到 5 项；面板文案与导出日志补 AI 分支。
- 用户可见文档同步：`README.md`、`plugin/embed/README.txt`、`samples/README.md`。注释性引用按 4.3 节修正（`pad_layers.js` / `simulate_rebuild.py` / `plugin/main.js` / 两个 PS 脚本头部）。
- 注入完成：`node tools/embed_scripts.js` 五个内嵌块全 SYNC，`--check` 零漂移；全仓代码/数据层已无 `rebuild.jsx` / `rebuild-one.jsx` 旧名。
- 未改（留用户定夺）：`上架材料/插件介绍.md` 的 v1.2 历史发布说明两处旧名；`HANDOFF.md` 历史交接文档、`.workbuddy/memory/` 日志、本文档第四节（改名前的原值记录）。这些属历史记录，改则失真。

🔴 `#include` 在 AI 里的行为仍未实机验证（单板入口依赖），列为验收待办。`design.zip` 由 MasterGo 插件运行时生成（内嵌块已就位），本仓不产出静态 zip。

M1/M2/M3 全部完成。后续按 `AI-PITFALLS.md` 末节未闭环项迭代。

### 真实稿验收与判定层补齐（2026-12-16 已完成）

真实包 `工单详情-已完成`（186 节点）首次经单板入口重建失败：`nodes=186 made=0 fail=54`，全部 `Invalid enumeration value`。根因是真实包 blendMode 100% 为 `PASS_THROUGH`（不在 `BlendModes` 枚举），方括号访问抛错逃逸。修复并补齐 PS 判定层后重跑：`nodes=186 made=43 fail=0`，与 Python 同口径模拟值完全一致；`#include` 单板入口、快照置入（15 处）、投影兜底、ICC 弹窗屏蔽均经真实稿端到端验证。详见 `AI-PITFALLS.md` 真实稿验收节。

### 收起版蒙版修复（2026-12-16 已完成）

收起版 `工单详情-收起`（235 节点）蒙版快照原为整幅 PNG 置入、四角露出方角。`rebuild-ai.jsx` 新增 `clipCornerRadius` / `clipSnapshot`：原图置入 + 同 `clippedBounds` 的圆角矩形剪切路径 + `group.clipped = true`，失败回退原图（`CLIP-FAIL`）。实机 `nodes=235 made=78 fail=0`、`CLIP-OK image 626x315 r=8 clipped=true`，输出 `illustrator/outputs/工单详情-收起.ai`（1031KB）；PDF 内容流已确认圆角路径 `W n` 包住图像 `Do`，用户验收视觉正常。详见 `AI-PITFALLS.md` 收起版验收节。

### 渐变方向修复＋多板/裁剪/性能对拍（2026-12-16 已完成）

- 多板测试包（`illustrator/tests/01-渐变方向`、`02-压力性能`）经主脚本跑通：`9/9`、`263/263 fail=0`，`TIME total=420ms`，输出 `outputs/mastergo-all.ai`（2 页）。画板裁剪天然成立（MediaBox=画板尺寸、越界内容被画板裁剪），无需脚本处理。
- 对拍暴露渐变方向 bug：`item.gradientVector` 与 `GradientColor.angle/length/origin/matrix` 全是假写（不报错不生效）。`applyGradient` 改为 `item.fillColor = gc` 后 `item.rotate(deg, false, false, true, false, Transformation.CENTER)` 只旋转渐变（`rotateGradient()`），`deg = atan2(-dy, dx)`。重跑后 4 个方向 shading 矩阵全部对上。
- TEXT-INK 偏移对账闭环：最终 `Tm.x` = `absoluteRenderBounds.x×0.75` 无残差；dx 为 box 宽与墨迹宽之差的一半，非残差。
- 剩余未闭环仅：描边对齐兜底说明、MG 渐变 handles 不满幅时的跨度精度。详见 `AI-PITFALLS.md`。

### 真实多画板端到端验收（2026-12-16 已完成）

真实双板包（已完成 origin 6717,-633 + 收起 origin 5807,-633）经主脚本跑通：`43/186`、`78/235 fail=0`，`TIME total=3481ms boards=2`，输出 `outputs/mastergo-all.ai` 2 页（MediaBox 562.5×1218.75 / 562.5×1561.5），分页内容统计与各自单板输出完全相同；附产物两份单板 ai。详见 `AI-PITFALLS.md` 真实多画板验收节。

### 图标矢量 SVG 重建（2026-12-16 已完成）

- 插件导出：图标容器与独立 PEN / BOOLEAN 节点额外导出 SVG 至 `design/svg/`，节点记 `vectorSvg`；PNG 快照保持导出作回退，Photoshop 链路不读取 svg/。
- AI 重建：`rebuild-ai.jsx` 新增 SVG 解析器（path M/L/H/V/Q/C/Z、rect、ellipse、linearGradient、clipPath、mask、g 变换），写入原生 PathItem / CompoundPathItem(evenodd) / 渐变；失败整图标回退快照并记 `SVG-FALLBACK`。修掉渐变重名（`gradNameSeq` 后缀）。
- 实机验收：`tests/03-矢量图标`（真实已完成画板导出包）`11 SVG-OK`、无回退，输出 `outputs/矢量图标测试.ai`：图像 15→4、`f*` 0→14、Shading 3。详见 `AI-PITFALLS.md` 图标矢量验收节。

## 投影 LiveEffect 验收（2026-12-16）

- `applyEffect(LiveEffect XML)` 在 AI 30.8.2 生效（probe-shadow 4 用例）。`rebuild-ai.jsx` 接入：`dropShadowXmls` / `shadowBaseIsVector` / `applyDropShadow`，投影节点主体（形状、文字、矢量图标）正常重建后加原生投影，日志 `SHADOW-OK`；主体不可矢量或参数不支持时回退快照 `SHADOW-FALLBACK`，异常 `SHADOW-ERR`。
- `tests/03-矢量图标` 实机：`SHADOW-OK 容器 84`、`SVG-OK icon-返回`、`made=45 fail=0`，输出 `矢量图标测试.ai`（570KB）。解包：图像 `Do` 4→3、`f*` 14→16、Shading 3；渲染对比基线按钮区平均差 2.26/255，无偏移。详见 `AI-PITFALLS.md` 投影 LiveEffect 验收节。
