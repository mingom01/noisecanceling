// 실시간 경로 추적 검증
//  가상 경로(지연 + 1차 고역통과 + 감쇠)로 측정 잡음을 통과시키고, 700Hz 소음과 방 잡음을 섞어
//  추적한 지연·700Hz 응답이 정답과 맞는지, 중간에 경로가 바뀌면 따라가는지 확인
// 사용법: node path_tracker_check.mjs

import { makePath } from "../js/realtime/path.js";
import { makeProbe, PathTracker } from "../js/realtime/pathTracker.js";
import { FrameRing } from "../js/realtime/resample.js";

const fs = 48000;
let seed = 7;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

function makeH(delayMs, hpHz, gain) {
  const R = Math.round((delayMs / 1000) * fs);
  const h = new Float32Array(R + 400);
  const a = Math.exp((-2 * Math.PI * hpHz) / fs);
  let y = 0, xp = 0;
  for (let k = 0; k < 400; k++) { const x = k === 0 ? 1 : 0; y = a * (y + x - xp); xp = x; h[R + k] = gain * y; }
  return { h, R, taps: [...h.keys()].filter((k) => h[k] !== 0) };
}

const probe = makeProbe(fs);
const ring = new FrameRing(1 << 16);
const tracker = new PathTracker(probe, ring);
const paths = [makeH(85.37, 300, 0.08), makeH(71.3, 450, 0.05)];
const N = probe.N;
const f0 = 700;
let fail = 0;

const out = (n) => probe.table[((n % N) + N) % N];
const chunk = 1024;
let n0 = 5 * N;
for (let seg = 0; seg < 2; seg++) {
  const P = paths[seg];
  const truth = makePath(P.h, fs).response(f0);
  const ests = [];
  for (let c = 0; c < Math.ceil((7 * N) / chunk); c++) {
    const x = new Float32Array(chunk);
    for (let i = 0; i < chunk; i++) {
      const n = n0 + i;
      let s = 0;
      for (const k of P.taps) s += P.h[k] * out(n - k);
      x[i] = s + 0.008 * Math.sin(2 * Math.PI * f0 * n / fs) + 0.0005 * gauss(); // 소음 −45dBFS, 방 잡음 −66dBFS
    }
    ring.push(n0, x);
    n0 += chunk;
    const e = tracker.poll([f0]);
    if (e) ests.push(e);
  }
  const e = ests[ests.length - 1];
  const r = e.response(f0);
  const dPh = Math.atan2(Math.sin(r.phase - truth.phase), Math.cos(r.phase - truth.phase)) * 180 / Math.PI;
  const dMag = 20 * Math.log10(r.mag / truth.mag);
  // 이 오차로 상쇄했을 때 남는 비율 → 기대 감소량
  const k = r.mag / truth.mag;
  const resid = Math.hypot(1 - Math.cos(dPh * Math.PI / 180) / k, Math.sin(dPh * Math.PI / 180) / k);
  const ok = Math.abs(e.delayMs - P.R / fs * 1000) < 0.05 && Math.abs(dPh) < 10 && Math.abs(dMag) < 1 && e.quality >= 8;
  if (!ok) fail++;
  console.log(`[경로 ${seg + 1}] 정답 지연 ${(P.R / fs * 1000).toFixed(2)}ms → 추정 ${ests.map((x) => x.delayMs.toFixed(2)).join(", ")} ms`);
  console.log(`   700Hz 응답 오차: 위상 ${dPh.toFixed(2)}°, 크기 ${dMag.toFixed(2)}dB, 품질 ${e.quality.toFixed(0)} → 이 값으로 상쇄 시 기대 ${(-20 * Math.log10(resid)).toFixed(1)}dB  ${ok ? "통과" : "실패"}`);
}
console.log(fail ? `\n실패 ${fail}개` : "\n전체 통과");
process.exit(fail ? 1 : 0);
