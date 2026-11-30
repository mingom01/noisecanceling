// 실시간 경로 추적 (온라인 스피커 → 마이크 경로 추정)
//
//  반대파에 아주 작은 측정용 잡음(probe)을 섞어 계속 내보낸다.
//  probe 는 N 프레임마다 똑같이 반복되는 "여러 사인파의 합"(200~2000Hz, 위상 무작위)이라
//  프레임 번호만 알면 어떤 값을 냈는지 정확히 안다.
//
//  마이크(내 반대파를 뺀 신호)를 N 프레임 주기에 맞춰 평균하면(동기 평균) 소음·방 잡음은 줄고
//  probe 가 경로를 거친 응답만 남는다 → 진동수별로 나누면 경로 응답 H(f).
//   · 지연 R: H 를 시간 영역으로 바꾼 임펄스 응답의 봉우리 위치
//   · 소음 진동수 f 에서의 H: 소음 성분이 섞인 f 근처(±15Hz)는 빼고, 그 바깥 ±50Hz 성분을
//     지연만큼 위상을 되돌린 뒤 평균 (스피커 특성은 진동수에 따라 완만하게 변하므로)

import { fftInPlace } from "../fft.js";

export const TRACK = {
  periodFrames: 1 << 15,  // 48kHz 에서 약 0.68초
  band: [200, 2000],
  probeRms: 0.015,        // 약 −36 dBFS (거의 안 들리는 "쉬-")
  beta: 0.35,             // 주기 평균의 새 값 비중 (약 2초 시간 상수)
  excludeHz: 15,          // 소음 진동수 주변 제외 폭
  smoothHz: 50,           // 경로 응답을 평균할 폭
  guardFrames: 200,       // 임펄스 응답 품질 계산 시 봉우리 주변 제외
  minQuality: 20,         // 이보다 낮은 추정은 쓰지 않음 (정상 40~70)
  jumpMs: 0.5,            // 지연이 이만큼 넘게 바뀌면 경로가 바뀐 것으로 보고 평균을 새로 시작
};

/** 결정적 난수 (같은 seed 면 같은 probe) */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 주기 N 의 측정용 잡음 (여러 사인파의 합) */
export function makeProbe(fs, { periodFrames: N, band, probeRms } = TRACK, seed = 20261130) {
  const rand = rng(seed);
  const k0 = Math.ceil((band[0] * N) / fs);
  const k1 = Math.floor((band[1] * N) / fs);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let k = k0; k <= k1; k++) {
    const ph = 2 * Math.PI * rand();
    re[k] = Math.cos(ph); im[k] = Math.sin(ph);
    re[N - k] = Math.cos(ph); im[N - k] = -Math.sin(ph);
  }
  fftInPlace(re, im, true);
  let ms = 0;
  for (let i = 0; i < N; i++) ms += re[i] * re[i];
  const scale = probeRms / Math.sqrt(ms / N);
  const table = Float32Array.from(re, (v) => v * scale);

  // 분석에 쓸 probe 스펙트럼 (Hann 창 적용 — 마이크 쪽과 같은 처리)
  const V = windowedSpectrum(table);
  // 창 없는 스펙트럼 (마이크에 도착할 probe 를 계산할 때 사용)
  const Pre = new Float64Array(N);
  const Pim = new Float64Array(N);
  for (let i = 0; i < N; i++) Pre[i] = table[i];
  fftInPlace(Pre, Pim);
  return { N, fs, table, k0, k1, V, P: { re: Pre, im: Pim } };
}

/** 주기 신호에 주기 Hann 창을 씌운 스펙트럼: X_w[k] = 0.5X[k] − 0.25(X[k−1] + X[k+1]) */
function windowedSpectrum(x) {
  const N = x.length;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let i = 0; i < N; i++) re[i] = x[i];
  fftInPlace(re, im);
  const wr = new Float64Array(N);
  const wi = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    const a = (k - 1 + N) % N, b = (k + 1) % N;
    wr[k] = 0.5 * re[k] - 0.25 * (re[a] + re[b]);
    wi[k] = 0.5 * im[k] - 0.25 * (im[a] + im[b]);
  }
  return { re: wr, im: wi };
}

