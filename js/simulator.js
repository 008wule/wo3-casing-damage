/* WO3 套管损伤教学模拟器（浏览器端）
 * 与 python/casing_physics.py 保持同一套物理约定，用于参数交互与随机样本；
 * 训练数据由 Python 生成，随机序列不要求逐点一致。
 */
export const H = 128;
export const W = 128;
export const WINDOW_M = 12.0;
export const DZ = WINDOW_M / H;
export const DTH = 360 / W;
export const OD_MM = 139.7;
export const WALL_MM = 9.17;
export const ID_MM = OD_MM - 2 * WALL_MM;

export function geometryOf(sample) {
  const meta = sample?.meta || sample || {};
  const od = Number(meta.od) > 0 ? Number(meta.od) : OD_MM;
  const wall = Number(meta.wall) > 0 ? Number(meta.wall) : WALL_MM;
  return { od, wall, id: Math.max(1, od - 2 * wall) };
}
export const CLASSES = ['Normal', 'Corrosion', 'Deformation', 'Crack'];
export const CLASS_ZH = { Normal: '正常', Corrosion: '腐蚀', Deformation: '变形', Crack: '破裂' };

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrapDeg = (d) => ((d + 180) % 360 + 360) % 360 - 180;

function thetaOf(j) { return j * DTH + DTH / 2; }
function depthOf(i) { return i * DZ + DZ / 2; }

function blob(z0, th0, sz, sth) {
  // 返回未加权的形状权重（0..1）
  return (i, j) => {
    const dz = depthOf(i) - z0;
    const dth = wrapDeg(thetaOf(j) - th0);
    return Math.exp(-0.5 * ((dz / sz) ** 2 + (dth / sth) ** 2));
  };
}

export function makePrototype(rng, label) {
  const p = {
    label,
    depth0: 1000 + rng() * (3000 - 1000 - WINDOW_M),
    ovality: 0.15 + rng() * 0.95,
    phase: rng() * 360,
    h3: (rng() - 0.5) * 0.5,
    h4: (rng() - 0.5) * 0.4,
    ecc: 0.05 + rng() * 0.30,
    eccPhase: rng() * Math.PI * 2,
    gainR: 0.985 + rng() * 0.03,
    gainT: 0.985 + rng() * 0.03,
    noise: 0.035 + rng() * 0.075,
    defect: { kind: 'none' },
  };
  const d = p.defect;
  if (label === 'Corrosion') {
    Object.assign(d, {
      kind: 'corrosion',
      z0: 0.18 * WINDOW_M + rng() * 0.64 * WINDOW_M,
      th0: rng() * 360,
      sz: 0.35 + rng() * 0.75,
      sth: 12 + rng() * 43,
      frac: 0.10 + rng() * 0.35,
      internal: rng() < 0.6,
      npits: 1 + Math.floor(rng() * 3),
    });
  } else if (label === 'Deformation') {
    Object.assign(d, {
      kind: 'deformation',
      z0: 0.15 * WINDOW_M + rng() * 0.7 * WINDOW_M,
      th0: rng() * 360,
      sz: 0.55 + rng() * 1.25,
      amp: 1.2 + rng() * 4.3,
      mode: rng() < 0.55 ? 'oval' : 'squeeze',
      sth: 35 + rng() * 55,
    });
  } else if (label === 'Crack') {
    Object.assign(d, {
      kind: 'crack',
      z0: 0.15 * WINDOW_M + rng() * 0.7 * WINDOW_M,
      th0: rng() * 360,
      length: 0.8 + rng() * 2.4,
      width: 0.6 + rng() * 1.6,
      curve: (rng() - 0.5) * 5,
      frac: 0.2 + rng() * 0.55,
    });
  }
  return p;
}

