// net.js condGetData: a Release asset's `data` branch copy by raw.githubusercontent.com first (no github.com 302), the Release
// when raw fails; a stored copy's validators go only to the source it came from (meta.via).
import { test } from "node:test";
import assert from "node:assert/strict";
import { installKino, res } from "./helpers/fake-kino.mjs";

const { condGetData } = await import("../src/net.js");
const RAW = "https://raw.githubusercontent.com/xuper-plugin/kino-plugin-xuper/data/home.json";
const REL = "https://github.com/xuper-plugin/kino-plugin-xuper/releases/download/catalog/home.json";

test("raw answers: the Release is never asked, and the copy is marked via raw", async () => {
  const k = installKino({ routes: [(u) => (u === RAW ? res(200, "{}", { ETag: '"r1"' }) : u === REL ? res(200, "{}") : undefined)] });
  const { r, via } = await condGetData(RAW, REL, {}, { timeoutMs: 8000 });
  assert.equal(r.status, 200);
  assert.equal(via, "raw");
  assert.deepEqual(k.requests.map((q) => q.url), [RAW]);
  assert.equal(k.requests[0].timeoutMs, 3000);
});

test("validators go only to their own source: a raw copy revalidates on raw (304), a Release copy on the Release", async () => {
  let k = installKino({ routes: [(u, i) => (u === RAW && i.headers["If-None-Match"] === '"r1"' ? res(304, "") : undefined)] });
  let out = await condGetData(RAW, REL, { etag: '"r1"', via: "raw" }, { have: true });
  assert.equal(out.r.status, 304);
  assert.deepEqual(k.requests.map((q) => [q.url, q.headers["If-None-Match"]]), [[RAW, '"r1"']]);
  k = installKino({ routes: [(u, i) => (u === REL && i.headers["If-None-Match"] === '"e1"' ? res(304, "") : undefined)] });
  out = await condGetData(RAW, REL, { etag: '"e1"' }, { have: true, timeoutMs: 8000 });
  assert.equal(out.r.status, 304);
  assert.equal(out.via, "rel");
  assert.deepEqual(k.requests.map((q) => [q.url, q.headers["If-None-Match"]]), [[REL, '"e1"']], "raw got no Release ETag (its 404 is not recorded)");
  assert.ok(k.requests[0].timeoutMs <= 8000 && k.requests[0].timeoutMs >= 7000, "the Release gets what is left");
});

test("raw failing (404, error, a 304 nobody asked for) → the Release", async () => {
  for (const raw of [res(404, ""), new Error("timeout"), res(304, "")]) {
    installKino({ routes: [(u) => (u === RAW ? raw : u === REL ? res(200, "{}") : undefined)] });
    const out = await condGetData(RAW, REL, {}, {});
    assert.equal(out.via, "rel");
    assert.equal(out.r.status, 200);
  }
});
