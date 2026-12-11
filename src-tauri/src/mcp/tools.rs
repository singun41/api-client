use rmcp::{
    ErrorData as McpError, RoleServer, ServerHandler,
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::{CallToolResult, ContentBlock, Implementation, ServerCapabilities, ServerConfig},
    service::RequestContext,
    tool, tool_handler, tool_router,
};
use rusqlite::{Connection, OptionalExtension};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};

use super::{Allowlist, allowed_hosts, save_allowed};
use crate::{
    RequestRun, RunInput,
    assertions::Assertion,
    history,
    http_contract::{HttpResponse, RequestDraft, ResponseBody},
    settings,
    workspace::{
        self, Definition, Item, ItemKind, Mutation, StoreResult, connect, db_path, storage_error,
    },
};

const DEFAULT_BODY_CHARS: usize = 20_000;
const MAX_BODY_CHARS: usize = 200_000;

const INSTRUCTIONS: &str = "API Client 데스크톱 앱의 컬렉션·환경을 사용해 HTTP 요청을 보내고 검증하는 도구입니다.
- 저장된 요청은 list_workspace로 찾고 run_saved_request로 실행합니다. 임의의 요청은 send_request로 보냅니다.
- URL·헤더·본문의 {{name}}은 앱이 선택한 환경의 변수로 치환합니다. 비밀 변수의 값은 도구 결과에 포함되지 않습니다.
- 사용자가 앱에서 허용한 호스트와 메서드로만 요청할 수 있습니다. 먼저 list_allowed_hosts로 확인하고, 막히면 사용자에게 앱의 AI 연결(MCP) 설정에서 추가를 요청하세요.
- 사용자가 저장을 허용한 경우에만 save_request·create_folder로 컬렉션을 바꿀 수 있습니다. 인증값과 민감 헤더는 {{name}} 비밀 변수 참조로만 저장됩니다.";

