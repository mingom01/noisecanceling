// 화면 연결 (소음 생성 → 시뮬레이션 → 그래프·표·소리)

import { Player } from "./audio.js";
import { drawTimeline, drawWaveform } from "./charts.js";
import { EXPERTS, WAVE_TYPES } from "./config.js";
import { HybridEngine } from "./hybrid.js";
import { blockDb } from "./metrics.js";
import { FS, generate } from "./signalGen.js";
import { METHODS, simulate } from "./simulate.js";

const $ = (id) => document.getElementById(id);
const V31 = METHODS.indexOf("Hybrid V3.1");
const EXPERT_COLORS = ["--c-fft", "--c-tcn", "--c-fm", "--c-zero"];
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const state = { engine: null, signal: null, result: null, selected: 0, running: false };
const player = new Player();
let timelineHit = null;

// ---------------------------------------------------------------
// 초기화
// ---------------------------------------------------------------

async function init() {
  WAVE_TYPES.forEach((name, i) => $("waveType").add(new Option(name, i)));

  try {
    ort.env.wasm.numThreads = 1; // 별도 서버 설정 없이 동작하도록 단일 스레드
    const params = await (await fetch("model/params.json")).json();
    state.engine = await HybridEngine.create(ort, params, "model/tcn.onnx", "model/gating.onnx");
    setStatus("모델 준비 완료", "ok");
  } catch (err) {
    console.error(err);
    setStatus("모델 불러오기 실패 — 로컬 서버로 열었는지 확인", "err");
    return;
  }

  $("waveType").addEventListener("change", run);
  $("seed").addEventListener("change", run);
  $("randomBtn").addEventListener("click", () => {
    $("seed").value = Math.floor(Math.random() * 100000);
    run();
  });
  $("runBtn").addEventListener("click", run);
  $("blockSlider").addEventListener("input", (e) => selectBlock(Number(e.target.value)));
  $("timelineCanvas").addEventListener("click", (e) => timelineHit && selectBlock(timelineHit(e.clientX)));
  window.addEventListener("resize", () => state.result && render());
  setupAudio();

  $("runBtn").disabled = false;
  run();
}

function setStatus(text, kind) {
  const el = $("engineStatus");
  el.textContent = text;
  el.className = `badge ${kind}`;
}

// ---------------------------------------------------------------
// 실행
// ---------------------------------------------------------------

async function run() {
  if (state.running || !state.engine) return;
  state.running = true;
  player.stop();
  setControls(false);

  const kind = Number($("waveType").value);
  const seed = Number($("seed").value) || 0;
  state.signal = generate(kind, seed);
  $("waveInfo").textContent = `${WAVE_TYPES[kind]} · ${state.signal.info}`;

  try {
    state.result = await simulate(state.engine, state.signal.clean, state.signal.observed, (done, total) => {
      $("progressBar").style.width = `${(100 * done) / total}%`;
    });
    const n = state.result.blocks.length;
    $("blockSlider").max = n - 1;
    state.selected = Math.floor(n / 2);
    $("blockSlider").value = state.selected;
    render();
  } catch (err) {
    console.error(err);
    setStatus("계산 중 오류 발생 (콘솔 확인)", "err");
  }

  setControls(true);
  state.running = false;
}

function setControls(enabled) {
  for (const id of ["waveType", "seed", "randomBtn", "runBtn", "blockSlider"]) $(id).disabled = !enabled;
  document.querySelectorAll("[data-play]").forEach((b) => { b.disabled = !enabled || !state.result; });
}

// ---------------------------------------------------------------
// 화면 그리기
// ---------------------------------------------------------------

const fmtDb = (v) => {
  if (!Number.isFinite(v)) return "–";
  if (v > 99) return "> 99";
  return Math.abs(v) < 0.005 ? "0.00" : v.toFixed(2);
};
const signClass = (v) => (v > 0.005 ? "pos" : v < -0.005 ? "neg" : "");

