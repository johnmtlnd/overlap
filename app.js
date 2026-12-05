/* ============================================================
   OVERLAP. The whole client.

   Hash-routed single page:
     #/                          you: your groups, invites, start or join one
     #/welcome                   the first-run explainer (?again=1 to replay it)
     #/you                       what you've said, and a place to add more
     #/g/<group>                 the picture of everyone in it
     #/g/<group>/p/<person>      you and them
     #/g/<group>/p/<a>?vs=<b>    any two people in the group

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
import { buildSky, shareOf, pairKey } from "./sky.js";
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
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));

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
const catVar = (catId) => `var(--cat-${esc(catsById[catId]?.slug || "")}, var(--ink-faint))`;
const cdot = (catId) => `<i class="cdot" style="--c:${catVar(catId)}" aria-hidden="true"></i>`;
const chip = (concept, stance, catId = null, extra = "") =>
  `<li class="chip ${stance} ${extra}">${catId ? cdot(catId) : `<span class="sym" aria-hidden="true">${STANCE[stance].sym}</span>`}` +
  `<span>${esc(concept)}</span><span class="sr">${STANCE[stance].word}</span></li>`;

const nameOf = (p) => (p && p.display_name && p.display_name.trim()) || "Someone";
const short = (s, n = 14) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const initial = (s) => (String(s || "?").trim()[0] || "?").toUpperCase();

const ICON = {
  back: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`,
  invite: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="8" r="3.5"/><path d="M3.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M19 8v6M16 11h6"/></svg>`,
  x: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  chev: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>`,
};

// Overlapping circles, one per member (up to four): the app's mark, used for groups.
function glyph(n, size = 40) {
  const k = clampN(n, 1, 4), r = 9, step = 9.5;
  const w = r * 2 + step * (k - 1);
  const circles = Array.from({ length: k }, (_, i) =>
    `<circle cx="${r + i * step}" cy="${r}" r="${r - 0.75}"/>`).join("");
  return `<svg class="glyph" viewBox="-1 -1 ${w + 2} ${r * 2 + 2}" style="width:${size}px" aria-hidden="true">${circles}</svg>`;
}

function bar({ title = "", back, action = "" }) {
  $bar.innerHTML =
    (back ? `<a class="glass-btn glass" href="${back}" aria-label="Back">${ICON.back}</a>` : "") +
    `<h1>${esc(title)}</h1>${action}`;
}

function page(html, cls = "") {
  $app.innerHTML = `<div class="page ${cls}">${html}</div>`;
  window.scrollTo(0, 0);
}

/* ---- state ------------------------------------------------------ */
let me = null;
let cats = [];
let catsById = {};
let nav = 0;
let afterWelcome = "#/";

const ONBOARD_KEY = () => `overlap.onboarded.${me.id}`;
const onboarded = () => { try { return localStorage.getItem(ONBOARD_KEY()) === "1"; } catch { return true; } };
const markOnboarded = () => { try { localStorage.setItem(ONBOARD_KEY(), "1"); } catch {} };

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

  let joined = null;
  try {
    cats = await api.categories();
    catsById = Object.fromEntries(cats.map((c) => [c.id, c]));
    if (!onboarded()) {
      // Anyone who already has a name and has said something has been here before.
      const [prof, subs] = await Promise.all([api.profile(me.id), api.mySubmissions()]);
      if (prof[0]?.display_name?.trim() && subs.length) markOnboarded();
    }
    joined = await joinPending();
  } catch (e) {
    return viewError(e);
  }
  if (joined) {
    afterWelcome = `#/g/${joined}`;
    if (onboarded()) location.hash = afterWelcome;
  }
  window.addEventListener("hashchange", route);
  route();
}

