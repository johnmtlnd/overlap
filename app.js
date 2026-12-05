/* ============================================================
   OVERLAP. The whole client.

   Hash-routed single page:
     #/                          your groups, start one, join one
     #/g/<group>                 the map of everyone in it
     #/g/<group>/p/<person>      you and them: the venn and the detail
     #/g/<group>/p/<a>?vs=<b>    any two people in the group
     #/me                        what you've said about yourself

   No framework. Each view builds a string, sets innerHTML, and
   binds what it needs. Anything that came from a person (display
   names, concepts, raw text) goes through esc() on the way in.
   ============================================================ */

import { CONFIG } from "./config.js";
import {
  api, ingest, isConfigured, consumeRedirect, loadUser,
  isSignedIn, sendMagicLink, signOut,
} from "./api.js";
import { layoutMap, scoreToDistance, vennLayout } from "./geometry.js";

const $app = document.getElementById("app");
const $bar = document.getElementById("bar");
const $toast = document.getElementById("toast");
const JOIN_KEY = "overlap.join";

/* ---- small helpers -------------------------------------------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));
const $ = (sel, root = $app) => root.querySelector(sel);
const $$ = (sel, root = $app) => [...root.querySelectorAll(sel)];
const uuid = () =>
  (globalThis.crypto?.randomUUID?.() ??
    "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 3) | 8).toString(16);
    }));

let toastTimer;
function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove("show"), 3200);
}

const STANCE = {
  like:        { label: "Into",        sym: "+", word: "into" },
  dislike:     { label: "Not into",    sym: "−", word: "not into" },
  dealbreaker: { label: "Dealbreaker", sym: "✕", word: "a dealbreaker" },
};
const chip = (concept, stance, extra = "") =>
  `<li class="chip ${stance} ${extra}"><span class="sym" aria-hidden="true">${STANCE[stance].sym}</span>` +
  `<span>${esc(concept)}</span><span class="sr">${STANCE[stance].word}</span></li>`;

const nameOf = (p) => (p && p.display_name && p.display_name.trim()) || "Someone";
const short = (s, n = 14) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function bar({ title, back, action = "" }) {
  $bar.innerHTML =
    (back ? `<a class="icon-btn" href="${back}" aria-label="Back">←</a>` : "") +
    `<h1>${esc(title)}</h1>${action}`;
}

function page(html) {
  $app.innerHTML = `<div class="page">${html}</div>`;
  window.scrollTo(0, 0);
}

/* ---- state ------------------------------------------------------ */
let me = null;
let cats = [];
let catsById = {};
let nav = 0;

/* ---- boot -------------------------------------------------------- */
async function boot() {
  consumeRedirect();

  // An invite link carries ?join=CODE. The magic-link round trip drops the
  // query string, so park the code locally and clean the address bar.
  const params = new URLSearchParams(location.search);
  if (params.get("join")) {
    try { localStorage.setItem(JOIN_KEY, params.get("join")); } catch {}
    history.replaceState(null, "", location.pathname + location.hash);
  }

  if (!isConfigured()) return viewSetup();
  if (!isSignedIn()) return viewSignIn();
  me = await loadUser();
  if (!me) return viewSignIn();

  try {
    cats = await api.categories();
    catsById = Object.fromEntries(cats.map((c) => [c.id, c]));
    await joinPending();
  } catch (e) {
    return viewError(e);
  }
  window.addEventListener("hashchange", route);
  route();
}

async function joinPending() {
  let code = null;
  try { code = localStorage.getItem(JOIN_KEY); } catch {}
  if (!code) return;
  try { localStorage.removeItem(JOIN_KEY); } catch {}
  try {
    const gid = await api.joinGroup(code);
    location.hash = `#/g/${gid}`;
    toast("You're in.");
  } catch (e) {
    toast(e.message);
  }
}

