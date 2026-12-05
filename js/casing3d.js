/* 三维套管：由当前几何网格生成内外壁顶点，损伤几何随数据变化（非贴图）。 */
import * as THREE from 'three';
import { OrbitControls } from '../vendor/three/examples/jsm/controls/OrbitControls.js';
import { H, W, WINDOW_M, geometryOf } from './simulator.js';

const MM = 0.02;          // 1 mm -> 0.02 场景单位
const HEIGHT = 3.0;       // 12 m 窗口对应的显示高度
const RADIAL_EXAGGERATION = 2.5; // 径向形变放大倍数（仅显示）

function sampleAt(arr, fi, fj) {
  const i0 = Math.max(0, Math.min(H - 1, Math.floor(fi)));
  const j0 = ((Math.floor(fj) % W) + W) % W;
  const i1 = Math.min(H - 1, i0 + 1);
  const j1 = (j0 + 1) % W;
  const ti = fi - i0, tj = fj - Math.floor(fj);
  const a = arr[i0 * W + j0] * (1 - ti) + arr[i1 * W + j0] * ti;
  const b = arr[i0 * W + j1] * (1 - ti) + arr[i1 * W + j1] * ti;
  return a * (1 - tj) + b * tj;
}

/** 3×3 平滑（周向循环），避免放大测量噪声 */
function blur(arr) {
  const out = new Float32Array(arr.length);
  for (let i = 0; i < H; i++) {
    for (let j = 0; j < W; j++) {
      let s = 0, n = 0;
      for (let di = -1; di <= 1; di++) {
        const ii = i + di;
        if (ii < 0 || ii >= H) continue;
        for (let dj = -1; dj <= 1; dj++) {
          s += arr[ii * W + ((j + dj + W) % W)];
          n++;
        }
      }
      out[i * W + j] = s / n;
    }
  }
  return out;
}

/** 去掉噪声量级的形变，只保留有意义的几何变化 */
function despike(v) {
  const s = Math.sign(v);
  const clipped = Math.max(-3.5, Math.min(3.5, v));
  return s * Math.max(0, Math.abs(clipped) - 0.3);
}

/** 逐行去中位数：消除工具偏心与整体漂移，只保留截面形态 */
function removeRowBias(arr) {
  const out = Float32Array.from(arr);
  const row = new Float32Array(W);
  for (let i = 0; i < H; i++) {
    for (let j = 0; j < W; j++) row[j] = arr[i * W + j];
    const sorted = Float32Array.from(row).sort();
    const med = sorted[(W - 1) >> 1];
    for (let j = 0; j < W; j++) out[i * W + j] -= med;
  }
  return out;
}

/** 端部收敛：保持管口圆整，避免边界处出现锯齿 */
function taperRims(arr) {
  const out = Float32Array.from(arr);
  for (let i = 0; i < H; i++) {
    const t = i / (H - 1);
    const k = Math.pow(Math.sin(Math.PI * t), 0.35);
    for (let j = 0; j < W; j++) out[i * W + j] *= k;
  }
  return out;
}

