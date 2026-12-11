import { test } from "node:test";
import assert from "node:assert/strict";

import { resolve, episodes, home, search, browse, categories, details, prepare } from "../src/catalog.js";
import { liveCategories, liveChannels } from "../src/live.js";
import { decodeRef, liveRef } from "../src/refs.js";
import { encodeMagis } from "../src/legacy.js";
import { clearBearer } from "../src/api.js";
import { installKino } from "./helpers/fake-kino.mjs";

// GATEO: sin activar (sin Bearer) NO se carga NI reproduce NADA — ni canales, ni VOD.
test("gateo: sin Bearer no hay live ni reproducción (activar es obligatorio)", async () => {
  const prev = globalThis.kino;
  globalThis.kino = { storage: { get: () => null }, error: (c, m) => Object.assign(new Error(m), { code: c }) };
  await clearBearer();
  try {
    assert.deepEqual(await liveCategories(), [], "liveCategories vacío sin activar (as 1.0.43: [], never a throw)");
    assert.deepEqual(await liveChannels({ categoryId: "supertv.31" }), [], "liveChannels vacío sin activar");
    const notActivated = (e) => e.code === "auth_required" && /not activated/.test(e.message);
    await assert.rejects(() => resolve(encodeMagis({ contentId: "123" })), notActivated, "VOD de 2.x bloqueado sin activar");
    await assert.rejects(() => resolve("L:supertv:abc"), notActivated, "canal en vivo bloqueado sin activar");
  } finally { globalThis.kino = prev; }
});

test("decodeRef: live refs round-trip; the removed Oleada refs (v:, e:, cat:, col:) are unknown", () => {
  assert.deepEqual(decodeRef(liveRef("premiumtv", "http://x/a:b.m3u8")), { kind: "live", source: "premiumtv", channel: "http://x/a:b.m3u8" });
  assert.deepEqual(decodeRef(liveRef("supertv", "12345")), { kind: "live", source: "supertv", channel: "12345" });
  for (const r of ["v:CID:1", "v:CID:1|720p", "e:E:S", "cat:pelicula", "col:85231", "col:85231:a"]) {
    assert.equal(decodeRef(r).kind, "unknown", r);
  }
});

test("a saved Oleada ref (v:/e:/cat:/col:) is not_found with no request, never a crash", async () => {
  const prev = globalThis.kino;
  const k = installKino({ noFetch: true });
  try {
    for (const r of ["v:CID:1", "v:CID:0", "e:E:S", "cat:pelicula", "col:85231"]) {
      await assert.rejects(() => resolve(r), (e) => e.code === "not_found", "resolve " + r);
      await assert.rejects(() => episodes(r), (e) => e.code === "not_found", "episodes " + r);
    }
    assert.equal(k.requests.length, 0);
  } finally { globalThis.kino = prev; }
});

test("the VOD exports with no Bearer: home and search empty, details null, browse of a foreign ref empty", async () => {
  await clearBearer();
  assert.deepEqual(await home(), []);
  assert.deepEqual(await search("x"), []);
  assert.deepEqual(await browse("cat:pelicula"), { items: [], next: null });
  assert.deepEqual(await categories(), []);
  assert.equal(await details("v:CID:1"), null);
  assert.equal(await prepare("v:CID:1"), "skip");
});