async function joinPending() {
  let code = null;
  try { code = localStorage.getItem(JOIN_KEY); } catch {}
  if (!code) return null;
  try { localStorage.removeItem(JOIN_KEY); } catch {}
  try {
    const gid = await api.joinGroup(code);
    toast("You're in.");
    return gid;
  } catch (e) {
    toast(e.message);
    return null;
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
    if (p[0] === "welcome") return viewWelcome(q.get("again") === "1");
    if (!onboarded()) {
      if (p.length) afterWelcome = location.hash;
      location.hash = "#/welcome";
      return;
    }
    if (!p.length) return await viewHub(stale);
    if (p[0] === "you" || p[0] === "me") return await viewYou(stale);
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
  bar({ title: "" });
  let joining = false;
  try { joining = !!localStorage.getItem(JOIN_KEY); } catch {}
  page(`
    <div class="hero">
      ${glyph(3, 96)}
      <h1 class="display">${joining ? "You've been invited to a group." : "See where your friends overlap."}</h1>
      <p class="muted">${joining ? "Sign in and you'll land right inside it." : "Sign in with your email. No password, we send you a link."}</p>
    </div>
    ${note ? `<div class="notice">${esc(note)}</div>` : ""}
    <form id="f" class="card stack">
      <label class="field">Email
        <input type="email" name="email" autocomplete="email" inputmode="email" required placeholder="you@example.com">
      </label>
      <button class="btn primary" type="submit">Send the link</button>
      <div id="msg" class="small muted" role="status"></div>
    </form>`, "narrow");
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
  bar({ title: "", back: "#/" });
  page(`<section class="card stack">
    <h2>That didn't work</h2>
    <div class="notice err">${esc(e.message || "Something went wrong.")}</div>
    <button class="btn" id="retry">Try again</button>
  </section>`);
  $("#retry").addEventListener("click", () => route());
}

/* ============================================================
   WELCOME: four short steps, then out of the way.
     1. what this is, shown with the real picture
     2. what friends can and can't see
     3. your name
     4. your first three things
   Replaying it (?again=1) shows just the first two.
   ============================================================ */

// A made-up group for the explainer, drawn by the same renderer as the real thing.
function demoModel() {
  const facets = [], overlaps = [];
  const shared = [
    ["food", "tacos", { you: "like", sam: "like", rae: "like" }],
    ["music", "techno", { you: "like", sam: "like" }],
    ["life", "smoking", { you: "dealbreaker", sam: "dealbreaker" }],
    ["outdoors", "hiking", { you: "like", rae: "like" }],
    ["weekends", "brunch", { you: "like", rae: "like" }],
    ["animals", "cats", { sam: "like", rae: "like" }],
    ["social", "karaoke", { you: "like", rae: "dislike" }],
    ["screen", "horror", { you: "like", sam: "like" }],
  ];
  const W = (a, b) => (a === "like") === (b === "like") ? 1 : -1;
  for (const [cat, c, who] of shared) {
    const us = Object.keys(who);
    for (const u of us) facets.push({ id: `${u}-${c}`, user_id: u, category_id: cat, concept: c, stance: who[u] });
    for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) {
      overlaps.push({ user_a: us[i], user_b: us[j], category_id: cat, concept_a: c, concept_b: c,
        stance_a: who[us[i]], stance_b: who[us[j]], weight: W(who[us[i]], who[us[j]]) });
    }
  }
  const solo = { you: ["jazz", "ceramics", "olives"], sam: ["anime", "running", "vinyl"], rae: ["camping", "birds", "pottery", "sushi", "gardening"] };
  const soloCats = ["music", "hobbies", "weekends", "food", "screen", "outdoors", "animals"];
  for (const [u, list] of Object.entries(solo)) list.forEach((c, i) =>
    facets.push({ id: `${u}-solo-${i}`, user_id: u, category_id: soloCats[(i + u.length) % soloCats.length], concept: c, stance: "like" }));
  return buildSky({ people: ["you", "sam", "rae"].map((user_id) => ({ user_id })), facets, overlaps });
}

