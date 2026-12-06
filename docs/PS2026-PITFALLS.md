# PS 2026 / ExtendScript / MasterGo 插件 实测踩坑记录

> 全部条目来自本工具开发过程中的真实失败与诊断实验（macOS + Photoshop 27.8 实测）。
> 换环境、换 PS 版本、或遇到「为什么报错」时先查这里。

## ExtendScript / .jsx 通用

- ExtendScript **没有原生 JSON 对象**：用 `eval('(' + text + ')')` 解析，配合插件侧把 JSON 里的非 ASCII 字符转义成 `\uXXXX`（否则 ExtendScript 读文件按系统编码、中文必乱）
- 无 `File.createTempFile`；`textItem.contents` 不是 `content`；`useAutoLeading = false` 必须先于 `leading` 赋值；字体要用 **PostScript 名**（`PingFangSC-Semibold` 等，不是族名）
- 顶层 `var` 只提升声明不提升赋值：运行时才赋值的表（如混合模式映射表）必须放在 `run()` 调用**之前**，放文件尾部时取属性抛「undefined 不是对象」
- AppScript / osascript 驱动 PS 报权限违例 -10004：放弃自动化驱动，校验类脚本由用户手动运行
- 重写像素级脚本时逐行核对位运算：`crc32` 表生成 `c >>> 1` 错写成 `c >>> 0`（无位移=查表全错），PNG CRC 全坏、任何解码器拒解析

## PS 2026（27.8）形状与图层

- **charID 形状创建配方全灭**（`'Mk  '`+`'Shp '`+`'Top '`… 全部场景必失败，新文档同样失败）——形状创建必须用全 stringID 形（`make`+`target`/`using`+`shape`+`rectangle|ellipse`+`pixelsUnit`）
- **智能对象边界读取不可信**：`layer.bounds` / descriptor 返回自我一致但错误的值，读-验-修闭环会收敛到假值。定位一律在 PS 外算好（pad 预定位），PS 内纯 `Plc` 100% 置入零测量
- `strokeStyleAlignment` 键**接受但静默按 CENTER 渲染**：make 成功、无报错、渲染错——描边对齐用几何补偿实现（INSIDE = 路径内缩 w/2 后居中描边）
- `doc.layers` 间歇性失效：同一文档上一轮异常下一轮正常，校验脚本需加 `layerSets+artLayers` 回退路径
- 图层 move API 实测矩阵：`ArtLayer.move(组, PLACEATBEGINNING)` ✅；`ArtLayer.move(x, PLACEBEFORE)` ✅；`LayerSet.move(…, PLACEATBEGINNING)` ❌；`move(doc, …)` ❌；AM move 事件 ❌「常规错误」。组结构靠「就地创建」落实，不靠事后 move；锚点插入用 PLACEBEFORE 会互相推挤反序，PLACEAFTER 才互不推挤
- `PSDSaveOptions` 构造函数不存在，用 `doc.saveAs(file)` 直存
- 大图 `Plc` 自动缩放：图像超画布时 Place 缩到画布内，规则 `min(画布宽/图宽, 画布高/图高, 1)`；`app.preferences.resizeImageDuringPlace=false` 对脚本 Plc **无效**（设成功但不生效），唯一可靠解是确定性反向 `resize(100/fit)`；置入后智能对象边界读数是未提交的自然尺寸，检出不了缩放
- 蒙版/选区操作失败必须 `deselect`——残留活动选区会把后续 Plc 劫持到选区边界

## PS 2026（27.8）混合模式

- 枚举成员名与文档不一致：Color 混合模式成员是 **`BlendMode.COLORBLEND`** 而非 `COLOR`（后者赋值报「无效枚举值」；COLORBLENDMODE/COLORBLEND2 也无效）
- **AM setd 设图层混合模式（`Md `/`BlnM`）在 27.8 全模式报「常规 Photoshop 错误」**：stringID 形与 charID 形、形状层与像素层、Trgt 与 IdRef 引用全试过——DOM 枚举赋值是唯一可用通道

## PS 2026（27.8）图层效果（dropShadow / gradientFill）

