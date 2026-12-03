// 보정값: 웹 마이크는 상대 크기(dBFS)만 알 수 있다.
//  표시값(dB) = dBFS + 보정값
//  · 보정 전: 스마트폰 마이크의 대략적인 값(ESTIMATE_OFFSET)으로 추정해 보여 준다 → "dB (추정)"
//  · 보정 후: 측정 앱과 나란히 두고 맞춘 값 → "dB"
//  보정값은 이 브라우저에만 저장된다.

const KEY = "nc-meter-offset";

/** 추정용 기본 보정값 (스마트폰 내장 마이크의 대략적인 값, 기기마다 ±10dB 정도 다를 수 있음) */
export const ESTIMATE_OFFSET = 110;

/** 저장된 보정값. 사용자가 맞춘 적이 없으면 null */
export function loadOffset() {
  try {
    const raw = localStorage.getItem(KEY);
    const v = parseFloat(raw);
    return raw !== null && Number.isFinite(v) && v !== 0 ? v : null;
  } catch { return null; }
}

export function saveOffset(v) {
  try {
    if (v === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(v));
  } catch { /* 저장 불가 (사생활 보호 모드 등) */ }
}

/** 지금 측정값(dBFS)이 측정 앱의 refDb 와 같아지는 보정값 */
export const offsetFor = (currentDbFs, refDb) => refDb - currentDbFs;
