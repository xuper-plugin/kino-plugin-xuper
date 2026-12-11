// vod/vod.js — Xuper's VOD catalog on masnew, restored from Xuper 2.6.9 (src/catalog.js, categories.js, details.js): Home's
// classified rows, a row's "Ver más", Categorías' tiles, the 18+ root, the scoped search and a movie's ids. Search is
// vod/search.js; chapters, TMDB enrichment and playback stay in src/catalog.js (src/legacy.js, src/sources/xuper.js).
//
// The session is this version's (src/sources/xuper.js `portalRequest`: the device's own anonymous session, seeds, the
// shared-account retry): 2.6.9 asked the SAME portal with the SAME app id/version (src/config.js APP_ID/APK_VERSION), so
// no 2.x session code comes along. Each root is a `getNextColumns` of masnew_movies / _series / _anime / _kids (60 per page).
//
// What 2.6.9 did that this does not: no stored rows snapshot (rowsStore; a root is kept 10 min in memory, the screen keeps
// its Home rows 20 min), no pre-built feed, no root-at-a-time slicing against Kino's 20 s (the four roots go in parallel),
// no ids/titles stores (a card carries no TMDB id until its page asks for `details`).
import { classify, rootOfRow, genreOfRow, localizedRowTitle, KINDS } from "./homeClassifier.js";
import { parseTree, refOf } from "./homeTree.js";
import { isSeries, decodeMagis } from "../legacy.js";
import { displaySeriesTitle, collapseSeasons } from "../titleClean.js";
import { portalRequest } from "../sources/xuper.js";
import { search as portalSearch } from "./search.js";
import { diagRoot, diagHome } from "../mnvDiag.js";

// The portal's codes for the four VOD roots Home, Categorías and "Ver más" share (adultos is not one).
const ROOT_CODES = { peliculas: "masnew_movies", series: "masnew_series", anime: "masnew_anime", infantil: "masnew_kids" };
// The 18+ root: asked ON DEMAND only (its Categorías tile), never kept. Movies only, every item adult.
export const ADULT_ROOT_CODE = "masnew_adult";
export const ADULT_REF = "magis_adultos";
const ADULT_TILE = Object.freeze({ id: ADULT_REF, title: "18+", ref: ADULT_REF, adult: true });

const TREE_PAGE_SIZE = 60;
const TREE_FRESH_MS = 10 * 60_000;
const BROWSE_PAGE = 50;
const MAX_HOME_ROWS = 20;   // SDK output caps
const MAX_ROW_ITEMS = 60;
const MAX_GENRES = 5;
const MAX_CATEGORIES = 24;
const MAX_TILE_TITLE = 40;
const NEW_WINDOW_MS = 48 * 3600_000;
const ITEM_ID = /^[A-Za-z0-9._~-]{1,128}$/;
const IMDB = /^tt\d{7,10}$/;
const FIXED_MAC = "02:00:00:00:00:00";

let _portal;   // test seam: a fake `portal(path, bean)`; undefined = the real session-bound call
/** Test helper: answer the VOD catalog's portal calls with `fn` (undefined restores the real one) and forget the kept roots. */
export function _setPortal(fn) { _portal = fn; trees.clear(); inflight.clear(); adultIds = new Set(); }
const call = (path, bean) => (_portal ?? portalRequest)(path, bean);

const lang = () => { try { return String((typeof kino !== "undefined" && kino && kino.lang) || "").trim().toLowerCase(); } catch (_) { return ""; } };
const isEnglish = () => /^en([-_]|$)/.test(lang());
const isSpanish = () => lang().startsWith("es");

