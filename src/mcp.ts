import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { methods, type HttpMethod } from "./http";
import { errorMessage } from "./preferences";

export const mcpMethods = methods;

export interface AllowedHost {
  id: number;
  pattern: string;
  methods: HttpMethod[];
}

export type McpStatus =
  | { state: "stopped" }
  | { state: "running"; port: number }
  | { state: "failed"; message: string };

export interface McpSettings {
  enabled: boolean;
  port: number;
  hasToken: boolean;
  allowSave: boolean;
  allowedHosts: AllowedHost[];
  status: McpStatus;
  /** 방금 발급한 토큰입니다. 앱은 해시만 저장하므로 이 응답에서만 받을 수 있습니다. */
  issuedToken?: string;
}

export type McpChange =
  | { kind: "setEnabled"; enabled: boolean }
  | { kind: "setPort"; port: number }
  | { kind: "setAllowSave"; allowSave: boolean }
  | { kind: "regenerateToken" }
  | { kind: "saveHost"; id: number | null; pattern: string; methods: HttpMethod[] }
  | { kind: "deleteHost"; id: number };

export const mcpEndpoint = (port: number) => `http://127.0.0.1:${port}/mcp`;

export function claudeCodeCommand(port: number, token: string) {
  return `claude mcp add --transport http api-client ${mcpEndpoint(port)} --header "Authorization: Bearer ${token}"`;
}

export function mcpJsonConfig(port: number, token: string) {
  return JSON.stringify({
    mcpServers: {
      "api-client": { type: "http", url: mcpEndpoint(port), headers: { Authorization: `Bearer ${token}` } },
    },
  }, null, 2);
}

/** Claude Desktop은 stdio 서버만 실행하므로 mcp-remote로 HTTP 서버에 중계합니다. */
export function claudeDesktopConfig(port: number, token: string) {
  return JSON.stringify({
    mcpServers: {
      "api-client": {
        command: "npx",
        args: ["-y", "mcp-remote", mcpEndpoint(port), "--header", "Authorization: Bearer ${AUTH_TOKEN}"],
        env: { AUTH_TOKEN: token },
      },
    },
  }, null, 2);
}

export function useMcpSettings() {
  const [settings, setSettings] = useState<McpSettings | null>(null);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const sync = useCallback(async (change?: McpChange) => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await (change
        ? invoke<McpSettings>("change_mcp_settings", { change })
        : invoke<McpSettings>("load_mcp_settings"));
      setSettings(next);
      if (next.issuedToken) setIssuedToken(next.issuedToken);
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

  return { settings, issuedToken, busy, error, sync };
}
