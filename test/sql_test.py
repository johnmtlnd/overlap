#!/usr/bin/env python3
"""
Runs db/schema.sql against a throwaway local Postgres and checks the
things that must not be wrong: who can see what, and how overlap scores.

Two stand-ins, both only for this test:
  * Supabase's `auth` schema (auth.users, auth.uid()) is stubbed.
  * pgvector is not installed here, so `extensions.vector(1536)` becomes
    float8[] and `<=>` is a plain cosine-distance operator with the same
    meaning. Everything else in the schema runs unmodified. Real pgvector
    behaviour (operator, index, storage) is NOT exercised by this test.

Usage: python3 test/sql_test.py   (needs Postgres 16 binaries on disk)
"""
import os, re, shutil, socket, subprocess, sys, tempfile, math, pwd
import psycopg2  # imported first so a missing driver fails before any server starts

PGBIN = "/usr/lib/postgresql/16/bin"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p
PORT = free_port()

def sh(cmd, user=None, **kw):
    if user and os.geteuid() == 0:
        cmd = ["su", user, "-s", "/bin/bash", "-c", " ".join(map(str, cmd))]
    return subprocess.run(cmd, capture_output=True, text=True, **kw)

# ---- cluster --------------------------------------------------------
run_user = None
if os.geteuid() == 0:
    try:
        pwd.getpwnam("pgtest")
    except KeyError:
        subprocess.run(["useradd", "-m", "pgtest"], check=True)
    run_user = "pgtest"

tmp = tempfile.mkdtemp(prefix="pgtest_")
if run_user:
    shutil.chown(tmp, run_user)
data = os.path.join(tmp, "data")
r = sh([f"{PGBIN}/initdb", "-D", data, "-A", "trust", "-U", "postgres"], user=run_user)
if r.returncode:
    print(r.stdout, r.stderr); sys.exit(1)
r = sh([f"{PGBIN}/pg_ctl", "-D", data, "-o", f"'-p {PORT} -k {tmp}'", "-l", os.path.join(tmp, "log"), "-w", "start"], user=run_user)
if r.returncode:
    print(r.stdout, r.stderr); sys.exit(1)

def conn():
    c = psycopg2.connect(host=tmp, port=PORT, user="postgres", dbname="postgres")
    c.autocommit = True
    return c

passed = failed = 0
def check(name, cond, detail=""):
    global passed, failed
    if cond: passed += 1; print(f"  ok   {name}")
    else:    failed += 1; print(f"  FAIL {name} {detail}")

