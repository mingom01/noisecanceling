"""
6가지 합성 소음 생성 (인수인계 문서 3절 생성 규칙)
반환: (clean, observed)  — clean은 제거 대상, observed = clean + Gaussian 잡음
※ Mixed 성분의 세부 범위는 문서에 명시되지 않아 AM·FM 규칙 범위를 그대로 사용
"""

import numpy as np

FS = 8000
N = 16000
TYPES = ["Sine", "Complex", "AM", "FM", "Sine + Noise", "Mixed"]


def _t():
    return np.arange(N) / FS


def _sine(rng, t):
    A = rng.uniform(0.05, 0.9)
    f = rng.uniform(200, 1000)
    phi = rng.uniform(0, 2 * np.pi)
    return A * np.sin(2 * np.pi * f * t + phi)


def _fm_phase(rng, t, f0_range=(350, 850)):
    f0 = rng.uniform(*f0_range)
    Bf = rng.uniform(50, 150)
    fm = rng.uniform(0.5, 5)
    phim = rng.uniform(0, 2 * np.pi)
    phi = rng.uniform(0, 2 * np.pi)
    f_t = f0 + Bf * np.sin(2 * np.pi * fm * t + phim)
    phase = np.empty(len(t))
    phase[0] = phi
    phase[1:] = phi + 2 * np.pi * np.cumsum((f_t[:-1] + f_t[1:]) / (2 * FS))
    return phase


def _am_env(rng, t):
    A0 = rng.uniform(0.3, 0.6)
    B = rng.uniform(0.1, 0.3)
    fa = rng.uniform(0.5, 5)
    phia = rng.uniform(0, 2 * np.pi)
    return A0 + B * np.sin(2 * np.pi * fa * t + phia)


def generate(kind, rng):
    t = _t()
    noise = np.zeros(N)

    if kind == 0:
        clean = _sine(rng, t)
    elif kind == 1:
        clean = sum(_sine(rng, t) for _ in range(rng.integers(2, 11)))
    elif kind == 2:
        fc = rng.uniform(200, 1000)
        phi = rng.uniform(0, 2 * np.pi)
        clean = _am_env(rng, t) * np.sin(2 * np.pi * fc * t + phi)
    elif kind == 3:
        A = rng.uniform(0.05, 0.9)
        clean = A * np.sin(_fm_phase(rng, t))
    elif kind == 4:
        clean = _sine(rng, t)
        noise = rng.normal(0, rng.uniform(0.01, 0.2), N)
    else:
        clean = sum(_am_env(rng, t) * np.sin(_fm_phase(rng, t))
                    for _ in range(rng.integers(2, 11)))
        noise = rng.normal(0, rng.uniform(0.01, 0.2), N)

    observed = clean + noise
    peak = max(np.max(np.abs(clean)), np.max(np.abs(observed)))
    if peak > 0.9:
        clean = clean * (0.9 / peak)
        observed = observed * (0.9 / peak)

    return clean.astype(np.float32), observed.astype(np.float32)
