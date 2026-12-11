// screen.js — the plugin's own screen (capability "screen") and its state machine.
// Gate: no Bearer → welcomeView (Welcome + Activate). Identity (ensureBearer) runs from the Activate press, and from
// the reserved `open` event only when the backend refused a Bearer the person had activated (a 401 while the person
// never pressed "Desconectar": the backend moved or lost its sessions), or when this device updated from Xuper 2.x and
// never signed in (src/upgrade.js). Then the screen keeps showing the app and `open` signs in with no tap (Kino
// approved the identity at install or at the update; no consent sheet per call). An identity answer without the gate
// token (a Kino that gives it to other authors only) shows the welcome view saying Kino must be updated.
// With a Bearer → the app, navigated by Kino's bottom bar: home (masnew's VOD rows) / deportes (Fútbol ▸
// its channels) / vivo / config.
//
// `screen()` is a pure view: no kino.fetch, no pending work. The reserved `open` event only signs in when due.
// The live tabs (Vivo, Fútbol ▸ Canales) draw from src/live.js without the network: the exposed categories (virtual
// ones: Colombia, Deportes…), lists from storage and code. Vivo lands on Colombia, Canales on Deportes (both paint from
// code lists at once). A category picked with no list stored at all loads in that event (under the busy bar, 8 s); one
// that is partly stored answers at once. The `lvRefresh` tick loads the missing member lists a batch per tick (and
// refreshes a stale one, or goes on with a listing cut short: xuper's all-channels column, 250 a page, keeps its pages
// so far and the next tick fetches the next ones), and network sources never listed are fetched by the `lcFill` tick,
// one source per tick.
// Kino never preempts a running tick (a person's tap waits behind it), so every tick has its own short bounds:
// lvRefresh 3 s (6 s to load missing lists), lcFill 4 s per source. lvRefresh goes on while a
// tick loaded or refreshed some member list and more are missing or stale, at most LV_MAX_TICKS per category
// (`state.lvN[cat]`), then marks it tried
// (`state.lvTried[cat]`); lcFill stops when nothing is left or after 8 ticks (`state.lcTried`, `state.lcN`). The
// channel grid shows `state.lvShown` channels (more on `lvMore`) of page `state.lvPage` (LV_PAGE each). The state holds only
// category ids, counters and revisions, never a channel list.
// Ajustes (1.0.46) draws the phones of the person's account ("Dispositivos", GET /devices once per visit through the
// one-shot `devices` timer, src/devices.js), the Xuper session (own, a backup seed and its time left, none) and the Aportar switch; its
// `seedChange` event is the person's "Cambiar semilla" (one GET /seed per tap, src/seeds.js) and `contrib` writes the
// `contributeSeeds` setting. Neither the screen nor its timers ever ask for a seed on their own.
import { ensureBearer, reauth, currentBearer, clearBearer, reloginPending, forgetRelogin, sessionExpiredText, isTokenMissing, reportActivate, activateBanner, activateCause, identityWhy, markReauthNeeded, notMemberActive, introSeen, markIntroSeen, clearIntro } from "./api.js";
import { syncReauthNotice } from "./reauthNotice.js";
import { screenCategories, screenList, loadList, fillScreenCategories, exposedIdOf, TICK_BOUNDS, TICK_LOAD_BOUNDS, PICK_BOUNDS } from "./live.js";
import { welcomeView, loadingView, introView, catalogView, deportesView, vivoView, configView, SEARCH_FIELD, LV_STEP, LV_PAGE } from "./screenView.js";
import { PLUGIN_VERSION, lang } from "./config.js";
import { sessionStatus } from "./sources/xuper.js";
import { manualChange } from "./seeds.js";
import { contribInfo } from "./seedContrib.js";
import { home as catalogHome } from "./catalog.js";
import { getJson, setJson } from "./store.js";
import { devicesNow, devicesAsked, forgetDevices, loadDevices } from "./devices.js";

