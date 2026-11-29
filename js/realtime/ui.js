// 3단계 화면: 보정 → 실시간 상쇄 → 자동 실험 → 결과 복사

import { drawXY } from "../charts.js";
import { analyze } from "../measure/analysis.js";
import { detectPlatform } from "../measure/deviceInfo.js";
import { playAndRecord, prepareAudio, setPlayAndRecordSession } from "../measure/recorder.js";
import { makeStimulus } from "../measure/stimulus.js";
import { AncController } from "./controller.js";
import { BASIC, PHASE, runExperiment, theoryDb } from "./experiment.js";

const $ = (id) => document.getElementById(id);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// 페이지를 열자마자 iOS 오디오 세션 지정 (2단계와 같은 순서)
setPlayAndRecordSession();
$("platform").textContent = detectPlatform();

const state = {
  audio: null, calib: null, ctrl: null, running: false,
  history: [], offBaseline: [], loudStreak: 0, lastRows: null, lastKind: null,
};
const HISTORY = 700; // 약 15초 (21ms × 700)

// ---------------------------------------------------------------
// ① 보정
// ---------------------------------------------------------------

async function calibrate() {
  $("calibBtn").disabled = true;
  setAnc(false);
  try {
    $("calibStatus").textContent = "마이크 권한 요청 중…";
    state.audio = await prepareAudio(state.audio);
    const { ctx, stream } = state.audio;
    const stim = makeStimulus(ctx.sampleRate);

    $("calibStatus").textContent = "측정 소리를 냅니다. 움직이지 마세요…";
    const rec = await playAndRecord(ctx, stream, stim.signal,
      (p) => { $("calibBar").style.width = `${Math.round(p * 100)}%`; });
    const r = analyze(rec, stim, ctx.sampleRate);
    if (!r.reliable) throw new Error("측정 소리를 찾지 못했습니다. 볼륨·무음 스위치를 확인하고 소음원을 끈 상태에서 다시 보정하세요.");

    state.calib = {
      R: Math.round((r.delay.mean / 1000) * ctx.sampleRate),
      delayMs: r.delay.mean, h: r.path.h, polarity: r.polarity,
      quality: Math.min(...r.trials.map((t) => t.quality)),
    };

    state.ctrl?.stop();
    state.ctrl = new AncController(ctx, stream, state.calib, onUpdate);
    await state.ctrl.start();

    $("calibStatus").innerHTML = `보정 완료 — 왕복 지연 <b>${r.delay.mean.toFixed(2)}ms</b>`
      + ` (흔들림 ±${r.delay.std.toFixed(2)}ms, 품질 ${state.calib.quality.toFixed(0)}). 이제 소음원을 켜세요.`;
    for (const id of ["ancBtn", "basicBtn", "phaseBtn"]) $(id).disabled = false;
  } catch (err) {
    console.error(err);
    $("calibStatus").textContent = `오류: ${err.message || err}`;
  }
  $("calibBtn").disabled = false;
  $("calibBtn").textContent = "다시 보정";
}

// ---------------------------------------------------------------
// ② 실시간 상쇄
// ---------------------------------------------------------------

function setAnc(on) {
  state.ctrl?.setEnabled(on);
  $("ancBtn").textContent = on ? "상쇄 끄기" : "상쇄 켜기";
  $("ancBtn").classList.toggle("primary", !on);
  state.loudStreak = 0;
}

function safetyStop(reason) {
  setAnc(false);
  $("kState").textContent = "안전 정지";
  $("detail").textContent = `안전 정지: ${reason}. 볼륨을 낮추거나 다시 보정한 뒤 켜세요.`;
}

function onUpdate(lv, st) {
  // 기록
  state.history.push({ mic: lv.micDb, noise: lv.noiseDb, on: lv.on });
  if (state.history.length > HISTORY) state.history.shift();
  if (!state.ctrl.enabled) {
    state.offBaseline.push(lv.micDb);
    if (state.offBaseline.length > 50) state.offBaseline.shift();
  }

  // 안전 장치: 출력 클리핑이 잦거나, 켰을 때 마이크 소리가 꺼졌을 때보다 6dB 이상 커지면 정지
  if (state.ctrl.enabled && lv.clips > 50) return safetyStop("출력이 너무 커서 찌그러짐");
  if (state.ctrl.enabled && !state.running) {
    const base = state.offBaseline.length ? Math.max(...state.offBaseline) : -Infinity;
    state.loudStreak = lv.on && lv.micDb > base + 6 ? state.loudStreak + 1 : 0;
    if (state.loudStreak > 25) return safetyStop("상쇄를 켰더니 오히려 소리가 커짐");
  }

  // 화면 (약 10번에 1번만 다시 그림)
  state.tick = (state.tick || 0) + 1;
  if (state.tick % 5 !== 0) return;
  $("kMic").textContent = `${lv.micDb.toFixed(1)} dBFS`;
  const eff = lv.noiseDb - lv.micDb;
  $("kEffect").textContent = lv.on ? `${eff.toFixed(1)} dB` : "꺼짐";
  $("kEffect").className = `value ${lv.on ? (eff > 0 ? "pos" : "neg") : ""}`;
  $("kOut").textContent = lv.on ? `${lv.outDb.toFixed(1)} dBFS` : "–";
  $("kState").textContent = !lv.on ? (state.ctrl.enabled ? "켜는 중…" : "대기") : (st.blocked || "상쇄 중");
  $("detail").textContent =
    `찾은 주파수: ${st.freqs.length ? st.freqs.slice(0, 5).map((f) => f.toFixed(1)).join(", ") + " Hz" : "없음"} · `
    + `적합 오차: ${st.fitError == null ? "–" : st.fitError.toExponential(1)} · `
    + `예측 채점 오차: ${st.backtest == null ? "–" : (100 * st.backtest).toFixed(1) + "%"} · `
    + `계산: ${st.computeMs.toFixed(1)}ms · 스피커 한도 도달: ${st.limited}개 · 클리핑: ${lv.clips}`;

  const xs = state.history.map((_, i) => i * (1024 / state.audio.ctx.sampleRate));
  const last = xs[xs.length - 1] || 1;
  drawXY($("levelCanvas"), xs, state.history.map((h) => h.mic), {
    yMin: -90, yMax: -10, yFmt: (v) => `${v.toFixed(0)}dB`, color: css("--c-res"),
    extra: [{ ys: state.history.map((h) => h.noise), color: css("--c-obs") }],
    xTicks: [0, last], xFmt: (v) => `${(v - last).toFixed(0)}s`,
  });
}

