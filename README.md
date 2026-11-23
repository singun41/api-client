# API Client

API Client는 VS Code의 Thunder Client에서 아이디어를 얻어, HTTP API 호출과 테스트에 필요한 기능을 Tauri로 직접 구현해 보는 데스크톱 앱 프로젝트입니다. 로컬 개발 서버나 원격 API에 요청을 보내고, 응답을 확인하고, 예상 결과를 검증하는 것이 목표입니다.

첫 릴리스 버전은 **0.1.0**입니다. 패키지 검증 환경은 Apple Silicon Mac의 macOS 15.8.3입니다.

현재는 단일 HTTP 요청을 작성·전송·취소하고, 상태 코드·소요 시간·헤더·본문을 확인할 수 있습니다. 쿼리와 헤더를 편집하고 JSON, 일반 텍스트, 폼 URL 인코딩 본문을 보낼 수 있습니다.

요청의 **테스트** 탭에서 상태 코드, 응답 시간, 본문 문자열, 헤더 값, JSON 필드 값을 검증할 수 있습니다. 컬렉션과 폴더에 요청과 검증 조건을 저장하면 앱을 다시 열어 같은 조건으로 실행할 수 있습니다.

환경을 전환해 같은 요청을 개발·QA 서버에 실행할 수 있습니다. 요청 편집기는 Basic, Bearer, API Key 인증을 지원하며, **실행 이력**에서 저장한 요청을 다시 열 수 있습니다. 상단의 **화면 테마**에서 라이트 모드와 다크 모드를 전환할 수 있습니다. 마지막 테마는 앱을 다시 열 때 복원됩니다.

상단의 화면 테마 오른쪽에서 `−`와 `+`로 배율을 조절하고, 가운데 배율 버튼을 누르면 100%로 돌아갑니다. macOS에서는 `⌘`, Windows에서는 `Ctrl`을 누른 채 `+` 또는 `-`를 눌러도 70%부터 130%까지 10%p씩 조절할 수 있습니다.

## 가져오기 · 내보내기

상단의 **가져오기 · 내보내기**에서 **cURL 요청**을 선택하세요. 명령을 붙여넣고 **편집기로 가져오기**를 누르면 메서드, 쿼리, 헤더, 본문을 확인한 뒤 직접 전송할 수 있습니다. **현재 요청 복사**는 활성 항목으로 cURL 명령을 만듭니다.

- URL 하나, `--url`, `-X` / `--request`, 반복 가능한 `-H` / `--header`, `-g` / `--globoff`, 인라인 본문 하나(`-d`, `--data`, `--data-raw`, `--data-binary`)를 지원합니다. 옵션과 값은 공백으로 구분합니다. 작은따옴표, 큰따옴표, 역슬래시 줄 연결을 사용할 수 있습니다.
- 복사는 본문 없음·텍스트·JSON, 인증 없음·Bearer 비밀 변수 참조를 지원합니다. 민감 헤더와 직접 입력한 인증값은 편집기에서 비밀 변수 참조로 바꿔 주세요. 복사본의 `{{name}}`은 실행할 환경에 맞게 채워야 합니다.

**워크스페이스 JSON**에서 저장된 모든 컬렉션과 선택한 환경 하나를 다운로드 폴더에 내보낼 수 있습니다. **환경 제외**를 선택하면 컬렉션만 내보냅니다. 일반 변수 값과 요청에 직접 작성한 URL·쿼리·본문은 파일에 포함됩니다.

교환 형식 v1은 최상위에 `version`, `collections`, `environments`를 둡니다. 컬렉션과 폴더의 `entries` 배열 순서가 편집기 순서이며, 요청 항목은 `request`와 `tests`를 포함합니다. 환경 변수는 `plain`(이름과 값) 또는 `secret`(이름)입니다. 파일을 가져올 때 이름이 겹치는 컬렉션·환경에는 `(2)`, `(3)`을 붙입니다. 가져온 비밀값은 **환경 관리**에서 다시 설정하세요.

## 개발 계획

M6 데이터 교환을 구현했고 M5 컬렉션 일괄 실행은 보류했습니다. [요구사항](REQUIREMENTS.md) · [작업 계획](TASK.md)

## 기술 스택 및 구조