const HIDE_BUSY = [{ hide: "busy" }];
// A timer's answer drops `ui`: it hides the busy bar through the state instead (Kino merges `ui.hidden` per key).
const TICK_HIDE_BUSY = { ui: { hidden: { busy: true } } };
const LC_FILL_MAX_TICKS = 8;     // lcFill: at most this many one-source steps per opening
const LV_MAX_TICKS = 5;          // lvRefresh: at most this many batches per category per opening

function navName(v) {
  const s = String(v);
  return (s === "deportes" || s === "vivo" || s === "config") ? s : "home";
}
// Landing category: the last one chosen (in state; an old raw id lands on the category its raw category went into),
// else Colombia (Vivo) / Deportes (Canales): both paint from code lists with no request.
function landing(cats, prefer) {
  if (!Array.isArray(cats) || !cats.length) return "";
  const hit = cats.find((c) => c && c.id === prefer);
  return String((hit || cats[0]).id);
}
async function chosen(want, cats, prefer) {
  const w = String(want || "");
  if (w && cats.some((c) => c.id === w)) return w;
  const to = w ? await exposedIdOf(w) : "";
  return to && cats.some((c) => c.id === to) ? to : landing(cats, prefer);
}

/** The live tab on screen now: `{ kind: "vivo"|"football", stateKey }`, or null when no live tab is shown. */
function liveTab(state) {
  const nav = navName(state.nav);
  if (nav === "vivo") return { kind: "vivo", stateKey: "liveCat", prefer: "v.co" };
  if (nav === "deportes") return { kind: "football", stateKey: "sportsCat", prefer: "v.sports" };
  return null;
}

/** Categories and the current category of a live tab, without the network. */
async function liveTabData(tab, state) {
  const { cats, missing } = await screenCategories(tab.kind);
  const cat = await chosen(state[tab.stateKey], cats, tab.prefer);
  return { cats, missing, cat };
}

const countOf = (map, cat) => (map && cat && Number(map[cat])) || 0;

/**
 * What a live tab draws: the list (no network), its one-shot timers and the part of the grid on screen. A merged
 * category's members are judged one by one: a source failing recently stops neither the refresh of the others nor
 * the drawing, and the offline note shows only when every stale list on screen is stale because its source failed
 * (never because a tick ran out of its own time).
 */
async function liveView(tab, state) {
  const { cats, missing, cat } = await liveTabData(tab, state);
  const tried = !!(state.lvTried && cat && state.lvTried[cat]);
  const st = cat ? await screenList(cat) : { items: [], stale: false, code: true, failed: false, partial: false, refreshable: 0 };
  const down = st.failed && !st.partial;   // nothing left to load: what is missing failed recently
  const timers = [];
  if (!st.code && !tried && !state.lvStop && (st.items === null || st.partial || st.refreshable > 0)) timers.push({ ms: 1000, event: "lvRefresh" });
  if (missing && !state.lcTried) timers.push({ ms: 1000, event: "lcFill" });
  return {
    cats, cat, timers,
    channels: st.items,
    shown: Math.min(LV_PAGE, Math.max(LV_STEP, Number(state.lvShown) || LV_STEP)),
    page: Math.max(0, Math.floor(Number(state.lvPage) || 0)),
    loading: st.items === null && !tried && !down,
    failed: st.items === null && (tried || down),
    offline: st.items !== null && st.stale && st.failed && !st.refreshable,
  };
}

/**
 * The lvRefresh tick's progress on the category on screen: how many member lists it has, whether more are missing,
 * how many stale ones a tick could refresh, how many channels it shows and how many lists are a listing cut short
 * (their channels so far are stored: the tick goes on with the next pages).
 */
async function listProgress(cat) {
  const st = await screenList(cat);
  return { have: st.have || 0, partial: !!st.partial, refreshable: st.refreshable || 0,
    n: Array.isArray(st.items) ? st.items.length : 0, resume: st.resume || 0 };
}

