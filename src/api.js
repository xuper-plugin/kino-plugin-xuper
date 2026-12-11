// api.js — the client of the Xuper backend (identity, Bearer, seeds, devices).
// Auth: kino.identity only answers from screen/screenEvent (never from home/resolve). So:
//   · ensureBearer()  → signs in through identity and stores the Bearer. Only the screen calls it (screen.js).
//   · authed(...)     → uses the STORED Bearer; without one it fails with "open Xuper to activate it". Never signs in.
// The plugin holds no crypto and no credentials: sign-in, cookies and resolution live in the backend.

import { serverUrl, lang, PLUGIN_ID, PLUGIN_VERSION } from "./config.js";
import { getText, setText, getJson, setJson, remove } from "./store.js";
import { kinoVersion, learnMinKino, updateKinoError, isUpdateKino } from "./kinoGate.js";

let _bearer = null;

/**
 * Where the backend's Bearer is kept. Never `session`: Xuper 2.x kept its portal session there (JSON with the person's
 * portal tokens), and reading that as a Bearer would send it to the backend.
 */
export const BEARER_KEY = "o2:bearer";

// The screen's `open` signs in with no tap (identity was approved on the consent sheet; Kino asks only at install or
// update) while this is set: the backend refused the stored Bearer (a 401: it moved and lost its sessions, or it
// expired), or this device updated from Xuper 2.x and never signed in (src/upgrade.js). Kept until the next sign-in;
// "Desconectar" clears it.
const RELOGIN_KEY = "o2:relogin";

// Set only when a re-activation genuinely FAILED with a cause the person must act on (identity off / needs re-link / an
// old Kino), never on a routine session expiry (which the screen's `open` re-signs in silently). The scheduled job
// (src/reauthNotice.js) mirrors it to the Home bell so the person is told to reautenticate without opening Xuper first.
// Cleared the moment a session mints again.
const REAUTH_KEY = "o2:reauth";

// The group-membership freeze (backend oleada: 403 {"detail":"not_member"} on /session or any authenticated endpoint
// when the person is no longer in the Kino Telegram group). While set, authed calls fail FAST with the "join the group"
// message instead of hammering the backend; only a successful sign-in (they rejoined → /session passes) clears it.
// Re-auth alone never fixes a leaver: they must rejoin the group FIRST, then the next /session clears this.
const NOT_MEMBER_KEY = "o2:notmember";

/** The Kino Telegram group a member must be in (the welcome's "Join the group" button opens it). */
export const KINO_GROUP_URL = "https://t.me/Kinoapptv";

function log(m) { try { kino.log("" + m); } catch (_) { /* ignore */ } }
const t = (es, en) => (lang() === "en" ? en : es);

function jsonBody(body) {
  return body === undefined ? undefined : { json: body };
}

// Every backend request names this plugin's version: Xuper 2.x and 3.x share the plugin id "xuper" and the backend
// keeps nothing else that tells them apart, so its per-plugin counters (seed_stats) read this header (none: 2.x, or a
// 3.x older than 3.0.2).
async function rawBackend(method, path, body, bearer, timeoutMs = 20000, attempt) {
  const headers = { "Content-Type": "application/json", "X-Plugin-Version": PLUGIN_VERSION };
  if (bearer) headers["Authorization"] = "Bearer " + bearer;
  // A sign-in's id: the backend logs it on its CHALLENGE / IN / OK / REJECT lines, and the failure report carries it too.
  if (attempt) headers["X-Kino-Attempt"] = attempt;
  // Which Kino this is: the backend serves Xuper only on its minimum Kino (426 update_kino below it, while enforced).
  const kv = kinoVersion();
  if (kv) headers["X-Kino-Version"] = kv;
  const res = await kino.fetch(serverUrl() + path, {
    method, headers, body: jsonBody(body), cookies: false, timeoutMs,
  });
  if (res && res.status === 426) {
    learnMinKino(res.headers && res.headers["x-min-kino"]);   // the next calls stop at the "Actualiza Kino" gate
    log("backend: 426 update_kino on " + path + " (Kino " + (kv || "?") + ", minimum " + ((res.headers && res.headers["x-min-kino"]) || "?") + ")");
    throw updateKinoError();
  }
  return res;
}

async function storedBearer() {
  if (_bearer) return _bearer;
  _bearer = getText(BEARER_KEY);
  return _bearer || null;
}

function dropBearer() {
  _bearer = null;
  remove(BEARER_KEY);
}

