// masnewVod: pure mapping and fetchers against a fake portal (no network). Fixtures are synthetic (see their note).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homeRows, browse, searchList, details, toItems, columnRef, columnOf, PAGE_SIZE } from "../src/masnewVod.js";
import { decodeMagis } from "../src/legacy.js";

const FX = JSON.parse(readFileSync(new URL("./fixtures/masnew-vod.json", import.meta.url), "utf8"));

function fake(handlers) {
  const calls = [];
  const portal = async (path, bean) => {
    calls.push({ path, bean });
    const h = handlers[path];
    if (!h) throw new Error("no handler " + path);
    return h(bean);
  };
  return { portal, calls };
}
const byCode = (map) => (bean) => { if (!(bean.columnCode in map)) throw new Error("no column"); return map[bean.columnCode]; };

test("toItems: ids, refs that legacy decodes, art, year, dedupe, bad cards dropped", () => {
  const items = toItems(FX.movies.recommendList[0].assetList);
  assert.deepEqual(items.map((i) => i.id), ["m100", "m101"]);
  const [a, b] = items;
  assert.equal(a.poster, "https://img.test/m100-icon.jpg");     // vertical icon is the poster
  assert.equal(a.backdrop, "https://img.test/m100-stage.jpg");
  assert.equal(a.year, 2024);
  assert.equal(a.rating, 7.5);
  assert.deepEqual(a.genres, ["Accion", "Drama"]);
  assert.equal(b.kind, "movie");                                   // legacy type "1"
  assert.equal(b.poster, "https://img.test/m101.jpg");
  assert.deepEqual(decodeMagis(a.ref), { contentId: "m100", programType: "movie", episode: 0, isSeries: false });
});

test("series: season tags collapse to one clean entry, teleplay ref is a series, http art is dropped", () => {
  const items = toItems(FX.series.recommendList[0].assetList);
  assert.deepEqual(items.map((i) => [i.id, i.title, i.kind]), [["s1", "Lupin", "series"], ["s3", "Otra Serie", "series"]]);
  assert.equal(decodeMagis(items[0].ref).isSeries, true);
  assert.equal(items[1].poster, undefined);
  assert.equal(decodeMagis(items[1].ref).programType, "teleplay");  // legacy type "0"
});

test("homeRows: one row per VOD column, ref for Ver más, falls back to the next code, skips empty/failed", async () => {
  const { portal, calls } = fake({ getNextColumns: byCode({
    masnew_movies: FX.movies, masnew_series: FX.series, masnew_anime: { recommendList: [] },
  }) });
  const rows = await homeRows({}, portal);
  assert.deepEqual(rows.map((r) => r.id), ["mnv-movies", "mnv-series"]);
  assert.deepEqual(rows.map((r) => r.ref), [columnRef("masnew_movies"), columnRef("masnew_series")]);
  assert.equal(rows[0].title, "Películas");
  assert.ok(rows[0].items.length === 2);
  assert.ok(calls.some((c) => c.bean.columnCode === "masnew_seriestv"));   // tried first, failed, fell back
});

test("homeRows: past the deadline nothing is asked; every column failing throws", async () => {
  const f = fake({ getNextColumns: () => { throw new Error("boom"); } });
  assert.deepEqual(await homeRows({ deadline: Date.now() + 100 }, f.portal), []);
  assert.equal(f.calls.length, 0);
  await assert.rejects(homeRows({}, f.portal), /boom/);
});

test("browse: pages a column, cursor from totalSize, bad ref is empty", async () => {
  const { portal, calls } = fake({ getNextColumns: () => FX.movies });
  const p1 = await browse(columnRef("masnew_movies"), 1, portal);
  assert.equal(p1.next, "2");                                      // 45 total, 30 a page
  assert.deepEqual(calls[0].bean, { columnCode: "masnew_movies", pageNum: 1, pageSize: PAGE_SIZE, version: "" });
  assert.equal((await browse(columnRef("masnew_movies"), "2", portal)).next, null);
  assert.deepEqual(await browse("magis1:movie:0:x", 1, portal), { items: [], next: null });
  assert.equal(columnOf("mnvcol:a b"), null);
});

test("searchList: the whole list, not the best match", async () => {
  const { portal, calls } = fake({ "v3/searchByName": () => FX.search });
  const items = await searchList(" pelicula ", portal);
  assert.deepEqual(items.map((i) => i.id), ["m100", "m103", "s1"]);
  assert.equal(calls[0].bean.value, "pelicula");
  assert.deepEqual(await searchList("  ", portal), []);
});

test("details: sheet from assetData with the imdb id; not-masnew ref is null; TMDB is opt-in and optional", async () => {
  const { portal, calls } = fake({ "v4/getItemData": () => FX.itemMovie });
  const d = await details("magis1:movie:0:m100", {}, portal);
  assert.equal(d.title, "Pelicula Uno");
  assert.equal(d.overview, "Sinopsis.");
  assert.deepEqual(d.ids, { imdb: "tt1234567" });
  assert.equal(calls[0].bean.contentId, "m100");
  assert.equal(await details("plg1:xyz", {}, portal), null);
  const s = await details("magis1:teleplay:0:m100", { tmdb: true }, portal);   // no kino.tmdb here: simply no extras
  assert.equal(s.kind, "series");
  assert.deepEqual(s.ids, { imdb: "tt1234567" });
});
