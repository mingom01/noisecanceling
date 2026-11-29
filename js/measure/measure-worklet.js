// AudioWorklet: 측정 신호를 스피커로 내보내면서 같은 순간의 마이크 입력을 기록
// 출력과 입력이 같은 오디오 프레임 번호를 쓰므로, 녹음에서 찾은 시간 차 = 실제 왕복 지연

class MeasureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.signal = null;
    this.record = null;
    this.pos = 0;
    this.done = false;
    this.port.onmessage = (e) => {
      if (e.data.type === "start") {
        this.signal = e.data.signal;
        this.record = new Float32Array(this.signal.length);
        this.pos = 0;
        this.done = false;
      }
    };
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!this.signal || this.done) {
      for (const ch of out) ch.fill(0);
      return true;
    }

    const input = inputs[0] && inputs[0][0];
    const frames = out[0].length;
    for (let i = 0; i < frames; i++) {
      const p = this.pos + i;
      const v = p < this.signal.length ? this.signal[p] : 0;
      for (const ch of out) ch[i] = v;
      if (p < this.record.length) this.record[p] = input ? input[i] : 0;
    }
    this.pos += frames;

    if (this.pos % 4800 < frames) this.port.postMessage({ type: "progress", pos: this.pos, total: this.signal.length });

    if (this.pos >= this.signal.length) {
      this.done = true;
      this.port.postMessage({ type: "done", record: this.record }, [this.record.buffer]);
    }
    return true;
  }
}

registerProcessor("measure-processor", MeasureProcessor);
