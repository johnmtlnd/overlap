/* ============================================================
   SKY. The model behind the group picture. Pure functions, no
   DOM, so every decision in it can be tested in Node.

   The picture is an animated Euler diagram:

     people    bubbles. Area follows how much someone has said.
               Two bubbles overlap as much as those two people
               share, so the overlap IS the answer.
     nodes     interests two or more people share, one per cluster
               of matching concepts. A node sits inside the region
               where its people's bubbles meet. Filled means they
               are all into it, a ring means they are all against
               it, half-filled means they split.
     dust      things only one person said. Faint specks in that
               person's own crescent, so a bubble is never empty.

   The bubbles are placed by a small spring simulation rather
   than a one-shot layout, so they can slide together when the
   picture opens, breathe, and regroup around whoever is in focus.
   Each step is a pure function of the previous state.

   Nothing here knows about pixels. sky-view.js draws it.
   ============================================================ */

import { solveDistance } from "./geometry.js";

/* ---- tiny deterministic hash, so layouts never reshuffle ------- */
export function hash01(str, salt = 0) {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const STRENGTH = { like: 1, dislike: 2, dealbreaker: 3 };
export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/* ============================================================
   1. FROM ROWS TO A MODEL
   ============================================================ */

/**
 * people    [{ user_id }]
 * facets    [{ id, user_id, category_id, concept, stance }]
 * overlaps  rows of pair_overlaps(): who matched whom, and how it weighed
 * cats      [{ id, sort_order }]
 */
export function buildSky({ people, facets, overlaps, cats = [] }) {
  const key = (u, c) => `${u}\u0001${c}`;

  // Union-find over (person, concept) nodes. A match joins two nodes,
  // and a chain of matches (a~b, b~c) makes one interest.
  const parent = new Map();
  const find = (x) => {
    while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); }
    return x;
  };
  const add = (x) => { if (!parent.has(x)) parent.set(x, x); };
  const union = (a, b) => { add(a); add(b); const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb); };

  const nodeInfo = new Map();
  const frictionRows = [];
  for (const o of overlaps || []) {
    const a = key(o.user_a, o.concept_a), b = key(o.user_b, o.concept_b);
    union(a, b);
    if (!nodeInfo.has(a)) nodeInfo.set(a, { user: o.user_a, concept: o.concept_a, stance: o.stance_a, cat: o.category_id });
    if (!nodeInfo.has(b)) nodeInfo.set(b, { user: o.user_b, concept: o.concept_b, stance: o.stance_b, cat: o.category_id });
    if (Number(o.weight) < 0) frictionRows.push(o);
  }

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
    const likes = list.filter((m) => m.stance === "like").length;
    const dealbreakers = list.filter((m) => m.stance === "dealbreaker").length;
    const id = `b:${root}`;
    bodies.push({
      id, label, cat: nodeInfo.get(nodes[0]).cat,
      members: list, count: list.length,
      // with: everyone is into it. against: nobody is. split: some of each.
      tone: likes === list.length ? "with" : likes === 0 ? "against" : "split",
      dealbreakers,
    });
    for (const k of nodes) bodyOfNode.set(k, id);
  }
  const bodyById = Object.fromEntries(bodies.map((b) => [b.id, b]));

  // Friction, per pair of people, for the sheet ("feel differently about").
  const repelMap = new Map();
  for (const o of frictionRows) {
    const k = pairKey(o.user_a, o.user_b);
    const [a, b] = k.split("|");
    if (!repelMap.has(k)) repelMap.set(k, { a, b, n: 0, concepts: [] });
    const r = repelMap.get(k);
    r.n++;
    const bid = bodyOfNode.get(key(o.user_a, o.concept_a));
    const name = bodyById[bid]?.label || o.concept_a;
    if (!r.concepts.includes(name)) r.concepts.push(name);
  }

  // Dust: everything nobody else matched.
  const dust = [];
  for (const f of facets || []) {
    if (matched.has(key(f.user_id, f.concept))) continue;
    dust.push({ id: f.id, user: f.user_id, cat: f.category_id, concept: f.concept, stance: f.stance });
  }

  // How much each person said, and how much each pair shares.
  const ids = (people || []).map((p) => p.user_id);
  const size = Object.fromEntries(ids.map((id) => [id, 0]));
  for (const f of facets || []) if (f.user_id in size) size[f.user_id]++;
  const pairs = {};
  for (const b of bodies) {
    for (let i = 0; i < b.members.length; i++) {
      for (let j = i + 1; j < b.members.length; j++) {
        const x = b.members[i], y = b.members[j];
        const k = pairKey(x.user, y.user);
        const p = (pairs[k] ||= { shared: 0, split: 0 });
        if ((x.stance === "like") === (y.stance === "like")) p.shared++; else p.split++;
      }
    }
  }
  // Someone with facets that never reached the facets list (or a stale count)
  // can't share more than they said.
  for (const [k, p] of Object.entries(pairs)) {
    const [a, b] = k.split("|");
    if (a in size) size[a] = Math.max(size[a], p.shared + p.split);
    if (b in size) size[b] = Math.max(size[b], p.shared + p.split);
  }

  const order = [...cats].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)).map((c) => c.id);
  const catIndex = Object.fromEntries(order.map((id, i) => [id, i]));

  bodies.sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : 1));
  return {
    people: ids, bodies, dust, size, pairs,
    repels: [...repelMap.values()].sort((a, b) => b.n - a.n),
    catIndex,
  };
}

