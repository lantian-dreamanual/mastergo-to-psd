MG 转 PSD（Photoshop 脚本包）

一、这个文件夹里有什么
  rebuild.jsx      批量重建 design 文件夹下全部画板
  rebuild-one.jsx  重建指定的某一块画板（弹窗中选择该画板的 design.json，
                   多画板导出时在 design/ 的画板名子文件夹里）
  design/          画板数据：design.json + img/ + padded/
                   （多画板导出时，design/ 下每块画板一个子文件夹）

二、运行重建
  Photoshop → 文件 → 脚本 → 浏览 → 选择本文件夹里的 rebuild.jsx，
  自动重建 design 文件夹下全部画板，逐板保存 PSD。
  需要重建指定的某一块画板时，改用 rebuild-one.jsx。
  也可以把 .jsx 复制进 Photoshop 安装目录的 Presets/Scripts，
  之后从“文件 > 脚本”菜单直接选择。

三、结果与排查
  - PSD 保存脚本同级目录，文件名与画板名一致
  - 进度与失败原因日志：/tmp/mg_rebuild_progress.txt
  - 缺字体会生成“画板名-fonts.txt”清单，按清单安装字体后重新运行
  - 重建结果校验工具 verify-doc.jsx 在 GitHub 仓库，排查问题时使用