- 效果 setd 键名与常见脚本模板不一致：写入用 **`useGlobalAngle` / `localLightingAngle` / `chokeMatte`**（模板常见的 `useGlobalLight` / `angle` / `choke` 键不识别、**静默落默认值**——全局光 90° 正下方，曾致投影位置全错且无任何报错）
- 效果角度约定：90° = 光从正上（影向正下），屏幕偏移 = (−dist·cos a, dist·sin a)；由设计稿 offset 反解 a = `atan2(oy, −ox)`
- 读回效果实存值：DOM `layerEffects.dropShadow` 实测 `undefined`；AM 读回需 `executeActionGet(整图层 ActionReference)` → `getObjectValue('layerEffects')`（`putProperty` 配方报「要求的属性不存在」）。注意 `executeActionGet` 直接收 **ActionReference**，传包着 reference 的 ActionDescriptor 报「非法参数-内部错误」
- dropShadow 描述符实存键集：`enabled,present,showInDialog,mode,color,opacity,useGlobalAngle,localLightingAngle,distance,chokeMatte,blur,noise,antiAlias,transferSpec,layerConceals`
- **渐变效果（gradientFill）setd 配方铁律**（二分探针实证）：
  1. colorStop 的 `Type` 枚举（`Clry`/`UsrS`）**不能省**（缺它报程序错误）
  2. **`gs99` 是 PS 内部存储键，写入必须不带**（读回实存结构会看到它，那是引擎自加的；写入带它报常规错误）
  3. gradient 对象类 `Grdn`、色标类 `Clrt`、透明标类 `TrnS`，全 charID 形式验证通过
  4. 效果级描述符（enabled/present/showInDialog + 混合模式 + 顶层不透明度 + 核心）必须**按类型逐键直写**——「拷贝子描述符统一 `putObject`」会把 unit/enum/bool 键写成对象键，产出坏描述符报「常规 Photoshop 错误-没有其它信息可用」
- 27.8 的 `ActionDescriptor.getType` 报「无效枚举值」**不可用**，要按 getter 盲试（顺序 enum→unit→double→int→string→obj→list→bool；`getBoolean`/`getList` 对数值/枚举会强转成功，必须放最后）

## 蒙版与剪贴

- 位图图层蒙版 AM 配方全灭（`At/Ordn`、`Nw+Usng:Chnl-Chnl-Msk` 两变体均「常规 Photoshop 错误」），走 **PS 原生剪贴蒙版**（底图 + `ArtLayer.grouped=true`，全 DOM 零 AM；`grouped=true` 个别场景静默无效，读回 false 再走 AM `groupEvent`）
- 剪贴底图形状必须走 **alpha 通道**（黑像素不透明也裁不住，灰度图直接 crop 会把形状烙进 RGB）
- PS 组默认「穿透」；要表达设计稿的隔离组语义需显式设 normal，穿透组显式设 PASSTHROUGH，别依赖默认值

## MasterGo 插件 API

- Effect / Paint 的可见性字段是 **`isVisible`**（官方类型定义），不存在 `visible` 字段——读 `e.visible !== false` 恒 true，画布上已禁用的阴影/填充会照常导出（渲染数据与画布不符的根源）
- 渐变 paint 的 `gradientStops` / `gradientHandlePositions`（归一化坐标，Figma 同规范）不导出就丢，PS 端无从渲染
- 节点级可见性用 `node.isVisible`（这个是对的，别混淆）
- `exportAsync` 对零尺寸 bbox（如 0.005px 高的纯描边矢量线）返回非空但缺描边外沿的内容——不能只靠「空字节才重导」判断，须比较 renderBounds 与 bbox 尺寸差
- 节点 opacity=0（visible=true）= 渲染为空，exportAsync 会忠实地产出全透明 PNG——下游置入会报「定界矩形是空的」，导出或重建端都要按 hidden 同等跳过
- 插件沙箱无文件写入能力：ZIP 在 UI 侧（iframe）用纯 JS 打包下载
- PNG chunk IHDR 的 ctype 索引是 `b[off+17]`（不是 off+20）
- 孤立导出（exportAsync）与画布合成的 AA 相位差约 1px：快照边缘会有 ~0.01% 量级 fringe 残差，属方案固有边界，不要试图归零

## ZIP 兼容性

- 文件名按 `charCodeAt & 255` 截断写出的「伪 UTF-8」在 macOS 解压报「错误 79」——含中文的目录名必须真 UTF-8 编码字节 + ZIP 头置 UTF-8 标志（0x0800）
