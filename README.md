# WO3 套管损伤智能识别（Casing Damage Intelligent Recognition）

一个面向课程作业的**可运行、可复现、可部署**的套管损伤智能识别教学系统：从物理模拟的检测矩阵出发，用真实训练的 CNN（PyTorch → ONNX）在浏览器端完成推理，并给出损伤定位、尺寸估算、教学风险评价与检测报告。

> **数据声明**：内置与参数生成数据均为教学模拟，不代表任何真实井的测量结果；用户也可导入自己的 CSV/JSON 测量数据，但模型仍只在合成数据上训练，导入结果的现场适用性需另行验证。

---

## 1. 项目能做什么

- **专业背景**：套管结构、四类损伤机制、多指井径与超声检测原理、人工判读问题、AI 的边界。
- **技术流程**：三段式看板（数据准备 → 分类/定位双支路并行 → 评价与交付），8 个可点击环节显示输入、输出、产物文件、实现位置与常见问题，右侧同步展示该环节的**真实数据形态**（热力图、四类概率或报告字段）。
- **数据模拟**：套管外径/壁厚、损伤类型、强度、中心井深、周向角、轴向长度、周向范围、噪声、随机种子均可调；支持随机样本、内置样本、下载 JSON/CSV。
- **二维可视化**：井深 × 周向角热力图、深度/角度刻度、色标、悬停读数、点击选深度、损伤区域虚线框、算法掩膜与模拟真值对照；**滚轮缩放、拖拽平移、双击复位、一键放大到损伤区**。
- **三维可视化**：Three.js 内外壁几何由当前数据驱动；旋转/缩放/平移、正常/损伤切换、**剖切查看内壁、点击三维同步二维深度与角度**、二维点选联动高亮环。
- **真实识别**：ONNX Runtime Web（WASM）加载 `models/casing_cnn.onnx` 推理；四类概率为真实 softmax 输出。若 ORT 不可用，自动回退到**同源权重**的纯 JS 前向（已与 ONNX 做一致性校验）。
- **定位与评价**：中位数/MAD 稳健基线 + 阈值 + 连通域（周向首尾相接），输出中心井深、周向角、轴向长度、面积与壁厚损失率；**定位只读测量矩阵，不读取模拟真值**。支持阈值/最小区域实时调整、多区域列表选择、验证集阈值标定与测试集 IoU/区域F1/中心误差评价。
- **模型解释与完整性**：模型文件下载后实际计算 SHA256 并与模型卡核对；可对当前输入做 8×8 分块遮挡，执行 65 次真实推理，展示目标类别 logit 的敏感性热区（不是伪造的 Grad-CAM 或分割标签）。
- **实验评价**：训练/验证曲线、混淆矩阵、分类别 P/R/F1、噪声鲁棒性曲线、**随机森林 / 逻辑回归传统方法对比**、**正确与错误样本图册**，全部来自 `results/` 中的真实产物。
- **检测报告**：JSON、CSV（128×128×2 原始测量矩阵）、可打印 HTML（浏览器打印可存 PDF）。

## 2. 快速开始

```bash
# 任意静态服务器即可（不要直接 file:// 打开，模型与 WASM 需要 http）
cd WO3-casing-damage
python -m http.server 8080
# 浏览器打开 http://127.0.0.1:8080/
```

首次打开会自动加载 `models/casing_cnn.onnx`；右上角状态显示 `ONNX · WASM · 已校验` 即表示真实推理后端就绪且模型哈希匹配。

### 导入自己的测量数据

“数据模拟”页支持本地 CSV/JSON，不会上传服务器。CSV 必须包含：

```text
depth_m,angle_deg,dr_inner_mm,dt_wall_mm
```

角度范围为 0°（含）至 360°（不含）；要求完整的深度 × 角度网格，拒绝空值、重复坐标与缺失网格，周向相邻角间隔不得超过 120°。系统按实际坐标及周向周期插值到 128×128。JSON 可以是记录数组，或包含 `records` / `measurements` 数组及 `meta`（可含 `od_mm`、`wall_mm`）。导入数据不带模拟真值；非 12 m 深度窗口会给出警告，模型输入被缩放到训练窗口，而显示和报告的位置、长度按原始跨度计算。可点击“下载 CSV 模板”查看格式。

