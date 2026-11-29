// 측정 결과 → 현재 모델(20ms 예측)로 실시간 상쇄가 가능한지 판정
//
//  실시간 루프에서 반대파가 늦게 나오는 시간
//    = 왕복 지연(출력 지연 + 스피커→마이크 + 입력 지연) + AI 계산 시간
//  이 값이 모델의 예측 간격(20ms) 이하면 → 남는 시간만큼 출력을 일부러 늦춰서 맞출 수 있음
//  20ms 를 넘으면 → 이미 지나간 시점을 예측하는 셈이라 delay_length 를 늘려 재학습 필요

export const MODEL_DELAY_MS = 20;
export const BLOCK_MS = 8;

/** 진동수 f 에서 시간 오차 dt(ms) 가 있을 때 잔류 진폭 비율 2|sin(π f dt)| */
export function residualRatio(fHz, dtMs) {
  return 2 * Math.abs(Math.sin(Math.PI * fHz * (dtMs / 1000)));
}

/**
 * @param delay   { mean, std } 왕복 지연(ms)
 * @param compute 블록당 AI 계산 시간(ms) — 측정 안 했으면 null (1블록 8ms 가정)
 */
export function judge(delay, compute) {
  const computeMs = compute ?? BLOCK_MS;
  const jitterMs = 2 * delay.std;
  const neededMs = delay.mean + jitterMs + computeMs;
  const marginMs = MODEL_DELAY_MS - neededMs;

  // 재학습이 필요할 때 권장 delay (1ms 단위 올림, 8kHz 샘플 수)
  const retrainMs = Math.ceil(neededMs);
  const retrainSamples = retrainMs * 8;

  let level, title, detail;
  if (marginMs >= 0) {
    level = "good";
    title = "현재 모델(20ms) 그대로 실시간 상쇄 시도 가능";
    detail = `필요한 시간 ${neededMs.toFixed(1)}ms가 20ms 안에 들어옵니다. 남는 ${marginMs.toFixed(1)}ms는 출력을 일부러 늦춰서 맞추면 됩니다.`;
  } else if (neededMs <= 40) {
    level = "warn";
    title = "현재 모델로는 시점이 맞지 않음 — delay 재학습 권장";
    detail = `필요한 시간 ${neededMs.toFixed(1)}ms가 20ms보다 ${(-marginMs).toFixed(1)}ms 깁니다. `
      + `delay_length를 ${retrainMs}ms(${retrainSamples}샘플)로 바꿔 TCN·Gating을 다시 학습하면 맞출 수 있습니다.`;
  } else {
    level = "bad";
    title = "지연이 매우 김 — 이 기기·브라우저로는 어려움";
    detail = `필요한 시간 ${neededMs.toFixed(1)}ms. 이렇게 멀리 예측하면 FM·AM 소음은 정확도가 크게 떨어집니다. `
      + `다른 기기로 측정해 보거나, 재학습(delay ${retrainMs}ms)은 단일 정현파 위주로 기대하세요.`;
  }

  // 시간 오차가 있을 때 500Hz 소음이 얼마나 남는지 (진폭 같다고 가정)
  const err500 = residualRatio(500, jitterMs / 2);

  return { level, title, detail, neededMs, marginMs, computeMs, computeMeasured: compute != null,
    jitterMs, retrainMs, retrainSamples, err500 };
}
