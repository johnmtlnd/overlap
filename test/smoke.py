#!/usr/bin/env python3
"""
Browser smoke test at phone width. Supabase is replaced by an in-memory
mock, so this needs nothing but the files in this folder.

    pip install playwright && playwright install chromium
    python3 test/smoke.py [--shots DIR]

It checks behaviour and layout, not taste. The screenshots it can save
(--shots) are for a human to look at.
"""
import json, os, re, subprocess, sys, time, urllib.parse
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8897
BASE = f"http://localhost:{PORT}/"
SB = "https://mock.supabase.co"
SHOTS = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None

passed = failed = 0
def check(name, cond, detail=""):
    global passed, failed
    if cond: passed += 1; print(f"  ok   {name}")
    else: failed += 1; print(f"  FAIL {name} {detail}")

# ---------------------------------------------------------------- mock backend
ME = "u-me"
CATS = [{"id": f"cat-{s}", "slug": s, "label": l, "prompt": f"Prompt for {l}", "sort_order": i}
        for i, (s, l) in enumerate([("food", "Food & drink"), ("music", "Music"), ("screen", "Movies & shows"),
            ("weekends", "Weekends"), ("outdoors", "Outdoors & travel"), ("hobbies", "Hobbies & obsessions"),
            ("animals", "Animals"), ("looks", "Colors & style"), ("social", "How you hang out"), ("life", "Life & values")])]
XSS_NAME = '<img src=x onerror="window.__xss=1">Mallory'

def fresh():
    return {
        "groups": [{"id": "g1", "name": "Friday people", "created_at": "2026-12-01T00:00:00Z"}],
        "people": [
            {"group_id": "g1", "user_id": ME, "role": "owner", "display_name": "Jon"},
            {"group_id": "g1", "user_id": "u-alice", "role": "member", "display_name": "Alice"},
            {"group_id": "g1", "user_id": "u-ben", "role": "member", "display_name": "Ben"},
            {"group_id": "g1", "user_id": "u-cara", "role": "member", "display_name": XSS_NAME},
        ],
        "facets": [
            *[{"id": f"f-me-{i}", "user_id": ME, "category_id": c, "submission_id": f"s-me-{i}", "concept": t, "stance": st}
              for i, (c, t, st) in enumerate([("cat-animals", "cats", "like"), ("cat-life", "smoking", "dealbreaker"),
                                              ("cat-music", "techno", "like"), ("cat-outdoors", "hiking", "like")])],
            *[{"id": f"f-al-{i}", "user_id": "u-alice", "category_id": c, "submission_id": f"s-al-{i}", "concept": t, "stance": st}
              for i, (c, t, st) in enumerate([("cat-animals", "felines", "like"), ("cat-life", "smoking", "dealbreaker"),
                                              ("cat-music", "techno", "dislike"), ("cat-outdoors", "hiking", "like"),
                                              ("cat-food", "<script>window.__xss=2</script>", "like")])],
            {"id": "f-b-0", "user_id": "u-ben", "category_id": "cat-animals", "submission_id": "s-b-0", "concept": "dogs", "stance": "like"},
            {"id": "f-c-0", "user_id": "u-cara", "category_id": "cat-life", "submission_id": "s-c-0", "concept": "smoking", "stance": "like"},
        ],
        "compat": [
            {"user_a": "u-alice", "user_b": "u-ben", "n_a": 5, "n_b": 1, "matches": 0, "shared_dealbreakers": 0, "friction": 0, "net": 0, "score": 0},
            {"user_a": "u-alice", "user_b": "u-cara", "n_a": 5, "n_b": 1, "matches": 0, "shared_dealbreakers": 0, "friction": 1, "net": 0, "score": 0},
            {"user_a": "u-ben", "user_b": "u-cara", "n_a": 1, "n_b": 1, "matches": 0, "shared_dealbreakers": 0, "friction": 0, "net": 0, "score": 0},
            {"user_a": ME, "user_b": "u-alice", "n_a": 4, "n_b": 5, "matches": 3, "shared_dealbreakers": 1, "friction": 1, "net": 2.8, "score": 70},
            {"user_a": ME, "user_b": "u-ben", "n_a": 4, "n_b": 1, "matches": 0, "shared_dealbreakers": 0, "friction": 0, "net": 0, "score": 0},
            {"user_a": ME, "user_b": "u-cara", "n_a": 4, "n_b": 1, "matches": 0, "shared_dealbreakers": 0, "friction": 1, "net": -2, "score": 0},
        ],
        "overlaps": [
            {"user_a": ME, "user_b": "u-alice", "category_id": "cat-animals", "concept_a": "cats", "concept_b": "felines", "stance_a": "like", "stance_b": "like", "similarity": 0.8, "weight": 1},
            {"user_a": ME, "user_b": "u-alice", "category_id": "cat-life", "concept_a": "smoking", "concept_b": "smoking", "stance_a": "dealbreaker", "stance_b": "dealbreaker", "similarity": 1, "weight": 2},
            {"user_a": ME, "user_b": "u-alice", "category_id": "cat-outdoors", "concept_a": "hiking", "concept_b": "hiking", "stance_a": "like", "stance_b": "like", "similarity": 1, "weight": 1},
            {"user_a": ME, "user_b": "u-alice", "category_id": "cat-music", "concept_a": "techno", "concept_b": "techno", "stance_a": "like", "stance_b": "dislike", "similarity": 1, "weight": -1},
            {"user_a": ME, "user_b": "u-cara", "category_id": "cat-life", "concept_a": "smoking", "concept_b": "smoking", "stance_a": "dealbreaker", "stance_b": "like", "similarity": 1, "weight": -2},
        ],
        "invites": [{"code": "ABCDEF123456", "expires_at": "2099-01-01T00:00:00Z", "revoked": False}],
        "submissions": [], "profile": {"id": ME, "display_name": "Jon"},
        "calls": [], "ingest_fail": False,
    }
