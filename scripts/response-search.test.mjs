import assert from "node:assert/strict";
import test from "node:test";
import { BODY_PAGE_SIZE, searchResponse } from "../src/responseSearch.ts";

test("searches literal text without changing Unicode offsets or match casing", () => {
  const search = searchResponse("İ [aB] [ab].", "[AB]");
  assert.equal(search.count, 2);
  assert.deepEqual(search.highlightsOnPage(0, 1), [
    { start: 2, end: 6, active: false },
    { start: 7, end: 11, active: true },
  ]);
});

test("highlights matches across page boundaries without splitting a surrogate pair", () => {
  const text = ".".repeat(BODY_PAGE_SIZE - 3) + "go🌟" + " GO🌟";
  const search = searchResponse(text, "go🌟");
  assert.equal(search.count, 2);
  assert.equal(search.pageAt(0), 0);
  assert.equal(search.pageAt(1), 1);
  assert.deepEqual(search.highlightsOnPage(0, 0), [{ start: BODY_PAGE_SIZE - 3, end: BODY_PAGE_SIZE - 1, active: true }]);
  assert.deepEqual(search.highlightsOnPage(1, 0), [
    { start: 0, end: 2, active: true },
    { start: 3, end: 7, active: false },
  ]);
});

test("finds a long pasted literal that starts inside another candidate", () => {
  const query = "a".repeat(100_000) + "🌟?";
  const search = searchResponse("aaa" + query.toUpperCase(), query);
  assert.equal(search.count, 1);
  assert.deepEqual(search.highlightsOnPage(0, 0), [{ start: 3, end: BODY_PAGE_SIZE, active: true }]);
});
