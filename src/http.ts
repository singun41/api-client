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
