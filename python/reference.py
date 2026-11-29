"""
Hybrid V3.1 레퍼런스 구현 (Python)
- 원본: Hybrid_V3_1_최종테스트.py 의 모델 구조 / FFT / Improved FM / 특징 추출을 그대로 옮김
- 이 파일은 ONNX 변환과 JS 검증용 정답(fixture) 생성에만 사용한다.
"""

from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

EPS = 1e-12


# ------------------------------------------------------------------
# 설정 / 파라미터 불러오기
# ------------------------------------------------------------------

def load_params(src: Path):
    with np.load(src / "config.npz") as c:
        cfg = {k: int(c[k]) for k in c.files}

    with np.load(src / "feature_scaler.npz") as s:
        mean = s["mean"].astype(np.float32)
        std = s["std"].astype(np.float32)

    with np.load(src / "hard_gating_config.npz") as h:
        threshold = float(h["threshold"])

    return cfg, mean, std, threshold


# ------------------------------------------------------------------
# 모델 구조 (state_dict 키 호환을 위해 이름 유지)
# ------------------------------------------------------------------

class ResidualBlock(nn.Module):

    def __init__(self, channels, dilation):
        super().__init__()
        self.trim = 4 * dilation
        self.conv = nn.Conv1d(channels, channels, kernel_size=5, dilation=dilation)
        self.activation = nn.LeakyReLU(0.1)

    def forward(self, x):
        return self.activation(self.conv(x)) + x[:, :, self.trim:]


class TCN(nn.Module):

    def __init__(self):
        super().__init__()
        self.stem = nn.Sequential(
            nn.Conv1d(1, 24, kernel_size=16, stride=4),
            nn.LeakyReLU(0.1),
        )
        self.tcn = nn.Sequential(*(ResidualBlock(24, d) for d in [1, 2, 4, 8, 16, 16]))
        self.output = nn.Sequential(
            nn.Flatten(),
            nn.Linear(24 * 65, 128),
            nn.LeakyReLU(0.1),
            nn.Linear(128, 64),
        )

    def forward(self, x):
        return self.output(self.tcn(self.stem(x)))


class GatingNetwork(nn.Module):

    def __init__(self, feature_size=33):
        super().__init__()
        self.network = nn.Sequential(
            nn.Linear(feature_size, 64), nn.LeakyReLU(0.1),
            nn.Linear(64, 32), nn.LeakyReLU(0.1),
            nn.Linear(32, 4), nn.Softmax(dim=1),
        )

    def forward(self, x):
        return self.network(x)


def load_models(src: Path):
    tcn = TCN()
    tcn.load_state_dict(torch.load(src / "best_model.pth", map_location="cpu", weights_only=True))
    tcn.eval()

    gate = GatingNetwork(33)
    gate.load_state_dict(torch.load(src / "best_gating.pth", map_location="cpu", weights_only=True))
    gate.eval()

    return tcn, gate


# ------------------------------------------------------------------
# 물리 기반 예측기 (FFT / Improved FM)
# ------------------------------------------------------------------

