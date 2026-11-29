// 평가 지표 (인수인계 문서 14절과 같은 정의)
//  E0 = mean(O²)  상쇄 전,  E1 = mean((O - pred)²)  상쇄 후
//  전체 감소 dB = 10·log10(ΣE0 / ΣE1)   ← 구간별 dB의 평균이 아님
//  증가 = E1 > E0·(1+1e-6),  0.1dB 초과 = E1 > E0·10^0.01,  1dB 초과 = E1 > E0·10^0.1

const EPS = 1e-12;

export function blockStats(observed, clean, pred, start, length) {
  let e0 = 0, e1 = 0, mse = 0;
  for (let i = start; i < start + length; i++) {
    const o = observed[i], p = pred[i];
    e0 += o * o;
    e1 += (o - p) ** 2;
    mse += (clean[i] - p) ** 2;
  }
  return { e0: e0 / length, e1: e1 / length, mse: mse / length };
}

/** blocks: blockStats 결과 배열 → 요약 */
export function summarize(blocks) {
  let s0 = 0, s1 = 0, mse = 0, worse = 0, sig = 0, severe = 0;
  for (const b of blocks) {
    s0 += b.e0;
    s1 += b.e1;
    mse += b.mse;
    if (b.e1 > b.e0 * (1 + 1e-6)) worse++;
    if (b.e1 > b.e0 * 10 ** 0.01) sig++;
    if (b.e1 > b.e0 * 10 ** 0.1) severe++;
  }
  const n = blocks.length || 1;
  return {
    reductionDb: 10 * Math.log10((s0 + EPS) / (s1 + EPS)),
    mse: mse / n,
    worsePct: (100 * worse) / n,
    above01Pct: (100 * sig) / n,
    above1Pct: (100 * severe) / n,
  };
}

/** 블록 하나의 감소 dB */
export function blockDb(b) {
  return 10 * Math.log10((b.e0 + EPS) / (b.e1 + EPS));
}
