import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { Dropdown } from "./Dropdown";
import { formatCurl, parseCurl } from "./curl";
import type { Environment } from "./preferences";
import type { RequestDraft } from "./http";

interface Props {
  request: RequestDraft;
  environments: Environment[];
  activeId: number | null;
  onImport: (request: RequestDraft) => void;
  onReload: () => Promise<void>;
  onDismiss: () => void;
}

export function ExchangeDialog({request, environments, activeId, onImport, onReload, onDismiss}: Props) {
  const [tab, setTab] = useState<"curl" | "json">("curl");
  const [command, setCommand] = useState("");
  const [envId, setEnvId] = useState<number | "" | "all">(activeId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (cause) {
      setError(typeof cause === "string" ? cause : cause instanceof Error ? cause.message : "작업에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <WorkspaceDialog title="가져오기 · 내보내기" wide busy={busy} onDismiss={onDismiss}>
      <div className="dialog-form">
        <div className="pane-tabs">
          {(["curl", "json"] as const).map(id =>
            <button type="button" key={id} aria-pressed={tab === id} disabled={busy}
              onClick={() => { setTab(id); setError(""); setMessage(""); }}>{id === "curl" ? "cURL 요청" : "워크스페이스 JSON"}</button>)}
        </div>
        {tab === "curl" ? <>
          <label>cURL 명령<textarea rows={6} spellCheck={false} value={command}
            placeholder={"curl 'https://example.com/api'"} onChange={event => setCommand(event.target.value)} /></label>
          <p className="muted">복사한 명령의 변수 참조는 실행 전에 값을 채워 주세요.</p>
          <div className="dialog-actions">
            <button className="button secondary-button" disabled={busy} onClick={() => void run(async () => {
              const text = formatCurl(request);
              await navigator.clipboard.writeText(text);
              setMessage("현재 요청을 cURL로 복사했습니다.");
            })}>현재 요청 복사</button>
            <button className="button send-button" disabled={busy || !command.trim()} onClick={() => void run(async () => {
              onImport(parseCurl(command));
            })}>편집기로 가져오기</button>
          </div>
        </> : <>
          <label>가져올 JSON 파일<input type="file" accept=".json,application/json" disabled={busy}
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void run(async () => {
                await invoke("import_exchange", {text: await file.text()});
                await onReload();
                setMessage("JSON을 가져왔습니다. 가져온 비밀값은 환경 관리에서 설정하세요.");
              });
            }} /></label>
          <div className="dropdown-field"><span>내보낼 환경</span>
            <Dropdown label="내보낼 환경" value={envId} onChange={setEnvId} disabled={busy}
              options={[{value:"", label:"환경 제외"}, {value:"all", label:"모든 환경"}, ...environments.map(env => ({value:env.id, label:env.name}))]} />
          </div>
          <p className="muted">저장된 모든 컬렉션과 선택한 환경을 다운로드 폴더에 저장합니다. 비밀 변수는 이름만 포함합니다.</p>
          <button className="button secondary-button" disabled={busy} onClick={() => void run(async () => {
            const name = await invoke<string>("export_exchange", {
              environments: envId === "" ? {kind: "none"} : envId === "all" ? {kind: "all"} : {kind: "one", id: envId},
            });
            setMessage("다운로드 폴더에 저장했습니다. " + name);
          })}>JSON 파일 내보내기</button>
        </>}
        {error && <p className="danger-text" role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        <div className="dialog-actions"><button className="button subtle-button" disabled={busy} onClick={onDismiss}>닫기</button></div>
      </div>
    </WorkspaceDialog>
  );
}
