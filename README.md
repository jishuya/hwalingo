# Hwalingo

React·TypeScript·Vite PWA와 Express·PostgreSQL로 구성된 언어 학습 앱이다.
개발 규칙과 기능 정책은 [PROJECT_GUIDE.md](PROJECT_GUIDE.md)에서 관리한다.

## 개발 실행

저장소 루트에서 의존성을 설치한다.

```bash
npm ci
cp backend/.env.example backend/.env
```

`backend/.env`에 DB 연결 정보, `JWT_SECRET`, 사용할 AI·OCR·SMTP 인증 정보를 설정한다.
환경 변수 목록과 예시는 [backend/.env.example](backend/.env.example)을 참고한다.

로컬 PostgreSQL 컨테이너는 다음 명령으로 시작한다. 기본 포트는 `5434`다.

```bash
docker compose up -d postgres
```

**DB 스키마와 테스트 SQL:** [docs/db.sql](docs/db.sql)은 테스트용 기준 스키마이고,
[backend/sql](backend/sql)은 변경 이력을 담은 마이그레이션이다.
[docs/sql](docs/sql)의 학습 그래프 시드·정리 SQL은 통합 테스트의 데이터 검증에도 사용한다.
이 파일들은 DB 통합 테스트에 필요하므로 보존한다. 파일 복원만으로 앱 DB가 변경되지는 않는다.

기존 앱 DB에는 적용 이력과 스키마를 확인한 뒤 필요한 변경만 적용한다.
`docs/db.sql`에는 일부 과거 변경이 이미 반영되어 있으므로 전체 마이그레이션을
무조건 순서대로 재실행하면 안 된다. 특히 `007`은 과거 즐겨찾기 구조를 전제로 하며,
`013`·`017`과 `docs/sql`에는 데이터 변경이 포함된다. 테스트 SQL 목록은 각 테스트가 관리한다.

```bash
npm run dev
```

- 프론트엔드: `http://localhost:5173`
- 백엔드: `http://localhost:5002`, 상태 확인: `/api/health`
- Vite가 `/api` 요청을 로컬 백엔드로 전달한다.
- 개별 실행: `npm run dev:frontend`, `npm run dev:backend`

## 소셜 로그인 설정

