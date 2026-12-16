// tvView.js — the catalog home on a TV, as MegaVideo / Oleada draw theirs: the focused title's backdrop full screen, its
// name and line top left, and the rows below as sideways scrolls of Kino's `titleCard`, each with its `focusData`.
// With Kino's `focusDetails` (screen caps) the backdrop, name and line are SLOTS Kino fills from the focused card's
// focusData, with no call to the plugin. A titleRail's items are no nodes and carry no focusData: hence the titleCards.
// «Ver más» is the LAST card of a row (not a button in its heading): a remote reaches it with the right arrow. It is a
// titleCard too, with its own art, so it takes the same size and shape as its neighbours (poster or landscape, as the
// person chose in Ajustes › Inicio). PURE: no kino calls.
import { SCRIM_DOWN, SCRIM_RIGHT } from "./tvArt.js";
import { genreEs, rowNameEs } from "./names.js";

const ART = "https://raw.githubusercontent.com/xuper-plugin/kino-plugin-xuper/main/assets/";
const MORE_POSTER = ART + "more-poster.png", MORE_BACKDROP = ART + "more-backdrop.png";
export const TV_INFO_H = 240; // dp: the block top left (the title and its line)
const NAV_CLEAR = 24; // dp: under the section tabs (the Scaffold's app bar is above)
const NODE_BUDGET = 560; // Kino drops a tree past 600 nodes: the last rows go first
const FILL = { top: 0, left: 0, right: 0, bottom: 0 };
const KIND = { movie: ["Película", "Movie"], series: ["Serie", "Series"] };

const slug = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "_");
const count = (n) => (Array.isArray(n) ? n.reduce((a, x) => a + count(x), 0)
  : n && typeof n === "object" ? (n.type ? 1 : 0) + Object.values(n).reduce((a, x) => a + count(x), 0) : 0);

/** The line under the focused title: "<kind> · <genre> · ★ <score>", each part only when there is one. */
export function tvLine(c) {
  const [kes, ken] = KIND[c.kind] || KIND.movie;
  const g = c.genre || (Array.isArray(c.genres) ? c.genres[0] : "");
  const score = Number(c.rating) > 0 ? "★ " + Number(c.rating).toFixed(1) : "";
  return [[kes, g ? genreEs(g) : "", score].filter(Boolean).join(" · "), [ken, g, score].filter(Boolean).join(" · ")];
}

/** What Kino shows when [c] has the focus: its landscape art, name, line, logo (with `logos`, caps focusLogo) and what it opens. */
export function tvFocusData(c, logos = false) {
  const [es, en] = tvLine(c);
  const backdrop = c.backdrop || c.image || c.poster;
  return { ...(backdrop ? { backdrop } : {}), title: c.title, titleEn: c.title, subtitle: es, subtitleEn: en, ref: c.ref, kind: c.kind, id: c.id,
    ...(logos && c.logo ? { logo: c.logo } : {}) };
}

/** A hero slide as a card item (its art is landscape: poster and backdrop alike). */
const slideItem = (s) => ({ id: s.id, ref: s.ref, kind: s.kind, title: s.title, ...(s.image ? { poster: s.image, backdrop: s.image } : {}), ...(s.logo ? { logo: s.logo } : {}) });

/** «Ver más» as the row's last card: a Kino titleCard (same size, shape and focus as the others) with its own art. */
const moreCard = (key, r) => ({ type: "titleCard", key: key + "-more", size: "medium", onTap: { go: { browse: { ref: r.ref, title: rowNameEs(r.title || ""), titleEn: r.title || "" } } },
  item: { id: key + "-more", ref: key + "-more", title: "Ver más", kind: "movie", poster: MORE_POSTER, backdrop: MORE_BACKDROP } });

