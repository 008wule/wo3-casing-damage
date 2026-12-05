/* 浏览器端推理：优先 ONNX Runtime Web，失败时回退到同源权重的纯 JS 前向。
 * 两条路径使用同一份训练权重，并已通过 Python 端一致性测试。
 */
export const MODEL_URL = 'models/casing_cnn.onnx';
export const CARD_URL = 'models/model_card.json';
export const WEIGHTS_URL = 'models/weights.json';
export const H = 128;
export const W = 128;

let session = null;
let card = null;
let jsWeights = null;
let backend = 'none';
let loadError = null;
let verification = 'pending';

export function getStatus() {
  return { ready: backend !== 'none', backend, card, error: loadError, verification };
}

export async function init() {
  try {
    card = await (await fetch(CARD_URL, { cache: 'no-cache' })).json();
  } catch (e) {
    loadError = '无法读取模型卡：' + e.message;
    return getStatus();
  }
  // 1) ONNX Runtime Web
  try {
    if (typeof window !== 'undefined' && window.ort) {
      const ort = window.ort;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.simd = true;
      // 必须是绝对 URL：1.19 的 wasm 加载器用 import() 动态解析该路径
      ort.env.wasm.wasmPaths = new URL('vendor/ort/dist/', location.href).href;
      const buf = await (await fetch(MODEL_URL, { cache: 'no-cache' })).arrayBuffer();
      if (card.sha256 && globalThis.crypto?.subtle) {
        const digest = await crypto.subtle.digest('SHA-256', buf);
        const hex = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
        verification = hex === card.sha256 ? 'verified' : 'mismatch';
        if (verification === 'mismatch') throw new Error(`模型 SHA256 不匹配：期望 ${card.sha256.slice(0, 12)}…，实际 ${hex.slice(0, 12)}…`);
      } else verification = 'unavailable';
      session = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
      backend = 'onnx-wasm';
      return getStatus();
    }
  } catch (e) {
    loadError = 'ONNX Runtime 初始化失败：' + (e && e.message ? e.message : e);
    console.warn('[inference]', loadError, e);
    if (typeof window !== 'undefined') window.__ORT_ERROR = String(e && e.stack ? e.stack : e);
    session = null;
  }
  // 2) 纯 JS 回退
  try {
    jsWeights = await (await fetch(WEIGHTS_URL, { cache: 'no-cache' })).json();
    backend = 'js-fallback';
  } catch (e) {
    backend = 'none';
    loadError = (loadError ? loadError + '；' : '') + '权重加载失败：' + e.message;
  }
  return getStatus();
}

export function normalize(dr, dt, mean, std) {
  const out = new Float32Array(2 * H * W);
  for (let i = 0; i < H * W; i++) {
    out[i] = (dr[i] - mean[0]) / std[0];
    out[H * W + i] = (dt[i] - mean[1]) / std[1];
  }
  return out;
}

function softmax(logits) {
  const m = Math.max(...logits);
  const e = logits.map((v) => Math.exp(v - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / s);
}

export async function predict(input) {
  if (backend === 'none') throw new Error(loadError || '推理后端未就绪');
  const t0 = performance.now();
  let logits;
  if (backend === 'onnx-wasm') {
    const ort = window.ort;
    const tensor = new ort.Tensor('float32', input, [1, 2, H, W]);
    const out = await session.run({ input: tensor });
    logits = Array.from(out.logits.data);
  } else {
    logits = jsForward(input);
  }
  return {
    logits,
    probs: softmax(logits),
    ms: performance.now() - t0,
    backend,
  };
}

/**
 * 遮挡敏感性解释：在归一化输入上逐块置零（训练集均值），
 * 用真实模型重复推理，记录目标类别 logit 的下降量。
 */
export async function explainOcclusion(input, classIndex, grid = 8) {
  const base = await predict(input);
  const baseLogit = base.logits[classIndex];
  const cell = H / grid;
  const heat = new Float32Array(grid * grid);
  let maxDrop = 1e-8;
  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < grid; gx++) {
      const masked = new Float32Array(input);
      for (let c = 0; c < 2; c++) {
        for (let y = gy * cell; y < (gy + 1) * cell; y++) {
          for (let x = gx * cell; x < (gx + 1) * cell; x++) masked[c * H * W + y * W + x] = 0;
        }
      }
      const out = await predict(masked);
      const drop = Math.max(0, baseLogit - out.logits[classIndex]);
      heat[gy * grid + gx] = drop;
      maxDrop = Math.max(maxDrop, drop);
    }
  }
  for (let i = 0; i < heat.length; i++) heat[i] /= maxDrop;
  return { heat, grid, baseLogit, backend: base.backend, runs: grid * grid + 1 };
}

