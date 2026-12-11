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
  /** 컬렉션에 지정한 환경입니다. 폴더와 요청은 항상 null입니다. */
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

/** 항목이 속한 컬렉션을 찾습니다. 컬렉션 자신이면 그대로 돌려줍니다. */
export function collectionOf(id: number, items: WorkspaceItem[]) {
  let item = items.find((candidate) => candidate.id === id);
  while (item && item.kind !== "collection") {
    const parentId = item.parentId;
    item = parentId === null ? undefined : items.find((candidate) => candidate.id === parentId);
  }
  return item;
}
