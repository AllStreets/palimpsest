"""Crossing adapters (the breeding spec, 1.4, operator 3): `merge_adapters` in school.py.

Two or three LoRA adapters of one base become one child adapter, never fused into the base:

- linear: the parents' factors stacked, A = [w1 s1/s A1, w2 s2/s A2] and B = [B1; B2], which is
  exactly w1 s1 A1 B1 + w2 s2 A2 B2 at rank r1 + r2 (s is the scale the child is served at);
- ties: each parent's dense update s_i A_i B_i trimmed to its largest `density` share of entries
  by magnitude, a sign elected per entry by the weighted sum, and only the entries that agree with
  it averaged (weighted); the result factored back to rank r by a truncated SVD;
- dare: each parent's dense update with a random `1 - density` share of its entries dropped and
  the rest scaled by 1 / density, then the weighted sum; factored back to rank r the same way.

mlx-lm's LoRALinear computes x W + s (x A) B, A of shape (in, r) and B of shape (r, out), so the
dense update is s A B, of shape (in, out). Adapters of different bases, sizes or adapted modules do
not line up and are refused: every parent must hold the same keys with the same in and out sizes,
the same fine-tune type (lora) and the same base.

numpy only, on the CPU, one module at a time: safetensors is read and written here (an 8-byte
little-endian header length, a JSON header, the tensors packed in order), so nothing loads mlx.
"""
import hashlib
import json
import math
import os
import struct
import time

import numpy as np

DTYPES = {"F32": np.float32, "F16": np.float16, "F64": np.float64}
METHODS = ("linear", "ties", "dare")
MAX_HEADER = 100 * 1024 * 1024


def read_safetensors(path):
    """Every tensor of a safetensors file as a float32 numpy array, by name (BF16 widened by hand)."""
    with open(path, "rb") as f:
        raw = f.read(8)
        if len(raw) != 8:
            raise ValueError(f"{os.path.basename(path)} is not a safetensors file")
        (n,) = struct.unpack("<Q", raw)
        if n == 0 or n > MAX_HEADER:
            raise ValueError(f"{os.path.basename(path)} has no readable header")
        header = json.loads(f.read(n))
        data = f.read()
    out = {}
    for name, spec in header.items():
        if name == "__metadata__":
            continue
        start, end = spec["data_offsets"]
        buf = data[start:end]
        shape = tuple(spec["shape"])
        dtype = spec["dtype"]
        if dtype == "BF16":
            arr = (np.frombuffer(buf, dtype=np.uint16).astype(np.uint32) << 16).view(np.float32)
        elif dtype in DTYPES:
            arr = np.frombuffer(buf, dtype=DTYPES[dtype]).astype(np.float32)
        else:
            raise ValueError(f"{name} is {dtype}, which an adapter never holds")
        if arr.size != math.prod(shape):
            raise ValueError(f"{name} does not hold {shape}")
        out[name] = arr.reshape(shape)
    return out


def write_safetensors(path, tensors):
    """Writes float32 tensors in name order, through a .part file moved into place whole."""
    header = {}
    offset = 0
    names = sorted(tensors)
    for name in names:
        size = tensors[name].size * 4
        header[name] = {"dtype": "F32", "shape": list(tensors[name].shape), "data_offsets": [offset, offset + size]}
        offset += size
    head = json.dumps(header, separators=(",", ":")).encode()
    head += b" " * ((8 - len(head) % 8) % 8)
    part = path + ".part"
    with open(part, "wb") as f:
        f.write(struct.pack("<Q", len(head)))
        f.write(head)
        for name in names:
            f.write(np.ascontiguousarray(tensors[name], dtype=np.float32).tobytes())
    os.replace(part, path)


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def low_rank(dense, rank, seed=0):
    """The best rank-`rank` factors (U sqrt(S), sqrt(S) Vt) of `dense`: a randomized SVD with
    oversampling and power iterations (exact when `dense` has rank at most rank + oversampling)."""
    m, n = dense.shape
    k = min(rank, m, n)
    sketch = min(m, n, k + 16)
    rng = np.random.default_rng(seed)
    d = dense.astype(np.float64)
    q, _ = np.linalg.qr(d @ rng.standard_normal((n, sketch)))
    for _ in range(4):
        q, _ = np.linalg.qr(d.T @ q)
        q, _ = np.linalg.qr(d @ q)
    small = q.T @ d
    u, s, vt = np.linalg.svd(small, full_matrices=False)
    u = q @ u[:, :k]
    root = np.sqrt(s[:k])
    return (u * root).astype(np.float32), (root[:, None] * vt[:k]).astype(np.float32)


