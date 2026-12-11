// catalog.js — the data of each export. Live TV (categories, channels, the live branch of resolve) is src/live.js.
// What Xuper 2.x left in the library (masnew titles, chapters and channels: src/legacy.js) plays and lists on masnew,
// through src/sources/xuper.js, behind the same activation.
// The VOD catalog (home, search, browse, categories, details) is Xuper 2.6.9's, restored in src/vod/.

import { currentBearer, notActivated } from "./api.js";
import * as vod from "./vod/vod.js";
import { rawDetail, enrich, isGenericTitle } from "./episodeEnrich.js";
import { makeTmdb } from "./tmdb.js";
import { mnvError } from "./mnvDiag.js";
import { decodeRef, liveRef } from "./refs.js";
import { chapterList, resolveVod, portalCodeOf } from "./sources/xuper.js";   // masnew: 2.x's titles
import { chaptersOf, findChapter, episodesAnswer, migrate as migrateValue } from "./legacy.js";
import { resolveLive, hashId } from "./live.js";
import { lang } from "./config.js";

/** A ref that names nothing this plugin can play or list: `not_found` ("Este plugin ya no tiene este título"), before any request. */
function notFound(why) { return kino.error("not_found", "Xuper: " + why); }

// ── exports ──
// The VOD catalog is src/vod/vod.js (2.6.9's rows, search and details over masnew), behind the same Bearer gate.

/** Kino Home rows: masnew's classified VOD rows. No Bearer → no rows (nothing is asked). Every root failing is a typed error that names the portal's code. */
export async function home() {
  if (!(await currentBearer())) return [];
  try { return await vod.home(); } catch (e) { throw mnvError(legacyError(e, "home"), e); }
}

/** Kino "Ver más": a row's page (a classified row id, or the 18+ tile); the cursor is the offset. */
export async function browse(ref, cursor) {
  if (!vod.isRowRef(ref)) return { items: [], next: null };
  if (!(await currentBearer())) throw notActivated();
  try { return await vod.browse(ref, cursor); } catch (e) { throw legacyError(e, "list"); }
}

/** Kino's Categorías: a tile per classified row, the 18+ tile last. */
export async function categories() {
  if (!(await currentBearer())) return [];
  try { return await vod.categories(); } catch (e) { throw legacyError(e, "categories"); }
}

/** A masnew movie's ids (Kino's `details`: the IMDb id its page asks TMDB with); null when there is none. */
export async function details(ref) {
  if (decodeRef(ref).kind !== "legacy" || !(await currentBearer())) return null;
  try { return await vod.details(ref); } catch (_) { return null; }
}

/** Kino's play ahead: nothing to warm up. */
export async function prepare() { return "skip"; }

/** Kino's native search (the query's string or object; `within` scopes it to a row): every title masnew finds. */
export async function search(query) {
  if (!(await currentBearer())) return [];
  try { return await vod.search(query); } catch (e) { throw legacyError(e, "search"); }
}

/**
 * A series' chapters. Only a 2.x series (kind "legacy") lists, on masnew, numbered as 2.x numbered it, with TMDB's stills,
 * names and synopses when the season matches (src/episodeEnrich.js). Anything with no series behind it is not_found with no
 * request: Kino's new-episode check asks this for every series watched lately.
 */
export async function episodes(ref) {
  const r = decodeRef(ref);
  if (r.kind === "legacy") {
    if (!r.isSeries) throw notFound("a 2.x movie has no chapters");
    if (!(await currentBearer())) throw notActivated();
    const data = await chapterData(r.contentId);
    const raw = chaptersOf(data, r.contentId);
    const out = episodesAnswer(r, raw, lang() === "en");
    return await withTmdb(out, raw, rawDetail(data, r.contentId));
  }
  throw notFound("no series behind this ref");
}

const TMDB_MS = 8000;
const IMDB = /^tt\d{7,}$/;
/** `out` (episodesAnswer) with TMDB's extras for the chapters and the series block, best effort (2.x makeEpisodes). */
async function withTmdb(out, raw, detail) {
  let got;
  try { got = await enrich(detail, makeTmdb(), Date.now() + TMDB_MS); } catch (_) { return out; }
  const { extra, series } = got;
  out.episodes.forEach((ep, i) => {
    const t = extra.get(ep.number);
    if (!t) return;
    if (t.title && isGenericTitle(raw.items[i].name)) ep.title = t.title;
    if (t.still) ep.still = t.still;
    if (t.overview) ep.overview = t.overview;
    if (t.airDate) ep.airDate = t.airDate;
    if (t.runtimeMinutes) ep.runtimeMinutes = t.runtimeMinutes;
  });
  const tmdbId = series ? series.tmdbId : 0;
  if (IMDB.test(detail.imdb)) out.series = { ids: tmdbId > 0 ? { imdb: detail.imdb, tmdb: tmdbId } : { imdb: detail.imdb }, title: series?.title ?? "", poster: series?.poster ?? "", backdrop: series?.backdrop ?? "" };
  else if (series) out.series = { ids: { tmdb: series.tmdbId }, title: series.title, poster: series.poster, backdrop: series.backdrop };
  return out;
}

