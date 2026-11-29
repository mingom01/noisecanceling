// 측정 화면 연결: 마이크 → 측정 신호 재생·녹음 → 분석 → 판정 → 저장

import { drawXY } from "../charts.js";
import { analyze } from "./analysis.js";
import { benchmark } from "./benchmark.js";
import { collectInfo, detectPlatform } from "./deviceInfo.js";
import { playAndRecord, prepareAudio, setPlayAndRecordSession } from "./recorder.js";
import { makeStimulus, STIMULUS } from "./stimulus.js";
import { judge } from "./verdict.js";

const $ = (id) => document.getElementById(id);
const state = { ctx: null, stream: null, result: null, info: null, compute: null };

// 페이지를 열자마자 iOS 오디오 세션을 녹음+재생으로 지정 (AudioContext 보다 먼저)
setPlayAndRecordSession();
$("platform").textContent = detectPlatform();

function status(text, progress) {
  $("status").textContent = text;
  if (progress != null) $("progressBar").style.width = `${Math.round(progress * 100)}%`;
}

// ---------------------------------------------------------------
// 측정
// ---------------------------------------------------------------

async function measure() {
  $("startBtn").disabled = true;
  $("againBtn").disabled = true;
  try {
    // 순서 고정: 세션 지정(페이지 로드 시) → 마이크 → AudioContext  (recorder.js 참고)
    if (!state.ctx) status("마이크 권한을 요청하는 중…", 0);
    const audio = await prepareAudio(state.ctx ? { ctx: state.ctx, stream: state.stream } : null);
    state.ctx = audio.ctx;
    state.stream = audio.stream;

    const fs = state.ctx.sampleRate;
    const stim = makeStimulus(fs);
    status("측정 중… 움직이지 마세요", 0);
    const record = await playAndRecord(state.ctx, state.stream, stim.signal,
      (p) => status("측정 중… 움직이지 마세요", p));

    status("분석 중…", 1);
    await new Promise((r) => setTimeout(r, 30));
    state.result = analyze(record, stim, fs);
    state.info = collectInfo(state.ctx, state.stream);
    render();
    status(state.result.reliable
      ? "측정 완료"
      : "측정 완료 — 하지만 마이크에 측정 소리가 잘 안 들어왔습니다. 볼륨과 무음 스위치를 확인하고 다시 측정하세요.", 1);
  } catch (err) {
    console.error(err);
    status(`오류: ${err.message || err}`, 0);
  }
  $("startBtn").disabled = false;
  $("againBtn").disabled = false;
  $("startBtn").textContent = "다시 측정";
}

// ---------------------------------------------------------------
// 결과 표시
// ---------------------------------------------------------------

