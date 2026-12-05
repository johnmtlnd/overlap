/* ============================================================
   SKY VIEW. Draws the model from sky.js on a canvas and handles
   touch. No libraries: the 3D is a hand-rolled perspective
   projection of a few hundred points, which a phone does without
   noticing.

   What this file owns: the camera, the animation between layouts,
   the glass look of a body, selection and dimming, and the
   gestures. What it does not own: what anything means. That is
   in sky.js, and the sheet around it is in app.js.
   ============================================================ */

import {
  layoutSky, dustPosition, project, hitTest, makeCamera,
  PITCH_LIMIT, ZOOM_MIN, ZOOM_MAX, hash01,
} from "./sky.js";

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const lerp3 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const mix = (c, d, k) => [c[0] + (d[0] - c[0]) * k, c[1] + (d[1] - c[1]) * k, c[2] + (d[2] - c[2]) * k];

function parseColour(s, fallback) {
  s = (s || "").trim();
  let m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) { const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) return [...m[1]].map((h) => parseInt(h + h, 16));
  m = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/i.exec(s);
  return m ? [+m[1], +m[2], +m[3]] : fallback;
}

// A category with no colour token still gets a stable one.
function hueToRgb(h) {
  const f = (n) => { const k = (n + h * 12) % 12; return Math.round(255 * (0.5 - 0.35 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
}

export class Sky {
  /**
   * opts.catSlug(catId) -> slug used for the --cat-<slug> colour token
   * opts.nameOf(userId) -> label for a star
   * opts.meId
   * opts.onSelect({kind,id}|null) called when the person taps the sky
   */
  constructor(canvas, opts = {}) {
    this.cv = canvas;
    this.ctx = canvas.getContext("2d");
    this.opts = opts;
    this.cam = makeCamera();
    this.model = null;
    this.score = () => 0;
    this.focus = null;
    this.sel = null;
    this.cur = null;            // what is on screen right now
    this.from = null; this.to = null; this.tweenAt = 0; this.tweenMs = 750;
    this.goal = [0, 0, 0];
    this.fit = 1;
    this.insets = { top: 0, bottom: 0 };
    this.vel = { yaw: 0, pitch: 0 };
    this.pointers = new Map();
    this.idleAt = performance.now();
    this.bornAt = performance.now();
    this.t0 = performance.now();
    this.last = this.t0;
    this.items = [];
    this.alive = true;
    this.stars = Array.from({ length: 70 }, (_, i) => [hash01("s", i), hash01("t", i), 0.3 + 0.7 * hash01("u", i)]);

    this.readTheme();
    this.dark = matchMedia("(prefers-color-scheme: dark)");
    this.onScheme = () => this.readTheme();
    this.dark.addEventListener?.("change", this.onScheme);

    this.size();
    this.ro = new ResizeObserver(() => this.size());
    this.ro.observe(canvas);

    this.bind();
    this.raf = requestAnimationFrame((t) => this.frame(t));
    canvas.__items = () => this.items.map((i) => ({ kind: i.kind, id: i.id, x: i.x, y: i.y, r: i.r }));
    canvas.__sky = this;
  }

  /* ---- theme: colours come from CSS variables so light and dark just work -- */
  readTheme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => parseColour(cs.getPropertyValue(n), d);
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    this.theme = {
      dark,
      ink: v("--ink", dark ? [242, 243, 245] : [22, 23, 26]),
      bg: v("--bg", dark ? [18, 19, 22] : [238, 239, 242]),
      accent: v("--accent", [229, 72, 77]),
      repel: v("--sky-repel", dark ? [255, 99, 105] : [229, 72, 77]),
      cats: {},
    };
    this.catColour = (catId) => {
      const slug = (this.opts.catSlug && this.opts.catSlug(catId)) || String(catId);
      if (!this.theme.cats[slug]) this.theme.cats[slug] = v(`--cat-${slug}`, hueToRgb(hash01(slug)));
      return this.theme.cats[slug];
    };
  }

  size() {
    const r = this.cv.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height); this.dpr = dpr;
    this.cv.width = Math.round(this.w * dpr); this.cv.height = Math.round(this.h * dpr);
  }

  setInsets(insets) { this.insets = { top: insets.top || 0, bottom: insets.bottom || 0 }; }

  /* ---- data and layout ------------------------------------------------------- */
  setData(model, score) {
    this.model = model; this.score = score;
    this.relayout(!this.cur);
  }

  setFocus(id) { this.focus = id || null; this.relayout(false); }

  relayout(first) {
    if (!this.model) return;
    const next = layoutSky(this.model, { focus: this.focus, score: this.score });
    this.from = this.cur ? JSON.parse(JSON.stringify(this.cur)) : null;
    this.to = next; this.tweenAt = performance.now();
    if (first || reduced()) { this.cur = JSON.parse(JSON.stringify(next)); this.from = null; }
    if (first) { this.bornAt = performance.now(); this.cam.target = [...next.center]; }
    this.updateGoal();
  }

  updateGoal() {
    const to = this.to || this.cur;
    if (!to) return;
    this.goal = [...to.center];
    if (this.sel?.kind === "person" && !this.focus && to.people[this.sel.id]) this.goal = [...to.people[this.sel.id]];
    if (this.sel?.kind === "body" && to.bodies[this.sel.id]) this.goal = [...to.bodies[this.sel.id].p];
  }

  select(sel) {
    this.sel = sel || null;
    this.idleAt = performance.now();
    this.updateGoal();
  }

  resetCamera() {
    const keep = this.cam.target;
    this.cam = makeCamera(); this.cam.target = keep; this.vel = { yaw: 0, pitch: 0 }; this.idleAt = performance.now();
  }

  /* ---- gestures ----------------------------------------------------------------- */
  bind() {
    const c = this.cv;
    c.style.touchAction = "none";
    const pt = (e) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, { ...pt(e), sx: 0, sy: 0 });
      const p = this.pointers.get(e.pointerId);
      p.sx = p.x; p.sy = p.y; p.t = performance.now(); p.moved = 0;
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: this.cam.zoom };
      }
      this.vel = { yaw: 0, pitch: 0 }; this.idleAt = performance.now();
    });

    c.addEventListener("pointermove", (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      const n = pt(e), dx = n.x - p.x, dy = n.y - p.y;
      p.x = n.x; p.y = n.y; p.moved += Math.abs(dx) + Math.abs(dy);
      this.idleAt = performance.now();
      if (this.pointers.size === 1) {
        this.cam.yaw += dx * 0.0065;
        this.cam.pitch = clamp(this.cam.pitch + dy * 0.0065, -PITCH_LIMIT, PITCH_LIMIT);
        this.vel = { yaw: dx * 0.0065, pitch: dy * 0.0065 };
      } else if (this.pointers.size === 2 && this.pinch) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        this.cam.zoom = clamp(this.pinch.zoom * (d / this.pinch.d), ZOOM_MIN, ZOOM_MAX);
      }
    });

    const up = (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      this.pointers.delete(e.pointerId);
      this.pinch = null;
      const wasSingle = this.pointers.size === 0;
      if (wasSingle && p.moved < 8 && performance.now() - p.t < 450) {
        this.vel = { yaw: 0, pitch: 0 };
        const hit = hitTest(this.items, p.x, p.y);
        const sel = hit ? { kind: hit.kind, id: hit.id } : null;
        this.opts.onSelect?.(sel);
      }
      this.idleAt = performance.now();
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.cam.zoom = clamp(this.cam.zoom * Math.exp(-e.deltaY * 0.0015), ZOOM_MIN, ZOOM_MAX);
      this.idleAt = performance.now();
    }, { passive: false });
  }

  /* ---- the loop ------------------------------------------------------------------ */
  frame(now) {
    if (!this.alive) return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    if (document.hidden || !this.cur) return;

    // animate between layouts
    if (this.from && this.to) {
      const k = ease((now - this.tweenAt) / this.tweenMs);
      const cur = { people: {}, bodies: {}, center: lerp3(this.from.center, this.to.center, k), rings: this.to.rings, focus: this.to.focus };
      for (const id in this.to.people) cur.people[id] = this.from.people[id] ? lerp3(this.from.people[id], this.to.people[id], k) : this.to.people[id];
      for (const id in this.to.bodies) {
        const t = this.to.bodies[id], f = this.from.bodies[id];
        cur.bodies[id] = { p: f ? lerp3(f.p, t.p, k) : t.p, r: f ? f.r + (t.r - f.r) * k : t.r };
      }
      this.cur = cur;
      if (k >= 1) { this.from = null; }
    }

    // camera: glide the target, coast after a flick, drift when nobody is touching
    const glide = 1 - Math.exp(-dt * (reduced() ? 40 : 5));
    this.cam.target = lerp3(this.cam.target, this.goal, glide);
    const wantFit = clamp(1.3 / Math.max(0.6, (this.to || this.cur).extent || 1.3), 0.45, 2.4);
    this.fit += (wantFit - this.fit) * glide;
    if (this.pointers.size === 0) {
      this.cam.yaw += this.vel.yaw; this.cam.pitch = clamp(this.cam.pitch + this.vel.pitch, -PITCH_LIMIT, PITCH_LIMIT);
      const damp = Math.exp(-dt * 4); this.vel.yaw *= damp; this.vel.pitch *= damp;
      if (!reduced() && !this.sel && now - this.idleAt > 3000) this.cam.yaw += dt * 0.06;
    }

    this.draw(now);
  }

  draw(now) {
    const { ctx, theme, cam } = this;
    const dpr = this.dpr, W = this.w, H = this.h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!this.cur) return;

    const topI = this.insets.top, botI = this.insets.bottom;
    const visH = Math.max(120, H - topI - botI);
    const vp = { cx: W / 2, cy: topI + visH / 2, f: Math.min(W, visH) * 1.18 * this.fit };
    const unit = (vp.f * cam.zoom) / 3.4;                     // pixels per world unit at depth 0
    const t = reduced() ? 0 : (now - this.t0) / 1000;
    const born = (now - this.bornAt) / 1000;
    const ink = theme.ink, dark = theme.dark;

    this.drawBackdrop(ctx, W, H, vp);
    this.drawRings(ctx, vp);

    // project everything once
    const items = [], at = {};
    const model = this.model, cur = this.cur;
    model.bodies.forEach((b, i) => {
      const pos = cur.bodies[b.id]; if (!pos) return;
      const pr = project(pos.p, cam, vp); if (!pr) return;
      const grow = reduced() ? 1 : ease((born - 0.05 * Math.min(i, 12)) / 0.7);
      const it = { kind: "body", id: b.id, x: pr.x, y: pr.y, r: pos.r * pr.s * grow, depth: pr.depth, b, ratio: pr.s / unit };
      items.push(it); at[b.id] = it;
    });
    for (const id of model.people) {
      const pos = cur.people[id]; if (!pos) continue;
      const pr = project(pos, cam, vp); if (!pr) continue;
      const ratio = pr.s / unit;
      const it = { kind: "person", id, x: pr.x, y: pr.y, r: clamp(6 * Math.pow(ratio, 0.7), 3.5, 10), depth: pr.depth, ratio };
      items.push(it); at[id] = it;
    }
    for (const d of model.dust) {
      const owner = cur.people[d.user]; if (!owner) continue;
      const pr = project(dustPosition(d, owner, t), cam, vp); if (!pr) continue;
      const ratio = pr.s / unit;
      const grow = reduced() ? 1 : ease((born - 0.3) / 0.8);
      items.push({ kind: "dust", id: d.id, x: pr.x, y: pr.y, r: clamp(1.7 * ratio, 0.8, 2.8) * grow, depth: pr.depth, d, ratio });
    }
    this.items = items;
    let zmin = Infinity, zmax = -Infinity;
    for (const it of items) { zmin = Math.min(zmin, it.depth); zmax = Math.max(zmax, it.depth); }
    const span = zmax - zmin || 1;
    const depthA = (it) => 0.5 + 0.5 * ((it.depth - zmin) / span);

    // what is lit and what recedes
    const sel = this.sel;
    const selBody = sel?.kind === "body" ? model.bodies.find((b) => b.id === sel.id) : null;
    const lit = (kind, id, extra) => {
      if (!sel) return 1;
      if (sel.kind === "person") {
        if (kind === "person") return id === sel.id ? 1 : 0.28;
        if (kind === "body") return model.bodies.find((b) => b.id === id)?.members.some((m) => m.user === sel.id) ? 1 : 0.16;
        if (kind === "dust") return extra.user === sel.id ? 1 : 0.1;
      } else if (selBody) {
        if (kind === "person") return selBody.members.some((m) => m.user === id) ? 1 : 0.28;
        if (kind === "body") return id === selBody.id ? 1 : 0.16;
        if (kind === "dust") return 0.08;
      }
      return 1;
    };

    // ---- lines: person -> each body they belong to
    for (const it of items) {
      if (it.kind !== "body") continue;
      const c = this.catColour(it.b.cat);
      for (const m of it.b.members) {
        const p = at[m.user]; if (!p) continue;
        const on = !sel || (sel.kind === "person" ? sel.id === m.user : selBody?.id === it.id);
        const a = (on ? (sel ? 0.85 : 0.34) : 0.05) * (dark ? 1 : 1.15);
        const dx = it.x - p.x, dy = it.y - p.y, len = Math.hypot(dx, dy) || 1;
        const bend = (hash01(m.user + it.id) - 0.5) * 0.28 * len;
        const mx = (p.x + it.x) / 2 - (dy / len) * bend, my = (p.y + it.y) / 2 + (dx / len) * bend;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.quadraticCurveTo(mx, my, it.x, it.y);
        ctx.strokeStyle = rgba(c, Math.min(1, a)); ctx.lineWidth = on && sel ? 1.6 : 1; ctx.stroke();
      }
    }

    // ---- repel lines: dashed, between people who feel opposite about the same thing
    for (const r of model.repels) {
      const a = at[r.a], b = at[r.b]; if (!a || !b) continue;
      const on = !sel || (sel.kind === "person" ? (sel.id === r.a || sel.id === r.b)
        : !!selBody && selBody.members.some((m) => m.user === r.a) && selBody.members.some((m) => m.user === r.b) && r.bodies.includes(selBody.id));
      const al = on ? (sel ? 0.95 : 0.3) : 0.06;
      const marked = !!sel && on;                                  // the × only appears once you're looking at it
      ctx.save();
      ctx.setLineDash([2, 6]); ctx.lineCap = "round";
      ctx.strokeStyle = rgba(theme.repel, al); ctx.lineWidth = marked ? 2 : 1;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      if (marked) {
        ctx.setLineDash([]);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, s = 4.5;
        ctx.beginPath(); ctx.moveTo(mx - s, my - s); ctx.lineTo(mx + s, my + s); ctx.moveTo(mx + s, my - s); ctx.lineTo(mx - s, my + s);
        ctx.lineWidth = 1.8; ctx.stroke();
      }
      ctx.restore();
    }

    // ---- far to near: dust and bodies
    items.sort((p, q) => p.depth - q.depth);
    for (const it of items) {
      if (it.kind === "person") continue;
      const a = depthA(it) * lit(it.kind, it.id, it.d);
      if (it.kind === "dust") {
        ctx.fillStyle = rgba(this.catColour(it.d.cat), 0.85 * a);
        ctx.beginPath(); ctx.arc(it.x, it.y, it.r, 0, TAU); ctx.fill();
      } else {
        this.drawBody(ctx, it, a, sel?.kind === "body" && sel.id === it.id);
      }
    }

    // ---- labels, biggest first, and only where they fit. Stars claim their names first.
    const placed = [];
    const clash = (b) => placed.some((q) => !(b.x2 < q.x1 || b.x1 > q.x2 || b.y2 < q.y1 || b.y1 > q.y2));
    ctx.font = `650 12.5px ${FONT}`;
    for (const it of items) {
      if (it.kind !== "person") continue;
      const w = ctx.measureText((this.opts.nameOf && this.opts.nameOf(it.id)) || "").width / 2 + 3;
      placed.push({ x1: it.x - w, x2: it.x + w, y1: it.y - it.r - 4, y2: it.y + it.r + 21 });   // the star and its name
    }
    const bodies = items.filter((i) => i.kind === "body").sort((p, q) => q.r - p.r);
    for (const it of bodies) {
      const isSel = sel?.kind === "body" && sel.id === it.id;
      if (it.r < 15 && !isSel) continue;
      const f = lit("body", it.id);
      if (f < 0.5 && !isSel) continue;
      const L = this.layoutLabel(ctx, it.b.label, it.x, it.y, it.r, isSel && it.r < 20);
      if (!isSel && clash(L.box)) continue;
      placed.push(L.box);
      this.paintLabel(ctx, L, clamp(depthA(it) * f + 0.1, 0, 1));
    }

    // ---- stars last, so nothing hides one
    for (const it of items) {
      if (it.kind !== "person") continue;
      this.drawPerson(ctx, it, lit("person", it.id), sel?.kind === "person" && sel.id === it.id);
    }
  }

  drawBackdrop(ctx, W, H, vp) {
    const { theme, cam } = this;
    for (const [sx, sy, k] of this.stars) {
      const x = ((sx * W + cam.yaw * 24 * k) % W + W) % W;
      const y = ((sy * H + cam.pitch * 24 * k) % H + H) % H;
      ctx.fillStyle = rgba(theme.ink, (theme.dark ? 0.10 : 0.07) + 0.12 * k * (theme.dark ? 1 : 0.6));
      ctx.beginPath(); ctx.arc(x, y, 0.6 + 0.7 * k, 0, TAU); ctx.fill();
    }
  }

  drawRings(ctx, vp) {
    const { cam, theme } = this;
    const c = this.cur.center;
    ctx.save();
    ctx.setLineDash([3, 7]); ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(theme.ink, theme.dark ? 0.14 : 0.16);
    for (const ring of this.cur.rings) {
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= 72; i++) {
        const a = (i / 72) * TAU;
        const pr = project([c[0] + Math.cos(a) * ring.r, c[1], c[2] + Math.sin(a) * ring.r], cam, vp);
        if (!pr) { started = false; continue; }
        if (!started) { ctx.moveTo(pr.x, pr.y); started = true; } else ctx.lineTo(pr.x, pr.y);
      }
      ctx.stroke();
    }
    ctx.restore();
    if (this.cur.focus) {
      ctx.font = `600 10px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      for (const ring of this.cur.rings) {
        const pr = project([c[0] + Math.cos(0.6) * ring.r, c[1], c[2] + Math.sin(0.6) * ring.r], cam, vp);
        if (!pr) continue;
        ctx.fillStyle = rgba(theme.ink, 0.42); ctx.fillText(ring.label, pr.x, pr.y);
      }
    }
  }

  drawBody(ctx, it, alpha, selected) {
    const { theme } = this, { x, y, r } = it;
    if (r < 0.5) return;
    const c = this.catColour(it.b.cat), white = [255, 255, 255], dark = theme.dark;
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);

    // glass body: lit from the top left, denser at the rim
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.05, x, y, r);
    g.addColorStop(0, rgba(mix(c, white, dark ? 0.5 : 0.65), dark ? 0.34 : 0.38));
    g.addColorStop(0.7, rgba(c, dark ? 0.2 : 0.22));
    g.addColorStop(1, rgba(c, dark ? 0.55 : 0.55));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();

    ctx.lineWidth = 1; ctx.strokeStyle = rgba(white, dark ? 0.4 : 0.75);
    ctx.stroke();

    // specular glint
    ctx.lineCap = "round"; ctx.lineWidth = Math.max(1.2, r * 0.045);
    ctx.strokeStyle = rgba(white, dark ? 0.55 : 0.8);
    ctx.beginPath(); ctx.arc(x, y, r * 0.82, Math.PI * 1.08, Math.PI * 1.52); ctx.stroke();

    // stance: solid is a shared like, dashed a shared dislike, double a shared dealbreaker
    ctx.strokeStyle = rgba(mix(c, dark ? white : [0, 0, 0], 0.12), 0.95); ctx.lineWidth = 1.3;
    if (it.b.rim === "dashed") {
      ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.arc(x, y, r + 5, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
    } else if (it.b.rim === "double") {
      ctx.beginPath(); ctx.arc(x, y, r + 4, 0, TAU); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, r + 7.5, 0, TAU); ctx.stroke();
    }
    if (selected) {
      ctx.strokeStyle = rgba(theme.ink, 0.9); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, r + (it.b.rim === "double" ? 11 : 8), 0, TAU); ctx.stroke();
    }

    ctx.restore();
  }

  // Work out where a label goes and how much room it takes, without drawing it.
  layoutLabel(ctx, text, x, y, r, outside) {
    const fs = clamp(r * 0.32, 11, 18);
    ctx.font = `600 ${fs}px ${FONT}`;
    const maxW = outside ? 180 : r * 1.62;
    const lines = []; let line = "";
    for (const w of text.split(" ")) {
      const test = line ? `${line} ${w}` : w;
      if (line && ctx.measureText(test).width > maxW) { lines.push(line); line = w; } else line = test;
    }
    lines.push(line);
    const lh = fs * 1.12;
    const width = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const cy0 = outside ? y - r - 12 - (lines.length - 1) * lh : y - ((lines.length - 1) * lh) / 2;
    return { lines, fs, lh, x, cy0, box: { x1: x - width / 2 - 2, x2: x + width / 2 + 2, y1: cy0 - lh / 2, y2: cy0 + (lines.length - 1) * lh + lh / 2 } };
  }

  paintLabel(ctx, L, alpha) {
    const { theme } = this;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `600 ${L.fs}px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
    let cy = L.cy0;
    for (const l of L.lines) {
      ctx.lineWidth = 3.5; ctx.strokeStyle = rgba(theme.bg, theme.dark ? 0.45 : 0.6);
      ctx.strokeText(l, L.x, cy);
      ctx.fillStyle = rgba(theme.ink, 0.94); ctx.fillText(l, L.x, cy);
      cy += L.lh;
    }
    ctx.restore();
  }

  drawPerson(ctx, it, f, selected) {
    const { theme } = this, { x, y, r } = it;
    const star = theme.dark ? [255, 255, 255] : theme.ink;
    const isMe = it.id === this.opts.meId;
    const a = clamp(0.35 + 0.65 * f, 0, 1);
    ctx.save();
    ctx.globalAlpha = a;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 3.6);
    glow.addColorStop(0, rgba(star, theme.dark ? 0.35 : 0.2)); glow.addColorStop(1, rgba(star, 0));
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(x, y, r * 3.6, 0, TAU); ctx.fill();

    ctx.fillStyle = rgba(star, 1); ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = rgba(theme.bg, 0.9); ctx.stroke();
    if (isMe) { ctx.lineWidth = 1.6; ctx.strokeStyle = rgba(theme.accent, 1); ctx.beginPath(); ctx.arc(x, y, r + 4, 0, TAU); ctx.stroke(); }
    if (selected) { ctx.lineWidth = 2; ctx.strokeStyle = rgba(theme.ink, 0.9); ctx.beginPath(); ctx.arc(x, y, r + (isMe ? 9 : 6), 0, TAU); ctx.stroke(); }

    const name = (this.opts.nameOf && this.opts.nameOf(it.id)) || "";
    ctx.font = `650 12.5px ${FONT}`; ctx.textAlign = "center"; ctx.textBaseline = "alphabetic"; ctx.lineJoin = "round";
    const half = ctx.measureText(name).width / 2 + 8;
    const lx = clamp(x, half, this.w - half);                       // a name near the edge stays on screen
    ctx.lineWidth = 4; ctx.strokeStyle = rgba(theme.bg, theme.dark ? 0.6 : 0.75);
    ctx.strokeText(name, lx, y + r + 16);
    ctx.fillStyle = rgba(theme.ink, 1); ctx.fillText(name, lx, y + r + 16);
    ctx.restore();
  }

  destroy() {
    this.alive = false;
    cancelAnimationFrame(this.raf);
    this.ro?.disconnect();
    this.dark?.removeEventListener?.("change", this.onScheme);
    delete this.cv.__items; delete this.cv.__sky;
  }
}

const FONT = `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Inter, system-ui, sans-serif`;
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