export function render(proto, rng) {
  const dr = new Float32Array(H * W);
  const dt = new Float32Array(H * W);
  const p = proto;
  const wallMM = Number(p.wall) > 0 ? Number(p.wall) : WALL_MM;
  const deformScale = Number(p.geomScale) > 0 ? Number(p.geomScale) : 1;
  const ph = (p.phase * Math.PI) / 180;
  const d = p.defect;

  for (let i = 0; i < H; i++) {
    const z = depthOf(i);
    const drift = p.ecc * Math.sin((2 * Math.PI * z) / WINDOW_M + p.eccPhase);
    for (let j = 0; j < W; j++) {
      const th = (thetaOf(j) * Math.PI) / 180;
      let r = p.ovality * Math.cos(2 * (th - ph)) + p.h3 * Math.cos(3 * th + ph) + p.h4 * Math.cos(4 * th - ph);
      let t = 0;
      dr[i * W + j] = r; dt[i * W + j] = t;
    }
  }

  const addBlob = (fn, dz, dth, rFactor, tFactor) => {
    for (let i = 0; i < H; i++) {
      for (let j = 0; j < W; j++) {
        const wgt = fn(i, j);
        if (wgt < 1e-4) continue;
        dr[i * W + j] += wgt * rFactor;
        dt[i * W + j] += wgt * tFactor;
      }
    }
  };

  if (d.kind === 'corrosion') {
    for (let k = 0; k < d.npits; k++) {
      const z0 = d.z0 + gauss(rng) * 0.25;
      const th0 = d.th0 + gauss(rng) * 8;
      const frac = clamp(d.frac * (0.75 + rng() * 0.4), 0.05, 0.65);
      const loss = frac * wallMM;
      const sz = d.sz * (0.7 + rng() * 0.6);
      const sth = d.sth * (0.75 + rng() * 0.5);
      addBlob(blob(z0, th0, sz, sth), 0, 0, d.internal ? loss : 0, -loss);
    }
  } else if (d.kind === 'deformation') {
    if (d.mode === 'oval') {
      for (let i = 0; i < H; i++) {
        const dz = Math.exp(-0.5 * ((depthOf(i) - d.z0) / d.sz) ** 2);
        for (let j = 0; j < W; j++) {
          const th = (thetaOf(j) * Math.PI) / 180;
          const shape = -Math.cos(2 * (th - (d.th0 * Math.PI) / 180));
          dr[i * W + j] += d.amp * deformScale * shape * dz;
        }
      }
    } else {
      addBlob(blob(d.z0, d.th0, d.sz, d.sth), 0, 0, -d.amp * deformScale, 0);
    }
  } else if (d.kind === 'crack') {
    const half = d.length / 2;
    for (let i = 0; i < H; i++) {
      const zc = depthOf(i) - d.z0;
      const thc = d.th0 + d.curve * Math.sin(clamp(zc / Math.max(d.length, 0.3), -1.5, 1.5) * Math.PI);
      const axial = 1 / (1 + Math.exp((Math.abs(zc) - half) / 0.05));
      if (axial < 1e-3) continue;
      for (let j = 0; j < W; j++) {
        const d2 = wrapDeg(thetaOf(j) - thc);
        const rw = Math.exp(-0.5 * (d2 / d.width) ** 2);
        const m = axial * rw;
        dt[i * W + j] -= d.frac * wallMM * m;
        dr[i * W + j] += 0.1 * d.frac * wallMM * m;
      }
    }
  }

  // 测量模型：增益 + 偏心 + 噪声 + 0.01 mm 量化
  for (let i = 0; i < H; i++) {
    const drift = p.ecc * Math.sin((2 * Math.PI * depthOf(i)) / WINDOW_M + p.eccPhase);
    for (let j = 0; j < W; j++) {
      const idx = i * W + j;
      let a = dr[idx] * p.gainR + drift;
      let b = dt[idx] * p.gainT + drift * 0.15;
      a += gauss(rng) * p.noise;
      b += gauss(rng) * p.noise;
      dr[idx] = Math.round(a / 0.01) * 0.01;
      dt[idx] = Math.round(b / 0.01) * 0.01;
    }
  }
  return { dr, dt };
}

