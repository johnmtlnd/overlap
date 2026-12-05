# Overlap

Put a friend group's tastes in one place and see where everyone overlaps.
Each person writes what they like, don't like, and can't stand. A function
turns those into short concepts, so "felines" and "cats" count as the same
thing, and the app draws the group as overlapping bubbles: one per person, overlapping as much as they share.

**Start with [SETUP.md](SETUP.md).** Every step is a web page, no terminal.

---

## What's here

```
index.html              the whole app shell
app.js                  views and routing: welcome, hub, group picture, pair, your answers
api.js                  Supabase over plain fetch (auth carried over from Offcuts)
geometry.js             Venn sizing (lens maths), pure functions
sky.js                  the group picture's model: interests, bubble simulation, node placement
sky-view.js             draws it on a canvas, handles pan, pinch and tap
theme-glass.css         the look. Same file as Offcuts, swap it for a new theme
app.css, sky.css        components and the sky screen, aesthetic-neutral
sw.js, manifest         installable, loads offline
config.js               project URL and key
db/schema.sql           paste into Supabase once
functions/ingest/       the edge function: Claude extracts, gte-small embeds
test/                   see below
.github/workflows/      daily ping so the free database never pauses
```

No dependencies, no build step. The files you commit are the files that run.

## How a match works

```
what you type ──Claude──▶ concept + gloss + stance ──gte-small──▶ stored with the concept
   (private)                  "cats", like                    (shared in the group)
```

Two people's concepts match when they are in the same category and their
embeddings are close. Each concept pairs with only its single best counterpart
in each other person, so one "cats" can't score against five "felines".

What a match is worth depends on the two stances. These live in the
`stance_weights` table and can be changed without touching code:

| | like | dislike | dealbreaker |
|---|---|---|---|
| **like** | +1 | −1 | −2 |
| **dislike** | −1 | +1 | +1.5 |
| **dealbreaker** | −2 | +1.5 | +2 |

A pair's score is its net weight divided by the size of the smaller profile,
clamped to 0 to 100. Negative cells are friction. They are listed in the pair
view and they pull the score down, but they don't go below zero.

## Privacy, in one table

| | You | Group-mates |
|---|---|---|
| What you typed (`submissions`) | yes | **never** |
| The concept pulled from it (`facets`) | yes | yes |
| Who is in your groups | yes | yes |

This is enforced by row-level security in the database, not by the app. Facets
can only be written by the edge function, so nobody can forge their way into a
better score.

## Look and feel

Structure and style are separate, as in Offcuts. `app.css` reads variables and
has no idea what it looks like. Stance is told apart by line style (solid,
dashed, double) and by symbol, never by colour alone, so a black and white theme
loses nothing. The black and white skin is a new theme file and one changed
line in `index.html`.

## Tests

```
python3 test/sql_test.py            # schema, privacy, scoring, against a real Postgres
node --experimental-strip-types test/ingest_test.mjs   # the edge function, faked APIs
node test/geometry_test.mjs         # map layout and Venn maths
node test/sky_test.mjs              # the picture's model, layout, camera, hit-testing
python3 test/smoke.py               # the app in a phone-sized browser, mocked backend
```

The SQL test needs Postgres 16 binaries and `pip install psycopg2-binary`. The
browser test needs `pip install playwright && playwright install chromium`.
None of them need a Supabase project or API keys.

**What the tests do not cover.** The SQL test swaps pgvector for an equivalent
cosine operator, because pgvector isn't installable where it was written. The
edge function has run against fakes, not against live Claude. The embedding
model was measured separately (the 0.86 `match_threshold` comes from that), but
with descriptions written by hand, so how well Claude's own glosses behave is
untested until real people type real things.

## Running it locally

```
python3 -m http.server 8899
```

Then open `http://localhost:8899`. Auth needs a real Supabase project, so
`config.js` has to be filled in first.
