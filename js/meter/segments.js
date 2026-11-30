// OFF / ON 구간 기록: 구간 동안의 평균 세기(에너지 평균)를 구하고 두 구간의 dB 차이를 계산

const KEYS = ["msA", "msZ", "msBand"];
const toDb = (ms) => 10 * Math.log10(ms);

export class SegmentRecorder {
  constructor() { this.rows = []; this.cur = null; }

  /** label: "OFF" | "ON". settleSec 동안의 값은 버린다 (바꾼 직후 흔들림 제거) */
  start(label, settleSec = 0.6) {
    this.cur = { label, t0: null, settle: settleSec, n: 0, msA: 0, msZ: 0, msBand: 0, freq: null };
  }

  push(lv) {
    const c = this.cur;
    if (!c) return;
    if (c.t0 === null) c.t0 = lv.t;
    if (lv.t - c.t0 < c.settle) return;
    for (const k of KEYS) c[k] += lv[k];
    c.n++;
    c.freq = lv.freq;
  }

  /** 현재 구간을 끝내고 결과 행 반환 (값이 하나도 없으면 null) */
  finish() {
    const c = this.cur;
    this.cur = null;
    if (!c || c.n === 0) return null;
    const row = { label: c.label, sec: c.n * 0.1, freq: c.freq };
    for (const k of KEYS) row[k] = c[k] / c.n;
    this.rows.push(row);
    return row;
  }

  get running() { return this.cur?.label ?? null; }

  /** 짝 지은 OFF→ON 결과: 감소량 = OFF dB − ON dB (양수면 줄어듦) */
  pairs() {
    const out = [];
    for (let i = 0; i < this.rows.length; i++) {
      const off = this.rows[i];
      const on = this.rows[i + 1];
      if (off.label === "OFF" && on?.label === "ON") {
        out.push({
          off, on,
          redA: toDb(off.msA / on.msA),
          redZ: toDb(off.msZ / on.msZ),
          redBand: toDb(off.msBand / on.msBand),
        });
        i++;
      }
    }
    return out;
  }

  clear() { this.rows = []; this.cur = null; }
}
