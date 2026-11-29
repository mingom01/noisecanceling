// 기기·브라우저·오디오 설정 정보 모으기

export function detectPlatform() {
  const ua = navigator.userAgent;
  const iOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (iOS) return "iOS";
  if (/Android/.test(ua)) return "Android";
  return "PC/기타";
}

const fmtMs = (sec) => (typeof sec === "number" ? `${(sec * 1000).toFixed(1)} ms` : "지원 안 함");
const onOff = (v) => (v === true ? "켜짐" : v === false ? "꺼짐" : "알 수 없음");

/** 화면 표시용 [이름, 값] 목록과 저장용 원본 */
export function collectInfo(ctx, stream) {
  const track = stream?.getAudioTracks()[0];
  const s = track?.getSettings ? track.getSettings() : {};

  const raw = {
    userAgent: navigator.userAgent,
    platform: detectPlatform(),
    contextSampleRate: ctx.sampleRate,
    baseLatency: ctx.baseLatency ?? null,
    outputLatency: ctx.outputLatency ?? null,
    audioSession: navigator.audioSession?.type ?? null,
    micLabel: track?.label ?? null,
    trackSettings: s,
    audioSetupOrder: "session→mic→context (v2)",
  };

  const rows = [
    ["기기 종류", raw.platform],
    ["브라우저 정보", raw.userAgent],
    ["오디오 샘플레이트", `${ctx.sampleRate} Hz`],
    ["기본 처리 지연 (baseLatency)", fmtMs(raw.baseLatency)],
    ["출력 지연 (outputLatency)", fmtMs(raw.outputLatency)],
    ["마이크", raw.micLabel || "알 수 없음"],
    ["마이크 샘플레이트", s.sampleRate ? `${s.sampleRate} Hz` : "알 수 없음"],
    ["에코 제거", onOff(s.echoCancellation)],
    ["잡음 억제", onOff(s.noiseSuppression)],
    ["자동 음량", onOff(s.autoGainControl)],
    ["오디오 세션 (iOS)", raw.audioSession ?? "지원 안 함"],
  ];
  return { raw, rows };
}
