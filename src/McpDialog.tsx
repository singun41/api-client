import { useEffect, useId, useState, type FormEvent } from "react";
import type { HttpMethod } from "./http";
import {
  claudeCodeCommand, claudeDesktopConfig, mcpEndpoint, mcpJsonConfig, mcpMethods, useMcpSettings,
  type AllowedHost, type McpSettings,
} from "./mcp";
import { WorkspaceDialog } from "./WorkspaceDialog";

type Mcp = ReturnType<typeof useMcpSettings>;

export function McpDialog({ onDismiss }: { onDismiss: () => void }) {
  const mcp = useMcpSettings();
  const { settings, busy, error, sync } = mcp;
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();

  return (
    <WorkspaceDialog
      title="AI 연결 (MCP)" wide busy={busy} onDismiss={onDismiss}
      headingAction={
        <button className="button secondary-button" type="button" aria-expanded={helpOpen} aria-controls={helpId}
          onClick={() => setHelpOpen((open) => !open)}>
          도움말
        </button>
      }
    >
      <div className="preferences-body">
        <section id={helpId} className="environment-help" hidden={!helpOpen} aria-labelledby={helpId + "-title"}>
          <h3 id={helpId + "-title"}>AI가 이 앱으로 API를 호출하게 하기</h3>
          <p>
            MCP 서버를 켜면 Claude Code 같은 AI 클라이언트가 저장된 컬렉션을 읽고, 환경 변수를 적용해 요청을 보내고, 검증 결과를 받을 수 있습니다.
            서버는 이 컴퓨터(<code>127.0.0.1</code>)에서만 열리며, 앱이 켜져 있는 동안만 동작합니다.
          </p>
          <ol>
            <li><strong>MCP 서버 사용</strong>을 켜면 접속 토큰이 발급됩니다. 토큰은 발급 직후에만 볼 수 있습니다.</li>
            <li>
              Claude Code는 표시된 명령을 복사해 터미널에서 실행합니다. <strong>JSON 설정 복사</strong>는 <code>.mcp.json</code>처럼
              HTTP 서버 주소와 헤더를 지원하는 클라이언트용입니다. Claude Desktop은 아래 방법을 사용하세요.
            </li>
            <li>AI가 호출할 호스트를 <strong>허용 호스트</strong>에 추가하고 호스트마다 허용할 메서드를 고릅니다. 목록에 없는 요청은 보내지 않습니다.</li>
          </ol>
          <p>
            비밀 변수의 값은 AI에게 전달되지 않습니다. 다만 API 응답 본문과 헤더는 그대로 전달되므로, 민감한 값을 돌려주는 API는 허용하지 마세요.
          </p>
          <h4>Claude Desktop에서 사용하기</h4>
          <p>
            Claude Desktop의 설정 파일은 로컬 프로그램 방식의 MCP 서버를 실행합니다. <code>mcp-remote</code>를 중계 프로그램으로 실행해
            이 앱의 서버에 연결합니다. Node.js가 설치되어 있어야 합니다.
          </p>
          <ol>
            <li>
              Claude Desktop의 설정 파일 <code>claude_desktop_config.json</code>을 백업한 뒤, <code>mcpServers</code> 안에 아래 항목을
              추가하고 토큰 자리에 발급받은 토큰을 넣습니다.
              <ul>
                <li>macOS: <code>~/Library/Application Support/Claude/</code></li>
                <li>Windows: <code>%APPDATA%\Claude\</code></li>
              </ul>
            </li>
            <li>Claude Desktop을 창만 닫지 말고 완전히 종료했다가 다시 엽니다.</li>
          </ol>
          <pre className="mcp-command">{claudeDesktopConfig(settings?.port ?? 47823, "<발급받은 토큰>")}</pre>
          <p>
            Claude Desktop이 <code>npx</code>를 찾지 못하면 터미널에서 확인한 <code>npx</code>의 절대 경로를 <code>command</code>에 넣으세요.
            macOS는 <code>which npx</code>, Windows는 <code>where npx</code>로 확인할 수 있습니다.
            토큰은 설정 파일에 그대로 저장되며, 이 앱이 켜져 있을 때만 연결됩니다.
          </p>
        </section>
        {settings && <McpSettingsBody settings={settings} mcp={mcp} />}
        {!settings && !error && <p className="muted" role="status">설정을 읽는 중…</p>}
        {error && <p className="danger-text" role="alert">{error}</p>}
        <div className="dialog-actions">
          {!settings && <button className="button subtle-button" type="button" disabled={busy} onClick={() => { void sync(); }}>다시 읽기</button>}
          <button className="button subtle-button" type="button" disabled={busy} onClick={onDismiss}>닫기</button>
        </div>
      </div>
    </WorkspaceDialog>
  );
}

