// vod/search.js — Kino's native search over masnew (v3/searchByName). Ported from Xuper 2.6.9 (src/search.js, native
// MagisSearch): the portal call, the merge of the title's forms, the season filter and order, one entry per series and the
// item output. Not ported: the stored result cache (byteCache) and TMDB's title forms (no `titleForms` here; Kino's own
// originalTitle / altTitles still widen the query). The rank is the SDK's `kino.rank`.
import { encodeMagis, isSeries } from "../legacy.js";
import { SEASON_SOURCE, seasonFromName, collapseSeasons, displaySeriesTitle } from "../titleClean.js";

const ITEM_ID = /^[A-Za-z0-9._~-]{1,128}$/;
const MAX_OUTPUT_ITEMS = 100;   // SDK cap
const MAX_ALT_TITLES = 5;
const MAX_FULL_TITLE_RETRIES = 4;
const PAGE_SIZE = 20;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v : "");
const INT = /^[+-]?\d+$/;
const intOr0 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0);
const distinctBy = (list, keyOf) => { const seen = new Set(); return list.filter((x) => { const k = keyOf(x); if (seen.has(k)) return false; seen.add(k); return true; }); };

// The portal's `tags` are IMDb's genres; IMDb's genre for pornography is "Adult": a title tagged so is 18+.
const taggedAdult = (tags) => str(tags).split(",").some((t) => t.trim().toLowerCase() === "adult");

function wholeNumberOrNull(v) {
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  if (typeof v === "string" && INT.test(v)) { const n = Number(v); return n >= -2147483648 && n <= 2147483647 ? n : null; }
  return null;
}

const withoutSeason = (name) => (typeof name === "string" ? name : "").replace(new RegExp(SEASON_SOURCE, "giu"), "").trim().toLowerCase();

/** The same series' seasons in 1, 2, 3 order; only series items move, among the slots series already occupy. */
export function sortSeasons(items) {
  const slots = [];
  items.forEach((it, i) => { if (isSeries(it.p)) slots.push(i); });
  if (slots.length < 2) return items;
  const order = new Map();
  for (const i of slots) { const key = withoutSeason(items[i].t); if (!order.has(key)) order.set(key, order.size); }
  const sorted = slots.map((i) => items[i]).sort((a, b) =>
    order.get(withoutSeason(a.t)) - order.get(withoutSeason(b.t)) || seasonFromName(a.t) - seasonFromName(b.t));
  const out = items.slice();
  slots.forEach((i, pos) => { out[i] = sorted[pos]; });
  return out;
}

/** A portal hit → { c contentId, t title, a alias, p programType (not "movie"), y year, n episode count, m poster, b backdrop, x 1 = adult }. */
function slim(raw) {
  if (!isObj(raw)) return null;
  const c = str(raw.contentId);
  if (c.trim() === "") return null;
  const alias = str(raw.alias);
  const t = [raw.name, raw.viewPoint, raw.alias].map(str).find((s) => s.trim() !== "") ?? "";
  const out = { c, t };
  if (alias !== t && alias.trim() !== "") out.a = alias;
  const programType = str(raw.programType).trim() === "" ? "movie" : str(raw.programType);
  if (programType !== "movie") out.p = programType;
  const year = str(raw.releaseTime).slice(0, 4);
  if (/^[0-9]{4}$/.test(year)) out.y = year;
  const n = wholeNumberOrNull(raw.volumnCount) ?? wholeNumberOrNull(raw.updateCount) ?? 0;
  if (n !== 0) out.n = n;
  if (taggedAdult(raw.tags)) out.x = 1;
  if (Array.isArray(raw.posterList)) {
    for (const p of raw.posterList) {
      if (!isObj(p)) continue;
      const key = p.fileType === "icon" ? "m" : p.fileType === "poster" ? "b" : null;
      const url = str(p.fileUrl);
      if (key !== null && url.trim() !== "" && out[key] === undefined) out[key] = url;
    }
  }
  return out;
}

const eachObj = (list, f) => { if (Array.isArray(list)) for (const x of list) if (isObj(x)) f(x); };

/** The portal answers in three shapes depending on the endpoint. */
export function flatten(response) {
  const out = [];
  if (isObj(response)) {
    eachObj(response.searchItemList, (group) => eachObj(group.itemList, (x) => out.push(x)));
    if (out.length === 0) eachObj(Array.isArray(response.assetList) ? response.assetList : response.list, (x) => out.push(x));
  }
  return out;
}

