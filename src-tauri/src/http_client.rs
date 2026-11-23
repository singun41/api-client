use std::{
    error::Error,
    time::{Duration, Instant},
};

use encoding_rs::{Encoding, UTF_8};
use reqwest::{
    Client, Url,
    header::{CONTENT_ENCODING, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue, USER_AGENT},
};
use serde_json::value::RawValue;

use crate::http_contract::{
    AuthConfig, ErrorKind, HttpResponse, RequestBody, RequestDraft, RequestError, RequestField,
    ResponseBody, ResponseHeader,
};

const PREVIEW_LIMIT: usize = 10 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_USER_AGENT: &str = concat!(env!("CARGO_PKG_NAME"), "/", env!("CARGO_PKG_VERSION"));

pub(crate) fn new_client() -> reqwest::Result<Client> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(REQUEST_TIMEOUT)
        .build()
}

pub(crate) async fn execute(
    client: &Client,
    draft: RequestDraft,
) -> Result<HttpResponse, RequestError> {
    let request = build_request(client, draft)?;
    let started = Instant::now();
    let mut response = client.execute(request).await.map_err(transport_error)?;
    let content_length = response.content_length();
    let mut bytes = Vec::new();
    let mut truncated = false;
    let mut preview_elapsed = None;

    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        let remaining = PREVIEW_LIMIT - bytes.len();
        bytes.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
        if bytes.len() == PREVIEW_LIMIT {
            preview_elapsed.get_or_insert_with(|| started.elapsed());
            truncated = chunk.len() > remaining
                || content_length.is_some_and(|size| size > PREVIEW_LIMIT as u64);
            if truncated || content_length == Some(PREVIEW_LIMIT as u64) {
                break;
            }
        }
    }

    let elapsed_ms = preview_elapsed
        .unwrap_or_else(|| started.elapsed())
        .as_millis() as u64;
    Ok(HttpResponse {
        status: response.status().as_u16(),
        elapsed_ms,
        size_bytes: bytes.len(),
        truncated,
        body: response_body(&bytes, response.headers(), truncated),
        headers: response
            .headers()
            .iter()
            .map(|(name, value)| ResponseHeader {
                name: name.to_string(),
                value: String::from_utf8_lossy(value.as_bytes()).into_owned(),
            })
            .collect(),
    })
}

fn build_request(client: &Client, draft: RequestDraft) -> Result<reqwest::Request, RequestError> {
    let url = draft.url.trim();
    let mut url = Url::parse(url)
        .ok()
        .filter(|parsed| {
            matches!(parsed.scheme(), "http" | "https")
                && parsed.has_host()
                && url.split_once("://").is_some_and(|(_, authority)| {
                    !authority.is_empty() && !authority.starts_with(['/', '\\', '?', '#'])
                })
                && !url.chars().any(char::is_control)
        })
        .ok_or_else(|| RequestError::input("url", "유효한 HTTP 또는 HTTPS URL을 입력하세요."))?;
    url.set_fragment(None);

    append_query(&mut url, &draft.query)?;

    let user_agent_configured = draft
        .headers
        .iter()
        .any(|row| row.name.eq_ignore_ascii_case(USER_AGENT.as_str()));
    let mut headers = HeaderMap::new();
    for (index, row) in draft
        .headers
        .into_iter()
        .enumerate()
        .filter(|(_, row)| row.enabled)
    {
        let name = HeaderName::from_bytes(row.name.as_bytes()).map_err(|_| {
            RequestError::input(
                format!("headers.{index}.name"),
                format!("헤더 {}행의 이름이 올바르지 않습니다.", index + 1),
            )
        })?;
        let value = HeaderValue::from_str(&row.value).map_err(|_| {
            RequestError::input(
                format!("headers.{index}.value"),
                format!("헤더 {}행의 값이 올바르지 않습니다.", index + 1),
            )
        })?;
        headers.append(name, value);
    }
    if !user_agent_configured {
        headers.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_USER_AGENT));
    }

    let (body, content_type) = match draft.body {
        RequestBody::None => (None, None),
        RequestBody::Json { text } => {
            serde_json::from_str::<&RawValue>(&text).map_err(|error| {
                RequestError::input(
                    "body",
                    format!(
                        "JSON 본문을 확인하세요. {}행 {}열",
                        error.line(),
                        error.column()
                    ),
                )
            })?;
            (Some(text), Some("application/json"))
        }
        RequestBody::Text { text } => (Some(text), Some("text/plain; charset=utf-8")),
        RequestBody::Form { fields } => {
            let pairs = active_pairs(&fields, "body.fields")?;
            let encoded = url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs(pairs)
                .finish();
            (Some(encoded), Some("application/x-www-form-urlencoded"))
        }
    };
    if let Some(content_type) = content_type {
        headers
            .entry(CONTENT_TYPE)
            .or_insert(HeaderValue::from_static(content_type));
    }

    let mut request = client
        .request(draft.method.as_method(), url)
        .headers(headers);
    request = match draft.auth {
        AuthConfig::Basic { username, password } => request.basic_auth(username, Some(password)),
        AuthConfig::Bearer { token } => request.bearer_auth(token),
        _ => request,
    };
    if let Some(body) = body {
        request = request.body(body);
    }
    request
        .build()
        .map_err(|_| RequestError::new(ErrorKind::Input, "HTTP 요청 설정을 확인하세요."))
}

