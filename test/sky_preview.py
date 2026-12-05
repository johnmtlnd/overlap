"""Render the group sky with a realistic eight-person group and save screenshots.
   Not a test: a way to look at it.   python3 test/sky_preview.py <outdir>"""
import json, os, random, subprocess, sys, time, urllib.parse
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/shots"
os.makedirs(OUT, exist_ok=True)
PORT, SB = 8913, "https://mock.supabase.co"
BASE = f"http://localhost:{PORT}/"
ME = "u-me"
CATS = [{"id": f"cat-{s}", "slug": s, "label": l, "prompt": "", "sort_order": i} for i, (s, l) in enumerate(
    [("food", "Food & drink"), ("music", "Music"), ("screen", "Movies & shows"), ("weekends", "Weekends"), ("outdoors", "Outdoors & travel"),
     ("hobbies", "Hobbies"), ("animals", "Animals"), ("looks", "Colors & style"), ("social", "How you hang out"), ("life", "Life & values")])]
NAMES = ["Jon", "Biz", "Maya", "Theo", "Priya", "Sam", "Noor", "Lena"]
IDS = [ME, "u-biz", "u-maya", "u-theo", "u-priya", "u-sam", "u-noor", "u-lena"]
# (category, [wordings of one idea]) -- the wordings are what different people typed
IDEAS = [
 ("food", ["cilantro", "fresh herbs"]), ("food", ["spicy food", "hot sauce"]), ("food", ["coffee", "espresso"]), ("food", ["sushi"]), ("food", ["pasta", "noodles"]), ("food", ["olives"]),
 ("music", ["techno", "electronic music"]), ("music", ["jazz"]), ("music", ["live shows", "concerts"]), ("music", ["loud bars", "noisy pubs"]), ("music", ["vinyl"]),
 ("screen", ["horror movies"]), ("screen", ["documentaries"]), ("screen", ["reality tv"]), ("screen", ["anime"]),
 ("weekends", ["early mornings", "sunrise"]), ("weekends", ["staying in", "quiet nights"]), ("weekends", ["brunch"]), ("weekends", ["farmers markets"]),
 ("outdoors", ["hiking", "trails"]), ("outdoors", ["camping"]), ("outdoors", ["beach", "ocean"]), ("outdoors", ["road trips"]), ("outdoors", ["cities"]),
 ("hobbies", ["ceramics", "pottery"]), ("hobbies", ["board games"]), ("hobbies", ["running"]), ("hobbies", ["photography"]), ("hobbies", ["gardening"]),
 ("animals", ["cats", "felines"]), ("animals", ["dogs"]), ("animals", ["birds"]), ("animals", ["reptiles"]),
 ("looks", ["olive green", "olive drab"]), ("looks", ["black clothes"]), ("looks", ["vintage"]), ("looks", ["bold colors"]),
 ("social", ["small dinners"]), ("social", ["big parties"]), ("social", ["game nights"]), ("social", ["karaoke"]),
 ("life", ["smoking", "cigarettes"]), ("life", ["kids"]), ("life", ["vegetarian"]), ("life", ["religion"]), ("life", ["politics talk"]),
]
random.seed(7)
facets, rows, uid_n = [], [], 0
holders = {}
for k, (cat, words) in enumerate(IDEAS):
    # popularity: a few ideas almost everyone has, most have a few, some have one
    pop = random.choice([1, 1, 2, 2, 2, 3, 3, 4, 5, 6, 8]) if k % 7 else 8
    who = random.sample(IDS, min(pop, len(IDS)))
    holders[k] = []
    for u in who:
        stance = random.choices(["like", "dislike", "dealbreaker"], [0.7, 0.2, 0.1])[0]
        w = random.choice(words)
        uid_n += 1
        facets.append({"id": f"f{uid_n}", "user_id": u, "category_id": f"cat-{cat}", "submission_id": f"s{uid_n}", "concept": w, "stance": stance})
        holders[k].append((u, w, stance))
W = {("like", "like"): 1, ("dislike", "dislike"): 1, ("dealbreaker", "dealbreaker"): 2, ("dislike", "dealbreaker"): 1.5, ("dealbreaker", "dislike"): 1.5,
     ("like", "dislike"): -1, ("dislike", "like"): -1, ("like", "dealbreaker"): -2, ("dealbreaker", "like"): -2}
net = {}
for k, hs in holders.items():
    cat = IDEAS[k][0]
    for i in range(len(hs)):
        for j in range(i + 1, len(hs)):
            (ua, wa, sa), (ub, wb, sb) = hs[i], hs[j]
            if ua > ub: ua, wa, sa, ub, wb, sb = ub, wb, sb, ua, wa, sa
            wt = W[(sa, sb)]
            rows.append({"user_a": ua, "user_b": ub, "category_id": f"cat-{cat}", "concept_a": wa, "concept_b": wb, "stance_a": sa, "stance_b": sb, "similarity": 0.9, "weight": wt})
            net[(ua, ub)] = net.get((ua, ub), 0) + wt * 0.9