export class PathTracker {
  /**
   * @param probe makeProbe 결과
   * @param ring  원래 소음(마이크 − 내 반대파) 이 쌓이는 FrameRing (크기 ≥ 2N)
   */
  constructor(probe, ring) {
    this.probe = probe;
    this.ring = ring;
    this.reset();
  }

  reset() {
    this.avg = new Float64Array(this.probe.N);
    this.count = 0;
    this.nextPeriod = null;
    this.last = null;
  }

  /** 완성된 주기가 있으면 평균에 더하고 경로를 다시 추정 (없으면 null) */
  poll(noiseFreqs = []) {
    const { N } = this.probe;
    const ring = this.ring;
    if (this.nextPeriod == null) this.nextPeriod = Math.floor(ring.last / N) + 1;
    if ((this.nextPeriod + 1) * N - 1 > ring.last) return null;

    let start = this.nextPeriod * N;
    if (start < ring.last - ring.size + 1) { // 너무 밀렸으면 최신 완성 주기로
      this.nextPeriod = Math.floor((ring.last + 1) / N) - 1;
      start = this.nextPeriod * N;
    }
    const cur = new Float64Array(N);
    for (let i = 0; i < N; i++) cur[i] = ring.at(start + i);
    const b = this.count === 0 ? 1 : TRACK.beta;
    for (let i = 0; i < N; i++) this.avg[i] = (1 - b) * this.avg[i] + b * cur[i];
    this.count++;
    this.nextPeriod++;
    if (this.count < 2) return null; // 첫 주기는 probe 가 막 시작돼 정상 상태가 아님

    let est = this.estimate(noiseFreqs);
    // 경로가 갑자기 바뀌었으면 옛 경로가 섞인 평균을 버리고 이번 주기로 다시 계산
    if (this.last && Math.abs(est.delayMs - this.last.delayMs) > TRACK.jumpMs) {
      this.avg.set(cur);
      est = this.estimate(noiseFreqs);
      est.jumped = true;
    }
    this.last = est;
    return est;
  }

  /** H_k = Y_k / V_k (소음 주변 제외). shift 만큼 앞당긴 평균 신호로 계산하면 지연 위상이 빠진 응답 */
  ratio(shift, valid) {
    const { N, k0, k1, V } = this.probe;
    const x = new Float64Array(N);
    for (let i = 0; i < N; i++) x[i] = this.avg[(i + shift) % N];
    const Y = windowedSpectrum(x);
    const Hre = new Float64Array(N);
    const Him = new Float64Array(N);
    for (let k = k0 + 2; k <= k1 - 2; k++) {
      if (!valid[k]) continue;
      const d = V.re[k] ** 2 + V.im[k] ** 2;
      Hre[k] = (Y.re[k] * V.re[k] + Y.im[k] * V.im[k]) / d;
      Him[k] = (Y.im[k] * V.re[k] - Y.re[k] * V.im[k]) / d;
    }
    return { Hre, Him };
  }