function render() {
  const r = state.result;
  const fs = state.ctx.sampleRate;
  $("results").classList.remove("hidden");

  $("kDelay").textContent = r.reliable ? `${r.delay.mean.toFixed(1)} ms` : "측정 실패";
  $("kJitter").textContent = r.reliable ? `±${r.delay.std.toFixed(2)} ms` : "–";
  const q = Math.min(...r.trials.map((t) => t.quality));
  $("kQuality").textContent = r.reliable ? (q >= 20 ? "좋음" : q >= 8 ? "보통" : "일부 낮음") : "낮음";
  $("kNoise").textContent = r.noiseDb < -120 ? "신호 없음" : `${r.noiseDb.toFixed(0)} dBFS`;

  renderVerdict();

  $("trialRows").innerHTML = r.trials.map((t, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${t.ms.toFixed(2)}</td>
      <td class="${t.quality >= 8 ? "pos" : "neg"}">${t.quality.toFixed(0)}</td>
      <td>${t.sign > 0 ? "정상" : "반전"}</td>
    </tr>`).join("");

  $("infoRows").innerHTML = state.info.rows
    .map(([k, v]) => `<tr><td>${k}</td><td>${String(v).replace(/</g, "&lt;")}</td></tr>`).join("");

  // 주파수 응답 (최대값 기준 상대 dB)
  const peak = Math.max(...r.path.magDb);
  drawXY($("freqCanvas"), r.path.freqs, r.path.magDb.map((v) => v - peak), {
    yMin: -40, yMax: 0, yFmt: (v) => `${v.toFixed(0)}dB`,
    xTicks: [100, 500, 1000, 1500, 2000], xFmt: (v) => `${v}Hz`,
  });

  // 임펄스 응답 (앞부분)
  const h = r.path.h;
  const showLen = Math.min(h.length, Math.round(((r.delay.mean + 25) / 1000) * fs));
  const xs = Array.from({ length: showLen }, (_, i) => (1000 * i) / fs);
  let hmax = 0;
  for (let i = 0; i < showLen; i++) hmax = Math.max(hmax, Math.abs(h[i]));
  const lastMs = xs[xs.length - 1];
  drawXY($("irCanvas"), xs, Array.from(h.subarray(0, showLen), (v) => v / (hmax || 1)), {
    yMin: -1, yMax: 1, yFmt: (v) => v.toFixed(1),
    xTicks: [0, lastMs / 2, lastMs], xFmt: (v) => `${v.toFixed(0)}ms`,
    marker: r.reliable ? r.delay.mean : null,
  });
}

function renderVerdict() {
  const r = state.result;
  const el = $("verdict");
  if (!r.reliable) {
    el.className = "card verdict bad";
    el.innerHTML = `<strong>측정 신호를 찾지 못했습니다</strong><br>
      마이크에 측정 소리가 충분히 들어오지 않았습니다. 볼륨을 올리고(아이폰은 무음 스위치 해제),
      이어폰·블루투스를 끊은 뒤 다시 측정하세요. 에코 제거가 켜진 브라우저에서는 이렇게 나올 수 있습니다.`;
    return;
  }
  const v = judge(r.delay, state.compute?.p90 ?? null);
  el.className = `card verdict ${v.level}`;
  el.innerHTML = `<strong>${v.title}</strong><br>${v.detail}<br>
    <span class="muted small">
      계산식: 왕복 지연 ${r.delay.mean.toFixed(1)}ms + 흔들림 여유(2σ) ${v.jitterMs.toFixed(1)}ms
      + AI 계산 ${v.computeMs.toFixed(1)}ms${v.computeMeasured ? " (이 폰에서 측정, 상위 10%)" : " (가정값)"}
      = <b>${v.neededMs.toFixed(1)}ms</b> ↔ 모델 예측 간격 20ms<br>
      지연 흔들림만으로도 500Hz 소음은 최대 약 ${(100 * v.err500).toFixed(0)}% 진폭이 남을 수 있습니다.
    </span>`;
}

// ---------------------------------------------------------------
// AI 계산 속도
// ---------------------------------------------------------------

async function runBenchmark() {
  $("benchBtn").disabled = true;
  try {
    $("benchResult").textContent = "모델 불러오는 중…";
    state.compute = await benchmark((p) => {
      $("benchResult").textContent = `계산 중… ${Math.round(p * 100)}%`;
    });
    const c = state.compute;
    $("benchResult").innerHTML =
      `블록(8ms) 하나 계산: 중앙값 <b>${c.median.toFixed(1)}ms</b>, 상위 10% ${c.p90.toFixed(1)}ms, 최대 ${c.max.toFixed(1)}ms (${c.count}회). `
      + (c.p90 <= 8 ? "8ms 안에 계산 가능합니다." : "8ms보다 오래 걸려서 실시간에서는 계산 최적화가 필요합니다.");
    if (state.result?.reliable) renderVerdict();
  } catch (err) {
    console.error(err);
    $("benchResult").textContent = `오류: ${err.message || err}`;
  }
  $("benchBtn").disabled = false;
}

// ---------------------------------------------------------------
// 저장
// ---------------------------------------------------------------

function summaryText() {
  const r = state.result;
  const lines = [
    "[노이즈캔슬링 2단계 측정 결과]",
    `기기: ${state.info.raw.platform} / ${navigator.userAgent}`,
    `측정 방식: ${state.info.raw.audioSetupOrder}`,
    `샘플레이트: ${state.ctx.sampleRate}Hz, baseLatency: ${fmt(state.info.raw.baseLatency)}, outputLatency: ${fmt(state.info.raw.outputLatency)}`,
    `에코제거/잡음억제/자동음량: ${["echoCancellation", "noiseSuppression", "autoGainControl"].map((k) => state.info.raw.trackSettings[k]).join("/")}`,
    `왕복 지연: ${r.trials.map((t) => t.ms.toFixed(2)).join(", ")} ms`,
    `평균 ${r.delay.mean.toFixed(2)}ms, 표준편차 ${r.delay.std.toFixed(2)}ms, 신뢰 ${r.reliable}`,
    `품질: ${r.trials.map((t) => t.quality.toFixed(0)).join(", ")}, 극성: ${r.polarity}`,
    `주변 소음: ${r.noiseDb.toFixed(1)} dBFS, 측정 신호: ${r.signalDb.toFixed(1)} dBFS`,
  ];
  if (state.compute) lines.push(`AI 계산: 중앙값 ${state.compute.median.toFixed(1)}ms, 상위10% ${state.compute.p90.toFixed(1)}ms`);
  if (r.reliable) {
    const v = judge(r.delay, state.compute?.p90 ?? null);
    lines.push(`판정: ${v.title} (필요 ${v.neededMs.toFixed(1)}ms)`);
  }
  return lines.join("\n");
}

const fmt = (sec) => (typeof sec === "number" ? `${(sec * 1000).toFixed(1)}ms` : "없음");

async function copySummary() {
  const text = summaryText();
  try {
    await navigator.clipboard.writeText(text);
    $("copyBtn").textContent = "복사됨 ✓";
  } catch {
    window.prompt("아래 내용을 길게 눌러 복사하세요", text);
  }
  setTimeout(() => { $("copyBtn").textContent = "요약 복사"; }, 2000);
}

function saveJson() {
  const r = state.result;
  const data = {
    version: 1,
    measuredAt: new Date().toISOString(),
    stimulus: STIMULUS,
    device: state.info.raw,
    delayMs: r.delay,
    reliable: r.reliable,
    trials: r.trials,
    polarity: r.polarity,
    noiseDbfs: r.noiseDb,
    signalDbfs: r.signalDb,
    compute: state.compute,
    feedbackPath: {
      sampleRate: state.ctx.sampleRate,
      freqs: r.path.freqs,
      magDb: r.path.magDb,
      impulseResponse: Array.from(r.path.h, (v) => +v.toExponential(5)),
    },
    verdict: r.reliable ? judge(r.delay, state.compute?.p90 ?? null) : null,
  };
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `anc-measure-${state.info.raw.platform}-${Date.now()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

$("startBtn").addEventListener("click", measure);
$("againBtn").addEventListener("click", measure);
$("benchBtn").addEventListener("click", runBenchmark);
$("copyBtn").addEventListener("click", copySummary);
$("saveBtn").addEventListener("click", saveJson);
window.addEventListener("resize", () => state.result && render());