## 3. 目录结构

```
├── index.html                 单页应用（7 个导航模块）
├── css/style.css              深色工业风主题
├── js/
│   ├── simulator.js           物理模拟（与 Python 同一套约定）
│   ├── inference.js           ONNX Runtime Web 推理、SHA256 校验、遮挡解释
│   ├── dataio.js              本地 CSV/JSON 导入、重采样与格式校验
│   ├── localization.js        异常评分、连通域、损伤评价
│   ├── charts.js              热力图 / 色标 / 截面曲线
│   ├── casing3d.js            Three.js 套管几何与高亮
│   ├── report.js              JSON / CSV / HTML 报告
│   └── app.js                 状态与页面协调
├── python/
│   ├── casing_physics.py      四类损伤几何与测量模型
│   ├── build_dataset.py       2000 样本清单、划分、统计量、内置样本、预览图
│   ├── model.py               轻量 CNN（23,924 参数）
│   ├── train.py               训练、验证、测试、指标与图表
│   ├── export_onnx.py         ONNX 导出 + 权重 JSON + 模型卡
│   ├── verify_onnx.py         PyTorch ↔ ONNX 一致性验证
│   ├── baseline_cases.py      传统方法对比与正确/错误样本图册
│   └── evaluate_localization.py 验证集阈值标定与测试集定位评价
├── data/
│   ├── splits.json            2000 条样本清单（含 prototype_id 与 split）
│   └── samples/builtin.json   4 个内置测试样本（量化导出）
├── models/
│   ├── casing_cnn.onnx        96 KB
│   ├── model_card.json        输入/归一化/类别/哈希/指标
│   ├── weights.json           纯 JS 回退权重
│   └── best_model.pt          最佳验证权重
├── results/                   训练日志、曲线、混淆矩阵、指标、预测明细
├── vendor/                    ECharts / Three.js / ONNX Runtime Web（本地化，无 CDN）
├── platform-package/          老师平台案例包（case.json + demo/）
└── docs/                      报告初稿、部署说明、界面规格
```

## 4. 数据与实验（真实运行结果）

| 项目 | 数值 |
|---|---|
| 样本总数 | 2000（4 类 × 500） |
| 划分 | 训练 1400 / 验证 300 / 测试 300 |
| 防泄漏 | 每类 100 原型 × 5 变体，按**原型**划分，三集合原型不重叠（训练时断言） |
| 输入 | 2 × 128 × 128（内半径偏差 dr、壁厚偏差 dt，单位 mm） |
| 网格窗口 | 井深 12 m，周向 0–360°（0.094 m × 2.81°） |
| 模型 | Conv-BN-ReLU-Pool ×3 + GAP + FC，23,924 参数 |
| 训练 | AdamW，lr 1e-3，余弦退火，30 epoch，batch 32，seed 20261112 |
| 测试准确率 | **96.33%**（300 个未见原型样本） |
| Macro F1 | **0.964** |
| 噪声鲁棒性 | σ=0.05/0.10/0.20 mm 时 95.3% / 94.7% / 93.0% |
| 传统方法对比 | 随机森林 76.7%（0.765）、逻辑回归 65.3%（0.652），同一原型划分与测试集 |
| ONNX | opset 17，96,943 B，SHA256 `2554705c…b8d1` |
| ONNX 一致性 | Python 最大 logit 误差 1.7e-6；浏览器最大概率误差 3.0e-7，类别一致率 100% |
| 定位阈值 | 验证集选择 4.0，最小区域 6 网格；正常样本误报率约束 ≤5% |
| 定位测试集 | 像素 IoU 0.255，区域 P/R/F1 0.682/0.635/0.658，深度 MAE 0.156 m，角度 MAE 15.8° |

分类别结果（测试集 75/类）：

