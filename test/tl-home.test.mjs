// TeleLatino's pre-built home (src/tlHome.js): the Populares tab's hero and rails, Kino's Home, the Spanish row names, the
// hero's text, the search's adult/ids, `searchHere`, the movie's TMDB details and the 3.1.21 wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { installKino, res } from "./helpers/fake-kino.mjs";

globalThis.kino = { lang: "es", config: {} };
const api = await import("../src/api.js");
const catalog = await import("../src/catalog.js");
const data = await import("../src/data.js");
const tl = await import("../src/tlHome.js");
const { screen, screenEvent } = await import("../src/screen.js");
const { catalogView, heroText } = await import("../src/screenView.js");
const { fromLegacyHome, sectionView, seal } = await import("../src/v2.js");
const { decodeRef, colRef, itemRef } = await import("../src/refs.js");
const { rowNameEs, genreEs } = await import("../src/names.js");
const { beginCall } = await import("../src/flight.js");
const { TL_HOME_URL, TL_HOME_RAW, PLUGIN_VERSION } = await import("../src/config.js");

const sha256 = (t) => createHash("sha256").update(t, "utf8").digest("hex");
const FIX = JSON.parse(readFileSync(new URL("./fixtures/telelatino-home.json", import.meta.url), "utf8"));
const MANIFEST = JSON.parse(readFileSync(new URL("../kino-plugin.json", import.meta.url), "utf8"));
const homeAt = (ageMs = 0, edit = (j) => j) => { const j = JSON.parse(JSON.stringify(FIX)); j.generatedAt = new Date(Date.now() - ageMs).toISOString(); return edit(j); };
const json = (o, h = {}) => res(200, JSON.stringify(o), { "content-type": "application/json", ...h });

const A1 = "A1000000000000000000000000000000", A2 = "A2000000000000000000000000000000";
const STORED = { sections: {
  pelicula: { slider: [], rows: { recommendList: [{ name: "X", columnId: 5, assetList: [{ contentId: A1, name: "Titane", type: "1", ids: { tmdb: 77 } }] }] } },
  adultos: { slider: [], rows: { recommendList: [{ name: "Y", assetList: [{ contentId: A2, name: "Serie rara", type: "0" }] }] } },
} };
function storedCatalog() {
  const cat = seal(fromLegacyHome(STORED), 1794844780749, sha256);
  const now = Date.now();
  return {
    "o2:bearer": "bearer-token", "o2:mig": "1", "o2:intro": "1",
    "o2:cat": JSON.stringify(cat),
    "o2:catm": JSON.stringify({ h: cat.hash, gen: cat.gen, etag: '"e1"', lm: "", src: "rel", b: 3, checkedAt: now, failAt: 0, failN: 0 }),
    "o2:trial": JSON.stringify({ expiresAt: now + 3600000 }),
  };
}
const storedTl = (v) => ({ "o2:tlh": JSON.stringify(v), "o2:tlhm": JSON.stringify({ etag: '"t1"', lm: "", checkedAt: Date.now(), failAt: 0 }) });

async function device({ storage = storedCatalog(), routes = [], ...rest } = {}) {
  const k = installKino({ storage, routes, ...rest });
  await api.clearBearer();
  k.kino.storage.set("o2:bearer", "bearer-token");
  data._resetMemory();
  api._resetRateLimit?.();
  beginCall();
  return k;
}
const tlRoute = (body, h) => (url) => (url === TL_HOME_URL ? (typeof body === "function" ? body() : json(body, h)) : undefined);
const tlReqs = (k) => k.requests.filter((r) => r.url === TL_HOME_URL);

function walk(node, fn) {
  if (Array.isArray(node)) { node.forEach((n) => walk(n, fn)); return; }
  if (!node || typeof node !== "object") return;
  fn(node);
  for (const key of Object.keys(node)) if (node[key] && typeof node[key] === "object") walk(node[key], fn);
}
const all = (tree, pred) => { const out = []; walk(tree, (n) => { if (pred(n)) out.push(n); }); return out; };
const byType = (tree, type) => all(tree, (n) => n.type === type);

