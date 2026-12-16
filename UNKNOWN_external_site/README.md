# UNKNOWN 우주 교신 · 외부 사이트 배포 안내

이 폴더를 GitHub에 올리고 Cloudflare에 연결하면 `https://unknown-chat.(내계정).workers.dev` 같은 주소의 웹사이트가 생깁니다.
내 컴퓨터에서 프로그램을 설치하거나 실행할 필요는 없습니다. 모든 단계는 웹 브라우저에서 합니다.

## 폴더 구성

| 경로 | 내용 |
| --- | --- |
| `public/index.html` | 채팅 화면 (아티팩트와 같은 화면, 답장만 Gemini로) |
| `public/assets/` | 심볼, 프로필, 아바타 이미지 |
| `public/prompts/` | 멤버별 캐릭터 프롬프트 3개 |
| `src/index.js` | 사이트 서버. 화면의 대화를 Gemini API로 보내고 답장을 돌려줌 |
| `wrangler.toml` | Cloudflare 설정 (사용할 Gemini 모델 이름 포함) |

## 준비물 (모두 무료 계정)

- Google AI Studio 계정: Gemini API 키 발급
- GitHub 계정
- Cloudflare 계정

## 1. Gemini API 키 만들기

1. Google AI Studio에 로그인해 API 키를 만듭니다.
2. 키를 메모장에 복사해 둡니다. 이 키는 다른 사람에게 보여 주거나 GitHub에 올리면 안 됩니다.

## 2. GitHub에 올리기

1. GitHub에서 새 저장소를 만듭니다. 이름 예: `unknown-chat` (Public, Private 모두 가능)
2. 저장소 화면에서 **Add file → Upload files**를 누릅니다.
3. 이 압축을 푼 폴더 **안의 내용물**(`public`, `src`, `wrangler.toml`, `package.json`, `README.md`, `.gitignore`)을 끌어다 놓고 **Commit changes**를 누릅니다.
   - `wrangler.toml`이 저장소 맨 위(첫 화면)에 보여야 합니다. 폴더째 한 번 더 감싸서 올리면 배포가 실패합니다.

## 3. Cloudflare에 연결하기

1. Cloudflare 대시보드에서 **Workers & Pages → Create application**을 누릅니다.
2. Git 저장소 가져오기(Import a repository)를 고르고, 처음이면 GitHub 연결을 허용합니다.
3. `unknown-chat` 저장소를 고릅니다.
4. 설정 화면에서 배포 명령(Deploy command)이 `npx wrangler deploy`인지 확인하고 **Save and Deploy**를 누릅니다.
5. 배포가 끝나면 `workers.dev`로 끝나는 주소가 생깁니다.

## 4. API 키 넣기

1. 만들어진 Worker 화면에서 **Settings → Variables and Secrets**로 갑니다.
2. **Add**를 눌러 종류는 **Secret**, 이름은 `GEMINI_API_KEY`, 값은 1번에서 복사한 키를 넣고 저장합니다.
3. 저장 후 다시 배포(Deploy)가 필요하다고 나오면 배포합니다.

## 5. 확인하기

1. `주소/api/health`를 열어 `"key":true`가 보이면 키가 들어간 것입니다.
2. 사이트 주소로 들어가 세 멤버와 한두 마디씩 대화하고, 원카드 타로를 한 번 봅니다.
3. 테스터 가이드의 QR과 주소를 새 주소로 바꿉니다.

## 문제가 생겼을 때

| 화면에 보이는 것 | 원인 | 할 일 |
| --- | --- | --- |
| "우주 통신 장비를 점검하고 있어요" | API 키가 없음 | 4번을 다시 확인 |
| "지금은 우주 통신이 혼잡해요" | Gemini 무료 사용량 한도에 걸림 | 잠시 뒤 다시 시도. 한도는 AI Studio에서 확인 |
| "신호가 닿지 않았어요" | 모델 이름이 맞지 않거나 일시 오류 | `wrangler.toml`의 `GEMINI_MODEL`을 AI Studio에서 쓸 수 있는 모델 이름으로 바꾸고 다시 올리기 |
| 화면이 아예 안 뜸 | 파일이 폴더째 한 겹 더 감싸져 올라감 | 2-3번처럼 내용물만 다시 올리기 |

## 알아 둘 점

- 첫 번째 모델(`gemini-3.8-flash`)이 한도에 걸리면 두 번째 모델(`gemini-3.5-flash-lite`)로 자동으로 넘어갑니다.
- Gemini 무료 등급에서 보낸 대화는 Google의 제품 개선에 쓰일 수 있습니다. 랜딩 화면에 이 내용을 안내해 두었습니다.
- 교신 기록은 Claude 아티팩트 버전과 마찬가지로 테스터 기기의 브라우저에만 저장됩니다.
- 이 버전은 테스트용으로 챕터가 열리는 교신 횟수를 15·25·35·45회로 낮춰 두었습니다.
- 수정한 파일을 GitHub에 다시 올리면 Cloudflare가 자동으로 다시 배포합니다.
