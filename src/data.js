// data.js — the published catalog and matches on the device: read without network, revalidate in calls that
// happen anyway (screen `open`, `home()`, a person's reload, the Fútbol clock).
//
// Layers: L0 = this module's memory (the parsed v2 object, per runtime); L1 = `storageLarge` text values:
//   o2:cat / o2:catm   catalog v2 text + meta {h, gen, etag, lm, src: "raw"|"rel", checkedAt, failAt, failN}
//   o2:mat / o2:matm   matches v2 text + meta (same shape)
// Reads (`catalog()`, `matches()`) never touch the network: L0, else one synchronous L1 read + parse per runtime.
//
// `revalidate({catalog, matches, force})`, per part, only when due (TTL elapsed and not in the failure backoff;
// always when nothing is stored; `force` = a person's reload):
//   GET RELEASE_BASE/<home|matches>.json with If-None-Match (when the stored copy came from the Release). 304 → fresh.
//   200 → native decode, convert to v2, validate, hash; the text is rewritten only when the hash changed.
// Writes: data text first, then meta (the meta's hash and validators move only once the text is stored). A Release
// copy never replaces a newer `gen`; and nothing replaces what another runtime committed after this call began (a
// timed-out runtime keeps running and could otherwise write after a fresher one: `writtenAt` in the meta).
// Budget: 16 s per call by default (Kino cuts screenEvent / home at 20 s); a tick asks for less (`budgetMs`).
import { RELEASE_BASE, RAW_BASE } from "./config.js";
import { once, callStartedAt, callSeq, saneAt } from "./flight.js";
import { getText, getJson, setText, setJson, remove } from "./store.js";
import { condGetData } from "./net.js";
import { seedArt } from "./artCache.js";
import { authed } from "./api.js";
import {
  SCHEMA, fromLegacyHome, fromLegacyMatches, validateCatalog, validateMatches, seal, sectionView,
} from "./v2.js";

const MIN = 60 * 1000;
export const KEYS = { cat: "o2:cat", catm: "o2:catm", mat: "o2:mat", matm: "o2:matm" };
const BACKOFF_MS = [1, 5, 15, 60].map((m) => m * MIN);
const CALL_BUDGET_MS = 16000;             // screenEvent / home are cut at 20 s: leave room to decode and store
const FALLBACK_MAX_MS = 8000;             // the screen's backend /section fallback: at most this per request,
const FALLBACK_MIN_MS = 1500;             // skipped when less than this is left of the call's budget,
const FALLBACK_RETRY_MS = 60 * 1000;      // and not asked again for a minute after it failed (per runtime)

const PARTS = {
  catalog: {
    key: KEYS.cat, meta: KEYS.catm, dir: "c", asset: "home.json", relTtl: 60 * MIN,
    // The revision of this device-side conversion, kept in the meta as `b`. A Release copy built by an older one is
    // downloaded in full and converted again once (releasePart). 2 = the rails carry their «Ver más» ref (3.0.1);
    // 3 = the items carry the publisher's TMDB `ids` (3.1.16).
    build: 3,
    fromLegacy: (j) => fromLegacyHome(j, { poster: "recommended" }),
    validate: validateCatalog,
    shape: (v) => !!v && v.schema === SCHEMA && Array.isArray(v.items) && !!v.sections && typeof v.sections === "object",
  },
  matches: {
    key: KEYS.mat, meta: KEYS.matm, dir: "m", asset: "matches.json", relTtl: 30 * MIN,
    fromLegacy: fromLegacyMatches,
    validate: validateMatches,
    shape: (v) => !!v && v.schema === SCHEMA && Array.isArray(v.matches),
  },
};

const L0 = { catalog: null, matches: null };   // { h, v }
const _fallback = new Map();                    // section name → one-section v2 from the backend (never stored)
const _fallbackFailAt = new Map();              // section name → when its fallback last failed (this runtime)
const _committedIn = {};                        // part → the call (callSeq) in which this runtime last committed it

function log(m) { try { kino.log("data: " + m); } catch (_) { /* no log */ } }
const sha256 = (t) => kino.crypto.hash("sha256", t);
const backoffMs = (n) => BACKOFF_MS[Math.min(Math.max(n | 0, 1), BACKOFF_MS.length) - 1];
const inBackoff = (m, now) => { const f = saneAt(m && m.failAt, now); return !!f && now - f < backoffMs(m.failN); };
/** `now - stamp >= ttl`, where a missing or future stamp (a clock set back) counts as due. */
const dueSince = (stamp, ttl, now) => { const t = saneAt(stamp, now); return !t || now - t >= ttl; };
// This call's budget: 16 s unless the caller asked for less (`revalidate({ budgetMs })`, a screen tick). Scoped to the
// call like src/liveGate.js: a new call starts from the full budget again.
let _budget = { seq: -1, ms: CALL_BUDGET_MS };
const callBudgetMs = () => (_budget.seq === callSeq() ? _budget.ms : CALL_BUDGET_MS);
function tightenBudget(ms) { _budget = { seq: callSeq(), ms: Math.min(callBudgetMs(), ms) }; }
const remaining = () => callStartedAt() + callBudgetMs() - Date.now();
const budget = (max) => Math.max(1000, Math.min(max, remaining()));

