use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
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

#[derive(Default, Deserialize, Serialize)]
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

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum KeyLocation {
    Header,
    Query,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct RequestField {
    pub enabled: bool,
    pub name: String,
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoded: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum RequestBody {
    None,
    Json { text: String },
    Text { text: String },
    Form { fields: Vec<RequestField> },
}

#[derive(Deserialize, Serialize)]
pub(crate) struct RequestDraft {
    pub method: HttpMethod,
    pub url: String,
    pub query: Vec<RequestField>,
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
