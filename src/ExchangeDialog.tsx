import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { Dropdown } from "./Dropdown";
import { SensitiveValueError, formatCurl, hasVariables, parseCurl } from "./curl";
import { ValueModeToggle, realValueWarning, type ValueMode } from "./CurlPreviewDialog";
import type { Environment } from "./preferences";
import { resolveRequest, type RequestDraft } from "./http";

interface Preview {
  collections: { name: string; environment: string | null; requests: number }[];
  environments: { name: string; variables: number; secrets: number; secretValues: number }[];
}

interface PendingImport {
  fileName: string;
  text: string;
  preview: Preview;
  collections: Set<number>;
  environments: Set<number>;
}

type CheckItem<K> = { key: K; label: string; detail?: string };

/** 전체 선택 상자가 달린 체크박스 목록입니다. */
function CheckList<K>({ legend, items, selected, disabled, empty, onChange }: {
  legend: string;
  items: CheckItem<K>[];
  selected: Set<K>;
  disabled?: boolean;
  empty: string;
  onChange: (selected: Set<K>) => void;
}) {
  const all = items.length > 0 && items.every(({ key }) => selected.has(key));
  const some = items.some(({ key }) => selected.has(key));
  const allRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = some && !all;
  }, [some, all]);

  function toggle(key: K, checked: boolean) {
    const next = new Set(selected);
    if (checked) next.add(key); else next.delete(key);
    onChange(next);
  }

  return (
    <fieldset className="check-list" disabled={disabled}>
      <legend>{legend}</legend>
      {items.length === 0 ? <p className="muted">{empty}</p> : <>
        <label className="checkbox-label check-list-all">
          <input ref={allRef} type="checkbox" checked={all}
            onChange={event => onChange(new Set(event.target.checked ? items.map(({ key }) => key) : []))} />
          전체 선택 ({items.filter(({ key }) => selected.has(key)).length}/{items.length})
        </label>
        <ul>
          {items.map(({ key, label, detail }) => (
            <li key={String(key)}>
              <label className="checkbox-label">
                <input type="checkbox" checked={selected.has(key)} onChange={event => toggle(key, event.target.checked)} />
                <span>{label}</span>
                {detail && <span className="muted">{detail}</span>}
              </label>
            </li>
          ))}
        </ul>
      </>}
    </fieldset>
  );
}

const indices = (length: number) => new Set(Array.from({ length }, (_, i) => i));

interface Props {
  request: RequestDraft;
  collections: { id: number; name: string; environmentId: number | null }[];
  environments: Environment[];
  activeEnvironmentId: number | null;
  onImport: (request: RequestDraft) => void;
  onReload: () => Promise<void>;
  onDismiss: () => void;
}

