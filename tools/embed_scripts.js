#!/usr/bin/env node
// 内嵌脚本同步：photoshop/*.jsx + illustrator/*.jsx + plugin/embed/README.txt → ui.html 内嵌区（base64）
//
// MG 插件导出的 design.zip 根目录直接带 PS/AI 脚本与说明（见 ui.html result 处理），
// 脚本唯一来源是 photoshop/ 与 illustrator/ 目录——改了这些脚本或
// plugin/embed/README.txt 后必须重新执行本工具，否则社区插件会带过期脚本导出。
//
// 用法：
//   node tools/embed_scripts.js          注入/同步
//   node tools/embed_scripts.js --check  只校验一致性（漂移时 exit 1）

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HTML_PATH = path.join(ROOT, 'plugin', 'ui.html');

// ui.html 内嵌块标记：<script type="text/plain" data-embed="SEL">base64</script>
const TARGETS = [
  { sel: 'rebuild-ps', src: 'photoshop/rebuild-ps.jsx' },
  { sel: 'rebuild-ps-one', src: 'photoshop/rebuild-ps-one.jsx' },
  { sel: 'rebuild-ai', src: 'illustrator/rebuild-ai.jsx' },
  { sel: 'rebuild-ai-one', src: 'illustrator/rebuild-ai-one.jsx' },
  { sel: 'readme', src: 'plugin/embed/README.txt' },
];

const check = process.argv.includes('--check');
const html = fs.readFileSync(HTML_PATH, 'utf8');
let out = html;
let drift = false;

for (const t of TARGETS) {
  const srcPath = path.join(ROOT, t.src);
  if (!fs.existsSync(srcPath)) throw new Error('源文件不存在：' + t.src);
  const b64 = fs.readFileSync(srcPath).toString('base64');

  const openTag = '<script type="text/plain" data-embed="' + t.sel + '">';
  const closeTag = '</script>';
  const start = out.indexOf(openTag);
  if (start < 0) throw new Error('ui.html 缺少内嵌块：' + t.sel + '（需手工补占位块）');
  const contentStart = start + openTag.length;
  const end = out.indexOf(closeTag, contentStart);
  if (end < 0) throw new Error('内嵌块未闭合：' + t.sel);

  const current = out.slice(contentStart, end).replace(/\s+/g, '');
  if (current === b64) {
    console.log('OK    ' + t.sel + ' ← ' + t.src);
    continue;
  }
  if (check) {
    console.log('DRIFT ' + t.sel + ' ← ' + t.src + '（ui.html 内嵌内容与源文件不一致）');
    drift = true;
  } else {
    out = out.slice(0, contentStart) + '\n' + b64 + '\n  ' + out.slice(end);
    console.log('SYNC  ' + t.sel + ' ← ' + t.src + '（' + b64.length + ' bytes base64）');
  }
}

if (drift) {
  console.log('\n存在漂移：请执行 node tools/embed_scripts.js 重新同步');
  process.exit(1);
}
if (!check) {
  fs.writeFileSync(HTML_PATH, out);
  console.log('\nui.html 已更新。');
}