/** The sentence for a call that needs Xuper activated (no Bearer). `lng`: "es" | "en" (default: the visible one). */
export function notActivatedText(lng) {
  const es = "Abre Xuper desde el menú para activarlo y vuelve a intentarlo.";
  const enText = "Open Xuper from the menu to activate it, then try again.";
  return lng === "en" ? enText : lng === "es" ? es : t(es, enText);
}

/** The error of a call that needs the Bearer when none is stored: `auth_required` with the sentence above. */
export function notActivated() {
  return kino.error("auth_required", "Xuper: not activated", { userMessage: notActivatedText() });
}

/**
 * The error of an identity answer without the gate token (a Kino that gives it only to other authors): nothing is sent
 * to /session, which could not sign in without it. `noToken` tells the screen to say Kino must be updated.
 */
function tokenMissing() {
  const e = kino.error("auth_required", "Xuper: identity answered without the token");
  try { e.noToken = true; } catch (_) { /* frozen: the message says it */ }
  return e;
}

/** Whether `e` is the error of an identity answer without the token (`tokenMissing`). */
export function isTokenMissing(e) {
  return !!e && (e.noToken === true || /answered without the token/.test(String(e.message || "")));
}

/**
 * The facts of one sign-in, for the failure report and the backend's lines: `att` (random hex, nothing personal; the
 * backend logs it from X-Kino-Attempt), the stage it reached (`ch` challenge, `id` Kino's identity — the consent sheet
 * waits there —, `se` /session) and each stage's milliseconds. Two-letter codes on purpose: Kino scrubs from a report any
 * text of the running call (an event or route name like "enter" or "setup", even inside a longer word), and never one
 * shorter than three characters.
 */
function newAttempt() {
  const att = Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, "0");
  return { att, t0: Date.now(), at: "ch", ms: {} };
}

/** Closes stage `a.at` (its milliseconds) and opens `next`. */
function stage(a, next) {
  const now = Date.now();
  a.ms[a.at] = now - (a.mark || a.t0);
  a.mark = now;
  a.at = next;
}

/** Tags a sign-in error with the attempt: the stage it failed in and how long each stage took (the failing one too). */
function withAttempt(e, a) {
  try {
    if (e && typeof e === "object" && !e.actAtt) {
      a.ms[a.at] = Date.now() - (a.mark || a.t0);
      e.actAtt = a.att;
      e.actAt = a.at;
      e.actMs = { ...a.ms };
      e.actTot = Date.now() - a.t0;
    }
  } catch (_) { /* frozen: the report goes without the attempt */ }
  return e;
}

/** The attempt part of a report line (` at=se att=1a2b3c ch=340 id=15200 se=20001 tot=35541`), "" for an error of no sign-in. */
export function attemptFacts(e) {
  if (!e || typeof e.actAtt !== "string" || !/^[0-9a-f]{6}$/.test(e.actAtt)) return "";
  const ms = e.actMs || {};
  const num = (v) => Number.isFinite(v) && v >= 0;
  let out = " at=" + (["ch", "id", "se"].includes(e.actAt) ? e.actAt : "na") + " att=" + e.actAtt;
  for (const k of ["ch", "id", "se"]) if (num(ms[k])) out += " " + k + "=" + Math.round(ms[k]);
  if (num(e.actTot)) out += " tot=" + Math.round(e.actTot);
  return out;
}

async function mintSession() {
  const a = newAttempt();
  try {
    return await mintSteps(a);
  } catch (e) {
    withAttempt(e, a);
    log("mint: FAILED" + attemptFacts(e) + " code=" + (e && e.code) + " cause=" + ((e && e.actCause) || "-"));
    throw e;
  }
}

