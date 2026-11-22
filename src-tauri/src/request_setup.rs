use std::{collections::HashMap, ops::Range};

use reqwest::{
    Url,
    header::{HeaderName, HeaderValue},
};
use rusqlite::Connection;

use crate::{
    credentials::CredentialStore,
    http_contract::{
        AuthConfig, ErrorKind, KeyLocation, RequestBody, RequestDraft, RequestError, RequestField,
    },
    settings::{environment_exists, valid_name, variable},
    workspace::{StoreResult, storage_error},
};

struct Resolver<'a, C> {
    environment: Option<(&'a Connection, i64)>,
    credentials: &'a C,
    values: HashMap<String, (String, bool)>,
}

impl<C: CredentialStore> Resolver<'_, C> {
    fn resolve(
        &mut self,
        mut template: &str,
        field: &str,
        secret_required: bool,
    ) -> Result<(String, Vec<Range<usize>>), RequestError> {
        let mut output = String::new();
        let mut secret_ranges = Vec::new();
        while let Some((literal, placeholder)) = template.split_once("{{") {
            output.push_str(literal);
            let (name, rest) = placeholder
                .split_once("}}")
                .filter(|(name, _)| valid_name(name))
                .ok_or_else(|| {
                    RequestError::input(field, "변수 참조를 {{name}} 형식으로 입력하세요.")
                })?;
            if !self.values.contains_key(name) {
                let (db, id) = self.environment.ok_or_else(|| {
                    RequestError::input(
                        field,
                        format!("변수 ‘{name}’를 쓰려면 활성 환경을 선택하세요."),
                    )
                })?;
                let entry = variable(db, id, name)
                    .map_err(credential_error)?
                    .ok_or_else(|| {
                        RequestError::input(field, format!("활성 환경에 ‘{name}’ 변수가 없습니다."))
                    })?;
                let (value, secret) = if let Some(id) = entry.secret_id {
                    let value = self
                        .credentials
                        .read(&id)
                        .map_err(credential_error)?
                        .ok_or_else(|| {
                            credential_error(format!(
                                "비밀 변수 ‘{name}’를 환경 관리에서 다시 설정하세요."
                            ))
                        })?;
                    (value, true)
                } else {
                    (
                        entry.value.ok_or_else(|| {
                            credential_error(format!(
                                "비밀 변수 ‘{name}’의 값을 환경 관리에서 설정하세요."
                            ))
                        })?,
                        false,
                    )
                };
                self.values.insert(name.to_owned(), (value, secret));
            }
            let (value, secret) = &self.values[name];
            if secret_required && !secret {
                return Err(RequestError::input(
                    field,
                    format!("‘{name}’를 비밀 변수로 설정하세요."),
                ));
            }
            if *secret {
                secret_ranges.push(output.len()..output.len() + value.len());
            }
            output.push_str(value);
            template = rest;
        }
        output.push_str(template);
        Ok((output, secret_ranges))
    }

    fn text(&mut self, template: &str, field: &str, secret: bool) -> Result<String, RequestError> {
        self.resolve(template, field, secret)
            .map(|(value, _)| value)
    }
}

fn credential_error(message: String) -> RequestError {
    RequestError::new(ErrorKind::Credential, message)
}

