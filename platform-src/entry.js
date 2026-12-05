/* 平台案例包示范入口：自包含（无外部依赖）的模拟 + 定位 + 真实权重推理。 */
import * as sim from '../js/simulator.js';
import * as loc from '../js/localization.js';
import { forwardWithWeights, decodeWeights } from '../js/inference.js';
import weightsJson from '../models/weights.json';
import card from '../models/model_card.json';

const W = sim.W;

function softmax(logits) {
  const m = Math.max(...logits);
  const e = logits.map((v) => Math.exp(v - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / s);
}

const WEIGHTS = decodeWeights(weightsJson);

export function mount(root) {
  root.innerHTML = `
  <style>
    .wo3{--bg:#0a1420;--card:#0f1b2b;--line:#20364f;--ink:#e8f1f8;--mut:#8fa5bb;--cyan:#25c2f0;--orange:#f7931e;
      font-family:system-ui,"Microsoft YaHei",sans-serif;color:var(--ink);background:var(--bg);border-radius:12px;padding:14px;
      display:grid;grid-template-columns:250px 1fr 250px;gap:12px;font-size:13px}
    .wo3 .box{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px}
    .wo3 h4{margin:0 0 10px;font-size:13px;color:var(--ink)}
    .wo3 label{display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--mut);margin-bottom:8px}
    .wo3 select,.wo3 input{background:#0a1624;color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:6px 8px;font:inherit}
    .wo3 button{font:inherit;border-radius:6px;padding:8px 12px;cursor:pointer;border:1px solid var(--line);background:#12233a;color:var(--ink);width:100%}
    .wo3 button.primary{background:var(--cyan);color:#04121c;font-weight:700;border-color:var(--cyan)}
    .wo3 canvas{width:100%;height:300px;display:block;background:#08131d;border-radius:6px;cursor:crosshair}
    .wo3 .pred{font-size:24px;font-weight:800;color:var(--orange);margin:4px 0 8px}
    .wo3 .row{display:flex;justify-content:space-between;font-size:11.5px;color:var(--mut);margin:4px 0}
    .wo3 .row b{color:var(--ink);font-size:13px}
    .wo3 .bar{height:6px;background:#1b2c40;border-radius:3px;overflow:hidden;margin:2px 0 6px}
    .wo3 .bar i{display:block;height:100%;background:var(--cyan)}
    .wo3 .note{font-size:10.5px;color:#6f879c;line-height:1.6;margin-top:8px}
    @media(max-width:900px){.wo3{grid-template-columns:1fr}}
  </style>
  <div class="wo3">
    <div class="box">
      <h4>套管参数</h4>
      <label>损伤类型<select id="w3-label">
        ${sim.CLASSES.map((c) => `<option value="${c}"${c === 'Corrosion' ? ' selected' : ''}>${sim.CLASS_ZH[c]}</option>`).join('')}
      </select></label>
      <label>损伤强度 (%)<input id="w3-sev" type="range" min="10" max="90" value="45"></label>
      <label>测量噪声 (%)<input id="w3-noise" type="range" min="0" max="20" value="5"></label>
      <label>随机种子<input id="w3-seed" type="number" value="20261112"></label>
      <button class="primary" id="w3-run">开始智能识别</button>
      <button id="w3-rand" style="margin-top:6px">随机样本</button>
    </div>
    <div class="box">
      <h4>二维展开图（壁厚偏差）</h4>
      <canvas id="w3-heat"></canvas>
      <div class="note">纵轴井深 12 m 窗口，横轴 0–360°。橙色虚线框为算法提取区域。</div>
    </div>
    <div class="box">
      <h4>AI 识别结果</h4>
      <div class="pred" id="w3-type">—</div>
      <div class="row"><span>置信度</span><b id="w3-conf">-- %</b></div>
      <div id="w3-probs"></div>
      <div class="row"><span>异常中心井深</span><b id="w3-depth">—</b></div>
      <div class="row"><span>周向角</span><b id="w3-angle">—</b></div>
      <div class="row"><span>轴向长度</span><b id="w3-len">—</b></div>
      <div class="row"><span>壁厚损失率</span><b id="w3-loss">—</b></div>
      <div class="row"><span>教学风险</span><b id="w3-risk">—</b></div>
      <div class="note">权重来自同一训练模型（纯 JS 前向），与完整站点 ONNX 结果一致；本包不含三维视图。</div>
    </div>
  </div>`;

  const ctx = root.querySelector('#w3-heat').getContext('2d');
  let state = { sample: null, loc: null };

  function color(v) {
    const t = Math.min(1, Math.max(0, -v / 3.2));
    const stops = [[0, [15, 59, 63]], [0.25, [30, 150, 140]], [0.55, [200, 200, 90]], [0.8, [246, 144, 35]], [1, [232, 68, 46]]];
    for (let i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        const [t0, c0] = stops[i - 1], [t1, c1] = stops[i];
        const k = (t - t0) / (t1 - t0 || 1);
        return `rgb(${c0[0] + (c1[0] - c0[0]) * k | 0},${c0[1] + (c1[1] - c0[1]) * k | 0},${c0[2] + (c1[2] - c0[2]) * k | 0})`;
      }
    }
    return '#e8442e';
  }

  function draw() {
    const s = state.sample;
    if (!s) return;
    const cv = root.querySelector('#w3-heat');
    const rect = cv.getBoundingClientRect();
    cv.width = Math.max(120, rect.width);
    cv.height = Math.max(160, rect.height);
    const cw = cv.width / W, ch = cv.height / sim.H;
    for (let i = 0; i < sim.H; i++) {
      for (let j = 0; j < W; j++) {
        ctx.fillStyle = color(s.dt[i * W + j]);
        ctx.fillRect(j * cw, i * ch, Math.ceil(cw), Math.ceil(ch));
      }
    }
    if (state.loc) {
      ctx.strokeStyle = '#ff8a3d';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.4;
      for (const r of state.loc.regions) {
        const x = (r.jMin / W) * cv.width, y = (r.iMin / sim.H) * cv.height;
        const w = ((r.jMax - r.jMin + 1) / W) * cv.width, h = ((r.iMax - r.iMin + 1) / sim.H) * cv.height;
        ctx.strokeRect(x, y, w, h);
      }
      ctx.setLineDash([]);
    }
  }

  function generate() {
    const p = {
      label: root.querySelector('#w3-label').value,
      severity: Number(root.querySelector('#w3-sev').value),
      noise: Number(root.querySelector('#w3-noise').value),
      seed: Number(root.querySelector('#w3-seed').value) || 1,
      depth: 1520, angle: 30, axialLength: 1.2, circRange: 60, od: 139.7, wall: 9.17,
    };
    if (p.label === 'Deformation') { p.axialLength = 1.8; p.circRange = 90; }
    if (p.label === 'Crack') { p.axialLength = 2.6; p.circRange = 6; }
    state.sample = sim.sampleFromParams(p);
    state.loc = null;
    draw();
  }

  function renderProbs(probs) {
    root.querySelector('#w3-probs').innerHTML = sim.CLASSES.map((c, i) =>
      `<div style="display:flex;justify-content:space-between;font-size:11px;color:#8fa5bb"><span>${sim.CLASS_ZH[c]}</span><span>${(probs[i] * 100).toFixed(1)}%</span></div>
       <div class="bar"><i style="width:${(probs[i] * 100).toFixed(1)}%"></i></div>`).join('');
  }

  function predict() {
    const s = state.sample;
    if (!s) return;
    const norm = new Float32Array(2 * sim.H * W);
    const mean = card.normalization.mean, std = card.normalization.std;
    for (let i = 0; i < sim.H * W; i++) {
      norm[i] = (s.dr[i] - mean[0]) / std[0];
      norm[sim.H * W + i] = (s.dt[i] - mean[1]) / std[1];
    }
    const t0 = performance.now();
    const logits = forwardWithWeights(norm, WEIGHTS);
    const probs = softmax(logits);
    const ms = performance.now() - t0;
    state.loc = loc.locate(s.dr, s.dt, { ...sim.geometryOf(s), threshold: 4.0, minCells: 6 });
    const p = state.loc.primary;
    const cls = probs.indexOf(Math.max(...probs));
    const ev = loc.evaluate(sim.CLASSES[cls], p, sim.geometryOf(s));
    root.querySelector('#w3-type').textContent = sim.CLASS_ZH[sim.CLASSES[cls]];
    root.querySelector('#w3-conf').textContent = (probs[cls] * 100).toFixed(1) + '%';
    renderProbs(probs);
    if (p) {
      root.querySelector('#w3-depth').textContent = (s.meta.depth0 + p.z).toFixed(1) + ' m';
      root.querySelector('#w3-angle').textContent = p.angle.toFixed(0) + '°';
      root.querySelector('#w3-len').textContent = p.axial.toFixed(2) + ' m';
      root.querySelector('#w3-loss').textContent = Math.max(0, ev.wallLossPct).toFixed(1) + '%';
    } else {
      ['#w3-depth', '#w3-angle', '#w3-len', '#w3-loss'].forEach((k) => (root.querySelector(k).textContent = '未检出'));
    }
    root.querySelector('#w3-risk').textContent = ev.risk;
    root.querySelector('#w3-conf').title = `纯 JS 前向 ${ms.toFixed(0)} ms`;
    draw();
  }

  root.querySelector('#w3-run').addEventListener('click', predict);
  root.querySelector('#w3-rand').addEventListener('click', () => {
    root.querySelector('#w3-label').value = sim.CLASSES[Math.floor(Math.random() * 4)];
    root.querySelector('#w3-seed').value = Math.floor(Math.random() * 999999);
    generate();
  });
  ['#w3-label', '#w3-sev', '#w3-noise', '#w3-seed'].forEach((k) =>
    root.querySelector(k).addEventListener('change', generate));
  window.addEventListener('resize', draw);

  generate();
  predict();
  return { unmount() { window.removeEventListener('resize', draw); } };
}

// 供平台以经典脚本内联后调用
if (typeof window !== 'undefined') window.__WO3_MOUNT__ = mount;