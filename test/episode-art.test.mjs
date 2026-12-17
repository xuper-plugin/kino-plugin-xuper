// Absolute TMDB mapping (portal splits a show TMDB keeps as one season) and the season-art fallback.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.kino = { lang: "es" };
const { enrich, rawDetail } = await import("../src/episodeEnrich.js");
const { absoluteRange } = await import("../src/seasonRuns.js");

const eps = (n, from = 1) => Array.from({ length: n }, (_, i) => ({ episode: i + 1, name: `Ep ${from + i}`, overview: "o", still: `/s${from + i}.jpg`, airDate: "", runtimeMinutes: 0 }));
/** Fake src/tmdb.js: `counts` = TMDB seasons, `asked` records seasonEpisodes calls. */
function fakeTmdb(counts, asked = []) {
  let start = 1;
  const bySeason = new Map(counts.map((c) => { const e = eps(c.count, start); start += c.count; return [c.season, e]; }));
  return {
    seriesByImdb: async () => ({ tmdbId: 9, title: "T", poster: "", backdrop: "" }),
    seriesSeasons: async () => counts,
    seasonEpisodes: async (_id, season) => { asked.push(season); return bySeason.get(season) ?? null; },
  };
}
const PORTAL = { 1: 24, 2: 13, 3: 13, 4: 12 };
const sibs = Object.keys(PORTAL).map((n) => ({ contentId: `S${n}`, seasonNumber: String(n) }));
const detail = (n, published = PORTAL[n]) => ({
  keyWords: "tt1234567", name: "Tokyo Revengers", volumnCount: PORTAL[n], sameSeasonSeriesList: sibs,
  simpleProgramList: Array.from({ length: published }, (_, i) => ({ contentId: `E${n}_${i + 1}`, seriesNumber: String(i + 1), name: `Capítulo ${i + 1}` })),
});
const fetcher = (over = {}) => async (id) => {
  if (over[id] === "fail") throw new Error("down");
  return over[id] ?? detail(Number(id.slice(1)));
};
const run = (n, counts, fetchSibling = fetcher(), asked) =>
  enrich(rawDetail(detail(n, n === 4 ? 11 : undefined), `S${n}`), fakeTmdb(counts, asked), undefined, fetchSibling);

test("absolute: T4 (declared 12, 11 published) maps to TMDB 51..62", async () => {
  const { extra } = await run(4, [{ season: 1, count: 63 }]);
  assert.equal(extra.get(1).still, "/s51.jpg");
  assert.equal(extra.get(11).still, "/s61.jpg");
});

test("absolute: T1 maps 1..24 and T2 starts at 25", async () => {
  assert.equal((await run(1, [{ season: 1, count: 63 }])).extra.get(24).still, "/s24.jpg");
  assert.equal((await run(2, [{ season: 1, count: 63 }])).extra.get(1).still, "/s25.jpg");
});

test("guards: gap in sibling numbers, oversized portal, failed sibling call -> no stills", async () => {
  const gap = rawDetail({ ...detail(4), sameSeasonSeriesList: sibs.filter((s) => s.seasonNumber !== "3") }, "S4");
  assert.equal((await enrich(gap, fakeTmdb([{ season: 1, count: 63 }]), undefined, fetcher())).extra.size, 0);
  assert.equal((await run(4, [{ season: 1, count: 40 }])).extra.size, 0);
  assert.equal((await run(4, [{ season: 1, count: 63 }], fetcher({ S2: "fail" }))).extra.size, 0);
});

test("direct match wins and fetches only its TMDB season; sibling calls never happen", async () => {
  const asked = [];
  let sibCalls = 0;
  const { extra } = await run(3, [{ season: 1, count: 24 }, { season: 2, count: 13 }, { season: 3, count: 13 }, { season: 4, count: 12 }], async () => { sibCalls++; return null; }, asked);
  assert.equal(extra.get(1).still, "/s38.jpg");
  assert.deepEqual(asked, [3]);
  assert.equal(sibCalls, 0);
});

test("absoluteRange fetches only the overlapping TMDB seasons", () => {
  const p = [1, 2, 3, 4].map((n) => ({ number: n, count: PORTAL[n] }));
  assert.deepEqual(absoluteRange(p, 3, [{ season: 1, count: 24 }, { season: 2, count: 13 }, { season: 3, count: 13 }, { season: 4, count: 12 }]), { offset: 37, tmdbSeasons: [3] });
  assert.equal(absoluteRange(p.slice(0, 1), 1, [{ season: 1, count: 63 }]), null);   // single portal season: today's behaviour
});