export async function screen(arg) {
  const state = (arg && arg.state) || {};
  const device = (arg && arg.device) || "phone";   // "phone" | "tv" | "desktop" (on TV the bottom bar is a TabBar)
  // Left the Kino group (the freeze): the "join the group" welcome, even with a Bearer stored — every authed call is
  // failing not_member anyway, so showing the catalog would only break. A successful rejoin + /session lifts it.
  if (notMemberActive()) return welcomeView({ error: "member", device });
  // No session yet. The FIRST time ever (no intro seen), show the one-time welcome (Ingresar + Apoyar) and wait for the
  // "Ingresar" tap — the `open` event does NOT auto-mint before that. After the intro, Xuper signs in BY ITSELF on open:
  // a loading screen while it mints, or the cause banner + "Reintentar" (welcomeView) when a sign-in failed.
  if (!(await currentBearer())) {
    if (!introSeen()) return introView(device);
    return state.actError ? welcomeView({ error: state.actError, device }) : loadingView(device);
  }
  const nav = navName(state.nav);

  if (nav === "config") {
    const view = configView({ version: PLUGIN_VERSION, device, now: Date.now(), seeds: sessionStatus(), contrib: contribInfo(),
      devices: devicesNow() });
    // "Dispositivos": asked once per visit by a one-shot timer (the view shows at once; the card appears when it answers).
    const every = [];
    if (!devicesAsked() && !state.devTried) every.push({ ms: 1000, event: "devices" });
    return every.length ? { ...view, every } : view;
  }

  if (nav === "deportes") {
    const lv = await liveView(liveTab(state), state);
    return deportesView({ cats: lv.cats, cat: lv.cat, channels: lv.channels, chLoading: lv.loading,
      chFailed: lv.failed, chOffline: lv.offline, timers: lv.timers, shown: lv.shown, page: lv.page, device });
  }

  if (nav === "vivo") {
    const lv = await liveView(liveTab(state), state);
    return vivoView({ cats: lv.cats, cat: lv.cat, channels: lv.channels, loading: lv.loading, failed: lv.failed,
      offline: lv.offline, timers: lv.timers, shown: lv.shown, page: lv.page, device });
  }

  // Home: the stored rows draw at once; the one-shot `mnvLoad` tick fetches them when there are none (a screen draws no network).
  const rows = homeRowsNow();
  const loading = rows === null && !state.mnvTried;
  const every = [];
  if (loading) every.push({ ms: 1000, event: "mnvLoad" });
  const view = catalogView({ device, rows, loading, failed: rows === null && !!state.mnvTried, detail: state.mnvErr || "" });
  return every.length ? { ...view, every } : view;
}

// ── Home's masnew VOD rows (src/vod/vod.js, 2.6.9's classified rows): memory first, then storage (20 min), else null ──
const ROWS_KEY = "o2:mnv:rows2";   // 3.2.2: classified rows (3.2.1's "o2:mnv:rows" held masnew columns)
const ROWS_TTL_MS = 20 * 60_000;
let _rows = null;   // { at, rows }
function homeRowsNow() {
  if (!_rows) { const s = getJson(ROWS_KEY); if (s && Array.isArray(s.rows)) _rows = s; }
  return _rows && Date.now() - _rows.at < ROWS_TTL_MS && _rows.rows.length ? _rows.rows : null;
}
/** Test helper: forget the rows this runtime holds. */
export function _resetHomeRows() { _rows = null; }
// The screen draws a slimmer Home than the `home` export: 12 rails of 20 cards, no synopsis or genres (the tree and the stored rows stay small).
const SCREEN_ROWS = 12, SCREEN_CARDS = 20;
const card = ({ overview, genres, runtimeMinutes, ...c }) => c;
async function loadHomeRows() {
  const rows = (await catalogHome()).slice(0, SCREEN_ROWS).map((r) => ({ ...r, items: r.items.slice(0, SCREEN_CARDS).map(card) }));
  _rows = { at: Date.now(), rows };
  if (rows.length) setJson(ROWS_KEY, _rows, { ttlMs: ROWS_TTL_MS });
  return rows.length;
}