def ties(updates, weights, density):
    """TIES: trim each update to its top `density` share by magnitude, elect a sign, average the agreeing entries."""
    trimmed = []
    for u in updates:
        keep = max(1, int(round(density * u.size)))
        if keep >= u.size:
            trimmed.append(u)
            continue
        cut = np.partition(np.abs(u).ravel(), u.size - keep)[u.size - keep]
        trimmed.append(np.where(np.abs(u) >= cut, u, 0.0).astype(np.float32))
    sign = np.sign(sum(w * t for w, t in zip(weights, trimmed)))
    num = np.zeros_like(updates[0])
    den = np.zeros_like(updates[0])
    for w, t in zip(weights, trimmed):
        agree = (np.sign(t) == sign) & (t != 0)
        num += np.where(agree, w * t, 0.0)
        den += np.where(agree, w, 0.0)
    return np.where(den > 0, num / np.where(den > 0, den, 1.0), 0.0).astype(np.float32)


def dare(updates, weights, density, rng):
    """DARE: drop a random `1 - density` share of each update's entries, rescale the rest by 1 / density, sum."""
    out = np.zeros_like(updates[0])
    for w, u in zip(weights, updates):
        if density >= 1:
            out += w * u
        else:
            out += w * np.where(rng.random(u.shape) < density, u / density, 0.0).astype(np.float32)
    return out


def read_config(d):
    with open(os.path.join(d, "adapter_config.json")) as f:
        return json.load(f)


def modules_of(tensors, name):
    mods = sorted({k[: -len(".lora_a")] for k in tensors if k.endswith(".lora_a")})
    for m in mods:
        if m + ".lora_b" not in tensors:
            raise ValueError(f"{name}: {m} has no lora_b")
    if len(mods) * 2 != len(tensors):
        raise ValueError(f"{name} holds tensors that are not LoRA factors")
    return mods


