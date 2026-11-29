// 녹음 분석
//  1) 상호상관으로 "스피커에서 낸 순간 → 마이크에 들어온 순간" 왕복 지연 찾기
//  2) 디컨볼루션으로 스피커→마이크 경로(피드백 경로)의 주파수 응답·임펄스 응답 구하기

import { fftInPlace } from "../fft.js";

const nextPow2 = (n) => 2 ** Math.ceil(Math.log2(n));

function fftOf(x, n) {
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(x.subarray ? x.subarray(0, Math.min(x.length, n)) : x.slice(0, n));
  fftInPlace(re, im);
  return { re, im };
}

/**
 * 한 회차의 지연 찾기
 * @param record  녹음 전체
 * @param sweep   재생한 스윕
 * @param start   스윕을 재생하기 시작한 프레임
 * @param maxLag  찾을 최대 지연(샘플)
 * @returns { lag(샘플, 소수점 보간), sign(+1/-1 극성), quality(봉우리 / 배경 비율) }
 */
export function findDelay(record, sweep, start, maxLag) {
  const segLen = Math.min(sweep.length + maxLag, record.length - start);
  const n = nextPow2(segLen + sweep.length);
  const Y = fftOf(record.subarray(start, start + segLen), n);
  const S = fftOf(sweep, n);

  // C = Y · conj(S)  →  상호상관 c[l] = Σ s[k]·y[k+l]
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    re[k] = Y.re[k] * S.re[k] + Y.im[k] * S.im[k];
    im[k] = Y.im[k] * S.re[k] - Y.re[k] * S.im[k];
  }
  fftInPlace(re, im, true);

  const L = Math.min(maxLag, segLen - 1);
  let best = 0;
  for (let l = 1; l <= L; l++) if (Math.abs(re[l]) > Math.abs(re[best])) best = l;

  // 봉우리 주변 포물선 보간 (샘플 사이 위치까지)
  let lag = best;
  if (best > 0 && best < L) {
    const a = Math.abs(re[best - 1]), b = Math.abs(re[best]), c = Math.abs(re[best + 1]);
    const d = a - 2 * b + c;
    if (d !== 0) lag = best + (0.5 * (a - c)) / d;
  }

  // 품질: 봉우리 크기 / 봉우리에서 떨어진 곳의 RMS
  const guard = Math.round(sweep.length * 0.004) + 8;
  let ss = 0, cnt = 0;
  for (let l = 0; l <= L; l++) {
    if (Math.abs(l - best) <= guard) continue;
    ss += re[l] * re[l];
    cnt++;
  }
  const quality = Math.abs(re[best]) / (Math.sqrt(ss / Math.max(cnt, 1)) + 1e-20);

  return { lag, sign: Math.sign(re[best]) || 1, quality };
}

/**
 * 피드백 경로 전달함수 (여러 회차 평균)
 *  H(f) = Y(f)·conj(S(f)) / (|S(f)|² + ε)
 * @returns { freqs, magDb, h (임펄스 응답, 지연 포함), fftSize }
 */
export function estimatePath(record, sweep, starts, fs, irLen, band = [100, 2000]) {
  const n = nextPow2(sweep.length + irLen);
  const S = fftOf(sweep, n);
  let smax = 0;
  for (let k = 0; k < n; k++) smax = Math.max(smax, S.re[k] ** 2 + S.im[k] ** 2);
  const eps = 1e-4 * smax;

  const Hre = new Float64Array(n);
  const Him = new Float64Array(n);
  for (const st of starts) {
    const Y = fftOf(record.subarray(st, Math.min(record.length, st + sweep.length + irLen)), n);
    for (let k = 0; k < n; k++) {
      const p = S.re[k] ** 2 + S.im[k] ** 2 + eps;
      Hre[k] += (Y.re[k] * S.re[k] + Y.im[k] * S.im[k]) / p / starts.length;
      Him[k] += (Y.im[k] * S.re[k] - Y.re[k] * S.im[k]) / p / starts.length;
    }
  }

  const freqs = [];
  const magDb = [];
  for (let f = band[0]; f <= band[1]; f += 10) {
    const k = Math.round((f * n) / fs);
    freqs.push(f);
    magDb.push(20 * Math.log10(Math.hypot(Hre[k], Him[k]) + 1e-12));
  }

  const re = Float64Array.from(Hre);
  const im = Float64Array.from(Him);
  fftInPlace(re, im, true);
  const h = Float32Array.from(re.subarray(0, irLen));

  return { freqs, magDb, h, fftSize: n };
}

export function rmsDb(x, a = 0, b = x.length) {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return 10 * Math.log10(s / Math.max(1, b - a) + 1e-20);
}

export function stats(values) {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const std = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  return { mean, std, min: Math.min(...values), max: Math.max(...values) };
}

/** 측정 전체 분석 */
export function analyze(record, stim, fs) {
  const maxLag = Math.round(0.3 * fs); // 300ms 까지 탐색
  const trials = stim.starts.map((st) => {
    const r = findDelay(record, stim.sweep, st, maxLag);
    return { ...r, ms: (1000 * r.lag) / fs, levelDb: rmsDb(record, st, st + stim.sweep.length + maxLag) };
  });

  const good = trials.filter((t) => t.quality >= 8);
  const used = good.length >= 3 ? good : trials;
  const delay = stats(used.map((t) => t.ms));
  const noiseDb = rmsDb(record, ...stim.noiseRange);

  const irLen = Math.round(Math.min(0.3, delay.max / 1000 + 0.05) * fs);
  const path = estimatePath(record, stim.sweep, stim.starts, fs, irLen);

  const signs = used.map((t) => t.sign);
  const polarity = signs.every((s) => s === signs[0]) ? signs[0] : 0;

  return {
    trials, delay, noiseDb, path, polarity,
    reliable: good.length >= 3,
    signalDb: Math.max(...trials.map((t) => t.levelDb)),
  };
}