async function mintSteps(a) {
  log("mint: start att=" + a.att);
  const ch = await rawBackend("POST", "/session/challenge", undefined, null, 20000, a.att);
  log("mint: challenge -> " + ch.status + " in " + (Date.now() - a.t0) + " ms");
  if (!ch.ok) {
    const reason = reasonOf(ch);   // the backend names one in `detail` (e.g. rate_limited)
    log("mint: challenge FAIL status=" + ch.status + reason);
    throw withCause(kino.error("unavailable", t("Xuper: el servidor no respondió (" + ch.status + ")", "Xuper: the server did not answer (" + ch.status + ")")), "challenge_" + ch.status + reason);
  }
  const challenge = ch.json().challenge;
  stage(a, "id");
  let idn;
  try {
    idn = await kino.identity.telegram({ challenge });   // only answers inside a screen call
  } catch (e) {
    log("mint: identity FAIL code=" + (e && e.code) + " msg=" + (e && (e.message || e)));
    throw e;
  }
  log("mint: identity OK author=" + (idn && idn.author) + " token=" + !!(idn && idn.token) +
      " sig=" + !!(idn && idn.signature) + " dk=" + !!(idn && idn.deviceKey) + " ch=" + !!(idn && idn.codeHash));
  if (!idn || typeof idn.token !== "string" || !idn.token) throw tokenMissing();
  stage(a, "se");
  log("mint: identity took " + a.ms.id + " ms");
  const res = await rawBackend("POST", "/session", {
    token: idn.token, challenge, deviceKey: idn.deviceKey,
    signature: idn.signature, author: idn.author, codeHash: idn.codeHash, pluginId: PLUGIN_ID,
  }, null, 20000, a.att);
  log("mint: /session -> " + res.status + " in " + (Date.now() - a.mark) + " ms");
  if (!res.ok) {
    const reason = reasonOf(res);   // the backend names one in `detail` (bad_proof, bad_token, unofficial_plugin…)
    log("mint: /session FAIL status=" + res.status + reason);
    // The person is not in the Kino group: freeze and show the "join the group" message (they must rejoin, then re-auth).
    if (res.status === 403 && reason === ":not_member") { markNotMember(); throw withCause(notMember(), "session_403:not_member"); }
    const msg = res.status === 403 ? t("Xuper: esta instalación no está autorizada", "Xuper: this install is not authorized")
      : t("Xuper: no se pudo iniciar sesión (" + res.status + ")", "Xuper: could not sign in (" + res.status + ")");
    throw withCause(kino.error("unavailable", msg), "session_" + res.status + reason);
  }
  const session = res.json().session;
  if (!session) throw withCause(kino.error("unavailable", t("Xuper: el servidor no devolvió la sesión", "Xuper: the server returned no session")), "no_session");
  return session;
}

/** Tags an activation error with a GlitchTip-safe cause word (challenge_* / session_* / no_session), for [activateCause]. */
function withCause(e, cause) { try { e.actCause = cause; } catch (_) { /* frozen: activateCause falls back to the code */ } return e; }

/** The `:<reason>` suffix for a failed backend call — the JSON body's `detail` (bad_proof, bad_token, rate_limited…),
 *  sanitized to a safe word, or "" when the backend names none. Fed into the activation cause so GlitchTip shows WHY. */
function reasonOf(res) {
  try {
    const j = res.json();
    const d = j && typeof j.detail === "string" ? j.detail.slice(0, 40) : "";
    return d ? ":" + d.replace(/[^A-Za-z0-9]+/g, "_") : "";
  } catch (_) {
    return "";
  }
}

/**
 * The cause word of an activation failure, for Kino's error board — never a tap, token or any private text:
 *   consent_denied | identity_off | identity_bad_request | update_needed | challenge_<status> | session_<status>[:reason] |
 *   no_session | err_<code> | unknown.
 */
export function activateCause(e) {
  if (isTokenMissing(e)) return "update_needed";
  if (isUpdateKino(e)) return "update_kino";
  const code = e && e.code;
  if (code === "permission_denied") return "consent_denied";
  if (code === "not_available") return "identity_off";
  if (code === "bad_request") return "identity_bad_request";
  if (e && typeof e.actCause === "string") return e.actCause;
  if (code) return "err_" + String(code).replace(/[^A-Za-z0-9_]+/g, "_").slice(0, 24);
  return "unknown";
}

/**
 * Which of Kino's reasons is behind a `not_available` identity answer, from the message Kino gives each one
 * (PluginIdentityBridge): the device was never validated with a Telegram account, or its validation predates the
 * Telegram id (no_tg); this install has no device key to sign the challenge (no_key) or the key failed to sign
 * (key_failed); or Kino could not attest the installed plugin (no_attest). They all show the same "Valida tu Telegram"
 * gate, but only no_tg is fixed by re-validating Telegram, so the board must tell them apart. "" for any other error.
 */
export function identityWhy(e) {
  if (!e || e.code !== "not_available") return "";
  const m = String((e && e.message) || "").toLowerCase();
  if (m.includes("never validated")) return "no_tg";
  if (m.includes("right now")) return "key_failed";        // "cannot sign a challenge right now": the key threw
  if (m.includes("cannot sign")) return "no_key";          // "cannot sign a challenge": no device keys at all
  if (m.includes("attest")) return "no_attest";
  return "unknown";
}

