/* WO3 套管损伤智能识别 · 页面协调层 */
import * as sim from './simulator.js';
import * as charts from './charts.js';
import * as inf from './inference.js';
import * as loc from './localization.js';
import { CasingView } from './casing3d.js';
import * as report from './report.js';
import { parseMeasurementFile, downloadImportTemplate } from './dataio.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const state = {
  params: {
    label: 'Corrosion',
    od: 139.7,
    wall: 9.17,
    severity: 45,
    depth: 1520,
    angle: 30,
    axialLength: 1.2,
    circRange: 60,
    noise: 5,
    seed: 20261112,
    internal: true,
  },
  channel: 'dt',
  sample: null,
  prediction: null,
  loc: null,
  evaluation: null,
  card: null,
  builtins: [],
  metrics: null,
  stale: true,
  views: {},
  activeView: 'console',
  view: { r0: 0, r1: 1, c0: 0, c1: 1 },
  localizer: { threshold: 3.6, minCells: 6 },
  regionIndex: 0,
  explanation: null,
};

/* ---------------- 表单 ---------------- */
const FIELDS = [
  { key: 'label', label: '损伤类型', type: 'select', options: sim.CLASSES.map((c) => [c, sim.CLASS_ZH[c]]) },
  { key: 'od', label: '套管外径 (mm)', type: 'number', step: 0.1, min: 80, max: 340 },
  { key: 'wall', label: '初始壁厚 (mm)', type: 'number', step: 0.01, min: 4, max: 30 },
  { key: 'severity', label: '损伤强度 (%)', type: 'range', min: 0, max: 100 },
  { key: 'depth', label: '损伤中心井深 (m)', type: 'number', step: 1, min: 0, max: 6000 },
  { key: 'angle', label: '周向角度 (°)', type: 'number', step: 1, min: 0, max: 359 },
  { key: 'axialLength', label: '轴向长度 (m)', type: 'number', step: 0.1, min: 0.2, max: 10 },
  { key: 'circRange', label: '周向范围 (°)', type: 'number', step: 1, min: 1, max: 360 },
  { key: 'noise', label: '测量噪声 (%)', type: 'range', min: 0, max: 20 },
  { key: 'seed', label: '随机种子', type: 'number', step: 1, min: 1, max: 999999 },
];

function formHTML() {
  return FIELDS.map((f) => {
    const v = state.params[f.key];
    if (f.type === 'select') {
      return `<label class="wide">${f.label}<select data-key="${f.key}">${f.options
        .map(([val, txt]) => `<option value="${val}"${val === v ? ' selected' : ''}>${txt}</option>`)
        .join('')}</select></label>`;
    }
    if (f.type === 'range') {
      return `<label class="wide">${f.label}<span class="range-wrap"><input type="range" data-key="${f.key}" value="${v}" min="${f.min}" max="${f.max}"><b class="range-val">${v}</b></span></label>`;
    }
    return `<label>${f.label}<input type="${f.type}" data-key="${f.key}" value="${v}" ${
      f.min != null ? `min="${f.min}"` : ''
    } ${f.max != null ? `max="${f.max}"` : ''} ${f.step != null ? `step="${f.step}"` : ''}></label>`;
  }).join('');
}

function bindForms() {
  for (const root of $$('#console-form, #sim-form')) {
    root.innerHTML = formHTML();
    root.addEventListener('input', (e) => {
      const key = e.target.dataset.key;
      if (!key) return;
      const val = e.target.type === 'number' || e.target.type === 'range' ? Number(e.target.value) : e.target.value;
      state.params[key] = val;
      if (key === 'label') applyClassDefaults(val);
      const badge = e.target.parentElement && e.target.parentElement.querySelector('.range-val');
      if (badge) badge.textContent = val;
      syncForms(key);
      scheduleGenerate();
    });
  }
}

/* 不同损伤类型的典型几何尺度不同，切换类型时给出合理默认值 */
const CLASS_GEOM = {
  Normal: { axialLength: 1.2, circRange: 60 },
  Corrosion: { axialLength: 1.2, circRange: 60 },
  Deformation: { axialLength: 1.8, circRange: 90 },
  Crack: { axialLength: 2.6, circRange: 6 },
};
function applyClassDefaults(label) {
  const g = CLASS_GEOM[label];
  if (!g) return;
  Object.assign(state.params, g);
}

function syncForms(exceptKey) {
  for (const root of $$('#console-form, #sim-form')) {
    for (const el of $$('[data-key]', root)) {
      if (el.dataset.key === exceptKey) continue;
      const v = state.params[el.dataset.key];
      if (el.type === 'range' || el.type === 'number') {
        if (Number(el.value) !== Number(v)) el.value = v;
      } else if (el.value !== String(v)) el.value = v;
      const badge = el.parentElement && el.parentElement.querySelector('.range-val');
      if (badge) badge.textContent = v;
    }
  }
}

/* ---------------- 样本生成 ---------------- */
let genTimer = null;
function scheduleGenerate() {
  state.stale = true;
  clearTimeout(genTimer);
  genTimer = setTimeout(generate, 160);
}

function generate(keepPrediction = false) {
  state.view = { r0: 0, r1: 1, c0: 0, c1: 1 };
  state.sample = sim.sampleFromParams(state.params);
  state.sample.meta.id = `sim-${state.params.seed}`;
  state.sample.meta.source = 'params';
  if (!keepPrediction) resetResult('参数已修改，请重新识别');
  renderAll();
}

function resetResult(msg) {
  state.prediction = null;
  state.loc = null;
  state.evaluation = null;
  state.explanation = null;
  state.regionIndex = 0;
  state.stale = true;
  $('#r-type').textContent = '—';
  $('#r-conf').textContent = '-- %';
  $('#r-depth').textContent = '—';
  $('#r-angle').textContent = '—';
  $('#r-len').textContent = '—';
  $('#r-area').textContent = '—';
  $('#r-loss').textContent = '—';
  $('#r-risk').textContent = '—';
  $('#r-advice').textContent = '识别后给出辅助分析建议。';
  $('#r-region-count').textContent = '—';
  $('#region-list').innerHTML = '';
  $('#explain-canvas').hidden = true;
  $('#explain-note').textContent = '遮挡敏感性：对输入分块遮挡并重复真实推理，观察目标类别 logit 的下降。';
  $('#console-status').textContent = msg || '尚未识别';
  $('#console-status').style.color = 'var(--ink-4)';
  renderProbBars(null);
  renderReportPreview();
}

function renderProbBars(probs) {
  const box = $('#r-probs');
  const max = probs ? Math.max(...probs) : 0;
  box.innerHTML = sim.CLASSES.map((c, i) => {
    const p = probs ? probs[i] : 0;
    const isTop = probs && p === max;
    return `<div class="prob-row${isTop ? ' top' : ''}">
      <span>${sim.CLASS_ZH[c]}</span>
      <span class="prob-track"><span class="prob-fill" style="width:${(p * 100).toFixed(1)}%"></span></span>
      <span class="prob-val">${probs ? (p * 100).toFixed(1) + '%' : '—'}</span>
    </div>`;
  }).join('');
}

