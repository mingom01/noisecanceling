// 캔버스 그래프 (외부 라이브러리 없이)

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const PAD = { l: 44, r: 10, t: 10, b: 24 };

/**
 * 파형 그래프
 * @param series [{ data: ArrayLike, color, width }]  같은 길이
 * @param opts   { t0Ms, fs, range: 세로 범위(±), highlight: [시작, 끝] 샘플 인덱스(배열 내 위치) }
 */
export function drawWaveform(canvas, series, opts) {
  const { ctx, w, h } = setupCanvas(canvas);
  const n = series[0].data.length;
  const pw = w - PAD.l - PAD.r;
  const ph = h - PAD.t - PAD.b;
  const range = opts.range || 1;
  const X = (i) => PAD.l + (i / (n - 1)) * pw;
  const Y = (v) => PAD.t + ph / 2 - (v / range) * (ph / 2);

  // 강조 구간 (선택한 8ms 블록)
  if (opts.highlight) {
    ctx.fillStyle = "rgba(36, 87, 214, 0.07)";
    const [a, b] = opts.highlight;
    ctx.fillRect(X(a), PAD.t, X(b) - X(a), ph);
  }

  // 축
  ctx.strokeStyle = css("--line");
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PAD.l, Y(0)); ctx.lineTo(w - PAD.r, Y(0));
  ctx.moveTo(PAD.l, PAD.t); ctx.lineTo(PAD.l, PAD.t + ph);
  ctx.stroke();

  ctx.fillStyle = css("--muted");
  ctx.font = "11px system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of [range, 0, -range]) ctx.fillText(v.toFixed(2), PAD.l - 6, Y(v));

  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const durMs = (n / opts.fs) * 1000;
  const step = durMs > 30 ? 10 : 5;
  for (let ms = 0; ms <= durMs + 1e-9; ms += step) {
    const i = Math.min((ms / 1000) * opts.fs, n - 1);
    ctx.textAlign = i === 0 ? "left" : i >= n - 1 ? "right" : "center";
    ctx.fillText(`${(opts.t0Ms + ms).toFixed(0)}ms`, X(i), PAD.t + ph + 6);
  }

  for (const s of series) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width || 1.5;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const v = Math.max(-range, Math.min(range, s.data[i]));
      if (i === 0) ctx.moveTo(X(i), Y(v)); else ctx.lineTo(X(i), Y(v));
    }
    ctx.stroke();
  }
}

/**
 * 일반 x-y 선 그래프
 * @param opts { color, xTicks: [값...], xFmt, yFmt, yMin, yMax, marker: x값(세로선) }
 */
export function drawXY(canvas, xs, ys, opts = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  const pw = w - PAD.l - PAD.r;
  const ph = h - PAD.t - PAD.b;
  const xmin = xs[0], xmax = xs[xs.length - 1];
  const finite = ys.filter(Number.isFinite);
  const ymin = opts.yMin ?? Math.min(...finite);
  const ymax = opts.yMax ?? Math.max(...finite);
  const X = (v) => PAD.l + ((v - xmin) / (xmax - xmin || 1)) * pw;
  const Y = (v) => PAD.t + ((ymax - v) / (ymax - ymin || 1)) * ph;

  ctx.strokeStyle = css("--line");
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PAD.l, PAD.t); ctx.lineTo(PAD.l, PAD.t + ph); ctx.lineTo(w - PAD.r, PAD.t + ph);
  if (ymin < 0 && ymax > 0) { ctx.moveTo(PAD.l, Y(0)); ctx.lineTo(w - PAD.r, Y(0)); }
  ctx.stroke();

  ctx.fillStyle = css("--muted");
  ctx.font = "11px system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const yFmt = opts.yFmt || ((v) => v.toFixed(1));
  for (const v of [ymax, (ymax + ymin) / 2, ymin]) ctx.fillText(yFmt(v), PAD.l - 6, Y(v));

  ctx.textBaseline = "top";
  const xFmt = opts.xFmt || ((v) => String(v));
  (opts.xTicks || [xmin, xmax]).forEach((v, i, arr) => {
    ctx.textAlign = i === 0 ? "left" : i === arr.length - 1 ? "right" : "center";
    ctx.fillText(xFmt(v), X(v), PAD.t + ph + 6);
  });

  if (opts.marker != null) {
    ctx.strokeStyle = css("--c-anti");
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(X(opts.marker), PAD.t); ctx.lineTo(X(opts.marker), PAD.t + ph);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 추가 선 (opts.extra: [{ ys, color }]) 먼저, 주 선을 위에
  for (const s of [...(opts.extra || []), { ys, color: opts.color || css("--accent") }]) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    xs.forEach((x, i) => {
      if (!Number.isFinite(s.ys[i])) { started = false; return; }
      const v = Math.max(ymin, Math.min(ymax, s.ys[i]));
      if (!started) { ctx.moveTo(X(x), Y(v)); started = true; } else ctx.lineTo(X(x), Y(v));
    });
    ctx.stroke();
  }
}

