// masnewVod.js — Xuper's VOD catalog, read from masnew (the portal behind src/sources/xuper.js): Home rows, "Ver más"
// pages, search as a full list and a title's details. Pure mapping + thin fetchers; no storage, no TMDB unless asked.
//
// Every item carries a `magis1:` ref (src/legacy.js encodeMagis): the same ref src/catalog.js already resolves
// (legacyResolve / episodes), so plays, chapters and the library keep working with no new ref kind.
//
// Fetchers take the portal as their LAST argument (`portal(path, bean)` → the decoded answer), for tests; by default it is
// `portalRequest` of src/sources/xuper.js (the session-bound `call`: it must be exported there).
//
// UNVERIFIED against the live portal (it needs the backend Bearer to get the key): the card field names follow the Magis
// family (docs: getNextColumns → recommendList[].assetList, cards with contentId/name/posterList/programType) and
// src/sources/xuper.js; the column codes other than masnew_movies/masnew_live are candidates (the first that answers wins).
import { encodeMagis, decodeMagis } from "./legacy.js";
import { displaySeriesTitle, collapseSeasons, cleanSeriesTitle } from "./titleClean.js";
import { makeTmdb } from "./tmdb.js";
import { lang } from "./config.js";

export const PAGE_SIZE = 30;
export const HOME_ITEMS = 20;
const SEARCH_PAGE_SIZE = 40;
const MIN_LEFT_MS = 800;       // less time than this before the caller's deadline: no further portal request
const ID_RX = /^[A-Za-z0-9._~-]{1,128}$/;   // Kino's item id pattern
export const COL_PREFIX = "mnvcol:";

/** The VOD rows of Home, in order: `codes` are candidates for the portal's columnCode (the first that lists cards wins). */
export const COLUMNS = [
  { id: "movies", es: "Películas", en: "Movies", codes: ["masnew_movies"] },
  { id: "series", es: "Series", en: "Series", codes: ["masnew_seriestv", "masnew_series"] },
  { id: "anime", es: "Anime", en: "Anime", codes: ["masnew_anime", "masnew_cartoon"] },
  { id: "kids", es: "Niños", en: "Kids", codes: ["masnew_kids", "masnew_children"] },
];

