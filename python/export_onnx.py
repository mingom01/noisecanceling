"""
TCN V2 / Gating Network → ONNX 변환 + 브라우저용 params.json 생성

사용법:
    python export_onnx.py <원본 파일 폴더> <출력 model 폴더>
원본 폴더에는 best_model.pth, best_gating.pth, feature_scaler.npz,
hard_gating_config.npz, config.npz 가 있어야 한다.
"""

import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch

from reference import load_models, load_params


def export(model, dummy, path, in_name, out_name):
    torch.onnx.export(
        model, (dummy,), str(path),
        input_names=[in_name], output_names=[out_name],
        dynamic_axes={in_name: {0: "batch"}, out_name: {0: "batch"}},
        opset_version=17, dynamo=False,
    )


def check(model, path, x):
    with torch.inference_mode():
        ref = model(torch.from_numpy(x)).numpy()
    sess = ort.InferenceSession(str(path))
    out = sess.run(None, {sess.get_inputs()[0].name: x})[0]
    return float(np.max(np.abs(ref - out)))


def main():
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2])
    dst.mkdir(parents=True, exist_ok=True)

    tcn, gate = load_models(src)
    cfg, mean, std, threshold = load_params(src)

    export(tcn, torch.zeros(1, 1, cfg["input_length"]), dst / "tcn.onnx", "x", "y")
    export(gate, torch.zeros(1, 33), dst / "gating.onnx", "features", "weights")

    rng = np.random.default_rng(0)
    xt = rng.uniform(-0.9, 0.9, (8, 1, cfg["input_length"])).astype(np.float32)
    xg = rng.normal(0, 1, (8, 33)).astype(np.float32)
    print("TCN    PyTorch vs ONNX 최대 오차:", check(tcn, dst / "tcn.onnx", xt))
    print("Gating PyTorch vs ONNX 최대 오차:", check(gate, dst / "gating.onnx", xg))

    params = dict(
        config=cfg,
        feature_mean=mean.tolist(),
        feature_std=std.tolist(),
        threshold=threshold,
        experts=["FFT", "TCN V2", "Improved FM", "Zero Output"],
    )
    (dst / "params.json").write_text(json.dumps(params, indent=1), encoding="utf-8")
    print("저장 완료:", dst)


if __name__ == "__main__":
    main()
