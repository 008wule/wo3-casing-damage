"""WO3 套管损伤教学模拟：物理几何与测量通道生成。

设计要点
--------
* 网格：H=128（井深）× W=128（周向 0-360°）。
* 几何量：内半径 r_inner、壁厚 t；测量通道为二者相对名义值的偏差（mm）。
* 四类：Normal / Corrosion / Deformation / Crack。
* 全部为教学模拟，不代表任何真实井的测量结果。

物理约定
--------
* 名义外径 OD=139.7 mm，壁厚 t=9.17 mm，内径 ID=OD-2t。
* 腐蚀：壁厚局部减薄；内壁腐蚀同时使内半径增大，外壁腐蚀不改变内半径。
* 变形：内外表面共同位移（椭圆化/局部挤压），壁厚基本不变。
* 破裂：狭长裂隙，壁厚近似失去，内半径几乎不变。
* 测量：增益、偏心和噪声叠加在“真值”上；有限分辨率由网格本身承担。
"""

from __future__ import annotations

import numpy as np

H, W = 128, 128
CLASSES = ["Normal", "Corrosion", "Deformation", "Crack"]
CLASS_ZH = {"Normal": "正常", "Corrosion": "腐蚀", "Deformation": "变形", "Crack": "破裂"}

OD_MM = 139.7
WALL_MM = 9.17
ID_MM = OD_MM - 2.0 * WALL_MM

DEPTH_MIN = 1000.0
DEPTH_MAX = 3000.0
WINDOW_M = 12.0
DZ = WINDOW_M / H
DTH = 360.0 / W

# 未损伤时的正常椭圆度上限（mm）
MAX_OVALITY = 1.1


def _grid():
    z = np.linspace(0.0, WINDOW_M, H, endpoint=False, dtype=np.float64)  # 窗内相对深度 m
    th = np.linspace(0.0, 360.0, W, endpoint=False, dtype=np.float64)  # 周向角 deg
    return np.meshgrid(z, th, indexing="ij")  # 返回 Z, TH 形状 (H, W)


Z_GRID, TH_GRID = _grid()


def _wrap_deg(d):
    return (d + 180.0) % 360.0 - 180.0


def _blob(z0, th0, sz, sth, amp):
    """高斯团块（z 为 m，theta 为 deg）。"""
    dz = Z_GRID - z0
    dth = _wrap_deg(TH_GRID - th0)
    return amp * np.exp(-0.5 * ((dz / sz) ** 2 + (dth / sth) ** 2))


def make_prototype(rng: np.random.Generator, label: str) -> dict:
    """生成一个“原型”的固定参数；同一原型的变体共享这些参数。"""
    p = {
        "label": label,
        "depth0": float(rng.uniform(DEPTH_MIN, DEPTH_MAX - WINDOW_M)),
        "ovality": float(rng.uniform(0.15, MAX_OVALITY)),
        "ovality_phase": float(rng.uniform(0, 360)),
        # 低阶谐波让正常截面不总是理想椭圆
        "h3": float(rng.uniform(-0.25, 0.25)),
        "h4": float(rng.uniform(-0.2, 0.2)),
        "ecc_amp": float(rng.uniform(0.05, 0.35)),
        "ecc_phase": float(rng.uniform(0, 2 * np.pi)),
        "gain_r": float(rng.uniform(0.985, 1.015)),
        "gain_t": float(rng.uniform(0.985, 1.015)),
        "noise": float(rng.uniform(0.035, 0.11)),
        "defect": {},
    }
    d = p["defect"]
    if label == "Normal":
        d.update(kind="none")
    elif label == "Corrosion":
        d.update(
            kind="corrosion",
            z0=float(rng.uniform(0.18, 0.82) * WINDOW_M),
            th0=float(rng.uniform(0, 360)),
            sz=float(rng.uniform(0.35, 1.10)),
            sth=float(rng.uniform(12, 55)),
            frac=float(rng.uniform(0.10, 0.45)),
            internal=bool(rng.random() < 0.6),
            npits=int(rng.integers(1, 4)),
        )
    elif label == "Deformation":
        d.update(
            kind="deformation",
            z0=float(rng.uniform(0.15, 0.85) * WINDOW_M),
            th0=float(rng.uniform(0, 360)),
            sz=float(rng.uniform(0.55, 1.80)),
            amp=float(rng.uniform(1.2, 5.5)),
            mode="oval" if rng.random() < 0.55 else "squeeze",
            sth=float(rng.uniform(35, 90)),
        )
    elif label == "Crack":
        d.update(
            kind="crack",
            z0=float(rng.uniform(0.15, 0.85) * WINDOW_M),
            th0=float(rng.uniform(0, 360)),
            length=float(rng.uniform(0.8, 3.2)),
            width=float(rng.uniform(0.6, 2.2)),
            curve=float(rng.uniform(-2.5, 2.5)),
            frac=float(rng.uniform(0.2, 0.75)),
        )
    else:
        raise ValueError(label)
    return p