// ── the contract and its mapping ──

test("parseTlHome: score → rating, empty overview/year dropped, backdropLarge dropped, shelf → col, kind from the ref", () => {
  const v = tl.parseTlHome(homeAt());
  assert.equal(v.rows.length, 1);
  assert.equal(v.rows[0].col, "85231");
  const [titane, serie] = v.rows[0].items;
  assert.deepEqual(titane, { id: "A1000000000000000000000000000000", ref: "v:A1000000000000000000000000000000:1", title: "Titane", kind: "movie",
    poster: "https://image.tmdb.org/t/p/w342/b.jpg", backdrop: "https://image.tmdb.org/t/p/w780/b.jpg", year: "2021", rating: 7.1 });
  assert.equal(serie.kind, "series");
  assert.ok(!("overview" in titane) && !("backdropLarge" in titane) && !("score" in titane));
  assert.equal(v.featured[0].genre, "Horror");
  assert.equal(v.featured[0].overview, "x");
});

test("parseTlHome: rejects a file older than 12 h, another version, a row-less file; drops non-32-hex ids and a ref that does not match", () => {
  assert.equal(tl.parseTlHome(homeAt(13 * 3600000)), null);
  assert.ok(tl.parseTlHome(homeAt(11 * 3600000)));
  assert.equal(tl.parseTlHome(homeAt(0, (j) => ({ ...j, v: 2 }))), null);
  assert.equal(tl.parseTlHome(homeAt(0, (j) => ({ ...j, generatedAt: "nope" }))), null);
  assert.equal(tl.parseTlHome(null), null);
  const v = tl.parseTlHome(homeAt(0, (j) => {
    j.rows[0].items.push({ ...j.rows[0].items[0], id: "12345", ref: "v:12345:1" });                       // a short TeleLatino id
    j.rows[0].items.push({ ...j.rows[0].items[0], id: "A3000000000000000000000000000000" });             // ref names another id
    return j;
  }));
  assert.deepEqual(v.rows[0].items.map((i) => i.id), [A1, A2]);
  assert.equal(tl.parseTlHome(homeAt(0, (j) => { j.rows[0].items = [{ ...j.rows[0].items[0], id: "12345", ref: "v:12345:1" }]; return j; })), null);
});

// ── download: conditional GET, TTL, stored ──

test("revalidateTl: stores the home once, no request inside the TTL, a conditional GET after it (304 keeps it), force asks again", async () => {
  const k = await device({ storage: {}, routes: [tlRoute(() => json(homeAt(), { ETag: '"t1"' }))] });
  assert.equal(await tl.revalidateTl(), true);
  assert.ok(tl.tlHome());
  assert.equal(JSON.parse(k.store.get("o2:tlhm")).etag, '"t1"');
  assert.equal(await tl.revalidateTl(), false);
  assert.equal(tlReqs(k).length, 1, "inside the TTL: no request");
  const m = JSON.parse(k.store.get("o2:tlhm")); m.checkedAt = Date.now() - 2 * 3600000; k.store.set("o2:tlhm", JSON.stringify(m));
  const before = k.store.get("o2:tlh");
  const k2 = await device({ storage: Object.fromEntries(k.store), routes: [tlRoute(() => res(304, ""))] });
  assert.equal(await tl.revalidateTl(), false);
  assert.equal(tlReqs(k2)[0].headers["If-None-Match"], '"t1"');
  assert.equal(k2.store.get("o2:tlh"), before);
  await tl.revalidateTl({ force: true });
  assert.equal(tlReqs(k2).length, 2);
});