  estimate(noiseFreqs) {
    const { N, fs, k0, k1 } = this.probe;

    // 소음 진동수(와 2배음) 주변 성분은 제외
    const near = (f) => noiseFreqs.some((g) => Math.abs(f - g) < TRACK.excludeHz || Math.abs(f - 2 * g) < TRACK.excludeHz);
    const valid = new Uint8Array(N);
    for (let k = k0 + 2; k <= k1 - 2; k++) valid[k] = near((k * fs) / N) ? 0 : 1;

    // 1차: 그대로 계산해서 지연(임펄스 응답 봉우리) 찾기
    const { Hre, Him } = this.ratio(0, valid);

    // 임펄스 응답 → 지연(봉우리)과 품질
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    for (let k = 1; k < N / 2; k++) {
      if (!valid[k]) continue;
      re[k] = Hre[k]; im[k] = Him[k];
      re[N - k] = Hre[k]; im[N - k] = -Him[k];
    }
    fftInPlace(re, im, true);
    let p = 0;
    for (let i = 1; i < N; i++) if (Math.abs(re[i]) > Math.abs(re[p])) p = i;
    let R = p;
    {
      const a = Math.abs(re[(p - 1 + N) % N]), b = Math.abs(re[p]), c = Math.abs(re[(p + 1) % N]);
      const den = a - 2 * b + c;
      if (den !== 0) R = p + (0.5 * (a - c)) / den;
    }
    let ss = 0, cnt = 0;
    for (let i = 0; i < N; i++) {
      const dist = Math.min(Math.abs(i - p), N - Math.abs(i - p));
      if (dist <= TRACK.guardFrames) continue;
      ss += re[i] * re[i];
      cnt++;
    }
    const quality = Math.abs(re[p]) / Math.sqrt(ss / Math.max(1, cnt) + 1e-30);

    // 2차: 평균 신호를 정수 지연만큼 앞당겨 다시 계산 → 이웃 성분끼리 위상이 거의 같아져 창 처리 오차가 없음
    //      남은 소수 지연만큼 위상을 되돌린 응답 G_k (진동수에 따라 완만하게 변함)
    const Rint = Math.round(R);
    const sh = this.ratio(((Rint % N) + N) % N, valid);
    const Gre = new Float64Array(N);
    const Gim = new Float64Array(N);
    for (let k = k0; k <= k1; k++) {
      if (!valid[k]) continue;
      const ph = (2 * Math.PI * k * (R - Rint)) / N;
      const c = Math.cos(ph), s = Math.sin(ph);
      Gre[k] = sh.Hre[k] * c - sh.Him[k] * s;
      Gim[k] = sh.Hre[k] * s + sh.Him[k] * c;
    }

    const response = (f) => {
      const kc = (f * N) / fs;
      const w = (TRACK.smoothHz * N) / fs;
      let sr = 0, si = 0, n = 0;
      for (let k = Math.max(k0, Math.ceil(kc - w)); k <= Math.min(k1, Math.floor(kc + w)); k++) {
        if (!valid[k]) continue;
        sr += Gre[k]; si += Gim[k]; n++;
      }
      if (!n) return { mag: 0, phase: 0 };
      sr /= n; si /= n;
      const ph = Math.atan2(si, sr) - (2 * Math.PI * f * R) / fs;
      return { mag: Math.hypot(sr, si), phase: Math.atan2(Math.sin(ph), Math.cos(ph)) };
    };

    return { R, delayMs: (1000 * R) / fs, quality, response, periods: this.count, probeAtMic: () => this.probeAtMic(response) };
  }

  /**
   * 마이크에 도착하는 probe 한 주기 (추정 경로 × probe). probe 가 주기 N 이므로 이것도 주기 N.
   * 예측기 입력에서 빼서, 반대파가 probe 를 따라 내지 않게 한다 (그러면 경로 추정이 망가짐)
   */
  probeAtMic(response) {
    const { N, fs, k0, k1, P } = this.probe;
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    for (let k = k0; k <= k1; k++) {
      const { mag, phase } = response((k * fs) / N);
      const hr = mag * Math.cos(phase), hi = mag * Math.sin(phase);
      const yr = P.re[k] * hr - P.im[k] * hi;
      const yi = P.re[k] * hi + P.im[k] * hr;
      re[k] = yr; im[k] = yi;
      re[N - k] = yr; im[N - k] = -yi;
    }
    fftInPlace(re, im, true);
    return Float32Array.from(re);
  }
}
