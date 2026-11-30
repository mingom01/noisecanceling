// 소리 측정 워크렛: 0.1초마다 세 가지 크기를 계산해 보낸다
//  · 전체 (가중 없음)  · A가중 (귀 감도)  · 지정 진동수 성분만 (회전자 DFT, 상쇄 앱과 같은 방식)

class MeterProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions;
    this.secs = o.sections.map((s) => ({ ...s, z1: 0, z2: 0 }));
    this.block = Math.round(sampleRate * 0.1);
    this.setFreq(o.freq);
    this.reset();
    this.port.onmessage = (e) => { if (e.data.type === "freq") this.setFreq(e.data.freq); };
  }

  setFreq(f) {
    this.freq = f;
    this.w = (2 * Math.PI * f) / sampleRate;
    this.cd = Math.cos(this.w);
    this.sd = Math.sin(this.w);
    this.reset();
  }

  reset() {
    this.n = 0; this.sz = 0; this.sa = 0; this.peak = 0;
    this.c = 1; this.s = 0; this.re = 0; this.im = 0;
  }

  /** A가중 biquad 3단 (Direct Form II Transposed) */
  aw(x) {
    for (const q of this.secs) {
      const y = q.b0 * x + q.z1;
      q.z1 = q.b1 * x - q.a1 * y + q.z2;
      q.z2 = q.b2 * x - q.a2 * y;
      x = y;
    }
    return x;
  }

  process(inputs) {
    const x = inputs[0]?.[0];
    if (!x) return true;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      this.sz += v * v;
      const a = this.aw(v);
      this.sa += a * a;
      if (Math.abs(v) > this.peak) this.peak = Math.abs(v);
      this.re += v * this.c;
      this.im -= v * this.s;
      const c = this.c * this.cd - this.s * this.sd;
      this.s = this.s * this.cd + this.c * this.sd;
      this.c = c;
      if (++this.n === this.block) {
        const N = this.n;
        this.port.postMessage({
          msZ: this.sz / N,
          msA: this.sa / N,
          msBand: (2 * (this.re * this.re + this.im * this.im)) / (N * N), // 진폭 A 사인파 → A²/2
          peak: this.peak,
          freq: this.freq,
        });
        this.reset();
      }
    }
    return true;
  }
}

registerProcessor("meter-processor", MeterProcessor);