try:
    db = conn(); cur = db.cursor()

    # ---- stubs ------------------------------------------------------
    cur.execute("""
      create role anon nologin; create role authenticated nologin; create role service_role nologin;
      create schema auth; create schema extensions;
      create table auth.users (id uuid primary key, email text);
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
      create function public.cosine_dist(a float8[], b float8[]) returns float8
        language sql immutable as $$
          select 1 - (sum(x*y) / nullif(sqrt(sum(x*x)) * sqrt(sum(y*y)), 0))
          from unnest(a, b) as t(x, y) $$;
      create operator public.<=> (leftarg = float8[], rightarg = float8[], function = public.cosine_dist);
      grant usage on schema auth, extensions to anon, authenticated, service_role;
    """)

    sql = open(os.path.join(ROOT, "db", "schema.sql")).read()
    sql = sql.replace("create extension if not exists vector with schema extensions;", "")
    sql = sql.replace("extensions.vector(1536)", "float8[]")
    sql = sql.replace("notify pgrst, 'reload schema';", "")
    cur.execute(sql)
    # Deliberately NO blanket grant here. A fresh Supabase project gives the API roles nothing by
    # default, so the schema must grant what it needs itself. (An earlier version of this test
    # granted everything and so missed a missing-grants bug that a real project caught.)
    # running the schema twice must be harmless
    cur.execute(sql)
    check("schema runs twice without error", True)

    U = {n: f"00000000-0000-0000-0000-00000000000{i}" for i, n in enumerate(["x", "a", "b", "c", "d"])}
    for n, uid in U.items():
        cur.execute("insert into auth.users (id, email) values (%s, %s)", (uid, f"{n}@example.com"))

    def as_user(name):
        c = conn(); k = c.cursor()
        k.execute("set role authenticated")
        k.execute("select set_config('request.jwt.claim.sub', %s, false)", (U[name],))
        return k

    cat = {}
    cur.execute("select slug, id from categories"); cat = dict(cur.fetchall())
    check("ten prompted categories seeded", len(cat) == 10)

    # ---- groups ----------------------------------------------------
    ka = as_user("a")
    ka.execute("select * from create_group('Friday people')")
    gid, code = ka.fetchone()
    check("create_group returns a 12-char code", len(code) == 12 and code == code.upper())

    kb, kc, kx = as_user("b"), as_user("c"), as_user("x")
    kb.execute("select join_group(%s)", (code.lower(),))   # lower-case on purpose
    check("join_group accepts the code, case-insensitively", kb.fetchone()[0] == gid)
    kc.execute("select join_group(%s)", (code,))
    try:
        kx.execute("select join_group('NOPE00000000')"); bad = False
    except Exception as e:
        bad = "invalid or has expired" in str(e)
    check("join_group rejects a bad code", bad)

    kx = as_user("x")
    try:
        kx.execute("select * from pair_overlaps(%s)", (gid,)); outsider_blocked = False
    except Exception as e:
        outsider_blocked = "not a member" in str(e)
    check("non-member cannot call pair_overlaps", outsider_blocked)
    kx = as_user("x")
    kx.execute("select count(*) from groups"); check("non-member sees no groups", kx.fetchone()[0] == 0)

    # ---- facets (as the edge function would, service role = superuser) ----
    DIM = 8
    def vec(*xs): return list(xs) + [0.0] * (DIM - len(xs))
    CATS_  = vec(1, 0.05)        # "cats"
    FELINE = vec(0.97, 0.15)     # "felines" - very close to cats
    DOGS   = vec(0.2, 1)         # "dogs"   - related but far
    SMOKE  = vec(0, 0, 1)        # "smoking"
    TECHNO = vec(0, 0, 0, 1)     # "techno"
    cos = lambda p, q: sum(i*j for i, j in zip(p, q)) / (math.hypot(*p) * math.hypot(*q))

    def put(uid, cslug, concept, stance, v):
        cur.execute("""insert into submissions (user_id, category_id, stance, raw_text, client_id, status)
                       values (%s,%s,%s,%s,gen_random_uuid()::text,'done') returning id""",
                    (uid, cat[cslug], stance, "PRIVATE RAW TEXT: " + concept))
        sid = cur.fetchone()[0]
        cur.execute("""insert into facets (submission_id,user_id,category_id,concept,stance,embedding)
                       values (%s,%s,%s,%s,%s,%s)""", (sid, uid, cat[cslug], concept, stance, v))

    # a: likes cats, dealbreaker smoking, likes techno
    put(U["a"], "animals", "cats",    "like",        CATS_)
    put(U["a"], "life",    "smoking", "dealbreaker", SMOKE)
    put(U["a"], "music",   "techno",  "like",        TECHNO)
    # b: likes felines (synonym), dealbreaker smoking, dislikes techno
    put(U["b"], "animals", "felines", "like",        FELINE)
    put(U["b"], "life",    "smoking", "dealbreaker", SMOKE)
    put(U["b"], "music",   "techno",  "dislike",     TECHNO)
    # c: likes dogs; likes smoking (friction with a's dealbreaker); nothing else
    put(U["c"], "animals", "dogs",    "like",        DOGS)
    put(U["c"], "life",    "smoking", "like",        SMOKE)
    # x is in no group and has a facet that must stay invisible
    put(U["x"], "animals", "cats",    "like",        CATS_)

    # ---- privacy ------------------------------------------------------
    ka = as_user("a")
    ka.execute("select count(*) from submissions"); check("a sees own submissions", ka.fetchone()[0] == 3)
    kb = as_user("b")
    ka.execute("select count(*) from submissions where user_id <> auth.uid()")
    check("a cannot see anyone else's raw text", ka.fetchone()[0] == 0)
    kb.execute("select count(*) from submissions where raw_text like 'PRIVATE%%' and user_id <> auth.uid()")
    check("b cannot see a's raw text", kb.fetchone()[0] == 0)
    ka.execute("select count(*) from facets where user_id = %s", (U["b"],))
    check("a can see b's facets (same group)", ka.fetchone()[0] == 3)
    ka.execute("select count(*) from facets where user_id = %s", (U["x"],))
    check("a cannot see an outsider's facets", ka.fetchone()[0] == 0)
    ka.execute("select count(*) from profiles"); check("a sees only group-mates' profiles", ka.fetchone()[0] == 3)
    try:
        ka.execute("insert into facets (submission_id,user_id,category_id,concept,stance,embedding) "
                   "select id,user_id,category_id,'forged','like',%s from submissions limit 1", (CATS_,))
        forged = True
    except Exception:
        forged = False
    check("client cannot write facets", not forged)
    ka = as_user("a")
    ka.execute("""insert into submissions (category_id, stance, raw_text, client_id)
                  values (%s,'like','pending probe','probe-1') returning id""", (cat["food"],))
    probe = ka.fetchone()[0]
    ka2 = as_user("a")
    try:
        ka2.execute("update submissions set status = 'done' where id = %s", (probe,)); flipped = True
    except Exception as e:
        flipped = "permission denied" not in str(e)
    ka.execute("select status from submissions where id = %s", (probe,))
    check("client cannot flip its own submission to done (no UPDATE privilege at all)", not flipped and ka.fetchone()[0] == "pending")
    try:
        ka.execute("""insert into submissions (category_id, stance, raw_text, client_id, status)
                      values (%s,'like','sneaky','probe-2','done')""", (cat["food"],)); sneaky = True
    except Exception:
        sneaky = False
    check("client cannot insert a submission already marked done", not sneaky)
    try:
        ka.execute("""insert into submissions (user_id, category_id, stance, raw_text, client_id)
                      values (%s,%s,'like','as someone else','probe-3')""", (U["b"], cat["food"])); spoof = True
    except Exception:
        spoof = False
    check("client cannot submit as another user", not spoof)
    ka.execute("delete from submissions where id = %s", (probe,))

    # ---- overlap ------------------------------------------------------
    ka = as_user("a")
    ka.execute("select user_a,user_b,concept_a,concept_b,stance_a,stance_b,similarity,weight from pair_overlaps(%s) order by 1,2,3", (gid,))
    rows = ka.fetchall()
    inv = {v: k for k, v in U.items()}
    view = {(inv[r[0]], inv[r[1]], r[2], r[3], r[4], r[5]): (float(r[6]), float(r[7])) for r in rows}

    check("cats~felines matches across the synonym",
          ("a", "b", "cats", "felines", "like", "like") in view)
    check("shared dealbreaker a-b weighs 2",
          view.get(("a", "b", "smoking", "smoking", "dealbreaker", "dealbreaker"), (0, 0))[1] == 2)
    check("like vs dislike on techno is friction (-1)",
          view.get(("a", "b", "techno", "techno", "like", "dislike"), (0, 0))[1] == -1)
    check("dealbreaker vs like on smoking is friction (-2)",
          view.get(("a", "c", "smoking", "smoking", "dealbreaker", "like"), (0, 0))[1] == -2)
    check("cats vs dogs stays below threshold (no a-c animals match)",
          not any(k[0] == "a" and k[1] == "c" and k[2] == "cats" for k in view))
    check("outsider x never appears in overlaps", not any("x" in k[:2] for k in view))
    sim = view[("a", "b", "cats", "felines", "like", "like")][0]
    check("similarity equals the cosine of the vectors", abs(sim - cos(CATS_, FELINE)) < 1e-3, f"{sim}")

    ka.execute("select user_a,user_b,n_a,n_b,matches,shared_dealbreakers,friction,net,score from group_compat(%s) order by 1,2", (gid,))
    comp = {(inv[r[0]], inv[r[1]]): r[2:] for r in ka.fetchall()}
    check("three pairs in a three-person group", len(comp) == 3)
    ab = comp[("a", "b")]
    # net = cats~felines (1*sim) + smoking (2*1) + techno (-1*1)
    expected_net = cos(CATS_, FELINE) + 2 - 1
    check("a-b net is sim + 2 - 1", abs(float(ab[5]) - expected_net) < 1e-2, f"{ab}")
    check("a-b counts: 2 matches, 1 shared dealbreaker, 1 friction", (ab[2], ab[3], ab[4]) == (2, 1, 1), f"{ab}")
    check("a-b score = net / min(3,3), as a percent", ab[6] == round(100 * expected_net / 3), f"{ab[6]}")
    ac = comp[("a", "c")]
    check("a-c score floors at 0 (net is negative)", ac[6] == 0 and ac[4] == 1, f"{ac}")
    bc = comp[("b", "c")]
    check("b-c: smoking dealbreaker vs like is friction", bc[4] == 1, f"{bc}")

    # an empty profile must not break or divide by zero
    kc2 = as_user("c")
    kc2.execute("select join_group(%s)", (code,))
    cur.execute("insert into group_members (group_id,user_id) values (%s,%s) on conflict do nothing", (gid, U["d"]))
    kc2.execute("select count(*) from group_compat(%s)", (gid,))
    check("empty profile member is handled (6 pairs with 4 people)", kc2.fetchone()[0] == 6)

    # ---- mutual best: one 'cats' must not score against two near-duplicate facets
    put(U["b"], "animals", "kittens", "like", vec(0.99, 0.1))
    ka.execute("select count(*) from pair_overlaps(%s) where user_a=%s and user_b=%s and category_id=%s",
               (gid, U["a"], U["b"], cat["animals"]))
    check("mutual-best: a's single 'cats' pairs with only one of b's near-duplicates", ka.fetchone()[0] == 1)

    # ---- threshold is tunable without code ---------------------------------
    cur.execute("update app_settings set value = 0.999 where key = 'match_threshold'")
    ka = as_user("a")
    ka.execute("select count(*) from pair_overlaps(%s)", (gid,))
    check("raising match_threshold removes fuzzy matches but keeps identical ones", ka.fetchone()[0] == 4)
    cur.execute("update app_settings set value = 0.5 where key = 'match_threshold'")

    # ---- deleting a submission removes its facets -------------------------
    ka = as_user("a")
    ka.execute("delete from submissions where raw_text like '%%techno%%'")
    ka.execute("select count(*) from facets where user_id = auth.uid() and concept = 'techno'")
    check("deleting a submission deletes its shared facet", ka.fetchone()[0] == 0)

    # ---- table privileges: the schema must stand on its own ----------------------
    def anon():
        c = conn(); k = c.cursor(); k.execute("set role anon"); return k
    ka_ = anon()
    ka_.execute("select count(*) from categories"); check("signed-out visitors can read categories (keep-awake ping gets a 200)", ka_.fetchone()[0] == 10)
    for tbl in ["facets", "submissions", "profiles", "groups", "group_members", "group_invites", "app_settings"]:
        try:
            ka_.execute(f"select 1 from {tbl} limit 1"); denied = False
        except Exception as e:
            denied = "permission denied" in str(e)
        check(f"signed-out visitors are refused {tbl}", denied)
    try:
        ka_.execute("select * from create_group('x')"); anon_group = False
    except Exception:
        anon_group = True
    check("signed-out visitors cannot create a group", anon_group)

    kp = as_user("a")
    kp.execute("update profiles set display_name = 'Renamed' where id = auth.uid()")
    kp.execute("select display_name from profiles where id = auth.uid()")
    check("a signed-in user can rename themselves", kp.fetchone()[0] == "Renamed")
    try:
        kp.execute("update profiles set id = gen_random_uuid() where id = auth.uid()"); idchg = False
    except Exception as e:
        idchg = "permission denied" in str(e)
    check("nobody can change a profile's id, only its display name", idchg)
    for stmt in ["insert into groups (name) values ('forged')", "delete from facets", "insert into group_members (group_id,user_id) select id, auth.uid() from groups limit 1",
                 "update app_settings set value = 0", "insert into categories (slug,label,prompt) values ('x','x','x')"]:
        try:
            kp.execute(stmt); wrote = True
        except Exception:
            wrote = False
        check(f"signed-in users cannot run: {stmt[:48]}", not wrote)

    # ---- what the client relies on ------------------------------------------
    ka = as_user("a")
    q = """insert into submissions (category_id, stance, raw_text, client_id)
           values (%s,'like','retry me','retry-1') on conflict (client_id) do nothing returning id"""
    ka.execute(q, (cat["food"],)); first = ka.fetchall()
    ka.execute(q, (cat["food"],)); second = ka.fetchall()
    ka.execute("select count(*) from submissions where client_id = 'retry-1'")
    check("retrying a submission is a clean no-op (no error, no duplicate)",
          len(first) == 1 and len(second) == 0 and ka.fetchone()[0] == 1)
    ka.execute("select count(*) from group_people where group_id = %s", (gid,))
    check("members see the whole roster through group_people", ka.fetchone()[0] >= 3)
    kx = as_user("x")
    kx.execute("select count(*) from group_people where group_id = %s", (gid,))
    check("outsiders see nobody through group_people", kx.fetchone()[0] == 0)
    kx.execute("select count(*) from group_invites"); check("outsiders cannot read invite codes", kx.fetchone()[0] == 0)

    # ---- invites -------------------------------------------------------------
    kb = as_user("b")
    kb.execute("select new_invite(%s)", (gid,)); check("members can mint invites", len(kb.fetchone()[0]) == 12)
    kx = as_user("x")
    try:
        kx.execute("select new_invite(%s)", (gid,)); ok = False
    except Exception:
        ok = True
    check("non-members cannot mint invites", ok)
    cur.execute("update group_invites set expires_at = now() - interval '1 day' where code = %s", (code,))
    kx = as_user("x")
    try:
        kx.execute("select join_group(%s)", (code,)); expired_ok = False
    except Exception as e:
        expired_ok = "expired" in str(e)
    check("expired invite is refused", expired_ok)

finally:
    sh([f"{PGBIN}/pg_ctl", "-D", data, "-m", "immediate", "stop"], user=run_user)
    shutil.rmtree(tmp, ignore_errors=True)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
