use reqwest::header::HeaderName;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Number, Value};

use crate::http_contract::{HttpResponse, ResponseBody};

/// status: 상태 코드, time: 응답 시간(ms 이하), contains: 본문 문자열 포함, header: 헤더 값, json: JSON 필드 값
#[derive(Clone, Copy, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AssertionKind {
    Status,
    Time,
    Contains,
    Header,
    Json,
}

/// 응답 검증 조건입니다.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
pub(crate) struct Assertion {
    pub kind: AssertionKind,
    /// header이면 헤더 이름, json이면 `user.name`·`items[0].id` 같은 경로입니다. 나머지 종류는 빈 문자열입니다.
    pub target: String,
    /// status: `200`, time: `500`, contains: 찾을 문자열, header: 헤더 값, json: JSON 리터럴(문자열은 `"\"ok\""`처럼 큰따옴표 포함)
    pub expected: String,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Verdict {
    Pass,
    Fail,
    Unavailable,
}

#[derive(Serialize)]
pub(crate) struct AssertionResult {
    pub condition: Assertion,
    pub verdict: Verdict,
    pub message: String,
}

pub(crate) fn evaluate(
    assertions: Vec<Assertion>,
    response: Option<&HttpResponse>,
) -> Vec<AssertionResult> {
    let json = match response {
        Some(HttpResponse {
            body: ResponseBody::Json { text },
            truncated: false,
            ..
        }) if assertions
            .iter()
            .any(|item| matches!(item.kind, AssertionKind::Json)) =>
        {
            serde_json::from_str::<Value>(text).ok()
        }
        _ => None,
    };

    assertions
        .into_iter()
        .map(|condition| {
            let (verdict, message) = match response {
                Some(response) => evaluate_one(&condition, response, json.as_ref()),
                None => unavailable("HTTP 응답을 받지 못했습니다."),
            };
            AssertionResult {
                condition,
                verdict,
                message,
            }
        })
        .collect()
}

fn evaluate_one(
    condition: &Assertion,
    response: &HttpResponse,
    json: Option<&Value>,
) -> (Verdict, String) {
    let expected = condition.expected.as_str();
    match condition.kind {
        AssertionKind::Status => {
            let Ok(code @ 100..=599) = expected.trim().parse::<u16>() else {
                return unavailable("100~599 사이의 HTTP 상태 코드를 입력하세요.");
            };
            compare(
                response.status == code,
                format!("실제 상태 코드는 {}입니다.", response.status),
            )
        }
        AssertionKind::Time => {
            let Ok(limit) = expected.trim().parse::<u64>() else {
                return unavailable("시간 상한을 0 이상의 정수(ms)로 입력하세요.");
            };
            compare(
                response.elapsed_ms <= limit,
                format!("실제 응답 시간은 {} ms입니다.", response.elapsed_ms),
            )
        }
        AssertionKind::Contains => {
            if expected.is_empty() {
                return unavailable("찾을 문자열을 입력하세요.");
            }
            let text = match &response.body {
                ResponseBody::Text { text }
                | ResponseBody::Json { text }
                | ResponseBody::InvalidJson { text } => text.as_str(),
                ResponseBody::Empty => "",
                ResponseBody::Binary => {
                    return unavailable("바이너리 응답의 문자열을 평가할 수 없습니다.");
                }
            };
            let found = text.contains(expected);
            if !found && response.truncated {
                return unavailable("본문이 잘려 전체 문자열을 확인할 수 없습니다.");
            }
            compare(found, "응답 본문에 문자열이 없습니다.")
        }
        AssertionKind::Header => {
            let Ok(name) = HeaderName::from_bytes(condition.target.trim().as_bytes()) else {
                return unavailable("유효한 응답 헤더 이름을 입력하세요.");
            };
            let mut values = response
                .headers
                .iter()
                .filter(|header| header.name.eq_ignore_ascii_case(name.as_str()))
                .peekable();
            if values.peek().is_none() {
                return compare(false, "응답에 지정한 헤더가 없습니다.");
            }
            compare(
                values.any(|header| header.value == expected),
                "헤더 값이 기대값과 다릅니다.",
            )
        }
        AssertionKind::Json => {
            let Some(json) = json else {
                return unavailable("완전한 JSON 응답이 필요합니다.");
            };
            let Ok(path) = parse_path(condition.target.trim()) else {
                return unavailable("JSON 경로를 user.name 또는 items[0].id 형태로 입력하세요.");
            };
            let Ok(expected) = serde_json::from_str::<Value>(expected) else {
                return unavailable("기대값을 JSON으로 입력하세요. 문자열은 큰따옴표로 감싸세요.");
            };
            let actual = path.iter().try_fold(json, |value, segment| match segment {
                Segment::Key(key) => value.get(*key),
                Segment::Index(index) => value.get(*index),
            });
            match actual {
                Some(actual) => compare(
                    json_equal(actual, &expected),
                    "JSON 값 또는 자료형이 기대값과 다릅니다.",
                ),
                None => compare(false, "응답의 JSON 경로에 값이 없습니다."),
            }
        }
    }
}

fn compare(passed: bool, reason: impl Into<String>) -> (Verdict, String) {
    if passed {
        (Verdict::Pass, "조건을 충족했습니다.".into())
    } else {
        (Verdict::Fail, reason.into())
    }
}

fn unavailable(reason: &str) -> (Verdict, String) {
    (Verdict::Unavailable, reason.into())
}

enum Segment<'a> {
    Key(&'a str),
    Index(usize),
}

fn parse_path(mut rest: &str) -> Result<Vec<Segment<'_>>, ()> {
    if rest.is_empty() {
        return Err(());
    }
    let mut path = Vec::new();
    loop {
        if let Some(index) = rest.strip_prefix('[') {
            let (index, next) = index.split_once(']').ok_or(())?;
            if !index.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err(());
            }
            path.push(Segment::Index(index.parse().map_err(|_| ())?));
            rest = next;
        } else {
            let end = rest.find(['.', '[', ']']).unwrap_or(rest.len());
            let (key, next) = rest.split_at(end);
            if key.is_empty() {
                return Err(());
            }
            path.push(Segment::Key(key));
            rest = next;
        }
        if rest.is_empty() {
            return Ok(path);
        }
        if rest.starts_with('[') {
            continue;
        }
        rest = rest.strip_prefix('.').ok_or(())?;
        if rest.is_empty() || rest.starts_with('[') {
            return Err(());
        }
    }
}

