// pad_layers.js — 把每层 PNG 合成到整幅画布尺寸的透明图上，位置取 renderBounds/bbox
// 产出 <画板目录>/padded/NN.png，供 rebuild-ps.jsx 直接 Plc（零缩放零平移）
// 入口：参数目录自身含 design.json → 单画板模式；否则遍历一级子目录中
// 含 design.json 的目录（多画板批量，每个画板独立 padded/ 与 manifest）
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// 当前画板的画布尺寸与基准图（paste/fillTruthScore 使用，processRoot 每板重设）
let W = 0, H = 0;
let baseImg = null;

function decodePNG(buf) {
  let off = 8, idat = [], w, h, ctype;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off), type = buf.slice(off + 4, off + 8).toString('ascii');
    if (type === 'IHDR') { w = buf.readUInt32BE(off + 8); h = buf.readUInt32BE(off + 12); ctype = buf[off + 17]; }
    if (type === 'IDAT') idat.push(buf.slice(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const ch = ctype === 6 ? 4 : 3;
  const out = Buffer.alloc(w * h * 4);
  let pos = 0; const prev = Buffer.alloc(w * ch);
  for (let y = 0; y < h; y++) {
    const ft = raw[pos++]; const line = raw.slice(pos, pos + w * ch); pos += w * ch;
    const cur = Buffer.alloc(w * ch);
    for (let x = 0; x < w * ch; x++) {
      const a = x >= ch ? cur[x - ch] : 0, bb = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (ft === 1) v += a; else if (ft === 2) v += bb; else if (ft === 3) v += Math.floor((a + bb) / 2);
      else if (ft === 4) { const pp = a + bb - c, pa = Math.abs(pp - a), pb = Math.abs(pp - bb), pc = Math.abs(pp - c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? bb : c); }
      cur[x] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      out[(y * w + x) * 4] = cur[x * ch]; out[(y * w + x) * 4 + 1] = cur[x * ch + 1]; out[(y * w + x) * 4 + 2] = cur[x * ch + 2];
      out[(y * w + x) * 4 + 3] = ch === 4 ? cur[x * ch + 3] : 255;
    }
    cur.copy(prev);
  }
  return { w, h, data: out };
}

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = [];
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function encodePNG(rgba, w, h) {
  // filter 0 每行
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  function chunk(type, data) {
    // 布局：长度(4) + 类型(4) + 数据(len) + CRC(4) = 12 + len
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, 'ascii');
    data.copy(b, 8);
    b.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 8 + data.length);
    return b;
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))
  ]);
}

function rotate90(img) {
  const out = Buffer.alloc(img.w * img.h * 4);
  const { w, h, data } = img;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const si = (y * w + x) * 4, di = (x * h + (h - 1 - y)) * 4;
    out[di] = data[si]; out[di + 1] = data[si + 1]; out[di + 2] = data[si + 2]; out[di + 3] = data[si + 3];
  }
  return { w: h, h: w, data: out };
}

function paste(canvas, img, dx, dy) {
  for (let y = 0; y < img.h; y++) {
    const ty = dy + y;
    if (ty < 0 || ty >= H) continue;
    for (let x = 0; x < img.w; x++) {
      const tx = dx + x;
      if (tx < 0 || tx >= W) continue;
      const si = (y * img.w + x) * 4, di = (ty * W + tx) * 4;
      const sa = img.data[si + 3] / 255;
      if (sa <= 0) continue;
      const da = canvas.data[di + 3] / 255;
      const oa = sa + da * (1 - sa);
      for (let k = 0; k < 3; k++) {
        canvas.data[di + k] = Math.round((img.data[si + k] * sa + canvas.data[di + k] * da * (1 - sa)) / oa);
      }
      canvas.data[di + 3] = Math.round(oa * 255);
    }
  }
}

const near = (a, b, tol) => a != null && Math.abs(a - b) <= tol;