// The portal's genre tags are IMDb's names, in English: their Spanish names for a Spanish Kino.
const GENRES_ES = Object.freeze({
  "Action": "Acción", "Adventure": "Aventura", "Animation": "Animación", "Biography": "Biografía",
  "Comedy": "Comedia", "Crime": "Crimen", "Documentary": "Documental", "Drama": "Drama", "Family": "Familia",
  "Fantasy": "Fantasía", "History": "Historia", "Horror": "Terror", "Music": "Música", "Musical": "Musical",
  "Mystery": "Misterio", "Romance": "Romance", "Sci-Fi": "Ciencia ficción", "Sport": "Deportes",
  "Thriller": "Suspenso", "War": "Guerra", "Western": "Western", "Reality-TV": "Reality",
  "Talk-Show": "Programa de entrevistas", "Game-Show": "Concurso", "News": "Noticias", "Film-Noir": "Cine negro",
  "Short": "Cortometraje", "Adult": "Adultos",
});
const genreName = (name) => (isSpanish() && Object.hasOwn(GENRES_ES, name.trim()) ? GENRES_ES[name.trim()] : name);

// One entry per series in every list: the portal's seasons are separate titles, and the person reads them as one.
const oneEach = (items) => collapseSeasons(items, (i) => ({ title: i.title, series: isSeries(i.type) }));

/** One classified item as the SDK's item shape; null when its id cannot be used. */
export function projectItem(item, nowMs) {
  if (!ITEM_ID.test(item.id)) return null;
  const out = {
    id: item.id,
    ref: refOf(item),
    // A season's own tag ("... Español T2") is the portal's bookkeeping: the name is the series.
    title: item.title.trim() === "" ? item.id : isSeries(item.type) ? displaySeriesTitle(item.title) : item.title,
    kind: isSeries(item.type) ? "series" : "movie",
  };
  if (item.poster) out.poster = item.poster;
  if (item.backdrop) out.backdrop = item.backdrop;
  if (item.description.trim() !== "") out.overview = item.description;
  if (item.genres.length > 0) out.genres = item.genres.slice(0, MAX_GENRES).map(genreName);
  if (item.score !== null && Number.isFinite(item.score) && item.score >= 0 && item.score <= 10) out.rating = item.score;
  const minutes = Math.trunc(item.durationS / 60);
  if (minutes >= 1 && minutes <= 1000) out.runtimeMinutes = minutes;
  // Uploaded in the last 48 h: the mark rides in `badges`.
  if (item.shelvedAtMs > 0 && nowMs - item.shelvedAtMs <= NEW_WINDOW_MS) out.badges = [isEnglish() ? "NEW" : "NUEVO"];
  return out;
}

/** Classified rows as home rows: `ref` is the row id, `genre` its root's; empty rows dropped, SDK caps applied. */
export function projectRows(rows, nowMs) {
  const out = [];
  for (const r of rows) {
    const items = oneEach(r.shown).map((i) => projectItem(i, nowMs)).filter((i) => i !== null).slice(0, MAX_ROW_ITEMS);
    if (items.length === 0) continue;
    const genre = genreOfRow(r.id);
    const title = localizedRowTitle(r, isEnglish());
    out.push(genre !== null ? { id: r.id, title, ref: r.id, items, genre } : { id: r.id, title, ref: r.id, items });
  }
  return out.slice(0, MAX_HOME_ROWS);
}

// ── the roots ──

const trees = new Map();      // root → { sections, at }: fetched by this runtime
const inflight = new Map();   // root → the fetch in progress, shared by concurrent callers
const hasItems = (sections) => sections.some((s) => s.items.length > 0);

async function fetchRoot(root, why) {
  const code = ROOT_CODES[root];
  try {
    const sections = parseTree(await call("getNextColumns", { columnCode: code, pageNum: 1, pageSize: TREE_PAGE_SIZE, version: "" }));
    diagRoot(why, root, code, sections);
    if (!hasItems(sections)) return { sections: [], error: null };   // a tree with columns but no item is as empty as no tree
    trees.set(root, { sections, at: Date.now() });
    return { sections, error: null };
  } catch (e) {
    diagRoot(why, root, code, null, e);
    return { sections: [], error: e };
  }
}

