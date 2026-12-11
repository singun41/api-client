import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Dropdown } from "./Dropdown";
import type { HttpMethod } from "./http";
import { storageLabel, type useWorkspace, type WorkspaceItem } from "./workspace";
import { WorkspaceDialog } from "./WorkspaceDialog";

type DraftItem = { id: string; name: string; method: HttpMethod };

const actionIcons = {
  addFolder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10v6M9 13h6" />,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  down: <path d="M12 5v14M6 13l6 6 6-6" />,
  delete: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />,
};

/** 문구 대신 아이콘만 보이는 관리 버튼입니다. 이름은 스크린 리더와 툴팁으로 전달합니다. */
function IconAction({ icon, label, danger, disabled, onClick }: {
  icon: keyof typeof actionIcons; label: string; danger?: boolean; disabled: boolean; onClick: () => void;
}) {
  return (
    <button type="button" className={"icon-action" + (danger ? " danger-text" : "")} aria-label={label} title={label}
      disabled={disabled} onClick={onClick}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {actionIcons[icon]}
      </svg>
    </button>
  );
}

// 저장소 ID는 AUTOINCREMENT라 재사용되지 않으므로, 삭제된 항목의 ID가 남아도 다른 항목에 영향을 주지 않습니다.
const collapsedStorageKey = "api-client.collapsed-tree-items";

function readCollapsed() {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(collapsedStorageKey) ?? "[]");
    if (Array.isArray(stored)) return new Set(stored.filter((id): id is number => Number.isInteger(id)));
  } catch (error) {
    console.error("접힌 컬렉션 목록을 읽지 못했습니다.", error);
  }
  return new Set<number>();
}

function storeCollapsed(ids: Set<number>) {
  try {
    window.localStorage.setItem(collapsedStorageKey, JSON.stringify([...ids]));
  } catch (error) {
    console.error("접힌 컬렉션 목록을 저장하지 못했습니다.", error);
  }
}

type EditorDialog =
  | { kind: "collection" }
  | { kind: "deleteDraft"; draft: DraftItem }
  | { kind: "folder" | "rename" | "move" | "delete" | "environment"; item: WorkspaceItem };

interface Props {
  workspace: ReturnType<typeof useWorkspace>;
  environments: { id: number; name: string }[];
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
  onEnvironmentAssigned: (collection: WorkspaceItem) => void;
}

