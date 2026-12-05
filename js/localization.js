/* 异常区域定位与损伤评价：只读取测量矩阵，不接触模拟真值。 */
import { H, W, WINDOW_M, DZ, DTH, WALL_MM, ID_MM, CLASS_ZH } from './simulator.js';

function median(arr) {
  const a = Float32Array.from(arr).sort();
  const n = a.length;
  return n % 2 ? a[(n - 1) >> 1] : 0.5 * (a[n / 2 - 1] + a[n / 2]);
}

function mad(arr, med) {
  const d = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) d[i] = Math.abs(arr[i] - med);
  return median(d) * 1.4826 + 1e-6;
}

/** 生成异常评分图（0..~） */
export function scoreMap(dr, dt) {
  const medT = median(dt), scaleT = mad(dt, medT);
  const medR = median(dr), scaleR = mad(dr, medR);
  const score = new Float32Array(H * W);
  for (let i = 0; i < H * W; i++) {
    const zT = Math.abs(dt[i] - medT) / scaleT;
    const zR = Math.abs(dr[i] - medR) / scaleR;
    // 壁厚异常权重更高；内半径变化作为辅助证据
    score[i] = Math.max(zT, zR * 0.75);
  }
  return { score, medT, scaleT, medR, scaleR };
}

function erode(mask) {
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < H; i++) {
    for (let j = 0; j < W; j++) {
      let on = 1;
      for (let di = -1; di <= 1 && on; di++) {
        const ii = i + di;
        if (ii < 0 || ii >= H) { on = 0; break; }
        for (let dj = -1; dj <= 1; dj++) {
          const jj = ((j + dj) % W + W) % W;
          if (!mask[ii * W + jj]) { on = 0; break; }
        }
      }
      out[i * W + j] = on;
    }
  }
  return out;
}

function dilate(mask) {
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < H; i++) {
    for (let j = 0; j < W; j++) {
      let on = 0;
      for (let di = -1; di <= 1 && !on; di++) {
        const ii = i + di;
        if (ii < 0 || ii >= H) continue;
        for (let dj = -1; dj <= 1; dj++) {
          const jj = ((j + dj) % W + W) % W;
          if (mask[ii * W + jj]) { on = 1; break; }
        }
      }
      out[i * W + j] = on;
    }
  }
  return out;
}

/** 8 邻域连通域，周向按 0/360 周期连接。 */
function components(mask, minCells) {
  const seen = new Uint8Array(mask.length);
  const comps = [];
  const stack = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const cells = [];
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop();
      cells.push(p);
      const i = (p / W) | 0, j = p % W;
      for (let di = -1; di <= 1; di++) {
        const ii = i + di;
        if (ii < 0 || ii >= H) continue;
        for (let dj = -1; dj <= 1; dj++) {
          const jj = ((j + dj) % W + W) % W;
          const q = ii * W + jj;
          if (mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
        }
      }
    }
    if (cells.length >= minCells) comps.push(cells);
  }
  return comps;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const a = Float32Array.from(values).sort();
  const idx = Math.min(a.length - 1, Math.max(0, Math.round((p / 100) * (a.length - 1))));
  return a[idx];
}

function compStats(cells, dr, dt, score, idMm = ID_MM, windowM = WINDOW_M) {
  const dz = windowM / H;
  let iMin = H, iMax = -1, sumZ = 0, sumSin = 0, sumCos = 0, sScore = 0, sDt = 0, sDr = 0;
  let jMin = W, jMax = -1;
  const dtVals = [], drVals = [];
  for (const p of cells) {
    dtVals.push(dt[p]);
    drVals.push(dr[p]);
    const i = (p / W) | 0, j = p % W;
    if (i < iMin) iMin = i;
    if (i > iMax) iMax = i;
    if (j < jMin) jMin = j;
    if (j > jMax) jMax = j;
    const th = ((j + 0.5) * DTH * Math.PI) / 180;
    sumSin += Math.sin(th) * score[p];
    sumCos += Math.cos(th) * score[p];
    sumZ += (i + 0.5) * dz;
    sScore += score[p];
    sDt += dt[p];
    sDr += dr[p];
  }
  const n = cells.length;
  const meanZ = sumZ / n;
  let angle = (Math.atan2(sumSin, sumCos) * 180) / Math.PI;
  angle = ((angle % 360) + 360) % 360;
  const axial = (iMax - iMin + 1) * dz;
  const cellArea = dz * 1000 * ((idMm / 2) * (DTH * Math.PI / 180)); // mm²
  return {
    cells: n,
    iMin, iMax, jMin, jMax,
    z: meanZ,
    angle,
    axial,
    area: n * cellArea,
    peakScore: Math.max(...cells.map((p) => score[p])),
    meanScore: sScore / n,
    meanDt: sDt / n,
    meanDr: sDr / n,
    p10Dt: percentile(dtVals, 10),
    p90Dr: percentile(drVals, 90),
    p10Dr: percentile(drVals, 10),
  };
}