/**
 * 블록별 감소량 막대
 * @returns 클릭 좌표 → 블록 번호 변환 함수
 */
export function drawTimeline(canvas, values, blocked, selected) {
  const { ctx, w, h } = setupCanvas(canvas);
  const n = values.length;
  const pw = w - PAD.l - PAD.r;
  const ph = h - PAD.t - PAD.b;

  const finite = values.filter(Number.isFinite);
  const top = Math.max(5, Math.min(60, Math.ceil(Math.max(...finite, 0) / 5) * 5));
  const bottom = Math.min(-5, Math.floor(Math.min(...finite, 0) / 5) * 5);
  const Y = (v) => PAD.t + ((top - v) / (top - bottom)) * ph;
  const bw = pw / n;

  ctx.fillStyle = css("--muted");
  ctx.font = "11px system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of [top, 0, bottom]) {
    // 0 과 너무 가까운 눈금은 생략 (글자 겹침 방지)
    if (v !== 0 && Math.abs(Y(v) - Y(0)) < 20) continue;
    ctx.fillText(`${v}dB`, PAD.l - 6, Y(v));
  }

  for (let i = 0; i < n; i++) {
    let v = values[i];
    if (!Number.isFinite(v)) v = top;
    v = Math.max(bottom, Math.min(top, v));
    if (blocked[i]) {
      // 차단 블록: 0 dB 주변에 회색 표시
      ctx.fillStyle = css("--c-zero");
      ctx.fillRect(PAD.l + i * bw + 0.5, Y(0) - 4, Math.max(1, bw - 1), 8);
      continue;
    }
    ctx.fillStyle = v >= 0 ? css("--good") : css("--bad");
    const y0 = Y(0), y1 = Y(v);
    ctx.fillRect(PAD.l + i * bw + 0.5, Math.min(y0, y1), Math.max(1, bw - 1), Math.max(1, Math.abs(y1 - y0)));
  }

  ctx.strokeStyle = css("--line");
  ctx.beginPath();
  ctx.moveTo(PAD.l, Y(0)); ctx.lineTo(w - PAD.r, Y(0));
  ctx.stroke();

  if (selected != null) {
    ctx.strokeStyle = css("--accent");
    ctx.lineWidth = 2;
    ctx.strokeRect(PAD.l + selected * bw, PAD.t, bw, ph);
  }

  ctx.fillStyle = css("--muted");
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("0.15s", PAD.l, PAD.t + ph + 6);
  ctx.textAlign = "right";
  ctx.fillText("2.0s", w - PAD.r, PAD.t + ph + 6);

  return (clientX) => {
    const rect = canvas.getBoundingClientRect();
    const i = Math.floor((clientX - rect.left - PAD.l) / bw);
    return Math.max(0, Math.min(n - 1, i));
  };
}
