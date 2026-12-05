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
import { vennLayout } from "./geometry.js";
import { buildSky } from "./sky.js";
import { Sky } from "./sky-view.js";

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
  leaveSky();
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
   GROUP: the sky
   A full-bleed canvas with glass controls over it and a sheet
   underneath. Tapping a star or a bubble selects it; the sheet
   says what it is. The sheet also holds the plain-text version of
   everything the picture shows, so nothing depends on the canvas.
   ============================================================ */
let activeSky = null, activeCleanup = null;
function leaveSky() {
  activeCleanup?.(); activeCleanup = null;
  activeSky?.destroy(); activeSky = null;
  document.body.classList.remove("immersive");
}

const ICON = {
  back: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`,
  invite: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="8" r="3.5"/><path d="M3.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M19 8v6M16 11h6"/></svg>`,
  x: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`,
};
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));

async function viewGroup(gid, showInvite, stale) {
  const G = await loadGroup(gid);
  if (stale()) return;
  const { people, n, score } = G;
  const model = buildSky({ people, facets: G.facets, overlaps: G.overlaps, cats });
  const mine = n[me.id] || 0;
  const nameFor = (id) => (id === me.id ? "You" : nameOf(G.byId[id]));
  const catLabel = (id) => catsById[id]?.label || "";
  const catSlug = (id) => catsById[id]?.slug || "";
  const dotStyle = (id) => `background:var(--cat-${esc(catSlug(id))}, var(--ink-faint));color:var(--cat-${esc(catSlug(id))}, var(--ink-faint))`;
  const bodyById = Object.fromEntries(model.bodies.map((b) => [b.id, b]));
  const others = people.filter((p) => p.user_id !== me.id);

  bar({ title: "" });
  document.body.classList.add("immersive");
  $app.innerHTML = `
    <div class="sky-stage" id="stage">
      <canvas id="sky" role="img" tabindex="0"
        aria-label="Interest map: ${people.length} ${people.length === 1 ? "person" : "people"} and ${model.bodies.length} shared interests. The panel lists the same things as text."></canvas>
      <div class="sky-top">
        <a class="glass-btn glass" href="#/" aria-label="Back to your groups">${ICON.back}</a>
        <div class="glass glass-title"><b>${esc(G.group.name)}</b><span>${people.length} ${people.length === 1 ? "person" : "people"} · ${model.bodies.length} shared</span></div>
        <button class="glass-btn glass" id="inv" type="button" aria-label="Invite someone">${ICON.invite}</button>
      </div>
      <div class="sky-mode" id="mode" ${people.length < 2 ? "hidden" : ""}>
        <div class="glass seg2" id="seg" data-on="group" role="group" aria-label="Viewpoint">
          <i class="thumb"></i>
          <button type="button" data-mode="group" aria-pressed="true">Group</button>
          <button type="button" data-mode="you" aria-pressed="false">You</button>
        </div>
        <button class="glass focus-chip" id="unfocus" type="button" hidden></button>
      </div>
      <section class="glass sheet" id="sheet" aria-label="Details">
        <div class="sheet-head" id="sheetHead"><div class="sheet-grab"><i></i></div><div class="sheet-title" id="sheetTitle"></div></div>
        <div class="sheet-body" id="sheetBody"></div>
      </section>
    </div>`;
  window.scrollTo(0, 0);

  const stage = $("#stage"), sheet = $("#sheet"), body = $("#sheetBody"), titleEl = $("#sheetTitle");
  const sky = new Sky($("#sky"), { meId: me.id, nameOf: nameFor, catSlug, onSelect: (s) => setSel(s, true) });
  activeSky = sky;
  sky.setData(model, score);

  let sel = null, focus = null, detent = showInvite ? "half" : "peek", inviteOpen = !!showInvite;
  let H = 0, hFull = 0;

  /* ---- sheet geometry and drag ---------------------------------------- */
  const visible = (d) => (d === "peek" ? 94 : d === "half" ? Math.round(H * 0.5) : hFull);
  function applyDetent() {
    sheet.style.setProperty("--sheet-y", `${hFull - visible(detent)}px`);
    sky.setInsets({ top: 112, bottom: Math.min(visible(detent), H * 0.5) });
  }
  function measure() {
    H = stage.clientHeight; hFull = Math.round(H * 0.88);
    sheet.style.setProperty("--sheet-h", `${hFull}px`);
    applyDetent();
  }
  measure();
  const ro = new ResizeObserver(measure); ro.observe(stage);
  activeCleanup = () => ro.disconnect();

  const head = $("#sheetHead");
  let drag = null;
  head.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, a")) return;
    head.setPointerCapture?.(e.pointerId);
    drag = { y0: e.clientY, v0: visible(detent), v: visible(detent), lastY: e.clientY, lastT: performance.now(), vy: 0 };
    sheet.classList.add("dragging");
  });
  head.addEventListener("pointermove", (e) => {
    if (!drag) return;
    drag.v = clampN(drag.v0 - (e.clientY - drag.y0), 120, hFull);
    sheet.style.setProperty("--sheet-y", `${hFull - drag.v}px`);
    const now = performance.now();
    drag.vy = (e.clientY - drag.lastY) / Math.max(1, now - drag.lastT);
    drag.lastY = e.clientY; drag.lastT = now;
  });
  const endDrag = (e) => {
    if (!drag) return;
    sheet.classList.remove("dragging");
    if (Math.abs(e.clientY - drag.y0) < 6) detent = detent === "peek" ? "half" : "peek";      // a tap on the grabber
    else {
      const projected = drag.v - drag.vy * 160;                                              // let a flick carry on
      detent = [["peek", visible("peek")], ["half", visible("half")], ["full", visible("full")]]
        .sort((a, b) => Math.abs(a[1] - projected) - Math.abs(b[1] - projected))[0][0];
    }
    drag = null; applyDetent();
  };
  head.addEventListener("pointerup", endDrag);
  head.addEventListener("pointercancel", endDrag);

  /* ---- sheet content ------------------------------------------------------ */
  const rimClass = (b) => (b.rim === "dashed" ? "dashed" : b.rim === "double" ? "double" : "");
  const bodyRow = (b) => `<li><button class="row-btn" type="button" data-body="${esc(b.id)}">
      <span class="dot ${rimClass(b)}" style="${dotStyle(b.cat)}"></span>
      <span class="lbl">${esc(b.label)}<small>${esc(catLabel(b.cat))}</small></span>
      <span class="val">${b.count} of ${people.length}</span></button></li>`;

  function renderSheet() {
    if (sel?.kind === "body" && bodyById[sel.id]) return renderBody(bodyById[sel.id]);
    if (sel?.kind === "person" && G.byId[sel.id]) return renderPerson(sel.id);
    renderOverview();
  }

  function renderOverview() {
    titleEl.innerHTML = `<h2>Everyone</h2><span class="sub">${people.length} here</span>`;
    const ranked = [...others].map((p) => ({ p, s: score(me.id, p.user_id) }))
      .sort((a, b) => b.s - a.s || nameOf(a.p).localeCompare(nameOf(b.p)));
    body.innerHTML = `
      ${mine === 0 ? `<div class="notice"><strong>Add a few things about yourself</strong> and you'll start to show up in the picture.
        <div style="margin-top:8px"><a class="btn" style="display:inline-grid;place-items:center" href="#/me">Start</a></div></div>` : ""}
      <div id="invite-slot"></div>
      <div><h3>Common ground</h3>
        ${model.bodies.length
          ? `<ul class="inset">${model.bodies.map(bodyRow).join("")}</ul>`
          : `<p class="sheet-note">${people.length > 1 ? "Nothing shared yet. As people add more, the overlaps appear here and in the picture." : "Just you so far. Invite someone and the sky fills in."}</p>`}
      </div>
      <div><h3>People</h3>
        <ul class="inset">
          <li><button class="row-btn" type="button" data-person="${esc(me.id)}"><span class="dot" style="background:var(--ink)"></span>
            <span class="lbl">You<small>${mine} thing${mine === 1 ? "" : "s"}</small></span><span class="val"></span></button></li>
          ${ranked.map(({ p, s }) => `<li><button class="row-btn" type="button" data-person="${esc(p.user_id)}"><span class="dot" style="background:var(--ink)"></span>
            <span class="lbl">${esc(nameOf(p))}<small>${n[p.user_id] || 0} thing${(n[p.user_id] || 0) === 1 ? "" : "s"}</small></span>
            <span class="val">${s}%</span></button></li>`).join("")}
        </ul>
      </div>
      <div class="legend" aria-label="Key">
        <span><i class="dot" style="background:var(--ink-faint)"></i> shared like</span>
        <span><i class="dot dashed" style="background:var(--ink-faint);color:var(--ink-faint)"></i> shared dislike</span>
        <span><i class="dot double" style="background:var(--ink-faint);color:var(--ink-faint)"></i> shared dealbreaker</span>
        <span style="color:var(--sky-repel)">✕ opposite feelings</span>
      </div>
      <p class="sheet-note" style="text-align:center">Everyone sees concepts, never what anyone typed.</p>`;
    if (inviteOpen) renderInvite($("#invite-slot", body), gid);
  }

  function renderPerson(id) {
    const isMe = id === me.id;
    const s = isMe ? null : score(me.id, id);
    titleEl.innerHTML = `<h2>${esc(nameFor(id))}</h2><span class="sub">${isMe ? `${mine} thing${mine === 1 ? "" : "s"}` : `${s}% with you`}</span>
      <button class="btn quiet" id="done" type="button" style="min-height:32px;padding:0 var(--space-3)">Done</button>`;
    // "In common" means on the same side of it: both into it, or both against it.
    // Opposite feelings about the same thing is friction, and is listed separately.
    const side = (b, u) => b.members.find((m) => m.user === u)?.stance;
    const mutual = isMe ? [] : model.bodies.filter((b) => {
      const x = side(b, me.id), y = side(b, id);
      return x && y && (x === "like") === (y === "like");
    });
    const repel = isMe ? null : model.repels.find((r) => (r.a === me.id && r.b === id) || (r.a === id && r.b === me.id));
    const theirs = model.dust.filter((d) => d.user === id);
    const inBodies = model.bodies.filter((b) => b.members.some((m) => m.user === id));
    const viewing = focus === id;
    body.innerHTML = `
      <div class="sheet-actions">
        <button class="btn primary" id="from" type="button">${viewing ? "Back to group" : isMe ? "View from you" : `View from ${esc(short(nameOf(G.byId[id]), 12))}`}</button>
        <a class="btn" href="${isMe ? "#/me" : pairHref(gid, me.id, id)}">${isMe ? "Edit yours" : "Compare"}</a>
      </div>
      ${isMe && mine === 0 ? `<div class="notice">Nothing here yet. <a href="#/me">Add a few things</a> about yourself.</div>` : ""}
      ${!isMe ? `<div><h3>In common with you</h3>${mutual.length
          ? `<ul class="inset">${mutual.map(bodyRow).join("")}</ul>` : `<p class="sheet-note">Nothing shared yet.</p>`}</div>` : ""}
      ${repel ? `<div><h3>Feel differently about</h3><ul class="chips">${repel.concepts.map((c) => `<li class="chip dealbreaker"><span class="sym" aria-hidden="true">✕</span><span>${esc(c)}</span></li>`).join("")}</ul></div>` : ""}
      ${isMe && inBodies.length ? `<div><h3>You share</h3><ul class="inset">${inBodies.map(bodyRow).join("")}</ul></div>` : ""}
      ${theirs.length ? `<div><h3>${isMe ? "Only you" : `Only ${esc(nameOf(G.byId[id]))}`}</h3><ul class="chips">${theirs.map((d) => chip(d.concept, d.stance)).join("")}</ul></div>` : ""}`;
  }

  function renderBody(b) {
    titleEl.innerHTML = `<h2>${esc(b.label)}</h2><span class="sub">${b.count} of ${people.length}</span>
      <button class="btn quiet" id="done" type="button" style="min-height:32px;padding:0 var(--space-3)">Done</button>`;
    const into = b.members.filter((m) => m.stance === "like").length, against = b.count - into;
    body.innerHTML = `
      <p class="sheet-note"><span class="dot ${rimClass(b)}" style="${dotStyle(b.cat)};vertical-align:-2px;margin-right:6px"></span>${esc(catLabel(b.cat))}</p>
      <div><h3>Who</h3><ul class="chips">${b.members.map((m) =>
        chip(`${nameFor(m.user)}${m.concept !== b.label ? ` (${m.concept})` : ""}`, m.stance)).join("")}</ul></div>
      ${into && against ? `<p class="sheet-note">Opinions differ here: ${into} into it, ${against} against.</p>` : ""}`;
  }

  /* ---- selection and viewpoint -------------------------------------------- */
  function setSel(s, fromSky = false) {
    sel = s; sky.select(s); renderSheet();
    if (s && detent === "peek") { detent = "half"; applyDetent(); }
    else if (!s && fromSky && detent === "half") { detent = "peek"; applyDetent(); }
  }

  const seg = $("#seg"), chipEl = $("#unfocus");
  function updateMode() {
    const on = focus === null ? "group" : focus === me.id ? "you" : "none";
    seg.dataset.on = on;
    $$("button", seg).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === on)));
    if (focus && focus !== me.id) { chipEl.hidden = false; chipEl.innerHTML = `From ${esc(short(nameOf(G.byId[focus]), 12))} ${ICON.x}`; chipEl.setAttribute("aria-label", "Back to the group view"); }
    else chipEl.hidden = true;
  }
  function setFocus(id) {
    focus = id; sky.setFocus(id); updateMode(); renderSheet();
  }
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-mode]"); if (!b) return;
    setFocus(b.dataset.mode === "you" ? me.id : null);
  });
  chipEl.addEventListener("click", () => setFocus(null));

  /* ---- sheet clicks ------------------------------------------------------------ */
  body.addEventListener("click", (e) => {
    const bb = e.target.closest("[data-body]"); if (bb) return setSel({ kind: "body", id: bb.dataset.body });
    const pp = e.target.closest("[data-person]"); if (pp) return setSel({ kind: "person", id: pp.dataset.person });
    if (e.target.closest("#from")) return setFocus(focus === sel.id ? null : sel.id);
  });
  titleEl.addEventListener("click", (e) => { if (e.target.closest("#done")) setSel(null); });

  $("#inv").addEventListener("click", () => {
    inviteOpen = !inviteOpen;
    if (sel) setSel(null); else renderSheet();
    if (inviteOpen && detent === "peek") { detent = "half"; applyDetent(); }
  });

  renderSheet(); updateMode(); applyDetent();
}

// Clipboard with a fallback: navigator.clipboard needs a secure context and a
// user gesture, and some in-app browsers refuse it. The old-style select-and-copy
// still works in most of those.
async function copyText(text, field) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    if (field) { field.focus(); field.select(); field.setSelectionRange(0, text.length); }
    return document.execCommand("copy");
  } catch { return false; }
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
      <input type="text" id="linkfield" readonly value="${esc(link)}" aria-label="Invite link">
      <div class="row">
        <button class="btn primary grow" id="copy" type="button">Copy link</button>
        ${navigator.share ? `<button class="btn grow" id="share" type="button">Share…</button>` : ""}
        <button class="btn grow" id="newcode" type="button">New code</button>
      </div>
    </section>`;
    const field = $("#linkfield", slot);
    field.addEventListener("focus", () => field.select());
    $("#copy", slot).addEventListener("click", async () => {
      if (await copyText(link, field)) toast("Link copied.");
      else { field.focus(); field.select(); toast("Press and hold the link to copy it."); }
    });
    const shareBtn = $("#share", slot);
    if (shareBtn) shareBtn.addEventListener("click", async () => {
      try { await navigator.share({ title: CONFIG.NAME, text: `Join ${CONFIG.NAME}`, url: link }); }
      catch (e) { if (e.name !== "AbortError") { field.focus(); field.select(); toast("Couldn't open sharing. The link is selected."); } }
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
