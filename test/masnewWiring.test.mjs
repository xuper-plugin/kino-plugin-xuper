// The masnew VOD catalog wired into catalog.js, refs.js and the Home screen, against a fake portal (no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installKino } from "./helpers/fake-kino.mjs";
import { home, browse, search, details, _setPortal } from "../src/catalog.js";
import { decodeRef } from "../src/refs.js";
import { screen, screenEvent, _resetHomeRows } from "../src/screen.js";
import { clearBearer } from "../src/api.js";
import { encodeMagis } from "../src/legacy.js";

const FX = JSON.parse(readFileSync(new URL("./fixtures/masnew-vod.json", import.meta.url), "utf8"));
const portal = async (path, bean) => {
  if (path === "getNextColumns") { if (bean.columnCode === "masnew_movies") return FX.movies; if (bean.columnCode === "masnew_seriestv") return FX.series; throw new Error("no column"); }
  if (path === "v3/searchByName") return FX.search;
  if (path === "v4/getItemData") return FX.itemMovie;
  throw new Error("no handler " + path);
};
const setup = (bearer = true) => {
  const k = installKino({ noFetch: true, storage: bearer ? { "o2:bearer": "bearer-token" } : {} });
  globalThis.kino = k.kino; _setPortal(portal); _resetHomeRows();
  return k;
};
const done = () => { _setPortal(undefined); };

test("refs: mnvcol:<code> decodes; a bad code does not", () => {
  assert.deepEqual(decodeRef("mnvcol:masnew_movies"), { kind: "mnvcol", code: "masnew_movies" });
  assert.equal(decodeRef("mnvcol:bad code!").kind, "unknown");
});

test("home / browse / search / details answer from masnew with a Bearer", async () => {
  setup();
  try {
    const rows = await home();
    assert.deepEqual(rows.map((r) => r.ref), ["mnvcol:masnew_movies", "mnvcol:masnew_seriestv"]);
    const page = await browse("mnvcol:masnew_movies", "1");
    assert.ok(page.items.length > 0);
    assert.ok((await search("a")).length > 0);
    const d = await details(encodeMagis({ contentId: "m100", programType: "movie", episode: 0 }));
    assert.ok(d && typeof d.overview !== "number");
    assert.equal(await details("L:supertv:x"), null);
  } finally { done(); }
});

test("without a Bearer: home [] and no portal call; browse needs activation", async () => {
  setup(false);
  let calls = 0; _setPortal(async () => { calls++; return {}; });
  try {
    await clearBearer();
    assert.deepEqual(await home(), []);
    assert.deepEqual(await search("a"), []);
    await assert.rejects(() => browse("mnvcol:masnew_movies"), (e) => e.code === "auth_required");
    assert.equal(calls, 0);
  } finally { done(); }
});

test("Home screen: loading tick, then rails with «Ver más» refs; clean tree", async () => {
  setup();
  try {
    const first = JSON.stringify(await screen({ state: {}, device: "phone" }));
    assert.match(first, /mnvLoad/);
    const out = await screenEvent({ name: "mnvLoad", state: {} });
    assert.equal(out.state.mnvTried, true);
    const view = JSON.stringify(await screen({ state: out.state, device: "phone" }));
    assert.match(view, /"titleRail"/);
    assert.match(view, /mnvcol:masnew_movies/);
    assert.doesNotMatch(view, /mnvLoad/);
  } finally { done(); }
});

const KIT = process.env.KINO_SCREEN_KIT || "C:/dev/kino-app/plugins/sdk/screen.mjs";
test("Kino's screen rules drop no node of the Home view (rows, loading, empty; ES/EN × phone/TV)", async (t) => {
  const { existsSync } = await import("node:fs");
  if (!existsSync(KIT)) return t.skip("Kino's kit is not on this machine");
  const { checkScreenTree } = await import(new URL("file:///" + KIT).href);
  const { catalogView } = await import("../src/screenView.js");
  const { homeRows } = await import("../src/masnewVod.js");
  const rows = await homeRows({}, portal);
  setup();
  try {
    for (const lang of ["es", "en"]) for (const device of ["phone", "tv"]) {
      globalThis.kino.lang = lang;
      for (const [name, args] of [["rows", { rows }], ["loading", { loading: true }], ["empty", {}], ["failed", { failed: true }]]) {
        const r = checkScreenTree(catalogView({ device, ...args }), lang, undefined, { apiVersion: 30 });
        assert.deepEqual(r.dropped, [], `${name} ${lang} ${device}`);
        assert.deepEqual(r.warnings || [], [], `${name} ${lang} ${device} warnings`);
      }
    }
  } finally { done(); }
});
