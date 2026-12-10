import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RequestBody, RequestField } from "./http";

/** 저장된 요청에 이름 붙여 보관하는 쿼리 파라미터와 본문 값입니다. */
export interface PresetValues {
  query: RequestField[];
  body: RequestBody;
}

export interface Preset {
  id: number;
  name: string;
  values: PresetValues;
}

type Change =
  | { kind: "save"; requestId: number; name: string; values: PresetValues }
  | { kind: "delete"; requestId: number; id: number };

interface ChangeResult {
  presets: Preset[];
  affectedId: number | null;
}

function message(error: unknown) {
  return typeof error === "string" ? error : "저장된 값을 읽거나 쓰지 못했습니다.";
}

/** 필드의 키 순서와 상관없이 두 값이 같은지 비교할 수 있는 문자열입니다. */
export function presetSignature({ query, body }: PresetValues) {
  const fields = (rows: RequestField[]) => rows.map(({ enabled, name, value, encoded }) => [enabled, name, value, encoded ?? null]);
  const bodyValue = body.kind === "form" ? fields(body.fields) : "text" in body ? body.text : null;
  return JSON.stringify([fields(query), body.kind, bodyValue]);
}

export function usePresets(requestId: number | null) {
  const [presets, setPresets] = useState<Preset[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // 요청을 바꾼 뒤 늦게 도착한 이전 요청의 결과는 버립니다.
  const current = useRef(requestId);
  current.current = requestId;

  const reload = useCallback(async () => {
    setPresets([]);
    setError("");
    if (requestId === null) return;
    try {
      const loaded = await invoke<Preset[]>("load_presets", { requestId });
      if (current.current === requestId) setPresets(loaded);
    } catch (error) {
      if (current.current === requestId) setError(message(error));
    }
  }, [requestId]);

  useEffect(() => { void reload(); }, [reload]);

  async function change(change: Change) {
    if (busy) return null;
    setBusy(true);
    setError("");
    try {
      const result = await invoke<ChangeResult>("change_presets", { change });
      if (current.current === change.requestId) setPresets(result.presets);
      return result;
    } catch (error) {
      if (current.current === change.requestId) setError(message(error));
      return null;
    } finally {
      setBusy(false);
    }
  }

  return {
    presets, busy, error,
    save: (name: string, values: PresetValues) => requestId === null ? Promise.resolve(null)
      : change({ kind: "save", requestId, name, values }),
    remove: (id: number) => requestId === null ? Promise.resolve(null) : change({ kind: "delete", requestId, id }),
  };
}
