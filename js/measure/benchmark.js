// 이 기기에서 Hybrid V3.1 한 블록(8ms) 계산에 걸리는 시간 측정
//  실시간처럼 한 번에 1개씩 처리 (배치 없이)

import { HybridEngine } from "../hybrid.js";
import { generate } from "../signalGen.js";

export async function benchmark(onProgress = () => {}) {
  ort.env.wasm.numThreads = 1;
  const params = await (await fetch("model/params.json")).json();
  const engine = await HybridEngine.create(ort, params, "model/tcn.onnx", "model/gating.onnx");
  const { inputLength: L } = engine.cfg;

  // 6가지 소음에서 골고루 window 준비
  const windows = [];
  for (let k = 0; k < 6; k++) {
    const { observed } = generate(k, 77 + k);
    for (let j = 0; j < 8; j++) windows.push(observed.slice(1000 + j * 1500, 1000 + j * 1500 + L));
  }

  await engine.process([windows[0]]); // 첫 실행 준비(워밍업)은 제외

  const times = [];
  for (let i = 0; i < windows.length; i++) {
    const t0 = performance.now();
    await engine.process([windows[i]]);
    times.push(performance.now() - t0);
    onProgress((i + 1) / windows.length);
    if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
  }

  times.sort((a, b) => a - b);
  const pick = (q) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
  return { median: pick(0.5), p90: pick(0.9), max: times[times.length - 1], count: times.length };
}
