# 阶段 0 最小模型

`min-model.json` 是手写的示例数据，结构与插件真实导出一致。它对应 HANDOFF 第 5 节的测试输入：20px 字号、1.5 倍行高、两行文字，下方 40px 处一个纯色矩形。

## 用真实导出替换

1. 在 MasterGo 里按 HANDOFF 第 5 节做最小模型：一个文本节点，20px 字号、1.5 倍行高、两行文字，旁边放一个矩形作间距参照。
2. 选中文本节点和矩形，运行插件。
3. 浏览器下载 `design.json`，把它复制到本目录，重命名为 `min-model-real.json`。
4. 在 PS 里运行 `rebuild-ps.jsx`，选中 `min-model-real.json`；或在 AI 里运行 `rebuild-ai.jsx`。

手写的 `min-model.json` 保留作格式参照。实测记录写进 `docs/text-baseline-test.md`。

## 字段说明

| 字段 | 来源 | 用途 |
|---|---|---|
| `absoluteBoundingBox` | MasterGo API | PS 图层定位，相对页面左上角 |
| `absoluteRenderBounds` | MasterGo API | 含阴影和外描边的渲染边界，坐标对齐时作参照 |
| `text.segments[].lineHeightByPx` | MasterGo API | 段落文本行距的像素值，优先于 lineHeight 比例 |
| `text.segments[].fontName` | MasterGo API | 字体族与字重，PS 端做名称映射 |
| `text.segments[].fills` | MasterGo API | 文字颜色 |
| `imageDataUri` | 插件 `exportAsync` | 栅格图层与复杂效果的图片数据 |
| `baselinePngDataUri` | 插件导出整页 | 视觉基准，叠在 PSD 顶层供目视比对 |
