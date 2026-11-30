// 최근 30초 소리 크기 그래프 (캔버스)

export class LevelChart {
  constructor(canvas, { seconds = 30 } = {}) {
    this.cv = canvas;
    this.seconds = seconds;
    this.pts = [];
    this.marks = [];
  }

  push(t, a, band) {
    this.pts.push({ t, a, band });
    const cut = t - this.seconds;
    while (this.pts.length && this.pts[0].t < cut) this.pts.shift();
    while (this.marks.length && this.marks[0].t < cut) this.marks.shift();
  }

  /** 구간 시작 표시 (OFF / ON) */
  mark(t, label) { this.marks.push({ t, label }); }

  draw(offset) {
    const cv = this.cv;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!this.pts.length) return;

    const now = this.pts[this.pts.length - 1].t;
    const vals = this.pts.flatMap((p) => [p.a, p.band]).filter((v) => v > -140).map((v) => v + offset);
    let hi = Math.ceil((Math.max(...vals) + 3) / 10) * 10;
    let lo = Math.floor((Math.min(...vals) - 3) / 10) * 10;
    if (hi - lo < 30) lo = hi - 30;
    const L = 40, R = W - 8, T = 8, B = H - 20;
    const X = (t) => R - ((now - t) / this.seconds) * (R - L);
    const Y = (v) => T + ((hi - (v + offset)) / (hi - lo)) * (B - T);

    g.font = "11px system-ui, sans-serif";
    g.fillStyle = "#6b7280";
    g.strokeStyle = "#e3e6eb";
    g.lineWidth = 1;
    for (let v = lo; v <= hi; v += 10) {
      const y = T + ((hi - v) / (hi - lo)) * (B - T);
      g.beginPath(); g.moveTo(L, y); g.lineTo(R, y); g.stroke();
      g.fillText(String(v), 4, y + 4);
    }
    g.fillText(`최근 ${this.seconds}초`, L, H - 4);

    for (const m of this.marks) {
      const x = X(m.t);
      g.strokeStyle = m.label === "ON" ? "#2457d6" : "#9aa1ab";
      g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(x, T); g.lineTo(x, B); g.stroke();
      g.setLineDash([]);
      g.fillStyle = g.strokeStyle;
      g.fillText(m.label, x + 3, T + 10);
    }

    const line = (key, color) => {
      g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
      let first = true;
      for (const p of this.pts) {
        if (p[key] <= -140) { first = true; continue; }
        const x = X(p.t), y = Y(p[key]);
        if (first) { g.moveTo(x, y); first = false; } else g.lineTo(x, y);
      }
      g.stroke();
    };
    line("a", "#1c2330");
    line("band", "#e4572e");
  }
}