export const shareOf = (model, a, b) => model.pairs[pairKey(a, b)] || { shared: 0, split: 0 };

/* ============================================================
   2. BUBBLES: SIZES AND HOW FAR APART
   ============================================================ */

export const R_MIN = 0.5;          // someone who has said nothing still gets a bubble
export const R_MAX = 1.0;
export const GAP = 0.16;           // clear air between two people who share nothing

// Area tracks how much someone said, with a floor so a quiet friend is not a dot.
export function radiusFor(n, maxN) {
  return R_MIN + (R_MAX - R_MIN) * Math.sqrt(Math.max(0, n) / Math.max(1, maxN));
}

// How much two bubbles overlap. Start from the share of everything the two
// of them said that they have in common (the Jaccard index, same as the
// pair Venn), then weigh it against the closest pair in the group, squared,
// so the strongest friendships visibly merge and the weakest barely touch.
// In a group of eight, every pair overlapping by its raw share turns the
// picture into a flower where nothing stands out; contrast is what makes
// "who overlaps whom" readable. A two-person group has nothing to compare
// against and keeps the raw share.
export const CONTRAST = 2;
export function overlapFraction(shared, ni, nj, maxShared = shared) {
  if (shared <= 0) return 0;
  const a = Math.max(ni, shared), b = Math.max(nj, shared);
  const jaccard = shared / (a + b - shared);
  const rel = Math.pow(shared / Math.max(shared, maxShared), CONTRAST);
  return Math.min(0.5, Math.max(0.03, jaccard * rel));
}

export function targetDistance(ri, rj, shared, ni, nj, maxShared = shared) {
  const f = overlapFraction(shared, ni, nj, maxShared);
  return f > 0 ? solveDistance(ri, rj, f) : ri + rj + GAP;
}

/* ============================================================
   3. THE SIMULATION
   ============================================================ */

/**
 * A fresh simulation. People start on a ring wide enough that nobody
 * touches, so the first thing the picture does is pull together.
 * opts.spread scales that ring (1 = just apart).
 */
export function makeSim(model, { spread = 1 } = {}) {
  const ids = [...model.people].sort();
  const maxN = Math.max(1, ...ids.map((id) => model.size[id] || 0));
  const r = Object.fromEntries(ids.map((id) => [id, radiusFor(model.size[id] || 0, maxN)]));
  const targets = {};
  let maxShared = 0;
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) maxShared = Math.max(maxShared, shareOf(model, ids[i], ids[j]).shared);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i], b = ids[j], s = shareOf(model, a, b);
      targets[pairKey(a, b)] = {
        d: targetDistance(r[a], r[b], s.shared, model.size[a] || 0, model.size[b] || 0, maxShared),
        shared: s.shared,
        strength: maxShared ? s.shared / maxShared : 0,
        // each pair breathes on its own clock, so the motion never looks mechanical
        phase: hash01(pairKey(a, b)) * Math.PI * 2,
        rate: 0.55 + 0.35 * hash01(pairKey(a, b), 3),
      };
    }
  }
  const ringR = ids.length < 2 ? 0 : (spread * ids.reduce((s, id) => s + r[id] + GAP, 0)) / Math.PI;
  const pos = {}, vel = {};
  ids.forEach((id, k) => {
    const a = (k / Math.max(1, ids.length)) * Math.PI * 2 - Math.PI / 2 + (hash01(id) - 0.5) * 0.3;
    pos[id] = [Math.cos(a) * ringR, Math.sin(a) * ringR];
    vel[id] = [0, 0];
  });
  return { ids, r, targets, pos, vel };
}

