// screen.js — the plugin's own screen (capability "screen") and its state machine.
// Gate: no Bearer → welcomeView (Welcome + Activate). Identity (ensureBearer) runs from the Activate press, and from
// the reserved `open` event only when the backend refused a Bearer the person had activated (a 401 while the person
// never pressed "Desconectar": the backend moved or lost its sessions), or when this device updated from Xuper 2.x and
// never signed in (src/upgrade.js). Then the screen keeps showing the app and `open` signs in with no tap (Kino
// approved the identity at install or at the update; no consent sheet per call). An identity answer without the gate
// token (a Kino that gives it to other authors only) shows the welcome view saying Kino must be updated. After that sign-in,
// the `trialTick` tick (1.5 s after the first draw, once per opening) prepares the person's trial session from this
// device (src/api.js `trialAtOpen`: at most once every 6 h, never while the stored one is valid). With no catalog stored,
// `open` waits only for TeleLatino's home and the `catTick` tick loads the catalog and matches. With a
// Bearer → the app, navigated by Kino's bottom bar: home (catalog) / deportes / vivo / config.
//
// `screen()` is a pure view: no kino.fetch, no pending work. The catalog and the matches come from src/data.js
// (L0, else one synchronous storage read), so a cold runtime paints full content in its first frame. The reserved
// `open` event migrates old storage once and revalidates when due, answering `{state: {rev}}` only when something
// changed. "Reintentar"/reload force a revalidation inside the event, under the busy bar.
// The live tabs (Vivo, Fútbol ▸ Canales) draw from src/live.js without the network: the exposed categories (virtual
// ones: Colombia, Deportes…), lists from storage and code. Vivo lands on Colombia, Canales on Deportes (both paint from
// code lists at once). A category picked with no list stored at all loads in that event (under the busy bar, 8 s); one
// that is partly stored answers at once. The `lvRefresh` tick loads the missing member lists a batch per tick (and
// refreshes a stale one, or goes on with a listing cut short: xuper's all-channels column, 250 a page, keeps its pages
// so far and the next tick fetches the next ones), and network sources never listed are fetched by the `lcFill` tick,
// one source per tick.
// Kino never preempts a running tick (a person's tap waits behind it), so every tick has its own short bounds:
// lvRefresh 3 s (6 s to load missing lists), lcFill 4 s per source, the Fútbol clock 4 s. lvRefresh goes on while a
// tick loaded or refreshed some member list and more are missing or stale, at most LV_MAX_TICKS per category
// (`state.lvN[cat]`), then marks it tried
// (`state.lvTried[cat]`); lcFill stops when nothing is left or after 8 ticks (`state.lcTried`, `state.lcN`). The
// channel grid shows `state.lvShown` channels (more on `lvMore`) of page `state.lvPage` (LV_PAGE each). The state holds only
// category ids, counters and revisions, never a channel list.
// Ajustes (1.0.46) draws the phones of the person's account ("Dispositivos", GET /devices once per visit through the
// one-shot `devices` timer, src/devices.js), the Xuper session (own, a backup seed and its time left, none) and the Aportar switch; its
// `seedChange` event is the person's "Cambiar semilla" (one GET /seed per tap, src/seeds.js) and `contrib` writes the
// `contributeSeeds` setting. Neither the screen nor its timers ever ask for a seed on their own.
import { ensureBearer, reauth, currentBearer, clearBearer, reloginPending, forgetRelogin, sessionExpiredText, trialAtOpen, isTokenMissing, reportActivate, activateBanner, activateCause, identityWhy, markReauthNeeded, notMemberActive, introSeen, markIntroSeen, clearIntro } from "./api.js";
import { getText, setText } from "./store.js";
const PIN_KEY = "o2:pin1";
import { syncReauthNotice } from "./reauthNotice.js";
import { screenCategories, screenList, loadList, fillScreenCategories, exposedIdOf, TICK_BOUNDS, TICK_LOAD_BOUNDS, PICK_BOUNDS } from "./live.js";
import { welcomeView, loadingView, introView, catalogView, deportesView, vivoView, configView, liveSignature, PIN_YES, PIN_NO, SEARCH_FIELD, LV_STEP, LV_PAGE } from "./screenView.js";
import { SECTIONS, PLUGIN_VERSION, lang } from "./config.js";
import { catalog, matches, revalidate, dataAges, loadFallbackSection, fallbackSectionView } from "./data.js";
import { sectionView } from "./v2.js";
import { revalidateTl, tlView, tlRev } from "./tlHome.js";
import { fetchArt, painted, unknownArt } from "./artCache.js";
import { sessionStatus } from "./sources/xuper.js";
import { manualChange } from "./seeds.js";
import { contribInfo } from "./seedContrib.js";
import { devicesNow, devicesAsked, forgetDevices, loadDevices } from "./devices.js";

