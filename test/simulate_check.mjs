// 6가지 소음 × 여러 시드로 연속 시뮬레이션 → 유형별 Hybrid V3.1 성능 확인
// 사용법: node simulate_check.mjs <onnxruntime-node 가 설치된 폴더> [시드 개수]

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { WAVE_TYPES } from "../js/config.js";
import { HybridEngine } from "../js/hybrid.js";
import { summarize } from "../js/metrics.js";
import { generate } from "../js/signalGen.js";
import { METHODS, simulate } from "../js/simulate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(process.argv[2] ?? here, "noop.js"));
const ort = require("onnxruntime-node");
const SEEDS = Number(process.argv[3] ?? 5);

const params = JSON.parse(readFileSync(path.join(here, "../model/params.json"), "utf8"));
const engine = await HybridEngine.create(
  ort, params, path.join(here, "../model/tcn.onnx"), path.join(here, "../model/gating.onnx"),
);

console.log("유형".padEnd(13) + METHODS.map((m) => m.padStart(12)).join("") + "   차단%   ms/블록");
for (let k = 0; k < 6; k++) {
  const all = METHODS.map(() => []);
  let blocked = 0, count = 0, ms = 0;
  for (let s = 0; s < SEEDS; s++) {
    const { clean, observed } = generate(k, 1000 * k + s);
    const r = await simulate(engine, clean, observed);
    r.blocks.forEach((b) => b.stats.forEach((st, m) => all[m].push(st)));
    blocked += r.blocks.filter((b) => b.blocked).length;
    count += r.blocks.length;
    ms += r.msPerBlock;
  }
  const row = all.map((st) => summarize(st).reductionDb.toFixed(2).padStart(12)).join("");
  console.log(WAVE_TYPES[k].padEnd(13) + row
    + (100 * blocked / count).toFixed(1).padStart(8) + (ms / SEEDS).toFixed(2).padStart(10));
}