export function locate(dr, dt, opts = {}) {
  const threshold = opts.threshold ?? 3.6;
  const minCells = opts.minCells ?? 6;
  const { score, medT, scaleT, medR, scaleR } = scoreMap(dr, dt);

  let mask = new Uint8Array(H * W);
  for (let i = 0; i < H * W; i++) mask[i] = score[i] >= threshold ? 1 : 0;
  mask = dilate(erode(mask));
  const comps = components(mask, minCells);
  const regions = comps
    .map((c) => compStats(c, dr, dt, score, Number(opts.id) > 0 ? Number(opts.id) : ID_MM, opts.windowM ?? WINDOW_M))
    .sort((a, b) => b.cells - a.cells);

  const regionMask = new Uint8Array(H * W);
  for (const c of comps) for (const p of c) regionMask[p] = 1;

  const primary = regions[0] || null;
  return { score, mask: regionMask, regions, primary, threshold, medT, scaleT, medR, scaleR };
}

/** 损伤程度与教学风险规则（公开、可调，不代表工业标准）。 */
export function evaluate(predictedClass, region, opts = {}) {
  const wallMm = Number(opts.wall) > 0 ? Number(opts.wall) : WALL_MM;
  const idMm = Number(opts.id) > 0 ? Number(opts.id) : ID_MM;
  const wallLossPct = region ? Math.max(0, (-region.p10Dt / wallMm) * 100) : 0;
  const deformPct = region ? Math.min(100, (Math.max(Math.abs(region.p10Dr), Math.abs(region.p90Dr)) / (idMm / 2)) * 100 * 2) : 0;
  const extentPct = region ? Math.min(100, (region.axial / (opts.windowM ?? WINDOW_M)) * 100) : 0;

  let degree = 0;
  if (predictedClass === 'Corrosion') degree = wallLossPct;
  else if (predictedClass === 'Deformation') degree = deformPct;
  else if (predictedClass === 'Crack') degree = Math.min(100, extentPct * 0.6 + (region ? region.peakScore * 6 : 0));
  else degree = region ? Math.min(100, region.peakScore * 2) : 0;

  const rules = opts.rules || { low: 15, mid: 35 };
  let risk = '低';
  if (degree >= rules.mid) risk = '高';
  else if (degree >= rules.low) risk = '中';

  const consistent = predictedClass === 'Normal' ? !region || region.cells < 30 : !!region;

  return {
    wallLossPct, deformPct, extentPct,
    degreePct: degree,
    risk,
    consistent,
    ruleNote: `教学规则：程度 ≥${rules.mid}% 判高、≥${rules.low}% 判中，其余判低；非工业安全评价标准。`,
    advice: buildAdvice(predictedClass, risk, consistent),
  };
}

function buildAdvice(cls, risk, consistent) {
  const a = [];
  if (!consistent) a.push('分类结果与异常区域不一致，建议人工复核原始通道。');
  if (risk === '高') a.push('异常显著，建议结合井史安排复测（铅印/井径复测）。');
  else if (risk === '中') a.push('存在局部异常，建议加密复查并核对邻井资料。');
  else a.push('未见显著异常，保持常规监测。');
  if (cls === 'Crack') a.push('破裂类建议核对成像展开图与施工记录，确认是否贯穿。');
  if (cls === 'Deformation') a.push('变形类建议确认最小通径是否满足后续下入工具要求。');
  return a;
}