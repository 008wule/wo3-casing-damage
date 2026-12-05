"""训练 WO3 套管损伤 CNN：真实训练、验证、测试与评价输出。"""

from __future__ import annotations

import argparse
import csv
import json
import os
import random
import sys
import time

import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, Dataset

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import casing_physics as cp  # noqa: E402
from model import CasingCNN, count_parameters  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
MODELS = os.path.join(ROOT, "models")
RESULTS = os.path.join(ROOT, "results")


def set_seed(seed: int):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)
        torch.backends.cudnn.deterministic = True
        torch.backends.cudnn.benchmark = False


class CasingDataset(Dataset):
    """按清单确定性重建样本；同时支持角度循环滚动与噪声增强。"""

    def __init__(self, samples, stats, train=False, noise_sigma=0.0):
        self.samples = samples
        self.mean = np.array(stats["mean"], dtype=np.float32).reshape(2, 1, 1)
        self.std = np.array(stats["std"], dtype=np.float32).reshape(2, 1, 1)
        self.train = train
        self.noise_sigma = noise_sigma
        self._cache = {}

    def __len__(self):
        return len(self.samples)

    def _raw(self, s):
        if s["id"] not in self._cache:
            dr, dt, meta, proto = cp.sample_from_seed(s["label"], s["prototype_seed"], s["variant"])
            self._cache[s["id"]] = np.stack([dr, dt])[None]  # (1,2,H,W)
        return self._cache[s["id"]]

    def __getitem__(self, i):
        s = self.samples[i]
        x = self._raw(s).copy()
        if self.train:
            # 周向循环滚动（角度是周期量，滚动是合法增强）
            shift = np.random.randint(0, cp.W)
            x = np.roll(x, shift, axis=3)
            if np.random.rand() < 0.5:
                x = np.ascontiguousarray(x[:, :, ::-1, :])  # 深度翻转（不改变损伤类别）
            x += np.random.normal(0, 0.02, size=x.shape).astype(np.float32)
        if self.noise_sigma > 0:
            x += np.random.normal(0, self.noise_sigma, size=x.shape).astype(np.float32)
        x = (x - self.mean) / self.std
        return torch.from_numpy(x[0].astype(np.float32)), int(s["class_index"])


