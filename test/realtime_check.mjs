// 3단계 실시간 엔진 검증 (브라우저 없이 수식 확인)
//  1) 48kHz → 8kHz 변환 + 사인파 모델이 미래 시각을 정확히 예측하는지 (시간 기준 N0 포함)
//  2) 경로 응답 H(f) 의 크기·위상이 순수 지연 + 이득과 일치하는지
//  3) 워클릿과 같은 합성식으로 낸 반대파가 경로를 거쳐 소음을 상쇄하는지
// 사용법: node realtime_check.mjs

import { fitSineModel } from "../js/fftPredictor.js";
import { makeComponents, makePath } from "../js/realtime/path.js";
import { FrameRing, decimateWindow, lowpassTaps, sineConfig } from "../js/realtime/resample.js";

let fail = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? "통과" : "실패"}  ${name}  ${detail}`);
  if (!ok) fail++;
};

const fs = 48000;
const noise = (n) => 0.03 * Math.sin(2 * Math.PI * 523.3 * n / fs + 0.4) + 0.02 * Math.cos(2 * Math.PI * 811.7 * n / fs + 1.1);

// 1) 리샘플 + 미래 예측
{
  const ring = new FrameRing(1 << 15);
  const start = 1_000_000; // 큰 프레임 번호에서도 맞는지
  const len = 9000;
  ring.push(start, Float32Array.from({ length: len }, (_, i) => noise(start + i)));
  const win = decimateWindow(ring, fs, lowpassTaps(fs));
  const model = fitSineModel(win.x, sineConfig());
  let err = 0, pow = 0;
  for (let n = start + len; n < start + len + 0.15 * fs; n++) { // 150ms 앞까지
    const t = (n - win.N0) / fs;
    let p = 0;
    model.freqs.forEach((f, i) => { p += model.coef[2 * i] * Math.sin(2 * Math.PI * f * t) + model.coef[2 * i + 1] * Math.cos(2 * Math.PI * f * t); });
    err += (noise(n) - p) ** 2;
    pow += noise(n) ** 2;
  }
  const db = 10 * Math.log10(pow / err);
  check("48k→8k 변환 + 150ms 앞 예측", db > 40, `예측 정확도 ${db.toFixed(1)} dB, 찾은 주파수 ${model.freqs.map((f) => f.toFixed(2)).join(", ")}`);
}

// 2) 경로 응답
const R = 4114; // 85.7ms
const gain = 0.08;
const h = new Float32Array(R + 200);
h[R] = gain;
const path = makePath(h, fs);
{
  const f = 700;
  const { mag, phase } = path.response(f);
  const expect = Math.atan2(Math.sin(-2 * Math.PI * f * R / fs), Math.cos(-2 * Math.PI * f * R / fs));
  check("경로 응답 H(f)", Math.abs(mag - gain) < 1e-6 && Math.abs(phase - expect) < 1e-6,
    `|H|=${mag.toFixed(4)} (정답 ${gain}), 위상 ${phase.toFixed(4)} (정답 ${expect.toFixed(4)})`);
}

// 3) 합성식(워클릿과 동일)으로 반대파 → 경로 → 소음과 합침
{
  const ring = new FrameRing(1 << 15);
  const start = 2_000_000;
  ring.push(start, Float32Array.from({ length: 9000 }, (_, i) => noise(start + i)));
  const win = decimateWindow(ring, fs, lowpassTaps(fs));
  const comps = makeComponents(fitSineModel(win.x, sineConfig()), path);
  const synthU = (n) => comps.reduce((u, p) => u - p.g * p.M * Math.cos(p.w * (n - win.N0) / fs - p.alpha - p.beta), 0);

  let e0 = 0, e1 = 0;
  const from = start + 9000 + R; // 반대파가 마이크에 도착하기 시작한 뒤
  for (let m = from; m < from + 0.05 * fs; m++) {
    const atMic = gain * synthU(m - R); // 경로 = R 프레임 지연 × gain
    e0 += noise(m) ** 2;
    e1 += (noise(m) + atMic) ** 2;
  }
  const db = 10 * Math.log10(e0 / e1);
  check("반대파가 경로를 거쳐 상쇄", db > 35, `감소량 ${db.toFixed(1)} dB (출력 배율 g=${comps[0].g.toFixed(1)})`);
}

console.log(fail ? `\n실패 ${fail}개` : "\n전체 통과");
process.exit(fail ? 1 : 0);
