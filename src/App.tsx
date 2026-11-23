import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import { AssertionEditor, AssertionResults } from "./AssertionEditor";
import { unavailableAssertions, type Assertion, type AssertionResult } from "./assertions";
import { AuthEditor } from "./AuthEditor";
import { ExchangeDialog } from "./ExchangeDialog";
import { Dropdown } from "./Dropdown";
import { EnvironmentDialog } from "./EnvironmentDialog";
import { HistoryDialog } from "./HistoryDialog";
import { usePreferences } from "./preferences";
import { RequestFields, toEditableField, type EditableField } from "./RequestFields";
import { ResponsePanel } from "./ResponsePanel";
import { splitUrlQuery } from "./urlQuery";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { ZoomControls } from "./ZoomControls";
import { storageLabel, useWorkspace, type Definition, type WorkspaceItem } from "./workspace";
import {
  cancelRequest,
  createExecution,
  methods,
  sendRequest,
  type AuthConfig,
  type HttpMethod,
  type HttpResponse,
  type RequestBody,
  type RequestError,
} from "./http";
import "./App.css";

const editors = [
  { id: "query", label: "쿼리" },
  { id: "headers", label: "헤더" },
  { id: "body", label: "본문" },
  { id: "auth", label: "인증" },
  { id: "tests", label: "테스트" },
] as const;
type Editor = (typeof editors)[number]["id"];

const bodyTypes = [
  { id: "none", label: "없음" },
  { id: "json", label: "JSON" },
  { id: "text", label: "일반 텍스트" },
  { id: "form", label: "폼 URL 인코딩" },
] as const;
type BodyKind = RequestBody["kind"];

const responseSizeFormat = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const minRequestShare = 30;
const maxRequestShare = 70;

function clampRequestShare(share: number) {
  return Math.min(maxRequestShare, Math.max(minRequestShare, share));
}

type Result =
  | { state: "idle" | "pending" }
  | { state: "cancelled"; tests: AssertionResult[] }
  | { state: "error"; error: RequestError; tests: AssertionResult[] }
  | { state: "success"; executionId: string; response: HttpResponse; tests: AssertionResult[] };

const blankDefinition: Definition = {
  request: { method: "GET", url: "", query: [], headers: [], body: { kind: "none" }, auth: { kind: "none" } },
  tests: [],
};

function signature(name: string, definition: Definition) {
  // Compare the editor's fields in their schema order, independent of IPC object key order.
  const { method, url, query, headers, body, auth } = definition.request;
  const fields = (rows: typeof query) => rows.map(({ enabled, name, value, encoded }) => [enabled, name, value, encoded]);
  const bodyValue = body.kind === "form" ? fields(body.fields) : "text" in body ? body.text : null;
  const authValues = auth.kind === "basic" ? [auth.username, auth.password]
    : auth.kind === "bearer" ? [auth.token]
    : auth.kind === "apiKey" ? [auth.location, auth.name, auth.value] : [];
  return JSON.stringify([
    name, method, url, fields(query), fields(headers), body.kind, bodyValue, auth.kind, authValues,
    definition.tests.map(({ kind, target, expected }) => [kind, target, expected]),
  ]);
}

function requestError(error: unknown): RequestError {
  if (typeof error === "object" && error && "kind" in error && "message" in error) {
    return error as RequestError;
  }
  return { kind: "transport", message: "앱에서 요청 결과를 받지 못했습니다." };
}

function fieldsForRequest(rows: EditableField[]) {
  return rows.map(({ id, ...field }) => field);
}

function cancelExecution(executionId: string) {
  void cancelRequest(executionId).catch(() => {
    // A closing webview can no longer receive the cancellation acknowledgement.
  });
}

