import { jsonTokens } from "./formatJson";
import { isXmlMediaType, responseMediaType, type HttpResponse } from "./http";
import { parseXml } from "./xml";

export interface ResponseField {
  path: string;
  value: string;
}

type FieldSource = { fields: () => Iterable<ResponseField> } | { message: string };

type JsonContainer =
  | { kind: "array"; index: number }
  | { kind: "object"; key: string | null; hasEntries: boolean };

function jsonPath(containers: JsonContainer[]) {
  let path = "$";
  for (const container of containers) {
    if (container.kind === "array") path += "[" + container.index + "]";
    else if (container.key !== null) {
      path += /^[a-zA-Z_$][\w$]*$/.test(container.key)
        ? "." + container.key
        : "[" + JSON.stringify(container.key) + "]";
    }
  }
  return path;
}

function advanceJsonContainer(container: JsonContainer | undefined) {
  if (container?.kind === "array") container.index += 1;
  else if (container) {
    container.key = null;
    container.hasEntries = true;
  }
}

function* jsonFields(text: string): Generator<ResponseField> {
  // The input is already validated. Decode strings and keep number tokens as text.
  const containers: JsonContainer[] = [];
  for (const token of jsonTokens(text)) {
    const parent = containers[containers.length - 1];
    if (token === "," || token === ":") continue;
    if (token === "}" || token === "]") {
      const completed = containers.pop();
      if (completed && (completed.kind === "array" ? completed.index === 0 : !completed.hasEntries)) {
        yield { path: jsonPath(containers), value: token === "}" ? "{}" : "[]" };
      }
      advanceJsonContainer(containers[containers.length - 1]);
    } else if (parent?.kind === "object" && parent.key === null) {
      parent.key = JSON.parse(token) as string;
    } else if (token === "{") {
      containers.push({ kind: "object", key: null, hasEntries: false });
    } else if (token === "[") {
      containers.push({ kind: "array", index: 0 });
    } else {
      yield { path: jsonPath(containers), value: token.startsWith('"') ? JSON.parse(token) as string : token };
      advanceJsonContainer(parent);
    }
  }
}

function* xmlChildren(element: Element) {
  const counts = new Map<string, number>();
  for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
    const name = child.tagName;
    const index = (counts.get(name) ?? 0) + 1;
    counts.set(name, index);
    yield { element: child, segment: name + "[" + index + "]" };
  }
}

function* xmlElementFields(element: Element, path: string): Generator<ResponseField> {
  for (const attribute of Array.from(element.attributes)) {
    yield { path: path + "/@" + attribute.name, value: attribute.value };
  }
  if (!element.firstElementChild) {
    yield { path, value: element.textContent ?? "" };
    return;
  }
  let textIndex = 0;
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== Node.TEXT_NODE && child.nodeType !== Node.CDATA_SECTION_NODE) continue;
    const value = child.nodeValue ?? "";
    textIndex += 1;
    if (value.trim()) yield { path: path + "/text()[" + textIndex + "]", value };
  }
}

function* xmlFields(root: Element): Generator<ResponseField> {
  const stack = [{ segment: root.tagName, children: xmlChildren(root) }];
  yield* xmlElementFields(root, "/" + root.tagName);
  while (stack.length > 0) {
    const child = stack[stack.length - 1].children.next();
    if (child.done) {
      stack.pop();
      continue;
    }
    const { element, segment } = child.value;
    stack.push({ segment, children: xmlChildren(element) });
    const path = "/" + stack.map((frame) => frame.segment).join("/");
    yield* xmlElementFields(element, path);
  }
}

function parseXmlFields(text: string): FieldSource {
  const parsed = parseXml(text);
  if ("document" in parsed) return { fields: () => xmlFields(parsed.document.documentElement) };
  return { message: parsed.error === "doctype"
    ? "DOCTYPE이 포함된 XML은 본문 탭에서 확인하세요."
    : "올바른 XML이 아닙니다." };
}

export function parseResponseFields({ body, headers, truncated }: HttpResponse): FieldSource {
  if (truncated) return { message: "본문이 잘려 필드를 표시할 수 없습니다." };
  if (body.kind === "invalidJson") return { message: "올바른 JSON이 아닙니다." };
  if (body.kind === "json") return { fields: () => jsonFields(body.text) };
  if (body.kind === "text") {
    const mediaType = responseMediaType(headers);
    const text = body.text.trimStart();
    if (isXmlMediaType(mediaType)) return parseXmlFields(text);
    if (mediaType?.endsWith("/json") || mediaType?.endsWith("+json") || text.startsWith("{") || text.startsWith("[")) {
      try {
        JSON.parse(text);
      } catch {
        return { message: "올바른 JSON이 아닙니다." };
      }
      return { fields: () => jsonFields(text) };
    }
    if (mediaType !== "text/html" && text.startsWith("<")) return parseXmlFields(text);
  }
  return { message: "JSON 또는 XML 응답의 필드를 표시합니다." };
}
