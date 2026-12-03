// 소리 측정기 화면: 실시간 크기, 그래프, OFF/ON 구간 비교, 보정

import { MeterEngine } from "./engine.js";
import { SegmentRecorder } from "./segments.js";
import { LevelChart } from "./chart.js";
import { loadOffset, saveOffset, offsetFor, ESTIMATE_OFFSET } from "./calibration.js";

const $ = (id) => document.getElementById(id);
const engine = new MeterEngine();
const seg = new SegmentRecorder();
const chart = new LevelChart($("chart"));
let saved = loadOffset();               // 사용자가 맞춘 보정값 (없으면 null)
let offset = saved ?? ESTIMATE_OFFSET;  // 표시에 쓰는 값
let running = false;
let recent = []; // 표시용: 최근 0.5초 (0.1초 × 5)
let lastLv = null;

const fmt = (v, d = 1) => (Number.isFinite(v) && v > -140 ? v.toFixed(d) : "–");
const unit = () => (saved === null ? "dB (추정)" : "dB");
const energyAvgDb = (key) => 10 * Math.log10(recent.reduce((s, p) => s + p[key], 0) / recent.length);

function showOffset() {
  $("offsetInfo").textContent = saved !== null
    ? `보정됨: 보정값 ${offset > 0 ? "+" : ""}${offset.toFixed(1)}dB (표시값 = 마이크 dBFS + 보정값)`
    : `보정 전: 스마트폰 마이크의 평균값(+${ESTIMATE_OFFSET}dB)으로 추정한 dB입니다. 기기마다 ±10dB 정도 다를 수 있어요. 정확한 값이 필요하면 측정 앱 숫자로 맞추세요. OFF/ON 감소량은 보정과 상관없이 정확합니다.`;
  document.querySelectorAll(".unit").forEach((el) => { el.textContent = unit(); });
}

function onLevel(lv) {
  lastLv = lv;
  recent.push(lv);
  if (recent.length > 5) recent.shift();
  seg.push(lv);
  chart.push(lv.t, lv.dbA, lv.dbBand);

  $("kA").textContent = fmt(energyAvgDb("msA") + offset);
  $("kBand").textContent = fmt(energyAvgDb("msBand") + offset);
  $("kZ").textContent = fmt(energyAvgDb("msZ") + offset);
  $("kState").textContent = lv.clip ? "소리가 너무 큼 (찢어짐)" : seg.running ? `${seg.running} 기록 중` : "측정 중";
  $("kState").className = "value" + (lv.clip ? " neg" : "");
}

function frame() {
  if (running) chart.draw(offset);
  requestAnimationFrame(frame);
}

async function toggle() {
  if (running) {
    endSegment();
    engine.stop();
    running = false;
    $("startBtn").textContent = "측정 시작";
    $("kState").textContent = "멈춤";
    return;
  }
  try {
    $("startBtn").disabled = true;
    const fs = await engine.start(+$("freq").value);
    running = true;
    recent = [];
    $("startBtn").textContent = "측정 멈춤";
    $("info").textContent = `마이크 샘플링 ${fs}Hz · 0.1초마다 측정, 숫자는 최근 0.5초 평균`;
  } catch (e) {
    $("info").textContent = `시작 실패: ${e.message}`;
  } finally {
    $("startBtn").disabled = false;
  }
}

/* ---------- OFF / ON 구간 ---------- */

function startSegment(label) {
  if (!running) { $("segInfo").textContent = "먼저 측정을 시작하세요."; return; }
  endSegment();
  seg.start(label);
  chart.mark(lastLv?.t ?? performance.now() / 1000, label);
  $("segInfo").textContent = `${label} 구간 기록 중… (처음 0.6초는 버림) 상대 폰에서 상쇄를 ${label === "ON" ? "켠" : "끈"} 상태인지 확인하세요.`;
}

function endSegment() {
  if (!seg.running) return;
  const row = seg.finish();
  $("segInfo").textContent = row ? `${row.label} 구간 ${row.sec.toFixed(1)}초 기록됨` : "기록된 값이 없어 버렸습니다 (너무 짧음).";
  renderTable();
}

