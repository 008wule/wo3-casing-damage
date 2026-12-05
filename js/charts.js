/* 二维可视化：展开图（Canvas，高性能）+ 指定深度截面（ECharts）。 */
import { H, W, WINDOW_M, DZ, DTH } from './simulator.js';

const HEAT_DT = [
  [0.0, [15, 59, 63]],
  [0.22, [27, 145, 138]],
  [0.45, [150, 205, 90]],
  [0.62, [232, 196, 74]],
  [0.8, [246, 144, 35]],
  [1.0, [232, 68, 46]],
];
const HEAT_DR = [
  [0.0, [38, 96, 190]],
  [0.35, [24, 74, 120]],
  [0.5, [16, 48, 55]],
  [0.65, [120, 82, 60]],
  [0.85, [232, 140, 50]],
  [1.0, [240, 70, 50]],
];

function lerpStops(stops, t) {
  t = Math.min(1, Math.max(0, t));
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      const k = (t - t0) / (t1 - t0 || 1);
      return [c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k];
    }
  }
  return stops[stops.length - 1][1];
}

export function colorOf(value, channel) {
  if (channel === 'cam') {
    const t = Math.min(1, Math.max(0, value));
    return lerpStops([[0, [8, 19, 29]], [0.25, [16, 80, 130]], [0.55, [37, 194, 240]], [0.8, [220, 230, 100]], [1, [255, 120, 45]]], t);
  }
  if (channel === 'dt') {
    const t = Math.min(1, Math.max(0, -value / 3.2)); // 壁厚损失越大越红
    return lerpStops(HEAT_DT, t);
  }
  const t = Math.min(1, Math.max(0, (value + 3.2) / 6.4));
  return lerpStops(HEAT_DR, t);
}