function viewWelcome(again = false) {
  bar({ title: "" });
  let step = 0;
  const steps = again ? ["intro", "private"] : ["intro", "private", "name", "three"];
  let demo = null;
  const finish = () => { markOnboarded(); location.hash = again ? "#/" : (afterWelcome || "#/"); };

  function render() {
    demo?.destroy(); demo = null;
    const kind = steps[step];
    const dots = steps.map((_, i) => `<i class="${i === step ? "on" : ""}"></i>`).join("");
    const top = `<div class="onb-top">
        ${step > 0 ? `<button class="btn quiet" id="prev" type="button">Back</button>` : `<span></span>`}
        <div class="dots" aria-label="Step ${step + 1} of ${steps.length}">${dots}</div>
        ${kind === "intro" || kind === "private" ? `<button class="btn quiet" id="skip" type="button">${again ? "Close" : "Skip"}</button>` : `<span></span>`}
      </div>`;
    let body = "", foot = "";
    if (kind === "intro") {
      body = `<div class="onb-art"><canvas id="demo" aria-hidden="true"></canvas></div>
        <h1 class="display">See where your friends overlap.</h1>
        <p class="muted">Each bubble is a person. The more you have in common, the more your bubbles overlap, and the dots inside are the things you share.</p>`;
      foot = `<button class="btn primary" id="next" type="button">Next</button>`;
    } else if (kind === "private") {
      body = `<div class="onb-art onb-private" aria-hidden="true">
          <figure class="said-card"><p>“I would put cilantro on literally everything”</p><figcaption>What you write. Only you see this.</figcaption></figure>
          <div class="arrow">↓</div>
          <ul class="chips"><li class="chip like">${cdot(cats.find((c) => c.slug === "food")?.id)}<span>cilantro</span></li></ul>
          <p class="small muted" style="margin:0">What friends see.</p>
        </div>
        <h1 class="display">Your words stay yours.</h1>
        <p class="muted">Write it however you like. Friends only ever see the short version, never what you typed.</p>
        <ul class="legend-list">
          <li><i class="dot"></i>You're both into it</li>
          <li><i class="dot ring"></i>You both can't stand it</li>
          <li><i class="dot split"></i>You disagree</li>
        </ul>`;
      foot = `<button class="btn primary" id="next" type="button">${again ? "Done" : "Next"}</button>`;
    } else if (kind === "name") {
      body = `<h1 class="display">What do friends call you?</h1>
        <p class="muted">This is the name on your bubble.</p>
        <form id="nameStep" class="stack">
          <input type="text" name="name" maxlength="40" required autocomplete="nickname" placeholder="Your name" aria-label="Your name">
        </form>`;
      foot = `<button class="btn primary" id="next" type="submit" form="nameStep">Next</button>`;
    } else {
      body = `<h1 class="display">Start with three.</h1>
        <p class="muted">Something you love, something you can't stand, and a dealbreaker. Add more whenever you like.</p>
        <div id="composerSlot"></div>
        <ul class="list said-list" id="mylist"></ul>`;
      foot = `<button class="btn primary" id="next" type="button">Skip for now</button>`;
    }
    page(`<div class="onb" data-step="${kind}">${top}<div class="onb-body">${body}</div><div class="onb-foot">${foot}</div></div>`, "narrow");

    $("#prev")?.addEventListener("click", () => { step--; render(); });
    $("#skip")?.addEventListener("click", () => {
      if (again) return finish();
      step = steps.indexOf("name"); render();
    });

    if (kind === "intro") {
      demo = new Sky($("#demo"), { interactive: false, breathe: 0.06, pad: { x: 44, y: 24 }, catSlug: (id) => id,
        nameOf: (id) => ({ you: "You", sam: "Sam", rae: "Rae" })[id], meId: "you" });
      demo.setData(demoModel());
      activeCleanup = () => { demo?.destroy(); demo = null; };
    }
    if (kind === "name") {
      const input = $("#nameStep input");
      api.profile(me.id).then((r) => { if (!input.value && r[0]?.display_name) input.value = r[0].display_name; }).catch(() => {});
      setTimeout(() => input.focus(), 60);
      $("#nameStep").addEventListener("submit", async (e) => {
        e.preventDefault();
        const name = input.value.trim();
        if (!name) return;
        const btn = $("#next"); btn.disabled = true;
        try { await api.setDisplayName(me.id, name); step++; render(); }
        catch (err) { toast(err.message); btn.disabled = false; }
      });
      return;
    }
    if (kind === "three") {
      M.listEl = $("#mylist");
      M.onChange = () => {
        const n = M.subs.length, btn = $("#next");
        if (btn) btn.textContent = n ? (n >= 3 ? "Done" : `Done (${n} of 3)`) : "Skip for now";
      };
      const stances = ["like", "dislike", "dealbreaker"];
      mountComposer($("#composerSlot"), {
        stance: () => stances[Math.min(M.subs.length, 2)],
        placeholder: () => ["Something you love", "Something you can't stand", "Something you won't budge on"][Math.min(M.subs.length, 2)],
      });
      refreshMe().catch(() => {});
    }
    $("#next")?.addEventListener("click", (e) => {
      if (kind === "name") return;          // the form submit handles it
      e.preventDefault();
      if (step < steps.length - 1) { step++; render(); } else finish();
    });
  }
  render();
}

/* ============================================================
   HUB: you, your groups, inviting people, starting or joining
   ============================================================ */
