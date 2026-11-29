# AI 노이즈 캔슬링 웹 (Hybrid V3.1)

물리 시간에 배운 **소리의 상쇄 간섭**을 AI로 구현하는 프로젝트입니다.
스마트폰 마이크로 소음을 듣고, AI가 20ms 뒤의 파형을 예측해서, 스마트폰 스피커로 반대 위상의 소리를 내는 것이 목표입니다.

- **주소**: https://mingom01.github.io/noisecanceling/
- 아이폰(Safari)과 안드로이드(Chrome) 모두 같은 주소로 엽니다.

| 단계 | 페이지 | 상태 |
|---|---|---|
| 1단계 | `index.html` — 합성 소음으로 상쇄를 재현하는 시뮬레이터 | 완료 |
| 2단계 | `measure.html` — 폰의 입출력 지연, 피드백 경로, AI 계산 속도 측정 | 완료 (실기기 측정 필요) |
| 3단계 | 실시간 상쇄 모드 | 2단계 측정 결과를 보고 설계 |
| 4단계 | 고정 지점에서 상쇄 ON/OFF 실측 | 예정 |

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

## 폴더 구조

```
index.html               1단계 시뮬레이터
measure.html             2단계 측정
css/style.css
model/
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
| 2단계 전체 (브라우저 가상 루프백) | 지연 0ms → 20.6ms, 23.4ms → 44.0ms (차이 정확히 23.4ms, 20.6ms는 브라우저 가상 마이크 경로의 기본 지연) |

```bash
cd test
node compare_fixtures.mjs <onnxruntime-node 설치 폴더>   # Python ↔ JS 일치
node simulate_check.mjs <onnxruntime-node 설치 폴더>     # 1단계 유형별 성능
node measure_analysis.mjs                                # 2단계 분석 정확도
```

## PC에서 실행

```bash
python -m http.server 8000      # 또는 py -m http.server 8000
```

`http://localhost:8000`을 엽니다. 폰에서 마이크를 쓰려면 https 주소(GitHub Pages)로 열어야 합니다.

## 주의

- 1단계의 dB는 스피커·공간의 음향 전달을 이상적(P = S = 1)으로 가정한 시뮬레이션 값이며 실제 소음계 측정값이 아닙니다.
- 소음 생성 규칙은 학습 데이터와 같지만 난수가 달라 같은 파형은 아닙니다. Mixed 성분의 세부 범위는 AM·FM 규칙 범위를 사용했습니다.
- 측정·실험은 작은 볼륨으로 시작하고 귀에 가까이 대지 마세요.
