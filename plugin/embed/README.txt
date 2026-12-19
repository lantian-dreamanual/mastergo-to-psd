MG 转 PSD / AI（重建脚本包）

包内脚本由面板的导出目标决定：只带所选宿主的脚本与说明，需要另一宿主时切换导出目标重新导出。

一、这个文件夹里有什么
@ps  rebuild-ps.jsx       Photoshop：批量重建 design 文件夹下全部画板
@ps  rebuild-ps-one.jsx   Photoshop：重建指定的某一块画板（弹窗中选择该画板的
@ps                       design.json，多画板导出时在 design/ 的画板名子文件夹里）
@ai  rebuild-ai.jsx       Illustrator：批量重建 design 文件夹下全部画板
@ai  rebuild-ai-one.jsx   Illustrator：只重建指定的某一块画板（弹窗中选 design.json）
  design/              画板数据：design.json + img/ + padded/ + svg/
                       （img/ 为逐层 PNG 快照，svg/ 为图标矢量源文件，
                       多画板导出时 design/ 下每块画板一个子文件夹）
  outputs/             重建产物（运行脚本后生成）：.psd / .ai 与重建日志

二、运行重建
@ps  Photoshop 菜单 文件 → 脚本 → 浏览 → 选 rebuild-ps.jsx，
@ps  自动重建 design 文件夹下全部画板，每块画板各自保存为 .psd（不做合并）；
@ps  只要某一块画板，改用 rebuild-ps-one.jsx。
@ai  Illustrator 菜单 文件 → 脚本 → 其他脚本… → 选 rebuild-ai.jsx，
@ai  默认勾选“多画板合并为一个文件”，一次生成单个 .ai，内含全部画板
@ai  （按网格排列，不保留画布上的原始位置）；取消勾选时每块画板各自保存为 .ai；
@ai  只要某一块画板，改用 rebuild-ai-one.jsx。
  也可以把 .jsx 复制进对应软件的脚本目录，之后从菜单直接选择。

  图片内置/外链（面板“图片外链”开关，默认关闭）：
  - 不勾选：图片嵌入 .psd 或 .ai 文件，单文件可独立移动，默认行为。
  - 勾选：文件保存在 outputs/画板名/ 下，图片在该目录的 img/ 子文件夹：
      outputs/
        画板名/
          画板名.psd（或 .ai）
          img/
            图片素材.png ...
    移动时需连同所在文件夹一起移动，单独移动 .psd 或 .ai 会断链。
    Illustrator 合并模式所有画板共用一个文件夹，图片文件名带 b1_ b2_ 等
    板序号前缀；Photoshop 逐板输出，各板图片独立存放、无此前缀。

三、图层命名规则（写在 MasterGo 的组或图层名上）
  - 图标：组名以 icon- 或 icon_ 开头（不区分大小写）。导出页勾选“图标保留
    可编辑”时逐层重建：Illustrator 保留文字层与可编辑路径（可在软件里改节点
    与颜色），Photoshop 置入矢量智能对象；取消勾选后合并为一张位图。
  - 背景：组名以 bg- 或 bg_ 开头（不区分大小写），默认合并为一张位图；导出时
    勾选“背景保留可编辑”后逐层重建。用 bg 命名但实际是矢量的组适用此开关，
    照片类背景仍按图片置入。
  - 其他组：默认逐层重建；后代不含文字和实心形状的纯矢量容器，会自动合并成
    一张位图。

四、多画板合并的使用边界（仅 Illustrator）
@ai  多画板合并仅 Illustrator 支持：勾选后画板按网格排列，总画布受软件限制。
@ai  网格规则：列数取画板数的平方根上取整，每格为最大画板尺寸 + 40px，
@ai  不保留画布上的原始位置。
@ai  建议单次不超过 30 个画板、单板不超过 10000×10000 px、合并后总画布不超过
@ai  16000×16000 px、zip 不超过 100MB；超出请关闭合并改为逐板重建。
@ai  合并模式版本门槛：Illustrator 2020（24.0）及以上；实测 2026（30.8.2），
@ai  低版本未验证。旧版 Illustrator 打开大尺寸画布会缩小 10 倍，故采用归一化
@ai  紧密排布规避大画布。
@ps  Photoshop 始终每块画板各自输出 .psd，不做合并。

五、结果与排查
  - 重建产物保存在解压目录的 outputs 文件夹：Photoshop 每块画板各自保存为
    .psd；Illustrator 默认合并为一个多画板 .ai，取消合并后每块画板各自保存一份 .ai
  - 重建结束后的提示会列出每个文件的完整路径
  - 进度与失败原因日志同样保存在 outputs 文件夹：
@ps  Photoshop：outputs/rebuild-ps.log
@ai  Illustrator：outputs/rebuild-ai.log
@ps  - 缺字体会在 outputs 生成“画板名-fonts.txt”清单，按清单安装字体后重新运行
@ai  - 缺字体会记录在重建日志中，安装字体后重新运行
@ps  - 实测环境：macOS + Photoshop 27.8，其他版本未验证
@ai  - 实测环境：macOS + Illustrator 2026（30.8.2），其他版本未验证
@ps  - 重建结果校验工具 verify-doc.jsx 在 GitHub 仓库，排查问题时使用
