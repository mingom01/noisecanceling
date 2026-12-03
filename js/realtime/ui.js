// 3단계 화면: 보정 → 실시간 상쇄 → 자동 실험 → 결과 복사

import { drawXY } from "../charts.js";
import { analyze } from "../measure/analysis.js";
import { detectPlatform } from "../measure/deviceInfo.js";
import { playAndRecord, prepareAudio, setPlayAndRecordSession } from "../measure/recorder.js";
import { makeStimulus } from "../measure/stimulus.js";
import { AncController } from "./controller.js";
import { BASIC, COMPARE, GAIN, PHASE, runExperiment, theoryDb, theoryGainDb } from "./experiment.js";
import { initTargetUi } from "./targetUi.js";

const $ = (id) => document.getElementById(id);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// 페이지를 열자마자 iOS 오디오 세션 지정 (2단계와 같은 순서)
setPlayAndRecordSession();
$("platform").textContent = detectPlatform();

const state = {
  audio: null, calib: null, ctrl: null, running: false,
  history: [], offBaseline: [], loudStreak: 0, lastRows: null, lastKind: null,
};
const target = initTargetUi((t) => state.ctrl?.setTarget(t.dtMs, t.gainDb));
const HISTORY = 700; // 약 15초 (21ms × 700)
const MIN_QUALITY = 80; // 보정 품질이 이보다 낮으면 경로 측정을 믿을 수 없음 (정상 120~150)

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
    const quality = Math.min(...r.trials.map((t) => t.quality));
    if (quality < MIN_QUALITY) {
      for (const id of ["ancBtn", "basicBtn", "phaseBtn", "compareBtn", "gainBtn", "modeSel"]) $(id).disabled = true;
      state.ctrl?.stop();
      state.ctrl = null;
      throw new Error(`보정 품질이 ${quality.toFixed(0)} 로 낮습니다 (기준 ${MIN_QUALITY} 이상, 보통 120~150). `
        + "소음원을 끄고 주변을 조용히 한 뒤 다시 보정하세요.");
    }

    state.calib = {
      R: Math.round((r.delay.mean / 1000) * ctx.sampleRate),
      delayMs: r.delay.mean, h: r.path.h, polarity: r.polarity,
      quality: Math.min(...r.trials.map((t) => t.quality)),
    };

    state.ctrl?.stop();
    state.ctrl = new AncController(ctx, stream, state.calib, onUpdate);
    { const t = target.get(); state.ctrl.target = { dtMs: t.dtMs, gainDb: t.gainDb }; }
    let aiOk = false;
    try {
      if (!window.ort) throw new Error("ONNX Runtime 을 불러오지 못함");
      ort.env.wasm.numThreads = 1;
      $("calibStatus").textContent = "AI 모델(90ms) 불러오는 중…";
      await state.ctrl.start(window.ort);
      aiOk = true;
    } catch (err) {
      console.error(err);
      if (!state.ctrl.node) await state.ctrl.start(null);
    }
    state.ctrl.setTracking($("trackChk").checked);
    $("trackChk").disabled = false;
    $("modeSel").value = "A";
    $("modeSel").disabled = !aiOk;
    $("modeInfo").textContent = aiOk ? "" : "AI 모델을 불러오지 못해 A만 사용할 수 있습니다 (인터넷 연결 확인).";
    $("compareBtn").disabled = !aiOk;

    $("calibStatus").innerHTML = `보정 완료 — 왕복 지연 <b>${r.delay.mean.toFixed(2)}ms</b>`
      + ` (흔들림 ±${r.delay.std.toFixed(2)}ms, 품질 ${state.calib.quality.toFixed(0)}). 이제 소음원을 켜세요.`;
    for (const id of ["ancBtn", "basicBtn", "phaseBtn", "gainBtn"]) $(id).disabled = false;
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
  state.tripped = true;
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
    // 측정기 위치에서 상쇄할 때는 폰 마이크 쪽이 커지는 게 정상이므로 기준을 넓힘
    const margin = target.get().mode === "meter" ? 20 : 6;
    state.loudStreak = lv.on && lv.micDb > base + margin ? state.loudStreak + 1 : 0;
    if (state.loudStreak > 25) return safetyStop("상쇄를 켰더니 오히려 소리가 커짐");
  }

  // 경로 추적 상태
  if (!st.tracking) {
    $("trackInfo").textContent = `경로 추적 꺼짐 — 보정 때 값 사용 (지연 ${st.calibDelayMs.toFixed(2)}ms)`;
  } else if (!st.track) {
    $("trackInfo").textContent = "경로 추적: 측정 중… (약 1.5초)";
  } else {
    const t = st.track;
    const ago = ((performance.now() - t.at) / 1000).toFixed(1);
    $("trackInfo").textContent = `경로 추적: 지연 ${t.delayMs.toFixed(2)}ms (보정 때 ${st.calibDelayMs.toFixed(2)}ms) · 품질 ${t.quality.toFixed(0)}`
      + `${t.applied ? "" : " (품질 낮아 미적용)"}${t.jumped ? " · 경로 바뀜 감지" : ""} · ${ago}초 전 갱신`;
  }

  // B 상태
  const h = st.hybrid;
  $("detailB").classList.toggle("hidden", !h);
  if (h) {
    const w = h.weights.map((v) => (100 * v).toFixed(0)).join("/");
    $("detailB").textContent =
      `B: 제시간 ${st.onTimePct == null ? "–" : st.onTimePct.toFixed(1) + "%"} · AI 출력 차단 ${h.blockedPct.toFixed(1)}% · `
      + `계산 ${Number.isFinite(h.computeMedian) ? h.computeMedian.toFixed(1) : "–"}ms (90%: ${Number.isFinite(h.computeP90) ? h.computeP90.toFixed(1) : "–"}) · `
      + `건너뜀 ${h.skipped} · 입력 배율 ×${h.inputGain ? h.inputGain.toFixed(0) : "–"} · 가중치 FFT/TCN/FM/Zero ${w}% · `
      + `주 진동수 ${h.lastF ? h.lastF.toFixed(1) + "Hz" : "–"}${h.limited ? " (스피커 한도)" : ""}`;
  }

  // 화면 (약 10번에 1번만 다시 그림)
  state.tick = (state.tick || 0) + 1;
  if (state.tick % 5 !== 0) return;
  $("kMicLabel").textContent = lv.band
    ? `마이크 (${lv.bandFreqs.map((f) => f.toFixed(0)).join("·")}Hz 성분)`
    : "마이크 소리 크기 (전체)";
  $("kMic").textContent = `${lv.micDb.toFixed(1)} dBFS`;
  const eff = lv.noiseDb - lv.micDb;
  $("kEffect").textContent = lv.on ? `${eff.toFixed(1)} dB` : "꺼짐";
  $("kEffect").className = `value ${lv.on ? (eff > 0 ? "pos" : "neg") : ""}`;
  $("kOut").textContent = lv.on ? `${lv.outDb.toFixed(1)} dBFS` : "–";
  $("kState").textContent = !lv.on ? (state.ctrl.enabled ? "켜는 중…" : "대기")
    : st.mode === "B" ? "상쇄 중 (AI)" : (st.blocked || "상쇄 중 (FFT)");
  $("detail").classList.toggle("hidden", st.mode === "B");
  $("detail").textContent =
    `A: 찾은 주파수: ${st.freqs.length ? st.freqs.slice(0, 5).map((f) => f.toFixed(1)).join(", ") + " Hz" : "없음"} · `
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
  const CONTROLS = ["ancBtn", "basicBtn", "phaseBtn", "compareBtn", "gainBtn", "calibBtn", "dtSlider", "gainSlider", "modeSel", "trackChk"];
  const enabledBefore = Object.fromEntries(CONTROLS.map((id) => [id, !$(id).disabled]));
  const modeBefore = state.ctrl.mode;
  for (const id of CONTROLS) $(id).disabled = true;
  try {
    const preset = { phase: PHASE, compare: COMPARE, gain: GAIN, basic: BASIC }[kind];
    state.tripped = false;
    const rows = await runExperiment(state.ctrl, preset, {},
      (text, p) => { $("expStatus").textContent = `${text} (${Math.round(p * 100)}%)`; },
      () => state.tripped);
    state.lastRows = rows;
    state.lastKind = kind;
    renderRows(rows, kind);
    const ok = rows.filter((r) => !r.stopped);
    const avg = (rs) => rs.reduce((a, r) => a + r.reductionDb, 0) / Math.max(1, rs.length);
    const band = rows[0]?.bandFreqs?.length ? ` · 측정 대역 ${rows[0].bandFreqs.map((f) => f.toFixed(0)).join("·")}Hz` : " · 측정: 전체 소리";
    const msg = {
      basic: `평균 감소량 ${avg(ok).toFixed(1)} dB (${rows[0]?.mode === "B" ? "B · AI" : "A · FFT"})`,
      compare: `평균 감소량 A(FFT) ${avg(ok.filter((r) => r.mode === "A")).toFixed(1)} dB / B(AI) ${avg(ok.filter((r) => r.mode === "B")).toFixed(1)} dB`,
      phase: "시간 오차가 커질수록 감소량이 어떻게 변하는지 이론값과 비교해 보세요.",
      gain: "가장 잘 상쇄된 세기가 0dB 가 아니면 경로 보정의 크기가 그만큼 어긋난 것입니다.",
    }[kind];
    $("expStatus").textContent = (state.tripped ? "안전 정지로 중단 — " : "완료 — ") + msg + band;
    $("copyBtn").disabled = false;
  } catch (err) {
    console.error(err);
    $("expStatus").textContent = `오류: ${err.message || err}`;
  }
  $("dtSlider").value = 0;
  $("gainSlider").value = 0;
  applyTrim();
  setAnc(false);
  state.ctrl.setMode(modeBefore);
  $("modeSel").value = modeBefore;
  for (const id of CONTROLS) $(id).disabled = !enabledBefore[id];
  state.running = false;
}

