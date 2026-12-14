# 빌드 가이드

macOS와 Windows에서 API Client를 개발 모드로 실행하고 설치 파일을 만드는 방법입니다. 설치 파일은 해당 운영체제에서 빌드합니다. macOS용은 Mac에서, Windows용은 Windows PC에서 만드세요.

1. [빌드 도구 설치](#1-빌드-도구-설치): [macOS](#macos) · [Windows](#windows)
2. [개발 모드로 실행](#2-개발-모드로-실행)
3. [설치 파일 만들기](#3-설치-파일-만들기): [macOS](#macos-설치-파일) · [Windows](#windows-설치-파일)
4. [문제 해결](#4-문제-해결)

## 1. 빌드 도구 설치

PC마다 처음 한 번만 설치합니다.

| 도구 | 버전 | 용도 |
| --- | --- | --- |
| Node.js | 22.12 이상 | 프런트엔드 빌드 |
| pnpm | 최신 버전 | 프런트엔드 의존성 관리 |
| Rust | 1.90 이상 | 앱 본체 빌드 |
| 운영체제별 C/C++ 빌드 도구 | 아래 참고 | Rust 코드 링크, SQLite 컴파일 |

### macOS

1. Xcode Command Line Tools를 설치합니다.

   ```sh
   xcode-select --install
   ```

2. [Node.js LTS](https://nodejs.org/ko/download)를 설치합니다.
3. Rust를 기본 옵션으로 설치합니다.

   ```sh
   curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh
   ```

4. 터미널을 새로 열고 pnpm을 설치합니다.

   ```sh
   npm install -g pnpm
   ```

### Windows

1. [Visual Studio 2022 빌드 도구(`vs_BuildTools.exe`)](https://aka.ms/vs/17/release/vs_BuildTools.exe)를 받아 실행하고 **C++를 사용한 데스크톱 개발** 워크로드를 설치합니다. 설치 세부 정보에서 **MSVC C++ x64/x86 빌드 도구**와 **Windows SDK**가 선택되어 있는지 확인하세요. Visual Studio가 이미 있으면 Visual Studio Installer의 **수정**에서 같은 워크로드를 추가합니다.
2. [Node.js LTS](https://nodejs.org/ko/download)를 설치합니다.
3. [rustup](https://rustup.rs)에서 `rustup-init.exe`를 받아 기본 옵션으로 설치합니다.
4. 터미널을 새로 열고 pnpm을 설치합니다. VS Code 터미널을 쓴다면 VS Code를 완전히 종료했다가 다시 여세요.

   ```powershell
   npm install -g pnpm
   rustup default stable-msvc
   ```

화면 표시에 쓰는 WebView2는 Windows 11과 대부분의 Windows 10에 설치되어 있습니다. 없으면 [WebView2 런타임](https://developer.microsoft.com/microsoft-edge/webview2/)을 설치하세요.

### 설치 확인

두 운영체제 모두 다음 명령이 버전을 출력하면 준비가 끝난 것입니다.

```sh
node -v
pnpm -v
cargo -V
```

## 2. 개발 모드로 실행

프로젝트 루트에서 실행합니다. 명령은 두 운영체제가 같습니다.

```sh
pnpm install
pnpm tauri dev
```

첫 실행은 Rust 의존성을 모두 컴파일하므로 몇 분 이상 걸릴 수 있습니다. 앱이 열린 동안 코드를 고치면 바로 반영되고, Rust 코드를 고치면 앱이 다시 빌드되어 열립니다.

개발 모드의 앱과 설치한 앱은 같은 데이터(`workspace.sqlite3`)를 사용합니다. 개발 중 바꾼 컬렉션과 환경이 설치한 앱에도 나타납니다.

## 3. 설치 파일 만들기

먼저 의존성을 설치하고 테스트를 실행합니다.

```sh
pnpm install
cargo test --manifest-path src-tauri/Cargo.toml
```

프런트엔드는 아래 `pnpm tauri build`가 함께 빌드합니다. 산출물 이름의 `<버전>`에는 `src-tauri/tauri.conf.json`의 버전이 들어갑니다.

### macOS 설치 파일

```sh
CI=true APPLE_SIGNING_IDENTITY=- pnpm tauri build --ci
```

- `CI=true`는 DMG를 만들 때 Finder 창을 꾸미는 단계를 건너뜁니다. 이 단계에서 시간 초과가 나는 것을 막습니다.
- `APPLE_SIGNING_IDENTITY=-`는 로컬 검증용 ad-hoc 서명을 적용합니다.

산출물은 `src-tauri/target/release/bundle/` 아래에 생성됩니다.

| 산출물 | 경로 |
| --- | --- |
| 실행용 앱 | `macos/api-client.app` |
| 설치용 디스크 이미지 | `dmg/api-client_<버전>_aarch64.dmg` (Intel Mac에서는 `_x64.dmg`) |

다른 사용자가 내려받아 쓸 패키지는 Developer ID 서명과 Apple 공증이 필요합니다. [Tauri macOS 서명과 공증](https://v2.tauri.app/distribute/sign/macos/)

### Windows 설치 파일

```powershell
pnpm tauri build
```

산출물은 `src-tauri\target\release\` 아래에 생성됩니다. 다음은 64비트(x64) PC 기준입니다.

| 산출물 | 경로 |
| --- | --- |
| 실행 파일 | `api-client.exe` |
| 설치 파일(NSIS) | `bundle\nsis\api-client_<버전>_x64-setup.exe` |
| 설치 파일(MSI) | `bundle\msi\api-client_<버전>_x64_en-US.msi` |

두 설치 파일 중 하나만 있으면 됩니다. NSIS 설치 파일만 만들려면 `pnpm tauri build --bundles nsis`를 실행하세요.

이 명령으로 만든 파일에는 코드 서명이 없어, 다른 사용자가 내려받아 실행하면 SmartScreen 경고가 나타날 수 있습니다. [Tauri Windows 코드 서명](https://v2.tauri.app/distribute/sign/windows/)

## 4. 문제 해결

| 증상 | 해결 방법 |
| --- | --- |
| `pnpm` 또는 `cargo` 명령을 찾을 수 없음 | 터미널을 새로 엽니다. VS Code 터미널이면 VS Code를 완전히 종료했다가 다시 엽니다. |
| `Port 1420 is already in use` | 이미 실행 중인 `pnpm tauri dev`나 `pnpm dev`를 종료합니다. |
| 다른 운영체제에서 폴더째 복사한 뒤 빌드 실패 | `node_modules`와 `src-tauri/target`을 지우고 `pnpm install`부터 다시 실행합니다. |
| macOS: `npm install -g pnpm`에서 `EACCES` 권한 오류 | [pnpm 설치 문서](https://pnpm.io/ko/installation)의 다른 방법으로 설치합니다. |
| macOS: `xcrun: error: invalid active developer path` | `xcode-select --install`을 실행합니다. |
| Windows: `이 시스템에서 스크립트를 실행할 수 없으므로` | PowerShell에서 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`를 실행합니다. |
| Windows: `linker 'link.exe' not found` | Visual Studio Installer에서 **C++를 사용한 데스크톱 개발** 워크로드가 설치되었는지 확인합니다. |
| Windows: MSI 단계에서 `failed to run light.exe` | Windows 설정의 선택적 기능에서 **VBSCRIPT**를 추가하거나 NSIS 설치 파일만 만듭니다. |