/** `{ sections, error }` of one root: kept 10 min, concurrent callers share the fetch. A failing root reads as empty. */
function rootTree(root, why) {
  const kept = trees.get(root);
  if (kept && Date.now() - kept.at >= 0 && Date.now() - kept.at < TREE_FRESH_MS) return Promise.resolve({ sections: kept.sections, error: null });
  let p = inflight.get(root);
  if (!p) { p = fetchRoot(root, why).finally(() => inflight.delete(root)); inflight.set(root, p); }
  return p;
}

// The error to tell: a portal refusal (it names a code) before a transport failure.
const worstOf = (errors) => errors.find((e) => e && typeof e.code === "string" && /^(portal|aaa)\d+$/.test(e.code)) || errors[0];

/** The classified rows of all four roots. Throws only when every root failed. */
async function allRows(why) {
  const got = await Promise.all(KINDS.map((k) => rootTree(k.root, why)));
  const errors = got.map((g) => g.error).filter(Boolean);
  const ok = got.length - errors.length;
  diagHome(why, ok, got.length);
  if (errors.length === got.length) throw worstOf(errors);
  return classify(Object.fromEntries(KINDS.map((k, i) => [k.root, got[i].sections])));
}

/** Kino Home rows: the classified rows (featured block, then genre rows round-robin across the roots). */
export async function home() {
  return projectRows(await allRows("home"), Date.now());
}

/** The classified rows of `root`: with the other three kept and fresh, exact; else that root alone (2.x's mergeRoot approximation). */
async function rowsOfRoot(root) {
  const fresh = (r) => { const t = trees.get(r); return !!t && Date.now() - t.at >= 0 && Date.now() - t.at < TREE_FRESH_MS; };
  if (KINDS.every((k) => fresh(k.root))) return classify(Object.fromEntries(KINDS.map((k) => [k.root, trees.get(k.root).sections])));
  const t = await rootTree(root, "browse");
  if (t.error) throw t.error;
  return classify({ [root]: t.sections });
}

const INT = /^[+-]?\d+$/;
function offsetOf(cursor) {
  if (typeof cursor !== "string" || !INT.test(cursor)) return 0;
  const n = Number(cursor);
  return n > 0 && n <= 2147483647 ? n : 0;
}

const page = (all, cursor, map = (i) => i) => {
  const offset = offsetOf(cursor);
  const items = all.slice(offset, offset + BROWSE_PAGE).map((i) => projectItem(i, Date.now())).filter((i) => i !== null).map(map);
  const next = offset + BROWSE_PAGE;
  return next < all.length ? { items, next: String(next) } : { items };
};

/** Whether `ref` names one of this catalog's rows (a classified row id or the 18+ tile): such a ref is paged by `browse`. */
export const isRowRef = (ref) => ref === ADULT_REF || rootOfRow(ref) !== null;

// ── the 18+ root ──
let adultInflight = null;
let adultIds = new Set();   // every contentId the 18+ root listed when this runtime last read it (search marks a hit found there)
async function fetchAdult() {
  const sections = parseTree(await call("getNextColumns", { columnCode: ADULT_ROOT_CODE, pageNum: 1, pageSize: TREE_PAGE_SIZE, version: "" }));
  const seen = new Set(), out = [], listed = new Set();
  for (const s of sections) for (const item of s.items) {
    listed.add(item.id);
    if (isSeries(item.type) || seen.has(item.id)) continue;   // native plays the 18+ movies only
    seen.add(item.id);
    out.push(item);
  }
  if (listed.size > 0) adultIds = listed;
  return out;
}
const adultMovies = () => (adultInflight ??= fetchAdult().finally(() => { adultInflight = null; }));

/** "Ver más" of a row (`magis_g_*`, `magis_top_*`…) or of the 18+ tile → `{ items, next? }`. */
export async function browse(ref, cursor) {
  if (ref === ADULT_REF) return page(oneEach(await adultMovies()), cursor, (i) => ({ ...i, adult: true }));
  const root = rootOfRow(ref);
  const row = root === null ? undefined : (await rowsOfRoot(root)).find((r) => r.id === ref);
  if (!row) throw kino.error("not_found", "Xuper: no se encontró esa lista");
  return page(oneEach(row.all), cursor);
}