async function route() {
  const token = ++nav;
  const stale = () => token !== nav;
  const [path, qs] = location.hash.replace(/^#\/?/, "").split("?");
  const p = path.split("/").filter(Boolean);
  const q = new URLSearchParams(qs || "");
  try {
    if (!p.length) return await viewHome(stale);
    if (p[0] === "me") return await viewMe(stale);
    if (p[0] === "g" && p[1] && p[2] === "p" && p[3]) return await viewPair(p[1], p[3], q.get("vs"), stale);
    if (p[0] === "g" && p[1]) return await viewGroup(p[1], q.get("invite") === "1", stale);
    location.hash = "#/";
  } catch (e) {
    if (stale()) return;
    if (e.message === "not-signed-in") return viewSignIn();
    viewError(e);
  }
}

/* ============================================================
   SETUP / SIGN-IN / ERROR
   ============================================================ */
function viewSetup() {
  bar({ title: CONFIG.NAME });
  page(`<section class="card stack">
    <h2>Almost there</h2>
    <p>This copy isn't connected to a database yet. Open <code>config.js</code>, paste in
    your Supabase URL and anon key, and commit. SETUP.md step 6 shows where to find them.</p>
  </section>`);
}

function viewSignIn(note = "") {
  bar({ title: CONFIG.NAME });
  let joining = false;
  try { joining = !!localStorage.getItem(JOIN_KEY); } catch {}
  page(`<section class="card stack">
    <p class="lead">${joining ? "You've been invited to a group." : "See where your friends overlap."}</p>
    <p class="muted">${joining ? "Sign in and you'll land right inside it." : "Sign in with your email. No password, we send you a link."}</p>
    ${note ? `<div class="notice">${esc(note)}</div>` : ""}
    <form id="f" class="stack">
      <label class="field">Email
        <input type="email" name="email" autocomplete="email" inputmode="email" required placeholder="you@example.com">
      </label>
      <button class="btn primary" type="submit">Send the link</button>
      <div id="msg" class="small muted" role="status"></div>
    </form>
  </section>`);
  $("#f").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("button", e.target), msg = $("#msg");
    const email = new FormData(e.target).get("email").trim();
    btn.disabled = true; msg.textContent = "Sending…";
    try {
      await sendMagicLink(email);
      msg.textContent = "Check your inbox and tap the link. You can close this tab.";
    } catch (err) {
      msg.innerHTML = `<div class="notice err">${esc(err.message)}</div>`;
      btn.disabled = false;
    }
  });
}

function viewError(e) {
  bar({ title: CONFIG.NAME, back: "#/" });
  page(`<section class="card stack">
    <h2>That didn't work</h2>
    <div class="notice err">${esc(e.message || "Something went wrong.")}</div>
    <button class="btn" id="retry">Try again</button>
  </section>`);
  $("#retry").addEventListener("click", () => route());
}

/* ============================================================
   HOME
   ============================================================ */
async function viewHome(stale) {
  bar({ title: CONFIG.NAME, action: `<a class="btn" href="#/me" style="display:grid;place-items:center">You</a>` });
  const groups = await api.groups();
  if (stale()) return;
  page(`
    <section class="card">
      <h2>Your groups</h2>
      ${groups.length
        ? `<ul class="list">${groups.map((g) =>
            `<li><a class="person-row" href="#/g/${esc(g.id)}"><span class="name">${esc(g.name)}</span><span aria-hidden="true">→</span></a></li>`
          ).join("")}</ul>`
        : `<p class="muted">Nothing yet. Start one, or paste a code from a friend.</p>`}
    </section>
    <form class="card stack" id="create">
      <h2>Start a group</h2>
      <label class="field">Name
        <input type="text" name="name" maxlength="60" required placeholder="Friday people" autocomplete="off">
      </label>
      <button class="btn primary" type="submit">Create</button>
    </form>
    <form class="card stack" id="join">
      <h2>Join with a code</h2>
      <label class="field">Invite code
        <input type="text" name="code" maxlength="24" required autocapitalize="characters" autocomplete="off" placeholder="A1B2C3D4E5F6">
      </label>
      <button class="btn" type="submit">Join</button>
    </form>`);

  $("#create").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("button", e.target); btn.disabled = true;
    try {
      const rows = await api.createGroup(new FormData(e.target).get("name"));
      location.hash = `#/g/${rows[0].out_group}?invite=1`;
    } catch (err) { toast(err.message); btn.disabled = false; }
  });
  $("#join").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("button", e.target); btn.disabled = true;
    try {
      const gid = await api.joinGroup(new FormData(e.target).get("code"));
      location.hash = `#/g/${gid}`;
    } catch (err) { toast(err.message); btn.disabled = false; }
  });
}