/**
 * What started the sign-in, as the two-letter code a report carries (`via=`): Kino scrubs a report of any text of the
 * running call, and the event or route names ARE that text ("enter", "setup" arrived as `via=[private]`), so the words
 * travel coded: in enter (the welcome's "Ingresar"), op open (the sign-in Xuper does by itself), ac activate
 * ("Reintentar"), ra reauth (Ajustes).
 */
const VIA = { enter: "in", open: "op", activate: "ac", reauth: "ra" };

/**
 * Tells Kino's error board (GlitchTip; telemetry is on) WHY an activation failed, as a non-fatal degraded report
 * (`kino.log.report`, throttled to once an hour per device): the fleet's cause distribution shows up without a thrown
 * error, so "No se pudo activar" stops being a black box. The line carries only fixed words, never anything private:
 * `cause=` (activateCause), `why=` (identityWhy, for a not_available identity), `via=` — what started the sign-in, coded
 * (VIA: in Ingresar, op open, ac Reintentar, ra Ajustes) — and, for a failed sign-in, the attempt
 * (attemptFacts: the stage it failed in, `att=` — the backend logs the same id —, each stage's ms and the total).
 */
export function reportActivate(e, via) {
  const why = identityWhy(e);
  const line = "activate_fail cause=" + activateCause(e) + (why ? " why=" + why : "") + (VIA[via] ? " via=" + VIA[via] : "") +
    attemptFacts(e);
  try { kino.log.report(line); } catch (_) { /* telemetry off, or an older Kino */ }
}

/**
 * Which welcome banner an activation failure deserves, so the message matches the real problem:
 *   "member"  → the person is not in the Kino Telegram group (403 not_member): they must rejoin, then re-authenticate.
 *   "update"  → an older Kino answered without the gate token.
 *   "consent" → the identity permission is off / not approved (kino.identity rejects and never re-prompts; the person must
 *               turn it on in Kino's settings — "Acepta el permiso y vuelve a intentarlo" is misleading here).
 *   "server"  → the backend refused, the challenge failed, or anything else (a retry later, not a permission).
 */
export function activateBanner(e) {
  if (isNotMember(e)) return "member";
  if (isTokenMissing(e) || isUpdateKino(e)) return "update";
  if (e && e.code === "permission_denied") return "consent";
  if (e && e.code === "not_available") return "link";   // this device has no Telegram identity: link it in Kino
  return "server";
}

/** The stored Bearer (or null), never signing in: whether the screen is already connected. */
export async function currentBearer() { return storedBearer(); }

/** Forgets the stored session: the screen goes back to Welcome/Activate. Ajustes' "Desconectar". */
export async function clearBearer() { dropBearer(); remove(RELOGIN_KEY); remove(NOT_MEMBER_KEY); }

/** Whether the screen's `open` signs in with no tap (RELOGIN_KEY above). */
export function reloginPending() { return getText(RELOGIN_KEY) === "1"; }

/** The person said no (identity switched off or refused): stop signing in on our own, the welcome view asks again. */
export function forgetRelogin() { remove(RELOGIN_KEY); }

/**
 * The re-authenticate reminder (`REAUTH_KEY`): the scheduled job (src/reauthNotice.js) reads it to post or clear the Home
 * bell notice. Marked only when `activateBanner` is a cause the PERSON must act on ("consent" = identity off / needs
 * re-link, "update" = an old Kino) — never a transient server error, and never a routine expiry (that re-signs in by
 * itself). Cleared on a fresh sign-in (the mint paths above) or when the welcome succeeds.
 */
export function markReauthNeeded(banner) { if (banner === "consent" || banner === "update") setText(REAUTH_KEY, "1"); }
export function clearReauthNeeded() { remove(REAUTH_KEY); }
export function reauthNeeded() { return getText(REAUTH_KEY) === "1"; }

/**
 * The group-membership freeze (`NOT_MEMBER_KEY`): set on a 403 {"detail":"not_member"} from the backend (the person left
 * the Kino Telegram group). While active, `authed` calls fail fast with the "join the group" message (no request leaves
 * the device), and the screen shows the "join the group" welcome even with a Bearer stored. Cleared only by a successful
 * sign-in (the mint paths above clear it) — i.e. once the person rejoined and the next /session passed.
 */
