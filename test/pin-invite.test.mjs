// The "add Xuper to your home screen" card: phone only, once, on the logged-in home (never on the welcome).
import { test } from "node:test";
import assert from "node:assert/strict";
import { installKino, res } from "./helpers/fake-kino.mjs";

globalThis.kino = { lang: "es", config: {} };
const P = await import("../src/plugin.js");
const BACKEND = "https://x.xkplugins.site";
const OK = async () => ({ id: "p".repeat(32), token: "gate.token", deviceKey: "dk", signature: "sig", author: "07DA-B67F-2ACF-B4D3", codeHash: "c0de" });
const text = (v) => JSON.stringify(v);

async function loggedIn() {
  const route = (url) => {
    if (!url.startsWith(BACKEND)) return undefined;
    const path = url.slice(BACKEND.length);
    if (path === "/session/challenge") return res(200, JSON.stringify({ challenge: "c".repeat(32) }));
    if (path === "/session") return res(200, JSON.stringify({ session: "fresh" }));
    return res(200, "{}");
  };
  const k = installKino({ storage: {}, routes: [route] });
  k.kino.appVersion = "0.9.91";
  await P.screenEvent({ name: "disconnect", state: {} });
  k.kino.identity = { telegram: OK };
  k.kino.log.report = () => {};
  const welcome = text(await P.screen({ state: {}, device: "phone" }));
  assert.doesNotMatch(welcome, /home-pin/, "not on the welcome gate");
  const out = await P.screenEvent({ name: "enter", state: {} });
  return out.state;
}
const count = (v) => (text(v).match(/"key":"home-pin"/g) || []).length;

/** Runs the screen's due ticks (as Kino's timers would) until none is left: the state the card waits for. */
async function settled(st, device = "phone") {
  for (let i = 0; i < 12; i++) {
    const v = await P.screen({ state: st, device });
    if (!v.every || !v.every.length) return st;
    for (const t of v.every) st = { ...st, ...((await P.screenEvent({ name: t.event, state: st })) || {}).state };
  }
  throw new Error("ticks never settled");
}

test("pin card: not while a tick is due (a tap queued behind it would reach Kino past its 5 s), then once it settles", async () => {
  const st = await loggedIn();
  const busy = await P.screen({ state: st, device: "phone" });
  assert.ok(busy.every && busy.every.length, "the first draw after signing in has its ticks due");
  assert.equal(count(busy), 0);
  assert.equal(count(await P.screen({ state: await settled(st), device: "phone" })), 1);
});

test("pin card: phone shows it once, first in the list; TV never", async () => {
  const st = await settled(await loggedIn());
  const phone = await P.screen({ state: st, device: "phone" });
  assert.equal(count(phone), 1);
  assert.match(text(phone), /Agrega Xuper a tu pantalla de inicio/);
  const list = JSON.stringify(phone).match(/"type":"ListView".*/)[0];
  assert.ok(list.indexOf("home-pin") < list.indexOf("rail-0") || !list.includes("rail-0"), "at the top");
  assert.equal(count(await P.screen({ state: st, device: "tv" })), 0);
});

test("pinYes: go.addShortcut + a state patch that redraws, the card is gone next draw", async () => {
  const st = await settled(await loggedIn());
  const out = await P.screenEvent({ name: "pinYes", state: st });
  assert.deepEqual(out, { state: { pinDone: 1 }, go: { addShortcut: true } });
  assert.equal(count(await P.screen({ state: st, device: "phone" })), 0);
});

test("pinNo: state patch only, the card is gone next draw", async () => {
  const st = await settled(await loggedIn());
  const out = await P.screenEvent({ name: "pinNo", state: st });
  assert.deepEqual(out, { state: { pinDone: 1 } });
  assert.equal(count(await P.screen({ state: st, device: "phone" })), 0);
});
