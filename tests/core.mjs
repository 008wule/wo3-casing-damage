// 无浏览器核心单元测试：几何参数、数据导入、定位周向连通与损伤评价。
import assert from 'node:assert/strict';
import { sampleFromParams, geometryOf, H, W } from '../js/simulator.js';
import { parseMeasurementFile } from '../js/dataio.js';
import { locate, evaluate } from '../js/localization.js';

const a = sampleFromParams({ od: 139.7, wall: 9.17, label: 'Corrosion', seed: 42 });
const b = sampleFromParams({ od: 244.5, wall: 20, label: 'Corrosion', seed: 42 });
assert.notDeepEqual([...a.dt], [...b.dt], '壁厚必须影响模拟测量矩阵');
assert.equal(geometryOf(b).id, 204.5);
assert.equal(b.meta.wall, 20);

const rows = ['depth_m,angle_deg,dr_inner_mm,dt_wall_mm'];
for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) rows.push(`${1500 + i},${j * 45},0,0`);
const imported = parseMeasurementFile('ok.csv', rows.join('\n'));
assert.equal(imported.dr.length, H * W);
assert.equal(imported.meta.source, 'import');
assert.equal(imported.meta.label, null);
assert.throws(() => parseMeasurementFile('bad.csv', 'a,b\n1,2'), /CSV 数据行不足|缺少/);
assert.throws(() => parseMeasurementFile('bad.csv', rows.map((r, i) => i === 1 ? '1514,400,0,0' : r).join('\n')), /角度/);

// 周向跨 0°/360° 的异常应保持一个连通域；壁厚/内径参数进入面积与损失率
const dr = new Float32Array(H * W), dt = new Float32Array(H * W);
for (let i = 50; i < 62; i++) {
  for (const j of [0, 1, 2, W - 3, W - 2, W - 1]) { dr[i * W + j] = 0; dt[i * W + j] = -4; }
}
const out = locate(dr, dt, { threshold: 3.6, minCells: 2, od: 244.5, wall: 20, id: 204.5 });
assert.equal(out.regions.length, 1, '0°/360° 两侧异常应首尾连通');
const ev = evaluate('Corrosion', out.primary, { wall: 20, id: 204.5 });
assert(out.primary.area > 0 && ev.wallLossPct > 0, '面积和壁厚损失率必须使用当前套管参数');

console.log('PASS 核心单元测试：几何参数、CSV 导入、周向连通、损伤评价');import { buildReport } from '../js/report.js';
const areaExpected = out.primary.cells * (12 / H * 1000) * (204.5 / 2) * (2 * Math.PI / W);
assert.ok(Math.abs(out.primary.area - areaExpected) < 1e-6, '面积应以毫米计算');
const scaled = locate(dr, dt, { threshold: 3.6, minCells: 2, id: 204.5, windowM: 24 });
assert.ok(Math.abs(scaled.primary.area / out.primary.area - 2) < 1e-9);
assert.ok(Math.abs(scaled.primary.z / out.primary.z - 2) < 1e-9);
const grid = ['depth_m,angle_deg,dr_inner_mm,dt_wall_mm'];
for (const z of [0, 1, 10, 20]) for (const angle of [0, 90, 180, 270]) grid.push(`${z},${angle},${z},${angle === 0 ? 10 : 0}`);
const irregular = parseMeasurementFile('井A.csv', grid.join('\n'));
assert.equal(irregular.meta.id, '井A');
assert.ok(Math.abs(irregular.dr[64 * W] - 20 * 64.5 / H) < 1e-5, '应按实际深度插值');
assert.ok(irregular.dt[W - 1] > 9, '周向插值应跨越 360°');
assert.throws(() => parseMeasurementFile('x.csv', grid.concat(grid[1]).join('\n')), /重复/);
assert.throws(() => parseMeasurementFile('x.csv', grid.slice(0, -1).join('\n')), /不完整|不足/);
assert.throws(() => parseMeasurementFile('x.csv', grid.map((r,i) => i === 1 ? '0,0,,0' : r).join('\n')), /空测量值/);
const report = buildReport({ sample: irregular, params: { seed: 5, depth: 123, angle: 45 }, prediction: null, loc: null, evaluation: null });
assert.deepEqual(report.sample.depth_range_m, [0,20]);
assert.equal(report.sample.id, '井A');
assert.equal(report.casing.depth_center_m, null);
assert.equal(report.sample.seed, null);
console.log('PASS 面积、非均匀坐标、周向插值、导入校验与报告');