test("revalidateTl: an old or invalid file is never stored, and a failure waits before asking again", async () => {
  for (const body of [homeAt(13 * 3600000), { v: 1, rows: "x" }, "{not json"]) {
    const k = await device({ storage: {}, routes: [tlRoute(() => res(200, typeof body === "string" ? body : JSON.stringify(body)))] });
    assert.equal(await tl.revalidateTl(), false);
    assert.equal(k.store.has("o2:tlh"), false);
    assert.equal(await tl.revalidateTl(), false);
    assert.equal(tlReqs(k).length, 1, "the retry waits");
  }
  const k = await device({ storage: {}, routes: [tlRoute(() => res(503, ""))] });
  assert.equal(await tl.revalidateTl(), false);
  assert.equal(tl.tlHome(), null);
  assert.equal(k.store.has("o2:tlh"), false);
});

test("tlHome: a stored copy that turned older than 12 h is not used", async () => {
  const stale = { ...tl.parseTlHome(homeAt()), at: Date.now() - 13 * 3600000 };
  await device({ storage: storedTl(stale) });
  assert.equal(tl.tlHome(), null);
});

// ── shelf refs, rows, Kino's Home ──

test("shelf:<col>:<name> decodes as the column; tlHomeRows maps it to col:<col> and copies ids/adult from the stored catalog", async () => {
  assert.deepEqual(decodeRef("shelf:85231:Body Horror"), { kind: "column", columnId: "85231" });
  assert.equal(decodeRef("shelf:x:y").kind, "unknown");
  await device({ storage: { ...storedCatalog(), ...storedTl(tl.parseTlHome(homeAt())) } });
  const rows = tl.tlHomeRows(data.catalog());
  assert.equal(rows[0].ref, colRef("85231"));
  assert.deepEqual(rows[0].items[0].ids, { tmdb: 77 });
  assert.equal(rows[0].items[1].adult, true);
  assert.equal(rows[0].items[0].adult, undefined);
  // the hero keeps adult titles out (Kino does not gate a heroCard)
  const v = tl.tlView(data.catalog());
  assert.equal(v.slides.length, 1);
  assert.equal(v.rails[0].items.length, 2);
});

test("home(): TeleLatino's rows with Spanish names; v2's section rows when the file is missing, invalid or old", async () => {
  let k = await device({ routes: [tlRoute(() => json(homeAt()))] });
  let rows = await catalog.home();
  assert.deepEqual(rows.map((r) => [r.id, r.title, r.titleEn, r.ref]), [["Body_Horror", "Terror corporal", "Body Horror", "col:85231"]]);
  assert.equal(tlReqs(k).length, 1);
  for (const route of [tlRoute(() => res(404, "")), tlRoute(() => json(homeAt(13 * 3600000))), tlRoute(() => res(200, "{"))]) {
    await device({ routes: [route] });
    rows = await catalog.home();
    assert.ok(rows.length && rows.every((r) => r.id.startsWith("sec-")), "v2 fallback");
  }
});

test("browse(shelf:…) pages the portal column like col:…", async () => {
  await device({ routes: [(url) => (url.includes("/column/") ? json({ results: { items: [{ contentId: A1, name: "Titane", type: "1", posterList: [] }], total: 1 } }) : undefined)] });
  const page = await catalog.browse("shelf:85231:Body Horror");
  assert.equal(page.items[0].id, A1);
});

// ── Populares ──

const RAILS = (v) => byType(v, "titleRail");
async function populares(storage, opts = {}) { await device({ storage }); beginCall(); return screen({ state: { tab: "populares" }, ...opts }); }

test("Populares draws TeleLatino's hero and rails; the other tabs keep v2", async () => {
  const v = await populares({ ...storedCatalog(), ...storedTl(tl.parseTlHome(homeAt())) });
  const hero = byType(v, "heroCard")[0];
  assert.equal(hero.title, "La sustancia");
  assert.equal(hero.text, "Terror · ★ 7.9 · x");
  assert.equal(hero.image, "https://image.tmdb.org/t/p/w1280/a.jpg");
  const rail = RAILS(v)[0];
  assert.equal(rail.title, "Terror corporal");
  assert.equal(rail.titleEn, "Body Horror");
  assert.equal(rail.ref, "col:85231");
  assert.equal(rail.items[0].rating, 7.1);
  beginCall();
  const peli = await screen({ state: { tab: "pelicula" } });
  assert.equal(RAILS(peli)[0].title, "X");
});