D = fresh()

def handler(route):
    # An exception inside a route handler leaves the request hanging forever and the
    # test just times out. Turn it into a loud 500 with the traceback instead.
    try:
        _handler(route)
    except Exception:
        import traceback; traceback.print_exc()
        route.fulfill(status=500, body="mock handler crashed")

def _handler(route):
    req = route.request
    u = urllib.parse.urlparse(req.url)
    path, q = u.path, urllib.parse.parse_qs(u.query)
    body = None
    if req.post_data:
        try: body = json.loads(req.post_data)
        except Exception: body = None
    D["calls"].append((req.method, path, body, u.query))
    def ok(data, status=200): route.fulfill(status=status, content_type="application/json", body=json.dumps(data),
                                            headers={"access-control-allow-origin": "*"})
    if req.method == "OPTIONS":
        return route.fulfill(status=204, headers={"access-control-allow-origin": "*", "access-control-allow-headers": "*",
                                                  "access-control-allow-methods": "*"})
    if path == "/auth/v1/user": return ok({"id": ME, "email": "jon@example.com"})
    if path == "/auth/v1/otp": return ok({})
    p = path.replace("/rest/v1/", "")
    if p == "categories": return ok(CATS)
    if p == "groups": return ok(D["groups"])
    if p == "group_people": return ok(D["people"])
    if p == "rpc/group_compat": return ok(D["compat"])
    if p == "rpc/pair_overlaps": return ok(D["overlaps"])
    if p == "group_invites": return ok(D["invites"])
    if p == "rpc/new_invite": return ok("NEWCODE00001")
    if p == "rpc/create_group":
        D["groups"].insert(0, {"id": "g-new", "name": body["p_name"], "created_at": "2026-12-05T00:00:00Z"})
        D["people"].append({"group_id": "g-new", "user_id": ME, "role": "owner", "display_name": "Jon"})
        return ok([{"out_group": "g-new", "out_code": "FRESHCODE123"}])
    if p == "rpc/join_group":
        if body["p_code"] == "BADCODE": return ok({"message": "That code is invalid or has expired."}, 400)
        return ok("g1")
    if p == "facets":
        m = re.search(r"in\.\((.*)\)", q.get("user_id", [""])[0])
        ids = urllib.parse.unquote(m.group(1)).split(",") if m else []
        mine = q.get("user_id", [""])[0].startswith("eq.")
        return ok([f for f in D["facets"] if (f["user_id"] in ids)])
    if p == "profiles":
        if req.method == "PATCH": D["profile"]["display_name"] = body["display_name"]; return ok(None, 204)
        return ok([D["profile"]])
    if p == "submissions":
        if req.method == "GET":
            cid = q.get("client_id", [None])[0]
            if cid: return ok([s for s in D["submissions"] if s["client_id"] == cid.replace("eq.", "")])
            return ok(list(reversed(D["submissions"])))
        if req.method == "POST":
            if any(s["client_id"] == body["client_id"] for s in D["submissions"]): return ok([])
            s = {**body, "id": f"s{len(D['submissions'])+1}", "status": "pending", "error": None, "created_at": "now"}
            D["submissions"].append(s); return ok([s], 201)
        if req.method == "DELETE":
            sid = q.get("id", [""])[0].replace("eq.", "")
            D["submissions"] = [s for s in D["submissions"] if s["id"] != sid]
            D["facets"] = [f for f in D["facets"] if f["submission_id"] != sid]
            return ok(None, 204)
    if path == "/functions/v1/ingest":
        sid = body["submission_id"]
        s = next(x for x in D["submissions"] if x["id"] == sid)
        if D["ingest_fail"]:
            s["status"] = "failed"; s["error"] = "Couldn't find anything to compare in that. Try naming the thing itself."
            return ok({"error": s["error"]}, 422)
        time.sleep(0.4)
        s["status"] = "done"
        D["facets"].append({"id": f"f-{sid}", "user_id": ME, "category_id": s["category_id"], "submission_id": sid,
                            "concept": s["raw_text"].split()[-1].lower(), "stance": s["stance"]})
        return ok({"ok": True})
    return ok({"message": f"unmocked {req.method} {path}"}, 404)

