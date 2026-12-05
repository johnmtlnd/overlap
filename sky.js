/* ============================================================
   SKY. The model behind the group picture. Pure functions, no
   DOM, so every decision in it can be tested in Node.

   The picture has three kinds of thing:

     people    stars. Placed so that distance means incompatibility.
     bodies    interests two or more people share. One body per
               cluster of matching concepts, sized by how many
               people hold it, hung between those people.
     dust      interests only one person has. Tiny particles that
               orbit their owner.

   Lines run from each person to every body they belong to, and
   a dashed repel line joins two people who feel opposite ways
   about the same thing.

   Nothing here knows about pixels. sky-view.js draws it.
   ============================================================ */

import { layoutMap3, scoreToDistance } from "./geometry.js";

/* ---- tiny deterministic hash, so layouts never reshuffle ------- */
export function hash01(str, salt = 0) {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const STRENGTH = { like: 1, dislike: 2, dealbreaker: 3 };

/* ============================================================
   1. FROM ROWS TO A MODEL
   ============================================================ */

/**
 * people    [{ user_id }]
 * facets    [{ id, user_id, category_id, concept, stance }]
 * overlaps  rows of pair_overlaps(): who matched whom, and how it weighed
 * cats      [{ id, sort_order }]   category order decides the depth layers
 */
export function buildSky({ people, facets, overlaps, cats = [] }) {
  const key = (u, c) => `${u}\u0001${c}`;

  // Union-find over (person, concept) nodes. A match joins two nodes,
  // and a chain of matches (a~b, b~c) makes one body.
  const parent = new Map();
  const find = (x) => {
    while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); }
    return x;
  };
  const add = (x) => { if (!parent.has(x)) parent.set(x, x); };
  const union = (a, b) => { add(a); add(b); const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb); };

  const nodeInfo = new Map();     // node key -> { user, concept, stance, cat }
  const frictionRows = [];
  for (const o of overlaps || []) {
    const a = key(o.user_a, o.concept_a), b = key(o.user_b, o.concept_b);
    union(a, b);
    if (!nodeInfo.has(a)) nodeInfo.set(a, { user: o.user_a, concept: o.concept_a, stance: o.stance_a, cat: o.category_id });
    if (!nodeInfo.has(b)) nodeInfo.set(b, { user: o.user_b, concept: o.concept_b, stance: o.stance_b, cat: o.category_id });
    if (Number(o.weight) < 0) frictionRows.push(o);
  }

  // Gather components.
  const groups = new Map();
  for (const k of parent.keys()) {
    const r = find(k);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(k);
  }

  const bodies = [];
  const matched = new Set();
  const bodyOfNode = new Map();
  for (const [root, nodes] of groups) {
    nodes.sort();
    const members = new Map();    // one entry per person, strongest stance wins
    const tally = new Map();
    for (const k of nodes) {
      const n = nodeInfo.get(k);
      matched.add(k);
      tally.set(n.concept, (tally.get(n.concept) || 0) + 1);
      const have = members.get(n.user);
      if (!have || STRENGTH[n.stance] > STRENGTH[have.stance]) members.set(n.user, { user: n.user, stance: n.stance, concept: n.concept });
    }
    if (members.size < 2) continue;
    const label = [...tally.entries()]
      .sort((x, y) => y[1] - x[1] || x[0].length - y[0].length || (x[0] < y[0] ? -1 : 1))[0][0];
    const list = [...members.values()].sort((a, b) => (a.user < b.user ? -1 : 1));
    const dealbreakers = list.filter((m) => m.stance === "dealbreaker").length;
    const likes = list.filter((m) => m.stance === "like").length;
    const dislikes = list.filter((m) => m.stance === "dislike").length;
    const id = `b:${root}`;
    bodies.push({
      id, label, cat: nodeInfo.get(nodes[0]).cat,
      members: list, count: list.length,
      rim: dealbreakers >= 2 ? "double" : dislikes > likes ? "dashed" : "solid",
      friction: false,
    });
    for (const k of nodes) bodyOfNode.set(k, id);
  }
  const bodyById = Object.fromEntries(bodies.map((b) => [b.id, b]));

  // Repel lines: one per pair of people, however many things they disagree on.
  const repelMap = new Map();
  for (const o of frictionRows) {
    const a = o.user_a < o.user_b ? o.user_a : o.user_b;
    const b = o.user_a < o.user_b ? o.user_b : o.user_a;
    const k = `${a}|${b}`;
    if (!repelMap.has(k)) repelMap.set(k, { a, b, n: 0, concepts: [], bodies: [] });
    const r = repelMap.get(k);
    r.n++;
    const bid = bodyOfNode.get(key(o.user_a, o.concept_a));
    if (bid) { r.bodies.push(bid); if (bodyById[bid]) bodyById[bid].friction = true; }
    const name = bodyById[bid]?.label || o.concept_a;
    if (!r.concepts.includes(name)) r.concepts.push(name);
  }

  // Dust: everything nobody else matched.
  const dust = [];
  for (const f of facets || []) {
    if (matched.has(key(f.user_id, f.concept))) continue;
    dust.push({ id: f.id, user: f.user_id, cat: f.category_id, concept: f.concept, stance: f.stance });
  }

  const order = [...cats].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)).map((c) => c.id);
  const catIndex = Object.fromEntries(order.map((id, i) => [id, i]));

  bodies.sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : 1));
  return {
    people: (people || []).map((p) => p.user_id),
    bodies, dust, repels: [...repelMap.values()].sort((a, b) => b.n - a.n),
    catIndex, catCount: Math.max(1, order.length),
  };
}