$("dtSlider").addEventListener("input", applyTrim);
$("gainSlider").addEventListener("input", applyTrim);
function applyTrim() {
  const dt = Number($("dtSlider").value);
  const g = Number($("gainSlider").value);
  $("dtLabel").textContent = `${dt.toFixed(2)} ms`;
  $("gainLabel").textContent = `${g.toFixed(1)} dB`;
  state.ctrl?.setTrim(dt, g);
}

// ---------------------------------------------------------------
// ③ 자동 실험
// ---------------------------------------------------------------

async function experiment(kind) {
  if (!state.ctrl || state.running) return;
  state.running = true;
  for (const id of ["ancBtn", "basicBtn", "phaseBtn", "calibBtn", "dtSlider", "gainSlider"]) $(id).disabled = true;
  try {
    const rows = await runExperiment(state.ctrl, kind === "phase" ? PHASE : BASIC, {},
      (text, p) => { $("expStatus").textContent = `${text} (${Math.round(p * 100)}%)`; });
    state.lastRows = rows;
    state.lastKind = kind;
    renderRows(rows, kind);
    const mean = rows.reduce((a, r) => a + r.reductionDb, 0) / rows.length;
    $("expStatus").textContent = kind === "basic"
      ? `완료 — 평균 감소량 ${mean.toFixed(1)} dB`
      : "완료 — 시간 오차가 커질수록 감소량이 어떻게 변하는지 이론값과 비교해 보세요.";
    $("copyBtn").disabled = false;
  } catch (err) {
    console.error(err);
    $("expStatus").textContent = `오류: ${err.message || err}`;
  }
  $("dtSlider").value = 0;
  $("gainSlider").value = 0;
  applyTrim();
  setAnc(false);
  for (const id of ["ancBtn", "basicBtn", "phaseBtn", "calibBtn", "dtSlider", "gainSlider"]) $(id).disabled = false;
  state.running = false;
}

function renderRows(rows, kind) {
  $("expRows").innerHTML = rows.map((r) => {
    const th = r.mainFreq ? theoryDb(r.mainFreq, r.dtMs) : NaN;
    const thText = kind === "phase" && Number.isFinite(th) ? th.toFixed(1) : "–";
    return `<tr>
      <td>${r.label}</td>
      <td>${r.offDb.toFixed(1)}</td>
      <td>${r.onDb.toFixed(1)}</td>
      <td class="${r.reductionDb > 0 ? "pos" : "neg"}">${r.reductionDb.toFixed(1)}</td>
      <td>${thText}</td>
    </tr>`;
  }).join("");
}

async function copySummary() {
  const c = state.calib;
  const lines = [
    "[노이즈캔슬링 3단계 실험 결과]",
    `기기: ${detectPlatform()} / ${navigator.userAgent}`,
    `보정: 왕복 지연 ${c.delayMs.toFixed(2)}ms, 품질 ${c.quality.toFixed(0)}`,
    `실험: ${state.lastKind === "phase" ? "시간 오차 실험" : "ON/OFF 반복"}`,
    ...state.lastRows.map((r) => `${r.label}: OFF ${r.offDb.toFixed(1)} / ON ${r.onDb.toFixed(1)} dBFS → 감소 ${r.reductionDb.toFixed(1)}dB`
      + `${r.mainFreq ? ` (주파수 ${r.mainFreq.toFixed(1)}Hz` + (state.lastKind === "phase" ? `, 이론 ${theoryDb(r.mainFreq, r.dtMs).toFixed(1)}dB)` : ")") : ""}`
      + `${r.clips ? `, 클리핑 ${r.clips}` : ""}`),
  ];
  const text = lines.join("\n");
  try {
    await navigator.clipboard.writeText(text);
    $("copyBtn").textContent = "복사됨 ✓";
    setTimeout(() => { $("copyBtn").textContent = "결과 요약 복사"; }, 2000);
  } catch {
    window.prompt("아래 내용을 길게 눌러 복사하세요", text);
  }
}

$("calibBtn").addEventListener("click", calibrate);
$("ancBtn").addEventListener("click", () => setAnc(!state.ctrl.enabled));
$("basicBtn").addEventListener("click", () => experiment("basic"));
$("phaseBtn").addEventListener("click", () => experiment("phase"));
$("copyBtn").addEventListener("click", copySummary);
