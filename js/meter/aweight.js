// A가중 필터 (사람 귀 감도 보정, IEC 61672) — 아날로그 식을 쌍선형 변환해 2차 필터 3개로 만든다
//  H(s) = k·s⁴ / ((s+ω1)²(s+ω2)(s+ω3)(s+ω4)²)

const F1 = 20.598997, F2 = 107.65265, F3 = 737.86223, F4 = 12194.217;

/** 아날로그 2차식 (b2 s² + b1 s + b0)/(a2 s² + a1 s + a0) → 디지털 biquad 계수 */
function bilinear(b, a, fs) {
  const K = 2 * fs, K2 = K * K;
  const B0 = b[0] * K2 + b[1] * K + b[2], B1 = 2 * b[2] - 2 * b[0] * K2, B2 = b[0] * K2 - b[1] * K + b[2];
  const A0 = a[0] * K2 + a[1] * K + a[2], A1 = 2 * a[2] - 2 * a[0] * K2, A2 = a[0] * K2 - a[1] * K + a[2];
  return { b0: B0 / A0, b1: B1 / A0, b2: B2 / A0, a1: A1 / A0, a2: A2 / A0 };
}

/** 각 구간의 진폭 응답 |H(e^{jω})| */
function magAt(s, f, fs) {
  const w = (2 * Math.PI * f) / fs;
  const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = s.b0 + s.b1 * c1 + s.b2 * c2, ni = -(s.b1 * s1 + s.b2 * s2);
  const dr = 1 + s.a1 * c1 + s.a2 * c2, di = -(s.a1 * s1 + s.a2 * s2);
  return Math.hypot(nr, ni) / Math.hypot(dr, di);
}

/** 샘플링 주파수 fs 에 맞는 A가중 biquad 3개 (1kHz 에서 0dB 로 맞춤) */
export function aWeightingSections(fs) {
  const w = (f) => 2 * Math.PI * f;
  const secs = [
    bilinear([1, 0, 0], [1, 2 * w(F1), w(F1) ** 2], fs),
    bilinear([1, 0, 0], [1, w(F2) + w(F3), w(F2) * w(F3)], fs),
    bilinear([0, 0, 1], [1, 2 * w(F4), w(F4) ** 2], fs),
  ];
  const g = secs.reduce((p, s) => p * magAt(s, 1000, fs), 1);
  secs[0].b0 /= g; secs[0].b1 /= g; secs[0].b2 /= g;
  return secs;
}

/** 확인용: 주어진 진동수에서 A가중 응답 (dB) */
export function aWeightingDb(secs, f, fs) {
  return 20 * Math.log10(secs.reduce((p, s) => p * magAt(s, f, fs), 1));
}