/* ---------------- 渲染 ---------------- */
function renderAll() {
  const s = state.sample;
  if (!s) return;
  renderHeat($('#heatmap'), s, 'console');
  renderHeat($('#heatmap-sim'), s, 'sim');
  charts.drawColorbar($('#colorbar'), state.channel);
  charts.drawColorbar($('#colorbar-sim'), state.channel);
  const labels = state.channel === 'dt'
    ? ['−3.2 mm', '−1.6 mm', '0 mm']
    : ['−3.2 mm', '0', '+3.2 mm'];
  $('#colorbar-labels').innerHTML = labels.map((t) => `<span>${t}</span>`).join('');
  $('#colorbar-labels2').innerHTML = labels.map((t) => `<span>${t}</span>`).join('');
  charts.renderSection($('#section-chart'), { dr: s.dr, dt: s.dt, row: state.selectedRow ?? Math.round(sim.H / 2) });
  charts.renderSection($('#section-chart2'), { dr: s.dr, dt: s.dt, row: state.selectedRow ?? Math.round(sim.H / 2) });
  if (state.views.console3d) {
    state.views.console3d.update(s, { row: state.selectedRow, angle: state.loc && state.loc.primary ? state.loc.primary.angle : null });
    state.views.full3d && state.views.full3d.update(s, { row: state.selectedRow, angle: state.loc && state.loc.primary ? state.loc.primary.angle : null });
  }
  if (state.views.full3d) state.views.full3d.update(s, { row: state.selectedRow, angle: state.loc && state.loc.primary ? state.loc.primary.angle : null });
  updateThreePanel();
  renderReportPreview();
}

function renderHeatmaps() {
  if (!state.sample) return;
  renderHeat($('#heatmap'), state.sample, 'console');
  renderHeat($('#heatmap-sim'), state.sample, 'sim');
}

let lightFrame = 0;
function scheduleHeatmaps() {
  if (lightFrame) return;
  lightFrame = requestAnimationFrame(() => { lightFrame = 0; renderHeatmaps(); });
}

function renderHeat(canvas, s, which) {
  if (!canvas || !canvas.clientWidth) return;
  charts.drawHeatmap(canvas, {
    dr: s.dr, dt: s.dt, channel: state.channel,
    mask: state.loc ? state.loc.mask : null,
    regions: state.loc ? state.loc.regions : null,
    trueMask: s.trueMask || (s.proto ? sim.trueMask(s.proto) : null),
    showTruth: !!state.showTruth,
    showMask: !!state.loc,
    window: [s.meta.depth0, (s.meta.depth1 ?? s.meta.depth0 + sim.WINDOW_M)],
    highlightRow: state.selectedRow,
    view: state.view,
  });
}

function updateThreePanel() {
  if (!state.sample) return;
  const p = state.loc && state.loc.primary;
  $('#t-depth').textContent = state.selectedRow != null ? `${(state.sample.meta.depth0 + (state.selectedRow + 0.5) * ((state.sample.meta.depth1 - state.sample.meta.depth0) / sim.H)).toFixed(2)} m` : '—';
  $('#t-region').textContent = p ? `${(state.sample.meta.depth0 + p.z).toFixed(1)} m / ${p.angle.toFixed(0)}°` : '未检出';
  renderPolar();
}

/** 截面形态（极坐标）：内半径 + 2.5× 显示放大 */
function renderPolar() {
  const el = $('#polar-chart');
  if (!el || !state.sample) return;
  const row = state.selectedRow ?? Math.round(sim.H / 2);
  const drRow = state.sample.dr.subarray(row * sim.W, row * sim.W + sim.W);
  const baseR = sim.ID_MM / 2;
  const data = [];
  for (let j = 0; j < sim.W; j += 2) {
    data.push([(j + 0.5) * (360 / sim.W), +(baseR + drRow[j] * 2.5).toFixed(2)]);
  }
  const chart = el.__chart || (el.__chart = echarts.init(el, null, { renderer: 'canvas' }));
  const vals = data.map((d) => d[1]);
  const rmin = Math.min(...vals) - 0.4, rmax = Math.max(...vals) + 0.4;
  chart.setOption({
    backgroundColor: 'transparent',
    animation: false,
    polar: { center: ['50%', '54%'], radius: '76%' },
    angleAxis: {
      type: 'value', min: 0, max: 360, startAngle: 90,
      axisLabel: { color: '#6f879c', fontSize: 9, formatter: (v) => `${v}°` },
      splitLine: { lineStyle: { color: 'rgba(32,54,79,.55)' } },
      axisLine: { lineStyle: { color: '#20364f' } },
    },
    radiusAxis: {
      min: rmin, max: rmax, axisLabel: { show: false },
      splitLine: { lineStyle: { color: 'rgba(32,54,79,.55)' } },
      axisLine: { show: false },
    },
    tooltip: { backgroundColor: '#0f1b2b', borderColor: '#20364f', textStyle: { color: '#e8f1f8', fontSize: 11 }, formatter: (p) => `${p.value[0].toFixed(0)}° · r=${p.value[1]} mm` },
    series: [{
      type: 'line', coordinateSystem: 'polar', data, closed: true, showSymbol: false,
      lineStyle: { color: '#25c2f0', width: 1.6 }, areaStyle: { color: 'rgba(37,194,240,.14)' },
    }],
  }, true);
  setTimeout(() => chart.resize(), 30);
}

/* ---------------- 识别 ---------------- */
function computeLocalization() {
  if (!state.sample || !state.prediction) return;
  const geom = sim.geometryOf(state.sample);
  state.loc = loc.locate(state.sample.dr, state.sample.dt, { ...geom, ...state.localizer, windowM: state.sample.meta.depth1 - state.sample.meta.depth0 });
  state.regionIndex = Math.max(0, Math.min(state.regionIndex, state.loc.regions.length - 1));
  state.loc.primary = state.loc.regions[state.regionIndex] || null;
  const cls = state.prediction.probs.indexOf(Math.max(...state.prediction.probs));
  state.evaluation = loc.evaluate(sim.CLASSES[cls], state.loc.primary, { ...geom, windowM: state.sample.meta.depth1 - state.sample.meta.depth0 });
  updateLocalizationUI();
}

