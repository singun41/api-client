export function* jsonTokens(text: string): Generator<string> {
  const startToken = /["{}\[\],:]|[^\s{}\[\],:"]+/g;
  for (let match = startToken.exec(text); match; match = startToken.exec(text)) {
    if (match[0] !== '"') {
      yield match[0];
      continue;
    }

    let end = startToken.lastIndex;
    while (end < text.length) {
      const character = text[end++];
      if (character === '"') break;
      if (character === "\\") end += 1;
    }
    startToken.lastIndex = end;
    yield text.slice(match.index, end);
  }
}

export function formatJson(text: string) {
  // The backend validates JSON. Preserve the original numbers, key order, and escape sequences.
  const tokens = Array.from(jsonTokens(text));
  const output: string[] = [];
  let depth = 0;
  const line = () => "\n" + "  ".repeat(Math.min(depth, 32));

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    switch (token) {
      case "{":
      case "[": {
        const closing = token === "{" ? "}" : "]";
        if (tokens[index + 1] === closing) {
          output.push(token + closing);
          index += 1;
        } else {
          depth += 1;
          output.push(token, line());
        }
        break;
      }
      case "}":
      case "]":
        depth -= 1;
        output.push(line(), token);
        break;
      case ",":
        output.push(token, line());
        break;
      case ":":
        output.push(": ");
        break;
      default:
        output.push(token);
    }
  }
  return output.join("");
}