test("Populares falls back to v2 when the home is absent or too old", async () => {
  const stale = { ...tl.parseTlHome(homeAt()), at: Date.now() - 13 * 3600000 };
  for (const extra of [{}, storedTl(stale)]) {
    const v = await populares({ ...storedCatalog(), ...extra });
    assert.ok(!RAILS(v).some((r) => r.ref === "col:85231"));
  }
});

test("open stores the home once (one conditional GET per TTL) and moves the screen's rev", async () => {
  const k = await device({ routes: [tlRoute(() => json(homeAt(), { ETag: '"t1"' }))] });
  beginCall();
  const out = await screenEvent({ name: "open", state: {} });
  assert.ok(out.state && /\.[0-9a-z]+$/.test(out.state.rev), "rev carries the home's token");
  beginCall();
  const again = await screenEvent({ name: "open", state: {} });
  assert.equal(again.state && again.state.rev, undefined, "nothing changed: no new rev");
  assert.equal(tlReqs(k).length, 1);
});

const noCatalog = () => { const { "o2:cat": _c, "o2:catm": _m, ...rest } = storedCatalog(); return rest; };

test("first opening, no catalog stored: Populares paints with TeleLatino's home (hero and rails, no filter), without a request to the catalog", async () => {
  const k = await device({ storage: noCatalog(), routes: [tlRoute(() => json(homeAt(), { ETag: '"t1"' })), (url) => (url !== TL_HOME_URL && /home\.json|matches\.json|index\.json/.test(url) ? res(503, "") : undefined)] });
  beginCall();
  const out = await screenEvent({ name: "open", state: {} });
  assert.ok(out.state && /\.[0-9a-z]+$/.test(out.state.rev), "open answers with the home's rev");
  assert.equal(k.requests.filter((r) => r.url !== TL_HOME_URL && r.url !== TL_HOME_RAW && /home\.json|matches\.json|index\.json/.test(r.url)).length, 0, "open does not wait for the catalog");
  assert.equal(k.requests.filter((r) => /trial/.test(r.url)).length, 0, "nor for the trial");
  beginCall();
  const v = await screen({ state: out.state });
  assert.equal(byType(v, "heroCard")[0].title, "La sustancia");
  assert.equal(RAILS(v)[0].ref, "col:85231");
  assert.equal(all(v, (n) => n.key === "filter").length, 0, "no genres, no filter");
  assert.ok(v.every.some((t) => t.event === "catTick"), "the catalog comes in the tick");
  assert.ok(!all(v, (n) => n.type === "Skeleton").length, "no skeleton");
});

test("catTick loads the catalog and matches once and drops its own timer; nothing asks index.json", async () => {
  const legacy = JSON.parse(readFileSync(new URL("./fixtures/home.reduced.json", import.meta.url), "utf8"));
  const k = await device({ storage: { ...noCatalog(), ...storedTl(tl.parseTlHome(homeAt())) }, routes: [
    (url) => (url.endsWith("/home.json") && url !== TL_HOME_URL ? res(200, JSON.stringify({ ...legacy, generatedAt: 1794844780749 }), { ETag: '"e1"' }, { binary: true }) : undefined),
    (url) => (url.endsWith("/matches.json") ? res(503, "") : undefined)] });
  beginCall();
  const out = await screenEvent({ name: "catTick", state: {} });
  assert.equal(out.state.catTried, true);
  assert.ok(out.state.rev);
  assert.ok(data.catalog());
  assert.equal(k.requests.filter((r) => r.url.includes("index.json")).length, 0);
  beginCall();
  const v = await screen({ state: out.state });
  assert.ok(!(v.every || []).some((t) => t.event === "catTick"));
  assert.equal(all(v, (n) => n.key === "filter").length, 1, "genres are back with the catalog");
});