function markNotMember() { setText(NOT_MEMBER_KEY, "1"); }
export function notMemberActive() { return getText(NOT_MEMBER_KEY) === "1"; }
export function clearNotMember() { remove(NOT_MEMBER_KEY); }

// The one-time intro (`o2:intro`): the FIRST time a person opens Xuper with no session, the screen shows a short welcome
// with "Apoyar" + "Ingresar" (the person taps Ingresar to go in). From then on Xuper signs in by itself on open (a loading
// screen, no button). Set the moment they tap Ingresar.
const INTRO_KEY = "o2:intro";
export function introSeen() { return getText(INTRO_KEY) === "1"; }
export function markIntroSeen() { setText(INTRO_KEY, "1"); }
export function clearIntro() { remove(INTRO_KEY); }

/** Whether a backend error is the group-membership refusal (403 {"detail":"not_member"}). */
export function isNotMember(e) { return !!e && Number(e && e.status) === 403 && (e && e.detail) === "not_member"; }

/** The sentence for someone not in the Kino group. `lng`: "es" | "en" (default: the visible one). */
export function notMemberText(lng) {
  const es = "Debes estar en el grupo de Kino en Telegram. Únete al grupo y vuelve a validar tu Telegram.";
  const enText = "You must be in the Kino group on Telegram. Join the group, then re-validate your Telegram.";
  return lng === "en" ? enText : lng === "es" ? es : t(es, enText);
}

/** The 403 not_member error: the per-request refusal and the freeze's fail-fast, carrying the "join the group" message. */
function notMember() {
  const e = kino.error("unavailable", "Xuper: not a Kino group member (403 not_member)", { userMessage: notMemberText() });
  try { e.status = 403; e.detail = "not_member"; } catch (_) { /* frozen: the message says it */ }
  return e;
}

/**
 * After an update from Xuper 2.x (src/upgrade.js): with no Bearer stored, the screen's next `open` signs in with no tap,
 * as after a 401. → whether it was marked.
 */
export async function markRelogin() {
  if (await storedBearer()) return false;
  setText(RELOGIN_KEY, "1");
  return true;
}

let _minting = null;

/** Signs in through kino.identity (a screen call) and stores the Bearer. Coalesced: quick taps never start several
 *  sign-ins (each would close the consent sheet of the one before). */
export async function ensureBearer() {
  const b = await storedBearer();
  if (b) return b;
  if (_minting) return _minting;
  _minting = (async () => {
    try {
      const bearer = await mintSession();
      _bearer = bearer;
      setText(BEARER_KEY, String(bearer));
      remove(RELOGIN_KEY);
      remove(REAUTH_KEY);  // signed in again: the re-authenticate reminder (if any) no longer applies
      remove(NOT_MEMBER_KEY);  // /session passed: the person is a group member again, lift the freeze
      return bearer;
    } finally {
      _minting = null;
    }
  })();
  return _minting;
}

/**
 * Ajustes ▸ "Reautenticar": forces a FRESH session through kino.identity, for when the backend still trusts the person
 * but this device's session went stale (the real-world fix of a reinstall + re-link, without the reinstall). Unlike
 * [ensureBearer] it never returns the session already stored — it always mints a new one. The new session replaces the
 * old ONLY once it is in hand: a failed mint throws and leaves the working session untouched, so a failure never
 * disconnects the person. Coalesced like ensureBearer (quick taps never open several consent sheets).
 */
export async function reauth() {
  if (_minting) return _minting;
  _minting = (async () => {
    try {
      const bearer = await mintSession();
      _bearer = bearer;
      setText(BEARER_KEY, String(bearer));
      remove(RELOGIN_KEY);
      remove(REAUTH_KEY);  // signed in again: the re-authenticate reminder (if any) no longer applies
      remove(NOT_MEMBER_KEY);  // /session passed: the person is a group member again, lift the freeze
      return bearer;
    } finally {
      _minting = null;
    }
  })();
  return _minting;
}

/** The sentence for a Bearer the backend refused (401): the screen's next opening signs in again. `lng`: "es" | "en" (default: the visible one). */
export function sessionExpiredText(lng) {
  const es = "La sesión venció. Abre la pantalla de Xuper para reconectarte.";
  const enText = "The session expired. Open the Xuper screen to reconnect.";
  return lng === "en" ? enText : lng === "es" ? es : t(es, enText);
}

/**
 * The backend refused Bearer `b` (a 401): forgotten and marked for the screen's sign-in again. Only when the Bearer refused
 * is still the stored one (a concurrent call may have minted a new one meanwhile).
 */
