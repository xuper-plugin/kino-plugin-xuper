// Xuper 2.6.9's VOD catalog restored in src/vod/ (home rows, "Ver más", Categorías, search, details, the 18+ root), against a
// fake portal (no network), plus the wiring: catalog.js, the Home screen and the `[mnv]` log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { installKino } from "./helpers/fake-kino.mjs";
import { home, browse, categories, search, details } from "../src/catalog.js";
import { _setPortal } from "../src/vod/vod.js";
import { decodeRef } from "../src/refs.js";
import { encodeMagis, decodeMagis, encodeChapter } from "../src/legacy.js";
import { sortSeasons } from "../src/vod/search.js";
import { parseTree } from "../src/vod/homeTree.js";
import { screen, screenEvent, _resetHomeRows } from "../src/screen.js";
import { clearBearer } from "../src/api.js";

const RANK = process.env.KINO_RANK_KIT || "C:/dev/kino-app/plugins/sdk/kino-rank.mjs";
const rank = existsSync(RANK) ? await import(new URL("file:///" + RANK).href) : null;

const icon = (n) => [{ fileType: "icon", fileUrl: `https://img.test/${n}-icon.jpg` }, { fileType: "poster", fileUrl: `https://img.test/${n}-poster.jpg` }];
const asset = (id, name, extra = {}) => ({ contentId: id, name, programType: "movie", tags: "Action,Drama", score: "7.5", description: "d " + id, posterList: icon(id), ...extra });
const many = (prefix, n, extra = {}) => Array.from({ length: n }, (_, i) => asset(`${prefix}${i + 1}`, `${prefix} ${i + 1}`, { ...extra, score: String(9 - i * 0.1) }));
const tree = (...cols) => ({ totalSize: 1, recommendList: cols.map(([name, assets]) => ({ columnId: 1, name, assetList: assets })) });
// 8 action movies (a genre row), a year section (recent row), 7 action series, one anime, kids.
const ROOTS = {
  masnew_movies: tree(["2026", many("m", 8)], ["Clasicos", [asset("old", "Clasico", { tags: "Drama" })]]),
  masnew_series: tree(["Series", many("s", 7, { programType: "teleplay" })]),
  masnew_anime: tree(["Anime", [asset("a1", "Anime Uno T2", { programType: "teleplay" }), asset("a2", "Anime Uno T1", { programType: "teleplay" })]]),
  masnew_kids: tree(["Kids", [asset("k1", "Kid", { tags: "Family" })]]),
  masnew_adult: tree(["18", [asset("x1", "Adulto Uno"), asset("xs", "Adulto Serie", { programType: "teleplay" })]]),
};
let calls;
const portal = async (path, bean) => {
  calls.push(path + (bean.columnCode ? ":" + bean.columnCode : ""));
  if (path === "getNextColumns") { if (ROOTS[bean.columnCode]) return ROOTS[bean.columnCode]; throw new Error("no column"); }
  if (path === "v3/searchByName") return { searchItemList: [{ itemList: [asset("m1", "m 1"), asset("s1", "Serie T1", { programType: "teleplay" }), asset("s2", "Serie T2", { programType: "teleplay" }), asset("xp", "Porno", { tags: "Adult" })] }] };
  if (path === "v4/getItemData") return { assetData: { name: "m 1", keyWords: bean.contentId === "m1" ? "tt1234567" : "" } };
  throw new Error("no handler " + path);
};
function setup(bearer = true, lang = "es") {
  const k = installKino({ noFetch: true, lang, storage: bearer ? { "o2:bearer": "bearer-token" } : {} });
  globalThis.kino = k.kino;
  if (rank) globalThis.kino.rank = { filterRelevant: rank.filterRelevant, shortQuery: rank.shortQuery, sortBySimilarity: rank.sortBySimilarity };
  calls = [];
  _setPortal(portal); _resetHomeRows();
  return k;
}
const done = () => _setPortal(undefined);

