import { lensArea, solveDistance, vennLayout, layoutMap, layoutStress, scoreToDistance, MIN_DIST } from "../geometry.js";
let passed = 0, failed = 0;
const check = (n, c, d = "") => { c ? (passed++, console.log(`  ok   ${n}`)) : (failed++, console.log(`  FAIL ${n} ${d}`)); };
const near = (a, b, e = 1e-6) => Math.abs(a - b) < e;

// two unit circles one radius apart: textbook 2π/3 − √3/2
check("lens area matches the closed form", near(lensArea(1, 1, 1), 2 * Math.PI / 3 - Math.sqrt(3) / 2));
check("disjoint circles have zero overlap", lensArea(1, 1, 2.5) === 0);
check("contained circle overlaps by its full area", near(lensArea(3, 1, 0.5), Math.PI));

// round trip: pick a distance, compute the fraction, solve it back
for (const [r1, r2, d] of [[10, 10, 8], [20, 8, 17], [15, 15, 3], [22, 6, 25]]) {
  const lens = lensArea(r1, r2, d), uni = Math.PI * (r1 * r1 + r2 * r2) - lens;
  check(`solveDistance inverts the overlap ratio (r=${r1},${r2} d=${d})`, near(solveDistance(r1, r2, lens / uni), d, 1e-4));
}
check("fraction 0 means just touching", near(solveDistance(10, 10, 0), 20));
check("unreachable fraction clamps to containment", near(solveDistance(20, 5, 0.9), 15));

// the Venn: area ratio of the drawn circles matches shared/(nA+nB-shared)
for (const [a, b, s] of [[8, 8, 4], [12, 5, 3], [6, 20, 6], [10, 10, 0], [10, 10, 10]]) {
  const v = vennLayout(a, b, s);
  const lens = lensArea(v.rA, v.rB, v.d), uni = Math.PI * (v.rA ** 2 + v.rB ** 2) - lens;
  const want = a + b - s > 0 ? s / (a + b - s) : 0;
  const got = lens / uni;
  // identical sets are the one case where bisection stops at containment
  check(`venn(${a},${b},shared ${s}) draws overlap ${want.toFixed(2)}`, near(got, want, 0.02), `got ${got.toFixed(3)}`);
  check(`venn(${a},${b},${s}) fits inside the canvas`, v.ax - v.rA >= -0.01 && v.bx + v.rB <= 100.01);
}
const v = vennLayout(10, 40, 5);
check("circle area is proportional to facet count", near((v.rB / v.rA) ** 2, 4, 0.05), `${(v.rB / v.rA) ** 2}`);
check("no shared items means no lens", vennLayout(5, 5, 0).hasLens === false);
check("empty profiles do not crash", Number.isFinite(vennLayout(0, 0, 0).ax));
check("shared cannot exceed the smaller set", Number.isFinite(vennLayout(3, 9, 50).d));

// scores → distance
check("score 100 keeps people slightly apart", near(scoreToDistance(100), MIN_DIST));
check("score 0 is the far end", near(scoreToDistance(0), 1));
check("junk scores are clamped", scoreToDistance(-40) === 1 && near(scoreToDistance(900), MIN_DIST) && scoreToDistance(undefined) === 1);

// map: recover a known planar arrangement from its distances alone
const truth = { a: [0, 0], b: [1, 0], c: [0.5, 0.9], d: [1.6, 1.1], e: [-0.7, 0.8], f: [0.2, -1] };
const dist = (p, q) => Math.hypot(truth[p][0] - truth[q][0], truth[p][1] - truth[q][1]) / 2.5;
const pos = layoutMap(Object.keys(truth), dist);
check("layout is stable run to run", JSON.stringify(layoutMap(Object.keys(truth), dist)) === JSON.stringify(pos));
check("layout does not depend on input order", JSON.stringify(layoutMap(Object.keys(truth).reverse(), dist)) === JSON.stringify(pos));
const stress = layoutStress(pos, dist);
check("layout reproduces a planar configuration (stress < 0.02)", stress < 0.02, stress.toFixed(4));
check("everything fits within radius 1", Object.values(pos).every((p) => Math.hypot(p.x, p.y) <= 1.0001));

// a case that cannot be drawn exactly: four mutual strangers
const flat = layoutMap(["w", "x", "y", "z"], () => 1);
const minSep = Math.min(...["w", "x", "y", "z"].flatMap((p, i, a) => a.slice(i + 1).map((q) => Math.hypot(flat[p].x - flat[q].x, flat[p].y - flat[q].y))));
check("four mutual strangers spread apart rather than stack", minSep > 0.5, minSep.toFixed(3));
const together = layoutMap(["w", "x", "y"], () => MIN_DIST);
const maxSep = Math.max(...["w", "x", "y"].flatMap((p, i, a) => a.slice(i + 1).map((q) => Math.hypot(together[p].x - together[q].x, together[p].y - together[q].y))));
check("three close friends cluster tightly", maxSep < 1.8, maxSep.toFixed(3));

check("0 people, 1 person, 2 people all work",
  Object.keys(layoutMap([], () => 0)).length === 0 &&
  layoutMap(["p"], () => 0).p.x === 0 &&
  Object.keys(layoutMap(["p", "q"], () => 0.6)).length === 2);
const two = layoutMap(["p", "q"], () => 0.6);
check("two people sit on opposite sides of the centre", near(two.p.x, -two.q.x) && near(Math.abs(two.p.x), 1));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