function bearerRefused(b) {
  if (getText(BEARER_KEY) === b) {
    log("session refused by the backend (401): forgotten; the screen signs in again on its next opening");
    dropBearer();
    setText(RELOGIN_KEY, "1");
  } else if (_bearer === b) _bearer = null;
}

// ── backend rate limit (backend 5b4630e, 2026-11-17) ──
// The catalog endpoints answer 429 {"detail":"rate_limited"} past 120 calls a minute or 600 an hour per account, and
// Cloudflare answers 429 with a page of its own (over 50 requests in 10 s per IP). Either way: no retry now; that
// endpoint family (the path's first segment: search, item, column, resolve…) waits at least 60 s (Retry-After when
// longer, 10 min at most), in memory and in a small stored stamp so a new runtime waits too. Inside the wait a call
// fails at once with no request.
export const RL_KEY = "o2:rl";   // {"<family>": <until, epoch ms>}
const RL_MIN_MS = 60_000;
const RL_MAX_MS = 10 * 60_000;
let _rl = null;                  // this runtime's copy (read once from storage)

/** The endpoint family of a backend path: its first segment ("/resolve/step" → "resolve", "/search?q=" → "search"). */
export function familyOf(path) {
  const m = /^\/*([^/?#]+)/.exec(String(path == null ? "" : path));
  return m ? m[1].toLowerCase() : "";
}

function rlMap() {
  if (!_rl) {
    _rl = {};
    const s = getJson(RL_KEY);
    if (s && typeof s === "object" && !Array.isArray(s)) for (const k of Object.keys(s)) { const v = Number(s[k]); if (v > 0) _rl[k] = v; }
  }
  return _rl;
}

/** Until when (epoch ms) family `fam` waits after a 429, or 0. A stamp past the longest wait (a clock set back) is none. */
export function limitedUntil(fam, now = Date.now()) {
  const u = Number(rlMap()[fam]) || 0;
  return u > now && u - now <= RL_MAX_MS ? u : 0;
}

function retryAfterMs(res) {
  const h = (res && res.headers) || {};
  const v = Number(h["retry-after"] != null ? h["retry-after"] : h["Retry-After"]);
  return Number.isFinite(v) && v > 0 ? v * 1000 : 0;
}

function noteLimited(fam, res) {
  const now = Date.now();
  const m = rlMap();
  m[fam] = Math.max(Number(m[fam]) || 0, now + Math.min(RL_MAX_MS, Math.max(RL_MIN_MS, retryAfterMs(res))));
  for (const k of Object.keys(m)) if (!(m[k] > now)) delete m[k];
  setJson(RL_KEY, m, { ttlMs: RL_MAX_MS });
  log("backend 429 on /" + fam + ": that family waits " + Math.round((m[fam] - now) / 1000) + " s");
}

/** The sentence for a rate-limited call. `lng`: "es" | "en" (default: the visible one). */
export function rateLimitedText(lng) {
  const es = "Demasiadas solicitudes. Prueba en un minuto.";
  const enText = "Too many requests. Try again in a minute.";
  return lng === "en" ? enText : lng === "es" ? es : t(es, enText);
}

function rateLimited(fam) {
  const e = kino.error("unavailable", "Xuper: backend rate limited (429) on " + fam, { userMessage: rateLimitedText() });
  try { e.rateLimited = true; } catch (_) { /* frozen: the message still says it */ }
  return e;
}

// ── region blocked (backend 6092526 region.py) ──
// 451 {"detail":"region_blocked"}: the backend says this person's region is blocked. Never retried by the plugin.

/** The sentence for a call the person's region blocks. `lng`: "es" | "en" (default: the visible one). */
function regionBlockedText(lng) {
  const es = "Xuper no está disponible en tu región en este momento. Prueba más tarde.";
  const enText = "Xuper is not available in your region right now. Try again later.";
  return lng === "en" ? enText : lng === "es" ? es : t(es, enText);
}

function regionBlocked(fam) {
  const e = kino.error("unavailable", "Xuper: backend 451 region_blocked " + fam, { userMessage: regionBlockedText() });
  try { e.status = 451; e.detail = "region_blocked"; } catch (_) { /* frozen: the message says it */ }
  return e;
}

/** Whether `e` is a backend 429 (or a call refused inside its family's wait). */
export function isRateLimited(e) {
  return !!e && (e.rateLimited === true || /rate limited \(429\)/.test(String(e.message || "")));
}

/** Test helper: forget this runtime's copy of the waits (a new runtime reads the stored stamp). */
export function _resetRateLimit() { _rl = null; }

/**
 * An authenticated GET/POST → JSON, with the STORED Bearer. No Bearer → `notActivated` (auth_required). A 429 (or a family still
 * in its wait) throws a rate-limited error (`isRateLimited`) with the "too many requests" sentence and is never retried.
 * `fam` names the rate-limit family when the path's first segment is not it.
 * `deadline` (epoch ms, optional): the request's `timeoutMs` is cut to what is left of it, and one with less than
 * MIN_LEFT_MS left is never sent (an out-of-time error instead).
 */
export async function authed(method, path, body, timeoutMs, fam, deadline) {
  const family = fam || familyOf(path);
  return authedOnce(method, path, body, timeoutBefore(deadline, timeoutMs, family), fam);
}

async function authedOnce(method, path, body, timeoutMs, fam) {
  const b = await storedBearer();
  if (!b) throw notActivated();
  if (notMemberActive()) throw notMember();   // frozen: fail fast until a successful /session (a rejoin) lifts it
  const family = fam || familyOf(path);
  if (limitedUntil(family)) throw rateLimited(family);
  const res = await rawBackend(method, path, body, b, timeoutMs);
  if (res.status === 401) {
    bearerRefused(b);
    const e = kino.error("unavailable", "Xuper: session refused (401) on " + path, { userMessage: sessionExpiredText() });
    try { e.status = 401; } catch (_) { /* frozen: the message says it */ }
    throw e;
  }
  if (res.status === 429) { noteLimited(family, res); throw rateLimited(family); }
  if (res.status === 451) throw regionBlocked(family);
  if (!res.ok) {
    let detail = "";
    try { const j = res.json(); detail = j && typeof j.detail === "string" ? j.detail : ""; } catch (_) { /* not JSON */ }
    // Left the Kino group: freeze and fail with the "join the group" message (any authenticated endpoint can answer this).
    if (res.status === 403 && detail === "not_member") { markNotMember(); throw notMember(); }
    const e = kino.error("unavailable", "Xuper: backend " + res.status + (detail ? " " + detail : "") + " " + family);
    try { e.status = Number(res.status) || 0; e.detail = detail; } catch (_) { /* frozen: the message says it */ }
    throw e;
  }
  return res.json();
}

/** The HTTP status a backend error carries (`authed`), or 0. */
export function backendStatus(e) {
  if (e && Number(e.status) > 0) return Number(e.status);
  const m = /backend (\d{3})\b/.exec(String((e && e.message) || ""));
  return m ? Number(m[1]) : 0;
}

/** A seed's least remaining life worth taking (s): GET /seed hands out the soonest-expiring seed first, with no floor. */
const SEED_MIN_REMAINING_S = 120;
const seedField = (v) => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : "");