function lastColumn(r, kind) {
  if (kind === "compare") {
    if (r.mode !== "B") return "–";
    return `제시간 ${r.onTimePct == null ? "–" : r.onTimePct.toFixed(0) + "%"} · 차단 ${r.hybridBlockedPct == null ? "–" : r.hybridBlockedPct.toFixed(0) + "%"}`;
  }
  if (kind === "gain") {
    const tg = theoryGainDb(r.gainDb);
    return Number.isFinite(tg) ? tg.toFixed(1) : "∞";
  }
  const th = r.mainFreq ? theoryDb(r.mainFreq, r.dtMs) : NaN;
  return kind === "phase" && Number.isFinite(th) ? th.toFixed(1) : "–";
}

function renderRows(rows, kind) {
  $("lastCol").textContent = kind === "compare" ? "B 제시간 · AI 차단" : kind === "gain" ? "이론 (dB)" : "이론 최대 (dB)";
  $("expRows").innerHTML = rows.map((r) => {
    const thText = lastColumn(r, kind);
    return `<tr>
      <td>${r.label}</td>
      <td>${r.offDb.toFixed(1)}</td>
      <td>${r.stopped ? "안전 정지" : r.onDb.toFixed(1)}</td>
      <td class="${r.stopped ? "neg" : r.reductionDb > 0 ? "pos" : "neg"}">${r.stopped ? "–" : r.reductionDb.toFixed(1)}</td>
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
    `실험: ${{ phase: "시간 오차 실험", compare: "A vs B 비교", basic: "ON/OFF 반복", gain: "출력 세기 실험" }[state.lastKind]}`
      + ` / 측정 대역: ${state.lastRows[0]?.bandFreqs?.length ? state.lastRows[0].bandFreqs.map((f) => f.toFixed(1)).join(", ") + "Hz" : "전체"}`
      + ` / 경로 추적: ${state.lastRows[0]?.tracking ? "켜짐" : "꺼짐"}`,
    `상쇄 위치: ${target.describe()}`,
    ...state.lastRows.map((r) => `${r.label} [${r.mode === "B" ? "B·AI" : "A·FFT"}]: `
      + (r.stopped ? `OFF ${r.offDb.toFixed(1)} dBFS / ON 안전 정지` : `OFF ${r.offDb.toFixed(1)} / ON ${r.onDb.toFixed(1)} dBFS → 감소 ${r.reductionDb.toFixed(1)}dB`)
      + (r.trackDelayMs != null ? ` [추적 지연 ${r.trackDelayMs.toFixed(2)}ms]` : "")
      + (state.lastKind === "gain" ? ` (이론 ${Number.isFinite(theoryGainDb(r.gainDb)) ? theoryGainDb(r.gainDb).toFixed(1) : "∞"}dB)` : "")
      + (r.mode === "B" ? ` (제시간 ${r.onTimePct == null ? "–" : r.onTimePct.toFixed(1)}%, AI 차단 ${r.hybridBlockedPct == null ? "–" : r.hybridBlockedPct.toFixed(1)}%)` : "")
      + `${r.mainFreq ? ` (주파수 ${r.mainFreq.toFixed(1)}Hz` + (state.lastKind === "phase" ? `, 이론 ${Number.isFinite(theoryDb(r.mainFreq, r.dtMs)) ? theoryDb(r.mainFreq, r.dtMs).toFixed(1) : "∞"}dB)` : ")") : ""}`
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
$("compareBtn").addEventListener("click", () => experiment("compare"));
$("gainBtn").addEventListener("click", () => experiment("gain"));
$("trackChk").addEventListener("change", () => state.ctrl?.setTracking($("trackChk").checked));
$("modeSel").addEventListener("change", () => {
  try {
    state.ctrl.setMode($("modeSel").value);
  } catch (err) {
    $("modeSel").value = state.ctrl.mode;
    $("modeInfo").textContent = err.message;
  }
});
$("copyBtn").addEventListener("click", copySummary);