function App() {
  const [method, setMethod] = useState<HttpMethod>("GET");
  const [url, setUrl] = useState("");
  const [query, setQuery] = useState<EditableField[]>([]);
  const [headers, setHeaders] = useState<EditableField[]>([]);
  const [form, setForm] = useState<EditableField[]>([]);
  const [bodyKind, setBodyKind] = useState<BodyKind>("none");
  const [bodyText, setBodyText] = useState({ json: "", text: "" });
  const [auth, setAuth] = useState<AuthConfig>({ kind: "none" });
  const [tests, setTests] = useState<Assertion[]>([]);
  const [editor, setEditor] = useState<Editor>("query");
  const [result, setResult] = useState<Result>({ state: "idle" });
  const [requestShare, setRequestShare] = useState(50);
  const splitterDrag = useRef<{ startX: number; startShare: number; paneWidth: number } | null>(null);
  const activeExecution = useRef<{ id: string; tests: Assertion[] } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const workspace = useWorkspace();
  const preferences = usePreferences();
  const [utility, setUtility] = useState<"environment" | "history" | "exchange" | null>(null);
  const [historyWarning, setHistoryWarning] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [opened, setOpened] = useState<{ id: number; revision: number; snapshot: string } | null>(null);
  const [requestName, setRequestName] = useState("");
  const [destinationId, setDestinationId] = useState<number | null>(null);
  const [saveError, setSaveError] = useState("");
  const [navigation, setNavigation] = useState<(() => void) | null>(null);

  const definition = useMemo<Definition>(() => {
    let body: RequestBody = { kind: "none" };
    if (bodyKind === "form") body = { kind: "form", fields: fieldsForRequest(form) };
    if (bodyKind === "json" || bodyKind === "text") body = { kind: bodyKind, text: bodyText[bodyKind] };
    return {
      request: { method, url, query: fieldsForRequest(query), headers: fieldsForRequest(headers), body, auth },
      tests,
    };
  }, [auth, bodyKind, bodyText, form, headers, method, query, tests, url]);
  const currentSignature = useMemo(() => signature(requestName, definition), [requestName, definition]);
  const dirty = currentSignature !== (opened?.snapshot ?? signature("", blankDefinition));
  const destinations = workspace.items.filter(({ kind }) => kind !== "request");
  const selected = workspace.items.find(({ id }) => id === selectedId);
  const saved = workspace.items.find(({ id }) => id === opened?.id);
  const savedParent = destinations.find(({ id }) => id === saved?.parentId);
  const suggestedDestination = selected?.kind === "request" ? selected.parentId : selected?.id;
  const destination = destinations.find(({ id }) => id === destinationId)
    ?? destinations.find(({ id }) => id === suggestedDestination)
    ?? destinations[0];

  const error = result.state === "error" ? result.error : undefined;
  const inputError = error?.kind === "input" ? error : undefined;

  useEffect(() => {
    return () => {
      const execution = activeExecution.current;
      activeExecution.current = null;
      if (execution) cancelExecution(execution.id);
    };
  }, []);

  useEffect(() => {
    if (inputError?.field) {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [inputError]);

  function clearInputError() {
    if (inputError) setResult({ state: "idle" });
  }

  function handleUrlPaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = splitUrlQuery(event.clipboardData.getData("text/plain"));
    if (!pasted) return;

    event.preventDefault();
    setUrl(pasted.url);
    setQuery(pasted.query.map(toEditableField));
    setEditor("query");
    clearInputError();
  }

  function setEditorRequest(item?: WorkspaceItem, source = item?.definition ?? blankDefinition) {
    const previous = activeExecution.current;
    activeExecution.current = null;
    if (previous) cancelExecution(previous.id);
    const { request: storedRequest, tests } = source;
    const split = splitUrlQuery(storedRequest.url);
    const request = split
      ? { ...storedRequest, url: split.url, query: [...split.query, ...storedRequest.query] }
      : storedRequest;
    setMethod(request.method);
    setUrl(request.url);
    setQuery(request.query.map(toEditableField));
    setHeaders(request.headers.map(toEditableField));
    setForm(request.body.kind === "form" ? request.body.fields.map(toEditableField) : []);
    setBodyKind(request.body.kind);
    setAuth(request.auth);
    setBodyText({
      json: request.body.kind === "json" ? request.body.text : "",
      text: request.body.kind === "text" ? request.body.text : "",
    });
    setTests(tests);
    setRequestName(item?.name ?? "");
    setOpened(item ? { id: item.id, revision: item.revision, snapshot: signature(item.name, { request, tests }) } : null);
    setDestinationId(item?.parentId ?? null);
    setResult({ state: "idle" });
    setEditor("query");
    setSaveError("");
    setHistoryWarning(false);
  }

  function goTo(next: () => void) {
    if (workspace.busy) return;
    if (dirty) setNavigation(() => next);
    else next();
  }

  async function saveEditor() {
    if (workspace.busy) return;
    if (!requestName.trim()) {
      setSaveError("저장할 요청의 이름을 입력하세요.");
      return;
    }
    if (!opened && !destination) {
      setSaveError("컬렉션을 추가하고 저장 위치를 선택하세요.");
      return;
    }
    setSaveError("");
    const result = opened
      ? await workspace.change({
        kind: "updateRequest", id: opened.id, revision: opened.revision, name: requestName, definition,
      })
      : destination && await workspace.change({
        kind: "saveNew", parentId: destination.id, name: requestName, definition,
      });
    const item = result?.items.find(({ id }) => id === result.affectedId);
    if (!item?.definition) return;
    setOpened({ id: item.id, revision: item.revision, snapshot: signature(item.name, item.definition) });
    setRequestName((name) => name === requestName ? item.name : name);
    setSelectedId(item.id);
  }

  function showFailure(error: RequestError, tests: AssertionResult[]) {
    if (error.kind === "cancelled") {
      setResult({ state: "cancelled", tests });
      return;
    }
    const field = error.field?.split(".")[0];
    if (field === "query" || field === "headers" || field === "body" || field === "auth") setEditor(field);
    setResult({ state: "error", error, tests });
  }

  async function handleSend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (activeExecution.current || preferences.busy) return;

    const executionId = crypto.getRandomValues(new Uint32Array(4)).join("-");
    activeExecution.current = { id: executionId, tests: definition.tests };
    setResult({ state: "pending" });
    setHistoryWarning(false);

    try {
      await createExecution(executionId);
      if (activeExecution.current?.id !== executionId) {
        cancelExecution(executionId);
        return;
      }
      const run = await sendRequest(executionId, {
        request: definition.request, tests: definition.tests,
        environmentId: preferences.settings.activeEnvironmentId,
        requestId: dirty ? null : opened?.id ?? null,
      });
      if (activeExecution.current?.id !== executionId) return;
      setHistoryWarning(!run.historySaved);
      if (run.kind === "response") {
        setResult({ state: "success", executionId, response: run.response, tests: run.tests });
      } else {
        showFailure(run.error, run.tests);
      }
    } catch (cause) {
      cancelExecution(executionId);
      if (activeExecution.current?.id === executionId) {
        showFailure(requestError(cause), unavailableAssertions(definition.tests));
      }
    } finally {
      if (activeExecution.current?.id === executionId) activeExecution.current = null;
    }
  }

  function handleCancel() {
    const execution = activeExecution.current;
    if (!execution) return;
    activeExecution.current = null;
    setResult({ state: "cancelled", tests: unavailableAssertions(execution.tests) });
    cancelExecution(execution.id);
  }

  function startSplitterDrag(event: PointerEvent<HTMLDivElement>) {
    const splitter = event.currentTarget;
    const layout = splitter.parentElement;
    if (!layout || !event.isPrimary || event.button !== 0 || splitterDrag.current) return;

    const { paddingLeft, paddingRight } = getComputedStyle(layout);
    const paneWidth = layout.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) - splitter.offsetWidth;
    if (paneWidth <= 0) return;

    splitter.setPointerCapture(event.pointerId);
    splitterDrag.current = { startX: event.clientX, startShare: requestShare, paneWidth };
  }

  function moveSplitter(event: PointerEvent<HTMLDivElement>) {
    const drag = splitterDrag.current;
    if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;

    const delta = (event.clientX - drag.startX) / drag.paneWidth * 100;
    setRequestShare(clampRequestShare(drag.startShare + delta));
  }

  function handleSplitterKey(event: KeyboardEvent<HTMLDivElement>) {
    switch (event.key) {
      case "ArrowLeft": setRequestShare((share) => clampRequestShare(share - 2)); break;
      case "ArrowRight": setRequestShare((share) => clampRequestShare(share + 2)); break;
      case "Home": setRequestShare(minRequestShare); break;
      case "End": setRequestShare(maxRequestShare); break;
      default: return;
    }
    event.preventDefault();
  }

  const pending = result.state === "pending";

  return (
    <main className="workspace">
      <header className="workspace-header">
        <span className="app-mark" aria-hidden="true">↗</span>
        <h1>API Client</h1>
        <div className="workspace-utilities">
          <Dropdown
            label="활성 환경"
            value={preferences.settings.activeEnvironmentId ?? ""}
            disabled={preferences.busy}
            options={[
              { value: "", label: "활성 환경 없음" },
              ...preferences.settings.environments.map(({ id, name }) => ({ value: id, label: name })),
            ]}
            onChange={(id) => {
              void preferences.sync({ kind: "setActive", id: id === "" ? null : id }).then((settings) => {
                if (settings) {
                  setResult((current) => current.state === "error" && (
                    current.error.kind === "input" || current.error.kind === "credential"
                  ) ? { state: "idle" } : current);
                }
              });
            }}
          />
          <button className="button subtle-button" type="button" disabled={workspace.busy || preferences.busy} onClick={() => setUtility("exchange")}>가져오기 · 내보내기</button>
          <button className="button subtle-button" type="button" onClick={() => setUtility("environment")}>환경 관리</button>
          <button className="button subtle-button" type="button" onClick={() => setUtility("history")}>실행 이력</button>
          <div className="workspace-view-controls">
            <Dropdown
              label="화면 테마"
              value={preferences.settings.theme}
              disabled={preferences.busy}
              options={[
                { value: "light", label: "라이트 모드" },
                { value: "dark", label: "다크 모드" },
              ]}
              onChange={(theme) => { void preferences.sync({ kind: "setTheme", theme }); }}
            />
            <ZoomControls />
          </div>
        </div>
      </header>
      {!utility && preferences.error && <p className="settings-error" role="alert">{preferences.error}</p>}

      <div className="workspace-main">
        <WorkspaceSidebar
          workspace={workspace}
          selectedId={selectedId}
          openedId={opened?.id ?? null}
          dirty={dirty}
          onSelectId={setSelectedId}
          onNew={() => goTo(() => setEditorRequest())}
          onSelect={(item) => {
            if (item.kind !== "request" || (item.id === opened?.id && item.revision === opened.revision)) {
              setSelectedId(item.id);
              return;
            }
            goTo(() => { setEditorRequest(item); setSelectedId(item.id); });
          }}
          onRemoved={(ids) => {
            if (opened && ids.includes(opened.id)) setEditorRequest();
          }}
        />
        <div className="workspace-content" style={{
          "--request-pane-share": `${requestShare}fr`,
          "--response-pane-share": `${100 - requestShare}fr`,
        } as CSSProperties}>
          <form id="request-form" ref={formRef} onSubmit={handleSend} onChange={clearInputError}>
            <div className="request-storage">
              <label>
                <span>요청 이름</span>
                <input
                  value={requestName}
                  placeholder="예: 사용자 조회"
                  onChange={(event) => { setRequestName(event.target.value); setSaveError(""); }}
                />
              </label>
              {opened ? (
                <p className="saved-location">{savedParent && storageLabel(savedParent, workspace.items)}</p>
              ) : (
                <div className="dropdown-field">
                  <span>저장 위치</span>
                  <Dropdown
                    label="저장 위치"
                    placeholder="컬렉션 선택"
                    value={destination?.id}
                    options={destinations.map((item) => ({ value: item.id, label: storageLabel(item, workspace.items) }))}
                    onChange={(id) => { setDestinationId(id); setSaveError(""); clearInputError(); }}
                  />
                </div>
              )}
              <div className="save-controls">
                <button className="button secondary-button" disabled={workspace.busy} type="button" onClick={() => { void saveEditor(); }}>요청 저장</button>
                <span role="status">{dirty ? "미저장 변경" : opened ? "저장됨" : ""}</span>
              </div>
              {saveError && <p className="danger-text" role="alert">{saveError}</p>}
            </div>
            <div className="request-bar">
              <Dropdown
                className="method-select"
                label="HTTP 메서드"
                value={method}
                options={methods.map((method) => ({ value: method, label: method }))}
                onChange={(method) => { setMethod(method); clearInputError(); }}
              />
              <input
                className="url-input"
                aria-label="요청 URL"
                inputMode="url"
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={inputError?.field === "url"}
                aria-describedby={inputError?.field === "url" ? "request-error" : undefined}
                placeholder="https://api.example.com/resource"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                onPaste={handleUrlPaste}
              />
              {pending ? (
                <button key="cancel" className="button cancel-button" type="button" onClick={handleCancel}>
                  취소
                </button>
              ) : (
                <button key="send" className="button send-button" type="submit" disabled={preferences.busy}>전송</button>
              )}
            </div>

            {inputError && <p id="request-error" className="input-error" role="alert">{inputError.message}</p>}

            <section id="request-pane" className="pane request-pane" aria-labelledby="request-heading">
              <div className="pane-heading"><h2 id="request-heading">요청</h2></div>
              <div className="pane-tabs" aria-label="요청 편집 항목" role="group">
                {editors.map(({ id, label }) => (
                  <button key={id} type="button" aria-pressed={editor === id} onClick={() => setEditor(id)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="pane-body editor-body">
                {editor === "query" && (
                  <RequestFields
                    label="쿼리 파라미터" prefix="query" rows={query}
                    onChange={(rows) => { setQuery(rows); clearInputError(); }} errorField={inputError?.field}
                  />
                )}
                {editor === "headers" && (
                  <RequestFields
                    label="요청 헤더" prefix="headers" rows={headers}
                    onChange={(rows) => { setHeaders(rows); clearInputError(); }} errorField={inputError?.field}
                  />
                )}
                {editor === "body" && (
                  <>
                    <div className="body-kind">
                      <span>본문 형식</span>
                      <Dropdown
                        label="본문 형식"
                        value={bodyKind}
                        options={bodyTypes.map(({ id, label }) => ({ value: id, label }))}
                        onChange={(kind) => { setBodyKind(kind); clearInputError(); }}
                      />
                    </div>
                    {bodyKind === "none" && <p className="muted">보낼 본문이 없습니다.</p>}
                    {bodyKind === "form" && (
                      <RequestFields
                        label="폼 필드" prefix="body.fields" rows={form}
                        onChange={(rows) => { setForm(rows); clearInputError(); }} errorField={inputError?.field}
                      />
                    )}
                    {(bodyKind === "json" || bodyKind === "text") && (
                      <textarea
                        className="body-editor"
                        aria-label="요청 본문"
                        aria-invalid={inputError?.field === "body"}
                        aria-describedby={inputError?.field === "body" ? "request-error" : undefined}
                        spellCheck={false}
                        placeholder={bodyKind === "json" ? '{"name": "example"}' : "보낼 텍스트"}
                        value={bodyText[bodyKind]}
                        onChange={(event) => setBodyText({ ...bodyText, [bodyKind]: event.target.value })}
                      />
                    )}
                  </>
                )}
                {editor === "auth" && <AuthEditor value={auth} onChange={(auth) => { setAuth(auth); clearInputError(); }} invalid={inputError?.field === "auth"} />}
                {editor === "tests" && <AssertionEditor tests={tests} onChange={(tests) => { setTests(tests); clearInputError(); }} />}
              </div>
            </section>
          </form>

          <div
            className="pane-splitter"
            role="separator"
            tabIndex={0}
            aria-labelledby="request-heading"
            aria-controls="request-pane"
            aria-orientation="vertical"
            aria-valuemin={minRequestShare}
            aria-valuemax={maxRequestShare}
            aria-valuenow={Math.round(requestShare)}
            onPointerDown={startSplitterDrag}
            onPointerMove={moveSplitter}
            onLostPointerCapture={() => { splitterDrag.current = null; }}
            onKeyDown={handleSplitterKey}
          />

          <section className="pane response-pane" aria-labelledby="response-heading">
            <div className="pane-heading">
              <h2 id="response-heading">응답</h2>
              <div role="status" aria-live="polite">
                {result.state === "success" && (
                  <div className="response-meta">
                    <span className="status-code" data-range={Math.floor(result.response.status / 100)}>
                      HTTP {result.response.status}
                    </span>
                    <span>{result.response.elapsedMs.toLocaleString("ko-KR")} ms</span>
                    <span>{responseSizeFormat.format(result.response.sizeBytes / 1000)} KB</span>
                  </div>
                )}
              </div>
            </div>
            {historyWarning && <p className="body-note" role="alert">실행 이력을 저장하지 못했습니다.</p>}
            {result.state === "success" ? (
              <ResponsePanel key={result.executionId} response={result.response} tests={result.tests} />
            ) : (
              <>
                <div className="empty-response">
                  {result.state === "idle" && <p>요청을 보내면 여기에 응답이 표시됩니다.</p>}
                  {pending && <p role="status">요청을 보내는 중…</p>}
                  {result.state === "cancelled" && <p role="status">요청을 취소했습니다.</p>}
                  {inputError && <p>입력 항목을 확인하고 다시 전송하세요.</p>}
                  {error && !inputError && <p className="transport-error" role="alert">{error.message}</p>}
                </div>
                {"tests" in result && result.tests.length > 0 && (
                  <div className="pane-body"><AssertionResults results={result.tests} /></div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
      {utility === "exchange" && <ExchangeDialog request={definition.request} environments={preferences.settings.environments}
        activeId={preferences.settings.activeEnvironmentId} onDismiss={() => setUtility(null)}
        onReload={async () => { await Promise.all([workspace.reload(), preferences.sync()]); }}
        onImport={request => {
          setUtility(null);
          goTo(() => { setEditorRequest(undefined, { request, tests: [] }); setSelectedId(null); });
        }} />}
      {utility === "environment" && <EnvironmentDialog preferences={preferences} onDismiss={() => setUtility(null)} />}
      {utility === "history" && (
        <HistoryDialog onDismiss={() => setUtility(null)} onOpen={(id) => {
          const item = workspace.items.find((item) => item.id === id);
          if (!item || workspace.busy) return false;
          setUtility(null);
          if (opened?.id === id && opened.revision === item.revision && !dirty) return true;
          goTo(() => { setEditorRequest(item); setSelectedId(id); });
          return true;
        }} />
      )}
      {navigation && (
        <WorkspaceDialog title="미저장 변경" onDismiss={() => setNavigation(null)}>
          <div className="dialog-form">
            <p>변경 사항을 저장하지 않고 다른 요청을 여시겠습니까?</p>
            <div className="dialog-actions">
              <button className="button subtle-button" type="button" autoFocus onClick={() => setNavigation(null)}>편집 계속</button>
              <button className="button danger-button" type="button" onClick={() => { setNavigation(null); navigation(); }}>변경 버리기</button>
            </div>
          </div>
        </WorkspaceDialog>
      )}
    </main>
  );
}

export default App;
