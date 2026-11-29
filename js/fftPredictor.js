// FFT 예측기: 스펙트럼 피크 → 정현파 최소제곱 적합 → 미래 시간축으로 외삽
// (Python predict_fft 와 동일)

import { EPS } from "./config.js";
import { applyHann, rfftAbs, rfftfreq } from "./fft.js";
import { lstsq, matVec } from "./linalg.js";

const N_FFT = 8192;

function makeMatrix(freqs, t) {
  const cols = [];
  for (const f of freqs) {
    const s = new Float64Array(t.length);
    const c = new Float64Array(t.length);
    for (let i = 0; i < t.length; i++) {
      s[i] = Math.sin(2 * Math.PI * f * t[i]);
      c[i] = Math.cos(2 * Math.PI * f * t[i]);
    }
    cols.push(s, c);
  }
  return cols;
}

/** x: Float64Array(1024) → { pred: Float64Array(64), fitError } */
export function predictFFT(x, cfg) {
  const { fs, tx, ty, outputLength } = cfg;
  const spectrum = rfftAbs(applyHann(x), N_FFT);
  const freqs = rfftfreq(N_FFT, 1 / fs);

  // 지역 극대 (180~1020Hz)
  let peaks = [];
  for (let k = 1; k < spectrum.length - 1; k++) {
    if (spectrum[k] > spectrum[k - 1] && spectrum[k] >= spectrum[k + 1]
        && freqs[k] >= 180 && freqs[k] <= 1020) {
      peaks.push(k);
    }
  }
  if (peaks.length === 0) return { pred: new Float64Array(outputLength), fitError: 1.0 };

  // 크기 내림차순 (numpy argsort(...)[::-1] 과 같게 동점은 큰 인덱스 먼저)
  peaks.sort((a, b) => spectrum[b] - spectrum[a] || b - a);

  const selected = [];
  for (const p of peaks) {
    if (spectrum[p] < spectrum[peaks[0]] * 0.12) break;

    const left = Math.log(spectrum[p - 1] + EPS);
    const center = Math.log(spectrum[p] + EPS);
    const right = Math.log(spectrum[p + 1] + EPS);
    const denom = left - 2 * center + right;
    let delta = 0;
    if (Math.abs(denom) > EPS) delta = (0.5 * (left - right)) / denom;
    delta = Math.min(0.5, Math.max(-0.5, delta));

    const f = ((p + delta) * fs) / N_FFT;
    if (selected.some((q) => Math.abs(f - q) < 8)) continue;
    selected.push(f);
    if (selected.length >= 10) break;
  }
  if (selected.length === 0) return { pred: new Float64Array(outputLength), fitError: 1.0 };

  const P = makeMatrix(selected, tx);
  const Q = makeMatrix(selected, ty);
  const coef = lstsq(P, x, null);
  const past = matVec(P, coef);
  const future = matVec(Q, coef);

  let err = 0, energy = 0;
  for (let i = 0; i < x.length; i++) {
    err += (x[i] - past[i]) ** 2;
    energy += x[i] ** 2;
  }
  const fitError = err / x.length / (energy / x.length + EPS);

  return { pred: future, fitError };
}