fn append_query(url: &mut Url, rows: &[RequestField]) -> Result<(), RequestError> {
    let mut segments = Vec::new();
    for (index, row) in rows.iter().enumerate().filter(|(_, row)| row.enabled) {
        let segment = if let Some(encoded) = &row.encoded {
            if encoded.contains(['&', '#']) || encoded.chars().any(char::is_control) {
                return Err(RequestError::input(
                    format!("query.{index}.value"),
                    format!(
                        "쿼리 {}행에서 &, #, 제어 문자는 퍼센트 인코딩하세요.",
                        index + 1
                    ),
                ));
            }
            encoded.clone()
        } else {
            validate_field_name(row, "query", index)?;
            url::form_urlencoded::Serializer::new(String::new())
                .append_pair(&row.name, &row.value)
                .finish()
        };
        segments.push(segment);
    }
    if segments.is_empty() {
        return Ok(());
    }
    if let Some(query) = url.query().filter(|query| !query.is_empty()) {
        segments.insert(0, query.to_owned());
    }
    url.set_query(Some(&segments.join("&")));
    Ok(())
}

fn validate_field_name(row: &RequestField, field: &str, index: usize) -> Result<(), RequestError> {
    if row.name.is_empty() {
        return Err(RequestError::input(
            format!("{field}.{index}.name"),
            format!("{}행의 이름을 입력하세요.", index + 1),
        ));
    }
    Ok(())
}

fn active_pairs<'a>(
    rows: &'a [RequestField],
    field: &str,
) -> Result<Vec<(&'a str, &'a str)>, RequestError> {
    rows.iter()
        .enumerate()
        .filter(|(_, row)| row.enabled)
        .map(|(index, row)| {
            validate_field_name(row, field, index)?;
            Ok((row.name.as_str(), row.value.as_str()))
        })
        .collect()
}

