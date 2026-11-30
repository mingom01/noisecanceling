// 소리 측정기 검증: A가중 응답이 표준값과 맞는지, 회전자 DFT 와 구간 감소량 계산이 맞는지
import { aWeightingSections, aWeightingDb } from "../js/meter/aweight.js";
import { SegmentRecorder } from "../js/meter/segments.js";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fail++; };

// IEC 61672 A가중 표준값 (dB)
const STD = { 31.5: -39.4, 63: -26.2, 125: -16.1, 250: -8.6, 500: -3.2, 1000: 0, 2000: 1.2, 4000: 1.0, 8000: -1.1 };
for (const fs of [44100, 48000]) {
  const secs = aWeightingSections(fs);
  for (const [f, v] of Object.entries(STD)) {
    const d = aWeightingDb(secs, +f, fs);
    const tol = +f >= 8000 ? 1.5 : 0.3; // 높은 진동수는 쌍선형 변환 왜곡 (실험 대역 밖)
    ok(Math.abs(d - v) < tol, `fs=${fs} ${f}Hz A가중 ${d.toFixed(2)} (표준 ${v})`);
  }
}

// 워크렛과 같은 회전자 DFT: 진폭 0.1 사인파 → 평균 제곱 0.005
{
  const fs = 48000, f = 500, N = 4800, A = 0.1;
  const w = 2 * Math.PI * f / fs, cd = Math.cos(w), sd = Math.sin(w);
  let c = 1, s = 0, re = 0, im = 0;
  for (let n = 0; n < N; n++) {
    const v = A * Math.sin(w * n + 0.7) + 0.01 * Math.sin(2 * Math.PI * 1234 * n / fs);
    re += v * c; im -= v * s;
    const c2 = c * cd - s * sd; s = s * cd + c * sd; c = c2;
  }
  const ms = 2 * (re * re + im * im) / (N * N);
  ok(Math.abs(10 * Math.log10(ms / (A * A / 2))) < 0.05, `진동수 성분 크기 오차 ${(10 * Math.log10(ms / (A * A / 2))).toFixed(3)}dB`);
}

// 구간 기록: OFF 세기 1, ON 세기 0.01 → 감소 20dB, 처음 0.6초 버림
{
  const r = new SegmentRecorder();
  let t = 0;
  const feed = (ms, sec) => { for (let i = 0; i < sec * 10; i++) { r.push({ t, msA: ms, msZ: ms, msBand: ms, freq: 500 }); t += 0.1; } };
  r.start("OFF"); feed(1, 3); r.finish();
  r.start("ON"); feed(100, 0.5); feed(0.01, 3); r.finish(); // 처음 0.5초 튀는 값은 버려져야 함
  const p = r.pairs();
  ok(p.length === 1 && Math.abs(p[0].redBand - 20) < 1e-9, `감소량 ${p[0]?.redBand} (기대 20)`);
}

console.log(fail ? `${fail}개 실패` : "모두 통과");
process.exit(fail ? 1 : 0);
