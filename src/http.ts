import { invoke } from "@tauri-apps/api/core";
import type { Assertion, AssertionResult } from "./assertions";

export const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

export type HttpMethod = (typeof methods)[number];

export interface RequestField {
  enabled: boolean;
  name: string;
  value: string;
  /** Original URL query segment. Cleared when the name or value is edited. */
  encoded?: string;
}

export type RequestBody =
  | { kind: "none" }
  | { kind: "json" | "text"; text: string }
  | { kind: "form"; fields: RequestField[] };

export type AuthConfig =
  | { kind: "none" }
  | { kind: "basic"; username: string; password: string }
  | { kind: "bearer"; token: string }
  | { kind: "apiKey"; location: "header" | "query"; name: string; value: string };

export interface RequestDraft {
  method: HttpMethod;
  url: string;
  query: RequestField[];
  headers: RequestField[];
  body: RequestBody;
  auth: AuthConfig;
}

export type ResponseBody =
  | { kind: "empty" | "binary" }
  | { kind: "json" | "invalidJson" | "text"; text: string };

export interface HttpResponse {
  status: number;
  elapsedMs: number;
  sizeBytes: number;
  truncated: boolean;
  headers: { name: string; value: string }[];
  body: ResponseBody;
}

export function responseMediaType(headers: HttpResponse["headers"]) {
  const contentType = headers.find(({ name }) => name.toLowerCase() === "content-type")?.value;
  return contentType?.split(";", 1)[0].trim().toLowerCase();
}

export function isXmlMediaType(mediaType: string | undefined) {
  return mediaType !== undefined && (mediaType.endsWith("/xml") || mediaType.endsWith("+xml"));
}

export interface RequestError {
  kind: "input" | "connection" | "tls" | "timeout" | "cancelled" | "transport" | "credential" | "policy";
  message: string;
  field?: string;
}

export function createExecution(executionId: string) {
  return invoke<void>("create_execution", { executionId });
}

type RequestRun =
  | { kind: "response"; response: HttpResponse; tests: AssertionResult[]; historySaved: boolean }
  | { kind: "failure"; error: RequestError; tests: AssertionResult[]; historySaved: boolean };

export function sendRequest(executionId: string, input: {
  request: RequestDraft;
  tests: Assertion[];
  environmentId: number | null;
  requestId: number | null;
}) {
  return invoke<RequestRun>("send_request", { executionId, input });
}

export function cancelRequest(executionId: string) {
  return invoke<void>("cancel_request", { executionId });
}

/** 선택한 환경으로 변수(비밀 변수 포함)를 채운 요청을 받습니다. 요청을 보내지 않습니다. */
export async function resolveRequest(request: RequestDraft, environmentId: number | null) {
  try {
    return await invoke<RequestDraft>("resolve_request", { request, environmentId });
  } catch (cause) {
    const message = typeof cause === "string" ? cause
      : typeof cause === "object" && cause !== null && "message" in cause ? String(cause.message) : "";
    throw Error(message || "변수 값을 채우지 못했습니다.");
  }
}