def render(proto: dict, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray, dict]:
    """按原型参数渲染一次测量，返回 (dr, dt, meta)，单位 mm，形状 (H, W)。"""
    th = np.deg2rad(TH_GRID)
    ph = np.deg2rad(proto["ovality_phase"])

    # ---- 基准几何（正常段）：椭圆度 + 低阶谐波 ----
    base = (
        proto["ovality"] * np.cos(2 * (th - ph))
        + proto["h3"] * np.cos(3 * th + ph)
        + proto["h4"] * np.cos(4 * th - ph)
    )
    dr = base.copy()
    dt = np.zeros_like(dr)

    d = proto["defect"]
    kind = d["kind"]

    if kind == "corrosion":
        internal = d["internal"]
        for _ in range(d["npits"]):
            z0 = d["z0"] + rng.normal(0, 0.25) * (0.4 + d["sz"])
            th0 = d["th0"] + rng.normal(0, 8)
            frac = np.clip(d["frac"] * rng.uniform(0.75, 1.15), 0.05, 0.65)
            sz = d["sz"] * rng.uniform(0.7, 1.3)
            sth = d["sth"] * rng.uniform(0.75, 1.25)
            loss = _blob(z0, th0, sz, sth, frac * WALL_MM)  # 正数 = 壁厚损失 mm
            dt -= loss
            if internal:
                dr += loss
        # 腐蚀区域轻微环向扩散
        dt = np.minimum(dt, 0.0)

    elif kind == "deformation":
        z0, th0 = d["z0"], d["th0"]
        if d["mode"] == "oval":
            # 椭圆化：沿两个相对方向内缩，另两个方向外扩
            dz = np.exp(-0.5 * ((Z_GRID - z0) / d["sz"]) ** 2)
            shape = -np.cos(2 * (th - np.deg2rad(th0)))
            dr += d["amp"] * shape * dz
        else:
            # 局部挤压：单侧内缩
            dr -= _blob(z0, th0, d["sz"], d["sth"], d["amp"])
        # 内外表面共同位移，壁厚基本不变
        dt += 0.0

    elif kind == "crack":
        z0, th0 = d["z0"], d["th0"]
        # 裂隙中心线：略微弯曲
        zc = Z_GRID - z0
        thc = th0 + d["curve"] * np.sin(np.clip(zc / max(d["length"], 0.3), -1.5, 1.5) * np.pi)
        dth = _wrap_deg(TH_GRID - thc)
        dz = np.abs(zc) - 0.5 * d["length"]
        # 轴向为矩形窗，周向为窄高斯
        axial = 1.0 / (1.0 + np.exp(dz / 0.035))  # 平滑边缘
        ridge = np.exp(-0.5 * (dth / d["width"]) ** 2)
        mask = axial * ridge
        dt -= d["frac"] * WALL_MM * mask
        dr += 0.10 * d["frac"] * WALL_MM * mask
        dt = np.minimum(dt, 0.0)

    # ---- 测量模型：增益 + 偏心漂移 + 噪声 + 分辨率 ----
    drift = proto["ecc_amp"] * np.sin(2 * np.pi * Z_GRID / WINDOW_M + proto["ecc_phase"])
    dr_meas = dr * proto["gain_r"] + drift
    dt_meas = dt * proto["gain_t"] + drift * 0.15

    n = proto["noise"] * (1.0 + 0.6 * rng.random())
    dr_meas = dr_meas + rng.normal(0, n, size=(H, W))
    dt_meas = dt_meas + rng.normal(0, n, size=(H, W))

    # 采样量化（0.01 mm），模拟仪器分辨率
    dr_meas = np.round(dr_meas / 0.01) * 0.01
    dt_meas = np.round(dt_meas / 0.01) * 0.01

    meta = {
        "label": proto["label"],
        "depth0": proto["depth0"],
        "defect": {k: v for k, v in proto["defect"].items() if k != "kind"},
        "kind": kind,
    }
    # 真实损伤中心（仅用于对照展示，绝不参与算法）
    if kind != "none":
        meta["true_center_z"] = round(float(d["z0"]), 3)
        meta["true_center_th"] = round(float(d["th0"]), 1)
    return dr_meas.astype(np.float32), dt_meas.astype(np.float32), meta


def sample_from_seed(label: str, proto_seed: int, variant: int) -> tuple[np.ndarray, np.ndarray, dict, dict]:
    """给定原型种子与变体号，确定性生成一个样本。"""
    prng = np.random.default_rng(proto_seed)
    proto = make_prototype(prng, label)
    vrng = np.random.default_rng(proto_seed * 1000 + variant)
    dr, dt, meta = render(proto, vrng)
    meta["prototype_seed"] = proto_seed
    meta["variant"] = variant
    return dr, dt, meta, proto


def true_mask(proto: dict) -> np.ndarray:
    """原型对应的真值异常掩膜（仅供对照显示与离线评价）。"""
    d = proto["defect"]
    if d["kind"] == "none":
        return np.zeros((H, W), dtype=bool)
    if d["kind"] == "corrosion":
        m = np.zeros((H, W), dtype=bool)
        for _ in range(d["npits"]):
            m |= _blob(d["z0"], d["th0"], d["sz"] * 1.2, d["sth"] * 1.2, 1.0) > 0.25
        return m
    if d["kind"] == "deformation":
        return _blob(d["z0"], d["th0"], d["sz"] * 1.1, d["sth"] * 1.1, 1.0) > 0.25
    if d["kind"] == "crack":
        zc = Z_GRID - d["z0"]
        thc = d["th0"] + d["curve"] * np.sin(np.clip(zc / max(d["length"], 0.3), -1.5, 1.5) * np.pi)
        dth = _wrap_deg(TH_GRID - thc)
        return (np.abs(zc) <= d["length"] / 2 + 0.05) & (np.abs(dth) <= d["width"] * 1.5)
    return np.zeros((H, W), dtype=bool)


if __name__ == "__main__":
    rng = np.random.default_rng(20261112)
    for label in CLASSES:
        p = make_prototype(rng, label)
        dr, dt, meta = render(p, np.random.default_rng(7))
        print(
            f"{label:12s} dr[{dr.min():+6.2f},{dr.max():+6.2f}] "
            f"dt[{dt.min():+6.2f},{dt.max():+6.2f}] kind={meta['kind']}"
        )
