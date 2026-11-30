// Python 레퍼런스(fixtures.json) 와 JS 구현 결과 비교
// 사용법: node compare_fixtures.mjs <onnxruntime-node 가 설치된 폴더> [모델 폴더=model] [fixture=fixtures.json]
//   90ms 모델: node compare_fixtures.mjs <폴더> model/d720 fixtures_d720.json

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { HybridEngine } from "../js/hybrid.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(process.argv[2] ?? here, "noop.js"));
const ort = require("onnxruntime-node");

const modelDir = path.join(here, "..", process.argv[3] ?? "model");
const params = JSON.parse(readFileSync(path.join(modelDir, "params.json"), "utf8"));
const fixtures = JSON.parse(readFileSync(path.join(here, process.argv[4] ?? "fixtures.json"), "utf8"));

const engine = await HybridEngine.create(
  ort, params,
  path.join(modelDir, "tcn.onnx"),
  path.join(modelDir, "gating.onnx"),
);

// 상대 오차: max|a-b| / (max|b| + 1e-6)
function relErr(a, b) {
  let d = 0, m = 0;
  for (let i = 0; i < b.length; i++) {
    d = Math.max(d, Math.abs(a[i] - b[i]));
    m = Math.max(m, Math.abs(b[i]));
  }
  return d / (m + 1e-6);
}

const results = await engine.process(fixtures.map((f) => Float32Array.from(f.x)));

const keys = ["fft", "tcn", "fm", "features", "weights", "final"];
const worst = Object.fromEntries(keys.map((k) => [k, 0]));
let blockedMismatch = 0;
let fail = 0;

console.log("type          " + keys.map((k) => k.padStart(9)).join(" ") + "  blocked");
results.forEach((r, i) => {
  const f = fixtures[i];
  const row = keys.map((k) => {
    const e = relErr(r[k], f[k]);
    worst[k] = Math.max(worst[k], e);
    return e.toExponential(1).padStart(9);
  });
  const same = r.blocked === f.blocked;
  if (!same) blockedMismatch++;
  console.log(f.type.padEnd(13) + " " + row.join(" ") + "  " + (same ? "OK" : "MISMATCH"));
});

// fm: Gauss-Newton 반복이 부동소수점 차이를 조금 키우므로 1e-5 (진폭 대비 0.001%)
const TOL = { fft: 1e-6, tcn: 1e-4, fm: 1e-5, features: 1e-4, weights: 1e-4, final: 1e-4 };
console.log("\n항목별 최대 상대 오차 (허용 기준)");
for (const k of keys) {
  const ok = worst[k] <= TOL[k];
  if (!ok) fail++;
  console.log(`  ${k.padEnd(9)} ${worst[k].toExponential(2)}  (≤ ${TOL[k]})  ${ok ? "통과" : "실패"}`);
}
console.log(`  차단 여부 불일치: ${blockedMismatch}개`);
if (blockedMismatch) fail++;

console.log(fail === 0 ? "\n전체 통과" : `\n실패 항목 ${fail}개`);
process.exit(fail === 0 ? 0 : 1);
