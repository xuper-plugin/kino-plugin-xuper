// Device time zone for every date in this file: Bogotá (UTC−5), so local hours and dates are deterministic. The
// published match `time` is UTC; the screen shows it in the device's own time.
process.env.TZ = "America/Bogota";
import { test } from "node:test";
import assert from "node:assert/strict";
import { installKino } from "./helpers/fake-kino.mjs";
import { gridOf, tilesOf, channelsOf } from "./helpers/tiles.mjs";

globalThis.kino = { lang: "es", config: {} };
const { welcomeView, introView, loadingView, catalogView, deportesView, vivoView, configView, channelItems } =
  await import("../src/screenView.js");
const { screen, screenEvent } = await import("../src/screen.js");
const { beginCall } = await import("../src/flight.js");
const { clearBearer } = await import("../src/api.js");

// ── tree helpers ──
function walk(node, fn) {
  if (Array.isArray(node)) { node.forEach((n) => walk(n, fn)); return; }
  if (!node || typeof node !== "object") return;
  fn(node);
  for (const k of Object.keys(node)) if (node[k] && typeof node[k] === "object") walk(node[k], fn);
}
const all = (tree, pred) => { const out = []; walk(tree, (n) => { if (pred(n)) out.push(n); }); return out; };
const byKey = (tree, key) => all(tree, (n) => n.key === key)[0];
const byType = (tree, type) => all(tree, (n) => n.type === type);

const KINO_ICONS = new Set(["info", "tune", "settings", "star", "bolt", "language", "subtitles", "list", "magic", "heart", "movie", "tv", "sports", "music", "bookmark", "help", "refresh", "sync", "add", "remove", "delete", "edit", "search", "close", "check", "share", "play", "pause", "download", "upload", "link", "open_in_new", "home", "person", "lock", "notifications", "warning", "error", "visibility", "copy", "arrow_back", "arrow_forward", "expand_more", "expand_less", "more_vert", "filter_list", "calendar", "schedule", "send", "mood"]);
const SIZE_SCALE = new Set([16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640]);
const GAP_SCALE = new Set([0, 4, 8, 12, 16, 24, 32, 48]);
const scaleValues = (v) => (v && typeof v === "object" ? Object.values(v) : [v]);

const T0 = Date.UTC(2026, 10, 16, 15, 0);

function everyView() {
  return [
    welcomeView(), welcomeView({ error: true }), introView("phone"), introView("tv"), loadingView("phone"),
    catalogView({}), catalogView({ device: "tv" }),
    deportesView({}), deportesView({ chLoading: true }), deportesView({ cats: [{ id: "a", title: "A" }, { id: "b", title: "B" }], cat: "a", channels: [] }),
    vivoView({ loading: true }), vivoView({ failed: true }), vivoView({ cats: [{ id: "1", title: "x" }, { id: "2", title: "y" }], cat: "1", channels: [{ id: "c", ref: "L:a:b", title: "C" }], offline: true }),
    configView({ version: "1.0.44", now: T0 + 5 * 60000 }),
  ];
}

// ── views ──

test("welcomeView: Scaffold + Retry press with a timeout for identity; tuteo, no voseo", () => {
  const v = welcomeView({ error: true });   // welcomeView is now the retry surface after an auto sign-in failed
  const btn = byKey(v, "retry");
  assert.equal(btn.onPressed.event, "activate");
  assert.ok(btn.onPressed.timeoutMs >= 20_000);
  assert.ok(byType(v, "MaterialBanner").length === 1);
  const txt = JSON.stringify(v);
  assert.ok(/servidor de Xuper/.test(txt) && /Inténtalo de nuevo/.test(txt));   // error:true → the generic "server" banner
  assert.ok(!/activá|Aceptá|reintentá/.test(txt));
});

test("welcomeView: a banner per cause — consent points at the settings toggle, not a useless retry", () => {
  const txt = (error) => JSON.stringify(welcomeView({ error }));
  assert.match(txt("update"), /Actualiza Kino/);
  assert.match(txt("consent"), /permiso de identidad/);        // the identity toggle in Kino's settings
  assert.doesNotMatch(txt("consent"), /Acepta el permiso/);    // not the old misleading "retry"
  assert.match(txt("server"), /servidor de Xuper/);
  assert.match(txt(true), /servidor de Xuper/);                // a legacy truthy actError still reads as "server"
});

// The "Valida tu Telegram" gate (error "link": this device has no Telegram identity). On a Kino that supports go.relinkTelegram
// (apiVersion 29, kino.pluginApiVersion) the primary button opens Kino's own relink screen; on an older Kino only Reintentar shows.
const withApiVersion = (v, fn) => {
  const saved = globalThis.kino.pluginApiVersion;
  try {
    if (v === undefined) delete globalThis.kino.pluginApiVersion; else globalThis.kino.pluginApiVersion = v;
    return fn();
  } finally {
    if (saved === undefined) delete globalThis.kino.pluginApiVersion; else globalThis.kino.pluginApiVersion = saved;
  }
};

