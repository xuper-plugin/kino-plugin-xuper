// catalog.js — the data of each export. Live TV (categories, channels, the live branch of resolve) is src/live.js.
// What Xuper 2.x left in the library (masnew titles, chapters and channels: src/legacy.js) plays and lists on masnew,
// through src/sources/xuper.js, behind the same activation.
// The VOD catalog (home, search, browse, details) is src/masnewVod.js.

import { currentBearer, notActivated } from "./api.js";
import * as masnewVod from "./masnewVod.js";
import { decodeRef, liveRef } from "./refs.js";
import { chapterList, resolveVod, portalCodeOf } from "./sources/xuper.js";   // masnew: 2.x's titles
import { chaptersOf, findChapter, episodesAnswer, migrate as migrateValue } from "./legacy.js";
import { resolveLive, hashId } from "./live.js";
import { lang } from "./config.js";

/** A ref that names nothing this plugin can play or list: `not_found` ("Este plugin ya no tiene este título"), before any request. */
function notFound(why) { return kino.error("not_found", "Xuper: " + why); }

// ── exports ──
// The VOD catalog is src/masnewVod.js (masnew's own columns, search and title sheets), behind the same Bearer gate.
// `prepare` stays a no-op and `categories` empty: Home's "Ver más" (mnvcol:) already opens each column.

const HOME_DEADLINE_MS = 9000;   // Kino gives home 20 s; the rows are one parallel round of requests
let _portal;                      // test seam: a fake `portal(path, bean)`; undefined = the real session-bound call
/** Test helper: answer the VOD catalog's portal calls with `fn` (undefined restores the real one). */
export function _setPortal(fn) { _portal = fn; }

/** Kino Home rows: masnew's VOD columns. No Bearer → no rows (nothing is asked). */
export async function home() {
  if (!(await currentBearer())) return [];
  return masnewVod.homeRows({ deadline: Date.now() + HOME_DEADLINE_MS }, _portal);
}

/** Kino "Ver más": a masnew column's page (`mnvcol:<code>`; the cursor is the page number). */
export async function browse(ref, cursor) {
  const r = decodeRef(ref);
  if (r.kind !== "mnvcol") return { items: [], next: null };
  if (!(await currentBearer())) throw notActivated();
  try { return await masnewVod.browse(ref, cursor || 1, _portal); } catch (e) { throw legacyError(e, "column"); }
}

/** Kino's Categorías: none (Home's rows open their own "Ver más"). */
export async function categories() { return []; }

/** A masnew title's page data (Kino's `details`): synopsis, art, year, genres, rating and its IMDb id; null when there is none. */
export async function details(ref) {
  if (decodeRef(ref).kind !== "legacy" || !(await currentBearer())) return null;
  let d;
  try { d = await masnewVod.details(ref, {}, _portal); } catch (_) { return null; }
  if (!d) return null;
  const out = {};
  for (const k of ["overview", "backdrop", "poster", "genres", "year", "rating", "ids"]) if (d[k] !== undefined) out[k] = d[k];
  return out;
}

/** Kino's play ahead: nothing to warm up. */
export async function prepare() { return "skip"; }

/** Kino's native search: every title masnew finds. */
export async function search(query) {
  const q = typeof query === "string" ? query : query && query.q;
  if (!(await currentBearer())) return [];
  return masnewVod.searchList(q, _portal);
}

/**
 * A series' chapters. Only a 2.x series (kind "legacy") lists, on masnew, numbered as 2.x numbered it. Anything with no
 * series behind it (an unreadable ref, a ref of the removed Oleada catalog) is not_found with no request: Kino's
 * new-episode check asks this for every series watched lately, 2.x's included.
 */
export async function episodes(ref) {
  const r = decodeRef(ref);
  if (r.kind === "legacy") {
    if (!r.isSeries) throw notFound("a 2.x movie has no chapters");
    if (!(await currentBearer())) throw notActivated();
    return episodesAnswer(r, await legacyChapters(r.contentId), lang() === "en");
  }
  throw notFound("no series behind this ref");
}

// ── Xuper 2.x's titles (src/legacy.js): masnew's own ids, played and listed on masnew as 2.x did ──

const CHAPTERS_TTL_MS = 30 * 60_000;
const CHAPTERS_MAX = 8;
const _chapters = new Map();   // season contentId → { at, raw }: a chapter list this runtime read, for the play that follows

/** Test helper: forget the chapter lists this runtime read. */
export function _resetLegacyMemory() { _chapters.clear(); }

/** A masnew season's chapters (`chaptersOf`), from this runtime's memory for 30 min, else one v4/getItemData. */
async function legacyChapters(seriesId) {
  const now = Date.now();
  const hit = _chapters.get(seriesId);
  if (hit && now - hit.at >= 0 && now - hit.at < CHAPTERS_TTL_MS) return hit.raw;
  let data;
  try { data = await chapterList(seriesId); } catch (e) { throw legacyError(e, "series"); }
  const raw = chaptersOf(data, seriesId);
  if (raw.items.length) {
    _chapters.delete(seriesId);
    _chapters.set(seriesId, { at: now, raw });
    while (_chapters.size > CHAPTERS_MAX) _chapters.delete(_chapters.keys().next().value);
  }
  return raw;
}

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
  if (e && typeof e.code === "string" && e.code === "auth_required") return e;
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
