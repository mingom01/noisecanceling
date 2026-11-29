// Improved FM 예측기: Hilbert 위상 추출 → 주기적 위상 모델 적합 → Gauss-Newton 보정
// (Python get_phase / make_bank / refine / predict_fm 과 동일)

import { EPS } from "./config.js";
import { fftInPlace } from "./fft.js";
import { lstsq, matVec, pinv } from "./linalg.js";

const TWO_PI = 2 * Math.PI;

// numpy 방식 나머지 (결과 부호 = 나누는 수 부호)
function pyMod(a, b) {
  const r = a % b;
  return r !== 0 && (r < 0) !== (b < 0) ? r + b : r;
}

// numpy.round (짝수 쪽 반올림)
function roundHalfEven(v) {
  const f = Math.floor(v);
  const d = v - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** numpy.unwrap */
function unwrap(p) {
  const out = Float64Array.from(p);
  let correction = 0;
  for (let i = 1; i < p.length; i++) {
    const dd = p[i] - p[i - 1];
    let ddmod = pyMod(dd + Math.PI, TWO_PI) - Math.PI;
    if (ddmod === -Math.PI && dd > 0) ddmod = Math.PI;
    let ph = ddmod - dd;
    if (Math.abs(dd) < Math.PI) ph = 0;
    correction += ph;
    out[i] = p[i] + correction;
  }
  return out;
}

/** Hilbert 해석 신호의 펼친 위상 */
export function getPhase(x) {
  const n = x.length;
  const re = Float64Array.from(x);
  const im = new Float64Array(n);
  fftInPlace(re, im);

  const h = new Float64Array(n);
  h[0] = 1;
  if (n % 2 === 0) {
    h[n / 2] = 1;
    for (let i = 1; i < n / 2; i++) h[i] = 2;
  } else {
    for (let i = 1; i < (n + 1) / 2; i++) h[i] = 2;
  }
  for (let i = 0; i < n; i++) { re[i] *= h[i]; im[i] *= h[i]; }
  fftInPlace(re, im, true);

  const angle = new Float64Array(n);
  for (let i = 0; i < n; i++) angle[i] = Math.atan2(im[i], re[i]);
  const phase = unwrap(angle);

  const shift = TWO_PI * roundHalfEven(phase[n - 1] / TWO_PI);
  for (let i = 0; i < n; i++) phase[i] -= shift;
  return phase;
}

function makeBasis(t, fm) {
  const n = t.length;
  const ones = new Float64Array(n).fill(1);
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) z[i] = t[i] / 0.1;
  if (fm === 0) return [ones, z];

  const w = TWO_PI * fm;
  const c = new Float64Array(n);
  const s = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    c[i] = Math.cos(w * t[i]) - 1;
    s[i] = Math.sin(w * t[i]) - w * t[i];
  }
  return [ones, z, c, s];
}

/** fm 후보 20개(0, 0.5~5Hz 0.25 간격)의 기저·유사역행렬 미리 계산 */
export function makeFMBank(cfg) {
  const { fs, inputLength, tx, ty } = cfg;
  const edge = Math.trunc(0.008 * fs);
  const v0 = edge, v1 = inputLength - edge;

  const candidates = [0];
  for (let k = 0; 0.5 + 0.25 * k <= 5.01; k++) candidates.push(0.5 + 0.25 * k);

  return candidates.map((fm) => {
    const P = makeBasis(tx, fm);
    const Q = makeBasis(ty, fm);
    for (let j = 0; j < P.length; j++) {
      let ms = 0;
      for (let i = v0; i < v1; i++) ms += P[j][i] ** 2;
      const scale = Math.max(Math.sqrt(ms / (v1 - v0)), EPS);
      for (let i = 0; i < P[j].length; i++) P[j][i] /= scale;
      for (let i = 0; i < Q[j].length; i++) Q[j][i] /= scale;
    }
    const pinvRows = pinv(P.map((c) => c.subarray(v0, v1)));
    return { fm, P, Q, pinvRows, v0, v1 };
  });
}