fn response_body(bytes: &[u8], headers: &HeaderMap, truncated: bool) -> ResponseBody {
    if bytes.is_empty() {
        return ResponseBody::Empty;
    }
    if headers
        .get_all(CONTENT_ENCODING)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|encoding| !encoding.trim().eq_ignore_ascii_case("identity"))
    {
        return ResponseBody::Binary;
    }

    let content_type = headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<mime::Mime>().ok());
    let declared_json = content_type
        .as_ref()
        .is_some_and(|kind| kind.subtype() == mime::JSON || kind.suffix() == Some(mime::JSON));

    if content_type.as_ref().is_some_and(|kind| {
        !declared_json
            && kind.type_() != mime::TEXT
            && kind.suffix() != Some(mime::XML)
            && !matches!(
                kind.essence_str(),
                "application/xml" | "application/javascript" | "application/x-www-form-urlencoded"
            )
    }) {
        return ResponseBody::Binary;
    }

    let encoding = content_type
        .as_ref()
        .and_then(|kind| kind.get_param(mime::CHARSET))
        .and_then(|label| Encoding::for_label(label.as_str().as_bytes()))
        .unwrap_or(UTF_8);
    let (text, _, malformed_encoding) = encoding.decode(bytes);
    if content_type.is_none()
        && ((malformed_encoding && !truncated)
            || text.chars().any(|character| {
                character.is_control() && !matches!(character, '\t' | '\n' | '\r')
            }))
    {
        return ResponseBody::Binary;
    }

    if !truncated && (declared_json || content_type.is_none()) {
        if !malformed_encoding && serde_json::from_str::<&RawValue>(&text).is_ok() {
            return ResponseBody::Json {
                text: text.into_owned(),
            };
        }
        if declared_json {
            return ResponseBody::InvalidJson {
                text: text.into_owned(),
            };
        }
    }
    ResponseBody::Text {
        text: text.into_owned(),
    }
}

