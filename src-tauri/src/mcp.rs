//! AI 클라이언트가 이 앱을 도구로 쓸 수 있게 하는 로컬 MCP 서버입니다.
//!
//! 서버는 사용자가 설정에서 켠 경우에만 `127.0.0.1`에서 Streamable HTTP로 열립니다.
//! 모든 요청은 Bearer 토큰을 확인하고, AI가 보내는 HTTP 요청은 허용 호스트 목록을 통과해야 합니다.

pub(crate) mod policy;
mod tools;

use std::{
    net::Ipv4Addr,
    sync::{Arc, Mutex, PoisonError, RwLock},
    time::Duration,
};

use axum::{
    extract::{Request, State as AxumState},
    http::{StatusCode, header::AUTHORIZATION},
    middleware::Next,
    response::{IntoResponse, Response},
};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub(crate) use policy::Allowlist;
use policy::{HostPattern, normalize_methods};

use crate::workspace::{StoreResult, connect, db_path, storage_error};

type TokenHash = [u8; 32];

fn token_hash(token: &str) -> TokenHash {
    Sha256::digest(token.as_bytes()).into()
}

fn same_hash(left: &TokenHash, right: &TokenHash) -> bool {
    left.iter()
        .zip(right)
        .fold(0, |diff, (a, b)| diff | (a ^ b))
        == 0
}

