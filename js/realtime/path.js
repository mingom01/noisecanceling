// 스피커 → 마이크 경로(2단계에서 측정한 임펄스 응답) 로 반대파 보정값 계산
//
//  소음 성분  n(t)  = M·cos(ωt − α)
//  경로 응답  H(f)  = |H|·e^{jβ}   (지연·스피커 특성 포함)
//  출력       u(t)  = −g·M·cos(ωt − α − β),  g = 1/|H|
//  → 마이크에 도착한 반대파 = |H|·u 를 β 만큼 늦춘 것 = −M·cos(ωt − α)  (소음과 정확히 반대)

/**
 * @param h  임펄스 응답 (기기 샘플레이트)
 * @param fs 기기 샘플레이트
 */
export function makePath(h, fs) {
  return {
    /** 진동수 f 에서의 크기와 위상 */
    response(f) {
      let re = 0, im = 0;
      const w = (-2 * Math.PI * f) / fs;
      for (let k = 0; k < h.length; k++) {
        if (h[k] === 0) continue;
        re += h[k] * Math.cos(w * k);
        im += h[k] * Math.sin(w * k);
      }
      return { mag: Math.hypot(re, im), phase: Math.atan2(im, re) };
    },
  };
}

/**
 * 사인파 모델 → 워클릿이 바로 쓸 성분 목록
 * @param model fitSineModel 결과 { freqs, coef:[a0,b0,…] }  (x ≈ Σ a sin + b cos)
 * @param maxGainDb 스피커가 약한 진동수에서 출력을 키우는 최대 배율 (찌그러짐 방지)
 */
export function makeComponents(model, path, maxGainDb = 30) {
  const gMax = 10 ** (maxGainDb / 20);
  return model.freqs.map((f, i) => {
    const a = model.coef[2 * i];
    const b = model.coef[2 * i + 1];
    const { mag, phase } = path.response(f);
    const g = Math.min(1 / Math.max(mag, 1e-9), gMax);
    return {
      f,
      w: 2 * Math.PI * f,
      M: Math.hypot(a, b),
      alpha: Math.atan2(a, b),
      g,
      beta: phase,
      k: g * mag, // 실제로 마이크에 도착하는 비율 (g 가 제한되면 1 보다 작음)
      limited: g >= gMax,
    };
  });
}
