"""验证 ONNX 与 PyTorch 推理一致（logits 误差、类别一致率），并生成 golden 样本。"""

from __future__ import annotations

import base64
import json
import os
import sys

import numpy as np
import onnxruntime as ort
import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import casing_physics as cp  # noqa: E402
from model import CasingCNN  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, "models")
RESULTS = os.path.join(ROOT, "results")


def main():
    card = json.load(open(os.path.join(MODELS, "model_card.json"), encoding="utf-8"))
    stats = card["normalization"]
    mean = np.array(stats["mean"], dtype=np.float32).reshape(2, 1, 1)
    std = np.array(stats["std"], dtype=np.float32).reshape(2, 1, 1)

    ckpt = torch.load(os.path.join(MODELS, "best_model.pt"), map_location="cpu", weights_only=True)
    model = CasingCNN(len(cp.CLASSES))
    model.load_state_dict(ckpt["state_dict"])
    model.eval()

    sess = ort.InferenceSession(os.path.join(MODELS, "casing_cnn.onnx"), providers=["CPUExecutionProvider"])

    manifest = json.load(open(os.path.join(ROOT, "data", "splits.json"), encoding="utf-8"))
    tests = [s for s in manifest["samples"] if s["split"] == "test"][:60]

    max_diff = 0.0
    agree = 0
    golden = []
    for i, s in enumerate(tests):
        dr, dt, meta, _ = cp.sample_from_seed(s["label"], s["prototype_seed"], s["variant"])
        x = (np.stack([dr, dt])[None] - mean) / std
        x = x.astype(np.float32)
        with torch.no_grad():
            a = model(torch.from_numpy(x)).numpy()
        b = sess.run(["logits"], {"input": x})[0]
        d = float(np.abs(a - b).max())
        max_diff = max(max_diff, d)
        agree += int(a.argmax(1)[0] == b.argmax(1)[0])
        if i < 4:
            golden.append({
                "id": s["id"],
                "label": s["label"],
                "input_b64": base64.b64encode(x.tobytes()).decode("ascii"),
                "logits": [round(float(v), 6) for v in b[0]],
                "probs": [round(float(v), 6) for v in torch.softmax(torch.from_numpy(b), 1).numpy()[0]],
            })

    out = {
        "checked": len(tests),
        "max_abs_logit_diff": max_diff,
        "class_agreement": agree / len(tests),
        "tolerance": 1e-4,
        "pass": bool(max_diff < 1e-4 and agree == len(tests)),
        "golden": golden,
    }
    with open(os.path.join(MODELS, "onnx_parity.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(json.dumps({k: out[k] for k in ("checked", "max_abs_logit_diff", "class_agreement", "pass")}, ensure_ascii=False))


if __name__ == "__main__":
    main()