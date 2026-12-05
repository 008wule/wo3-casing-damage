/* 本地 CSV / JSON 测量数据导入：不联网、不读取标签、不伪造真值。 */
import { H, W, WINDOW_M, DZ, DTH, OD_MM, WALL_MM } from './simulator.js';

function parseCSVText(text) {
  const rows = [];
  let row = [], cell = '', quote = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (quote && s[i + 1] === '"') { cell += '"'; i++; }
      else quote = !quote;
    } else if (c === ',' && !quote) { row.push(cell.trim()); cell = ''; }
    else if ((c === '\n' || c === '\r') && !quote) {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell.trim()); cell = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell.trim()); if (row.some((v) => v !== '')) rows.push(row); }
  return rows;
}

function median(values) {
  const a = Float64Array.from(values).sort();
  return a.length ? a[(a.length - 1) >> 1] : 0;
}

function resample(records) {
  const depths = [...new Set(records.map((r) => r.depth))].sort((a, b) => a - b);
  const angles = [...new Set(records.map((r) => r.angle))].sort((a, b) => a - b);
  if (depths.length < 2 || angles.length < 2) throw new Error('深度与角度都至少需要 2 个不同取值');
  const di = new Map(depths.map((v, i) => [v, i]));
  const ai = new Map(angles.map((v, i) => [v, i]));
  const rawR = new Float64Array(depths.length * angles.length).fill(NaN);
  const rawT = new Float64Array(depths.length * angles.length).fill(NaN);
  for (const r of records) {
    const p = di.get(r.depth) * angles.length + ai.get(r.angle);
    if (Number.isFinite(rawR[p])) throw new Error('存在重复的深度与角度坐标');
    rawR[p] = r.dr; rawT[p] = r.dt;
  }
  if (records.length !== depths.length * angles.length || rawR.some(v => !Number.isFinite(v)))
    throw new Error('测量网格不完整，请提供完整的深度 × 角度网格');
  const gaps = angles.map((v, i) => (angles[(i + 1) % angles.length] + (i === angles.length - 1 ? 360 : 0)) - v);
  if (Math.max(...gaps) > 120) throw new Error('周向覆盖不足：相邻测量角度间隔不能超过 120°');
  const dr = new Float32Array(H * W), dt = new Float32Array(H * W);
  const bracket = (values, target) => {
    let hi = values.findIndex(v => v >= target);
    if (hi <= 0) return [0, 0, 0];
    if (hi < 0) return [values.length - 1, values.length - 1, 0];
    const lo = hi - 1;
    return [lo, hi, (target - values[lo]) / (values[hi] - values[lo])];
  };
  for (let i = 0; i < H; i++) {
    const z = depths[0] + (i + 0.5) / H * (depths.at(-1) - depths[0]);
    const [y0, y1, ty] = bracket(depths, z);
    for (let j = 0; j < W; j++) {
      const angle = (j + 0.5) * 360 / W;
      let x1 = angles.findIndex(v => v >= angle);
      if (x1 < 0) x1 = 0;
      const x0 = (x1 - 1 + angles.length) % angles.length;
      let left = angles[x0], right = angles[x1], target = angle;
      if (x1 === 0) { right += 360; if (target < left) target += 360; }
      const tx = (target - left) / (right - left);
      for (const [raw, out] of [[rawR, dr], [rawT, dt]]) {
        const a = raw[y0 * angles.length + x0] * (1 - tx) + raw[y0 * angles.length + x1] * tx;
        const b = raw[y1 * angles.length + x0] * (1 - tx) + raw[y1 * angles.length + x1] * tx;
        out[i * W + j] = a * (1 - ty) + b * ty;
      }
    }
  }
  return { dr, dt, depths, angles };
}

export function parseMeasurementFile(name, text) {
  const isJSON = /\.json$/i.test(name);
  let records = [], meta = {};
  if (isJSON) {
    const data = JSON.parse(text);
    if (Array.isArray(data.records)) records = data.records;
    else if (Array.isArray(data.measurements)) records = data.measurements;
    else if (Array.isArray(data)) records = data;
    else throw new Error('JSON 应为记录数组，或包含 records / measurements 数组');
    meta = data.meta || data.casing || {};
  } else {
    const rows = parseCSVText(text);
    if (rows.length < 5) throw new Error('CSV 数据行不足');
    const head = rows[0].map((v) => v.toLowerCase());
    const aliases = {
      depth: ['depth_m', 'depth', 'z', '井深'],
      angle: ['angle_deg', 'angle', 'theta', '周向角度', '角度'],
      dr: ['dr_inner_mm', 'dr', 'inner_radius_deviation', '内半径偏差'],
      dt: ['dt_wall_mm', 'dt', 'wall_thickness_deviation', '壁厚偏差'],
    };
    const index = {};
    for (const [key, names] of Object.entries(aliases)) index[key] = head.findIndex((h) => names.includes(h));
    for (const [key, idx] of Object.entries(index)) if (idx < 0) throw new Error(`CSV 缺少 ${key} 列（需要 depth_m, angle_deg, dr_inner_mm, dt_wall_mm）`);
    records = rows.slice(1).map((r) => ({ depth: r[index.depth], angle: r[index.angle], dr: r[index.dr], dt: r[index.dt] }));
  }

  const cleaned = [];
  const errors = [];
  for (const r of records) {
    const vals = [r.depth ?? r.depth_m, r.angle ?? r.angle_deg, r.dr ?? r.dr_inner_mm, r.dt ?? r.dt_wall_mm];
    if (vals.some(v => v == null || (typeof v === 'string' && !v.trim()))) throw new Error('存在空测量值');
    const [depth, angle, dr, dt] = vals.map(Number);
    if (![depth, angle, dr, dt].every(Number.isFinite)) throw new Error('存在非数值记录');
    if (angle < 0 || angle >= 360) throw new Error(`角度 ${angle}° 超出 0–360° 范围`);
    cleaned.push({ depth, angle, dr, dt });
  }
  if (cleaned.length < 16) throw new Error('有效记录不足 16 行');
  const { dr, dt, depths, angles } = resample(cleaned);
  const span = depths[depths.length - 1] - depths[0];
  const warnings = [];
  if (Math.abs(span - WINDOW_M) > WINDOW_M * 0.25) warnings.push(`原始深度跨度 ${span.toFixed(2)} m，已重采样到模型的 12 m 表征；这属于展示与教学推断，不是仪器标定。`);
  if (errors.length) warnings.push(`已跳过 ${records.length - cleaned.length} 条非数值记录。`);

  const od = Number(meta.od_mm ?? meta.od) > 0 ? Number(meta.od_mm ?? meta.od) : OD_MM;
  const wall = Number(meta.wall_mm ?? meta.wall) > 0 ? Number(meta.wall_mm ?? meta.wall) : WALL_MM;
  if (2 * wall >= od) throw new Error('套管壁厚必须小于外径的一半');
  return {
    dr, dt, proto: null, trueMask: null,
    meta: {
      id: name.replace(/\.[^.]+$/, ''), label: null, source: 'import',
      depth0: depths[0], depth1: depths[depths.length - 1],
      od, wall,
      seed: null, trueCenter: null, trueAngle: null,
      originalGrid: [depths.length, angles.length],
      warnings,
    },
  };
}

export function downloadImportTemplate() {
  const lines = ['depth_m,angle_deg,dr_inner_mm,dt_wall_mm'];
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) lines.push(`${1514 + i * 4},${j * 90},0,0`);
  return new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
}
