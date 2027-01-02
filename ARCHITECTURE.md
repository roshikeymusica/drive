# 코드 지도

이 코드를 복사해서 다음 게임을 만들 때 어디를 볼지 적은 문서다. 실행과 배포 방법은 `README.md`, 왜 그렇게 정했는지는 `MATCH_PLAN.md` 에 있다.

모든 것은 `src/main.ts` 에서 만나고, 화면을 그리는 루프도 거기 있다. 물리는 `core/fixedStep.ts` 로 항상 1/120초씩 계산하고, 그 사이는 이어 그린다.
모드는 저마다 `modes/modes.ts` 의 `Play` 를 구현하고, 루프는 지금 켜진 `Play` 하나만 부른다.

## 어디에 있는지

### 차량 물리
| 파일 | 하는 일 |
| --- | --- |
| `vehicle/physics.ts` | 차의 상태(`CarState`)와 한 걸음(`stepCar`). 화면과 무관한 계산이다. 내 차, AI, 친구의 차가 모두 쓴다 |
| `config/tuning.ts` | 조작감 수치. 게임 안의 조절 창은 `ui/debugPanel.ts` |
| `vehicle/collision.ts`, `vehicle/crash.ts`, `vehicle/boxPush.ts` | 나무나 바위와의 충돌, 차끼리의 충돌, 네모난 것 밀어내기 |
| `world/worldGround.ts`, `world/obstacles.ts` | 차가 딛는 땅의 높이와 접지, 부딪히는 물건의 목록 |
| `vehicle/carModel.ts`, `carMotion.ts`, `fleet.ts`, `chaseCamera.ts` | 내 차의 모습, 기울기와 바퀴, 상대 차의 모습, 따라가는 카메라 |

### 맵 생성
| 파일 | 하는 일 |
| --- | --- |
| `core/random.ts` | 시드 난수. 맵에는 `Math.random` 을 쓰지 않는다 |
| `world/gen/` | 시드와 좌표만으로 맵을 계산한다. 화면을 모른다 |
| ├ `road.ts`, `segments.ts`, `mapStyle.ts`, `width.ts` | 길 모양, 길의 구간, 맵 성격, 길 폭 |
| ├ `terrain.ts`, `plants.ts`, `grass.ts`, `roadside.ts`, `sites.ts` | 땅, 나무와 바위, 풀, 가드레일과 표지판, 터널과 다리와 집 |
| ├ `course.ts`, `extras.ts`, `weather.ts` | 결승선까지의 코스, 발판과 공사 구간, 시간대와 날씨 |
| └ `chunk.ts` | 위의 것을 256m 칸 하나로 모은다 |
| `world/chunkWorker.ts`, `world/chunkManager.ts` | 따로 도는 일꾼이 칸을 만들고, 차 주변의 칸만 남긴다 |
| `world/coastWorld.ts` 와 `world/` 의 나머지 | 계산한 맵을 화면에 그린다. 빛과 하늘은 `atmosphere.ts`, `sky.ts` |

난수를 부르는 순서나 번호를 바꾸면 같은 시드의 맵이 달라진다.

### AI
| 파일 | 하는 일 |
| --- | --- |
| `config/ai.ts` | 난이도와 운전 솜씨의 수치 |
| `modes/track.ts` | AI 가 보는 길: 레이싱 라인, 커브, 공사 구간 |
| `modes/driver.ts`, `modes/boostPlan.ts` | 핸들, 가속, 추월, 드리프트를 정하는 운전사와 부스트 쓸 곳. 사람과 같은 입력만 낸다 |
| `modes/field.ts` | AI 차들을 모아 한 걸음씩 움직인다 |
| `modes/autopilot.ts` | 결승선을 지난 내 차를 AI 에게 맡긴다 |
| `tools/bench-ai.mjs` | 화면 없이 완주시켜 기록을 잰다 (`npm run bench`) |

### 공통 UI
부스트 같은 게임 규칙을 모르는 것들이다.

| 파일 | 하는 일 |
| --- | --- |
| `ui/picker.ts` | 고르는 화면의 버튼과 옵션 줄. 다른 파일이 필요 없다 |
| `ui/menu.ts`, `ui/settings.ts` | 일시정지 메뉴, 저장되는 그래픽과 소리 설정 |
| `ui/padFocus.ts` | 게임패드로 메뉴 고르기 |
| `ui/notes.ts` | 왼쪽 위에 잠깐 뜨는 알림. 다른 파일이 필요 없다 |
| `ui/seedBar.ts`, `ui/me.ts`, `modes/route.ts` | 시드와 링크 복사, 내 이름과 번호, 주소 읽기 |
| `index.html`, `ui/style.css` | 화면의 뼈대와 모양. 모든 화면이 여기에 같이 있다 |

