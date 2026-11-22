export function formatJson(text: string) {
  // The backend validates JSON. Preserve the original numbers, key order, and escape sequences.
  const tokens = text.match(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:"]+/g) ?? [];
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
