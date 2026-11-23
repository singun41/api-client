import { useState, type FormEvent, type ReactNode } from "react";
import { Dropdown } from "./Dropdown";
import type { HttpMethod } from "./http";
import { storageLabel, type useWorkspace, type WorkspaceItem } from "./workspace";
import { WorkspaceDialog } from "./WorkspaceDialog";

type DraftItem = { id: string; name: string; method: HttpMethod };

type EditorDialog =
  | { kind: "collection" }
  | { kind: "deleteDraft"; draft: DraftItem }
  | { kind: "folder" | "rename" | "move" | "delete"; item: WorkspaceItem };

interface Props {
  workspace: ReturnType<typeof useWorkspace>;
  drafts: DraftItem[];
  selectedDraftId: string | null;
  selectedId: number | null;
  openedId: number | null;
  dirty: boolean;
  onSelect: (item: WorkspaceItem) => void;
  onSelectId: (id: number | null) => void;
  onOpenDraft: (id: string) => void;
  onRemoveDraft: (id: string) => void;
  onRemoved: (ids: number[]) => void;
}

export function WorkspaceSidebar({
  workspace, drafts, selectedDraftId, selectedId, openedId, dirty, onSelect, onSelectId, onOpenDraft, onRemoveDraft, onRemoved,
}: Props) {
  const { items, busy, change, error, reload } = workspace;
  const [dialog, setDialog] = useState<EditorDialog | null>(null);
  const [name, setName] = useState("");
  const [destination, setDestination] = useState("");
  const children = new Map<number | null, WorkspaceItem[]>();
  for (const item of items) {
    const siblings = children.get(item.parentId) ?? [];
    siblings.push(item);
    children.set(item.parentId, siblings);
  }

  const selected = items.find(({ id }) => id === selectedId);
  const selectedDraft = drafts.find(({ id }) => id === selectedDraftId);
  const siblings = selected ? children.get(selected.parentId) ?? [] : [];
  const position = siblings.findIndex(({ id }) => id === selectedId);
  const destinations = items.filter((item) => item.kind !== "request");

  function renderBranch(parentId: number | null): ReactNode {
    const branch = children.get(parentId);
    if (!branch) return null;
    return (
      <ul className="workspace-tree">
        {branch.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              aria-pressed={selectedId === item.id}
              className="tree-item"
              data-kind={item.kind}
              onClick={() => onSelect(item)}
            >
              {item.definition && <span className="tree-method" data-http-method={item.definition.request.method}>{item.definition.request.method}</span>}
              <span>{item.name}</span>
            </button>
            {renderBranch(item.id)}
          </li>
        ))}
      </ul>
    );
  }

  function open(next: EditorDialog) {
    setName(next.kind === "rename" ? next.item.name : "");
    setDestination("");
    setDialog(next);
  }

  function descendants(id: number): WorkspaceItem[] {
    return (children.get(id) ?? []).flatMap((item) => [item, ...descendants(item.id)]);
  }

  const deletionItems = dialog?.kind === "delete" ? descendants(dialog.item.id) : [];
  const deleting = dialog?.kind === "delete" || dialog?.kind === "deleteDraft";
  const deletesOpen = dialog?.kind === "delete"
    && (dialog.item.id === openedId || deletionItems.some(({ id }) => id === openedId));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dialog || busy) return;

    if (dialog.kind === "deleteDraft") {
      onRemoveDraft(dialog.draft.id);
    } else if (dialog.kind === "delete") {
      const deleted = deletionItems.map(({ id }) => id);
      const result = await change({ kind: "delete", id: dialog.item.id, descendants: deleted });
      if (!result) return;
      onRemoved([dialog.item.id, ...deleted]);
      onSelectId(dialog.item.parentId);
    } else if (dialog.kind === "move") {
      if (!destination) return;
      if (!await change({ kind: "move", id: dialog.item.id, parentId: Number(destination) })) return;
    } else {
      if (!name.trim()) return;
      const result = await change(dialog.kind === "collection"
        ? { kind: "createCollection", name }
        : dialog.kind === "folder"
          ? { kind: "createFolder", parentId: dialog.item.id, name }
          : { kind: "rename", id: dialog.item.id, name });
      if (!result) return;
      onSelectId(result.affectedId);
    }
    setDialog(null);
  }

  const titles = {
    collection: "컬렉션 추가", folder: "폴더 추가", rename: "이름 변경", move: "요청 이동", delete: "항목 삭제",
    deleteDraft: "임시 요청 삭제",
  };

  return (
    <aside className="workspace-sidebar" aria-label="컬렉션">
      <div className="sidebar-heading">
        <h2>컬렉션</h2>
        <button className="button secondary-button" type="button" aria-label="컬렉션 추가" disabled={busy} onClick={() => open({ kind: "collection" })}>
          추가
        </button>
      </div>
      <div className="sidebar-tree">
        {drafts.length > 0 && (
          <section className="sidebar-drafts" aria-labelledby="drafts-heading">
            <h3 id="drafts-heading">임시 요청</h3>
            <ul className="workspace-tree">
              {drafts.map((draft) => (
                <li key={draft.id}>
                  <button className="tree-item" type="button" data-kind="draft" aria-pressed={selectedDraftId === draft.id}
                    onClick={() => onOpenDraft(draft.id)}>
                    <span className="tree-method" data-http-method={draft.method}>{draft.method}</span>
                    <span>{draft.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {renderBranch(null)}
        {items.length === 0 && !busy && !error && <p className="muted">저장된 컬렉션이 없습니다.</p>}
      </div>

      {selectedDraft && (
        <div className="sidebar-actions" data-kind="draft" role="group" aria-label={selectedDraft.name + " 관리"}>
          <button type="button" className="danger-text" disabled={busy} onClick={() => open({ kind: "deleteDraft", draft: selectedDraft })}>삭제</button>
        </div>
      )}
      {selected && (
        <div className="sidebar-actions" data-kind={selected.kind} role="group" aria-label={selected.name + " 관리"}>
          {selected.kind === "collection" && (
            <button type="button" disabled={busy} onClick={() => open({ kind: "folder", item: selected })}>폴더 추가</button>
          )}
          {selected.kind === "request" ? (
            <>
              <button type="button" disabled={busy} onClick={() => { void change({ kind: "duplicate", id: selected.id }); }}>복제</button>
              <button type="button" disabled={busy || destinations.length < 2} onClick={() => open({ kind: "move", item: selected })}>이동</button>
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => open({ kind: "rename", item: selected })}>이름 변경</button>
          )}
          <button type="button" disabled={busy || position < 1} onClick={() => { void change({ kind: "reorder", id: selected.id, direction: "up" }); }}>위로</button>
          <button type="button" disabled={busy || position >= siblings.length - 1} onClick={() => { void change({ kind: "reorder", id: selected.id, direction: "down" }); }}>아래로</button>
          <button type="button" className="danger-text" disabled={busy} onClick={() => open({ kind: "delete", item: selected })}>삭제</button>
        </div>
      )}
      {error && !dialog && (
        <div className="sidebar-error">
          <p role="alert">{error}</p>
          <button className="button subtle-button" type="button" disabled={busy} onClick={() => { void reload(); }}>다시 읽기</button>
        </div>
      )}

      {dialog && (
        <WorkspaceDialog title={titles[dialog.kind]} busy={busy} onDismiss={() => setDialog(null)}>
          <form className="dialog-form" onSubmit={submit}>
            {dialog.kind === "deleteDraft" ? (
              <p>‘{dialog.draft.name}’ 임시 요청을 삭제하시겠습니까?</p>
            ) : dialog.kind === "delete" ? (
              <>
                <p>‘{dialog.item.name}’ 항목을 삭제하시겠습니까?</p>
                {deletionItems.length > 0 && (
                  <p>하위 폴더 {deletionItems.filter(({ kind }) => kind === "folder").length}개와 요청 {deletionItems.filter(({ kind }) => kind === "request").length}개도 삭제됩니다.</p>
                )}
                {deletesOpen && dirty && <p>편집 중인 변경 사항도 삭제됩니다.</p>}
              </>
            ) : dialog.kind === "move" ? (
              <div className="dropdown-field">
                <span>새 저장 위치</span>
                <Dropdown
                  autoFocus
                  required
                  label="새 저장 위치"
                  placeholder="위치 선택"
                  value={destination}
                  options={destinations.filter(({ id }) => id !== dialog.item.parentId).map((item) => ({
                    value: String(item.id), label: storageLabel(item, items),
                  }))}
                  onChange={setDestination}
                />
              </div>
            ) : (
              <label>
                이름
                <input autoFocus required value={name} onChange={(event) => setName(event.target.value)} />
              </label>
            )}
            {error && <p className="danger-text" role="alert">{error}</p>}
            <div className="dialog-actions">
              <button className="button subtle-button" type="button" autoFocus={deleting} disabled={busy} onClick={() => setDialog(null)}>취소</button>
              <button className={deleting ? "button danger-button" : "button send-button"} type="submit" disabled={busy || (dialog.kind === "move" && !destination)}>
                {deleting ? "삭제 확인" : dialog.kind === "move" ? "이동 확인" : "저장"}
              </button>
            </div>
          </form>
        </WorkspaceDialog>
      )}
    </aside>
  );
}