// 像素 (px,py) 在圆角矩形内的覆盖率（ss×ss 超采样抗锯齿）。r<=0 退化为矩形。
// 用于蒙版图 M{i}.png：可见区域 = 所有 clipsContent 祖先圆角矩形的逐像素交集
function roundedRectCov(px, py, rect, r, ss) {
  if (r <= 0) {
    return (px >= rect.x && px < rect.x + rect.width &&
            py >= rect.y && py < rect.y + rect.height) ? 1 : 0;
  }
  const cx0 = rect.x + r, cy0 = rect.y + r;
  const cx1 = rect.x + rect.width - r, cy1 = rect.y + rect.height - r;
  let hit = 0;
  for (let iy = 0; iy < ss; iy++) {
    const sy = py + (iy + 0.5) / ss;
    for (let ix = 0; ix < ss; ix++) {
      const sx = px + (ix + 0.5) / ss;
      const dx = sx < cx0 ? cx0 - sx : (sx > cx1 ? sx - cx1 : 0);
      const dy = sy < cy0 ? cy0 - sy : (sy > cy1 ? sy - cy1 : 0);
      if (dx * dx + dy * dy <= r * r) hit++;
    }
  }
  return hit / (ss * ss);
}

function processRoot(ROOT) {
  const OUT = path.join(ROOT, 'padded');
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'design.json'), 'utf8'));
  W = d.page.width; H = d.page.height;
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT);

  let placed = 0, rotated = 0, noImage = 0;

  // baseline 直接复制（已是整幅），同时解码用于填充真实性判别
  fs.copyFileSync(path.join(ROOT, 'img/baseline.png'), path.join(OUT, 'baseline.png'));
  baseImg = decodePNG(fs.readFileSync(path.join(ROOT, 'img/baseline.png')));

  const manifest = {};
  const clipExtras = {};

  // 圆角裁剪容器推断（2026-12-07）：插件只对 clipsContent=true 的 FRAME 算
  // clippedBounds；MG 对带圆角且实际裁剪的 INSTANCE/COMPONENT（clipsContent
  // 字段缺失）同样裁剪子内容——我的板 banner（容器29 r=36）实测：容器自身
  // 快照四角透明（圆角已烘进快照）而子图层快照直角，重建后被盖成直角。
  // 判定证据 = 容器自身快照，两个条件同时成立：
  //   ① 快照为 bbox 尺寸（未裁剪且有溢出子内容时 rb 会大于 bbox，尺寸对不上）
  //   ② 四角 alpha 全部 <128（圆角烘进快照；若子内容盖到角落必不透明）
  // ⇒ MG 裁剪该容器，其子孙图节点按圆角矩形交集走与 clippedBounds 相同的
  // R/C/M 管线（rebuild 端经 padded/clip-extras.json 挂剪贴蒙版）
  const byIdPad = {};
  d.nodes.forEach(x => { byIdPad[x.id] = x; });
  const roundClip = {};
  const pngCache = {};
  const loadImg = n => {
    if (!n.imagePath) return null;
    if (!(n.imagePath in pngCache)) {
      try { pngCache[n.imagePath] = decodePNG(fs.readFileSync(path.join(ROOT, n.imagePath))); }
      catch (e) { pngCache[n.imagePath] = null; }
    }
    return pngCache[n.imagePath];
  };
  d.nodes.forEach(n => {
    if (!(n.cornerRadius > 0) || !n.visible || !n.absoluteBoundingBox) return;
    const cimg = loadImg(n);
    if (!cimg || cimg.w < 2 || cimg.h < 2) return;
    const b = n.absoluteBoundingBox;
    // 条件①：快照 bbox 尺寸（2px 容差）
    if (!near(cimg.w, b.width, 2) || !near(cimg.h, b.height, 2)) return;
    // 条件②：四角 alpha 全部明显透明
    const w1 = cimg.w - 1, h1 = (cimg.h - 1) * cimg.w;
    const corners = [cimg.data[3], cimg.data[w1 * 4 + 3], cimg.data[h1 * 4 + 3], cimg.data[(h1 + w1) * 4 + 3]];
    if (Math.max(corners[0], corners[1], corners[2], corners[3]) < 128) {
      roundClip[n.id] = true;
    }
  });

  // 纯色填充真实性判别（仅容器）：JSON 填充与 MasterGo 实际渲染存在不符
  // （卡片白填充真实渲染、胶囊白填充实际没渲染，二者 JSON 都是白色
  // opacity 1），唯一可信地面真值是基准图。方法：bbox 内取网格样点（节点
  // 快照 alpha<8，即子内容未覆盖处），比较「填充色假说」与「背景色假说」
  // 对基准图像素的解释误差，返回支持填充假说的样点比例。
  // fill<0.5 → rebuild 跳过该容器的形状重建，由子节点承担视觉。
  function fillTruthScore(n, b, nodeImg, nodeBox) {
    const vis = (n.fills || []).filter(f => f.visible !== false && f.type === 'SOLID');
    if (!vis.length || !b || b.width <= 0 || b.height <= 0) return null;
    const f = vis[0];
    const o = (typeof f.opacity === 'number' ? f.opacity : 1) *
      (f.color && typeof f.color.a === 'number' ? f.color.a : 1);
    const fr = [f.color.r * 255, f.color.g * 255, f.color.b * 255];
    // 背景色估计：bbox 外扩 6px 的环形区域基准图均值
    const gx0 = Math.max(0, Math.round(b.x - 6)), gy0 = Math.max(0, Math.round(b.y - 6));
    const gx1 = Math.min(W, Math.round(b.x + b.width + 6)), gy1 = Math.min(H, Math.round(b.y + b.height + 6));
    let sr = 0, sg = 0, sb = 0, sc = 0;
    for (let y = gy0; y < gy1; y++) {
      for (let x = gx0; x < gx1; x++) {
        const inBox = x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height;
        if (inBox) continue;
        const di = (y * W + x) * 4;
        sr += baseImg.data[di]; sg += baseImg.data[di + 1]; sb += baseImg.data[di + 2]; sc++;
      }
    }
    if (!sc) return null;
    const bg = [sr / sc, sg / sc, sb / sc];
    const expect1 = [o * fr[0] + (1 - o) * bg[0], o * fr[1] + (1 - o) * bg[1], o * fr[2] + (1 - o) * bg[2]];
    // 网格样点投票
    const step = Math.max(3, Math.round(Math.min(b.width, b.height) / 10));
    let votes = 0, total = 0;
    const nx0 = Math.max(0, Math.round(b.x)), ny0 = Math.max(0, Math.round(b.y));
    const nx1 = Math.min(W, Math.round(b.x + b.width)), ny1 = Math.min(H, Math.round(b.y + b.height));
    for (let y = ny0 + step; y < ny1; y += step) {
      for (let x = nx0 + step; x < nx1; x += step) {
        // 子内容已覆盖处不投票（用节点快照 alpha 判断）
        const ix = x - Math.round(nodeBox.x), iy = y - Math.round(nodeBox.y);
        if (nodeImg && ix >= 0 && iy >= 0 && ix < nodeImg.w && iy < nodeImg.h) {
          if (nodeImg.data[(iy * nodeImg.w + ix) * 4 + 3] > 8) continue;
        }
        const di = (y * W + x) * 4;
        const pr = baseImg.data[di], pg = baseImg.data[di + 1], pb = baseImg.data[di + 2];
        const e1 = Math.abs(pr - expect1[0]) + Math.abs(pg - expect1[1]) + Math.abs(pb - expect1[2]);
        const e2 = Math.abs(pr - bg[0]) + Math.abs(pg - bg[1]) + Math.abs(pb - bg[2]);
        total++;
        if (e1 < e2) votes++;
      }
    }
    return total ? +(votes / total).toFixed(3) : 1;
  }

  d.nodes.forEach((n, i) => {
    if (!n.imagePath) { noImage++; return; }
    const buf = fs.readFileSync(path.join(ROOT, n.imagePath));
    let img = decodePNG(buf);
    const b = n.absoluteBoundingBox, rb = n.absoluteRenderBounds;
    let box = null;
    if (rb && near(img.w, rb.width, 2) && near(img.h, rb.height, 2)) box = rb;
    else if (b && near(img.w, b.width, 2) && near(img.h, b.height, 2)) box = b;
    else {
      // 尺寸都不匹配：先试旋转 90°
      img = rotate90(img); rotated++;
      if (rb && near(img.w, rb.width, 2) && near(img.h, rb.height, 2)) box = rb;
      else if (b && near(img.w, b.width, 2) && near(img.h, b.height, 2)) box = b;
      else {
        // 兜底：居中放置（不缩放）。中心优先 renderBounds——bbox 对旋转/
        // 零尺寸节点是退化框（-45° 直线实测 bbox 294×0、rb 216×216），
        // rb 是 MasterGo 官方渲染边界、与基准图吻合
        img = rotate90(img); rotated--; // 转回去，保持原样
        const c = (rb && rb.width > 0 && rb.height > 0)
          ? { x: rb.x + rb.width / 2, y: rb.y + rb.height / 2 }
          : (b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : { x: W / 2, y: H / 2 });
        box = { x: c.x - img.w / 2, y: c.y - img.h / 2 };
      }
    }
    // 覆盖率（调试参考）+ 填充真实性得分（rebuild 闸门用）
    if (b) {
      const x0 = Math.max(0, Math.round(box.x)), y0 = Math.max(0, Math.round(box.y));
      const x1 = Math.min(W, Math.round(box.x + img.w)), y1 = Math.min(H, Math.round(box.y + img.h));
      let opaque = 0, area = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          area++;
          if (img.data[((y - y0) * img.w + (x - x0)) * 4 + 3] > 8) opaque++;
        }
      }
      manifest[i] = {
        cov: area ? +(opaque / area).toFixed(3) : 1,
        fill: fillTruthScore(n, b, img, box)
      };
    }
    const canvas = { w: W, h: H, data: Buffer.alloc(W * H * 4) };
    paste(canvas, img, Math.round(box.x), Math.round(box.y));

    // 容器裁剪：插件 computeClippedBounds 已把「渲染矩形 ∩ clipsContent 祖先」
    // 写进 clippedBounds（MasterGo rb 不含容器裁剪，地图 image 952×698 实际
    // 只显示 626×315）。裁剪区外像素置零 + 产出紧裁剪 PNG C{i}.png
    //（尺寸=clippedBounds），rebuild 按 clippedBounds tight 落位（智能对象
    // 边界=裁剪区域，与用户要求的图标边界语义一致）
    // 圆角容器推断补充：clipsContent 缺失但快照证明 MG 实际裁剪的容器
    // （roundClip）同样参与交集；推断出的裁剪写进 clip-extras.json 供
    // rebuild 挂剪贴蒙版（design.json 本身不改，保持插件导出原样）
    const rclips = [];
    {
      let cur = n.parentId ? byIdPad[n.parentId] : null;
      let g = 0;
      while (cur && g++ < 200) {
        if (roundClip[cur.id]) rclips.push(cur);
        cur = cur.parentId ? byIdPad[cur.parentId] : null;
      }
    }
    let cb = n.clippedBounds || null;
    if (!cb && rclips.length) {
      let rect = { x: box.x, y: box.y, width: img.w, height: img.h };
      for (const c of rclips) {
        const cr = c.absoluteBoundingBox;
        const x1 = Math.max(rect.x, cr.x), y1 = Math.max(rect.y, cr.y);
        const x2 = Math.min(rect.x + rect.width, cr.x + cr.width);
        const y2 = Math.min(rect.y + rect.height, cr.y + cr.height);
        rect = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
      }
      if (rect.width > 0 && rect.height > 0) {
        // 节点矩形 9×9 采样点对该圆角矩形链的覆盖率，明显被裁才写
        //（子内容完全在圆角矩形内部时不产出无谓的 R/C）
        let minCov = 1;
        for (let sy = 0; sy <= 8 && minCov >= 0.98; sy++) {
          for (let sx = 0; sx <= 8 && minCov >= 0.98; sx++) {
            const px = rect.x + rect.width * sx / 8;
            const py = rect.y + rect.height * sy / 8;
            let cov = 1;
            for (const c of rclips) {
              cov *= roundedRectCov(px, py, c.absoluteBoundingBox, c.cornerRadius || 0, 3);
              if (cov < minCov) minCov = cov;
            }
          }
        }
        if (minCov < 0.98) {
          cb = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
          clipExtras[i] = cb;
        }
      }
    }
    if (cb) {
      const cx0 = Math.max(0, Math.round(cb.x)), cy0 = Math.max(0, Math.round(cb.y));
      const cx1 = Math.min(W, Math.round(cb.x + cb.width)), cy1 = Math.min(H, Math.round(cb.y + cb.height));
      for (let y = 0; y < H; y++) {
        const rowOut = y < cy0 || y >= cy1;
        if (!rowOut) continue;
        for (let x = 0; x < W; x++) canvas.data[(y * W + x) * 4 + 3] = 0;
      }
      for (let y = cy0; y < cy1; y++) {
        for (let x = 0; x < W; x++) {
          if (x < cx0 || x >= cx1) canvas.data[(y * W + x) * 4 + 3] = 0;
        }
      }
      const cw = cx1 - cx0, ch = cy1 - cy0;
      if (cw > 0 && ch > 0) {
        const crop = Buffer.alloc(cw * ch * 4);
        for (let y = 0; y < ch; y++) {
          canvas.data.copy(crop, y * cw * 4, ((cy0 + y) * W + cx0) * 4, ((cy0 + y) * W + cx1) * 4);
        }
        fs.writeFileSync(path.join(OUT, 'C' + i + '.png'), encodePNG(crop, cw, ch));
      }

      // 蒙版图 M{i}.png（画布尺寸，白=可见 黑=裁剪）：可见区域 = 所有
      // clipsContent 祖先圆角矩形的逐像素交集（含圆角，MasterGo 容器圆角
      // 随蒙版保留）。clipsContent 缺失但快照证实的圆角裁剪容器（roundClip）
      // 同样参与交集（两者可能重叠，按 id 去重避免重复乘覆盖）。
      // R{i}.png = M{i} 裁到 clippedBounds 的紧形（白=可见 透明=裁剪），
      // 作为 PS 原生剪贴蒙版的底图层（rebuild：R 置入 → 移到原图正下方 →
      // 原图层 grouped=true）。AM 位图蒙版配方三轮全灭，剪贴蒙版全 DOM
      // 零 AM（2026-12-05 定案）；智能对象内容 = 完整原图（M 只用于派生 R）
      const clips = [];
      const seenClips = {};
      let cur2 = n.parentId ? byIdPad[n.parentId] : null;
      let guardM = 0;
      while (cur2 && guardM++ < 200) {
        if ((cur2.clipsContent || roundClip[cur2.id]) && cur2.absoluteBoundingBox && !seenClips[cur2.id]) {
          seenClips[cur2.id] = true;
          clips.push(cur2);
        }
        cur2 = cur2.parentId ? byIdPad[cur2.parentId] : null;
      }
      if (clips.length) {
        const SS = 3;
        const mask = Buffer.alloc(W * H * 4);
        for (let my = 0; my < H; my++) {
          for (let mx = 0; mx < W; mx++) {
            let cov = 1;
            for (let ci = 0; ci < clips.length && cov > 0; ci++) {
              const cRect = clips[ci].absoluteBoundingBox;
              cov *= roundedRectCov(mx, my, cRect, clips[ci].cornerRadius || 0, SS);
            }
            const v = Math.round(cov * 255);
            const di = (my * W + mx) * 4;
            mask[di] = v; mask[di + 1] = v; mask[di + 2] = v; mask[di + 3] = 255;
          }
        }
        fs.writeFileSync(path.join(OUT, 'M' + i + '.png'), encodePNG(mask, W, H));
        // R{i}.png：蒙版紧裁剪（尺寸=clippedBounds），剪贴蒙版底图。
        // 剪贴蒙版按「不透明像素」裁内容，形状必须走 alpha 通道：
        // rgb=白、alpha=蒙版亮度（黑=透明裁掉、白=不透明保留，AA 随 alpha）
        if (cw > 0 && ch > 0) {
          const rCrop = Buffer.alloc(cw * ch * 4);
          for (let ry = 0; ry < ch; ry++) {
            for (let rx = 0; rx < cw; rx++) {
              const mi = ((cy0 + ry) * W + (cx0 + rx)) * 4;
              const ri = (ry * cw + rx) * 4;
              rCrop[ri] = 255; rCrop[ri + 1] = 255; rCrop[ri + 2] = 255;
              rCrop[ri + 3] = mask[mi];
            }
          }
          fs.writeFileSync(path.join(OUT, 'R' + i + '.png'), encodePNG(rCrop, cw, ch));
        }
      }
    }
    fs.writeFileSync(path.join(OUT, 'L' + i + '.png'), encodePNG(canvas.data, W, H));
    placed++;
  });

  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest));
  // 圆角容器推断出的裁剪（节点 idx → clippedBounds）；无推断时也不写文件，
  // rebuild 按文件存在与否合并
  if (Object.keys(clipExtras).length) {
    fs.writeFileSync(path.join(OUT, 'clip-extras.json'), JSON.stringify(clipExtras));
  }

  console.log('[' + ROOT + ']');
  console.log('  画布', W + 'x' + H, '| 有图节点', placed, '| 无图节点', noImage, '| 旋转90°', rotated);
  console.log('  输出目录', OUT);
}

const arg = process.argv[2] || '/Users/lantian/Downloads/design';
if (fs.existsSync(path.join(arg, 'design.json'))) {
  processRoot(arg);
} else {
  const subs = fs.readdirSync(arg, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => path.join(arg, e.name))
    .filter(p => fs.existsSync(path.join(p, 'design.json')));
  if (!subs.length) {
    console.error('未找到 design.json（' + arg + ' 自身或一级子目录均无）');
    process.exit(1);
  }
  subs.forEach(processRoot);
  console.log('共处理 ' + subs.length + ' 个画板目录');
}
