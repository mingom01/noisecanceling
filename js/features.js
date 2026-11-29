// Gating Network 입력 33개 특징 추출 (순서 변경 금지 — Python extract_features 와 동일)
//  0      log(rms)
//  1~2    FFT / FM 과거 적합오차 (0~10 clip)
//  3~18   200~1000Hz 50Hz 밴드 16개 에너지 비율
//  19~26  4등분 구간별 [상대 RMS, 지배 주파수/1000]
//  27~29  FFT / TCN / FM 예측 RMS 비율
//  30~32  예측 간 차이 (FFT,TCN) (FFT,FM) (TCN,FM)

import { EPS } from "./config.js";
import { applyHann, rfftAbs, rfftfreq } from "./fft.js";

const clip = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function meanSq(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * a[i];
  return s / a.length;
}

/**
 * x: Float64Array(1024)
 * predictions: [fft, tcn, fm, zero] 각 길이 64
 * 반환: Float32Array(33)
 */
export function extractFeatures(x, predictions, fftError, fmError, cfg) {
  const { fs } = cfg;
  const rms = Math.sqrt(meanSq(x) + EPS);
  const f = [Math.log(rms + EPS), clip(fftError, 0, 10), clip(fmError, 0, 10)];

  // 16개 주파수 밴드
  const mag = rfftAbs(applyHann(x));
  const power = mag.map((v) => v * v);
  const freqs = rfftfreq(x.length, 1 / fs);
  let total = 0;
  for (const p of power) total += p;
  for (let b = 0; b < 16; b++) {
    const left = 200 + 50 * b; // numpy.linspace(200, 950, 16)
    let s = 0;
    for (let k = 0; k < freqs.length; k++) {
      if (freqs[k] >= left && freqs[k] < left + 50) s += power[k];
    }
    f.push(Math.log1p((100 * s) / (total + EPS)));
  }

  // 4등분 구간
  const segLen = x.length / 4;
  const segFreqs = rfftfreq(2048, 1 / fs);
  for (let s = 0; s < 4; s++) {
    const seg = x.subarray(s * segLen, (s + 1) * segLen);
    f.push(Math.sqrt(meanSq(seg)) / (rms + EPS));

    const spec = rfftAbs(applyHann(seg), 2048);
    let best = -1, bestVal = -Infinity;
    for (let k = 0; k < segFreqs.length; k++) {
      if (segFreqs[k] >= 180 && segFreqs[k] <= 1020 && spec[k] > bestVal) {
        bestVal = spec[k];
        best = k;
      }
    }
    f.push(segFreqs[best] / 1000);
  }

  // 예측 RMS 비율
  for (let i = 0; i < 3; i++) f.push(Math.sqrt(meanSq(predictions[i])) / (rms + EPS));

  // 예측 간 차이
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
    const a = predictions[i], b = predictions[j];
    let d = 0;
    for (let k = 0; k < a.length; k++) d += (a[k] - b[k]) ** 2;
    f.push(d / a.length / (rms * rms + EPS));
  }

  return Float32Array.from(f);
}

/** (features - mean) / std  — float32 연산 */
export function standardize(features, cfg) {
  const out = new Float32Array(features.length);
  for (let i = 0; i < features.length; i++) {
    out[i] = Math.fround(Math.fround(features[i] - cfg.featureMean[i]) / cfg.featureStd[i]);
  }
  return out;
}