function updateLocalizationUI() {
  const p = state.loc?.primary;
  if (p) {
    $('#r-depth').textContent = `${(state.sample.meta.depth0 + p.z).toFixed(1)} m`;
    $('#r-angle').textContent = `${p.angle.toFixed(0)}°`;
    $('#r-len').textContent = `${p.axial.toFixed(2)} m`;
    $('#r-area').textContent = `${p.area.toFixed(0)} mm²`;
    $('#r-loss').textContent = `${Math.max(0, state.evaluation.wallLossPct).toFixed(1)} %`;
  } else {
    ['#r-depth', '#r-angle', '#r-len', '#r-area', '#r-loss'].forEach((k) => ($(k).textContent = '未检出'));
  }
  $('#r-risk').textContent = `${state.evaluation.risk}（${state.evaluation.degreePct.toFixed(0)}%）`;
  const confidence = Math.max(...state.prediction.probs);
  const caution = confidence < 0.55 ? ' 当前最大概率偏低，建议人工复核。' : '';
  $('#r-advice').textContent = state.evaluation.advice.join(' ') + caution;
  $('#r-region-count').textContent = `${state.loc.regions.length} 个`;
  $('#region-list').innerHTML = state.loc.regions.length
    ? state.loc.regions.map((r, i) => `<button class="region-item${i === state.regionIndex ? ' on' : ''}" data-region="${i}">
        <b>#${i + 1}</b><span>${(state.sample.meta.depth0 + r.z).toFixed(1)} m · ${r.angle.toFixed(0)}°</span><span>${r.cells}格 / ${r.peakScore.toFixed(1)}σ</span>
      </button>`).join('')
    : '<div class="note">未检出达到当前阈值与最小面积要求的区域。</div>';
  $('#console-status').textContent = `后端 ${state.prediction.backend} · ${state.prediction.ms.toFixed(0)} ms · 阈值 ${state.localizer.threshold.toFixed(1)} · ${state.evaluation.consistent ? '分类与定位一致' : '分类与定位不一致，建议复核'}`;
  $('#console-status').style.color = state.evaluation.consistent ? 'var(--ink-4)' : 'var(--orange)';
}

function selectRegion(index) {
  if (!state.loc?.regions[index]) return;
  state.regionIndex = index;
  state.loc.primary = state.loc.regions[index];
  const cls = state.prediction.probs.indexOf(Math.max(...state.prediction.probs));
  state.evaluation = loc.evaluate(sim.CLASSES[cls], state.loc.primary, { ...sim.geometryOf(state.sample), windowM: state.sample.meta.depth1 - state.sample.meta.depth0 });
  const p = state.loc.primary;
  state.selectedRow = Math.round((p.iMin + p.iMax) / 2);
  updateLocalizationUI();
  renderAll();
  if (state.views.console3d) state.views.console3d.focusRegion(p);
  renderReportPreview();
}

