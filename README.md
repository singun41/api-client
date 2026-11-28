# API Client

API Client는 VS Code의 Thunder Client에서 아이디어를 얻어, HTTP API 호출과 테스트에 필요한 기능을 Tauri로 직접 구현해 보는 데스크톱 앱 프로젝트입니다. 로컬 개발 서버나 원격 API에 요청을 보내고, 응답을 확인하고, 예상 결과를 검증하는 것이 목표입니다.

첫 릴리스 버전은 **0.1.0**입니다. 패키지 검증 환경은 Apple Silicon Mac의 macOS 15.8.3입니다.

현재는 단일 HTTP 요청을 작성·전송·취소하고, 상태 코드·소요 시간·헤더·본문을 확인할 수 있습니다. 쿼리와 헤더를 편집하고 JSON, 일반 텍스트, 폼 URL 인코딩 본문을 보낼 수 있습니다.

요청의 **헤더** 탭에서 기본 User-Agent의 값을 바꾸거나 체크를 해제할 수 있습니다.

**새 요청**을 누르면 컬렉션 사이드바에 **임시 요청**이 추가됩니다. 앱을 열어 둔 동안 다른 요청을 열었다 돌아와도 작성하던 내용을 이어서 편집할 수 있습니다. **요청 저장**을 누르면 선택한 저장 위치에 정식 요청으로 저장됩니다.

앱을 열어 둔 동안 저장된 요청마다 마지막 응답이 유지됩니다. 다른 요청을 열었다 돌아오면 이전 응답을 다시 볼 수 있으며, 응답 본문 복사 버튼 옆의 **응답 지우기** 버튼으로 해당 응답을 지울 수 있습니다.

응답의 **필드** 탭에서 JSON과 XML 값을 키 경로별로 확인하고 각 값 옆의 버튼으로 복사할 수 있습니다. 긴 값은 일부가 표시되며 복사할 때는 전체 값이 들어갑니다.

JSON과 XML 응답의 본문은 **서식**과 **원문** 보기로 전환할 수 있습니다.

요청의 **테스트** 탭에서 상태 코드, 응답 시간, 본문 문자열, 헤더 값, JSON 필드 값을 검증할 수 있습니다. 컬렉션과 폴더에 요청과 검증 조건을 저장하면 앱을 다시 열어 같은 조건으로 실행할 수 있습니다.

환경을 전환해 같은 요청을 개발·QA 서버에 실행할 수 있습니다. 요청 편집기는 Basic, Bearer, API Key 인증을 지원하며, **실행 이력**에서 저장한 요청을 다시 열 수 있습니다. 상단의 **화면 테마**에서 라이트 모드와 다크 모드를 전환할 수 있습니다. 마지막 테마는 앱을 다시 열 때 복원됩니다.

상단의 화면 테마 오른쪽에서 `−`와 `+`로 배율을 조절하고, 가운데 배율 버튼을 누르면 100%로 돌아갑니다. macOS에서는 `⌘`, Windows에서는 `Ctrl`을 누른 채 `+` 또는 `-`를 눌러도 70%부터 130%까지 10%p씩 조절할 수 있습니다. 앱을 다시 열면 마지막 화면 배율이 적용됩니다.

## 가져오기 · 내보내기

상단의 **가져오기 · 내보내기**에서 **cURL 요청**을 선택하세요. 명령을 붙여넣고 **편집기로 가져오기**를 누르면 메서드, 쿼리, 헤더, 본문을 확인한 뒤 직접 전송할 수 있습니다. **현재 요청 복사**는 활성 항목으로 cURL 명령을 만듭니다.

요청 제목 오른쪽의 **cURL** 버튼을 누르면 현재 요청의 명령을 미리 보고 **복사**할 수 있습니다.