/** 把网格画到 canvas（使用离屏 ImageData 放大，保持像素边界清晰）。 */
export function drawHeatmap(canvas, args) {
  const { dr, dt, channel, mask, trueMask, highlightRow, showMask = true, showTruth = false } = args;
  const view = clampView(args.view || { r0: 0, r1: 1, c0: 0, c1: 1 });
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 300;
  const cssH = canvas.clientHeight || 460;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  ctx.fillStyle = '#08131d';
  ctx.fillRect(0, 0, cssW, cssH);

  const padL = 50, padR = 12, padT = 10, padB = 38;
  const bw = cssW - padL - padR, bh = cssH - padT - padB;
  const imgW = Math.max(60, bw), imgH = Math.max(60, bh);

  const off = document.createElement('canvas');
  off.width = W; off.height = H;
  const octx = off.getContext('2d');
  const img = octx.createImageData(W, H);
  const data = channel === 'cam' ? (args.explanation || dr) : channel === 'dt' ? dt : dr;
  for (let i = 0; i < H; i++) {
    for (let j = 0; j < W; j++) {
      const [r, g, b] = colorOf(data[i * W + j], channel);
      const p = (i * W + j) * 4;
      img.data[p] = r; img.data[p + 1] = g; img.data[p + 2] = b; img.data[p + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);

  const sx = view.c0 * W, sy = view.r0 * H;
  const sw = Math.max(2, (view.c1 - view.c0) * W), sh = Math.max(2, (view.r1 - view.r0) * H);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, sx, sy, sw, sh, padL, padT, imgW, imgH);

  const toX = (col) => padL + ((col - sx) / sw) * imgW;
  const toY = (row) => padT + ((row - sy) / sh) * imgH;

  // 深度刻度
  ctx.strokeStyle = 'rgba(150,180,200,.25)';
  ctx.fillStyle = '#8fa5bb';
  ctx.font = '11px ui-monospace, Consolas, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const ticks = 5;
  const z0 = (args.window ? args.window[0] : 0) + view.r0 * (args.window ? args.window[1] - args.window[0] : WINDOW_M);
  const z1 = (args.window ? args.window[0] : 0) + view.r1 * (args.window ? args.window[1] - args.window[0] : WINDOW_M);
  for (let k = 0; k < ticks; k++) {
    const frac = k / (ticks - 1);
    const y = padT + frac * imgH;
    ctx.beginPath(); ctx.moveTo(padL - 4, y); ctx.lineTo(padL, y); ctx.stroke();
    ctx.fillText((z0 + frac * (z1 - z0)).toFixed(view.r1 - view.r0 < 0.12 ? 2 : 0), padL - 8, y);
  }
  if (view.r1 - view.r0 < 0.999) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(37,194,240,.8)';
    ctx.fillText('放大视图', padL + imgW / 2, padT + 12);
    ctx.restore();
  }

  // 周向刻度
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let k = 0; k <= 4; k++) {
    const frac = k / 4;
    const x = padL + frac * imgW;
    ctx.beginPath(); ctx.moveTo(x, padT + imgH); ctx.lineTo(x, padT + imgH + 3); ctx.stroke();
    ctx.textAlign = k === 0 ? 'left' : k === 4 ? 'right' : 'center';
    const ang = (view.c0 + frac * (view.c1 - view.c0)) * 360;
    ctx.fillText(`${ang.toFixed(0)}°`, x + (k === 0 ? 2 : k === 4 ? -2 : 0), padT + imgH + 5);
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(143,165,187,.75)';
  ctx.fillText('周向角度 0–360°', padL + imgW / 2, padT + imgH + 16);

  const rectFor = (i0, i1, j0, j1, color, dash) => {
    const x0 = Math.max(padL, toX(j0)), x1 = Math.min(padL + imgW, toX(j1 + 1));
    const y0 = Math.max(padT, toY(i0)), y1 = Math.min(padT + imgH, toY(i1 + 1));
    if (x1 <= x0 || y1 <= y0) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.setLineDash(dash);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.restore();
  };

  if (showTruth && trueMask) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,.5)';
    ctx.setLineDash([2, 3]);
    const i0 = Math.floor(sy), i1 = Math.ceil(sy + sh);
    const j0 = Math.floor(sx), j1 = Math.ceil(sx + sw);
    for (let i = Math.max(0, i0); i < Math.min(H, i1); i++)
      for (let j = 0; j < W; j++)
        if (trueMask[i * W + j] && (i === 0 || !trueMask[(i - 1) * W + j] || i === H - 1 || !trueMask[(i + 1) * W + j] || !trueMask[i * W + ((j + 1) % W)] || !trueMask[i * W + ((j - 1 + W) % W)]))
          ctx.strokeRect(toX(j), toY(i), imgW / sw, imgH / sh);
    ctx.restore();
  }

  if (showMask && mask) {
    for (const r of args.regions || []) {
      if (r.jMin <= r.jMax) rectFor(r.iMin, r.iMax, r.jMin, r.jMax, '#ff8a3d', [5, 4]);
      else {
        rectFor(r.iMin, r.iMax, r.jMin, W - 1, '#ff8a3d', [5, 4]);
        rectFor(r.iMin, r.iMax, 0, r.jMax, '#ff8a3d', [5, 4]);
      }
    }
  }

  if (typeof highlightRow === 'number' && highlightRow >= 0) {
    const y = toY(highlightRow);
    if (y >= padT && y <= padT + imgH) {
      ctx.save();
      ctx.strokeStyle = '#25c2f0';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(padL, y); ctx.lineTo(padL + imgW, y);
      ctx.stroke();
      ctx.restore();
    }
  }

  canvas._geom = { padL, padT, imgW, imgH };
  canvas._view = view;
}

export function clampView(v) {
  let w = Math.min(1, Math.max(0.03, v.c1 - v.c0));
  let h = Math.min(1, Math.max(0.03, v.r1 - v.r0));
  let c0 = Math.min(1 - w, Math.max(0, v.c0));
  let r0 = Math.min(1 - h, Math.max(0, v.r0));
  return { c0, c1: c0 + w, r0, r1: r0 + h };
}

/** 以画布内相对位置 (fx, fy) 为中心缩放 */
export function zoomAt(view, fx, fy, factor) {
  const v = clampView(view);
  const w = (v.c1 - v.c0) * factor, h = (v.r1 - v.r0) * factor;
  const cx = v.c0 + (v.c1 - v.c0) * fx, cy = v.r0 + (v.r1 - v.r0) * fy;
  return clampView({ c0: cx - w * fx, c1: cx + w * (1 - fx), r0: cy - h * fy, r1: cy + h * (1 - fy) });
}

/** 平移到损伤区域并留出边距 */
export function viewOfRegion(region, margin = 0.55) {
  if (!region) return { r0: 0, r1: 1, c0: 0, c1: 1 };
  const h = Math.max(0.08, (region.iMax - region.iMin + 1) / H);
  const w = Math.max(0.08, (region.jMax - region.jMin + 1) / W);
  const cy = (region.iMin + region.iMax + 1) / 2 / H;
  const cx = (region.jMin + region.jMax + 1) / 2 / W;
  const hh = Math.min(1, h * (1 + margin)), ww = Math.min(1, w * (1 + margin));
  return clampView({ r0: cy - hh / 2, r1: cy + hh / 2, c0: cx - ww / 2, c1: cx + ww / 2 });
}