function buildGeometry(dr, dt, opts = {}) {
  const rows = 96, cols = 128;
  const geom = opts.geometry || { od: 139.7, wall: 9.17, id: 121.36 };
  const baseIn = geom.id / 2 * MM;
  const wall = geom.wall * MM;
  const exaggerate = opts.exaggerate !== false ? RADIAL_EXAGGERATION : 1;

  const pos = [], nor = [], col = [], idx = [];
  const colors = [];
  const pushVertex = (x, y, z, r, g, b) => {
    pos.push(x, y, z); colors.push(r, g, b);
  };
  const damageColor = (t) => {
    // t: 0 正常 -> 1 严重
    const c0 = [0.79, 0.83, 0.87];
    const c1 = [0.95, 0.45, 0.18];
    return [c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t];
  };

  for (let i = 0; i < rows; i++) {
    const fi = (i / (rows - 1)) * (H - 1);
    const y = HEIGHT / 2 - (i / (rows - 1)) * HEIGHT;
    for (let j = 0; j < cols; j++) {
      const fj = (j / cols) * W;
      const th = (j / cols) * Math.PI * 2;
      if (opts.side !== 'inner') {
        const dRv = despike(sampleAt(dr, fi, fj)) * exaggerate;
        const rInW = baseIn + Math.max(-0.35 * baseIn, Math.min(0.6, dRv * MM));
        // 几何只跟随内半径形态（变形）；壁厚损失由颜色表达，避免内壁穿插
        const rOut = rInW + wall;
        const t = Math.min(1, Math.max(0, -sampleAt(dt, fi, fj) / 1.2));
        const [cr, cg, cb] = damageColor(t);
        pushVertex(Math.cos(th) * rOut, y, Math.sin(th) * rOut, cr, cg, cb);
      }
      if (opts.side !== 'outer') {
        const dRv = despike(sampleAt(dr, fi, fj)) * exaggerate;
        const rIn = baseIn + Math.max(-0.35 * baseIn, Math.min(0.6, dRv * MM));
        const t = Math.max(
          Math.min(1, Math.max(0, -sampleAt(dt, fi, fj) / 1.2)),
          Math.min(1, Math.abs(sampleAt(dr, fi, fj)) / 2.5) * 0.8
        );
        const [cr, cg, cb] = damageColor(t);
        pushVertex(Math.cos(th) * rIn, y, Math.sin(th) * rIn, cr, cg, cb);
      }
    }
  }
  const stride = opts.side === 'both' || !opts.side ? 2 : 1;
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < cols; j++) {
      const j2 = (j + 1) % cols;
      const a = i * cols + j;
      const b = i * cols + j2;
      const c = (i + 1) * cols + j;
      const d = (i + 1) * cols + j2;
      if (stride === 2) {
        const angle = (j / cols) * 360;
        const cut = opts.cutaway && Math.abs(((angle - 59 + 540) % 360) - 180) < 38;
        if (!cut) {
          const o = [a, b, c, d].map((k) => k * 2);
          idx.push(o[0], o[2], o[1], o[1], o[2], o[3]);
        }
        const inn = [a, b, c, d].map((k) => k * 2 + 1);
        idx.push(inn[0], inn[1], inn[2], inn[1], inn[3], inn[2]);
      } else {
        idx.push(a, c, b, b, c, d);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export class CasingView {
  constructor(container, opts = {}) {
    this.container = container;
    this.opts = opts;
    this.cutaway = false;
    this.mode = 'damaged';
    this.sample = null;
    this.selected = null;

    const w = container.clientWidth || 360;
    const h = container.clientHeight || 420;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, w / h, 0.1, 100);
    this.camera.position.set(2.6, 1.9, 4.4);

    this.scene.add(new THREE.HemisphereLight(0xbfe8ff, 0x0a1420, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(3, 5, 4);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x35c4ff, 0.9);
    rim.position.set(-4, 2, -3);
    this.scene.add(rim);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1.8;
    this.controls.maxDistance = 12;
    this.controls.target.set(0, 0, 0);

    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.08,
      roughness: 0.55,
      side: THREE.DoubleSide,
      transparent: false,
      emissive: 0x0a1620,
      emissiveIntensity: 0.25,
    });
    this.mesh = null;
    this.ring = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.012, 8, 96),
      new THREE.MeshBasicMaterial({ color: 0x25c2f0 })
    );
    this.ring.rotation.x = Math.PI / 2;
    this.ring.visible = false;
    this.scene.add(this.ring);

    this._raf = null;
    this._visible = true;
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(container);
    this.loop = this.loop.bind(this);
    this._bindPicking();
    this.loop();
  }

  _bindPicking() {
    let down = null;
    this._onDown = (e) => { down = { x: e.clientX, y: e.clientY }; };
    this._onUp = (e) => {
      if (!down || !this.mesh || !this.opts.onSelect) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > 5) return;
      const rect = this.renderer.domElement.getBoundingClientRect();
      const pointer = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(pointer, this.camera);
      const hit = ray.intersectObject(this.mesh, false)[0];
      if (!hit) return;
      const local = this.mesh.worldToLocal(hit.point.clone());
      let angle = Math.atan2(local.z, local.x) * 180 / Math.PI;
      angle = (angle + 360) % 360;
      const row = Math.max(0, Math.min(H - 1, Math.round(((HEIGHT / 2 - local.y) / HEIGHT) * (H - 1))));
      const col = Math.max(0, Math.min(W - 1, Math.floor((angle / 360) * W)));
      this.opts.onSelect({ row, col, angle });
    };
    this.renderer.domElement.addEventListener('pointerdown', this._onDown);
    this.renderer.domElement.addEventListener('pointerup', this._onUp);
  }

  setVisible(v) {
    this._visible = v;
    if (v && !this._raf) this.loop();
  }

  /** 同一帧主动渲染后截图，避免 WebGL 默认 drawing buffer 被清空 */
  capture() {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  resize() {
    const w = this.container.clientWidth || 360;
    const h = this.container.clientHeight || 420;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  cycleMode() {
    this.mode = this.mode === 'damaged' ? 'normal' : 'damaged';
    this.update(this.sample, this.selected);
    return this.mode;
  }

  update(sample, selected = null) {
    if (!sample) return;
    this.sample = sample;
    this.selected = selected;
    const useZero = this.mode === 'normal';
    const drRaw = useZero ? new Float32Array(H * W) : sample.dr;
    const dtRaw = useZero ? new Float32Array(H * W) : sample.dt;
    const dr = taperRims(removeRowBias(blur(blur(drRaw))));
    const dt = blur(blur(dtRaw));
    const geo = buildGeometry(dr, dt, { geometry: geometryOf(sample), cutaway: this.cutaway });
    if (this.mesh) {
      this.mesh.geometry.dispose();
      this.scene.remove(this.mesh);
    }
    this.mesh = new THREE.Mesh(geo, this.material);
    // 让损伤区域朝向镜头：优先用算法区域角度，否则按壁厚最小列估计
    let faceAngle = selected && selected.angle != null ? selected.angle : null;
    if (faceAngle == null) {
      let best = Infinity, bestJ = 0;
      for (let j = 0; j < W; j++) {
        let s = 0;
        for (let i = 0; i < H; i++) s += dt[i * W + j];
        const mean = s / H;
        if (mean < best) { best = mean; bestJ = j; }
      }
      faceAngle = (bestJ + 0.5) * (360 / W);
    }
    this.mesh.rotation.y = ((faceAngle - 59) * Math.PI) / 180;
    this.scene.add(this.mesh);

    if (selected && typeof selected.row === 'number') {
      const y = HEIGHT / 2 - (selected.row / (H - 1)) * HEIGHT;
      this.ring.position.y = y;
      const g = geometryOf(sample);
      const rOut = (g.id / 2 + g.wall) * MM;
      this.ring.scale.setScalar(rOut / 1);
      this.ring.visible = true;
    } else {
      this.ring.visible = false;
    }
  }

  focusRegion(region) {
    if (!region) return;
    const y = HEIGHT / 2 - ((region.iMin + region.iMax) / 2 / (H - 1)) * HEIGHT;
    this.controls.target.set(0, y, 0);
    this.ring.position.y = y;
    this.ring.visible = true;
    if (this.mesh) this.mesh.rotation.y = ((region.angle - 59) * Math.PI) / 180;
  }

  loop() {
    if (!this._visible) { this._raf = null; return; }
    this._raf = requestAnimationFrame(this.loop);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
    this._ro.disconnect();
    this.controls.dispose();
    this.renderer.domElement.removeEventListener('pointerdown', this._onDown);
    this.renderer.domElement.removeEventListener('pointerup', this._onUp);
    if (this.mesh) this.mesh.geometry.dispose();
    this.material.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