- URL 하나, `--url`, `-X` / `--request`, 반복 가능한 `-H` / `--header`, `-g` / `--globoff`, 인라인 본문 하나(`-d`, `--data`, `--data-raw`, `--data-binary`)를 지원합니다. 옵션과 값은 공백으로 구분합니다. 작은따옴표, 큰따옴표, 역슬래시 줄 연결을 사용할 수 있습니다.
- 복사는 본문 없음·텍스트·JSON, 인증 없음·Bearer 비밀 변수 참조를 지원합니다. 민감 헤더와 직접 입력한 인증값은 편집기에서 비밀 변수 참조로 바꿔 주세요. 복사본의 `{{name}}`은 실행할 환경에 맞게 채워야 합니다.

**워크스페이스 JSON**에서 저장된 모든 컬렉션과 선택한 환경 하나를 다운로드 폴더에 내보낼 수 있습니다. **환경 제외**를 선택하면 컬렉션만 내보냅니다. 일반 변수 값과 요청에 직접 작성한 URL·쿼리·본문은 파일에 포함됩니다.

교환 형식 v1은 최상위에 `version`, `collections`, `environments`를 둡니다. 컬렉션과 폴더의 `entries` 배열 순서가 편집기 순서이며, 요청 항목은 `request`와 `tests`를 포함합니다. 환경 변수는 `plain`(이름과 값) 또는 `secret`(이름)입니다. 파일을 가져올 때 이름이 겹치는 컬렉션·환경에는 `(2)`, `(3)`을 붙입니다. 가져온 비밀값은 **환경 관리**에서 다시 설정하세요.

## AI 연결 (MCP)

상단의 **AI 연결 (MCP)** 에서 MCP 서버를 켜면 Claude Code 같은 AI 클라이언트가 이 앱을 도구로 사용할 수 있습니다. 서버는 기본으로 꺼져 있으며, 켜면 앱이 실행 중인 동안 `http://127.0.0.1:47823/mcp`(Streamable HTTP)에서만 열립니다. 포트는 같은 화면에서 바꿀 수 있습니다.

1. **MCP 서버 사용**을 켜면 접속 토큰이 발급됩니다. 앱은 토큰의 해시만 저장하므로 토큰은 발급 직후에만 볼 수 있습니다. 분실하면 **토큰 재발급**을 누르세요. 재발급하면 기존 토큰은 바로 사용할 수 없습니다.
2. 표시된 명령을 복사해 터미널에서 실행합니다. 다른 클라이언트에는 **JSON 설정 복사**로 받은 설정을 붙여넣습니다.

   ```sh
   claude mcp add --transport http api-client http://127.0.0.1:47823/mcp --header "Authorization: Bearer <토큰>"
   ```

3. **허용 호스트**에 AI가 호출할 호스트를 추가하고, 호스트마다 허용할 메서드를 고릅니다. 목록이 비어 있으면 AI는 HTTP 요청을 보낼 수 없습니다.
   - `api.example.com`: 포트를 생략하면 기본 포트(80/443)만 허용합니다.
   - `localhost:3000`, `127.0.0.1:8787`: 지정한 포트만 허용합니다. `localhost`와 `127.0.0.1`은 서로 다른 호스트로 취급합니다.
   - `*.example.com`: 하위 도메인만 허용하고 `example.com` 자체는 포함하지 않습니다.

허용 목록은 환경 변수를 치환한 최종 URL과 메서드로 검사합니다. 차단된 요청은 실행 이력에 **MCP 허용 목록 차단**으로 남습니다.

### Claude Desktop에서 사용하기

