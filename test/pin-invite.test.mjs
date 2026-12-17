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

test("pin card: phone shows it once, first in the list; TV never", async () => {
  const st = await loggedIn();
  const phone = await P.screen({ state: st, device: "phone" });
  assert.equal(count(phone), 1);
  assert.match(text(phone), /Agrega Xuper a tu pantalla de inicio/);
  const list = JSON.stringify(phone).match(/"type":"ListView".*/)[0];
  assert.ok(list.indexOf("home-pin") < list.indexOf("rail-0") || !list.includes("rail-0"), "at the top");
  assert.equal(count(await P.screen({ state: st, device: "tv" })), 0);
});

test("pinYes: go.addShortcut + state patch, the card is gone next draw", async () => {
  const st = await loggedIn();
  const out = await P.screenEvent({ name: "pinYes", state: st });
  assert.deepEqual(out, { state: {}, go: { addShortcut: true } });
  assert.equal(count(await P.screen({ state: st, device: "phone" })), 0);
});

test("pinNo: state patch only, the card is gone next draw", async () => {
  const st = await loggedIn();
  const out = await P.screenEvent({ name: "pinNo", state: st });
  assert.deepEqual(out, { state: {} });
  assert.equal(count(await P.screen({ state: st, device: "phone" })), 0);
});