/**
 * One backup session from the backend's pool (GET /seed, design §4): one-use, so the caller stores it and reuses it.
 * → `{ ok: true, seed: { sn, userId, userToken, mintedAt? }, lifeMs, expiresAt }` (only the three ids the portal calls
 * use, plus the mint time; never the jwtToken or the portal's extras), or `{ ok: false, status }` with `status` one of
 * 401 (the Bearer was refused: dropped here, the screen signs in again), 429 (this hour's quota is spent), 503 (no seed
 * free), another HTTP status, "bad" (an answer that is not a usable seed), "network" (no answer) or "nobearer". Never
 * throws and never logs: the caller logs codes only.
 * `fresh`: `GET /seed?fresh=1` skips the backend's sticky assignment and hands out a seed other than the one this
 * account was given (releasing that one): for a seed the portal geo-blocked, and for the person's "Cambiar semilla".
 */
export async function fetchSeed(timeoutMs, fresh = false) {
  const b = await storedBearer();
  if (!b) return { ok: false, status: "nobearer" };
  let res;
  try { res = await rawBackend("GET", fresh ? "/seed?fresh=1" : "/seed", undefined, b, timeoutMs); } catch (_) { return { ok: false, status: "network" }; }
  if (!res) return { ok: false, status: "network" };
  if (res.status === 401) { bearerRefused(b); return { ok: false, status: 401 }; }
  if (res.status === 403) { try { const j = res.json(); if (j && j.detail === "not_member") markNotMember(); } catch (_) { /* not JSON */ } return { ok: false, status: 403 }; }
  if (res.status !== 200) return { ok: false, status: Number(res.status) || "network" };
  let body;
  try { body = res.json(); } catch (_) { return { ok: false, status: "bad" }; }
  let seed = body && body.seed;
  if (typeof seed === "string") { try { seed = JSON.parse(seed); } catch (_) { seed = null; } }
  if (!seed || typeof seed !== "object" || Array.isArray(seed)) return { ok: false, status: "bad" };
  const out = { sn: seedField(seed.sn), userId: seedField(seed.userId), userToken: seedField(seed.userToken) };
  if (!out.sn || !out.userId || !out.userToken) return { ok: false, status: "bad" };
  const remaining = Number(body.remaining_s);
  if (!Number.isFinite(remaining) || remaining <= SEED_MIN_REMAINING_S) return { ok: false, status: "bad" };
  const minted = Number(seed.mintedAt);
  if (Number.isFinite(minted) && minted > 0) out.mintedAt = Math.floor(minted);
  const expiresAt = Number(body.expires_at);
  return { ok: true, seed: out, lifeMs: Math.floor(remaining * 1000), expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0 };
}

