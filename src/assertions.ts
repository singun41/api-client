export const assertionKinds = [
  { id: "status", label: "상태 코드 일치" },
  { id: "time", label: "응답 시간 상한" },
  { id: "contains", label: "본문에 문자열 포함" },
  { id: "header", label: "응답 헤더 값 일치" },
  { id: "json", label: "JSON 필드 값 일치" },
] as const;

export interface Assertion {
  kind: (typeof assertionKinds)[number]["id"];
  target: string;
  expected: string;
}

export interface AssertionResult {
  condition: Assertion;
  verdict: "pass" | "fail" | "unavailable";
  message: string;
}

export function unavailableAssertions(tests: Assertion[]): AssertionResult[] {
  return tests.map((condition) => ({
    condition,
    verdict: "unavailable",
    message: "HTTP 응답을 받지 못했습니다.",
  }));
}
