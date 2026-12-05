/* ============================================================
   GEOMETRY. Pure functions, no DOM, so they can be tested in
   Node and reasoned about on paper.

   Two jobs:
     1. The group map: put N people on a plane so that distance
        means incompatibility.
     2. The pair Venn: size and place two circles so the overlap
        area means how much two people share.
   ============================================================ */

/* ---- scores → distances --------------------------------------- */

// A 100 still keeps two people a little apart so their labels do
// not sit on top of each other; a 0 is as far as the map goes.
export const MIN_DIST = 0.18;
export function scoreToDistance(score) {
  const s = Math.max(0, Math.min(100, Number(score) || 0)) / 100;
  return MIN_DIST + (1 - MIN_DIST) * (1 - s);
}

/* ---- the group map ---------------------------------------------
   Classical stress majorisation (SMACOF with uniform weights):
   repeatedly move every point to the average of where its
   neighbours say it should be. Deterministic. The starting
   layout is a circle in input order, so the same group always
   draws the same picture and the map does not reshuffle on every
   visit.

   ids  array of ids, any order (sorted internally for stability)
   dist function (a, b) -> target distance in 0..1
   Returns { [id]: {x, y} } scaled to fit a circle of radius 1.
   ------------------------------------------------------------------ */
export function layoutMap(ids, dist, iterations = 300) {
  const order = [...ids].sort();
  const n = order.length;
  const out = {};
  if (n === 0) return out;
  if (n === 1) { out[order[0]] = { x: 0, y: 0 }; return out; }
  if (n === 2) {
    const d = dist(order[0], order[1]);
    out[order[0]] = { x: -d / 2, y: 0 };
    out[order[1]] = { x: d / 2, y: 0 };
    return fit(out);
  }

  // Start on a circle with a small irregular nudge. A perfect
  // circle is a saddle point for some inputs; the nudge breaks it.
  let X = order.map((_, i) => {
    const a = (2 * Math.PI * i) / n;
    const wobble = 1 + 0.07 * Math.sin(i * 12.9898);
    return { x: Math.cos(a) * wobble, y: Math.sin(a) * wobble };
  });
  const D = order.map((a) => order.map((b) => (a === b ? 0 : dist(a, b))));

  for (let it = 0; it < iterations; it++) {
    const next = X.map((p, i) => {
      let sx = 0, sy = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const dx = p.x - X[j].x, dy = p.y - X[j].y;
        const len = Math.hypot(dx, dy) || 1e-9;
        sx += X[j].x + (D[i][j] * dx) / len;
        sy += X[j].y + (D[i][j] * dy) / len;
      }
      return { x: sx / (n - 1), y: sy / (n - 1) };
    });
    X = next;
  }

  order.forEach((id, i) => { out[id] = X[i]; });
  return fit(out);
}

// Centre on the centroid and scale so the farthest point sits at radius 1.
function fit(pos) {
  const ids = Object.keys(pos);
  const cx = ids.reduce((s, k) => s + pos[k].x, 0) / ids.length;
  const cy = ids.reduce((s, k) => s + pos[k].y, 0) / ids.length;
  let far = 0;
  for (const k of ids) {
    pos[k] = { x: pos[k].x - cx, y: pos[k].y - cy };
    far = Math.max(far, Math.hypot(pos[k].x, pos[k].y));
  }
  const s = far > 1e-9 ? 1 / far : 1;
  for (const k of ids) pos[k] = { x: pos[k].x * s, y: pos[k].y * s };
  return pos;
}

// How faithfully the picture reproduces the scores: 0 is perfect,
// larger is worse. Used to check the layout, and available to show
// an honest "this map is approximate" note if it ever gets large.
export function layoutStress(pos, dist) {
  const ids = Object.keys(pos);
  // Compare after the best uniform scale, since fit() normalises size.
  let num = 0, den = 0;
  const pairs = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const p = Math.hypot(pos[ids[i]].x - pos[ids[j]].x, pos[ids[i]].y - pos[ids[j]].y);
    const d = dist(ids[i], ids[j]);
    pairs.push([p, d]); num += p * d; den += p * p;
  }
  const k = den ? num / den : 1;
  let err = 0, tot = 0;
  for (const [p, d] of pairs) { err += (k * p - d) ** 2; tot += d * d; }
  return tot ? Math.sqrt(err / tot) : 0;
}

/* ---- the group map in three dimensions -----------------------------
   Same stress majorisation as layoutMap, one dimension up. The start is
   a Fibonacci sphere so the layout is deterministic and genuinely 3D
   rather than collapsing onto a plane when the scores allow a better fit
   with some depth. Returns { [id]: [x, y, z] } scaled to radius 1.
   ------------------------------------------------------------------ */
