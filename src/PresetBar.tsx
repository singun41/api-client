import { useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Dropdown } from "./Dropdown";
import type { Preset, PresetValues, usePresets } from "./presets";
import { WorkspaceDialog } from "./WorkspaceDialog";

type Dialog = { kind: "save" } | { kind: "delete"; preset: Preset };

interface Props {
  store: ReturnType<typeof usePresets>;
  /** 저장된 요청을 열었을 때만 값을 보관할 수 있습니다. */
  available: boolean;
  /** 편집기의 현재 값과 같은 보관 값입니다. */
  matched: Preset | undefined;
  current: PresetValues;
  onApply: (preset: Preset) => void;
}

function summary({ query, body }: PresetValues) {
  const parts = query.filter(({ enabled, name }) => enabled && name.trim()).map(({ name, value }) => name + "=" + value);
  if (body.kind === "form") parts.push("본문 폼 " + body.fields.filter(({ enabled }) => enabled).length + "개");
  if (body.kind === "json" || body.kind === "text") {
    const text = body.text.replace(/\s+/g, " ").trim();
    parts.push((body.kind === "json" ? "JSON 본문 " : "텍스트 본문 ") + (text.length > 80 ? text.slice(0, 80) + "…" : text || "(비어 있음)"));
  }
  return parts.join(", ") || "쿼리·본문 없음";
}

export function PresetBar({ store, available, matched, current, onApply }: Props) {
  const { presets, busy, error, save, remove } = store;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [name, setName] = useState("");
  const existing = presets.find((preset) => preset.name === name.trim());

  function openSave() {
    setName(matched?.name ?? "");
    setDialog({ kind: "save" });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // 요청 편집 폼 안에 렌더링되므로, 제출이 바깥 폼의 전송으로 이어지지 않게 막습니다.
    event.stopPropagation();
    if (!dialog || busy) return;
    if (dialog.kind === "save") {
      if (!name.trim() || !await save(name, current)) return;
    } else if (!await remove(dialog.preset.id)) {
      return;
    }
    setDialog(null);
  }

  return (
    <div className="preset-bar" role="group" aria-label="저장된 값">
      <span className="preset-label">저장된 값</span>
      <Dropdown
        className="preset-select"
        label="저장된 값 불러오기"
        placeholder={!available ? "요청을 저장하면 사용할 수 있습니다" : presets.length ? "불러올 값 선택" : "저장된 값 없음"}
        disabled={!available || busy}
        value={matched?.id}
        options={presets.map(({ id, name }) => ({ value: id, label: name }))}
        onChange={(id) => {
          const preset = presets.find((candidate) => candidate.id === id);
          if (preset) onApply(preset);
        }}
      />
      <button className="button subtle-button" type="button" disabled={!available || busy}
        title="현재 쿼리 파라미터와 본문 값을 이름 붙여 저장합니다." onClick={openSave}>값 저장</button>
      <button className="button subtle-button" type="button" disabled={!available || busy || !matched}
        title={matched ? "‘" + matched.name + "’ 값을 삭제합니다." : "삭제하려면 저장된 값을 불러오세요."}
        onClick={() => { if (matched) setDialog({ kind: "delete", preset: matched }); }}>삭제</button>
      {error && !dialog && <p className="danger-text preset-error" role="alert">{error}</p>}

      {dialog && createPortal(
        <WorkspaceDialog title={dialog.kind === "save" ? "값 저장" : "저장된 값 삭제"} busy={busy} onDismiss={() => setDialog(null)}>
          <form className="dialog-form" onSubmit={submit}>
            {dialog.kind === "save" ? (
              <>
                <p className="muted">현재 쿼리 파라미터와 본문 값을 이 요청에 보관합니다. 헤더와 인증은 저장하지 않습니다.</p>
                <p className="preset-summary">{summary(current)}</p>
                <label>
                  이름
                  <input autoFocus required value={name} placeholder="예: 서울 강남구 역삼동" onChange={(event) => setName(event.target.value)} />
                </label>
                {existing && <p className="muted">‘{existing.name}’에 저장된 값을 현재 값으로 덮어씁니다.</p>}
              </>
            ) : (
              <>
                <p>‘{dialog.preset.name}’ 값을 삭제하시겠습니까?</p>
                <p className="preset-summary">{summary(dialog.preset.values)}</p>
              </>
            )}
            {error && <p className="danger-text" role="alert">{error}</p>}
            <div className="dialog-actions">
              <button className="button subtle-button" type="button" autoFocus={dialog.kind === "delete"} disabled={busy}
                onClick={() => setDialog(null)}>취소</button>
              <button className={dialog.kind === "delete" ? "button danger-button" : "button send-button"} type="submit"
                disabled={busy || (dialog.kind === "save" && !name.trim())}>
                {dialog.kind === "delete" ? "삭제 확인" : existing ? "덮어쓰기" : "저장"}
              </button>
            </div>
          </form>
        </WorkspaceDialog>,
        document.body,
      )}
    </div>
  );
}