/**
 * One step. Returns how much things moved, so callers can tell when it has settled.
 *   focus     a person id: they hold the middle, and their pairs count for more
 *   t         seconds, drives breathing
 *   breathe   how far target distances swell and shrink (0 = still)
 */
export function stepSim(sim, { focus = null, t = 0, breathe = 0 } = {}) {
  const { ids, r, targets, pos, vel } = sim;
  const F = Object.fromEntries(ids.map((id) => [id, [0, 0]]));
  const hasFocus = focus && ids.includes(focus);

  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i], b = ids[j], tg = targets[pairKey(a, b)];
      let dx = pos[b][0] - pos[a][0], dy = pos[b][1] - pos[a][1];
      let d = Math.hypot(dx, dy);
      if (d < 1e-6) { dx = hash01(a + b) - 0.5; dy = hash01(b + a) - 0.5; d = Math.hypot(dx, dy); }
      const want = tg.d * (1 + breathe * Math.sin(t * tg.rate + tg.phase));
      const w = hasFocus ? (a === focus || b === focus ? 2.5 : 0.35) : 1;
      // Too close always pushes back hard. Too far pulls in proportion to how
      // much the pair shares, so when the picture can't satisfy everyone, the
      // weak pairs give way and the strong overlaps survive.
      let k;
      if (d < want) k = 0.09 * w;
      else k = tg.shared > 0 ? 0.09 * w * (0.2 + 0.8 * tg.strength) : 0.004;
      const f = k * (d - want);
      const ux = dx / d, uy = dy / d;
      F[a][0] += ux * f; F[a][1] += uy * f;
      F[b][0] -= ux * f; F[b][1] -= uy * f;
    }
  }

  // A gentle pull to the middle keeps the group from drifting.
  let cx = 0, cy = 0;
  for (const id of ids) { cx += pos[id][0]; cy += pos[id][1]; }
  cx /= Math.max(1, ids.length); cy /= Math.max(1, ids.length);
  let moved = 0;
  for (const id of ids) {
    if (hasFocus && id === focus) {
      // the person in focus glides to the centre and stays there
      pos[id][0] *= 0.82; pos[id][1] *= 0.82; vel[id] = [0, 0];
      continue;
    }
    const ax = F[id][0] - (hasFocus ? pos[id][0] : cx) * 0.012;
    const ay = F[id][1] - (hasFocus ? pos[id][1] : cy) * 0.012;
    vel[id][0] = (vel[id][0] + ax) * 0.8;
    vel[id][1] = (vel[id][1] + ay) * 0.8;
    pos[id][0] += vel[id][0]; pos[id][1] += vel[id][1];
    moved += Math.abs(vel[id][0]) + Math.abs(vel[id][1]);
  }
  return moved;
}

/** Run to rest. Deterministic: same model, same picture. */
export function solveSim(model, { focus = null, iterations = 500 } = {}) {
  const sim = makeSim(model);
  for (let i = 0; i < iterations; i++) stepSim(sim, { focus });
  return sim;
}

/** Bounding box of every bubble, in world units. */
export function bounds(sim) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const id of sim.ids) {
    const [x, y] = sim.pos[id], r = sim.r[id];
    x0 = Math.min(x0, x - r); y0 = Math.min(y0, y - r); x1 = Math.max(x1, x + r); y1 = Math.max(y1, y + r);
  }
  if (!sim.ids.length) return { x0: -1, y0: -1, x1: 1, y1: 1, cx: 0, cy: 0, w: 2, h: 2 };
  return { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
}

/* ============================================================
   4. NODES AND DUST
   ============================================================ */

export const NODE_GAP = 0.2;       // minimum spacing between two nodes, world units

/**
 * Where each shared interest sits. Every node is pulled inside all of
 * its people's bubbles and pushed out of everyone else's, then nudged
 * apart from its neighbours. With four or more people a perfect spot
 * does not always exist; the constraints then settle on a compromise
 * near the region that comes closest. Pass the previous result back in
 * to warm-start, which keeps nodes from jumping between frames.
 */
