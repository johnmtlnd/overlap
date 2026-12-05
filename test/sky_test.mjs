// The picture's model: clustering, sizes, layout, camera, hit-testing. Pure, no DOM.
//   node test/sky_test.mjs
import { buildSky, layoutSky, dustPosition, bodyRadius, project, hitTest, makeCamera, hash01, SPREAD } from "../sky.js";
import { scoreToDistance } from "../geometry.js";

let passed = 0, failed = 0;
const check = (name, cond, detail = "") => {
  if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${detail}`); }
};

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
const score = (x, y) => ({ "a|b": 80, "a|c": 55, "b|c": 55, "a|d": 0, "b|d": 0, "c|d": 0 })[x < y ? `${x}|${y}` : `${y}|${x}`] ?? 0;

const m = buildSky({ people, facets, overlaps, cats });

/* ---- clustering ------------------------------------------------------ */
check("matches chain into one body per interest", m.bodies.length === 2);
const cat = m.bodies.find((b) => b.cat === "animals");
check("cats + felines + cats is one body of three people", cat.count === 3 && cat.members.map((x) => x.user).join() === "a,b,c");
check("the body is labelled with the most common wording", cat.label === "cats");
check("a body with all likes has a solid rim", cat.rim === "solid");
const smoke = m.bodies.find((b) => b.cat === "life");
check("two shared dealbreakers earn the double rim", smoke.rim === "double");
check("a body where people disagree is flagged as friction", smoke.friction === true && cat.friction === false);
check("bodies are ordered biggest first", m.bodies[0].count >= m.bodies[1].count);

/* ---- dust, repel ------------------------------------------------------ */
const dustIds = m.dust.map((d) => d.id).sort().join();
check("only unmatched concepts become dust", dustIds === "f7,f8,f9", dustIds);
check("matched concepts never appear as dust", !m.dust.some((d) => ["f1", "f2", "f4"].includes(d.id)));
check("friction becomes one repel line per pair, not per concept", m.repels.length === 2 && m.repels.every((r) => r.n === 1));
check("repel pairs are the people who disagree", m.repels.map((r) => `${r.a}|${r.b}`).sort().join() === "a|c,b|c");
check("the repel line remembers what it is about", m.repels[0].concepts[0] === "smoking");

check("a body needs two different people, one person twice is dust",
  buildSky({ people, facets: [{ id: "x1", user_id: "a", category_id: "food", concept: "tea", stance: "like" }, { id: "x2", user_id: "a", category_id: "food", concept: "chai", stance: "like" }],
    overlaps: [ov("a", "a", "food", "tea", "chai", "like", "like", 1)], cats }).bodies.length === 0);

check("an empty group does not throw", buildSky({ people: [], facets: [], overlaps: [], cats: [] }).bodies.length === 0);
check("null rows do not throw", buildSky({ people, facets: null, overlaps: null, cats }).dust.length === 0);

/* ---- layout ---------------------------------------------------------- */
const L = layoutSky(m, { score });
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
check("every person is placed", people.every((p) => L.people[p.user_id]?.length === 3));
check("closer scores sit closer (a-b 80 vs a-d 0)", dist(L.people.a, L.people.b) < dist(L.people.a, L.people.d));
check("layout is deterministic", JSON.stringify(layoutSky(m, { score })) === JSON.stringify(L));

const bs = Object.entries(L.bodies);
let minGap = Infinity;
for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++)
  minGap = Math.min(minGap, dist(bs[i][1].p, bs[j][1].p) - bs[i][1].r - bs[j][1].r);
check("bodies never overlap each other", minGap >= -0.005, String(minGap));
let starGap = Infinity;
for (const [, b] of bs) for (const p of Object.values(L.people)) starGap = Math.min(starGap, dist(b.p, p) - b.r);
check("bodies keep clear of the stars", starGap >= 0.03, String(starGap));

check("bigger sharing means a bigger body (area follows count)", bodyRadius(4, 4) > bodyRadius(3, 4) && bodyRadius(3, 4) > bodyRadius(2, 4));
check("a body everyone shares has well over twice the radius of one a quarter share", bodyRadius(8, 8) / bodyRadius(2, 8) > 2.5, String(bodyRadius(8, 8) / bodyRadius(2, 8)));
check("a two-person group is not swamped by its biggest body", bodyRadius(2, 2) < 0.3);
const catZ = (id) => L.bodies[m.bodies.find((b) => b.cat === id).id].p[2];
check("categories sit on different depth layers (animals vs life)", Math.abs(catZ("animals") - catZ("life")) > 0.05);

/* ---- focus view ------------------------------------------------------ */
const F = layoutSky(m, { focus: "a", score });
check("the focus person sits at the origin", F.people.a.every((v) => v === 0));
check("orbit radius is exactly the score distance", Math.abs(Math.hypot(...F.people.b) - scoreToDistance(80) * SPREAD) < 1e-9
  && Math.abs(Math.hypot(...F.people.d) - scoreToDistance(0) * SPREAD) < 1e-9);
check("a better match orbits closer", Math.hypot(...F.people.b) < Math.hypot(...F.people.c) && Math.hypot(...F.people.c) < Math.hypot(...F.people.d));
check("the rings sit where the orbits are", Math.abs(F.rings[0].r - scoreToDistance(75) * SPREAD) < 1e-9);
check("focus view has labelled rings", F.rings.length === 3 && F.rings[0].label === "75%" && F.rings[0].r < F.rings[2].r);
check("the layout reports how far it reaches, for auto-fit", L.extent > 0.5 && F.extent > 0.5 && Object.values(L.people).every((p) => Math.hypot(...p) <= L.extent));
check("an unknown focus falls back to the group view", layoutSky(m, { focus: "zzz", score }).focus === null);
check("the focus view's camera target is the origin", F.center.every((v) => v === 0));

check("coincident people are fanned out, not stacked",
  (() => { const s = () => 100; const mm = buildSky({ people, facets: [], overlaps: [], cats }); const l = layoutSky(mm, { focus: "a", score: s });
           return dist(l.people.b, l.people.c) > 0.001; })());

check("one person alone still lays out", layoutSky(buildSky({ people: [people[0]], facets: [], overlaps: [], cats }), { score }).people.a.length === 3);

/* ---- dust motion ------------------------------------------------------ */
const d0 = dustPosition(m.dust[0], [1, 1, 1], 0), d1 = dustPosition(m.dust[0], [1, 1, 1], 5);
check("dust stays within a short orbit of its owner", [d0, d1].every((p) => dist(p, [1, 1, 1]) < 0.32));
check("dust actually moves over time", dist(d0, d1) > 1e-4);
check("dust is deterministic for a given moment", JSON.stringify(dustPosition(m.dust[0], [0, 0, 0], 3)) === JSON.stringify(dustPosition(m.dust[0], [0, 0, 0], 3)));

/* ---- camera ------------------------------------------------------------ */
const vp = { cx: 200, cy: 300, f: 400 }, cam = makeCamera();
const c0 = project([0, 0, 0], { ...cam, target: [0, 0, 0] }, vp);
check("the target projects to the centre of the viewport", Math.abs(c0.x - 200) < 1e-9 && Math.abs(c0.y - 300) < 1e-9);
const near = project([0, 0, 0.8], { ...cam, yaw: 0, pitch: 0 }, vp), far = project([0, 0, -0.8], { ...cam, yaw: 0, pitch: 0 }, vp);
check("nearer things project larger (perspective)", near.s > far.s && near.depth > far.depth);
check("zoom scales the picture", project([0.5, 0, 0], { ...cam, zoom: 2, yaw: 0, pitch: 0 }, vp).x - 200 > 2 * (project([0.5, 0, 0], { ...cam, zoom: 1, yaw: 0, pitch: 0 }, vp).x - 200) * 0.99);
check("things behind the lens are dropped", project([0, 0, 50], { ...cam, yaw: 0, pitch: 0 }, vp) === null);
const yawed = project([1, 0, 0], { ...cam, yaw: Math.PI / 2, pitch: 0 }, vp);
check("rotating by 90 degrees swings the x axis into depth", Math.abs(yawed.x - 200) < 1e-6 && Math.abs(Math.abs(yawed.depth) - 1) < 1e-6);

/* ---- hit testing --------------------------------------------------------- */
const items = [
  { kind: "body", id: "big", x: 100, y: 100, r: 50, depth: 0 },
  { kind: "body", id: "front", x: 110, y: 100, r: 30, depth: 1 },
  { kind: "person", id: "p", x: 105, y: 102, r: 4, depth: -1 },
];
check("tapping near a star picks the person even when bodies are in front", hitTest(items, 105, 103)?.id === "p");
check("among overlapping bodies the front one wins", hitTest(items, 125, 100)?.id === "front");
check("a tap in empty space hits nothing", hitTest(items, 400, 400) === null);
check("a star is easy to hit: 20px of slop", hitTest(items, 105 + 18, 102)?.id === "p");
check("hash01 is stable and in range", hash01("x") === hash01("x") && hash01("x") >= 0 && hash01("x") < 1 && hash01("x") !== hash01("y"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
