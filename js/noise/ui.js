// 소음 발생기: Web Audio 오실레이터로 Sine / Complex / AM / FM 소리 만들기

const $ = (id) => document.getElementById(id);
let ctx = null;
let nodes = [];
let master = null;

const DESCRIBE = {
  sine: (f) => `${f}Hz 사인파`,
  complex: (f) => `${f}Hz + ${Math.round(f * 1.25)}Hz + ${Math.round(f * 1.6)}Hz (크기 1 : 0.7 : 0.5)`,
  am: (f) => `${f}Hz 반송파, 크기가 1초에 2번 커졌다 작아짐 (깊이 50%)`,
  fm: (f) => `${f}Hz 중심, ±100Hz 범위로 1초에 1번 진동수가 오르내림`,
};

function stop() {
  for (const n of nodes) { try { n.stop?.(); } catch { /* 이미 멈춤 */ } n.disconnect(); }
  nodes = [];
  $("playBtn").textContent = "소음 켜기";
}

function osc(freq) {
  const o = ctx.createOscillator();
  o.type = "sine";
  o.frequency.value = freq;
  nodes.push(o);
  return o;
}

function start() {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.connect(ctx.destination);
  }
  ctx.resume();
  stop();
  setVolume();

  const kind = $("kind").value;
  const f = Number($("freq").value);
  const out = ctx.createGain();
  out.connect(master);
  nodes.push(out);

  if (kind === "sine") {
    osc(f).connect(out);
  } else if (kind === "complex") {
    [[1, 1], [1.25, 0.7], [1.6, 0.5]].forEach(([k, a]) => {
      const g = ctx.createGain();
      g.gain.value = a / 2.2;
      osc(f * k).connect(g).connect(out);
      nodes.push(g);
    });
  } else if (kind === "am") {
    // 크기 = 0.5 + 0.25·sin(2π·2t)
    out.gain.value = 0.5;
    const lfo = osc(2);
    const depth = ctx.createGain();
    depth.gain.value = 0.25;
    lfo.connect(depth).connect(out.gain);
    nodes.push(depth);
    osc(f).connect(out);
  } else {
    const carrier = osc(f);
    const lfo = osc(1);
    const dev = ctx.createGain();
    dev.gain.value = 100;
    lfo.connect(dev).connect(carrier.frequency);
    nodes.push(dev);
    carrier.connect(out);
  }

  for (const n of nodes) n.start?.();
  $("playBtn").textContent = "소음 끄기";
  const top = kind === "complex" ? f * 1.6 : kind === "fm" ? f + 100 : f;
  $("info").textContent = `재생 중: ${DESCRIBE[kind](f)}`
    + (top > 1020 ? " ※ 1020Hz를 넘는 성분은 예측기 범위(180~1020Hz) 밖이라 상쇄되지 않습니다." : "");
}

function setVolume() {
  const v = Number($("vol").value) / 100;
  $("volLabel").textContent = `${$("vol").value}%`;
  if (master) master.gain.value = v * v; // 귀에 자연스럽게 (제곱)
}

$("playBtn").addEventListener("click", () => (nodes.length ? stop() : start()));
$("vol").addEventListener("input", setVolume);
for (const id of ["kind", "freq"]) $(id).addEventListener("change", () => nodes.length && start());
