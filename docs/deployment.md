# 部署说明

## 1. 本地运行

```bash
cd WO3-casing-damage
python -m http.server 8080
# 打开 http://127.0.0.1:8080/
```

不要直接双击 `index.html`：模型（`.onnx`）、权重（`.json`）与 WASM 通过 `fetch` 加载，`file://` 协议会被浏览器拦截。

## 2. GitHub Pages

1. 把整个目录作为仓库根目录推送（`index.html` 必须在外层）。
2. 已内置 `.github/workflows/deploy.yml`：Settings → Pages → Source 选择 **GitHub Actions**，推送 `main` 后自动发布；也可手动选择 `Deploy from a branch` → `main` / `/ (root)`。
3. 等待 Actions 完成，访问 `https://<user>.github.io/<repo>/`。

要点：

- 全部资源使用相对路径，无需配置 `base`。
- `vendor/`（ECharts、Three.js、ONNX Runtime Web）必须提交，项目不引用任何 CDN。
- `models/`、`results/` 必须提交：前者是推理模型，后者是实验评价页的数据源。
- 已裁剪后的 `vendor/` 约 13 MB，其中单线程 WASM 约 11 MB。ORT 只保留：
  `ort.min.js`、`ort-wasm-simd-threaded.wasm`、`ort-wasm-simd-threaded.mjs`。
- GitHub Pages 不发送 COOP/COEP，因此代码固定 `numThreads = 1`；不要改成多线程，否则会因缺少 SharedArrayBuffer 而失败。

## 3. 推理后端说明

| 后端 | 触发条件 | 说明 |
|---|---|---|
| `onnx-wasm` | 正常情况 | 加载 `models/casing_cnn.onnx`，ONNX Runtime Web 单线程 WASM |
| `js-fallback` | ORT 加载失败 | 使用 `models/weights.json` 做纯 JS 前向，与 ONNX 同一权重 |
| 报错 | 两者都失败 | 页面显示错误，不产生概率 |

WASM 路径必须是绝对 URL：

```js
ort.env.wasm.wasmPaths = new URL('vendor/ort/dist/', location.href).href;
```

这是 ONNX Runtime 1.19 的 `import()` 解析要求，写成相对字符串会报 `Failed to resolve module specifier`。

模型下载后还会使用 `crypto.subtle.digest('SHA-256', buffer)` 与 `model_card.json` 的哈希核对；右上角显示“已校验”才表示文件完整且版本一致。WebGL 报告截图通过 `renderer.render()` 后立即 `toDataURL()` 获取，避免默认 drawing buffer 已清空导致透明图片。

## 4. 老师平台案例包

```bash
# 结构
platform-package/
├── case.json
└── demo/
    ├── index.html
    └── demo.js      # esbuild 打包产物，自包含（含权重）
```

- 重新打包：

```bash
npx esbuild platform-src/entry.js --bundle --format=iife --minify --target=es2020 \
  --outfile=platform-package/demo/demo.js
```

- 打包 ZIP 时把 `case.json` 与 `demo/` 放在压缩包根目录；解压后总大小约 150 KB，远低于平台 6 MB 限制。
- 案例包的示范页不含 Three.js 三维与报告导出，这两项在完整站点中提供；`case.json` 的 `note` 已注明。
- 平台会把 `demo.js` 与 `index.html` 内联进 sandbox iframe，因此 demo 不能依赖外部 CDN、模块导入或 Worker。

## 5. 复现训练

```bash
# Python 3.10 + torch 2.x + onnx + onnxruntime
pip install -r requirements.txt
python python/build_dataset.py
python python/train.py --epochs 30
python python/export_onnx.py
python python/verify_onnx.py
python python/baseline_cases.py   # 传统方法对比 + 正确/错误样本图册（实验页数据源）
python python/evaluate_localization.py  # 定位阈值标定、测试集指标与曲线
```

训练设备自动选择 CUDA/CPU；本仓库结果在 CUDA 上生成（30 epoch 约 1 分钟）。若更换环境，请重新运行并更新 `results/` 与 `models/`，不要沿用旧指标。

## 6. 常见问题

| 现象 | 处理 |
|---|---|
| 右上角显示“模型未就绪” | 检查 `models/casing_cnn.onnx` 是否 404；查看控制台 `[inference]` 日志 |
| 状态显示 `JS 前向（回退）` | ORT WASM 未加载成功，功能仍可用，但推理走 JS |
| 三维空白 | 检查是否支持 WebGL2；容器高度为 0 时也会空白 |
| 热力图空白 | 画布容器宽度为 0（切页后未重排），切换页面会触发重绘 |
| 报告窗口被拦截 | 浏览器拦截弹窗，允许后重试 |
| 指标页空白 | `results/metrics.json` 缺失或路径不对 |