/**
 * The `open` event's sign-in after the backend refused the stored Bearer (`reloginPending`): identity again, no tap.
 * → a state patch: `{ auth }` (re-render with the new Bearer) | `{ actError: true }` when the person's identity said no
 * (switched off, or this device holds no token: the welcome view asks) | `{ actError: "update" }` when identity answered
 * without the gate token (the welcome view says to update Kino) | `{}` (nothing to do, or the backend is down: the app
 * stays, a later opening tries again).
 */
/** A line in the plugin's own log (Ajustes ▸ the plugin's debug log, the one a person can share). Never throws. */
function slog(line) {
  try { kino.log("screen: " + line); } catch (_) { /* no log */ }
}

/**
 * Every sign-in path ends here on failure: one log line that says what started it ([via]: "enter" = the welcome's
 * "Ingresar", "open" = the sign-in Xuper does by itself, "activate" = "Reintentar", "reauth" = Ajustes), what failed
 * (cause), Kino's reason for a not_available identity (why: no_tg | no_key | key_failed | no_attest) and which screen
 * that leads to (banner: "link" is the "Valida tu Telegram" gate); then the report for the error board and the Home-bell
 * reminder. Returns the banner.
 */
async function signInFailed(e, via) {
  const banner = activateBanner(e);   // "update" | "consent" | "link" | "server" | "member"
  const why = identityWhy(e);
  slog("sign-in via=" + via + " FAILED cause=" + activateCause(e) + (why ? " why=" + why : "") + " -> banner=" + banner +
    " code=" + ((e && e.code) || "-") + " msg=" + String((e && e.message) || e).slice(0, 160));
  reportActivate(e, via);
  markReauthNeeded(banner);           // "consent"/"update" set the Home-bell reminder; the others do not
  await syncReauthNotice();
  return banner;
}

async function relogin() {
  if (await currentBearer()) return {};
  if (!introSeen()) { slog("open: no session and the welcome was never passed -> the one-time welcome (Ingresar)"); return {}; }
  // no session yet: sign in BY ITSELF (the screen shows loadingView meanwhile)
  slog("sign-in via=open: no session stored, signing in by itself");
  try {
    await ensureBearer();
    await syncReauthNotice();   // signed in: clears any Home-bell "Reautentícate" reminder
    slog("sign-in via=open OK");
    return { auth: Date.now(), actError: null };
  } catch (e) {
    forgetRelogin();
    const banner = await signInFailed(e, "open");
    return { actError: banner };        // the screen shows the cause banner + "Reintentar" (or the link/group gate)
  }
}