async function viewHub(stale) {
  bar({ title: CONFIG.NAME });
  const [groups, prof, subs] = await Promise.all([api.groups(), api.profile(me.id), api.mySubmissions()]);
  const counts = await Promise.all(groups.map((g) => api.people(g.id).then((r) => r.length).catch(() => 0)));
  if (stale()) return;
  const name = prof[0]?.display_name?.trim() || "";

  const groupRows = groups.map((g, i) => `
    <li class="group-row" data-gid="${esc(g.id)}">
      <a class="group-link" href="#/g/${esc(g.id)}">
        ${glyph(counts[i], 44)}
        <span class="lbl">${esc(g.name)}<small>${plural(counts[i], "person", "people")}</small></span>
      </a>
      <button class="glass-btn invite-btn" type="button" data-invite="${esc(g.id)}" aria-label="Invite someone to ${esc(g.name)}">${ICON.invite}</button>
      <div class="invite-slot" hidden></div>
    </li>`).join("");

  page(`
    <section class="me-head">
      <div class="avatar" aria-hidden="true">${esc(initial(name || me.email))}</div>
      <div class="me-id">
        <h1 class="display">${esc(name || "You")}</h1>
        <a href="#/you" class="muted small">${plural(subs.length, "thing")} said · Edit</a>
      </div>
    </section>

    <section class="card">
      <h2>Your groups</h2>
      ${groups.length ? `<ul class="list groups">${groupRows}</ul>`
        : `<p class="muted small">No groups yet. Start one and send the link to a few friends, or join with a code someone sent you.</p>`}
      <div class="row hub-actions">
        <button class="btn grow" type="button" data-open="create">Start a group</button>
        <button class="btn grow" type="button" data-open="join">Join with a code</button>
      </div>
      <form class="stack inline-form" id="create" hidden>
        <label class="field">Group name
          <input type="text" name="name" maxlength="60" required placeholder="Friday people" autocomplete="off">
        </label>
        <button class="btn primary" type="submit">Create</button>
      </form>
      <form class="stack inline-form" id="join" hidden>
        <label class="field">Invite code
          <input type="text" name="code" maxlength="24" required autocapitalize="characters" autocomplete="off" placeholder="A1B2C3D4E5F6">
        </label>
        <button class="btn primary" type="submit">Join</button>
      </form>
    </section>

    <ul class="inset">
      <li><button class="row-btn plain" type="button" id="editName"><span class="lbl">Name</span><span class="val">${esc(name || "Not set")}</span>${ICON.chev}</button>
        <form class="inline-form row" id="nameform" hidden>
          <input class="grow" type="text" name="name" maxlength="40" value="${esc(name)}" autocomplete="nickname" aria-label="Display name">
          <button class="btn" type="submit">Save</button>
        </form></li>
      <li><a class="row-btn plain" href="#/you"><span class="lbl">What you've said</span><span class="val">${subs.length}</span>${ICON.chev}</a></li>
      <li><a class="row-btn plain" href="#/welcome?again=1"><span class="lbl">How it works</span><span class="val"></span>${ICON.chev}</a></li>
    </ul>
    <button class="btn quiet signout" id="out" type="button">Sign out</button>
  `);

  // one inline form open at a time
  $$("[data-open]").forEach((b) => b.addEventListener("click", () => {
    const id = b.dataset.open;
    ["create", "join"].forEach((f) => { $(`#${f}`).hidden = f !== id ? true : !$(`#${f}`).hidden; });
    if (!$(`#${id}`).hidden) $(`#${id} input`).focus();
  }));
  $$("[data-invite]").forEach((b) => b.addEventListener("click", () => {
    const slot = $(".invite-slot", b.closest("li"));
    slot.hidden = !slot.hidden;
    if (!slot.hidden && !slot.childElementCount) renderInvite(slot, b.dataset.invite);
  }));
  $("#editName").addEventListener("click", () => { const f = $("#nameform"); f.hidden = !f.hidden; if (!f.hidden) $("input", f).focus(); });
  $("#nameform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = new FormData(e.target).get("name").trim();
    if (!v) return;
    try {
      await api.setDisplayName(me.id, v);
      toast("Saved.");
      $("#editName .val").textContent = v; $(".me-head h1").textContent = v; $(".avatar").textContent = initial(v);
      e.target.hidden = true;
    } catch (err) { toast(err.message); }
  });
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
  $("#out").addEventListener("click", () => { signOut(); location.hash = ""; location.reload(); });
}

/* ============================================================
   GROUP DATA
   ============================================================ */
async function loadGroup(gid) {
  const [groups, people, overlaps] = await Promise.all([api.groups(), api.people(gid), api.overlaps(gid)]);
  const group = groups.find((g) => g.id === gid);
  if (!group) throw new Error("You're not in that group.");
  const facets = await api.facets(people.map((p) => p.user_id));
  const byId = Object.fromEntries(people.map((p) => [p.user_id, p]));
  const n = Object.fromEntries(people.map((p) => [p.user_id, 0]));
  for (const f of facets) if (f.user_id in n) n[f.user_id]++;
  return { gid, group, people, byId, n, overlaps, facets };
}

const pairHref = (gid, a, b) =>
  a === me.id ? `#/g/${gid}/p/${b}` : `#/g/${gid}/p/${a}?vs=${b}`;

/* ============================================================
   GROUP: the picture
   A full-bleed canvas with glass controls over it and a sheet
   underneath. Tapping a bubble or a node selects it; the sheet
   says what it is. The sheet also holds the plain-text version of
   everything the picture shows, so nothing depends on the canvas.
   ============================================================ */
let activeSky = null, activeCleanup = null;
function leaveSky() {
  activeCleanup?.(); activeCleanup = null;
  activeSky?.destroy(); activeSky = null;
  document.body.classList.remove("immersive");
}