1. [카카오디벨로퍼스](https://developers.kakao.com/docs/ko/kakaologin/prerequisite)에서 카카오 로그인을 활성화하고 REST API 키의 클라이언트 시크릿을 활성화한다. 동의항목에서 프로필 닉네임을 선택으로 설정할 수 있다. 닉네임을 받으면 최초 가입 시 표시 이름으로 쓰고, 제공되지 않으면 `화링고`로 시작한다.
2. REST API 키의 카카오 로그인 리다이렉트 URI에 환경별 전체 주소를 등록한다.

   | 환경 | 카카오 콘솔에 등록할 리다이렉트 URI |
   | --- | --- |
   | 로컬 개발 | `http://localhost:5173/api/auth/kakao/callback` |
   | 운영 | `https://hwalingo.netlify.app/api/auth/kakao/callback` |

3. 백엔드 `.env`에 `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET`, 프론트엔드의 `APP_ORIGIN`을 설정한다. 로컬에서는 `http://localhost:5173`이 기본값이며, 운영에서는 `https://hwalingo.netlify.app`을 설정한다. 서버는 이 주소에 `/api/auth/kakao/callback`을 붙인다. Netlify는 기존 `/api/*` 규칙으로 콜백을 백엔드에 전달한다.
4. 기존 DB에는 백엔드 재시작 전에 `psql -v ON_ERROR_STOP=1 -f backend/sql/023_social_identities.sql`을 실행한다. 이미 `022`를 적용했다면 기존 카카오 회원번호를 `social_identities`로 옮기며 기존 회원 ID와 학습 기록을 보존한다. `022`를 적용하지 않은 DB에도 `023`을 바로 적용할 수 있다. 프론트엔드와 백엔드를 함께 반영한다.

### 네이버·구글

- [네이버 개발자 센터](https://developers.naver.com/docs/login/devguide/devguide.md)에서 네이버 로그인 API와 웹 서비스 URL(현재 `APP_ORIGIN`)을 등록하고 백엔드 `.env`에 `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`을 설정한 뒤 백엔드를 재시작한다. 제공 정보에서 별명을 선택 항목으로 설정한다.
- [Google Cloud](https://developers.google.com/identity/protocols/oauth2/web-server)에서 OAuth 동의 화면과 웹 애플리케이션 클라이언트를 설정하고 백엔드에 `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`을 설정한다. 앱은 `openid profile` 범위를 요청하고 Google 프로필의 표시 이름을 사용한다.
- 카카오·네이버·구글에서 제공한 이름은 첫 가입 때 저장한다. 이름을 받지 못하면 `화링고`로 시작한다.
- 각 콘솔에 해당 환경의 전체 콜백 URL을 등록한다. 카카오와 같은 `APP_ORIGIN` 및 `023_social_identities.sql`을 사용한다.

| 제공자 | 로컬 개발 | 운영 |
| --- | --- | --- |
| 네이버 | `http://localhost:5173/api/auth/naver/callback` | `https://hwalingo.netlify.app/api/auth/naver/callback` |
| 구글 | `http://localhost:5173/api/auth/google/callback` | `https://hwalingo.netlify.app/api/auth/google/callback` |

## 검증

```bash
npm run lint
npm run build
node --import tsx --test frontend/tests/*.test.ts
node --import tsx --test backend/src/domain/learning/*.test.ts backend/src/config/*.test.ts backend/src/services/*.test.ts
```

학습 리포트와 오답 집중 연습의 브라우저 검사는 빌드된 프론트엔드와 모의 API를 사용한다.
앱 DB에 연결하지 않으며 임시 로컬 서버와 Chrome을 실행할 수 있어야 한다.
기본 Chrome 경로는 `/usr/bin/google-chrome`이며 `CHROME_BIN`으로 변경할 수 있다.
성공 시 스크린샷 디렉터리와 검사 결과를 출력한다.

```bash
node frontend/tests/learningAnalytics.browser.mjs
```

API와 DB 통합 테스트는 다음 명령으로 실행한다.
DB 테스트는 임시 PostgreSQL 클러스터를 생성·삭제하며 앱 DB에는 연결하지 않는다.
로컬 서버와 임시 DB를 실행할 수 있는 환경이 필요하다.
PostgreSQL 실행 파일의 기본 위치는 `/usr/lib/postgresql/16/bin`이며 `PG_BINDIR`로 변경할 수 있다.
일부 테스트는 `TEST_MIGRATION_DIR`로 마이그레이션 디렉터리를 변경할 수 있다.
SQL 파일 누락은 테스트 실패로 처리하며 자동으로 제외하지 않는다.

```bash
JWT_SECRET=local-integration-test node --import tsx --test backend/src/routes/*.test.ts
```

핵심 어휘 예문 언어 검증만 확인할 때는 다음 명령을 사용한다.
정책은 [프로젝트 가이드](PROJECT_GUIDE.md#ai-문장-분석-언어-정책)를 참고한다.

```bash
node --import tsx --test backend/src/services/vocabularyLanguage.test.ts backend/src/services/sentenceVocabularyLanguages.test.ts
```

## 운영 및 배포

- `npm start`: 백엔드 `prestart`가 최신 소스를 빌드한 뒤 `backend/dist/server.js`를 실행한다.
- `npm run pm2:start`: [ecosystem.config.cjs](ecosystem.config.cjs)로 백엔드와 터널을 시작한다. 시작 전에 `npm run build -w backend`로 빌드한다.
- `npm run pm2:restart`: 백엔드를 빌드한 뒤 PM2 프로세스를 갱신한다. `pm2 restart`만 실행하면 소스 변경이 빌드에 반영되지 않는다.
- `npm run pm2:stop`: 백엔드 프로세스를 중지한다.
- 프론트엔드: [netlify.toml](netlify.toml)의 빌드 명령은 `npm run build -w frontend`, 게시 디렉터리는 `frontend/dist`다. `/api/*` 프록시와 SPA 경로 재작성도 이 파일에서 관리한다.
- 터널 설정: [deploy/cloudflared-hwalingo.yml](deploy/cloudflared-hwalingo.yml). 운영 서버에 cloudflared와 해당 인증 파일이 필요하다.

스토리 제목 번역 누락 등 최신 응답 필드 관련 오류가 나면 실행 중인 백엔드에 최신 빌드가 반영됐는지 확인한다.
핵심 어휘 예문 언어 검증 변경은 백엔드 재시작으로 반영하며, 해당 검증 자체를 위한 추가 SQL은 없다.

단어장의 품사·발음기호 기능은 백엔드 반영 전에 `backend/sql/021_vocabulary_readings.sql`을 적용한다. 기존 단어의 빈 정보는 카드가 열릴 때 보완한다.

## 비동기 문장 분석

기본 문장 분석은 `POST /api/analysis`에서 HTTP 202와 `job.id`를 즉시 반환한다.
프론트엔드는 `GET /api/analysis/jobs/:id`를 2초 간격으로 조회한다.
화면을 열 때 최근 작업을 자동 조회하지 않는다.
다른 사용자의 작업은 조회할 수 없다. 최근 완료 작업과 같은 요청은 저장된 결과를 즉시 재사용하며,
구버전 앱을 위해 최상위 `analysis` 필드도 제공한다. 새 작업 접수 응답에는 구버전 화면에서
분석 실패 대신 새로고침 후 같은 문장 재요청을 안내하는 `message`를 포함한다.
백엔드와 프론트엔드는 함께 반영한다.

기존 DB에는 **백엔드 재시작 전에** 다음 마이그레이션만 적용한다.
인증 정보는 기존 DB 접속 방식을 사용한다. `docs/db.sql` 전체를 운영 DB에 실행하지 않는다.

```bash
psql -v ON_ERROR_STOP=1 -f backend/sql/020_sentence_analysis_jobs.sql
```

`npm start`, 개발 서버, PM2 백엔드 프로세스가 내부 작업자를 함께 실행하므로 별도 큐 서비스는 필요 없다.
PostgreSQL 세션 잠금으로 전체 백엔드에서 기본 분석은 한 번에 하나씩 실행하고,
사용자별 대기·실행 중 작업은 하나로 제한한다. 동일 요청 재전송은 기존 작업 ID를 반환하며,
다른 요청은 진행 중 작업이 완료된 뒤 다시 시도하도록 HTTP 409를 반환한다.
대기 작업이 많으면 결과 대기 시간도 늘어나므로 사용자 증가 시 작업자 병렬화가 필요하다.

분석 중 화면을 닫아도 서버 작업은 계속된다. 같은 문장과 언어로 **AI 분석 시작**을 누르면
진행 중인 작업을 조회하거나 완료 결과를 재사용한다. 별도의 이전 분석 이어보기 UI는 제공하지 않는다.
학습 활동과 결과 저장은 하나의 트랜잭션으로 완료하며, AI 처리 대기 시간을 학습 시간으로 기록하지 않는다.
재시작 시 중단된 작업은 복구하고 반복 중단은 최대 3회 실행 후 실패로 처리한다.
기본 분석 API 요청은 최대 120초와 출력 13,000토큰으로 제한한다. 서버 작업 전체는 배경 지식 교정을 포함해 최대 150초이며, 일반 AI 실패는 자동 재실행하지 않고 사용자에게 재시도를 안내한다.
프로세스 중단 시 이미 전송한 외부 AI 요청의 과금까지 취소되는 것은 아니다.
완료·실패 작업의 입력과 결과는 7일 후 작업자의 시간별 정리에서 삭제하며, 계정 삭제 시에도 삭제한다.
핵심 어휘 목록은 기본 문장 분석 결과에 포함한다. 목록 정보가 없는 응답은 `POST /api/analysis/vocabulary?async=1&view=summary`로 보완한 뒤 결과 화면을 표시한다. 상세 어휘는 기본 분석이 준비되면 백그라운드에서 하나씩 미리 요청한다. 먼저 펼친 카드가 아직 대기 중이면 해당 어휘를 즉시 요청한다. 상세 요청은 `POST /api/analysis/vocabulary?async=1`에 어휘를 `target`으로 보내고, 목록과 상세 모두 HTTP 202를 받으면 `GET /api/analysis/vocabulary/jobs/:id`로 결과를 조회한다. 어휘 작업 상태는 백엔드 프로세스 메모리에 보관하므로 진행 중 서버가 재시작되면 다시 요청해야 한다. 이전 앱의 동기 어휘 요청과 패러프레이징 API도 지원한다.

검증은 앱 DB와 실제 AI를 사용하지 않는 다음 테스트로 실행한다.

```bash
node --import tsx --test backend/src/routes/analysisJobs.test.ts frontend/tests/analysisJobs.test.ts
```

### 설치된 앱의 버전 갱신

새 서비스 워커의 설치가 끝나면 공통 확인창을 표시한다. 새로고침을 선택하면 대기 중인 서비스 워커를 활성화하고, 새 서비스 워커가 현재 화면을 제어한 뒤 새로고침한다. 작성 중인 내용이 있으면 나중에 적용할 수 있다.
앱 재활성화·온라인 복귀 및 활성 화면에서 1분 간격으로 서비스 워커 업데이트를 확인한다.
구버전 화면이 작업 ID 응답을 분석 결과로 읽어 오류를 표시했다면, 새로고침 후
같은 문장으로 **AI 분석 시작**을 눌러 서버에 저장된 결과를 확인한다. 완료 결과는 재사용한다.

다음 브라우저 검사는 로컬 모의 API로 결과 복원과 서비스 워커 갱신을 검증한다.

```bash
node frontend/tests/analysisRecovery.browser.mjs
```
