// 실시간 상쇄 제어 (메인 스레드)
//  워클릿이 보낸 "원래 소음" 조각을 모아 8kHz window 로 만들고,
//  FFT 사인파 모델을 찾아 경로 보정값과 함께 워클릿으로 보낸다.

import { fitSineModel } from "../fftPredictor.js";
import { makeComponents, makePath } from "./path.js";
import { FrameRing, decimateWindow, lowpassTaps, sineConfig } from "./resample.js";

export const SETTINGS = {
  chunk: 1024,            // 워클릿 → 메인 전송 단위 (48kHz 에서 약 21ms)
  minLevelDb: -60,        // 이보다 작은 소음에는 반대파를 내지 않음
  maxFitError: 0.2,       // 과거 적합 오차가 크면 (예측 불가 소음) 출력 차단 — 인수인계 문서 Guarded FM 기준과 같음
  maxGainDb: 30,          // 스피커가 약한 진동수 보정 한도
  maxBacktestErr: 0.5,    // 최근 예측의 실제 오차(에너지 비)가 이보다 크면 출력 차단 (= 3dB 미만 상쇄)
};

const toDb = (ms) => 10 * Math.log10(ms + 1e-20);

export class AncController {
  /**
   * @param calib 2단계 분석 결과 { R: 왕복 지연(프레임), h: 임펄스 응답 }
   */
  constructor(ctx, stream, calib, onUpdate = () => {}) {
    this.ctx = ctx;
    this.stream = stream;
    this.fs = ctx.sampleRate;
    this.R = calib.R;
    this.path = makePath(calib.h, this.fs);
    this.onUpdate = onUpdate;
    this.ring = new FrameRing(1 << 15);
    this.lp = lowpassTaps(this.fs);
    this.cfg8k = sineConfig();
    this.enabled = false;
    this.listeners = new Set();
    this.state = { freqs: [], fitError: null, blocked: "준비 중", computeMs: 0, limited: 0, backtest: null };
    this.pending = [];   // 아직 채점하지 않은 과거 예측
    this.backtest = 1;   // 최근 예측 오차 (지수 평균) — 처음엔 차단 상태로 시작
  }

  /**
   * 예측 채점: R 프레임 뒤(반대파가 마이크에 도착하는 시점)를 예측했던 과거 모델을
   * 그 구간의 실제 소음(복원값)과 비교 → 오차 비율을 지수 평균
   */
  scorePast() {
    const L = SETTINGS.chunk;
    while (this.pending.length) {
      const m = this.pending[0];
      const from = Math.ceil(m.N0 + this.R);
      if (from + L > this.ring.last) break;
      this.pending.shift();
      if (from < this.ring.last - this.ring.size + 1) continue;

      let err = 0, pow = 0;
      for (let n = from; n < from + L; n += 4) {
        const t = (n - m.N0) / this.fs;
        let p = 0;
        for (let i = 0; i < m.freqs.length; i++) {
          const w = 2 * Math.PI * m.freqs[i] * t;
          p += m.coef[2 * i] * Math.sin(w) + m.coef[2 * i + 1] * Math.cos(w);
        }
        const x = this.ring.at(n);
        err += (x - p) ** 2;
        pow += x * x;
      }
      const e = m.freqs.length ? err / (pow + 1e-20) : 1;
      this.backtest = 0.7 * this.backtest + 0.3 * Math.min(e, 4);
    }
  }

  async start() {
    await this.ctx.audioWorklet.addModule(new URL("./anc-worklet.js", import.meta.url));
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "anc-processor", {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    });
    this.node.port.postMessage({ type: "config", R: this.R, chunk: SETTINGS.chunk });
    this.node.port.onmessage = (e) => e.data.type === "chunk" && this.onChunk(e.data);
    this.source.connect(this.node);
    this.node.connect(this.ctx.destination);
  }

  stop() {
    this.setEnabled(false);
    this.source?.disconnect();
    this.node?.disconnect();
  }

  setEnabled(on) {
    this.enabled = on;
    this.node?.port.postMessage({ type: "enable", on });
  }

  setTrim(dtMs, gainDb) {
    this.node?.port.postMessage({ type: "trim", dtMs, gainDb });
  }

  /** 조각마다 호출되는 리스너 (실험 측정용) */
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onChunk(msg) {
    this.ring.push(msg.start, msg.xhat);
    const level = {
      micDb: toDb(msg.micMs), outDb: toDb(msg.outMs), noiseDb: toDb(msg.xhatMs),
      micMs: msg.micMs, clips: msg.clips, on: msg.on, frame: msg.start,
    };
    this.predict();
    for (const fn of this.listeners) fn(level);
    this.onUpdate(level, this.state);
  }

  predict() {
    const t0 = performance.now();
    const win = decimateWindow(this.ring, this.fs, this.lp);
    if (!win) return;

    let rms = 0;
    for (const v of win.x) rms += v * v;
    const levelDb = toDb(rms / win.x.length);

    this.scorePast();

    let comps = [];
    let blocked = "";
    let fitError = null;
    let freqs = [];
    if (levelDb < SETTINGS.minLevelDb) {
      blocked = "소음이 너무 작음";
    } else {
      const model = fitSineModel(win.x, this.cfg8k);
      fitError = model.fitError;
      freqs = model.freqs;
      if (model.freqs.length) this.pending.push({ N0: win.N0, freqs: model.freqs, coef: model.coef });
      if (model.freqs.length === 0) blocked = "주기 성분 없음";
      else if (model.fitError > SETTINGS.maxFitError) blocked = "예측 불가 (적합 오차 큼)";
      else if (this.backtest > SETTINGS.maxBacktestErr) blocked = "예측 불가 (최근 예측이 빗나감)";
      else comps = makeComponents(model, this.path, SETTINGS.maxGainDb);
    }

    this.node.port.postMessage({ type: "model", model: { N0: win.N0, comps } });
    this.state = {
      freqs, fitError, blocked, levelDb,
      computeMs: performance.now() - t0,
      limited: comps.filter((c) => c.limited).length,
      backtest: this.backtest,
    };
  }
}
