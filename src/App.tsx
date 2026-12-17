import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import packageInfo from "../package.json";
import { AssertionEditor, AssertionResults } from "./AssertionEditor";
import { unavailableAssertions, type Assertion, type AssertionResult } from "./assertions";
import { AuthEditor } from "./AuthEditor";
import { CurlPreviewDialog } from "./CurlPreviewDialog";
import { ExchangeDialog } from "./ExchangeDialog";
import { Dropdown } from "./Dropdown";
import { EnvironmentDialog } from "./EnvironmentDialog";
import { HistoryDialog } from "./HistoryDialog";
import { IconButton } from "./IconButton";
import { McpDialog } from "./McpDialog";
import { PresetBar } from "./PresetBar";
import { presetSignature, usePresets, type Preset } from "./presets";
import { usePreferences } from "./preferences";
import { RequestFields, toEditableField, type EditableField } from "./RequestFields";
import { ResponsePanel } from "./ResponsePanel";
import { splitUrlQuery } from "./urlQuery";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { ZoomControls } from "./ZoomControls";
import { collectionOf, storageLabel, useWorkspace, type Definition, type WorkspaceItem } from "./workspace";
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
  type RequestField,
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

type ResponseResult = {
  state: "success";
  executionId: string;
  response: HttpResponse;
  tests: AssertionResult[];
  historyWarning: boolean;
};

type ExecutionState =
  | { state: "pending" }
  | { state: "cancelled"; tests: AssertionResult[]; historyWarning: boolean }
  | { state: "error"; error: RequestError; tests: AssertionResult[]; historyWarning: boolean };

const idleResult = { state: "idle" } as const;

interface EditorContents {
  requestName: string;
  method: HttpMethod;
  url: string;
  query: EditableField[];
  headers: EditableField[];
  form: EditableField[];
  bodyKind: BodyKind;
  bodyText: { json: string; text: string };
  auth: AuthConfig;
  tests: Assertion[];
  editor: Editor;
  destinationId: number | null;
}

type OpenedRequest = { id: number; revision: number; snapshot: string };
type Draft = { id: string; contents: EditorContents };
type RequestKey = number | string | null;

const blankEditor: EditorContents = {
  requestName: "", method: "GET", url: "", query: [], headers: [], form: [],
  bodyKind: "none", bodyText: { json: "", text: "" }, auth: { kind: "none" },
  tests: [], editor: "query", destinationId: null,
};

const defaultUserAgent: RequestField = {
  name: "User-Agent", value: packageInfo.name + "/" + packageInfo.version, enabled: true,
};
const defaultUserAgentRow = toEditableField(defaultUserAgent);

function isUserAgent({ name }: RequestField) {
  return name.toLowerCase() === "user-agent";
}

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

function editorDefinition({ method, url, query, headers, form, bodyKind, bodyText, auth, tests }: EditorContents): Definition {
  let body: RequestBody = { kind: "none" };
  if (bodyKind === "form") body = { kind: "form", fields: fieldsForRequest(form) };
  if (bodyKind === "json" || bodyKind === "text") body = { kind: bodyKind, text: bodyText[bodyKind] };
  return { request: { method, url, query: fieldsForRequest(query), headers: fieldsForRequest(headers), body, auth }, tests };
}

function loadEditor({ request, tests }: Definition, requestName: string, destinationId: number | null): EditorContents {
  const split = splitUrlQuery(request.url);
  return {
    requestName, destinationId, tests, editor: "query",
    method: request.method, auth: request.auth, url: split?.url ?? request.url,
    query: [...(split?.query ?? []), ...request.query].map(toEditableField),
    headers: request.headers.map(toEditableField),
    form: request.body.kind === "form" ? request.body.fields.map(toEditableField) : [],
    bodyKind: request.body.kind,
    bodyText: {
      json: request.body.kind === "json" ? request.body.text : "",
      text: request.body.kind === "text" ? request.body.text : "",
    },
  };
}

const blankSignature = signature("", editorDefinition(blankEditor));