function McpSettingsBody({ settings, mcp }: { settings: McpSettings; mcp: Mcp }) {
  const { busy, sync, issuedToken } = mcp;
  const [port, setPort] = useState(String(settings.port));
  const [editing, setEditing] = useState<AllowedHost | "new" | null>(null);
  const [deletion, setDeletion] = useState<AllowedHost | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const { status } = settings;

  useEffect(() => { setPort(String(settings.port)); }, [settings.port]);

  const portNumber = Number(port);
  const portValid = Number.isInteger(portNumber) && portNumber >= 1024 && portNumber <= 65535;

  return (
    <>
      <div className="mcp-status-row">
        <label className="checkbox-label">
          <input type="checkbox" checked={settings.enabled} disabled={busy}
            onChange={(event) => { void sync({ kind: "setEnabled", enabled: event.target.checked }); }} />
          MCP 서버 사용
        </label>
        <span className="mcp-status" data-state={status.state} role="status">
          {status.state === "running" && <>실행 중 · <code>{mcpEndpoint(status.port)}</code></>}
          {status.state === "stopped" && "꺼짐"}
          {status.state === "failed" && "오류"}
        </span>
      </div>
      {status.state === "failed" && <p className="danger-text" role="alert">{status.message}</p>}

      <form className="settings-row" onSubmit={(event) => {
        event.preventDefault();
        if (portValid && portNumber !== settings.port) void sync({ kind: "setPort", port: portNumber });
      }}>
        <label>
          포트
          <input inputMode="numeric" value={port} aria-invalid={!portValid}
            onChange={(event) => setPort(event.target.value.replace(/\D/g, ""))} />
        </label>
        <button className="button subtle-button" type="submit" disabled={busy || !portValid || portNumber === settings.port}>포트 저장</button>
      </form>
      {!portValid && <p className="muted">1024~65535 사이의 포트를 입력하세요.</p>}

      <label className="checkbox-label">
        <input type="checkbox" checked={settings.allowSave} disabled={busy}
          onChange={(event) => { void sync({ kind: "setAllowSave", allowSave: event.target.checked }); }} />
        AI의 요청 저장 허용
      </label>
      <p className="muted">
        켜면 AI가 컬렉션·폴더를 만들고 요청을 새로 저장하거나 고칠 수 있습니다. 삭제는 할 수 없으며,
        인증값과 민감 헤더는 비밀 변수 참조로만 저장됩니다.
      </p>

      <div className="field-toolbar">
        <strong>접속 토큰</strong>
        <button className="button subtle-button" type="button" disabled={busy}
          onClick={() => settings.hasToken ? setConfirmRotate(true) : void sync({ kind: "regenerateToken" })}>
          {settings.hasToken ? "토큰 재발급" : "토큰 발급"}
        </button>
      </div>
      {confirmRotate && (
        <div className="settings-confirm">
          <p>새 토큰을 발급하면 기존 토큰으로 연결한 AI 클라이언트는 더 이상 접속할 수 없습니다. 계속하시겠습니까?</p>
          <button className="button subtle-button" type="button" disabled={busy} onClick={() => setConfirmRotate(false)}>취소</button>
          <button className="button danger-button" type="button" disabled={busy} onClick={() => {
            void sync({ kind: "regenerateToken" }).then((next) => { if (next) setConfirmRotate(false); });
          }}>재발급</button>
        </div>
      )}
      {issuedToken ? (
        <ConnectionInfo port={settings.port} token={issuedToken} />
      ) : (
        <p className="muted">
          {settings.hasToken
            ? "토큰은 발급 직후에만 표시됩니다. 분실했다면 재발급하세요."
            : "MCP 서버를 켜면 토큰이 발급됩니다."}
        </p>
      )}

      <div className="field-toolbar">
        <strong>허용 호스트</strong>
        <button className="button secondary-button" type="button" disabled={busy}
          onClick={() => { setDeletion(null); setEditing("new"); }}>호스트 추가</button>
      </div>
      <p className="muted">
        AI는 목록에 있는 호스트로, 호스트마다 고른 메서드로만 요청을 보낼 수 있습니다. 포트를 생략하면 기본 포트(80/443)만 허용하고,
        {" "}<code>*.example.com</code>은 하위 도메인만 허용합니다.
      </p>
      {settings.allowedHosts.length === 0 && <p className="body-note">허용한 호스트가 없어 AI가 HTTP 요청을 보낼 수 없습니다.</p>}
      {settings.allowedHosts.length > 0 && (
        <ul className="settings-list">
          {settings.allowedHosts.map((host) => (
            <li key={host.id}>
              <div><code>{host.pattern}</code> <span className="mcp-methods">{host.methods.map((method) => (
                <code key={method} data-http-method={method}>{method}</code>
              ))}</span></div>
              <button className="button subtle-button" type="button" disabled={busy} aria-label={host.pattern + " 편집"}
                onClick={() => { setDeletion(null); setEditing(host); }}>편집</button>
              <button className="button subtle-button danger-text" type="button" disabled={busy} aria-label={host.pattern + " 삭제"}
                onClick={() => { setEditing(null); setDeletion(host); }}>삭제</button>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <HostEditor key={editing === "new" ? ":" : editing.id} original={editing === "new" ? null : editing} mcp={mcp}
          onDone={() => setEditing(null)} />
      )}
      {deletion && (
        <div className="settings-confirm">
          <p>‘{deletion.pattern}’를 허용 목록에서 삭제하시겠습니까?</p>
          <button className="button subtle-button" type="button" disabled={busy} onClick={() => setDeletion(null)}>취소</button>
          <button className="button danger-button" type="button" disabled={busy} onClick={() => {
            void sync({ kind: "deleteHost", id: deletion.id }).then((next) => { if (next) setDeletion(null); });
          }}>삭제 확인</button>
        </div>
      )}
    </>
  );
}

function ConnectionInfo({ port, token }: { port: number; token: string }) {
  const [copied, setCopied] = useState<"command" | "json" | null>(null);
  const [copyError, setCopyError] = useState(false);
  const command = claudeCodeCommand(port, token);

  async function copy(kind: "command" | "json") {
    try {
      await navigator.clipboard.writeText(kind === "command" ? command : mcpJsonConfig(port, token));
      setCopied(kind);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }

  return (
    <div className="mcp-connection">
      <p className="body-note">새 토큰입니다. 이 창을 닫으면 다시 볼 수 없으니 지금 복사해 등록하세요.</p>
      <span className="muted">Claude Code 등록 명령</span>
      <pre className="mcp-command">{command}</pre>
      <div className="dialog-actions">
        <button className="button subtle-button" type="button" onClick={() => { void copy("json"); }}>
          {copied === "json" ? "JSON 복사됨" : "JSON 설정 복사"}
        </button>
        <button className="button secondary-button" type="button" onClick={() => { void copy("command"); }}>
          {copied === "command" ? "명령 복사됨" : "명령 복사"}
        </button>
      </div>
      {copyError && <p className="danger-text" role="alert">클립보드에 복사하지 못했습니다. 직접 선택해 복사하세요.</p>}
    </div>
  );
}

function HostEditor({ original, mcp, onDone }: { original: AllowedHost | null; mcp: Mcp; onDone: () => void }) {
  const { busy, sync } = mcp;
  const [pattern, setPattern] = useState(original?.pattern ?? "");
  const [selected, setSelected] = useState<HttpMethod[]>(original?.methods ?? ["GET"]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !pattern.trim() || selected.length === 0) return;
    const next = await sync({ kind: "saveHost", id: original?.id ?? null, pattern, methods: selected });
    if (next) onDone();
  }

  return (
    <form className="variable-editor" onSubmit={save}>
      <label>
        호스트
        <input required value={pattern} placeholder="localhost:3000" autoComplete="off" spellCheck={false} autoCapitalize="none"
          onChange={(event) => setPattern(event.target.value)} />
      </label>
      <fieldset className="mcp-method-options">
        <legend>허용 메서드</legend>
        {mcpMethods.map((method) => (
          <label key={method} className="checkbox-label">
            <input type="checkbox" checked={selected.includes(method)} onChange={(event) => {
              setSelected((current) => event.target.checked
                ? mcpMethods.filter((item) => item === method || current.includes(item))
                : current.filter((item) => item !== method));
            }} />
            <code data-http-method={method}>{method}</code>
          </label>
        ))}
      </fieldset>
      {selected.length === 0 && <p className="muted">메서드를 하나 이상 선택하세요.</p>}
      <div className="dialog-actions">
        <button className="button subtle-button" type="button" disabled={busy} onClick={onDone}>취소</button>
        <button className="button secondary-button" type="submit" disabled={busy || selected.length === 0}>호스트 저장</button>
      </div>
    </form>
  );
}
