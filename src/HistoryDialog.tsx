import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import type { RequestError } from "./http";
import { errorMessage } from "./preferences";
import { WorkspaceDialog } from "./WorkspaceDialog";

interface Entry {
  id: number;
  requestId: number | null;
  startedAtMs: number;
  method: string;
  host: string | null;
  status: number | null;
  errorKind: RequestError["kind"] | null;
  elapsedMs: number;
}

const errorLabels: Record<RequestError["kind"], string> = {
  cancelled: "취소", connection: "연결 오류", input: "입력 오류", timeout: "시간 초과",
  tls: "TLS 오류", transport: "전송 오류", credential: "비밀 변수 접근 오류", policy: "MCP 허용 목록 차단",
};

export function HistoryDialog({ onDismiss, onOpen }: {
  onDismiss: () => void;
  onOpen: (id: number) => boolean;
}) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<{ id: number | null } | null>(null);
  const latest = useRef(0);

  async function load(deletion?: { id: number | null }) {
    const request = ++latest.current;
    setBusy(true);
    setError("");
    try {
      const next = await (deletion ? invoke<Entry[]>("delete_history", deletion) : invoke<Entry[]>("load_history"));
      if (request === latest.current) setEntries(next);
      setConfirmation(null);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, []);

  // MCP로 AI가 요청을 실행하면 열려 있는 이력을 조용히 새로 읽습니다.
  useEffect(() => {
    const unlisten = listen("history-changed", () => {
      const request = ++latest.current;
      void invoke<Entry[]>("load_history").then((next) => {
        if (request === latest.current) setEntries(next);
      }, () => {});
    });
    return () => { void unlisten.then((stop) => stop()); };
  }, []);

  return (
    <WorkspaceDialog title="실행 이력" wide busy={busy} onDismiss={onDismiss}>
      <div className="preferences-body">
        <div className="history-actions">
          <button className="button subtle-button" type="button" disabled={busy} onClick={() => { void load(); }}>새로 읽기</button>
          <button className="button subtle-button danger-text" type="button" disabled={busy || entries.length === 0} onClick={() => setConfirmation({ id: null })}>전체 삭제</button>
        </div>
        {!busy && entries.length === 0 && <p className="muted">저장된 실행 이력이 없습니다.</p>}
        {confirmation && (
          <div className="settings-confirm">
            <p>{confirmation.id === null ? "실행 이력 전체를 삭제하시겠습니까?" : "이 실행 이력을 삭제하시겠습니까?"}</p>
            <button className="button subtle-button" type="button" disabled={busy} onClick={() => setConfirmation(null)}>취소</button>
            <button className="button danger-button" type="button" disabled={busy} onClick={() => { void load(confirmation); }}>삭제 확인</button>
          </div>
        )}
        {entries.length > 0 && (
          <ul className="settings-list history-list">
            {entries.map((entry) => (
              <li key={entry.id}>
                <div>
                  <time dateTime={new Date(entry.startedAtMs).toISOString()}>{new Date(entry.startedAtMs).toLocaleString("ko-KR")}</time>
                  <p><code data-http-method={entry.method}>{entry.method}</code> {entry.host ?? "—"} · {entry.status ?? (entry.errorKind && errorLabels[entry.errorKind])} · {entry.elapsedMs} ms</p>
                </div>
                {entry.requestId !== null && (
                  <button className="button subtle-button" type="button" disabled={busy} onClick={() => {
                    if (entry.requestId !== null && !onOpen(entry.requestId)) setError("관련 요청을 찾을 수 없습니다. 이력을 새로 읽어 주세요.");
                  }}>요청 열기</button>
                )}
                <button className="button subtle-button danger-text" type="button" disabled={busy} onClick={() => setConfirmation({ id: entry.id })}>삭제</button>
              </li>
            ))}
          </ul>
        )}
        {error && <p className="danger-text" role="alert">{error}</p>}
        <div className="dialog-actions"><button className="button subtle-button" type="button" disabled={busy} onClick={onDismiss}>닫기</button></div>
      </div>
    </WorkspaceDialog>
  );
}