async function onEvent(e, val, state) {
  switch (e) {
    case "open": {
      forgetDevices();   // a new opening: Ajustes asks for its devices again
      const auth = await relogin();
      const patch = { ...auth };
      if (navName(state.nav) === "config" && state.devTried) patch.devTried = null;
      return Object.keys(patch).length ? { state: patch } : {};
    }
    case "activate":
      // "Reintentar" (the cause banner's, or the "Valida tu Telegram" gate's after the person validated in Kino).
      slog("sign-in via=activate: Reintentar pressed (last banner=" + (state.actError || "-") + ")");
      try { await ensureBearer(); await syncReauthNotice(); slog("sign-in via=activate OK"); return { state: { actError: null } }; }   // identity HERE (a press)
      catch (e) { return { state: { actError: await signInFailed(e, "activate") } }; }   // "update" | "consent" | "link" | "server" | "member"
    case "enter":
      // The one-time welcome's "Ingresar": mark the intro seen (so later opens sign in by themselves) and sign in now.
      // Same sign-in as "activate" — on success the catalog shows; on failure the cause banner + "Reintentar" (or the
      // "Valida tu Telegram" gate when Kino has no Telegram identity for this device).
      slog("sign-in via=enter: Ingresar pressed (welcome passed; later opens sign in by themselves)");
      markIntroSeen();
      try { await ensureBearer(); await syncReauthNotice(); slog("sign-in via=enter OK"); return { state: { actError: null } }; }
      catch (e) { return { state: { actError: await signInFailed(e, "enter") } }; }
    case "reauth":
      // Ajustes ▸ "Reautenticar": mint a FRESH session with the current Kino identity, replacing the stored one only
      // once the new one is in hand (a failed mint never disconnects: the working session stays). On failure the toast
      // points the person at re-linking their Telegram identity in Kino; on success Xuper stays connected.
      slog("sign-in via=reauth: Reautenticar pressed");
      try { await reauth(); await syncReauthNotice(); slog("sign-in via=reauth OK"); return { toast: reauthToast(true), state: { actError: null, sRev: Date.now() }, ui: HIDE_BUSY }; }
      catch (e) { await signInFailed(e, "reauth"); return { toast: reauthToast(false, e), ui: HIDE_BUSY }; }
    case "disconnect":
      // An explicit "Desconectar" is a real off-switch: drop the Bearer AND forget the intro, so the next open shows the
      // one-time welcome again (and `open` does not auto-sign-in). Without clearing the intro, auto-mint would undo it.
      try { await clearBearer(); } catch (_) { /* best-effort */ }
      clearIntro();
      return { state: {} };
    case "seedChange": {
      // Ajustes ▸ "Cambiar semilla" (only drawn while on a seed): at most ONE GET /seed per tap, within the taps' own
      // budget (src/seeds.js: one per 10 min, two per UTC hour, never the hour's last).
      const r = await manualChange();
      return { toast: seedChangeToast(r), state: { sRev: Date.now() }, ui: HIDE_BUSY };
    }
    case "devices":
      // Timer (Ajustes ▸ Dispositivos): GET /devices once per visit, 4 s at most; the card shows the answer or stays
      // hidden (src/devices.js). A timer's answer keeps only `state`.
      if (navName(state.nav) === "config") await loadDevices();
      return { state: { devTried: true, devRev: Date.now() } };
    case "contrib":
      // Ajustes ▸ Aportar: the person's switch, written to the `contributeSeeds` setting by Kino.
      return { config: { contributeSeeds: val === true || val === "true" }, state: { cRev: Date.now() } };
    case "nav": {
      // No network: the live tabs land on a code-only category, or on a stored one (a missing list is the tick's).
      const nav = navName(val);
      const patch = { nav };
      if (nav === "config" && navName(state.nav) !== "config") {   // a new visit to Ajustes asks for its devices again
        forgetDevices();
        if (state.devTried) patch.devTried = null;
      }
      return { state: patch, ui: HIDE_BUSY };
    }
    case "search": {
      // The search sheet's field (its submit or its icon): Kino's search with this plugin as the source. Kino refuses
      // an empty `q` (1 to 200 characters), so an empty field does nothing.
      // The text comes as the event's value (a submit) or in `state.inputs` (the icon's tap): the first one not blank.
      const typed = [val, state.inputs && state.inputs[SEARCH_FIELD]].find((x) => (typeof x === "string" || typeof x === "number") && String(x).trim());
      const q = String(typed == null ? "" : typed).trim().slice(0, 200);
      return q ? { go: { search: { q } }, ui: [{ close: "searchSheet" }] } : {};
    }
    case "liveCat":
    case "sportsCat": {
      // The picker showed the busy bar locally. A category with some list stored (or code) answers at once (the
      // lvRefresh tick loads its missing members); one with nothing stored is loaded here (8 s at most). The grid
      // starts again at its top.
      const cat = String(val == null ? "" : val);
      const patch = { [e]: cat, lvShown: null, lvPage: null };
      const st = await screenList(cat);
      if (st.items === null) {
        let ok = false;
        try { ok = await loadList(cat, { bounds: PICK_BOUNDS }); } catch (_) { ok = false; }
        if (!ok) patch.lvTried = { ...(state.lvTried || {}), [cat]: true };
      }
      return { state: patch, ui: HIDE_BUSY };
    }
    case "lvRefresh": {
      // Timer: loads the next batch of the category's missing member lists (or refreshes its stale ones) under the
      // tick's own short bounds. It goes on while lists are still missing or stale and this tick loaded or refreshed
      // some, at most LV_MAX_TICKS times; then it marks the category tried so the redraw drops the timer, whatever
      // happened (a failed or skipped refresh must not tick every second). A refresh that misses its deadline keeps the
      // stored list.
      const tab = liveTab(state);
      if (!tab) return { state: { ...TICK_HIDE_BUSY } };
      const { cat } = await liveTabData(tab, state);
      if (!cat) return { state: { ...TICK_HIDE_BUSY } };
      const before = await listProgress(cat);
      const bounds = before.have === 0 || before.partial || before.resume > 0 ? TICK_LOAD_BOUNDS : TICK_BOUNDS;
      try { await loadList(cat, { bounds }); } catch (_) { /* the view shows the stale list or the failure */ }
      const after = await listProgress(cat);
      const n = countOf(state.lvN, cat) + 1;
      const progressed = after.have > before.have || after.refreshable < before.refreshable || after.n > before.n;
      const done = !(after.partial || after.refreshable > 0) || !progressed || n >= LV_MAX_TICKS;
      const patch = done ? { lvTried: { ...(state.lvTried || {}), [cat]: true } } : { lvN: { ...(state.lvN || {}), [cat]: n } };
      return { state: { ...patch, lvRev: Date.now(), ...TICK_HIDE_BUSY } };
    }
    case "mnvLoad": {
      // Timer: Home's masnew rows, once per opening (a timer's answer keeps only `state`).
      let mnvErr = "";
      try { await loadHomeRows(); } catch (err) { mnvErr = String((err && (err.mnv || err.code || err.message)) || err).slice(0, 160); slog("mnv home failed: " + mnvErr); }
      return { state: { mnvTried: true, mnvErr, mnvRev: Date.now(), ...TICK_HIDE_BUSY } };   // DIAG masnew: mnvErr se muestra en pantalla, quitar tras verificar
    }
    case "lvMore": {
      // The grid reached its last channel: show the rest of this page (src/screenView.js LV_STEP, LV_PAGE).
      const shown = Math.min(LV_PAGE, (Number(state.lvShown) || LV_STEP) + LV_STEP);
      return shown === Number(state.lvShown) ? {} : { state: { lvShown: shown } };
    }
    case "lvPage": {
      // "Siguientes" / "Anteriores": another page of a category with more than LV_PAGE channels.
      const page = Math.max(0, Math.floor(Number(val) || 0));
      return { state: { lvPage: page, lvShown: null }, ui: HIDE_BUSY };
    }
    case "lcFill": {
      // Timer: one network source never listed gets its categories per tick (≤ 4 s). The timer stays in the tree
      // while sources are missing; it stops when none is left (or each left one is in its backoff) or after
      // LC_FILL_MAX_TICKS steps in this opening.
      const { n, left } = await fillScreenCategories();
      const ticks = (Number(state.lcN) || 0) + 1;
      const done = left === 0 || ticks >= LC_FILL_MAX_TICKS;
      return { state: { lcN: ticks, ...(n ? { lcRev: Date.now() } : {}), ...(done ? { lcTried: true } : {}), ...TICK_HIDE_BUSY } };
    }
    case "reloadVivo": {
      // "Recargar"/"Reintentar" on a live tab: the list on screen is fetched again now, and the lcFill tick may
      // run once more for sources still without categories.
      const tab = liveTab(state);
      const patch = { lvRev: Date.now(), lcTried: null, lcN: null, lvStop: null };
      if (tab) {
        const { cat } = await liveTabData(tab, state);
        if (cat) {
          try { await loadList(cat, { force: true, bounds: PICK_BOUNDS }); } catch (_) { /* the view shows the failure */ }
          patch.lvTried = { ...(state.lvTried || {}), [cat]: true };
          patch.lvN = { ...(state.lvN || {}), [cat]: 0 };
        }
      }
      return { state: patch, ui: HIDE_BUSY };
    }
    default: return {};
  }
}

