import type { HttpMethod, RequestDraft, RequestField } from "./http";

const reference = /^\{\{[\w.-]+\}\}$/;
const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const sensitiveKey = /^(?:x[-_])?(?:api[-_]?key|service[-_]?key|access[-_]?token)$/i;
const isUserAgent = (name: string) => name.toLowerCase() === "user-agent";

function tokens(input: string): string[] {
  const words: string[] = [];
  let word = "", quote = "", started = false;
  const text = input.trim().replace(/\r\n/g, "\n");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote && ch === quote) { quote = ""; continue; }
    if (quote !== "'" && ch === "\\") {
      const next = text[++i];
      if (next === undefined) throw Error("끝에 있는 역슬래시를 확인하세요.");
      if (next === "\n") continue;
      if (quote && !['"', "\\", "$", "`"].includes(next)) word += "\\";
      word += next;
    } else if (!quote && (ch === "'" || ch === '"')) {
      quote = ch;
    } else if (quote !== "'" && (ch === "$" || ch === "`")) {
      throw Error("셸 변수와 명령 치환은 지원하지 않습니다.");
    } else if (!quote && ch === "\n") {
      throw Error("여러 줄 명령에는 줄 끝에 역슬래시를 넣으세요.");
    } else if (!quote && /\s/.test(ch)) {
      if (started) words.push(word);
      word = ""; started = false; continue;
    } else if (!quote && /[;&|<>()]/.test(ch)) {
      throw Error("셸 연산자 " + ch + "를 사용할 수 없습니다. URL 또는 값은 따옴표로 감싸세요.");
    } else {
      word += ch;
    }
    started = true;
  }
  if (quote) throw Error("닫는 따옴표가 필요합니다.");
  if (started) words.push(word);
  return words;
}

function checkUrl(url: string) {
  const sample = url.replace(/\{\{[\w.-]+\}\}/g, "variable");
  const probe = /^\{\{[\w.-]+\}\}/.test(url) ? sample.replace(/^variable/, "https://example.test") : sample;
  let parsed: URL;
  try { parsed = new URL(probe); } catch { throw Error("HTTP(S) 요청 URL을 확인하세요."); }
  if (!/^https?:\/\//i.test(probe) || /[\s\x00-\x1f]/.test(url)) throw Error("HTTP(S) 요청 URL을 확인하세요.");
  return parsed;
}

function checkHeader(name: string, value: string) {
  if (!headerName.test(name) || /[\r\n\0]/.test(value)) throw Error("헤더 이름과 값을 확인하세요.");
}

export function parseCurl(input: string): RequestDraft {
  const [command, ...args] = tokens(input);
  if (command !== "curl") throw Error("curl로 시작하는 명령을 입력하세요.");
  let url: string | undefined, method: HttpMethod | undefined, data: string | undefined;
  const headers: RequestField[] = [];
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (option === "--globoff" || option === "-g") continue;
    if (option.startsWith("-") && !["--url", "-X", "--request", "-H", "--header", "-d", "--data", "--data-raw", "--data-binary"].includes(option)) {
      throw Error("지원하지 않는 cURL 옵션입니다 (" + option.split("=")[0] + ").");
    }
    const value = option.startsWith("-") ? args[++i] : option;
    if (value === undefined) throw Error(option + " 뒤에 값이 필요합니다.");
    if (option === "-X" || option === "--request") {
      if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(value)) throw Error("지원하지 않는 HTTP 메서드입니다.");
      method = value as HttpMethod;
    } else if (option === "-H" || option === "--header") {
      const colon = value.indexOf(":");
      if (value.startsWith("@")) throw Error("헤더 파일 참조는 지원하지 않습니다.");
      if (colon < 1) throw Error("헤더는 ‘이름: 값’ 형식으로 입력하세요.");
      const name = value.slice(0, colon), content = value.slice(colon + 1).trimStart();
      checkHeader(name, content);
      if (!content && !isUserAgent(name)) throw Error("cURL의 빈 헤더 제거 구문은 지원하지 않습니다.");
      headers.push({ enabled: content !== "", name, value: content });
    } else if (option === "-d" || option.startsWith("--data")) {
      if (data !== undefined) throw Error("인라인 본문은 한 번만 지정하세요.");
      if (option !== "--data-raw" && value.startsWith("@")) throw Error("본문 파일 참조는 지원하지 않습니다.");
      data = value;
    } else {
      if (url !== undefined) throw Error("한 번에 URL 하나를 가져올 수 있습니다.");
      url = value;
    }
  }
  if (!url) throw Error("URL을 입력하세요.");
  checkUrl(url);
  let type = headers.find(row => row.name.toLowerCase() === "content-type")?.value;
  if (data !== undefined && !type) {
    type = "application/x-www-form-urlencoded";
    headers.push({enabled: true, name: "Content-Type", value: type});
  }
  return { url, method: method ?? (data === undefined ? "GET" : "POST"), headers, query: [],
    body: data === undefined ? {kind: "none"} : {kind: /[/+]json(?:;|$)/i.test(type ?? "") ? "json" : "text", text: data},
    auth: {kind: "none"} };
}