/* ---------------- 纯 JS 前向（与 ONNX 同权重） ---------------- */
function b64ToFloat32(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

function conv3x3(inp, Cin, Hh, Ww, w, b, Cout) {
  const out = new Float32Array(Cout * Hh * Ww);
  for (let co = 0; co < Cout; co++) {
    const bo = b[co];
    for (let y = 0; y < Hh; y++) {
      for (let x = 0; x < Ww; x++) {
        let sum = bo;
        for (let ci = 0; ci < Cin; ci++) {
          const wbase = (co * Cin + ci) * 9;
          for (let ky = -1; ky <= 1; ky++) {
            const yy = y + ky;
            if (yy < 0 || yy >= Hh) continue;
            for (let kx = -1; kx <= 1; kx++) {
              const xx = x + kx;
              if (xx < 0 || xx >= Ww) continue;
              sum += inp[(ci * Hh + yy) * Ww + xx] * w[wbase + (ky + 1) * 3 + (kx + 1)];
            }
          }
        }
        out[(co * Hh + y) * Ww + x] = sum;
      }
    }
  }
  return out;
}

function batchNormRelu(x, n, C, Hh, Ww, gamma, beta, mean, variance, eps) {
  const out = new Float32Array(x.length);
  for (let c = 0; c < C; c++) {
    const g = gamma[c], bt = beta[c], m = mean[c], v = variance[c];
    const scale = g / Math.sqrt(v + eps);
    const shift = bt - m * scale;
    for (let i = 0; i < Hh * Ww; i++) {
      const v2 = x[c * Hh * Ww + i] * scale + shift;
      out[c * Hh * Ww + i] = v2 > 0 ? v2 : 0;
    }
  }
  return out;
}

function maxPool2(x, C, Hh, Ww) {
  const oh = Hh >> 1, ow = Ww >> 1;
  const out = new Float32Array(C * oh * ow);
  for (let c = 0; c < C; c++) {
    for (let y = 0; y < oh; y++) {
      for (let x2 = 0; x2 < ow; x2++) {
        let m = -Infinity;
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) {
            const v = x[(c * Hh + y * 2 + dy) * Ww + (x2 * 2 + dx)];
            if (v > m) m = v;
          }
        out[(c * oh + y) * ow + x2] = m;
      }
    }
  }
  return out;
}

function jsForward(input) {
  if (!jsWeights._d) {
    jsWeights._d = {};
    for (const k of Object.keys(jsWeights.data)) jsWeights._d[k] = b64ToFloat32(jsWeights.data[k]);
  }
  return forwardWithWeights(input, jsWeights._d);
}

/** 把 weights.json（base64）解码成前向所需数组 */
export function decodeWeights(w) {
  const out = {};
  for (const k of Object.keys(w.data)) out[k] = b64ToFloat32(w.data[k]);
  return out;
}

/** 用给定权重做一次前向（供平台案例包直接内联权重使用）。 */
export function forwardWithWeights(input, d) {
  let x = input;
  let C = 2, Hh = H, Ww = W;
  for (const stage of [1, 2, 3]) {
    const base = (stage - 1) * 4;
    x = conv3x3(x, C, Hh, Ww, d[`features.${base}.weight`], d[`features.${base}.bias`], stage === 1 ? 16 : stage === 2 ? 32 : 64);
    C = stage === 1 ? 16 : stage === 2 ? 32 : 64;
    x = batchNormRelu(x, C, C, Hh, Ww,
      d[`features.${base + 1}.weight`], d[`features.${base + 1}.bias`],
      d[`features.${base + 1}.running_mean`], d[`features.${base + 1}.running_var`], 1e-5);
    if (stage < 3) {
      x = maxPool2(x, C, Hh, Ww);
      Hh >>= 1; Ww >>= 1;
    }
  }
  // 全局平均池化
  const avg = new Float32Array(C);
  for (let c = 0; c < C; c++) {
    let s = 0;
    for (let i = 0; i < Hh * Ww; i++) s += x[c * Hh * Ww + i];
    avg[c] = s / (Hh * Ww);
  }
  const fcW = d['classifier.weight'], fcB = d['classifier.bias'];
  const logits = new Array(4).fill(0);
  for (let o = 0; o < 4; o++) {
    let s = fcB[o];
    for (let c = 0; c < C; c++) s += avg[c] * fcW[o * C + c];
    logits[o] = s;
  }
  return logits;
}