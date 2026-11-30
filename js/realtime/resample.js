// 기기 샘플레이트(보통 48kHz) 마이크 신호 → 예측기용 8kHz 1024샘플 window
//  저역통과 FIR(창 sinc, 3.4kHz) 로 고주파를 없앤 뒤, 8kHz 간격 위치의 값을 선형 보간으로 읽는다.
//  출력의 시간 기준(t=0) 프레임을 함께 돌려줘서, 예측 결과를 정확한 시각에 맞출 수 있게 한다.

/** 프레임 번호로 접근하는 원형 버퍼 */
export class FrameRing {
  constructor(size = 1 << 15) {
    this.size = size;
    this.mask = size - 1;
    this.data = new Float32Array(size);
    this.last = -1; // 마지막으로 들어온 프레임 번호
  }

  push(startFrame, values) {
    for (let i = 0; i < values.length; i++) this.data[(startFrame + i) & this.mask] = values[i];
    this.last = Math.max(this.last, startFrame + values.length - 1);
  }

  at(frame) {
    return this.data[frame & this.mask];
  }
}

/** 창 sinc 저역통과 필터 계수 (Blackman 창, 직류 이득 1) */
export function lowpassTaps(fsIn, cutoffHz = 3400, taps = 95) {
  // taps 가 적을수록 지연(half 프레임)이 줄지만 고주파 차단이 약해짐
  const half = (taps - 1) / 2;
  const fc = cutoffHz / fsIn;
  const h = new Float64Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const n = i - half;
    const sinc = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
    h[i] = sinc * w;
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return { h, half };
}

function filteredAt(ring, frame, { h, half }) {
  let s = 0;
  for (let j = 0; j < h.length; j++) s += h[j] * ring.at(frame + j - half);
  return s;
}

/**
 * ring 의 최신 데이터로 8kHz window 만들기
 * @returns { x: Float64Array(count), N0: t=0 에 해당하는 (소수) 프레임 번호 } 또는 데이터 부족 시 null
 */
export function decimateWindow(ring, fsIn, lp, count = 1024, fsOut = 8000, endFrame = null) {
  const r = fsIn / fsOut;
  // 마지막 샘플 위치 (필터가 미래 샘플을 쓸 수 있도록 끝에서 half 만큼 남김). endFrame 을 주면 그 위치 사용
  const latest = ring.last - lp.half - 1;
  if (endFrame != null && endFrame > latest) return null;
  const end = endFrame ?? latest;
  const first = end - (count - 1) * r;
  if (first - lp.half < ring.last - ring.size + 2 || first < lp.half) return null;

  const x = new Float64Array(count);
  for (let k = 0; k < count; k++) {
    const pos = end - (count - 1 - k) * r;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const a = filteredAt(ring, i0, lp);
    x[k] = frac === 0 ? a : a + frac * (filteredAt(ring, i0 + 1, lp) - a);
  }
  // Python tx 기준: 마지막 샘플 시각 = −1/fsOut → t=0 은 마지막 샘플 위치 + r 프레임
  return { x, N0: end + r };
}

/** 예측기(fitSineModel)에 필요한 최소 설정 */
export function sineConfig(fs = 8000, length = 1024) {
  const tx = new Float64Array(length);
  for (let i = 0; i < length; i++) tx[i] = (i - length) / fs;
  return { fs, tx };
}