export function ExchangeDialog({request, collections, environments, activeEnvironmentId, onImport, onReload, onDismiss}: Props) {
  const [tab, setTab] = useState<"curl" | "json">("curl");
  const [command, setCommand] = useState("");
  const [envId, setEnvId] = useState<number | "" | "linked">("linked");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [sensitive, setSensitive] = useState(false);
  const [valueMode, setValueMode] = useState<ValueMode>("variables");
  const [secretMode, setSecretMode] = useState<ValueMode>("variables");
  const [exportIds, setExportIds] = useState(() => new Set(collections.map(({ id }) => id)));
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  // 선택한 컬렉션에 지정된 환경입니다. 저장소에서 지워진 환경은 빼고, 환경 목록 순서를 따릅니다.
  const linkedEnvironments = environments.filter(env =>
    collections.some(({ id, environmentId }) => exportIds.has(id) && environmentId === env.id));
  const exportsEnvironments = envId === "linked" ? linkedEnvironments.length > 0 : envId !== "";
  const includeSecrets = exportsEnvironments && secretMode === "values";
  const nothingToExport = exportIds.size === 0 && !exportsEnvironments;
  const variables = hasVariables(request);
  const activeEnvironment = environments.find(env => env.id === activeEnvironmentId);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    setSensitive(false);
    try {
      await action();
    } catch (cause) {
      setSensitive(cause instanceof SensitiveValueError);
      setError(typeof cause === "string" ? cause : cause instanceof Error ? cause.message : "작업에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <WorkspaceDialog title="가져오기 · 내보내기" wide busy={busy} onDismiss={onDismiss}>
      <div className="dialog-form">
        <div className="pane-tabs">
          {(["curl", "json"] as const).map(id =>
            <button type="button" key={id} aria-pressed={tab === id} disabled={busy}
              onClick={() => { setTab(id); setError(""); setMessage(""); setSensitive(false); }}>{id === "curl" ? "cURL 요청" : "워크스페이스 JSON"}</button>)}
        </div>
        {tab === "curl" ? <>
          <label>cURL 명령<textarea rows={6} spellCheck={false} value={command}
            placeholder={"curl 'https://example.com/api'"} onChange={event => setCommand(event.target.value)} /></label>
          {variables && <ValueModeToggle mode={valueMode} disabled={busy}
            onChange={mode => { setValueMode(mode); setError(""); setMessage(""); setSensitive(false); }} />}
          <p className="muted">{variables && valueMode === "values"
            ? "복사한 명령에는 " + realValueWarning(activeEnvironment?.name)
            : "복사한 명령의 변수 참조는 실행 전에 값을 채워 주세요."}</p>
          <div className="dialog-actions">
            {sensitive && <button className="button danger-button" disabled={busy} onClick={() => void run(async () => {
              await navigator.clipboard.writeText(formatCurl(request, {allowSensitive: true}));
              setMessage("민감값을 포함해 cURL로 복사했습니다. 공유하지 않도록 주의하세요.");
            })}>민감값 포함해 복사</button>}
            <button className="button secondary-button" disabled={busy} onClick={() => void run(async () => {
              const text = variables && valueMode === "values"
                ? formatCurl(await resolveRequest(request, activeEnvironmentId), {allowSensitive: true})
                : formatCurl(request);
              await navigator.clipboard.writeText(text);
              setMessage(variables && valueMode === "values" ? "현재 요청을 실제 값으로 채워 cURL로 복사했습니다." : "현재 요청을 cURL로 복사했습니다.");
            })}>현재 요청 복사</button>
            <button className="button send-button" disabled={busy || !command.trim()} onClick={() => void run(async () => {
              onImport(parseCurl(command));
            })}>편집기로 가져오기</button>
          </div>
        </> : <>
          <section className="exchange-section" aria-labelledby="import-heading">
            <h3 id="import-heading">가져오기</h3>
            <label>가져올 JSON 파일<input type="file" accept=".json,application/json" disabled={busy}
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void run(async () => {
                  const text = await file.text();
                  const preview = await invoke<Preview>("preview_exchange", {text});
                  if (preview.collections.length === 0 && preview.environments.length === 0) {
                    throw new Error("파일에 가져올 컬렉션이나 환경이 없습니다.");
                  }
                  setPendingImport({
                    fileName: file.name, text, preview,
                    collections: indices(preview.collections.length),
                    environments: indices(preview.environments.length),
                  });
                });
              }} /></label>
            <p className="muted">파일을 고르면 가져올 컬렉션과 환경을 선택하는 창이 열립니다.</p>
          </section>
          <section className="exchange-section" aria-labelledby="export-heading">
            <h3 id="export-heading">내보내기</h3>
            <CheckList legend="내보낼 컬렉션" disabled={busy} selected={exportIds} onChange={setExportIds}
              empty="저장된 컬렉션이 없습니다."
              items={collections.map(({ id, name }) => ({ key: id, label: name }))} />
            <div className="dropdown-field"><span>내보낼 환경</span>
              <Dropdown label="내보낼 환경" value={envId} onChange={setEnvId} disabled={busy}
                options={[
                  {value:"", label:"환경 제외"},
                  {value:"linked", label:"선택한 컬렉션의 환경"},
                  ...environments.map(env => ({value:env.id, label:env.name})),
                ]} />
            </div>
            {envId === "linked" && linkedEnvironments.length === 0 && exportIds.size > 0
              && <p className="muted">선택한 컬렉션에 지정된 환경이 없어 환경은 내보내지 않습니다.</p>}
            {exportsEnvironments && <ValueModeToggle mode={secretMode} disabled={busy} labels={["비밀 변수 이름만", "비밀 변수 값 포함"]}
              onChange={mode => { setSecretMode(mode); setError(""); setMessage(""); }} />}
            <p className="muted">선택한 컬렉션과 환경을 다운로드 폴더에 저장합니다.{includeSecrets
              ? "" : " 비밀 변수는 이름만 포함합니다."}</p>
            {includeSecrets && <p className="danger-text">비밀 변수의 실제 값이 파일에 그대로 들어갑니다. 파일을 공유하거나 보관할 때 주의하세요.</p>}
            <button className="button secondary-button" disabled={busy || nothingToExport} onClick={() => void run(async () => {
              const everything = collections.every(({ id }) => exportIds.has(id));
              const name = await invoke<string>("export_exchange", {
                environments: envId === "" ? {kind: "none"} : envId === "linked" ? {kind: "linked"} : {kind: "one", id: envId},
                includeSecrets,
                // 목록 순서대로 보내지만, 파일에는 저장된 순서대로 담깁니다.
                collections: everything ? null : collections.filter(({ id }) => exportIds.has(id)).map(({ id }) => id),
              });
              setMessage((includeSecrets ? "비밀 변수 값을 포함해 " : "") + "다운로드 폴더에 저장했습니다. " + name);
            })}>JSON 파일 내보내기</button>
            {nothingToExport && <p className="muted">내보낼 컬렉션이나 환경을 선택하세요.</p>}
          </section>
        </>}
        {error && !pendingImport && <p className="danger-text" role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        <div className="dialog-actions"><button className="button subtle-button" disabled={busy} onClick={onDismiss}>닫기</button></div>
      </div>
    </WorkspaceDialog>
    {pendingImport && <ImportSelectionDialog pending={pendingImport} busy={busy} error={error}
      onChange={setPendingImport}
      onDismiss={() => { setPendingImport(null); setError(""); }}
      onConfirm={() => void run(async () => {
        const { text, collections, environments, preview } = pendingImport;
        await invoke("import_exchange", {
          text, selection: { collections: [...collections].sort((a, b) => a - b), environments: [...environments].sort((a, b) => a - b) },
        });
        setPendingImport(null);
        await onReload();
        const secretValues = [...environments].reduce((sum, i) => sum + preview.environments[i].secretValues, 0);
        const missingSecrets = [...environments].some(i => preview.environments[i].secretValues < preview.environments[i].secrets);
        setMessage("컬렉션 " + collections.size + "개와 환경 " + environments.size + "개를 가져왔습니다."
          + (secretValues > 0 ? " 비밀 변수 값은 키체인에 저장했습니다." : "")
          + (missingSecrets ? " 값이 없는 비밀 변수는 환경 관리에서 설정하세요." : ""));
      })} />}
    </>
  );
}

