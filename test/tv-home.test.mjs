// The catalog home on a TV with Kino's focusDetails (src/tvView.js): the focused title's backdrop, name and line as focus slots,
// rows of titleCards each with its focusData, and «Ver más» as each row's last card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.kino = { lang: "es", config: {} };
const { catalogView } = await import("../src/screenView.js");
const { fromLegacyHome, sectionView } = await import("../src/v2.js");

const legacy = JSON.parse(readFileSync(new URL("./fixtures/home.reduced.json", import.meta.url), "utf8"));
const view = sectionView(fromLegacyHome({ sections: { pelicula: legacy.sections.populares } }, { poster: "recommended" }), "pelicula");
const all = (n, pred, out = []) => { if (Array.isArray(n)) { n.forEach((x) => all(x, pred, out)); return out; } if (!n || typeof n !== "object") return out;
  if (pred(n)) out.push(n); Object.values(n).forEach((v) => v && typeof v === "object" && all(v, pred, out)); return out; };
const count = (n) => (Array.isArray(n) ? n.reduce((a, x) => a + count(x), 0)
  : n && typeof n === "object" ? (n.type ? 1 : 0) + Object.values(n).reduce((a, x) => a + count(x), 0) : 0);
const FD = ["focusDetails"];

test("TV + focusDetails: backdrop, name and line are focus slots; every row is titleCards with focusData; no titleRail", () => {
  const t = catalogView({ tab: "pelicula", view, device: "tv", caps: FD });
  assert.deepEqual(all(t, (n) => n.focusSlot).map((n) => n.focusSlot).sort(), ["backdrop", "subtitle", "title"]);
  assert.equal(all(t, (n) => n.type === "titleRail").length, 0, "a titleRail's items carry no focusData");
  const cards = all(t, (n) => n.type === "titleCard" && !n.key.endsWith("-more"));
  assert.ok(cards.length > 0);
  for (const c of cards) {
    assert.ok(c.focusData && c.focusData.ref && c.focusData.title && c.focusData.subtitle, "focusData on " + c.key);
    assert.equal(c.focusData.ref, c.item.ref);
  }
  assert.ok(count(t) <= 600, "within Kino's 600 nodes: " + count(t));
  const keys = all(t, (n) => n.key).map((n) => n.key);
  assert.equal(new Set(keys).size, keys.length, "unique keys");
});

test("TV: «Ver más» is the last card of a row with a ref (a titleCard with its own art, opening the row's browse), never a heading button", () => {
  const t = catalogView({ tab: "pelicula", view, device: "tv", caps: FD });
  const rows = all(t, (n) => n.type === "SingleChildScrollView" && n.key && n.key.endsWith("-row"));
  const withRef = (view.rails || []).filter((r) => r.ref);
  const lasts = rows.map((r) => r.children[r.children.length - 1]).filter((c) => c.key.endsWith("-more"));
  assert.equal(lasts.length, withRef.length, "one per row with a ref");
  for (const m of lasts) {
    assert.equal(m.type, "titleCard");
    assert.ok(m.onTap.go.browse.ref);
    assert.match(m.item.poster, /^https:\/\/raw\.githubusercontent\.com\/xuper-plugin\/kino-plugin-xuper\/main\/assets\/more-poster\.png$/);
  }
  assert.ok(!all(t, (n) => n.type === "TextButton" && /más|more/i.test(n.labelText || "")).length);
});

test("cards keep their backdrop (a landscape card never crops a poster)", () => {
  const t = catalogView({ tab: "pelicula", view, device: "tv", caps: FD });
  const withBd = all(t, (n) => n.type === "titleCard" && n.item && n.item.backdrop);
  assert.ok(withBd.length > 0);
});

test("without focusDetails, on the phone, with a genre filter or on the adult tab: the list view as before", () => {
  for (const args of [{ device: "tv", caps: [] }, { device: "phone", caps: FD }, { device: "tv", caps: FD, fTag: "Action" }]) {
    const t = catalogView({ tab: "pelicula", view, ...args });
    assert.equal(all(t, (n) => n.focusSlot).length, 0, JSON.stringify(args));
  }
  const adult = catalogView({ tab: "adultos", view, device: "tv", caps: FD });
  assert.equal(all(adult, (n) => n.focusSlot).length, 0);
});

test("with focusLogo: the head gets a logo slot and each card's focusData its logo; without it, neither", async () => {
  const { tvHomeBody } = await import("../src/tvView.js");
  const v = { slides: [{ id: "s1", ref: "r1", kind: "movie", title: "Uno", image: "https://x.test/b.jpg", logo: "https://image.tmdb.org/t/p/w500/l1.png" }],
    rails: [{ title: "Fila", ref: "row:1", items: [{ id: "c1", ref: "c:1", kind: "series", title: "Dos", poster: "https://x.test/p.jpg", logo: "https://image.tmdb.org/t/p/w500/l2.png" }, { id: "c2", ref: "c:2", kind: "movie", title: "Tres", poster: "https://x.test/q.jpg" }] }] };
  const on = tvHomeBody(v, { focusLogo: true });
  const slot = all(on, (n) => n.focusSlot === "logo");
  assert.equal(slot.length, 1); assert.equal(slot[0].url, "https://image.tmdb.org/t/p/w500/l1.png");
  const fd = all(on, (n) => n.focusData).map((n) => n.focusData);
  assert.equal(fd.find((f) => f.id === "c1").logo, "https://image.tmdb.org/t/p/w500/l2.png");
  assert.ok(!("logo" in fd.find((f) => f.id === "c2")), "a title with no logo: the name shows");
  const off = tvHomeBody(v, { focusLogo: false });
  assert.equal(all(off, (n) => n.focusSlot === "logo").length, 0);
  assert.ok(all(off, (n) => n.focusData).every((n) => !("logo" in n.focusData)));
});