/* ============================================================
   GROUP DATA
   ============================================================ */
async function loadGroup(gid) {
  const [groups, people, compat, overlaps] = await Promise.all([
    api.groups(), api.people(gid), api.compat(gid), api.overlaps(gid),
  ]);
  const group = groups.find((g) => g.id === gid);
  if (!group) throw new Error("You're not in that group.");
  const facets = await api.facets(people.map((p) => p.user_id));

  const byId = Object.fromEntries(people.map((p) => [p.user_id, p]));
  const n = Object.fromEntries(people.map((p) => [p.user_id, 0]));
  for (const f of facets) if (f.user_id in n) n[f.user_id]++;
  const pair = new Map(compat.map((r) => [pairKey(r.user_a, r.user_b), r]));
  const score = (a, b) => (pair.get(pairKey(a, b))?.score ?? 0);
  return { gid, group, people, byId, n, pair, score, overlaps, facets };
}

const pairHref = (gid, a, b) =>
  a === me.id ? `#/g/${gid}/p/${b}` : `#/g/${gid}/p/${a}?vs=${b}`;

/* ============================================================
   GROUP: the map
   ============================================================ */
async function viewGroup(gid, showInvite, stale) {
  const G = await loadGroup(gid);
  if (stale()) return;
  const { people, n, score } = G;
  const others = people.filter((p) => p.user_id !== me.id);
  const mine = n[me.id] || 0;

  bar({
    title: G.group.name, back: "#/",
    action: `<button class="btn" id="inv" type="button">Invite</button>`,
  });

  const ids = people.map((p) => p.user_id);
  const pos = layoutMap(ids, (a, b) => scoreToDistance(score(a, b)));
  const nmax = Math.max(1, ...ids.map((i) => n[i]));
  const SCALE = 0.74;

  const nodes = people.map((p) => {
    const c = pos[p.user_id], cx = c.x * SCALE, cy = c.y * SCALE;
    const r = 0.07 + 0.16 * Math.sqrt(n[p.user_id] / nmax);
    const isMe = p.user_id === me.id;
    const s = isMe ? null : score(me.id, p.user_id);
    const label = isMe ? "You" : nameOf(p);
    const aria = isMe ? "You" : `${nameOf(p)}, ${s} percent with you`;
    const href = isMe ? "#/me" : pairHref(gid, me.id, p.user_id);
    return `<a href="${href}" aria-label="${esc(aria)}">
      <circle class="halo${isMe ? " me" : ""}" cx="${cx.toFixed(3)}" cy="${cy.toFixed(3)}" r="${r.toFixed(3)}"/>
      <circle class="dot" cx="${cx.toFixed(3)}" cy="${cy.toFixed(3)}" r="0.022"/>
      <text class="label" x="${cx.toFixed(3)}" y="${(cy + r + 0.1).toFixed(3)}" font-size="0.075">${esc(short(label))}</text>
    </a>`;
  }).join("");

  const ranked = others
    .map((p) => ({ p, r: G.pair.get(pairKey(me.id, p.user_id)), s: score(me.id, p.user_id) }))
    .sort((a, b) => b.s - a.s || nameOf(a.p).localeCompare(nameOf(b.p)));

  page(`
    ${mine === 0 ? `<div class="notice"><strong>Add a few things about yourself</strong> and you'll appear on the map.
      <div style="margin-top:8px"><a class="btn" style="display:inline-grid;place-items:center" href="#/me">Start</a></div></div>` : ""}
    <div id="invite-slot"></div>
    <section class="card">
      <h2>The map</h2>
      ${people.length > 1
        ? `<svg class="viz map" viewBox="-1.2 -1.2 2.4 2.4" role="group" aria-label="Map of ${people.length} people. Closer together means more in common.">${nodes}</svg>
           <p class="small muted" style="margin:8px 0 0">Closer means more in common. Bigger means more said. Tap anyone.</p>`
        : `<p class="muted">Just you so far. Send an invite and the map fills in.</p>`}
    </section>
    ${ranked.length ? `<section class="card">
      <h2>You and everyone</h2>
      <ul class="list">${ranked.map(({ p, r, s }) => `<li>
        <a class="person-row" href="${pairHref(gid, me.id, p.user_id)}">
          <span class="name">${esc(nameOf(p))}</span>
          <span class="score">${s}<span class="small muted">%</span></span>
          <span class="meta">${r ? `${r.matches} in common` : "nothing yet"}${r && r.shared_dealbreakers ? ` · ${r.shared_dealbreakers} shared dealbreaker${r.shared_dealbreakers > 1 ? "s" : ""}` : ""}${r && r.friction ? ` · ${r.friction} friction` : ""}</span>
          <span class="bar-meter" aria-hidden="true"><i style="width:${s}%"></i></span>
        </a></li>`).join("")}</ul>
    </section>` : ""}
    <p class="small muted" style="text-align:center">${people.length} in this group. Everyone sees concepts, never what anyone typed.</p>
  `);

  const slot = $("#invite-slot");
  const toggle = async () => {
    if (slot.firstChild) { slot.innerHTML = ""; return; }
    await renderInvite(slot, gid);
  };
  $("#inv", $bar).addEventListener("click", toggle);
  if (showInvite) renderInvite(slot, gid);
}

