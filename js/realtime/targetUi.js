// 3단계 화면의 "상쇄 위치" 카드: 폰 마이크 / 측정기 위치 선택, 거리 입력, 미세 조정

import { computeTarget, degPerCm } from "./target.js";

const $ = (id) => document.getElementById(id);
const KEY = "nc-target-dist";
const FIELDS = { srcPhone: "tSrcPhone", srcMeter: "tSrcMeter", phoneMeter: "tPhoneMeter", spkMic: "tSpkMic" };

/**
 * @param onChange (target) => void   target = { mode, dtMs, gainDb } (반대파에 더할 시간·크기)
 */
export function initTargetUi(onChange) {
  let current = { mode: "phone", dtMs: 0, gainDb: 0, calc: null, fineDt: 0, fineGain: 0 };

  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    for (const [k, id] of Object.entries(FIELDS)) if (saved[k]) $(id).value = saved[k];
  } catch { /* 저장 불가 */ }

  function readDist() {
    const d = {};
    for (const [k, id] of Object.entries(FIELDS)) d[k] = parseFloat($(id).value);
    return d;
  }

  function update() {
    const mode = document.querySelector('input[name="tMode"]:checked').value;
    const fineDt = Number($("tFineDt").value);
    const fineGain = Number($("tFineGain").value);
    $("tFineDtLabel").textContent = `${fineDt >= 0 ? "+" : ""}${fineDt.toFixed(2)} ms`
      + ` (위상 300Hz ${Math.round(fineDt * 0.3 * 360)}°, 500Hz ${Math.round(fineDt * 0.5 * 360)}°)`;
    $("tFineGainLabel").textContent = `${fineGain >= 0 ? "+" : ""}${fineGain.toFixed(1)} dB`;
    $("tMeterBox").classList.toggle("hidden", mode !== "meter");

    let dtMs = 0, gainDb = 0, calc = null;
    if (mode === "meter") {
      const d = readDist();
      try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* 무시 */ }
      calc = computeTarget(d);
      if (calc.ok) {
        dtMs = calc.dtMs + fineDt;
        gainDb = calc.gainDb + fineGain;
        $("tInfo").innerHTML =
          `소음은 측정기에 ${fmtMs(calc.noiseLagMs)} 늦게, 반대파는 ${fmtMs(calc.antiLagMs)} 늦게 도착 → `
          + `<b>반대파 시간 ${fmtMs(calc.dtMs)}</b>, <b>크기 ${fmtDb(calc.gainDb)}</b>${calc.limited ? ` (계산값 ${fmtDb(calc.rawGainDb)}, 한도로 제한)` : ""}`
          + `<br>미세 조정 포함 최종: 시간 ${fmtMs(dtMs)}, 크기 ${fmtDb(gainDb)}`
          + ` · 500Hz에서 거리 1cm 오차 = 위상 ${degPerCm(500).toFixed(1)}°`
          + (gainDb > 10 ? "<br>⚠ 반대파를 크게 키워야 합니다. 측정기를 <b>폰 스피커에 더 가깝게</b> 두면 키울 필요가 줄고, 소리가 찌그러지는 것도 막을 수 있습니다." : "")
          + (dtMs < -0.5 ? "<br>⚠ 반대파를 앞당겨야 합니다. B(AI) 모드에서는 블록이 늦어질 수 있어 A 모드를 추천합니다." : "");
      } else {
        $("tInfo").textContent = calc.error;
      }
    } else {
      $("tInfo").textContent = "";
    }
    current = { mode, dtMs, gainDb, calc, fineDt, fineGain, dist: mode === "meter" ? readDist() : null };
    onChange(current);
  }

  for (const id of Object.values(FIELDS)) $(id).addEventListener("input", update);
  for (const el of document.querySelectorAll('input[name="tMode"]')) el.addEventListener("change", update);
  $("tFineDt").addEventListener("input", update);
  $("tFineGain").addEventListener("input", update);
  // 폰 화면에서 슬라이더로 미세하게 움직이기 어려워서 버튼으로 한 칸씩
  const nudge = (id, d) => {
    const el = $(id);
    el.value = Math.min(Number(el.max), Math.max(Number(el.min), Number(el.value) + d)).toFixed(2);
    update();
  };
  $("tDtMinus").addEventListener("click", () => nudge("tFineDt", -0.1));
  $("tDtPlus").addEventListener("click", () => nudge("tFineDt", 0.1));
  $("tGainMinus").addEventListener("click", () => nudge("tFineGain", -1));
  $("tGainPlus").addEventListener("click", () => nudge("tFineGain", 1));
  $("tFineReset").addEventListener("click", () => { $("tFineDt").value = 0; $("tFineGain").value = 0; update(); });
  update();

  return {
    get: () => current,
    /** 결과 요약용 한 줄 */
    describe() {
      if (current.mode !== "meter") return "폰 마이크";
      const d = current.dist;
      return `측정기 위치 (소음원→폰 ${d.srcPhone}cm, 소음원→측정기 ${d.srcMeter}cm, 폰→측정기 ${d.phoneMeter}cm, 스피커→마이크 ${d.spkMic}cm`
        + `${current.calc?.ok ? ` / 계산 ${fmtMs(current.calc.dtMs)}, ${fmtDb(current.calc.gainDb)}` : ""}`
        + ` / 미세 조정 ${fmtMs(current.fineDt)}, ${fmtDb(current.fineGain)})`;
    },
  };
}

const fmtMs = (v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}ms`;
const fmtDb = (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}dB`;
