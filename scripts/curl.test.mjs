import assert from "node:assert/strict";
import test from "node:test";
import { formatCurl, parseCurl } from "../src/curl.ts";

test("round trip of inline data, repeated headers, quoted text and continuations", () => {
  const request = parseCurl([
    "curl -X PATCH 'https://example.test/a?tag=%2f&tag=b#x'",
    "-H 'Content-Type: application/json' -H 'X-Tag: a' -H 'X-Tag: b'",
    "--data-raw '{\"name\":\"O'\\''Brien\",\"value\":\"$(literal)\"}'",
  ].join(" \\\n"));
  assert.equal(request.body.text, '{"name":"O\'Brien","value":"$(literal)"}');
  assert.deepEqual(parseCurl(formatCurl(request)),request);
  const implicit = parseCurl("curl https://example.test -d a=b");
  assert.equal(implicit.method,"POST");
  assert.equal(implicit.headers[0].value,"application/x-www-form-urlencoded");
});

test("unsupported commands, file reads and shell expansion fail without execution", () => {
  for (const suffix of ["-d @file","-H @headers","-L","-H","$(pwd)","`pwd`",'--data "$HOME"',"; echo","| cat","--next","'unterminated"]) {
    assert.throws(() => parseCurl("curl https://example.test " + suffix));
  }
});

test("export retains references and original query encoding and blocks direct credentials", () => {
  const request = parseCurl("curl '{{base}}/echo?serviceKey={{key}}#frag'");
  request.query = [
    {enabled:true,name:"tag",value:"/",encoded:"tag=%2f"},
    {enabled:true,name:"tag",value:"{{tag}}"},
    {enabled:false,name:"disabled",value:"unused"},
  ];
  request.auth = {kind:"bearer",token:"{{token}}"};
  const restored = parseCurl(formatCurl(request));
  assert.equal(restored.url,"{{base}}/echo?serviceKey={{key}}&tag=%2f&tag={{tag}}#frag");
  assert.equal(restored.headers[0].value,"Bearer {{token}}");
  for (const header of ["Authorization","Proxy-Authorization","Cookie","X-API-Key"]) {
    assert.throws(() => formatCurl(parseCurl("curl https://example.test -H '" + header + ": literal'")));
  }
  assert.throws(() => formatCurl({...request,auth:{kind:"bearer",token:"literal"}}));
  assert.throws(() => formatCurl(parseCurl("curl https://user:password@example.test")));
});

test("round trips a disabled User-Agent without curl's implicit default", () => {
  const request = parseCurl("curl https://example.test -H 'user-agent:'");
  assert.deepEqual(request.headers, [{ enabled: false, name: "user-agent", value: "" }]);
  assert.match(formatCurl(request), /-H 'User-Agent:'/);
  assert.equal(parseCurl(formatCurl(request)).headers[0].enabled, false);

  request.headers.push({ enabled: true, name: "User-Agent", value: "custom-client/1.0" });
  assert.deepEqual(parseCurl(formatCurl(request)).headers, [
    { enabled: true, name: "User-Agent", value: "custom-client/1.0" },
  ]);
});
