/* ============================================================
   SUPABASE over plain fetch. No SDK, no CDN, no build step.

   Auth, database and edge functions are all just HTTP. Doing it
   by hand is what keeps this deployable as a folder of files.
   The auth half is carried over from Offcuts unchanged, scars
   and all: the comments about GoTrue's odd corners are there
   because someone already paid for them.
   ============================================================ */

import { CONFIG } from "./config.js";

const URL_ = (CONFIG.SUPABASE_URL || "").replace(/\/$/, "");
const KEY = CONFIG.SUPABASE_ANON_KEY || "";
const SESSION_KEY = "overlap.session";

export const isConfigured = () => !!(URL_ && KEY);

/* ---- session ------------------------------------------------ */
let session = null;
try { session = JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch {}

function saveSession(s) {
  session = s;
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {}
}

export const currentUser = () => (session ? session.user : null);
export const isSignedIn = () => !!session;

/* Magic links come back with tokens in the URL fragment.
   Grab them, stash them, and scrub the address bar so the
   tokens don't sit in history. */
export function consumeRedirect() {
  const h = location.hash.slice(1);
  if (!h.includes("access_token")) return false;
  const p = new URLSearchParams(h);
  const access = p.get("access_token");
  if (!access) return false;
  saveSession({
    access_token: access,
    refresh_token: p.get("refresh_token"),
    expires_at: Date.now() + Number(p.get("expires_in") || 3600) * 1000,
    user: null,
  });
  history.replaceState(null, "", location.pathname + location.search);
  return true;
}

async function refresh() {
  if (!session?.refresh_token) return false;
  const r = await fetch(`${URL_}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: session.refresh_token }),
  });
  if (!r.ok) { saveSession(null); return false; }
  const d = await r.json();
  saveSession({
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    expires_at: Date.now() + d.expires_in * 1000,
    user: d.user || session.user,
  });
  return true;
}

async function token() {
  if (!session) return null;
  // refresh a minute early so a request never races the expiry
  if (Date.now() > session.expires_at - 60000) {
    if (!(await refresh())) return null;
  }
  return session.access_token;
}

export async function loadUser() {
  const t = await token();
  if (!t) return null;
  const r = await fetch(`${URL_}/auth/v1/user`, {
    headers: { apikey: KEY, Authorization: `Bearer ${t}` },
  });
  if (!r.ok) { saveSession(null); return null; }
  const user = await r.json();
  saveSession({ ...session, user });
  return user;
}

export async function sendMagicLink(email) {
  // GoTrue takes the return address as a query parameter, not a body
  // field. In the body it silently does nothing and you end up wherever
  // Site URL points instead. Only the path is sent: an invite code in
  // the query string is stashed locally before this call and survives
  // the round trip that way.
  const back = encodeURIComponent(location.origin + location.pathname);

  // Cap the wait. A misconfigured SMTP port doesn't refuse the
  // connection, it hangs, so without a timeout this surfaces as an
  // indistinguishable network error. Timing out on purpose lets us
  // say which one it was.
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  let r;
  try {
    r = await fetch(`${URL_}/auth/v1/otp?redirect_to=${back}`, {
      method: "POST",
      headers: { apikey: KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ email, create_user: true }),
      signal: ctl.signal,
    });
  } catch (e) {
    const err = new Error(
      e.name === "AbortError"
        ? "Timed out after 20s. Supabase took the request but never replied. " +
          "That's almost always the mail server: check the SMTP port and host."
        : "Couldn't reach Supabase at all. No connection, or something is blocking the request."
    );
    err.status = e.name === "AbortError" ? "timeout" : undefined;
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (!r.ok) {
    // Keep what Supabase actually said. GoTrue returns at least four
    // error shapes, so read the raw body and fall back to it verbatim
    // rather than inventing a message that sends you debugging the
    // wrong thing.
    const raw = await r.text().catch(() => "");
    let d = {};
    try { d = JSON.parse(raw); } catch {}
    const detail = d.msg || d.message || d.error_description ||
      (typeof d.error === "string" ? d.error : "") ||
      d.error_code || raw.slice(0, 300) || "no detail returned";
    const err = new Error(detail);
    err.status = r.status;
    err.code = d.error_code || (typeof d.error === "string" ? d.error : "") || "";
    throw err;
  }
  return true;
}

export const signOut = () => saveSession(null);

/* ---- database ----------------------------------------------- */
async function rest(path, { method = "GET", body, prefer } = {}) {
  const t = await token();
  if (!t) throw new Error("not-signed-in");
  const headers = {
    apikey: KEY,
    Authorization: `Bearer ${t}`,
    "Content-Type": "application/json",
  };
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(`${URL_}/rest/v1/${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) {
    const raw = await r.text().catch(() => "");
    // PostgREST wraps `raise exception 'text'` as {"message": "text"}.
    // Our own functions raise plain-English messages, so surface them.
    let message = raw;
    try { message = JSON.parse(raw).message || raw; } catch {}
    const err = new Error(message || `${r.status}`);
    err.status = r.status;
    throw err;
  }
  if (r.status === 204) return null;
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

const inList = (ids) => `in.(${ids.map((i) => encodeURIComponent(i)).join(",")})`;

export const api = {
  categories: () => rest("categories?select=*&order=sort_order.asc"),

  /* groups */
  groups: () => rest("groups?select=id,name,created_at&order=created_at.desc"),
  createGroup: (name) => rest("rpc/create_group", { method: "POST", body: { p_name: name } }),
  joinGroup: (code) => rest("rpc/join_group", { method: "POST", body: { p_code: code } }),
  newInvite: (groupId) => rest("rpc/new_invite", { method: "POST", body: { p_group: groupId } }),
  invites: (groupId) =>
    rest(`group_invites?select=code,expires_at,revoked&group_id=eq.${encodeURIComponent(groupId)}&order=expires_at.desc`),
  leaveGroup: (groupId, userId) =>
    rest(`group_members?group_id=eq.${encodeURIComponent(groupId)}&user_id=eq.${encodeURIComponent(userId)}`, { method: "DELETE" }),

  /* a group, all at once */
  people: (groupId) =>
    rest(`group_people?select=user_id,role,display_name&group_id=eq.${encodeURIComponent(groupId)}`),
  compat: (groupId) => rest("rpc/group_compat", { method: "POST", body: { p_group: groupId } }),
  overlaps: (groupId) => rest("rpc/pair_overlaps", { method: "POST", body: { p_group: groupId } }),
  // Concepts only. The embedding column is never requested.
  facets: (userIds) =>
    userIds.length
      ? rest(`facets?select=id,user_id,category_id,submission_id,concept,stance&user_id=${inList(userIds)}&order=created_at.asc&limit=3000`)
      : Promise.resolve([]),

  /* you */
  mySubmissions: () => rest("submissions?select=id,category_id,stance,raw_text,status,error,client_id,created_at&order=created_at.desc&limit=400"),
  // ignore-duplicates: a retried request becomes ON CONFLICT DO NOTHING,
  // which needs no update permission (there is none, on purpose).
  createSubmission: (row) =>
    rest("submissions?on_conflict=client_id", {
      method: "POST", body: row,
      prefer: "return=representation,resolution=ignore-duplicates",
    }),
  submissionByClientId: (clientId) =>
    rest(`submissions?select=id,status,error&client_id=eq.${encodeURIComponent(clientId)}`),
  deleteSubmission: (id) => rest(`submissions?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" }),
  profile: (id) => rest(`profiles?select=*&id=eq.${encodeURIComponent(id)}`),
  setDisplayName: (id, display_name) =>
    rest(`profiles?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: { display_name } }),
};

/* ---- ingest (Supabase Edge Function) ------------------------ */
// Resolves with { ok, facets } or throws with a message meant to be shown.
export async function ingest(submissionId) {
  const t = await token();
  if (!t) throw new Error("not-signed-in");
  const r = await fetch(`${URL_}/functions/v1/ingest`, {
    method: "POST",
    headers: { apikey: KEY, Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
    body: JSON.stringify({ submission_id: submissionId }),
  });
  let d = {};
  try { d = await r.json(); } catch {}
  if (!r.ok) {
    const err = new Error(d.error || "Couldn't process that. Try again.");
    err.status = r.status;
    throw err;
  }
  return d;
}
