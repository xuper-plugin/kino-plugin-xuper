// The title's trailer, from API KIMDb (door "imdb"). Any failure is null: Kino then shows no trailer button.
// Ids come from the stored catalog (no network, no Bearer); the trailer itself is the imdb plugin's job.
import { decodeRef } from "./refs.js";
import { catalog as storedCatalog } from "./data.js";
import { itemById } from "./v2.js";

const asNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined);

async function lookup(ref) {
  const r = decodeRef(ref);
  if (!r || r.kind !== "item" || !r.id) return null;
  const it = itemById(storedCatalog(), r.id);
  if (!it) return null;
  const ids = it.ids || {};
  let id = /^tt\d{5,10}$/.test(String(ids.imdb || "")) ? ids.imdb : null;
  if (!id) {
    const tmdb = asNum(ids.tmdb);
    if (!(tmdb > 0)) return null;
    const f = await kino.plugins.call("imdb", "fromTmdb", { tmdb, kind: it.kind === "series" ? "series" : "movie" });
    id = f && f.id;
  }
  if (!id) return null;
  const a = await kino.plugins.call("imdb", "trailer", { id });
  if (!a) return null;
  const sources = Array.isArray(a.sources) && a.sources.length ? a.sources : a.url ? [{ url: a.url, ...(a.mime ? { mime: a.mime } : {}) }] : [];
  if (!sources.length) return null;
  return {
    sources,
    ...(asNum(a.expiresInSeconds) > 0 ? { expiresInSeconds: Number(a.expiresInSeconds) } : {}),
    ...(a.thumbnail ? { thumbnail: a.thumbnail } : {}),
    title: a.name || it.title,
  };
}

// No own time cap: Kino's sandbox has no setTimeout, and Kino ends the call at 10 s (a timeout is just no trailer).
export async function trailer(ref) {
  try { return await lookup(ref); } catch { return null; }
}
