// The title's trailer, from API KIMDb (door "imdb"). Any failure is null: Kino then shows no trailer button.
// Ids come from the stored catalog (no network, no Bearer); the trailer itself is the imdb plugin's job.
import { decodeRef } from "./refs.js";
import { catalog as storedCatalog } from "./data.js";
import { itemById } from "./v2.js";
import { displaySeriesTitle } from "./titleClean.js";
import { itemDetailOrNull } from "./catalog.js";

const asNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined);

async function lookup(ref) {
  const r = decodeRef(ref);
  if (!r || r.kind !== "item" || !r.id) return null;
  const it = itemById(storedCatalog(), r.id);
  const ids = (it && it.ids) || {};
  let id = /^tt\d{5,10}$/.test(String(ids.imdb || "")) ? ids.imdb : null;
  let name = it ? it.title : "";
  if (!id && it) {
    const tmdb = asNum(ids.tmdb);
    if (tmdb > 0) {
      const f = await kino.plugins.call("imdb", "fromTmdb", { tmdb, kind: it.kind === "series" ? "series" : "movie" });
      id = f && f.id;
    }
  }
  if (!id) {
    // Not in the stored catalog (search/browse/TeleLatino refs) or no ids there: the portal detail's keyWords, once.
    const d = await itemDetailOrNull(r.id, r.type);
    const kw = String((d && d.keyWords) || "").trim();
    if (!/^tt\d{7,}$/.test(kw)) return null;
    id = kw;
    if (!name && d.name) name = displaySeriesTitle(String(d.name));
  }
  const a = await kino.plugins.call("imdb", "trailer", { id });
  if (!a) return null;
  const sources = Array.isArray(a.sources) && a.sources.length ? a.sources : a.url ? [{ url: a.url, ...(a.mime ? { mime: a.mime } : {}) }] : [];
  if (!sources.length) return null;
  return {
    sources,
    ...(asNum(a.expiresInSeconds) > 0 ? { expiresInSeconds: Number(a.expiresInSeconds) } : {}),
    ...(a.thumbnail ? { thumbnail: a.thumbnail } : {}),
    title: a.name || name,
  };
}

// No own time cap: Kino's sandbox has no setTimeout, and Kino ends the call at 10 s (a timeout is just no trailer).
export async function trailer(ref) {
  try { return await lookup(ref); } catch { return null; }
}