pub(crate) fn setup(
    request: &mut RequestDraft,
    environment: Option<(&Connection, i64)>,
    credentials: &impl CredentialStore,
    host: &mut Option<String>,
) -> Result<(), RequestError> {
    if let Some((db, id)) = environment
        && !environment_exists(db, id).map_err(credential_error)?
    {
        return Err(RequestError::input(
            "url",
            "선택한 환경을 찾을 수 없습니다. 환경을 다시 선택하세요.",
        ));
    }
    let mut resolver = Resolver {
        environment,
        credentials,
        values: HashMap::new(),
    };
    let (url, ranges) = resolver.resolve(&request.url, "url", false)?;
    *host = public_host(&url, &ranges);
    request.url = url;

    for (index, row) in request
        .query
        .iter_mut()
        .enumerate()
        .filter(|(_, row)| row.enabled)
    {
        let field = format!("query.{index}.value");
        if let Some(encoded) = &mut row.encoded {
            *encoded = resolver.text(encoded, &field, false)?;
        } else {
            row.value = resolver.text(&row.value, &field, false)?;
        }
    }
    for (index, row) in request
        .headers
        .iter_mut()
        .enumerate()
        .filter(|(_, row)| row.enabled)
    {
        row.value = resolver.text(
            &row.value,
            &format!("headers.{index}.value"),
            sensitive_header(&row.name),
        )?;
    }
    match &mut request.body {
        RequestBody::Json { text } | RequestBody::Text { text } => {
            *text = resolver.text(text, "body", false)?;
        }
        RequestBody::Form { fields } => {
            for (index, row) in fields.iter_mut().enumerate().filter(|(_, row)| row.enabled) {
                row.value =
                    resolver.text(&row.value, &format!("body.fields.{index}.value"), false)?;
            }
        }
        RequestBody::None => {}
    }

    let has_header = |name: &str| {
        request
            .headers
            .iter()
            .any(|row| row.enabled && row.name.eq_ignore_ascii_case(name))
    };
    let authorization_conflict = || {
        RequestError::input(
            "auth",
            "요청 헤더의 Authorization과 인증 설정 중 하나를 사용하세요.",
        )
    };
    match &mut request.auth {
        AuthConfig::None => {}
        AuthConfig::Basic { username, password } => {
            if has_header("Authorization") {
                return Err(authorization_conflict());
            }
            *username = resolver.text(username, "auth", false)?;
            *password = resolver.text(password, "auth", true)?;
            if username.contains(':') {
                return Err(RequestError::input(
                    "auth",
                    "Basic 인증 사용자 이름에 콜론을 사용할 수 없습니다.",
                ));
            }
        }
        AuthConfig::Bearer { token } => {
            if has_header("Authorization") {
                return Err(authorization_conflict());
            }
            *token = resolver.text(token, "auth", true)?;
            if token.is_empty() || HeaderValue::from_str(token).is_err() {
                return Err(RequestError::input(
                    "auth",
                    "유효한 Bearer 토큰을 입력하세요.",
                ));
            }
        }
        AuthConfig::ApiKey {
            location,
            name,
            value,
        } => {
            let name = resolver.text(name, "auth", false)?;
            let value = resolver.text(value, "auth", true)?;
            if name.is_empty() {
                return Err(RequestError::input("auth", "API Key 이름을 입력하세요."));
            }
            let row = RequestField {
                enabled: true,
                name,
                value,
                encoded: None,
            };
            match location {
                KeyLocation::Header => {
                    if has_header(&row.name) {
                        return Err(RequestError::input(
                            "auth",
                            "같은 이름의 요청 헤더와 API Key 설정 중 하나를 사용하세요.",
                        ));
                    }
                    if HeaderName::from_bytes(row.name.as_bytes()).is_err()
                        || HeaderValue::from_str(&row.value).is_err()
                    {
                        return Err(RequestError::input(
                            "auth",
                            "API Key 헤더의 이름과 값을 확인하세요.",
                        ));
                    }
                    request.headers.push(row);
                }
                KeyLocation::Query => {
                    if request
                        .query
                        .iter()
                        .filter(|query| query.enabled)
                        .any(|query| match &query.encoded {
                            Some(encoded) => url::form_urlencoded::parse(encoded.as_bytes())
                                .any(|(name, _)| name == row.name),
                            None => query.name == row.name,
                        })
                        || Url::parse(&request.url)
                            .is_ok_and(|url| url.query_pairs().any(|(name, _)| name == row.name))
                    {
                        return Err(RequestError::input(
                            "auth",
                            "같은 이름의 쿼리와 API Key 설정 중 하나를 사용하세요.",
                        ));
                    }
                    request.query.push(row);
                }
            }
            request.auth = AuthConfig::None;
        }
    }
    Ok(())
}

fn public_host(url: &str, ranges: &[Range<usize>]) -> Option<String> {
    let parsed = Url::parse(url.trim()).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let authority_start = url.find("://")? + 3;
    let end = authority_start
        + url[authority_start..]
            .find(['/', '?', '#', '\\'])
            .unwrap_or(url.len() - authority_start);
    if end == authority_start {
        return None;
    }
    if ranges
        .iter()
        .any(|span| span.start < end && span.end > authority_start)
    {
        Some("비공개".into())
    } else {
        parsed.host_str().map(str::to_owned)
    }
}

fn sensitive_header(name: &str) -> bool {
    ["authorization", "proxy-authorization", "cookie"]
        .iter()
        .any(|header| name.eq_ignore_ascii_case(header))
}

fn secret_reference(value: &str) -> Option<&str> {
    value
        .strip_prefix("{{")?
        .strip_suffix("}}")
        .filter(|name| valid_name(name))
}

pub(crate) fn validate_storage(db: &Connection, request: &RequestDraft) -> StoreResult<()> {
    validate_references(request, |name| {
        let configured: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM environment_variables WHERE name = ?1 AND plain_value IS NULL)",
            [name], |row| row.get(0),
        ).map_err(storage_error)?;
        if !configured {
            return Err(format!(
                "‘{name}’를 환경 관리에서 비밀 변수로 먼저 설정하세요."
            ));
        }
        Ok(())
    })
}

