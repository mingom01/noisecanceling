// 마이크 → 측정 워크렛 연결, 0.1초 측정값을 dB 로 바꿔 전달

import { prepareAudio } from "../measure/recorder.js";
import { aWeightingSections } from "./aweight.js";

const toDb = (ms) => (ms > 1e-15 ? 10 * Math.log10(ms) : -150);

export class MeterEngine {
  constructor() { this.audio = null; this.node = null; this.listeners = new Set(); }

  async start(freq) {
    this.audio = await prepareAudio(this.audio);
    const { ctx, stream } = this.audio;
    if (!this.loaded) {
      await ctx.audioWorklet.addModule(new URL("./meter-worklet.js", import.meta.url));
      this.loaded = true;
    }
    this.src = ctx.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(ctx, "meter-processor", {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: { sections: aWeightingSections(ctx.sampleRate), freq },
    });
    this.src.connect(this.node);
    this.node.connect(ctx.destination); // 출력은 항상 0 (워크렛이 돌아가게 하려고 연결만)
    this.node.port.onmessage = (e) => {
      const m = e.data;
      const lv = { t: performance.now() / 1000, dbZ: toDb(m.msZ), dbA: toDb(m.msA), dbBand: toDb(m.msBand),
        msZ: m.msZ, msA: m.msA, msBand: m.msBand, clip: m.peak >= 0.99, freq: m.freq };
      for (const f of this.listeners) f(lv);
    };
    return ctx.sampleRate;
  }

  setFreq(freq) { this.node?.port.postMessage({ type: "freq", freq }); }

  stop() {
    this.src?.disconnect();
    this.node?.disconnect();
    this.node = null;
  }

  subscribe(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
}
