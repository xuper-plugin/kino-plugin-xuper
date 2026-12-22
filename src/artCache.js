// artCache.js — TMDB's art per title, kept in kino.storage (o2:art2): contentId → [at, posterPath, backdropPath, titleEs, logoPath]
// ("" = that size does not exist; [at] alone = TMDB has no safe match). A match lasts 30 days, a miss 3. Only paths are
// kept (~170 bytes a title). Search, «Ver más», Kino's Home and Categorías and the screen paint what is known at once
// (`painted`, no call); `fetchArt` asks TMDB for a few unknown titles at a time (Kino allows 20 TMDB calls every 10 s).
import { getJson, setJson } from "./store.js";
import { makeTmdb, esTitle } from "./tmdb.js";

const KEY = "o2:art2",   // art2: with the logo (art1's entries had none: they are asked again once)
      HIT_MS = 30 * 864e5, MISS_MS = 3 * 864e5, MAX = 600, BATCH = 6;
const IMG = "https://image.tmdb.org/t/p";
let mem = null;   // Map(id → entry), shared by concurrent calls
let dirty = false;   // the map changed since it was last written: written once per call (flushArt), not after every batch

const load = () => {
  if (mem) return mem;
  mem = new Map();
  const o = getJson(KEY);
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) if (Array.isArray(v)) mem.set(k, v);
  return mem;
};
/** Test helper: forget the in-memory copy (the next read loads kino.storage again). */
export const resetArtCache = () => { mem = null; dirty = false; };

/** Writes the whole map to kino.storage if it changed since the last write (a no-op otherwise). Each call that can touch the art ends with it. */
export function flushArt() {
  if (!dirty || !mem) return;
  dirty = false;
  setJson(KEY, Object.fromEntries(mem));   // storage full: it stays in memory
}

// A TMDB image url of any size → its path ("/t/p/w342/x.jpg" → "/x.jpg"); anything else → "".
const path = (u) => {
  const m = typeof u === "string" && u.startsWith(IMG + "/") ? /^\/(?:w\d+|original)(\/[^/?#]+)$/.exec(u.slice(IMG.length)) : null;
  return m ? m[1] : "";
};

/** The cached art of `id`: `{ title, poster, backdrop, backdropLarge }` | `null` (no match remembered) | `undefined` (unknown or expired). */
export function cachedArt(id, now = Date.now()) {
  const e = load().get(String(id));
  if (!e || !(now - e[0] < (e.length > 1 ? HIT_MS : MISS_MS))) return undefined;
  if (e.length < 2) return null;
  if (!e[1] && !e[2]) return undefined;   // an entry with no path: damaged, asked again
  return { title: e[3] || "", poster: e[1] ? `${IMG}/w342${e[1]}` : "", backdrop: e[2] ? `${IMG}/w780${e[2]}` : "", backdropLarge: e[2] ? `${IMG}/w1280${e[2]}` : "", logo: e[4] ? `${IMG}/w500${e[4]}` : "" };
}

/** Remembers TMDB's answer (`a` = artRaw's object, or null = no safe match). Never call it with "TMDB failed". */
export function rememberArt(id, a, now = Date.now()) {
  const m = load(), k = String(id);
  m.delete(k);
  dirty = true;
  m.set(k, a ? [now, path(a.poster), path(a.backdrop || a.backdropLarge), String(a.title || ""), typeof a.logo === "string" && /^\/[A-Za-z0-9._-]{1,80}$/.test(a.logo) ? a.logo : ""] : [now]);
  while (m.size > MAX) m.delete(m.keys().next().value);
}

const TMDB_PATH = /^\/[A-Za-z0-9._-]{1,80}$/;

/**
 * Takes the art the publisher put in the catalog's home.json (`art: { contentId: { p, b, l } }`: TMDB paths of the poster,
 * the backdrop without text and the logo, from the server's shared TMDB base) as this device's answer for those titles:
 * the screen, Kino's Home and «Ver más» paint them at once and artTick does not ask TMDB for them. A title TMDB already
 * named on this device keeps that name. → how many titles it took.
 */
export function seedArt(art, now = Date.now()) {
  if (!art || typeof art !== "object" || Array.isArray(art)) return 0;
  const m = load();
  let n = 0;
  for (const [id, a] of Object.entries(art)) {
    if (!a || typeof a !== "object") continue;
    const p = TMDB_PATH.test(a.p) ? a.p : "", b = TMDB_PATH.test(a.b) ? a.b : "", l = TMDB_PATH.test(a.l) ? a.l : "";
    if (!p && !b) continue;
    const old = m.get(String(id));
    m.delete(String(id));
    m.set(String(id), [now, p, b, old && old.length > 3 ? old[3] : "", l]);
    n++;
  }
  while (m.size > MAX) m.delete(m.keys().next().value);
  if (n) dirty = true;   // written by flushArt at the end of the call (fetchArt's, or the entry's)
  return n;
}

const paintable = (it) => !!(it && it.id && it.kind !== "live");

/** A copy of `it` with the cached TMDB art over the portal's; `it` itself when nothing is known. A hero slide's `image` gets the wide art. */
export function painted(it) {
  const a = paintable(it) ? cachedArt(it.id) : null;
  if (!a) return it;
  const out = { ...it };
  if (a.title) out.title = esTitle(it.title, a.title);
  if (a.poster) out.poster = a.poster;
  if (a.backdrop) out.backdrop = a.backdrop;
  if (a.backdropLarge && typeof it.image === "string") out.image = a.backdropLarge;
  if (a.logo) out.logo = a.logo;   // the title's logo: Kino's title page, and the TV draws it where the focused title's name goes
  return out;
}

/** The titles among `items` with no cached answer yet, each once. */
export function unknownArt(items) {
  const seen = new Set();
  return (items || []).filter((i) => paintable(i) && !seen.has(i.id) && (seen.add(i.id), cachedArt(i.id) === undefined));
}

/**
 * Asks TMDB for at most `max` unknown titles of `items` (in that order, 6 at a time, until `deadline`), remembers the
 * answers and returns how many of `items` are still unknown. Never throws; a TMDB failure is not remembered.
 */
export async function fetchArt(items, deadline, max = 8, tmdb = makeTmdb()) {
  const todo = unknownArt(items).slice(0, max);
  for (let n = 0; n < todo.length && deadline - Date.now() > 2000; n += BATCH) {
    await Promise.all(todo.slice(n, n + BATCH).map(async (i) => {
      const a = await tmdb.artRaw({ title: i.title, year: i.year, kind: i.kind, imdb: i.ids && i.ids.imdb }, deadline).catch(() => undefined);
      if (a === undefined) return;   // TMDB did not answer: asked again later
      rememberArt(i.id, a);
    }));
  }
  flushArt();
  return unknownArt(items).length;
}
