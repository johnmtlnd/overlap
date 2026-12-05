# Overlap: handoff

Written for a model picking this project up cold. Everything here comes from the build conversation and the repo as of commit b32ea0f ("Orbit redesign"), plus the "bubbles" rework done on 2026-12-05 (uncommitted at time of writing; see section 7). Where something is unverified, it says so.

"Overlap" is a placeholder name. The domain is www.frenn.club.

## 1. Who and what

John Maitland is Director of Design at Rocket Money, based in Brooklyn. He is building this as a side project and has done something similar before (Offcuts/Zine: static site, no React, no build step, Supabase). He is a designer first. He is comfortable following setup steps but wants them hand-held when they involve dashboards.

Communication: be direct and grounded. Peer tone. No fluff, no cheerleading, no em dashes, and bullets only when a sentence won't do. He wants honest feedback, including "this is weak." He calls things "pretty weak" when they are, and expects you to say so about your own work too. Avoid anything that sounds like a 2025 LinkedIn post.

Working order he asked for: infrastructure first, then aesthetics. That is now done; the visual layer is in progress.

## 2. Product

Friend groups. Each person writes likes, dislikes and dealbreakers about themselves, using prompted categories plus free text. The app finds semantic overlaps (cats and felines, green and olive drab) and visualises them for the group.

Decisions John made:

- Friends see overlaps, points and concepts on tap. They never see each other's raw typed text.
- Ten prompted categories: food, music, screen, weekends, outdoors, hobbies, animals, looks, social, life.
- Mobile browser, installable as a PWA. Hosted as a static site on GitHub Pages.
- Visual direction: the original black-and-white plan was superseded. He chose colour by category inside an iOS-native glass UI that follows the phone's light and dark mode.
- Group visual (current, replaced the 3D orbit sky on 2026-12-05): people are the bubbles and shared interests are nodes. John's brief: "the people should be the bubbles with nodes near them that create connections... see those bubbles expand and contract toward and away from one another." Focus on gestalt and minimalism. Flat 2D, no orbit.
- Bubble area follows how much a person said. Two bubbles overlap as much as those two people share. A node sits in the overlap of the people who share it, coloured by category. Node mark: filled = everyone into it, ring = everyone against it (extra outer ring if two or more dealbreakers), half-filled = split. Unshared things are faint specks in each person's outer crescent. No lines at rest; selecting an interest draws thin connectors from the node to its people's names.
- Group/You toggle kept. You (or "View from X") puts that person at the centre and regroups others around them.
- No percentages anywhere in the UI. Counts only ("3 in common", "1 split"). The compat RPC still computes a score; the client ignores it.

## 3. Live infrastructure

| Thing | Value |
|---|---|
| Site | https://www.frenn.club (GitHub Pages, repo johnmtlnd/overlap, branch main) |
| DNS | Single CNAME `www` to johnmtlnd.github.io. No A records on `www`. |
| Local copy (authoritative) | /Users/johnmtlnd/Documents/GitHub/overlap |
| Supabase project ref | vcyrapwsavcpkrnveuvm |
| Supabase URL | https://vcyrapwsavcpkrnveuvm.supabase.co |
| Publishable key | sb_publishable_e0iVm_xlGilrO5m2FuCrHA_l7L8zoiZ (public by design, lives in config.js) |
| Auth | Magic links via GoTrue. Custom SMTP through Gmail (port 587, app password stored only in Supabase). |
| Edge function | `ingest`, Deno. Secret: `ANTHROPIC_API_KEY`. Optional `EXTRACT_MODEL`. |
| Keep-awake | `.github/workflows/keep-awake.yml`, daily GET on `/rest/v1/categories?select=id&limit=1`, expects 200 |

No secrets belong in the repo. The only key in code is the publishable one.

The cloud workspace copy at /home/claude/overlap is not synced automatically. The Mac copy is the source of truth. If a session starts without the Mac linked, ask John to attach files rather than trusting the workspace copy.

## 4. Architecture

No framework, no build. Vanilla ES modules, a hash router, plain `fetch` against Supabase (PostgREST, GoTrue, Edge Functions). No Supabase SDK.

