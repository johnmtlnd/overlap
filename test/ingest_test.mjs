// Runs functions/ingest/index.ts for real (types stripped by Node), against a
// fake Supabase client and faked Anthropic/OpenAI responses. Checks the flow
// and every failure path, not the model's judgement. That needs a live key.
//
//   node --experimental-strip-types test/ingest_test.mjs

import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
let src = readFileSync(join(here, "..", "functions", "ingest", "index.ts"), "utf8");
src = src.replace(/import \{ createClient \} from "jsr:[^"]+";/, "const createClient = globalThis.__createClient;");
const dir = mkdtempSync(join(tmpdir(), "ingest-"));
writeFileSync(join(dir, "ingest.ts"), src);

let passed = 0, failed = 0;
const check = (name, cond, detail = "") => {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failed++; console.log(`  FAIL ${name} ${detail}`); }
};

/* ---- fake supabase -------------------------------------------------- */
let db;
const reset = (over = {}) => {
  db = {
    submissions: [{
      id: "s1", user_id: "u1", category_id: "cat-animals", stance: "like", status: "pending",
      raw_text: "I love felines", categories: { label: "Animals" },
    }],
    facets: [],
    user: { id: "u1" },
    ...over,
  };
};

function builder(table, mode) {
  const q = { table, filters: {}, op: "select", payload: null, head: false };
  const b = {
    select(_cols, opts) { q.op = q.op === "select" ? "select" : q.op; q.head = !!opts?.head; q.count = opts?.count; return b; },
    eq(k, v) { q.filters[k] = v; return b; },
    delete() { q.op = "delete"; return b; },
    insert(rows) { q.op = "insert"; q.payload = rows; return b; },
    update(p) { q.op = "update"; q.payload = p; return b; },
    maybeSingle() { return Promise.resolve(run(true)); },
    then(res, rej) { return Promise.resolve(run(false)).then(res, rej); },
  };
  function match(r) { return Object.entries(q.filters).every(([k, v]) => r[k] === v); }
  function run(single) {
    const rows = db[q.table];
    if (q.op === "select") {
      // user-scoped client only ever sees the caller's own submissions
      const mine = mode === "user" && q.table === "submissions" ? rows.filter((r) => r.user_id === db.user?.id) : rows;
      const found = mine.filter(match);
      if (q.head) return { count: found.length, data: null };
      return { data: single ? (found[0] ?? null) : found };
    }
    if (q.op === "delete") { db[q.table] = rows.filter((r) => !match(r)); return {}; }
    if (q.op === "insert") { if (db.failInsert) return { error: { message: "boom" } }; rows.push(...q.payload); return {}; }
    if (q.op === "update") { rows.filter(match).forEach((r) => Object.assign(r, q.payload)); return {}; }
  }
  return b;
}

globalThis.__createClient = (_url, key) => {
  const mode = key === "anon" ? "user" : "service";
  return {
    auth: { getUser: async () => ({ data: { user: mode === "user" ? db.user : null } }) },
    from: (t) => builder(t, mode),
  };
};

/* ---- fake env, Deno, fetch ------------------------------------------ */
const env = { SUPABASE_URL: "http://x", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service",
              ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o" };
let handler;
globalThis.Deno = { env: { get: (k) => env[k] }, serve: (h) => { handler = h; } };

let claudeReply = () => '[{"concept":"cats","stance":"like"}]';
let claudeStatus = 200;
const seen = { claude: [], embed: [] };
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  if (String(url).includes("anthropic")) {
    seen.claude.push(body);
    if (claudeStatus !== 200) return new Response("overloaded", { status: claudeStatus });
    return Response.json({ content: [{ type: "text", text: claudeReply(body) }] });
  }
  seen.embed.push(body);
  return Response.json({ data: body.input.map((_, i) => ({ index: i, embedding: [i + 0.5, 1, 0] })).reverse() });
};

await import(pathToFileURL(join(dir, "ingest.ts")).href);

const call = (body, headers = { Authorization: "Bearer t" }) =>
  handler(new Request("http://x/ingest", { method: "POST", headers, body: JSON.stringify(body) }));

