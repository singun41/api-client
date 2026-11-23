import { useMemo, useState } from "react";
import { formatCurl } from "./curl";
import type { RequestDraft } from "./http";
import { WorkspaceDialog } from "./WorkspaceDialog";

export function CurlPreviewDialog({ request, onDismiss }: { request: RequestDraft; onDismiss: () => void }) {
  const { text, error } = useMemo(() => {
    try {
      return { text: formatCurl(request), error: "" };
    } catch (cause) {
      return { text: "", error: cause instanceof Error ? cause.message : "cURL 명령을 만들지 못했습니다." };
    }
  }, [request]);
  const [copying, setCopying] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    if (!text || copying) return;
    setCopying(true);
    setCopyStatus("idle");
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    } finally {
      setCopying(false);
    }
  }

  return (
    <WorkspaceDialog title="cURL 명령" wide onDismiss={onDismiss}>
      <div className="dialog-form">
        {error ? <p className="danger-text" role="alert">{error}</p> : (
          <>
            <textarea className="body-output" aria-label="cURL 명령" rows={7} readOnly spellCheck={false} value={text} />
            {/\{\{[\w.-]+\}\}/.test(text) && <p className="muted">명령의 변수 참조는 실행 전에 값을 채워 주세요.</p>}
          </>
        )}
        <p role="status" className={copyStatus === "failed" ? "danger-text" : undefined}>
          {copyStatus === "copied" && "cURL 명령을 복사했습니다."}
          {copyStatus === "failed" && "cURL 명령을 복사하지 못했습니다."}
        </p>
        <div className="dialog-actions">
          <button className="button subtle-button" type="button" onClick={onDismiss}>닫기</button>
          <button className="button secondary-button" type="button" disabled={!text || copying} onClick={() => { void copy(); }}>복사</button>
        </div>
      </div>
    </WorkspaceDialog>
  );
}
