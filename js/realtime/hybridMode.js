// B 모드: AI Hybrid V3.1 (delay 90ms 재학습 모델) 블록 예측
//
//  8ms 마다 1024샘플(8kHz) window 를 만들어 Hybrid 로 "90ms 뒤 8ms(64샘플)" 를 예측하고,
//  그 구간을 마이크에서 상쇄하도록 스피커 출력 블록을 만든다.
//
//  · 블록 타일링: window 끝(N0)을 정확히 블록 길이씩 옮겨 예측 구간이 빈틈없이 이어지게 함
//  · 입력 배율: 마이크 소리는 학습 데이터보다 훨씬 작으므로 상쇄를 켤 때 한 번 정한 고정 배율로 키움
//               (window 마다 따로 정규화하지 않음 — 인수인계 문서 16.2절)
//  · 스피커 보정: 블록의 주된 진동수 f 에서 경로 응답 H(f) 의 크기로 나누고, 위상 지연만큼 앞당겨 출력
//                (단일 진동수 소음에는 정확, 여러 진동수가 섞이면 근사)

import { HybridEngine } from "../hybrid.js";
import { decimateWindow } from "./resample.js";

export const HYBRID = {
  base: "model/d720/",
  targetRms: 0.25,       // 입력 배율을 정할 때 맞출 크기 (학습 데이터 정현파 RMS 평균 정도)
  maxInputGain: 3000,
  maxGainDb: 30,
};

/** Catmull-Rom 3차 보간 (인덱스는 블록 안으로 제한) */
function cubic(p, s) {
  const n = p.length;
  const i = Math.floor(s);
  const t = s - i;
  const at = (k) => p[Math.min(n - 1, Math.max(0, k))];
  const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
  return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
}

/** 위상 지연(초): R 근처에서 경로 위상 β 와 맞는 값 */
function phaseDelay(f, beta, approxSec) {
  const T = 1 / f;
  let d = -beta / (2 * Math.PI * f) - approxSec;
  d -= T * Math.round(d / T);
  return approxSec + d;
}

export class HybridBlockMode {
  static async create(ort) {
    const params = await (await fetch(HYBRID.base + "params.json")).json();
    const engine = await HybridEngine.create(ort, params, HYBRID.base + "tcn.onnx", HYBRID.base + "gating.onnx");
    return new HybridBlockMode(engine);
  }

  constructor(engine) {
    this.engine = engine;
    this.horizonSec = engine.cfg.delayLength / engine.cfg.fs; // 0.09
    this.reset();
  }

  reset() {
    this.anchor = null;
    this.lastN0 = null;
    this.nextN0 = null;
    this.inputGain = null;
    this.stats = { blocks: 0, blocked: 0, skipped: 0, noFreq: 0, computeMs: [], weights: [0, 0, 0, 0], lastF: null, limited: false };
  }

  /** 상쇄를 켜기 직전의 원래 소음 크기(평균 제곱)로 고정 입력 배율 결정 */
  setInputGainFrom(meanSquare) {
    const rms = Math.sqrt(meanSquare);
    this.inputGain = Math.min(HYBRID.maxInputGain, Math.max(1, HYBRID.targetRms / (rms + 1e-12)));
    return this.inputGain;
  }

  /**
   * 다음 블록을 계산할 수 있으면 계산해서 출력 블록을 돌려줌 (아니면 null)
   * @param env { ring, fs, lp, path, R(정수 프레임), dtMs }
   */
  async step(env) {
    const { ring, fs, lp, path, R, dtMs } = env;
    const r = fs / 8000;
    const blockFrames = this.engine.cfg.outputLength * r;
    const latestN0 = ring.last - lp.half - 1 + r;

    // 블록 경계: 처음 위치(anchor)에서 blockFrames 간격. 지금 데이터로 만들 수 있는 가장 최근 블록을 계산하고
    // 그 사이 블록(계산이 밀려서 이미 늦은 것)은 건너뜀
    if (this.anchor == null) { this.anchor = latestN0; this.lastN0 = latestN0 - blockFrames; }
    const target = this.anchor + Math.floor((latestN0 - this.anchor) / blockFrames) * blockFrames;
    if (target <= this.lastN0 + 1e-6) return null; // 새 블록 없음
    this.stats.skipped += Math.round((target - this.lastN0) / blockFrames) - 1;
    this.lastN0 = target;
    this.nextN0 = target + blockFrames;

    const win = decimateWindow(ring, fs, lp, 1024, 8000, target - r);
    if (!win || this.inputGain == null) return null;

    const t0 = performance.now();
    const G = this.inputGain;
    const [res] = await this.engine.process([Float32Array.from(win.x, (v) => v * G)]);
    const ms = performance.now() - t0;

    const s = this.stats;
    s.blocks++;
    s.computeMs.push(ms);
    if (s.computeMs.length > 200) s.computeMs.shift();
    for (let e = 0; e < 4; e++) s.weights[e] = 0.9 * s.weights[e] + 0.1 * res.weights[e];
    if (res.blocked) { s.blocked++; return null; }

    const f = res.fftFreqs?.[0];
    if (!f) { s.noFreq++; return null; }
    s.lastF = f;

    // 경로 보정값
    const { mag, phase } = path.response(f);
    const gMax = 10 ** (HYBRID.maxGainDb / 20);
    const g = Math.min(1 / Math.max(mag, 1e-9), gMax);
    const k = g * mag;
    s.limited = g >= gMax;
    const tauF = phaseDelay(f, phase, R / fs) * fs; // 출력 → 마이크 위상 지연 (프레임)
    const dtF = (dtMs / 1000) * fs;

    // 예측 구간: 마이크 프레임 M0 부터 blockFrames 길이 (8kHz 샘플 위치 s = (m − M0)/r, −0.5 ≤ s < 63.5)
    const p = res.final.map((v) => v / G);
    const M0 = win.N0 + this.horizonSec * fs;
    const pAt = (m) => cubic(p, (m - M0) / r);
    const first = Math.ceil(M0 - 0.5 * r - tauF + dtF);
    const last = Math.ceil(M0 + (p.length - 0.5) * r - tauF + dtF);

    const u = new Float32Array(last - first);
    const c = new Float32Array(last - first);
    for (let i = 0; i < u.length; i++) {
      const n = first + i;
      u[i] = -g * pAt(n + tauF - dtF);  // 출력
      c[i] = -k * pAt(n + R - dtF);     // R 프레임 뒤 마이크에 도착할 반대파 (피드백 제거용)
    }
    return { start: first, u, c };
  }

  summary() {
    const s = this.stats;
    const sorted = [...s.computeMs].sort((a, b) => a - b);
    const q = (x) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(x * sorted.length))] : NaN);
    return {
      blocks: s.blocks,
      blockedPct: s.blocks ? (100 * s.blocked) / s.blocks : 0,
      skipped: s.skipped,
      computeMedian: q(0.5),
      computeP90: q(0.9),
      weights: s.weights,
      lastF: s.lastF,
      inputGain: this.inputGain,
      limited: s.limited,
    };
  }
}
