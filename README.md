# drive

바닷가 길을 빠르게 달리는 브라우저 드라이브 게임. 혼자 자유롭게 달리거나, 기록을 재거나, AI 나 친구와 겨룬다.

| 조작 | 키보드 | 게임패드 |
| --- | --- | --- |
| 가속 / 브레이크·후진 | W / S, ↑ / ↓ | RT / LT |
| 핸들 | A / D, ← / → | 왼쪽 스틱 |
| 드리프트 | 꺾으면서 Space | A 또는 RB |
| 부스트 (Free 제외) | 바가 가득 차면 Shift | X |
| 도로로 복귀 | R | Y |
| 메뉴 (시드, 그래픽, 소리) | Esc | Start |
| 조작감 패널 | ` | |

**[roshikey.com/drive](https://roshikey.com/drive/)** 에서 바로 할 수 있다.

휴대폰과 태블릿에서는 화면을 만져서 달린다. 가속은 저절로 되고, 왼쪽을 좌우로 밀어 핸들을 꺾고, 오른쪽의 드리프트, 브레이크, 부스트 버튼을 누른다. 화면을 만지면 버튼이 나타나고, 키보드, 마우스, 게임패드를 쓰면 사라진다. 가로로 드는 것이 좋다. 코드는 `src/ui/touch.ts` 에 있다.

## 모드

| 모드 | 상대 | 끝나는 때 | 결과 |
| --- | --- | --- | --- |
| Free | 없음 | 끝없이 달린다 | 없음 |
| Time Match | 없음 | 결승선을 통과할 때 | 걸린 시간과 최고 기록 1~3위 |
| AI Match | AI 11대 | 내가 결승선을 통과할 때 | 전체 순위 |
| Duel Match | 친구 1명 또는 AI 1대 | 누구든 먼저 통과할 때 | 승자 |

Free 를 뺀 세 모드는 약 10km 를 달리는 레이스다.

- **복귀**: R 로 도로에 돌아오면 1초 동안 시동이 꺼진다. Free 에서는 바로 출발한다.
- **부스트**: 드리프트로 700m 를 미끄러져 바를 가득 채우면 4초 동안 쓸 수 있다.
- **충전 발판**: 길 바깥쪽의 푸른 발판을 밟으면 바가 25% 찬다. 발판 하나에 한 번만 받는다.
- **공사 구간**: 200m 앞부터 표지판으로 알려 주고 1~2차로를 막는다.
- **조작감**: 레이스에서는 모두 기본값으로 달린다. 조작감 패널은 Free 에서만 열린다.
- **난이도**: AI 는 쉬움, 보통, 어려움 가운데 고른다. 내 속도에 맞춰 빨라지거나 느려지지 않는다.

### 친구와 하기

Duel Match 에서 "친구와 하기"를 누르고 방을 만든 뒤, 링크를 복사해 친구에게 보낸다. 친구가 링크를 열고 참가하면 방장이 시작한다.
두 브라우저를 직접 잇기 때문에 상대가 내 IP 주소를 알 수 있다. 아는 사람과만 한다.
연결에는 [PeerJS](https://peerjs.com) 와 그 무료 중계 서버를 쓴다. 코드는 `src/net/` 에 있다.

## 주소

| 주소 | 화면 |
| --- | --- |
| `/drive/` | 메인 화면 |
| `/drive/?seed=값` | Free 로 바로 시작 |
| `/drive/?mode=time&seed=값` | Time Match 준비 화면 |
| `/drive/?mode=ai&seed=값` | AI Match 준비 화면 |
| `/drive/?mode=duel&seed=값` | Duel Match 준비 화면 |
| `/drive/?mode=duel&room=코드` | 친구가 만든 방에 참가하는 화면 |


같은 시드면 누가 어디서 열어도 같은 맵이다.
시드마다 산길, 고속, 롤러코스터, 종합 가운데 한 가지 성격이 정해지고, 준비 화면에서 볼 수 있다. 성격별 수치는 `src/world/gen/mapStyle.ts` 에 있다.
시간대(새벽, 노을, 밤)와 날씨(맑음, 안개, 비)도 시드가 정한다. 비가 오면 누구나 접지가 0.85배가 된다. 수치는 `src/world/gen/weather.ts` 에 있다.
발판과 공사 구간의 자리는 `src/world/gen/extras.ts` 가 정한다. Free 에는 없다.
맵 생성 코드는 `src/world/gen/` 에 있고, 시드와 좌표만으로 결과가 정해진다.

## 내 컴퓨터에서 실행

[Node.js](https://nodejs.org) 22 이상이 필요하다.

- `npm install` 필요한 부품 내려받기 (처음 한 번)
- `npm run dev` 실행. 화면에 나온 주소를 브라우저로 연다
- `npm test` 자동 테스트
- `npm run bench -- --against before` AI 11대를 여러 맵에서 완주시켜 저장해 둔 값과 비교

조작감 수치는 `src/config/tuning.ts`, 레이스 규칙의 수치는 `src/config/race.ts`, AI 의 난이도는 `src/config/ai.ts`, 해 높이나 안개 같은 분위기 값은 `src/config/look.ts` 에 모여 있다.
길 폭과 가드레일, 터널 벽의 자리는 `src/world/gen/width.ts` 에 있다. 바꾸면 `assets/blender/structures.py` 로 터널과 다리도 다시 만들어야 한다.

## 배포

`main` 이 바뀌면 GitHub Actions 가 테스트하고, 통과하면 빌드해서 사이트에 올린다.
설정은 `.github/workflows/deploy.yml` 에 있다. 빌드 결과물은 저장소에 넣지 않는다.

## 3D 모델

모델은 모두 `assets/blender/` 의 블렌더 파이썬 스크립트로 만든다. 게임은 `public/models/` 의 압축된 GLB 를 읽고,
불러오지 못하면 코드로 만든 임시 모델을 쓴다.

```bash
pip install bpy pillow scipy scikit-image
python assets/blender/car.py - final
python assets/blender/roadside.py - final
python assets/blender/nature_tex.py
python assets/blender/nature.py bake rock cliff
python assets/blender/nature.py billboards
python assets/blender/nature.py export
python assets/blender/structure_tex.py
python assets/blender/structures.py export
npm run models
npm run rivals
```

첫 줄은 블렌더(5.3)를 파이썬 모듈로 설치한다. 파이썬 3.13 이 필요하다.
`python assets/blender/car.py 폴더 draft 0123` 은 여러 각도의 확인용 그림만 뽑는다.
`npm run rivals` 는 내 차 모델을 줄여 상대 차 모델을 만든다. 블렌더 없이 된다.
`npm run models roadside` 처럼 이름을 주면 그것만 압축한다.

도로 포장과 전봇대의 질감은 [Poly Haven](https://polyhaven.com) 의 CC0 텍스처(`asphalt_pit_lane`, `brushed_concrete`)로 만들었다.
나무껍질은 `pine_bark`, `bark_willow_02`, 바위와 절벽은 `rock_face_03`, `cliff_side` 를 썼다.
스크립트가 필요할 때 내려받는다.

### 프레임 기록

시드 `bench`, 640×360, 소프트웨어 렌더러. 시간은 그래픽카드와 다르니 앞뒤 비율만 본다.

| 상태 | 드로우콜 (세 곳) | 삼각형 | 그리는 시간 (높음) | 로딩 (압축) |
| --- | --- | --- | --- | --- |
| 교체 전 (`f980531`) | 228 / 238 / 258 | 113 / 137 / 151만 | 349 / 414 / 448 ms | 0.2 MB |
| 차 교체 | 187 / 197 / 217 | 131 / 155 / 169만 | 397 / 462 / 484 ms | 3.6 MB |
| 도로 시설 | 200 / 215 / 237 | 139 / 161 / 180만 | 428 / 496 / 527 ms | 8.4 MB |
| 자연물 | 190 / 200 / 215 | 91 / 99 / 113만 | 460 / 537 / 522 ms | 24 MB |

마지막 묶음은 컴퓨터 상태에 따라 흔들리지 않게, 교체 전과 지금을 같은 자리에서 번갈아 그려 비교했다.
구조물은 시작한 뒤에 따로 받는다(10.9 MB). 처음에 받는 양은 그대로다.

그 뒤 바위, 절벽, 구조물의 그림을 더 작게 압축해서 처음에 받는 모델은 24.1 → 18.4 MB, 구조물은 11.0 → 6.1 MB 가 됐다.
그림마다 다른 압축 설정은 `tools/models.config.mjs` 의 `each` 에 적는다.

| 자리(시드 `bench`) | 높음: 교체 전 → 지금 | 낮음: 교체 전 → 지금 |
|---|---|---|
| 출발점 (z 30) | 378 → 372 ms | 202 → 196 ms |
| 마을 (z 440) | 449 → 428 ms | 209 → 208 ms |
| 다리 (z 2430) | 441 → 424 ms | 204 → 210 ms |
| 휴게소 (z 4800) | 429 → 410 ms | 213 → 211 ms |
| 터널 앞 (z 7120) | 426 → 434 ms | 210 → 226 ms |
| 터널 안 (z 7230) | 468 → 496 ms | 225 → 255 ms |

자연물을 잴 때 교체 전 버전도 다시 재니 377 / 445 / 473 ms 였다.

### 구조물이 놓이는 자리

1.3~3.3km 마다 터널, 다리, 휴게소 중 하나가 나온다. 세 구간을 지나면 셋을 모두 보게 된다. 구간마다 집 서너 채가 모인 마을이 있고,
바다 쪽 곶에는 등대가 선다. 자리는 모두 시드와 좌표로 정해진다(`src/world/gen/sites.ts`). 그 자리에 맞춰 산과 골짜기도 함께 만들어진다.

### 6차선으로 넓힌 뒤

같은 방법으로 2차선일 때와 번갈아 그려 비교했다(높음).

| 자리(시드 `bench`) | 2차선 → 6차선 | 삼각형 |
|---|---|---|
| 출발점 (z 60) | 345 → 349 ms | 78 → 75만 |
| 마을 (z 440) | 389 → 374 ms | 83 → 77만 |
| 다리 (z 2430) | 401 → 395 ms | 69 → 68만 |
| 휴게소 (z 4830) | 372 → 360 ms | 88 → 83만 |
| 터널 앞 (z 7120) | 399 → 417 ms | 92 → 85만 |
| 터널 안 (z 7230) | 424 → 420 ms | 70 → 69만 |
