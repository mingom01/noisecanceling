// 마이크 열기 + 측정 신호 재생과 동시 녹음

/** 측정에 쓰는 마이크 설정 (에코 제거·잡음 억제·자동 음량 끄기) */
export const MIC_CONSTRAINTS = {
  audio: {
    channelCount: 1,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  },
};

/**
 * 아이폰 Safari: 녹음과 재생을 동시에 하는 세션으로 지정 (지원하는 iOS 버전에서만)
 * 오디오가 켜진 뒤에 바꾸면 iOS가 경로·버퍼를 다시 잡아 지연이 달라질 수 있으므로
 * 페이지를 열자마자, 마이크·AudioContext 보다 먼저 호출한다.
 */
export function setPlayAndRecordSession() {
  try {
    if (navigator.audioSession) navigator.audioSession.type = "play-and-record";
  } catch { /* 지원하지 않는 버전 */ }
  return navigator.audioSession?.type ?? null;
}

/** 마이크 권한 요청 */
export async function openMic() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("이 브라우저는 마이크를 지원하지 않거나 https 주소가 아닙니다.");
  }
  return navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
}

/**
 * 오디오 준비 순서 (항상 같은 상태로 시작하도록 고정)
 *  ① 녹음+재생 세션 지정(페이지 로드 시) → ② 마이크 켜기 → ③ AudioContext 생성
 * 마이크가 켜진 상태에서는 iOS가 재생을 허용하므로 ③을 나중에 해도 소리가 난다.
 */
export async function prepareAudio(existing) {
  if (existing) {
    await existing.ctx.resume();
    return existing;
  }
  setPlayAndRecordSession();
  const stream = await openMic();
  const ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.resume();
  if (ctx.state !== "running") {
    throw new Error("오디오를 시작하지 못했습니다. 버튼을 한 번 더 눌러 주세요.");
  }
  return { ctx, stream };
}

const loaded = new WeakSet();

/**
 * signal 을 스피커로 재생하면서 같은 프레임의 마이크 입력을 기록
 * @returns Float32Array (signal 과 같은 길이, 같은 시간축)
 */
export async function playAndRecord(ctx, stream, signal, onProgress = () => {}) {
  if (!loaded.has(ctx)) {
    await ctx.audioWorklet.addModule(new URL("./measure-worklet.js", import.meta.url));
    loaded.add(ctx);
  }

  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "measure-processor", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  });
  source.connect(node);
  node.connect(ctx.destination);

  const record = await new Promise((resolve) => {
    node.port.onmessage = (e) => {
      if (e.data.type === "progress") onProgress(e.data.pos / e.data.total);
      if (e.data.type === "done") resolve(e.data.record);
    };
    node.port.postMessage({ type: "start", signal });
  });

  source.disconnect();
  node.disconnect();
  onProgress(1);
  return record;
}
