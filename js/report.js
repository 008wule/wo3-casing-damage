/* 检测报告：JSON / CSV / 可打印 HTML（打印对话框可直接另存为 PDF）。 */
import { H, W, WINDOW_M, DZ, DTH, geometryOf } from './simulator.js';

export function buildReport(state) {
  const { sample, params, prediction, loc, evaluation, card } = state;
  const region = loc && loc.primary;
  const cls = prediction ? prediction.probs.indexOf(Math.max(...prediction.probs)) : null;
  return {
    report: 'WO3 套管损伤智能识别检测报告',
    generated_at: new Date().toISOString(),
    sample: {
      id: sample.meta.id || `sim-${params.seed}`,
      source: sample.meta.source === 'builtin' ? '内置测试样本（Python 生成）' : sample.meta.source === 'import' ? '用户导入测量数据（本地文件）' : '浏览器模拟（参数生成）',
      seed: sample.meta.source === 'import' ? null : (sample.meta.seed ?? params.seed),
      label_simulated: sample.meta.label,
      depth_range_m: [round(sample.meta.depth0, 3), round(sample.meta.depth1 ?? sample.meta.depth0 + WINDOW_M, 3)],
      grid: { rows: H, cols: W, window_m: round((sample.meta.depth1 ?? sample.meta.depth0 + WINDOW_M) - sample.meta.depth0, 3) },
      disclaimer: sample.meta.source === 'import' ? '用户导入数据，来源与仪器标定需由使用者确认；模型在合成数据上训练，结果仅供教学分析。' : '教学模拟数据，不代表任何真实井的测量结果。',
      warnings: sample.meta.warnings || [],
    },
    casing: {
      od_mm: geometryOf(sample).od, wall_mm: geometryOf(sample).wall, id_mm: round(geometryOf(sample).id, 2),
      depth_center_m: sample.meta.source === 'import' ? null : params.depth, angle_deg: sample.meta.source === 'import' ? null : params.angle,
      axial_length_m: sample.meta.source === 'import' ? null : params.axialLength, circumferential_range_deg: sample.meta.source === 'import' ? null : params.circRange,
      simulated_severity_pct: sample.meta.source === 'import' ? null : params.severity, noise_pct: sample.meta.source === 'import' ? null : params.noise,
    },
    model: prediction ? {
      name: card?.name || 'wo3-casing-cnn',
      version: card?.version,
      sha256: card?.sha256,
      backend: prediction.backend,
      classes: card?.classes,
      probs: Object.fromEntries((card?.classes || []).map((c, i) => [c, round(prediction.probs[i], 5)])),
      predicted: card?.classes ? card.classes[cls] : null,
      confidence: round(prediction.probs[cls], 5),
      inference_ms: round(prediction.ms, 1),
      note: 'CNN 仅负责损伤类型分类。',
    } : null,
    localization: region ? {
      method: '稳健基线（中位数/MAD）+ 阈值 + 连通域分析；仅读取测量通道',
      threshold: loc.threshold,
      regions: loc.regions.map((r) => ({
        depth_m: round(sample.meta.depth0 + r.z, 3),
        angle_deg: round(r.angle, 1),
        axial_length_m: round(r.axial, 3),
        area_mm2: round(r.area, 1),
        cells: r.cells,
        peak_score: round(r.peakScore, 2),
        mean_wall_change_mm: round(r.meanDt, 3),
        mean_inner_change_mm: round(r.meanDr, 3),
      })),
    } : { regions: [], note: '未检出显著异常区域' },
    evaluation: evaluation ? {
      wall_loss_pct: round(evaluation.wallLossPct, 2),
      deformation_pct: round(evaluation.deformPct, 2),
      degree_pct: round(evaluation.degreePct, 2),
      teaching_risk: evaluation.risk,
      rule: evaluation.ruleNote,
      consistent: evaluation.consistent,
      advice: evaluation.advice,
    } : null,
    limitation: [
      sample.meta.source === 'import' ? '模型使用合成数据训练，导入数据的现场适用性未经验证。' : '全部数据为教学模拟，未经真实测井资料检验。',
      '模型只识别 Normal / Corrosion / Deformation / Crack 四类单损伤，不覆盖复合损伤与磨损、错断。',
      '位置与尺寸由异常提取算法给出，分辨率受 128×128 网格限制。',
      '风险等级为公开教学规则，不构成工业安全评价结论。',
    ],
  };
}

function round(v, n) {
  if (v == null || Number.isNaN(v)) return null;
  const p = 10 ** n;
  return Math.round(v * p) / p;
}

export function downloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  triggerDownload(blob, filename);
}

export function downloadCSV(state, filename) {
  const { sample } = state;
  const lines = ['depth_m,angle_deg,dr_inner_mm,dt_wall_mm'];
  const z0 = sample.meta.depth0;
  for (let i = 0; i < H; i++) {
    for (let j = 0; j < W; j++) {
      lines.push([
        (z0 + (i + 0.5) * ((sample.meta.depth1 ?? z0 + WINDOW_M) - z0) / H).toFixed(4),
        ((j + 0.5) * DTH).toFixed(3),
        sample.dr[i * W + j].toFixed(3),
        sample.dt[i * W + j].toFixed(3),
      ].join(','));
    }
  }
  triggerDownload(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }), filename);
}

function escapeHTML(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }

export function openHTMLReport(state, images) {
  const r = buildReport(state);
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>WO3 套管损伤智能识别检测报告</title>
<style>
 body{font-family:"Microsoft YaHei",system-ui,sans-serif;color:#17202a;max-width:900px;margin:32px auto;padding:0 24px;line-height:1.75}
 h1{font-size:24px;margin-bottom:4px} .sub{color:#5b6b7b;font-size:13px;margin-bottom:24px}
 h2{font-size:16px;margin:26px 0 8px;padding-bottom:6px;border-bottom:1px solid #dfe6ee}
 table{border-collapse:collapse;width:100%;font-size:13px} th,td{border:1px solid #e3e9f0;padding:6px 9px;text-align:left}
 th{background:#f5f8fb;width:34%} .warn{background:#fff7e6;border:1px solid #ffd591;padding:10px 14px;font-size:12.5px;border-radius:6px}
 .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px} img{width:100%;border:1px solid #e3e9f0;border-radius:6px}
 .tag{display:inline-block;padding:1px 8px;border-radius:10px;background:#e6f4ff;color:#0958a8;font-size:12px}
 @media print{ body{margin:0} h2{page-break-after:avoid} }
</style></head><body>
<h1>WO3 套管损伤智能识别检测报告</h1>
<div class="sub">生成时间：${new Date().toLocaleString('zh-CN')} · 样本 ${escapeHTML(r.sample.id)} · 模型 ${r.model?.name || ''} v${r.model?.version || ''}</div>
<div class="warn">${r.sample.disclaimer} ${r.sample.warnings.map(escapeHTML).join(" ")} 本报告由离线训练的 CNN 与异常提取算法生成，不能直接用于工程决策。</div>

<h2>一、样本与套管参数</h2>
<table>
<tr><th>数据来源</th><td>${r.sample.source}</td></tr>
<tr><th>井深窗口</th><td>${r.sample.depth_range_m[0]} – ${r.sample.depth_range_m[1]} m</td></tr>
<tr><th>套管外径 / 壁厚 / 内径</th><td>${r.casing.od_mm} / ${r.casing.wall_mm} / ${r.casing.id_mm} mm</td></tr>
${state.sample.meta.source === 'import' ? '<tr><th>模拟损伤设置</th><td>导入数据无模拟真值</td></tr>' : `<tr><th>模拟损伤设置</th><td>中心 ${r.casing.depth_center_m} m，周向 ${r.casing.angle_deg}°，轴向 ${r.casing.axial_length_m} m，周向范围 ${r.casing.circumferential_range_deg}°，强度 ${r.casing.simulated_severity_pct}%，噪声 ${r.casing.noise_pct}%</td></tr>`}
</table>

<h2>二、模型识别结果</h2>
${r.model ? `<table>
<tr><th>预测类型</th><td><span class="tag">${r.model.predicted}</span></td></tr>
<tr><th>置信度（softmax）</th><td>${(r.model.confidence * 100).toFixed(1)}%</td></tr>
${Object.entries(r.model.probs).map(([k, v]) => `<tr><th>P(${k})</th><td>${(v * 100).toFixed(2)}%</td></tr>`).join('')}
<tr><th>推理后端 / 耗时</th><td>${r.model.backend} / ${r.model.inference_ms} ms</td></tr>
<tr><th>模型文件 SHA256</th><td style="word-break:break-all;font-size:11px">${r.model.sha256 || '—'}</td></tr>
</table>` : '<p>未执行识别。</p>'}

<h2>三、异常定位与损伤评价</h2>
${r.localization.regions.length ? `<table>
<tr><th>异常中心井深</th><td>${r.localization.regions[0].depth_m} m</td></tr>
<tr><th>中心周向角</th><td>${r.localization.regions[0].angle_deg}°</td></tr>
<tr><th>轴向长度</th><td>${r.localization.regions[0].axial_length_m} m</td></tr>
<tr><th>损伤面积</th><td>${r.localization.regions[0].area_mm2} mm²</td></tr>
<tr><th>壁厚变化均值</th><td>${r.localization.regions[0].mean_wall_change_mm} mm</td></tr>
</table>` : '<p>未检出显著异常区域。</p>'}
${r.evaluation ? `<table>
<tr><th>损伤程度（教学口径）</th><td>${r.evaluation.degree_pct}%</td></tr>
<tr><th>教学风险等级</th><td>${r.evaluation.teaching_risk}</td></tr>
<tr><th>分类与定位一致性</th><td>${r.evaluation.consistent ? '一致' : '不一致，建议复核'}</td></tr>
<tr><th>规则说明</th><td>${r.evaluation.rule}</td></tr>
</table>
<p><b>辅助建议：</b>${r.evaluation.advice.join(' ')}</p>` : ''}

<h2>四、可视化</h2>
<div class="grid">${images.map((src, i) => `<figure><img src="${src}" alt=""><figcaption>${i === 0 ? '二维展开图' : '三维套管模型'}</figcaption></figure>`).join('')}</div>

<h2>五、模型局限</h2>
<ul>${r.limitation.map((x) => `<li>${x}</li>`).join('')}</ul>
<p style="color:#8a97a5;font-size:12px">WO3 套管损伤智能识别 · 教学演示系统</p>
<script>window.onload=function(){setTimeout(function(){window.print()},400)}</script>
</body></html>`;
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.write(html);
  w.document.close();
  return true;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
