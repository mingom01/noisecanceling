// 측정 분석 검증: 정답 지연·극성·반사·잡음을 넣은 가짜 녹음으로 analyze() 확인
// 사용법: node measure_analysis.mjs

import { analyze } from "../js/measure/analysis.js";
import { makeStimulus } from "../js/measure/stimulus.js";

// 간단한 난수 + 정규분포
let seed = 12345;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

/** x 를 delay(소수 샘플) 만큼 늦춰 gain 배로 out 에 더함 (창 sinc 보간) */
function addDelayed(out, x, offset, delay, gain) {
  const di = Math.floor(delay), frac = delay - di, H = 32;
  const taps = [];
  for (let k = -H; k <= H; k++) {
    const t = k - frac;
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    const w = 0.5 + 0.5 * Math.cos((Math.PI * k) / (H + 1));
    taps.push(sinc * w);
  }
  for (let i = 0; i < x.length; i++) {
    if (x[i] === 0) continue;
    for (let k = -H; k <= H; k++) {
      const j = offset + i + di + k;
      if (j >= 0 && j < out.length) out[j] += gain * x[i] * taps[k + H];
    }
  }
}

function fakeRecording(fs, stim, { delaysMs, gain, noise, reflections }) {
  const rec = new Float32Array(stim.signal.length);
  stim.starts.forEach((st, r) => {
    const d = (delaysMs[r] / 1000) * fs;
    addDelayed(rec, stim.sweep, st, d, gain);
    for (const [extraMs, g] of reflections) addDelayed(rec, stim.sweep, st, d + (extraMs / 1000) * fs, gain * g);
  });
  for (let i = 0; i < rec.length; i++) rec[i] += noise * gauss();
  return rec;
}

const cases = [
  { name: "아이폰 가정 48kHz, 반전, 반사 2개", fs: 48000, delaysMs: [23.4, 23.4, 23.4, 23.4, 23.4], gain: -0.2, noise: 0.01, reflections: [[1.5, 0.5], [4, 0.3]] },
  { name: "안드로이드 가정 48kHz, 흔들림", fs: 48000, delaysMs: [61.2, 63.8, 60.5, 62.9, 61.7], gain: 0.15, noise: 0.01, reflections: [[2, 0.6]] },
  { name: "44.1kHz, 작은 소리", fs: 44100, delaysMs: [37.05, 37.05, 37.05, 37.05, 37.05], gain: 0.02, noise: 0.01, reflections: [[0.8, 0.4]] },
  { name: "소리가 안 들어옴 (잡음만)", fs: 48000, delaysMs: [20, 20, 20, 20, 20], gain: 0, noise: 0.01, reflections: [] },
];

let fail = 0;
for (const c of cases) {
  const stim = makeStimulus(c.fs);
  const rec = fakeRecording(c.fs, stim, c);
  const r = analyze(rec, stim, c.fs);
  const truth = c.delaysMs.reduce((a, b) => a + b) / c.delaysMs.length;
  const err = Math.abs(r.delay.mean - truth);
  const perTrial = r.trials.map((t, i) => Math.abs(t.ms - c.delaysMs[i]));

  console.log(`\n[${c.name}]`);
  console.log(`  회차별 측정(ms): ${r.trials.map((t) => t.ms.toFixed(2)).join(", ")}`);
  console.log(`  회차별 품질: ${r.trials.map((t) => t.quality.toFixed(0)).join(", ")}`);
  console.log(`  평균 ${r.delay.mean.toFixed(3)}ms (정답 ${truth.toFixed(3)}), 표준편차 ${r.delay.std.toFixed(2)}ms, 극성 ${r.polarity}, 신뢰 ${r.reliable}`);

  let ok;
  if (c.gain === 0) {
    ok = !r.reliable;
    console.log(`  기대: 신뢰 불가 판정 → ${ok ? "통과" : "실패"}`);
  } else {
    const polOk = r.polarity === Math.sign(c.gain);
    ok = r.reliable && Math.max(...perTrial) < 0.05 && polOk;
    console.log(`  회차별 최대 오차 ${Math.max(...perTrial).toFixed(4)}ms (< 0.05ms), 극성 ${polOk ? "맞음" : "틀림"} → ${ok ? "통과" : "실패"}`);
  }
  if (!ok) fail++;
}

console.log(fail === 0 ? "\n전체 통과" : `\n실패 ${fail}개`);
process.exit(fail ? 1 : 0);
