# AI 노이즈 캔슬링 웹 (Hybrid V3.1)

물리 시간에 배운 **소리의 상쇄 간섭**을 AI로 구현하는 프로젝트입니다.
스마트폰 마이크로 소음을 듣고, AI가 20ms 뒤의 파형을 예측해서, 스마트폰 스피커로 반대 위상의 소리를 내는 것이 목표입니다.

- **주소**: https://mingom01.github.io/noisecanceling/
- 아이폰(Safari)과 안드로이드(Chrome) 모두 같은 주소로 엽니다.

| 단계 | 페이지 | 상태 |
|---|---|---|
| 1단계 | `index.html` — 합성 소음으로 상쇄를 재현하는 시뮬레이터 | 완료 |
| 2단계 | `measure.html` — 폰의 입출력 지연, 피드백 경로, AI 계산 속도 측정 | 완료 (실기기 측정 필요) |
| 3단계 | `anc.html` — 실시간 상쇄 (A: FFT 예측기 / B: AI Hybrid 90ms) + 자동 ON/OFF·시간 오차·A vs B 비교 실험 | 완료 (실기기 실험 필요) |
| 도구 | `noise.html` — 실험용 소음 발생기 (다른 기기에서 실행) | 완료 |
| B | delay 90ms 재학습 모델(`model/d720/`, threshold 0.7) 3단계 연결 | 완료 (실기기 실험 필요) |

## 2단계 측정 방법 (폰에서)

1. 위 주소에 들어가서 **2단계 · 지연·피드백 측정**을 누릅니다.
2. 조용한 곳에서 폰을 책상에 놓고, 이어폰·블루투스를 끊고, 볼륨을 중간 이상으로 올립니다. 아이폰은 무음 스위치를 끕니다.
3. **마이크 허용하고 측정 시작**을 누르면 6초 동안 "쀼우~" 소리가 5번 납니다.
4. **계산 속도 측정**도 누릅니다.
5. **요약 복사**로 결과를 복사해 둡니다.

### 측정 원리

- **왕복 지연**: 100→2000Hz 스윕 소리를 스피커로 내면서 같은 오디오 프레임 번호로 마이크를 녹음합니다. 재생한 스윕과 녹음의 상호상관이 가장 큰 위치가 "스피커에서 낸 순간 → 마이크에 들어온 순간"의 지연입니다.
- **피드백 경로**: 녹음을 스윕으로 나누면(디컨볼루션) 스피커→마이크 경로의 임펄스 응답과 주파수 응답이 나옵니다. 3단계에서 폰이 자기가 낸 반대파를 마이크 입력에서 빼는 데 씁니다.
- **판정**: `왕복 지연 + 흔들림 여유(2σ) + AI 계산 시간`이 모델의 예측 간격 **20ms** 이하면 현재 모델을 그대로 쓰고, 넘으면 `delay_length`를 늘려 재학습해야 합니다.

## 3단계 실시간 상쇄 사용법

1. 노트북 등 **다른 기기**에서 `noise.html`을 열어 둡니다 (소리는 끈 상태).
2. 폰에서 `anc.html` → **① 보정** (소음원 끈 상태). 이 폰의 왕복 지연과 스피커→마이크 경로를 잽니다.
3. 소음 발생기에서 500~1000Hz Sine을 작게 켭니다 → **② 상쇄 켜기**.
4. **③ 자동 실험**: ON/OFF 3회 반복으로 감소량 측정, 시간 오차 실험으로 위상 오차 vs 이론값 비교 → **결과 요약 복사**.

### 3단계 동작 원리

