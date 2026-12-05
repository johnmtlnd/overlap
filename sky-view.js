/* ============================================================
   SKY VIEW. Draws the model from sky.js on a canvas and handles
   touch. No libraries.

   The look is three marks and nothing else:
     a translucent bubble per person, whose overlaps darken where
       they stack, so common ground is literally the darker region
     a small coloured node per shared interest, inside that region
     faint specks for what only one person said

   Lines appear only when something is selected. Motion comes from
   the simulation in sky.js: bubbles slide together when the
   picture opens, breathe toward and away from each other, and
   regroup when the focus changes.

   What this file owns: the frame loop, fitting the picture to the
   screen, drawing, labels, and gestures. What anything means lives
   in sky.js, and the sheet around it in app.js.
   ============================================================ */

import { makeSim, stepSim, placeNodes, placeDust, bounds, outward, hitTest, hash01 } from "./sky.js";

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a, 0, 1)})`;
const FONT = `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Inter, system-ui, sans-serif`;
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const ZOOM_MIN = 0.6, ZOOM_MAX = 4;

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
   * opts.catSlug(catId)  slug for the --cat-<slug> colour token
   * opts.nameOf(userId)  label for a bubble
   * opts.meId
   * opts.onSelect({kind,id}|null)  called when the person taps the picture
   * opts.interactive     false for the onboarding demo: no gestures
   * opts.breathe         how much bubbles swell toward and away (0.03 default)
   */
  constructor(canvas, opts = {}) {
    this.cv = canvas;
    this.ctx = canvas.getContext("2d");
    this.opts = { interactive: true, breathe: 0.03, ...opts };
    this.model = null; this.sim = null; this.nodes = null; this.dust = {};
    this.focus = null; this.sel = null;
    this.view = { zoom: 1, panX: 0, panY: 0 };
    this.fit = null;                       // { s, cx, cy }, smoothed
    this.insets = { top: 0, bottom: 0 };
    this.pointers = new Map();
    this.items = [];
    this.alive = true;
    this.t0 = performance.now();
    this.bornAt = this.t0;

    this.readTheme();
    this.darkMq = matchMedia("(prefers-color-scheme: dark)");
    this.onScheme = () => this.readTheme();
    this.darkMq.addEventListener?.("change", this.onScheme);

    this.size();
    this.ro = new ResizeObserver(() => this.size());
    this.ro.observe(canvas);

    if (this.opts.interactive) this.bind();
    this.raf = requestAnimationFrame((t) => this.frame(t));
    canvas.__items = () => this.items.map((i) => ({ kind: i.kind, id: i.id, x: i.x, y: i.y, r: i.r, w: i.w, h: i.h }));
    canvas.__sky = this;
  }

  get pos() { return this.sim ? this.sim.pos : {}; }

  /* ---- theme: colours come from CSS variables so light and dark just work -- */
  readTheme() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => parseColour(cs.getPropertyValue(n), d);
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    this.theme = {
      dark,
      ink: v("--ink", dark ? [242, 243, 245] : [22, 23, 26]),
      bg: v("--bg", dark ? [18, 19, 22] : [238, 239, 242]),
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

  /* ---- data, focus, selection ------------------------------------------------- */
  setData(model) {
    const old = this.sim;
    this.model = model;
    // Start apart, so the first thing anyone sees is the group pulling together.
    this.sim = makeSim(model, { spread: old ? 1 : 1.9 });
    if (old) for (const id of this.sim.ids) if (old.pos[id]) this.sim.pos[id] = [...old.pos[id]];
    this.nodes = null;
    if (!old) this.bornAt = performance.now();
    if (reduced()) this.settle();
  }

  settle() {
    for (let i = 0; i < 500; i++) stepSim(this.sim, { focus: this.focus });
    this.nodes = placeNodes(this.model, this.sim, null, 60);
    this.fit = null;
  }

  setFocus(id) {
    this.focus = id || null;
    this.view = { zoom: 1, panX: 0, panY: 0 };
    if (this.sim && reduced()) this.settle();
  }

  select(sel) { this.sel = sel || null; }

  /* ---- gestures: one finger pans, two pinch, a tap selects ----------------- */
  bind() {
    const c = this.cv;
    c.style.touchAction = "none";
    const pt = (e) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture?.(e.pointerId);
      const p = pt(e);
      this.pointers.set(e.pointerId, { x: p.x, y: p.y, t: performance.now(), moved: 0 });
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: this.view.zoom };
      }
    });
    c.addEventListener("pointermove", (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      const n = pt(e), dx = n.x - p.x, dy = n.y - p.y;
      p.x = n.x; p.y = n.y; p.moved += Math.abs(dx) + Math.abs(dy);
      if (this.pointers.size === 1 && p.moved > 6) { this.view.panX += dx; this.view.panY += dy; }
      else if (this.pointers.size === 2 && this.pinch) {
        const [a, b] = [...this.pointers.values()];
        this.view.zoom = clamp(this.pinch.zoom * ((Math.hypot(a.x - b.x, a.y - b.y) || 1) / this.pinch.d), ZOOM_MIN, ZOOM_MAX);
      }
    });
    const up = (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      this.pointers.delete(e.pointerId);
      this.pinch = null;
      if (this.pointers.size === 0 && p.moved < 8 && performance.now() - p.t < 450) {
        const hit = hitTest(this.items, p.x, p.y);
        this.opts.onSelect?.(hit ? { kind: hit.kind === "name" ? "person" : hit.kind, id: hit.id } : null);
      }
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener("dblclick", () => { this.view = { zoom: 1, panX: 0, panY: 0 }; });
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.view.zoom = clamp(this.view.zoom * Math.exp(-e.deltaY * 0.0015), ZOOM_MIN, ZOOM_MAX);
    }, { passive: false });
    c.addEventListener("keydown", (e) => { if (e.key === "Escape") this.opts.onSelect?.(null); });
  }

  /* ---- the loop ------------------------------------------------------------------ */
  frame(now) {
    if (!this.alive) return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    if (document.hidden || !this.sim) return;

    if (!reduced()) {
      const t = (now - this.t0) / 1000;
      for (let i = 0; i < 2; i++) stepSim(this.sim, { focus: this.focus, t, breathe: this.opts.breathe });
    }
    this.nodes = placeNodes(this.model, this.sim, this.nodes, this.nodes ? 4 : 40);
    this.dust = placeDust(this.model, this.sim);

    // Fit the bubbles into the space between the header and the sheet, smoothly.
    const b = bounds(this.sim);
    // In a viewpoint, the person in focus is the centre of the frame, not the group's middle.
    if (this.focus && this.sim.pos[this.focus]) {
      const [fx, fy] = this.sim.pos[this.focus];
      const hw = Math.max(fx - b.x0, b.x1 - fx), hh = Math.max(fy - b.y0, b.y1 - fy);
      Object.assign(b, { cx: fx, cy: fy, w: hw * 2, h: hh * 2 });
    }
    const top = this.insets.top, visH = Math.max(80, this.h - top - this.insets.bottom);
    const padX = this.opts.pad?.x ?? Math.min(72, this.w * 0.16), padY = this.opts.pad?.y ?? 40;
    const s = Math.min((this.w - 2 * padX) / b.w, (visH - 2 * padY) / b.h, 150);
    if (!this.fit) this.fit = { s, cx: b.cx, cy: b.cy };
    else {
      const k = reduced() ? 1 : 0.07;
      this.fit.s += (s - this.fit.s) * k; this.fit.cx += (b.cx - this.fit.cx) * k; this.fit.cy += (b.cy - this.fit.cy) * k;
    }
    this.vp = { ox: this.w / 2 + this.view.panX, oy: top + visH / 2 + this.view.panY, s: this.fit.s * this.view.zoom, bottom: top + visH };
    this.draw(now);
  }

  toScreen(p) {
    const { ox, oy, s } = this.vp;
    return [ox + (p[0] - this.fit.cx) * s, oy + (p[1] - this.fit.cy) * s];
  }

  /* ---- drawing ------------------------------------------------------------------- */
  draw(now) {
    const { ctx, theme, model, sim, sel, focus } = this;
    const ink = theme.ink;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);

    const grow = reduced() ? 1 : 0.55 + 0.45 * ease((now - this.bornAt) / 1100);
    const s = this.vp.s;
    const N = sim.ids.length;
    const bodyById = this._bodyById || (this._bodyById = new Map());
    if (bodyById.model !== model) { bodyById.clear(); for (const b of model.bodies) bodyById.set(b.id, b); bodyById.model = model; }

    // What is in play. Everything else steps back.
    const selBody = sel?.kind === "body" ? bodyById.get(sel.id) : null;
    const selPerson = sel?.kind === "person" && sim.pos[sel.id] ? sel.id : null;
    const lens = selBody ? new Set(selBody.members.map((m) => m.user)) : selPerson ? new Set([selPerson]) : focus ? new Set([focus]) : null;
    const strong = !!(selBody || selPerson);
    const personOn = (id) => !lens || lens.has(id);
    const nodeOn = (b) => selBody ? b.id === selBody.id : selPerson ? b.members.some((m) => m.user === selPerson) : focus ? b.members.some((m) => m.user === focus) : true;

    const items = [];
    const P = {};
    for (const id of sim.ids) {
      const [x, y] = this.toScreen(sim.pos[id]);
      P[id] = { x, y, r: sim.r[id] * grow * s };
    }

    // 1. bubble fills. Translucent, so where bubbles stack the tone deepens.
    const fillA = theme.dark ? 0.075 : 0.06;
    for (const id of sim.ids) {
      const { x, y, r } = P[id];
      const on = personOn(id);
      ctx.fillStyle = rgba(ink, fillA * (on ? (lens ? 1.7 : 1) : 0.45));
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
      items.push({ kind: "person", id, x, y, r });
    }
    // 2. bubble edges
    for (const id of sim.ids) {
      const { x, y, r } = P[id];
      const on = personOn(id), me = id === this.opts.meId;
      const emph = lens && on;
      ctx.lineWidth = emph ? 1.75 : me ? 1.5 : 1.1;
      ctx.strokeStyle = rgba(ink, (emph ? 0.85 : me ? 0.5 : 0.26) * (on ? 1 : 0.5));
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke();
    }

    // 3. dust: what only one person said
    for (const d of model.dust) {
      const p = this.dust[d.id];
      if (!p) continue;
      const [x, y] = this.toScreen(p);
      ctx.fillStyle = rgba(this.catColour(d.cat), (personOn(d.user) ? (lens ? 0.7 : 0.42) : 0.12) * grow);
      ctx.beginPath(); ctx.arc(x, y, 1.7, 0, TAU); ctx.fill();
      items.push({ kind: "dust", id: d.id, x, y, r: 1.7 });
    }

    // Names sit just outside each bubble, on the side facing away from the group.
    ctx.font = `650 14px ${FONT}`;
    const placed = [];
    const names = {}, rims = {};
    for (const id of sim.ids) {
      const [ux, uy] = outward(sim, id);
      const { x, y, r } = P[id];
      const ax = x + ux * (r + 9), ay = y + uy * (r + 9);
      rims[id] = [x + ux * r, y + uy * r];
      const text = (this.opts.nameOf && this.opts.nameOf(id)) || "";
      const w = ctx.measureText(text).width, h = 18;
      let lx = ux > 0.35 ? ax : ux < -0.35 ? ax - w : ax - w / 2;
      let ly = uy > 0.35 ? ay : uy < -0.35 ? ay - h : ay - h / 2;
      lx = clamp(lx, 8, this.w - w - 8);
      ly = clamp(ly, this.insets.top + 4, this.vp.bottom - h - 2);
      names[id] = { text, x: lx, y: ly, w, h, ax, ay };
      placed.push({ x: lx - 3, y: ly - 2, w: w + 6, h: h + 4 });
      items.push({ kind: "name", id, x: Math.max(4, lx - 6), y: ly - 6, w: w + 12, h: h + 12, r: 0 });
    }

    // 4. connections, only for a selected interest: node to each of its people
    const nodeR = (b) => (4.2 + 2.6 * Math.sqrt(Math.max(0, b.count - 2) / Math.max(1, N - 2))) * clamp(Math.sqrt(this.view.zoom), 0.85, 1.6);
    if (selBody && this.nodes[selBody.id]) {
      const [nx, ny] = this.toScreen(this.nodes[selBody.id]);
      ctx.lineWidth = 1; ctx.strokeStyle = rgba(ink, 0.4);
      for (const m of selBody.members) {
        const nm = names[m.user]; if (!nm) continue;
        const tx = clamp(nx, nm.x, nm.x + nm.w), ty = clamp(ny, nm.y, nm.y + nm.h);
        ctx.beginPath(); ctx.moveTo(nx, ny); ctx.lineTo(tx, ty); ctx.stroke();
      }
    }

    // 5. nodes
    const nodePx = {};
    for (const b of model.bodies) {
      const p = this.nodes[b.id];
      if (!p) continue;
      const [x, y] = this.toScreen(p);
      const r = nodeR(b) * grow;
      nodePx[b.id] = { x, y, r };
      items.push({ kind: "body", id: b.id, x, y, r });
      const on = nodeOn(b);
      this.paintNode(ctx, b, x, y, r, on ? 1 : 0.16, selBody?.id === b.id);
    }

    // 6. labels. Names claim their space first, then interests by size, and an
    //    interest whose label would collide simply goes without one.
    const rest = strong ? 40 : N <= 3 ? 12 : 9;
    const cands = model.bodies.filter((b) => nodePx[b.id] && nodeOn(b))
      .sort((a, b) => (selBody?.id === b.id) - (selBody?.id === a.id) || b.count - a.count || (a.label < b.label ? -1 : 1));
    for (const b of model.bodies) { const q = nodePx[b.id]; if (q) placed.push({ x: q.x - q.r, y: q.y - q.r, w: q.r * 2, h: q.r * 2 }); }
    ctx.font = `500 12px ${FONT}`;
    let shown = 0;
    const hits = (r) => placed.some((q) => r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y);
    for (const b of cands) {
      if (shown >= rest) break;
      const q = nodePx[b.id];
      const text = b.label.length > 20 ? b.label.slice(0, 19) + "…" : b.label;
      const w = ctx.measureText(text).width, h = 15;
      const opts = [[q.x + q.r + 5, q.y - h / 2], [q.x - q.r - 5 - w, q.y - h / 2], [q.x - w / 2, q.y - q.r - 3 - h], [q.x - w / 2, q.y + q.r + 3]];
      for (const [lx, ly] of opts) {
        const rr = { x: lx - 2, y: ly - 1, w: w + 4, h: h + 2 };
        if (lx < 4 || lx + w > this.w - 4 || ly < this.insets.top || ly + h > this.vp.bottom) continue;
        if (hits(rr)) continue;
        placed.push(rr); shown++;
        this.paintText(ctx, text, lx, ly + h / 2, `500 12px ${FONT}`, rgba(ink, 0.78));
        break;
      }
    }
    for (const id of sim.ids) {
      // a small tick where the name meets its bubble, so a name never floats between two
      const [rx, ry] = rims[id];
      ctx.fillStyle = rgba(ink, personOn(id) ? (id === this.opts.meId || (lens && lens.has(id)) ? 0.9 : 0.5) : 0.25);
      ctx.beginPath(); ctx.arc(rx, ry, 2.4, 0, TAU); ctx.fill();
      const nm = names[id];
      this.paintText(ctx, nm.text, nm.x, nm.y + nm.h / 2, `650 14px ${FONT}`, rgba(ink, personOn(id) ? 0.95 : 0.4));
    }

    this.items = items;
  }

  paintNode(ctx, b, x, y, r, alpha, selected) {
    const c = this.catColour(b.cat), bg = this.theme.bg;
    ctx.save();
    ctx.globalAlpha = alpha;
    if (b.tone === "with") {
      ctx.fillStyle = rgba(c, 1); ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    } else {
      ctx.fillStyle = rgba(bg, 1); ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
      if (b.tone === "split") {             // half full, half empty: opinions differ
        ctx.fillStyle = rgba(c, 1); ctx.beginPath(); ctx.arc(x, y, r, Math.PI / 2, Math.PI * 1.5); ctx.closePath(); ctx.fill();
      }
      ctx.lineWidth = 1.7; ctx.strokeStyle = rgba(c, 1);
      ctx.beginPath(); ctx.arc(x, y, r - 0.85, 0, TAU); ctx.stroke();
      if (b.tone === "against" && b.dealbreakers >= 2) {
        ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(x, y, r + 2.6, 0, TAU); ctx.stroke();
      }
    }
    if (selected) {
      ctx.lineWidth = 1.5; ctx.strokeStyle = rgba(this.theme.ink, 0.9);
      ctx.beginPath(); ctx.arc(x, y, r + 5.5, 0, TAU); ctx.stroke();
    }
    ctx.restore();
  }

  paintText(ctx, text, x, y, font, fill) {
    ctx.save();
    ctx.font = font; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
    ctx.lineWidth = 4; ctx.strokeStyle = rgba(this.theme.bg, this.theme.dark ? 0.7 : 0.8);
    ctx.strokeText(text, x, y);
    ctx.fillStyle = fill; ctx.fillText(text, x, y);
    ctx.restore();
  }

  destroy() {
    this.alive = false;
    cancelAnimationFrame(this.raf);
    this.ro?.disconnect();
    this.darkMq?.removeEventListener?.("change", this.onScheme);
    delete this.cv.__items; delete this.cv.__sky;
  }
}