// ── Xuper 2.x's titles (src/legacy.js): masnew's own ids, played and listed on masnew as 2.x did ──

const CHAPTERS_TTL_MS = 30 * 60_000;
const CHAPTERS_MAX = 8;
const _chapters = new Map();   // season contentId → { at, data }: a chapter list this runtime read (v4/getItemData's assetData), for the play that follows

/** Test helper: forget the chapter lists this runtime read. */
export function _resetLegacyMemory() { _chapters.clear(); }

/** A masnew season's `assetData` from this runtime's memory for 30 min, else one v4/getItemData. */
async function chapterData(seriesId) {
  const now = Date.now();
  const hit = _chapters.get(seriesId);
  if (hit && now - hit.at >= 0 && now - hit.at < CHAPTERS_TTL_MS) return hit.data;
  let data;
  try { data = await chapterList(seriesId); } catch (e) { throw legacyError(e, "series"); }
  if (chaptersOf(data, seriesId).items.length) {
    _chapters.delete(seriesId);
    _chapters.set(seriesId, { at: now, data });
    while (_chapters.size > CHAPTERS_MAX) _chapters.delete(_chapters.keys().next().value);
  }
  return data;
}

/** A masnew season's chapters (`chaptersOf`). */
async function legacyChapters(seriesId) { return chaptersOf(await chapterData(seriesId), seriesId); }

/**
 * A masnew portal failure as Kino reads it: a title or series the portal no longer has (portal100006, portal100004 or
 * "不存在") is not_found, a blocked region geo_blocked, anything else unavailable. The connector's own sentence for
 * the person (`userMessage`: a seed's, an account's) goes on.
 */
function legacyError(e, what) {
  const code = portalCodeOf(e);
  const msg = String((e && e.message) || "");
  const user = e && typeof e.userMessage === "string" && e.userMessage ? { userMessage: e.userMessage } : undefined;
  if (code === "portal100006" || code === "portal100004" || msg.includes("不存在")) return kino.error("not_found", "Xuper: masnew " + (code || "gone") + " (" + what + ")");
  if (code === "portal100024") return kino.error("geo_blocked", "Xuper: masnew portal100024 (" + what + ")", user);
  if (e && typeof e.code === "string" && (e.code === "auth_required" || e.code === "not_found")) return e;
  const reason = code || (e && (e.code || e.name)) || "error";
  return kino.error("unavailable", "Xuper: masnew " + what + " failed (" + String(reason).slice(0, 40) + ")", user);
}

/** A 2.x title or chapter's stream: a movie by its own id, a chapter by its season's list (2.x's chapter path). */
async function legacyResolve(m) {
  let chapter = null;
  if (m.isSeries) {
    const raw = await legacyChapters(m.contentId);
    if (!raw.items.length) throw notFound("the series has no chapters");
    chapter = findChapter(raw.items, m.episode);
    if (!chapter || !chapter.contentId) throw notFound("the series has no chapter " + m.episode);
  }
  try {
    return await resolveVod(chapter ? chapter.contentId : m.contentId, m.programType, chapter ? m.contentId : "");
  } catch (e) { throw legacyError(e, chapter ? "chapter" : "title"); }
}

/**
 * Kino's `migrate`: what Kino saved while Xuper was native, answered in 2.x's terms (src/legacy.js), which this
 * version plays. A native live favourite gets the id liveChannels gives that masnew channel (src/live.js).
 */
export function migrate(input) {
  return migrateValue(input, (code) => "xuper_" + hashId(code));
}

/** Whether decoded ref `r` names something `resolve` can play. */
function playable(r) {
  return r.kind === "live" || r.kind === "legacyLive" || r.kind === "legacy";
}

export async function resolve(ref) {
  const r = decodeRef(ref);
  // A ref nothing can play (the removed Oleada's included) is not_found at once: activating would not help.
  if (!playable(r)) throw notFound("ref not playable");
  // HARD GATE: not activated (no Bearer), NOTHING plays — no live channel, no masnew title. auth_required
  // with the way in (Kino offers the plugin's settings, whose button opens the screen).
  if (!(await currentBearer())) throw notActivated();
  // AGGREGATOR: the channel is resolved by its connector (src/sources/<source>) through src/live.js (one seam, ready to
  // fall through to the same channel in other sources). Deviceless: never through the backend.
  if (r.kind === "live") return resolveLive(ref);
  // A 2.x favourite or recent: the same masnew channel, through the same seam.
  if (r.kind === "legacyLive") return resolveLive(liveRef("xuper", r.code));
  return legacyResolve(r);
}
