// 상쇄 효과 측정 실험
//  같은 위치에서 상쇄 OFF 구간과 ON 구간을 번갈아 두고, 마이크 소리 크기를 비교한다.
//  (소음원이 일정하다는 가정 — 구간을 짧게 번갈아 두어 소음 변화 영향을 줄임)
//  소리 크기는 실험 시작 때의 소음 진동수 대역으로 고정해서 잼 (방 소음 영향 최소화)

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

const dbOf = (ms) => 10 * Math.log10(ms);

/**
 * @param conditions [{ label, dtMs, gainDb }]  각 조건마다 OFF → ON 한 쌍 측정
 * @param onStep (현재 단계 설명, 진행률)
 */
export async function runExperiment(ctrl, conditions, { segSec = 2.5, settleSec = 0.6 } = {}, onStep = () => {}, shouldStop = () => false) {
  const rows = [];
  const bandFreqs = ctrl.lockBand();
  try {
    for (let i = 0; i < conditions.length; i++) {
      if (shouldStop()) break;
      rows.push(await runCondition(ctrl, conditions[i], segSec, settleSec, (t) => onStep(t, (i + 0.5) / conditions.length), bandFreqs));
    }
  } finally {
    ctrl.setEnabled(false);
    ctrl.setTrim(0, 0);
    ctrl.unlockBand();
  }
  onStep("완료", 1);
  return rows;
}

async function runCondition(ctrl, c, segSec, settleSec, onStep, bandFreqs) {
  {
    if (c.mode) ctrl.setMode(c.mode);
    ctrl.setTrim(c.dtMs ?? 0, c.gainDb ?? 0);

    onStep(`${c.label}: 상쇄 OFF 측정`);
    ctrl.setEnabled(false);
    const off = await collect(ctrl, segSec, settleSec, false);

    onStep(`${c.label}: 상쇄 ON 측정`);
    ctrl.setEnabled(true);
    const on = await collect(ctrl, segSec, settleSec, true);
    ctrl.setEnabled(false);
    const stopped = on.n === 0 || off.n === 0; // 안전 정지 등으로 ON 구간을 재지 못함

    const freqs = ctrl.state.freqs;
    const st = ctrl.statusSummary();
    return {
      ...c,
      mode: ctrl.mode,
      stopped,
      bandFreqs,
      onTimePct: st.onTimePct,
      tracking: st.tracking,
      trackDelayMs: st.track?.applied ? st.track.delayMs : null,
      hybridBlockedPct: st.hybrid?.blockedPct ?? null,
      offDb: dbOf(off.ms),
      onDb: stopped ? NaN : dbOf(on.ms),
      reductionDb: stopped ? NaN : dbOf(off.ms / on.ms),
      clips: on.clips,
      mainFreq: bandFreqs[0] ?? freqs[0] ?? null,
    };
  }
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

/** 출력 세기 실험: 반대파 크기를 바꿔 가며 (보정이 정확하면 0dB 에서 가장 잘 상쇄) */
export const GAIN = [-9, -6, -3, 0, 3].map((g) => ({ label: `${g > 0 ? "+" : ""}${g}dB`, dtMs: 0, gainDb: g }));

/** 이론값: 위상은 맞고 반대파 크기만 k 배일 때 감소량 = −20·log10|1 − k| */
export function theoryGainDb(gainDb) {
  const r = Math.abs(1 - 10 ** (gainDb / 20));
  return r < 1e-3 ? Infinity : -20 * Math.log10(r);
}

/** 이론값: 진폭이 같고 시간 오차 dt 만 있을 때 감소량 = −20·log10(2|sin(πf·dt)|) */
export function theoryDb(f, dtMs) {
  const r = residualRatio(f, dtMs);
  return r < 1e-3 ? Infinity : -20 * Math.log10(r);
}