function render() {
  const r = state.result;
  const s = r.summary[V31];

  $("kpiDb").innerHTML = `${fmtDb(s.reductionDb)}<small> dB</small>`;
  $("kpiDb").className = `value ${signClass(s.reductionDb)}`;
  const remain = 100 * 10 ** (-s.reductionDb / 10);
  $("kpiRemain").textContent = remain < 0.01 ? "< 0.01%" : `${remain.toFixed(remain < 10 ? 2 : 1)}%`;
  $("kpiWorse").textContent = `${s.worsePct.toFixed(1)}%`;
  $("kpiBlocked").textContent = `${r.blockedPct.toFixed(1)}%`;
  $("kpiMs").textContent = `${r.msPerBlock.toFixed(1)} ms`;

  $("methodRows").innerHTML = r.summary.map((m, i) => `
    <tr class="${i === V31 ? "final" : ""}">
      <td>${m.name}</td>
      <td class="${signClass(m.reductionDb)}">${fmtDb(m.reductionDb)}</td>
      <td>${m.worsePct.toFixed(1)}%</td>
      <td>${m.above01Pct.toFixed(1)}%</td>
      <td>${m.mse.toExponential(2)}</td>
    </tr>`).join("");

  selectBlock(state.selected);
}

function selectBlock(index) {
  const r = state.result;
  if (!r) return;
  state.selected = index;
  $("blockSlider").value = index;

  const block = r.blocks[index];
  const M = state.engine.cfg.outputLength;
  const obs = state.signal.observed;
  const pred = r.preds[V31];

  // 선택 블록 앞뒤 16ms 포함 40ms 구간
  const a = Math.max(0, block.start - 128);
  const b = Math.min(obs.length, block.start + M + 128);
  const o = obs.slice(a, b);
  const anti = Float64Array.from(pred.subarray(a, b), (v) => -v);
  const res = Float64Array.from(o, (v, i) => v + anti[i]);

  let peak = 0;
  for (const v of o) peak = Math.max(peak, Math.abs(v));
  const range = Math.max(0.05, Math.ceil(peak * 11) / 10);

  drawWaveform($("waveCanvas"), [
    { data: o, color: css("--c-obs"), width: 2 },
    { data: anti, color: css("--c-anti"), width: 1.5 },
    { data: res, color: css("--c-res"), width: 2 },
  ], { fs: FS, t0Ms: (a / FS) * 1000, range, highlight: [block.start - a, block.start - a + M] });

  const t = (block.start / FS) * 1000;
  $("blockLabel").textContent = `${t.toFixed(0)}~${(t + 8).toFixed(0)}ms`;

  // 가중치
  $("weights").innerHTML = EXPERTS.map((name, e) => `
    <div class="wrow">
      <span>${name}</span>
      <div class="wbar"><div style="width:${(100 * block.weights[e]).toFixed(1)}%;background:var(${EXPERT_COLORS[e]})"></div></div>
      <span class="wval">${(100 * block.weights[e]).toFixed(1)}%</span>
    </div>`).join("");

  const db = blockDb(block.stats[V31]);
  const badge = $("blockBadge");
  if (block.blocked) {
    badge.textContent = "출력 차단";
    badge.className = "badge blocked";
  } else {
    badge.textContent = `이 블록 ${fmtDb(db)} dB`;
    badge.className = `badge ${db >= 0 ? "ok" : "err"}`;
  }

  timelineHit = drawTimeline(
    $("timelineCanvas"),
    r.blocks.map((bl) => blockDb(bl.stats[V31])),
    r.blocks.map((bl) => bl.blocked),
    index,
  );
}

// ---------------------------------------------------------------
// 소리
// ---------------------------------------------------------------

function setupAudio() {
  const vol = () => Number($("volume").value) / 100;
  $("volume").addEventListener("input", () => { $("volumeLabel").textContent = `${$("volume").value}%`; });
  $("stopBtn").addEventListener("click", () => player.stop());

  document.querySelectorAll("[data-play]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state.result) return;
      const obs = state.signal.observed;
      const pred = state.result.preds[V31];
      const kind = btn.dataset.play;
      const samples = Float32Array.from(obs, (v, i) =>
        kind === "observed" ? v : kind === "anti" ? -pred[i] : v - pred[i]);
      player.play(samples, FS, vol());
    });
  });
}

init();