/* ============================================================
   2. LAYOUT
   ============================================================ */

export const LAYER_STEP = 0.10;        // depth between category layers
export const SPREAD = 1.4;             // how far the people are spread, in world units
// Size is the whole message: a thing everyone shares should dwarf a thing two people share.
export const bodyRadius = (count, n) => 0.035 + 0.215 * Math.pow(count / Math.max(2, n), 1.5);

/**
 * Where everything sits, in world units (the group fits roughly in radius 1).
 * focus = null          the group as a neutral cluster.
 * focus = a person id   that person at the centre, everyone else on orbit
 *                       rings whose radius is how little they overlap.
 */
export function layoutSky(model, { focus = null, score = () => 0 } = {}) {
  const ids = model.people;
  const group = layoutMap3(ids, (a, b) => scoreToDistance(score(a, b)));
  let people = {};

  if (focus && ids.includes(focus)) {
    const f = group[focus];
    people[focus] = [0, 0, 0];
    ids.filter((i) => i !== focus).forEach((id, k) => {
      let d = [group[id][0] - f[0], group[id][1] - f[1], group[id][2] - f[2]];
      let len = Math.hypot(...d);
      if (len < 1e-6) {          // same spot on the group map: fan them out
        const a = hash01(id) * Math.PI * 2, b = (hash01(id, 7) - 0.5) * 1.2;
        d = [Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b)]; len = 1;
      }
      const R = scoreToDistance(score(focus, id)) * SPREAD;
      people[id] = d.map((v) => (v / len) * R);
    });
  } else {
    people = Object.fromEntries(Object.entries(group).map(([k, v]) => [k, v.map((x) => x * SPREAD)]));
  }

  // Bodies: start at the centroid of their people, pulled toward their category's
  // depth layer, then pushed apart until none overlap.
  const N = ids.length;
  const items = model.bodies.map((b) => {
    const pts = b.members.map((m) => people[m.user]).filter(Boolean);
    const c = [0, 1, 2].map((k) => pts.reduce((s, p) => s + p[k], 0) / Math.max(1, pts.length));
    const layer = ((model.catIndex[b.cat] ?? 0) - (model.catCount - 1) / 2) * LAYER_STEP;
    // Things many people share would all pile up in the middle, so give them room: push each base outward.
    const out = 1.3;
    const base = [c[0] * out, c[1] * out, (c[2] * 0.45 + layer * 0.55) * out];
    const j = [0, 1, 2].map((k) => (hash01(b.id, k + 1) - 0.5) * 0.04);
    return { id: b.id, r: bodyRadius(b.count, N), base, p: [base[0] + j[0], base[1] + j[1], base[2] + j[2]] };
  });

  const personList = Object.values(people);
  for (let it = 0; it < 220; it++) {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i], b = items[j];
        let d = [b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]];
        let len = Math.hypot(...d);
        const min = a.r + b.r + 0.045;
        if (len >= min) continue;
        if (len < 1e-6) { d = [hash01(a.id, 3) - 0.5, hash01(a.id, 4) - 0.5, hash01(a.id, 5) - 0.5]; len = Math.hypot(...d) || 1; }
        // the bigger body gives way less, so a crowd of small ones packs around the big ones
        const ma = a.r * a.r, mb = b.r * b.r, gap = min - len;
        for (let k = 0; k < 3; k++) { const u = (d[k] / len) * gap; a.p[k] -= u * (mb / (ma + mb)); b.p[k] += u * (ma / (ma + mb)); }
      }
      for (const q of personList) {                     // keep bodies off the stars
        const a = items[i];
        let d = [a.p[0] - q[0], a.p[1] - q[1], a.p[2] - q[2]];
        let len = Math.hypot(...d);
        const min = a.r + 0.05;
        if (len >= min) continue;
        if (len < 1e-6) { d = [hash01(a.id, 8) - 0.5, hash01(a.id, 9) - 0.5, 0.2]; len = Math.hypot(...d); }
        for (let k = 0; k < 3; k++) a.p[k] += (d[k] / len) * (min - len);
      }
    }
    for (const a of items) for (let k = 0; k < 3; k++) a.p[k] += (a.base[k] - a.p[k]) * 0.012;   // stay near home, loosely
  }

  const bodies = {};
  for (const a of items) bodies[a.id] = { p: a.p, r: a.r };

  // The centre the camera looks at.
  let center = [0, 0, 0];
  if (!(focus && ids.includes(focus))) {
    const all = [...personList, ...items.map((i) => i.p)];
    if (all.length) center = [0, 1, 2].map((k) => all.reduce((s, p) => s + p[k], 0) / all.length);
  }

  const rings = focus && ids.includes(focus)
    ? [75, 50, 25].map((s) => ({ r: scoreToDistance(s) * SPREAD, label: `${s}%` }))
    : [0.5, 1, 1.5].map((r) => ({ r: r * SPREAD, label: "" }));

  // How far the picture reaches, for auto-fit. Every star must be inside; a stray small
  // body on a long line should not shrink the whole picture, so bodies count at the 90th percentile.
  const dist = (q) => Math.hypot(q[0] - center[0], q[1] - center[1], q[2] - center[2]);
  let extent = 0.5;
  for (const q of personList) extent = Math.max(extent, dist(q) + 0.12);
  const reach = items.map((a) => dist(a.p) + a.r).sort((x, y) => x - y);
  if (reach.length) extent = Math.max(extent, reach[Math.min(reach.length - 1, Math.floor(reach.length * 0.9))]);

  return { people, bodies, center, rings, extent, focus: focus && ids.includes(focus) ? focus : null };
}