test("Kino's screen rules drop no node of Populares without the catalog (TeleLatino only)", { skip: !existsSync(process.env.KINO_SCREEN_KIT || "C:/dev/kino-app/plugins/sdk/screen.mjs") && "Kino's kit is not here" }, async () => {
  const { checkScreenTree } = await import(pathToFileURL(process.env.KINO_SCREEN_KIT || "C:/dev/kino-app/plugins/sdk/screen.mjs").href);
  for (const lang of ["es", "en"]) for (const dev of ["phone", "tv"]) {
    await device({ storage: { ...noCatalog(), ...storedTl(tl.parseTlHome(homeAt())) }, lang });
    beginCall();
    const v = await screen({ state: { tab: "populares" }, device: dev, caps: ["searchHere"] });
    assert.ok(byType(v, "heroCard").length, "the hero is there");
    const r = checkScreenTree(v, lang, undefined, { apiVersion: MANIFEST.apiVersion });
    assert.deepEqual(r.dropped, [], lang + " " + dev);
  }
});

test("Kino's screen rules drop no node of Populares with the home (ES/EN × phone/TV)", { skip: !existsSync(process.env.KINO_SCREEN_KIT || "C:/dev/kino-app/plugins/sdk/screen.mjs") && "Kino's kit is not here" }, async () => {
  const { checkScreenTree } = await import(pathToFileURL(process.env.KINO_SCREEN_KIT || "C:/dev/kino-app/plugins/sdk/screen.mjs").href);
  for (const lang of ["es", "en"]) for (const device of ["phone", "tv"]) {
    const k = await (async () => device_(lang))();
    void k;
    beginCall();
    const v = await screen({ state: { tab: "populares" }, device, caps: ["searchHere"] });
    const r = checkScreenTree(v, lang, undefined, { apiVersion: MANIFEST.apiVersion });
    assert.deepEqual(r.dropped, [], lang + " " + device);
  }
  async function device_(lang) { return device({ storage: { ...storedCatalog(), ...storedTl(tl.parseTlHome(homeAt())) }, lang }); }
});

// ── names and hero text ──

test("rowNameEs / genreEs: known English names in Spanish, the rest as they come; every tab's rails use it", () => {
  assert.equal(rowNameEs("All"), "Todo");
  assert.equal(rowNameEs("Deep Sea Survival"), "Supervivencia en el mar");
  assert.equal(rowNameEs("Horror"), "Terror");
  assert.equal(rowNameEs("Estrenos"), "Estrenos");
  assert.equal(genreEs("Sci-Fi"), "Ciencia ficción");
  const v = catalogView({ tab: "series", view: { slides: [], genres: [], all: [], rails: [{ title: "All", items: [{ id: "a", title: "a", kind: "movie", ref: "v:a:1" }] }] } });
  const rail = RAILS(v)[0];
  assert.equal(rail.title, "Todo");
  assert.equal(rail.titleEn, "All");
});

test("heroText: genre (from tags, else kind) · ★ score · synopsis; each only when there is one", () => {
  installKino({ lang: "es" });
  assert.equal(heroText({ kind: "movie", genre: "Horror", rating: 7.9, text: "Algo" }), "Terror · ★ 7.9 · Algo");
  assert.equal(heroText({ kind: "series" }), "Serie");
  assert.equal(heroText({ kind: "movie", rating: 8 }), "Película · ★ 8.0");
  // a v2 slide takes its genre and rating from the stored item that has its id
  const legacy = { sections: { populares: { slider: [{ contentId: "S1", name: "S", type: "1", description: "sinopsis", posterList: [{ fileType: "stage", fileUrl: "https://x/h.jpg" }] }],
    rows: { recommendList: [{ name: "R", assetList: [{ contentId: "S1", name: "S", type: "1", tags: "Action,Drama", score: 8.2 }] }] } } } };
  const v = catalogView({ tab: "populares", view: sectionView(fromLegacyHome(legacy), "populares") });
  assert.equal(byType(v, "heroCard")[0].text, "Acción · ★ 8.2 · sinopsis");
});

