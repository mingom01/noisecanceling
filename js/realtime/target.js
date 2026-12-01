// 상쇄 위치 옮기기: 거리로 "측정기 위치"에서 상쇄되도록 반대파의 시간·크기를 계산
//
//  지금은 반대파가 폰 마이크(M)에서 소음과 정반대가 되도록 맞춰져 있다.
//  다른 위치 P 에서 상쇄하려면, P 에 도착하는 순간 정반대가 되도록 옮겨야 한다.
//   · 소음은 P 에 τn = (소음원→P − 소음원→M)/c 만큼 늦게 도착
//   · 반대파는 P 에 τs = (폰 스피커→P − 폰 스피커→M)/c 만큼 늦게 도착
//   → 반대파를 (τn − τs) 만큼 늦추면 P 에서 정반대가 된다
//  크기: 소리는 거리에 반비례해 작아진다고 보고(점음원), P 에서 두 소리의 크기가 같아지도록 배율 계산

export const SOUND_SPEED = 343;     // m/s (20°C 공기)
export const TARGET_GAIN_LIMIT = 20; // dB, 거리로 계산한 크기 보정 한도 (스피커 보호, 출력 찌그러짐은 안전 정지가 따로 감시)

/**
 * @param d 거리 (cm) { srcPhone: 소음원→폰 마이크, srcMeter: 소음원→측정기, phoneMeter: 폰→측정기, spkMic: 폰 스피커→폰 마이크 }
 * @returns { ok, dtMs, gainDb, rawGainDb, noiseLagMs, antiLagMs, limited, error }
 */
export function computeTarget(d) {
  const keys = ["srcPhone", "srcMeter", "phoneMeter", "spkMic"];
  for (const k of keys) {
    if (!Number.isFinite(d[k]) || d[k] <= 0) return { ok: false, error: "거리를 모두 0보다 큰 숫자(cm)로 입력하세요." };
  }
  const m = (cm) => cm / 100;
  const noiseLag = (m(d.srcMeter) - m(d.srcPhone)) / SOUND_SPEED;   // 소음: 측정기에 더 늦게 도착하는 시간
  const antiLag = (m(d.phoneMeter) - m(d.spkMic)) / SOUND_SPEED;    // 반대파: 측정기에 더 늦게 도착하는 시간
  const dtMs = (noiseLag - antiLag) * 1000;

  // 크기: P 에서 소음 = (M 에서 소음)·srcPhone/srcMeter, 반대파 = (M 에서 반대파)·spkMic/phoneMeter
  const ratio = (d.srcPhone / d.srcMeter) / (d.spkMic / d.phoneMeter);
  const rawGainDb = 20 * Math.log10(ratio);
  const gainDb = Math.max(-TARGET_GAIN_LIMIT, Math.min(TARGET_GAIN_LIMIT, rawGainDb));
  return {
    ok: true, dtMs, gainDb, rawGainDb, limited: gainDb !== rawGainDb,
    noiseLagMs: noiseLag * 1000, antiLagMs: antiLag * 1000,
  };
}

/** 거리 1cm 오차가 진동수 f 에서 만드는 위상 오차 (도) */
export const degPerCm = (f) => (360 * f * 0.01) / SOUND_SPEED;