부스트 바(`#boost`)는 공통이 아니다. `index.html`, `style.css`, `modes/match.ts` 에 있고, 규칙은 `modes/boost.ts` 와 `config/race.ts` 다.

### 멀티플레이
| 파일 | 하는 일 |
| --- | --- |
| `net/peer.ts`, `net/dial.ts` | PeerJS 로 방을 만들고 찾기, 손님끼리 직접 잇기 |
| `net/door.ts`, `net/address.ts`, `net/bans.ts` | 입장 검사(버전, 비밀번호, 인원, 블랙리스트), IP 읽기, 블랙리스트 저장 |
| `net/pulse.ts` | 지연과 끊김 재기, 시계 맞추기 |
| `net/wire.ts`, `net/session.ts`, `net/friendField.ts` | Duel 의 메시지 형식, 두 사람의 연결, 친구의 차 |
| `net/partyWire.ts`, `net/party.ts`, `net/partyField.ts` | Custom Match 의 메시지 형식, 12명까지의 방, 사람과 AI 의 차 |
| `net/remote.ts` | 늦게 오는 상대 차를 부드럽게 잇고 충돌을 맞춘다 |
| `modes/friendMatch.ts`, `modes/customMatch.ts`, `modes/rules.ts`, `modes/judge.ts` | 방의 화면과 진행, 방의 규칙, 끝나는 때와 순위 |
| `core/awake.ts` | 탭이 가려져도 연결이 끊기지 않게 한다 |

### 입력 처리
| 파일 | 하는 일 |
| --- | --- |
| `core/input.ts` | 키보드, 게임패드, 터치를 `CarInput`(가속, 브레이크, 핸들, 드리프트, 부스트) 하나로 모은다 |
| `ui/touch.ts` | 모바일 조작과, 마지막으로 쓴 기기에 맞춰 보이고 숨기기 |

### 그 밖에
- 레이스와 모드: `modes/race.ts`(출발, 순위, 복귀), `modes/match.ts`(레이스 모드의 공통 뼈대), `modes/free.ts`, `timeMatch.ts`, `aiMatch.ts`, `duelMatch.ts`, `records.ts`(최고 기록)
- 그리기: `render/`(후처리, 품질, 모델 읽기), `fx/`(연기, 불꽃, 비), `audio/`(소리), `config/look.ts`(분위기 수치)
- 모델: `assets/blender/` 에서 만들고 `tools/` 로 압축해 `public/models/` 에 둔다

## 복사해서 다음 게임을 만들 때

**꼭 바꿀 것.** 같은 사이트(roshikey.com)에 올리면 저장소를 같이 쓰기 때문에, 안 바꾸면 두 게임의 기록과 설정이 섞인다.

- 저장 이름 `drive.` 으로 시작하는 것 모두: `ui/settings.ts`, `ui/debugPanel.ts`, `ui/me.ts`, `modes/records.ts`, `net/bans.ts`, `index.html`(`drive.update`). 한곳에 모여 있지 않으니 `'drive.` 으로 찾는다
- 방 이름 앞부분 `PREFIX`: `net/peer.ts`. 안 바꾸면 다른 게임의 방을 찾을 수 있다
- 주소 `/drive/`: `vite.config.ts`, `public/404.html`, `ui/seedBar.ts`
- 게임 이름과 설명: `index.html`, `public/404.html`, `package.json`

**떼어 쓸 때 따라오는 것.** 여기 없는 것은 게임 규칙과 얽혀 있어서 함께 고쳐야 한다.

| 쓰고 싶은 것 | 같이 가져갈 것 |
| --- | --- |
| 물리 | `vehicle/physics.ts`, `config/tuning.ts`, `config/race.ts`(부스트 수치), `core/math.ts`. 땅은 `Ground` 만 구현하면 된다 |
| 맵 | `world/gen/` 전부, `world/worldGround.ts`, `core/random.ts`, `core/math.ts`, `config/race.ts`, `config/tuning.ts`, `vehicle/physics.ts`. 그리려면 `world/` 전부 |
| 입력 | `core/input.ts`, `ui/touch.ts`, `core/math.ts`, `CarInput` 형식(`vehicle/physics.ts`), `index.html` 의 `#touch` |
| 고르는 화면 | `ui/picker.ts`, `ui/style.css` |
| 방과 연결 | `net/peer.ts`, `dial.ts`, `door.ts`, `address.ts`, `bans.ts`, `pulse.ts`, `wire.ts`. `wire.ts` 는 이 게임의 차와 시드(`modes/route.ts`)를 알고 있어서, 새 게임의 메시지에 맞게 고쳐야 한다 |

**고치고 나서 확인할 것.** `npm test`(같은 시드의 맵, 물리, 연결), `npm run bench -- --against before`(AI 기록), `npm run build`.