function renderTable() {
  const pairs = seg.pairs();
  const body = $("segBody");
  body.innerHTML = "";
  pairs.forEach((p, i) => {
    const tr = document.createElement("tr");
    const cls = (v) => (v >= 0 ? "pos" : "neg");
    tr.innerHTML = `<td>${i + 1}회</td>
      <td>${fmt(10 * Math.log10(p.off.msA) + offset)} → ${fmt(10 * Math.log10(p.on.msA) + offset)}</td>
      <td class="${cls(p.redA)}">${fmt(p.redA)}</td>
      <td>${fmt(10 * Math.log10(p.off.msBand) + offset)} → ${fmt(10 * Math.log10(p.on.msBand) + offset)}</td>
      <td class="${cls(p.redBand)}">${fmt(p.redBand)}</td>`;
    body.appendChild(tr);
  });
  if (pairs.length) {
    const mean = (k) => pairs.reduce((s, p) => s + p[k], 0) / pairs.length;
    $("segMean").textContent = `평균 감소량: 전체(A) ${fmt(mean("redA"))}dB · ${pairs[0].off.freq}Hz 성분 ${fmt(mean("redBand"))}dB (양수 = 줄어듦)`;
  } else $("segMean").textContent = "OFF → ON 순서로 한 쌍을 기록하면 감소량이 나옵니다.";
}

function copyResult() {
  const pairs = seg.pairs();
  if (!pairs.length) return;
  const lines = [`소리 측정기 결과 (${new Date().toLocaleString()}) · 보정값 ${offset.toFixed(1)}dB (${saved === null ? "추정" : "측정 앱으로 맞춤"}) · 단위 ${unit()}`];
  pairs.forEach((p, i) => lines.push(
    `${i + 1}회: A가중 ${fmt(10 * Math.log10(p.off.msA) + offset)}→${fmt(10 * Math.log10(p.on.msA) + offset)} (감소 ${fmt(p.redA)}dB), ` +
    `${p.off.freq}Hz ${fmt(10 * Math.log10(p.off.msBand) + offset)}→${fmt(10 * Math.log10(p.on.msBand) + offset)} (감소 ${fmt(p.redBand)}dB), ` +
    `구간 ${p.off.sec.toFixed(1)}s/${p.on.sec.toFixed(1)}s`));
  navigator.clipboard?.writeText(lines.join("\n")).then(
    () => { $("segInfo").textContent = "결과를 복사했습니다."; },
    () => { $("segInfo").textContent = lines.join(" / "); });
}

/* ---------- 보정 ---------- */

function calibrate() {
  const ref = parseFloat($("refDb").value);
  if (!running || !recent.length) { $("offsetInfo").textContent = "측정을 시작한 뒤에 맞춰 주세요."; return; }
  if (!Number.isFinite(ref)) { $("offsetInfo").textContent = "측정 앱에 보이는 dB 숫자를 입력하세요."; return; }
  saved = offsetFor(energyAvgDb("msA") , ref);
  offset = saved;
  saveOffset(saved);
  showOffset();
  renderTable();
}

function resetCal() { saved = null; offset = ESTIMATE_OFFSET; saveOffset(null); showOffset(); renderTable(); }

$("startBtn").addEventListener("click", toggle);
$("freq").addEventListener("change", () => engine.setFreq(+$("freq").value));
$("offBtn").addEventListener("click", () => startSegment("OFF"));
$("onBtn").addEventListener("click", () => startSegment("ON"));
$("endBtn").addEventListener("click", endSegment);
$("clearBtn").addEventListener("click", () => { seg.clear(); renderTable(); $("segInfo").textContent = ""; });
$("copyBtn").addEventListener("click", copyResult);
$("calBtn").addEventListener("click", calibrate);
$("calReset").addEventListener("click", resetCal);
engine.subscribe(onLevel);
showOffset();
renderTable();
requestAnimationFrame(frame);
