import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { installKino, res } from "./helpers/fake-kino.mjs";

globalThis.kino = { lang: "es", config: {} };
const { beginCall } = await import("../src/flight.js");
const data = await import("../src/data.js");
const { fromLegacyHome, fromLegacyMatches, seal } = await import("../src/v2.js");
const { RELEASE_BASE } = await import("../src/config.js");
const catalogMod = await import("../src/catalog.js");

const sha256 = (t) => createHash("sha256").update(t, "utf8").digest("hex");
const legacy = JSON.parse(readFileSync(new URL("./fixtures/home.reduced.json", import.meta.url), "utf8"));
const legacyText = (gen = 1794844780749) => JSON.stringify({ ...legacy, generatedAt: gen });
const legacyMatches = { version: 1, generatedAt: 1794838230926, matches: [
  { matchName: "UEFA Nations League", gameTime: "2026-11-16 15:00", channelName: "FOX", team_a: { teamName: "A" }, team_b: { teamName: "B" } },
] };
const v2Of = (gen = 1794844780749) => seal(fromLegacyHome(legacy, { poster: "recommended" }), gen, sha256);
const REL_HOME = RELEASE_BASE + "/home.json";
const REL_MATCHES = RELEASE_BASE + "/matches.json";
const noIndex = (requests) => assert.ok(!requests.some((r) => r.url.includes("index.json")), "no request to the old data branch");

/** A fresh device: new storage, cold runtime (no L0), a new call. */
function device(opts) {
  const k = installKino(opts);
  data._resetMemory();
  beginCall();
  return k;
}
const call = () => beginCall();
const count = (requests, url) => requests.filter((r) => r.url === url).length;

// Routes: index 404 (phase 1), Release answers 200 or 304 by ETag.
function phase1Routes({ etag = '"e1"', body = legacyText(), matchesBody = JSON.stringify(legacyMatches), fail = false } = {}) {
  return [
    (url, init) => {
      if (url !== REL_HOME) return undefined;
      if (fail) return res(503, "");
      if (init.headers && init.headers["If-None-Match"] === etag) return res(304, "");
      return res(200, body, { ETag: etag }, { binary: true });
    },
    (url) => (url === REL_MATCHES ? (fail ? res(503, "") : res(200, matchesBody, { ETag: '"m1"' }, { binary: true })) : undefined),
  ];
}

test("Release: text written before meta; native decode; no request to the old data branch", async () => {
  const { requests, writes, store, kino } = device({ routes: phase1Routes() });
  const r = await data.revalidate({ catalog: true, matches: true });
  assert.equal(r.changed, true);
  noIndex(requests);
  assert.equal(count(requests, REL_HOME), 1);
  assert.equal(count(requests, REL_MATCHES), 1);
  assert.ok(writes.indexOf("o2:cat") < writes.indexOf("o2:catm"), "data text first, then meta");
  const catm = JSON.parse(store.get("o2:catm"));
  assert.equal(catm.src, "rel");
  assert.equal(catm.etag, '"e1"');
  assert.equal(catm.h, v2Of().hash);
  assert.ok(kino.crypto.convertCalls >= 2, "octet-stream bodies decoded with crypto.convert");
  assert.equal(data.catalog().hash, catm.h);
  assert.equal(data.matches().matches.length, 1);
  assert.ok([...store.values()].every((v) => v !== "[object Object]"));
  for (const k of ["o2:cat", "o2:catm", "o2:mat", "o2:matm"]) JSON.parse(store.get(k));
});

/** The Release serves `rel.body` with `rel.etag` (304 to a matching If-None-Match). */
function releaseRoutes(rel) {
  return [
    (url, init) => {
      if (url !== REL_HOME) return undefined;
      if (init.headers && init.headers["If-None-Match"] === rel.etag) return res(304, "");
      return res(200, rel.body, { ETag: rel.etag }, { binary: true });
    },
  ];
}
const newerHome = (gen, row) => { const j = JSON.parse(legacyText(gen)); j.sections.populares.rows.recommendList[0].name = row; return JSON.stringify(j); };
const firstRail = () => data.catalog().sections.populares.rails[0].title;
const age = (store, key, field, ms) => { const m = JSON.parse(store.get(key)); m[field] = Date.now() - ms; store.set(key, JSON.stringify(m)); };

test("a cold runtime with storage makes 0 requests (reads and revalidation within TTL)", async () => {
  const first = device({ routes: phase1Routes() });
  await data.revalidate({ catalog: true, matches: true });
  const storage = Object.fromEntries(first.store);
  const { requests } = device({ storage, noFetch: true });
  assert.ok(data.catalog(), "catalog from L1 with no network");
  assert.ok(data.matches());
  const r = await data.revalidate({ catalog: true, matches: true });
  assert.equal(r.changed, false);
  assert.equal(requests.length, 0);
  call();
  const rows = await catalogMod.home();
  assert.equal(rows.length, 1, "the reduced fixture has one non-adult section");
  assert.equal(requests.filter((r) => !r.url.includes("kino-plugin-telelatino")).length, 0, "TeleLatino's home is asked apart (test/tl-home.test.mjs)");
});