async function viewGroup(gid, showInvite, stale) {
  const G = await loadGroup(gid);
  if (stale()) return;
  const { people, n } = G;
  const model = buildSky({ people, facets: G.facets, overlaps: G.overlaps, cats });
  const mine = n[me.id] || 0;
  const nameFor = (id) => (id === me.id ? "You" : nameOf(G.byId[id]));
  const catLabel = (id) => catsById[id]?.label || "";
  const catSlug = (id) => catsById[id]?.slug || "";
  const bodyById = Object.fromEntries(model.bodies.map((b) => [b.id, b]));
  const others = people.filter((p) => p.user_id !== me.id);
  const withMe = (id) => shareOf(model, me.id, id);

  bar({ title: "" });
  document.body.classList.add("immersive");
  $app.innerHTML = `
    <div class="sky-stage" id="stage">
      <canvas id="sky" role="img" tabindex="0"
        aria-label="Group picture: ${plural(people.length, "person", "people")} and ${model.bodies.length} shared interests. The panel lists the same things as text."></canvas>
      <div class="sky-top">
        <a class="glass-btn glass" href="#/" aria-label="Back">${ICON.back}</a>
        <div class="glass glass-title"><b>${esc(G.group.name)}</b><span>${plural(people.length, "person", "people")} · ${model.bodies.length} shared</span></div>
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
  sky.setData(model);

  let sel = null, focus = null, detent = showInvite ? "half" : "peek", inviteOpen = !!showInvite;
  let H = 0, hFull = 0, shownKey = "";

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
  const toneClass = (b) => (b.tone === "with" ? "" : b.tone === "split" ? "split" : b.dealbreakers >= 2 ? "ring double" : "ring");
  const bodyDot = (b) => `<span class="dot ${toneClass(b)}" style="--c:${catVar(b.cat)}"></span>`;
  const bodyRow = (b) => `<li><button class="row-btn" type="button" data-body="${esc(b.id)}">
      ${bodyDot(b)}
      <span class="lbl">${esc(b.label)}<small>${esc(catLabel(b.cat))}</small></span>
      <span class="val">${b.count} of ${people.length}</span></button></li>`;
  const sharedLine = (s) => (s.shared ? `${s.shared} in common` : "nothing yet");

  function renderSheet() {
    const key = sel ? `${sel.kind}:${sel.id}` : "all";
    if (sel?.kind === "body" && bodyById[sel.id]) renderBody(bodyById[sel.id]);
    else if (sel?.kind === "person" && G.byId[sel.id]) renderPerson(sel.id);
    else renderOverview();
    // a new subject starts at the top, not wherever the last list was scrolled to
    if (key !== shownKey) { body.scrollTop = 0; shownKey = key; }
  }

  function renderOverview() {
    titleEl.innerHTML = `<h2>Everyone</h2><span class="sub">${people.length} here</span>`;
    const ranked = [...others].map((p) => ({ p, s: withMe(p.user_id) }))
      .sort((a, b) => b.s.shared - a.s.shared || nameOf(a.p).localeCompare(nameOf(b.p)));
    body.innerHTML = `
      ${mine === 0 ? `<div class="notice"><strong>Add a few things about yourself</strong> and your bubble starts to overlap.
        <div style="margin-top:8px"><a class="btn" href="#/you">Start</a></div></div>` : ""}
      <div id="invite-slot"></div>
      <div><h3>Common ground</h3>
        ${model.bodies.length
          ? `<ul class="inset">${model.bodies.map(bodyRow).join("")}</ul>`
          : `<p class="sheet-note">${people.length > 1 ? "Nothing shared yet. As people add more, the bubbles start to overlap." : "Just you so far. Invite someone and see where you overlap."}</p>`}
      </div>
      <div><h3>People</h3>
        <ul class="inset">
          <li><button class="row-btn" type="button" data-person="${esc(me.id)}"><span class="pdot me"></span>
            <span class="lbl">You<small>${plural(mine, "thing")}</small></span><span class="val"></span></button></li>
          ${ranked.map(({ p, s }) => `<li><button class="row-btn" type="button" data-person="${esc(p.user_id)}"><span class="pdot"></span>
            <span class="lbl">${esc(nameOf(p))}<small>${plural(n[p.user_id] || 0, "thing")}</small></span>
            <span class="val">${sharedLine(s)}</span></button></li>`).join("")}
        </ul>
      </div>
      <ul class="legend-list" aria-label="Key">
        <li><i class="dot"></i>Everyone's into it</li>
        <li><i class="dot ring"></i>Everyone's against it</li>
        <li><i class="dot split"></i>Opinions differ</li>
      </ul>
      <p class="sheet-note" style="text-align:center">Everyone sees concepts, never what anyone typed.</p>`;
    if (inviteOpen) renderInvite($("#invite-slot", body), gid);
  }

  function renderPerson(id) {
    const isMe = id === me.id;
    const s = isMe ? null : withMe(id);
    titleEl.innerHTML = `<h2>${esc(nameFor(id))}</h2><span class="sub">${isMe ? plural(mine, "thing") : sharedLine(s)}</span>
      <button class="btn quiet" id="done" type="button">Done</button>`;
    // "In common" means on the same side of it: both into it, or both against it.
    // Opposite feelings about the same thing is friction, and is listed separately.
    const side = (b, u) => b.members.find((m) => m.user === u)?.stance;
    const mutual = isMe ? [] : model.bodies.filter((b) => {
      const x = side(b, me.id), y = side(b, id);
      return x && y && (x === "like") === (y === "like");
    });
    const repel = isMe ? null : model.repels.find((r) => r.a === pairKey(me.id, id).split("|")[0] && r.b === pairKey(me.id, id).split("|")[1]);
    const theirs = model.dust.filter((d) => d.user === id);
    const inBodies = model.bodies.filter((b) => b.members.some((m) => m.user === id));
    const viewing = focus === id;
    body.innerHTML = `
      <div class="sheet-actions">
        <button class="btn primary" id="from" type="button">${viewing ? "Back to group" : isMe ? "View from you" : `View from ${esc(short(nameOf(G.byId[id]), 12))}`}</button>
        <a class="btn" href="${isMe ? "#/you" : pairHref(gid, me.id, id)}">${isMe ? "Edit yours" : "Compare"}</a>
      </div>
      ${isMe && mine === 0 ? `<div class="notice">Nothing here yet. <a href="#/you">Add a few things</a> about yourself.</div>` : ""}
      ${!isMe ? `<div><h3>In common with you</h3>${mutual.length
          ? `<ul class="inset">${mutual.map(bodyRow).join("")}</ul>` : `<p class="sheet-note">Nothing shared yet.</p>`}</div>` : ""}
      ${repel ? `<div><h3>Feel differently about</h3><ul class="chips">${repel.concepts.map((c) => `<li class="chip dealbreaker"><span class="sym" aria-hidden="true">✕</span><span>${esc(c)}</span></li>`).join("")}</ul></div>` : ""}
      ${isMe && inBodies.length ? `<div><h3>You share</h3><ul class="inset">${inBodies.map(bodyRow).join("")}</ul></div>` : ""}
      ${theirs.length ? `<div><h3>${isMe ? "Only you" : `Only ${esc(nameOf(G.byId[id]))}`}</h3><ul class="chips">${theirs.map((d) => chip(d.concept, d.stance, d.cat)).join("")}</ul></div>` : ""}`;
  }

  function renderBody(b) {
    titleEl.innerHTML = `<h2>${esc(b.label)}</h2><span class="sub">${b.count} of ${people.length}</span>
      <button class="btn quiet" id="done" type="button">Done</button>`;
    const into = b.members.filter((m) => m.stance === "like").length, against = b.count - into;
    body.innerHTML = `
      <p class="sheet-note">${bodyDot(b)} ${esc(catLabel(b.cat))}</p>
      <div><h3>Who</h3><ul class="chips">${b.members.map((m) =>
        chip(`${nameFor(m.user)}${m.concept !== b.label ? ` (${m.concept})` : ""}`, m.stance)).join("")}</ul></div>
      ${into && against ? `<p class="sheet-note">Opinions differ here: ${into} into it, ${against} against.</p>` : ""}`;
  }

  /* ---- selection and viewpoint -------------------------------------------- */
  function setSel(s, fromSky = false) {
    sel = s?.kind === "dust" ? null : s; sky.select(sel); renderSheet();
    if (sel && detent === "peek") { detent = "half"; applyDetent(); }
    else if (!sel && fromSky && detent === "half") { detent = "peek"; applyDetent(); }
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
  slot.innerHTML = `<div class="invite"><p class="muted small"><span class="spin"></span> Getting a code…</p></div>`;
  try {
    let list = (await api.invites(gid)).filter((i) => !i.revoked && new Date(i.expires_at) > new Date());
    if (!list.length) { await api.newInvite(gid); list = (await api.invites(gid)).filter((i) => !i.revoked); }
    const inv = list[0];
    const link = `${location.origin}${location.pathname}?join=${inv.code}`;
    slot.innerHTML = `<div class="invite stack">
      <h3>Invite someone</h3>
      <p class="muted small" style="margin:0">Anyone with the link can join. It expires ${esc(new Date(inv.expires_at).toLocaleDateString())}.</p>
      <input type="text" id="linkfield" readonly value="${esc(link)}" aria-label="Invite link">
      <div class="row">
        <button class="btn primary grow" id="copy" type="button">Copy link</button>
        ${navigator.share ? `<button class="btn grow" id="share" type="button">Share…</button>` : ""}
      </div>
      <p class="small muted" style="margin:0">Or share the code <span class="code" aria-label="Invite code">${esc(inv.code)}</span> · <button class="linkish" id="newcode" type="button">New code</button></p>
    </div>`;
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
   PAIR: two bubbles and what's in them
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

  // Orient each overlap row so "a" always belongs to A.
  const rows = G.overlaps
    .filter((o) => pairKey(o.user_a, o.user_b) === pairKey(A, B))
    .map((o) => (o.user_a === A
      ? { cat: o.category_id, a: { c: o.concept_a, s: o.stance_a }, b: { c: o.concept_b, s: o.stance_b }, w: Number(o.weight) }
      : { cat: o.category_id, a: { c: o.concept_b, s: o.stance_b }, b: { c: o.concept_a, s: o.stance_a }, w: Number(o.weight) }));

  const positive = rows.filter((r) => r.w > 0);
  const friction = rows.filter((r) => r.w < 0);
  const likes = positive.filter((r) => r.a.s === "like" && r.b.s === "like");
  const against = positive.filter((r) => !likes.includes(r));

  const v = vennLayout(n[A], n[B], positive.length);
  const cy = 26;
  const venn = `<svg class="viz venn" viewBox="0 0 100 58" role="img"
      aria-label="${esc(label(A))} and ${esc(label(B))}: ${positive.length} things in common out of ${n[A]} and ${n[B]}">
    <circle class="set a" cx="${v.ax.toFixed(2)}" cy="${cy}" r="${v.rA.toFixed(2)}"/>
    <circle class="set b" cx="${v.bx.toFixed(2)}" cy="${cy}" r="${v.rB.toFixed(2)}"/>
    <text class="count" x="${v.labelX.toFixed(2)}" y="${cy + 3}">${positive.length}</text>
    <text class="name" x="${v.ax.toFixed(2)}" y="${(cy + v.rA + 6).toFixed(2)}">${esc(short(label(A), 16))}</text>
    <text class="name" x="${v.bx.toFixed(2)}" y="${(cy + v.rB + 6).toFixed(2)}">${esc(short(label(B), 16))}</text>
  </svg>`;

  const tag = (r) => {
    const same = r.a.c === r.b.c;
    const dbl = r.a.s === "dealbreaker" && r.b.s === "dealbreaker";
    return `<li class="chip ${dbl ? "dealbreaker" : r.a.s}">${cdot(r.cat)}` +
      `<span>${esc(r.a.c)}${same ? "" : ` ≈ ${esc(r.b.c)}`}</span>${dbl ? `<span class="sub-chip">dealbreaker</span>` : ""}</li>`;
  };
  const section = (title, list) => list.length ? `<div><h3>${title}</h3><ul class="chips">${list.map(tag).join("")}</ul></div>` : "";

  const frictionHtml = friction.length ? `<div><h3>Split</h3><ul class="list split-list">${friction.map((r) => `<li>
      <span class="chip ${r.a.s}">${cdot(r.cat)}<span>${esc(r.a.c)}</span></span>
      <span class="vs">${esc(label(A))}: ${STANCE[r.a.s].word} · ${esc(label(B))}: ${STANCE[r.b.s].word}${r.a.c === r.b.c ? "" : ` (${esc(r.b.c)})`}</span>
    </li>`).join("")}</ul></div>` : "";

  // What each person said that the other didn't. Concepts only.
  const used = (side) => new Set(rows.map((r) => `${r.cat}|${r[side].c}`));
  const usedA = used("a"), usedB = used("b");
  const only = (id, usedSet) => {
    const fs = G.facets.filter((f) => f.user_id === id && !usedSet.has(`${f.category_id}|${f.concept}`));
    return fs.length ? `<ul class="chips">${fs.map((f) => chip(f.concept, f.stance, f.category_id)).join("")}</ul>` : `<p class="muted small">Nothing else.</p>`;
  };

  const opts = (sel, other) => people.filter((p) => p.user_id !== other)
    .map((p) => `<option value="${esc(p.user_id)}"${p.user_id === sel ? " selected" : ""}>${esc(label(p.user_id))}</option>`).join("");

  page(`
    <section class="card pair-hero">
      ${venn}
      <p class="pair-line"><b>${positive.length}</b> in common${friction.length ? ` · <b>${friction.length}</b> split` : ""}</p>
    </section>
    <section class="card stack">
      ${section("Both into", likes)}
      ${section("Both against", against)}
      ${frictionHtml}
      ${!rows.length ? `<p class="muted">Nothing overlaps yet. It gets interesting once both of you have added more.</p>` : ""}
    </section>
    <section class="card stack">
      <div><h3>Only ${esc(label(B))}</h3>${only(B, usedB)}</div>
      <div><h3>Only ${esc(label(A))}</h3>${only(A, usedA)}</div>
    </section>
    <section class="card stack">
      <h2>Compare anyone</h2>
      <div class="row">
        <select class="grow" id="selA" aria-label="First person">${opts(A, B)}</select>
        <select class="grow" id="selB" aria-label="Second person">${opts(B, A)}</select>
      </div>
    </section>
    <p class="small muted" style="text-align:center">Short concepts pulled from what people typed, never the words themselves.</p>
  `);
  const go = () => { location.hash = pairHref(gid, $("#selA").value, $("#selB").value); };
  $("#selA").addEventListener("change", go);
  $("#selB").addEventListener("change", go);
}

/* ============================================================
   YOU: what you've said
   One composer at the top, the list underneath. The composer is
   also what the last welcome step uses.
   ============================================================ */
const M = { subs: [], facets: [], busy: new Set(), listEl: null, onChange: null };

async function viewYou(stale) {
  bar({ title: "What you've said", back: "#/" });
  const [subs, facets] = await Promise.all([api.mySubmissions(), api.facets([me.id])]);
  if (stale()) return;
  M.subs = subs; M.facets = facets; M.onChange = null;
  page(`
    <p class="notice">Write what you like, don't like, and can't stand. Your words stay private.
      Friends see a short concept pulled from each one, like <em>cats</em> or <em>olive green</em>.</p>
    <section class="card" id="composerSlot"></section>
    <ul class="list said-list" id="mylist"></ul>
  `);
  M.listEl = $("#mylist");
  mountComposer($("#composerSlot"));
  renderList();
}

/** A category picker, a text box, the three-way stance switch and Add. */
function mountComposer(slot, { stance = () => "like", placeholder = () => "cats, loud bars, olive green, early mornings…" } = {}) {
  const first = cats[0]?.id;
  slot.innerHTML = `<form class="composer stack" id="compose">
      <div class="cat-pick" role="radiogroup" aria-label="Category">
        ${cats.map((c, i) => `<input type="radio" name="cat" id="cat-${esc(c.id)}" value="${esc(c.id)}"${i === 0 ? " checked" : ""}>
          <label for="cat-${esc(c.id)}">${cdot(c.id)}${esc(c.label)}</label>`).join("")}
      </div>
      <p class="muted small prompt" id="prompt">${esc(catsById[first]?.prompt || "")}</p>
      <label class="field"><span class="sr">What is it?</span>
        <textarea name="text" maxlength="500" rows="2" required placeholder="${esc(placeholder())}"></textarea>
      </label>
      <div class="seg" role="radiogroup" aria-label="How do you feel about it">
        ${["like", "dislike", "dealbreaker"].map((k) => `
          <input type="radio" name="stance" id="st-${k}" value="${k}"${k === stance() ? " checked" : ""}>
          <label for="st-${k}">${STANCE[k].label}</label>`).join("")}
      </div>
      <button class="btn primary" type="submit">Add</button>
    </form>`;
  const form = $("#compose", slot);
  form.addEventListener("change", (e) => {
    if (e.target.name === "cat") $("#prompt", slot).textContent = catsById[e.target.value]?.prompt || "";
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const text = String(fd.get("text")).trim();
    if (!text) return;
    form.text.value = "";
    const ok = await addSubmission(fd.get("cat"), fd.get("stance"), text);
    if (!ok && !form.text.value) form.text.value = text;     // saving failed: give the words back
    // the welcome step walks you through love, can't stand, dealbreaker
    const next = stance();
    const r = $(`#st-${next}`, form); if (r) r.checked = true;
    form.text.placeholder = placeholder();
  });
}

