// seqplayer.js — canvas image-sequence player (cover-fit, DPR, progressive loading, smooth scrubbing)
//
//   const p = new SeqPlayer(canvas, { urls, loop:false });
//   p.bindScroll(trackEl) | p.bindDrag(el) | p.bindRange(inputEl) | p.autoplay({ fps:24 })
//   p.on('progress', e => e.detail.progress /* 0..1 */)
//   p.project(nx, ny) -> { x, y } CSS px inside the canvas for a normalized image coordinate
//   p.setHiRes(urls4k)  optional 3840×2160 tier, see "4K tier" below
//
// Rendering: the displayed frame index `cur` follows `target` with exponential smoothing, and the two
// nearest loaded frames are cross-faded by the fractional index (A, then B with globalAlpha = fraction).
// One requestAnimationFrame loop per player, running only while the canvas is on screen and something
// is changing (scroll, drag inertia, autoplay, a newly decoded frame).

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const mod = (a, n) => ((a % n) + n) % n;

/** Uncached loader: resolves the decoded <img>, or null on failure. */
export function decodeImage(url) {
  return new Promise((res) => {
    const im = new Image();
    let done = false;
    const ok = () => { if (!done) { done = true; res(im); } };
    im.decoding = 'async';
    // decode() can stay pending in background tabs, so 'load' + a short grace period also resolves
    im.onload = () => setTimeout(ok, 400);
    im.onerror = () => { if (!done) { done = true; res(null); } };
    im.src = url;
    im.decode().then(ok, () => { if (!im.complete || !im.naturalWidth) { if (!done) { done = true; res(null); } } });
  });
}
const imgCache = new Map();
/** Shared image loader: decodes once per URL and keeps it (1080p frames, stills). */
export function loadImage(url) {
  let p = imgCache.get(url);
  if (!p) { p = decodeImage(url); imgCache.set(url, p); }
  return p;
}

/* ---------- 4K tier ----------
   The 1080p sequence (`urls`) always loads first, so playback starts immediately and scrubbing never
   waits for 4K. setHiRes(urls) registers a same-length 3840×2160 sequence (site.js passes one only when
   assets/seq4k/<shot>/meta.json exists). The player uses it only while ALL of these hold:
     - the canvas needs it: CSS width × devicePixelRatio > hiMinPx (2200),
     - the connection isn't constrained: navigator.connection.saveData is off and effectiveType is not
       slow-2g / 2g / 3g (re-checked on the connection 'change' event),
     - the canvas is on screen and the coarse 1080p pass (every 16th frame) has loaded.
   Upgrades are fetched nearest-to-playhead first, `hiConcurrency` at a time, and only inside a window of
   ±hiWindow (8) frames around the playhead. Whenever the playhead moves, 4K images outside the window are
   dropped and those frames draw from their 1080p image again, so a player holds at most 2·hiWindow+1
   decoded 4K frames. Leaving the screen, shrinking the window or losing the conditions drops all of them.
   4K images bypass the shared cache above (it would pin them in memory). The 1080p tier keeps the DPR cap
   of 2; the 4K tier allows up to hiMaxDpr (3) with the backing store capped at hiMaxPx (3840) wide.
   project()/labels stay in normalized image space, which both tiers share (same 16:9 aspect).
   QA override: opts.hiForce = true | false skips the display/connection test. */
const SLOW_NET = new Set(['slow-2g', '2g', '3g']);
export function connectionAllowsHi() {
  const c = typeof navigator !== 'undefined' ? navigator.connection : null;
  return !(c && (c.saveData || SLOW_NET.has(c.effectiveType)));
}

/** Coarse-to-fine order: every 16th frame, then 8th, 4th, 2nd, 1st. */
export function progressiveOrder(n, steps = [16, 8, 4, 2, 1]) {
  const seen = new Uint8Array(n), out = [];
  for (const s of steps) for (let i = 0; i < n; i += s) if (!seen[i]) { seen[i] = 1; out.push(i); }
  if (n > 1 && !seen[n - 1]) out.splice(1, 0, n - 1);
  return out;
}

