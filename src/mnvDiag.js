// DIAG masnew: quitar tras verificar (this file, its caller in src/screen.js and its test).
// mnvDiag.js — a one-shot probe of masnew's VOD columns, for the first run on a real
// phone (the portal key needs the device's Bearer). Logs `[mnv] ...` lines with kino.log; never keys, never sessions.
// At most once every 10 min (storage). Never throws.
import * as masnewVod from "./masnewVod.js";
import { getText, setText } from "./store.js";
import { portalCodeOf } from "./sources/xuper.js";

const KEY = "o2:mnv:diag";
const EVERY_MS = 10 * 60_000;
const BUDGET_MS = 15_000;
const PROBES = ["masnew_Recommend", "masnew_moviestv", "masnew_seriestv", "masnew_movies", "masnew_series", "masnew_anime",
  "masnew_animetv", "masnew_kids", "masnew_cartoon"];

const log = (line) => { try { kino.log("[mnv] " + line); } catch (_) { /* no log */ } };
const clip = (v, n = 40) => String(v == null ? "" : v).replace(/[\r\n|]+/g, " ").slice(0, n);
const why = (e) => clip(portalCodeOf(e) || (e && (e.code || e.message || e.name)) || "error", 60);

/** Whether the probe is due (nothing ran in the last 10 min). */
export function diagDue(now = Date.now()) {
  const t = Number(getText(KEY));
  return !(t > 0 && now - t >= 0 && now - t < EVERY_MS);
}

/** What a getNextColumns answer holds: `cols=<n> cards=<n> [name#columnId/code ...]`. */
function describe(resp) {
  const rows = resp && typeof resp === "object" ? (Array.isArray(resp.recommendList) ? resp.recommendList : Array.isArray(resp.columnList) ? resp.columnList : []) : [];
  const cards = masnewVod.columnCards(resp);
  const names = rows.slice(0, 12).map((r) => r && typeof r === "object"
    ? clip(r.name ?? r.columnName ?? r.title) + "#" + clip(r.columnId ?? "", 20) + "/" + clip(r.columnCode ?? r.code ?? "", 30) : "?").join("|");
  const top = cards.slice(0, 2).map((c) => clip(c && (c.name ?? c.title), 30)).join("|");
  return `cols=${rows.length} cards=${cards.length} names=[${names}] top=[${top}]`;
}

export async function runDiag(portal) {
  if (!diagDue()) return false;
  setText(KEY, String(Date.now()));
  const call = portal || (await import("./sources/xuper.js")).portalRequest;
  const end = Date.now() + BUDGET_MS;
  const probe = async (tag, code) => {
    if (Date.now() > end) return log(`${tag} ${code} SKIP budget`);
    try { log(`${tag} ${code} ok ${describe(await call("getNextColumns", { columnCode: code, pageNum: 1, pageSize: 5, version: "" }))}`); }
    catch (e) { log(`${tag} ${code} FAIL ${why(e)}`); }
  };
  try {
    log("diag start v=1");
    for (const col of masnewVod.COLUMNS) for (const code of col.codes) await probe("col", code);
    for (const code of PROBES) if (!masnewVod.COLUMNS.some((c) => c.codes.includes(code))) await probe("probe", code);
    try {
      const resp = await call("v3/searchByName", { value: "a", type: "0", columnId: "", filter: "", pageNum: 1, pageSize: 5 });
      const items = masnewVod.searchCards(resp);
      log(`search a ok items=${items.length} top=[${items.slice(0, 3).map((c) => clip(c && (c.name ?? c.title), 40)).join("|")}]`);
    } catch (e) { log(`search a FAIL ${why(e)}`); }
    log("diag end");
  } catch (e) { log(`diag FAIL ${why(e)}`); }
  return true;
}