test("home: classified rows (2.6.9), each with a `magis1:` ref and a row id for «Ver más»", async () => {
  setup();
  try {
    const rows = await home();
    const ids = rows.map((r) => r.id);
    assert.ok(ids.includes("magis_recent_peliculas") && ids.includes("magis_top_series") && ids.includes("magis_g_peliculas_action"), ids.join());
    assert.equal(rows.find((r) => r.id === "magis_g_peliculas_action").genre, "peliculas");
    assert.equal(rows.find((r) => r.id === "magis_g_peliculas_action").title, "Acción · Películas");
    for (const r of rows) for (const i of r.items) { const m = decodeMagis(i.ref); assert.equal(m.contentId, i.id); assert.equal(i.ref, `magis1:${m.programType}:0:${i.id}`); }
    assert.deepEqual([...new Set(calls)].sort(), ["getNextColumns:masnew_anime", "getNextColumns:masnew_kids", "getNextColumns:masnew_movies", "getNextColumns:masnew_series"]);
    // a series card is `series`, a movie card `movie`, ids that Kino cannot use are dropped
    assert.equal(rows.find((r) => r.id === "magis_top_series").items[0].kind, "series");
  } finally { done(); }
});

test("a ref of 2.x's own form decodes as the same title (refs.js / legacy.js)", () => {
  assert.deepEqual(decodeRef("magis1:teleplay:0:s1"), { kind: "legacy", contentId: "s1", programType: "teleplay", episode: 0, isSeries: true });
  assert.equal(encodeMagis({ contentId: "s1", programType: "teleplay", episode: 0 }), "magis1:teleplay:0:s1");
  assert.equal(encodeChapter(3, "s1"), "magis1:teleplay:3:s1");
  assert.equal(decodeMagis("magis1:movie:0:a:b").contentId, "a:b");
});

test("browse: a row page, unknown rows are not_found, a foreign ref is empty, the 18+ tile lists movies only", async () => {
  setup();
  try {
    const p = await browse("magis_top_peliculas");
    assert.ok(p.items.length >= 8 && p.next === undefined);
    await assert.rejects(() => browse("magis_g_peliculas_nope"), (e) => e.code === "not_found");
    assert.deepEqual(await browse("nothing-of-ours"), { items: [], next: null });
    const a = await browse("magis_adultos");
    assert.deepEqual(a.items.map((i) => i.id), ["x1"]);
    assert.ok(a.items.every((i) => i.adult === true));
  } finally { done(); }
});

test("categories: a tile per row, the 18+ tile last; none without a Bearer", async () => {
  setup();
  try {
    const tiles = await categories();
    assert.ok(tiles.length > 3);
    assert.deepEqual(tiles.at(-1), { id: "magis_adultos", title: "18+", ref: "magis_adultos", adult: true });
    assert.ok(tiles.every((t) => t.title.length <= 40 && t.ref === t.id));
    await clearBearer();
    assert.deepEqual(await categories(), []);
  } finally { done(); }
});

test("search: ranked, one entry per series, 18+ marked; scoped search filters one row", async (t) => {
  if (!rank) return t.skip("Kino's rank kit is not on this machine");
  setup();
  try {
    const out = await search({ q: "m 1", type: "any", season: 0, episode: 0, originalTitle: "", altTitles: [] });
    assert.equal(out[0].id, "m1");
    const all = await search("Serie");
    assert.deepEqual(all.filter((i) => i.kind === "series").map((i) => i.title), ["Serie"]);   // T1/T2 collapse to one entry, tag dropped
    assert.equal(decodeMagis(all.find((i) => i.kind === "series").ref).programType, "teleplay");
    const porn = await search("Porno");
    assert.equal(porn[0].adult, true);
    const scoped = await search({ q: "m 3", within: "magis_top_peliculas" });
    assert.ok(scoped.items.some((i) => i.id === "m3"));   // only the row's own items
    assert.equal(await search({ q: "x", within: "L:supertv:x" }), null);
  } finally { done(); }
});

test("sortSeasons: a series' seasons end up in order, movies do not shift", () => {
  const it = (t, p) => ({ c: t, t, ...(p ? { p } : {}) });
  assert.deepEqual(sortSeasons([it("Pelicula A"), it("Dragon Ball T4", "teleplay"), it("Dragon Ball T2", "teleplay"), it("Pelicula B"), it("Dragon Ball T1", "teleplay")]).map((x) => x.t),
    ["Pelicula A", "Dragon Ball T1", "Dragon Ball T2", "Pelicula B", "Dragon Ball T4"]);
});

test("details: a movie's IMDb id from the portal's keyWords; a series, a foreign ref or no id → null", async () => {
  setup();
  try {
    assert.deepEqual(await details(encodeMagis({ contentId: "m1", programType: "movie" })), { ids: { imdb: "tt1234567" } });
    assert.equal(await details(encodeMagis({ contentId: "m2", programType: "movie" })), null);
    assert.equal(await details(encodeMagis({ contentId: "s1", programType: "teleplay" })), null);
    assert.equal(await details("L:supertv:x"), null);
  } finally { done(); }
});

