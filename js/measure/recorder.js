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
 * 마이크 권한 요청
 * 아이폰 Safari: 녹음과 재생을 동시에 하는 세션으로 지정 (지원하는 iOS 버전에서만)
 */
export async function openMic() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("이 브라우저는 마이크를 지원하지 않거나 https 주소가 아닙니다.");
  }
  try {
    if (navigator.audioSession) navigator.audioSession.type = "play-and-record";
  } catch { /* 지원하지 않는 버전 */ }
  return navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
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