async function renderInvite(slot, gid) {
  slot.innerHTML = `<section class="card"><p class="muted"><span class="spin"></span> Getting a code…</p></section>`;
  try {
    let list = (await api.invites(gid)).filter((i) => !i.revoked && new Date(i.expires_at) > new Date());
    if (!list.length) { await api.newInvite(gid); list = (await api.invites(gid)).filter((i) => !i.revoked); }
    const inv = list[0];
    const link = `${location.origin}${location.pathname}?join=${inv.code}`;
    slot.innerHTML = `<section class="card stack">
      <h2>Invite someone</h2>
      <p class="muted small">Anyone with this can join. It expires ${esc(new Date(inv.expires_at).toLocaleDateString())}.</p>
      <div class="code" aria-label="Invite code">${esc(inv.code)}</div>
      <div class="row">
        <button class="btn primary grow" id="share" type="button">${navigator.share ? "Share link" : "Copy link"}</button>
        <button class="btn grow" id="newcode" type="button">New code</button>
      </div>
    </section>`;
    $("#share", slot).addEventListener("click", async () => {
      try {
        if (navigator.share) await navigator.share({ title: CONFIG.NAME, text: `Join ${CONFIG.NAME}`, url: link });
        else { await navigator.clipboard.writeText(link); toast("Link copied."); }
      } catch (e) { if (e.name !== "AbortError") toast(link); }
    });
    $("#newcode", slot).addEventListener("click", async () => {
      try { await api.newInvite(gid); } catch (e) { return toast(e.message); }
      slot.innerHTML = ""; renderInvite(slot, gid);
    });
  } catch (e) {
    slot.innerHTML = `<div class="notice err">${esc(e.message)}</div>`;
  }
}

/* ============================================================
   PAIR: the venn and the detail
   ============================================================ */
