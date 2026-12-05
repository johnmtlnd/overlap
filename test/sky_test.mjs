// The picture's model: clustering, sizes, the bubble simulation, node placement, hit-testing. Pure, no DOM.
//   node test/sky_test.mjs
import {
  buildSky, shareOf, radiusFor, overlapFraction, targetDistance, makeSim, stepSim, solveSim,
  placeNodes, placeDust, bounds, outward, hitTest, hash01, GAP, NODE_GAP, R_MIN, R_MAX,
} from "../sky.js";
import { lensArea } from "../geometry.js";

let passed = 0, failed = 0;
const check = (name, cond, detail = "") => {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${detail}`); }
};
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

const cats = [{ id: "animals", sort_order: 7 }, { id: "food", sort_order: 1 }, { id: "life", sort_order: 10 }, { id: "music", sort_order: 2 }];
const people = ["a", "b", "c", "d"].map((user_id) => ({ user_id }));
const ov = (ua, ub, cat, ca, cb, sa, sb, w) => ({ user_a: ua, user_b: ub, category_id: cat, concept_a: ca, concept_b: cb, stance_a: sa, stance_b: sb, similarity: 0.9, weight: w });
const facets = [
  { id: "f1", user_id: "a", category_id: "animals", concept: "cats", stance: "like" },
  { id: "f2", user_id: "b", category_id: "animals", concept: "felines", stance: "like" },
  { id: "f3", user_id: "c", category_id: "animals", concept: "cats", stance: "like" },
  { id: "f4", user_id: "a", category_id: "life", concept: "smoking", stance: "dealbreaker" },
  { id: "f5", user_id: "b", category_id: "life", concept: "smoking", stance: "dealbreaker" },
  { id: "f6", user_id: "c", category_id: "life", concept: "smoking", stance: "like" },
  { id: "f7", user_id: "d", category_id: "food", concept: "liver", stance: "dislike" },
  { id: "f8", user_id: "a", category_id: "music", concept: "techno", stance: "like" },
  { id: "f9", user_id: "b", category_id: "music", concept: "jazz", stance: "like" },
];
const overlaps = [
  ov("a", "b", "animals", "cats", "felines", "like", "like", 1),
  ov("a", "c", "animals", "cats", "cats", "like", "like", 1),
  ov("b", "c", "animals", "felines", "cats", "like", "like", 1),
  ov("a", "b", "life", "smoking", "smoking", "dealbreaker", "dealbreaker", 2),
  ov("a", "c", "life", "smoking", "smoking", "dealbreaker", "like", -2),
  ov("b", "c", "life", "smoking", "smoking", "dealbreaker", "like", -2),
];

const m = buildSky({ people, facets, overlaps, cats });

/* ---- clustering ------------------------------------------------------ */
check("matches chain into one interest per cluster", m.bodies.length === 2);
const cat = m.bodies.find((b) => b.cat === "animals");
check("cats + felines + cats is one interest of three people", cat.count === 3 && cat.members.map((x) => x.user).join() === "a,b,c");
check("the interest is labelled with the most common wording", cat.label === "cats");
check("everyone into it reads as 'with'", cat.tone === "with");
const smoke = m.bodies.find((b) => b.cat === "life");
check("some into it and some against reads as 'split'", smoke.tone === "split" && smoke.dealbreakers === 2);
check("nobody into it reads as 'against'",
  buildSky({ people, facets: [], overlaps: [ov("a", "b", "food", "liver", "liver", "dislike", "dealbreaker", 1.5)], cats }).bodies[0].tone === "against");
check("interests are ordered biggest first", m.bodies[0].count >= m.bodies[1].count);

/* ---- dust, friction, pair counts -------------------------------------- */
const dustIds = m.dust.map((d) => d.id).sort().join();
check("only unmatched concepts become dust", dustIds === "f7,f8,f9", dustIds);
check("friction is grouped per pair, not per concept", m.repels.length === 2 && m.repels.every((r) => r.n === 1));
check("friction pairs are the people who disagree", m.repels.map((r) => `${r.a}|${r.b}`).sort().join() === "a|c,b|c");
check("friction remembers what it is about", m.repels[0].concepts[0] === "smoking");
check("a and b share both things on the same side", shareOf(m, "a", "b").shared === 2 && shareOf(m, "b", "a").split === 0);
check("a and c share cats and split on smoking", shareOf(m, "a", "c").shared === 1 && shareOf(m, "a", "c").split === 1);
check("strangers share nothing", shareOf(m, "a", "d").shared === 0);
check("each person's size is how much they said", m.size.a === 3 && m.size.d === 1);
check("a match needs two different people, one person twice is dust",
  buildSky({ people, facets: [{ id: "x1", user_id: "a", category_id: "food", concept: "tea", stance: "like" }, { id: "x2", user_id: "a", category_id: "food", concept: "chai", stance: "like" }],
    overlaps: [ov("a", "a", "food", "tea", "chai", "like", "like", 1)], cats }).bodies.length === 0);
check("an empty group does not throw", buildSky({ people: [], facets: [], overlaps: [], cats: [] }).bodies.length === 0);
check("null rows do not throw", buildSky({ people, facets: null, overlaps: null, cats }).dust.length === 0);

/* ---- sizes and target distances ---------------------------------------- */
check("saying more makes a bigger bubble", radiusFor(20, 20) > radiusFor(5, 20) && radiusFor(5, 20) > radiusFor(0, 20));
check("bubbles stay between the floor and the cap", radiusFor(0, 10) === R_MIN && Math.abs(radiusFor(10, 10) - R_MAX) < 1e-9);
check("sharing more overlaps more", overlapFraction(8, 20, 20) > overlapFraction(3, 20, 20) && overlapFraction(3, 20, 20) > 0);
check("sharing nothing overlaps nothing", overlapFraction(0, 20, 20) === 0);
check("the group's closest pair keeps its raw share", Math.abs(overlapFraction(10, 20, 20, 10) - 10 / 30) < 1e-9);
check("a weaker pair is pushed further down than its raw share (contrast)", overlapFraction(5, 20, 20, 10) < (5 / 35) * 0.5);
check("even one shared thing makes two bubbles touch", overlapFraction(1, 30, 30, 20) >= 0.03);
check("strangers sit apart with clear air between", Math.abs(targetDistance(1, 1, 0, 5, 5) - (2 + GAP)) < 1e-9);
const dShared = targetDistance(1, 0.8, 5, 10, 10), dLess = targetDistance(1, 0.8, 2, 10, 10, 5);
check("a pair that shares sits closer than the sum of radii", dShared < 1.8 && dLess < 1.8 && dShared < dLess);
check("the lens area at the target matches the overlap fraction", (() => {
  const f = overlapFraction(5, 10, 10), d = targetDistance(1, 0.8, 5, 10, 10), lens = lensArea(1, 0.8, d);
  return Math.abs(lens / (Math.PI * (1 + 0.64) - lens) - f) < 1e-3;
})());

/* ---- the simulation --------------------------------------------------- */
// e and f share a lot, e and g a little, h shares nothing with anyone
const big = (() => {
  const ps = ["e", "f", "g", "h"].map((user_id) => ({ user_id }));
  const fs = [], os = [];
  let n = 0;
  const share = (u, v, k) => { for (let i = 0; i < k; i++) { const c = `${u}${v}${i}`; fs.push({ id: `x${n++}`, user_id: u, category_id: "food", concept: c, stance: "like" }, { id: `x${n++}`, user_id: v, category_id: "food", concept: c, stance: "like" }); os.push(ov(u, v, "food", c, c, "like", "like", 1)); } };
  share("e", "f", 8); share("e", "g", 2); share("f", "g", 1);
  for (let i = 0; i < 6; i++) fs.push({ id: `h${i}`, user_id: "h", category_id: "food", concept: `solo${i}`, stance: "like" });
  return buildSky({ people: ps, facets: fs, overlaps: os, cats });
})();
const S = solveSim(big);
check("every person is placed", ["e", "f", "g", "h"].every((id) => S.pos[id]?.length === 2));
check("the pair sharing most sits closest", dist(S.pos.e, S.pos.f) < dist(S.pos.e, S.pos.g));
check("people who share overlap", dist(S.pos.e, S.pos.f) < S.r.e + S.r.f && dist(S.pos.e, S.pos.g) < S.r.e + S.r.g);
check("someone who shares nothing doesn't overlap anyone",
  ["e", "f", "g"].every((id) => dist(S.pos.h, S.pos[id]) >= S.r.h + S.r[id] - 0.02),
  ["e", "f", "g"].map((id) => (dist(S.pos.h, S.pos[id]) - S.r.h - S.r[id]).toFixed(3)).join());
check("the strongest pair lands near its target", Math.abs(dist(S.pos.e, S.pos.f) - S.targets["e|f"].d) < 0.05,
  `${dist(S.pos.e, S.pos.f).toFixed(3)} vs ${S.targets["e|f"].d.toFixed(3)}`);
check("the simulation is deterministic", JSON.stringify(solveSim(big).pos) === JSON.stringify(S.pos));
const sim0 = makeSim(big, { spread: 1.9 });
check("people start apart, so the picture opens by pulling together",
  ["e", "f", "g", "h"].every((a) => ["e", "f", "g", "h"].every((b) => a === b || dist(sim0.pos[a], sim0.pos[b]) > sim0.r[a] + sim0.r[b])));
let moved = Infinity; const live = makeSim(big);
for (let i = 0; i < 600; i++) moved = stepSim(live, {});
check("without breathing it comes to rest", moved < 1e-4, String(moved));
const breathing = makeSim(big); for (let i = 0; i < 400; i++) stepSim(breathing, { t: i / 60, breathe: 0.03 });
const p0 = dist(breathing.pos.e, breathing.pos.f); for (let i = 400; i < 520; i++) stepSim(breathing, { t: i / 60, breathe: 0.03 });
check("with breathing, overlaps swell and shrink a little", Math.abs(dist(breathing.pos.e, breathing.pos.f) - p0) > 1e-4 && Math.abs(dist(breathing.pos.e, breathing.pos.f) - p0) < 0.2);
const F = solveSim(big, { focus: "g" });
check("in a viewpoint, the person in focus sits at the centre", Math.hypot(...F.pos.g) < 1e-6);
check("in a viewpoint, their overlaps hold", dist(F.pos.g, F.pos.e) < F.r.g + F.r.e);
check("an unknown focus behaves like the group view", JSON.stringify(solveSim(big, { focus: "zzz" }).pos) === JSON.stringify(S.pos));
const one = solveSim(buildSky({ people: [{ user_id: "solo" }], facets: [], overlaps: [], cats }));
check("one person alone sits in the middle", Math.hypot(...one.pos.solo) < 1e-9);
const B = bounds(S);
check("bounds contain every bubble", ["e", "f", "g", "h"].every((id) => S.pos[id][0] - S.r[id] >= B.x0 - 1e-9 && S.pos[id][0] + S.r[id] <= B.x1 + 1e-9));
check("outward points away from the group", (() => { const [ux, uy] = outward(S, "h"); const c = [0, 1].map((k) => ["e", "f", "g", "h"].reduce((s, id) => s + S.pos[id][k], 0) / 4); return ux * (S.pos.h[0] - c[0]) + uy * (S.pos.h[1] - c[1]) > 0; })());

/* ---- nodes and dust ------------------------------------------------------ */
const tri = solveSim(m);
const N = placeNodes(m, tri, null, 80);
const inside = (p, id, slack = 0.02) => dist(p, tri.pos[id]) <= tri.r[id] + slack;
check("a node sits inside every bubble of the people who share it", cat.members.every((x) => inside(N[cat.id], x.user)));
check("a node stays out of bubbles of people who don't share it", !inside(N[cat.id], "d", -0.01));
check("nodes keep their distance from each other", dist(N[cat.id], N[smoke.id]) >= NODE_GAP - 1e-3, dist(N[cat.id], N[smoke.id]).toFixed(3));
check("warm-starting keeps nodes where they were", (() => { const N2 = placeNodes(m, tri, N, 2); return dist(N2[cat.id], N[cat.id]) < 0.02; })());
const D = placeDust(m, tri);
check("each speck sits inside its owner's bubble", m.dust.every((d) => inside(D[d.id], d.user, 0)));
check("dust is deterministic", JSON.stringify(placeDust(m, tri)) === JSON.stringify(D));

/* ---- hit testing --------------------------------------------------------- */
const items = [
  { kind: "person", id: "p1", x: 100, y: 100, r: 80 },
  { kind: "person", id: "p2", x: 180, y: 100, r: 80 },
  { kind: "body", id: "n1", x: 140, y: 100, r: 5 },
  { kind: "name", id: "p1", x: 0, y: 0, w: 40, h: 20, r: 0 },
  { kind: "dust", id: "d1", x: 60, y: 60, r: 2 },
];
check("a tap near a node picks the node, even inside two bubbles", hitTest(items, 146, 104)?.id === "n1");
check("a node is easy to hit: 14px of slop", hitTest(items, 152, 100)?.id === "n1");
check("tapping a name picks that person", hitTest(items, 20, 10)?.kind === "name");
check("inside two bubbles, the nearer centre wins", hitTest(items, 110, 140)?.id === "p1" && hitTest(items, 175, 140)?.id === "p2");
check("dust is never a tap target", hitTest(items, 60, 60)?.kind !== "dust");
check("a tap in empty space hits nothing", hitTest(items, 400, 400) === null);
check("hash01 is stable and in range", hash01("x") === hash01("x") && hash01("x") >= 0 && hash01("x") < 1 && hash01("x") !== hash01("y"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
