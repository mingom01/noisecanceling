// 6가지 합성 소음 생성 (인수인계 문서 3절 생성 규칙, Python signal_gen.py 와 같은 규칙)
// 반환: { clean, observed }  — clean은 제거 대상, observed = clean + Gaussian 잡음
// ※ 난수 생성기는 Python과 다르므로 같은 시드라도 파형 자체는 다르다 (규칙만 동일)

export const FS = 8000;
export const DURATION_SAMPLES = 16000; // 2초

/** 시드 고정 난수 (mulberry32) */
export function makeRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  return {
    uniform: (lo, hi) => lo + (hi - lo) * next(),
    integer: (lo, hiExclusive) => lo + Math.floor(next() * (hiExclusive - lo)),
    normal: (sigma) => {
      if (spare !== null) { const v = spare; spare = null; return v * sigma; }
      let u = 0;
      while (u === 0) u = next();
      const v = next();
      const r = Math.sqrt(-2 * Math.log(u));
      spare = r * Math.sin(2 * Math.PI * v);
      return r * Math.cos(2 * Math.PI * v) * sigma;
    },
  };
}

function sine(rng, n) {
  const A = rng.uniform(0.05, 0.9);
  const f = rng.uniform(200, 1000);
  const phi = rng.uniform(0, 2 * Math.PI);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = A * Math.sin(2 * Math.PI * f * (i / FS) + phi);
  return { wave: out, info: `A=${A.toFixed(2)}, f=${f.toFixed(1)}Hz` };
}

function amEnvelope(rng, n) {
  const A0 = rng.uniform(0.3, 0.6);
  const B = rng.uniform(0.1, 0.3);
  const fa = rng.uniform(0.5, 5);
  const phia = rng.uniform(0, 2 * Math.PI);
  const env = new Float64Array(n);
  for (let i = 0; i < n; i++) env[i] = A0 + B * Math.sin(2 * Math.PI * fa * (i / FS) + phia);
  return env;
}

// 순간 위상 θ(t) = φ + 2π∫f(τ)dτ (사다리꼴 적분)
function fmPhase(rng, n) {
  const f0 = rng.uniform(350, 850);
  const Bf = rng.uniform(50, 150);
  const fm = rng.uniform(0.5, 5);
  const phim = rng.uniform(0, 2 * Math.PI);
  const phi = rng.uniform(0, 2 * Math.PI);
  const ft = (i) => f0 + Bf * Math.sin(2 * Math.PI * fm * (i / FS) + phim);
  const phase = new Float64Array(n);
  phase[0] = phi;
  let acc = 0;
  for (let i = 1; i < n; i++) {
    acc += (ft(i - 1) + ft(i)) / (2 * FS);
    phase[i] = phi + 2 * Math.PI * acc;
  }
  return { phase, info: `f=${(f0 - Bf).toFixed(0)}~${(f0 + Bf).toFixed(0)}Hz, fm=${fm.toFixed(2)}Hz` };
}

function addInto(dst, src) {
  for (let i = 0; i < dst.length; i++) dst[i] += src[i];
}

/**
 * @param kind 0 Sine, 1 Complex, 2 AM, 3 FM, 4 Sine + Noise, 5 Mixed
 * @returns { clean: Float32Array, observed: Float32Array, info: string }
 */
export function generate(kind, seed, n = DURATION_SAMPLES) {
  const rng = makeRng(seed);
  let clean = new Float64Array(n);
  let sigma = 0;
  let info = "";

  if (kind === 0 || kind === 4) {
    const s = sine(rng, n);
    clean = s.wave;
    info = s.info;
    if (kind === 4) {
      sigma = rng.uniform(0.01, 0.2);
      info += `, 잡음 σ=${sigma.toFixed(3)}`;
    }
  } else if (kind === 1) {
    const count = rng.integer(2, 11);
    for (let c = 0; c < count; c++) addInto(clean, sine(rng, n).wave);
    info = `성분 ${count}개`;
  } else if (kind === 2) {
    const fc = rng.uniform(200, 1000);
    const phi = rng.uniform(0, 2 * Math.PI);
    const env = amEnvelope(rng, n);
    for (let i = 0; i < n; i++) clean[i] = env[i] * Math.sin(2 * Math.PI * fc * (i / FS) + phi);
    info = `반송파 ${fc.toFixed(1)}Hz`;
  } else if (kind === 3) {
    const A = rng.uniform(0.05, 0.9);
    const { phase, info: fi } = fmPhase(rng, n);
    for (let i = 0; i < n; i++) clean[i] = A * Math.sin(phase[i]);
    info = `A=${A.toFixed(2)}, ${fi}`;
  } else {
    const count = rng.integer(2, 11);
    for (let c = 0; c < count; c++) {
      const env = amEnvelope(rng, n);
      const { phase } = fmPhase(rng, n);
      for (let i = 0; i < n; i++) clean[i] += env[i] * Math.sin(phase[i]);
    }
    sigma = rng.uniform(0.01, 0.2);
    info = `AM+FM 성분 ${count}개, 잡음 σ=${sigma.toFixed(3)}`;
  }

  const observed = Float64Array.from(clean);
  if (sigma > 0) for (let i = 0; i < n; i++) observed[i] += rng.normal(sigma);

  // 정규화: peak > 0.9 이면 clean·observed 에 같은 배율
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(clean[i]), Math.abs(observed[i]));
  const g = peak > 0.9 ? 0.9 / peak : 1;

  return {
    clean: Float32Array.from(clean, (v) => v * g),
    observed: Float32Array.from(observed, (v) => v * g),
    info,
  };
}
