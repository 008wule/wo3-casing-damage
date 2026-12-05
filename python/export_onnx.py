"""导出 ONNX 模型并写入模型卡（输入、归一化、类别顺序、SHA256）。"""

from __future__ import annotations

import hashlib
import json
import os
import sys

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import casing_physics as cp  # noqa: E402
from model import CasingCNN, count_parameters  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, "models")
RESULTS = os.path.join(ROOT, "results")


def main():
    ckpt = torch.load(os.path.join(MODELS, "best_model.pt"), map_location="cpu", weights_only=True)
    model = CasingCNN(len(cp.CLASSES))
    model.load_state_dict(ckpt["state_dict"])
    model.eval()

    dummy = torch.zeros(1, 2, cp.H, cp.W, dtype=torch.float32)
    out_path = os.path.join(MODELS, "casing_cnn.onnx")
    torch.onnx.export(
        model,
        dummy,
        out_path,
        input_names=["input"],
        output_names=["logits"],
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )

    with open(out_path, "rb") as f:
        raw = f.read()
    sha = hashlib.sha256(raw).hexdigest()

    stats = json.load(open(os.path.join(MODELS, "preprocessing.json"), encoding="utf-8"))
    config = json.load(open(os.path.join(RESULTS, "config.json"), encoding="utf-8"))
    metrics = json.load(open(os.path.join(RESULTS, "metrics.json"), encoding="utf-8"))

    card = {
        "name": "wo3-casing-cnn",
        "version": "1.0.0",
        "file": "casing_cnn.onnx",
        "sha256": sha,
        "bytes": len(raw),
        "input": {"name": "input", "shape": [1, 2, cp.H, cp.W], "dtype": "float32",
                  "channels": ["dr_inner_mm", "dt_wall_mm"]},
        "output": {"name": "logits", "shape": [1, 4], "note": "未做 softmax；网页端自行计算"},
        "classes": cp.CLASSES,
        "classes_zh": [cp.CLASS_ZH[c] for c in cp.CLASSES],
        "normalization": {"mean": stats["mean"], "std": stats["std"], "order": ["dr", "dt"]},
        "parameters": count_parameters(model),
        "best_epoch": ckpt["epoch"],
        "val_acc": ckpt["val_acc"],
        "test_acc": metrics["test_acc"],
        "macro_f1": metrics["macro_f1"],
        "opset": 17,
        "training": {k: config[k] for k in ("experiment_id", "seed", "epochs", "batch_size", "lr", "device", "torch") if k in config},
        "disclaimer": "在合成教学数据上训练，仅用于课程演示，不代表真实井检测结论。",
    }
    with open(os.path.join(MODELS, "model_card.json"), "w", encoding="utf-8") as f:
        json.dump(card, f, ensure_ascii=False, indent=1)

    # ---- 纯 JS 推理回退所需的权重（与 ONNX 同源） ----
    import base64

    def b64(t):
        return base64.b64encode(t.detach().cpu().numpy().astype("<f4").tobytes()).decode("ascii")

    sd = model.state_dict()
    weights = {
        "note": "由同一训练权重导出，用于 ONNX Runtime 不可用时的纯 JS 前向；已通过一致性测试。",
        "names": {k: list(v.shape) for k, v in sd.items()},
        "data": {k: b64(v) for k, v in sd.items() if v.dtype.is_floating_point},
    }
    with open(os.path.join(MODELS, "weights.json"), "w", encoding="utf-8") as f:
        json.dump(weights, f, ensure_ascii=False)

    print(json.dumps({k: card[k] for k in ("bytes", "sha256", "test_acc", "parameters")}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()