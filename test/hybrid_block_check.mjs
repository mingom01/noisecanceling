// B 모드(AI Hybrid 블록) 수식 검증 — 계산 시간과 상관없이 모든 블록을 제시간에 냈다고 가정
//  48kHz 소음 → B 블록 예측(실제 hybridMode.step) → 가상 경로(지연 R, 이득, 고역통과) → 마이크에서 합산
// 사용법: node hybrid_block_check.mjs <onnxruntime-node 설치 폴더>

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { HybridEngine } from "../js/hybrid.js";
import { HybridBlockMode } from "../js/realtime/hybridMode.js";
import { makePath } from "../js/realtime/path.js";
import { FrameRing, lowpassTaps } from "../js/realtime/resample.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(process.argv[2] ?? here, "noop.js"));
const ort = require("onnxruntime-node");
const base = path.join(here, "../model/d720");
const params = JSON.parse(readFileSync(path.join(base, "params.json"), "utf8"));
const engine = await HybridEngine.create(ort, params, path.join(base, "tcn.onnx"), path.join(base, "gating.onnx"));

const fs = 48000;
const R = Math.round(0.0857 * fs);
// 가상 스피커 경로: R 지연 + 0.08 배 + 1차 고역통과(약 300Hz) — 위상이 진동수마다 조금씩 달라짐
const hLen = R + 400;
const h = new Float32Array(hLen);
{
  const a = Math.exp((-2 * Math.PI * 300) / fs);
  let y = 0, xPrev = 0;
  for (let k = 0; k < 400; k++) {
    const x = k === 0 ? 1 : 0;
    y = a * (y + x - xPrev);
    xPrev = x;
    h[R + k] = 0.08 * y;
  }
}
const pathModel = makePath(h, fs);

const SOUNDS = {
  "Sine 600Hz": (n) => 0.02 * Math.sin(2 * Math.PI * 600 * n / fs + 0.3),
  "AM 600Hz (2Hz)": (n) => 0.02 * (0.67 + 0.33 * Math.sin(2 * Math.PI * 2 * n / fs)) * Math.sin(2 * Math.PI * 600 * n / fs),
  "FM 600±100Hz (1Hz)": (() => {
    const N = fs * 4, ph = new Float64Array(N);
    for (let n = 1; n < N; n++) ph[n] = ph[n - 1] + 2 * Math.PI * (600 + 100 * Math.sin(2 * Math.PI * n / fs)) / fs;
    return (n) => 0.02 * Math.sin(ph[n]);
  })(),
};

for (const [name, noise] of Object.entries(SOUNDS)) {
  const mode = new HybridBlockMode(engine);
  mode.setInputGainFrom(0.02 ** 2 / 2);
  const ring = new FrameRing(1 << 15);
  const lp = lowpassTaps(fs, 3400, 47);
  const total = fs * 3;
  const out = new Float32Array(total + fs);
  const chunk = 128;

  for (let start = 0; start < total; start += chunk) {
    ring.push(start, Float32Array.from({ length: chunk }, (_, i) => noise(start + i)));
    if (start < 12000) continue;
    const blk = await mode.step({ ring, fs, lp, path: pathModel, R, dtMs: 0 });
    if (blk) for (let i = 0; i < blk.u.length; i++) out[blk.start + i] += blk.u[i];
  }

  // 마이크: 소음 + (출력 * 경로)
  let e0 = 0, e1 = 0;
  for (let m = fs * 1; m < fs * 2.9; m++) {
    let c = 0;
    for (let k = R; k < hLen; k++) c += h[k] * out[m - k];
    e0 += noise(m) ** 2;
    e1 += (noise(m) + c) ** 2;
  }
  const s = mode.summary();
  console.log(`${name.padEnd(20)} 감소량 ${(10 * Math.log10(e0 / e1)).toFixed(1).padStart(6)} dB · AI 차단 ${s.blockedPct.toFixed(0)}% · `
    + `가중치 FFT/TCN/FM/Zero ${s.weights.map((w) => (100 * w).toFixed(0)).join("/")} · 건너뜀 ${s.skipped}`);
}
