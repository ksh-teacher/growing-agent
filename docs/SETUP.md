# 서버(Cloudflare Worker) 연결 안내 (교사용)

화면은 GitHub Pages에 이미 올라가 있다. Claude를 부르는 서버(Worker)만 연결하면 실제로 동작한다.
아래 명령은 모두 PowerShell에서 실행한다. 계정 가입·로그인·키 입력은 교사가 직접 한다.

## 0. 준비물

- Cloudflare 무료 계정: https://dash.cloudflare.com/sign-up
- Anthropic API 키: https://platform.claude.com (결제 등록 필요)
- 권장: Anthropic Console에서 **월 지출 한도**를 먼저 정해 둔다.

## 1. 설치와 로그인

```powershell
cd C:\dev\growing-agent\worker
npm install
npx wrangler login
```

브라우저가 열리면 Cloudflare에 로그인하고 허용한다.

## 2. 데이터베이스(D1) 만들기

```powershell
npx wrangler d1 create growing-agent
```

출력된 `database_id` 값을 `worker/wrangler.toml`의 `REPLACE_WITH_YOUR_D1_ID` 자리에 붙여 넣는다. 그다음 표를 만든다.

```powershell
npm run db:remote
```

## 3. 비밀값 등록 (저장소에는 절대 넣지 않는다)

명령을 실행하면 값을 입력하라는 창이 나온다.

```powershell
npx wrangler secret put ANTHROPIC_API_KEY
```

```powershell
npx wrangler secret put CLASS_CODES
```

반 코드는 쉼표로 여러 개 넣을 수 있다. 예: `sunflower3,maple7`. 반 코드마다 따로 에이전트가 자란다.

```powershell
npx wrangler secret put ADMIN_CODE
```

관리 코드는 반 기록 초기화에 쓴다. 학생에게 알려 주지 않는다.

## 4. 배포

```powershell
npm run deploy
```

마지막에 `https://growing-agent.<계정이름>.workers.dev` 주소가 나온다.

## 5. 화면과 연결

`web/config.js`의 `WORKER_URL`에 위 주소를 넣고 커밋·푸시하면 GitHub Pages가 자동으로 다시 배포된다.

```powershell
cd C:\dev\growing-agent
git add web/config.js
git commit -m "Worker 주소 연결"
git push
```

연결 전에도 입장 화면의 '서버 주소 설정'에 주소를 직접 넣으면 쓸 수 있다.

## 6. 확인

- `https://<Worker 주소>/api/health`를 열어 `"mock": false`가 보이면 Claude와 연결된 것이다.
- 사이트(https://ksh-teacher.github.io/growing-agent/)에 반 코드와 팀 이름으로 입장해 지시를 하나 보내 본다.

## 운영 설정 (`worker/wrangler.toml`의 `[vars]`)

| 이름 | 기본값 | 뜻 |
|---|---|---|
| `DAILY_LIMIT_PER_CLASS` | 300 | 반별 하루 질문 한도 |
| `PER_MINUTE_LIMIT_PER_TEAM` | 6 | 팀별 1분 질문 한도 |
| `MOCK_MODE` | 0 | 1이면 Claude를 부르지 않고 모의 응답만 돌려준다 |
| `ALLOWED_ORIGINS` | GitHub Pages 주소 등 | 이 주소에서 온 요청만 받는다 |

바꾼 뒤에는 `npm run deploy`를 다시 실행한다.

## 반 기록 초기화

새 학기나 시연 전에 성장 기록을 비울 때 쓴다. 되돌릴 수 없다.

```powershell
curl.exe -X POST "https://<Worker 주소>/api/admin/reset" -H "X-Class-Code: <반 코드>" -H "X-Team: admin" -H "X-Admin-Code: <관리 코드>"
```

## 로컬에서 시험하기 (키 없이)

```powershell
cd C:\dev\growing-agent\worker
npm run db:local
npx wrangler dev --port 8787
```

`worker/.dev.vars`가 모의 모드와 반 코드 `demo`를 켠다(이 파일은 저장소에 올라가지 않는다). 다른 창에서 화면을 띄운다.

```powershell
cd C:\dev\growing-agent\web; python -m http.server 5500
```

http://127.0.0.1:5500 에서 반 코드 `demo`, 서버 주소 `http://127.0.0.1:8787`로 입장한다.
