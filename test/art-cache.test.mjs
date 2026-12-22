// TMDB's art outside search (src/artCache.js): «Ver más», Kino's Home and Categorías without TeleLatino, and the screen's
// section tabs (the artTick timer). What is known paints at once; unknown titles are asked a few at a time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { installKino } from "./helpers/fake-kino.mjs";

globalThis.kino = { lang: "es", config: {} };
const api = await import("../src/api.js");
const catalog = await import("../src/catalog.js");
const data = await import("../src/data.js");
const art = await import("../src/artCache.js");
const { screen, screenEvent } = await import("../src/screen.js");
const { fromLegacyHome, seal } = await import("../src/v2.js");
const { beginCall } = await import("../src/flight.js");

const sha256 = (t) => createHash("sha256").update(t, "utf8").digest("hex");
const A1 = "B1000000000000000000000000000000";
const PORTAL = "https://portal.x/titane.jpg";
const STORED = { sections: {
  pelicula: { slider: [], rows: { recommendList: [{ name: "X", columnId: 5, assetList: [
    { contentId: A1, name: "Titane", type: "1", posterList: [{ fileType: "icon", fileUrl: PORTAL }] }] }] } },
} };
function storage() {
  const cat = seal(fromLegacyHome(STORED), 1794844780749, sha256);
  const now = Date.now();
  return {
    "o2:bearer": "bearer-token", "o2:mig": "1", "o2:intro": "1", "o2:cat": JSON.stringify(cat),
    "o2:catm": JSON.stringify({ h: cat.hash, gen: cat.gen, etag: '"e1"', lm: "", src: "rel", b: 3, checkedAt: now, failAt: 0, failN: 0 }),
    "o2:trial": JSON.stringify({ expiresAt: now + 3600000 }),
  };
}
const TMDB_POSTER = "https://image.tmdb.org/t/p/w342/ti.jpg";
let tmdbCalls = 0;
async function device({ tmdb = true } = {}) {
  const k = installKino({ storage: storage(), routes: [] });
  await api.clearBearer();
  k.kino.storage.set("o2:bearer", "bearer-token");
  data._resetMemory();
  art.resetArtCache();
  tmdbCalls = 0;
  if (tmdb) k.kino.tmdb = async (path) => { tmdbCalls++; return path === "/search/movie" ? { results: [{ id: 1, title: "Titane", original_title: "Titane", poster_path: "/ti.jpg", backdrop_path: "/tb.jpg" }] } : {}; };
  beginCall();
  return k;
}
const posters = (tree) => { const out = []; JSON.stringify(tree, (key, v) => { if (key === "poster" && typeof v === "string") out.push(v); return v; }); return out; };

test("fetchArt remembers TMDB's answer in kino.storage; painted copies it over the portal's; a failure is not remembered", async () => {
  const k = await device();
  const it = { id: A1, title: "Titane", kind: "movie", poster: PORTAL };
  assert.equal(await art.fetchArt([it], Date.now() + 9000), 0);
  assert.equal(art.painted(it).poster, TMDB_POSTER);
  assert.equal(it.poster, PORTAL, "the original is never changed");
  assert.ok(k.kino.storage.get("o2:art2").includes("/ti.jpg"));
  art.resetArtCache();
  assert.equal(art.painted(it).poster, TMDB_POSTER, "read back from storage");

  await device({ tmdb: false });   // no kino.tmdb: TMDB did not answer
  assert.equal(await art.fetchArt([it], Date.now() + 9000), 1);
  assert.equal(art.painted(it), it);
});

test("Kino's Home without TeleLatino, Categorías and «Ver más» show TMDB's art", async () => {
  await device();
  const rows = await catalog.home();
  assert.deepEqual(posters(rows), [TMDB_POSTER]);
  const tiles = await catalog.categories();
  assert.equal(tiles.find((t) => t.ref === "cat:pelicula").art, "https://image.tmdb.org/t/p/w780/tb.jpg");
  const page = await catalog.browse("cat:pelicula");
  assert.deepEqual(posters(page.items), [TMDB_POSTER]);
});

