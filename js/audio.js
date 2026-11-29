// 시뮬레이션 결과 소리 재생 (Web Audio API)

export class Player {
  constructor() {
    this.ctx = null;
    this.source = null;
  }

  /** 첫 클릭 때 AudioContext 생성 (브라우저 자동재생 정책) */
  ensure() {
    if (!this.ctx) this.ctx = new AudioContext();
    if (this.ctx.state === "suspended") this.ctx.resume();
    return this.ctx;
  }

  stop() {
    if (this.source) {
      try { this.source.stop(); } catch { /* 이미 끝남 */ }
      this.source = null;
    }
  }

  /**
   * @param samples Float32Array (−1~1)
   * @param fs      샘플레이트 (8000)
   * @param volume  0~1
   * @param onEnd   재생 끝났을 때
   */
  play(samples, fs, volume, onEnd) {
    const ctx = this.ensure();
    this.stop();

    // 짧은 페이드 인/아웃으로 클릭음 방지, 최대 진폭 1로 제한
    const data = Float32Array.from(samples, (v) => Math.max(-1, Math.min(1, v)));
    const fade = Math.floor(fs * 0.01);
    for (let i = 0; i < fade; i++) {
      const g = i / fade;
      data[i] *= g;
      data[data.length - 1 - i] *= g;
    }

    const buffer = ctx.createBuffer(1, data.length, fs);
    buffer.copyToChannel(data, 0);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain).connect(ctx.destination);
    src.onended = () => {
      if (this.source === src) this.source = null;
      onEnd?.();
    };
    src.start();
    this.source = src;
  }
}
