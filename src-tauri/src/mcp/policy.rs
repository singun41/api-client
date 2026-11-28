use reqwest::Url;
use rusqlite::Connection;
use url::Host;

use crate::{
    http_contract::{ErrorKind, RequestDraft, RequestError},
    workspace::{StoreResult, storage_error},
};

/// 허용 목록에 지정할 수 있는 HTTP 메서드입니다. 저장과 표시 순서도 이 순서를 따릅니다.
pub(crate) const METHODS: [&str; 7] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/// `api.example.com`, `localhost:3000`, `*.example.com`, `[::1]:8080` 형식의 호스트 규칙입니다.
///
/// 포트를 생략하면 URL에 포트를 쓰지 않은 요청(스킴 기본 포트)만 허용합니다.
/// `*.`로 시작하면 하위 도메인만 허용하고, 도메인 자체는 포함하지 않습니다.
#[derive(Debug, PartialEq)]
pub(crate) struct HostPattern {
    subdomains: bool,
    host: Host<String>,
    port: Option<u16>,
}

fn invalid_pattern() -> String {
    "호스트를 api.example.com, localhost:3000, *.example.com 형식으로 입력하세요.".into()
}

fn split_port(input: &str) -> StoreResult<(&str, Option<u16>)> {
    let (host, port) = if input.starts_with('[') {
        let end = input.find(']').ok_or_else(invalid_pattern)? + 1;
        match &input[end..] {
            "" => (&input[..end], None),
            rest => (
                &input[..end],
                Some(rest.strip_prefix(':').ok_or_else(invalid_pattern)?),
            ),
        }
    } else {
        match input.rsplit_once(':') {
            Some((host, port)) if !host.contains(':') => (host, Some(port)),
            Some(_) => return Err("IPv6 주소는 [::1]처럼 대괄호로 감싸 주세요.".into()),
            None => (input, None),
        }
    };
    let port = port
        .map(|port| {
            Some(port)
                .filter(|port| !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()))
                .and_then(|port| port.parse::<u16>().ok())
                .filter(|port| *port != 0)
                .ok_or_else(|| "포트는 1~65535 사이의 숫자로 입력하세요.".to_owned())
        })
        .transpose()?;
    Ok((host, port))
}

impl HostPattern {
    pub(crate) fn parse(input: &str) -> StoreResult<Self> {
        let input = input.trim();
        let (subdomains, rest) = match input.strip_prefix("*.") {
            Some(rest) => (true, rest),
            None => (false, input),
        };
        if rest.is_empty()
            || rest.contains(['/', '?', '#', '@', '*', '\\'])
            || rest.chars().any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(invalid_pattern());
        }
        let (host, port) = split_port(rest)?;
        let host = Host::parse(host).map_err(|_| invalid_pattern())?;
        if subdomains && !matches!(host, Host::Domain(_)) {
            return Err("와일드카드(*.)는 도메인에만 사용할 수 있습니다.".into());
        }
        Ok(Self {
            subdomains,
            host,
            port,
        })
    }

    fn matches(&self, url: &Url) -> bool {
        let Some(target) = url.host() else {
            return false;
        };
        let host_matches = match (&self.host, target) {
            (Host::Domain(pattern), Host::Domain(target)) if self.subdomains => target
                .strip_suffix(pattern.as_str())
                .is_some_and(|prefix| prefix.len() > 1 && prefix.ends_with('.')),
            (Host::Domain(pattern), Host::Domain(target)) => pattern == target,
            (Host::Ipv4(pattern), Host::Ipv4(target)) => *pattern == target,
            (Host::Ipv6(pattern), Host::Ipv6(target)) => *pattern == target,
            _ => false,
        };
        let port_matches = match self.port {
            Some(port) => url.port_or_known_default() == Some(port),
            None => url.port().is_none(),
        };
        host_matches && port_matches
    }
}

impl std::fmt::Display for HostPattern {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.subdomains {
            f.write_str("*.")?;
        }
        write!(f, "{}", self.host)?;
        if let Some(port) = self.port {
            write!(f, ":{port}")?;
        }
        Ok(())
    }
}

