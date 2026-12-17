mod assertions;
mod credentials;
mod history;
mod http_client;
mod http_contract;
mod mcp;
mod presets;
mod request_setup;
mod settings;
mod workspace;

use std::{collections::HashMap, sync::Mutex, time::Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio_util::sync::CancellationToken;

use assertions::{Assertion, AssertionResult};
use http_contract::{ErrorKind, HttpResponse, RequestDraft, RequestError};

struct Execution {
    token: CancellationToken,
    started: bool,
}

#[derive(Default)]
struct Executions(Mutex<HashMap<String, Execution>>);

impl Executions {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Execution>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn create(&self, id: String) -> Result<(), RequestError> {
        use std::collections::hash_map::Entry;
        match self.lock().entry(id) {
            Entry::Vacant(entry) => {
                entry.insert(Execution {
                    token: CancellationToken::new(),
                    started: false,
                });
                Ok(())
            }
            Entry::Occupied(_) => Err(duplicate_execution()),
        }
    }

    fn start(&self, id: &str) -> Result<RunningExecution<'_>, RequestError> {
        let mut executions = self.lock();
        let execution = executions.get_mut(id).ok_or_else(cancelled)?;
        if execution.started {
            return Err(duplicate_execution());
        }
        execution.started = true;
        Ok(RunningExecution {
            id: id.to_owned(),
            token: execution.token.clone(),
            owner: self,
        })
    }

    fn cancel(&self, id: &str) {
        let mut executions = self.lock();
        if let Some(execution) = executions.get(id) {
            if execution.started {
                execution.token.cancel();
            } else {
                executions.remove(id);
            }
        }
    }
}

struct RunningExecution<'a> {
    id: String,
    token: CancellationToken,
    owner: &'a Executions,
}

impl Drop for RunningExecution<'_> {
    fn drop(&mut self) {
        self.owner.lock().remove(&self.id);
    }
}

fn cancelled() -> RequestError {
    RequestError::new(ErrorKind::Cancelled, "요청을 취소했습니다.")
}

fn duplicate_execution() -> RequestError {
    RequestError::new(ErrorKind::Input, "이미 사용 중인 실행 식별자입니다.")
}

#[tauri::command]
fn create_execution(
    execution_id: String,
    executions: State<'_, Executions>,
) -> Result<(), RequestError> {
    executions.create(execution_id)
}

#[tauri::command]
async fn send_request(
    execution_id: String,
    input: RunInput,
    app: AppHandle,
    executions: State<'_, Executions>,
) -> Result<RequestRun, RequestError> {
    let execution = executions.start(&execution_id)?;
    run_request(&app, &execution.token, input, None).await
}

/// 환경 변수를 적용해 요청을 보내고, 실행 이력을 남긴 뒤 검증 결과를 돌려줍니다.
/// `allowlist`가 있으면 변수 치환을 마친 최종 URL과 메서드를 전송 직전에 검사합니다.
pub(crate) async fn run_request(
    app: &AppHandle,
    token: &CancellationToken,
    input: RunInput,
    allowlist: Option<mcp::Allowlist>,
) -> Result<RequestRun, RequestError> {
    let RunInput {
        mut request,
        tests,
        environment_id,
        request_id,
    } = input;
    let client = app.state::<reqwest::Client>().inner().clone();
    let started = Instant::now();
    let started_at_ms = history::timestamp();
    let method = request.method.as_method().to_string();
    let path = workspace::db_path(app).ok();
    let prepare_path = path.clone();
    let credentials = credentials::SystemCredentialStore::new(&app.config().identifier);
    let preparation = tauri::async_runtime::spawn_blocking(move || {
        let mut host = None;
        let outcome = (|| {
            prepare(
                &mut request,
                environment_id,
                prepare_path.as_deref(),
                &credentials,
                &mut host,
            )?;
            if let Some(allowlist) = &allowlist {
                allowlist.check(&request, host.as_deref())?;
            }
            Ok(request)
        })();
        (host, outcome)
    });
    let (host, request) = match token.run_until_cancelled(preparation).await {
        Some(Ok(prepared)) => prepared,
        Some(Err(_)) => (None, Err(storage_unavailable())),
        None => (None, Err(cancelled())),
    };
    let outcome = match request {
        Ok(request) => token
            .run_until_cancelled(http_client::execute(&client, request))
            .await
            .unwrap_or_else(|| Err(cancelled())),
        Err(error) => Err(error),
    };
    let elapsed_ms = outcome.as_ref().map_or_else(
        |_| started.elapsed().as_millis() as u64,
        |response| response.elapsed_ms,
    );
    let (outcome, history_saved) = tauri::async_runtime::spawn_blocking(move || {
        let history_saved = path.is_some_and(|path| {
            history::record(
                &path,
                history::ExecutionMetadata {
                    request_id,
                    started_at_ms,
                    method,
                    host,
                    elapsed_ms,
                },
                outcome.as_ref(),
            )
            .is_ok()
        });
        (outcome, history_saved)
    })
    .await
    .map_err(|_| storage_unavailable())?;
    let tests = assertions::evaluate(tests, outcome.as_ref().ok());
    Ok(match outcome {
        Ok(response) => RequestRun::Response {
            response,
            tests,
            history_saved,
        },
        Err(error) => RequestRun::Failure {
            error,
            tests,
            history_saved,
        },
    })
}

