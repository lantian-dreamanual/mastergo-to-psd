#target illustrator

// rebuild-ai-one.jsx — 单画板重建：弹文件选择框挑一块板的 design.json，
// 复用 rebuild-ai.jsx 全部管线（#include 同目录文件）。
// 适用：只需重建指定的某一块画板，产出只含一个画板的 .ai。
// 重建全部画板请直接运行 rebuild-ai.jsx（一文件多画板）。
var MG_PICK_ONE = true;
#include 'rebuild-ai.jsx'
