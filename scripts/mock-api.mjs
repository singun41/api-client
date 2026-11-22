import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const port = Number(process.argv[2] ?? 8787);
const limit = 10 * 1024 * 1024;
const block = Buffer.alloc(64 * 1024, "a");

function json(response, status, value) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

export async function handleRequest(request, response) {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/echo") {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    return json(response, 200, {
      method: request.method,
      path: request.url,
      query: [...url.searchParams],
      headers: request.headers,
      body: Buffer.concat(chunks).toString("utf8"),
    });
  }

  if (url.pathname === "/delay" || url.pathname === "/delay-body") {
    const ms = Number(url.searchParams.get("ms") ?? 3000);
    if (!Number.isInteger(ms) || ms < 0 || ms > 60_000) {
      return json(response, 400, { error: "ms must be between 0 and 60000" });
    }
    if (url.pathname === "/delay-body") {
      response.writeHead(200, { "content-type": "text/plain" });
      response.write("first");
    }
    const closed = new AbortController();
    response.once("close", () => closed.abort());
    try {
      await delay(ms, undefined, { signal: closed.signal });
      if (url.pathname === "/delay-body") return response.end(" last");
      return json(response, 200, { delayed: ms });
    } catch (error) {
      if (error.name === "AbortError") return;
      throw error;
    }
  }

  switch (url.pathname) {
    case "/assertions":
      return json(response, 200, { items: [{ id: 1 }], user: { name: "example" } });
    case "/empty":
      return response.writeHead(204).end();
    case "/bad-request":
      return json(response, 400, { error: "bad request" });
    case "/server-error":
      return response.writeHead(500, { "content-type": "text/plain" }).end("server error");
    case "/redirect":
      return response.writeHead(302, { location: "/echo" }).end();
    case "/malformed-json":
      return response.writeHead(200, { "content-type": "application/json" }).end('{"broken":');
    case "/binary":
      return response.writeHead(200, { "content-type": "application/octet-stream" })
        .end(Buffer.from([0, 159, 255]));
    case "/large":
    case "/exact-limit": {
      const size = url.pathname === "/large" ? limit + 1 : limit;
      response.writeHead(200, { "content-type": "text/plain", "content-length": size });
      for (let offset = 0; offset < size; offset += block.length) {
        response.write(block.subarray(0, Math.min(block.length, size - offset)));
      }
      return response.end();
    }
    default:
      return json(response, 404, { error: "not found" });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createServer((request, response) => {
    handleRequest(request, response).catch(() => response.destroy());
  }).listen(port, "127.0.0.1", function () {
    console.log(`Test API listening at http://127.0.0.1:${this.address().port}`);
  });
}