test("linkTelegramView: a Kino with apiVersion 29 shows a primary 'Validar mi Telegram' that opens Kino's relink screen, Reintentar steps back", () => {
  withApiVersion(29, () => {
    const v = welcomeView({ error: "link" });
    const validate = byKey(v, "lValidate");
    assert.ok(validate, "the validate button is shown");
    assert.equal(validate.type, "ElevatedButton");
    assert.deepEqual(validate.onPressed, { go: { relinkTelegram: true } });
    assert.ok(KINO_ICONS.has(validate.icon), "unknown icon " + validate.icon);
    assert.equal(validate.labelText, "Validar mi Telegram");
    assert.equal(validate.labelTextEn, "Validate my Telegram");
    const retry = byKey(v, "lRetry");
    assert.equal(retry.type, "TextButton", "Reintentar steps back to a secondary button");
    assert.equal(retry.onPressed.event, "activate");
    assert.ok(retry.onPressed.timeoutMs >= 20_000);
    assert.match(JSON.stringify(v), /Valida tu Telegram en Kino/);   // the written instruction still stands
  });
});

test("linkTelegramView: an older Kino (no go.relinkTelegram) shows only Reintentar as an ElevatedButton and never emits the go", () => {
  withApiVersion(undefined, () => {
    const v = welcomeView({ error: "link" });
    assert.equal(byKey(v, "lValidate"), undefined, "no validate button without support");
    assert.ok(!JSON.stringify(v).includes("relinkTelegram"), "the go is never emitted on an older Kino");
    const retry = byKey(v, "lRetry");
    assert.equal(retry.type, "ElevatedButton");
    assert.equal(retry.icon, "refresh");
    assert.equal(retry.onPressed.event, "activate");
  });
  // Feature detection matches the parser's gate exactly: apiVersion 28 (Kino without the shape) still hides it.
  withApiVersion(28, () => assert.equal(byKey(welcomeView({ error: "link" }), "lValidate"), undefined));
});

const kofiGo = (v) => all(v, (n) => n.onPressed && n.onPressed.go && n.onPressed.go.url && /ko-fi\.com/.test(n.onPressed.go.url.href));

test("support: on TV it is a QR to scan with the phone; on phone/desktop it stays a Ko-fi link", () => {
  for (const make of [(d) => welcomeView({ device: d }), (d) => configView({ version: "1.0.44", device: d, now: T0 })]) {
    const tv = make("tv");
    const qr = byType(tv, "QrImage");
    assert.equal(qr.length, 1, "TV shows one QR");
    assert.match(qr[0].value, /ko-fi\.com/, "the QR encodes the Ko-fi link");
    assert.equal(kofiGo(tv).length, 0, "TV never opens the link in place (nothing to click on a TV)");

    const phone = make("phone");
    assert.equal(byType(phone, "QrImage").length, 0, "phone shows no QR");
    assert.equal(kofiGo(phone).length, 1, "phone keeps the Ko-fi button");
  }
});

test("no view carries the 1 s tick; the only timers are the live tabs' one-shot timers", () => {
  for (const v of everyView()) {
    assert.ok(!v.every, "no timer unless a live tab asks for one");
    assert.ok(!JSON.stringify(v).includes('"tick"'));
  }
  const live = vivoView({ loading: true, timers: [{ ms: 1000, event: "lvRefresh" }, { ms: 1000, event: "lcFill" }] });
  assert.deepEqual(live.every.map((t) => t.event), ["lvRefresh", "lcFill"]);
  assert.deepEqual(deportesView({ timers: [{ ms: 1000, event: "lvRefresh" }] }).every.map((t) => t.event), ["lvRefresh"]);
});

test("every app view carries the hidden busy bar (LinearProgressIndicator `busy`)", () => {
  // slice(5): skip the gate screens (welcomeView ×2, introView ×2, loadingView) — Scaffold views with no busy bar.
  for (const v of everyView().slice(5)) {
    const b = byKey(v, "busy");
    assert.ok(b, "busy bar missing");
    assert.equal(b.type, "LinearProgressIndicator");
    assert.equal(b.hidden, true);
  }
});