const SAVE_DISABLED: &str = "요청 저장이 허용되지 않았습니다. 사용자가 앱의 AI 연결(MCP) 설정에서 ‘AI의 요청 저장 허용’을 켜야 합니다.";

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct BodyLimit {
    /// 결과에 포함할 응답 본문의 최대 글자 수입니다. 기본값 20000, 최대 200000입니다.
    max_body_chars: Option<usize>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct SendParams {
    request: RequestDraft,
    /// 응답에 적용할 검증 조건입니다.
    #[serde(default)]
    tests: Vec<Assertion>,
    /// 변수를 치환할 환경 ID입니다(list_environments 참고). 생략하면 앱에서 선택한 활성 환경을 사용합니다.
    environment_id: Option<i64>,
    #[serde(flatten)]
    limit: BodyLimit,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct RunSavedParams {
    /// list_workspace에서 얻은 요청 ID입니다.
    request_id: i64,
    /// 변수를 치환할 환경 ID입니다. 생략하면 앱에서 선택한 활성 환경을 사용합니다.
    environment_id: Option<i64>,
    #[serde(flatten)]
    limit: BodyLimit,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct RequestIdParams {
    /// list_workspace에서 얻은 요청 ID입니다.
    request_id: i64,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct SaveParams {
    /// 새 요청으로 저장할 컬렉션 또는 폴더 ID입니다. 기존 요청을 고칠 때는 생략합니다.
    parent_id: Option<i64>,
    /// 고칠 기존 요청 ID입니다. revision과 함께 지정합니다.
    request_id: Option<i64>,
    /// get_request로 읽은 revision입니다. 그 사이 요청이 바뀌었으면 저장하지 않습니다.
    revision: Option<i64>,
    /// 사이드바에 표시할 요청 이름입니다.
    name: String,
    request: RequestDraft,
    /// 저장할 검증 조건입니다. 기존 요청을 고칠 때 생략하면 기존 조건을 유지합니다.
    tests: Option<Vec<Assertion>>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct FolderParams {
    name: String,
    /// 폴더를 만들 컬렉션 ID입니다. 생략하면 새 컬렉션을 만듭니다.
    parent_id: Option<i64>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct HistoryParams {
    /// 가져올 최근 실행 수입니다. 기본값 20, 최대 200입니다.
    limit: Option<usize>,
}

fn json_result(value: Value) -> Result<CallToolResult, McpError> {
    Ok(CallToolResult::success(vec![ContentBlock::json(value)?]))
}

fn error_result(message: impl Into<String>) -> Result<CallToolResult, McpError> {
    Ok(CallToolResult::error(vec![ContentBlock::text(message)]))
}

fn clip(text: &str, max_chars: usize) -> (&str, bool) {
    match text.char_indices().nth(max_chars) {
        Some((end, _)) => (&text[..end], true),
        None => (text, false),
    }
}

fn response_json(response: &HttpResponse, max_chars: usize) -> Value {
    let (kind, text) = match &response.body {
        ResponseBody::Empty => ("empty", None),
        ResponseBody::Binary => ("binary", None),
        ResponseBody::Json { text } => ("json", Some(text)),
        ResponseBody::InvalidJson { text } => ("invalidJson", Some(text)),
        ResponseBody::Text { text } => ("text", Some(text)),
    };
    let body = match text {
        Some(text) => {
            let (shown, clipped) = clip(text, max_chars);
            json!({ "kind": kind, "text": shown, "clipped": clipped, "totalChars": text.chars().count() })
        }
        None => json!({ "kind": kind }),
    };
    json!({
        "status": response.status,
        "elapsedMs": response.elapsed_ms,
        "sizeBytes": response.size_bytes,
        "truncatedByApp": response.truncated,
        "headers": response.headers,
        "body": body,
    })
}

fn tree(items: &[Item], parent: Option<i64>) -> Vec<Value> {
    items
        .iter()
        .filter(|item| item.parent_id == parent)
        .map(|item| match item.kind {
            ItemKind::Request => {
                let request = item.definition.as_ref().map(|d| &d.request);
                json!({
                    "id": item.id,
                    "kind": "request",
                    "name": item.name,
                    "method": request.map(|r| r.method.as_method().to_string()),
                    "url": request.map(|r| r.url.as_str()),
                })
            }
            ItemKind::Collection => json!({
                "id": item.id,
                "kind": "collection",
                "name": item.name,
                "environmentId": item.environment_id,
                "children": tree(items, Some(item.id)),
            }),
            ItemKind::Folder => json!({
                "id": item.id,
                "kind": "folder",
                "name": item.name,
                "children": tree(items, Some(item.id)),
            }),
        })
        .collect()
}

fn active_environment(db: &Connection) -> StoreResult<Option<i64>> {
    db.query_row(
        "SELECT active_environment_id FROM app_settings WHERE singleton = 1",
        [],
        |row| row.get(0),
    )
    .optional()
    .map_err(storage_error)
    .map(Option::flatten)
}

#[derive(Clone)]
pub(super) struct ApiClientMcp {
    app: AppHandle,
    tool_router: ToolRouter<Self>,
}

impl ApiClientMcp {
    pub(super) fn new(app: AppHandle) -> Self {
        Self {
            app,
            tool_router: Self::tool_router(),
        }
    }

    async fn with_db<T: Send + 'static>(
        &self,
        task: impl FnOnce(&Connection) -> StoreResult<T> + Send + 'static,
    ) -> StoreResult<T> {
        let path = db_path(&self.app)?;
        tauri::async_runtime::spawn_blocking(move || task(&connect(&path)?))
            .await
            .map_err(storage_error)?
    }

    async fn with_db_mut<T: Send + 'static>(
        &self,
        task: impl FnOnce(&mut Connection) -> StoreResult<T> + Send + 'static,
    ) -> StoreResult<T> {
        let path = db_path(&self.app)?;
        tauri::async_runtime::spawn_blocking(move || task(&mut connect(&path)?))
            .await
            .map_err(storage_error)?
    }

    /// 저장 허용을 확인하고 컬렉션을 바꾼 뒤, 화면이 새로 읽도록 알립니다.
    async fn change_workspace(
        &self,
        build: impl FnOnce(&Connection) -> StoreResult<Mutation> + Send + 'static,
    ) -> Result<CallToolResult, McpError> {
        let changed = self
            .with_db_mut(move |db| {
                if !save_allowed(db)? {
                    return Err(SAVE_DISABLED.into());
                }
                let mutation = build(db)?;
                let result = workspace::mutate(db, mutation)?;
                let item = result
                    .affected_id
                    .and_then(|id| result.items.into_iter().find(|item| item.id == id))
                    .ok_or_else(|| "저장한 항목을 찾을 수 없습니다.".to_owned())?;
                Ok(json!({
                    "id": item.id,
                    "kind": match item.kind {
                        ItemKind::Collection => "collection",
                        ItemKind::Folder => "folder",
                        ItemKind::Request => "request",
                    },
                    "name": item.name,
                    "parentId": item.parent_id,
                    "revision": item.revision,
                }))
            })
            .await;
        match changed {
            Ok(value) => {
                let _ = self.app.emit("workspace-changed", ());
                json_result(value)
            }
            Err(message) => error_result(message),
        }
    }

    async fn run(
        &self,
        context: RequestContext<RoleServer>,
        request: RequestDraft,
        tests: Vec<Assertion>,
        environment_id: Option<i64>,
        request_id: Option<i64>,
        limit: BodyLimit,
    ) -> Result<CallToolResult, McpError> {
        let prepared = self
            .with_db(move |db| {
                let environment_id = match environment_id {
                    Some(id) => Some(id),
                    None => active_environment(db)?,
                };
                Ok((Allowlist::load(db)?, environment_id))
            })
            .await;
        let (allowlist, environment_id) = match prepared {
            Ok(prepared) => prepared,
            Err(message) => return error_result(message),
        };
        let input = RunInput {
            request,
            tests,
            environment_id,
            request_id,
        };
        let run = crate::run_request(&self.app, &context.ct, input, Some(allowlist)).await;
        let _ = self.app.emit("history-changed", ());
        let max_chars = limit
            .max_body_chars
            .unwrap_or(DEFAULT_BODY_CHARS)
            .min(MAX_BODY_CHARS);
        match run {
            Ok(RequestRun::Response {
                response, tests, ..
            }) => json_result(json!({
                "environmentId": environment_id,
                "response": response_json(&response, max_chars),
                "tests": tests,
            })),
            Ok(RequestRun::Failure { error, tests, .. }) => {
                Ok(CallToolResult::error(vec![ContentBlock::json(json!({
                    "environmentId": environment_id,
                    "error": error,
                    "tests": tests,
                }))?]))
            }
            Err(error) => error_result(error.message),
        }
    }
}

#[tool_router]
impl ApiClientMcp {
    #[tool(
        description = "저장된 컬렉션·폴더·요청을 트리로 보여 줍니다. 요청마다 ID, 메서드, URL이 있습니다.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn list_workspace(&self) -> Result<CallToolResult, McpError> {
        match self.with_db(workspace::items).await {
            Ok(items) => json_result(json!({ "collections": tree(&items, None) })),
            Err(message) => error_result(message),
        }
    }

    #[tool(
        description = "저장된 요청 하나의 전체 정의(메서드, URL, 쿼리, 헤더, 본문, 인증, 검증 조건)를 보여 줍니다. 비밀값은 {{name}} 참조로만 나타납니다.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn get_request(
        &self,
        Parameters(RequestIdParams { request_id }): Parameters<RequestIdParams>,
    ) -> Result<CallToolResult, McpError> {
        let found = self
            .with_db(move |db| {
                Ok(workspace::items(db)?
                    .into_iter()
                    .find(|item| item.id == request_id && item.kind == ItemKind::Request))
            })
            .await;
        match found {
            Ok(Some(item)) => json_result(json!({
                "id": item.id,
                "name": item.name,
                "revision": item.revision,
                "definition": item.definition,
            })),
            Ok(None) => error_result(format!("ID {request_id}인 저장된 요청이 없습니다.")),
            Err(message) => error_result(message),
        }
    }

    #[tool(
        description = "환경 목록과 활성 환경 ID를 보여 줍니다. 일반 변수는 값이 보이고, 비밀 변수는 이름만 보입니다.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn list_environments(&self) -> Result<CallToolResult, McpError> {
        match self.with_db(settings::state).await {
            Ok(state) => json_result(json!({
                "activeEnvironmentId": state.active_environment_id,
                "environments": state.environments,
            })),
            Err(message) => error_result(message),
        }
    }

    #[tool(
        description = "사용자가 허용한 호스트와 호스트별 HTTP 메서드를 보여 줍니다. 포트가 없는 규칙은 기본 포트(80/443)만, *.example.com은 하위 도메인만 허용합니다.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn list_allowed_hosts(&self) -> Result<CallToolResult, McpError> {
        match self.with_db(allowed_hosts).await {
            Ok(hosts) => json_result(json!({ "allowedHosts": hosts })),
            Err(message) => error_result(message),
        }
    }

    #[tool(
        description = "HTTP 요청을 보내고 상태 코드, 헤더, 본문, 검증 결과를 돌려줍니다. 허용 목록에 있는 호스트와 메서드만 보낼 수 있습니다. 실행 이력에 남습니다.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            open_world_hint = true
        )
    )]
    async fn send_request(
        &self,
        Parameters(params): Parameters<SendParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, McpError> {
        self.run(
            context,
            params.request,
            params.tests,
            params.environment_id,
            None,
            params.limit,
        )
        .await
    }

    #[tool(
        description = "저장된 요청을 저장된 검증 조건과 함께 실행합니다. 허용 목록에 있는 호스트와 메서드만 보낼 수 있습니다. 실행 이력에 남습니다.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            open_world_hint = true
        )
    )]
    async fn run_saved_request(
        &self,
        Parameters(params): Parameters<RunSavedParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, McpError> {
        let request_id = params.request_id;
        let found = self
            .with_db(move |db| {
                Ok(workspace::items(db)?
                    .into_iter()
                    .find(|item| item.id == request_id && item.kind == ItemKind::Request)
                    .and_then(|item| item.definition))
            })
            .await;
        let definition = match found {
            Ok(Some(definition)) => definition,
            Ok(None) => return error_result(format!("ID {request_id}인 저장된 요청이 없습니다.")),
            Err(message) => return error_result(message),
        };
        self.run(
            context,
            definition.request,
            definition.tests,
            params.environment_id,
            Some(request_id),
            params.limit,
        )
        .await
    }

    #[tool(
        description = "요청을 컬렉션에 저장합니다. 새로 저장하려면 parentId(컬렉션 또는 폴더)를, 기존 요청을 고치려면 requestId와 get_request의 revision을 지정합니다. 인증값과 Authorization·Cookie 헤더는 {{name}} 비밀 변수 참조여야 합니다. 사용자가 저장을 허용한 경우에만 동작합니다.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = false
        )
    )]
    async fn save_request(
        &self,
        Parameters(params): Parameters<SaveParams>,
    ) -> Result<CallToolResult, McpError> {
        self.change_workspace(move |db| {
            let SaveParams {
                parent_id,
                request_id,
                revision,
                name,
                request,
                tests,
            } = params;
            Ok(match (parent_id, request_id, revision) {
                (Some(parent_id), None, None) => Mutation::SaveNew {
                    parent_id,
                    name,
                    definition: Definition {
                        request,
                        tests: tests.unwrap_or_default(),
                    },
                },
                (None, Some(id), Some(revision)) => {
                    let tests = match tests {
                        Some(tests) => tests,
                        None => workspace::items(db)?
                            .into_iter()
                            .find(|item| item.id == id && item.kind == ItemKind::Request)
                            .and_then(|item| item.definition)
                            .map(|definition| definition.tests)
                            .ok_or_else(|| format!("ID {id}인 저장된 요청이 없습니다."))?,
                    };
                    Mutation::UpdateRequest {
                        id,
                        revision,
                        name,
                        definition: Definition { request, tests },
                    }
                }
                _ => {
                    return Err("새로 저장하려면 parentId만, 기존 요청을 고치려면 requestId와 revision을 함께 지정하세요.".into());
                }
            })
        })
        .await
    }

    #[tool(
        description = "새 컬렉션을 만들거나(parentId 생략), 컬렉션 안에 폴더를 만듭니다. 사용자가 저장을 허용한 경우에만 동작합니다.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            idempotent_hint = false,
            open_world_hint = false
        )
    )]
    async fn create_folder(
        &self,
        Parameters(FolderParams { name, parent_id }): Parameters<FolderParams>,
    ) -> Result<CallToolResult, McpError> {
        self.change_workspace(move |_| {
            Ok(match parent_id {
                Some(parent_id) => Mutation::CreateFolder { parent_id, name },
                None => Mutation::CreateCollection { name },
            })
        })
        .await
    }

    #[tool(
        description = "최근 실행 이력(시각, 메서드, 호스트, 상태 코드 또는 오류 종류, 소요 시간)을 최신순으로 보여 줍니다.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn list_history(
        &self,
        Parameters(HistoryParams { limit }): Parameters<HistoryParams>,
    ) -> Result<CallToolResult, McpError> {
        let limit = limit.unwrap_or(20).clamp(1, 200);
        match self.with_db(history::list).await {
            Ok(mut entries) => {
                entries.truncate(limit);
                json_result(json!({ "entries": entries }))
            }
            Err(message) => error_result(message),
        }
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for ApiClientMcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("api-client", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clips_on_character_boundaries() {
        assert_eq!(clip("가나다라", 2), ("가나", true));
        assert_eq!(clip("가나", 2), ("가나", false));
        assert_eq!(clip("", 0), ("", false));
    }
}