/// 입력한 메서드 목록을 검증하고 [`METHODS`] 순서로 정리합니다.
pub(crate) fn normalize_methods(methods: &[String]) -> StoreResult<Vec<&'static str>> {
    if let Some(unknown) = methods
        .iter()
        .find(|method| !METHODS.contains(&method.to_ascii_uppercase().as_str()))
    {
        return Err(format!("지원하지 않는 메서드입니다: {unknown}"));
    }
    let methods: Vec<_> = METHODS
        .into_iter()
        .filter(|known| {
            methods
                .iter()
                .any(|method| method.eq_ignore_ascii_case(known))
        })
        .collect();
    if methods.is_empty() {
        return Err("허용할 메서드를 하나 이상 선택하세요.".into());
    }
    Ok(methods)
}

/// MCP로 들어온 요청에 적용하는 허용 호스트 목록입니다.
pub(crate) struct Allowlist(Vec<(HostPattern, Vec<String>)>);

impl Allowlist {
    pub(crate) fn load(db: &Connection) -> StoreResult<Self> {
        let mut stmt = db
            .prepare("SELECT pattern, methods FROM mcp_allowed_hosts ORDER BY id")
            .map_err(storage_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(storage_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage_error)?;
        // 저장 시 검증한 규칙이므로, 읽을 수 없는 행은 허용하지 않고 건너뜁니다.
        Ok(Self(
            rows.into_iter()
                .filter_map(|(pattern, methods)| {
                    let pattern = HostPattern::parse(&pattern).ok()?;
                    Some((pattern, methods.split(',').map(str::to_owned).collect()))
                })
                .collect(),
        ))
    }

    /// 변수 치환을 마친 요청의 URL과 메서드를 검사합니다.
    /// `label`은 비밀 변수가 호스트에 들어간 경우 이를 가린 표시용 호스트입니다.
    pub(crate) fn check(
        &self,
        request: &RequestDraft,
        label: Option<&str>,
    ) -> Result<(), RequestError> {
        let url = Url::parse(request.url.trim())
            .ok()
            .filter(|url| matches!(url.scheme(), "http" | "https"))
            .ok_or_else(|| {
                RequestError::input("url", "유효한 HTTP 또는 HTTPS URL을 입력하세요.")
            })?;
        let method = request.method.as_method();
        // 공개된 호스트이면 규칙을 정확히 추가할 수 있게 포트까지 보여 줍니다.
        let label = match label {
            Some(host) if Some(host) == url.host_str() => match url.port() {
                Some(port) => format!("{host}:{port}"),
                None => host.to_owned(),
            },
            Some(hidden) => hidden.to_owned(),
            None => "요청한 호스트".to_owned(),
        };
        let mut matched = self.0.iter().filter(|(pattern, _)| pattern.matches(&url));
        let Some(first) = matched.next() else {
            return Err(RequestError::new(
                ErrorKind::Policy,
                format!(
                    "‘{label}’는 MCP 허용 호스트 목록에 없습니다. 사용자가 앱의 AI 연결(MCP) 설정에서 호스트를 추가해야 합니다."
                ),
            ));
        };
        let mut allowed: Vec<&str> = Vec::new();
        for (_, methods) in std::iter::once(first).chain(matched) {
            if methods.iter().any(|item| item == method.as_str()) {
                return Ok(());
            }
            allowed.extend(methods.iter().map(String::as_str));
        }
        allowed.sort_by_key(|item| METHODS.iter().position(|known| known == item));
        allowed.dedup();
        Err(RequestError::new(
            ErrorKind::Policy,
            format!(
                "‘{label}’에는 {method} 요청이 허용되지 않습니다. 허용된 메서드: {}",
                allowed.join(", ")
            ),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http_contract::{AuthConfig, HttpMethod, RequestBody};

    fn request(method: HttpMethod, url: &str) -> RequestDraft {
        RequestDraft {
            method,
            url: url.into(),
            query: vec![],
            headers: vec![],
            body: RequestBody::None,
            auth: AuthConfig::None,
        }
    }

    fn list(entries: &[(&str, &[&str])]) -> Allowlist {
        Allowlist(
            entries
                .iter()
                .map(|(pattern, methods)| {
                    (
                        HostPattern::parse(pattern).unwrap(),
                        methods.iter().map(|m| (*m).to_owned()).collect(),
                    )
                })
                .collect(),
        )
    }

    #[test]
    fn parses_and_normalizes_patterns() {
        for (input, expected) in [
            ("API.Example.com", "api.example.com"),
            (" localhost:3000 ", "localhost:3000"),
            ("*.Example.com", "*.example.com"),
            ("[::1]:8080", "[::1]:8080"),
            ("127.1", "127.0.0.1"),
            ("example.com:80", "example.com:80"),
        ] {
            assert_eq!(HostPattern::parse(input).unwrap().to_string(), expected);
        }
        for input in [
            "",
            "http://example.com",
            "example.com/path",
            "user@example.com",
            "example.com:0",
            "example.com:65536",
            "example.com:abc",
            "example.com:",
            "example.com:+80",
            "*.127.0.0.1",
            "::1",
            "a*.example.com",
            "*",
        ] {
            assert!(HostPattern::parse(input).is_err(), "{input}");
        }
    }

    #[test]
    fn matches_host_port_and_method() {
        let allowlist = list(&[
            ("localhost:3000", &["GET", "POST"]),
            ("api.example.com", &["GET"]),
            ("*.dev.example.com", &["DELETE"]),
        ]);
        let ok = |method, url| allowlist.check(&request(method, url), None).is_ok();

        assert!(ok(HttpMethod::Get, "http://localhost:3000/users"));
        assert!(ok(HttpMethod::Post, "http://LOCALHOST:3000"));
        assert!(!ok(HttpMethod::Delete, "http://localhost:3000/users"));
        assert!(!ok(HttpMethod::Get, "http://localhost/users"));
        assert!(!ok(HttpMethod::Get, "http://localhost:3001/users"));
        assert!(!ok(HttpMethod::Get, "http://127.0.0.1:3000/users"));

        assert!(ok(HttpMethod::Get, "https://api.example.com/v1"));
        assert!(ok(HttpMethod::Get, "https://api.example.com:443/v1"));
        assert!(ok(HttpMethod::Get, "http://api.example.com/v1"));
        assert!(!ok(HttpMethod::Get, "https://api.example.com:8443/v1"));
        assert!(!ok(HttpMethod::Get, "https://api.example.com.evil.test/v1"));
        assert!(!ok(HttpMethod::Get, "https://xapi.example.com/v1"));
        assert!(!ok(
            HttpMethod::Get,
            "https://user@evil.test/?api.example.com"
        ));

        assert!(ok(HttpMethod::Delete, "https://a.dev.example.com/x"));
        assert!(ok(HttpMethod::Delete, "https://a.b.dev.example.com/x"));
        assert!(!ok(HttpMethod::Delete, "https://dev.example.com/x"));
        assert!(!ok(HttpMethod::Delete, "https://adev.example.com/x"));

        assert!(!ok(HttpMethod::Get, "ftp://api.example.com/"));
        assert!(!ok(HttpMethod::Get, "not a url"));
    }

    #[test]
    fn explicit_port_and_ip_patterns() {
        let allowlist = list(&[("127.0.0.1:8080", &["GET"]), ("example.com:443", &["GET"])]);
        let ok = |url| {
            allowlist
                .check(&request(HttpMethod::Get, url), None)
                .is_ok()
        };
        assert!(ok("http://127.0.0.1:8080/"));
        assert!(ok("http://2130706433:8080/"));
        assert!(!ok("http://127.0.0.2:8080/"));
        assert!(ok("https://example.com/"));
        assert!(!ok("http://example.com/"));
    }

    #[test]
    fn denial_explains_without_revealing_hidden_hosts() {
        let allowlist = list(&[("api.example.com", &["GET", "HEAD"])]);
        let error = allowlist
            .check(
                &request(HttpMethod::Post, "https://api.example.com"),
                Some("api.example.com"),
            )
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::Policy);
        assert!(error.message.contains("GET, HEAD"));

        let error = allowlist
            .check(
                &request(HttpMethod::Get, "http://127.0.0.1:18788/x"),
                Some("127.0.0.1"),
            )
            .unwrap_err();
        assert!(error.message.starts_with("‘127.0.0.1:18788’"));

        let error = allowlist
            .check(
                &request(HttpMethod::Get, "https://secret.internal"),
                Some("비공개"),
            )
            .unwrap_err();
        assert!(!error.message.contains("secret.internal"));
        assert!(
            Allowlist(vec![])
                .check(&request(HttpMethod::Get, "https://api.example.com"), None)
                .is_err()
        );
    }

    #[test]
    fn normalizes_method_lists() {
        assert_eq!(
            normalize_methods(&["post".into(), "GET".into(), "get".into()]).unwrap(),
            ["GET", "POST"]
        );
        assert!(normalize_methods(&[]).is_err());
        assert!(normalize_methods(&["TRACE".into()]).is_err());
    }
}