/**
 * The toast after "Reautenticar" (ES + EN). On success Xuper stays connected with a fresh session. On failure the
 * message matches the cause: "update" (old Kino), "server" (retry later), or — the common one — the identity being off
 * or unlinked, where the person must re-link their Telegram in Kino's identity settings.
 */
function reauthToast(ok, e) {
  if (ok) return { text: lang() === "en" ? "Access re-authenticated" : "Acceso reautenticado", textEn: "Access re-authenticated", role: "success" };
  const banner = activateBanner(e);   // "member" | "update" | "consent" | "server"
  const [text, textEn] = banner === "member"
    ? ["Aún no estás en el grupo de Kino. Únete al grupo y vuelve a intentarlo.",
      "You are not in the Kino group yet. Join the group, then try again."]
    : banner === "update"
    ? ["Para reautenticar necesitas la versión más reciente de Kino. Actualiza Kino y vuelve a intentarlo.",
      "To re-authenticate you need the latest version of Kino. Update Kino and try again."]
    : banner === "server"
      ? ["No se pudo reautenticar ahora. Inténtalo de nuevo en un momento.",
        "Could not re-authenticate now. Try again in a moment."]
      : ["No se pudo reautenticar. Revincula tu Telegram en Kino: Ajustes ▸ Plugins ▸ Xuper (el permiso de identidad), y vuelve a intentarlo.",
        "Could not re-authenticate. Re-link your Telegram in Kino: Settings ▸ Plugins ▸ Xuper (the identity permission), then try again."];
  return { text: lang() === "en" ? textEn : text, textEn, role: "error" };
}