const HIDE_BUSY = [{ hide: "busy" }];
// A timer's answer drops `ui`: it hides the busy bar through the state instead (Kino merges `ui.hidden` per key).
const TICK_HIDE_BUSY = { ui: { hidden: { busy: true } } };
const EMPTY_VIEW = { slides: [], rails: [], genres: [], all: [] };
const LC_FILL_MAX_TICKS = 8;     // lcFill: at most this many one-source steps per opening
const LV_MAX_TICKS = 5;          // lvRefresh: at most this many batches per category per opening
const CLOCK_BUDGET_MS = 4000;    // the Partidos clock tick's matches revalidation

function navName(v) {
  const s = String(v);
  return (s === "deportes" || s === "vivo" || s === "config") ? s : "home";
}
function tabName(v) {
  const n = String(v == null ? "" : v).toLowerCase();
  return SECTIONS.some((s) => s.name === n) ? n : SECTIONS[0].name;
}
function todayStr() {
  try { const d = new Date(Date.now()); const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }
  catch (_) { return ""; }
}
const matchList = () => { const m = matches(); return m ? m.matches : null; };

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
  if (nav === "deportes" && state.depTab === "canales") return { kind: "football", stateKey: "sportsCat", prefer: "v.sports" };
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
    const gate = !introSeen() ? introView(device)
      : state.actError ? welcomeView({ error: state.actError, device }) : loadingView(device);
    // Public GitHub files (no Bearer): the catalog and matches download while the welcome shows. catTried keeps it once per opening.
    return !catalog() && !state.catTried ? { ...gate, every: [{ ms: 1000, event: "catTick" }] } : gate;
  }
  const nav = navName(state.nav);

  if (nav === "config") {
    const view = configView({ version: PLUGIN_VERSION, device, ages: dataAges(), now: Date.now(), seeds: sessionStatus(), contrib: contribInfo(),
      devices: devicesNow() });
    // "Dispositivos": asked once per visit by a one-shot timer (the view shows at once; the card appears when it answers).
    const every = [];
    if (!devicesAsked() && !state.devTried) every.push({ ms: 1000, event: "devices" });
    return every.length ? { ...view, every } : view;
  }

  if (nav === "deportes") {
    const depTab = state.depTab === "canales" ? "canales" : "partidos";
    if (depTab === "canales") {
      const lv = await liveView(liveTab(state), state);
      return deportesView({ depTab, cats: lv.cats, cat: lv.cat, channels: lv.channels, chLoading: lv.loading,
        chFailed: lv.failed, chOffline: lv.offline, timers: lv.timers, shown: lv.shown, page: lv.page, device });
    }
    return deportesView({ depTab, matches: matchList(), failed: !!state.matFail, depDate: state.depDate,
      depView: state.depView, today: todayStr(), now: Date.now(), device });
  }

  if (nav === "vivo") {
    const lv = await liveView(liveTab(state), state);
    return vivoView({ cats: lv.cats, cat: lv.cat, channels: lv.channels, loading: lv.loading, failed: lv.failed,
      offline: lv.offline, timers: lv.timers, shown: lv.shown, page: lv.page, device });
  }

  const tab = tabName(state.tab);
  const v2 = catalog();
  const { view, tlUsed } = tabView(tab, v2);
  // One-shot timers: the trial session (once per opening) and, with no catalog stored, the catalog `open` left out.
  const every = [];
  // TMDB's art for what this tab shows, ART_PER_ROUND titles per round, one round per Kino TMDB window, ART_ROUNDS at most.
  const artKey = tab + "|" + (state.fTag || ""), same = state.artKey === artKey;
  if ((same ? state.artRound || 0 : 0) < ART_ROUNDS && unknownArt(artTodo(tab, view, state.fTag, tlUsed)).length) {
    every.push({ ms: same && state.artAt ? Math.max(1200, ART_WINDOW_MS - (Date.now() - state.artAt)) : 1200, event: "artTick" });
  }
  if (!state.trialTried) every.push({ ms: 1500, event: "trialTick" });
  if (!v2 && !state.catTried) every.push({ ms: 1000, event: "catTick" });
  // The pin card only once no tick is due: Kino runs one call at a time and drops a go.addShortcut answered more than 5 s
  // after the tap, so an "Agregar" queued behind trialTick or artTick (up to ~9 s) never reached the launcher.
  const pin = !getText(PIN_KEY) && !every.length;
  const out = catalogView({ tab, view: paintView(view, state.fTag), fTag: state.fTag, device, failed: !!state.catFail, caps: arg && arg.caps, pin });
  return every.length ? { ...out, every } : out;
}