fn json_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(left), Value::Number(right)) => {
            left == right
                || matches!(
                    (normalize_number(left), normalize_number(right)),
                    (Some(left), Some(right)) if left == right
                )
        }
        (Value::Array(left), Value::Array(right)) => {
            left.len() == right.len()
                && left
                    .iter()
                    .zip(right)
                    .all(|(left, right)| json_equal(left, right))
        }
        (Value::Object(left), Value::Object(right)) => {
            left.len() == right.len()
                && left.iter().all(|(key, value)| {
                    right.get(key).is_some_and(|other| json_equal(value, other))
                })
        }
        _ => left == right,
    }
}

fn normalize_number(number: &Number) -> Option<(bool, String, i128)> {
    // Compare decimal spellings exactly without rounding large JSON integers to floats.
    let number = number.to_string();
    let (negative, number) = number
        .strip_prefix('-')
        .map_or((false, number.as_str()), |n| (true, n));
    let (mantissa, exponent) = match number.split_once(['e', 'E']) {
        Some((mantissa, exp)) => (mantissa, exp.parse::<i128>().ok()?),
        None => (number, 0),
    };
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let digits = whole.to_owned() + fraction;
    let significant = digits.trim_start_matches('0');
    if significant.is_empty() {
        return Some((false, String::new(), 0));
    }
    let digits = significant.trim_end_matches('0');
    let exponent = exponent
        .checked_sub(fraction.len() as i128)?
        .checked_add((significant.len() - digits.len()) as i128)?;
    Some((negative, digits.into(), exponent))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http_contract::ResponseHeader;

    fn condition(kind: AssertionKind, target: &str, expected: &str) -> Assertion {
        Assertion {
            kind,
            target: target.into(),
            expected: expected.into(),
        }
    }

    fn response(truncated: bool, body: ResponseBody) -> HttpResponse {
        HttpResponse {
            status: 200,
            elapsed_ms: 30,
            size_bytes: 0,
            truncated,
            headers: vec![
                ResponseHeader {
                    name: "x-test".into(),
                    value: "one".into(),
                },
                ResponseHeader {
                    name: "x-test".into(),
                    value: "two".into(),
                },
            ],
            body,
        }
    }

    fn verdicts(tests: Vec<Assertion>, response: Option<&HttpResponse>) -> Vec<Verdict> {
        evaluate(tests, response)
            .into_iter()
            .map(|result| result.verdict)
            .collect()
    }

    #[test]
    fn checks_each_condition_against_the_response_snapshot() {
        use AssertionKind::*;
        let response = response(
            false,
            ResponseBody::Json {
                text: r#"{"items":[{"id":1}],"large":9007199254740993}"#.into(),
            },
        );
        let tests = vec![
            condition(Status, "", "200"),
            condition(Time, "", "30"),
            condition(Time, "", "29"),
            condition(Contains, "", "items"),
            condition(Header, "X-Test", "two"),
            condition(Header, "X-Other", "two"),
            condition(Json, "items[0].id", "1.0"),
            condition(Json, "items[0].id", r#""1""#),
            condition(Json, "items[1].id", "1"),
            condition(Json, "large", "9007199254740992"),
            condition(Json, "large", "9007199254740993"),
        ];
        use Verdict::{Fail, Pass};
        assert_eq!(
            verdicts(tests, Some(&response)),
            [
                Pass, Pass, Fail, Pass, Pass, Fail, Pass, Fail, Fail, Fail, Pass
            ]
        );
    }

    #[test]
    fn keeps_invalid_missing_and_partial_responses_distinct() {
        use AssertionKind::*;
        let partial = response(
            true,
            ResponseBody::Text {
                text: "start".into(),
            },
        );
        let conditions = vec![
            condition(Json, "items[0].id", "1"),
            condition(Contains, "", "end"),
            condition(Contains, "", "start"),
            condition(Status, "", "not-a-status"),
        ];
        use Verdict::{Pass, Unavailable};
        assert_eq!(
            verdicts(conditions.clone(), Some(&partial)),
            [Unavailable, Unavailable, Pass, Unavailable]
        );
        assert_eq!(
            verdicts(conditions, None),
            [Unavailable, Unavailable, Unavailable, Unavailable]
        );
        let json = response(false, ResponseBody::Json { text: "[1]".into() });
        assert_eq!(
            verdicts(
                vec![
                    condition(Json, "[0]", "1"),
                    condition(Json, "[0].", "1"),
                    condition(Json, "[0]", "bad")
                ],
                Some(&json)
            ),
            [Pass, Unavailable, Unavailable],
        );
    }
}
