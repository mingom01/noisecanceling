// 보정값: 웹 마이크는 상대 크기(dBFS)만 알 수 있으므로, 측정 앱과 나란히 두고 한 번 숫자를 맞춘다
//  표시값 = dBFS + 보정값. 보정값은 이 브라우저에만 저장된다.

const KEY = "nc-meter-offset";

export function loadOffset() {
  try { const v = parseFloat(localStorage.getItem(KEY)); return Number.isFinite(v) ? v : 0; } catch { return 0; }
}

export function saveOffset(v) {
  try { localStorage.setItem(KEY, String(v)); } catch { /* 저장 불가 (사생활 보호 모드 등) */ }
}

/** 지금 측정값(dBFS)이 측정 앱의 refDb 와 같아지는 보정값 */
export const offsetFor = (currentDbFs, refDb) => refDb - currentDbFs;