test("due + unchanged: conditional request → 304, checkedAt moves, o2:cat is not rewritten", async () => {
  const first = device({ routes: phase1Routes() });
  await data.revalidate({ catalog: true });
  const storage = Object.fromEntries(first.store);
  const m = JSON.parse(storage["o2:catm"]); m.checkedAt = Date.now() - 2 * 3600000; storage["o2:catm"] = JSON.stringify(m);
  const { requests, writes, store } = device({ storage, routes: phase1Routes() });
  const r = await data.revalidate({ catalog: true });
  assert.equal(r.changed, false);
  noIndex(requests);
  assert.equal(requests[0].headers["If-None-Match"], '"e1"');
  assert.ok(!writes.includes("o2:cat"));
  assert.ok(JSON.parse(store.get("o2:catm")).checkedAt > m.checkedAt);
});

test("a 200 with the same content (new ETag/generatedAt) does not rewrite o2:cat", async () => {
  const first = device({ routes: phase1Routes() });
  await data.revalidate({ catalog: true });
  const storage = Object.fromEntries(first.store);
  const { writes, store } = device({ storage, routes: phase1Routes({ etag: '"e2"', body: legacyText(1794844780749 + 1000) }) });
  const r = await data.revalidate({ catalog: true, force: true });
  assert.equal(r.changed, false);
  assert.ok(!writes.includes("o2:cat"), "hash unchanged → no set of o2:cat");
  const catm = JSON.parse(store.get("o2:catm"));
  assert.equal(catm.etag, '"e2"');
  assert.equal(catm.gen, 1794844780749 + 1000);
});

test("stale-if-error: a failing Release keeps the stored copy and backs off", async () => {
  const first = device({ routes: phase1Routes() });
  await data.revalidate({ catalog: true });
  const storage = Object.fromEntries(first.store);
  const m = JSON.parse(storage["o2:catm"]); m.checkedAt = 1; storage["o2:catm"] = JSON.stringify(m);
  const { requests, store } = device({ storage, routes: phase1Routes({ fail: true }) });
  await data.revalidate({ catalog: true });
  assert.equal(count(requests, REL_HOME), 1);
  assert.ok(data.catalog(), "last-good still served");
  const after = JSON.parse(store.get("o2:catm"));
  assert.equal(after.failN, 1);
  call();
  await data.revalidate({ catalog: true });
  assert.equal(count(requests, REL_HOME), 1, "inside the backoff: no new request");
});

test("nothing stored and everything failing → home() and browse() reject (never [])", async () => {
  device({ routes: [() => res(503, "")] });
  await assert.rejects(() => catalogMod.home());
  call();
  await assert.rejects(() => catalogMod.browse("cat:pelicula", null));
  assert.equal(data.catalog(), null);
});

test("browse with nothing stored revalidates once, then serves pages of 100", async () => {
  const { requests } = device({ routes: phase1Routes() });
  const page = await catalogMod.browse("cat:populares", null);
  assert.equal(page.items.length, 28);
  assert.equal(page.next, null);
  assert.equal(count(requests, REL_HOME), 1);
});

test("another runtime commits a different copy while this call downloads: the newer write stays", async () => {
  const routes = [
    (url) => {
      if (url !== REL_HOME) return undefined;
      globalThis.kino.storage.set("o2:catm", JSON.stringify({ h: "ffffffffffffffff", gen: 1, writtenAt: Date.now() + 5, checkedAt: Date.now() }));
      return res(200, legacyText(), { ETag: '"e1"' }, { binary: true });
    },
  ];
  const k = device({ routes });
  await data.revalidate({ catalog: true });
  const catm = JSON.parse(k.store.get("o2:catm"));
  assert.equal(catm.h, "ffffffffffffffff", "the newer write of the other runtime stays");
  assert.ok(k.logs.some((l) => /another runtime stored a newer copy/.test(l)));
});

// ── storage refusing the text (cache-6): the meta never moves ahead of the stored text ──