/** Categorías: the classified rows as tiles (the first shown item's picture), the 18+ tile last. */
export async function categories() {
  const tiles = [];
  for (const r of await allRows("categories")) {
    if (tiles.length >= MAX_CATEGORIES - 1) break;
    if (r.shown.length === 0) continue;
    const first = r.shown[0];
    const art = (first.backdrop && first.backdrop.trim()) || (first.poster && first.poster.trim()) || null;
    tiles.push({ id: r.id, title: localizedRowTitle(r, isEnglish()).slice(0, MAX_TILE_TITLE), ref: r.id, ...(art ? { art } : {}) });
  }
  return tiles.length ? [...tiles, { ...ADULT_TILE }] : [];
}

// ── search ──

const plainWords = (text) => String(text).toLowerCase().normalize("NFD").replace(/\p{Mn}+/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A row's items matching `q`, ranked like the global search (2.x rankWithin). */
function rankWithin(pool, q) {
  const words = plainWords(q).split(" ").filter((w) => w !== "");
  const forms = [q];
  const titlesOf = (item) => [item.title];
  const rank = kino.rank;
  const relevant = new Set(rank.filterRelevant(pool, forms, titlesOf));
  const hits = pool.filter((item) => relevant.has(item) || (words.length > 0 && words.every((w) => plainWords(item.title).includes(w))));
  return rank.sortBySimilarity(hits, forms, titlesOf);
}

/** Kino's scopedSearch: `within` is a "Ver más" ref; its row's items are filtered here (the portal cannot restrict a search to one). null = not ours. */
async function searchWithin(query) {
  const q = typeof query.q === "string" ? query.q.trim() : "";
  if (q === "") return { items: [] };
  const within = query.within;
  let pool;
  if (within === ADULT_REF) pool = await adultMovies();
  else {
    const root = rootOfRow(within);
    const row = root === null ? undefined : (await rowsOfRoot(root)).find((r) => r.id === within);
    if (!row) return null;   // not one of our refs: scopedSearch's "can't search there", not a failure
    pool = row.all;
  }
  return page(oneEach(rankWithin(pool, q)), query.cursor, within === ADULT_REF ? (i) => ({ ...i, adult: true }) : undefined);
}

/** Kino's search: the query's string or object; `within` scopes it to a row. */
export async function search(query) {
  if (query !== null && typeof query === "object" && query.within !== undefined && query.within !== null) return searchWithin(query);
  return portalSearch(call, query, (id) => adultIds.has(id));
}

// ── a movie's ids ──

/**
 * A movie's `details(ref)`: only its ids (2.x details.js). The IMDb id the portal's detail names in `keyWords`, else Kino's own
 * title matcher (`kino.meta`) by the portal's title. Never a guess: with neither, null. Series have `episodes`, not this.
 */
export async function details(ref) {
  const m = decodeMagis(ref);
  if (!m || m.isSeries) return null;
  const resp = await call("v4/getItemData", { contentId: m.contentId, type: "0", sortType: "0", language: "en", macAddr: FIXED_MAC });
  const data = resp && typeof resp === "object" && resp.assetData && typeof resp.assetData === "object" ? resp.assetData : null;
  if (!data) return null;
  const imdb = typeof data.keyWords === "string" ? data.keyWords.trim() : "";
  if (IMDB.test(imdb)) return { ids: { imdb } };
  const title = [data.name, data.viewPoint, data.alias].find((v) => typeof v === "string" && v.trim() !== "");
  try {
    if (title && typeof kino.meta === "function" && kino.meta.byTitle === true) {
      const a = await kino.meta({ type: "movie", title: title.trim() });
      const id = a && a.ids ? a.ids.tmdb : 0;
      if (Number.isInteger(id) && id > 0) return { ids: { tmdb: id } };
    }
  } catch (_) { /* an extra */ }
  return null;
}