export function WorkspaceSidebar({
  workspace, environments, drafts, selectedDraftId, selectedId, openedId, dirty, onSelect, onSelectId, onOpenDraft, onRemoveDraft,
  onRemoved, onEnvironmentAssigned,
}: Props) {
  const { items, busy, change, error, reload } = workspace;
  const [dialog, setDialog] = useState<EditorDialog | null>(null);
  const [name, setName] = useState("");
  const [destination, setDestination] = useState("");
  const [environmentChoice, setEnvironmentChoice] = useState<number | "">("");
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const revealed = useRef<{ openedId: number | null; selectedId: number | null }>({ openedId: null, selectedId: null });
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

  function updateCollapsed(update: (next: Set<number>) => void) {
    setCollapsed((current) => {
      const next = new Set(current);
      update(next);
      storeCollapsed(next);
      return next;
    });
  }

  function toggle(id: number) {
    updateCollapsed((next) => { if (!next.delete(id)) next.add(id); });
  }

  // 이력에서 요청을 열거나 새로 저장해 선택이 바뀌면, 그 항목이 보이도록 상위 컬렉션과 폴더를 펼칩니다.
  // 바뀐 항목만 펼칩니다. 그대로인 항목까지 펼치면, 열린 요청이 든 컬렉션을 접은 뒤
  // 다른 항목을 선택할 때 접은 컬렉션이 다시 펼쳐집니다.
  useEffect(() => {
    const previous = revealed.current;
    revealed.current = { openedId, selectedId };
    const changed = [
      openedId !== previous.openedId ? openedId : null,
      selectedId !== previous.selectedId ? selectedId : null,
    ];
    const ancestors: number[] = [];
    for (const id of changed) {
      let parentId = items.find((item) => item.id === id)?.parentId ?? null;
      while (parentId !== null) {
        ancestors.push(parentId);
        const current: number = parentId;
        parentId = items.find((item) => item.id === current)?.parentId ?? null;
      }
    }
    if (ancestors.some((id) => collapsed.has(id))) {
      updateCollapsed((next) => { for (const id of ancestors) next.delete(id); });
    }
  }, [openedId, selectedId]);

  function renderBranch(parentId: number | null): ReactNode {
    const branch = children.get(parentId);
    if (!branch) return null;
    return (
      <ul className="workspace-tree" id={parentId === null ? undefined : "tree-children-" + parentId}
        hidden={parentId !== null && collapsed.has(parentId)}>
        {branch.map((item) => {
          const container = item.kind !== "request";
          const count = children.get(item.id)?.length ?? 0;
          const expanded = !collapsed.has(item.id);
          const requests = container && !expanded ? descendants(item.id).filter(({ kind }) => kind === "request").length : 0;
          const environment = item.kind === "collection" ? environmentOf(item) : undefined;
          return (
            <li key={item.id}>
              <div className="tree-row">
                {container && (count > 0 ? (
                  <button
                    type="button"
                    className="tree-toggle"
                    aria-expanded={expanded}
                    aria-controls={"tree-children-" + item.id}
                    aria-label={item.name + (expanded ? " 접기" : " 펼치기")}
                    title={expanded ? "접기" : "펼치기"}
                    onClick={() => toggle(item.id)}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
                      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                  </button>
                ) : <span className="tree-toggle" aria-hidden="true" />)}
                <button
                  type="button"
                  aria-pressed={selectedId === item.id}
                  className="tree-item"
                  data-kind={item.kind}
                  onClick={() => onSelect(item)}
                >
                  {item.definition && <span className="tree-method" data-http-method={item.definition.request.method}>{item.definition.request.method}</span>}
                  <span>{item.name}</span>
                  {environment && (
                    <span className="tree-environment" role="img" aria-label={"환경 " + environment.name}
                      title={"‘" + environment.name + "’ 환경 지정됨. 선택하면 이 환경으로 전환합니다."}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6"
                        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M5 12.5l4.5 4.5L19 7.5" />
                      </svg>
                    </span>
                  )}
                  {container && !expanded && <span className="tree-count" aria-label={"요청 " + requests + "개"} title={"요청 " + requests + "개"}>{requests}</span>}
                </button>
              </div>
              {renderBranch(item.id)}
            </li>
          );
        })}
      </ul>
    );
  }

  // 삭제된 환경을 가리키는 지정은 저장소에서 비워지므로, 아직 다시 읽지 않았더라도 없는 환경은 표시하지 않습니다.
  function environmentOf(item: WorkspaceItem) {
    return item.environmentId === null ? undefined : environments.find(({ id }) => id === item.environmentId);
  }

  function open(next: EditorDialog) {
    setName(next.kind === "rename" ? next.item.name : "");
    setDestination("");
    setEnvironmentChoice(next.kind === "environment" ? environmentOf(next.item)?.id ?? "" : "");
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
    } else if (dialog.kind === "environment") {
      const result = await change({
        kind: "setEnvironment", id: dialog.item.id, environmentId: environmentChoice === "" ? null : environmentChoice,
      });
      const collection = result?.items.find(({ id }) => id === dialog.item.id);
      if (!collection) return;
      onEnvironmentAssigned(collection);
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
    collection: "컬렉션 추가", folder: "폴더 추가", rename: "이름 변경", move: "요청 이동", delete: "항목 삭제", environment: "컬렉션 환경 지정",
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
          <IconAction icon="delete" label="삭제" danger disabled={busy} onClick={() => open({ kind: "deleteDraft", draft: selectedDraft })} />
        </div>
      )}
      {selected && (
        <div className="sidebar-actions" data-kind={selected.kind} role="group" aria-label={selected.name + " 관리"}>
          {selected.kind === "collection" && (
            <IconAction icon="addFolder" label="폴더 추가" disabled={busy} onClick={() => open({ kind: "folder", item: selected })} />
          )}
          {selected.kind === "request" ? (
            <>
              <button type="button" disabled={busy} onClick={() => { void change({ kind: "duplicate", id: selected.id }); }}>복제</button>
              <button type="button" disabled={busy || destinations.length < 2} onClick={() => open({ kind: "move", item: selected })}>이동</button>
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => open({ kind: "rename", item: selected })}>이름 변경</button>
          )}
          {selected.kind === "collection" && (
            <button type="button" disabled={busy} onClick={() => open({ kind: "environment", item: selected })}>환경 지정</button>
          )}
          <IconAction icon="up" label="위로" disabled={busy || position < 1}
            onClick={() => { void change({ kind: "reorder", id: selected.id, direction: "up" }); }} />
          <IconAction icon="down" label="아래로" disabled={busy || position >= siblings.length - 1}
            onClick={() => { void change({ kind: "reorder", id: selected.id, direction: "down" }); }} />
          <IconAction icon="delete" label="삭제" danger disabled={busy} onClick={() => open({ kind: "delete", item: selected })} />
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
            ) : dialog.kind === "environment" ? (
              <>
                <p>‘{dialog.item.name}’ 컬렉션이나 그 안의 폴더·요청을 선택하면 지정한 환경이 활성 환경으로 선택됩니다.</p>
                <div className="dropdown-field">
                  <span>환경</span>
                  <Dropdown
                    autoFocus
                    label="컬렉션 환경"
                    value={environmentChoice}
                    options={[
                      { value: "", label: "지정 안 함" },
                      ...environments.map(({ id, name }) => ({ value: id, label: name })),
                    ]}
                    onChange={setEnvironmentChoice}
                  />
                </div>
                {environments.length === 0 && <p className="muted">‘환경 관리’에서 환경을 먼저 추가하세요.</p>}
              </>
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