export function layoutMap3(ids, dist, iterations = 300) {
  const order = [...ids].sort();
  const n = order.length;
  const out = {};
  if (n === 0) return out;
  if (n === 1) { out[order[0]] = [0, 0, 0]; return out; }
  if (n === 2) {
    const d = dist(order[0], order[1]);
    out[order[0]] = [-d / 2, 0, 0]; out[order[1]] = [d / 2, 0, 0];
    return fit3(out);
  }
  const golden = Math.PI * (3 - Math.sqrt(5));
  let X = order.map((_, i) => {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = golden * i;
    const wobble = 1 + 0.07 * Math.sin(i * 12.9898);
    return [Math.cos(a) * r * wobble, y * wobble, Math.sin(a) * r * wobble];
  });
  const D = order.map((a) => order.map((b) => (a === b ? 0 : dist(a, b))));
  for (let it = 0; it < iterations; it++) {
    X = X.map((p, i) => {
      const acc = [0, 0, 0];
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const d = [p[0] - X[j][0], p[1] - X[j][1], p[2] - X[j][2]];
        const len = Math.hypot(d[0], d[1], d[2]) || 1e-9;
        for (let k = 0; k < 3; k++) acc[k] += X[j][k] + (D[i][j] * d[k]) / len;
      }
      return acc.map((v) => v / (n - 1));
    });
  }
  order.forEach((id, i) => { out[id] = X[i]; });
  return fit3(out);
}

function fit3(pos) {
  const ids = Object.keys(pos);
  const c = [0, 1, 2].map((k) => ids.reduce((sum, id) => sum + pos[id][k], 0) / ids.length);
  let far = 0;
  for (const id of ids) {
    pos[id] = pos[id].map((v, k) => v - c[k]);
    far = Math.max(far, Math.hypot(...pos[id]));
  }
  const s = far > 1e-9 ? 1 / far : 1;
  for (const id of ids) pos[id] = pos[id].map((v) => v * s);
  return pos;
}

/* ---- the pair Venn --------------------------------------------- */

// Area of the lens where circles of radius r1 and r2 overlap, centres d apart.
export function lensArea(r1, r2, d) {
  if (d >= r1 + r2) return 0;
  if (d <= Math.abs(r1 - r2)) return Math.PI * Math.min(r1, r2) ** 2;
  const a = r1 * r1, b = r2 * r2;
  const c1 = Math.acos((d * d + a - b) / (2 * d * r1));
  const c2 = Math.acos((d * d + b - a) / (2 * d * r2));
  const k = 0.5 * Math.sqrt((-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2));
  return a * c1 + b * c2 - k;
}

// Distance between centres at which (overlap area / union area) equals
// `fraction`. Overlap shrinks monotonically as the circles separate, so
// bisection is safe. A fraction too large to reach (one circle already
// inside the other) is clamped to full containment.
export function solveDistance(r1, r2, fraction) {
  const lo0 = Math.abs(r1 - r2), hi0 = r1 + r2;
  const ratio = (d) => {
    const lens = lensArea(r1, r2, d);
    const union = Math.PI * (r1 * r1 + r2 * r2) - lens;
    return lens / union;
  };
  const f = Math.max(0, fraction);
  if (f <= 0) return hi0;
  if (f >= ratio(lo0)) return lo0;
  let lo = lo0, hi = hi0;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (ratio(mid) > f) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/* Lay out two circles for a pair.
     nA, nB   how many facets each person has (sets circle area)
     shared   how many of them overlap
   Circle area is proportional to facet count, and the overlap area
   fraction is shared / (nA + nB - shared): the Jaccard index, which is
   exactly what a proportional Venn encodes.
   Returns centres and radii on a width-100 canvas, plus the point
   inside the lens where a count label should sit. */
export function vennLayout(nA, nB, shared, { width = 100, maxR = 22 } = {}) {
  const big = Math.max(nA, nB, 1);
  const rOf = (n) => Math.max(5, maxR * Math.sqrt(Math.max(n, 0) / big));
  const rA = rOf(nA), rB = rOf(nB);
  const m = Math.min(shared, nA, nB);
  const union = nA + nB - m;
  const fraction = union > 0 ? m / union : 0;
  const d = solveDistance(rA, rB, fraction);

  const total = rA + d + rB;
  const x0 = (width - total) / 2;
  const ax = x0 + rA;
  const bx = ax + d;

  // Middle of the lens along the line of centres.
  const lensLeft = Math.max(ax - rA, bx - rB);
  const lensRight = Math.min(ax + rA, bx + rB);
  const labelX = d === 0 ? ax : (lensLeft + lensRight) / 2;

  return { rA, rB, ax, bx, d, fraction, labelX, hasLens: lensRight > lensLeft + 1e-6 };
}