function renderList() {
  // A save can finish after you've navigated away. Never paint over another page.
  if (!M.listEl || !M.listEl.isConnected) return;
  const factsBy = {};
  for (const f of M.facets) (factsBy[f.submission_id] ||= []).push(f);

  const item = (s) => {
    const busy = s.status === "pending" || M.busy.has(s.id);
    const fs = factsBy[s.id] || [];
    return `<li data-id="${esc(s.id)}" class="said">
      <div class="said-top">
        <p class="said-text"><span class="sym" aria-hidden="true">${STANCE[s.stance].sym}</span> ${esc(s.raw_text)}<span class="sr"> (${STANCE[s.stance].word})</span></p>
        <button class="icon-btn quiet del" type="button" aria-label="Delete">✕</button>
      </div>
      ${busy ? `<div class="status"><span class="spin"></span> Working out what to share…</div>` : ""}
      ${s.status === "failed" ? `<div class="notice err">${esc(s.error || "Couldn't process that.")}
          <div style="margin-top:6px"><button class="btn retry" type="button">Try again</button></div></div>` : ""}
      ${s.status === "done" && fs.length
        ? `<div class="shared-as"><span class="status">Friends see</span><ul class="chips">${fs.map((f) => chip(f.concept, f.stance, f.category_id)).join("")}</ul></div>` : ""}
    </li>`;
  };

  const groups = cats.map((c) => ({ c, list: M.subs.filter((s) => s.category_id === c.id) })).filter((g) => g.list.length);
  M.listEl.innerHTML = groups.length
    ? groups.map(({ c, list }) => `<li class="said-cat" data-cat="${esc(c.id)}"><h3>${cdot(c.id)}${esc(c.label)}</h3><ul class="list">${list.map(item).join("")}</ul></li>`).join("")
    : (M.onChange ? "" : `<li class="muted small said-empty">Nothing yet. Pick a category above and write anything.</li>`);

  $$("li[data-id]", M.listEl).forEach((li) => {
    const id = li.dataset.id;
    $(".del", li).addEventListener("click", async () => {
      try { await api.deleteSubmission(id); await refreshMe(); } catch (err) { toast(err.message); }
    });
    const retry = $(".retry", li);
    if (retry) retry.addEventListener("click", () => process(id));
  });
  M.onChange?.();
}

async function refreshMe() {
  const [subs, facets] = await Promise.all([api.mySubmissions(), api.facets([me.id])]);
  M.subs = subs; M.facets = facets;
  renderList();
}

async function addSubmission(category_id, stance, raw_text) {
  const client_id = uuid();
  try {
    let created = await api.createSubmission({ category_id, stance, raw_text, client_id });
    let sub = created && created[0];
    if (!sub) sub = (await api.submissionByClientId(client_id))[0];
    await refreshMe();
    process(sub.id);
    return true;
  } catch (err) {
    toast(err.message);
    await refreshMe().catch(() => {});
    return false;
  }
}

async function process(id) {
  M.busy.add(id);
  renderList();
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