```
마이크(48kHz) ─▶ 내 반대파 빼기(피드백 제거) ─▶ 원래 소음 복원
   ─▶ 3.4kHz 저역통과 + 8kHz 변환 (1024샘플) ─▶ FFT 사인파 모델 (진동수·크기·위상)
   ─▶ 경로 보정: 각 진동수마다 스피커→마이크 응답 H(f) 의 크기를 나누고 위상을 빼서
      u(t) = −(M/|H|)·cos(ωt − α − ∠H)  ─▶ 스피커
```
- **B (AI Hybrid)**: 8ms 마다 1024샘플(8kHz) window → Hybrid V3.1(90ms 재학습)이 90~98ms 뒤 64샘플 예측 → 주 진동수 f 에서 1/|H(f)| 배, 위상 지연만큼 앞당겨 출력 블록 예약. 블록 경계를 고정 간격으로 유지하고, 계산이 밀리면 최신 데이터로 만들 수 있는 블록만 계산(나머지 건너뜀), 재생 시점이 지난 샘플은 버리고 "제시간 비율"로 표시합니다. 입력은 켜기 직전 소음 크기로 정한 고정 배율로 키웁니다(구간별 정규화 없음). 시간 여유가 약 4.5ms(90ms − 왕복 지연 85.5ms)라 계산 속도가 중요합니다.
- 지연(약 85ms)은 H(f)의 위상에 들어 있어서, 반대파가 마이크에 도착하는 순간 소음과 정확히 반대가 되도록 미리 계산됩니다.
- **출력 차단 (안전장치)**: 소음이 너무 작을 때 / 적합 오차 > 0.2 / **89ms 전에 한 예측을 실제 소리와 채점했을 때 오차 > 50%** 이면 반대파를 내지 않습니다. 켰는데 소리가 6dB 이상 커지거나 출력이 찌그러지면 자동 정지합니다.

## 폴더 구조

```
index.html               1단계 시뮬레이터
measure.html             2단계 측정
css/style.css
model/
  d720/                  90ms 예측 재학습 모델 (TCN epoch19, Gating epoch12, threshold 0.7) — 3단계 B
  tcn.onnx               TCN V2 (epoch14 가중치 그대로 변환)
  gating.onnx            Gating Network (epoch23 가중치 그대로 변환)
  params.json            config(8kHz, 1024/160/64), 특징 mean/std 33개, threshold 0.5
js/
  config.js              상수, params → 설정 변환
  fft.js                 FFT, Hann 창, rfftfreq (numpy와 같은 정의)
  linalg.js              최소제곱(lstsq), 유사역행렬(pinv) — QR + Jacobi SVD
  fftPredictor.js        FFT 예측기
  fmPredictor.js         Improved FM 예측기 (Hilbert 위상 + Gauss-Newton)
  features.js            Gating 입력 33개 특징 (순서 고정)
  hybrid.js              전문가 4개 + Gating + Hard Gating 엔진
  signalGen.js           6가지 합성 소음 생성
  simulate.js            2초 소음 전체를 8ms 블록 단위로 연속 처리
  metrics.js             dB 감소량, 소음 증가율 (인수인계 문서 14절 정의)
  charts.js              캔버스 그래프
  audio.js               소리 재생
  ui.js                  1단계 화면
  measure/
    stimulus.js          측정용 스윕 소리
    measure-worklet.js   재생과 동시에 같은 프레임 녹음 (AudioWorklet)
    recorder.js          마이크 열기(에코 제거 등 끄기), 재생·녹음
    analysis.js          상호상관 지연, 디컨볼루션 피드백 경로
    verdict.js           20ms 모델로 가능한지 판정
    benchmark.js         이 기기의 AI 계산 시간
    deviceInfo.js        기기·브라우저·오디오 설정
    ui.js                2단계 화면
  realtime/
    resample.js          48kHz → 8kHz (저역통과 + 소수 위치 보간), 시간 기준 프레임 계산
    path.js              스피커→마이크 응답 H(f), 반대파 성분(크기·위상 보정)
    anc-worklet.js       반대파 합성, 피드백 제거, 켜기/끄기 램프, 클리핑 감시
    controller.js        예측 루프(A/B 전환), 출력 차단(적합 오차·예측 채점)
    hybridMode.js        B: AI Hybrid 블록 예측, 블록 경계·건너뛰기, 입력 배율, 주 진동수 경로 보정
    experiment.js        자동 ON/OFF 실험, 시간 오차 실험, 이론값
    ui.js                3단계 화면
  noise/ui.js            소음 발생기
python/                  ONNX 변환, Python 레퍼런스, 검증용 정답 생성
test/                    검증 스크립트
```

