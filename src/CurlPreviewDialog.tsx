import { useEffect, useMemo, useState } from "react";
import { SensitiveValueError, formatCurl, hasVariables } from "./curl";
import { resolveRequest, type RequestDraft } from "./http";
import { WorkspaceDialog } from "./WorkspaceDialog";

export type ValueMode = "variables" | "values";

/** 내보낼 때 변수 참조(비밀 변수 이름)만 남길지, 실제 값을 채울지 고릅니다. */
export function ValueModeToggle({ mode, onChange, disabled, labels = ["변수로 내보내기", "실제 값으로 내보내기"] }: {
  mode: ValueMode; onChange: (mode: ValueMode) => void; disabled?: boolean; labels?: [string, string];
}) {
  return (
    <div className="view-options" role="group" aria-label="변수 내보내기 방식">
      <button type="button" aria-pressed={mode === "variables"} disabled={disabled} onClick={() => onChange("variables")}>{labels[0]}</button>
      <button type="button" aria-pressed={mode === "values"} disabled={disabled} onClick={() => onChange("values")}>{labels[1]}</button>
    </div>
  );
}

export const realValueWarning = (environmentName: string | undefined) =>
  (environmentName ? `‘${environmentName}’ 환경의 ` : "") + "실제 값(비밀 변수 포함)이 들어 있습니다. 공유하지 않도록 주의하세요.";

type Result = { text: string; error: string; sensitive: boolean };

function build(request: RequestDraft, allowSensitive: boolean): Result {
  try {
    return { text: formatCurl(request, { allowSensitive }), error: "", sensitive: false };
  } catch (cause) {
    return {
      text: "",
      error: cause instanceof Error ? cause.message : "cURL 명령을 만들지 못했습니다.",
      sensitive: cause instanceof SensitiveValueError,
    };
  }
}

interface Props {
  request: RequestDraft;
  environment: { id: number; name: string } | null;
  onDismiss: () => void;
}

export function CurlPreviewDialog({ request, environment, onDismiss }: Props) {
  const variables = useMemo(() => hasVariables(request), [request]);
  const [mode, setMode] = useState<ValueMode>("variables");
  const [allowSensitive, setAllowSensitive] = useState(false);
  const referenceResult = useMemo(() => build(request, allowSensitive), [request, allowSensitive]);
  const [valueResult, setValueResult] = useState<Result | null>(null);
  const environmentId = environment?.id ?? null;

  useEffect(() => {
    if (mode !== "values") return;
    let current = true;
    setValueResult(null);
    resolveRequest(request, environmentId).then(
      // 사용자가 실제 값을 고른 것이므로 민감값 검사는 건너뜁니다.
      resolved => { if (current) setValueResult(build(resolved, true)); },
      (cause: unknown) => {
        if (current) setValueResult({ text: "", error: cause instanceof Error ? cause.message : "변수 값을 채우지 못했습니다.", sensitive: false });
      },
    );
    return () => { current = false; };
  }, [mode, request, environmentId]);

  const loading = mode === "values" && valueResult === null;
  const { text, error, sensitive } = mode === "values" ? valueResult ?? { text: "", error: "", sensitive: false } : referenceResult;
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
        {variables && <ValueModeToggle mode={mode} onChange={next => { setMode(next); setCopyStatus("idle"); }} />}
        {loading ? <p className="muted" role="status">변수 값을 채우는 중입니다.</p> : error ? (
          <>
            <p className="danger-text" role="alert">{error}</p>
            {sensitive && <p className="muted">값을 그대로 포함해 내보낼 수도 있습니다. 명령을 공유하거나 붙여넣는 곳에 민감값이 노출될 수 있습니다.</p>}
          </>
        ) : (
          <>
            <textarea className="body-output" aria-label="cURL 명령" rows={7} readOnly spellCheck={false} value={text} />
            {mode === "values" && <p className="danger-text">이 명령에는 {realValueWarning(environment?.name)}</p>}
            {mode === "variables" && allowSensitive && <p className="danger-text">이 명령에는 민감값이 그대로 들어 있습니다. 공유하지 않도록 주의하세요.</p>}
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
