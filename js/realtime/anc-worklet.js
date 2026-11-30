// 실시간 상쇄 AudioWorklet
//  - 메인 스레드가 보내 준 사인파 모델로 반대파를 샘플마다 합성 (모델 교체 시 부드럽게 섞음)
//  - 내가 낸 반대파가 R 프레임 뒤 마이크에 들어올 값을 미리 기록해 두었다가 마이크 입력에서 빼서
//    "원래 소음" 을 복원 (피드백 제거) → 메인 스레드로 보내 다음 예측에 사용
//  - B 모드(block): 메인 스레드가 계산한 출력 블록을 정해진 프레임에 재생. 이미 지난 프레임 몫은 버리고 개수를 셈
//  - 실시간 경로 추적용 측정 잡음(probe): 프레임 번호 % 주기 위치의 값을 출력에 더함
//  - 출력 제한(클리핑 감시), 켜기/끄기 램프
//  - 소리 크기 측정: 1024프레임마다 전체(150Hz 이상) 크기 + 소음 진동수 대역 크기(최대 3개 진동수,
//    해당 진동수 성분만 골라 잼 → 방 소음의 영향을 거의 받지 않음)

const RING = 1 << 16;
const LEVEL_FRAMES = 1024;

function synth(model, n, sr, dt, R) {
  // 반환: [출력값, R 프레임 뒤 마이크에 도착할 반대파 값]
  if (!model || model.comps.length === 0) return [0, 0];
  const t = (n - model.N0) / sr - dt;
  const t2 = (n + R - model.N0) / sr - dt;
  let u = 0, c = 0;
  for (const p of model.comps) {
    u -= p.g * p.M * Math.cos(p.w * t - p.alpha - p.beta);
    c -= p.k * p.M * Math.cos(p.w * t2 - p.alpha);
  }
  return [u, c];
}

class AncProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.R = 0;
    this.chunk = 1024;
    this.contrib = new Float32Array(RING);
    this.mode = "sine";
    this.outRing = new Float32Array(RING);   // B: 프레임별 예약된 출력
    this.cRing = new Float32Array(RING);     // B: 그 출력이 R 프레임 뒤 마이크에 도착할 값
    this.nextFrame = 0;
    this.onTime = 0;
    this.late = 0;
    this.cur = null;
    this.prev = null;
    this.fade = 1;
    this.fadeStep = 1 / 480;
    this.on = false;
    this.ramp = 0;
    this.rampStep = 1 / 960; // 20ms
    this.dt = 0;
    this.gain = 1;
    this.hp = { x: 0, y: 0 };
    this.bandFreqs = [];
    this.probe = null;
    this.probeOn = false;
    this.pendingLevel = null;
    this.resetChunk();
    this.resetLevel(0);

    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === "config") {
        this.R = m.R;
        this.chunk = m.chunk;
        this.fadeStep = 1 / Math.max(1, Math.round(0.01 * sampleRate));
        this.rampStep = 1 / Math.round(0.02 * sampleRate);
        this.resetChunk();
      } else if (m.type === "mode") {
        this.mode = m.mode;
      } else if (m.type === "block") {
        for (let i = 0; i < m.u.length; i++) {
          const n = m.start + i;
          if (n < this.nextFrame) { this.late++; continue; }
          const j = n & (RING - 1);
          this.outRing[j] = m.u[i];
          this.cRing[j] = m.c[i];
          this.onTime++;
        }
      } else if (m.type === "model") {
        this.prev = this.cur;
        this.cur = m.model;
        this.fade = 0;
      } else if (m.type === "enable") {
        this.on = m.on;
      } else if (m.type === "probe") {
        if (m.table) this.probe = m.table;
        this.probeOn = !!m.on && !!this.probe;
      } else if (m.type === "R") {
        this.R = m.R;
      } else if (m.type === "band") {
        this.bandFreqs = m.freqs.slice(0, 3);
        this.lv.restart = true;
      } else if (m.type === "trim") {
        this.dt = m.dtMs / 1000;
        this.gain = 10 ** (m.gainDb / 20);
      }
    };
  }

  resetChunk() {
    this.buf = new Float32Array(this.chunk);
    this.pos = 0;
    this.startFrame = -1;
  }

  /** 소리 크기 측정 구간 시작 (n: 첫 프레임). 진동수마다 cos/sin 회전자를 정확한 위상에서 시작 */
  resetLevel(n) {
    this.lv = {
      start: n, count: 0, mic: 0, out: 0, xhat: 0, clips: 0, restart: false,
      osc: this.bandFreqs.map((f) => {
        const w = (2 * Math.PI * f) / sampleRate;
        return { c: Math.cos(w * n), s: Math.sin(w * n), cd: Math.cos(w), sd: Math.sin(w), rm: 0, im: 0, rx: 0, ix: 0 };
      }),
    };
  }

  finishLevel() {
    const L = this.lv;
    const N = L.count;
    let bandMic = 0, bandX = 0;
    for (const o of L.osc) {
      // 진폭 A 인 사인파의 평균 제곱 = A²/2 = 2·|X|², X = (1/N)·Σ x·e^{-jωn}
      bandMic += (2 * (o.rm * o.rm + o.im * o.im)) / (N * N);
      bandX += (2 * (o.rx * o.rx + o.ix * o.ix)) / (N * N);
    }
    this.pendingLevel = {
      start: L.start, frames: N,
      micMs: L.mic / N, outMs: L.out / N, xhatMs: L.xhat / N, clips: L.clips,
      bandFreqs: this.bandFreqs, bandMicMs: L.osc.length ? bandMic : null, bandNoiseMs: L.osc.length ? bandX : null,
      on: this.on && this.ramp >= 1,
    };
  }

  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0];
    const out = outputs[0];
    const frames = out[0].length;
    const sr = sampleRate;
    const a = Math.exp((-2 * Math.PI * 150) / sr); // 150Hz 고역통과 (소리 크기 측정용)

    for (let i = 0; i < frames; i++) {
      const n = currentFrame + i;
      const mic = input ? input[i] : 0;

      // 마이크에서 내 반대파 빼기 → 원래 소음 복원
      const idx = n & (RING - 1);
      const c = this.contrib[idx];
      this.contrib[idx] = 0;
      const xhat = mic - c;

      // 켜기/끄기 램프
      if (this.on && this.ramp < 1) this.ramp = Math.min(1, this.ramp + this.rampStep);
      if (!this.on && this.ramp > 0) this.ramp = Math.max(0, this.ramp - this.rampStep);

      // B: 예약된 출력 꺼내기 (켜짐 여부와 상관없이 지난 값은 지움)
      const bu = this.outRing[idx];
      const bc = this.cRing[idx];
      this.outRing[idx] = 0;
      this.cRing[idx] = 0;

      let u = 0;
      if (this.ramp > 0 && this.mode === "block") {
        const g = this.ramp * this.gain;
        u = g * bu;
        if (u > 0.95) { u = 0.95; this.lv.clips++; }
        if (u < -0.95) { u = -0.95; this.lv.clips++; }
        this.contrib[(n + this.R) & (RING - 1)] += g * bc;
      } else if (this.ramp > 0) {
        const [u1, c1] = synth(this.cur, n, sr, this.dt, this.R);
        let uu = u1, cc = c1;
        if (this.fade < 1) {
          const [u0, c0] = synth(this.prev, n, sr, this.dt, this.R);
          uu = this.fade * u1 + (1 - this.fade) * u0;
          cc = this.fade * c1 + (1 - this.fade) * c0;
        }
        const g = this.ramp * this.gain;
        u = g * uu;
        if (u > 0.95) { u = 0.95; this.lv.clips++; }
        if (u < -0.95) { u = -0.95; this.lv.clips++; }
        this.contrib[(n + this.R) & (RING - 1)] += g * cc;
      }
      if (this.fade < 1) this.fade = Math.min(1, this.fade + this.fadeStep);

      // 측정 잡음은 상쇄 ON/OFF 와 상관없이 계속 (경로를 계속 추적하기 위해)
      if (this.probeOn) {
        const N = this.probe.length;
        u += this.probe[((n % N) + N) % N];
      }
      for (const ch of out) ch[i] = u;

      // 소리 크기: 전체(150Hz 고역통과 후) + 진동수 대역
      const y = a * (this.hp.y + mic - this.hp.x);
      this.hp.x = mic;
      this.hp.y = y;
      const L = this.lv;
      L.mic += y * y;
      L.out += u * u;
      L.xhat += xhat * xhat;
      for (const o of L.osc) {
        o.rm += mic * o.c; o.im += mic * o.s;
        o.rx += xhat * o.c; o.ix += xhat * o.s;
        const c = o.c * o.cd - o.s * o.sd;
        o.s = o.s * o.cd + o.c * o.sd;
        o.c = c;
      }
      L.count++;
      if (L.count >= LEVEL_FRAMES || L.restart) {
        if (!L.restart) this.finishLevel();
        this.resetLevel(n + 1);
      }

      if (this.startFrame < 0) this.startFrame = n;
      this.buf[this.pos++] = xhat;
      if (this.pos === this.chunk) {
        const N = this.chunk;
        this.port.postMessage({
          type: "chunk", start: this.startFrame, xhat: this.buf, frames: N,
          level: this.pendingLevel, onTime: this.onTime, late: this.late,
        }, [this.buf.buffer]);
        this.pendingLevel = null;
        this.onTime = 0;
        this.late = 0;
        this.resetChunk();
      }
    }
    this.nextFrame = currentFrame + frames;
    return true;
  }
}

registerProcessor("anc-processor", AncProcessor);
