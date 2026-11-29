// FFT 유틸리티 (numpy.fft 와 같은 정의, 길이는 2의 거듭제곱)

const twiddleCache = new Map();

function twiddles(n) {
  let t = twiddleCache.get(n);
  if (!t) {
    const cos = new Float64Array(n / 2);
    const sin = new Float64Array(n / 2);
    for (let k = 0; k < n / 2; k++) {
      cos[k] = Math.cos((2 * Math.PI * k) / n);
      sin[k] = Math.sin((2 * Math.PI * k) / n);
    }
    t = { cos, sin };
    twiddleCache.set(n, t);
  }
  return t;
}

/** 제자리 복소 FFT. inverse=true 이면 1/n 스케일 포함 (numpy.ifft 와 동일) */
export function fftInPlace(re, im, inverse = false) {
  const n = re.length;
  if ((n & (n - 1)) !== 0) throw new Error("FFT 길이는 2의 거듭제곱이어야 함: " + n);

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }

  const { cos, sin } = twiddles(n);
  const sign = inverse ? 1 : -1; // 순방향: exp(-2πi k n / N)

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step];
        const wi = sign * sin[k * step];
        const a = start + k;
        const b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
}

/** numpy.fft.rfft(x, n) 의 크기 |X| (길이 n/2+1) */
export function rfftAbs(x, n = x.length) {
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const m = Math.min(n, x.length);
  for (let i = 0; i < m; i++) re[i] = x[i];
  fftInPlace(re, im);
  const out = new Float64Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) out[k] = Math.hypot(re[k], im[k]);
  return out;
}

/** numpy.fft.rfftfreq(n, d) — 같은 부동소수점 연산 순서 유지 */
export function rfftfreq(n, d) {
  const val = 1.0 / (n * d);
  const out = new Float64Array(Math.floor(n / 2) + 1);
  for (let k = 0; k < out.length; k++) out[k] = k * val;
  return out;
}

const hannCache = new Map();

/** numpy.hanning(M) */
export function hanning(M) {
  let w = hannCache.get(M);
  if (!w) {
    w = new Float64Array(M);
    if (M === 1) w[0] = 1;
    for (let i = 0; i < M && M > 1; i++) {
      const n = 1 - M + 2 * i;
      w[i] = 0.5 + 0.5 * Math.cos((Math.PI * n) / (M - 1));
    }
    hannCache.set(M, w);
  }
  return w;
}

/** x * hanning(len(x)) */
export function applyHann(x) {
  const w = hanning(x.length);
  const out = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] * w[i];
  return out;
}