## 검증 결과

| 항목 | 결과 |
|---|---|
| PyTorch vs ONNX | TCN 최대 오차 1.1e-6, Gating 1.2e-7 |
| Python vs JS (301개 window) | 전문가 예측·33개 특징·가중치·최종 출력 상대 오차 ≤ 4e-6, **차단 여부 301개 모두 일치** |
| 1단계 연속 시뮬레이션 | Sine 35.6dB, Complex 9.7dB, AM 13.5dB, FM 17.5dB, Sine+Noise 12.1dB, Mixed 0.02dB(97.9% 차단) |
| 2단계 분석 (가짜 녹음) | 정답 지연 23.4 / 61~64 / 37.05ms 를 회차별 0.02ms 이내로 찾음, 극성 반전 판별, 소리 없음 → "신뢰 불가" 판정 |
| 3단계 수식 (Node) | 48k→8k 변환 후 150ms 앞 예측 72.6dB, H(f) 크기·위상 정확, 경로를 거친 상쇄 80dB |
| 3단계 전체 (브라우저 가상 스피커 85.7ms + 필터) | 보정 88.99ms, Sine 600Hz 65dB, Complex(600·750·960Hz) 59.7dB, FM 0.0dB(출력 차단, 소음 증가 없음). 시간 오차 +0.1/+0.25/+0.5/+1ms 측정값이 이론값과 일치 (8.5/0.8/−4.2/−5.6dB) |
| 90ms 모델 (Python·JS vs 재학습자 fixture 12구간) | 전문가·특징·가중치·최종 출력 상대 오차 ≤ 1.3e-6, 차단 여부 모두 일치 |
| B 블록 상쇄 (Node, 모든 블록 제시간 가정, 가상 경로 85.7ms + 고역통과) | Sine 29.5dB, AM 6.6dB, FM 6.9dB (A는 FM에서 출력 차단 0dB) |
| B 전체 (브라우저, 느린 테스트 PC 블록당 약 8ms) | 가상 경로 60ms: 제시간 88~99%, 4.8~9.2dB / 85.7ms: 제시간 5~14%, 0.3~0.5dB (늦은 블록은 버려서 소음 증가 없음) |
| 2단계 전체 (브라우저 가상 루프백) | 지연 0ms → 20.6ms, 23.4ms → 44.0ms (차이 정확히 23.4ms, 20.6ms는 브라우저 가상 마이크 경로의 기본 지연) |

```bash
cd test
node compare_fixtures.mjs <onnxruntime-node 설치 폴더>   # Python ↔ JS 일치
node simulate_check.mjs <onnxruntime-node 설치 폴더>     # 1단계 유형별 성능
node measure_analysis.mjs                                # 2단계 분석 정확도
node realtime_check.mjs                                  # 3단계 수식
node compare_fixtures.mjs <폴더> model/d720 fixtures_d720.json   # 90ms 모델 일치
node hybrid_block_check.mjs <폴더>                       # B 블록 상쇄
```

## PC에서 실행

```bash
python -m http.server 8000      # 또는 py -m http.server 8000
```

`http://localhost:8000`을 엽니다. 폰에서 마이크를 쓰려면 https 주소(GitHub Pages)로 열어야 합니다.

## 주의

- 1단계의 dB는 스피커·공간의 음향 전달을 이상적(P = S = 1)으로 가정한 시뮬레이션 값이며 실제 소음계 측정값이 아닙니다.
- 소음 생성 규칙은 학습 데이터와 같지만 난수가 달라 같은 파형은 아닙니다. Mixed 성분의 세부 범위는 AM·FM 규칙 범위를 사용했습니다.
- 3단계의 가상 환경 감소량(약 60dB)은 소음이 완벽하게 일정하고 반사음이 없을 때의 값입니다. 실제 폰·방에서는 반사음, 소음원 흔들림, 스피커 왜곡 때문에 훨씬 작습니다.
- 측정·실험은 작은 볼륨으로 시작하고 귀에 가까이 대지 마세요.
