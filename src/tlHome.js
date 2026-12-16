// tlHome.js — TeleLatino's pre-built home (contract v1, the Release asset Oleada TV also reads):
//   { v: 1, generatedAt, featured: [item], rows: [{ id, title, ref: "shelf:<col>:<name>", items: [item] }] }
//   item = { id (32 hex), ref: "v:<id>:<0|1>", title, kind, year?, overview?, score?, genre?, poster?, backdrop?, backdropLarge? }
// It feeds the Populares tab (hero + rails) and Kino's Home. Downloaded with a conditional GET (ETag), at most once per
// TTL; stored normalized (`o2:tlh`) with its validators (`o2:tlhm`). Missing, invalid or older than 12 h → null, and the
// callers use the v2 catalog as before. No TMDB here: the art comes resolved in the file.
import { TL_HOME_URL, TL_HOME_RAW } from "./config.js";
import { condGetData } from "./net.js";
import { getText, getJson, setText, setJson } from "./store.js";
import { colRef } from "./refs.js";
import { itemById } from "./v2.js";

const KEY = "o2:tlh", META = "o2:tlhm";
const MAX_AGE_MS = 12 * 3600 * 1000;    // an older file is rejected
const TTL_MS = 60 * 60 * 1000;          // like the catalog's Release copy
const RETRY_MS = 5 * 60 * 1000;         // after a failure
const MAX_SLIDES = 5, RAIL_CAP = 20, MAX_ROWS = 12;
const ID32 = /^[0-9A-Fa-f]{32}$/;
const ROW_ID = /^[A-Za-z0-9._~-]{1,128}$/;
const SHELF = /^shelf:([1-9]\d{0,11}):/;
const HTTPS = /^https:\/\//;
const imgOk = (u) => typeof u === "string" && HTTPS.test(u) && u.length <= 2048;

/** A TeleLatino item → the stored shape, or null when it fails the contract (id not 32 hex, ref not `v:<id>:<0|1>`, no art). */
function normItem(i) {
  if (!i || typeof i.id !== "string" || !ID32.test(i.id) || typeof i.title !== "string" || !i.title.trim()) return null;
  const m = /^v:([0-9A-Fa-f]{32}):([01])$/.exec(String(i.ref || ""));
  if (!m || m[1] !== i.id) return null;
  const out = { id: i.id, ref: i.ref, title: i.title.trim().slice(0, 200), kind: m[2] === "0" ? "series" : "movie" };
  if (imgOk(i.poster)) out.poster = i.poster;
  if (imgOk(i.backdrop)) out.backdrop = i.backdrop;   // backdropLarge is not used: the hero takes `backdrop`
  if (!out.poster && !out.backdrop) return null;
  if (typeof i.overview === "string" && i.overview.trim()) out.overview = i.overview.trim().slice(0, 2000);
  if (/^\d{4}$/.test(String(i.year || ""))) out.year = String(i.year);
  const score = Number(i.score);
  if (score > 0 && score <= 10) out.rating = score;   // `score` → Kino's `rating`
  if (typeof i.genre === "string" && i.genre.trim() && i.genre.length <= 30) out.genre = i.genre.trim();
  return out;
}

/** The parsed file (an object) → `{ at, featured, rows }` normalized, or null (wrong shape, too old, nothing usable). */
export function parseTlHome(j, now = Date.now()) {
  const at = Date.parse(j && j.generatedAt);
  if (!j || j.v !== 1 || !Array.isArray(j.rows) || !Number.isFinite(at) || now - at > MAX_AGE_MS) return null;
  const rows = [];
  for (const r of j.rows) {
    if (!r || typeof r.id !== "string" || !ROW_ID.test(r.id) || typeof r.title !== "string" || !r.title.trim() || !Array.isArray(r.items)) continue;
    const items = r.items.map(normItem).filter(Boolean).slice(0, RAIL_CAP);
    if (!items.length) continue;
    const m = SHELF.exec(String(r.ref || ""));
    rows.push({ id: r.id, title: r.title.trim().slice(0, 200), ...(m ? { col: m[1] } : {}), items });
    if (rows.length >= MAX_ROWS) break;
  }
  if (!rows.length) return null;
  const featured = (Array.isArray(j.featured) ? j.featured : []).map(normItem).filter((x) => x && x.backdrop).slice(0, MAX_SLIDES);
  return { at, featured, rows };
}