/** A section tab's view: the stored catalog (or the backend's fallback); Populares takes TeleLatino's hero and rails when fresh. */
function tabView(tab, v2 = catalog()) {
  let view = v2 ? (sectionView(v2, tab) || EMPTY_VIEW) : fallbackSectionView(tab);
  // Populares: the hero and rails of TeleLatino's home when it is fresh (genres and the filter's list stay the catalog's); else v2 as before.
  const tl = tab === "populares" ? tlView(v2) : null;
  const tlUsed = !!(tl && tl.rails.length);
  if (tlUsed) view = { ...(view || EMPTY_VIEW), slides: tl.slides, rails: tl.rails };
  return { view, tlUsed };
}

const ART_PER_ROUND = 6, ART_WINDOW_MS = 10000, ART_ROUNDS = 6;   // Kino: 20 TMDB calls every 10 s per plugin (1 to 3 a title: find/search, then its logo)
const filteredBy = (view, fTag) => (view.all || []).filter((it) => (it.genres || []).includes(fTag)).slice(0, 60);   // catalogView's grid

/** The view with the cached TMDB art over the portal's (copies: the stored catalog is never changed). */
function paintView(view, fTag) {
  if (!view) return view;
  return { ...view, slides: (view.slides || []).map(painted), rails: (view.rails || []).map((r) => ({ ...r, items: (r.items || []).map(painted) })),
    ...(fTag ? { all: (view.all || []).map(painted) } : {}) };
}

/** What artTick asks TMDB for, most visible first: the filter's grid, else the hero, each rail's first card, then the rest.
 *  Never the 18+ tab, nor TeleLatino's rails (they come with TMDB's art). */
function artTodo(tab, view, fTag, tlUsed) {
  if (!view || tab === "adultos") return [];
  if (fTag) return filteredBy(view, fTag);
  if (tlUsed) return [];
  const rails = view.rails || [];
  return [...(view.slides || []), ...rails.map((r) => r.items && r.items[0]), ...rails.flatMap((r) => r.items || [])].filter(Boolean);
}

// With nothing stored and GitHub failing, the screen still shows the section from the backend (Bearer), never stored.
async function tryFallback(tab) {
  if (catalog() || fallbackSectionView(tab)) return;
  if (!(await currentBearer())) return;
  try { await loadFallbackSection(tab); } catch (_) { /* still nothing: the error banner shows */ }
}