function quote(value: string) {
  if (value.includes("\0")) throw Error("NUL 문자는 cURL 인수에 넣을 수 없습니다.");
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function encodePart(value: string) {
  return value.split(/(\{\{[\w.-]+\}\})/g).map(part =>
    reference.test(part) ? part : new URLSearchParams([["", part]]).toString().slice(1)).join("");
}

/** 요청 어딘가에 {{name}} 변수 참조가 있는지 확인합니다. */
export function hasVariables(request: RequestDraft) {
  return /\{\{[\w.-]+\}\}/.test(JSON.stringify(request));
}

/** 민감값이 직접 입력되어 있어 막힌 경우입니다. 사용자가 확인하면 allowSensitive로 다시 만들 수 있습니다. */
export class SensitiveValueError extends Error {}

export function formatCurl(request: RequestDraft, {allowSensitive = false}: {allowSensitive?: boolean} = {}): string {
  const {auth, body} = request;
  const sensitive = (message: string) => {
    if (!allowSensitive) throw new SensitiveValueError(message);
  };
  const parsed = checkUrl(request.url);
  if (parsed.username || parsed.password) sensitive("URL에서 직접 입력한 인증 정보를 제거하세요.");
  const checkKey = (name: string, value: string) => {
    if (sensitiveKey.test(name) && !reference.test(value)) sensitive("API 키 또는 토큰을 {{name}} 참조로 바꾸세요.");
  };
  const fragment = request.url.indexOf("#");
  let url = fragment < 0 ? request.url : request.url.slice(0, fragment);
  const queryStart = url.indexOf("?");
  if (queryStart >= 0) {
    new URLSearchParams(url.slice(queryStart)).forEach((value, name) => checkKey(name, value));
  }
  const segments = request.query.filter(row => row.enabled).map(row => {
    checkKey(row.name, row.value);
    if (!row.name && row.encoded === undefined) throw Error("쿼리 이름을 입력하세요.");
    return row.encoded ?? encodePart(row.name) + "=" + encodePart(row.value);
  });
  if (segments.length) {
    const separator = queryStart < 0 ? "?" : queryStart === url.length - 1 ? "" : "&";
    url += separator + segments.join("&");
  }
  if (fragment >= 0) url += request.url.slice(fragment);
  const args = ["curl", "--globoff", "-X", request.method, quote(url)];
  const headers = request.headers.filter(row => row.enabled).map(({name,value}) => ({name,value}));
  if (request.headers.some(row => !row.enabled && isUserAgent(row.name)) && !headers.some(row => isUserAgent(row.name))) {
    args.push("-H", quote("User-Agent:"));
  }
  if (auth.kind === "bearer") {
    if (!reference.test(auth.token)) sensitive("Bearer 토큰을 {{name}} 참조로 바꾸세요.");
    if (headers.some(row => /^authorization$/i.test(row.name))) throw Error("중복된 Authorization 헤더를 제거하세요.");
    headers.push({name:"Authorization", value:"Bearer " + auth.token});
  } else if (auth.kind !== "none") {
    throw Error("cURL 복사는 인증 없음과 비밀 변수 참조를 사용하는 Bearer 인증을 지원합니다.");
  }
  if (body.kind === "form") throw Error("폼 편집기 본문은 cURL 복사를 지원하지 않습니다.");
  if (body.kind !== "none" && !headers.some(row => /^content-type$/i.test(row.name))) {
    headers.push({name:"Content-Type", value:body.kind === "json" ? "application/json" : "text/plain; charset=utf-8"});
  }
  for (const {name,value} of headers) {
    checkHeader(name,value);
    checkKey(name,value);
    const credential = /^(?:proxy-)?authorization$/i.test(name) ? value.replace(/^(Basic|Bearer) /i,"") : value;
    if (/^(authorization|proxy-authorization|cookie)$/i.test(name) && !reference.test(credential)) {
      sensitive("민감 헤더 값을 {{name}} 비밀 변수 참조로 바꾸세요.");
    }
    if (!value || value.trimStart() !== value) throw Error("빈 헤더 또는 앞 공백이 있는 헤더 값은 cURL 복사를 지원하지 않습니다.");
    args.push("-H", quote(name + ": " + value));
  }
  if (body.kind !== "none") args.push("--data-raw", quote(body.text));
  return args.join(" ");
}