// ── reads (no network) ──

function read(name) {
  const p = PARTS[name];
  const m = getJson(p.meta);
  const l0 = L0[name];
  if (l0 && (!m || !m.h || m.h === l0.h)) return l0.v;
  const t = getText(p.key);
  if (t === null) return l0 ? l0.v : null;
  let v;
  try { v = JSON.parse(t); } catch (_) { v = null; }
  if (!p.shape(v)) {
    remove(p.key);
    return l0 ? l0.v : null;
  }
  L0[name] = { h: String(v.hash || (m && m.h) || ""), v };
  return v;
}

/** The v2 catalog (L0, else L1), or null when nothing was ever stored. Never touches the network. */
export function catalog() { return read("catalog"); }

/** The v2 matches payload (L0, else L1), or null. Never touches the network. */
export function matches() { return read("matches"); }

/** A short token that changes whenever the stored catalog or matches change (the screen's `rev`). */
export function rev() {
  const c = getJson(KEYS.catm), m = getJson(KEYS.matm);
  return String((c && c.h) || "-").slice(0, 8) + "." + String((m && m.h) || "-").slice(0, 8);
}

/** For the Config tab: when each part was last checked and generated (epoch ms), or null when none is stored. */
export function dataAges() {
  const out = {};
  for (const name of Object.keys(PARTS)) {
    const m = getJson(PARTS[name].meta);
    out[name] = m && m.h ? { checkedAt: Number(m.checkedAt) || 0, gen: Number(m.gen) || 0, src: m.src || "" } : null;
  }
  return out;
}

// ── revalidation ──

/**
 * Revalidates the parts asked for, each only when due (always with `force`, or when nothing is stored).
 * `budgetMs`: this call's time for it (default 16 s; the Fútbol clock tick passes 4 s so it never holds the screen).
 * Never throws. → { changed, rev }: `changed` when a stored part's hash changed in this call.
 */
export async function revalidate(opts) {
  const o = opts || {};
  if (o.budgetMs > 0) tightenBudget(o.budgetMs);
  const want = Object.keys(PARTS).filter((n) => o[n]);
  if (!want.length) return { changed: false, rev: rev() };
  const metaH = (n) => { const m = getJson(PARTS[n].meta); return (m && m.h) || ""; };
  const before = want.map(metaH);
  const force = !!o.force;
  await Promise.all(want.map((n) => once("rv:" + n, () => releasePart(n, force), { force }).catch((e) => {
    log("revalidate " + n + " failed: " + ((e && (e.code || e.message)) || e));
  })));
  const changed = want.some((n, i) => metaH(n) !== before[i]);
  return { changed, rev: rev() };
}

async function releasePart(name, force) {
  const p = PARTS[name];
  const now = Date.now();
  const m = getJson(p.meta) || {};
  const have = read(name);
  // A copy an older conversion built (3.0.0's rails had no «Ver más») is fetched again in full, without its ETag, and
  // converted once, instead of waiting up to 12 h for the publisher's next file. It still waits out a failure's backoff.
  const rebuild = !!have && m.src === "rel" && (Number(m.b) || 0) < (p.build || 0);
  const due = force || !have || ((rebuild || dueSince(m.checkedAt, p.relTtl, now)) && !inBackoff(m, now));
  if (!due || remaining() < 1000) return;
  const fromRel = !!have && m.src === "rel" && !rebuild;
  // The `data` copy by raw first, then the Release (Kino applies the timeout per hop: github.com 302, then the asset; keep the
  // hops inside the call budget). A stored copy's validators go only to the source it came from (meta.via).
  const { r, via } = await condGetData(RAW_BASE + "/" + p.asset, RELEASE_BASE + "/" + p.asset, fromRel ? m : {}, {
    have: fromRel, timeoutMs: budget(Math.min(have ? 5000 : 8000, Math.floor(remaining() / 2))),
  });
  if (r.status === 304 && fromRel) {
    patchMeta(name, (cur) => (cur.h === m.h ? { ...cur, checkedAt: now, failAt: 0, failN: 0 } : null));
    return;
  }
  let v = null, why = "";
  if (r.status === 200) {
    let legacy = null;
    try { legacy = JSON.parse(r.text); } catch (_) { why = "parse"; }
    if (legacy && name === "catalog") try { seedArt(legacy.art); } catch (_) { /* art is extra: the catalog still loads */ }
    if (legacy) {
      try {
        v = seal(p.fromLegacy(legacy), Number(legacy.generatedAt) || 0, sha256);
        const errs = p.validate(v);
        if (errs.length) why = "invalid: " + errs.slice(0, 3).join("; ");
      } catch (e) { why = "convert: " + ((e && e.message) || e); }
    }
  } else {
    why = "http " + r.code;
  }
  if (!why && !v) why = "not an object";
  if (!why) why = commit(name, JSON.stringify(v), v, { src: "rel", via, etag: r.etag || "", lm: r.lm || "", checkedAt: now, b: p.build || 0 });
  if (why) {
    log(name + " release failed: " + why);
    patchMeta(name, (cur) => ({ ...cur, failAt: now, failN: (cur.failN | 0) + 1 }));
  }
}