/**
 * The seed contribution (src/seedContrib.js): POST /seed {seed} with the stored Bearer, so the backend loads the fresh
 * anonymous session into the pool GET /seed hands out. → `{ ok: true }` on a 2xx, or `{ ok: false, status }` with
 * `status` 401 (the Bearer was refused: dropped here, the screen signs in again), 429, another HTTP status (405: a
 * backend without the route yet), "network" or "nobearer". Never throws and never logs: the caller logs codes only.
 */
export async function postSeed(seed, timeoutMs) {
  const b = await storedBearer();
  if (!b) return { ok: false, status: "nobearer" };
  let res;
  try { res = await rawBackend("POST", "/seed", { seed }, b, timeoutMs); } catch (_) { return { ok: false, status: "network" }; }
  if (!res) return { ok: false, status: "network" };
  if (res.status === 401) { bearerRefused(b); return { ok: false, status: 401 }; }
  const status = Number(res.status) || 0;
  if (status >= 200 && status < 300) return { ok: true };
  return { ok: false, status: status || "network" };
}

/**
 * Ajustes ▸ Dispositivos: GET /devices with the stored Bearer (backend 71a1a3b). → `{ ok: true, used, max, devices }`
 * (`devices`: `[{ current, plugins, lastSeen }]` as the backend sends them, newest first) or `{ ok: false, status }`:
 * 401 (the Bearer was refused: dropped and marked for the screen's sign-in again, as every endpoint), 404 (an older
 * backend), 429, another HTTP status, "bad" (not the expected shape), "network" or "nobearer". Never throws.
 */
export async function fetchDevices(timeoutMs) {
  const b = await storedBearer();
  if (!b) return { ok: false, status: "nobearer" };
  if (limitedUntil("devices")) return { ok: false, status: 429 };
  let res;
  try { res = await rawBackend("GET", "/devices", undefined, b, timeoutMs); } catch (_) { return { ok: false, status: "network" }; }
  if (!res) return { ok: false, status: "network" };
  if (res.status === 401) { bearerRefused(b); return { ok: false, status: 401 }; }
  if (res.status === 429) { noteLimited("devices", res); return { ok: false, status: 429 }; }
  if (res.status !== 200) return { ok: false, status: Number(res.status) || "network" };
  let body;
  try { body = res.json(); } catch (_) { return { ok: false, status: "bad" }; }
  const used = Number(body && body.used), max = Number(body && body.max);
  if (!body || !Array.isArray(body.devices) || !Number.isFinite(used) || !Number.isFinite(max) || used < 0 || max <= 0) return { ok: false, status: "bad" };
  return { ok: true, used: Math.floor(used), max: Math.floor(max), devices: body.devices };
}

const MIN_LEFT_MS = 800;   // a request under a deadline is never sent with less than this left

/**
 * The timeout of a request that must end by `deadline` (epoch ms): at most `max` (no `max`: what is left), or throws
 * `family`'s out-of-time error when less than MIN_LEFT_MS is left (the request is not sent). No `deadline`: `max` as is
 * (undefined keeps rawBackend's 20 s).
 */
function timeoutBefore(deadline, max, family) {
  if (!deadline) return max;
  const left = deadline - Date.now();
  if (left < MIN_LEFT_MS) throw kino.error("unavailable", "Xuper: " + family + " flow out of time");
  return max ? Math.min(max, left) : left;
}