CONFIG_JS = f'export const CONFIG = {{ NAME: "Overlap", SUPABASE_URL: "{SB}", SUPABASE_ANON_KEY: "anon" }};'
SESSION = json.dumps({"access_token": "t", "refresh_token": "r", "expires_at": 4102444800000,
                      "user": {"id": ME, "email": "jon@example.com"}})

def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, f"{name}.png"), full_page=True)

def no_hscroll(page):
    # Compare against the fixed 390px viewport we asked for. On emulated mobile the layout
    # viewport grows to fit overflowing content, so innerWidth would grow with it and hide the bug.
    return page.evaluate("Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) <= 391")

def new_page(browser, signed_in=True, url=BASE):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2 if SHOTS else 1,
                              is_mobile=True, has_touch=True)
    ctx.route("**/config.js", lambda r: r.fulfill(content_type="text/javascript", body=CONFIG_JS))
    ctx.route(f"{SB}/**", handler)
    if signed_in: ctx.add_init_script(f"localStorage.setItem('overlap.session', {json.dumps(SESSION)});")
    pg = ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "mock" not in m.text and "404" not in m.text and "status of 422" not in m.text else None)  # 422 is the failure case we trigger on purpose
    pg.goto(url)
    return pg, ctx, errs

# ---------------------------------------------------------------- run
server = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT)], cwd=ROOT,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch()

        # ---- signed out ----------------------------------------------------
        pg, ctx, errs = new_page(browser, signed_in=False)
        pg.wait_for_selector("form#f")
        check("signed-out visitors get the email form", pg.locator("input[type=email]").is_visible())
        shot(pg, "01-signin")
        pg.fill("input[type=email]", "jon@example.com"); pg.click("button[type=submit]")
        pg.wait_for_selector("text=Check your inbox")
        check("sending the link says so", True)
        check("sign-in page has no horizontal scroll", no_hscroll(pg))
        check("no script errors on sign-in", not errs, str(errs))
        ctx.close()

        # ---- invite link while signed out is remembered across the sign-in --------
        pg, ctx, errs = new_page(browser, signed_in=False, url=BASE + "?join=ABCDEF123456")
        pg.wait_for_selector("form#f")
        check("invite code is parked locally", pg.evaluate("localStorage.getItem('overlap.join')") == "ABCDEF123456")
        check("invite code is scrubbed from the address bar", "join=" not in pg.url)
        check("sign-in page acknowledges the invite", pg.locator("text=invited to a group").count() == 1)
        ctx.close()

        # ---- home -------------------------------------------------------------
        D = fresh()
        pg, ctx, errs = new_page(browser)
        pg.wait_for_selector("text=Your groups")
        check("home lists the group", pg.locator("a:has-text('Friday people')").count() == 1)
        shot(pg, "02-home")
        pg.fill("#create input[name=name]", "Hike crew"); pg.click("#create button")
        pg.wait_for_selector("text=Invite someone")
        check("creating a group lands in it with an invite ready", "g-new" in pg.url and pg.locator(".code").inner_text() == "ABCDEF123456")
        # the invite link must be visible, selectable, and copyable
        link_val = pg.input_value("#linkfield")
        check("invite link is shown in a read-only field", link_val.endswith("?join=ABCDEF123456") and pg.get_attribute("#linkfield", "readonly") is not None, link_val)
        check("the copy button is always present", pg.locator("#copy").inner_text() == "Copy link")
        ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=BASE.split("#")[0].rstrip("/"))
        pg.click("#copy"); pg.wait_for_selector("#toast.show")
        check("tapping Copy link puts the link on the clipboard", pg.evaluate("navigator.clipboard.readText()") == link_val)
        check("and says so", "copied" in pg.inner_text("#toast").lower())
        # when the clipboard API is refused, the old select-and-copy path still runs
        pg.evaluate("window.__copied = 0; document.execCommand = (c) => { window.__copied++; return true; }; Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) }, configurable: true });")
        pg.click("#copy"); pg.wait_for_timeout(300)
        check("a refused clipboard falls back to select-and-copy", pg.evaluate("window.__copied") == 1)
        pg.goto(BASE + "#/")
        pg.fill("#join input[name=code]", "BADCODE"); pg.click("#join button")
        pg.wait_for_function("document.querySelector('#toast').textContent.includes('invalid')")
        check("a bad join code shows the server's plain-English message", "invalid or has expired" in pg.inner_text("#toast"))
        pg.fill("#join input[name=code]", "abcdef123456"); pg.click("#join button")
        pg.wait_for_url(re.compile(r"#/g/g1"))
        check("a good code joins and navigates", True)
        check("join_group was sent the code as typed", any(c[1].endswith("join_group") and c[2]["p_code"] == "abcdef123456" for c in D["calls"]))
        ctx.close()

        # ---- invite link while signed in -------------------------------------
        D = fresh()
        pg, ctx, errs = new_page(browser, url=BASE + "?join=ABCDEF123456")
        pg.wait_for_url(re.compile(r"#/g/g1"))
        check("signed-in invite link joins straight away and cleans the URL", "join=" not in pg.url)
        ctx.close()

        # ---- the sky --------------------------------------------------------------
        D = fresh()
        pg, ctx, errs = new_page(browser, url=BASE + "#/g/g1")
        pg.wait_for_selector("canvas#sky")
        pg.wait_for_function("document.querySelector('#sky').__items && document.querySelector('#sky').__items().length > 0")
        pg.wait_for_timeout(1500)       # let the entrance animation finish
        items = lambda: pg.evaluate("document.querySelector('#sky').__items()")
        kinds = lambda k: [i for i in items() if i["kind"] == k]
        check("the sky draws one star per person", len(kinds("person")) == 4, str(len(kinds("person"))))
        check("and one body per shared interest (cats, smoking, hiking, techno)", len(kinds("body")) == 4, str(len(kinds("body"))))
        check("interests only one person has become dust", len(kinds("dust")) == 2, str(len(kinds("dust"))))
        painted = pg.evaluate("""() => { const c = document.querySelector('#sky'); const x = c.getContext('2d');
            const d = x.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++; return n; }""")
        check("the canvas is actually painted", painted > 2000, str(painted))
        check("the canvas describes itself to screen readers", "4 people" in pg.get_attribute("#sky", "aria-label") and "4 shared" in pg.inner_text(".glass-title"))
        rows = pg.locator("#sheetBody [data-person]")
        check("the sheet lists everyone, you first, best match next", rows.count() == 4 and "You" in rows.nth(0).inner_text() and "Alice" in rows.nth(1).inner_text())
        check("the sheet shows the score", "70%" in rows.nth(1).inner_text())
        common = pg.locator("#sheetBody [data-body]")
        check("common ground lists every body, biggest first", common.count() == 4 and "smoking" in common.nth(0).inner_text() and "3 of 4" in common.nth(0).inner_text())
        check("hostile display name is text, not markup", pg.evaluate("window.__xss") is None and pg.locator("text=Mallory").count() >= 1)
        check("the sky screen has no horizontal scroll at 390px", no_hscroll(pg))
        check("the immersive screen replaces the normal header", pg.evaluate("document.body.classList.contains('immersive')") and not pg.locator("#bar").is_visible())
        shot(pg, "03-group")

        # taps: a body, empty space, a star
        def centre(kind, ident):
            return next(i for i in items() if i["kind"] == kind and ident in i["id"])
        smoke = next(i for i in kinds("body") if pg.evaluate("(id) => document.querySelector('#sky').__sky.model.bodies.find(b => b.id === id).label", i["id"]) == "smoking")
        pg.touchscreen.tap(smoke["x"], smoke["y"]); pg.wait_for_timeout(500)
        check("tapping a bubble opens it in the sheet", pg.locator("#sheetTitle h2").inner_text() == "smoking" and "3 of 4" in pg.locator("#sheetTitle .sub").inner_text())
        check("the bubble's members are listed with their stance", pg.locator("#sheetBody .chip").count() == 3 and pg.locator("#sheetBody .chip.dealbreaker").count() == 2)
        check("disagreement is called out", "opinions differ" in pg.inner_text("#sheetBody").lower() and "1 into it, 2 against" in pg.inner_text("#sheetBody"))
        check("selecting something lifts the sheet from its peek", pg.evaluate("document.querySelector('#sheet').getBoundingClientRect().top") < 844 - 200)
        shot(pg, "03b-body")
        pg.touchscreen.tap(6, 330); pg.wait_for_timeout(400)
        check("tapping empty sky goes back to everyone", pg.locator("#sheetTitle h2").inner_text() == "Everyone")
        alice = next(i for i in kinds("person") if pg.evaluate("(id) => id", i["id"]) == "u-alice")
        pg.touchscreen.tap(alice["x"], alice["y"]); pg.wait_for_timeout(500)
        check("tapping a star opens that person", pg.locator("#sheetTitle h2").inner_text() == "Alice" and "70% with you" in pg.locator("#sheetTitle .sub").inner_text())
        check("their shared interests with you are listed", pg.locator("#sheetBody .inset [data-body]").count() == 3)
        check("friction with you is listed", "techno" in pg.inner_text("#sheetBody").lower() and "feel differently" in pg.inner_text("#sheetBody").lower())
        check("the hostile concept shows as literal text", "<script>" in pg.inner_text("#sheetBody") and pg.evaluate("window.__xss") is None)
        shot(pg, "03c-person")

        # viewpoint
        pg.click("#from"); pg.wait_for_timeout(1100)
        check("View from them re-centres on them", pg.evaluate("document.querySelector('#sky').__sky.focus") == "u-alice" and pg.locator("#unfocus").is_visible())
        check("the toggle shows neither tab while viewing someone else", pg.get_attribute("#seg", "data-on") == "none")
        pg.click("#unfocus"); pg.wait_for_timeout(300)
        check("the chip takes you back to the group", pg.evaluate("document.querySelector('#sky').__sky.focus") is None and pg.get_attribute("#seg", "data-on") == "group")
        pg.click("#seg button[data-mode=you]"); pg.wait_for_timeout(1100)
        pos = pg.evaluate("document.querySelector('#sky').__sky.cur.people")
        norm = lambda v: sum(x * x for x in v) ** 0.5
        mallory = next(k for k in pos if k not in ("u-me", "u-alice", "u-ben"))
        check("in You view, you sit at the centre", norm(pos["u-me"]) < 1e-6)
        check("in You view, the 70% match orbits closer than the 0% ones", norm(pos["u-alice"]) < norm(pos["u-ben"]) and norm(pos["u-alice"]) < norm(pos[mallory]),
              f"alice={norm(pos['u-alice']):.2f} ben={norm(pos['u-ben']):.2f} m={norm(pos[mallory]):.2f}")
        check("You view shows the score rings", pg.evaluate("document.querySelector('#sky').__sky.cur.rings.map(r => r.label).join()") == "75%,50%,25%")
        shot(pg, "03d-you")
        pg.click("#seg button[data-mode=group]"); pg.wait_for_timeout(900)

        # gestures
        yaw0 = pg.evaluate("document.querySelector('#sky').__sky.cam.yaw")
        pg.mouse.move(200, 300); pg.mouse.down(); pg.mouse.move(280, 300, steps=6); pg.mouse.up()
        check("dragging the sky orbits the camera", abs(pg.evaluate("document.querySelector('#sky').__sky.cam.yaw") - yaw0) > 0.3)
        z0 = pg.evaluate("document.querySelector('#sky').__sky.cam.zoom")
        pg.mouse.move(200, 300); pg.mouse.wheel(0, -300); pg.wait_for_timeout(100)
        check("the wheel zooms", pg.evaluate("document.querySelector('#sky').__sky.cam.zoom") > z0)
        # sheet detents
        top0 = pg.evaluate("document.querySelector('#sheet').getBoundingClientRect().top")
        pg.mouse.move(200, top0 + 14); pg.mouse.down(); pg.mouse.move(200, top0 - 250, steps=8); pg.mouse.up(); pg.wait_for_timeout(500)
        top1 = pg.evaluate("document.querySelector('#sheet').getBoundingClientRect().top")
        check("dragging the sheet up opens it", top1 < top0 - 150, f"{top0} -> {top1}")
        check("no script errors on the group page", not errs, str(errs))

        # ---- the pair view ----------------------------------------------------------
        pg.click("#done")          # Alice is still open from the taps above
        check("Done closes the detail and lists everyone again", pg.locator("#sheetTitle h2").inner_text() == "Everyone")
        pg.click("#sheetBody [data-person=u-alice]")
        pg.click("#sheetBody a.btn:has-text('Compare')")
        pg.wait_for_selector("svg.venn")
        check("leaving the sky restores the normal header", not pg.evaluate("document.body.classList.contains('immersive')") and pg.locator("#bar").is_visible())
        check("pair view draws a venn with two sets", pg.locator("svg.venn circle.set").count() == 2)
        check("venn announces itself to screen readers", "3 things in common" in pg.get_attribute("svg.venn", "aria-label"))
        check("venn centre shows the overlap count", pg.locator("svg.venn .count").text_content() == "3")
        txt = pg.inner_text("main"); low = txt.lower()   # headings are uppercased by CSS
        check("shared dealbreakers are called out", "shared dealbreakers" in low and "smoking" in low)
        check("synonyms show both words", "cats ≈ felines" in txt)
        check("friction is listed with each side's stance", "friction" in low and "techno" in low and "not into" in low)
        check("shared concepts are marked in each person's list", pg.locator(".chip.shared").count() >= 6, str(pg.locator(".chip.shared").count()))
        check("hostile concept rendered as text, not markup", pg.evaluate("window.__xss") is None and "<script>" in txt)
        facet_reads = [c for c in D["calls"] if c[0] == "GET" and c[1].endswith("/facets")]
        check("other people's facets are read as concepts only (no raw_text, no embedding)",
              facet_reads and all("raw_text" not in c[3] and "embedding" not in c[3] for c in facet_reads))
        check("nothing but your own submissions is ever read from the submissions table",
              not any(c[0] == "GET" and c[1].endswith("/submissions") for c in D["calls"]))
        check("pair view has no horizontal scroll", no_hscroll(pg))
        shot(pg, "04-pair")
        # compare two other people
        # each dropdown leaves out the other's pick, so you can never compare someone with themselves
        check("the dropdowns exclude each other's selection",
              pg.locator("#selA option[value=u-alice]").count() == 0 and pg.locator("#selB option[value=u-me]").count() == 0)
        pg.select_option("#selB", "u-ben")
        pg.wait_for_function("location.hash.endsWith('/p/u-ben')")
        pg.select_option("#selA", "u-alice")
        pg.wait_for_function("location.hash.includes('?vs=')")
        pg.wait_for_selector("svg.venn")
        check("compare-anyone navigates to an arbitrary pair", "u-alice" in pg.url and "u-ben" in pg.url)
        check("a pair with nothing shared says so", "Nothing overlaps yet" in pg.inner_text("main"))
        check("zero overlap draws two separate circles", pg.locator("svg.venn .count").text_content() == "0")
        pg.goto(BASE + "#/g/g1/p/u-nobody")
        pg.wait_for_selector("text=That didn't work")
        check("a stranger's id shows an error rather than a blank page", True)
        ctx.close()

        # ---- you ------------------------------------------------------------------------
        D = fresh()
        pg, ctx, errs = new_page(browser, url=BASE + "#/me")
        pg.wait_for_selector("section[data-cat]")
        check("all ten prompted categories are shown", pg.locator("section[data-cat]").count() == 10)
        check("display name is prefilled", pg.input_value("#nameform input") == "Jon")
        check("inputs are 16px so iOS doesn't zoom", pg.evaluate("parseFloat(getComputedStyle(document.querySelector('textarea')).fontSize)") >= 16)
        small = pg.evaluate("[...document.querySelectorAll('.btn, .icon-btn, select, input[type=text]')].filter(e => e.getBoundingClientRect().height && e.getBoundingClientRect().height < 36).length")
        check("every control is at least 36px tall", small == 0, str(small))
        pg.fill("#nameform input", "Jonathan"); pg.click("#nameform button")
        pg.wait_for_selector("#toast.show")
        check("saving the name persists it", D["profile"]["display_name"] == "Jonathan")

        food = pg.locator("section[data-cat='cat-food']")
        music = pg.locator("section[data-cat='cat-music']")
        music.locator("textarea").fill("draft I haven't sent")
        food.locator("textarea").fill("I could eat tacos forever")
        food.locator("label[for='st-cat-food-like']").click()
        food.locator("button[type=submit]").click()
        pg.wait_for_selector("text=Working out what to share")
        check("a new entry shows as processing", True)
        pg.wait_for_selector("text=Shared as")
        check("when done it shows what will be shared", food.locator(".chips .chip").count() == 1 and "forever" in food.inner_text())
        check("unsent drafts in other categories survive a re-render", music.locator("textarea").input_value() == "draft I haven't sent")
        check("the submission was sent with the chosen stance and a client id",
              any(c[0] == "POST" and c[1].endswith("/submissions") and c[2]["stance"] == "like" and c[2]["client_id"] for c in D["calls"]))
        check("the ingest function was called for it", any(c[1].endswith("/functions/v1/ingest") for c in D["calls"]))
        check("the textarea is cleared after adding", food.locator("textarea").input_value() == "")
        shot(pg, "05-me")

        # dealbreaker + failure + retry
        D["ingest_fail"] = True
        food.locator("textarea").fill("hmm")
        food.locator("label[for='st-cat-food-dealbreaker']").click()
        food.locator("button[type=submit]").click()
        pg.wait_for_selector("text=Try naming the thing itself")
        check("a failed submission explains itself", True)
        check("a failed submission offers a retry", food.locator("button.retry").count() == 1)
        D["ingest_fail"] = False
        food.locator("button.retry").click()
        pg.wait_for_function("document.querySelectorAll(\"section[data-cat='cat-food'] .retry\").length === 0")
        check("retry succeeds once the problem is gone", True)

        food.locator("li[data-id] button.del").first.click()
        pg.wait_for_function("document.querySelectorAll(\"section[data-cat='cat-food'] li[data-id]\").length === 1")
        check("deleting removes the entry", True)
        check("no horizontal scroll on the profile page", no_hscroll(pg))
        check("no script errors on the profile page", not errs, str(errs))

        # leaving the page mid-save must not repaint over the new page
        food.locator("textarea").fill("one more thing")
        food.locator("button[type=submit]").click()
        pg.evaluate("location.hash = '#/'")
        pg.wait_for_selector("text=Your groups")
        pg.wait_for_timeout(1000)
        check("a save finishing after navigation doesn't repaint the old page", pg.locator("text=Your groups").count() == 1 and pg.locator("section[data-cat]").count() == 0)
        ctx.close()

        # ---- dark mode and reduced transparency still render ----------------------
        D = fresh()
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, color_scheme="dark", is_mobile=True)
        ctx.route("**/config.js", lambda r: r.fulfill(content_type="text/javascript", body=CONFIG_JS))
        ctx.route(f"{SB}/**", handler)
        ctx.add_init_script(f"localStorage.setItem('overlap.session', {json.dumps(SESSION)});")
        pg = ctx.new_page(); pg.goto(BASE + "#/g/g1/p/u-alice"); pg.wait_for_selector("svg.venn")
        check("dark mode renders the venn", pg.locator("svg.venn circle.set").count() == 2)
        shot(pg, "06-pair-dark")
        ctx.close()

        # ---- unconfigured copy -------------------------------------------------------
        ctx = browser.new_context(viewport={"width": 390, "height": 844})
        pg = ctx.new_page(); pg.goto(BASE)
        pg.wait_for_selector("text=Almost there")
        check("an unconfigured copy says what to do instead of failing", "config.js" in pg.inner_text("main"))
        ctx.close()
        browser.close()
finally:
    server.terminate()

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