Routes: `#/` (hub: you, your groups, invite, start/join), `#/welcome[?again=1]` (first-run explainer), `#/you` (what you've said; `#/me` still works), `#/g/<id>`, `#/g/<id>/p/<uid>[?vs=<uid>]`. `route()` calls `leaveSky()` first so the canvas loop stops. Until `localStorage["overlap.onboarded.<uid>"]` is set, every route redirects to `#/welcome` and remembers where it was going (an invite link lands in its group after the welcome). Boot auto-sets the flag for anyone who already has a display name and at least one submission, so existing users skip it.

Service worker (`sw.js`) is cache-first for the app shell. Bump `SHELL_V` (currently `shell-v4`) whenever any shell file changes, and add new files to the `SHELL` list. After a push, GitHub Pages plus the service worker can need two reloads before the new version shows.

### Files

| File | Lines | Role |
|---|---|---|
| index.html | 30 | Shell, links css |
| config.js | 12 | Supabase URL and publishable key |
| api.js | 236 | Auth and REST helpers: categories, groups, invites, people, compat, overlaps, facets, my submissions, create and delete submission, profile, ingest |
| app.js | ~1000 | Router and all views: sign-in, welcome, hub, group (picture + sheet), pair, you. `mountComposer` is shared by the welcome and the you page. `renderInvite` has a readonly link field, Copy, optional Share, execCommand fallback |
| sky.js | ~420 | Pure model, bubble simulation, node and dust placement, hit testing. No DOM |
| sky-view.js | ~380 | Canvas renderer, class `Sky`. Also draws the onboarding demo (`interactive:false`) |
| geometry.js | 227 | `lensArea`/`solveDistance` (used by the bubbles and the pair Venn), plus the older MDS, now unused by the sky |
| sky.css | ~120 | Immersive stage, floating header, segmented control, sheet |
| theme-glass.css | 238 | Tokens, glass surfaces, `--cat-*` colours for light and dark, `--sky-repel` |
| app.css | ~330 | Base layout, the shared marks (`.dot`, `.dot.ring`, `.dot.split`, `.cdot`), welcome, hub, composer, lists, pair |
| sw.js | 55 | Service worker |
| db/schema.sql | 545 | Whole database, idempotent |
| functions/ingest/index.ts | 243 | Edge function |
| SETUP.md, README.md | | Setup guide (Anthropic-only), overview |

## 5. Data model and privacy

Tables: `profiles`, `groups`, `group_members`, `group_invites`, `categories` (10 seeded), `submissions`, `facets`, `app_settings`, `stance_weights`. View: `group_people` (security_invoker).

The privacy line is the core of the design:

- `submissions` holds the raw text. RLS is owner-only. Nobody else can read it.
- `facets` holds `(concept, stance, embedding, category, user)`. Readable by anyone who shares a group with the owner. Written only by the edge function with the service role.
- The gloss Claude produces is used for embedding and then discarded. It is never stored or returned.

Helpers (security definer): `is_member(g)`, `shares_group_with(u)`. RPCs: `create_group`, `join_group`, `new_invite`, `pair_overlaps(p_group)`, `group_compat(p_group)`. Execute grants exist for each.

Important: this Supabase project uses the new key model and does NOT auto-grant table privileges. `schema.sql` has an explicit "TABLE PRIVILEGES" section (section 12). anon gets select on `categories` only, with a `read_anon` policy. authenticated gets the minimum needed. service_role gets all. If you add a table, add its grants or you will get 42501 errors with RLS looking fine.

`app_settings` is seeded with `on conflict do nothing`, so changing the default in schema.sql does not change the live value. Update the live row by SQL.

## 6. The pipeline

1. Client inserts a row in `submissions` (status pending), then calls the `ingest` edge function with the user's session JWT.
2. The function verifies the user, reads the submission, and sends the raw text to Claude (`claude-haiku-5-5` by default, Messages API). Do not send `temperature` or `top_p`; the newer models reject them with a 400. A test asserts this.
3. Claude returns JSON `[{concept, gloss, stance}]`. `clean()` sanitises: lowercase, concept at most 60 chars and 5 words, drops emails, URLs and runs of 7 or more digits, gloss at most 100 chars and free of URLs and emails, at most 8 facets per submission, 200 per user.
4. Each facet is embedded as `"concept, gloss"` (or just the concept if there is no gloss) with `Supabase.ai.Session("gte-small")`: mean_pool, normalize, 384 dims, no API key. The function checks for 384.
5. Facets for that submission are replaced (reprocessing is safe) and the submission is marked done or failed.

Anthropic is the only external provider. John explicitly does not want OpenAI.

### Matching

`pair_overlaps` pairs facets in the same category by cosine similarity at or above `app_settings.match_threshold` (live value 0.86). Only mutual-best pairs count. Weights in `stance_weights`:

| Pair | Weight |
|---|---|
| like / like | 1 |
| dislike / dislike | 1 |
| dealbreaker / dealbreaker | 2 |
| dislike / dealbreaker | 1.5 |
| like / dislike | -1 |
| like / dealbreaker | -2 |

Compatibility score = net weighted similarity divided by the smaller profile's size, clamped 0 to 100.

### Measured model behaviour (local quantized ONNX gte-small)

Bare words are not enough: synonyms land 0.79 to 0.96 while unrelated pairs land 0.75 to 0.82. "green" vs "olive drab" scores 0.79, below "green" vs "smoking" at 0.82. That is why Claude writes a gloss.

With glosses all six test synonym pairs clear 0.87: cats|felines 0.99, green|olive drab 0.87, cilantro|fresh herbs 0.91, techno|electronic music 0.94, loud bars|noisy pubs 0.97. Unrelated pairs were at most 0.86. The threshold sits at 0.86 because of that.

Known limit: near-neighbours like cats|dogs (0.93) match as the same concept at any threshold that also catches real synonyms. A small model cannot separate them. The likely fix is a Claude judge for borderline pairs, not more threshold tuning.

Unverified: whether the edge runtime's gte-small matches the local ONNX numbers, and how Claude's live glosses behave compared with the hand-written ones used to tune the threshold.

## 7. The picture (sky.js, sky-view.js)

### Model and simulation (sky.js, pure)

`buildSky` runs union-find over (person, concept) nodes from `pair_overlaps` rows. A cluster with two or more distinct people is a "body" (an interest node). Label is the most common wording. `tone` is with / against / split; `dealbreakers` is counted. Facets that never matched become dust. It also returns `size[user]` (facet count) and `pairs["a|b"] = {shared, split}`, counting a pair as shared when both are on the same side.

Bubbles: `radiusFor(n, maxN) = 0.5 + 0.5 * sqrt(n/maxN)`. Target distance per pair comes from `solveDistance` so the lens/union area equals `overlapFraction`: the pair's Jaccard index times `(shared / maxShared)^CONTRAST` (CONTRAST = 2), clamped 0.03 to 0.5. The contrast term exists because with 8 people raw overlaps turned the picture into an unreadable rosette. Pairs sharing nothing target `r1 + r2 + GAP`.

`makeSim` / `stepSim` / `solveSim`: springs between every pair. Too close always pushes hard; too far pulls in proportion to the pair's strength, so weak pairs give way when the geometry can't satisfy everyone. Strangers only refuse to overlap. Focus pins that person to the origin and weights their pairs 2.5x (others 0.35x). `breathe` modulates targets with a per-pair sine so bubbles drift toward and away. People start on a wide ring (`spread: 1.9`) so the picture opens by pulling together.

`placeNodes`: each node is pulled inside its members' bubbles (to 0.8 r), pushed out of everyone else's, and spaced by NODE_GAP (0.2); spacing gets the last word. Warm-started each frame. A split node between people who don't overlap sits in the gap between them, which reads as "contested". `placeDust` puts specks in the owner's outward crescent. `hitTest` order: nodes, then name labels, then the bubble whose centre is relatively nearest.

### Renderer (sky-view.js)

Canvas 2D. Two sim steps per frame, then node placement, then fit (bounds into the space between header and sheet; in a viewpoint the frame centres on the focus person). Bubble fills are low-alpha ink, so stacked overlaps darken naturally. Names sit just outside each bubble on the side facing away from the group, with a small rim tick. Interest labels are collision-culled, biggest first (9 at rest, 12 for groups of 3 or fewer, 40 when something is selected). Selection dims what isn't involved. One finger pans, pinch and wheel zoom, double-click resets, tap selects. Reduced motion settles instantly and stops breathing. Debug hooks: `canvas.__items()` (includes name boxes with w/h) and `canvas.__sky` (`.pos`, `.sim`, `.view`, `.focus`, `.model`).

### UI around it

Full-bleed stage, floating glass header (back to the hub, title, invite), Group/You segmented control, "From X ✕" chip, bottom sheet with three detents. Sheet: overview (common ground with tone marks, people sorted by shared count, legend), person detail, or interest detail. The sheet body resets its scroll whenever the subject changes.

### Other screens

Welcome: four steps (the live demo picture with a fake three-person group, privacy with the three marks, name, first three things with the composer stepping love, can't stand, dealbreaker). Replay via "How it works" shows only the first two. Hub: avatar and name, groups with a member-count glyph and an inline invite per group, start/join tucked behind buttons, rows for name, what you've said, how it works, sign out. You page: one composer (category chips, prompt, text, stance, Add), list grouped by category showing "Friends see" chips; drafts survive list refreshes. Pair: two bubbles in the same style as the picture, counts not percent, Both into / Both against / Split / Only each person.

## 8. Tests

All live in `test/`. None of them touch the real services.

| File | Checks | Run | Covers |
|---|---|---|---|
| sql_test.py | 57 | `python3 test/sql_test.py` | Real Postgres 16 with stubbed auth and a float8[] cosine stand-in. RLS, grants (no blanket grant), anon and privilege checks |
| ingest_test.mjs | 33 | `node --experimental-strip-types test/ingest_test.mjs` | Edge function with fake Anthropic and fake `Supabase.ai.Session`. Asserts no sampling params |
| geometry_test.mjs | 34 | `node test/geometry_test.mjs` | MDS and geometry |
| sky_test.mjs | 56 | `node test/sky_test.mjs` | Model, sizes, overlap maths, simulation, node and dust placement, hit testing |
| smoke.py | 125 | `python3 test/smoke.py` | Playwright, mocked Supabase at https://mock.supabase.co, phone viewport. Covers welcome, hub, picture, pair, you |
| sky_preview.py | n/a | `python3 test/sky_preview.py <outdir>` | Renders an 8-person fixture to screenshots for eyeballing |

sql_test and ingest_test were not re-run in the 2026-12-05 session (db and function untouched).

Not covered: real pgvector, live Claude, the real gte-small in the edge runtime, a real iPhone.

Smoke test gotchas: headings are uppercased by CSS, so compare with `.lower()`. Click `#done` to close a detail before clicking list rows. Toasts race with assertions; use `wait_for_function`. Signed-in contexts set the onboarded flag unless `onboarded=False`. Tap people by their name box, not the bubble centre (a node may sit there). The "unconfigured copy" check routes config.js to an empty config.

## 9. Deploying changes

- Front end: commit and push to main. GitHub Pages serves it. Bump `SHELL_V` in sw.js for any shell change.
- Schema: run the changed SQL in the Supabase SQL editor. `schema.sql` is idempotent, but live settings seeded with `on conflict do nothing` need an explicit `update`.
- Edge function: paste `functions/ingest/index.ts` into the Supabase function editor and press Deploy updates. Secrets go in the Supabase dashboard only. If valid sessions get rejected under the new key model, turn off "Verify JWT" in the function settings; the function does its own check and returns 401 `{"error":"unauthorised"}` for bad sessions.
- Cloud workspace to Mac: `device_commit_files` via /mnt/user-data/outputs.

## 10. Things that bit us

- 42501 permission denied on a new-key-model project: no automatic grants. Fixed with the explicit grants section.
- Two stray parking A records on `www` blocked HTTPS and caused intermittent wrong responses. Single CNAME fixed it.
- `workflows/` at the repo top level is inert. It has to be `.github/workflows/`.
- Auth email 500 "Error sending confirmation email" was Gmail 535 BadCredentials. Needed a fresh app password with no spaces, and matching SMTP username and sender.
- The deployed function was once the Supabase "Hello undefined!" template. Re-paste and redeploy.
- Claude 400 on extraction was `temperature`. Removed.
- Invite link would not copy: `navigator.share` took over on desktop and a toast hid the link. Now a visible field, a Copy button and a fallback.
- Sky: auto-fit used the farthest outlier and shrank everything (now 90th percentile). Stars were hidden behind bubbles (stars draw last). Labels collided (second pass with culling). Sheet peek cut a row (150 to 94px).
- A fake user `overlap-probe@example.com` is still in Supabase Auth. John can delete it.

## 11. Current state

Shipped and working: auth, groups, invites, submissions, the full ingest pipeline, matching, the 3D sky with Group and You views, the bottom sheet, light and dark theming, PWA shell. John tested with two accounts on V1 and judged the old visualisation weak, which led to the sky redesign. The sky was committed and pushed as "Orbit redesign"; he has seen screenshots but I have no record of him testing it on a phone.

Known weak spots (after the bubbles rework):

- Near-neighbour concepts (cats|dogs) match. Candidate fix: Claude judges borderline pairs.
- With 8 people who all share many of the same things (the preview fixture has ten interests held by all eight), those nodes form a dense core in the middle. Honest, but busy.
- Euler diagrams with 4+ sets can't be exact; some nodes sit in a compromise spot rather than in a true intersection.
- None of the new work has been seen on a real iPhone yet.

## 12. Open work

Housekeeping for John:
- Add repo secrets `SUPABASE_URL` and `SUPABASE_ANON_KEY`, then run the keep-awake workflow once.
- Confirm "Enforce HTTPS" is on in GitHub Pages.
- Delete the probe user in Supabase Auth.

Product:
- Validate matching with real people: cats/felines, green/olive drab, shared dealbreakers, cilantro friction. Tune `match_threshold` from live data, not from the hand-written glosses.
- Decide on the Claude judge for borderline pairs.
- Test the sky on a real iPhone: drag feel, blur cost on older phones.
- Watch real groups open the picture: is the pull-together entrance and breathing pleasant or distracting on a phone? Tune `breathe` (0.03) if needed.
- Pick a real name.

## 13. Notes for the next model

Read sky.js and sky-view.js before touching the picture; the constants interact (R_MIN/R_MAX, GAP, CONTRAST, NODE_GAP, the spring constants, fit padding) and were tuned together by looking at renders of 2, 3 and 8 person groups, so change one, regenerate with `sky_preview.py`, and look. Run all five tests after any change. When something looks wrong visually, render it before theorising. Keep the repo free of build tooling; that is a deliberate constraint, not an oversight.
