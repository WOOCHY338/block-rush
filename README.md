# BLOCK RUSH

유저가 만든 맵에서 최대 8명이 동시에 달리는 **2D 픽셀 플랫포머 레이싱** 웹게임입니다.
맵 에디터로 코스를 만들고, 공방(방)에서 친구들과 레이스하고, 코인으로 캐릭터와 마이룸을 꾸밉니다.

- 플레이: **https://blockdash.kro.kr** (GitHub Pages + 커스텀 도메인)
- 같은 사이트: https://woochy338.github.io/block-rush/
- 게임 서버는 없습니다. 정적 웹페이지 + Supabase + 브라우저끼리 P2P 연결로 돌아갑니다.

## 구조

```
브라우저 (Vite + React 정적 사이트, GitHub Pages)
 ├─ Supabase
 │   ├─ Auth: 게스트(익명 로그인) + Google 로그인
 │   ├─ DB: 프로필, 마이룸 하트, 출시된 유저맵, 좋아요, 플레이 수, 기록(+리플레이)
 │   └─ Realtime: presence 채널 `br-lobby` = 공방 방 목록, broadcast = P2P 연결 신호(시그널링)만
 └─ 공방 레이스: P2P (WebRTC DataChannel)
     방장 브라우저가 방/레이스를 직접 돌리고(src/shared/room/host.ts) 다른 플레이어가 방장에게 연결
```

| 폴더 / 파일 | 내용 |
| --- | --- |
| `src/shared/` | 물리(60Hz 고정 스텝, 결정론적), 맵 데이터·검증, 타일 정의(`tiles.ts`), 경제 규칙(`profile.ts`), 공식 맵(`officialMaps.ts`), 완주 검증 봇(`solver.ts`) |
| `src/shared/room/` | `host.ts` 방(입장·준비·채팅·방장 위임), `race.ts` 레이스 시뮬레이션·순위·종료 판정 |
| `src/client/net/` | `supabase.ts` 클라이언트·설정, `backend.ts` DB/RPC 호출, `socket.ts` 공방 API, `p2p.ts` WebRTC, `signaling.ts` Supabase/로컬 시그널링, `mapcodec.ts` 맵 압축 |
| `src/client/game/`, `editor/`, `ui/` | 캔버스 렌더러·입력·사운드, 맵 에디터, 화면들 |
| `supabase/schema.sql` | 테이블, RLS, RPC, 트리거 (여러 번 실행해도 안전) |
| `.github/workflows/` | `pages.yml` 배포, `keepalive.yml` Supabase 깨우기, `supabase-schema.yml` 스키마 테스트 |

## 게임 기능

- **공방**: 공개/비밀번호 방, 최대 8명, 준비 → 방장 시작, 방장 위임/강퇴, 채팅, 맵 고르기 또는 랜덤. 1등 도착 후 10초 카운트다운, 못 들어온 사람은 공동 최하위(DNF).
- **맵 에디터**: 그리기/채우기/지우개/선택/움직이는 발판, 실행 취소, 테스트 플레이(T, Shift+T), 테마·배경음악·2단 점프·러시 대시 설정. **출시하려면 처음부터 직접 완주해야 합니다.**
- **유저맵**: 추천·인기·최신·많이 플레이·난이도·검색, 제작자 랭킹, 맵별 기록 랭킹, 좋아요.
- **매일 접속**: 출석 보상, 오늘의 미션, 상점(색·모자·얼굴·트레일·가구·벽지), 마이룸 꾸미기와 하루 한 번 하트.
- **튜토리얼**: 처음 가입하면 자동으로 열리는 1분짜리 연습 코스(`src/shared/tutorial.ts`). 메뉴에서 다시 할 수 있고 건너뛸 수 있음.
- **조작**: `A` `D`/방향키 이동, `Space` `W` `↑` 점프, `Shift` `X` `K` 러시 대시, 모바일은 터치 버튼.

## 기믹

**러시 대시**: `Shift` / `X` / `K`로 빠르게 돌진합니다. 맵 설정의 **"러시 대시 허용"**을 켠 맵에서만 쓸 수 있고, 땅에 닿으면 다시 충전됩니다.

