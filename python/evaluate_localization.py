"""WO3 定位算法离线评价：复现 js/localization.js，仅用真值进行评价。

运行方式（项目根目录）：
    python -B python/evaluate_localization.py

定位输入只有 dr/dt 测量矩阵。原型仅用于确定性重建测量及生成评价真值；
true_center_z/true_center_th 等元数据从不传入定位函数。
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import math
import os
import sys
from typing import Iterable

import numpy as np

# 不在项目内生成或更新 __pycache__。
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import casing_physics as cp  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REGION_RULE = (
    "真值掩膜与预测掩膜均按深度不循环、周向循环的8邻域提取连通域；"
    "有像素相交的预测/真值区域按交集像素数从大到小贪心一对一匹配，"
    "匹配对为TP，未匹配预测区域为FP，未匹配真值区域为FN。"
)
CENTER_RULE = (
    "depth_mae_m与angle_mae_deg仅在一对一匹配的区域对上计算；预测深度为区域像素平均深度，"
    "预测角度为JS定义的评分加权圆周均值，真值中心由真值区域像素计算（角度为不加权圆周均值）；"
    "角度误差采用0/360度环绕的绝对差，漏检和未匹配区域不产生中心误差样本。"
)
PIXEL_RULE = (
    "pixel_iou为整个数据集的微平均：所有样本的最终保留区域掩膜与true_mask的交集像素数之和，"
    "除以并集像素数之和；正常样本的误报像素也计入并集。"
)


@dataclass
class Region:
    """一个保留连通域及其 JS compStats 中评价所需的中心统计。"""

    cells: np.ndarray
    z: float
    angle: float

    @property
    def size(self) -> int:
        return int(self.cells.size)


@dataclass
class SampleCache:
    """阈值扫描间共享的测量评分与评价真值。"""

    sample_id: str
    label: str
    score: np.ndarray
    true_mask: np.ndarray
    true_regions: list[Region]
    true_labels: np.ndarray


def js_median(values: np.ndarray) -> float:
    """复现 Float32Array 排序及 JS 双精度偶数中位数平均。"""
    a = np.sort(np.asarray(values, dtype=np.float32).ravel())
    n = a.size
    if n == 0:
        raise ValueError("JS median 不接受空数组")
    if n % 2:
        return float(a[(n - 1) // 2])
    return 0.5 * (float(a[n // 2 - 1]) + float(a[n // 2]))


def js_mad(values: np.ndarray, median: float) -> float:
    """复现 JS：偏差先写回 Float32Array，再求中位数并乘 1.4826。"""
    values32 = np.asarray(values, dtype=np.float32).ravel()
    deviations = np.abs(values32.astype(np.float64) - median).astype(np.float32)
    return js_median(deviations) * 1.4826 + 1e-6


def score_map(dr: np.ndarray, dt: np.ndarray) -> np.ndarray:
    """复现 scoreMap：max(zT, 0.75*zR)，最终评分写回 float32。"""
    dr32 = np.asarray(dr, dtype=np.float32).ravel()
    dt32 = np.asarray(dt, dtype=np.float32).ravel()
    if dr32.size != cp.H * cp.W or dt32.size != cp.H * cp.W:
        raise ValueError(f"测量矩阵必须各含 {cp.H * cp.W} 个像素")

    med_t = js_median(dt32)
    scale_t = js_mad(dt32, med_t)
    med_r = js_median(dr32)
    scale_r = js_mad(dr32, med_r)
    # JS 数字运算为双精度，最后才写入 Float32Array。
    z_t = np.abs(dt32.astype(np.float64) - med_t) / scale_t
    z_r = np.abs(dr32.astype(np.float64) - med_r) / scale_r
    return np.maximum(z_t, z_r * 0.75).astype(np.float32).reshape(cp.H, cp.W)


def _padded_mask(mask: np.ndarray) -> np.ndarray:
    """深度外侧补零，周向左右按周期连接；四角也因深度越界而为零。"""
    depth_padded = np.zeros((cp.H + 2, cp.W), dtype=bool)
    depth_padded[1:-1] = mask
    return np.pad(depth_padded, ((0, 0), (1, 1)), mode="wrap")


def erode(mask: np.ndarray) -> np.ndarray:
    """JS erode 的 3×3 腐蚀，深度边界不循环、周向边界循环。"""
    padded = _padded_mask(mask)
    out = np.ones((cp.H, cp.W), dtype=bool)
    for di in range(3):
        for dj in range(3):
            out &= padded[di : di + cp.H, dj : dj + cp.W]
    return out


def dilate(mask: np.ndarray) -> np.ndarray:
    """JS dilate 的 3×3 膨胀，深度边界不循环、周向边界循环。"""
    padded = _padded_mask(mask)
    out = np.zeros((cp.H, cp.W), dtype=bool)
    for di in range(3):
        for dj in range(3):
            out |= padded[di : di + cp.H, dj : dj + cp.W]
    return out


def connected_components(mask: np.ndarray, min_cells: int) -> list[np.ndarray]:
    """按扁平索引升序扫描的 8 邻域连通域，周向首尾相连。"""
    flat = np.asarray(mask, dtype=bool).ravel()
    seen = np.zeros(flat.size, dtype=bool)
    components: list[np.ndarray] = []
    for start in np.flatnonzero(flat):
        start = int(start)
        if seen[start]:
            continue
        cells: list[int] = []
        stack = [start]
        seen[start] = True
        while stack:
            p = stack.pop()
            cells.append(p)
            i, j = divmod(p, cp.W)
            for di in (-1, 0, 1):
                ii = i + di
                if ii < 0 or ii >= cp.H:
                    continue
                for dj in (-1, 0, 1):
                    jj = (j + dj) % cp.W
                    q = ii * cp.W + jj
                    if flat[q] and not seen[q]:
                        seen[q] = True
                        stack.append(q)
        if len(cells) >= min_cells:
            components.append(np.asarray(cells, dtype=np.int32))
    return components


def _angle_from_sincos(sum_sin: float, sum_cos: float) -> float:
    angle = math.degrees(math.atan2(sum_sin, sum_cos))
    return angle % 360.0


def predicted_region(cells: np.ndarray, score: np.ndarray) -> Region:
    """复现 compStats 的平均深度与评分加权圆周角度。"""
    rows, cols = np.divmod(cells.astype(np.int64), cp.W)
    weights = score.ravel()[cells].astype(np.float64)
    theta = np.deg2rad((cols + 0.5) * cp.DTH)
    z = float(np.mean((rows + 0.5) * cp.DZ))
    angle = _angle_from_sincos(
        float(np.sum(np.sin(theta) * weights)),
        float(np.sum(np.cos(theta) * weights)),
    )
    return Region(cells=cells, z=z, angle=angle)


def true_region(cells: np.ndarray) -> Region:
    """仅评价使用：由真值区域自身计算中心，不读取 meta 中真实中心。"""
    rows, cols = np.divmod(cells.astype(np.int64), cp.W)
    theta = np.deg2rad((cols + 0.5) * cp.DTH)
    z = float(np.mean((rows + 0.5) * cp.DZ))
    angle = _angle_from_sincos(float(np.sin(theta).sum()), float(np.cos(theta).sum()))
    return Region(cells=cells, z=z, angle=angle)


def locate_from_score(score: np.ndarray, threshold: float, min_cells: int) -> list[Region]:
    """阈值 -> 开运算 -> 连通域 -> 最小区域过滤；不接触任何真值。"""
    opened = dilate(erode(score >= threshold))
    regions = [predicted_region(c, score) for c in connected_components(opened, min_cells)]
    # Python 与 JS 排序均稳定；同面积时保持连通域扫描顺序。
    regions.sort(key=lambda region: -region.size)
    return regions


def load_split(manifest: dict, split: str) -> list[SampleCache]:
    """从 splits.json 的原型种子/变体确定性重建样本并缓存评分。"""
    grid = manifest.get("grid", {})
    if grid.get("H") != cp.H or grid.get("W") != cp.W:
        raise ValueError("splits.json 网格与 casing_physics.py 不一致")
    entries = [sample for sample in manifest["samples"] if sample.get("split") == split]
    if not entries:
        raise ValueError(f"splits.json 中不存在 {split} 样本")

    cached: list[SampleCache] = []
    for entry in entries:
        dr, dt, _meta, proto = cp.sample_from_seed(
            entry["label"], int(entry["prototype_seed"]), int(entry["variant"])
        )
        # _meta 特意不使用，避免真实中心或损伤参数进入定位流程。
        score = score_map(dr, dt)
        truth = np.asarray(cp.true_mask(proto), dtype=bool)
        truth_components = connected_components(truth, min_cells=1)
        truth_regions = [true_region(c) for c in truth_components]
        truth_labels = np.zeros((cp.H, cp.W), dtype=np.int32)
        for index, region in enumerate(truth_regions, start=1):
            truth_labels.ravel()[region.cells] = index
        cached.append(
            SampleCache(
                sample_id=str(entry["id"]),
                label=str(entry["label"]),
                score=score,
                true_mask=truth,
                true_regions=truth_regions,
                true_labels=truth_labels,
            )
        )
    return cached


def greedy_overlap_matches(
    predicted: list[Region], sample: SampleCache
) -> tuple[list[tuple[int, int]], bool]:
    """返回 (预测索引, 真值索引) 匹配对及是否有任一预测/真值相交。"""
    true_count = len(sample.true_regions)
    candidates: list[tuple[int, int, int]] = []
    for pred_index, region in enumerate(predicted):
        labels = sample.true_labels.ravel()[region.cells]
        counts = np.bincount(labels, minlength=true_count + 1)
        for true_index in np.flatnonzero(counts[1:]):
            intersection = int(counts[true_index + 1])
            candidates.append((intersection, pred_index, int(true_index)))
    candidates.sort(key=lambda item: (-item[0], item[1], item[2]))

    used_pred: set[int] = set()
    used_true: set[int] = set()
    matches: list[tuple[int, int]] = []
    for _intersection, pred_index, true_index in candidates:
        if pred_index in used_pred or true_index in used_true:
            continue
        used_pred.add(pred_index)
        used_true.add(true_index)
        matches.append((pred_index, true_index))
    return matches, bool(candidates)


def circular_angle_error(predicted: float, truth: float) -> float:
    return abs((predicted - truth + 180.0) % 360.0 - 180.0)


def safe_ratio(numerator: int, denominator: int) -> float:
    return float(numerator / denominator) if denominator else 0.0


def evaluate_threshold(
    samples: Iterable[SampleCache], threshold: float, min_cells: int
) -> dict:
    """计算一个阈值下的微平均像素/区域指标和样本级检出/误报指标。"""
    sample_count = 0
    normal_count = 0
    damage_count = 0
    pixel_intersection = 0
    pixel_union = 0
    region_tp = 0
    region_fp = 0
    region_fn = 0
    damaged_detected = 0
    normal_false_positive = 0
    detected_regions = 0
    depth_errors: list[float] = []
    angle_errors: list[float] = []

    for sample in samples:
        sample_count += 1
        predicted = locate_from_score(sample.score, threshold, min_cells)
        detected_regions += len(predicted)
        pred_mask = np.zeros((cp.H, cp.W), dtype=bool)
        for region in predicted:
            pred_mask.ravel()[region.cells] = True
        pixel_intersection += int(np.count_nonzero(pred_mask & sample.true_mask))
        pixel_union += int(np.count_nonzero(pred_mask | sample.true_mask))

        matches, has_overlap = greedy_overlap_matches(predicted, sample)
        region_tp += len(matches)
        region_fp += len(predicted) - len(matches)
        region_fn += len(sample.true_regions) - len(matches)
        if sample.label == "Normal":
            normal_count += 1
            normal_false_positive += int(bool(predicted))
        else:
            damage_count += 1
            damaged_detected += int(has_overlap)

        for pred_index, true_index in matches:
            pred_region = predicted[pred_index]
            gt_region = sample.true_regions[true_index]
            depth_errors.append(abs(pred_region.z - gt_region.z))
            angle_errors.append(circular_angle_error(pred_region.angle, gt_region.angle))

    region_precision = safe_ratio(region_tp, region_tp + region_fp)
    region_recall = safe_ratio(region_tp, region_tp + region_fn)
    region_f1 = (
        2.0 * region_precision * region_recall / (region_precision + region_recall)
        if region_precision + region_recall
        else 0.0
    )
    return {
        "threshold": float(threshold),
        "minCells": int(min_cells),
        "pixel_iou": safe_ratio(pixel_intersection, pixel_union),
        "region_precision": region_precision,
        "region_recall": region_recall,
        "region_f1": region_f1,
        "damaged_sample_detection_rate": safe_ratio(damaged_detected, damage_count),
        "normal_false_positive_rate": safe_ratio(normal_false_positive, normal_count),
        "depth_mae_m": float(np.mean(depth_errors)) if depth_errors else None,
        "angle_mae_deg": float(np.mean(angle_errors)) if angle_errors else None,
        "mean_detected_regions": float(detected_regions / sample_count),
        "counts": {
            "samples": sample_count,
            "normal_samples": normal_count,
            "damaged_samples": damage_count,
            "pixel_intersection": pixel_intersection,
            "pixel_union": pixel_union,
            "region_tp": region_tp,
            "region_fp": region_fp,
            "region_fn": region_fn,
            "damaged_samples_detected": damaged_detected,
            "normal_samples_with_false_positive": normal_false_positive,
            "detected_regions": detected_regions,
            "center_error_pairs": len(depth_errors),
        },
    }


def threshold_grid(start: float, stop: float, step: float) -> list[float]:
    if step <= 0 or stop < start:
        raise ValueError("阈值网格要求 stop >= start 且 step > 0")
    intervals = (stop - start) / step
    count = int(round(intervals))
    if not math.isclose(intervals, count, rel_tol=0.0, abs_tol=1e-9):
        raise ValueError("阈值网格 (stop-start)/step 必须为整数")
    return [round(start + index * step, 10) for index in range(count + 1)]


def select_threshold(sweep: list[dict], max_normal_fpr: float) -> dict:
    feasible = [row for row in sweep if row["normal_false_positive_rate"] <= max_normal_fpr]
    if not feasible:
        raise RuntimeError(
            f"阈值网格内没有正常样本误报率 <= {max_normal_fpr:.3f} 的候选；"
            "请调整网格或约束，不会静默改用测试集选参。"
        )
    # 先最大化区域F1；依次以像素IoU、较低误报率、较高阈值确定性打破并列。
    return max(
        feasible,
        key=lambda row: (
            row["region_f1"],
            row["pixel_iou"],
            -row["normal_false_positive_rate"],
            row["threshold"],
        ),
    )


def configure_chinese_font() -> None:
    import matplotlib

    matplotlib.use("Agg")
    matplotlib.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei", "DejaVu Sans"]
    matplotlib.rcParams["axes.unicode_minus"] = False


def save_pr_curve(sweep: list[dict], selected: dict, path: str) -> None:
    configure_chinese_font()
    import matplotlib.pyplot as plt

    recall = np.asarray([row["region_recall"] for row in sweep])
    precision = np.asarray([row["region_precision"] for row in sweep])
    thresholds = np.asarray([row["threshold"] for row in sweep])
    fig, ax = plt.subplots(figsize=(8.2, 6.4), constrained_layout=True)
    ax.plot(recall, precision, color="#9aa4b2", linewidth=1.4, zorder=1)
    points = ax.scatter(
        recall, precision, c=thresholds, cmap="viridis", s=42, edgecolor="white", linewidth=0.5, zorder=2
    )
    ax.scatter(
        [selected["region_recall"]],
        [selected["region_precision"]],
        marker="*",
        s=260,
        color="#d62728",
        edgecolor="white",
        linewidth=0.7,
        label=f"选定阈值 {selected['threshold']:.2f}",
        zorder=3,
    )
    colorbar = fig.colorbar(points, ax=ax, pad=0.02)
    colorbar.set_label("异常评分阈值")
    ax.set_xlabel("区域召回率")
    ax.set_ylabel("区域精确率")
    ax.set_title("验证集区域级 Precision–Recall 曲线\n（一对一相交匹配）")
    ax.set_xlim(-0.02, 1.02)
    ax.set_ylim(-0.02, 1.02)
    ax.grid(alpha=0.25)
    ax.legend(loc="lower left")
    fig.savefig(path, dpi=180)
    plt.close(fig)


def save_threshold_curve(sweep: list[dict], selected: dict, max_normal_fpr: float, path: str) -> None:
    configure_chinese_font()
    import matplotlib.pyplot as plt

    thresholds = np.asarray([row["threshold"] for row in sweep])
    chosen = selected["threshold"]
    fig, axes = plt.subplots(2, 1, figsize=(9.2, 8.2), sharex=True, constrained_layout=True)
    top = axes[0]
    top.plot(thresholds, [r["region_f1"] for r in sweep], marker="o", ms=3.5, label="区域 F1", color="#d62728")
    top.plot(thresholds, [r["region_precision"] for r in sweep], label="区域精确率", color="#1f77b4")
    top.plot(thresholds, [r["region_recall"] for r in sweep], label="区域召回率", color="#2ca02c")
    top.plot(thresholds, [r["pixel_iou"] for r in sweep], label="整体像素 IoU", color="#9467bd")
    top.scatter([chosen], [selected["region_f1"]], marker="*", s=190, color="#d62728", zorder=5)
    top.set_ylabel("指标值")
    top.set_title(f"验证集阈值扫描（minCells={selected['minCells']}，选定阈值={chosen:.2f}）")
    top.set_ylim(-0.02, 1.02)
    top.grid(alpha=0.25)
    top.legend(ncol=2, loc="best")

    bottom = axes[1]
    bottom.plot(
        thresholds,
        [r["damaged_sample_detection_rate"] for r in sweep],
        marker="o",
        ms=3.5,
        label="损伤样本区域检出率",
        color="#2ca02c",
    )
    bottom.plot(
        thresholds,
        [r["normal_false_positive_rate"] for r in sweep],
        marker="s",
        ms=3.5,
        label="正常样本误报率",
        color="#ff7f0e",
    )
    bottom.axhline(max_normal_fpr, color="#ff7f0e", linestyle="--", linewidth=1.1, label="误报率约束")
    bottom.axvline(chosen, color="#d62728", linestyle="--", linewidth=1.2, label="选定阈值")
    bottom.set_xlabel("异常评分阈值")
    bottom.set_ylabel("样本比例")
    bottom.set_xlim(thresholds[0], thresholds[-1])
    bottom.set_ylim(-0.02, 1.02)
    bottom.grid(alpha=0.25)
    bottom.legend(ncol=2, loc="best")
    fig.savefig(path, dpi=180)
    plt.close(fig)


def write_json(path: str, payload: dict) -> None:
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2, allow_nan=False)
        handle.write("\n")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--splits", default=os.path.join(ROOT, "data", "splits.json"))
    parser.add_argument("--config", default=os.path.join(ROOT, "models", "localization_config.json"))
    parser.add_argument("--metrics", default=os.path.join(ROOT, "results", "localization_metrics.json"))
    parser.add_argument("--pr-curve", default=os.path.join(ROOT, "results", "localization_pr_curve.png"))
    parser.add_argument("--threshold-curve", default=os.path.join(ROOT, "results", "localization_threshold_curve.png"))
    parser.add_argument("--threshold-min", type=float, default=2.0)
    parser.add_argument("--threshold-max", type=float, default=8.0)
    parser.add_argument("--threshold-step", type=float, default=0.25)
    parser.add_argument("--min-cells", type=int, default=6)
    parser.add_argument("--max-normal-fpr", type=float, default=0.05)
    args = parser.parse_args()
    if args.min_cells < 1:
        parser.error("--min-cells 必须 >= 1")
    if not 0.0 <= args.max_normal_fpr <= 1.0:
        parser.error("--max-normal-fpr 必须位于 [0, 1]")
    return args


def main() -> None:
    args = parse_args()
    for output in (args.config, args.metrics, args.pr_curve, args.threshold_curve):
        output_dir = os.path.dirname(os.path.abspath(output))
        os.makedirs(output_dir, exist_ok=True)
    with open(args.splits, "r", encoding="utf-8") as handle:
        manifest = json.load(handle)

    thresholds = threshold_grid(args.threshold_min, args.threshold_max, args.threshold_step)
    print(f"加载验证集：{args.splits}", flush=True)
    val_samples = load_split(manifest, "val")
    print(f"验证集 {len(val_samples)} 个样本，扫描 {len(thresholds)} 个阈值", flush=True)
    val_sweep: list[dict] = []
    for threshold in thresholds:
        row = evaluate_threshold(val_samples, threshold, args.min_cells)
        val_sweep.append(row)
        print(
            f"val threshold={threshold:4.2f} F1={row['region_f1']:.4f} "
            f"IoU={row['pixel_iou']:.4f} normal_FPR={row['normal_false_positive_rate']:.4f}",
            flush=True,
        )
    selected = select_threshold(val_sweep, args.max_normal_fpr)
    threshold = selected["threshold"]
    # 测试前释放验证集大数组，测试样本绝不参与阈值选择。
    del val_samples

    config = {
        "threshold": threshold,
        "minCells": args.min_cells,
        "selection": {
            "split": "val",
            "objective": "正常样本误报率不超过约束时最大化区域级微平均F1",
            "max_normal_false_positive_rate": args.max_normal_fpr,
            "tie_breakers": ["更高pixel_iou", "更低normal_false_positive_rate", "更高threshold"],
            "feasible_threshold_count": sum(
                row["normal_false_positive_rate"] <= args.max_normal_fpr for row in val_sweep
            ),
            "threshold_grid": {
                "min": args.threshold_min,
                "max": args.threshold_max,
                "step": args.threshold_step,
            },
            "selected_validation_metrics": selected,
            "region_matching": REGION_RULE,
            "pixel_iou": PIXEL_RULE,
            "damaged_sample_detection_rate": "损伤样本中至少一个预测区域与任意真值区域有像素相交的比例。",
            "normal_false_positive_rate": "正常样本中开运算及最小区域过滤后仍有至少一个预测区域的比例。",
        },
        "validation_threshold_sweep": val_sweep,
    }
    write_json(args.config, config)
    save_pr_curve(val_sweep, selected, args.pr_curve)
    save_threshold_curve(val_sweep, selected, args.max_normal_fpr, args.threshold_curve)

    print(f"加载测试集，固定 threshold={threshold:.2f}, minCells={args.min_cells}", flush=True)
    test_samples = load_split(manifest, "test")
    test = evaluate_threshold(test_samples, threshold, args.min_cells)
    metrics = {
        "pixel_iou": test["pixel_iou"],
        "region_precision": test["region_precision"],
        "region_recall": test["region_recall"],
        "region_f1": test["region_f1"],
        "normal_false_positive_rate": test["normal_false_positive_rate"],
        "depth_mae_m": test["depth_mae_m"],
        "angle_mae_deg": test["angle_mae_deg"],
        "mean_detected_regions": test["mean_detected_regions"],
        "damaged_sample_detection_rate": test["damaged_sample_detection_rate"],
        "threshold": threshold,
        "minCells": args.min_cells,
        "split": "test",
        "counts": test["counts"],
        "definitions": {
            "pixel_iou": PIXEL_RULE,
            "region_metrics": REGION_RULE,
            "center_errors": CENTER_RULE,
            "damaged_sample_detection_rate": config["selection"]["damaged_sample_detection_rate"],
            "normal_false_positive_rate": config["selection"]["normal_false_positive_rate"],
            "mean_detected_regions": "全部测试样本（含正常样本）最终保留预测区域数的算术平均。",
        },
        "validation_selection": {
            "max_normal_false_positive_rate": args.max_normal_fpr,
            "selected_validation_region_f1": selected["region_f1"],
            "selected_validation_pixel_iou": selected["pixel_iou"],
            "selected_validation_normal_false_positive_rate": selected["normal_false_positive_rate"],
        },
    }
    write_json(args.metrics, metrics)

    print("\n测试集核心指标：", flush=True)
    for key in (
        "pixel_iou",
        "region_precision",
        "region_recall",
        "region_f1",
        "normal_false_positive_rate",
        "depth_mae_m",
        "angle_mae_deg",
        "mean_detected_regions",
        "damaged_sample_detection_rate",
    ):
        print(f"  {key}: {metrics[key]}", flush=True)
    print(f"配置：{args.config}\n指标：{args.metrics}", flush=True)
    print(f"PR曲线：{args.pr_curve}\n阈值曲线：{args.threshold_curve}", flush=True)


if __name__ == "__main__":
    main()