class Predictors:

    def __init__(self, cfg):
        self.fs = cfg["sample_rate"]
        self.input_length = cfg["input_length"]
        self.delay_length = cfg["delay_length"]
        self.output_length = cfg["output_length"]

        self.tx = (np.arange(self.input_length) - self.input_length) / self.fs
        self.ty = (self.delay_length + np.arange(self.output_length)) / self.fs

        self.fm_bank = self._make_bank()

    # ---------- FFT ----------
    def predict_fft(self, x):
        fs, tx, ty = self.fs, self.tx, self.ty
        n_fft = 8192

        spectrum = np.abs(np.fft.rfft(x * np.hanning(len(x)), n=n_fft))
        freqs = np.fft.rfftfreq(n_fft, d=1 / fs)

        peaks = np.where(
            (spectrum[1:-1] > spectrum[:-2]) & (spectrum[1:-1] >= spectrum[2:])
        )[0] + 1
        peaks = peaks[(freqs[peaks] >= 180) & (freqs[peaks] <= 1020)]

        if len(peaks) == 0:
            return np.zeros(self.output_length), 1.0

        peaks = peaks[np.argsort(spectrum[peaks])[::-1]]

        selected = []
        for p in peaks:
            if spectrum[p] < spectrum[peaks[0]] * 0.12:
                break
            left = np.log(spectrum[p - 1] + EPS)
            center = np.log(spectrum[p] + EPS)
            right = np.log(spectrum[p + 1] + EPS)
            denom = left - 2 * center + right
            delta = 0
            if abs(denom) > EPS:
                delta = 0.5 * (left - right) / denom
            delta = np.clip(delta, -0.5, 0.5)
            f = (p + delta) * fs / n_fft
            if any(abs(f - q) < 8 for q in selected):
                continue
            selected.append(f)
            if len(selected) >= 10:
                break

        if not selected:
            return np.zeros(self.output_length), 1.0

        def make_matrix(t):
            cols = []
            for f in selected:
                cols.append(np.sin(2 * np.pi * f * t))
                cols.append(np.cos(2 * np.pi * f * t))
            return np.column_stack(cols)

        P = make_matrix(tx)
        Q = make_matrix(ty)
        coef = np.linalg.lstsq(P, x, rcond=None)[0]
        past = P @ coef
        future = Q @ coef
        fit_error = np.mean((x - past) ** 2) / (np.mean(x ** 2) + EPS)
        return future, fit_error

    # ---------- Improved FM ----------
    @staticmethod
    def get_phase(x):
        n = len(x)
        spectrum = np.fft.fft(x)
        h = np.zeros(n)
        h[0] = 1
        if n % 2 == 0:
            h[n // 2] = 1
            h[1:n // 2] = 2
        else:
            h[1:(n + 1) // 2] = 2
        analytic = np.fft.ifft(spectrum * h)
        phase = np.unwrap(np.angle(analytic))
        phase -= 2 * np.pi * np.round(phase[-1] / (2 * np.pi))
        return phase

    @staticmethod
    def make_basis(t, fm):
        z = t / 0.1
        if fm == 0:
            return np.column_stack([np.ones(len(t)), z])
        w = 2 * np.pi * fm
        return np.column_stack([np.ones(len(t)), z, np.cos(w * t) - 1, np.sin(w * t) - w * t])

    def _make_bank(self):
        edge = int(0.008 * self.fs)
        valid = slice(edge, self.input_length - edge)
        candidates = np.concatenate([[0], np.arange(0.5, 5.01, 0.25)])
        bank = []
        for fm in candidates:
            P = self.make_basis(self.tx, fm)
            Q = self.make_basis(self.ty, fm)
            scale = np.maximum(np.sqrt(np.mean(P[valid] ** 2, axis=0)), EPS)
            P = P / scale
            Q = Q / scale
            bank.append((P, Q, np.linalg.pinv(P[valid]), valid))
        return bank

    @staticmethod
    def refine(x, P, beta, amplitude):
        beta = beta.copy()
        for _ in range(4):
            theta = P @ beta
            prediction = amplitude * np.cos(theta)
            error = x - prediction
            old_loss = np.mean(error ** 2)
            jac = np.column_stack([np.cos(theta), -amplitude * np.sin(theta)[:, None] * P])
            delta = np.linalg.lstsq(jac, error, rcond=1e-8)[0]
            improved = False
            for rate in [1.0, 0.5, 0.25]:
                new_A = np.clip(amplitude + rate * delta[0], 0, 1.2)
                new_beta = beta + rate * delta[1:]
                new_loss = np.mean((x - new_A * np.cos(P @ new_beta)) ** 2)
                if new_loss < old_loss:
                    amplitude = new_A
                    beta = new_beta
                    improved = True
                    break
            if not improved:
                break
        return beta, amplitude

    def predict_fm(self, x):
        fs = self.fs
        phase = self.get_phase(x)
        candidates = []
        for P, Q, pinv, valid in self.fm_bank:
            beta = pinv @ phase[valid]
            cosine = np.cos(P @ beta)
            A = np.clip(np.dot(x, cosine) / (np.dot(cosine, cosine) + EPS), 0, 1.2)
            loss = np.mean((x - A * cosine) ** 2)
            candidates.append((loss, P, Q, beta, A))
        candidates.sort(key=lambda v: v[0])

        best_loss = float("inf")
        best_prediction = np.zeros(self.output_length)
        for _, P, Q, beta, A in candidates[:3]:
            beta, A = self.refine(x, P, beta, A)
            past = A * np.cos(P @ beta)
            loss = np.mean((x - past) ** 2)
            future_phase = Q @ beta
            ff = np.diff(future_phase) * fs / (2 * np.pi)
            if not np.all(np.isfinite(ff)):
                continue
            if ff.min() < 100 or ff.max() > 1500:
                continue
            if loss < best_loss:
                best_loss = loss
                best_prediction = A * np.cos(future_phase)

        fit_error = best_loss / (np.mean(x ** 2) + EPS)
        return best_prediction, fit_error

    # ---------- 33개 특징 ----------
    def extract_features(self, x, predictions, fft_error, fm_error):
        fs = self.fs
        rms = np.sqrt(np.mean(x ** 2) + EPS)
        features = [np.log(rms + EPS), np.clip(fft_error, 0, 10), np.clip(fm_error, 0, 10)]

        power = np.abs(np.fft.rfft(x * np.hanning(len(x)))) ** 2
        freqs = np.fft.rfftfreq(len(x), d=1 / fs)
        for left in np.linspace(200, 950, 16):
            mask = (freqs >= left) & (freqs < left + 50)
            features.append(np.log1p(100 * power[mask].sum() / (power.sum() + EPS)))

        for seg in np.array_split(x, 4):
            seg_rms = np.sqrt(np.mean(seg ** 2))
            features.append(seg_rms / (rms + EPS))
            spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg)), n=2048))
            f = np.fft.rfftfreq(2048, d=1 / fs)
            valid = np.where((f >= 180) & (f <= 1020))[0]
            dominant = valid[np.argmax(spec[valid])]
            features.append(f[dominant] / 1000)

        for pred in predictions[:3]:
            features.append(np.sqrt(np.mean(pred ** 2)) / (rms + EPS))

        for i, j in [(0, 1), (0, 2), (1, 2)]:
            features.append(np.mean((predictions[i] - predictions[j]) ** 2) / (rms ** 2 + EPS))

        return np.asarray(features, dtype=np.float32)


