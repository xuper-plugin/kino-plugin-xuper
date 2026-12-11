// mnvDiag.js — the `[mnv]` diagnostic: one kino.log line per masnew VOD column the Home (src/vod/vod.js) reads, ok or
// failed with the portal's code and message, and one summary line per Home. Never a key, a session or a token. Never throws.
import { portalCodeOf } from "./sources/xuper.js";

const log = (line) => { try { kino.log("[mnv] " + line); } catch (_) { /* no log */ } };
const clip = (v, n) => String(v == null ? "" : v).replace(/[\r\n|]+/g, " ").trim().slice(0, n);

/** The portal's code of `e` (`portal200001`, `aaa100028`), else its kino/transport code or name. */
export const codeOf = (e) => clip(portalCodeOf(e) || (e && (e.code || e.name)) || "error", 40);
/** What `e` says (the portal's errorMessage, or the transport's), short. */
export const messageOf = (e) => clip(e && e.message, 80);

/** One root's read: `sections` when it answered, else the error `e`. `why` = which caller (home | browse | categories). */
export function diagRoot(why, root, columnCode, sections, e) {
  try {
    if (e) log(`${why} ${root} ${columnCode} FAIL code=${codeOf(e)} msg=${messageOf(e)}`);
    else log(`${why} ${root} ${columnCode} ok sections=${sections.length} items=${sections.reduce((n, s) => n + s.items.length, 0)}`);
  } catch (_) { /* a diagnostic never fails a call */ }
}

/** The summary of a read of all roots: how many answered. */
export function diagHome(why, ok, total) { log(`${why} roots ok=${ok}/${total}`); }

/** `kinoErr` (what Home throws) tagged with `mnv`: the original failure's `code=… msg=…`, for the screen's log line. Returns `kinoErr`. */
export function mnvError(kinoErr, original) {
  try { Object.defineProperty(kinoErr, "mnv", { value: `code=${codeOf(original)} msg=${messageOf(original)}`, enumerable: false }); } catch (_) { /* frozen: the message stays */ }
  return kinoErr;
}
