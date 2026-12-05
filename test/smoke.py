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
ONBOARDED = f"localStorage.setItem('overlap.onboarded.{ME}', '1');"

def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, f"{name}.png"), full_page=True)

def no_hscroll(page):
    # Compare against the fixed 390px viewport we asked for. On emulated mobile the layout
    # viewport grows to fit overflowing content, so innerWidth would grow with it and hide the bug.
    return page.evaluate("Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) <= 391")

def new_page(browser, signed_in=True, url=BASE, onboarded=True, scheme="light"):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2 if SHOTS else 1,
                              is_mobile=True, has_touch=True, color_scheme=scheme)
    ctx.route("**/config.js", lambda r: r.fulfill(content_type="text/javascript", body=CONFIG_JS))
    ctx.route(f"{SB}/**", handler)
    if signed_in: ctx.add_init_script(f"localStorage.setItem('overlap.session', {json.dumps(SESSION)});" + (ONBOARDED if onboarded else ""))
    pg = ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "mock" not in m.text and "404" not in m.text and "status of 422" not in m.text and "status of 400" not in m.text else None)  # 422 is the failure case we trigger on purpose
    pg.goto(url)
    return pg, ctx, errs

SKY = "document.querySelector('#sky').__sky"
def painted(pg, sel="#sky"):
    return pg.evaluate("""(sel) => { const c = document.querySelector(sel); const x = c.getContext('2d');
        const d = x.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++; return n; }""", sel)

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

        # ---- first run: the welcome ------------------------------------------------
        D = fresh(); D["profile"]["display_name"] = ""
        pg, ctx, errs = new_page(browser, onboarded=False)
        pg.wait_for_selector(".onb")
        check("a new person lands on the welcome, not an empty home", "#/welcome" in pg.url and pg.locator(".onb[data-step=intro]").count() == 1)
        check("the welcome has four steps", pg.locator(".dots i").count() == 4)
        pg.wait_for_timeout(900)
        check("the welcome shows the real picture, drawn", painted(pg, "#demo") > 2000)
        shot(pg, "00a-welcome")
        pg.click("#next")
        check("step two says friends never see what you typed", "never what you typed" in pg.inner_text(".onb"))
        check("step two explains the three marks", pg.locator(".onb .legend-list li").count() == 3)
        pg.click("#next")
        pg.click("#next")          # empty name
        check("an empty name doesn't move on", pg.locator(".onb[data-step=name]").count() == 1)
        pg.fill("#nameStep input", "Jon"); pg.click("#next")
        pg.wait_for_selector(".onb[data-step=three]")
        check("the name is saved", D["profile"]["display_name"] == "Jon")
        check("the last step starts on 'something you love'", pg.is_checked("#st-like") and "love" in pg.get_attribute("#compose textarea", "placeholder").lower())
        check("before adding anything you can skip", pg.inner_text("#next") == "Skip for now")
        pg.fill("#compose textarea", "I love tacos"); pg.click("#compose button[type=submit]")
        pg.wait_for_function("document.querySelector('#next').textContent.includes('1 of 3')")
        check("adding one counts toward three", True)
        check("and the next one asks for something you can't stand", pg.is_checked("#st-dislike"))
        shot(pg, "00b-welcome-three")
        check("no horizontal scroll in the welcome", no_hscroll(pg))
        pg.click("#next")
        pg.wait_for_selector("text=Your groups")
        check("finishing lands on your home", pg.url.endswith("#/") and pg.evaluate(f"localStorage.getItem('overlap.onboarded.{ME}')") == "1")
        check("no script errors in the welcome", not errs, str(errs))
        pg.goto(BASE + "#/welcome?again=1"); pg.wait_for_selector(".onb")
        check("the replay is just the two explainer steps", pg.locator(".dots i").count() == 2)
        pg.click("#skip"); pg.wait_for_selector("text=Your groups")
        check("closing the replay goes home", True)
        ctx.close()

        # a new person arriving by invite link goes through the welcome, then into the group
        D = fresh(); D["profile"]["display_name"] = ""
        pg, ctx, errs = new_page(browser, onboarded=False, url=BASE + "?join=ABCDEF123456")
        pg.wait_for_selector(".onb")
        check("an invited newcomer still gets the welcome first", "#/welcome" in pg.url)
        pg.click("#skip"); pg.fill("#nameStep input", "Jo"); pg.click("#next")
        pg.wait_for_selector(".onb[data-step=three]"); pg.click("#next")
        pg.wait_for_url(re.compile(r"#/g/g1"))
        check("and then lands in the group they were invited to", True)
        ctx.close()

        # ---- home: you and your groups -----------------------------------------------
        D = fresh()
        pg, ctx, errs = new_page(browser)
        pg.wait_for_selector("text=Your groups")
        check("home lists the group", pg.locator("a:has-text('Friday people')").count() == 1)
        check("home shows how many people are in it", "4 people" in pg.inner_text(".groups"))
        check("home shows your name", pg.inner_text(".me-head h1") == "Jon")
        check("no link on home is underlined", pg.evaluate("[...document.querySelectorAll('a.btn, a.row-btn, .group-link')].every(a => getComputedStyle(a).textDecorationLine === 'none')"))
        small = pg.evaluate("[...document.querySelectorAll('.btn, .icon-btn, .glass-btn, input[type=text]')].filter(e => e.getBoundingClientRect().height && e.getBoundingClientRect().height < 36).length")
        check("every control on home is at least 36px tall", small == 0, str(small))
        shot(pg, "02-home")
        pg.click("[data-invite=g1]")
        pg.wait_for_selector(".invite-slot #linkfield")
        check("the invite button on a group shows its link inline", pg.input_value("#linkfield").endswith("?join=ABCDEF123456"))
        pg.click("#editName"); pg.fill("#nameform input", "Jonathan"); pg.click("#nameform button")
        pg.wait_for_selector("#toast.show")
        check("editing your name saves it and updates the page", D["profile"]["display_name"] == "Jonathan" and pg.inner_text(".me-head h1") == "Jonathan")
        check("start and join stay tucked away until asked for", not pg.locator("#create").is_visible() and not pg.locator("#join").is_visible())
        pg.click("[data-open=create]")
        pg.fill("#create input[name=name]", "Hike crew"); pg.click("#create button")
        pg.wait_for_selector("text=Invite someone")
        check("creating a group lands in it with an invite ready", "g-new" in pg.url and pg.locator(".code").inner_text() == "ABCDEF123456")
        link_val = pg.input_value("#linkfield")
        check("invite link is shown in a read-only field", link_val.endswith("?join=ABCDEF123456") and pg.get_attribute("#linkfield", "readonly") is not None, link_val)
        check("the copy button is always present", pg.locator("#copy").inner_text() == "Copy link")
        ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=BASE.split("#")[0].rstrip("/"))
        pg.click("#copy"); pg.wait_for_selector("#toast.show")
        check("tapping Copy link puts the link on the clipboard", pg.evaluate("navigator.clipboard.readText()") == link_val)
        check("and says so", "copied" in pg.inner_text("#toast").lower())
        pg.evaluate("window.__copied = 0; document.execCommand = (c) => { window.__copied++; return true; }; Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) }, configurable: true });")
        pg.click("#copy"); pg.wait_for_timeout(300)
        check("a refused clipboard falls back to select-and-copy", pg.evaluate("window.__copied") == 1)
        pg.goto(BASE + "#/"); pg.wait_for_selector("text=Your groups")
        pg.click("[data-open=join]")
        pg.fill("#join input[name=code]", "BADCODE"); pg.click("#join button")
        pg.wait_for_function("document.querySelector('#toast').textContent.includes('invalid')")
        check("a bad join code shows the server's plain-English message", "invalid or has expired" in pg.inner_text("#toast"))
        pg.fill("#join input[name=code]", "abcdef123456"); pg.click("#join button")
        pg.wait_for_url(re.compile(r"#/g/g1"))
        check("a good code joins and navigates", True)
        check("join_group was sent the code as typed", any(c[1].endswith("join_group") and c[2]["p_code"] == "abcdef123456" for c in D["calls"]))
        check("no script errors on home", not errs, str(errs))
        ctx.close()

        # ---- invite link while signed in -------------------------------------
        D = fresh()
        pg, ctx, errs = new_page(browser, url=BASE + "?join=ABCDEF123456")
        pg.wait_for_url(re.compile(r"#/g/g1"))
        check("signed-in invite link joins straight away and cleans the URL", "join=" not in pg.url)
        ctx.close()

        # ---- the picture --------------------------------------------------------------
        D = fresh()
        pg, ctx, errs = new_page(browser, url=BASE + "#/g/g1")
        pg.wait_for_selector("canvas#sky")
        pg.wait_for_function("document.querySelector('#sky').__items && document.querySelector('#sky').__items().length > 0")
        pg.wait_for_timeout(1800)       # let the bubbles pull together
        items = lambda: pg.evaluate("document.querySelector('#sky').__items()")
        kinds = lambda k: [i for i in items() if i["kind"] == k]
        check("one bubble per person", len(kinds("person")) == 4, str(len(kinds("person"))))
        check("one node per shared interest (cats, smoking, hiking, techno)", len(kinds("body")) == 4, str(len(kinds("body"))))
        check("interests only one person has become dust", len(kinds("dust")) == 2, str(len(kinds("dust"))))
        check("every bubble has a name label", len(kinds("name")) == 4)
        check("the canvas is actually painted", painted(pg) > 2000)
        pos = lambda: pg.evaluate(f"{SKY}.pos")
        P = pos(); R = pg.evaluate(f"{SKY}.sim.r")
        d = lambda a, b: ((P[a][0] - P[b][0]) ** 2 + (P[a][1] - P[b][1]) ** 2) ** 0.5
        check("you and Alice, who share three things, overlap", d("u-me", "u-alice") < R["u-me"] + R["u-alice"])
        check("you and Ben, who share nothing, don't", d("u-me", "u-ben") >= R["u-me"] + R["u-ben"] - 0.05)
        label_of = lambda i: pg.evaluate(f"(id) => {SKY}.model.bodies.find(b => b.id === id).label", i["id"])
        hike = next(i for i in kinds("body") if label_of(i) == "hiking")
        inside = lambda n, pid: next((((n["x"] - p["x"]) ** 2 + (n["y"] - p["y"]) ** 2) ** 0.5 <= p["r"] + 2 for p in kinds("person") if p["id"] == pid))
        check("a shared interest sits in the overlap of the people who share it", inside(hike, "u-me") and inside(hike, "u-alice"))
        check("and outside the bubbles of people who don't", not inside(hike, "u-ben"))
        check("no lines are drawn until something is selected", pg.evaluate(f"{SKY}.sel") is None)
        check("the canvas describes itself to screen readers", "4 people" in pg.get_attribute("#sky", "aria-label") and "4 shared" in pg.inner_text(".glass-title"))
        rows = pg.locator("#sheetBody [data-person]")
        check("the sheet lists everyone, you first, most in common next", rows.count() == 4 and "You" in rows.nth(0).inner_text() and "Alice" in rows.nth(1).inner_text())
        check("the sheet counts what you share, not a percentage", "3 in common" in rows.nth(1).inner_text() and "%" not in pg.inner_text("#sheetBody"))
        common = pg.locator("#sheetBody [data-body]")
        check("common ground lists every interest, biggest first", common.count() == 4 and "smoking" in common.nth(0).inner_text() and "3 of 4" in common.nth(0).inner_text())
        check("a split interest shows a half-filled mark", common.nth(0).locator(".dot.split").count() == 1)
        check("hostile display name is text, not markup", pg.evaluate("window.__xss") is None and pg.locator("text=Mallory").count() >= 1)
        check("the picture screen has no horizontal scroll at 390px", no_hscroll(pg))
        check("the immersive screen replaces the normal header", pg.evaluate("document.body.classList.contains('immersive')") and not pg.locator("#bar").is_visible())
        shot(pg, "03-group")

        # taps: a node, empty space, a name
        smoke_node = next(i for i in kinds("body") if pg.evaluate(f"(id) => {SKY}.model.bodies.find(b => b.id === id).label", i["id"]) == "smoking")
        pg.touchscreen.tap(smoke_node["x"], smoke_node["y"]); pg.wait_for_timeout(500)
        check("tapping a node opens it in the sheet", pg.locator("#sheetTitle h2").inner_text() == "smoking" and "3 of 4" in pg.locator("#sheetTitle .sub").inner_text())
        check("the node's people are listed with their stance", pg.locator("#sheetBody .chip").count() == 3 and pg.locator("#sheetBody .chip.dealbreaker").count() == 2)
        check("disagreement is called out", "opinions differ" in pg.inner_text("#sheetBody").lower() and "1 into it, 2 against" in pg.inner_text("#sheetBody"))
        check("selecting something lifts the sheet from its peek", pg.evaluate("document.querySelector('#sheet').getBoundingClientRect().top") < 844 - 200)
        shot(pg, "03b-body")
        pg.touchscreen.tap(2, 330); pg.wait_for_timeout(400)
        check("tapping empty space goes back to everyone", pg.locator("#sheetTitle h2").inner_text() == "Everyone")
        alice = next(i for i in kinds("name") if i["id"] == "u-alice")
        pg.touchscreen.tap(alice["x"] + alice["w"] / 2, alice["y"] + alice["h"] / 2); pg.wait_for_timeout(500)
        check("tapping a name opens that person", pg.locator("#sheetTitle h2").inner_text() == "Alice" and "3 in common" in pg.locator("#sheetTitle .sub").inner_text())
        check("their shared interests with you are listed", pg.locator("#sheetBody .inset [data-body]").count() == 3)
        check("friction with you is listed", "techno" in pg.inner_text("#sheetBody").lower() and "feel differently" in pg.inner_text("#sheetBody").lower())
        check("the hostile concept shows as literal text", "<script>" in pg.inner_text("#sheetBody") and pg.evaluate("window.__xss") is None)
        shot(pg, "03c-person")
        pg.click("#done")
        pg.evaluate("document.querySelector('#sheetBody').scrollTop = 400")
        pg.click("#sheetBody [data-person=u-alice]"); pg.wait_for_timeout(200)
        check("opening someone from a scrolled list starts at the top of their detail", pg.evaluate("document.querySelector('#sheetBody').scrollTop") == 0)
        pg.touchscreen.tap(2, 330); pg.wait_for_timeout(300)

        # viewpoint
        pg.click("#sheetBody [data-person=u-alice]"); pg.wait_for_timeout(300)
        pg.click("#from"); pg.wait_for_timeout(1300)
        check("View from them re-centres on them", pg.evaluate(f"{SKY}.focus") == "u-alice" and pg.locator("#unfocus").is_visible())
        P = pos(); check("their bubble moves to the middle", (P["u-alice"][0] ** 2 + P["u-alice"][1] ** 2) ** 0.5 < 1e-3)
        check("the toggle shows neither tab while viewing someone else", pg.get_attribute("#seg", "data-on") == "none")
        pg.click("#unfocus"); pg.wait_for_timeout(300)
        check("the chip takes you back to the group", pg.evaluate(f"{SKY}.focus") is None and pg.get_attribute("#seg", "data-on") == "group")
        pg.click("#seg button[data-mode=you]"); pg.wait_for_timeout(1500)
        P = pos(); norm = lambda v: (v[0] ** 2 + v[1] ** 2) ** 0.5
        mallory = next(k for k in P if k not in ("u-me", "u-alice", "u-ben"))
        check("in You view, you sit at the centre", norm(P["u-me"]) < 1e-3)
        check("in You view, the person you share most with sits closest", norm(P["u-alice"]) < norm(P["u-ben"]) and norm(P["u-alice"]) < norm(P[mallory]),
              f"alice={norm(P['u-alice']):.2f} ben={norm(P['u-ben']):.2f} m={norm(P[mallory]):.2f}")
        shot(pg, "03d-you")
        pg.click("#seg button[data-mode=group]"); pg.wait_for_timeout(900)
        pg.click("#done")          # Alice is still open from the viewpoint checks

        # gestures
        x0 = pg.evaluate(f"{SKY}.view.panX")
        pg.mouse.move(200, 300); pg.mouse.down(); pg.mouse.move(280, 300, steps=6); pg.mouse.up()
        check("dragging pans the picture", abs(pg.evaluate(f"{SKY}.view.panX") - x0) > 40)
        check("a drag is not a tap", pg.locator("#sheetTitle h2").inner_text() == "Everyone")
        z0 = pg.evaluate(f"{SKY}.view.zoom")
        pg.mouse.move(200, 300); pg.mouse.wheel(0, -300); pg.wait_for_timeout(100)
        check("the wheel zooms", pg.evaluate(f"{SKY}.view.zoom") > z0)
        pg.click("#seg button[data-mode=you]"); pg.wait_for_timeout(100)
        check("changing viewpoint resets pan and zoom", pg.evaluate(f"{SKY}.view.zoom") == 1 and pg.evaluate(f"{SKY}.view.panX") == 0)
        pg.click("#seg button[data-mode=group]")
        # sheet detents
        top0 = pg.evaluate("document.querySelector('#sheet').getBoundingClientRect().top")
        pg.mouse.move(200, top0 + 14); pg.mouse.down(); pg.mouse.move(200, top0 - 250, steps=8); pg.mouse.up(); pg.wait_for_timeout(500)
        top1 = pg.evaluate("document.querySelector('#sheet').getBoundingClientRect().top")
        check("dragging the sheet up opens it", top1 < top0 - 150, f"{top0} -> {top1}")
        check("no script errors on the group page", not errs, str(errs))

        # ---- the pair view ----------------------------------------------------------
        pg.click("#sheetBody [data-person=u-alice]")
        pg.click("#sheetBody a.btn:has-text('Compare')")
        pg.wait_for_selector("svg.venn")
        check("leaving the picture restores the normal header", not pg.evaluate("document.body.classList.contains('immersive')") and pg.locator("#bar").is_visible())
        check("the back button is the same chevron as on the picture", pg.locator("#bar a.glass-btn svg").count() == 1)
        check("pair view draws two bubbles", pg.locator("svg.venn circle.set").count() == 2)
        check("venn announces itself to screen readers", "3 things in common" in pg.get_attribute("svg.venn", "aria-label"))
        check("venn centre shows the overlap count", pg.locator("svg.venn .count").text_content() == "3")
        txt = pg.inner_text("main"); low = txt.lower()   # headings are uppercased by CSS
        check("counts, not a percentage", "3 in common" in txt and "1 split" in txt and "%" not in txt)
        check("shared dealbreakers are called out", "both against" in low and "smoking" in low and "dealbreaker" in low)
        check("synonyms show both words", "cats ≈ felines" in txt)
        check("friction is listed with each side's stance", "split" in low and "techno" in low and "not into" in low)
        check("each person's unshared things are listed on their own", "only alice" in low and "only you" in low)
        check("chips carry the category colour", pg.locator("main .chip .cdot").count() >= 4)
        check("hostile concept rendered as text, not markup", pg.evaluate("window.__xss") is None and "<script>" in txt)
        facet_reads = [c for c in D["calls"] if c[0] == "GET" and c[1].endswith("/facets")]
        check("other people's facets are read as concepts only (no raw_text, no embedding)",
              facet_reads and all("raw_text" not in c[3] and "embedding" not in c[3] for c in facet_reads))
        check("nothing but your own submissions is ever read from the submissions table",
              all("user_id" not in c[3] for c in D["calls"] if c[0] == "GET" and c[1].endswith("/submissions")))
        check("pair view has no horizontal scroll", no_hscroll(pg))
        shot(pg, "04-pair")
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

        # ---- what you've said --------------------------------------------------------------
        D = fresh()
        pg, ctx, errs = new_page(browser, url=BASE + "#/you")
        pg.wait_for_selector("#compose")
        check("one composer, with all ten categories to pick from", pg.locator("#compose").count() == 1 and pg.locator(".cat-pick input").count() == 10)
        check("the old address still works", True)
        check("inputs are 16px so iOS doesn't zoom", pg.evaluate("parseFloat(getComputedStyle(document.querySelector('textarea')).fontSize)") >= 16)
        small = pg.evaluate("[...document.querySelectorAll('.btn, .icon-btn, select, input[type=text]')].filter(e => e.getBoundingClientRect().height && e.getBoundingClientRect().height < 36).length")
        check("every control is at least 36px tall", small == 0, str(small))
        pg.click("label[for='cat-cat-music']")
        check("picking a category shows its prompt", pg.inner_text("#prompt") == "Prompt for Music")
        pg.click("label[for='cat-cat-food']")
        pg.fill("#compose textarea", "I could eat tacos forever")
        pg.click("label[for='st-like']")
        pg.click("#compose button[type=submit]")
        pg.wait_for_selector("text=Working out what to share")
        check("a new entry shows as processing", True)
        check("the box is cleared after adding", pg.input_value("#compose textarea") == "")
        pg.fill("#compose textarea", "draft I haven't sent")
        pg.wait_for_selector("text=Friends see")
        food = pg.locator("li.said-cat[data-cat='cat-food']")
        check("when done it shows what friends will see", food.locator(".chips .chip").count() == 1 and "forever" in food.inner_text())
        check("a draft in the box survives the list updating", pg.input_value("#compose textarea") == "draft I haven't sent")
        check("the submission was sent with the chosen stance and a client id",
              any(c[0] == "POST" and c[1].endswith("/submissions") and c[2]["stance"] == "like" and c[2]["client_id"] for c in D["calls"]))
        check("the ingest function was called for it", any(c[1].endswith("/functions/v1/ingest") for c in D["calls"]))
        shot(pg, "05-you")

        # dealbreaker + failure + retry
        D["ingest_fail"] = True
        pg.fill("#compose textarea", "hmm")
        pg.click("label[for='st-dealbreaker']")
        pg.click("#compose button[type=submit]")
        pg.wait_for_selector("text=Try naming the thing itself")
        check("a failed submission explains itself", True)
        check("a failed submission offers a retry", food.locator("button.retry").count() == 1)
        D["ingest_fail"] = False
        food.locator("button.retry").click()
        pg.wait_for_function("document.querySelectorAll(\"li.said-cat[data-cat='cat-food'] .retry\").length === 0")
        check("retry succeeds once the problem is gone", True)

        food.locator("li[data-id] button.del").first.click()
        pg.wait_for_function("document.querySelectorAll(\"li.said-cat[data-cat='cat-food'] li[data-id]\").length === 1")
        check("deleting removes the entry", True)
        check("no horizontal scroll on the page", no_hscroll(pg))
        check("no script errors on the page", not errs, str(errs))

        # leaving the page mid-save must not repaint over the new page
        pg.fill("#compose textarea", "one more thing")
        pg.click("#compose button[type=submit]")
        pg.evaluate("location.hash = '#/'")
        pg.wait_for_selector("text=Your groups")
        pg.wait_for_timeout(1000)
        check("a save finishing after navigation doesn't repaint the old page", pg.locator("text=Your groups").count() == 1 and pg.locator("#mylist").count() == 0)
        ctx.close()

        # ---- dark mode still renders ----------------------------------------------------
        D = fresh()
        pg, ctx, errs = new_page(browser, url=BASE + "#/g/g1/p/u-alice", scheme="dark")
        pg.wait_for_selector("svg.venn")
        check("dark mode renders the pair view", pg.locator("svg.venn circle.set").count() == 2)
        shot(pg, "06-pair-dark")
        pg.goto(BASE + "#/g/g1"); pg.wait_for_selector("canvas#sky"); pg.wait_for_timeout(800)
        check("dark mode paints the picture", painted(pg) > 2000)
        ctx.close()

        # ---- unconfigured copy -------------------------------------------------------
        ctx = browser.new_context(viewport={"width": 390, "height": 844})
        ctx.route("**/config.js", lambda r: r.fulfill(content_type="text/javascript", body='export const CONFIG = { NAME: "Overlap", SUPABASE_URL: "", SUPABASE_ANON_KEY: "" };'))
        pg = ctx.new_page(); pg.goto(BASE)
        pg.wait_for_selector("text=Almost there")
        check("an unconfigured copy says what to do instead of failing", "config.js" in pg.inner_text("main"))
        ctx.close()
        browser.close()
finally:
    server.terminate()

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
