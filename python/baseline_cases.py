"""传统方法基线对比 + 正确/错误样本图册。

- 基线：随机森林 / 逻辑回归（16×16 降采样特征），与 CNN 使用同一原型划分；
- 图册：从测试集挑正确与错误样本，导出 PNG 供网页展示；
- 产物：results/baseline.json、results/cases_correct.jpg、results/cases_error.jpg。
"""

from __future__ import annotations

import json
import os
import sys
import time

import numpy as np
import torch
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, precision_recall_fscore_support
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import casing_physics as cp  # noqa: E402
from model import CasingCNN  # noqa: E402
from train import CasingDataset  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
MODELS = os.path.join(ROOT, "models")
RESULTS = os.path.join(ROOT, "results")
DS = 16  # 降采样到 16×16


def load_split(manifest, split):
    return [s for s in manifest["samples"] if s["split"] == split]


def build_features(samples):
    """把 128×128 双通道降采样为 16×16×2 = 512 维特征。"""
    rows = []
    for s in samples:
        dr, dt, _, _ = cp.sample_from_seed(s["label"], s["prototype_seed"], s["variant"])
        a = dr.reshape(DS, cp.H // DS, DS, cp.W // DS).mean(axis=(1, 3)).ravel()
        b = dt.reshape(DS, cp.H // DS, DS, cp.W // DS).mean(axis=(1, 3)).ravel()
        rows.append(np.concatenate([a, b]))
    return np.asarray(rows, dtype=np.float32)


def summarize(y_true, y_pred, name, seconds):
    prf = precision_recall_fscore_support(y_true, y_pred, labels=list(range(4)), zero_division=0)
    return {
        "name": name,
        "accuracy": float(accuracy_score(y_true, y_pred)),
        "macro_f1": float(f1_score(y_true, y_pred, average="macro")),
        "seconds": round(seconds, 2),
        "per_class": {
            cp.CLASSES[i]: {
                "precision": float(prf[0][i]),
                "recall": float(prf[1][i]),
                "f1": float(prf[2][i]),
            }
            for i in range(4)
        },
        "confusion_matrix": confusion_matrix(y_true, y_pred, labels=list(range(4))).tolist(),
    }


def main():
    manifest = json.load(open(os.path.join(DATA, "splits.json"), encoding="utf-8"))
    tr, te = load_split(manifest, "train"), load_split(manifest, "test")
    y_tr = np.array([s["class_index"] for s in tr])
    y_te = np.array([s["class_index"] for s in te])

    X_tr, X_te = build_features(tr), build_features(te)
    results = []

    t0 = time.time()
    rf = RandomForestClassifier(n_estimators=300, random_state=20261112, n_jobs=-1)
    rf.fit(X_tr, y_tr)
    results.append(summarize(y_te, rf.predict(X_te), "RandomForest (16×16 降采样)", time.time() - t0))

    t0 = time.time()
    lr = make_pipeline(StandardScaler(), LogisticRegression(max_iter=2000, C=1.0, random_state=20261112))
    lr.fit(X_tr, y_tr)
    results.append(summarize(y_te, lr.predict(X_te), "LogisticRegression (16×16 降采样)", time.time() - t0))

    # CNN 参照（从 metrics.json 读取，保证与网页一致）
    metrics = json.load(open(os.path.join(RESULTS, "metrics.json"), encoding="utf-8"))
    results.append({
        "name": "CNN (2×128×128)",
        "accuracy": metrics["test_acc"],
        "macro_f1": metrics["macro_f1"],
        "seconds": "训练约 60 s（30 epoch）",
        "per_class": metrics["per_class"],
        "confusion_matrix": metrics["confusion_matrix"],
    })

    out = {
        "features": "16×16 均值降采样，双通道拼接（512 维）",
        "split": {"train": len(tr), "test": len(te), "prototype_disjoint": True},
        "results": results,
        "note": "传统方法使用与 CNN 完全相同的训练/测试原型划分；CNN 数据取自 results/metrics.json。",
    }
    json.dump(out, open(os.path.join(RESULTS, "baseline.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    for r in results:
        print(f"{r['name']:34s} acc={r['accuracy']:.4f} macroF1={r['macro_f1']:.4f}")

    # ---------- 错例与正确样本图册 ----------
    stats = json.load(open(os.path.join(MODELS, "preprocessing.json"), encoding="utf-8"))
    ckpt = torch.load(os.path.join(MODELS, "best_model.pt"), map_location="cpu", weights_only=True)
    model = CasingCNN(4)
    model.load_state_dict(ckpt["state_dict"])
    model.eval()

    preds, probs = [], []
    for s in te:
        ds = CasingDataset([s], stats)
        x, _ = ds[0]
        with torch.no_grad():
            p = torch.softmax(model(x[None]), 1).numpy()[0]
        preds.append(int(p.argmax()))
        probs.append(p.tolist())

    correct_idx = [i for i, (s, p) in enumerate(zip(te, preds)) if p == s["class_index"]]
    wrong_idx = [i for i, (s, p) in enumerate(zip(te, preds)) if p != s["class_index"]]

    import matplotlib
    matplotlib.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei", "DejaVu Sans"]
    matplotlib.rcParams["axes.unicode_minus"] = False
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    def gallery(indices, path, title):
        n = min(6, len(indices))
        if n == 0:
            return None
        fig, axes = plt.subplots(2, n, figsize=(2.1 * n, 4.6), constrained_layout=True)
        axes = np.atleast_2d(axes)
        for col, idx in enumerate(indices[:n]):
            s = te[idx]
            dr, dt, meta, _ = cp.sample_from_seed(s["label"], s["prototype_seed"], s["variant"])
            for row, (arr, name) in enumerate([(dr, "内半径偏差"), (dt, "壁厚偏差")]):
                ax = axes[row][col]
                vmax = max(0.8, float(np.abs(arr).max()))
                ax.imshow(arr, aspect="auto", cmap="turbo", vmin=-vmax, vmax=vmax)
                ax.set_xticks([]); ax.set_yticks([])
                if row == 0:
                    ax.set_title(f"{s['id']}\n{cp.CLASSES[s['class_index']]} → {cp.CLASSES[preds[idx]]}\nP={probs[idx][preds[idx]]:.2f}", fontsize=8)
                if col == 0:
                    ax.set_ylabel(name, fontsize=8)
        fig.suptitle(title, fontsize=11)
        fig.savefig(path, dpi=110, pil_kwargs={"quality": 82})
        plt.close(fig)
        return path

    p1 = gallery(correct_idx, os.path.join(RESULTS, "cases_correct.jpg"), "正确识别样本（测试集）")
    p2 = gallery(wrong_idx, os.path.join(RESULTS, "cases_error.jpg"), "错误识别样本（测试集）")

    index = {
        "correct": [{"id": te[i]["id"], "true": cp.CLASSES[te[i]["class_index"]], "pred": cp.CLASSES[preds[i]]} for i in correct_idx[:6]],
        "wrong": [{"id": te[i]["id"], "true": cp.CLASSES[te[i]["class_index"]], "pred": cp.CLASSES[preds[i]], "p_pred": round(probs[i][preds[i]], 4)} for i in wrong_idx[:6]],
        "counts": {"correct": len(correct_idx), "wrong": len(wrong_idx)},
        "images": {"correct": os.path.basename(p1) if p1 else None, "error": os.path.basename(p2) if p2 else None},
    }
    json.dump(index, open(os.path.join(RESULTS, "case_index.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("wrong samples:", len(wrong_idx), "correct:", len(correct_idx))


if __name__ == "__main__":
    main()