/** State flags after a load: `catFail`/`matFail` only while nothing is stored (or in memory) for that part. */
function failFlags(tab) {
  return { catFail: !catalog() && !fallbackSectionView(tab), matFail: !matches() };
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
  const banner = activateBanner(e);   // "update" | "consent" | "link" | "owned" | "limit" | "server" | "member"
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

/** After a catalog/matches load: the state patch (rev, fail flags) that makes the screen redraw. */
async function settle(state, patch, r, tlNew) {
  const tab = tabName(state.tab);
  const hadFallback = !!fallbackSectionView(tab);
  await tryFallback(tab);
  const flags = failFlags(tab);
  if (r.changed || tlNew || (!hadFallback && fallbackSectionView(tab))) patch.rev = r.rev + "." + tlRev();
  if (flags.catFail) patch.catFail = true;
  if (flags.matFail) patch.matFail = true;
  return patch;
}

async function onEvent(e, val, state) {
  switch (e) {
    case PIN_YES:
    case PIN_NO: // the "add Xuper to your home screen" card: asked once; Add pins Kino's launcher shortcut
      setText(PIN_KEY, "1");   // never throws (false when storage refuses: the card stays)
      return e === PIN_YES ? { state: { pinDone: 1 }, go: { addShortcut: true } } : { state: { pinDone: 1 } };   // a changed state redraws without the card
    case "open": {
      forgetDevices();   // a new opening: Ajustes asks for its devices again
      const auth = await relogin();
      const before = tlRev();
      const patch = { ...auth };
      if (state.trialTried) patch.trialTried = null;   // per opening: the trial tick runs again
      if (state.catTried) patch.catTried = null;
      if (navName(state.nav) === "config" && state.devTried) patch.devTried = null;
      if (!catalog()) {
        // Nothing stored (first opening): answer as soon as TeleLatino's small home is in, so Populares paints with it;
        // the 605 KB catalog and the matches come in the catTick tick (a tick bounds the wait, `open` would hold the paint).
        await revalidateTl();
        if (tlRev() !== before) patch.rev = "-." + tlRev();
        return Object.keys(patch).length ? { state: patch } : {};
      }
      const [r] = await Promise.all([revalidate({ catalog: true, matches: true }), revalidateTl()]);   // none of them throws
      const out = await settle(state, patch, r, tlRev() !== before);
      return Object.keys(out).length ? { state: out } : {};
    }
    case "catTick": {
      // Timer (only while no catalog is stored): the catalog and matches that `open` left out, once.
      const before = tlRev();
      const [r] = await Promise.all([revalidate({ catalog: true, matches: true }), revalidateTl()]);
      return { state: { ...(await settle(state, {}, r, tlRev() !== before)), catTried: true, ...TICK_HIDE_BUSY } };
    }
    case "artTick": {
      // Timer: TMDB's art for up to ART_PER_ROUND unknown titles of the tab on screen; the new state redraws it painted.
      const tab = tabName(state.tab), fTag = String(state.fTag || ""), key = tab + "|" + fTag, same = state.artKey === key;
      if (same && state.artAt && Date.now() - state.artAt < ART_WINDOW_MS) return {};
      const { view, tlUsed } = tabView(tab);
      await fetchArt(artTodo(tab, view, fTag, tlUsed), Date.now() + 9000, ART_PER_ROUND);
      return { state: { artKey: key, artRound: (same ? state.artRound || 0 : 0) + 1, artAt: Date.now(), ...TICK_HIDE_BUSY } };
    }
    case "trialTick":
      // Timer (once per opening, Bearer only): the trial session `open` used to prepare. It decides by itself whether one
      // is needed (valid / tried in the last 6 h / no route) and never changes the view.
      await trialAtOpen();
      return { state: { trialTried: true, ...TICK_HIDE_BUSY } };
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
      if (nav === "deportes" && state.depTab !== "canales") patch.liveSig = liveSignature(matchList(), Date.now());
      if (nav === "config" && navName(state.nav) !== "config") {   // a new visit to Ajustes asks for its devices again
        forgetDevices();
        if (state.devTried) patch.devTried = null;
      }
      return { state: patch, ui: HIDE_BUSY };
    }
    case "tab": {
      const tab = tabName(val);
      await tryFallback(tab);
      return { state: { tab, fTag: "" } };   // switching section clears the filter
    }
    case "fTag": return { state: { fTag: String(val || "") } };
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
    case "depDate": return { state: { depDate: String(val) } };
    case "depView": return { state: { depView: val === "todos" ? "todos" : "ligas" } };
    case "depTab": {
      const depTab = val === "canales" ? "canales" : "partidos";
      const patch = { depTab };
      if (depTab !== "canales") patch.liveSig = liveSignature(matchList(), Date.now());
      return { state: patch, ui: HIDE_BUSY };
    }
    case "clock": {
      // Partidos timer: revalidates the matches when due (long-open screens on TV), re-renders only when the
      // data changed or a LIVE badge flipped. A timer answer keeps only `state`.
      const r = await revalidate({ matches: true, budgetMs: CLOCK_BUDGET_MS });
      const sig = liveSignature(matchList(), Date.now());
      if (!r.changed && sig === state.liveSig) return {};
      return { state: { liveSig: sig, ...(r.changed ? { rev: r.rev } : {}) } };
    }
    case "reload": {
      const [r] = await Promise.all([revalidate({ catalog: true, force: true }), revalidateTl({ force: true })]);
      const tab = tabName(state.tab);
      await tryFallback(tab);
      return { state: { rev: r.rev + "." + tlRev(), catFail: failFlags(tab).catFail }, ui: HIDE_BUSY };
    }
    case "reloadDep": {
      const r = await revalidate({ matches: true, force: true });
      return { state: { rev: r.rev, matFail: !matches(), liveSig: liveSignature(matchList(), Date.now()) }, ui: HIDE_BUSY };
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
  const banner = activateBanner(e);   // the same words as signInFailed
  const [text, textEn] = banner === "member"
    ? ["Aún no estás en el grupo de Kino. Únete al grupo y vuelve a intentarlo.",
      "You are not in the Kino group yet. Join the group, then try again."]
    : banner === "update"
    ? ["Para reautenticar necesitas la versión más reciente de Kino. Actualiza Kino y vuelve a intentarlo.",
      "To re-authenticate you need the latest version of Kino. Update Kino and try again."]
    : banner === "owned"
    ? ["Este aparato está vinculado a otra cuenta de Telegram. Valida en Kino la cuenta que usaste primero.",
      "This device is linked to another Telegram account. In Kino, validate the account you used first."]
    : banner === "limit"
    ? ["Hubo demasiados intentos de entrar. Espera hasta una hora y vuelve a intentarlo.",
      "Too many sign-in attempts. Wait up to an hour, then try again."]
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
    if (e === "trialTick") return { state: { trialTried: true, ...TICK_HIDE_BUSY } };
    if (e === "catTick") return { state: { catTried: true, ...TICK_HIDE_BUSY } };
    if (e === "artTick") return { state: { artKey: tabName(state.tab) + "|" + (state.fTag || ""), artRound: ART_ROUNDS, ...TICK_HIDE_BUSY } };   // off until the tab or filter changes
    if (e === "devices") return { state: { devTried: true } };
    return { ui: HIDE_BUSY };   // never leave the busy bar spinning
  }
}
