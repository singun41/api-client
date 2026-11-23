type ParsedXml = { document: Document } | { error: "doctype" | "malformed" };

export function parseXml(text: string): ParsedXml {
  // Check for entity declarations after the optional declaration, comments, and processing instructions.
  const prologue = /(?:\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)/gy;
  let start = 0;
  while (prologue.exec(text)) start = prologue.lastIndex;
  if (text.startsWith("<!DOCTYPE", start)) return { error: "doctype" };

  const document = new DOMParser().parseFromString(text, "application/xml");
  const errorNamespaces = ["http://www.w3.org/1999/xhtml", "http://www.mozilla.org/newlayout/xml/parsererror.xml"];
  const hasError = errorNamespaces.some((namespace) => document.getElementsByTagNameNS(namespace, "parsererror").length > 0);
  if (!document.documentElement || hasError) return { error: "malformed" };
  return { document };
}

const xmlNamespace = "http://www.w3.org/XML/1998/namespace";
const layoutWhitespace = /^[\t\n ]*$/;

function indent(depth: number) {
  return "\n" + "  ".repeat(Math.min(depth, 32));
}

function indentElements(document: Document) {
  const stack: { element: Element; depth: number; preserveSpace: boolean }[] = [
    { element: document.documentElement, depth: 0, preserveSpace: false },
  ];
  for (let item = stack.pop(); item; item = stack.pop()) {
    const { element, depth } = item;
    if (!element.firstElementChild) continue;

    const nodes = Array.from(element.childNodes);
    const mixed = nodes.some((node) => node.nodeType === Node.CDATA_SECTION_NODE
      || (node.nodeType === Node.TEXT_NODE && !layoutWhitespace.test(node.nodeValue ?? "")));
    if (mixed) continue;

    const space = element.getAttributeNS(xmlNamespace, "space");
    const preserveSpace = space === "preserve" || (item.preserveSpace && space !== "default");
    const childIndent = indent(depth + 1);
    for (const node of nodes) {
      if (node instanceof Element) stack.push({ element: node, depth: depth + 1, preserveSpace });
      if (preserveSpace) continue;

      if (node.nodeType === Node.TEXT_NODE) element.removeChild(node);
      else element.insertBefore(document.createTextNode(childIndent), node);
    }
    if (!preserveSpace) element.appendChild(document.createTextNode(indent(depth)));
  }
}

export function formatXml(text: string): { text: string; warning?: string } {
  const source = text.trimStart();
  try {
    const parsed = parseXml(source);
    if ("error" in parsed) {
      const warning = parsed.error === "doctype"
        ? "DOCTYPE이 포함된 XML은 원문으로 표시합니다."
        : "올바른 XML이 아닙니다. 원문을 표시합니다.";
      return { text, warning };
    }

    const { document } = parsed;
    indentElements(document);
    const serializer = new XMLSerializer();
    // Keep carriage returns from character references intact when the formatted XML is parsed again.
    const lines = Array.from(document.childNodes, (node) => serializer.serializeToString(node).replace(/\r/g, "&#13;"));
    const declaration = /^<\?xml[\t\n\r ][\s\S]*?\?>/.exec(source)?.[0];
    if (declaration) lines.unshift(declaration);
    return { text: lines.join("\n") };
  } catch {
    return { text, warning: "XML에 서식을 적용할 수 없어 원문을 표시합니다." };
  }
}
