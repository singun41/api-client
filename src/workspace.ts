import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Assertion } from "./assertions";
import type { RequestDraft } from "./http";

export interface Definition {
  request: RequestDraft;
  tests: Assertion[];
}

export interface WorkspaceItem {
  id: number;
  parentId: number | null;
  kind: "collection" | "folder" | "request";
  name: string;
  revision: number;
  definition: Definition | null;
  /** 컬렉션 바로 아래 폴더에 지정한 환경입니다. */
  environmentId: number | null;
}

type Mutation =
  | { kind: "createCollection"; name: string }
  | { kind: "createFolder"; name: string; parentId: number }
  | { kind: "rename"; id: number; name: string }
  | { kind: "saveNew"; parentId: number; name: string; definition: Definition }
  | { kind: "updateRequest"; id: number; revision: number; name: string; definition: Definition }
  | { kind: "duplicate"; id: number }
  | { kind: "move"; id: number; parentId: number }
  | { kind: "reorder"; id: number; direction: "up" | "down" }
  | { kind: "delete"; id: number; descendants: number[] }
  | { kind: "setEnvironment"; id: number; environmentId: number | null };

interface MutationResult {
  affectedId: number | null;
  items: WorkspaceItem[];
}

function message(error: unknown) {
  return typeof error === "string" ? error : "컬렉션 저장소에 연결하지 못했습니다.";
}

export function useWorkspace() {
  const [items, setItems] = useState<WorkspaceItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const reload = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      setItems(await invoke<WorkspaceItem[]>("load_workspace"));
    } catch (error) {
      setError(message(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  // MCP로 AI가 컬렉션을 바꾸면 사이드바를 새로 읽습니다.
  useEffect(() => {
    const unlisten = listen("workspace-changed", () => { void reload(); });
    return () => { void unlisten.then((stop) => stop()); };
  }, [reload]);

  async function change(change: Mutation) {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await invoke<MutationResult>("change_workspace", { change });
      setItems(result.items);
      return result;
    } catch (error) {
      setError(message(error));
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return { items, busy, error, reload, change };
}

export function storageLabel(item: WorkspaceItem, items: WorkspaceItem[]) {
  const collection = items.find(({ id }) => id === item.parentId);
  return collection ? collection.name + " / " + item.name : item.name;
}

/** 컬렉션 바로 아래 폴더(최상위 폴더)인지 확인합니다. */
export function isTopLevelFolder(item: WorkspaceItem, items: WorkspaceItem[]) {
  return item.kind === "folder" && items.find(({ id }) => id === item.parentId)?.kind === "collection";
}

/** 항목이 속한 최상위 폴더를 찾습니다. 최상위 폴더 자신이면 그대로 돌려줍니다. */
export function topLevelFolder(id: number, items: WorkspaceItem[]) {
  let item = items.find((candidate) => candidate.id === id);
  while (item && !isTopLevelFolder(item, items)) {
    const parentId = item.parentId;
    item = parentId === null ? undefined : items.find((candidate) => candidate.id === parentId);
  }
  return item;
}
