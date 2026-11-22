import { assertionKinds, type Assertion, type AssertionResult } from "./assertions";
import { Dropdown } from "./Dropdown";

const placeholders = {
  status: "200",
  time: "1000 (ms)",
  contains: "찾을 문자열",
  header: "기대하는 헤더 값",
  json: '예: 1 또는 "문자열"',
};

export function AssertionEditor({ tests, onChange }: {
  tests: Assertion[];
  onChange: (tests: Assertion[]) => void;
}) {
  function update(index: number, change: Partial<Assertion>) {
    onChange(tests.map((test, current) => index === current ? { ...test, ...change } : test));
  }

  return (
    <div role="group" aria-label="응답 검증 조건">
      <div className="field-toolbar">
        <span>응답 검증 조건</span>
        <button
          className="button secondary-button"
          type="button"
          aria-label="테스트 조건 추가"
          onClick={() => onChange([...tests, { kind: "status", target: "", expected: "200" }])}
        >
          + 추가
        </button>
      </div>
      {tests.length === 0 && <p className="muted">추가된 테스트가 없습니다.</p>}
      <div className="assertion-list">
        {tests.map((test, index) => {
          const prefix = "조건 " + (index + 1);
          const hasTarget = test.kind === "header" || test.kind === "json";
          return (
            <div className="assertion-row" role="group" aria-label={prefix} key={index}>
              <div className="assertion-type">
                <Dropdown
                  label={prefix + " 유형"}
                  value={test.kind}
                  options={assertionKinds.map(({ id, label }) => ({ value: id, label }))}
                  onChange={(kind) => update(index, { kind, expected: "", target: "" })}
                />
                <button
                  className="remove-button"
                  type="button"
                  aria-label={prefix + " 삭제"}
                  onClick={() => onChange(tests.filter((_, current) => index !== current))}
                >×</button>
              </div>
              {hasTarget && (
                <input
                  aria-label={prefix + (test.kind === "json" ? " JSON 경로" : " 헤더 이름")}
                  placeholder={test.kind === "json" ? "items[0].id" : "Content-Type"}
                  value={test.target}
                  onChange={(event) => update(index, { target: event.target.value })}
                  spellCheck={false}
                />
              )}
              <input
                aria-label={prefix + " 기대값"}
                placeholder={placeholders[test.kind]}
                inputMode={test.kind === "status" || test.kind === "time" ? "numeric" : "text"}
                value={test.expected}
                onChange={(event) => update(index, { expected: event.target.value })}
                spellCheck={false}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

const verdictLabels = { pass: "통과", fail: "실패", unavailable: "평가 불가" };

export function AssertionResults({ results }: { results: AssertionResult[] }) {
  return (
    <ol className="assertion-results" aria-label="테스트 결과">
      {results.map(({ condition, verdict, message }, index) => {
        const label = assertionKinds.find(({ id }) => id === condition.kind)?.label;
        const title = [label, condition.target, condition.expected].filter(Boolean).join(" · ");
        return (
          <li key={index}>
            <div className="assertion-summary">
              <span className="verdict" data-verdict={verdict}>{verdictLabels[verdict]}</span>
              <strong>{title}</strong>
            </div>
            <p>{message}</p>
          </li>
        );
      })}
    </ol>
  );
}