| 类别 | Precision | Recall | F1 |
|---|---|---|---|
| 正常 | 0.872 | 1.000 | 0.932 |
| 腐蚀 | 1.000 | 0.947 | 0.973 |
| 变形 | 1.000 | 1.000 | 1.000 |
| 破裂 | 1.000 | 0.907 | 0.951 |

> 正常类 precision 偏低，主要来自 7 个破裂样本被判为正常；破裂类 recall 0.907 与之一致。这是合成数据上真实存在的混淆，未做修饰。

## 5. 复现训练

```bash
# 建议 Python 3.10 + PyTorch 2.x + onnx + onnxruntime
pip install -r requirements.txt
python python/build_dataset.py     # 生成 splits.json、预处理统计、内置样本、样本预览
python python/train.py --epochs 30 # 训练 + 测试 + 曲线 + 混淆矩阵 + metrics.json
python python/export_onnx.py       # 导出 ONNX、权重 JSON、模型卡
python python/verify_onnx.py       # PyTorch ↔ ONNX 一致性
python python/baseline_cases.py    # 传统方法对比 + 正确/错误样本图册
python python/evaluate_localization.py  # 定位阈值标定与测试集定位评价
```

产物写入 `results/` 与 `models/`，网页端直接读取，不需要后端。

## 6. 部署到 GitHub Pages

1. 仓库根目录即本目录（`index.html` 在最外层）。
2. 已内置 `.github/workflows/deploy.yml`（Actions 自动发布）：Settings → Pages → Source 选择 **GitHub Actions**，之后每次推送 `main` 自动部署。
3. 也可以手动选择 `Deploy from a branch` → `main` / 根目录。
4. 发布后访问 `https://<用户名>.github.io/<仓库名>/`。
5. 所有资源均为相对路径，`vendor/`、`models/`、`results/` 必须一并提交（`results/` 中的图片与 JSON 是实验页数据源）。

注意：GitHub Pages 不发送 COOP/COEP，因此项目固定使用**单线程 WASM**（`ort.env.wasm.numThreads = 1`），不依赖 SharedArrayBuffer。

## 7. 接入老师平台（案例包）

`platform-package/` 提供符合参考项目规范的案例包：

```text
case.json            sceneId=wo3，含专业背景 / 案例流程 / 示范入口
demo/index.html      自包含示范页（本地权重推理，不依赖外部 CDN）
```

在参考站点点击「添加案例」→ 上传 ZIP（解压后 ≤ 6 MB）即可。若示范包中的推理与完整站点存在能力差异，`case.json` 与本文档都会明确标注。

## 8. 已知局限

- 合成数据与真实测井存在域差异：真实资料还包含井液、仪器标定、偏心、温度漂移等因素，未在模拟中完整建模。
- 仅支持四类单损伤；磨损、错断、复合损伤未覆盖。
- 定位分辨率受 128×128 网格限制，最小可分辨异常约 0.1 m × 3°。
- 风险等级是公开的教学规则，不是工业安全评价标准；系统不输出修井施工指令。
- 三维径向形变做了 2.5 倍放大以便观察，不能据此测量真实尺寸；腐蚀的壁厚损失用颜色表达，不改变几何。

## 9. 本地验证（可选）

```bash
# 需要本机 Chrome 与 python -m http.server 8080 已启动
node tests/e2e.mjs      # 打开页面、点击识别、截图、收集控制台错误
node tests/func.mjs     # 四类样本端到端预测（检验模型确实按数据判断）
node tests/parity.mjs   # 浏览器 ONNX 与 Python golden 输出一致性
node tests/pkg.mjs      # 平台案例包示范页独立运行检查
node tests/core.mjs     # 几何参数、导入、周向连通与损伤评价单元测试
node tests/upgrades.mjs # 参数/阈值/多区域/导入/解释/剖切/报告截图综合回归
node tests/layout.mjs   # 三栏宽度、控件可见性与横向溢出检查
```

## 10. 许可与致谢

仅用于课程教学。参考案例组织方式借鉴「智探油气 · 石油勘探开发智能化探索」示例站点，本项目未修改其源码。

