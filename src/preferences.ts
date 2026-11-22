import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";

export interface Variable {
  unset: boolean;
  name: string;
  value: string | null;
  secret: boolean;
}

export interface Environment {
  id: number;
  name: string;
  variables: Variable[];
}

interface Settings {
  environments: Environment[];
  activeEnvironmentId: number | null;
  theme: "light" | "dark";
  cleanupPending: boolean;
}

type Change =
  | { kind: "setTheme"; theme: Settings["theme"] }
  | { kind: "setActive"; id: number | null }
  | { kind: "createEnvironment"; name: string }
  | { kind: "renameEnvironment"; id: number; name: string }
  | { kind: "deleteEnvironment"; id: number }
  | { kind: "saveVariable"; envId: number; originalName: string | null; name: string; secret: boolean; value: string | null }
  | { kind: "deleteVariable"; envId: number; name: string };

export const errorMessage = (error: unknown) => typeof error === "string" ? error : "로컬 저장소에 접근하지 못했습니다.";

export function usePreferences() {
  const [settings, setSettings] = useState<Settings>({
    environments: [], activeEnvironmentId: null, theme: "light", cleanupPending: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const sync = useCallback(async (change?: Change) => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await (change
        ? invoke<Settings>("change_settings", { change })
        : invoke<Settings>("load_settings"));
      setSettings(next);
      return next;
    } catch (error) {
      setError(errorMessage(error));
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => { void sync(); }, [sync]);
  useEffect(() => { document.documentElement.dataset.theme = settings.theme; }, [settings.theme]);

  return { settings, busy, error, sync };
}