test("without a Bearer: nothing is asked", async () => {
  setup(false);
  try {
    await clearBearer();
    assert.deepEqual(await home(), []);
    assert.deepEqual(await search("a"), []);
    await assert.rejects(() => browse("magis_top_peliculas"), (e) => e.code === "auth_required");
    assert.deepEqual(calls, []);
  } finally { done(); }
});

test("[mnv] log: one line per column (ok / FAIL with the portal's code and message), a summary, and no keys", async () => {
  const k = setup();
  const { PortalError } = await import("../src/sources/xuper.js").then((m) => ({ PortalError: null, ...m }));
  _setPortal(async (path, bean) => {
    if (bean.columnCode === "masnew_series") { const e = new Error("版本已停止使用"); e.name = "PortalError"; e.code = "portal200001"; throw e; }
    return portal(path, bean);
  });
  try {
    const rows = await home();   // three roots answered: Home is not an error
    assert.ok(rows.length > 0);
    const lines = k.logs.filter((l) => l.startsWith("[mnv] "));
    assert.ok(lines.some((l) => /home peliculas masnew_movies ok sections=2 items=9/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /home series masnew_series FAIL code=\S+ msg=版本已停止使用/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /home roots ok=3\/4/.test(l)));
    assert.ok(!lines.some((l) => /bearer|token|key/i.test(l)));
  } finally { done(); }
});

test("every root failing: Home is a typed error that names the code, the screen logs it", async () => {
  const k = setup();
  _setPortal(async () => { throw new Error("http 500"); });
  try {
    await assert.rejects(() => home(), (e) => e.code === "unavailable" && /home failed/.test(e.message) && /http 500/.test(e.mnv));
    const out = await screenEvent({ name: "mnvLoad", state: {} });
    assert.equal(out.state.mnvTried, true);
    assert.ok(k.logs.some((l) => /^screen: mnv home failed: code=\S+ msg=http 500/.test(l)), k.logs.join("\n"));
    const view = JSON.stringify(await screen({ state: out.state, device: "phone" }));
    assert.match(view, /No se pudo cargar el cat/);
  } finally { done(); }
});

test("Home screen: loading tick, then rails with «Ver más» refs (row ids); no mnvDiag timer", async () => {
  setup();
  try {
    const first = JSON.stringify(await screen({ state: {}, device: "phone" }));
    assert.match(first, /mnvLoad/);
    const out = await screenEvent({ name: "mnvLoad", state: {} });
    const view = JSON.stringify(await screen({ state: out.state, device: "phone" }));
    assert.match(view, /"titleRail"/);
    assert.match(view, /"ref":"magis_g_peliculas_action"/);
    assert.doesNotMatch(view, /mnvLoad|mnvDiag|mnvcol/);
    assert.doesNotMatch(view, /"overview"/);
  } finally { done(); }
});

const KIT = process.env.KINO_SCREEN_KIT || "C:/dev/kino-app/plugins/sdk/screen.mjs";
test("Kino's screen rules drop no node of the Home view (rows, loading, empty, failed; ES/EN x phone/TV)", async (t) => {
  if (!existsSync(KIT)) return t.skip("Kino's kit is not on this machine");
  const { checkScreenTree } = await import(new URL("file:///" + KIT).href);
  const { catalogView } = await import("../src/screenView.js");
  setup();
  try {
    const rows = (await home()).slice(0, 12);
    for (const lang of ["es", "en"]) for (const device of ["phone", "tv"]) {
      globalThis.kino.lang = lang;
      for (const [name, args] of [["rows", { rows }], ["loading", { loading: true }], ["empty", {}], ["failed", { failed: true }]]) {
        const r = checkScreenTree(catalogView({ device, ...args }), lang, undefined, { apiVersion: 30 });
        assert.deepEqual(r.dropped, [], `${name} ${lang} ${device}`);
        assert.deepEqual(r.warnings || [], [], `${name} ${lang} ${device} warnings`);
      }
    }
  } finally { done(); }
});

test("parseTree: a column with a blank name is skipped, an asset with no contentId too", () => {
  assert.deepEqual(parseTree({ recommendList: [{ name: " ", assetList: [asset("a", "A")] }, { name: "X", assetList: [{ name: "no id" }, asset("b", "B")] }] }).map((s) => [s.name, s.items.map((i) => i.id)]), [["X", ["b"]]]);
});
