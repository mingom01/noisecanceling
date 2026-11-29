// 최소제곱(lstsq) / 유사역행렬(pinv) — SVD(one-sided Jacobi) 기반
// 행렬은 "열 배열" 형식: cols[j] = j번째 열(Float64Array, 길이 m)

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/**
 * 얇은 SVD: A(m×n, m≥n) = U·diag(s)·Vᵀ
 * 반환 { U: n개 열(길이 m), s: 길이 n, V: n개 열(길이 n) }
 */
export function svd(cols) {
  const n = cols.length;
  const U = cols.map((c) => Float64Array.from(c));
  const V = [];
  for (let j = 0; j < n; j++) {
    const v = new Float64Array(n);
    v[j] = 1;
    V.push(v);
  }

  const tol = 1e-15;
  for (let sweep = 0; sweep < 60; sweep++) {
    let rotated = false;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const up = U[p], uq = U[q];
        const alpha = dot(up, up);
        const beta = dot(uq, uq);
        const gamma = dot(up, uq);
        if (gamma === 0 || Math.abs(gamma) <= tol * Math.sqrt(alpha * beta)) continue;
        rotated = true;

        const zeta = (beta - alpha) / (2 * gamma);
        const t = Math.sign(zeta || 1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = c * t;

        for (let i = 0; i < up.length; i++) {
          const a = up[i], b = uq[i];
          up[i] = c * a - s * b;
          uq[i] = s * a + c * b;
        }
        const vp = V[p], vq = V[q];
        for (let i = 0; i < n; i++) {
          const a = vp[i], b = vq[i];
          vp[i] = c * a - s * b;
          vq[i] = s * a + c * b;
        }
      }
    }
    if (!rotated) break;
  }

  const s = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    s[j] = Math.sqrt(dot(U[j], U[j]));
    if (s[j] > 0) for (let i = 0; i < U[j].length; i++) U[j][i] /= s[j];
  }
  return { U, s, V };
}

function cutoff(s, m, n, rcond) {
  let smax = 0;
  for (const v of s) smax = Math.max(smax, v);
  const r = rcond == null ? Number.EPSILON * Math.max(m, n) : rcond;
  return r * smax;
}

/**
 * Householder QR: A(m×n) → R(n×n, 열 배열), Qᵀb(앞 n개)
 * (A = QR 이면 A 의 특이값·V 는 R 과 같으므로 큰 행렬 대신 작은 R 을 SVD 한다)
 */
function qrReduce(cols, b) {
  const n = cols.length;
  const m = b.length;
  const A = cols.map((c) => Float64Array.from(c));
  const y = Float64Array.from(b);
  const v = new Float64Array(m);

  for (let k = 0; k < n; k++) {
    const a = A[k];
    let norm = 0;
    for (let i = k; i < m; i++) norm += a[i] * a[i];
    norm = Math.sqrt(norm);
    if (norm === 0) continue;

    const alpha = a[k] > 0 ? -norm : norm;
    let vnorm = 0;
    for (let i = k; i < m; i++) { v[i] = a[i]; }
    v[k] -= alpha;
    for (let i = k; i < m; i++) vnorm += v[i] * v[i];
    if (vnorm === 0) continue;

    // 반사 H = I - 2vvᵀ/(vᵀv) 를 k 이후 열들과 b 에 적용
    const apply = (c) => {
      let d = 0;
      for (let i = k; i < m; i++) d += v[i] * c[i];
      const f = (2 * d) / vnorm;
      for (let i = k; i < m; i++) c[i] -= f * v[i];
    };
    for (let j = k; j < n; j++) apply(A[j]);
    apply(y);
  }

  // R 의 j번째 열 = A[j] 의 앞 j+1 개 (아래쪽은 0)
  const R = A.map((c, j) => {
    const r = new Float64Array(n);
    for (let i = 0; i <= j; i++) r[i] = c[i];
    return r;
  });
  return { R, qtb: y.subarray(0, n) };
}

/** numpy.linalg.lstsq(A, b, rcond)[0] (rcond=null → numpy 기본값) */
export function lstsq(cols, b, rcond = null) {
  const n = cols.length;
  const m = b.length;
  const { R, qtb } = qrReduce(cols, b);
  const { U, s, V } = svd(R);
  const cut = cutoff(s, m, n, rcond);
  const x = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    if (!(s[k] > cut)) continue;
    const coef = dot(U[k], qtb) / s[k];
    for (let i = 0; i < n; i++) x[i] += coef * V[k][i];
  }
  return x;
}

/** numpy.linalg.pinv(A) → 행 배열 (n개 행, 각 길이 m) */
export function pinv(cols) {
  const n = cols.length;
  const m = cols[0].length;
  const { U, s, V } = svd(cols);
  const cut = cutoff(s, m, n, null);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const row = new Float64Array(m);
    for (let k = 0; k < n; k++) {
      if (!(s[k] > cut)) continue;
      const coef = V[k][i] / s[k];
      const u = U[k];
      for (let r = 0; r < m; r++) row[r] += coef * u[r];
    }
    rows.push(row);
  }
  return rows;
}

/** 열 배열 행렬 × 벡터 */
export function matVec(cols, v) {
  const m = cols[0].length;
  const out = new Float64Array(m);
  for (let j = 0; j < cols.length; j++) {
    const c = cols[j], w = v[j];
    for (let i = 0; i < m; i++) out[i] += c[i] * w;
  }
  return out;
}