const REDUCED = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export class SeqPlayer extends EventTarget {
  constructor(canvas, opts = {}) {
    super();
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.o = Object.assign({
      urls: [], loop: false,
      smoothing: REDUCED ? 40 : 9,     // 1/s — higher = snappier
      concurrency: 4,
      preload: 'visible',              // 'now' | 'visible'
      rootMargin: '150% 0px',          // start loading this far before entering the viewport
      background: '#121511',
      focus: [0.5, 0.5],               // cover-fit anchor
      maxDpr: 2,
      settle: true,                    // at rest, ease onto a whole frame (avoids ghosting on moving cameras)
      hiMinPx: 2200,                   // 4K tier: canvas device-pixel width that needs it
      hiWindow: 8,                     // 4K tier (≈17 decoded frames ≈ 0.5 GB): keep decoded 4K frames only within ±hiWindow of the playhead
      hiConcurrency: 2,
      hiMaxDpr: 3, hiMaxPx: 3840,
      hiForce: undefined,
    }, opts);
    this.cur = 0; this.target = 0; this.vel = 0;
    this.visible = false; this.dirty = true; this.raf = 0; this.last = 0;
    this.auto = null; this.lastInteract = 0;
    this.cw = 1; this.ch = 1; this.iw = 1920; this.ih = 1080;
    this._lastEmit = -1;
    this._unbind = [];
    this.hiUrls = null; this.hi = []; this._hiOn = false; this._hiGen = 0; this._hiInflight = 0; this._hiC = -1;
    this.setUrls(this.o.urls);
    const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
    if (conn && conn.addEventListener) {
      const onConn = () => this._hiCheck();
      conn.addEventListener('change', onConn);
      this._unbind.push(() => conn.removeEventListener('change', onConn));
    }

    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(canvas);
    this._ioVis = new IntersectionObserver((es) => {
      const v = es[es.length - 1].isIntersecting;
      if (v && !this.visible && Math.abs(this.target - this.cur) > this.n * 0.2) this.cur = this.target; // jumped in: snap
      this.visible = v; if (v) { this.dirty = true; this.kick(); }
      this._hiCheck();
    });
    this._ioVis.observe(canvas);
    if (this.o.preload === 'now') this.startLoading();
    else {
      this._ioPre = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { this.startLoading(); this._ioPre.disconnect(); } }, { rootMargin: this.o.rootMargin });
      this._ioPre.observe(canvas);
    }
    this.resize();
  }

  get n() { return this.urls.length; }
  get progress() {
    if (!this.n) return 0;
    return this.o.loop ? mod(this.cur, this.n) / this.n : (this.n > 1 ? this.cur / (this.n - 1) : 0);
  }
  get loadedCount() { return this._loadedCount; }

  on(type, fn) { this.addEventListener(type, fn); return () => this.removeEventListener(type, fn); }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  /** Replace the frame list (e.g. when a real render replaces the placeholder). Keeps the progress. */
  setUrls(urls) {
    const p = this.urls && this.urls.length ? this.progress : 0;
    this.urls = urls.slice();
    this.imgs = new Array(this.n).fill(null);
    this.requested = new Uint8Array(this.n);
    this._loadedCount = 0;
    this.order = progressiveOrder(this.n);
    this.hiUrls = null; this._hiDrop();
    this.cur = this.target = this.o.loop ? p * this.n : p * Math.max(0, this.n - 1);
    this.dirty = true;
    if (this._loading) { this._loading = false; this.startLoading(); }
  }

  startLoading() {
    if (this._loading || !this.n) return;
    this._loading = true;
    const gen = this.urls;
    let qi = 0;
    const next = () => {
      // prefer unloaded frames right around where the viewer is looking
      const c = Math.round(this.o.loop ? mod(this.target, this.n) : this.target);
      for (const d of [0, 1, -1, 2, -2]) {
        const i = this.o.loop ? mod(c + d, this.n) : c + d;
        if (i >= 0 && i < this.n && !this.requested[i] && qi > 4) return i;
      }
      while (qi < this.order.length && this.requested[this.order[qi]]) qi++;
      return qi < this.order.length ? this.order[qi++] : -1;
    };
    const worker = async () => {
      for (;;) {
        if (gen !== this.urls) return;
        const i = next(); if (i < 0) return;
        this.requested[i] = 1;
        const im = await loadImage(this.urls[i]);
        if (gen !== this.urls) return;
        if (im) {
          this.imgs[i] = im; this._loadedCount++;
          if (this._loadedCount === 1) { this.iw = im.naturalWidth; this.ih = im.naturalHeight; }
          this.dirty = true; this.kick();
          this.emit('load', { loaded: this._loadedCount, total: this.n, index: i });
          if (this._loadedCount === this.n) this.emit('loaded', { total: this.n });
          if (this.hiUrls && !this._hiOn && this._loadedCount === this._coarseCount()) this._hiCheck();
        }
      }
    };
    for (let k = 0; k < this.o.concurrency; k++) worker();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.cw = Math.max(1, r.width); this.ch = Math.max(1, r.height);
    let dpr = Math.min(devicePixelRatio || 1, this._hiOn ? this.o.hiMaxDpr : this.o.maxDpr);
    if (this._hiOn) dpr = Math.min(dpr, Math.max(1, this.o.hiMaxPx / this.cw));
    const w = Math.round(this.cw * dpr), h = Math.round(this.ch * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.dpr = dpr; this.dirty = true; this.kick();
    this.emit('resize', { width: this.cw, height: this.ch });
    this._hiCheck();
  }

  // ---------- 4K tier (see the comment at the top) ----------
  /** Register the 4K sequence (same frame count as `urls`); pass null to remove it. */
  setHiRes(urls) {
    this._hiDrop();
    this.hiUrls = urls && urls.length === this.n ? urls.slice() : null;
    this._hiCheck();
  }
  get tier() { return this._hiOn ? '4k' : '1080p'; }
  get hiCount() { return this.hi.reduce((s, im) => s + (im ? 1 : 0), 0); }
  _coarseCount() { return Math.min(this.n, Math.ceil(this.n / 16) + 1); }
  _hiWanted() {
    if (!this.hiUrls || !this.visible || this._loadedCount < this._coarseCount()) return false;
    if (this.o.hiForce !== undefined) return !!this.o.hiForce;
    return this.cw * (devicePixelRatio || 1) > this.o.hiMinPx && connectionAllowsHi();
  }
  _hiCheck() {
    const on = this._hiWanted();
    if (on === this._hiOn) { if (on) this._hiPump(); return; }
    this._hiOn = on;
    if (!on) this._hiDrop();
    this.emit('tier', { tier: this.tier });
    this.resize();                       // DPR cap depends on the tier
    if (on) { this._hiC = -1; this._hiPump(); }
  }
  /** forget every 4K image (frames fall back to 1080p) and orphan in-flight requests */
  _hiDrop() {
    this._hiGen++;
    this.hi = new Array(this.n).fill(null);
    this.hiPending = new Uint8Array(this.n); this.hiFailed = new Uint8Array(this.n);
    this.dirty = true;
  }
  _hiCenter() { const c = Math.round(this.target); return this.o.loop ? mod(c, this.n) : clamp(c, 0, this.n - 1); }
  _hiDist(i, c) { const d = Math.abs(i - c); return this.o.loop ? Math.min(d, this.n - d) : d; }
  /** playhead moved to a new whole frame: evict outside the window, refill inside it */
  _hiMove() {
    const c = this._hiCenter();
    if (c === this._hiC) return;
    this._hiC = c;
    const W = this.o.hiWindow;
    for (let i = 0; i < this.n; i++) if (this.hi[i] && this._hiDist(i, c) > W) this.hi[i] = null;
    this._hiPump();
  }
  _hiNext() {
    const c = this._hiCenter(), W = this.o.hiWindow;
    for (let d = 0; d <= W; d++) for (const sgn of d ? [1, -1] : [1]) {
      let i = c + d * sgn;
      if (this.o.loop) i = mod(i, this.n); else if (i < 0 || i >= this.n) continue;
      if (!this.hi[i] && !this.hiPending[i] && !this.hiFailed[i]) return i;
    }
    return -1;
  }
  _hiPump() {
    while (this._hiOn && this._hiInflight < this.o.hiConcurrency) {
      const i = this._hiNext(); if (i < 0) return;
      const gen = this._hiGen;
      this.hiPending[i] = 1; this._hiInflight++;
      decodeImage(this.hiUrls[i]).then((im) => {
        this._hiInflight--;
        if (gen !== this._hiGen) return this._hiPump();
        this.hiPending[i] = 0;
        if (!im) this.hiFailed[i] = 1;
        else if (this._hiOn && this._hiDist(i, this._hiCenter()) <= this.o.hiWindow) {
          this.hi[i] = im;
          if (Math.abs(i - mod(this.cur, this.n)) < 1.5) { this.dirty = true; this.kick(); }
          this.emit('hires', { index: i, held: this.hiCount });
        }
        this._hiPump();
      });
    }
  }

  /** cover-fit transform in CSS px */
  cover() {
    const s = Math.max(this.cw / this.iw, this.ch / this.ih);
    return { s, ox: (this.cw - this.iw * s) * this.o.focus[0], oy: (this.ch - this.ih * s) * this.o.focus[1] };
  }
  /** normalized image coords (0..1, origin top-left) -> CSS px in the canvas box */
  project(nx, ny) {
    const { s, ox, oy } = this.cover();
    const x = ox + nx * this.iw * s, y = oy + ny * this.ih * s;
    return { x, y, inside: x >= 0 && y >= 0 && x <= this.cw && y <= this.ch };
  }

  // ---------- control ----------
  _clampT(t) { return this.o.loop ? t : clamp(t, 0, Math.max(0, this.n - 1)); }
  setFrame(f, immediate = false) {
    this.target = this._clampT(f); this._tSet = performance.now();
    if (immediate) { this.cur = this.target; this.vel = 0; }
    this.dirty = true; this.kick();
  }
  setProgress(p, immediate = false) {
    if (this.o.loop) {
      // move along the shortest path around the loop
      const n = this.n, want = p * n, base = this.target;
      const d = mod(want - base + n / 2, n) - n / 2;
      this.setFrame(base + d, immediate);
    } else this.setFrame(p * (this.n - 1), immediate);
  }
  /** animate the target linearly-eased to progress p over `ms` (used for click-to-phase / chips) */
  animateTo(p, ms = 900) {
    const from = this.target, to = this.o.loop ? from + (mod(p * this.n - from + this.n / 2, this.n) - this.n / 2) : p * (this.n - 1);
    const t0 = performance.now();
    this._anim = { from, to, t0, ms: REDUCED ? 1 : ms };
    this.lastInteract = t0; this.kick();
  }

  kick() {
    if (this.raf || !this.visible) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this._tick(t));
  }

  _tick(now) {
    this.raf = 0;
    const dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    let active = false;

    if (this._anim) {
      const a = this._anim, k = clamp((now - a.t0) / a.ms, 0, 1), e = k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.target = a.from + (a.to - a.from) * e; active = true;
      if (k >= 1) this._anim = null;
    }
    if (this.vel) {
      this.target = this._clampT(this.target + this.vel * dt);
      this.vel *= Math.exp(-dt * 3.2);
      if (Math.abs(this.vel) < 0.3) this.vel = 0;
      active = true;
    }
    if (this.auto && !this._dragging && !this._anim && now - this.lastInteract > this.auto.idle) {
      this.target = this._clampT(this.target + this.auto.fps * this.auto.dir * dt);
      if (!this.o.loop && (this.target <= 0 || this.target >= this.n - 1)) this.auto.dir *= -1;
      active = true;
    } else if (this.auto && !this._dragging) active = true; // keep ticking so autoplay resumes after idle

    // at rest, settle on a whole frame so a still image never shows a two-frame blend (no ghosting)
    const idleIn = !this._anim && !this.vel && !this._dragging && !(this.auto && now - this.lastInteract > this.auto.idle);
    if (this.o.settle && idleIn && Math.abs(Math.round(this.target) - this.target) > 1e-3) {
      if (now - (this._tSet || 0) > 160) this.target = this._clampT(Math.round(this.target));
      active = true;
    }
    const diff = this.target - this.cur;
    if (Math.abs(diff) > 0.001) {
      this.cur += diff * (1 - Math.exp(-this.o.smoothing * dt));
      if (Math.abs(this.target - this.cur) < 0.004) this.cur = this.target;
      this.dirty = true; active = true;
    }
    if (this._hiOn) this._hiMove();
    if (this.dirty) { this.draw(); this.dirty = false; }
    const p = this.progress;
    if (Math.abs(p - this._lastEmit) > 1e-5) { this._lastEmit = p; this.emit('progress', { progress: p, frame: this.o.loop ? mod(this.cur, this.n) : this.cur, frames: this.n }); }
    if (active && this.visible) this.raf = requestAnimationFrame((t) => this._tick(t));
  }

  _find(i, dir) {
    // nearest loaded frame from integer index i stepping in dir (unwrapped indices for loops)
    const n = this.n;
    for (let k = 0; k < n; k++) {
      const j = i + k * dir;
      if (!this.o.loop && (j < 0 || j >= n)) return null;
      const q = this.o.loop ? mod(j, n) : j;
      const im = this.hi[q] || this.imgs[q];
      if (im) return { j, im };
    }
    return null;
  }

  draw() {
    const { ctx } = this, W = this.canvas.width, H = this.canvas.height;
    if (!this.n) return;
    const i0 = Math.floor(this.cur);
    let A = this._find(i0, -1), B = this._find(i0 + 1, +1);
    if (!A && !B) { ctx.fillStyle = this.o.background; ctx.fillRect(0, 0, W, H); return; }
    if (!A) { A = B; B = null; }
    const { s, ox, oy } = this.cover(), d = this.dpr;
    const dw = this.iw * s * d, dh = this.ih * s * d, dx = ox * d, dy = oy * d;
    ctx.globalAlpha = 1;
    ctx.drawImage(A.im, dx, dy, dw, dh);
    if (B && B.im !== A.im) {
      const f = clamp((this.cur - A.j) / (B.j - A.j), 0, 1);
      if (f > 0.002) { ctx.globalAlpha = f; ctx.drawImage(B.im, dx, dy, dw, dh); ctx.globalAlpha = 1; }
    }
    if (!this._ready) { this._ready = true; this.emit('ready', {}); }
  }

  // ---------- drive modes ----------
  /** scroll-linked: progress = how far the (tall) track has scrolled past the viewport */
  bindScroll(track, { map = (p) => p } = {}) {
    const read = () => {
      const r = track.getBoundingClientRect();
      const span = Math.max(1, track.offsetHeight - innerHeight);
      const p = clamp(-r.top / span, 0, 1);
      this.scrollProgress = p;
      this.setProgress(map(p));
    };
    addEventListener('scroll', read, { passive: true });
    addEventListener('resize', read);
    this._unbind.push(() => { removeEventListener('scroll', read); removeEventListener('resize', read); });
    read(); this.cur = this.target;
    return this;
  }

  /** drag: horizontal pointer drag with inertia; wraps for loops. `fpp` = frames per pixel (auto if omitted). */
  bindDrag(el, { fpp, invert = false, keyboard = true } = {}) {
    let lx = 0, lt = 0, v = 0, id = null, moved = 0;
    const per = () => (fpp ?? (this.n * (this.o.loop ? 1 : 1)) / Math.max(320, el.clientWidth * (this.o.loop ? 1.1 : 1))) * (invert ? -1 : 1);
    const down = (e) => {
      if (e.button !== undefined && e.button > 0) return;
      id = e.pointerId; lx = e.clientX; lt = performance.now(); v = 0; moved = 0;
      this._dragging = true; this.vel = 0; this._anim = null; this.lastInteract = lt;
      el.setPointerCapture?.(id); el.classList.add('dragging');
      this.emit('dragstart', {});
    };
    const move = (e) => {
      if (e.pointerId !== id) return;
      const now = performance.now(), dx = e.clientX - lx, dtt = Math.max(1, now - lt);
      lx = e.clientX; lt = now; moved += Math.abs(dx);
      const df = -dx * per();
      this.target = this._clampT(this.target + df); this._tSet = now;
      v = v * 0.7 + (df / dtt * 1000) * 0.3;
      this.lastInteract = now; this.dirty = true; this.kick();
    };
    const up = (e) => {
      if (e.pointerId !== id) return;
      id = null; this._dragging = false; el.classList.remove('dragging');
      if (!REDUCED && performance.now() - lt < 80) this.vel = clamp(v, -this.n * 2, this.n * 2);
      this.lastInteract = performance.now(); this.kick();
      this.emit('dragend', { moved });
    };
    const key = (e) => {
      const step = e.shiftKey ? 10 : 2;
      if (e.key === 'ArrowLeft') { this.setFrame(this.target - step * (invert ? -1 : 1)); }
      else if (e.key === 'ArrowRight') { this.setFrame(this.target + step * (invert ? -1 : 1)); }
      else if (e.key === 'Home' && !this.o.loop) this.setFrame(0);
      else if (e.key === 'End' && !this.o.loop) this.setFrame(this.n - 1);
      else return;
      e.preventDefault(); this.lastInteract = performance.now();
    };
    el.style.touchAction = 'pan-y';
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    if (keyboard) el.addEventListener('keydown', key);
    this._unbind.push(() => { el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); el.removeEventListener('keydown', key); });
    return this;
  }

  /** range input <-> progress, two-way */
  bindRange(input) {
    const max = () => +input.max || 1, min = () => +input.min || 0;
    let tIn = -1e9;
    const onInput = () => { tIn = this.lastInteract = performance.now(); this._anim = null; this.setProgress((+input.value - min()) / (max() - min())); };
    input.addEventListener('input', onInput);
    // reflect other drive sources (drag, animateTo) back into the slider, but never fight the user
    this.on('progress', (e) => { if (!this._rangeActive && performance.now() - tIn > 700) input.value = String(min() + e.detail.progress * (max() - min())); });
    input.addEventListener('pointerdown', () => { this._rangeActive = true; });
    input.addEventListener('pointerup', () => { this._rangeActive = false; });
    this._unbind.push(() => input.removeEventListener('input', onInput));
    return this;
  }

  /** autoplay loop (frames per second); pauses on interaction and resumes after `idle` ms */
  autoplay({ fps = 24, idle = 2500, dir = 1 } = {}) {
    if (REDUCED) return this;
    this.auto = { fps, idle, dir };
    this.lastInteract = -1e9; this.kick();
    return this;
  }
  stopAutoplay() { this.auto = null; }

  destroy() {
    cancelAnimationFrame(this.raf); this._ro.disconnect(); this._ioVis.disconnect(); this._ioPre?.disconnect();
    this._unbind.forEach((f) => f());
  }
}