test("the screen's tab: artTick asks TMDB, the next draw shows its poster, and the timer stops once all is known", async () => {
  await device();
  const first = await screen({ state: { tab: "pelicula" } });
  assert.ok(posters(first).includes(PORTAL));
  assert.ok((first.every || []).some((t) => t.event === "artTick"));
  const tick = await screenEvent({ name: "artTick", state: { tab: "pelicula" } });
  assert.equal(tmdbCalls, 2, "the search, then the matched title's images (its logo)");
  assert.equal(tick.state.artRound, 1);
  const again = await screen({ state: { tab: "pelicula", ...tick.state } });
  assert.ok(posters(again).includes(TMDB_POSTER));
  assert.ok(!posters(again).includes(PORTAL));
  assert.ok(!(again.every || []).some((t) => t.event === "artTick"));
});

test("the logo: TMDB's Spanish logo of the matched title is kept with its art and painted on the item", async () => {
  art.resetArtCache();
  art.rememberArt("lg1", { poster: "https://image.tmdb.org/t/p/w342/p.jpg", backdrop: "https://image.tmdb.org/t/p/w780/b.jpg", title: "Logo", logo: "/logoEs.png" });
  const it = art.painted({ id: "lg1", ref: "x", kind: "movie", title: "Logo" });
  assert.equal(it.logo, "https://image.tmdb.org/t/p/w500/logoEs.png");
  art.rememberArt("lg2", { poster: "https://image.tmdb.org/t/p/w342/p.jpg", title: "Bad", logo: "https://evil.test/x.png" });
  assert.equal(art.painted({ id: "lg2", ref: "y", kind: "movie", title: "Bad" }).logo, undefined, "only a TMDB path");
});

test("the catalog's home.json art seeds the cache: painted at once (poster, backdrop, logo), never asked of TMDB; bad paths ignored", () => {
  art.resetArtCache();
  const n = art.seedArt({ A1: { p: "/pa.jpg", b: "/ba.jpg", l: "/la.png" }, A2: { b: "/bb.jpg" }, A3: { p: "https://evil.test/x.jpg" }, A4: null });
  assert.equal(n, 2);
  const a = art.painted({ id: "A1", ref: "x", kind: "movie", title: "Uno", poster: "https://portal/p.jpg" });
  assert.equal(a.poster, "https://image.tmdb.org/t/p/w342/pa.jpg");
  assert.equal(a.backdrop, "https://image.tmdb.org/t/p/w780/ba.jpg");
  assert.equal(a.logo, "https://image.tmdb.org/t/p/w500/la.png");
  assert.equal(a.title, "Uno", "no TMDB name from the home: the portal's stays");
  assert.deepEqual(art.unknownArt([{ id: "A1", kind: "movie" }, { id: "A2", kind: "movie" }, { id: "A3", kind: "movie" }]).map((i) => i.id), ["A3"]);
  assert.equal(art.seedArt(undefined), 0);
  assert.equal(art.seedArt([1, 2]), 0);
});

test("seedArt and rememberArt only mark the map dirty: flushArt writes it once, and a second flush writes nothing", async () => {
  const k = await device({ tmdb: false });
  let writes = 0;
  const set = k.kino.storage.set.bind(k.kino.storage);
  k.kino.storage.set = (key, v) => { if (key === "o2:art2") writes++; return set(key, v); };
  art.seedArt({ S1: { p: "/s1.jpg" } });
  art.seedArt({ S2: { p: "/s2.jpg" } });
  art.rememberArt("S3", null);
  assert.equal(writes, 0, "nothing written until the call ends");
  art.flushArt();
  art.flushArt();
  assert.equal(writes, 1);
  assert.ok(k.kino.storage.get("o2:art2").includes("/s2.jpg"));
});
