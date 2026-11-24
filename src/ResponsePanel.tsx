import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AssertionResults } from "./AssertionEditor";
import type { AssertionResult } from "./assertions";
import { formatJson } from "./formatJson";
import { isXmlMediaType, responseMediaType, type HttpResponse } from "./http";
import { parseResponseFields, type ResponseField } from "./responseFields";
import { BODY_PAGE_SIZE, searchResponse, textOffset, type SearchHighlight } from "./responseSearch";
import { formatXml } from "./xml";

const FIELDS_PER_PAGE = 100;
const FIELD_PREVIEW_LENGTH = 2048;

function hasPrimaryModifier(event: KeyboardEvent, isMac: boolean) {
  return (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
    && !event.altKey && !event.shiftKey;
}

function highlightText(text: string, highlights: SearchHighlight[] | undefined): ReactNode {
  if (!highlights?.length) return text;

  const content: ReactNode[] = [];
  let offset = 0;
  for (const { start, end, active } of highlights) {
    if (offset < start) content.push(text.slice(offset, start));
    content.push(<mark key={start} data-current={active || undefined}>{text.slice(start, end)}</mark>);
    offset = end;
  }
  content.push(text.slice(offset));
  return content;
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
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeMatch, setActiveMatch] = useState(0);
  const [followMatch, setFollowMatch] = useState(false);
  const findInput = useRef<HTMLInputElement>(null);
  const output = useRef<HTMLPreElement>(null);
  const isMac = navigator.platform.startsWith("Mac");
  const { body } = response;
  const isXml = body.kind === "text" && isXmlMediaType(responseMediaType(response.headers));
  const canFormat = body.kind === "json" || (isXml && !response.truncated);
  const { text: bodyText, warning } = useMemo(() => {
    if (!("text" in body)) return { text: "" };
    if (!formatted || !canFormat) return { text: body.text };
    return isXml ? formatXml(body.text) : { text: formatJson(body.text) };
  }, [body, canFormat, formatted, isXml]);
  const canSearch = bodyText.length > 0;
  const pageCount = Math.ceil(bodyText.length / BODY_PAGE_SIZE);
  const search = useMemo(() => searchOpen ? searchResponse(bodyText, query) : null, [searchOpen, bodyText, query]);
  const matchCount = search?.count ?? 0;
  const visiblePage = (followMatch ? search?.pageAt(activeMatch) : undefined) ?? page;
  const pageText = useMemo(() => bodyText.slice(
    textOffset(bodyText, visiblePage * BODY_PAGE_SIZE),
    textOffset(bodyText, (visiblePage + 1) * BODY_PAGE_SIZE),
  ), [bodyText, visiblePage]);
  const displayedText = useMemo(
    () => highlightText(pageText, search?.highlightsOnPage(visiblePage, activeMatch)),
    [pageText, search, visiblePage, activeMatch],
  );

  const openSearch = useCallback(() => {
    setView("body");
    setSearchOpen(true);
    setFollowMatch(true);
    findInput.current?.focus();
    findInput.current?.select();
  }, []);

  const closeSearch = useCallback(() => {
    setPage(visiblePage);
    setSearchOpen(false);
    output.current?.focus({ preventScroll: true });
  }, [visiblePage]);

  useEffect(() => {
    if (!canSearch) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
      if (event.key.toLowerCase() === "f" && hasPrimaryModifier(event, isMac)) {
        event.preventDefault();
        openSearch();
      } else if (searchOpen && event.key === "Escape") {
        event.preventDefault();
        closeSearch();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canSearch, isMac, searchOpen, openSearch, closeSearch]);

  useLayoutEffect(() => {
    if (!searchOpen) return;
    findInput.current?.focus();
    findInput.current?.select();
  }, [searchOpen]);

  useLayoutEffect(() => {
    output.current?.scrollTo(0, 0);
  }, [view, visiblePage, pageText]);

  useLayoutEffect(() => {
    if (followMatch) {
      output.current?.querySelector("mark[data-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [displayedText, followMatch, activeMatch]);

  function changeView(next: typeof view) {
    if (next !== "body" && searchOpen) {
      setPage(visiblePage);
      setSearchOpen(false);
    }
    setView(next);
    setCopyStatus("");
  }

  function changeFormat(next: boolean) {
    setFormatted(next);
    setPage(0);
    setActiveMatch(0);
    setFollowMatch(true);
    setCopyStatus("");
  }

  function changePage(next: number) {
    setPage(next);
    setFollowMatch(false);
  }

  function moveMatch(direction: number) {
    if (!matchCount) return;
    setActiveMatch((index) => (index + direction + matchCount) % matchCount);
    setFollowMatch(true);
  }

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
          <button type="button" aria-pressed={view === "body"} onClick={() => changeView("body")}>본문</button>
          <button type="button" aria-pressed={view === "headers"} onClick={() => changeView("headers")}>헤더</button>
          <button type="button" aria-pressed={view === "fields"} onClick={() => changeView("fields")}>필드</button>
          {tests.length > 0 && (
            <button type="button" aria-pressed={view === "tests"} onClick={() => changeView("tests")}>테스트 {tests.length}</button>
          )}
        </div>
        <div className="response-tools">
          <span role="status">{copyStatus}</span>
          {canSearch && (
            <button className="response-tool" type="button" aria-label="응답 본문 검색"
              aria-expanded={searchOpen} aria-keyshortcuts={isMac ? "Meta+F" : "Control+F"}
              title={isMac ? "응답 본문 검색 (⌘F)" : "응답 본문 검색 (Ctrl+F)"} onClick={openSearch}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="6.5" />
                <path d="m16 16 4 4" />
              </svg>
            </button>
          )}
          {view === "body" && canSearch && (
            <CopyButton label="응답 본문 복사" onClick={() => { void copyText(bodyText); }} />
          )}
          <button className="response-tool clear-response" type="button" aria-label="응답 지우기" title="응답 지우기" onClick={onClear}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" />
            </svg>
          </button>
        </div>
      </div>
      {searchOpen && (
        <div className="response-search" role="search" aria-label="응답 본문">
          <span role="status">{query && (matchCount ? `${activeMatch + 1} / ${matchCount}` : "결과 없음")}</span>
          <input ref={findInput} type="text" aria-label="검색어" placeholder="응답 본문 검색"
            autoComplete="off" spellCheck={false} value={query}
            onChange={(event) => {
              setPage(visiblePage);
              setQuery(event.target.value);
              setActiveMatch(0);
              setFollowMatch(true);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              moveMatch(event.shiftKey ? -1 : 1);
            }} />
          <button className="response-tool" type="button" disabled={!matchCount} onClick={() => moveMatch(-1)}
            aria-label="이전 검색 결과" title="이전 검색 결과 (Shift+Enter)">↑</button>
          <button className="response-tool" type="button" disabled={!matchCount} onClick={() => moveMatch(1)}
            aria-label="다음 검색 결과" title="다음 검색 결과 (Enter)">↓</button>
          <button className="response-tool" type="button" onClick={closeSearch}
            aria-label="검색 닫기" title="검색 닫기 (Esc)">×</button>
        </div>
      )}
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
              <button type="button" aria-pressed={formatted} onClick={() => changeFormat(true)}>서식</button>
              <button type="button" aria-pressed={!formatted} onClick={() => changeFormat(false)}>원문</button>
            </div>
          )}
          {pageCount > 1 && (
            <div className="body-pages" role="group" aria-label="응답 본문 페이지">
              <button type="button" disabled={visiblePage === 0} onClick={() => changePage(visiblePage - 1)}>이전</button>
              <span role="status">{visiblePage + 1} / {pageCount}</span>
              <button type="button" disabled={visiblePage + 1 === pageCount} onClick={() => changePage(visiblePage + 1)}>다음</button>
            </div>
          )}
          {"text" in body && (
            <pre
              ref={output}
              className="body-output response-body-text"
              role="region"
              aria-label="응답 본문"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.key.toLowerCase() !== "a"
                  || !hasPrimaryModifier(event.nativeEvent, isMac)) return;
                const selection = window.getSelection();
                if (selection) {
                  event.preventDefault();
                  selection.selectAllChildren(event.currentTarget);
                }
              }}
            >{displayedText}</pre>
          )}
        </div>
      )}
    </>
  );
}