| 타일 | 설명 |
| --- | --- |
| 점프 발판 | 밟으면 높이 튀어 올라요. |
| 붕괴 블록 | 밟으면 흔들리다 무너지고, 잠시 뒤 다시 생겨요. |
| 금간 블록 | 러시 대시로 들이받으면 부서져요. (리스폰 시 복구) |
| ON/OFF 스위치 | 머리로 치거나, 위에 착지하거나, 대시로 박으면 빨강/파랑이 바뀌어요. |
| 빨강 블록 / 파랑 블록 | 스위치가 빨강(OFF) / 파랑(ON)일 때만 단단해요. |
| 비트 블록 A / B | 2초마다 번갈아 나타나요. 사라지기 전 깜빡이고, 모두에게 같은 박자예요. |
| 대시 패널 (→ / ←) | 밟고 지나가면 그 방향으로 초고속 가속! 바닥 위에 두세요. |
| 컨베이어 (→ / ←) | 위에 선 플레이어를 그 방향으로 실어 날라요. |
| 러시 오브 | 대시가 없을 때 먹으면 대시 1회 충전. 공중 연속 대시의 핵심! |
| 포털 (주황 / 보라) | 같은 색 포털끼리 두 개씩 짝지어 순간이동해요(왼→오, 위→아래 순서로 짝). 속도는 그대로 유지돼요. |

**기믹 공식 맵 4개** (기존 7개에 추가)

| 맵 | 난이도 | 내용 |
| --- | --- | --- |
| 러시 입문 | 2 | 러시 대시 연습. 금간 벽 부수기, 대시 패널과 러시 오브로 넓은 구멍 건너기 |
| 스위치 공장 | 3 | ON/OFF 스위치로 빨강·파랑 블록 바꾸기, 박자 맞춰 비트 블록 건너기 |
| 포털 동굴 | 3 | 무너지는 다리를 멈추지 말고 달리고, 포털로 바위 벽 통과 |
| 러시 아워 | 5 | 모든 기믹이 총출동하는 화산 코스 |

**새 배경 맵 5개** (맵마다 전용 테마, 유저 맵 에디터에서도 쓸 수 있음)

| 맵 | 난이도 | 봇 기록 | 테마 |
| --- | --- | --- | --- |
| 벚꽃 하늘정원 | 1 | 29초 | 벚꽃 (2단 점프) |
| 네온 시티 | 2 | 29초 | 사이버펑크 |
| 사막 유적 | 2 | 29초 | 사막 |
| 심해 유적 | 2 | 30초 | 심해 |
| 네온 외곽 | 2 | 50초 | 도시 외곽 |

## 무료 플랜 아끼기

Supabase 무료 플랜 안에서 버티도록 이렇게 만들었습니다.

- **임시저장 맵은 브라우저에만** 저장하고, 출시한 맵만 업로드합니다. 출시 취소하면 행이 지워집니다.
- **맵 데이터 압축**: deflate + base64(`z1:`), 보통 5~20배 작아지고 최대 48KB.
- **이미지 저장 없음**: 맵 카드 썸네일은 약 200바이트짜리 `mini` 미리보기를 브라우저에서 그립니다.
- **캐싱**: 맵 데이터는 id + 수정 시각 기준으로 localStorage에 저장(약 1.5MB), 목록/상세/기록은 짧은 메모리 캐시. 목록은 요약 컬럼만 가져오고 `COUNT(*)` 대신 limit+1.
- **저장 모으기**: 프로필 저장은 1.5초 디바운스로 한 번의 RPC, 혼자 달리기 플레이 수도 모아서 보냅니다.
- **카운터는 RPC로**: `bump_plays`, `toggle_like`, `submit_record`.
- **로비는 presence만**: DB 변경 구독(`postgres_changes`)을 쓰지 않아 DB 부하가 없습니다. 레이스 데이터는 P2P로만 오갑니다.
- **keep-alive**: 무료 프로젝트는 7일 동안 요청이 없으면 일시정지되므로 `keepalive.yml`이 3일마다 한 번 핑을 보냅니다.

## 지금 배포 상태