fn transport_error(error: reqwest::Error) -> RequestError {
    if error.is_timeout() {
        return RequestError::new(ErrorKind::Timeout, "요청 제한 시간(30초)을 초과했습니다.");
    }
    let mut source = error.source();
    while let Some(cause) = source {
        if cause.is::<native_tls::Error>() {
            return RequestError::new(
                ErrorKind::Tls,
                "TLS 연결에 실패했습니다. 서버 인증서를 확인하세요.",
            );
        }
        source = cause.source();
    }
    if error.is_connect() {
        return RequestError::new(
            ErrorKind::Connection,
            "서버에 연결할 수 없습니다. 주소와 서버 상태를 확인하세요.",
        );
    }
    RequestError::new(
        ErrorKind::Transport,
        "HTTP 요청 또는 응답 본문을 처리하지 못했습니다.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http_contract::HttpMethod;

    fn field(name: &str, value: &str, enabled: bool) -> RequestField {
        RequestField {
            enabled,
            name: name.into(),
            value: value.into(),
            encoded: None,
        }
    }

    fn draft() -> RequestDraft {
        RequestDraft {
            method: HttpMethod::Post,
            url: "http://127.0.0.1/echo".into(),
            query: Vec::new(),
            headers: Vec::new(),
            body: RequestBody::None,
            auth: AuthConfig::None,
        }
    }

    #[test]
    fn supplies_a_default_user_agent_and_respects_explicit_choices() {
        let client = new_client().unwrap();
        let request = build_request(&client, draft()).unwrap();
        assert_eq!(request.headers()[USER_AGENT], DEFAULT_USER_AGENT);

        let mut custom = draft();
        custom
            .headers
            .push(field("User-Agent", "custom-client/1.0", true));
        let request = build_request(&client, custom).unwrap();
        assert_eq!(request.headers()[USER_AGENT], "custom-client/1.0");
        assert_eq!(request.headers().get_all(USER_AGENT).iter().count(), 1);

        let mut disabled = draft();
        disabled
            .headers
            .push(field("user-agent", DEFAULT_USER_AGENT, false));
        let request = build_request(&client, disabled).unwrap();
        assert!(!request.headers().contains_key(USER_AGENT));
    }

    #[test]
    fn keeps_original_query_and_encodes_appended_pairs_once() {
        let client = new_client().unwrap();
        let mut draft = draft();
        draft.url.push_str("?tag=a&original=%2f#fragment");
        draft.query = vec![
            field("tag", "b", true),
            field("special", "a +/&", true),
            field("", "off", false),
        ];
        let request = build_request(&client, draft).unwrap();
        assert_eq!(
            request.url().query(),
            Some("tag=a&original=%2f&tag=b&special=a+%2B%2F%26"),
        );
        assert_eq!(request.url().fragment(), None);
    }

    #[test]
    fn sends_imported_query_segments_in_order_with_original_encoding() {
        let client = new_client().unwrap();
        let draft = serde_json::from_value(serde_json::json!({
            "method": "GET",
            "url": "http://127.0.0.1/echo#fragment",
            "query": [
                {"enabled": true, "name": "serviceKey", "value": "key/+=", "encoded": "serviceKey=key%2f%2B%3D"},
                {"enabled": true, "name": "tag", "value": "one two", "encoded": "tag=one%20two"},
                {"enabled": false, "name": "solYear", "value": "2026", "encoded": "solYear=2026"},
                {"enabled": true, "name": "tag", "value": "more +"},
                {"enabled": true, "name": "flag", "value": "", "encoded": "flag"}
            ],
            "headers": [],
            "body": {"kind": "none"}
        })).unwrap();
        let request = build_request(&client, draft).unwrap();
        assert_eq!(
            request.url().as_str(),
            "http://127.0.0.1/echo?serviceKey=key%2f%2B%3D&tag=one%20two&tag=more+%2B&flag"
        );
    }

    #[test]
    fn sends_basic_and_bearer_using_the_authorization_header() {
        let client = new_client().unwrap();
        let mut basic = draft();
        basic.auth = AuthConfig::Basic {
            username: "integration".into(),
            password: "sample".into(),
        };
        let sent = build_request(&client, basic).unwrap();
        assert_eq!(
            sent.headers()["authorization"],
            "Basic aW50ZWdyYXRpb246c2FtcGxl"
        );
        let mut bearer = draft();
        bearer.auth = AuthConfig::Bearer {
            token: "sample".into(),
        };
        let sent = build_request(&client, bearer).unwrap();
        assert_eq!(sent.headers()["authorization"], "Bearer sample");
    }

    #[test]
    fn builds_form_and_respects_explicit_content_type() {
        let client = new_client().unwrap();
        let mut draft = draft();
        draft
            .headers
            .push(field("CONTENT-TYPE", "application/custom", true));
        draft.body = RequestBody::Form {
            fields: vec![
                field("value", "a +", true),
                field("value", "", true),
                field("ignored", "no", false),
            ],
        };
        let request = build_request(&client, draft).unwrap();
        assert_eq!(request.headers()[CONTENT_TYPE], "application/custom");
        assert_eq!(
            request.body().and_then(reqwest::Body::as_bytes),
            Some(&b"value=a+%2B&value="[..])
        );
    }

    #[test]
    fn reports_invalid_header_value_and_json_location() {
        let client = new_client().unwrap();
        let mut invalid_header = draft();
        invalid_header
            .headers
            .push(field("x-status", "broken\r\nline", true));
        let error = build_request(&client, invalid_header).unwrap_err();
        assert_eq!(error.field.as_deref(), Some("headers.0.value"));

        let mut invalid_json = draft();
        invalid_json.body = RequestBody::Json {
            text: "{\n  \"value\":\n}".into(),
        };
        let error = build_request(&client, invalid_json).unwrap_err();
        assert_eq!(error.field.as_deref(), Some("body"));
        assert!(error.message.contains("3행 1열"), "{}", error.message);
    }

    #[test]
    fn distinguishes_invalid_truncated_and_complete_json() {
        let mut headers = HeaderMap::new();
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("application/problem+json"),
        );
        assert!(matches!(
            response_body(br#"{"id":1"#, &headers, false),
            ResponseBody::InvalidJson { .. }
        ));
        assert!(matches!(
            response_body(br#"{"id":1"#, &headers, true),
            ResponseBody::Text { .. }
        ));
        let precise = "{\"id\":9007199254740993}";
        assert!(matches!(
            response_body(precise.as_bytes(), &headers, false),
            ResponseBody::Json { text } if text == precise
        ));
    }
}