async function predict() {
  if (!state.sample) return;
  const btn = $('#btn-predict');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '识别中…';
  try {
    const status = inf.getStatus();
    if (!status.ready) throw new Error(status.error || '推理后端未就绪');
    const norm = inf.normalize(state.sample.dr, state.sample.dt, status.card.normalization.mean, status.card.normalization.std);
    const pred = await inf.predict(norm);
    state.prediction = pred;
    state.regionIndex = 0;
    computeLocalization();
    const cls = pred.probs.indexOf(Math.max(...pred.probs));
    state.stale = false;
    renderProbBars(pred.probs);
    $('#r-type').textContent = sim.CLASS_ZH[sim.CLASSES[cls]] + (sim.CLASSES[cls] === 'Normal' ? '（未见损伤）' : '');
    $('#r-conf').textContent = (pred.probs[cls] * 100).toFixed(1) + ' %';
    renderAll();
    if (state.views.console3d && state.loc.primary) state.views.console3d.focusRegion(state.loc.primary);
    renderReportPreview();
    refreshFlowVisual();
    toast('识别完成');
  } catch (e) {
    console.error(e);
    $('#console-status').textContent = '识别失败：' + e.message;
    $('#console-status').style.color = 'var(--red)';
    toast('识别失败：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

async function explainPrediction() {
  if (!state.prediction || !state.sample) { toast('请先执行识别'); return; }
  const btn = $('#btn-explain');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '正在重复推理…';
  try {
    const status = inf.getStatus();
    const input = inf.normalize(state.sample.dr, state.sample.dt, status.card.normalization.mean, status.card.normalization.std);
    const cls = state.prediction.probs.indexOf(Math.max(...state.prediction.probs));
    const result = await inf.explainOcclusion(input, cls, 8);
    const full = new Float32Array(sim.H * sim.W);
    const cell = sim.H / result.grid;
    for (let i = 0; i < sim.H; i++) for (let j = 0; j < sim.W; j++) {
      full[i * sim.W + j] = result.heat[Math.floor(i / cell) * result.grid + Math.floor(j / cell)];
    }
    state.explanation = { ...result, full };
    const canvas = $('#explain-canvas');
    canvas.hidden = false;
    charts.drawHeatmap(canvas, {
      dr: full, dt: full, explanation: full, channel: 'cam',
      view: { r0: 0, r1: 1, c0: 0, c1: 1 },
      window: [state.sample.meta.depth0, (state.sample.meta.depth1 ?? state.sample.meta.depth0 + sim.WINDOW_M)],
      showMask: false,
    });
    $('#explain-note').textContent = `遮挡敏感性（${result.runs} 次真实推理）：亮区表示遮挡后 ${sim.CLASS_ZH[sim.CLASSES[cls]]} 类别 logit 下降更多。它不是分割真值，也不等同于传统异常掩膜。`;
  } catch (e) {
    $('#explain-note').textContent = '解释生成失败：' + e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

/* ---------------- 内置样本 ---------------- */
function b64ToInt16(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

function loadBuiltin(b) {
  const dr = new Float32Array(sim.H * sim.W);
  const dt = new Float32Array(sim.H * sim.W);
  const drq = b64ToInt16(b.dr_b64), dtq = b64ToInt16(b.dt_b64);
  for (let i = 0; i < dr.length; i++) {
    dr[i] = drq[i] * b.dr_scale;
    dt[i] = dtq[i] * b.dt_scale;
  }
  const label = b.label;
  // 真值掩膜由 Python 导出（仅用于对照显示）
  let mask = null;
  if (b.mask_b64) {
    const packed = new Uint8Array(atob(b.mask_b64).split('').map((c) => c.charCodeAt(0)));
    mask = new Uint8Array(sim.H * sim.W);
    for (let k = 0; k < mask.length; k++) mask[k] = (packed[k >> 3] >> (k & 7)) & 1;
  }
  const rng = sim.mulberry32(12345);
  const proto = sim.makePrototype(rng, label);
  proto.defect = { kind: label === 'Normal' ? 'none' : label.toLowerCase() };
  state.sample = {
    dr, dt, proto, trueMask: mask,
    meta: {
      label, id: b.id, source: 'builtin',
      depth0: b.depth_range[0], depth1: b.depth_range[1],
      od: 139.7, wall: 9.17, id: 121.36,
      seed: b.id, trueCenter: b.meta && b.meta.true_center_z, trueAngle: b.meta && b.meta.true_center_th,
    },
  };
  state.params.label = label;
  state.params.od = 139.7;
  state.params.wall = 9.17;
  state.params.depth = Math.round((b.depth_range[0] + b.depth_range[1]) / 2);
  state.view = { r0: 0, r1: 1, c0: 0, c1: 1 };
  syncForms();
  state.selectedRow = Math.round(sim.H / 2);
  resetResult(`已载入内置样本 ${b.id}（${sim.CLASS_ZH[label]}），点击开始识别`);
  renderAll();
}

/* ---------------- 页面 ---------------- */
function switchView(name) {
  state.activeView = name;
  $$('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  try { location.hash = '#/' + name; } catch (e) { }
  if (name === 'eval') renderEval();
  if (name === 'three') ensureFull3D();
  if (name === 'flow') refreshFlowVisual();
  if (name === 'console') resizeCharts();
  if (name === 'sim') resizeCharts();
  if (state.views.console3d) state.views.console3d.setVisible(name === 'console');
  if (state.views.full3d) state.views.full3d.setVisible(name === 'three');
}

function resizeCharts() {
  setTimeout(() => {
    renderAll();
    for (const el of ['#section-chart', '#section-chart2']) {
      const c = $(el);
      if (c && c.__chart) c.__chart.resize();
    }
  }, 60);
}

function ensureConsole3D() {
  if (state.views.console3d) return;
  if (!window.THREE_OK) { /* 仍尝试，失败会提示 */ }
  const el = $('#c3d-console');
  if (!el) return;
  state.views.console3d = new CasingView(el, { onSelect: on3DSelect });
  state.views.console3d.setVisible(state.activeView === 'console');
  if (state.sample) state.views.console3d.update(state.sample, { row: state.selectedRow });
}

function ensureFull3D() {
  if (state.views.full3d) {
    state.views.full3d.setVisible(true);
    return;
  }
  const el = $('#c3d-full');
  if (!el) return;
  state.views.full3d = new CasingView(el, { onSelect: on3DSelect });
  state.views.full3d.setVisible(true);
  if (state.sample) state.views.full3d.update(state.sample, { row: state.selectedRow });
}

function on3DSelect({ row, angle }) {
  state.selectedRow = row;
  renderAll();
  const depth = state.sample.meta.depth0 + (row + 0.5) * ((state.sample.meta.depth1 - state.sample.meta.depth0) / sim.H);
  toast(`三维点选：${depth.toFixed(2)} m · ${angle.toFixed(1)}°`);
}

/* ---------------- 实验评价 ---------------- */
let evalRendered = false;
async function renderEval() {
  if (evalRendered) return;
  evalRendered = true;
  try {
    const data = await (await fetch('results/metrics.json', { cache: 'no-cache' })).json();
    const card = state.card || (await (await fetch('models/model_card.json', { cache: 'no-cache' })).json());
    const cfg = await (await fetch('results/config.json', { cache: 'no-cache' })).json();
    state.metrics = data;

    const metrics = [
      [((data.test_acc || 0) * 100).toFixed(1) + '%', '测试集准确率'],
      [(data.macro_f1 || 0).toFixed(3), 'Macro F1'],
      [String(cfg.parameters || '—'), '模型参数量'],
      [String(data.best_epoch || '—'), '最佳验证轮次'],
    ];
    $('#metric-row').innerHTML = metrics.map(([v, l]) => `<div class="metric"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');

    $('#img-curves').src = 'results/training_curves.png?' + Date.now();
    $('#img-cm').src = 'results/confusion_matrix.png?' + Date.now();
    $('#curve-note').textContent = `训练 ${cfg.epochs} 轮，batch ${cfg.batch_size}，AdamW lr=${cfg.lr}，设备 ${cfg.device}。`;

    const rows = Object.entries(data.per_class || {}).map(([k, v]) =>
      `<tr><td>${sim.CLASS_ZH[k] || k}</td><td>${(v.precision * 100).toFixed(1)}%</td><td>${(v.recall * 100).toFixed(1)}%</td><td>${(v.f1 * 100).toFixed(1)}%</td><td>${v.support}</td></tr>`
    ).join('');
    $('#perclass').innerHTML = `<thead><tr><th>类别</th><th>Precision</th><th>Recall</th><th>F1</th><th>样本数</th></tr></thead><tbody>${rows}</tbody>`;
    $('#eval-note').textContent = `测试集 ${data.counts.test} 个样本来自完全未参与训练与验证的原型；指标可由 results/test_predictions.csv 复算。`;

    $('#eval-config').innerHTML = [
      ['数据集', '2000 个模拟样本（4 类 × 500）'],
      ['划分', `训练 ${data.counts.train} / 验证 ${data.counts.val} / 测试 ${data.counts.test}`],
      ['防泄漏', '每类 100 原型 × 5 变体，按原型划分，三集合原型不重叠'],
      ['输入', '2 × 128 × 128（内半径偏差、壁厚偏差）'],
      ['归一化', `mean=[${card.normalization.mean.map((x) => x.toFixed(3)).join(', ')}]`],
      ['模型', `3 层卷积 + 全局池化 + 全连接（${cfg.parameters} 参数）`],
      ['ONNX', `opset 17 · ${(card.bytes / 1024).toFixed(0)} KB · SHA256 ${card.sha256.slice(0, 12)}…`],
      ['随机种子', String(cfg.seed)],
    ].map(([k, v]) => `<div><b>${k}</b><div>${v}</div></div>`).join('');

    const noise = data.noise_curve || [];
    const chart = echarts.init($('#noise-chart'), null, { renderer: 'canvas' });
    chart.setOption({
      backgroundColor: 'transparent',
      grid: { left: 46, right: 18, top: 26, bottom: 30 },
      tooltip: { trigger: 'axis', backgroundColor: '#0f1b2b', borderColor: '#20364f', textStyle: { color: '#e8f1f8' } },
      xAxis: {
        type: 'category', data: noise.map((n) => `${(n.noise_sigma_mm * 1000).toFixed(0)} μm`),
        axisLabel: { color: '#6f879c', fontSize: 10 }, axisLine: { lineStyle: { color: '#20364f' } },
      },
      yAxis: {
        type: 'value', min: 0, max: 1, name: '准确率', nameTextStyle: { color: '#6f879c', fontSize: 9 },
        axisLabel: { color: '#6f879c', fontSize: 10, formatter: (v) => (v * 100).toFixed(0) + '%' },
        splitLine: { lineStyle: { color: 'rgba(32,54,79,.6)' } },
      },
      series: [{
        type: 'line', data: noise.map((n) => +n.acc.toFixed(4)), smooth: true, symbolSize: 7,
        lineStyle: { width: 2.4, color: '#25c2f0' }, itemStyle: { color: '#25c2f0' },
        areaStyle: { color: 'rgba(37,194,240,.14)' }, label: { show: true, color: '#c3d3e0', fontSize: 10, formatter: (p) => (p.value * 100).toFixed(1) + '%' },
      }],
    });
    loadBaselineAndCases();
    loadLocalizationMetrics();
  } catch (e) {
    console.error(e);
    $('#metric-row').innerHTML = `<div class="metric"><div class="v">—</div><div class="l">指标加载失败：${e.message}</div></div>`;
  }
}

/* ---------------- 传统方法对比与错例图册 ---------------- */
async function loadBaselineAndCases() {
  try {
    const b = await (await fetch('results/baseline.json', { cache: 'no-cache' })).json();
    const rows = b.results.map((r) => `<tr><td>${r.name}</td>
      <td>${(r.accuracy * 100).toFixed(1)}%</td>
      <td>${r.macro_f1.toFixed(3)}</td>
      <td style="color:var(--ink-4);font-size:11.5px">${typeof r.seconds === 'number' ? r.seconds + ' s' : r.seconds}</td></tr>`).join('');
    $('#baseline-table').innerHTML = `<thead><tr><th>方法</th><th>准确率</th><th>Macro F1</th><th>训练耗时</th></tr></thead><tbody>${rows}</tbody>`;
    $('#baseline-note').textContent = `${b.features}；与 CNN 使用完全相同的原型划分与测试集（${b.split.test} 个样本），因此差距来自表征与模型，而不是数据。`;
  } catch (e) {
    $('#baseline-table').innerHTML = `<tbody><tr><td>未找到 baseline.json，请先运行 python/baseline_cases.py</td></tr></tbody>`;
  }
  try {
    const c = await (await fetch('results/case_index.json', { cache: 'no-cache' })).json();
    $('#img-case-correct').src = 'results/cases_correct.jpg?' + Date.now();
    $('#img-case-error').src = 'results/cases_error.jpg?' + Date.now();
    $('#case-correct-note').textContent = `测试集 ${c.counts.correct + c.counts.wrong} 个样本中正确 ${c.counts.correct} 个；图中为随机抽取的 6 个。`;
    $('#case-error-note').textContent = `错误 ${c.counts.wrong} 个，主要集中在低强度破裂与正常椭圆度之间：${c.wrong
      .map((w) => `${w.true}→${w.pred}`)
      .slice(0, 4)
      .join('，')}。`;
  } catch (e) {
    $('#case-error-note').textContent = '未找到 case_index.json，请先运行 python/baseline_cases.py';
  }
}

async function loadLocalizationMetrics() {
  try {
    const m = await (await fetch('results/localization_metrics.json', { cache: 'no-cache' })).json();
    const rows = [
      ['像素 IoU（微平均）', m.pixel_iou.toFixed(3)],
      ['区域 Precision / Recall / F1', `${m.region_precision.toFixed(3)} / ${m.region_recall.toFixed(3)} / ${m.region_f1.toFixed(3)}`],
      ['损伤样本检出率', `${(m.damaged_sample_detection_rate * 100).toFixed(1)}%`],
      ['正常样本误报率', `${(m.normal_false_positive_rate * 100).toFixed(1)}%`],
      ['中心深度 MAE', `${m.depth_mae_m.toFixed(3)} m`],
      ['中心角度 MAE', `${m.angle_mae_deg.toFixed(1)}°`],
      ['平均检出区域数', m.mean_detected_regions.toFixed(2)],
    ];
    $('#localization-table').innerHTML = `<tbody>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</tbody>`;
    $('#img-localization-pr').src = 'results/localization_threshold_curve.png?' + Date.now();
    $('#localization-note').textContent = `阈值 ${m.threshold} 在验证集上按“正常样本误报率≤5%时最大化区域F1”选择；测试集 ${m.counts.samples} 个样本未参与选参。区域指标低于分类准确率，说明定位仍是主要瓶颈，数值未经修饰。`;
  } catch (e) {
    $('#localization-table').innerHTML = '<tbody><tr><td>未找到定位评价结果，请运行 python/evaluate_localization.py</td></tr></tbody>';
  }
}

/* ---------------- 报告 ---------------- */
function renderReportPreview() {
  const el = $('#report-preview');
  if (!el) return;
  if (!state.prediction) {
    el.textContent = '尚未生成结果，请先在“智能识别”中点击开始识别。';
    return;
  }
  const r = report.buildReport(state);
  const p = r.localization.regions[0];
  const safeId = String(r.sample.id).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  el.innerHTML = `<b>样本</b>：${safeId}（${r.sample.source}） · 窗口 ${r.sample.depth_range_m.join(' – ')} m<br>
    <b>识别</b>：${r.model.predicted}，置信度 ${(r.model.confidence * 100).toFixed(1)}%，后端 ${r.model.backend}，耗时 ${r.model.inference_ms} ms<br>
    <b>定位</b>：${p ? `${p.depth_m} m / ${p.angle_deg}° · 轴向 ${p.axial_length_m} m · 面积 ${p.area_mm2} mm²` : '未检出显著异常'}<br>
    <b>评价</b>：程度 ${r.evaluation.degree_pct}% · 教学风险 ${r.evaluation.teaching_risk} · ${r.evaluation.consistent ? '分类与定位一致' : '分类与定位不一致'}<br>
    <span style="color:#6f879c">模型 ${r.model.name} v${r.model.version}，SHA256 ${String(r.model.sha256).slice(0, 16)}…</span>`;
}

function captureImages() {
  const imgs = [];
  try {
    const heat = $('#heatmap');
    imgs.push(heat.toDataURL('image/png'));
  } catch (e) { imgs.push(''); }
  try {
    const view = state.views.console3d;
    imgs.push(view ? view.capture() : '');
  } catch (e) { imgs.push(''); }
  return imgs;
}

/* ---------------- 交互绑定 ---------------- */
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), 2200);
}

function bindHeatInteractions(canvas, tip) {
  let dragging = false, lastX = 0, lastY = 0;

  canvas.addEventListener('wheel', (e) => {
    if (!state.sample) return;
    e.preventDefault();
    const g = canvas._geom;
    if (!g) return;
    const rect = canvas.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (e.clientX - rect.left - g.padL) / g.imgW));
    const fy = Math.min(1, Math.max(0, (e.clientY - rect.top - g.padT) / g.imgH));
    state.view = charts.zoomAt(state.view, fx, fy, e.deltaY > 0 ? 1.18 : 0.85);
    scheduleHeatmaps();
  }, { passive: false });

  canvas.addEventListener('mousedown', (e) => {
    dragging = true; lastX = e.clientX; lastY = e.clientY;
    canvas.style.cursor = 'grabbing';
  });
  window.addEventListener('mouseup', () => { dragging = false; canvas.style.cursor = 'crosshair'; });
  canvas.addEventListener('mousemove', (e) => {
    if (dragging) {
      const g = canvas._geom;
      if (!g) return;
      const v = state.view;
      const dx = (e.clientX - lastX) / g.imgW * (v.c1 - v.c0);
      const dy = (e.clientY - lastY) / g.imgH * (v.r1 - v.r0);
      state.view = charts.clampView({ r0: v.r0 - dy, r1: v.r1 - dy, c0: v.c0 - dx, c1: v.c1 - dx });
      lastX = e.clientX; lastY = e.clientY;
      scheduleHeatmaps();
      return;
    }
    if (!state.sample) return;
    const hit = charts.hitTest(canvas, e, { dr: state.sample.dr, dt: state.sample.dt, channel: state.channel, window: [state.sample.meta.depth0, (state.sample.meta.depth1 ?? state.sample.meta.depth0 + sim.WINDOW_M)] });
    if (!hit) { tip.style.display = 'none'; return; }
    tip.style.display = 'block';
    tip.style.left = Math.min(canvas.clientWidth - 150, e.offsetX + 12) + 'px';
    tip.style.top = Math.max(4, e.offsetY - 34) + 'px';
    tip.innerHTML = `${hit.depth.toFixed(2)} m · ${hit.angle.toFixed(1)}°<br>${state.channel === 'dt' ? '壁厚偏差' : '内半径偏差'} ${hit.value.toFixed(2)} mm`;
  });
  canvas.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
  canvas.addEventListener('dblclick', () => { state.view = { r0: 0, r1: 1, c0: 0, c1: 1 }; scheduleHeatmaps(); });
  canvas.addEventListener('click', (e) => {
    if (!state.sample || dragging) return;
    const hit = charts.hitTest(canvas, e, { dr: state.sample.dr, dt: state.sample.dt, channel: state.channel });
    if (!hit) return;
    state.selectedRow = hit.row;
    renderAll();
  });
}

function onChannel(ch) {
  state.channel = ch;
  $$('#console-channel button, #sim-channel button').forEach((b) => b.classList.toggle('on', b.dataset.ch === ch));
  renderAll();
}

function initNav() {
  $$('#nav button').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
  const hash = (location.hash || '').replace(/^#\/?/, '');
  if (hash && $(`#view-${hash}`)) switchView(hash);
}

/* ---------------- 技术流程看板 ---------------- */
const FLOW_METRICS = [
  ['2000', '模拟样本'],
  ['23,924', '模型参数'],
  ['96.3%', '测试准确率'],
  ['4.0', '定位阈值'],
  ['≈9 ms', '浏览器推理'],
  ['65 次', '解释推理'],
];

const FLOW = [
  {
    t: '检测数据输入', short: 'dr / dt · mm', tag: '128×128×2', phase: 0, visual: 'heat',
    i: '教学模拟器、内置样本或用户导入的 CSV/JSON',
    o: '内半径偏差 dr 与壁厚偏差 dt 两个测量通道',
    artifact: 'data/samples/builtin.json',
    code: 'js/simulator.js · js/dataio.js',
    p: '深度窗口 12 m、周向 0–360°。导入数据会校验列名、角度范围与数值有效性，并重采样到 128×128。',
    trap: '单位与深度基准不统一，是后续所有误差的源头。',
  },
  {
    t: '数据预处理', short: 'z-score', tag: 'train stats', phase: 0, visual: 'heat',
    i: '原始矩阵 + 训练集统计量',
    o: '零均值单位方差张量',
    artifact: 'models/preprocessing.json',
    code: 'js/inference.js#normalize',
    p: '均值/标准差只由训练集计算，验证集、测试集与网页推理共用同一组统计量；模型卡里固化了这份参数。',
    trap: '按当前样本自行标准化，会让推理分布与训练不一致。',
  },
  {
    t: '特征表征', short: '2 × 128 × 128', tag: 'channel stack', phase: 0, visual: 'heat',
    i: '归一化后的双通道矩阵',
    o: '供卷积网络读取的特征图',
    artifact: '—',
    code: 'js/charts.js',
    p: '角度是周期量、深度是连续量，卷积核天然适配局部损伤形态；不依赖人工特征，避免把“面积大小”当成类别捷径。',
    trap: '角度滚动增强若不做环绕，会切断跨 0° 的损伤。',
  },
  {
    t: 'CNN 分类', short: '3×Conv → GAP → FC', tag: 'ONNX · 9 ms', phase: 1, visual: 'probs',
    i: '1×2×128×128 归一化张量',
    o: '4 类 logits → softmax 概率',
    artifact: 'models/casing_cnn.onnx',
    code: 'python/model.py · js/inference.js',
    p: '三层卷积 + BN + 池化 + 全局平均池化 + 全连接；导出 ONNX 后由浏览器推理，模型文件下载后还会核对 SHA256。',
    trap: '不得把用户选择的类型当作预测结果；softmax 分数尚未校准，不能直接视为真实正确概率。',
  },
  {
    t: '异常提取', short: 'median/MAD → 连通域', tag: '不读标签', phase: 2, visual: 'mask',
    i: '同一份测量矩阵（不含标签与真值）',
    o: '异常掩膜、连通区域与区域统计',
    artifact: 'models/localization_config.json',
    code: 'js/localization.js · python/evaluate_localization.py',
    p: '稳健基线 → 阈值 4.0 → 开运算 → 八邻域连通域（周向首尾相接）→ 过滤小于 6 格的区域，输出位置、角度、长度与面积。',
    trap: '阈值必须在验证集上选；用测试集调阈值等于提前看答案。',
  },
  {
    t: '损伤评价', short: 'loss / deform / risk', tag: '教学规则', phase: 3, visual: 'mask',
    i: '分类结果 + 区域统计量',
    o: '壁厚损失率、变形率、教学风险等级',
    artifact: 'results/localization_metrics.json',
    code: 'js/localization.js#evaluate',
    p: '由区域内壁厚变化的分位数换算损失率，按公开规则映射低/中/高，并单独判断分类与定位是否一致。',
    trap: '内径变化不等于壁厚损失；风险等级不是工业安全评价标准。',
  },
  {
    t: '可视化联动', short: '2D ⇄ 3D ⇄ 截面', tag: '同一状态', phase: 3, visual: 'mask',
    i: '样本状态 + 区域 + 选中深度',
    o: '热力图、截面曲线、三维模型与剖切视图',
    artifact: 'js/casing3d.js · js/charts.js',
    code: 'js/app.js#renderAll',
    p: '三个视图读取同一份 AppState：点二维选深度、点三维反推深度与角度；缩放只重绘二维，离开页面暂停三维渲染。',
    trap: '三维径向放大倍数必须在界面标注，否则会被当成真实尺寸。',
  },
  {
    t: '检测报告', short: 'JSON / CSV / HTML', tag: '含 SHA256', phase: 3, visual: 'report',
    i: '样本、模型、定位、评价与截图',
    o: '结构化 JSON、原始矩阵 CSV、可打印 HTML',
    artifact: 'js/report.js',
    code: 'js/report.js',
    p: '报告固定写入模型哈希、推理后端、分类与定位一致性以及局限声明；CSV 可直接用 Python 复算矩阵。',
    trap: 'WebGL 截图必须同帧渲染后读取，否则导出的三维图是空白。',
  },
];

function renderFlow() {
  const metrics = $('#flow-metrics');
  if (metrics && !metrics.dataset.done) {
    metrics.innerHTML = FLOW_METRICS.map(([v, l]) => `<div class="flow-metric"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');
    metrics.dataset.done = '1';
  }

  const byPhase = { 0: [], 1: [], 2: [], 3: [] };
  FLOW.forEach((f, i) => byPhase[f.phase].push(i));
  for (const [phase, list] of Object.entries(byPhase)) {
    const box = $(`.phase-cards[data-phase="${phase}"]`);
    if (!box) continue;
    box.innerHTML = list.map((i) => {
      const f = FLOW[i];
      return `<button class="flow-node" data-step="${i}">
        <span class="idx">${String(i + 1).padStart(2, '0')}</span>
        <span class="nm">${f.t}</span>
        <span class="meta">${f.short}</span>
        <span class="tag">${f.tag}</span>
      </button>`;
    }).join('');
  }

  $('#view-flow').addEventListener('click', (e) => {
    const b = e.target.closest('.flow-node');
    if (!b) return;
    selectFlowStep(Number(b.dataset.step));
  });
  selectFlowStep(0);
}

function selectFlowStep(i) {
  const f = FLOW[i];
  state.flowStep = i;
  $$('#view-flow .flow-node').forEach((b) => b.classList.toggle('on', Number(b.dataset.step) === i));
  $('#flow-detail').innerHTML = `<h3>${String(i + 1).padStart(2, '0')} · ${f.t}</h3>
    <div class="kv"><span>输入</span><b>${f.i}</b></div>
    <div class="kv"><span>输出</span><b>${f.o}</b></div>
    <div class="kv"><span>产物 / 配置</span><b style="font-family:var(--mono);font-size:11.5px">${f.artifact}</b></div>
    <div class="kv"><span>实现位置</span><b style="font-family:var(--mono);font-size:11.5px">${f.code}</b></div>
    <p>${f.p}</p>
    <div class="trap">常见问题：${f.trap}</div>`;
  renderFlowVisual(i, f.visual);
}

function refreshFlowVisual() {
  if (state.flowStep == null) return;
  renderFlowVisual(state.flowStep, FLOW[state.flowStep].visual);
}

function renderFlowVisual(i, kind) {
  const body = $('#flow-visual-body');
  const tag = $('#flow-visual-tag');
  const note = $('#flow-visual-note');
  if (!body) return;

  if (kind === 'probs') {
    tag.textContent = 'softmax 输出';
    const probs = state.prediction?.probs;
    if (!probs) {
      body.innerHTML = '<div class="flow-empty">先在“智能识别”里执行一次识别，这里会显示当前样本的四类概率。</div>';
      note.textContent = '概率来自浏览器端 ONNX 推理，不是随机数。';
      return;
    }
    const top = Math.max(...probs);
    body.innerHTML = `<div class="flow-probs">${sim.CLASSES.map((c, k) => `
      <div class="flow-prob${probs[k] === top ? ' top' : ''}">
        <span>${sim.CLASS_ZH[c]}</span>
        <span class="trk"><span class="fil" style="width:${(probs[k] * 100).toFixed(1)}%"></span></span>
        <b>${(probs[k] * 100).toFixed(1)}%</b>
      </div>`).join('')}</div>`;
    note.textContent = `当前样本：${state.sample?.meta?.id || '—'}，后端 ${state.prediction.backend}，耗时 ${state.prediction.ms.toFixed(0)} ms。`;
    return;
  }

  if (kind === 'report') {
    tag.textContent = '报告字段';
    note.textContent = '报告只在生成时读取当前结果，不缓存旧数据。';
    body.innerHTML = `<div class="flow-report">
      <div><span>样本来源</span><b>${state.sample?.meta?.source || '—'}</b></div>
      <div><span>模型 SHA256</span><b>${(state.card?.sha256 || '—').slice(0, 12)}…</b></div>
      <div><span>推理后端</span><b>${state.prediction?.backend || '—'}</b></div>
      <div><span>预测类型</span><b>${state.prediction ? sim.CLASS_ZH[sim.CLASSES[state.prediction.probs.indexOf(Math.max(...state.prediction.probs))]] : '—'}</b></div>
      <div><span>检出区域</span><b>${state.loc?.regions?.length ?? '—'} 个</b></div>
      <div><span>导出格式</span><b>JSON / CSV / HTML</b></div>
    </div>`;
    return;
  }

  tag.textContent = kind === 'mask' ? '含算法区域' : '壁厚偏差通道';
  if (!state.sample) {
    body.innerHTML = '<div class="flow-empty">等待样本载入…</div>';
    return;
  }
  body.innerHTML = '<canvas id="flow-canvas"></canvas>';
  const canvas = $('#flow-canvas');
  requestAnimationFrame(() => {
    charts.drawHeatmap(canvas, {
      dr: state.sample.dr, dt: state.sample.dt, channel: 'dt',
      mask: state.loc?.mask || null, regions: state.loc?.regions || null,
      showMask: kind === 'mask' && !!state.loc,
      window: [state.sample.meta.depth0, (state.sample.meta.depth1 ?? state.sample.meta.depth0 + sim.WINDOW_M)],
      highlightRow: kind === 'mask' ? state.selectedRow : null,
      view: { r0: 0, r1: 1, c0: 0, c1: 1 },
    });
  });
  note.textContent = kind === 'mask'
    ? '橙色虚线为异常提取算法给出的区域；虚线只在定位支路开启后出现。'
    : '同一份测量矩阵在分类支路中不叠加任何区域标注。';
}

/* ---------------- 启动 ---------------- */
async function boot() {
  initNav();
  bindForms();
  resetResult('尚未识别');
  renderProbBars(null);
  renderFlow();

  $('#btn-predict').addEventListener('click', predict);
  for (const [id, key] of [['#threshold-input', 'threshold'], ['#mincells-input', 'minCells']]) {
    $(id).addEventListener('input', (e) => {
      state.localizer[key] = Number(e.target.value);
      $(key === 'threshold' ? '#threshold-value' : '#mincells-value').textContent = state.localizer[key];
      if (state.prediction) { computeLocalization(); scheduleHeatmaps(); renderReportPreview(); }
    });
  }
  $('#region-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-region]');
    if (b) selectRegion(Number(b.dataset.region));
  });
  $('#import-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const sample = parseMeasurementFile(file.name, await file.text());
      state.sample = sample;
      state.params.depth = Math.round((sample.meta.depth0 + sample.meta.depth1) / 2);
      state.params.od = sample.meta.od;
      state.params.wall = sample.meta.wall;
      state.view = { r0: 0, r1: 1, c0: 0, c1: 1 };
      syncForms();
      resetResult(`已导入 ${file.name}，点击开始识别`);
      $('#import-status').textContent = `已导入 ${file.name}：${sample.meta.originalGrid.join('×')} → 128×128。${sample.meta.warnings.join(' ')}`;
      renderAll();
      toast('数据导入成功');
    } catch (err) {
      $('#import-status').textContent = '导入失败：' + err.message;
      toast('导入失败：' + err.message);
    } finally { e.target.value = ''; }
  });
  $('#btn-import-template').addEventListener('click', () => {
    const url = URL.createObjectURL(downloadImportTemplate());
    const a = document.createElement('a'); a.href = url; a.download = 'wo3-measurements-template.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $('#btn-explain').addEventListener('click', explainPrediction);
  $('#btn-cutaway').addEventListener('click', () => {
    if (!state.views.full3d) ensureFull3D();
    const v = state.views.full3d;
    v.cutaway = !v.cutaway;
    v.update(state.sample, { row: state.selectedRow, angle: state.loc?.primary?.angle });
    $('#btn-cutaway').textContent = v.cutaway ? '关闭剖切' : '剖切显示（查看内壁）';
  });
  $('#btn-zoom-region').addEventListener('click', () => {
    if (!state.loc || !state.loc.primary) { toast('请先执行识别，且当前样本需检出异常'); return; }
    const p = state.loc.primary;
    state.view = charts.viewOfRegion(p, 0.9);
    state.selectedRow = Math.round((p.iMin + p.iMax) / 2);
    renderAll();
    toast('已放大到损伤区域，双击热力图可复位');
  });
  $('#btn-truth').addEventListener('click', () => {
    state.showTruth = !state.showTruth;
    $('#btn-truth').classList.toggle('outline', !!state.showTruth);
    $('#btn-truth').textContent = state.showTruth ? '隐藏模拟真值' : '对照真值';
    renderAll();
  });
  $('#btn-random').addEventListener('click', () => randomize());
  $('#btn-random2').addEventListener('click', () => randomize());
  $('#btn-reset').addEventListener('click', resetParams);
  $('#btn-reset2').addEventListener('click', resetParams);
  $('#btn-apply').addEventListener('click', () => { generate(); toast('参数已应用'); });
  $('#btn-c3d-mode').addEventListener('click', () => {
    const view = state.views.console3d;
    if (!view) return;
    const mode = view.cycleMode();
    $('#c3d-mode-label').textContent = mode === 'normal' ? '正常几何' : '损伤几何';
    $('#btn-c3d-mode').textContent = mode === 'normal' ? '切换损伤几何' : '切换正常几何';
  });
  $$('#three-mode button').forEach((b) => b.addEventListener('click', () => {
    $$('#three-mode button').forEach((x) => x.classList.toggle('on', x === b));
    if (!state.views.full3d) ensureFull3D();
    if (state.views.full3d) {
      state.views.full3d.mode = b.dataset.mode === 'normal' ? 'normal' : 'damaged';
      state.views.full3d.update(state.sample, { row: state.selectedRow });
    }
  }));
  $$('#console-channel button').forEach((b) => b.addEventListener('click', () => onChannel(b.dataset.ch)));
  $$('#sim-channel button').forEach((b) => b.addEventListener('click', () => onChannel(b.dataset.ch)));

  bindHeatInteractions($('#heatmap'), $('#heat-tip'));
  bindHeatInteractions($('#heatmap-sim'), $('#heat-tip2'));

  $('#btn-dl-json').addEventListener('click', () => {
    report.downloadJSON(report.buildReport(state), `wo3-${state.sample.meta.id || 'sample'}.json`);
  });
  $('#btn-dl-csv').addEventListener('click', () => {
    report.downloadCSV(state, `wo3-${state.sample.meta.id || 'sample'}-measurements.csv`);
  });
  $('#btn-report').addEventListener('click', () => {
    if (!state.prediction) { toast('请先执行识别'); return; }
    report.openHTMLReport(state, captureImages());
  });
  $('#btn-report-html').addEventListener('click', () => {
    if (!state.prediction) { toast('请先执行识别'); return; }
    report.openHTMLReport(state, captureImages());
  });
  $('#btn-report-json').addEventListener('click', () => report.downloadJSON(report.buildReport(state), 'wo3-report.json'));
  $('#btn-report-csv').addEventListener('click', () => report.downloadCSV(state, 'wo3-measurements.csv'));
  $('#btn-focus-region').addEventListener('click', () => {
    if (!state.views.full3d || !state.loc || !state.loc.primary) { toast('暂无异常区域'); return; }
    state.views.full3d.focusRegion(state.loc.primary);
    toast('已定位到异常区域');
  });

  window.addEventListener('hashchange', () => {
    const h = (location.hash || '').replace(/^#\/?/, '');
    if (h && $(`#view-${h}`)) switchView(h);
  });
  window.addEventListener('resize', () => {
    for (const el of ['#section-chart', '#section-chart2']) {
      const c = $(el);
      if (c && c.__chart) c.__chart.resize();
    }
  });

  // 定位阈值：优先使用验证集标定结果
  try {
    const cfg = await (await fetch('models/localization_config.json', { cache: 'no-cache' })).json();
    if (Number(cfg.threshold) > 0) state.localizer.threshold = Number(cfg.threshold);
    if (Number(cfg.minCells) > 0) state.localizer.minCells = Number(cfg.minCells);
  } catch { /* 使用默认 3.6 / 6 */ }
  $('#threshold-input').value = state.localizer.threshold;
  $('#threshold-value').textContent = state.localizer.threshold;
  $('#mincells-input').value = state.localizer.minCells;
  $('#mincells-value').textContent = state.localizer.minCells;

  // 模型与内置样本
  const status = await inf.init();
  state.card = status.card;
  const chip = $('#model-chip');
  if (status.ready) {
    chip.classList.add(status.verification === 'mismatch' ? 'warn' : 'ok');
    $('#model-status').textContent = status.backend === 'onnx-wasm'
      ? `ONNX · WASM${status.verification === 'verified' ? ' · 已校验' : ''}`
      : 'JS 前向（回退）';
  } else {
    chip.classList.add('warn');
    $('#model-status').textContent = '模型未就绪';
    $('#console-status').textContent = status.error || '';
  }

  try {
    const b = await (await fetch('data/samples/builtin.json', { cache: 'no-cache' })).json();
    state.builtins = b.samples || [];
    const sel = $('#builtin-select');
    state.builtins.forEach((s, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = `${s.id} · ${sim.CLASS_ZH[s.label]}`;
      sel.appendChild(o);
    });
    sel.addEventListener('change', () => {
      const i = Number(sel.value);
      if (Number.isNaN(i) || !state.builtins[i]) return;
      loadBuiltin(state.builtins[i]);
    });
  } catch (e) {
    console.warn('builtin samples unavailable', e);
  }

  // 初始样本：与界面示意一致的腐蚀样本
  const corr = state.builtins.find((b) => b.label === 'Corrosion');
  if (corr) loadBuiltin(corr);
  else generate(true);

  ensureConsole3D();
  if (state.sample) {
    state.views.console3d.update(state.sample, { row: state.selectedRow });
    state.views.full3d && state.views.full3d.update(state.sample, { row: state.selectedRow });
  }
  refreshFlowVisual();

  // 调试/端到端测试入口（不参与页面逻辑）
  window.__WO3 = { state, inf, sim, predict, views: state.views, computeLocalization, captureImages, selectRegion };
}

function randomize() {
  const { params, sample } = sim.randomSample(state.params);
  state.params = params;
  state.sample = sample;
  state.sample.meta.source = 'params';
  state.view = { r0: 0, r1: 1, c0: 0, c1: 1 };
  syncForms();
  state.selectedRow = Math.round(sim.H / 2);
  resetResult('已生成随机样本，点击开始识别');
  renderAll();
  toast('已生成随机样本');
}

function resetParams() {
  state.params = { label: 'Corrosion', od: 139.7, wall: 9.17, severity: 45, depth: 1520, angle: 30, axialLength: 1.2, circRange: 60, noise: 5, seed: 20261112, internal: true };
  syncForms();
  state.selectedRow = Math.round(sim.H / 2);
  generate();
  toast('参数已重置');
}

document.addEventListener('visibilitychange', () => {
  const visible = !document.hidden;
  if (state.views.console3d) state.views.console3d.setVisible(visible && state.activeView === 'console');
  if (state.views.full3d) state.views.full3d.setVisible(visible && state.activeView === 'three');
});

window.addEventListener('DOMContentLoaded', boot);
