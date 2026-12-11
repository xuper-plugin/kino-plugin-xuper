// homeTree.js — the portal's `getNextColumns` answer for one VOD root, as sections of items. Ported from Xuper 2.6.9
// (src/homeTree.js, native MagisLiveCatalog.tree) without its stored-size helpers (this version keeps no rows snapshot).
import { encodeMagis } from "../legacy.js";

const PORTAL_OFFSET_MS = 8 * 3600_000; // the portal's shelveTime has no zone: China time, UTC+8

const asText = (v) => (v === null || v === undefined ? "" : typeof v === "string" ? v : String(v));
const isBlank = (s) => typeof s !== "string" || s.trim() === "";
const nonBlank = (v) => { const s = asText(v); return s.trim() === "" ? null : s; };
const INT = /^[+-]?\d+$/;
function intOrNull(v) {
  if (v === null || v === undefined) return null;
  const s = String(v);
  if (!INT.test(s)) return null;
  const n = Number(s);
  return n >= -2147483648 && n <= 2147483647 ? n : null;
}

// Kotlin's `opt(k)?.toString()?.toDoubleOrNull()`.
const DEC = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function numberOrNull(v) {
  if (v === null || v === undefined) return null;
  const s = String(v);
  return DEC.test(s) ? Number(s) : null;
}

/** `yyyy-MM-dd HH:mm:ss` read as UTC+8, as epoch ms; 0 when missing or unreadable (0 = unknown). */
export function parseShelveTime(text) {
  const raw = typeof text === "string" ? text.trim() : "";
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{1,2}):(\d{1,2})$/.exec(raw);
  if (!m) return 0;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const t = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(t); // non-lenient: February 30th or 25:00 do not round-trip
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d ||
      back.getUTCHours() !== h || back.getUTCMinutes() !== mi || back.getUTCSeconds() !== s) return 0;
  return t - PORTAL_OFFSET_MS;
}

// First `posterList` entry of the given fileType with a url.
function imageOf(asset, fileType) {
  if (!Array.isArray(asset.posterList)) return null;
  for (const p of asset.posterList) {
    if (p && p.fileType === fileType && !isBlank(p.fileUrl)) return p.fileUrl;
  }
  return null;
}

function itemFrom(a) {
  if (a === null || typeof a !== "object") return null;
  const id = nonBlank(a.contentId);
  if (id === null) return null;
  const type = nonBlank(a.programType) ?? "movie";
  const tags = asText(a.tags).split(",").map((t) => t.trim()).filter((t) => t !== "");
  return {
    id,
    title: asText(a.name),
    poster: imageOf(a, "icon") ?? nonBlank(a.posterUrl),
    backdrop: imageOf(a, "poster"),
    durationS: intOrNull(a.duration) ?? 0,
    type,
    genres: tags,
    score: numberOrNull(a.score),
    description: asText(a.description),
    shelvedAtMs: parseShelveTime(asText(a.shelveTime)),
  };
}

/** Sections `[{ name, items }]` of a `getNextColumns` answer; a column with a blank name is skipped. */
export function parseTree(response) {
  const columns = response && Array.isArray(response.recommendList) ? response.recommendList : [];
  const sections = [];
  for (const c of columns) {
    if (c === null || typeof c !== "object") continue;
    const name = nonBlank(c.name);
    if (name === null) continue;
    const items = [];
    if (Array.isArray(c.assetList)) for (const a of c.assetList) { const it = itemFrom(a); if (it) items.push(it); }
    sections.push({ name, items });
  }
  return sections;
}

/** A 2.x ref (`magis1:<type>:0:<id>`), the one 2.x's own catalog gave this item. */
export const refOf = (item) => encodeMagis({ contentId: item.id, programType: item.type, episode: 0 });