cnt = {u: sum(1 for f in facets if f["user_id"] == u) for u in IDS}
compat = []
for i, a in enumerate(IDS):
    for b in IDS[i + 1:]:
        x, y = (a, b) if a < b else (b, a)
        n_ = net.get((x, y), 0)
        compat.append({"user_a": x, "user_b": y, "n_a": cnt[x], "n_b": cnt[y], "matches": sum(1 for r in rows if (r["user_a"], r["user_b"]) == (x, y) and r["weight"] > 0),
                       "shared_dealbreakers": 0, "friction": sum(1 for r in rows if (r["user_a"], r["user_b"]) == (x, y) and r["weight"] < 0),
                       "net": round(n_, 2), "score": int(max(0, min(100, round(100 * n_ / max(1, min(cnt[x], cnt[y]))))))})
people = [{"user_id": u, "role": "member", "display_name": n} for u, n in zip(IDS, NAMES)]
print("facets", len(facets), "overlap rows", len(rows), "scores", sorted(c["score"] for c in compat)[:3], "...", sorted(c["score"] for c in compat)[-3:])

def handler(route):
    req = route.request; u = urllib.parse.urlparse(req.url); p = u.path.replace("/rest/v1/", "")
    q = urllib.parse.parse_qs(u.query)
    def ok(d, s=200): route.fulfill(status=s, content_type="application/json", body=json.dumps(d), headers={"access-control-allow-origin": "*"})
    if req.method == "OPTIONS": return route.fulfill(status=204, headers={"access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*"})
    if u.path == "/auth/v1/user": return ok({"id": ME, "email": "jon@example.com"})
    if p == "categories": return ok(CATS)
    if p == "groups": return ok([{"id": "g1", "name": "Friday people", "created_at": "2026-12-01T00:00:00Z"}])
    if p == "group_people": return ok(people)
    if p == "rpc/group_compat": return ok(compat)
    if p == "rpc/pair_overlaps": return ok(rows)
    if p == "group_invites": return ok([{"code": "ABCDEF123456", "expires_at": "2099-01-01T00:00:00Z", "revoked": False}])
    if p == "facets": return ok(facets)
    if p == "profiles": return ok([{"id": ME, "display_name": "Jon"}])
    return ok([])

SESSION = json.dumps({"access_token": "t", "refresh_token": "r", "expires_at": 4102444800000, "user": {"id": ME, "email": "jon@example.com"}})
server = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
try:
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        def page(scheme, w=390, h=844):
            ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=2, is_mobile=w < 600, has_touch=w < 600, color_scheme=scheme)
            ctx.route("**/config.js", lambda r: r.fulfill(content_type="text/javascript", body=f'export const CONFIG = {{ NAME: "Overlap", SUPABASE_URL: "{SB}", SUPABASE_ANON_KEY: "anon" }};'))
            ctx.route(f"{SB}/**", handler)
            ctx.add_init_script(f"localStorage.setItem('overlap.session', {json.dumps(SESSION)});")
            pg = ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
            pg.goto(BASE + "#/g/g1"); pg.wait_for_selector("canvas#sky"); pg.wait_for_timeout(1800)
            return pg, errs
        for scheme in ("light", "dark"):
            pg, errs = page(scheme)
            pg.screenshot(path=f"{OUT}/{scheme}-1-rest.png"); print("group-view fit", pg.evaluate("[document.querySelector('#sky').__sky.fit, document.querySelector('#sky').__sky.to.extent]"))
            pg.evaluate("document.querySelector('#sky').__sky.cam.yaw += 1.1; document.querySelector('#sky').__sky.cam.pitch = 0.6"); pg.wait_for_timeout(300)
            pg.screenshot(path=f"{OUT}/{scheme}-2-rotated.png")
            if scheme == "light":
                big = max(pg.evaluate("document.querySelector('#sky').__items()"), key=lambda i: i["r"] if i["kind"] == "body" else 0)
                pg.touchscreen.tap(big["x"], big["y"]); pg.wait_for_timeout(1200); pg.screenshot(path=f"{OUT}/{scheme}-3-body.png")
                pg.touchscreen.tap(6, 330); pg.wait_for_timeout(300)
                pg.click("#seg button[data-mode=you]"); pg.wait_for_timeout(1500); pg.screenshot(path=f"{OUT}/{scheme}-4-you.png"); print("you-view fit", pg.evaluate("[document.querySelector('#sky').__sky.fit, document.querySelector('#sky').__sky.to.extent, document.querySelector('#sky').__sky.cam.zoom]"))
            print(scheme, "errors:", errs)
        pg, errs = page("light", 1100, 800)
        pg.screenshot(path=f"{OUT}/desktop.png")
        b.close()
finally:
    server.terminate()