# ------------------------------------------------------------------
# 한 개 window 전체 추론 (최종 테스트 코드와 같은 순서·자료형)
# ------------------------------------------------------------------

def run_window(x32, tcn, gate, pred: Predictors, mean, std, threshold):
    """x32: float32 (1024,) → dict (모든 중간 결과)"""
    with torch.inference_mode():
        tcn_pred = tcn(torch.from_numpy(x32[None, None, :])).numpy()[0]

    x = x32.astype(np.float64)
    fft_pred, fft_err = pred.predict_fft(x)
    fm_pred, fm_err = pred.predict_fm(x)
    predictions = np.array([fft_pred, tcn_pred, fm_pred, np.zeros(pred.output_length)])

    features = pred.extract_features(x, predictions, fft_err, fm_err)
    F = ((features[None, :] - mean) / std).astype(np.float32)

    with torch.inference_mode():
        weights = gate(torch.from_numpy(F)).numpy()[0]

    P = predictions.astype(np.float32)
    hybrid = np.sum(weights[:, None] * P, axis=0)
    blocked = bool(weights[3] >= threshold)
    final = np.zeros_like(hybrid) if blocked else hybrid

    return dict(
        tcn=tcn_pred, fft=fft_pred, fft_error=float(fft_err),
        fm=fm_pred, fm_error=float(fm_err),
        features=features, features_std=F[0],
        weights=weights, blocked=blocked, hybrid=hybrid, final=final,
    )
