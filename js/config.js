// 공통 상수와 params.json → 설정 객체 변환

export const EPS = 1e-12;

export const EXPERTS = ["FFT", "TCN V2", "Improved FM", "Zero Output"];

export const WAVE_TYPES = ["Sine", "Complex", "AM", "FM", "Sine + Noise", "Mixed"];

/** params.json 내용을 엔진이 쓰는 설정 객체로 변환 */
export function makeConfig(params) {
  const c = params.config;
  const fs = c.sample_rate;
  const L = c.input_length;
  const D = c.delay_length;
  const M = c.output_length;

  // Python: tx = (arange(L) - L) / fs,  ty = (D + arange(M)) / fs
  const tx = new Float64Array(L);
  for (let i = 0; i < L; i++) tx[i] = (i - L) / fs;
  const ty = new Float64Array(M);
  for (let i = 0; i < M; i++) ty[i] = (D + i) / fs;

  return {
    fs, inputLength: L, delayLength: D, outputLength: M,
    tx, ty,
    featureMean: Float32Array.from(params.feature_mean),
    featureStd: Float32Array.from(params.feature_std),
    threshold: params.threshold,
  };
}