// ── search ──

test("search: 18+ titles carry adult and known titles carry the publisher's ids, like «Ver más»", async () => {
  const cards = { programResult: { list: [{ contentId: A1, name: "Titane", type: "1", posterList: [] }, { contentId: A2, name: "Serie rara", type: "0", posterList: [] }] } };
  await device({ routes: [(url) => (url.includes("/search/egress") ? json({ results: cards }) : undefined)] });
  const items = await catalog.search({ q: "titane" });
  const by = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.deepEqual(by[A1].ids, { tmdb: 77 });
  assert.equal(by[A1].adult, undefined);
  assert.equal(by[A2].adult, true);
});

test("searchHere: Kino's own search from the button; without the capability, our sheet stays", () => {
  const view = { slides: [], genres: [], all: [], rails: [] };
  const withHere = catalogView({ tab: "populares", view, caps: ["searchHere", "immersive"] });
  const btn = all(withHere, (n) => n.key === "search")[0];
  assert.deepEqual(btn.onPressed, { go: { search: { q: "" } } });
  assert.equal(all(withHere, (n) => n.key === "searchSheet").length, 0);
  const without = catalogView({ tab: "populares", view });
  assert.deepEqual(all(without, (n) => n.key === "search")[0].onPressed, { ui: [{ open: "searchSheet" }] });
  assert.equal(all(without, (n) => n.key === "searchSheet").length, 1);
});

// ── details with TMDB ──

test("details: poster, backdrop and Spanish title from TMDB's /find by IMDb; the ids stay when TMDB fails", async () => {
  const MOVIE = { results: { detail: { name: "The Matrix", keyWords: "tt0133093" }, related: [] } };
  const k = await device({ routes: [(url) => (url.includes("/item/egress") ? json(MOVIE) : undefined)] });
  const calls = [];
  k.kino.tmdb = async (path, params) => { calls.push([path, params]); return { movie_results: [{ id: 603, title: "Matrix", poster_path: "/p.jpg", backdrop_path: "/b.jpg" }] }; };
  const d = await catalog.details(itemRef("101", "1"));
  assert.deepEqual(calls[0], ["/find/tt0133093", { external_source: "imdb_id", language: "es-MX" }]);
  assert.deepEqual(d, { ids: { imdb: "tt0133093" }, title: "Matrix", poster: "https://image.tmdb.org/t/p/w342/p.jpg", backdrop: "https://image.tmdb.org/t/p/w1280/b.jpg" });
  beginCall();
  k.kino.tmdb = async () => { throw new Error("no_tmdb_key"); };
  assert.deepEqual(await catalog.details(itemRef("101", "1")), { ids: { imdb: "tt0133093" } });
});

// ── wiring ──

test("wiring: 3.1.28, a description, LF files, the home is fetched from a host fetchHosts covers, keys under o2:", () => {
  assert.equal(PLUGIN_VERSION, "3.1.28");
  assert.equal(MANIFEST.version, "3.1.28");
  assert.equal(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version, "3.1.28");
  assert.equal(MANIFEST.description, "Películas, series y TV en vivo para Kino. Entra con un toque.");
  assert.equal(MANIFEST.fetchHosts, "any", "github.com and *.githubusercontent.com (the Release's redirect) are covered");
  assert.equal(new URL(TL_HOME_URL).hostname, "github.com");
  for (const f of ["../kino-plugin.json", "../plugin.js", "../src/tlHome.js", "../src/names.js"]) assert.ok(!readFileSync(new URL(f, import.meta.url), "utf8").includes("\r"), f + " is LF");
  assert.match(readFileSync(new URL("../src/tlHome.js", import.meta.url), "utf8"), /"o2:tlh"/);
  const bundle = readFileSync(new URL("../plugin.js", import.meta.url), "utf8");
  assert.ok(bundle.includes("o2:tlh") && bundle.includes('"3.1.28"'), "the bundle is rebuilt");
});

