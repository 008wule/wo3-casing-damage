"""构建 2000 样本清单（按原型防泄漏划分）、预处理统计、内置样本与样本预览图。"""

from __future__ import annotations

import base64
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import casing_physics as cp  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
MODELS = os.path.join(ROOT, "models")
RESULTS = os.path.join(ROOT, "results")

PROTOS_PER_CLASS = 100
VARIANTS = 5
# 原型 -> 集合划分：0-69 train, 70-84 val, 85-99 test
SPLIT_OF_PROTO = lambda i: "train" if i < 70 else ("val" if i < 85 else "test")  # noqa: E731


def proto_seed(class_idx: int, proto_idx: int) -> int:
    return 730_000 + class_idx * 10_000 + proto_idx


def build_manifest() -> dict:
    samples = []
    n = 0
    for ci, label in enumerate(cp.CLASSES):
        for pi in range(PROTOS_PER_CLASS):
            split = SPLIT_OF_PROTO(pi)
            for v in range(VARIANTS):
                n += 1
                samples.append(
                    {
                        "id": f"wo3-{n:05d}",
                        "label": label,
                        "class_index": ci,
                        "prototype_id": f"{label[:3].lower()}-{pi:03d}",
                        "prototype_seed": proto_seed(ci, pi),
                        "variant": v,
                        "split": split,
                    }
                )
    counts = {}
    for s in samples:
        counts[s["split"]] = counts.get(s["split"], 0) + 1
    return {
        "dataset": "WO3 casing damage teaching simulation",
        "version": "1.0.0",
        "created": "2026-11-12",
        "grid": {"H": cp.H, "W": cp.W},
        "classes": cp.CLASSES,
        "nominal": {"od_mm": cp.OD_MM, "wall_mm": cp.WALL_MM, "id_mm": cp.ID_MM},
        "window_m": cp.WINDOW_M,
        "prototypes_per_class": PROTOS_PER_CLASS,
        "variants_per_prototype": VARIANTS,
        "counts": counts,
        "samples": samples,
    }


def iter_samples(manifest):
    for s in manifest["samples"]:
        dr, dt, meta, proto = cp.sample_from_seed(s["label"], s["prototype_seed"], s["variant"])
        yield s, dr, dt, meta, proto


def compute_stats(manifest):
    """仅用训练集计算通道均值/标准差。"""
    dr_sum = dt_sum = 0.0
    dr_sq = dt_sq = 0.0
    n = 0
    for s, dr, dt, _, _ in iter_samples(manifest):
        if s["split"] != "train":
            continue
        dr_sum += float(dr.mean())
        dt_sum += float(dt.mean())
        dr_sq += float((dr.astype(np.float64) ** 2).mean())
        dt_sq += float((dt.astype(np.float64) ** 2).mean())
        n += 1
    mean = [dr_sum / n, dt_sum / n]
    var = [dr_sq / n - mean[0] ** 2, dt_sq / n - mean[1] ** 2]
    std = [float(np.sqrt(max(v, 1e-6))) for v in var]
    return {"channel_order": ["dr_inner_mm", "dt_wall_mm"], "mean": mean, "std": std, "samples": n}


def _q(arr, scale):
    return base64.b64encode(np.round(arr / scale).astype("<i2").tobytes()).decode("ascii")


def _mask_b64(mask):
    packed = np.packbits(mask.astype(np.uint8).ravel(), bitorder="little")
    return base64.b64encode(packed.tobytes()).decode("ascii")


def export_builtin(manifest):
    """每类挑 1 个“测试集”样本，量化导出给网页做基准输入。"""
    out = []
    picked = set()
    for s, dr, dt, meta, proto in iter_samples(manifest):
        if s["split"] != "test" or s["label"] in picked:
            continue
        if s["variant"] != 0:
            continue
        picked.add(s["label"])
        out.append(
            {
                "id": s["id"],
                "label": s["label"],
                "label_zh": cp.CLASS_ZH[s["label"]],
                "depth_range": [round(meta["depth0"], 2), round(meta["depth0"] + cp.WINDOW_M, 2)],
                "dr_scale": 0.001,
                "dt_scale": 0.001,
                "dr_b64": _q(dr, 0.001),
                "dt_b64": _q(dt, 0.001),
                "mask_b64": _mask_b64(cp.true_mask(proto)),
                "meta": meta,
            }
        )
        if len(out) == len(cp.CLASSES):
            break
    return out


def save_preview(manifest):
    import matplotlib

    matplotlib.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei", "DejaVu Sans"]
    matplotlib.rcParams["axes.unicode_minus"] = False
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, axes = plt.subplots(len(cp.CLASSES), 2, figsize=(7.2, 9.6), constrained_layout=True)
    seen = {}
    for s, dr, dt, meta, _ in iter_samples(manifest):
        if s["split"] == "test" and s["variant"] == 0 and s["label"] not in seen:
            seen[s["label"]] = (dr, dt, meta)
        if len(seen) == len(cp.CLASSES):
            break
    for i, label in enumerate(cp.CLASSES):
        dr, dt, meta = seen[label]
        for j, (arr, name) in enumerate([(dr, "内半径偏差 dr (mm)"), (dt, "壁厚偏差 dt (mm)")]):
            ax = axes[i][j]
            vmax = max(abs(float(arr.min())), abs(float(arr.max())), 0.5)
            im = ax.imshow(arr, aspect="auto", cmap="turbo", vmin=-vmax, vmax=vmax, origin="upper")
            ax.set_title(f"{label} · {name}", fontsize=9)
            ax.set_xlabel("周向 0-360°", fontsize=7)
            ax.set_ylabel("井深 (窗口内)", fontsize=7)
            ax.tick_params(labelsize=6)
            fig.colorbar(im, ax=ax, fraction=0.04, pad=0.01)
    path = os.path.join(RESULTS, "sample_grid.png")
    fig.savefig(path, dpi=150)
    plt.close(fig)
    return path


def main():
    for d in (DATA, MODELS, RESULTS, os.path.join(DATA, "samples")):
        os.makedirs(d, exist_ok=True)

    manifest = build_manifest()
    with open(os.path.join(DATA, "splits.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)

    stats = compute_stats(manifest)
    with open(os.path.join(MODELS, "preprocessing.json"), "w", encoding="utf-8") as f:
        json.dump(stats, f, ensure_ascii=False, indent=1)

    builtin = export_builtin(manifest)
    with open(os.path.join(DATA, "samples", "builtin.json"), "w", encoding="utf-8") as f:
        json.dump({"grid": {"H": cp.H, "W": cp.W}, "classes": cp.CLASSES, "samples": builtin}, f, ensure_ascii=False)

    prev = save_preview(manifest)

    print("samples:", len(manifest["samples"]), manifest["counts"])
    print("preprocessing:", {k: round(v, 5) if isinstance(v, float) else v for k, v in stats.items() if k in ("mean", "std")})
    print("builtin:", [b["id"] + "/" + b["label"] for b in builtin])
    print("builtin.json bytes:", os.path.getsize(os.path.join(DATA, "samples", "builtin.json")))
    print("preview:", prev)


if __name__ == "__main__":
    main()
