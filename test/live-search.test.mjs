// liveSearch (src/live.js): Kino's search over every channel of the plugin, not only the listed ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { installKino, res } from "./helpers/fake-kino.mjs";

globalThis.kino = { lang: "es", config: {} };
const live = await import("../src/live.js");
const ls = await import("../src/liveStore.js");
const { beginCall } = await import("../src/flight.js");
const { clearBearer } = await import("../src/api.js");

const M = 60_000, H = 60 * M, D = 24 * H;
const sha16 = (t) => createHash("sha1").update(t, "utf8").digest("hex").slice(0, 16);

// ── helpers ──

/** A device: a fresh fake Kino (with a Bearer unless `bearer: false`), a cold live memory, and a new call. */
async function device(opts = {}) {
  const storage = { ...(opts.storage || {}) };
  if (opts.bearer !== false) storage["o2:bearer"] = "bearer-token";
  const k = installKino({ ...opts, storage });
  await clearBearer();
  if (opts.bearer !== false) k.kino.storage.set("o2:bearer", "bearer-token");
  k.writes.length = 0;
  ls._resetMemory();
  beginCall();
  return k;
}

/** A fake connector. `cats` raw categories; `lists[cat]` = channels or a function (n) → channels; host `<id>.test`. */
function fakeSource(id, o = {}) {
  const calls = { categories: 0, channels: [], resolve: [] };
  const host = `https://${id}.test`;
  return {
    id, name: id, genre: "otros",
    codeCategories: !!o.code,
    ...(o.codeList ? { codeList: o.codeList } : {}),
    ...(o.listTtl ? { listTtl: o.listTtl } : {}),
    calls,
    async categories(ctx) {
      calls.categories++;
      if (o.code) return o.cats || [];
      const r = await ctx.fetch(host + "/cats", { timeoutMs: o.catTimeout || 8000 });
      if (!r.ok) throw new Error("cats " + r.status);
      return o.cats || [];
    },
    async channels(cat, ctx) {
      calls.channels.push(cat);
      if (o.channels) return o.channels(cat, ctx, calls);
      if (o.codeList && o.codeList(cat)) return (o.lists && o.lists[cat]) || [];
      const r = await ctx.fetch(host + "/list/" + encodeURIComponent(cat), { timeoutMs: 8000 });
      if (!r.ok) throw new Error("list " + r.status);
      const l = o.lists && o.lists[cat];
      return typeof l === "function" ? l(calls.channels.length) : (l || []);
    },
    async resolve(ch, ctx) {
      calls.resolve.push(ch);
      if (o.resolve) return o.resolve(ch, ctx);
      return { url: `${host}/play/${ch}.m3u8` };
    },
  };
}

