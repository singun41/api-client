import { useMemo, useState } from "react";
import { SensitiveValueError, formatCurl } from "./curl";
import type { RequestDraft } from "./http";
import { WorkspaceDialog } from "./WorkspaceDialog";

export function CurlPreviewDialog({ request, onDismiss }: { request: RequestDraft; onDismiss: () => void }) {
  const [allowSensitive, setAllowSensitive] = useState(false);
  const { text, error, sensitive } = useMemo(() => {
    try {
      return { text: formatCurl(request, { allowSensitive }), error: "", sensitive: false };
    } catch (cause) {
      return {
        text: "",
        error: cause instanceof Error ? cause.message : "cURL 명령을 만들지 못했습니다.",
        sensitive: cause instanceof SensitiveValueError,
      };
    }
  }, [request, allowSensitive]);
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
        {error ? (
          <>
            <p className="danger-text" role="alert">{error}</p>
            {sensitive && <p className="muted">값을 그대로 포함해 내보낼 수도 있습니다. 명령을 공유하거나 붙여넣는 곳에 민감값이 노출될 수 있습니다.</p>}
          </>
        ) : (
          <>
            <textarea className="body-output" aria-label="cURL 명령" rows={7} readOnly spellCheck={false} value={text} />
            {allowSensitive && <p className="danger-text">이 명령에는 민감값이 그대로 들어 있습니다. 공유하지 않도록 주의하세요.</p>}
            {/\{\{[\w.-]+\}\}/.test(text) && <p className="muted">명령의 변수 참조는 실행 전에 값을 채워 주세요.</p>}
          </>
        )}
        <p role="status" className={copyStatus === "failed" ? "danger-text" : undefined}>
          {copyStatus === "copied" && "cURL 명령을 복사했습니다."}
          {copyStatus === "failed" && "cURL 명령을 복사하지 못했습니다."}
        </p>
        <div className="dialog-actions">
          <button className="button subtle-button" type="button" onClick={onDismiss}>닫기</button>
          {sensitive && <button className="button danger-button" type="button" onClick={() => setAllowSensitive(true)}>민감값 포함해 내보내기</button>}
          <button className="button secondary-button" type="button" disabled={!text || copying} onClick={() => { void copy(); }}>복사</button>
        </div>
      </div>
    </WorkspaceDialog>
  );
}