def evaluate(model, loader, device):
    model.eval()
    correct = total = 0
    loss_sum = 0.0
    crit = nn.CrossEntropyLoss(reduction="sum")
    preds, labels, probs = [], [], []
    with torch.no_grad():
        for x, y in loader:
            x, y = x.to(device), y.to(device)
            logits = model(x)
            loss_sum += float(crit(logits, y))
            p = torch.softmax(logits, dim=1)
            preds.extend(p.argmax(1).cpu().tolist())
            probs.extend(p.cpu().numpy().tolist())
            labels.extend(y.cpu().tolist())
            correct += int((p.argmax(1) == y).sum())
            total += y.numel()
    return {
        "loss": loss_sum / max(total, 1),
        "acc": correct / max(total, 1),
        "preds": preds,
        "labels": labels,
        "probs": probs,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=30)
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--seed", type=int, default=20261112)
    ap.add_argument("--threads", type=int, default=8)
    args = ap.parse_args()

    os.makedirs(RESULTS, exist_ok=True)
    os.makedirs(MODELS, exist_ok=True)
    set_seed(args.seed)
    torch.set_num_threads(args.threads)
    device = "cuda" if torch.cuda.is_available() else "cpu"

    manifest = json.load(open(os.path.join(DATA, "splits.json"), encoding="utf-8"))
    stats = json.load(open(os.path.join(MODELS, "preprocessing.json"), encoding="utf-8"))
    tr = [s for s in manifest["samples"] if s["split"] == "train"]
    va = [s for s in manifest["samples"] if s["split"] == "val"]
    te = [s for s in manifest["samples"] if s["split"] == "test"]

    # 防泄漏断言：三集合的原型不得重叠
    ptr, pva, pte = ({s["prototype_id"] for s in x} for x in (tr, va, te))
    assert not (ptr & pva) and not (ptr & pte) and not (pva & pte), "prototype leakage!"

    train_ds = CasingDataset(tr, stats, train=True)
    val_ds = CasingDataset(va, stats)
    test_ds = CasingDataset(te, stats)
    train_ld = DataLoader(train_ds, batch_size=args.batch, shuffle=True, num_workers=0, drop_last=True)
    val_ld = DataLoader(val_ds, batch_size=64, shuffle=False)
    test_ld = DataLoader(test_ds, batch_size=64, shuffle=False)

    model = CasingCNN(len(cp.CLASSES)).to(device)
    crit = nn.CrossEntropyLoss()
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)

    config = {
        "experiment_id": time.strftime("wo3-cnn-%Y%m%d-%H%M%S"),
        "seed": args.seed,
        "epochs": args.epochs,
        "batch_size": args.batch,
        "lr": args.lr,
        "weight_decay": 1e-4,
        "optimizer": "AdamW",
        "scheduler": "CosineAnnealingLR",
        "device": device,
        "torch": torch.__version__,
        "numpy": np.__version__,
        "input_shape": [1, 2, cp.H, cp.W],
        "classes": cp.CLASSES,
        "normalization": {"mean": stats["mean"], "std": stats["std"]},
        "counts": {"train": len(tr), "val": len(va), "test": len(te)},
        "parameters": count_parameters(model),
    }
    json.dump(config, open(os.path.join(RESULTS, "config.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    log_path = os.path.join(RESULTS, "training_log.csv")
    with open(log_path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["epoch", "train_loss", "train_acc", "val_loss", "val_acc", "lr", "seconds"])
        best = -1.0
        history = []
        for ep in range(1, args.epochs + 1):
            t0 = time.time()
            model.train()
            loss_sum = correct = total = 0
            for x, y in train_ld:
                x, y = x.to(device), y.to(device)
                opt.zero_grad(set_to_none=True)
                logits = model(x)
                loss = crit(logits, y)
                loss.backward()
                opt.step()
                loss_sum += float(loss.detach()) * y.numel()
                correct += int((logits.argmax(1) == y).sum())
                total += y.numel()
            sched.step()
            tr_loss, tr_acc = loss_sum / total, correct / total
            val = evaluate(model, val_ld, device)
            secs = time.time() - t0
            w.writerow([ep, f"{tr_loss:.5f}", f"{tr_acc:.4f}", f"{val['loss']:.5f}", f"{val['acc']:.4f}", f"{opt.param_groups[0]['lr']:.6f}", f"{secs:.1f}"])
            f.flush()
            history.append({"epoch": ep, "train_loss": tr_loss, "train_acc": tr_acc, "val_loss": val["loss"], "val_acc": val["acc"]})
            print(f"epoch {ep:02d} train {tr_loss:.4f}/{tr_acc:.3f} val {val['loss']:.4f}/{val['acc']:.3f} {secs:.1f}s", flush=True)
            if val["acc"] > best:
                best = val["acc"]
                torch.save({"state_dict": model.state_dict(), "epoch": ep, "val_acc": best}, os.path.join(MODELS, "best_model.pt"))
        json.dump(history, open(os.path.join(RESULTS, "history.json"), "w", encoding="utf-8"), indent=1)

    # ---- 测试集最终评价 ----
    ckpt = torch.load(os.path.join(MODELS, "best_model.pt"), map_location=device)
    model.load_state_dict(ckpt["state_dict"])
    test = evaluate(model, test_ld, device)

    from sklearn.metrics import classification_report, confusion_matrix, precision_recall_fscore_support

    cm = confusion_matrix(test["labels"], test["preds"], labels=list(range(len(cp.CLASSES))))
    prf = precision_recall_fscore_support(test["labels"], test["preds"], labels=list(range(len(cp.CLASSES))), zero_division=0)
    per_class = {}
    for i, name in enumerate(cp.CLASSES):
        per_class[name] = {
            "precision": float(prf[0][i]),
            "recall": float(prf[1][i]),
            "f1": float(prf[2][i]),
            "support": int(prf[3][i]),
        }

    # ---- 噪声鲁棒性（同一批测试样本，额外加噪） ----
    noise_curve = []
    for sigma in (0.0, 0.05, 0.10, 0.20):
        ds = CasingDataset(te, stats, noise_sigma=sigma)
        ld = DataLoader(ds, batch_size=64, shuffle=False)
        r = evaluate(model, ld, device)
        noise_curve.append({"noise_sigma_mm": sigma, "acc": r["acc"]})

    metrics = {
        "experiment_id": config["experiment_id"],
        "best_epoch": ckpt["epoch"],
        "test_acc": test["acc"],
        "test_loss": test["loss"],
        "macro_f1": float(prf[2].mean()),
        "per_class": per_class,
        "confusion_matrix": cm.tolist(),
        "noise_curve": noise_curve,
        "counts": config["counts"],
        "parameters": config["parameters"],
    }
    json.dump(metrics, open(os.path.join(RESULTS, "metrics.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    with open(os.path.join(RESULTS, "test_predictions.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["sample_id", "prototype_id", "true", "predicted"] + [f"p_{c}" for c in cp.CLASSES] + ["correct"])
        for s, y, p, pr in zip(te, test["labels"], test["preds"], test["probs"]):
            w.writerow([s["id"], s["prototype_id"], cp.CLASSES[y], cp.CLASSES[p]] + [f"{v:.5f}" for v in pr] + [int(y == p)])

    # ---- 曲线与混淆矩阵 ----
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    ep = [h["epoch"] for h in history]
    fig, axes = plt.subplots(1, 2, figsize=(9, 3.6), constrained_layout=True)
    axes[0].plot(ep, [h["train_loss"] for h in history], label="train")
    axes[0].plot(ep, [h["val_loss"] for h in history], label="val")
    axes[0].set_title("Loss"); axes[0].set_xlabel("epoch"); axes[0].legend(); axes[0].grid(alpha=.3)
    axes[1].plot(ep, [h["train_acc"] for h in history], label="train")
    axes[1].plot(ep, [h["val_acc"] for h in history], label="val")
    axes[1].set_title("Accuracy"); axes[1].set_xlabel("epoch"); axes[1].legend(); axes[1].grid(alpha=.3)
    fig.savefig(os.path.join(RESULTS, "training_curves.png"), dpi=150)
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(4.6, 4.2), constrained_layout=True)
    im = ax.imshow(cm, cmap="Blues")
    ax.set_xticks(range(4)); ax.set_yticks(range(4))
    ax.set_xticklabels(cp.CLASSES, rotation=20); ax.set_yticklabels(cp.CLASSES)
    ax.set_xlabel("predicted"); ax.set_ylabel("true"); ax.set_title("Confusion matrix (test)")
    for i in range(4):
        for j in range(4):
            ax.text(j, i, str(cm[i, j]), ha="center", va="center", color="white" if cm[i, j] > cm.max() / 2 else "black")
    fig.colorbar(im, ax=ax, fraction=0.045)
    fig.savefig(os.path.join(RESULTS, "confusion_matrix.png"), dpi=150)
    plt.close(fig)

    print(json.dumps({k: metrics[k] for k in ("test_acc", "macro_f1", "best_epoch")}, ensure_ascii=False))
    print(classification_report(test["labels"], test["preds"], target_names=cp.CLASSES, zero_division=0))


if __name__ == "__main__":
    main()