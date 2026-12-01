// 실시간 상쇄 제어 (메인 스레드)
//  워클릿이 보낸 "원래 소음" 조각을 모아 예측하고 반대파 정보를 워클릿으로 보낸다.
//   A: FFT 사인파 모델 → 워클릿이 샘플마다 합성 (경로 보정은 진동수 성분별)
//   B: AI Hybrid(90ms) 블록 예측 → 워클릿이 정해진 프레임에 재생

import { fitSineModel } from "../fftPredictor.js";
import { HybridBlockMode } from "./hybridMode.js";
import { makeComponents, makePath } from "./path.js";
import { PathTracker, TRACK, makeProbe } from "./pathTracker.js";
import { FrameRing, decimateWindow, lowpassTaps, sineConfig } from "./resample.js";

export const SETTINGS = {
  chunkA: 1024,           // A: 워클릿 → 메인 전송 단위 (48kHz 에서 약 21ms)
  chunkB: 128,            // B: 지연을 줄이려고 오디오 처리 단위마다 전송 (약 2.7ms)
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
    this.calib = { R: calib.R, path: this.path };
    this.onUpdate = onUpdate;
    this.ring = new FrameRing(1 << 16); // 경로 추적용 (probe 포함). 한 주기(32768프레임)를 통째로 읽으므로 넉넉히
    this.clean = new FrameRing(1 << 15); // 예측용 (마이크에 도착한 probe 를 뺀 원래 소음)
    this.probeMic = null;               // 마이크에 도착하는 probe 한 주기
    this.lpA = lowpassTaps(this.fs);
    this.lpB = lowpassTaps(this.fs, 3400, 47); // B 는 지연을 줄이려고 짧은 필터
    this.cfg8k = sineConfig();
    this.mode = "A";
    this.enabled = false;
    this.dtMs = 0;
    this.trim = { dtMs: 0, gainDb: 0 };   // 실험용 (시간 오차·출력 세기 실험)
    this.target = { dtMs: 0, gainDb: 0 }; // 상쇄 위치 옮기기 (측정기 위치)
    this.listeners = new Set();
    this.state = { freqs: [], fitError: null, blocked: "준비 중", computeMs: 0, limited: 0, backtest: null };
    this.pending = [];   // A: 아직 채점하지 않은 과거 예측
    this.backtest = 1;   // A: 최근 예측 오차 (지수 평균) — 처음엔 차단 상태로 시작
    this.noiseHist = []; // 최근 원래 소음 크기 (B 입력 배율용)
    this.hybrid = null;
    this.busy = false;
    this.timing = { onTime: 0, late: 0 };
    this.bandFreqs = [];
    this.bandLocked = false;
    this.trackTick = 0;
    this.probe = makeProbe(this.fs);
    this.tracker = new PathTracker(this.probe, this.ring);
    this.tracking = false;
    this.track = null; // 최근 추적 결과 { delayMs, quality, usedAt, ... }
  }

  // ------------------------------------------------------------------
  // 실시간 경로 추적
  // ------------------------------------------------------------------
  /** 켜면 측정 잡음을 내보내며 경로를 계속 갱신, 끄면 보정 때 경로로 되돌림 */
  setTracking(on) {
    this.tracking = on;
    this.tracker.reset();
    this.track = null;
    this.probeMic = null;
    if (!on) this.applyPath(this.calib.path, this.calib.R);
    this.node?.port.postMessage({ type: "probe", on });
  }

  applyPath(path, R) {
    this.path = path;
    if (R !== this.R) {
      this.R = R;
      this.node?.port.postMessage({ type: "R", R });
    }
  }

  pollTracker() {
    if (!this.tracking) return;
    const est = this.tracker.poll(this.bandFreqs);
    if (!est) return;
    const ok = est.quality >= TRACK.minQuality;
    if (ok) {
      this.applyPath(est, Math.round(est.R));
      this.probeMic = est.probeAtMic();
    }
    this.track = { delayMs: est.delayMs, quality: est.quality, periods: est.periods, applied: ok, jumped: !!est.jumped, at: performance.now() };
  }

  // ------------------------------------------------------------------
  // 소리 크기를 잴 진동수 대역 (소음의 주 진동수 최대 3개)
  // ------------------------------------------------------------------
  updateBand(freqs) {
    if (this.bandLocked || !freqs.length) return;
    const next = freqs.slice(0, 3).map((f) => Math.round(f * 10) / 10);
    const same = next.length === this.bandFreqs.length && next.every((f, i) => Math.abs(f - this.bandFreqs[i]) < 2);
    if (same) return;
    this.bandFreqs = next;
    this.node?.port.postMessage({ type: "band", freqs: next });
  }

  /** 실험 동안 측정 진동수 고정 (OFF·ON 을 같은 기준으로 비교) */
  lockBand() { this.bandLocked = true; return this.bandFreqs; }
  unlockBand() { this.bandLocked = false; }

  /** B 를 끈 동안 진동수 추적 (A 는 예측 과정에서 자동으로 추적) */
  trackFreqs() {
    if (++this.trackTick % 8 !== 0) return;
    const win = decimateWindow(this.clean, this.fs, this.lpA);
    if (!win) return;
    let ms = 0;
    for (const v of win.x) ms += v * v;
    if (toDb(ms / win.x.length) < SETTINGS.minLevelDb) return;
    this.updateBand(fitSineModel(win.x, this.cfg8k).freqs);
  }

  /** @param ort onnxruntime-web (없으면 B 모드 사용 불가) */
  async start(ort) {
    await this.ctx.audioWorklet.addModule(new URL("./anc-worklet.js", import.meta.url));
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "anc-processor", {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    });
    this.node.port.onmessage = (e) => e.data.type === "chunk" && this.onChunk(e.data);
    this.source.connect(this.node);
    this.node.connect(this.ctx.destination);
    this.sendConfig();
    this.node.port.postMessage({ type: "probe", table: this.probe.table, on: false });
    if (ort) this.hybrid = await HybridBlockMode.create(ort);
  }

  sendConfig() {
    const chunk = this.mode === "B" ? SETTINGS.chunkB : SETTINGS.chunkA;
    this.node.port.postMessage({ type: "config", R: this.R, chunk });
    this.node.port.postMessage({ type: "mode", mode: this.mode === "B" ? "block" : "sine" });
  }

  stop() {
    this.setEnabled(false);
    this.source?.disconnect();
    this.node?.disconnect();
  }

  setMode(mode) {
    if (mode === "B" && !this.hybrid) throw new Error("AI 모델을 아직 불러오지 못했습니다.");
    if (mode === this.mode) return;
    this.mode = mode;
    this.hybrid?.reset();
    this.timing = { onTime: 0, late: 0 };
    this.sendConfig();
    if (this.enabled) this.prepareB();
  }

  setEnabled(on) {
    this.enabled = on;
    if (on) this.prepareB();
    this.node?.port.postMessage({ type: "enable", on });
  }

  /** B: 켜기 직전 약 0.25초의 원래 소음 크기로 입력 배율 고정 */
  prepareB() {
    if (this.mode !== "B" || !this.hybrid) return;
    this.hybrid.reset();
    const recent = this.noiseHist.slice(-12);
    const ms = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : 1e-6;
    this.hybrid.setInputGainFrom(ms);
    this.timing = { onTime: 0, late: 0 };
  }

  /** 실험용 시간·크기 조정 (실험마다 바뀜) */
  setTrim(dtMs, gainDb) {
    this.trim = { dtMs, gainDb };
    this.sendTrim();
  }

  /** 상쇄 위치 옮기기용 시간·크기 조정 (실험과 별개로 유지) */
  setTarget(dtMs, gainDb) {
    this.target = { dtMs, gainDb };
    this.sendTrim();
  }

  /** 워클릿에는 두 조정의 합을 보낸다 */
  sendTrim() {
    const dtMs = this.trim.dtMs + this.target.dtMs;
    const gainDb = this.trim.gainDb + this.target.gainDb;
    this.dtMs = dtMs;
    this.node?.port.postMessage({ type: "trim", dtMs, gainDb });
  }

  /** 소리 크기 리스너 (실험 측정용, 약 21ms 마다) */
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onChunk(msg) {
    this.ring.push(msg.start, msg.xhat);
    this.pollTracker();
    if (this.tracking && this.probeMic) {
      const N = this.probeMic.length;
      const x = new Float32Array(msg.xhat.length);
      for (let i = 0; i < x.length; i++) x[i] = msg.xhat[i] - this.probeMic[(msg.start + i) % N];
      this.clean.push(msg.start, x);
    } else {
      this.clean.push(msg.start, msg.xhat);
    }
    this.timing.onTime += msg.onTime;
    this.timing.late += msg.late;

    if (this.mode === "B") {
      this.scheduleBlock();
      if (!this.enabled) this.trackFreqs();
    } else {
      this.predictSine();
    }

    // 소리 크기 (워클릿이 1024프레임마다 계산). 진동수 대역 값이 있으면 그것을 기본으로 사용
    const L = msg.level;
    if (!L) return;
    const band = L.bandMicMs != null;
    const level = {
      micMs: band ? L.bandMicMs : L.micMs,
      noiseMs: band ? L.bandNoiseMs : L.xhatMs,
      micDb: toDb(band ? L.bandMicMs : L.micMs),
      noiseDb: toDb(band ? L.bandNoiseMs : L.xhatMs),
      wideMicDb: toDb(L.micMs),
      outDb: toDb(L.outMs),
      band, bandFreqs: L.bandFreqs,
      clips: L.clips, on: L.on, frame: L.start,
    };
    if (!this.enabled) {
      this.noiseHist.push(L.xhatMs);
      if (this.noiseHist.length > 50) this.noiseHist.shift();
    }
    for (const fn of this.listeners) fn(level);
    this.onUpdate(level, this.statusSummary());
  }

  statusSummary() {
    const t = this.timing;
    const total = t.onTime + t.late;
    return {
      ...this.state,
      mode: this.mode,
      tracking: this.tracking,
      track: this.track,
      calibDelayMs: (1000 * this.calib.R) / this.fs,
      hybrid: this.mode === "B" && this.hybrid ? this.hybrid.summary() : null,
      onTimePct: total ? (100 * t.onTime) / total : null,
    };
  }

  // ------------------------------------------------------------------
  // B: AI Hybrid 블록 예측 (한 번에 하나씩, 밀리면 건너뜀)
  // ------------------------------------------------------------------
  /** 대기 중인 마이크 조각을 먼저 다 받은 뒤(setTimeout 0) 최신 데이터로 계산 */
  scheduleBlock() {
    if (this.busy || this.scheduled || !this.enabled) return;
    this.scheduled = true;
    setTimeout(() => { this.scheduled = false; this.runBlock(); }, 0);
  }

  async runBlock() {
    if (this.busy || !this.enabled || !this.hybrid) return;
    this.busy = true;
    try {
      const env = { ring: this.clean, fs: this.fs, lp: this.lpB, path: this.path, R: this.R, dtMs: this.dtMs };
      const block = await this.hybrid.step(env);
      if (block) this.node.port.postMessage({ type: "block", ...block }, [block.u.buffer, block.c.buffer]);
      const h = this.hybrid.summary();
      this.state = { ...this.state, blocked: "", computeMs: h.computeMedian, freqs: h.lastF ? [h.lastF] : [] };
    } catch (err) {
      console.error(err);
    }
    this.busy = false;
    // 다음 블록은 다음 마이크 조각이 도착했을 때 시작한다.
    // (계산 중 쌓인 조각을 먼저 처리해야 최신 데이터로 예측하고, 밀린 블록을 건너뛸 수 있음)
  }

  // ------------------------------------------------------------------
  // A: FFT 사인파 모델
  // ------------------------------------------------------------------

  /**
   * 예측 채점: R 프레임 뒤(반대파가 마이크에 도착하는 시점)를 예측했던 과거 모델을
   * 그 구간의 실제 소음(복원값)과 비교 → 오차 비율을 지수 평균
   */
  scorePast() {
    const L = SETTINGS.chunkA;
    while (this.pending.length) {
      const m = this.pending[0];
      const from = Math.ceil(m.N0 + this.R);
      if (from + L > this.clean.last) break;
      this.pending.shift();
      if (from < this.clean.last - this.clean.size + 1) continue;

      let err = 0, pow = 0;
      for (let n = from; n < from + L; n += 4) {
        const t = (n - m.N0) / this.fs;
        let p = 0;
        for (let i = 0; i < m.freqs.length; i++) {
          const w = 2 * Math.PI * m.freqs[i] * t;
          p += m.coef[2 * i] * Math.sin(w) + m.coef[2 * i + 1] * Math.cos(w);
        }
        const x = this.clean.at(n);
        err += (x - p) ** 2;
        pow += x * x;
      }
      const e = m.freqs.length ? err / (pow + 1e-20) : 1;
      this.backtest = 0.7 * this.backtest + 0.3 * Math.min(e, 4);
    }
  }

  predictSine() {
    const t0 = performance.now();
    const win = decimateWindow(this.clean, this.fs, this.lpA);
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
      this.updateBand(model.freqs);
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
