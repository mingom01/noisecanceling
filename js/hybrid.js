// Hybrid V3.1 추론 엔진
//  전문가 4개 [FFT, TCN V2, Improved FM, Zero] → 33개 특징 → Gating 가중치
//  → 가중합 → Zero 가중치 ≥ threshold 이면 출력 차단(Hard Gating)
//  ※ 차단하지 않을 때도 4개 가중치를 그대로 사용 (재정규화하지 않음)

import { makeConfig } from "./config.js";
import { extractFeatures, standardize } from "./features.js";
import { predictFFT } from "./fftPredictor.js";
import { makeFMBank, predictFM } from "./fmPredictor.js";

export class HybridEngine {
  /**
   * @param ort      onnxruntime 모듈 (브라우저: onnxruntime-web, Node: onnxruntime-node)
   * @param params   params.json 내용
   * @param tcnPath  tcn.onnx 경로/URL
   * @param gatePath gating.onnx 경로/URL
   */
  static async create(ort, params, tcnPath, gatePath) {
    const engine = new HybridEngine();
    engine.ort = ort;
    engine.cfg = makeConfig(params);
    engine.bank = makeFMBank(engine.cfg);
    engine.tcn = await ort.InferenceSession.create(tcnPath);
    engine.gate = await ort.InferenceSession.create(gatePath);
    return engine;
  }

  /** windows: Float32Array(1024) 배열 → TCN 예측 배열 (배치 추론) */
  async runTCN(windows) {
    const L = this.cfg.inputLength;
    const M = this.cfg.outputLength;
    const data = new Float32Array(windows.length * L);
    windows.forEach((w, i) => data.set(w, i * L));
    const input = new this.ort.Tensor("float32", data, [windows.length, 1, L]);
    const out = (await this.tcn.run({ x: input })).y.data;
    return windows.map((_, i) => out.slice(i * M, (i + 1) * M));
  }

  async runGate(featureRows) {
    const data = new Float32Array(featureRows.length * 33);
    featureRows.forEach((f, i) => data.set(f, i * 33));
    const input = new this.ort.Tensor("float32", data, [featureRows.length, 33]);
    const out = (await this.gate.run({ features: input })).weights.data;
    return featureRows.map((_, i) => out.slice(i * 4, (i + 1) * 4));
  }

  /**
   * 여러 window 를 한 번에 처리
   * @param windows Float32Array(1024) 배열 (과거 관측 파형)
   * @returns 각 window 의 결과 { fft, tcn, fm, fftError, fmError, features, weights, blocked, final }
   */
  async process(windows) {
    const cfg = this.cfg;
    const M = cfg.outputLength;
    const tcnPreds = await this.runTCN(windows);

    const partial = windows.map((w32, i) => {
      const x = Float64Array.from(w32);
      const fft = predictFFT(x, cfg);
      const fm = predictFM(x, cfg, this.bank);
      const tcn = Float64Array.from(tcnPreds[i]);
      const preds = [fft.pred, tcn, fm.pred, new Float64Array(M)];
      const features = extractFeatures(x, preds, fft.fitError, fm.fitError, cfg);
      return { preds, fft, fm, features, featuresStd: standardize(features, cfg) };
    });

    const weightsAll = await this.runGate(partial.map((p) => p.featuresStd));

    return partial.map((p, i) => {
      const w = weightsAll[i];
      const blocked = w[3] >= cfg.threshold;
      const hybrid = new Float64Array(M);
      for (let k = 0; k < M; k++) {
        let s = 0;
        for (let e = 0; e < 4; e++) s = Math.fround(s + Math.fround(w[e] * Math.fround(p.preds[e][k])));
        hybrid[k] = s;
      }
      return {
        fft: p.fft.pred, fftError: p.fft.fitError, fftFreqs: p.fft.freqs,
        tcn: p.preds[1],
        fm: p.fm.pred, fmError: p.fm.fitError,
        features: p.features, featuresStd: p.featuresStd,
        weights: w, blocked,
        hybrid,
        final: blocked ? new Float64Array(M) : hybrid,
      };
    });
  }
}