async function viewPair(gid, uid, vs, stale) {
  const G = await loadGroup(gid);
  if (stale()) return;
  const { people, byId, n } = G;

  let A, B;
  if (vs) { A = uid; B = vs; }
  else if (uid !== me.id) { A = me.id; B = uid; }
  else { A = me.id; B = (people.find((p) => p.user_id !== me.id) || {}).user_id; }
  if (!byId[A] || (B && !byId[B])) throw new Error("That person isn't in this group.");

  bar({ title: B ? `${A === me.id ? "You" : nameOf(byId[A])} & ${B === me.id ? "you" : nameOf(byId[B])}` : "You", back: `#/g/${gid}` });
  if (!B) return page(`<section class="card"><p class="muted">Nobody else is here yet.</p></section>`);

  const label = (id) => (id === me.id ? "You" : nameOf(byId[id]));
  const row = G.pair.get(pairKey(A, B));
  const sc = G.score(A, B);

  // Orient each overlap row so "mine" always belongs to A.
  const rows = G.overlaps
    .filter((o) => pairKey(o.user_a, o.user_b) === pairKey(A, B))
    .map((o) => (o.user_a === A
      ? { cat: o.category_id, a: { c: o.concept_a, s: o.stance_a }, b: { c: o.concept_b, s: o.stance_b }, w: Number(o.weight) }
      : { cat: o.category_id, a: { c: o.concept_b, s: o.stance_b }, b: { c: o.concept_a, s: o.stance_a }, w: Number(o.weight) }));

  const positive = rows.filter((r) => r.w > 0);
  const friction = rows.filter((r) => r.w < 0);
  const dbl = positive.filter((r) => r.a.s === "dealbreaker" && r.b.s === "dealbreaker");
  const likes = positive.filter((r) => r.a.s === "like" && r.b.s === "like");
  const dislikes = positive.filter((r) => !dbl.includes(r) && !likes.includes(r));

  const v = vennLayout(n[A], n[B], positive.length);
  const cy = 28;
  const venn = `<svg class="viz venn" viewBox="0 0 100 62" role="img"
      aria-label="${esc(label(A))} and ${esc(label(B))}: ${positive.length} things in common out of ${n[A]} and ${n[B]}">
    <circle class="set a" cx="${v.ax.toFixed(2)}" cy="${cy}" r="${v.rA.toFixed(2)}"/>
    <circle class="set b" cx="${v.bx.toFixed(2)}" cy="${cy}" r="${v.rB.toFixed(2)}"/>
    <text class="count" x="${v.labelX.toFixed(2)}" y="${cy + 3}">${positive.length}</text>
    <text class="name" x="${v.ax.toFixed(2)}" y="${(cy + v.rA + 6).toFixed(2)}">${esc(short(label(A), 16))}</text>
    <text class="sub" x="${v.ax.toFixed(2)}" y="${(cy + v.rA + 10).toFixed(2)}">${n[A]} said</text>
    <text class="name" x="${v.bx.toFixed(2)}" y="${(cy + v.rB + 6).toFixed(2)}">${esc(short(label(B), 16))}</text>
    <text class="sub" x="${v.bx.toFixed(2)}" y="${(cy + v.rB + 10).toFixed(2)}">${n[B]} said</text>
  </svg>`;

  const tag = (r) => {
    const same = r.a.c === r.b.c;
    const cat = catsById[r.cat]?.label || "";
    return `<li class="chip ${r.a.s}"><span class="sym" aria-hidden="true">${STANCE[r.a.s].sym}</span>` +
      `<span>${esc(r.a.c)}${same ? "" : ` ≈ ${esc(r.b.c)}`}</span>` +
      (cat ? `<span class="sub-chip">${esc(cat)}</span>` : "") + `</li>`;
  };
  const section = (title, list) => list.length
    ? `<h3>${title}</h3><ul class="chips">${list.map(tag).join("")}</ul>` : "";

  const frictionHtml = friction.length ? `<h3>Friction</h3><ul class="list">${friction.map((r) => `<li class="friction">
      <span class="chip ${r.a.s}" style="justify-self:start"><span class="sym" aria-hidden="true">${STANCE[r.a.s].sym}</span>${esc(r.a.c)}</span>
      <span class="vs">${esc(label(A))}: ${STANCE[r.a.s].word} · ${esc(label(B))}: ${STANCE[r.b.s].word}${r.a.c === r.b.c ? "" : ` (${esc(r.b.c)})`}</span>
    </li>`).join("")}</ul>` : "";

  // Everything each person has said, grouped by category, with the
  // shared ones filled in. Concepts only.
  const sharedKey = (side) => new Set(positive.map((r) => `${r.cat}|${r[side].c}|${r[side].s}`));
  const sharedA = sharedKey("a"), sharedB = sharedKey("b");
  const profile = (id, shared) => {
    const fs = G.facets.filter((f) => f.user_id === id);
    if (!fs.length) return `<p class="muted small">Nothing yet.</p>`;
    return cats.map((c) => {
      const inCat = fs.filter((f) => f.category_id === c.id);
      if (!inCat.length) return "";
      return `<h3>${esc(c.label)}</h3><ul class="chips">${inCat.map((f) =>
        chip(f.concept, f.stance, shared.has(`${c.id}|${f.concept}|${f.stance}`) ? "shared" : "")).join("")}</ul>`;
    }).join("");
  };

  const opts = (sel, other) => people.filter((p) => p.user_id !== other)
    .map((p) => `<option value="${esc(p.user_id)}"${p.user_id === sel ? " selected" : ""}>${esc(label(p.user_id))}</option>`).join("");

  page(`
    <section class="card">
      ${venn}
      <div class="score-line">
        <span class="score-big">${sc}<span class="small muted">%</span></span>
        <span class="muted small">${row ? `${row.matches} in common` : "nothing in common yet"}${row && row.shared_dealbreakers ? ` · ${row.shared_dealbreakers} shared dealbreaker${row.shared_dealbreakers > 1 ? "s" : ""}` : ""}${row && row.friction ? ` · ${row.friction} friction` : ""}</span>
      </div>
      ${section("Shared dealbreakers", dbl)}
      ${section("Shared likes", likes)}
      ${section("Shared dislikes", dislikes)}
      ${frictionHtml}
      ${!rows.length ? `<p class="muted">Nothing overlaps yet. It gets interesting once both of you have added more.</p>` : ""}
    </section>
    <section class="card">
      <h2>${esc(label(B))}</h2>
      ${profile(B, sharedB)}
    </section>
    <section class="card">
      <h2>${esc(label(A))}</h2>
      ${profile(A, sharedA)}
    </section>
    <section class="card stack">
      <h2>Compare anyone</h2>
      <div class="row">
        <select class="grow" id="selA" aria-label="First person">${opts(A, B)}</select>
        <select class="grow" id="selB" aria-label="Second person">${opts(B, A)}</select>
      </div>
    </section>
    <p class="small muted" style="text-align:center">Filled in means you both said it. These are short concepts pulled from what people typed, never the words themselves.</p>
  `);
  const go = () => { location.hash = pairHref(gid, $("#selA").value, $("#selB").value); };
  $("#selA").addEventListener("change", go);
  $("#selB").addEventListener("change", go);
}