let _l0 = null;   // { text, v }
/** The stored home when still fresh, else null. Never touches the network. */
export function tlHome() {
  const text = getText(KEY);
  if (text === null) return null;
  let v;
  if (_l0 && _l0.text === text) v = _l0.v;
  else {
    try { v = JSON.parse(text); } catch (_) { return null; }
    _l0 = { text, v };
  }
  return v && Number.isFinite(v.at) && Array.isArray(v.rows) && Date.now() - v.at <= MAX_AGE_MS ? v : null;
}

/** A token that changes when a new home is stored (for the screen's `rev`). */
export function tlRev() { const h = tlHome(); return h ? h.at.toString(36) : ""; }

/**
 * Revalidates the stored home when due (nothing fresh stored, TTL elapsed, or `force`; a failure waits 5 min).
 * → true when a new home was stored. Never throws.
 */
export async function revalidateTl({ force = false } = {}) {
  try {
    const now = Date.now();
    const m = getJson(META) || {};
    const haveText = getText(KEY) !== null;
    if (!force && m.failAt && now - m.failAt >= 0 && now - m.failAt < RETRY_MS) return false;
    if (!force && haveText && m.checkedAt && now - m.checkedAt >= 0 && now - m.checkedAt < TTL_MS) return false;
    const { r, via } = await condGetData(TL_HOME_RAW, TL_HOME_URL, m, { have: haveText, timeoutMs: 6000 });
    if (r.status === 304) { setJson(META, { ...m, checkedAt: now, failAt: 0 }); return false; }
    if (r.status !== 200) { setJson(META, { ...m, failAt: now }); return false; }
    let v = null;
    try { v = parseTlHome(JSON.parse(r.text), now); } catch (_) { v = null; }
    if (!v) { setJson(META, { ...m, failAt: now }); return false; }   // wrong shape or older than 12 h: v2 stays in charge
    const text = JSON.stringify(v);
    const changed = text !== getText(KEY);
    if (!setText(KEY, text)) return false;
    setJson(META, { etag: r.etag, lm: r.lm, via, checkedAt: now, failAt: 0 });
    return changed;
  } catch (_) { return false; }
}

/** A stored item → a Kino item; `adult` and `ids` come from the stored v2 catalog when it holds the title (as `columnItems`). */
function kinoItem(i, v2) {
  const { genre, ...it } = i;
  const known = v2 ? itemById(v2, i.id) : null;
  if (known && known.adult === true) it.adult = true;
  if (known && known.ids) it.ids = { ...known.ids };
  return it;
}

/** Kino Home rows `{ id, title, ref?, items }` (titles raw: the caller localizes them), or [] without a fresh home. */
export function tlHomeRows(v2) {
  const h = tlHome();
  return h ? h.rows.map((r) => ({ id: r.id, title: r.title, ...(r.col ? { ref: colRef(r.col) } : {}), items: r.items.map((i) => kinoItem(i, v2)) })) : [];
}

/** The Populares tab's `{ slides, rails }`, or null without a fresh home. A slide is never an adult title (a hero is not gated). */
export function tlView(v2) {
  const h = tlHome();
  if (!h) return null;
  const slides = h.featured.filter((f) => !kinoItem(f, v2).adult).map((f) => ({
    id: f.id, ref: f.ref, kind: f.kind, title: f.title, image: f.backdrop,
    ...(f.overview ? { text: f.overview.slice(0, 160) } : {}),
    ...(f.rating ? { rating: f.rating } : {}),
    ...(f.genre ? { genre: f.genre } : {}),
  }));
  const rails = tlHomeRows(v2).map((r) => ({ title: r.title, items: r.items, ...(r.ref ? { ref: r.ref } : {}) }));
  return { slides, rails };
}