function cancelExecution(executionId: string) {
  void cancelRequest(executionId).catch(() => {
    // A closing webview can no longer receive the cancellation acknowledgement.
  });
}

function App() {
  const [contents, setContents] = useState(blankEditor);
  const { method, url, query, headers, form, bodyKind, bodyText, auth, tests, editor, requestName, destinationId } = contents;
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftId, setDraftId] = useState<string | null>(null);
  const nextDraftId = useRef(1);
  const [executionState, setExecutionState] = useState<ExecutionState | null>(null);
  const [responses, setResponses] = useState(() => new Map<RequestKey, ResponseResult>());
  const [requestShare, setRequestShare] = useState(50);
  const splitterDrag = useRef<{ startX: number; startShare: number; paneWidth: number } | null>(null);
  const activeExecution = useRef<{ id: string; responseKey: RequestKey; tests: Assertion[] } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const responseHeadingRef = useRef<HTMLHeadingElement>(null);
  const curlButtonRef = useRef<HTMLButtonElement>(null);

  const workspace = useWorkspace();
  const preferences = usePreferences();
  const [utility, setUtility] = useState<"environment" | "history" | "exchange" | "curl" | "mcp" | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [opened, setOpened] = useState<OpenedRequest | null>(null);
  const [saveError, setSaveError] = useState("");
  const [navigation, setNavigation] = useState<(() => void) | null>(null);

  const definition = useMemo(() => editorDefinition(contents), [contents]);
  const presets = usePresets(opened?.id ?? null);
  const presetValues = useMemo(
    () => ({ query: definition.request.query, body: definition.request.body }),
    [definition],
  );
  const matchedPreset = useMemo(() => {
    const current = presetSignature(presetValues);
    return presets.presets.find((preset) => presetSignature(preset.values) === current);
  }, [presets.presets, presetValues]);
  const requestForUse = useMemo(() => {
    const { request } = definition;
    return request.headers.some(isUserAgent) ? request : { ...request, headers: [...request.headers, defaultUserAgent] };
  }, [definition]);
  const headerRows = headers.some(isUserAgent) ? headers : [...headers, defaultUserAgentRow];
  const currentSignature = useMemo(() => signature(requestName, definition), [requestName, definition]);
  const dirty = currentSignature !== (opened?.snapshot ?? blankSignature);
  const destinations = workspace.items.filter(({ kind }) => kind !== "request");
  const selected = workspace.items.find(({ id }) => id === selectedId);
  const saved = workspace.items.find(({ id }) => id === opened?.id);
  // 저장된 요청과 다른 곳이 보관한 값과 같은 쿼리·본문뿐이면, 다른 요청으로 이동해도 잃는 내용이 없습니다.
  const onlyPresetApplied = useMemo(() => {
    if (!dirty || !matchedPreset || !opened || !saved?.definition || saved.revision !== opened.revision) return false;
    const stored = editorDefinition(loadEditor(saved.definition, "", null)).request;
    const restored = { ...definition, request: { ...definition.request, query: stored.query, body: stored.body } };
    return signature(requestName, restored) === opened.snapshot;
  }, [dirty, matchedPreset, opened, saved, definition, requestName]);
  const savedParent = destinations.find(({ id }) => id === saved?.parentId);
  const suggestedDestination = selected?.kind === "request" ? selected.parentId : selected?.id;
  const destination = destinations.find(({ id }) => id === destinationId)
    ?? destinations.find(({ id }) => id === suggestedDestination)
    ?? destinations[0];

  const responseKey = opened?.id ?? draftId;
  const result = executionState ?? responses.get(responseKey) ?? idleResult;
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
    if (inputError) setExecutionState(null);
  }

  function clearResponses(ids: RequestKey[]) {
    setResponses((current) => {
      if (!ids.some((id) => current.has(id))) return current;
      const next = new Map(current);
      for (const id of ids) next.delete(id);
      return next;
    });
  }

  function moveResponse(from: RequestKey, to: RequestKey) {
    setResponses((current) => {
      const response = current.get(from);
      if (!response) return current;
      const next = new Map(current);
      next.delete(from);
      next.set(to, response);
      return next;
    });
  }

  function handleClearResponse() {
    clearResponses([responseKey]);
    responseHeadingRef.current?.focus();
  }

  function updateEditor(change: Partial<EditorContents>) {
    setContents((current) => ({ ...current, ...change }));
  }

  function updateHeaders(rows: EditableField[]) {
    // Keep the implicit default out of saved requests until it is changed.
    const next = rows.filter((row) => row !== defaultUserAgentRow).map((row) => {
      if (row.enabled && !row.value && isUserAgent(row) && headers.some((header) => header.id === row.id && !header.enabled)) {
        return { ...row, value: defaultUserAgent.value };
      }
      return row;
    });
    updateEditor({ headers: next });
    clearInputError();
  }

  // 보관한 쿼리 파라미터와 본문만 바꾸고, URL·헤더·인증·테스트는 그대로 둡니다.
  function applyPreset({ values: { query, body } }: Preset) {
    updateEditor({
      query: query.map(toEditableField),
      bodyKind: body.kind,
      ...(body.kind === "form" ? { form: body.fields.map(toEditableField) } : {}),
      ...(body.kind === "json" || body.kind === "text" ? { bodyText: { ...bodyText, [body.kind]: body.text } } : {}),
    });
    clearInputError();
  }

  function handleUrlPaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = splitUrlQuery(event.clipboardData.getData("text/plain"));
    if (!pasted) return;

    event.preventDefault();
    updateEditor({ url: pasted.url, query: pasted.query.map(toEditableField), editor: "query" });
    clearInputError();
  }

  function openEditor(next = blankEditor, saved: OpenedRequest | null = null, nextDraftId: string | null = null) {
    const previous = activeExecution.current;
    activeExecution.current = null;
    if (previous) cancelExecution(previous.id);
    setContents(next);
    setOpened(saved);
    setDraftId(nextDraftId);
    setSelectedId(saved?.id ?? null);
    setExecutionState(null);
    setSaveError("");
  }

  function addDraft(draftContents: EditorContents) {
    const id = String(nextDraftId.current++);
    setDrafts((current) => [...current, { id, contents: draftContents }]);
    return id;
  }

  function rememberDraft() {
    if (opened) return;
    const snapshot = { ...contents, destinationId: destination?.id ?? destinationId };
    if (draftId !== null) {
      setDrafts((current) => current.map((draft) => draft.id === draftId ? { ...draft, contents: snapshot } : draft));
    } else if (dirty || form.length > 0 || bodyText.json || bodyText.text || responses.has(null)) {
      moveResponse(null, addDraft(snapshot));
    }
  }

  function goTo(next: () => void) {
    if (workspace.busy) return;
    if (opened && dirty && !onlyPresetApplied) {
      setNavigation(() => next);
      return;
    }
    rememberDraft();
    next();
  }

  function activateEnvironment(id: number | null) {
    void preferences.sync({ kind: "setActive", id }).then((settings) => {
      if (settings) {
        setExecutionState((current) => current?.state === "error" && (
          current.error.kind === "input" || current.error.kind === "credential"
        ) ? null : current);
      }
    });
  }

  // 컬렉션에 맞춰 전환할 환경입니다. 지정이 없거나 지정한 환경이 없어졌으면 null(활성 환경 없음)이고,
  // 이미 그 환경이 활성이면 바꿀 필요가 없으므로 undefined입니다.
  function environmentFor(collection: WorkspaceItem | undefined) {
    if (!collection) return undefined;
    const { activeEnvironmentId, environments } = preferences.settings;
    const assigned = collection.environmentId;
    const environmentId = assigned !== null && environments.some(({ id }) => id === assigned) ? assigned : null;
    return environmentId === activeEnvironmentId ? undefined : environmentId;
  }

  function collectionEnvironment(id: number) {
    return environmentFor(collectionOf(id, workspace.items));
  }

  function applyCollectionEnvironment(id: number) {
    const environmentId = collectionEnvironment(id);
    if (environmentId !== undefined) activateEnvironment(environmentId);
  }

  function openSavedRequest(item: WorkspaceItem) {
    const stored = item.definition;
    if (!stored) return;
    // 미저장 변경 확인에서 편집을 계속하면 환경도 그대로 둡니다.
    const environmentId = collectionEnvironment(item.id);
    goTo(() => {
      const next = loadEditor(stored, item.name, item.parentId);
      openEditor(next, { id: item.id, revision: item.revision, snapshot: signature(item.name, editorDefinition(next)) });
      if (environmentId !== undefined) activateEnvironment(environmentId);
    });
  }

  function startDraft(next: EditorContents) {
    openEditor(next, null, addDraft(next));
  }

  function openDraft(id: string) {
    if (draftId === id) {
      setSelectedId(null);
      return;
    }
    const draft = drafts.find((candidate) => candidate.id === id);
    if (draft) goTo(() => openEditor(draft.contents, null, id));
  }

  function removeDraft(id: string) {
    setDrafts((current) => current.filter((draft) => draft.id !== id));
    clearResponses([id]);
    if (draftId === id) openEditor();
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
    if (!opened) {
      const execution = activeExecution.current;
      if (execution?.responseKey === responseKey) execution.responseKey = item.id;
      moveResponse(responseKey, item.id);
      setDrafts((current) => current.filter((draft) => draft.id !== draftId));
      setDraftId(null);
    }
    setOpened({ id: item.id, revision: item.revision, snapshot: signature(item.name, item.definition) });
    setContents((current) => current.requestName === requestName ? { ...current, requestName: item.name } : current);
    setSelectedId(item.id);
  }

  function showFailure(error: RequestError, tests: AssertionResult[], historyWarning = false) {
    if (error.kind === "cancelled") {
      setExecutionState({ state: "cancelled", tests, historyWarning });
      return;
    }
    const field = error.field?.split(".")[0];
    if (field === "query" || field === "headers" || field === "body" || field === "auth") updateEditor({ editor: field });
    setExecutionState({ state: "error", error, tests, historyWarning });
  }

  async function handleSend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (activeExecution.current || preferences.busy) return;

    const executionId = crypto.getRandomValues(new Uint32Array(4)).join("-");
    activeExecution.current = { id: executionId, responseKey, tests: definition.tests };
    setExecutionState({ state: "pending" });

    try {
      await createExecution(executionId);
      if (activeExecution.current?.id !== executionId) {
        cancelExecution(executionId);
        return;
      }
      const run = await sendRequest(executionId, {
        request: requestForUse, tests: definition.tests,
        environmentId: preferences.settings.activeEnvironmentId,
        requestId: dirty ? null : opened?.id ?? null,
      });
      const execution = activeExecution.current;
      if (execution?.id !== executionId) return;
      if (run.kind === "response") {
        const key = execution.responseKey;
        const response: ResponseResult = {
          state: "success", executionId, response: run.response, tests: run.tests, historyWarning: !run.historySaved,
        };
        setResponses((current) => new Map(current).set(key, response));
        setExecutionState(null);
      } else {
        showFailure(run.error, run.tests, !run.historySaved);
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
    setExecutionState({ state: "cancelled", tests: unavailableAssertions(execution.tests), historyWarning: false });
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
  const dark = preferences.settings.theme === "dark";

  return (
    <main className="workspace">
      <header className="workspace-header">
        <span className="app-mark" aria-hidden="true">↗</span>
        <div className="app-title">
          <h1>API Client</h1>
          <span className="app-version" title="앱 버전">v{packageInfo.version}</span>
        </div>
        <div className="workspace-utilities">
          <Dropdown
            label="활성 환경"
            value={preferences.settings.activeEnvironmentId ?? ""}
            disabled={preferences.busy}
            options={[
              { value: "", label: "활성 환경 없음" },
              ...preferences.settings.environments.map(({ id, name }) => ({ value: id, label: name })),
            ]}
            onChange={(id) => activateEnvironment(id === "" ? null : id)}
          />
          <button className="button subtle-button" type="button" disabled={workspace.busy || preferences.busy} onClick={() => setUtility("exchange")}>가져오기 · 내보내기</button>
          <button className="button subtle-button" type="button" onClick={() => setUtility("environment")}>환경 관리</button>
          <button className="button subtle-button" type="button" onClick={() => setUtility("history")}>실행 이력</button>
          <button className="button subtle-button" type="button" onClick={() => setUtility("mcp")}>AI 연결 (MCP)</button>
          <div className="workspace-view-controls">
            <IconButton
              className="subtle-button theme-toggle"
              icon={dark ? "sun" : "moon"}
              label="다크 모드"
              tooltip={dark ? "라이트 모드로 전환" : "다크 모드로 전환"}
              aria-pressed={dark}
              disabled={preferences.busy}
              onClick={() => { void preferences.sync({ kind: "setTheme", theme: dark ? "light" : "dark" }); }}
            />
            <ZoomControls />
          </div>
        </div>
      </header>
      {!utility && preferences.error && <p className="settings-error" role="alert">{preferences.error}</p>}

      <div className="workspace-main">
        <WorkspaceSidebar
          workspace={workspace}
          environments={preferences.settings.environments}
          drafts={drafts.map((draft) => {
            const current = draft.id === draftId ? contents : draft.contents;
            return { id: draft.id, name: current.requestName.trim() || "새 요청 " + draft.id, method: current.method };
          })}
          selectedDraftId={selectedId === null ? draftId : null}
          selectedId={selectedId}
          openedId={opened?.id ?? null}
          dirty={dirty}
          onSelectId={setSelectedId}
          onOpenDraft={openDraft}
          onRemoveDraft={removeDraft}
          onSelect={(item) => {
            if (item.kind !== "request" || (item.id === opened?.id && item.revision === opened.revision)) {
              setSelectedId(item.id);
              applyCollectionEnvironment(item.id);
              return;
            }
            openSavedRequest(item);
          }}
          onEnvironmentAssigned={(collection) => {
            // 지정을 바꾼 컬렉션 안에서 작업 중이면 바로 그 환경으로 전환합니다. 지정을 없앴으면 활성 환경 없음이 됩니다.
            const current = selectedId ?? opened?.id;
            if (current === undefined || collectionOf(current, workspace.items)?.id !== collection.id) return;
            const environmentId = environmentFor(collection);
            if (environmentId !== undefined) activateEnvironment(environmentId);
          }}
          onRemoved={(ids) => {
            clearResponses(ids);
            if (opened && ids.includes(opened.id)) openEditor();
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
                  onChange={(event) => { updateEditor({ requestName: event.target.value }); setSaveError(""); }}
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
                    onChange={(id) => { updateEditor({ destinationId: id }); setSaveError(""); clearInputError(); }}
                  />
                </div>
              )}
              <div className="save-controls">
                <div className="request-storage-actions">
                  <button className="button subtle-button" disabled={workspace.busy} type="button"
                    onClick={() => goTo(() => startDraft({ ...blankEditor, destinationId: suggestedDestination ?? destination?.id ?? null }))}>
                    새 요청
                  </button>
                  <IconButton icon="save" label="요청 저장" className="secondary-button save-button" disabled={workspace.busy}
                    onClick={() => { void saveEditor(); }} />
                </div>
                <span role="status">{draftId ? "임시 요청" : onlyPresetApplied ? "저장된 값 적용" : dirty ? "미저장 변경" : opened ? "저장됨" : ""}</span>
              </div>
              {saveError && <p className="danger-text" role="alert">{saveError}</p>}
            </div>
            <div className="request-bar">
              <Dropdown
                className="method-select"
                label="HTTP 메서드"
                value={method}
                options={methods.map((method) => ({ value: method, label: method }))}
                renderLabel={({ value, label }) => <span data-http-method={value}>{label}</span>}
                onChange={(method) => { updateEditor({ method }); clearInputError(); }}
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
                onChange={(event) => updateEditor({ url: event.target.value })}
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
              <div className="pane-heading">
                <h2 id="request-heading">요청</h2>
                <button ref={curlButtonRef} className="button subtle-button" type="button" aria-haspopup="dialog" disabled={!url.trim()}
                  onClick={() => setUtility("curl")}>cURL</button>
              </div>
              <PresetBar store={presets} available={opened !== null} matched={matchedPreset} current={presetValues} onApply={applyPreset} />
              <div className="pane-tabs" aria-label="요청 편집 항목" role="group">
                {editors.map(({ id, label }) => (
                  <button key={id} type="button" aria-pressed={editor === id} onClick={() => updateEditor({ editor: id })}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="pane-body editor-body">
                {editor === "query" && (
                  <RequestFields
                    label="쿼리 파라미터" prefix="query" rows={query}
                    onChange={(query) => { updateEditor({ query }); clearInputError(); }} errorField={inputError?.field}
                  />
                )}
                {editor === "headers" && (
                  <RequestFields
                    label="요청 헤더" prefix="headers" rows={headerRows} fixedRowId={defaultUserAgentRow.id}
                    onChange={updateHeaders} errorField={inputError?.field}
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
                        onChange={(bodyKind) => { updateEditor({ bodyKind }); clearInputError(); }}
                      />
                    </div>
                    {bodyKind === "none" && <p className="muted">보낼 본문이 없습니다.</p>}
                    {bodyKind === "form" && (
                      <RequestFields
                        label="폼 필드" prefix="body.fields" rows={form}
                        onChange={(form) => { updateEditor({ form }); clearInputError(); }} errorField={inputError?.field}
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
                        onChange={(event) => updateEditor({ bodyText: { ...bodyText, [bodyKind]: event.target.value } })}
                      />
                    )}
                  </>
                )}
                {editor === "auth" && <AuthEditor value={auth} onChange={(auth) => { updateEditor({ auth }); clearInputError(); }} invalid={inputError?.field === "auth"} />}
                {editor === "tests" && <AssertionEditor tests={tests} onChange={(tests) => { updateEditor({ tests }); clearInputError(); }} />}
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
              <h2 id="response-heading" ref={responseHeadingRef} tabIndex={-1}>응답</h2>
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
            {"historyWarning" in result && result.historyWarning && <p className="body-note" role="alert">실행 이력을 저장하지 못했습니다.</p>}
            {result.state === "success" ? (
              <ResponsePanel key={result.executionId} response={result.response} tests={result.tests} onClear={handleClearResponse} />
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
      {utility === "curl" && <CurlPreviewDialog request={requestForUse}
        environment={preferences.settings.environments.find(({ id }) => id === preferences.settings.activeEnvironmentId) ?? null}
        onDismiss={() => {
        setUtility(null);
        requestAnimationFrame(() => curlButtonRef.current?.focus({ preventScroll: true }));
      }} />}
      {utility === "exchange" && <ExchangeDialog request={requestForUse} environments={preferences.settings.environments}
        collections={workspace.items.filter(({ kind }) => kind === "collection")}
        activeEnvironmentId={preferences.settings.activeEnvironmentId}
        onDismiss={() => setUtility(null)}
        onReload={async () => { await Promise.all([workspace.reload(), preferences.sync()]); }}
        onImport={request => {
          setUtility(null);
          goTo(() => startDraft(loadEditor({ request, tests: [] }, "", destination?.id ?? null)));
        }} />}
      {utility === "mcp" && <McpDialog onDismiss={() => setUtility(null)} />}
      {utility === "environment" && <EnvironmentDialog preferences={preferences} onDismiss={() => setUtility(null)} />}
      {utility === "history" && (
        <HistoryDialog onDismiss={() => setUtility(null)} onOpen={(id) => {
          const item = workspace.items.find((item) => item.id === id);
          if (!item || workspace.busy) return false;
          setUtility(null);
          if (opened?.id === id && opened.revision === item.revision && !dirty) return true;
          openSavedRequest(item);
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
