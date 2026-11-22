import type { RequestField } from "./http";

export function splitUrlQuery(input: string): { url: string; query: RequestField[] } | undefined {
  const trimmed = input.trim();
  const fragmentStart = trimmed.indexOf("#");
  const address = fragmentStart === -1 ? trimmed : trimmed.slice(0, fragmentStart);
  const queryStart = address.indexOf("?");
  if (queryStart === -1 || queryStart === address.length - 1 || /[\r\n\t]/.test(trimmed)) return;

  const base = address.slice(0, queryStart);
  if (!/^(?:https?:\/\/[^/\\?#\s]|\{\{[^{}]+\}\})/i.test(base)) return;

  const query = address.slice(queryStart + 1).split("&").map((encoded) => {
    // The prefixed question mark is stripped by URLSearchParams, leaving any
    // question mark in the segment itself available as part of its key.
    const [name, value] = new URLSearchParams("?" + encoded).entries().next().value ?? ["", ""];
    return { enabled: true, name, value, encoded };
  });
  const fragment = fragmentStart === -1 ? "" : trimmed.slice(fragmentStart);
  return { url: base + fragment, query };
}