/** 色标（横向条）：dt 从 -3.2 mm（严重减薄）到 0；dr 从 -3.2 到 +3.2 mm。 */
export function drawColorbar(canvas, channel) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 240, cssH = canvas.clientHeight || 12;
  canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (let x = 0; x < cssW; x++) {
    const t = x / (cssW - 1);
    const v = channel === 'dt' ? -3.2 * (1 - t) : -3.2 + 6.4 * t;
    const [r, g, b] = colorOf(v, channel);
    ctx.fillStyle = `rgb(${r | 0},${g | 0},${b | 0})`;
    ctx.fillRect(x, 0, 1, cssH);
  }
}

/** 悬停：返回 {depth, angle, value, row, col} */
export function hitTest(canvas, ev, args) {
  const g = canvas._geom;
  const view = canvas._view || { r0: 0, r1: 1, c0: 0, c1: 1 };
  if (!g) return null;
  const rect = canvas.getBoundingClientRect();
  const x = ev.clientX - rect.left, y = ev.clientY - rect.top;
  if (x < g.padL || x > g.padL + g.imgW || y < g.padT || y > g.padT + g.imgH) return null;
  const fx = (x - g.padL) / g.imgW, fy = (y - g.padT) / g.imgH;
  const j = Math.min(W - 1, Math.floor((view.c0 + fx * (view.c1 - view.c0)) * W));
  const i = Math.min(H - 1, Math.floor((view.r0 + fy * (view.r1 - view.r0)) * H));
  const data = args.channel === 'dt' ? args.dt : args.dr;
  const z0 = (args.window ? args.window[0] : 0) + view.r0 * (args.window ? args.window[1] - args.window[0] : WINDOW_M);
  const z1 = (args.window ? args.window[0] : 0) + view.r1 * (args.window ? args.window[1] - args.window[0] : WINDOW_M);
  return {
    row: i, col: j,
    depth: z0 + ((i + 0.5) / H - view.r0) / (view.r1 - view.r0) * (z1 - z0),
    angle: (j + 0.5) * DTH,
    value: data[i * W + j],
  };
}

/** 指定深度截面曲线（ECharts） */
export function renderSection(el, args) {
  const { dr, dt, row = H >> 1 } = args;
  const angles = Array.from({ length: W }, (_, j) => +(j * DTH).toFixed(1));
  const drLine = [], dtLine = [];
  for (let j = 0; j < W; j++) {
    drLine.push(+dr[row * W + j].toFixed(3));
    dtLine.push(+dt[row * W + j].toFixed(3));
  }
  const chart = el.__chart || (el.__chart = echarts.init(el, null, { renderer: 'canvas' }));
  chart.setOption({
    backgroundColor: 'transparent',
    animation: false,
    grid: { left: 42, right: 14, top: 24, bottom: 26 },
    legend: { top: 0, right: 8, itemWidth: 10, itemHeight: 8, textStyle: { color: '#8fa5bb', fontSize: 10 } },
    tooltip: { trigger: 'axis', backgroundColor: '#0f1b2b', borderColor: '#20364f', textStyle: { color: '#e8f1f8', fontSize: 11 } },
    xAxis: {
      type: 'category', data: angles, boundaryGap: false,
      axisLabel: { color: '#6f879c', fontSize: 9, interval: 31 },
      axisLine: { lineStyle: { color: '#20364f' } },
    },
    yAxis: {
      type: 'value', name: 'mm', nameTextStyle: { color: '#6f879c', fontSize: 9 },
      axisLabel: { color: '#6f879c', fontSize: 9 }, splitLine: { lineStyle: { color: 'rgba(32,54,79,.6)' } },
    },
    series: [
      { name: '内半径偏差', type: 'line', data: drLine, showSymbol: false, lineStyle: { width: 1.4, color: '#25c2f0' }, areaStyle: { opacity: 0.12, color: '#25c2f0' } },
      { name: '壁厚偏差', type: 'line', data: dtLine, showSymbol: false, lineStyle: { width: 1.4, color: '#f7931e' }, areaStyle: { opacity: 0.10, color: '#f7931e' } },
    ],
  }, true);
  return chart;
}