fn new_token() -> String {
    format!("acm_{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

#[derive(Clone, Default, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
enum Status {
    #[default]
    Stopped,
    Running {
        port: u16,
    },
    Failed {
        message: String,
    },
}

struct Running {
    port: u16,
    cancel: CancellationToken,
    task: tauri::async_runtime::JoinHandle<()>,
}

/// 실행 중인 MCP 서버와 접속 토큰을 보관하는 앱 상태입니다.
#[derive(Default)]
pub(crate) struct McpServer {
    running: tokio::sync::Mutex<Option<Running>>,
    status: Arc<Mutex<Status>>,
    token_hash: Arc<RwLock<Option<TokenHash>>>,
}

impl McpServer {
    fn status(&self) -> Status {
        self.status
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn set_status(&self, status: Status) {
        *self.status.lock().unwrap_or_else(PoisonError::into_inner) = status;
    }

    /// 저장된 설정에 맞춰 서버를 시작·중지하거나 포트를 바꿉니다.
    async fn apply(&self, app: &AppHandle, stored: &Stored) {
        *self
            .token_hash
            .write()
            .unwrap_or_else(PoisonError::into_inner) = stored.token_hash;
        let wanted = (stored.enabled && stored.token_hash.is_some()).then_some(stored.port);
        let mut running = self.running.lock().await;
        if let Some(current) = running.as_ref()
            && Some(current.port) == wanted
            && !current.task.inner().is_finished()
        {
            return;
        }
        if let Some(previous) = running.take() {
            previous.cancel.cancel();
            let mut task = previous.task;
            if tokio::time::timeout(Duration::from_secs(3), &mut task)
                .await
                .is_err()
            {
                task.abort();
            }
        }
        self.set_status(Status::Stopped);
        let Some(port) = wanted else { return };
        let listener = match tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
            Ok(listener) => listener,
            Err(error) => {
                self.set_status(Status::Failed {
                    message: format!(
                        "127.0.0.1:{port} 포트를 열 수 없습니다. 다른 포트를 지정하세요. ({error})"
                    ),
                });
                return;
            }
        };
        let cancel = CancellationToken::new();
        let router = router(app.clone(), self.token_hash.clone(), cancel.child_token());
        let status = self.status.clone();
        let shutdown = cancel.clone();
        let task = tauri::async_runtime::spawn(async move {
            let served = axum::serve(listener, router)
                .with_graceful_shutdown(shutdown.cancelled_owned())
                .await;
            if let Err(error) = served {
                *status.lock().unwrap_or_else(PoisonError::into_inner) = Status::Failed {
                    message: format!("MCP 서버가 중단되었습니다. ({error})"),
                };
            }
        });
        self.set_status(Status::Running { port });
        *running = Some(Running { port, cancel, task });
    }
}

fn router(
    app: AppHandle,
    token_hash: Arc<RwLock<Option<TokenHash>>>,
    cancel: CancellationToken,
) -> axum::Router {
    // 기본 Host 검증은 루프백 이름만 허용해 DNS 리바인딩을 막습니다.
    // 브라우저가 보내는 Origin 헤더는 모두 거부합니다.
    let config = StreamableHttpServerConfig::default()
        .with_cancellation_token(cancel)
        .enforce_origin_validation();
    let service = StreamableHttpService::new(
        move || Ok(tools::ApiClientMcp::new(app.clone())),
        Arc::new(LocalSessionManager::default()),
        config,
    );
    axum::Router::new()
        .route_service("/mcp", service)
        .layer(axum::middleware::from_fn_with_state(token_hash, authorize))
}

async fn authorize(
    AxumState(expected): AxumState<Arc<RwLock<Option<TokenHash>>>>,
    request: Request,
    next: Next,
) -> Response {
    let presented = request
        .headers()
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(|token| token_hash(token.trim()));
    let expected = *expected.read().unwrap_or_else(PoisonError::into_inner);
    match (presented, expected) {
        (Some(presented), Some(expected)) if same_hash(&presented, &expected) => {
            next.run(request).await
        }
        _ => (
            StatusCode::UNAUTHORIZED,
            "API Client MCP 토큰이 없거나 올바르지 않습니다.",
        )
            .into_response(),
    }
}

struct Stored {
    enabled: bool,
    port: u16,
    token_hash: Option<TokenHash>,
    allow_save: bool,
}

fn stored(db: &Connection) -> StoreResult<Stored> {
    let (enabled, port, hash, allow_save): (bool, u16, Option<Vec<u8>>, bool) = db
        .query_row(
            "SELECT enabled, port, token_hash, allow_save FROM mcp_settings WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(storage_error)?;
    Ok(Stored {
        enabled,
        port,
        token_hash: hash.and_then(|hash| hash.try_into().ok()),
        allow_save,
    })
}

/// AI가 컬렉션에 요청을 저장할 수 있는지 확인합니다.
pub(crate) fn save_allowed(db: &Connection) -> StoreResult<bool> {
    stored(db).map(|stored| stored.allow_save)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AllowedHost {
    id: i64,
    pattern: String,
    methods: Vec<String>,
}

pub(crate) fn allowed_hosts(db: &Connection) -> StoreResult<Vec<AllowedHost>> {
    let mut stmt = db
        .prepare("SELECT id, pattern, methods FROM mcp_allowed_hosts ORDER BY id")
        .map_err(storage_error)?;
    stmt.query_map([], |row| {
        Ok(AllowedHost {
            id: row.get(0)?,
            pattern: row.get(1)?,
            methods: row
                .get::<_, String>(2)?
                .split(',')
                .map(str::to_owned)
                .collect(),
        })
    })
    .map_err(storage_error)?
    .collect::<rusqlite::Result<Vec<_>>>()
    .map_err(storage_error)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpSettings {
    enabled: bool,
    port: u16,
    has_token: bool,
    allow_save: bool,
    allowed_hosts: Vec<AllowedHost>,
    status: Status,
    /// 방금 발급한 토큰입니다. 저장소에는 해시만 남으므로 이 응답에서만 볼 수 있습니다.
    #[serde(skip_serializing_if = "Option::is_none")]
    issued_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum McpChange {
    SetEnabled {
        enabled: bool,
    },
    SetPort {
        port: u16,
    },
    SetAllowSave {
        allow_save: bool,
    },
    RegenerateToken,
    SaveHost {
        id: Option<i64>,
        pattern: String,
        methods: Vec<String>,
    },
    DeleteHost {
        id: i64,
    },
}

/// 설정을 바꾸고, 새로 발급한 토큰이 있으면 돌려줍니다.
fn update(db: &mut Connection, change: McpChange) -> StoreResult<Option<String>> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let mut issued = None;
    let mut issue = |tx: &Connection| -> StoreResult<()> {
        let token = new_token();
        tx.execute(
            "UPDATE mcp_settings SET token_hash = ?1 WHERE singleton = 1",
            [token_hash(&token).as_slice()],
        )
        .map_err(storage_error)?;
        issued = Some(token);
        Ok(())
    };
    match change {
        McpChange::SetEnabled { enabled } => {
            if enabled && stored(&tx)?.token_hash.is_none() {
                issue(&tx)?;
            }
            tx.execute(
                "UPDATE mcp_settings SET enabled = ?1 WHERE singleton = 1",
                [enabled],
            )
            .map_err(storage_error)?;
        }
        McpChange::SetAllowSave { allow_save } => {
            tx.execute(
                "UPDATE mcp_settings SET allow_save = ?1 WHERE singleton = 1",
                [allow_save],
            )
            .map_err(storage_error)?;
        }
        McpChange::SetPort { port } => {
            if port < 1024 {
                return Err("포트는 1024~65535 사이로 지정하세요.".into());
            }
            tx.execute(
                "UPDATE mcp_settings SET port = ?1 WHERE singleton = 1",
                [port],
            )
            .map_err(storage_error)?;
        }
        McpChange::RegenerateToken => issue(&tx)?,
        McpChange::SaveHost {
            id,
            pattern,
            methods,
        } => {
            let pattern = HostPattern::parse(&pattern)?.to_string();
            let methods = normalize_methods(&methods)?.join(",");
            let duplicate: Option<i64> = tx
                .query_row(
                    "SELECT id FROM mcp_allowed_hosts WHERE pattern = ?1",
                    [&pattern],
                    |row| row.get(0),
                )
                .optional()
                .map_err(storage_error)?;
            if duplicate.is_some_and(|existing| Some(existing) != id) {
                return Err(format!("‘{pattern}’는 이미 등록된 호스트입니다."));
            }
            let changed = match id {
                Some(id) => tx.execute(
                    "UPDATE mcp_allowed_hosts SET pattern = ?1, methods = ?2 WHERE id = ?3",
                    params![pattern, methods, id],
                ),
                None => tx.execute(
                    "INSERT INTO mcp_allowed_hosts (pattern, methods) VALUES (?1, ?2)",
                    params![pattern, methods],
                ),
            }
            .map_err(storage_error)?;
            if changed == 0 {
                return Err("편집할 호스트를 찾을 수 없습니다.".into());
            }
        }
        McpChange::DeleteHost { id } => {
            tx.execute("DELETE FROM mcp_allowed_hosts WHERE id = ?1", [id])
                .map_err(storage_error)?;
        }
    }
    tx.commit().map_err(storage_error)?;
    Ok(issued)
}

async fn blocking<T: Send + 'static>(
    app: &AppHandle,
    task: impl FnOnce(&mut Connection) -> StoreResult<T> + Send + 'static,
) -> StoreResult<T> {
    let path = db_path(app)?;
    tauri::async_runtime::spawn_blocking(move || task(&mut connect(&path)?))
        .await
        .map_err(storage_error)?
}

async fn snapshot(
    app: &AppHandle,
    server: &McpServer,
    change: Option<McpChange>,
) -> StoreResult<McpSettings> {
    let (issued_token, stored, allowed_hosts) = blocking(app, move |db| {
        let issued = change
            .map(|change| update(db, change))
            .transpose()?
            .flatten();
        Ok((issued, stored(db)?, allowed_hosts(db)?))
    })
    .await?;
    server.apply(app, &stored).await;
    Ok(McpSettings {
        enabled: stored.enabled,
        port: stored.port,
        has_token: stored.token_hash.is_some(),
        allow_save: stored.allow_save,
        allowed_hosts,
        status: server.status(),
        issued_token,
    })
}

/// 앱을 시작할 때 저장된 설정대로 서버를 엽니다.
pub(crate) async fn restore(app: AppHandle) {
    let server = app.state::<McpServer>();
    if let Err(error) = snapshot(&app, &server, None).await {
        server.set_status(Status::Failed { message: error });
    }
}

#[tauri::command]
pub(crate) async fn load_mcp_settings(
    app: AppHandle,
    server: State<'_, McpServer>,
) -> StoreResult<McpSettings> {
    snapshot(&app, &server, None).await
}

#[tauri::command]
pub(crate) async fn change_mcp_settings(
    app: AppHandle,
    server: State<'_, McpServer>,
    change: McpChange,
) -> StoreResult<McpSettings> {
    snapshot(&app, &server, Some(change)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> (tempfile::TempDir, Connection) {
        let directory = tempfile::tempdir().unwrap();
        let db = connect(&directory.path().join("workspace.sqlite3")).unwrap();
        (directory, db)
    }

    fn host(pattern: &str, methods: &[&str]) -> McpChange {
        McpChange::SaveHost {
            id: None,
            pattern: pattern.into(),
            methods: methods.iter().map(|m| (*m).to_owned()).collect(),
        }
    }

    #[test]
    fn starts_disabled_and_issues_a_token_only_once_when_enabled() {
        let (directory, mut db) = database();
        let initial = stored(&db).unwrap();
        assert!(!initial.enabled);
        assert!(initial.token_hash.is_none());
        assert_eq!(initial.port, 47823);
        assert!(!save_allowed(&db).unwrap());
        update(&mut db, McpChange::SetAllowSave { allow_save: true }).unwrap();
        assert!(save_allowed(&db).unwrap());

        let token = update(&mut db, McpChange::SetEnabled { enabled: true })
            .unwrap()
            .unwrap();
        let enabled = stored(&db).unwrap();
        assert!(enabled.enabled);
        assert!(same_hash(&enabled.token_hash.unwrap(), &token_hash(&token)));
        assert!(
            update(&mut db, McpChange::SetEnabled { enabled: false })
                .unwrap()
                .is_none()
        );
        assert!(
            update(&mut db, McpChange::SetEnabled { enabled: true })
                .unwrap()
                .is_none()
        );

        let rotated = update(&mut db, McpChange::RegenerateToken)
            .unwrap()
            .unwrap();
        assert_ne!(rotated, token);
        assert!(!same_hash(
            &stored(&db).unwrap().token_hash.unwrap(),
            &token_hash(&token)
        ));

        drop(db);
        let bytes = std::fs::read(directory.path().join("workspace.sqlite3")).unwrap();
        for value in [&token, &rotated] {
            assert!(
                !bytes
                    .windows(value.len())
                    .any(|window| window == value.as_bytes())
            );
        }
    }

    #[test]
    fn validates_ports_and_host_rules() {
        let (_directory, mut db) = database();
        assert!(update(&mut db, McpChange::SetPort { port: 80 }).is_err());
        update(&mut db, McpChange::SetPort { port: 50123 }).unwrap();
        assert_eq!(stored(&db).unwrap().port, 50123);

        update(&mut db, host("LocalHost:3000", &["post", "GET"])).unwrap();
        assert!(update(&mut db, host("localhost:3000", &["GET"])).is_err());
        assert!(update(&mut db, host("https://x.test", &["GET"])).is_err());
        assert!(update(&mut db, host("x.test", &[])).is_err());
        let hosts = allowed_hosts(&db).unwrap();
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].pattern, "localhost:3000");
        assert_eq!(hosts[0].methods, ["GET", "POST"]);

        update(
            &mut db,
            McpChange::SaveHost {
                id: Some(hosts[0].id),
                pattern: "localhost:3000".into(),
                methods: vec!["DELETE".into()],
            },
        )
        .unwrap();
        assert_eq!(allowed_hosts(&db).unwrap()[0].methods, ["DELETE"]);
        assert!(
            update(
                &mut db,
                McpChange::SaveHost {
                    id: Some(999),
                    pattern: "other.test".into(),
                    methods: vec!["GET".into()],
                },
            )
            .is_err()
        );
        update(&mut db, McpChange::DeleteHost { id: hosts[0].id }).unwrap();
        assert!(allowed_hosts(&db).unwrap().is_empty());
    }
}