/** Re-reads the meta and writes `fn(current)` (null = skip): a meta-only write never races a newer one blindly. */
function patchMeta(name, fn) {
  const p = PARTS[name];
  const cur = getJson(p.meta) || {};
  const next = fn(cur);
  if (next) setJson(p.meta, next);
}

/**
 * Stores a validated v2 part: text first (only when the hash changed), then meta. → "" when stored, else why not.
 * - Another runtime committed a different copy after this call began (`writtenAt`): skipped (the timed-out-runtime
 *   race; this runtime's own earlier commit in the same call does not count).
 * - Older by `gen` than the stored copy: skipped.
 * - The text write refused (storage full, too large): the stored copy and its meta (hash, ETag) stay as they were,
 *   so the next due revalidation downloads again instead of trusting a hash whose text was never stored. With
 *   nothing stored, this runtime keeps the new copy in memory.
 */
function commit(name, text, v, fields) {
  const p = PARTS[name];
  const now = Date.now();
  const cur = getJson(p.meta) || {};
  const gen = Number(v.gen) || 0;
  if (cur.h && cur.h !== v.hash) {
    if (_committedIn[name] !== callSeq() && saneAt(cur.writtenAt, now) > callStartedAt()) {
      return "another runtime stored a newer copy after this call began";
    }
    if ((Number(cur.gen) || 0) > gen) return "older than the stored copy (gen " + gen + " < " + cur.gen + ")";
  }
  const have = read(name);
  const same = !!have && have.hash === v.hash;
  if (!same && !setText(p.key, text)) {
    if (!have) L0[name] = { h: v.hash, v };
    return "text not stored (storage refused it; " + (have ? "the stored copy stays" : "kept in memory only") + ")";
  }
  setJson(p.meta, {
    h: v.hash, gen: Math.max(gen, cur.h === v.hash ? Number(cur.gen) || 0 : 0),
    etag: fields.etag || "", lm: fields.lm || "", src: fields.src, checkedAt: fields.checkedAt, writtenAt: now,
    failAt: 0, failN: 0, ...(fields.b ? { b: fields.b } : {}), ...(fields.via === "raw" ? { via: "raw" } : {}),
  });
  _committedIn[name] = callSeq();
  L0[name] = { h: v.hash, v };
  return "";
}

// ── last resort for the screen: the backend's own /section (Bearer), never stored ──

/**
 * Loads one section from the backend into memory (only when nothing is stored and GitHub failed). Bounded by what is
 * left of this call's budget (at most 8 s; skipped under 1.5 s, e.g. after `open` spent it on GitHub), so the event
 * that asks always answers before Kino's 20 s screenEvent limit; a failure is not asked again for a minute in this
 * runtime, so tab taps do not each wait on it. → whether the section is now in memory.
 */
export async function loadFallbackSection(name) {
  if (_fallback.has(name)) return true;
  const failedAt = _fallbackFailAt.get(name) || 0;
  if (failedAt && Date.now() - failedAt < FALLBACK_RETRY_MS) return false;
  const left = remaining();
  if (left < FALLBACK_MIN_MS) return false;
  let data;
  try {
    data = await authed("GET", `/section/${encodeURIComponent(name)}?page=1&size=30`, undefined, Math.min(FALLBACK_MAX_MS, left));
  } catch (e) {
    _fallbackFailAt.set(name, Date.now());
    throw e;
  }
  const body = fromLegacyHome({ sections: { [name]: data } }, { poster: "recommended" });
  if (!body.sections[name]) return false;
  _fallback.set(name, body);
  return true;
}

/** The fallback view of a section, or null. */
export function fallbackSectionView(name) {
  const b = _fallback.get(name);
  return b ? sectionView(b, name) : null;
}

/** Test helper: forget L0 (a cold runtime). */
export function _resetMemory() {
  L0.catalog = null;
  L0.matches = null;
  _fallback.clear();
  _fallbackFailAt.clear();
  for (const k of Object.keys(_committedIn)) delete _committedIn[k];
}