/** 从界面参数构造样本：损伤中心固定在窗口中央，窗口起点由中心井深反推。 */
export function sampleFromParams(params) {
  const seed = Number(params.seed) || 1;
  const rng = mulberry32(seed);
  const label = params.label || 'Corrosion';
  const proto = makePrototype(rng, label);
  const od = Math.max(20, Number(params.od) || OD_MM);
  const wall = Math.max(0.5, Number(params.wall) || WALL_MM);
  const id = Math.max(1, od - 2 * wall);
  Object.assign(proto, { od, wall, id, geomScale: id / ID_MM });
  const depth = Number(params.depth) || 1520;
  proto.depth0 = Math.max(0, depth - WINDOW_M / 2);

  const d = proto.defect;
  if (label === 'Corrosion') {
    Object.assign(d, {
      z0: WINDOW_M / 2,
      th0: Number(params.angle) || 0,
      sz: Math.max(0.12, (Number(params.axialLength) || 1.2) / 2.5),
      sth: Math.max(4, (Number(params.circRange) || 60) / 2.5),
      frac: clamp((Number(params.severity) || 45) / 100 * 0.65, 0.03, 0.7),
      internal: params.internal !== false,
      npits: 1,
    });
  } else if (label === 'Deformation') {
    Object.assign(d, {
      z0: WINDOW_M / 2,
      th0: Number(params.angle) || 0,
      sz: Math.max(0.2, (Number(params.axialLength) || 1.5) / 2),
      amp: clamp(((Number(params.severity) || 45) / 100) * 7.5, 0.4, 8),
      mode: 'squeeze',
      sth: Math.max(8, (Number(params.circRange) || 90) / 2),
    });
  } else if (label === 'Crack') {
    Object.assign(d, {
      z0: WINDOW_M / 2,
      th0: Number(params.angle) || 0,
      length: clamp(Number(params.axialLength) || 2, 0.2, WINDOW_M * 0.9),
      width: Math.max(0.3, (Number(params.circRange) || 6) / 4),
      curve: 0,
      frac: clamp(((Number(params.severity) || 45) / 100) * 0.8, 0.05, 0.85),
    });
  }
  proto.noise = clamp((Number(params.noise) || 5) / 100 * 0.35, 0.005, 0.35);

  const { dr, dt } = render(proto, rng);
  return {
    dr, dt, proto,
    meta: {
      label, depth0: proto.depth0, depth1: proto.depth0 + WINDOW_M,
      od, wall, id,
      kind: (proto.defect && proto.defect.kind) || 'none',
      seed,
      source: 'params',
      trueCenter: proto.defect && proto.defect.kind !== 'none' ? proto.defect.z0 : null,
      trueAngle: proto.defect && proto.defect.kind !== 'none' ? proto.defect.th0 : null,
    },
  };
}

/** 随机样本：随机类别与随机参数（保留用户外径/壁厚设定）。 */
export function randomSample(params) {
  const label = CLASSES[Math.floor(Math.random() * 4)];
  const next = {
    ...params,
    label,
    seed: Math.floor(Math.random() * 1e6),
    depth: Math.round(1000 + Math.random() * 1900),
    angle: Math.round(Math.random() * 360),
    severity: Math.round(20 + Math.random() * 70),
    axialLength: +(0.5 + Math.random() * 2.5).toFixed(1),
    circRange: Math.round(10 + Math.random() * 110),
    noise: Math.round(2 + Math.random() * 10),
  };
  return { params: next, sample: sampleFromParams(next) };
}

export function trueMask(proto) {
  const mask = new Uint8Array(H * W);
  const d = proto.defect;
  if (!d || d.kind === 'none') return mask;
  for (let i = 0; i < H; i++) {
    for (let j = 0; j < W; j++) {
      const z = depthOf(i), th = thetaOf(j);
      let on = false;
      if (d.kind === 'corrosion' || d.kind === 'deformation') {
        const dz = (z - d.z0) / (d.sz * 1.2);
        const dth = wrapDeg(th - d.th0) / (d.sth * 1.2);
        on = Math.exp(-0.5 * (dz * dz + dth * dth)) > 0.25;
      } else if (d.kind === 'crack') {
        const zc = z - d.z0;
        const thc = d.th0 + d.curve * Math.sin(clamp(zc / Math.max(d.length, 0.3), -1.5, 1.5) * Math.PI);
        on = Math.abs(zc) <= d.length / 2 + 0.1 && Math.abs(wrapDeg(th - thc)) <= d.width * 1.5;
      }
      mask[i * W + j] = on ? 1 : 0;
    }
  }
  return mask;
}