/* ============================================================
   ME: what you've said
   ============================================================ */
const M = { subs: [], facets: [], busy: new Set(), profile: null };

async function viewMe(stale) {
  bar({
    title: "You", back: "#/",
    action: `<button class="btn quiet" id="out" type="button">Sign out</button>`,
  });
  const [subs, facets, prof] = await Promise.all([api.mySubmissions(), api.facets([me.id]), api.profile(me.id)]);
  if (stale()) return;
  M.subs = subs; M.facets = facets; M.profile = prof[0] || null;
  renderMe();
  $("#out", $bar).addEventListener("click", () => { signOut(); location.hash = ""; location.reload(); });
}

function renderMe() {
  // A save can finish after you've navigated away. Never paint over another page.
  if (!location.hash.startsWith("#/me")) return;

  // Re-rendering rebuilds the page, so carry unsent drafts and the scroll position across.
  const y = window.scrollY;
  const drafts = {};
  $$("section[data-cat]").forEach((sec) => {
    const t = $("textarea", sec), st = $("input[name=stance]:checked", sec);
    if (t && t.value) drafts[sec.dataset.cat] = { text: t.value, stance: st && st.value };
  });

  const factsBy = {};
  for (const f of M.facets) (factsBy[f.submission_id] ||= []).push(f);

  const subHtml = (s) => {
    const busy = s.status === "pending" || M.busy.has(s.id);
    const fs = factsBy[s.id] || [];
    return `<li data-id="${esc(s.id)}" class="stack" style="gap:6px">
      <div class="row" style="justify-content:space-between;flex-wrap:nowrap;align-items:flex-start">
        <div><span class="chip ${s.stance}"><span class="sym" aria-hidden="true">${STANCE[s.stance].sym}</span>${STANCE[s.stance].label}</span>
          <span style="margin-left:6px">${esc(s.raw_text)}</span></div>
        <button class="btn quiet del" type="button" aria-label="Delete" style="min-height:36px;padding:0 10px">✕</button>
      </div>
      ${busy ? `<div class="status"><span class="spin"></span> Working out what to share…</div>` : ""}
      ${s.status === "failed" ? `<div class="notice err">${esc(s.error || "Couldn't process that.")}
          <div style="margin-top:6px"><button class="btn retry" type="button" style="min-height:36px">Try again</button></div></div>` : ""}
      ${s.status === "done" && fs.length
        ? `<div class="status">Shared as</div><ul class="chips">${fs.map((f) => chip(f.concept, f.stance)).join("")}</ul>` : ""}
    </li>`;
  };

  const catHtml = cats.map((c) => {
    const mine = M.subs.filter((s) => s.category_id === c.id);
    return `<section class="card stack" data-cat="${esc(c.id)}">
      <div><h2>${esc(c.label)}</h2><p class="muted small" style="margin:0">${esc(c.prompt)}</p></div>
      ${mine.length ? `<ul class="list">${mine.map(subHtml).join("")}</ul>` : ""}
      <form class="stack add">
        <label class="field"><span class="sr">${esc(c.label)}</span>
          <textarea name="text" maxlength="500" rows="2" placeholder="Write it however you like" required></textarea>
        </label>
        <div class="seg" role="radiogroup" aria-label="How do you feel about it">
          ${["like", "dislike", "dealbreaker"].map((k, i) => `
            <input type="radio" name="stance" id="st-${esc(c.id)}-${k}" value="${k}"${i === 0 ? " checked" : ""}>
            <label for="st-${esc(c.id)}-${k}">${STANCE[k].label}</label>`).join("")}
        </div>
        <button class="btn" type="submit">Add</button>
      </form>
    </section>`;
  }).join("");

  page(`
    <form class="card stack" id="nameform">
      <h2>Your name</h2>
      <p class="muted small" style="margin:0">What your friends see on the map.</p>
      <div class="row"><input class="grow" type="text" name="name" maxlength="40" value="${esc(M.profile?.display_name || "")}" autocomplete="nickname" aria-label="Display name">
      <button class="btn" type="submit">Save</button></div>
    </form>
    <div class="notice">Write what you like, don't like, and can't stand. Your words stay private to you.
      Friends see a short concept pulled from each one, like <em>cats</em> or <em>olive green</em>.</div>
    ${catHtml}
  `);

  $("#nameform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = new FormData(e.target).get("name").trim();
    try { await api.setDisplayName(me.id, name); M.profile = { ...(M.profile || {}), display_name: name }; toast("Saved."); }
    catch (err) { toast(err.message); }
  });

  $$("section[data-cat]").forEach((sec) => {
    const catId = sec.dataset.cat;
    $(".add", sec).addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const text = String(fd.get("text")).trim();
      if (!text) return;
      // Clear the box now. The re-render below carries unsent drafts across, so
      // leaving the text here would keep it in the box and invite a double submit.
      e.target.reset();
      await addSubmission(catId, fd.get("stance"), text);
    });
    $$("li[data-id]", sec).forEach((li) => {
      const id = li.dataset.id;
      $(".del", li).addEventListener("click", async () => {
        try { await api.deleteSubmission(id); await refreshMe(); } catch (err) { toast(err.message); }
      });
      const retry = $(".retry", li);
      if (retry) retry.addEventListener("click", () => process(id));
    });
  });

  // restore drafts and scroll
  $$("section[data-cat]").forEach((sec) => {
    const d = drafts[sec.dataset.cat];
    if (!d) return;
    $("textarea", sec).value = d.text;
    const r = d.stance && $(`input[name=stance][value=${d.stance}]`, sec);
    if (r) r.checked = true;
  });
  window.scrollTo(0, y);
}

async function refreshMe() {
  const [subs, facets] = await Promise.all([api.mySubmissions(), api.facets([me.id])]);
  M.subs = subs; M.facets = facets;
  if (location.hash.startsWith("#/me")) renderMe();
}

async function addSubmission(category_id, stance, raw_text) {
  const client_id = uuid();
  try {
    let created = await api.createSubmission({ category_id, stance, raw_text, client_id });
    let sub = created && created[0];
    if (!sub) sub = (await api.submissionByClientId(client_id))[0];
    await refreshMe();
    await process(sub.id);
  } catch (err) {
    toast(err.message);
    await refreshMe().catch(() => {});
    // saving failed outright: give the person their words back
    const box = document.querySelector(`section[data-cat="${CSS.escape(category_id)}"] textarea`);
    if (box && !box.value) box.value = raw_text;
  }
}

async function process(id) {
  M.busy.add(id);
  renderMe();
  try { await ingest(id); }
  catch (err) { if (err.message === "not-signed-in") return viewSignIn(); toast(err.message); }
  finally { M.busy.delete(id); }
  await refreshMe();
}

/* ---- go ---------------------------------------------------------- */
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
boot().catch((e) => viewError(e));