function ImportSelectionDialog({ pending, busy, error, onChange, onDismiss, onConfirm }: {
  pending: PendingImport;
  busy: boolean;
  error: string;
  onChange: (pending: PendingImport) => void;
  onDismiss: () => void;
  onConfirm: () => void;
}) {
  const { preview, collections, environments } = pending;
  const fileEnvironments = new Set(preview.environments.map(({ name }) => name));
  // 선택한 컬렉션이 함께 가져오지 않는 파일 속 환경을 가리키면, 같은 이름의 기존 환경에 연결된다는 점을 알립니다.
  const fallback = [...collections].some(i => {
    const name = preview.collections[i].environment;
    return name !== null && fileEnvironments.has(name)
      && !preview.environments.some((env, j) => env.name === name && environments.has(j));
  });
  const secretValues = [...environments].some(i => preview.environments[i].secretValues > 0);

  return (
    <WorkspaceDialog title="가져올 항목 선택" wide busy={busy} onDismiss={onDismiss}>
      <form className="dialog-form" onSubmit={event => { event.preventDefault(); onConfirm(); }}>
        <p className="muted exchange-file">{pending.fileName}</p>
        <CheckList legend="컬렉션" disabled={busy} selected={collections} empty="파일에 컬렉션이 없습니다."
          onChange={collections => onChange({ ...pending, collections })}
          items={preview.collections.map(({ name, environment, requests }, key) => ({
            key, label: name, detail: "요청 " + requests + "개" + (environment ? " · 환경 " + environment : ""),
          }))} />
        <CheckList legend="환경" disabled={busy} selected={environments} empty="파일에 환경이 없습니다."
          onChange={environments => onChange({ ...pending, environments })}
          items={preview.environments.map(({ name, variables, secretValues }, key) => ({
            key, label: name, detail: "변수 " + variables + "개" + (secretValues > 0 ? " · 비밀값 " + secretValues + "개 포함" : ""),
          }))} />
        <p className="muted">이름이 겹치는 컬렉션·환경에는 (2), (3)을 붙여 따로 가져옵니다.</p>
        {fallback && <p className="muted">가져오지 않는 환경을 지정한 컬렉션은 같은 이름의 기존 환경에 연결하고, 없으면 환경 지정 없이 가져옵니다.</p>}
        {secretValues && <p className="danger-text">선택한 환경의 비밀 변수 값을 키체인에 저장합니다.</p>}
        {error && <p className="danger-text" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button className="button subtle-button" type="button" disabled={busy} onClick={onDismiss}>취소</button>
          <button className="button send-button" type="submit" disabled={busy || (collections.size === 0 && environments.size === 0)}>
            가져오기
          </button>
        </div>
      </form>
    </WorkspaceDialog>
  );
}