test("icons are Kino's (no play_arrow) and sizes/gaps sit on Kino's scales", () => {
  for (const v of everyView()) {
    walk(v, (n) => {
      if (n.type === "Icon") assert.ok(KINO_ICONS.has(n.name), "unknown icon " + n.name);
      if (typeof n.icon === "string") assert.ok(KINO_ICONS.has(n.icon), "unknown icon " + n.icon);
      for (const k of ["height", "width", "h"]) if (n[k] !== undefined && n.type !== "Image") for (const x of scaleValues(n[k])) assert.ok(SIZE_SCALE.has(x), `${n.type}.${k}=${x}`);
      if (n.gap !== undefined) for (const x of scaleValues(n.gap)) assert.ok(GAP_SCALE.has(x), `${n.type}.gap=${x}`);
    });
  }
});

test("catalogView: the Home tab is a stub (TODO masnewVod): a message, the search sheet, no catalog tabs, no Oleada wording", () => {
  const v = catalogView({});
  assert.ok(byKey(v, "empty"));
  assert.ok(byKey(v, "searchSheet"));
  assert.equal(byKey(v, "tabs"), undefined, "no section tabs");
  assert.ok(!/Películas y series|Movies and series|Partidos|Matches/.test(JSON.stringify(byKey(v, "searchSheet"))));
});

test("TV: navigation as a TabBar on top (no bottom bar); phone: NavigationBar whose change shows the busy bar", () => {
  const tv = catalogView({ device: "tv" });
  assert.ok(!tv.bottomNavigationBar);
  assert.deepEqual(byKey(tv, "navTabs").tabs.map((t) => t.value), ["home", "deportes", "vivo", "config"]);
  const nav = catalogView({}).bottomNavigationBar;
  assert.equal(nav.type, "NavigationBar");
  assert.equal(nav.value, "home");
  assert.deepEqual(nav.items.map((i) => i.key), ["home", "deportes", "vivo", "config"]);
  assert.deepEqual(nav.onChanged, { ui: [{ show: "busy" }], event: "nav" });
});

test("configView: Disconnect press, version, no data ages", () => {
  const v = configView({ version: "1.0.44", now: T0 + 5 * 60000 });
  assert.equal(v.bottomNavigationBar.value, "config");
  const disc = byKey(v, "disconnect");
  assert.ok(disc.onPressed.event === "disconnect" && disc.onPressed.timeoutMs >= 20_000);
  const re = byKey(v, "reauth");
  assert.ok(re.onPressed.event === "reauth" && re.onPressed.timeoutMs >= 20_000, "reauth button emits reauth with a consent-length window");
  assert.ok(byKey(v, "cfgVer").text.includes("1.0.44"));
  assert.equal(byKey(v, "cfgData"), undefined, "the catalog data ages left with the Oleada catalog");
  assert.ok(/Reautentícate|Reautenticar/.test(JSON.stringify(v)));
});

test("vivoView: category dropdown (busy on change) + channel grid; loading → skeleton; failed → Retry; offline note", () => {
  const cats = [{ id: "1", title: "Deportes" }, { id: "2", title: "Noticias" }];
  const v = vivoView({ cats, cat: "1", channels: [{ id: "ch1", ref: "c:ch1", title: "ESPN", logo: "https://x/l.png" }] });
  assert.equal(v.bottomNavigationBar.value, "vivo");
  assert.deepEqual(byKey(v, "liveCat").onChanged, { ui: [{ show: "busy" }], event: "liveCat" });
  const [espn] = channelsOf(v, "vivo");
  assert.ok(espn.ref === "c:ch1" && espn.poster === "https://x/l.png");
  assert.ok(!v.every, "nothing to load: no timer");
  const loading = vivoView({ cats, cat: "1", loading: true });
  assert.ok(byKey(loading, "vivoLoading") && byType(loading, "Skeleton").length > 0);
  const failed = vivoView({ cats, cat: "1", failed: true });
  assert.deepEqual(byKey(failed, "vivoFail").action.onTap, { ui: [{ show: "busy" }], event: "reloadVivo" });
  const off = vivoView({ cats, cat: "1", channels: [{ id: "a", ref: "L:a:b", title: "A" }], offline: true });
  assert.equal(byKey(off, "vivoOffline").text, "Sin conexión con la fuente: se muestra la última lista.");
  assert.equal(byKey(off, "vivoOffline").textEn, "No connection to the source: showing the last list.");
});

test("channelItems: maps channels, drops those without a ref, keeps 18+", () => {
  const items = channelItems([{ id: "a", ref: "c:a", title: "A", logo: "https://x/a.png" }, { id: "b", title: "no ref" },
    { id: "x", ref: "c:x", title: "X", adult: true }]);
  assert.equal(items.length, 2);
  assert.equal(items[0].poster, "https://x/a.png");
  assert.equal(items[0].adult, undefined);
  assert.equal(items[1].adult, true);
});

