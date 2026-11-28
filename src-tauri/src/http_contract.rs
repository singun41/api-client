use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "UPPERCASE")]
pub(crate) enum HttpMethod {
    Get,
    Post,
    Put,
    Patch,
    Delete,
    Head,
    Options,
}

impl HttpMethod {
    pub(crate) fn as_method(&self) -> reqwest::Method {
        use reqwest::Method;
        match self {
            Self::Get => Method::GET,
            Self::Post => Method::POST,
            Self::Put => Method::PUT,
            Self::Patch => Method::PATCH,
            Self::Delete => Method::DELETE,
            Self::Head => Method::HEAD,
            Self::Options => Method::OPTIONS,
        }
    }
}

/// 인증 설정입니다. 비밀값은 `{{name}}` 형식의 비밀 변수 참조로 넣는 것을 권장합니다.
#[derive(Default, Deserialize, Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum AuthConfig {
    #[default]
    None,
    Basic {
        username: String,
        password: String,
    },
    Bearer {
        token: String,
    },
    ApiKey {
        location: KeyLocation,
        name: String,
        value: String,
    },
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) enum KeyLocation {
    Header,
    Query,
}

/// 쿼리·헤더·폼 필드 한 행입니다. 값에는 `{{name}}` 환경 변수 참조를 쓸 수 있습니다.
#[derive(Deserialize, Serialize, JsonSchema)]
pub(crate) struct RequestField {
    /// false이면 이 행을 보내지 않습니다.
    pub enabled: bool,
    pub name: String,
    pub value: String,
    /// URL에서 붙여넣은 원래 쿼리 조각입니다. 일반적으로 생략합니다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoded: Option<String>,
}

/// 요청 본문입니다. 본문이 없으면 `{"kind": "none"}`을 사용합니다.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum RequestBody {
    None,
    Json { text: String },
    Text { text: String },
    Form { fields: Vec<RequestField> },
}

/// 보낼 HTTP 요청입니다.
#[derive(Deserialize, Serialize, JsonSchema)]
pub(crate) struct RequestDraft {
    pub method: HttpMethod,
    /// http 또는 https URL입니다. `{{baseUrl}}/users`처럼 환경 변수를 참조할 수 있습니다.
    pub url: String,
    /// URL 뒤에 덧붙일 쿼리 파라미터입니다. 없으면 빈 배열을 넣습니다.
    pub query: Vec<RequestField>,
    /// 요청 헤더입니다. 없으면 빈 배열을 넣습니다.
    pub headers: Vec<RequestField>,
    pub body: RequestBody,
    #[serde(default)]
    pub auth: AuthConfig,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ResponseBody {
    Empty,
    Binary,
    Json { text: String },
    InvalidJson { text: String },
    Text { text: String },
}

#[derive(Debug, Serialize)]
pub(crate) struct ResponseHeader {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HttpResponse {
    pub status: u16,
    pub elapsed_ms: u64,
    pub size_bytes: usize,
    pub truncated: bool,
    pub headers: Vec<ResponseHeader>,
    pub body: ResponseBody,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ErrorKind {
    Input,
    Connection,
    Tls,
    Timeout,
    Cancelled,
    Transport,
    Credential,
    /// MCP 허용 호스트 목록에 없는 요청입니다.
    Policy,
}

impl ErrorKind {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Input => "input",
            Self::Connection => "connection",
            Self::Tls => "tls",
            Self::Timeout => "timeout",
            Self::Cancelled => "cancelled",
            Self::Transport => "transport",
            Self::Credential => "credential",
            Self::Policy => "policy",
        }
    }
}

#[derive(Debug, Serialize)]
pub(crate) struct RequestError {
    pub kind: ErrorKind,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
}

impl RequestError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            field: None,
        }
    }

    pub fn input(field: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            kind: ErrorKind::Input,
            message: message.into(),
            field: Some(field.into()),
        }
    }
}
