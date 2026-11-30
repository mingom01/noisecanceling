// 상쇄 효과 측정 실험
//  같은 위치에서 상쇄 OFF 구간과 ON 구간을 번갈아 두고, 마이크 소리 크기를 비교한다.
//  (소음원이 일정하다는 가정 — 구간을 짧게 번갈아 두어 소음 변화 영향을 줄임)

import { residualRatio } from "../measure/verdict.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 지정 시간 동안 마이크 평균 제곱값 수집 (앞부분 settle 초는 버림) */
async function collect(ctrl, sec, settleSec, wantOn) {
  await sleep(settleSec * 1000);
  let sum = 0, n = 0, clips = 0;
  const off = ctrl.subscribe((lv) => {
    if (lv.on === wantOn) { sum += lv.micMs; n++; clips += lv.clips; }
  });
  await sleep(sec * 1000);
  off();
  return { ms: n ? sum / n : NaN, n, clips };
}

/**
 * @param conditions [{ label, dtMs, gainDb }]  각 조건마다 OFF → ON 한 쌍 측정
 * @param onStep (현재 단계 설명, 진행률)
 */
export async function runExperiment(ctrl, conditions, { segSec = 2.5, settleSec = 0.6 } = {}, onStep = () => {}) {
  const rows = [];
  for (let i = 0; i < conditions.length; i++) {
    const c = conditions[i];
    if (c.mode) ctrl.setMode(c.mode);
    ctrl.setTrim(c.dtMs ?? 0, c.gainDb ?? 0);

    onStep(`${c.label}: 상쇄 OFF 측정`, i / conditions.length);
    ctrl.setEnabled(false);
    const off = await collect(ctrl, segSec, settleSec, false);

    onStep(`${c.label}: 상쇄 ON 측정`, (i + 0.5) / conditions.length);
    ctrl.setEnabled(true);
    const on = await collect(ctrl, segSec, settleSec, true);
    ctrl.setEnabled(false);

    const freqs = ctrl.state.freqs;
    const st = ctrl.statusSummary();
    rows.push({
      ...c,
      mode: ctrl.mode,
      onTimePct: st.onTimePct,
      hybridBlockedPct: st.hybrid?.blockedPct ?? null,
      offDb: 10 * Math.log10(off.ms),
      onDb: 10 * Math.log10(on.ms),
      reductionDb: 10 * Math.log10(off.ms / on.ms),
      clips: on.clips,
      mainFreq: freqs[0] ?? null,
    });
  }
  ctrl.setTrim(0, 0);
  onStep("완료", 1);
  return rows;
}

/** 기본 실험: 시간 오차 없이 OFF/ON 3번 반복 */
export const BASIC = [1, 2, 3].map((k) => ({ label: `${k}회`, dtMs: 0, gainDb: 0 }));

/** A vs B 비교: OFF → A, OFF → B 를 번갈아 3번 (같은 소음, 같은 위치) */
export const COMPARE = [1, 2, 3].flatMap((k) => [
  { label: `A(FFT) ${k}회`, mode: "A", dtMs: 0, gainDb: 0 },
  { label: `B(AI) ${k}회`, mode: "B", dtMs: 0, gainDb: 0 },
]);

/** 위상(시간) 오차 실험: 일부러 반대파를 늦춰서 상쇄가 어떻게 무너지는지 */
export const PHASE = [0, 0.1, 0.25, 0.5, 1.0].map((dt) => ({ label: `+${dt}ms`, dtMs: dt, gainDb: 0 }));

/** 이론값: 진폭이 같고 시간 오차 dt 만 있을 때 감소량 = −20·log10(2|sin(πf·dt)|) */
export function theoryDb(f, dtMs) {
  const r = residualRatio(f, dtMs);
  return r < 1e-3 ? Infinity : -20 * Math.log10(r);
}
