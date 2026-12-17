// trailer(ref): the title's trailer from API KIMDb (door "imdb"); ids come from the stored catalog; every failure is null.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { installKino, res } from "./helpers/fake-kino.mjs";

globalThis.kino = { lang: "es", config: {} };
const { beginCall } = await import("../src/flight.js");
const data = await import("../src/data.js");
const { fromLegacyHome, seal } = await import("../src/v2.js");
const { trailer } = await import("../src/plugin.js");

const sha256 = (t) => createHash("sha256").update(t, "utf8").digest("hex");
const card = (id, name, type, ids) => ({ contentId: id, name, type, posterList: [], ...(ids ? { ids } : {}) });
const LEGACY = { version: 1, generatedAt: 1794844780749, sections: {
  pelicula: { slider: [], rows: { recommendList: [{ name: "Acción", columnId: 1, assetList: [
    card("p1", "Matrix", "1", { tmdb: 603, imdb: "tt0133093" }), card("p2", "SinIm", "1", { tmdb: 77 }), card("p3", "SinIds", "1"),
  ] }] } },
  series: { slider: [], rows: { recommendList: [{ name: "Anime", assetList: [card("s1", "Dark", "0", { tmdb: 70523 })] }] } },
} };

const SRC = [{ url: "https://imdb-video.media-imdb.com/a.m3u8", mime: "application/x-mpegURL", height: 1080 }];
const OK = { sources: SRC, expiresInSeconds: 600, thumbnail: "https://m.media-amazon.com/t.jpg", name: "Matrix: Trailer", subtitles: [{ url: "x" }] };

/** `handler(call, arg)` answers the imdb door; `calls` records them. */
function setup(handler, routes = []) {
  const v2 = seal(fromLegacyHome(LEGACY, { poster: "recommended" }), LEGACY.generatedAt, sha256);
  const storage = {
    "o2:bearer": "b", "o2:mig": "1", "o2:cat": JSON.stringify(v2),
    "o2:catm": JSON.stringify({ h: v2.hash, gen: LEGACY.generatedAt, etag: '"e1"', lm: "", src: "rel", b: 3, checkedAt: Date.now(), writtenAt: Date.now() - 60_000, failAt: 0, failN: 0 }),
  };
  const k = installKino({ storage, routes });
  for (const [key, v] of Object.entries(storage)) k.kino.storage.set(key, v);
  const calls = [];
  k.kino.plugins = { call: async (alias, call, arg) => { calls.push({ alias, call, arg }); return handler(call, arg); } };
  data._resetMemory();
  beginCall();
  return calls;
}

test("movie with imdb id: no fromTmdb, trailer({id})", async () => {
  const calls = setup(() => OK);
  assert.deepEqual(await trailer("v:p1:1"), { sources: SRC, expiresInSeconds: 600, thumbnail: OK.thumbnail, title: "Matrix: Trailer" });
  assert.deepEqual(calls.map((c) => [c.alias, c.call, c.arg]), [["imdb", "trailer", { id: "tt0133093" }]]);
});

test("tmdb only: fromTmdb first (movie / series, quality suffix ok), title falls back to the item's", async () => {
  let calls = setup((c) => (c === "fromTmdb" ? { id: "tt0000077" } : { sources: SRC }));
  assert.equal((await trailer("v:p2:1|720p")).title, "SinIm");
  assert.deepEqual(calls.map((c) => [c.call, c.arg]), [["fromTmdb", { tmdb: 77, kind: "movie" }], ["trailer", { id: "tt0000077" }]]);
  calls = setup((c) => (c === "fromTmdb" ? { id: "tt0000070" } : { sources: SRC }));
  await trailer("v:s1:0");
  assert.deepEqual(calls[0].arg, { tmdb: 70523, kind: "series" });
});

test("an old answer with only url/mime is one source", async () => {
  setup(() => ({ url: "https://imdb-video.media-imdb.com/a.mp4", mime: "video/mp4" }));
  assert.deepEqual((await trailer("v:p1:1")).sources, [{ url: "https://imdb-video.media-imdb.com/a.mp4", mime: "video/mp4" }]);
});

test("rejected refs and every failure are null", async () => {
  const calls = setup((c) => (c === "fromTmdb" ? null : OK));
  for (const ref of ["v:p2:1", "v:p3:1", "v:nope:1", "v:", "zzz", "", "L:abc", "M:1", "cat:x", "col:1", "e:x:1:1", "magis1:x", "xlive1:x"]) {
    assert.equal(await trailer(ref), null, ref);
  }
  assert.deepEqual(calls.map((c) => c.call), ["fromTmdb"], "only the tmdb-only title reached the door");
  setup(() => null);
  assert.equal(await trailer("v:p1:1"), null);
  setup(() => { throw Object.assign(new Error("x"), { code: "provider_missing" }); });
  assert.equal(await trailer("v:p1:1"), null);
  setup(() => { throw new Error("boom"); });
  assert.equal(await trailer("v:p1:1"), null);
});

test("works without timers (Kino's sandbox has no setTimeout/clearTimeout)", async () => {
  setup((call) => (call === "trailer" ? { sources: [{ url: "https://imdb-video.media-imdb.com/a.mp4", height: 720 }] } : null));
  const saved = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  delete globalThis.setTimeout; delete globalThis.clearTimeout;
  try {
    const r = await trailer("v:p1:1");
    assert.equal(r && r.sources[0].height, 720);
  } finally { Object.assign(globalThis, saved); }
});

// Fallback: titles outside the stored catalog (or without ids there) read the portal detail's keyWords once.
test("detail fallback: not in catalog -> keyWords; catalog item without ids -> keyWords; no keyWords -> null", async () => {
  const BACKEND = "https://x.xkplugins.site";
  const routes = (detail) => [(url, init) => {
    if (!url.startsWith(BACKEND)) return undefined;
    const p = url.slice(BACKEND.length);
    if (p.startsWith("/item/egress")) return res(404, JSON.stringify({ detail: "Not Found" }), { "content-type": "application/json" });
    return init.method === "GET" && p.startsWith("/item/") ? res(200, JSON.stringify({ detail, related: [] }), { "content-type": "application/json" }) : undefined;
  }];
  for (const [ref, detail, expected] of [
    ["v:zz9:1", { name: "Otra T1", keyWords: "tt1234567" }, { id: "tt1234567", title: "Otra" }],
    ["v:p3:1", { name: "SinIds", keyWords: "tt1234567" }, { id: "tt1234567", title: "SinIds" }],
    ["v:zz9:1", { name: "Otra" }, null],
  ]) {
    const calls = setup(() => ({ sources: SRC }), routes(detail));
    const out = await trailer(ref);
    if (!expected) { assert.equal(out, null); assert.equal(calls.length, 0); continue; }
    assert.deepEqual(calls.map((c) => [c.call, c.arg]), [["trailer", { id: expected.id }]]);
    assert.equal(out.title, expected.title);
  }
});