- Supabase 프로젝트(서울 리전)는 이미 만들어져 있고 `schema.sql`도 적용되어 있습니다.
- `main`에 push하면 `pages.yml`이 빌드해서 GitHub Pages에 올립니다. 이때 저장소 **Variables** `SUPABASE_URL`, `SUPABASE_ANON_KEY`가 빌드의 `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`로 들어갑니다.
- anon 키는 원래 공개용입니다. 데이터는 RLS와 RPC로 보호됩니다.

## 내 저장소로 포크해서 세팅하기

1. https://supabase.com 에서 프로젝트를 만듭니다.
2. **SQL Editor**에 [`supabase/schema.sql`](supabase/schema.sql) 전체를 붙여넣고 실행합니다. (업데이트할 때마다 다시 실행해도 됩니다)
3. **Authentication → Sign In / Providers → Allow anonymous sign-ins** 켜기 (게스트로 시작하기에 필요).
4. GitHub 저장소 **Settings → Secrets and variables → Actions → Variables**에 `SUPABASE_URL`, `SUPABASE_ANON_KEY` 추가 (Supabase **Project Settings → API**에서 복사).
5. **Settings → Pages**에서 Source를 GitHub Actions로 두고, 커스텀 도메인을 쓰면 여기에 입력합니다.

**Google 로그인** (선택)

1. Google Cloud Console → **OAuth 동의 화면** 설정(범위: email, profile, openid). 테스트 모드에서는 등록한 테스트 사용자만 로그인되니, 모두에게 열려면 "앱 게시"를 누르세요.
2. **사용자 인증 정보 → OAuth 클라이언트 ID → 웹 애플리케이션** 생성
   - 승인된 리디렉션 URI: `https://<프로젝트-ref>.supabase.co/auth/v1/callback`
3. Supabase **Authentication → Sign In / Providers → Google**을 켜고 Client ID / Client Secret 입력.
4. Supabase **Authentication → URL Configuration**
   - Site URL: `https://blockdash.kro.kr`
   - Redirect URLs: `https://blockdash.kro.kr/**`, `https://woochy338.github.io/block-rush/**`, `http://localhost:5173/**`
5. 게스트 계정에 구글을 연결할 수 있게 **Allow manual linking**을 켭니다.

자세한 설명과 DB 구조는 [`supabase/README.md`](supabase/README.md)를 보세요.

## 로컬 개발

```powershell
npm install
npm run dev        # http://localhost:5173 (또는 START.bat 더블클릭)
npm test           # 맵 완주·기믹·멀티플레이(P2P 방 로직)·경제·DB 스키마 테스트
npm run typecheck
```

- Supabase에 붙이려면 `src/client/.env.local`을 만듭니다 (Vite 루트가 `src/client`라서 여기 둡니다):
  ```
  VITE_SUPABASE_URL=https://xxxx.supabase.co
  VITE_SUPABASE_ANON_KEY=eyJ...
  ```
  설정이 없으면 오프라인 모드(브라우저 저장)로 동작합니다.
- **Supabase 없이 공방 테스트**: `http://localhost:5173/?p2p=local`을 탭 두 개로 열면 BroadcastChannel로 서로 연결됩니다.

## 네트워크 참고

P2P 연결은 기본으로 **STUN만** 씁니다. 학교·회사 네트워크나 일부 모바일 데이터처럼 막힌 환경에서는 방장에게 연결이 안 될 수 있습니다.
이럴 때는 공방 로비의 **"연결 도움말"**에서 TURN 서버를 추가할 수 있습니다
(예: `[{"urls":"turn:turn.example.com:3478","username":"id","credential":"pw"}]`).

## 솔직한 한계

- **경제(코인·출석·미션·상점)는 클라이언트가 계산하고 DB가 검사**합니다. 하루 한도, 아이템 값, 출석 날짜를 서버가 확인합니다. 자세한 내용과 관리자 계정은 [supabase/ANTICHEAT.md](supabase/ANTICHEAT.md).
- **랭킹 기록**은 입력 리플레이와 함께 저장되고, 보는 사람의 브라우저가 상위 기록을 다시 시뮬레이션해서 시간이 안 맞는 기록은 숨깁니다.
- **방장이 레이스 도중에 나가면 그 레이스는 종료**됩니다. (대기 중이면 다른 사람이 방장을 넘겨받습니다.)