export function placeNodes(model, sim, prev = null, iterations = 30) {
  const out = {};
  const live = model.bodies.filter((b) => b.members.every((m) => sim.pos[m.user]));
  for (const b of live) {
    if (prev && prev[b.id]) { out[b.id] = [...prev[b.id]]; continue; }
    let x = 0, y = 0;
    for (const m of b.members) { x += sim.pos[m.user][0]; y += sim.pos[m.user][1]; }
    x /= b.members.length; y /= b.members.length;
    // a little scatter so nodes shared by the same people don't start stacked
    out[b.id] = [x + (hash01(b.id, 1) - 0.5) * 0.2, y + (hash01(b.id, 2) - 0.5) * 0.2];
  }
  const memberSet = Object.fromEntries(live.map((b) => [b.id, new Set(b.members.map((m) => m.user))]));
  for (let it = 0; it < iterations; it++) {
    for (const b of live) {
      const p = out[b.id];
      for (const id of sim.ids) {
        const [cx, cy] = sim.pos[id], r = sim.r[id];
        let dx = p[0] - cx, dy = p[1] - cy, d = Math.hypot(dx, dy);
        if (memberSet[b.id].has(id)) {
          const lim = r * 0.8;
          if (d > lim) { const k = 0.5 * (d - lim) / d; p[0] -= dx * k; p[1] -= dy * k; }
        } else {
          const lim = r + 0.07;
          if (d < lim) {
            if (d < 1e-6) { dx = hash01(b.id, 5) - 0.5; dy = hash01(b.id, 6) - 0.5; d = Math.hypot(dx, dy); }
            const k = 0.35 * (lim - d) / d; p[0] += dx * k; p[1] += dy * k;
          }
        }
      }
    }
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        const p = out[live[i].id], q = out[live[j].id];
        let dx = q[0] - p[0], dy = q[1] - p[1], d = Math.hypot(dx, dy);
        if (d >= NODE_GAP) continue;
        if (d < 1e-6) { dx = hash01(live[i].id + live[j].id) - 0.5; dy = hash01(live[j].id + live[i].id) - 0.5; d = Math.hypot(dx, dy); }
        // spacing gets the last word: a readable node a little outside its
        // region beats two nodes printed on top of each other
        const k = 0.6 * (NODE_GAP - d) / d;
        p[0] -= dx * k; p[1] -= dy * k; q[0] += dx * k; q[1] += dy * k;
      }
    }
  }
  return out;
}

/** The direction from the middle of the group out through someone. Their name and dust go that way. */
export function outward(sim, id) {
  let cx = 0, cy = 0;
  for (const k of sim.ids) { cx += sim.pos[k][0]; cy += sim.pos[k][1]; }
  cx /= Math.max(1, sim.ids.length); cy /= Math.max(1, sim.ids.length);
  const [x, y] = sim.pos[id];
  const d = Math.hypot(x - cx, y - cy);
  if (d < 1e-3) return [0, 1];   // alone, or dead centre: down
  return [(x - cx) / d, (y - cy) / d];
}

export const DUST_PER_PERSON = 28;

/** Specks for what only one person said, in the outer part of their bubble. */
export function placeDust(model, sim) {
  const out = {};
  const seen = {};
  for (const d of model.dust) {
    if (!sim.pos[d.user]) continue;
    seen[d.user] = (seen[d.user] || 0) + 1;
    if (seen[d.user] > DUST_PER_PERSON) continue;
    const [ux, uy] = outward(sim, d.user);
    const base = Math.atan2(uy, ux);
    const a = base + (hash01(d.id, 1) - 0.5) * 2.4;
    const rr = sim.r[d.user] * (0.5 + 0.38 * hash01(d.id, 2));
    out[d.id] = [sim.pos[d.user][0] + Math.cos(a) * rr, sim.pos[d.user][1] + Math.sin(a) * rr];
  }
  return out;
}

/* ============================================================
   5. HIT TESTING (screen space)
   ============================================================ */

/**
 * items: [{ kind: "body"|"name"|"person"|"dust", id, x, y, r, w?, h? }]
 * Nodes win (they are small and on top), then names, then bubbles.
 * Inside several bubbles, the one whose centre is relatively nearest wins.
 */
export function hitTest(items, x, y) {
  let best = null, bd = Infinity;
  for (const it of items) {
    if (it.kind !== "body") continue;
    const d = Math.hypot(it.x - x, it.y - y);
    if (d <= Math.max(it.r + 6, 14) && d < bd) { best = it; bd = d; }
  }
  if (best) return best;
  for (const it of items) {
    if (it.kind === "name" && x >= it.x && x <= it.x + it.w && y >= it.y && y <= it.y + it.h) return it;
  }
  bd = Infinity;
  for (const it of items) {
    if (it.kind !== "person") continue;
    const d = Math.hypot(it.x - x, it.y - y) / Math.max(1, it.r);
    if (d <= 1 && d < bd) { best = it; bd = d; }
  }
  return best;
}
