import { useMemo, useState } from "react";
import { AssertionResults } from "./AssertionEditor";
import type { AssertionResult } from "./assertions";
import { formatJson } from "./formatJson";
import { isXmlMediaType, responseMediaType, type HttpResponse } from "./http";
import { parseResponseFields, type ResponseField } from "./responseFields";
import { formatXml } from "./xml";

const PAGE_SIZE = 64 * 1024;
const FIELDS_PER_PAGE = 100;
const FIELD_PREVIEW_LENGTH = 2048;

function textOffset(text: string, offset: number) {
  const code = text.charCodeAt(offset);
  return code >= 0xdc00 && code <= 0xdfff ? offset - 1 : offset;
}

function CopyButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button className="response-tool" type="button" aria-label={label} title={label} onClick={onClick}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <path d="M9 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3" />
        <rect x="9" y="2" width="6" height="5" rx="1.5" />
      </svg>
    </button>
  );
}

function ResponseFields({ response, onCopy }: { response: HttpResponse; onCopy: (value: string) => void }) {
  const [page, setPage] = useState(0);
  const source = useMemo(() => parseResponseFields(response), [response]);
  const rows = useMemo(() => {
    const fields: ResponseField[] = [];
    const start = page * FIELDS_PER_PAGE;
    if ("fields" in source) {
      let index = 0;
      for (const field of source.fields()) {
        if (index >= start) fields.push(field);
        if (fields.length > FIELDS_PER_PAGE) break;
        index += 1;
      }
    }
    return fields;
  }, [page, source]);

  if ("message" in source) return <div className="pane-body"><p className="muted">{source.message}</p></div>;

  return (
    <div className="pane-body response-fields">
      {(page > 0 || rows.length > FIELDS_PER_PAGE) && (
        <div className="body-pages" role="group" aria-label="응답 필드 페이지">
          <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>이전</button>
          <span role="status">{page + 1} 페이지</span>
          <button type="button" disabled={rows.length <= FIELDS_PER_PAGE} onClick={() => setPage(page + 1)}>다음</button>
        </div>
      )}
      <table className="response-fields-table">
        <thead><tr><th scope="col">키 경로</th><th scope="col">값</th></tr></thead>
        <tbody>
          {rows.slice(0, FIELDS_PER_PAGE).map(({ path, value }, index) => (
            <tr key={index}>
              <th scope="row"><code>{path}</code></th>
              <td>
                <div className="response-field-value">
                  <code>{value.length > FIELD_PREVIEW_LENGTH
                    ? value.slice(0, textOffset(value, FIELD_PREVIEW_LENGTH)) + "…"
                    : value || '""'}</code>
                  <CopyButton label={path + " 값 복사"} onClick={() => onCopy(value)} />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ResponsePanel({ response, tests, onClear }: { response: HttpResponse; tests: AssertionResult[]; onClear: () => void }) {
  const [view, setView] = useState<"body" | "headers" | "fields" | "tests">("body");
  const [formatted, setFormatted] = useState(response.sizeBytes <= 512 * 1024);
  const [page, setPage] = useState(0);
  const [copyStatus, setCopyStatus] = useState("");
  const { body } = response;
  const isXml = body.kind === "text" && isXmlMediaType(responseMediaType(response.headers));
  const canFormat = body.kind === "json" || (isXml && !response.truncated);
  const { text: bodyText, warning } = useMemo(() => {
    if (!("text" in body)) return { text: "" };
    if (!formatted || !canFormat) return { text: body.text };
    return isXml ? formatXml(body.text) : { text: formatJson(body.text) };
  }, [body, canFormat, formatted, isXml]);
  const pageCount = Math.ceil(bodyText.length / PAGE_SIZE);

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus("복사됨");
    } catch {
      setCopyStatus("복사에 실패했습니다.");
    }
  }

  return (
    <>
      <div className="response-toolbar">
        <div className="pane-tabs" aria-label="응답 보기" role="group">
          <button type="button" aria-pressed={view === "body"} onClick={() => { setView("body"); setCopyStatus(""); }}>본문</button>
          <button type="button" aria-pressed={view === "headers"} onClick={() => { setView("headers"); setCopyStatus(""); }}>헤더</button>
          <button type="button" aria-pressed={view === "fields"} onClick={() => { setView("fields"); setCopyStatus(""); }}>필드</button>
          {tests.length > 0 && (
            <button type="button" aria-pressed={view === "tests"} onClick={() => { setView("tests"); setCopyStatus(""); }}>테스트 {tests.length}</button>
          )}
        </div>
        <div className="response-tools">
          <span role="status">{copyStatus}</span>
          {view === "body" && bodyText.length > 0 && (
            <CopyButton label="응답 본문 복사" onClick={() => { void copyText(bodyText); }} />
          )}
          <button className="response-tool clear-response" type="button" aria-label="응답 지우기" title="응답 지우기" onClick={onClear}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" />
            </svg>
          </button>
        </div>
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
      ) : view === "fields" ? (
        <ResponseFields response={response} onCopy={(value) => { void copyText(value); }} />
      ) : (
        <div className="pane-body response-body">
          {response.truncated && <p className="body-note">본문의 처음 10 MiB를 표시합니다.</p>}
          {warning && <p className="body-note">{warning}</p>}
          {body.kind === "invalidJson" && <p className="body-note">올바른 JSON이 아닙니다. 원문을 표시합니다.</p>}
          {body.kind === "empty" && <p className="muted">응답 본문이 비어 있습니다.</p>}
          {body.kind === "binary" && <p className="muted">바이너리 응답입니다.</p>}
          {canFormat && (
            <div className="view-options" role="group" aria-label={isXml ? "XML 보기 방식" : "JSON 보기 방식"}>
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
              value={bodyText.slice(textOffset(bodyText, page * PAGE_SIZE), textOffset(bodyText, (page + 1) * PAGE_SIZE))}
            />
          )}
        </div>
      )}
    </>
  );
}