test("o2:cat refused (storage full) while its meta fits: hash and ETag stay, so the next revalidation downloads again", async () => {
  const rel = { body: legacyText(), etag: '"v1"' };
  const routes = releaseRoutes(rel);
  const first = device({ routes });
  await data.revalidate({ catalog: true });
  const h1 = JSON.parse(first.store.get("o2:catm")).h;
  rel.body = newerHome(1794844780749 + 1, "Title v2"); rel.etag = '"v2"';
  let k = device({ storage: Object.fromEntries(first.store), routes });
  const realSet = k.kino.storage.set;
  k.kino.storage.set = (key, val) => {
    if (key === "o2:cat") throw Object.assign(new Error("plugin storage full (16 MB)"), { code: "too_large" });
    return realSet(key, val);
  };
  await data.revalidate({ catalog: true, force: true });
  const catm = JSON.parse(k.store.get("o2:catm"));
  assert.equal(catm.h, h1, "the meta keeps the hash of the text actually stored");
  assert.equal(catm.etag, '"v1"', "and its validator: a 304 can never confirm the copy that was not stored");
  assert.equal(catm.failN, 1);
  assert.notEqual(firstRail(), "Title v2");
  // storage has room again: the next due revalidation sends the OLD validator and gets the new copy
  k.kino.storage.set = realSet;
  age(k.store, "o2:catm", "failAt", 2 * 3600000);
  age(k.store, "o2:catm", "checkedAt", 2 * 3600000);
  k = device({ storage: Object.fromEntries(k.store), routes });
  await data.revalidate({ catalog: true });
  assert.equal(k.requests.find((x) => x.url === REL_HOME).headers["If-None-Match"], '"v1"');
  assert.equal(firstRail(), "Title v2");
});

test("nothing stored and the text refused: this runtime keeps the new copy in memory; a cold one downloads again", async () => {
  const k = device({ routes: phase1Routes() });
  const realSet = k.kino.storage.set;
  k.kino.storage.set = (key, val) => {
    if (key === "o2:cat") throw Object.assign(new Error("too large"), { code: "too_large" });
    return realSet(key, val);
  };
  await data.revalidate({ catalog: true });
  assert.ok(data.catalog(), "served from memory in this runtime");
  assert.equal(k.store.get("o2:cat"), undefined);
  k.kino.storage.set = realSet;
  data._resetMemory();
  call();
  assert.equal(data.catalog(), null, "a cold runtime has nothing to serve");
  const m = JSON.parse(k.store.get("o2:catm") || "{}");
  age(k.store, "o2:catm", "failAt", 2 * 3600000);
  await data.revalidate({ catalog: true });
  assert.ok(data.catalog());
  assert.ok(k.store.get("o2:cat"));
  assert.ok(!m.h, "no hash was ever recorded for the text that was not stored");
});

// ── a clock that ran ahead and was set back (cache-7) ──

test("stamps in the future (clock set back): the catalog counts as due and is revalidated, not frozen", async () => {
  const first = device({ routes: phase1Routes() });
  await data.revalidate({ catalog: true, matches: true });
  const storage = Object.fromEntries(first.store);
  const ahead = Date.now() + 30 * 24 * 3600000;
  for (const key of ["o2:catm", "o2:matm"]) { const m = JSON.parse(storage[key]); m.checkedAt = ahead; m.writtenAt = ahead; storage[key] = JSON.stringify(m); }
  const { requests } = device({ storage, routes: phase1Routes() });
  await data.revalidate({ catalog: true, matches: true });
  assert.equal(count(requests, REL_HOME), 1, "a checkedAt in the future reads as due");
  assert.equal(count(requests, REL_MATCHES), 1);
});

test("stale-write guard: never write older data over newer", async () => {
  const first = device({ routes: phase1Routes() });
  await data.revalidate({ catalog: true });
  const storage = Object.fromEntries(first.store);
  const m = JSON.parse(storage["o2:catm"]); m.gen = 9e15; m.checkedAt = 1; storage["o2:catm"] = JSON.stringify(m);
  const older = JSON.parse(legacyText(1)); older.sections.populares.rows.recommendList[0].name = "Older row";
  const { writes } = device({ storage, routes: phase1Routes({ etag: '"old"', body: JSON.stringify(older) }) });
  await data.revalidate({ catalog: true });
  assert.ok(!writes.includes("o2:cat"));
  assert.notEqual(data.catalog().sections.populares.rails[0].title, "Older row");
});

test("single-flight: one call with home + browse revalidates once", async () => {
  const { requests } = device({ routes: phase1Routes() });
  await Promise.all([data.revalidate({ catalog: true }), data.revalidate({ catalog: true })]);
  assert.equal(count(requests, REL_HOME), 1);
});

test("dataAges reports checkedAt/gen per part, null when nothing stored", async () => {
  device({ routes: phase1Routes() });
  assert.deepEqual(data.dataAges(), { catalog: null, matches: null });
  await data.revalidate({ catalog: true, matches: true });
  const a = data.dataAges();
  assert.equal(a.catalog.gen, 1794844780749);
  assert.equal(a.matches.gen, 1794838230926);
  assert.ok(a.catalog.checkedAt > 0);
  assert.equal(a.catalog.src, "rel");
});

test("matches converted from the legacy Release are valid v2", async () => {
  device({ routes: phase1Routes() });
  await data.revalidate({ matches: true });
  assert.deepEqual(data.matches().matches, fromLegacyMatches(legacyMatches).matches);
});
