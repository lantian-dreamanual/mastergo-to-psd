# MasterGo 转 PSD 交付工具

把 MasterGo 设计稿转成 Photoshop 可直接编辑的 PSD。文字保留为文字图层，纯色图形保留为形状图层（圆角/描边/投影/渐变随建），混合模式、容器圆角裁剪、蒙版语义逐像素还原；复杂效果以高清快照置入。

## 使用流程（三步）

```
MasterGo 插件导出 design.zip（自带脚本）  ──►  解压  ──►  PS 里运行包内 rebuild.jsx
（design.json + img/ + padded/ 完整数据包）                      （自动重建全部画板 → PSD）
```

1. **MasterGo 插件**：选中画板（或「当前页面全部画板」），点导出 design.zip。zip 里是完整数据包——`design.json`（节点结构/文字/填充/效果）+ `img/`（逐层 PNG）+ `padded/`（剪贴蒙版底图、覆盖率清单、圆角容器推断），并自带 rebuild.jsx 等重建脚本。面板中「生成形状降级兜底图」日常无需勾选，重建出现形状缺失时勾选重新导出。
2. **解压**：解压出的文件夹里自带 rebuild.jsx 等脚本与 design 画板数据文件夹。
3. **Photoshop**：`文件 > 脚本 > 浏览` → 选择解压出的文件夹里的 `rebuild.jsx`（脚本已随 zip 打包，仓库源文件在 `photoshop/`）。自动探测 `design/` 下全部画板，逐板重建并保存 PSD，日志写 `/tmp/mg_rebuild_progress.txt`。
   - 需要重建指定的某一块画板：改用 `rebuild-one.jsx`（弹文件选择框选择单块 design.json）。

也可以把 `.jsx` 放进 PS 安装目录的 `Presets/Scripts`，之后从菜单直接选。脚本本地运行，不依赖 Creative Cloud 账号。

### 环境要求

- Photoshop：实测环境 **macOS + PS 27.8**；脚本大量规避了该版本的 API 兼容性问题（见 docs/PS2026-PITFALLS.md），其他版本未验证
- 字体：本机需安装设计稿所用字体，缺字时重建会写 `<画板名>-fonts.txt` 清单标注风险
- MasterGo 插件安装：插件社区页 <https://mastergo.com/community/plugin/211840961422950>，客户端内一键安装（本地调试可走 `插件 > 开发者模式`，导入 `plugin/manifest.json`）

## 交付边界

拿到 PSD 后可以改：文案内容、文字与图形颜色、纯色形状位置尺寸、图片移动/缩放/隐藏。

不可改：字号、字体、行距——这三项属于重新排版，请在 MasterGo 里改完重新导出。

## 目录说明

| 路径 | 用途 |
|---|---|
| `plugin/` | MasterGo 插件源码（导出 JSON + 逐层 PNG + pad 剪贴数据包，ZIP 打包） |
| `photoshop/` | `rebuild.jsx`（批量重建）、`rebuild-one.jsx`（单板重建）、`verify-doc.jsx`（校验快照）；`design/` 为画板导出数据（不入库） |
| `tools/` | `pad_layers.js`（pad 合成，node 版——插件已内置同逻辑，此为兜底）、`simulate_rebuild.py`（本地模拟验证）、`gen_blend_test.py` / `gen_shadow_test.py`（合成回归板生成器） |
| `samples/` | 最小模型示例数据 |
| `docs/` | `PS2026-PITFALLS.md`（实测踩坑记录，换环境先查）、文本基线实测结论 |

## 已还原的能力（全部像素级实测）

- 图层组层级（MG parentId → PS LayerSet，z 序一致）、批量多画板导出导入
- 文字层：段落文本 + 基线补偿 + 墨迹自校正（位置与字体度量解耦）、文字渐变
- 纯色形状：圆角、描边（对齐用几何补偿）、投影（混合模式 + 角度）
- 渐变：形状填充、描边、文字渐变叠加（MG stops/handles → PS 线性渐变）
- 混合模式：图层 16 模式 + 阴影 16 模式，像素级符合 W3C 混合公式（回归板实测 21/21、68/68 PASS）
- 容器裁剪：clipsContent 交集 + 圆角容器推断（MG 渲染真值判定）→ PS 原生剪贴蒙版
- 蒙版语义、图标/背景合并、布尔运算快照、字体清单落盘

## 已知边界

- 个别长文本墨迹残差 ≤4px（AA 带内）；图层样式对话框里描边位置显示「居中」（几何补偿实际生效）；PLUS_DARKER/PLUS_LIGHTER 混合模式降级 normal（PS 无对应模式，有日志）
- 带旋转图层与超大稿（数百节点）未在实稿大规模验证，首次使用留意快照比对

详细文档与 FAQ：dreamanual.com/mg2psd