/** The toast after "Cambiar semilla" (ES + EN). */
function seedChangeToast(r) {
  const result = r && r.result;
  const n = Math.max(1, Number(r && r.min) || 1);
  const [text, textEn, role] =
    result === "ok" ? ["Semilla cambiada", "Seed changed", "success"]
      : result === "hour" ? [`Ya pediste muchas sesiones de respaldo esta hora; podrás pedir otra en ${n} min.`,
        `You asked for many backup sessions this hour; you can ask for another in ${n} min.`, "warning"]
      : result === "used" ? [`Ya se usaron las sesiones de respaldo de esta hora; podrás pedir otra en ${n} min.`,
        `This hour's backup sessions are used up; you can ask for another in ${n} min.`, "warning"]
      : result === "soon" ? [`Acabas de pedir una sesión de respaldo; podrás pedir otra en ${n} min.`,
        `You just asked for a backup session; you can ask for another in ${n} min.`, "warning"]
        : result === "offline" ? ["Sin conexión, reintenta", "No connection, try again", "error"]
          : result === "nobearer" ? [sessionExpiredText("es"), sessionExpiredText("en"), "warning"]
            : ["Ahora no hay sesiones de respaldo libres; inténtalo en unos minutos.", "No backup sessions are free right now; try again in a few minutes.", "warning"];
  return { text: lang() === "en" ? textEn : text, textEn, role };
}

export async function screenEvent(ev) {
  const e = ev && (ev.name != null ? ev.name : ev.event);
  const val = ev && (ev.value != null ? ev.value : ev.arg);
  const state = (ev && ev.state) || {};
  try {
    return await onEvent(e, val, state);
  } catch (err) {
    try { kino.log("screenEvent " + e + " failed: " + ((err && (err.code || err.message)) || err)); } catch (_) { /* no log */ }
    // A timer's answer keeps only `state`: a one-shot tick that failed must still switch itself off.
    if (e === "lvRefresh") return { state: { lvStop: true, ...TICK_HIDE_BUSY } };
    if (e === "lcFill") return { state: { lcTried: true, ...TICK_HIDE_BUSY } };
    if (e === "devices") return { state: { devTried: true } };
    if (e === "mnvLoad") return { state: { mnvTried: true, mnvErr: "tick: " + String((err && (err.code || err.message)) || err).slice(0, 150), ...TICK_HIDE_BUSY } };   // DIAG masnew
    return { ui: HIDE_BUSY };   // never leave the busy bar spinning
  }
}
