# drive

노을 지는 길을 빠르게 달리는 브라우저 드라이브 게임. 점수도 순위도 없다.

| 조작 | 키보드 | 게임패드 |
| --- | --- | --- |
| 가속 / 브레이크·후진 | W / S, ↑ / ↓ | RT / LT |
| 핸들 | A / D, ← / → | 왼쪽 스틱 |
| 드리프트 | 꺾으면서 Space | A 또는 RB |
| 도로로 복귀 | R | Y |
| 메뉴 (시드, 그래픽, 소리) | Esc | Start |
| 조작감 패널 | ` | |

**[roshikey.com/drive](https://roshikey.com/drive/)** 에서 바로 할 수 있다. (PC 브라우저)

## 시드

주소 뒤에 `?seed=값` 을 붙이면 그 시드의 맵이 열린다. 같은 시드면 누가 어디서 열어도 같은 맵이다.
맵 생성 코드는 `src/world/gen/` 에 있고, 시드와 좌표만으로 결과가 정해진다.

## 내 컴퓨터에서 실행

[Node.js](https://nodejs.org) 22 이상이 필요하다.

- `npm install` 필요한 부품 내려받기 (처음 한 번)
- `npm run dev` 실행. 화면에 나온 주소를 브라우저로 연다
- `npm test` 자동 테스트

조작감 수치는 `src/config/tuning.ts`, 해 높이나 안개 같은 분위기 값은 `src/config/look.ts` 에 모여 있다.

## 배포

`main` 이 바뀌면 GitHub Actions 가 테스트하고, 통과하면 빌드해서 사이트에 올린다.
설정은 `.github/workflows/deploy.yml` 에 있다. 빌드 결과물은 저장소에 넣지 않는다.