const str = (v) => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const first = (...vs) => vs.map(str).find((s) => s.trim() !== "") ?? "";
const okImage = (u) => /^https:\/\//i.test(u) && u.length <= 2048;
const isGif = (u) => /\.gif(?:[?#]|$)/i.test(u);

// ---- pure mapping ----

function art(list) {
  const l = (Array.isArray(list) ? list : []).filter((p) => isObj(p) && okImage(str(p.fileUrl)));
  const by = (t) => l.filter((p) => str(p.fileType).toLowerCase() === t).map((p) => p.fileUrl);
  const icons = by("icon");
  const portrait = icons.find((u) => !isGif(u)) ?? icons[0];
  const backdrop = by("stage")[0] ?? by("poster")[0];
  return { portrait, backdrop, any: l[0] && l[0].fileUrl };
}

const yearOf = (c) => {
  const m = /(?<!\d)(19|20)\d{2}(?!\d)/.exec(first(c.year, c.releaseYear, c.publishYear, c.releaseDate, c.showTime, c.publishTime));
  return m ? Number(m[0]) : undefined;
};

/** A portal card → a Kino item with a `magis1:` ref, or null (no id Kino accepts, no name). `programType` of the card else
 *  the legacy `type` ("0" series / "1" movie), as src/sources/xuper.js reads it. */
export function toItem(card) {
  if (!isObj(card)) return null;
  const id = str(card.contentId).trim();
  const name = first(card.name, card.viewPoint, card.alias, card.title).trim();
  if (!ID_RX.test(id) || name === "") return null;
  const programType = first(card.programType) || (str(card.type).trim() === "0" ? "teleplay" : "movie");
  const ref = encodeMagis({ contentId: id, programType, episode: 0 });
  const series = decodeMagis(ref).isSeries || /^(anime|tv)$/i.test(programType);
  const { portrait, backdrop, any } = art(card.posterList);
  const poster = portrait ?? backdrop ?? any;
  const item = { id, ref, title: name.slice(0, 200), kind: series ? "series" : "movie" };
  if (poster) item.poster = poster;
  if (backdrop && backdrop !== poster) item.backdrop = backdrop;
  const year = yearOf(card);
  if (year) item.year = year;
  const overview = first(card.description, card.introduction).slice(0, 2000);
  if (overview) item.overview = overview;
  const score = Number(card.score);
  if (score > 0 && score <= 10) item.rating = score;
  const tags = (typeof card.tags === "string" ? card.tags.split(/[,，/]/) : Array.isArray(card.tags) ? card.tags : [])
    .filter((g) => typeof g === "string" && g.trim()).map((g) => g.trim()).slice(0, 5);
  if (tags.length) item.genres = tags;
  return item;
}

/** Cards → items: no repeats, one entry per series (the portal lists each season apart), clean titles. */
export function toItems(cards) {
  const out = [], seen = new Set();
  for (const c of Array.isArray(cards) ? cards : []) {
    const it = toItem(c);
    if (it && !seen.has(it.id)) { seen.add(it.id); out.push(it); }
  }
  const one = collapseSeasons(out, (it) => ({ title: it.title, series: it.kind === "series" }));
  for (const it of one) { const t = displaySeriesTitle(it.title); if (t) it.title = t; }
  return one;
}

/** The cards of a getNextColumns answer: every `recommendList[].assetList` (or contentList/list), else the answer's own list. */
export function columnCards(resp) {
  if (!isObj(resp)) return [];
  const lists = (o) => [o.assetList, o.contentList, o.list].find(Array.isArray) ?? [];
  const rows = Array.isArray(resp.recommendList) ? resp.recommendList : Array.isArray(resp.columnList) ? resp.columnList : [];
  const cards = rows.filter(isObj).flatMap(lists);
  return cards.length ? cards : lists(resp);
}

/** The cards of a v3/searchByName answer, in its three forms (as src/sources/xuper.js searchFlatten). */
export function searchCards(resp) {
  if (!isObj(resp)) return [];
  const out = [];
  for (const g of Array.isArray(resp.searchItemList) ? resp.searchItemList : []) {
    if (isObj(g) && Array.isArray(g.itemList)) out.push(...g.itemList);
  }
  return out.length ? out : [resp.assetList, resp.list].find(Array.isArray) ?? [];
}

/** The ref of a column's "Ver más" and back: `mnvcol:<columnCode>`. */
export const columnRef = (code) => COL_PREFIX + code;
export const columnOf = (ref) => (typeof ref === "string" && ref.startsWith(COL_PREFIX) && /^[A-Za-z0-9_.-]{1,64}$/.test(ref.slice(COL_PREFIX.length)) ? ref.slice(COL_PREFIX.length) : null);

// ---- fetchers ----

async function portalOf(portal) {
  return portal ?? (await import("./sources/xuper.js")).portalRequest;
}

const columnBean = (columnCode, pageNum, pageSize) => ({ columnCode, pageNum, pageSize, version: "" });
const left = (deadline) => typeof deadline !== "number" || deadline - Date.now() >= MIN_LEFT_MS;

/**
 * Home's VOD rows `[{ id, title, items, ref, genre }]` (movies, series, anime, kids), fetched in parallel; a column that
 * fails or lists nothing is left out. Throws only when no row at all came and a request failed (so Kino keeps its rows).
 * `opts.deadline` (epoch ms): no candidate code starts past it.
 */
export async function homeRows(opts = {}, portal) {
  const call = await portalOf(portal);
  const en = lang() === "en";
  let failure = null;
  const rows = await Promise.all(COLUMNS.map(async (col) => {
    for (const code of col.codes) {
      if (!left(opts.deadline)) return null;
      try {
        const items = toItems(columnCards(await call("getNextColumns", columnBean(code, 1, HOME_ITEMS)))).slice(0, HOME_ITEMS);
        if (items.length) return { id: "mnv-" + col.id, title: en ? col.en : col.es, items, ref: columnRef(code), genre: col.id };
      } catch (e) { failure = e; }
    }
    return null;
  }));
  const out = rows.filter(Boolean);
  if (!out.length && failure) throw failure;
  return out;
}

/** "Ver más": a page of column `ref` (`mnvcol:<code>`) → `{ items, next }` (next = the next page's cursor, or null). */
export async function browse(ref, page = 1, portal) {
  const code = columnOf(ref);
  if (!code) return { items: [], next: null };
  const n = Math.max(1, parseInt(page, 10) || 1);
  const resp = await (await portalOf(portal))("getNextColumns", columnBean(code, n, PAGE_SIZE));
  const cards = columnCards(resp);
  const total = Number(isObj(resp) ? resp.totalSize : 0) || 0;
  const more = total > 0 ? n * PAGE_SIZE < total : cards.length >= PAGE_SIZE;
  return { items: toItems(cards), next: more ? String(n + 1) : null };
}

/** Every title masnew finds for `q` (not just the best match), as items. Empty for a blank query. */
export async function searchList(q, portal) {
  const text = str(q).trim();
  if (text === "") return [];
  const resp = await (await portalOf(portal))("v3/searchByName", {
    value: text, type: "0", columnId: "", filter: "", pageNum: 1, pageSize: SEARCH_PAGE_SIZE,
  });
  return toItems(searchCards(resp));
}

/**
 * A title's sheet from its `magis1:` ref: the item fields of v4/getItemData's `assetData` plus `ids` ({ imdb } from the
 * portal's `keyWords`). `opts.tmdb: true` also asks TMDB (series only, by IMDb id else by cleaned title) for missing art
 * and the tmdb id, within `opts.deadline`; never required, never throws because of it. Null for a ref that is not masnew's.
 */
export async function details(ref, opts = {}, portal) {
  const m = decodeMagis(ref);
  if (!m) return null;
  const resp = await (await portalOf(portal))("v4/getItemData", { contentId: m.contentId, type: "0", sortType: "0", language: "en", macAddr: "02:00:00:00:00:00" });
  const data = isObj(resp) && isObj(resp.assetData) ? resp.assetData : null;
  const base = toItem({ name: m.contentId, ...(data || {}), contentId: m.contentId, programType: m.programType });
  if (!base) return null;
  // The portal's name wins; only an id-only fallback title (no data at all) is returned as a bare shell.
  const out = { ...base, ref: encodeMagis({ contentId: m.contentId, programType: m.programType, episode: 0 }) };
  if (data) out.title = displaySeriesTitle(out.title) || out.title;
  const imdb = first(data && data.keyWords).trim();
  if (/^tt\d{7,}$/.test(imdb)) out.ids = { imdb };
  if (opts.tmdb === true && out.kind === "series") {
    try {
      const t = makeTmdb();
      const hit = (out.ids && (await t.seriesByImdb(out.ids.imdb, opts.deadline))) || (await t.seriesByTitle(cleanSeriesTitle(out.title), opts.deadline));
      if (hit) {
        out.ids = { ...out.ids, tmdb: hit.tmdbId };
        if (!out.poster && hit.poster) out.poster = hit.poster;
        if (!out.backdrop && hit.backdrop) out.backdrop = hit.backdrop;
      }
    } catch (_) { /* TMDB is an extra */ }
  }
  return out;
}