/** Where each bit of dust is at time t (seconds). It circles its owner. */
export function dustPosition(d, ownerPos, t) {
  const R = 0.10 + 0.20 * hash01(d.id, 11);
  const a0 = hash01(d.id, 12) * Math.PI * 2;
  const w = (0.12 + 0.35 * hash01(d.id, 13)) * (hash01(d.id, 14) < 0.5 ? -1 : 1) / (0.6 + R * 3);
  const lat = (hash01(d.id, 15) - 0.5) * 2.2;
  const a = a0 + w * t;
  return [
    ownerPos[0] + Math.cos(a) * Math.cos(lat) * R,
    ownerPos[1] + Math.sin(lat) * R,
    ownerPos[2] + Math.sin(a) * Math.cos(lat) * R,
  ];
}

/* ============================================================
   3. CAMERA AND HIT-TESTING
   ============================================================ */

export const makeCamera = () => ({ yaw: 0.55, pitch: 0.32, zoom: 1, target: [0, 0, 0] });
export const PITCH_LIMIT = 1.35;
export const ZOOM_MIN = 0.45, ZOOM_MAX = 3.2;
const CAM_DIST = 3.4;

/** vp = { cx, cy, f } with f the focal length in pixels at zoom 1. */
export function project(p, cam, vp) {
  const x = p[0] - cam.target[0], y = p[1] - cam.target[1], z = p[2] - cam.target[2];
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
  const x1 = x * cy - z * sy, z1 = x * sy + z * cy;
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
  const dz = CAM_DIST - z2;
  if (dz < 0.25) return null;                              // behind the lens
  const s = (vp.f * cam.zoom) / dz;
  return { x: vp.cx + x1 * s, y: vp.cy - y2 * s, s, depth: z2 };
}

/** items: [{ kind, id, x, y, r, depth }]. People win over bodies; front-most wins within a kind. */
export function hitTest(items, x, y) {
  const near = (it, pad) => Math.hypot(it.x - x, it.y - y) <= Math.max(it.r, pad);
  const pick = (kind, pad) => items
    .filter((it) => it.kind === kind && near(it, pad))
    .sort((a, b) => b.depth - a.depth)[0] || null;
  return pick("person", 20) || pick("body", 6) || null;
}