def merge(request, stopping=lambda: False, progress=lambda step, of: None):
    t0 = time.time()
    method = request.get("method")
    if method not in METHODS:
        raise ValueError("method is linear, ties or dare")
    parents = request.get("parents")
    if not isinstance(parents, list) or not 2 <= len(parents) <= 3:
        raise ValueError("parents is two or three adapters")
    dirs, weights = [], []
    for p in parents:
        d = p.get("dir") if isinstance(p, dict) else None
        w = p.get("weight") if isinstance(p, dict) else None
        if not isinstance(d, str) or not os.path.isabs(d):
            raise ValueError("each parent's dir is an absolute path")
        if not isinstance(w, (int, float)) or isinstance(w, bool) or not math.isfinite(w) or w <= 0:
            raise ValueError("each parent's weight is a positive number")
        dirs.append(d)
        weights.append(float(w))
    out = request.get("out")
    if not isinstance(out, str) or not os.path.isabs(out):
        raise ValueError("out is an absolute path")
    density = request.get("density", 0.5)
    if not isinstance(density, (int, float)) or isinstance(density, bool) or not 0 < density <= 1:
        raise ValueError("density is in (0, 1]")
    seed = request.get("seed", 0)
    if not isinstance(seed, int) or isinstance(seed, bool):
        raise ValueError("seed is a whole number")

    configs = [read_config(d) for d in dirs]
    for c in configs:
        if c.get("fine_tune_type", "lora") != "lora":
            raise ValueError("only LoRA adapters are crossed")
    if len({c.get("model") for c in configs}) != 1:
        raise ValueError("the parents were trained on different bases, so they are never crossed")
    if len({c.get("num_layers") for c in configs}) != 1:
        raise ValueError("the parents adapt different layers, so their tensors do not line up")
    scales = [float(c.get("lora_parameters", {}).get("scale", 20.0)) for c in configs]
    s_out = scales[0]
    tensors = [read_safetensors(os.path.join(d, "adapters.safetensors")) for d in dirs]
    mods = modules_of(tensors[0], "the first parent")
    for i, t in enumerate(tensors[1:], start=2):
        if modules_of(t, f"parent {i}") != mods:
            raise ValueError("the parents adapt different modules, so their tensors do not line up")
    for m in mods:
        ins = {t[m + ".lora_a"].shape[0] for t in tensors}
        outs = {t[m + ".lora_b"].shape[1] for t in tensors}
        if len(ins) != 1 or len(outs) != 1:
            raise ValueError(f"{m} has different sizes in the parents, so they are never crossed")
    ranks = [t[mods[0] + ".lora_a"].shape[1] for t in tensors]
    # the parents' largest rank. A TIES update is not low rank (its trim is): on two real rank-8 adapters of
    # base A (Dec 5) its factoring lost about 30% of it at rank 8 and still 30% at rank 16, so more rank buys little
    rank = request.get("rank", max(ranks))
    if not isinstance(rank, int) or isinstance(rank, bool) or not 1 <= rank <= 256:
        raise ValueError("rank is a whole number from 1 to 256")
    if method == "linear":
        rank = sum(ranks)

    merged = {}
    rng = np.random.default_rng(seed)
    for i, m in enumerate(mods):
        if stopping():
            return {"stopped": True, "step": i, "of": len(mods)}
        a_s = [t[m + ".lora_a"] for t in tensors]
        b_s = [t[m + ".lora_b"] for t in tensors]
        if method == "linear":
            merged[m + ".lora_a"] = np.concatenate([w * (s / s_out) * a for w, s, a in zip(weights, scales, a_s)], axis=1)
            merged[m + ".lora_b"] = np.concatenate(b_s, axis=0)
        else:
            updates = [(s * (a @ b)).astype(np.float32) for s, a, b in zip(scales, a_s, b_s)]
            dense = ties(updates, weights, float(density)) if method == "ties" else dare(updates, weights, float(density), rng)
            a, b = low_rank(dense, rank, seed + i)
            root = math.sqrt(s_out)
            merged[m + ".lora_a"] = a / root
            merged[m + ".lora_b"] = b / root
        for k in (m + ".lora_a", m + ".lora_b"):
            if not np.isfinite(merged[k]).all():
                raise ValueError(f"{k} is not finite after the merge")
        progress(i + 1, len(mods))

    os.makedirs(out, exist_ok=True)
    file = os.path.join(out, "adapters.safetensors")
    write_safetensors(file, merged)
    config = dict(configs[0])
    config["lora_parameters"] = {**config.get("lora_parameters", {}), "rank": rank, "scale": s_out}
    config["adapter_path"] = out
    config["resume_adapter_file"] = None
    config["merged"] = {"method": method, "weights": weights, "density": float(density) if method != "linear" else None, "seed": seed, "parents": [os.path.basename(d) for d in dirs]}
    part = os.path.join(out, "adapter_config.json.part")
    with open(part, "w") as f:
        json.dump(config, f, indent=4)
    os.replace(part, os.path.join(out, "adapter_config.json"))
    return {"method": method, "rank": rank, "modules": len(mods), "sha256": sha256_of(file), "adapter": file, "seconds": round(time.time() - t0, 3), "stopped": False}