function rowNode(key, title, titleEn, items, focus, { size = "medium", more = null } = {}) {
  const seen = new Set();
  items = items.filter((it) => it && it.id && !seen.has(it.id) && seen.add(it.id)); // a row may list a title twice: one card, unique keys
  return { type: "Column", key, gap: 8, children: [
    { type: "Text", key: key + "-title", style: "h5", bold: true, text: title, textEn: titleEn },
    { type: "SingleChildScrollView", key: key + "-row", direction: "horizontal", gap: 12, children: [
      ...items.map((it) => ({ type: "titleCard", key: key + "-" + slug(it.id), item: it, size, focusData: focus(it) })),
      ...(more ? [more] : []),
    ] },
  ] };
}

/**
 * The TV home's body (a Stack's children) for the catalog [view] ({ slides, rails }): the backdrop and its ramps, the head
 * with the focus slots, and the rows (Destacados first). Null when there is nothing to draw (the caller keeps its own view).
 */
export function tvHomeBody(view, { focusLogo = false } = {}) {
  const slides = (view && view.slides) || [];
  const rails = ((view && view.rails) || []).filter((r) => r && Array.isArray(r.items) && r.items.length);
  const lead = slides[0] || (rails[0] && rails[0].items[0]) || null;
  if (!lead) return null;
  const focus = (it) => tvFocusData(it, focusLogo);
  const f = focus(lead);
  // with focusLogo: a logo slot (Kino shows the focused title's logo and hides the name while it has one); its first picture
  // is the lead's logo, else the first any card has (none at all: no slot, the name stays)
  const firstLogo = focusLogo ? f.logo || [...slides, ...rails.flatMap((r) => r.items)].map((c) => c && c.logo).find(Boolean) || "" : "";
  const back = [
    ...(f.backdrop ? [{ type: "Image", key: "tvBackdrop", url: f.backdrop, fit: "cover", alt: f.title, altEn: f.title, positioned: FILL, focusSlot: "backdrop" }] : []),
    { type: "Image", key: "tvScrimRight", url: SCRIM_RIGHT, fit: "cover", alt: "", altEn: "", positioned: FILL },
    { type: "Image", key: "tvScrimDown", url: SCRIM_DOWN, fit: "cover", h: 320, alt: "", altEn: "", positioned: { left: 0, right: 0, bottom: 0, height: 320 } },
  ];
  const head = { type: "Column", key: "tvHead", padding: { top: 0, bottom: 0, start: 48, end: 0 }, positioned: { top: 0, left: 0, right: 0, height: TV_INFO_H }, children: [
    { type: "Spacer", key: "tvHeadTop", h: NAV_CLEAR },
    { type: "Column", key: "tvHeadText", w: 560, gap: 8, children: [
      ...(firstLogo ? [{ type: "Image", key: "tvLogoSlot", url: firstLogo, fit: "contain", w: 320, h: 120, alignSelf: "start", alt: f.title, altEn: f.title, focusSlot: "logo" }] : []),
      { type: "Text", key: "tvName", style: "h1", bold: true, maxLines: 1, text: f.title, textEn: f.title, focusSlot: "title" },
      { type: "Text", key: "tvSub", style: "caption", color: "muted", maxLines: 2, text: f.subtitle, textEn: f.subtitleEn, focusSlot: "subtitle" },
    ] },
  ] };
  const rows = [
    ...(slides.length ? [rowNode("tvRail-hero", "Destacados", "Featured", slides.map(slideItem), (it) => focus(slides.find((s) => s.id === it.id) || it), { size: "large" })] : []),
    ...rails.map((r, i) => { const key = "tvRail-" + i; return rowNode(key, rowNameEs(r.title || ""), r.title || "", r.items, focus, { more: r.ref ? moreCard(key, r) : null }); }),
  ];
  const build = (n) => [...back, head, { type: "SingleChildScrollView", key: "tvRows", gap: 24, padding: { top: 0, bottom: 24, start: 48, end: 16 },
    positioned: { top: TV_INFO_H, left: 0, right: 0, bottom: 0 }, children: rows.slice(0, n) }];
  let n = rows.length, out = build(n);
  while (n > 1 && count(out) > NODE_BUDGET) out = build(--n);
  return out;
}