Claude Desktop의 설정 파일은 로컬 프로그램(stdio) 방식의 MCP 서버를 실행하므로, [`mcp-remote`](https://github.com/geelen/mcp-remote)를 중계 프로그램으로 사용합니다. Node.js가 필요합니다. 설정 파일 `claude_desktop_config.json`(macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`)을 백업한 뒤 `mcpServers`에 다음 항목을 추가하고, Claude Desktop을 창만 닫지 말고 완전히 종료했다가 다시 엽니다.

```json
{
  "mcpServers": {
    "api-client": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:47823/mcp", "--header", "Authorization: Bearer ${AUTH_TOKEN}"],
      "env": { "AUTH_TOKEN": "<발급받은 토큰>" }
    }
  }
}
```

Claude Desktop이 `npx`를 찾지 못하면 `npx`의 절대 경로(macOS: `which npx`, Windows: `where npx`로 확인)를 `command`에 넣으세요. 토큰은 설정 파일에 평문으로 저장되며, 앱이 켜져 있을 때만 연결됩니다. 앱의 **JSON 설정 복사**는 Claude Code의 `.mcp.json` 형식입니다.

| 도구 | 설명 |
| --- | --- |
| `list_workspace` | 컬렉션·폴더·요청 트리(ID, 메서드, URL) |
| `get_request` | 저장된 요청의 전체 정의와 검증 조건 |
| `list_environments` | 환경 목록과 활성 환경. 비밀 변수는 이름만 반환합니다. |
| `list_allowed_hosts` | 허용 호스트와 메서드 |
| `send_request` | 임의 요청 실행. 환경을 지정하지 않으면 활성 환경을 사용합니다. |
| `run_saved_request` | 저장된 요청을 저장된 검증 조건으로 실행 |
| `list_history` | 최근 실행 이력 |
| `create_folder` | 새 컬렉션 또는 컬렉션 안의 폴더 생성 (저장 허용 필요) |
| `save_request` | 요청을 새로 저장하거나, `requestId`와 `revision`으로 기존 요청 수정 (저장 허용 필요) |

AI가 컬렉션을 바꾸려면 같은 화면의 **AI의 요청 저장 허용**을 켜야 합니다(기본값 꺼짐). 삭제 도구는 없습니다. 인증값과 Authorization·Cookie 헤더는 `{{name}}` 비밀 변수 참조로만 저장되고, 다른 곳에서 먼저 바뀐 요청은 revision이 맞지 않아 덮어쓰지 않습니다. AI가 저장하면 사이드바가, 요청을 실행하면 열려 있는 실행 이력이 바로 갱신됩니다.

비밀 변수의 값은 도구 결과에 포함되지 않습니다. 다만 API가 돌려준 응답 헤더와 본문은 그대로 AI에게 전달되므로, 민감한 값을 응답하는 API는 허용하지 마세요. 응답 본문은 기본 20,000자까지 전달하며, 도구 인자 `maxBodyChars`로 최대 200,000자까지 늘릴 수 있습니다. 서버는 `Origin` 헤더가 있는 브라우저 요청과 루프백이 아닌 `Host` 헤더를 거부합니다.

## 개발 계획

M6 데이터 교환을 구현했고 M5 컬렉션 일괄 실행은 보류했습니다. [요구사항](REQUIREMENTS.md) · [작업 계획](TASK.md)

## 기술 스택 및 구조

| 경로 | 역할 |
| --- | --- |
| [`src/`](src/) | React 19와 TypeScript로 작성한 화면입니다. Vite 8로 개발 서버를 실행하고 프런트엔드를 빌드합니다. |
| [`src-tauri/src/`](src-tauri/src/) | Tauri 2 앱의 Rust 코드입니다. `http_client.rs`는 HTTP 전송, `assertions.rs`는 응답 검증, `workspace.rs`는 SQLite 저장, `mcp.rs`는 AI 연결용 MCP 서버를 담당합니다. |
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

컬렉션, 요청 템플릿, 환경 설정, 실행 이력, 화면 테마, MCP 설정(토큰 해시와 허용 호스트)은 앱 데이터 디렉터리의 `workspace.sqlite3`에 저장됩니다. 실행 이력은 시각, 메서드, 호스트, 상태 또는 오류 유형, 소요 시간, 저장된 요청 식별자를 기록합니다.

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