| 경로 | 역할 |
| --- | --- |
| [`src/`](src/) | React 19와 TypeScript로 작성한 화면입니다. Vite 8로 개발 서버를 실행하고 프런트엔드를 빌드합니다. |
| [`src-tauri/src/`](src-tauri/src/) | Tauri 2 앱의 Rust 코드입니다. `http_client.rs`는 HTTP 전송, `assertions.rs`는 응답 검증, `workspace.rs`는 SQLite 저장을 담당합니다. |
| [`scripts/mock-api.mjs`](scripts/mock-api.mjs) | 개발 중 요청·응답 흐름을 확인할 때 사용하는 로컬 테스트 서버입니다. |
| [`src-tauri/tauri.conf.json`](src-tauri/tauri.conf.json) | 앱 창, 개발 서버, 패키징을 설정합니다. |

## 실행 방법

Node.js 22.12 이상과 `pnpm`, Rust 툴체인 및 운영체제별 빌드 도구가 필요합니다. [Vite의 Node.js 요구 사항](https://vite.dev/guide/#scaffolding-your-first-vite-project) · [Tauri 개발 환경 설정](https://v2.tauri.app/start/prerequisites/)

프로젝트 루트에서 의존성을 설치하고 데스크톱 앱을 실행합니다.

```sh
pnpm install
pnpm tauri dev
```

### 로컬 테스트 서버

별도 터미널에서 모의 API를 실행합니다.

```sh
node scripts/mock-api.mjs
```

앱에서 `http://127.0.0.1:8787/echo?tag=a`로 GET 또는 POST를 보내면 서버가 받은 메서드, 쿼리, 헤더, 본문을 JSON으로 확인할 수 있습니다. `/empty`, `/bad-request`, `/server-error`, `/redirect`, `/delay?ms=3000`, `/large`에서도 응답 표시와 취소를 확인할 수 있습니다.

쿼리가 포함된 전체 URL을 붙여넣으면 **쿼리** 탭이 열리고 붙여넣은 파라미터로 목록이 채워집니다. 이름과 값을 편집하거나 개별 항목을 끌 수 있습니다. 수정하지 않은 항목은 URL에 들어 있던 인코딩을 그대로 전송합니다.

`http://127.0.0.1:8787/assertions`에는 상태 코드 `200`과 JSON 필드 `items[0].id`의 숫자 `1`을 기대값으로 설정해 볼 수 있습니다. 컬렉션을 만들고 요청 이름과 저장 위치를 지정한 뒤 **요청 저장**을 누르면 테스트 조건도 함께 저장됩니다.

### 로컬 데이터

컬렉션, 요청 템플릿, 환경 설정, 실행 이력, 화면 테마는 앱 데이터 디렉터리의 `workspace.sqlite3`에 저장됩니다. 실행 이력은 시각, 메서드, 호스트, 상태 또는 오류 유형, 소요 시간, 저장된 요청 식별자를 기록합니다.

**환경 관리**에서 `baseUrl` 변수를 설정한 뒤 URL에 `{{baseUrl}}/echo`를 입력하면, 선택한 활성 환경의 값으로 전송합니다. 본문·쿼리·헤더의 민감값은 비밀 변수로 등록해 참조할 수 있습니다. 비밀값은 macOS 키체인 또는 Windows 자격 증명 관리자에 저장하며, 전송 시점에 읽습니다. 요청의 인증값이나 민감 헤더를 저장하려면 비밀 변수 참조를 사용하세요. 예를 들어 **인증** 탭의 Bearer 토큰 필드에 `{{apiToken}}`을 입력하거나, 일반 헤더의 Authorization 값에 `Bearer {{apiToken}}`을 입력할 수 있습니다.

M2에서 직접 입력해 저장한 민감 헤더는 기존 요청 정의의 값으로 남아 있습니다. 그 요청을 다시 저장할 때는 비밀 변수 참조가 필요합니다.

## macOS 패키지 빌드

Apple Silicon Mac에서 로컬 검증용 패키지를 빌드합니다.

```sh
pnpm build
cargo test --manifest-path src-tauri/Cargo.toml
CI=true APPLE_SIGNING_IDENTITY=- pnpm tauri build --ci
```

`src-tauri/target/release/bundle/` 아래에 두 산출물이 생성됩니다.

| 산출물 | 경로 |
| --- | --- |
| 실행용 앱 | `macos/api-client.app` |
| 설치용 디스크 이미지 | `dmg/api-client_0.1.0_aarch64.dmg` |

이 명령은 앱에 로컬 검증용 ad-hoc 서명을 적용합니다. 다운로드로 외부 사용자에게 배포할 패키지는 Developer ID 서명과 Apple 공증을 적용한 빌드를 사용합니다. [Tauri macOS 서명과 공증](https://v2.tauri.app/distribute/sign/macos/)