/** The SDK query as the native input: type series->tv, blank->movie, anything else as is. */
function contextOf(query) {
  const q = typeof query === "string" ? { q: query } : isObj(query) ? query : {};
  const rawType = typeof q.type === "string" ? q.type.trim() : "";
  return {
    q: typeof q.q === "string" ? q.q.trim() : "",
    type: rawType === "" ? "movie" : rawType === "series" ? "tv" : rawType,
    season: intOr0(q.season),
    episode: intOr0(q.episode),
    originalTitle: typeof q.originalTitle === "string" ? q.originalTitle : "",
    altTitles: Array.isArray(q.altTitles) ? q.altTitles.filter((s) => typeof s === "string").slice(0, MAX_ALT_TITLES) : [],
  };
}

/**
 * Kino's `search(query)` → items. `call(path, bean)`: the session-bound portal call. `isAdultId(id)`: a title the 18+ root
 * lists (vod.js). Throws when EVERY portal query failed (a title found under one form is still a good result).
 */
export async function search(call, query, isAdultId = () => false) {
  const ctx = contextOf(query);
  if (ctx.q === "") return [];
  const rank = typeof kino !== "undefined" && kino ? kino.rank : null;
  const forms = distinctBy([ctx.q, ...[ctx.originalTitle, ...ctx.altTitles].filter((t) => t.trim() !== "")], (f) => f.trim().toLowerCase());
  const queries = distinctBy(forms.map((f) => (rank ? rank.shortQuery(f) : f)), (f) => f.toLowerCase());
  const seen = new Set();
  const pool = [];
  let lastError = null;

  async function fetchInto(qs) {
    for (const q of qs) {
      try {
        const resp = await call("v3/searchByName", { value: q, type: "0", columnId: "", filter: "", pageNum: 1, pageSize: PAGE_SIZE });
        for (const it of flatten(resp).map(slim)) if (it && !seen.has(it.c)) { seen.add(it.c); pool.push(it); }
      } catch (e) { lastError = e; }
    }
  }
  const titlesOf = (item) => [item.t, item.a ?? ""];
  const ranked = () => (rank ? rank.filterRelevant(rank.sortBySimilarity(pool, forms, titlesOf), forms, titlesOf) : pool.slice());

  await fetchInto(queries);
  if (pool.length === 0 && lastError !== null) throw lastError;
  let items = ranked();
  // Second chance with the FULL titles, only when nothing relevant came back.
  if (items.length === 0) {
    const asked = new Set(queries.map((s) => s.trim().toLowerCase()));
    const full = distinctBy(forms.map((f) => f.trim()).filter((f) => f !== "" && !asked.has(f.toLowerCase())), (f) => f.toLowerCase()).slice(0, MAX_FULL_TITLE_RETRIES);
    if (full.length > 0) { await fetchInto(full); items = ranked(); }
  }
  if ((ctx.type === "tv" || ctx.type === "anime") && ctx.season > 0) {
    // The requested season only; if NONE matches, all of them.
    const matching = items.filter((it) => !isSeries(it.p ?? "movie") || seasonFromName(it.t) === ctx.season);
    if (matching.length > 0) items = matching;
  }
  const out = [];
  const ordered = sortSeasons(items);
  // A search for one season keeps what it asked; every other one shows each series once (the first season shown).
  const listed = ctx.season > 0 ? ordered : collapseSeasons(ordered, (it) => ({ title: it.t, series: isSeries(it.p ?? "movie") }));
  for (const it of listed) {
    if (!ITEM_ID.test(it.c)) continue;
    const programType = it.p ?? "movie";
    const series = isSeries(programType);
    const item = {
      id: it.c,
      ref: encodeMagis({ contentId: it.c, programType, episode: ctx.episode }),
      title: it.t.trim() === "" ? it.c : series ? displaySeriesTitle(it.t) : it.t,
      kind: series ? "series" : "movie",
      year: it.y ?? "",
      season: series ? seasonFromName(it.t) : ctx.season,
      episodeCount: it.n ?? 0,
    };
    if (it.m) item.poster = it.m;
    if (it.b) item.backdrop = it.b;
    let adult = it.x === 1;
    if (!adult) { try { adult = isAdultId(it.c) === true; } catch (_) { adult = false; } }
    if (adult) item.adult = true;
    out.push(item);
    if (out.length >= MAX_OUTPUT_ITEMS) break;
  }
  return out;
}
