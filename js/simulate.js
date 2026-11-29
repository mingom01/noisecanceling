// 2초 소음 전체에 대해 8ms(64샘플)마다 연속으로 상쇄파 만들기
//  출력 블록 [b, b+64) 를 예측할 때 입력은 observed[b-160-1024, b-160)
//  → 블록이 끝나는 시점보다 항상 과거만 사용 (미래 정답은 평가에만 사용)

import { EXPERTS } from "./config.js";
import { blockStats, summarize } from "./metrics.js";

export const METHODS = [...EXPERTS, "Hybrid V3", "Hybrid V3.1"];

/**
 * @param engine   HybridEngine
 * @param clean    Float32Array (평가용 정답)
 * @param observed Float32Array (실제로 관측되는 소음)
 * @param onProgress (done, total) => void
 */
export async function simulate(engine, clean, observed, onProgress = () => {}) {
  const { inputLength: L, delayLength: D, outputLength: M } = engine.cfg;
  const N = observed.length;

  const starts = [];
  for (let b = L + D; b + M <= N; b += M) starts.push(b);

  // 방법별 예측 파형 (전체 길이, 예측 없는 구간은 0)
  const preds = METHODS.map(() => new Float64Array(N));
  const blocks = [];
  const t0 = performance.now();
  const BATCH = 16;

  for (let i = 0; i < starts.length; i += BATCH) {
    const group = starts.slice(i, i + BATCH);
    const windows = group.map((b) => observed.slice(b - D - L, b - D));
    const results = await engine.process(windows);

    results.forEach((r, j) => {
      const b = group[j];
      const outs = [r.fft, r.tcn, r.fm, new Float64Array(M), r.hybrid, r.final];
      outs.forEach((o, m) => preds[m].set(o, b));
      blocks.push({
        start: b,
        weights: Array.from(r.weights),
        blocked: r.blocked,
        stats: METHODS.map((_, m) => blockStats(observed, clean, preds[m], b, M)),
      });
    });

    onProgress(Math.min(i + BATCH, starts.length), starts.length);
    await new Promise((res) => setTimeout(res, 0)); // 화면 갱신 양보
  }

  const elapsed = performance.now() - t0;
  const summary = METHODS.map((name, m) => ({
    name, ...summarize(blocks.map((bl) => bl.stats[m])),
  }));
  const blockedPct = (100 * blocks.filter((b) => b.blocked).length) / blocks.length;

  return {
    preds, blocks, summary, blockedPct,
    firstSample: L + D,
    msPerBlock: elapsed / blocks.length,
  };
}