/* ---- cases ------------------------------------------------------------ */
reset();
let r = await call({ submission_id: "s1" });
let j = await r.json();
check("happy path returns ok with the concepts", r.status === 200 && j.ok && j.facets[0].concept === "cats");
check("facet row carries category_id from the submission", db.facets[0]?.category_id === "cat-animals");
check("facet row carries the author, not the caller's claim", db.facets[0]?.user_id === "u1");
check("embedding is stored in pgvector text form", db.facets[0]?.embedding === "[0.5,1,0]");
check("submission flips to done", db.submissions[0].status === "done" && db.submissions[0].processed_at);
check("raw text never lands in the facets table", !JSON.stringify(db.facets).includes("felines"));
check("only the concept is embedded, not the raw note", seen.embed[0].input.length === 1 && seen.embed[0].input[0] === "cats");
const sent = JSON.parse(seen.claude[0].messages[0].content);
check("model is told the category, default stance and note", sent.category === "Animals" && sent.default_stance === "like" && sent.note === "I love felines");
check("model call is deterministic", seen.claude[0].temperature === 0);

// idempotent: same request again must not duplicate
r = await call({ submission_id: "s1" }); j = await r.json();
check("retry after success is a cached no-op", j.cached === true && db.facets.length === 1);

// embeddings come back out of order; they must be re-sorted by index
reset();
claudeReply = () => '[{"concept":"cats","stance":"like"},{"concept":"loud bars","stance":"dislike"}]';
await call({ submission_id: "s1" });
check("embeddings are re-ordered by index (cats gets vector 0)",
  db.facets.find((f) => f.concept === "cats").embedding === "[0.5,1,0]" &&
  db.facets.find((f) => f.concept === "loud bars").embedding === "[1.5,1,0]");
check("model can override the default stance per concept", db.facets.find((f) => f.concept === "loud bars").stance === "dislike");

// forgiving parse + sanitising
reset();
claudeReply = () => 'Sure! ```json\n[{"concept":"  Olive   Drab ","stance":"like"},{"concept":"call me 5551234567","stance":"like"},{"concept":"a@b.com","stance":"like"},{"concept":"https://x.y","stance":"like"},{"concept":"this is far too many words to be a concept","stance":"like"},{"concept":"tea","stance":"nonsense"},{"concept":"tea","stance":"like"},{"nope":1}]\n```';
await call({ submission_id: "s1" });
const got = db.facets.map((f) => `${f.concept}:${f.stance}`);
check("fenced JSON with chatter still parses", got.length > 0);
check("concepts are lowercased and whitespace-collapsed", got.includes("olive drab:like"), JSON.stringify(got));
check("phone numbers, emails, urls and essays are dropped",
  !got.some((g) => /555|@|http|too many/.test(g)), JSON.stringify(got));
check("unknown stance falls back to the submission's default and dedupes", got.filter((g) => g === "tea:like").length === 1, JSON.stringify(got));

// caps
reset();
claudeReply = () => JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ concept: `thing ${i}`, stance: "like" })));
await call({ submission_id: "s1" });
check("a single note yields at most 8 facets", db.facets.length === 8, String(db.facets.length));

// nothing usable
reset(); claudeReply = () => "[]";
const embedCallsBefore = seen.embed.length;
r = await call({ submission_id: "s1" });
check("nothing usable returns 422 and marks failed", r.status === 422 && db.submissions[0].status === "failed" && /naming the thing/i.test(db.submissions[0].error));
check("nothing usable makes no embeddings call", seen.embed.length === embedCallsBefore);

// garbage that isn't JSON at all
reset(); claudeReply = () => "I'm sorry, I can't help with that.";
r = await call({ submission_id: "s1" });
check("non-JSON model reply is treated as nothing usable", r.status === 422);

// upstream failure
reset(); claudeStatus = 529;
r = await call({ submission_id: "s1" });
check("Claude outage returns 502 and marks the submission failed", r.status === 502 && db.submissions[0].status === "failed");
claudeStatus = 200; claudeReply = () => '[{"concept":"cats","stance":"like"}]';

// db failure surfaces as failed, not as a silent success
reset({ failInsert: true });
r = await call({ submission_id: "s1" });
check("insert failure is reported, not swallowed", r.status === 502 && db.submissions[0].status === "failed");

// auth and ownership
reset({ user: null });
r = await call({ submission_id: "s1" });
check("no user returns 401", r.status === 401);
reset({ user: { id: "someone-else" } });
r = await call({ submission_id: "s1" });
check("someone else's submission returns 404 and is left alone", r.status === 404 && db.submissions[0].status === "pending" && db.facets.length === 0);
reset(); r = await call({});
check("missing submission_id returns 400", r.status === 400);

// per-user cap
reset({ facets: Array.from({ length: 200 }, (_, i) => ({ id: i, user_id: "u1", concept: "x", submission_id: "old" })) });
r = await call({ submission_id: "s1" });
check("user at the 200-facet cap gets 429", r.status === 429 && db.submissions[0].status === "failed");

// CORS preflight
r = await handler(new Request("http://x/ingest", { method: "OPTIONS" }));
check("OPTIONS preflight answers ok", r.status === 200);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