// ── 3.1.21: the catalog downloads during the welcome; Home does not wait for it ──

async function gate(storage) {
  await device({ storage });
  await api.clearBearer();
  data._resetMemory();
  beginCall();
}
const hasTick = (v) => (v.every || []).some((t) => t.event === "catTick");

test("welcome views without a Bearer carry catTick while no catalog is stored; with one, or once tried, they do not", async () => {
  const { "o2:intro": _i, ...noIntro } = noCatalog();
  await gate(noIntro);
  assert.ok(hasTick(await screen({ state: {} })), "introView");
  assert.ok(!hasTick(await screen({ state: { catTried: true } })), "tried: once per opening");
  await gate(noCatalog());
  assert.ok(hasTick(await screen({ state: {} })), "loadingView");
  await gate(storedCatalog());
  assert.ok(!hasTick(await screen({ state: {} })), "with a catalog: no tick");
  const { "o2:intro": _j, ...withCatNoIntro } = storedCatalog();
  await gate(withCatNoIntro);
  assert.ok(!hasTick(await screen({ state: {} })));
});

test("catTick without a Bearer downloads the catalog and does not throw", async () => {
  const legacy = JSON.parse(readFileSync(new URL("./fixtures/home.reduced.json", import.meta.url), "utf8"));
  await device({ storage: noCatalog(), routes: [
    (url) => (url.endsWith("/home.json") && url !== TL_HOME_URL ? res(200, JSON.stringify({ ...legacy, generatedAt: 1794844780749 }), { ETag: '"e1"' }, { binary: true }) : undefined),
    (url) => (url.endsWith("/matches.json") ? res(503, "") : undefined)] });
  await api.clearBearer();
  beginCall();
  const out = await screenEvent({ name: "catTick", state: {} });
  assert.equal(out.state.catTried, true);
  assert.ok(data.catalog());
});

test("introView with every passes Kino's screen rules: no node dropped", { skip: !existsSync("C:/dev/kino-app/plugins/sdk/screen.mjs") }, async () => {
  const { checkScreenTree } = await import(pathToFileURL("C:/dev/kino-app/plugins/sdk/screen.mjs").href);
  const { "o2:intro": _i, ...noIntro } = noCatalog();
  await gate(noIntro);
  const v = await screen({ state: {} });
  assert.ok(hasTick(v));
  const r = checkScreenTree(v, "es", undefined, { apiVersion: MANIFEST.apiVersion });
  assert.deepEqual(r.dropped, []);
});

test("home() with no catalog and a valid TeleLatino home does not ask for the catalog; without it, the old path", async () => {
  const k = await device({ storage: noCatalog(), routes: [tlRoute(() => json(homeAt())), (url) => (url !== TL_HOME_URL && url !== TL_HOME_RAW && /home\.json|index\.json/.test(url) ? res(503, "") : undefined)] });
  const rows = await catalog.home();
  assert.equal(rows[0].id, "Body_Horror");
  assert.equal(k.requests.filter((r) => r.url !== TL_HOME_URL && r.url !== TL_HOME_RAW && /home\.json|index\.json/.test(r.url)).length, 0);
  const k2 = await device({ storage: noCatalog(), routes: [tlRoute(() => res(404, "")), (url) => (url !== TL_HOME_URL && url !== TL_HOME_RAW && /home\.json|index\.json/.test(url) ? res(503, "") : undefined)] });
  await assert.rejects(() => catalog.home());
  assert.ok(k2.requests.some((r) => r.url !== TL_HOME_URL && r.url !== TL_HOME_RAW && /home\.json|index\.json/.test(r.url)), "the catalog was asked");
});