const chans = (n, prefix = "c") => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, title: `Canal ${i}`, logo: `https://l/${i}.png` }));
const hostOf = (u) => { try { return new URL(u).host; } catch (_) { return ""; } };
const okRoute = (url) => (/\.test\//.test(url) ? res(200, "{}") : undefined);

/** Storage for a stored registry + lists, written exactly as liveStore writes them. */
function storedLive({ registry = {}, catAt = {}, lists = {} } = {}) {   // lists: { key: { items, at, w? } }
  const now = Date.now();
  const st = {};
  const lc = { v: 1, src: {} };
  const lm = { v: 1, c: {}, l: {} };
  for (const [src, cats] of Object.entries(registry)) {
    lc.src[src] = { at: catAt[src] != null ? catAt[src] : now, cats };
    lm.c[src] = { at: catAt[src] != null ? catAt[src] : now, failAt: 0, failN: 0 };
  }
  for (const [key, { items, at, w }] of Object.entries(lists)) {
    const text = JSON.stringify(items);
    st["o2:ll:" + key] = text;
    const t = at != null ? at : now;
    lm.l[key] = { at: t, h: sha16(text), n: items.length, w: w != null ? w : t, failAt: 0, failN: 0 };
  }
  st["o2:lc"] = JSON.stringify(lc);
  st["o2:lm"] = JSON.stringify(lm);
  return st;
}
const stored = (srcId, raw) => live.normalizeChannels(srcId, raw);

/**
 * Runs `fn(after)` on a virtual clock: `Date.now` stands still while promises settle and moves only to the next
 * `after(ms, value)` (a promise that resolves `ms` later), earliest first, ties in the order they were asked. So a
 * test that measures the gate's deadline orders its events by the clock, never by the machine's load.
 */
async function onVirtualClock(fn) {
  const realNow = Date.now;
  let now = realNow();
  let seq = 0;
  const pending = [];
  Date.now = () => now;
  const after = (ms, value) => new Promise((resolve) => pending.push({ at: now + ms, seq: seq++, fire: () => resolve(value) }));
  try {
    let done = false, out, err;
    const p = Promise.resolve().then(() => fn(after)).then((v) => { done = true; out = v; }, (e) => { done = true; err = e; });
    while (!done) {
      await new Promise((r) => setImmediate(r));   // every promise that can settle now settles first
      if (done) break;
      if (!pending.length) throw new Error("virtual clock: stuck (nothing pending)");
      pending.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const e = pending.shift();
      now = Math.max(now, e.at);
      e.fire();
    }
    await p;
    if (err) throw err;
    return out;
  } finally { Date.now = realNow; }
}

test.afterEach(() => live._setSources(null));

const search = async (query) => { beginCall(); return live.liveSearch({ query }); };
const lists = (n) => Object.fromEntries(n.map(([k, v]) => [k, v.map(([id, title]) => ({ id, title }))]));
const failing = (host) => (url) => (url.includes(host) ? res(500, "") : okRoute(url));

test("stored lists: found with 0 requests, ignoring case and accents, ranked exact > starts > word > contains", async () => {
  const src = fakeSource("s1");
  live._setSources([src]);
  const k = await device({ routes: [okRoute], storage: storedLive({ registry: { s1: [{ id: "a", title: "Alpha" }] }, lists: { [live.listKey("s1", "a")]: { items: stored("s1", [{ id: "1", title: "Mi Canal Ñandú" }, { id: "2", title: "ñandú" }, { id: "3", title: "Ñandú Kids" }, { id: "4", title: "Superñandú" }, { id: "5", title: "Otro" }]) } } }) });
  const r = await live.liveSearch({ query: "NANDU" });
  assert.deepEqual(r.items.map((c) => c.title), ["ñandú", "Ñandú Kids", "Mi Canal Ñandú", "Superñandú"]);
  assert.equal(k.requests.length, 0);
  assert.equal(src.calls.channels.length, 0);
  for (const c of r.items) { assert.equal(c.adult, false); assert.ok(c.categoryId); }
});

test("a merged channel has the id, ref and logo liveChannels lists", async () => {
  const items = [{ id: "a", title: "Caracol HD", logo: "https://l/a.png" }, { id: "b", title: "Caracol SD" }, { id: "c", title: "Otro" }];
  const src = fakeSource("xuper", { cats: [{ id: "31", title: "Colombia" }] });
  live._setSources([src]);
  await device({ routes: [okRoute], storage: storedLive({ registry: { xuper: [{ id: "31", title: "Colombia" }] }, lists: { [live.listKey("xuper", "31")]: { items: stored("xuper", items) } } }) });
  const listed = (await live.liveChannels({ categoryId: "v.co" })).items.find((c) => c.title.startsWith("Caracol"));
  const hits = (await search("caracol")).items;
  assert.equal(hits.length, 1);
  assert.ok(listed.ref.startsWith("M:"));
  assert.deepEqual({ id: hits[0].id, ref: hits[0].ref, logo: hits[0].logo }, { id: listed.id, ref: listed.ref, logo: listed.logo });
  assert.equal(hits[0].categoryId, "v.co");
});

test("a missing list loads and is searched; the next search does not ask again; an old list is not refreshed", async () => {
  const src = fakeSource("s1", { lists: lists([["a", [["1", "Foo Uno"]]], ["b", [["2", "Foo Dos"]]]]) });
  live._setSources([src]);
  const old = { items: stored("s1", [{ id: "1", title: "Foo Uno" }]), at: Date.now() - 3 * D };
  const k = await device({ routes: [okRoute], storage: storedLive({ registry: { s1: [{ id: "a", title: "Alpha" }, { id: "b", title: "Beta" }] }, lists: { [live.listKey("s1", "a")]: old } }) });
  assert.deepEqual((await live.liveSearch({ query: "foo" })).items.map((c) => c.title).sort(), ["Foo Dos", "Foo Uno"]);
  assert.deepEqual(src.calls.channels, ["b"], "only the missing list was asked");
  const n = k.requests.length;
  assert.deepEqual((await search("foo")).items.length, 2);
  assert.equal(k.requests.length, n, "the second search is served from storage");
  assert.deepEqual(src.calls.channels, ["b"]);
});

test("a source that fails does not drop another's hits; all failing with nothing stored throws", async () => {
  const s1 = fakeSource("s1", { lists: lists([["a", [["1", "Foo Uno"]]]]) });
  const s2 = fakeSource("s2", { lists: lists([["a", [["2", "Foo Dos"]]]]) });
  live._setSources([s1, s2]);
  await device({ routes: [failing("s1.test")], storage: storedLive({ registry: { s1: [{ id: "a", title: "Alpha" }], s2: [{ id: "a", title: "Beta" }] } }) });
  assert.deepEqual((await live.liveSearch({ query: "foo" })).items.map((c) => c.title), ["Foo Dos"]);
  live._setSources([s1]);
  await device({ routes: [failing("s1.test")], storage: storedLive({ registry: { s1: [{ id: "a", title: "Alpha" }] } }) });
  await assert.rejects(live.liveSearch({ query: "foo" }), /live search failed/);
});

test("secondary sources are never loaded by a search", async () => {
  const p = fakeSource("supertv", { lists: lists([["a", [["1", "Foo Uno"]]]]) });
  const s = fakeSource("supertv2", { lists: lists([["a", [["2", "Foo Dos"]]]]) });
  s.secondaryOf = "supertv";
  live._setSources([p, s]);
  const k = await device({ routes: [okRoute], storage: storedLive({ registry: { supertv: [{ id: "a", title: "Alpha" }], supertv2: [{ id: "a", title: "Alpha" }] } }) });
  const r = await live.liveSearch({ query: "foo" });
  assert.deepEqual(r.items.map((c) => c.title), ["Foo Uno"]);
  assert.equal(s.calls.channels.length, 0);
  assert.equal(s.calls.categories, 0);
  assert.ok(!k.requests.some((q) => q.url.includes("supertv2")));
});

test("18+: a channel in a stored adult column is adult everywhere, the rest adult:false", async () => {
  const src = fakeSource("s1", { lists: lists([["a", [["1", "Foo Uno"], ["2", "Foo Dos"]]], ["x", [["2", "Foo Dos"]]]]) });
  live._setSources([src]);
  const reg = [{ id: "a", title: "Alpha" }, { id: "x", title: "Fun", adult: true }];
  await device({ routes: [okRoute], storage: storedLive({ registry: { s1: reg }, lists: { [live.listKey("s1", "a")]: { items: stored("s1", [{ id: "1", title: "Foo Uno" }, { id: "2", title: "Foo Dos" }]) }, [live.listKey("s1", "x")]: { items: stored("s1", [{ id: "2", title: "Foo Dos" }]) } } }) });
  const r = (await live.liveSearch({ query: "foo" })).items;
  assert.deepEqual(r.map((c) => [c.title, c.adult]).sort(), [["Foo Dos", true], ["Foo Uno", false]]);
});

test("18+ columns not stored: xuper's all-channels hits carry no adult mark; stored, they do", async () => {
  const cats = [{ id: "t", title: { es: "Todos", en: "All channels" } }, { id: "x", title: "Fun", adult: true }];
  const todos = [{ id: "1", title: "Foo Uno" }, { id: "2", title: "Foo Dos" }];
  const src = fakeSource("xuper", { lists: lists([["t", todos.map((c) => [c.id, c.title])], ["x", [["2", "Foo Dos"]]]]) });
  live._setSources([src]);
  const mk = (extra) => storedLive({ registry: { xuper: cats }, lists: { [live.listKey("xuper", "t")]: { items: stored("xuper", todos) }, ...extra } });
  await device({ routes: [failing("xuper.test/list/x")], storage: mk({}) });
  const open = (await live.liveSearch({ query: "foo" })).items;
  assert.equal(open.length, 2);
  for (const c of open) assert.ok(!("adult" in c), c.title + " must not say adult:false");
  await device({ routes: [okRoute], storage: mk({ [live.listKey("xuper", "x")]: { items: stored("xuper", [{ id: "2", title: "Foo Dos" }]) } }) });
  assert.deepEqual((await live.liveSearch({ query: "foo" })).items.map((c) => [c.title, c.adult]).sort(), [["Foo Dos", true], ["Foo Uno", false]]);
});

test("at most 100 hits; no Bearer: nothing, no request", async () => {
  const src = fakeSource("s1", { lists: { a: chans(150) } });
  live._setSources([src]);
  const st = storedLive({ registry: { s1: [{ id: "a", title: "Alpha" }] }, lists: { [live.listKey("s1", "a")]: { items: stored("s1", chans(150)) } } });
  await device({ routes: [okRoute], storage: st });
  assert.equal((await live.liveSearch({ query: "canal" })).items.length, 100);
  const k = await device({ bearer: false, noFetch: true, storage: st });
  assert.deepEqual(await search("canal"), { items: [] });
  assert.equal(k.requests.length, 0);
});

test("the deadline: lists missing past 10 s are left for the next search", async () => {
  const srcs = [1, 2, 3, 4, 5, 6].map((i) => fakeSource("s" + i, { lists: lists([["a", [[String(i), "Foo " + i]]]]) }));
  live._setSources(srcs);
  const registry = Object.fromEntries(srcs.map((s, i) => [s.id, [{ id: "a", title: "Cat " + i }]]));
  const { k, r, took } = await onVirtualClock(async (after) => {
    const k = await device({ routes: [(url) => (url.includes("/list/") ? after(4000, res(200, "{}")) : undefined)], storage: storedLive({ registry }) });
    const t0 = Date.now();
    const r = await live.liveSearch({ query: "foo" });
    return { k, r, took: Date.now() - t0 };
  });
  assert.equal(k.requests.filter((q) => q.url.includes("/list/")).length, 3, "the 4th category starts past the deadline");
  assert.equal(r.items.length, 3);
  assert.ok(took < 13000, "took " + took);
});

test("a search does not make the next first page a «Recargar»", async () => {
  const src = fakeSource("s1", { lists: lists([["a", [["1", "Foo Uno"]]]]) });
  live._setSources([src]);
  await device({ routes: [okRoute], storage: storedLive({ registry: { s1: [{ id: "a", title: "Alpha" }] } }) });
  const hit = (await live.liveSearch({ query: "foo" })).items[0];
  assert.ok(!ls.firstPageAt(hit.categoryId), "the search left no first-page stamp");
  beginCall();
  await live.liveChannels({ categoryId: hit.categoryId });
  assert.ok(ls.firstPageAt(hit.categoryId));
  assert.deepEqual(src.calls.channels, ["a"], "the list the search stored served the first page");
});

test("a stored secondary list composes into the merged ref liveChannels gives; a missing one is never asked", async () => {
  const mk = () => { const p = fakeSource("supertv", { lists: lists([["a", [["1", "Foo Uno"]]]]) }); const s = fakeSource("supertv2", { lists: lists([["a", [["2", "Foo Uno"]]]]) }); s.secondaryOf = "supertv"; return [p, s]; };
  const reg = { supertv: [{ id: "a", title: "Alpha" }], supertv2: [{ id: "a", title: "Alpha" }] };
  const [p, s] = mk();
  live._setSources([p, s]);
  const L = (src, id) => ({ [live.listKey(src, "a")]: { items: stored(src, [{ id, title: "Foo Uno" }]) } });
  await device({ routes: [okRoute], storage: storedLive({ registry: reg, lists: { ...L("supertv", "1"), ...L("supertv2", "2") } }) });
  const hit = (await live.liveSearch({ query: "foo" })).items[0];
  beginCall();
  const listed = (await live.liveChannels({ categoryId: hit.categoryId })).items[0];
  assert.equal(hit.ref, listed.ref);
  const [p2, s2] = mk();
  live._setSources([p2, s2]);
  const k = await device({ routes: [okRoute], storage: storedLive({ registry: reg, lists: L("supertv", "1") }) });
  assert.equal((await live.liveSearch({ query: "foo" })).items.length, 1);
  assert.equal(s2.calls.channels.length, 0);
  assert.ok(!k.requests.some((q) => q.url.includes("supertv2")));
});