test("deportesView: Fútbol is the channel list only (no Partidos tab): category picker + channel grid", () => {
  const cats = [{ id: "supertv.31", title: "ESPN" }, { id: "futbollibre.6d61696e", title: "Canales deportivos" }];
  const channels = [{ id: "a", title: "ESPN", ref: "L:supertv:a" }, { id: "b", title: "Fox Sports", ref: "L:supertv:b" }];
  const v = deportesView({ cats, cat: "supertv.31", channels });
  assert.equal(v.bottomNavigationBar.value, "deportes");
  assert.equal(byKey(v, "depTopTabs"), undefined, "no Partidos | Canales tabs");
  assert.equal(byKey(v, "sportsCat").options.length, 2);
  assert.equal(tilesOf(v, "sp").length, 2);
  assert.ok(!byKey(deportesView({}), "sportsCat"));
  assert.ok(!/Partidos|Matches/.test(JSON.stringify(v)));
});

// ── screen() and screenEvent() with a fake Kino ──

/** A device with a Bearer. */
const storedDevice = (extra = {}) => ({ "o2:bearer": "bearer-token", "o2:mig": "1", ...extra });
function cold(opts) { return installKino(opts); }

test("screen(): a cold runtime paints every tab in the first frame with 0 requests", async () => {
  const { requests } = cold({ storage: storedDevice(), noFetch: true });
  await clearBearer(); globalThis.kino.storage.set("o2:bearer", "bearer-token");
  beginCall();
  const v = await screen({ state: {}, device: "phone" });
  assert.ok(byKey(v, "empty"), "Home: the stub message");
  beginCall();
  const dep = await screen({ state: { nav: "deportes" } });
  assert.equal(dep.bottomNavigationBar.value, "deportes");
  beginCall();
  await screen({ state: { nav: "config" } });
  assert.equal(requests.length, 0, "screen() never fetches");
});

test("screen(): no Bearer, first time → the one-time intro; intro seen → loading; intro seen + error → retry", async () => {
  cold({ storage: storedDevice({ "o2:bearer": undefined }), noFetch: true });
  globalThis.kino.storage.remove("o2:bearer");
  globalThis.kino.storage.remove("o2:intro");
  await clearBearer();
  beginCall();
  // First open ever (no intro seen): the one-time welcome with "Ingresar" + "Apoyar", no auto sign-in.
  const first = await screen({ state: {} });
  assert.ok(byKey(first, "iEnter"), "first time: the intro's Ingresar button");
  assert.equal(byKey(first, "activate"), undefined);
  // Intro seen (an existing session that is just missing its Bearer): the loading screen while it signs in by itself.
  globalThis.kino.storage.set("o2:intro", "1");
  const loading = await screen({ state: {} });
  assert.ok(byType(loading, "CircularProgressIndicator").length === 1, "intro seen: the loading spinner");
  assert.equal(byKey(loading, "iEnter"), undefined);
  // Intro seen and a sign-in failed (actError): the retry surface.
  const retry = await screen({ state: { actError: "server" } });
  assert.ok(byKey(retry, "retry"), "a failed sign-in: the Retry button");
});

test("open with a Bearer stored: {} and 0 requests (there is no catalog to revalidate)", async () => {
  const fresh = cold({ storage: storedDevice(), noFetch: true });
  beginCall();
  assert.deepEqual(await screenEvent({ name: "open", state: {} }), {});
  assert.equal(fresh.requests.length, 0);
});

test("the removed catalog events (tab, fTag, reload, clock, depTab, depView, depDate) do nothing", async () => {
  cold({ storage: storedDevice(), noFetch: true });
  for (const name of ["tab", "fTag", "reload", "reloadDep", "clock", "depTab", "depView", "depDate"]) {
    beginCall();
    assert.deepEqual(await screenEvent({ name, value: "x", state: {} }), {}, name);
  }
});

test("screenEvent: pure state events", async () => {
  cold({ storage: storedDevice(), noFetch: true });
  beginCall();
  const dep = await screenEvent({ name: "nav", value: "deportes", state: {} });
  assert.deepEqual(dep.state, { nav: "deportes" });
  assert.deepEqual(dep.ui, [{ hide: "busy" }]);
  assert.deepEqual((await screenEvent({ name: "nav", value: "config", state: {} })).state, { nav: "config" });
  assert.deepEqual((await screenEvent({ name: "nav", value: "raro", state: {} })).state, { nav: "home" });
  assert.deepEqual(await screenEvent({ name: "tick", state: {} }), {}, "the old tick event is gone");
  assert.deepEqual(await screenEvent({ name: "other", state: {} }), {});
  assert.deepEqual(await screenEvent({ name: "disconnect", state: {} }), { state: {} });
});
