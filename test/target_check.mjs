// 상쇄 위치 옮기기 검증: 점음원 가정 가상 공간에서, 계산한 시간·크기를 적용하면 측정기 위치(P)에서 상쇄되는지
import { computeTarget, SOUND_SPEED } from "../js/realtime/target.js";

let fail = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fail++; };
const c = SOUND_SPEED;

function residualDb(d, f, apply) {
  // 소음원 s(t)=sin(2πft). 거리 r 에서: s(t − r/c)/r
  const w = 2 * Math.PI * f;
  const noiseAt = (r, t) => Math.sin(w * (t - r / c)) / r;
  const dSM = d.spkMic / 100, dSP = d.phoneMeter / 100, dsM = d.srcPhone / 100, dsP = d.srcMeter / 100;
  // 기본(폰 마이크 상쇄): 스피커 출력 u(t) = −noise_M(t + dSM/c)·dSM  → M 에서 정확히 반대
  const u0 = (t) => -noiseAt(dsM, t + dSM / c) * dSM;
  const T = computeTarget(d);
  const dt = apply ? T.dtMs / 1000 : 0, G = apply ? 10 ** (T.gainDb / 20) : 1;
  const u = (t) => G * u0(t - dt); // 워클릿과 같은 방향: dt 만큼 늦춤
  let e0 = 0, e1 = 0;
  for (let i = 0; i < 48000; i++) {
    const t = i / 48000;
    const n = noiseAt(dsP, t);
    const r = n + u(t - dSP / c) / dSP;
    e0 += n * n; e1 += r * r;
  }
  return 10 * Math.log10(e0 / e1);
}

const cases = [
  { srcPhone: 30, srcMeter: 30, phoneMeter: 5, spkMic: 1.5 },
  { srcPhone: 30, srcMeter: 40, phoneMeter: 10, spkMic: 1.5 },
  { srcPhone: 50, srcMeter: 35, phoneMeter: 20, spkMic: 2 },
];
for (const d of cases) {
  const T = computeTarget(d);
  const before = residualDb(d, 500, false), after = residualDb(d, 500, true);
  const lim = T.limited;
  ok(lim ? after > before : after > 60, `${JSON.stringify(d)} → 시간 ${T.dtMs.toFixed(3)}ms, 크기 ${T.gainDb.toFixed(1)}dB${lim ? " (제한)" : ""}: 측정기 위치 감소 ${before.toFixed(1)} → ${after.toFixed(1)}dB`);
}

// 거리 오차 민감도: 1cm 오차 → 약 20dB 근처
{
  const d = { srcPhone: 30, srcMeter: 40, phoneMeter: 10, spkMic: 1.5 };
  const T = computeTarget({ ...d, srcMeter: 41 }); // 1cm 잘못 잼
  const w = 2 * Math.PI * 500, err = (T.dtMs - computeTarget(d).dtMs) / 1000;
  const db = -20 * Math.log10(2 * Math.abs(Math.sin(w * err / 2)));
  ok(db > 18 && db < 23, `거리 1cm 오차 → 시간 ${(err * 1000).toFixed(3)}ms, 기대 감소 약 ${db.toFixed(1)}dB`);
}
ok(!computeTarget({ srcPhone: 0, srcMeter: 1, phoneMeter: 1, spkMic: 1 }).ok, "잘못된 거리 입력 거부");

console.log(fail ? `${fail}개 실패` : "모두 통과");
process.exit(fail ? 1 : 0);
