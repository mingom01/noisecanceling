// 측정용 소리(자극) 만들기
//  [조용히 1초 — 주변 소음 측정] + [스윕 0.5초 + 쉼 0.4초] × 5회
//  스윕: 100Hz → 2000Hz 로 진동수가 지수적으로 올라가는 소리 (모델 대역 200~1000Hz 포함)

export const STIMULUS = {
  silenceSec: 1.0,
  sweepSec: 0.5,
  gapSec: 0.4,
  repeats: 5,
  f0: 100,
  f1: 2000,
  amplitude: 0.5,
};

/** 지수 스윕 (양 끝 10ms 페이드) */
export function makeSweep(fs, { sweepSec, f0, f1, amplitude } = STIMULUS) {
  const n = Math.round(sweepSec * fs);
  const k = Math.log(f1 / f0);
  const out = new Float32Array(n);
  const fade = Math.round(0.01 * fs);
  for (let i = 0; i < n; i++) {
    const t = i / fs;
    // 순간 진동수 f(t) = f0·e^(k·t/T) 를 적분한 위상
    const phase = (2 * Math.PI * f0 * sweepSec / k) * (Math.exp((k * t) / sweepSec) - 1);
    let g = amplitude;
    if (i < fade) g *= i / fade;
    if (i >= n - fade) g *= (n - 1 - i) / fade;
    out[i] = g * Math.sin(phase);
  }
  return out;
}

/** 전체 재생 신호와 각 스윕 시작 위치 */
export function makeStimulus(fs, p = STIMULUS) {
  const sweep = makeSweep(fs, p);
  const silence = Math.round(p.silenceSec * fs);
  const gap = Math.round(p.gapSec * fs);
  const tail = Math.round(0.4 * fs); // 마지막 스윕 뒤 녹음 여유

  const total = silence + p.repeats * (sweep.length + gap) + tail;
  const signal = new Float32Array(total);
  const starts = [];
  for (let r = 0; r < p.repeats; r++) {
    const s = silence + r * (sweep.length + gap);
    signal.set(sweep, s);
    starts.push(s);
  }
  return { signal, sweep, starts, noiseRange: [Math.round(0.2 * fs), silence - Math.round(0.05 * fs)] };
}