pub(super) fn validate_references(
    request: &RequestDraft,
    verify: impl Fn(&str) -> StoreResult<()>,
) -> StoreResult<()> {
    let check = |value: &str| {
        let name = secret_reference(value)
            .ok_or("인증값을 직접 입력한 요청은 세션에서 실행할 수 있습니다. 저장하려면 {{name}} 비밀 변수를 사용하세요.")?;
        verify(name)
    };
    match &request.auth {
        AuthConfig::None => {}
        AuthConfig::Basic { password, .. } => check(password)?,
        AuthConfig::Bearer { token } => check(token)?,
        AuthConfig::ApiKey { value, .. } => check(value)?,
    }
    for row in &request.headers {
        if !sensitive_header(row.name.trim()) || (!row.enabled && row.value.is_empty()) {
            continue;
        }
        let value = if row.name.trim().eq_ignore_ascii_case("cookie") {
            row.value.as_str()
        } else {
            row.value
                .split_once(' ')
                .filter(|(scheme, _)| {
                    scheme.eq_ignore_ascii_case("Basic") || scheme.eq_ignore_ascii_case("Bearer")
                })
                .map_or(row.value.as_str(), |(_, value)| value)
        };
        check(value)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{credentials::tests::Vault, workspace::connect};
    use serde_json::json;
    use std::path::Path;

    fn request(url: &str, auth: serde_json::Value) -> RequestDraft {
        serde_json::from_value(json!({
            "method": "POST", "url": url,
            "query": [{"enabled": true, "name": "empty", "value": "{{empty}}"}],
            "headers": [{"enabled": true, "name": "X-Env", "value": "{{color}}"}],
            "body": {"kind": "json", "text": "{\"environment\":\"{{color}}\"}"},
            "auth": auth
        }))
        .unwrap()
    }

    fn database() -> (Connection, Vault) {
        let db = connect(Path::new(":memory:")).unwrap();
        db.execute_batch(
            "INSERT INTO environments VALUES (1, 'Dev'), (2, 'QA');
             INSERT INTO environment_variables VALUES
             (1,'baseUrl','http://127.0.0.1:8787',NULL), (2,'baseUrl','http://127.0.0.1:8788',NULL),
             (1,'color','blue',NULL), (2,'color','green',NULL),
             (1,'empty','',NULL), (2,'empty','',NULL), (1,'apiToken',NULL,'fake-id');",
        )
        .unwrap();
        let vault = Vault::default();
        vault.write("fake-id", "test-wire-key").unwrap();
        (db, vault)
    }

    #[test]
    fn switching_environment_resolves_the_same_template_and_distinguishes_empty() {
        let (db, vault) = database();
        for (id, port, color) in [(1, 8787, "blue"), (2, 8788, "green")] {
            let mut draft = request("{{baseUrl}}/echo", json!({"kind":"none"}));
            let mut host = None;
            setup(&mut draft, Some((&db, id)), &vault, &mut host).unwrap();
            assert_eq!(draft.url, format!("http://127.0.0.1:{port}/echo"));
            assert_eq!(draft.headers[0].value, color);
            assert!(draft.query[0].value.is_empty());
            assert!(matches!(draft.body, RequestBody::Json { text } if text.contains(color)));
            assert_eq!(host.as_deref(), Some("127.0.0.1"));
        }
        let mut missing = request("{{unknown}}/echo", json!({"kind":"none"}));
        let error = setup(&mut missing, Some((&db, 1)), &vault, &mut None).unwrap_err();
        assert!(error.message.contains("unknown"));
        assert!(setup(&mut missing, None, &vault, &mut None).is_err());
    }

    #[test]
    fn validates_secret_storage_auth_collisions_and_private_hosts() {
        let (db, vault) = database();
        let mut draft = request(
            "https://{{apiToken}}.example.test/path",
            json!({
                "kind":"apiKey", "location":"header", "name":"X-Api-Key", "value":"{{apiToken}}"
            }),
        );
        validate_storage(&db, &draft).unwrap();
        let mut host = None;
        setup(&mut draft, Some((&db, 1)), &vault, &mut host).unwrap();
        assert_eq!(host.as_deref(), Some("비공개"));
        assert_eq!(draft.headers.last().unwrap().value, "test-wire-key");

        let mut collision = request(
            "{{baseUrl}}/echo?%61pi_key=existing",
            json!({
                "kind":"apiKey", "location":"query", "name":"api_key", "value":"{{apiToken}}"
            }),
        );
        assert!(
            setup(&mut collision, Some((&db, 1)), &vault, &mut None)
                .unwrap_err()
                .message
                .contains("쿼리")
        );

        let mut raw = request(
            "{{baseUrl}}/echo",
            json!({"kind":"bearer","token":"literal"}),
        );
        assert!(validate_storage(&db, &raw).is_err());
        raw.headers.push(RequestField {
            enabled: true,
            name: "aUtHoRiZaTiOn".into(),
            value: "manual".into(),
            encoded: None,
        });
        assert!(
            setup(&mut raw, Some((&db, 1)), &vault, &mut None)
                .unwrap_err()
                .message
                .contains("Authorization")
        );
        let mut manual = request(
            "{{baseUrl}}/echo?secret={{apiToken}}",
            json!({"kind":"none"}),
        );
        manual.headers.push(RequestField {
            enabled: true,
            name: "Cookie".into(),
            value: "hardcoded".into(),
            encoded: None,
        });
        assert!(validate_storage(&db, &manual).is_err());
        manual.headers.last_mut().unwrap().value = "{{apiToken}}".into();
        validate_storage(&db, &manual).unwrap();
        setup(&mut manual, Some((&db, 1)), &vault, &mut host).unwrap();
        assert_eq!(host.as_deref(), Some("127.0.0.1"));
    }
}