function mse(x, y) {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += (x[i] - y[i]) ** 2;
  return s / x.length;
}

function cosOf(v, A = 1) {
  const out = new Float64Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = A * Math.cos(v[i]);
  return out;
}

function clipA(a) {
  return Math.min(1.2, Math.max(0, a));
}

function refine(x, P, betaIn, amplitude) {
  let beta = Float64Array.from(betaIn);
  const n = x.length;

  for (let step = 0; step < 4; step++) {
    const theta = matVec(P, beta);
    const error = new Float64Array(n);
    for (let i = 0; i < n; i++) error[i] = x[i] - amplitude * Math.cos(theta[i]);
    const oldLoss = mse(error, new Float64Array(n));

    const jac = [new Float64Array(n)];
    for (let i = 0; i < n; i++) jac[0][i] = Math.cos(theta[i]);
    for (let j = 0; j < P.length; j++) {
      const col = new Float64Array(n);
      for (let i = 0; i < n; i++) col[i] = -amplitude * Math.sin(theta[i]) * P[j][i];
      jac.push(col);
    }
    const delta = lstsq(jac, error, 1e-8);

    let improved = false;
    for (const rate of [1.0, 0.5, 0.25]) {
      const newA = clipA(amplitude + rate * delta[0]);
      const newBeta = new Float64Array(beta.length);
      for (let j = 0; j < beta.length; j++) newBeta[j] = beta[j] + rate * delta[j + 1];
      const newLoss = mse(x, cosOf(matVec(P, newBeta), newA));
      if (newLoss < oldLoss) {
        amplitude = newA;
        beta = newBeta;
        improved = true;
        break;
      }
    }
    if (!improved) break;
  }
  return { beta, amplitude };
}

/** x: Float64Array(1024) → { pred: Float64Array(64), fitError } */
export function predictFM(x, cfg, bank) {
  const { fs, outputLength } = cfg;
  const phase = getPhase(x);

  const candidates = bank.map(({ P, Q, pinvRows, v0 }) => {
    const beta = new Float64Array(pinvRows.length);
    for (let j = 0; j < pinvRows.length; j++) {
      const row = pinvRows[j];
      let s = 0;
      for (let i = 0; i < row.length; i++) s += row[i] * phase[v0 + i];
      beta[j] = s;
    }
    const cosine = cosOf(matVec(P, beta));
    let xc = 0, cc = 0;
    for (let i = 0; i < x.length; i++) { xc += x[i] * cosine[i]; cc += cosine[i] ** 2; }
    const A = clipA(xc / (cc + EPS));
    let loss = 0;
    for (let i = 0; i < x.length; i++) loss += (x[i] - A * cosine[i]) ** 2;
    loss /= x.length;
    return { loss, P, Q, beta, A };
  });
  candidates.sort((a, b) => a.loss - b.loss);

  let bestLoss = Infinity;
  let bestPred = new Float64Array(outputLength);

  for (const cand of candidates.slice(0, 3)) {
    const { beta, amplitude: A } = refine(x, cand.P, cand.beta, cand.A);
    const loss = mse(x, cosOf(matVec(cand.P, beta), A));
    const futurePhase = matVec(cand.Q, beta);

    let ok = true, fmin = Infinity, fmax = -Infinity;
    for (let i = 1; i < futurePhase.length; i++) {
      const f = ((futurePhase[i] - futurePhase[i - 1]) * fs) / TWO_PI;
      if (!Number.isFinite(f)) { ok = false; break; }
      fmin = Math.min(fmin, f);
      fmax = Math.max(fmax, f);
    }
    if (!ok || fmin < 100 || fmax > 1500) continue;

    if (loss < bestLoss) {
      bestLoss = loss;
      bestPred = cosOf(futurePhase, A);
    }
  }

  let energy = 0;
  for (let i = 0; i < x.length; i++) energy += x[i] ** 2;
  const fitError = bestLoss / (energy / x.length + EPS);
  return { pred: bestPred, fitError };
}
