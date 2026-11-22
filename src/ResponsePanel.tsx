import { useMemo, useState } from "react";
import { AssertionResults } from "./AssertionEditor";
import type { AssertionResult } from "./assertions";
import { formatJson } from "./formatJson";
import type { HttpResponse } from "./http";

const PAGE_SIZE = 64 * 1024;

function pageOffset(text: string, page: number) {
  const offset = page * PAGE_SIZE;
  const code = text.charCodeAt(offset);
  return code >= 0xdc00 && code <= 0xdfff ? offset - 1 : offset;
}

export function ResponsePanel({ response, tests }: { response: HttpResponse; tests: AssertionResult[] }) {
  const [view, setView] = useState<"body" | "headers" | "tests">("body");
  const [formatted, setFormatted] = useState(response.sizeBytes <= 512 * 1024);
  const [page, setPage] = useState(0);
  const [copyStatus, setCopyStatus] = useState("");
  const { body } = response;
  const bodyText = useMemo(() => {
    if (!("text" in body)) return "";
    return formatted && body.kind === "json" ? formatJson(body.text) : body.text;
  }, [body, formatted]);
  const pageCount = Math.ceil(bodyText.length / PAGE_SIZE);

  async function copyBody() {
    try {
      await navigator.clipboard.writeText(bodyText);
      setCopyStatus("복사됨");
    } catch {
      setCopyStatus("복사에 실패했습니다.");
    }
  }

  return (
    <>
      <div className="response-toolbar">
        <div className="pane-tabs" aria-label="응답 보기" role="group">
          <button type="button" aria-pressed={view === "body"} onClick={() => setView("body")}>본문</button>
          <button type="button" aria-pressed={view === "headers"} onClick={() => { setView("headers"); setCopyStatus(""); }}>헤더</button>
          {tests.length > 0 && (
            <button type="button" aria-pressed={view === "tests"} onClick={() => { setView("tests"); setCopyStatus(""); }}>테스트 {tests.length}</button>
          )}
        </div>
        {view === "body" && bodyText.length > 0 && (
          <div className="response-tools">
            <span role="status">{copyStatus}</span>
            <button
              className="copy-response"
              type="button"
              aria-label="응답 본문 복사"
              title="응답 본문 복사"
              onClick={() => { void copyBody(); }}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <path d="M9 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3" />
                <rect x="9" y="2" width="6" height="5" rx="1.5" />
              </svg>
            </button>
          </div>
        )}
      </div>
      {view === "tests" ? (
        <div className="pane-body"><AssertionResults results={tests} /></div>
      ) : view === "headers" ? (
        <div className="pane-body">
          {response.headers.length ? (
            <dl className="response-headers">
              {response.headers.map(({ name, value }, index) => (
                <div key={index}><dt>{name}</dt><dd>{value}</dd></div>
              ))}
            </dl>
          ) : <p className="muted">응답 헤더가 비어 있습니다.</p>}
        </div>
      ) : (
        <div className="pane-body response-body">
          {response.truncated && <p className="body-note">본문의 처음 10 MiB를 표시합니다.</p>}
          {body.kind === "invalidJson" && <p className="body-note">올바른 JSON이 아닙니다. 원문을 표시합니다.</p>}
          {body.kind === "empty" && <p className="muted">응답 본문이 비어 있습니다.</p>}
          {body.kind === "binary" && <p className="muted">바이너리 응답입니다.</p>}
          {body.kind === "json" && (
            <div className="view-options" role="group" aria-label="JSON 보기 방식">
              <button type="button" aria-pressed={formatted} onClick={() => { setFormatted(true); setPage(0); setCopyStatus(""); }}>서식</button>
              <button type="button" aria-pressed={!formatted} onClick={() => { setFormatted(false); setPage(0); setCopyStatus(""); }}>원문</button>
            </div>
          )}
          {pageCount > 1 && (
            <div className="body-pages" role="group" aria-label="응답 본문 페이지">
              <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>이전</button>
              <span role="status">{page + 1} / {pageCount}</span>
              <button type="button" disabled={page + 1 === pageCount} onClick={() => setPage(page + 1)}>다음</button>
            </div>
          )}
          {"text" in body && (
            <textarea
              className="body-output"
              aria-label="응답 본문"
              readOnly
              spellCheck={false}
              wrap="off"
              value={bodyText.slice(pageOffset(bodyText, page), pageOffset(bodyText, page + 1))}
            />
          )}
        </div>
      )}
    </>
  );
}