/// 선택한 환경으로 요청의 변수 참조를 실제 값으로 바꿉니다. 전송과 같은 규칙을 씁니다.
fn prepare(
    request: &mut RequestDraft,
    environment_id: Option<i64>,
    path: Option<&std::path::Path>,
    credentials: &impl credentials::CredentialStore,
    host: &mut Option<String>,
) -> Result<(), RequestError> {
    if let Some(id) = environment_id {
        let path = path.ok_or_else(storage_unavailable)?;
        let mut db = workspace::connect(path).map_err(|_| storage_unavailable())?;
        let tx = db.transaction().map_err(|_| storage_unavailable())?;
        request_setup::setup(request, Some((&tx, id)), credentials, host)
    } else {
        request_setup::setup(request, None, credentials, host)
    }
}

/// cURL 내보내기에서 사용자가 실제 값을 고른 경우, 변수(비밀 변수 포함)를 채운 요청을 돌려줍니다.
/// 요청을 보내지 않고 실행 이력도 남기지 않습니다.
#[tauri::command]
async fn resolve_request(
    app: AppHandle,
    mut request: RequestDraft,
    environment_id: Option<i64>,
) -> Result<RequestDraft, RequestError> {
    let path = workspace::db_path(&app).ok();
    let credentials = credentials::SystemCredentialStore::new(&app.config().identifier);
    tauri::async_runtime::spawn_blocking(move || {
        prepare(
            &mut request,
            environment_id,
            path.as_deref(),
            &credentials,
            &mut None,
        )?;
        Ok(request)
    })
    .await
    .map_err(|_| storage_unavailable())?
}

fn storage_unavailable() -> RequestError {
    RequestError::new(
        ErrorKind::Credential,
        "로컬 저장소에 접근할 수 없습니다. 환경 설정을 확인하세요.",
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunInput {
    request: RequestDraft,
    tests: Vec<Assertion>,
    environment_id: Option<i64>,
    request_id: Option<i64>,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum RequestRun {
    Response {
        response: HttpResponse,
        tests: Vec<AssertionResult>,
        history_saved: bool,
    },
    Failure {
        error: RequestError,
        tests: Vec<AssertionResult>,
        history_saved: bool,
    },
}

#[tauri::command]
fn cancel_request(execution_id: String, executions: State<'_, Executions>) {
    executions.cancel(&execution_id);
}

#[cfg(windows)]
fn reserve_response_find_shortcut(webview: tauri::webview::PlatformWebview) {
    use webview2_com::{
        AcceleratorKeyPressedEventHandler,
        Microsoft::Web::WebView2::Win32::ICoreWebView2AcceleratorKeyPressedEventArgs2,
    };
    use windows_core::Interface;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, VK_CONTROL, VK_F, VK_MENU, VK_SHIFT,
    };

    let handler = AcceleratorKeyPressedEventHandler::create(Box::new(|_, args| {
        let Some(args) = args else { return Ok(()) };
        let mut key = 0;
        // WebView2 invokes this handler on its UI thread with valid event arguments.
        unsafe {
            args.VirtualKey(&mut key)?;
            if key == u32::from(VK_F)
                && GetKeyState(i32::from(VK_CONTROL)) < 0
                && GetKeyState(i32::from(VK_MENU)) >= 0
                && GetKeyState(i32::from(VK_SHIFT)) >= 0
                && let Ok(args) = args.cast::<ICoreWebView2AcceleratorKeyPressedEventArgs2>()
            {
                // Keep Ctrl+F available to the response pane's webview listener.
                args.SetIsBrowserAcceleratorKeyEnabled(false)?;
            }
        }
        Ok(())
    }));
    let mut token = 0;
    // Tauri's with_webview callback runs on the controller's owning UI thread.
    if let Err(error) = unsafe {
        webview
            .controller()
            .add_AcceleratorKeyPressed(&handler, &mut token)
    } {
        eprintln!("Failed to reserve Ctrl+F for response search: {error}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(
        tauri_plugin_window_state::Builder::default()
            .with_state_flags(tauri_plugin_window_state::StateFlags::SIZE)
            .build(),
    );
    let builder = builder.setup(|app| {
        #[cfg(windows)]
        if let Some(window) = app.get_webview_window("main") {
            window.with_webview(reserve_response_find_shortcut)?;
        }
        tauri::async_runtime::spawn(mcp::restore(app.handle().clone()));
        Ok(())
    });

    builder
        .plugin(tauri_plugin_opener::init())
        .manage(http_client::new_client().expect("failed to initialize the HTTP client"))
        .manage(Executions::default())
        .manage(mcp::McpServer::default())
        .invoke_handler(tauri::generate_handler![
            create_execution,
            send_request,
            cancel_request,
            resolve_request,
            workspace::load_workspace,
            workspace::exchange::export_exchange,
            workspace::exchange::import_exchange,
            workspace::exchange::preview_exchange,
            workspace::change_workspace,
            presets::load_presets,
            presets::change_presets,
            settings::load_settings,
            settings::change_settings,
            history::load_history,
            history::delete_history,
            mcp::load_mcp_settings,
            mcp::change_mcp_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_before_start_prevents_sending() {
        let executions = Executions::default();
        executions.create("first".into()).unwrap();
        executions.cancel("first");
        assert!(
            matches!(executions.start("first"), Err(error) if error.kind == ErrorKind::Cancelled)
        );
    }

    #[test]
    fn cancellation_and_cleanup_cannot_change_a_different_execution() {
        let executions = Executions::default();
        executions.create("first".into()).unwrap();
        let first = executions.start("first").unwrap();
        assert!(executions.start("first").is_err());
        executions.cancel("first");

        executions.create("second".into()).unwrap();
        let second = executions.start("second").unwrap();
        assert!(first.token.is_cancelled());
        drop(first);
        assert!(!executions.lock().contains_key("first"));
        assert!(!second.token.is_cancelled());
    }
}
