"""
JS 이식 검증용 정답(fixture) 생성
- 6가지 소음 × 여러 window + 특수 입력(무음) 에 대해 Python 레퍼런스의 모든 중간 결과 저장

사용법:
    python make_fixtures.py <원본 파일 폴더> <출력 json 경로>
"""

import json
import sys
from pathlib import Path

import numpy as np

from reference import Predictors, load_models, load_params, run_window
from signal_gen import TYPES, generate

PER_TYPE = int(sys.argv[3]) if len(sys.argv) > 3 else 4


def to_list(v):
    # JSON 에는 inf/nan 이 없으므로 null 로 저장
    if isinstance(v, np.ndarray):
        return [float(a) if np.isfinite(a) else None for a in v.ravel()]
    if isinstance(v, float) and not np.isfinite(v):
        return None
    return v


def main():
    src = Path(sys.argv[1])
    out = Path(sys.argv[2])

    cfg, mean, std, threshold = load_params(src)
    tcn, gate = load_models(src)
    pred = Predictors(cfg)

    L = cfg["input_length"]
    rng = np.random.default_rng(2026)
    cases = []

    for kind in range(6):
        for _ in range(PER_TYPE):
            _, observed = generate(kind, rng)
            start = int(rng.integers(0, len(observed) - L - 224))
            x = observed[start:start + L].astype(np.float32)
            cases.append((TYPES[kind], x))

    cases.append(("Silence", np.zeros(L, dtype=np.float32)))

    fixtures = []
    for name, x in cases:
        r = run_window(x, tcn, gate, pred, mean, std, threshold)
        fixtures.append(dict(type=name, x=to_list(x), **{k: to_list(v) for k, v in r.items()}))
        print(f"{name:13s} blocked={r['blocked']!s:5s} weights={np.round(r['weights'], 3)}")

    out.write_text(json.dumps(fixtures), encoding="utf-8")
    print("fixture 개수:", len(fixtures), "→", out)


if __name__ == "__main__":
    main()
