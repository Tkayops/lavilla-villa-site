// LAVILLA site — wires the render sequences (story / build / orbit / daynight / masterplan / pool / stills) and the page UI.
import { SeqPlayer, loadImage, connectionAllowsHi } from './seqplayer.js?v=4k1';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const fmtUSD = (n) => '$' + Math.round(n).toLocaleString('ru-RU');
const pad2 = (n) => String(n).padStart(2, '0');

/* ======================================================================================
   Shot resolution — real render if present, otherwise automatic fallback to story frames
   ====================================================================================== */
const SEQ = 'assets/seq';
const frameUrl = (shot, i, ext = 'webp') => `${SEQ}/${shot}/f_${String(i).padStart(4, '0')}.${ext}`;
const range = (a, b) => { const out = []; const s = a <= b ? 1 : -1; for (let i = a; s > 0 ? i <= b : i >= b; i += s) out.push(i); return out; };

const SHOTS = {
  story:    { expected: 360, probeFloor: 180, probe: true },   // meta.json optional: frame count is probed
  build:    { expected: 240, fallback: range(56, 92) },                         // teardown re-assembling = "house builds itself"
  orbit:    { expected: 120, fallback: [...range(1, 24), ...range(23, 2)] },    // fly-in arc, ping-ponged so it loops seamlessly
  daynight: { expected: 120, fallback: range(1, 8) },                           // exterior, graded in CSS (see grade())
  masterplan: { expected: 120, fallback: range(49, 1) },                        // wide frontal → closer 3/4 (no top-down in story)
  pool:     { expected: 120, fallback: range(176, 210) },                       // dolly in over the twin pools, warmed in CSS
};
const STILLS = [
  { key: 'living',  name: 'Гостиная',   fb: 127 },
  { key: 'kitchen', name: 'Кухня',      fb: 141 },
  { key: 'dining',  name: 'Столовая',   fb: 133 },
  { key: 'terrace', name: 'Терраса',    fb: 169 },
  { key: 'aerial',  name: 'Вид сверху', fb: 25 },
];

async function getJSON(url) {
  try { const r = await fetch(url, { cache: 'no-cache' }); return r.ok ? await r.json() : null; } catch { return null; }
}
async function exists(url) {
  try { const r = await fetch(url, { method: 'HEAD', cache: 'no-cache' }); return r.ok; } catch { return false; }
}
/** highest contiguous frame number present (HEAD probes; checks the known floor first to keep 404s minimal) */
async function probeCount(shot, max, floor = 1) {
  if (!(await exists(frameUrl(shot, 1)))) return 0;
  let lo = 1, hi = max + 1;
  if (floor > 1) {
    if (!(await exists(frameUrl(shot, floor)))) hi = floor;
    else if (!(await exists(frameUrl(shot, floor + 1)))) return floor;
    else lo = floor + 1;
  }
  if (hi > max && await exists(frameUrl(shot, max))) return max;
  hi = Math.min(hi, max);
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (await exists(frameUrl(shot, m))) lo = m; else hi = m; }
  return lo;
}
async function resolveShot(name) {
  const cfg = SHOTS[name];
  const meta = await getJSON(`${SEQ}/${name}/meta.json`);
  if (meta && meta.frames > 0) {
    const ext = meta.ext || 'webp';
    return { name, real: true, meta, urls: range(1, meta.frames).map((i) => frameUrl(name, i, ext)) };
  }
  const n = cfg.probe ? await probeCount(name, cfg.expected, cfg.probeFloor || 1) : 0;
  if (n > 0) return { name, real: true, meta: null, urls: range(1, n).map((i) => frameUrl(name, i)) };
  const fb = cfg.fallback || range(1, 180);
  console.info(`[LAVILLA] shot "${name}": no render yet → placeholder from story frames (${fb.length} frames)`);
  return { name, real: false, meta: null, urls: fb.map((i) => frameUrl('story', i)) };
}
/* 4K tier: same filenames under assets/seq4k/<shot>/ + meta.json (width 3840). Probed only for real renders
   whose 1080p frame count is known, and only when this display could ever need it (the player then decides
   per canvas size / connection — see the 4K comment in seqplayer.js). ?tier=4k | ?tier=1080 forces it for QA. */
const SEQ4K = 'assets/seq4k';
const HI_MIN_PX = 2200;
const TIER = new URLSearchParams(location.search).get('tier');
async function attachHiRes(player, shot) {
  if (!shot.real || TIER === '1080') return;
  if (TIER !== '4k') {
    if (!connectionAllowsHi()) return;
    if (Math.max(screen.width || 0, innerWidth) * (devicePixelRatio || 1) <= HI_MIN_PX) return;
  }
  const meta = await getJSON(`${SEQ4K}/${shot.name}/meta.json`);
  if (!meta || +meta.frames !== shot.urls.length) return;
  const ext = meta.ext || 'webp';
  if (TIER === '4k') player.o.hiForce = true;
  player.o.hiMinPx = HI_MIN_PX;
  player.setHiRes(range(1, meta.frames).map((i) => `${SEQ4K}/${shot.name}/f_${String(i).padStart(4, '0')}.${ext}`));
}
/** create a sequence player for a resolved shot and hook up the optional 4K tier */
function makePlayer(canvas, shot, opts = {}) {
  const p = new SeqPlayer(canvas, Object.assign({ urls: shot.urls }, opts));
  p.on('tier', (e) => { canvas.dataset.tier = e.detail.tier; });
  canvas.dataset.tier = p.tier;
  canvas.dataset.shot = shot.real ? shot.name : `${shot.name}:fallback`;
  attachHiRes(p, shot).catch(() => {});
  return p;
}

const stillCache = new Map();
function stillUrl(key) {
  if (!stillCache.has(key)) {
    const s = STILLS.find((x) => x.key === key);
    stillCache.set(key, loadImage(`${SEQ}/stills/${key}.webp`).then((im) => (im ? im.src : frameUrl('story', s.fb))));
  }
  return stillCache.get(key);
}

function scrollToTrack(track, p) {
  const top = track.getBoundingClientRect().top + scrollY;
  const span = Math.max(0, track.offsetHeight - innerHeight);
  scrollTo({ top: top + clamp(p, 0, 1) * span, behavior: REDUCED ? 'auto' : 'smooth' });
}

/* ======================================================================================
   Loader
   ====================================================================================== */
const loader = $('#loader'), lbar = $('#lbar'), lpct = $('#lpct');
let loaderDone = false;
const finishLoader = () => { if (loaderDone) return; loaderDone = true; lbar.style.transform = 'scaleX(1)'; lpct.textContent = '100%'; setTimeout(() => loader.classList.add('done'), 250); };
setTimeout(finishLoader, 8000); // never trap the visitor

/* ======================================================================================
   HERO — story sequence
   ====================================================================================== */
const heroTrack = $('#top');
const heroOv = $('#heroOv'), hint = $('#hint'), hdr = $('#hdr');
const caps = $$('#top .cap').map((el) => ({ el, a: +el.dataset.a, b: +el.dataset.b }));
const CHAPTERS = [
  { name: 'Вилла', a: 0, b: .12, go: 0 },
  { name: 'Слои', a: .12, b: .52, go: .2 },
  { name: 'Вход', a: .52, b: .62, go: .555 },
  { name: 'Гостиная', a: .62, b: .74, go: .67 },
  { name: 'Кухня', a: .74, b: .84, go: .79 },
  { name: 'Лестница', a: .84, b: .91, go: .87 },
  { name: 'Закат', a: .91, b: 1.01, go: .97 },
];
const rail = $('#rail'), railOl = $('#rail ol'), railBar = $('#rail .bar i');
const railBtns = CHAPTERS.map((c, i) => {
  const li = document.createElement('li'), b = document.createElement('button');
  b.type = 'button'; b.textContent = `${pad2(i + 1)} ${c.name}`; b.setAttribute('aria-label', `Глава ${i + 1}: ${c.name}`);
  b.onclick = () => scrollToTrack(heroTrack, c.go);
  li.appendChild(b); railOl.appendChild(li); return b;
});

let labels = null, lblEls = [], pStory = null, heroP = 0;

function updateHero(p) {
  heroP = p;
  const o = 1 - ss(.015, .075, p);
  heroOv.style.opacity = o;
  heroOv.style.transform = `translateY(${(1 - o) * -40}px)`;
  heroOv.style.pointerEvents = o < .2 ? 'none' : '';
  hint.style.opacity = 1 - ss(0, .02, p);
  rail.style.opacity = innerWidth < 700 ? 1 - o : 1;
  for (const c of caps) {
    const k = Math.min(ss(c.a, c.a + .025, p), 1 - ss(c.b - .025, c.b, p));
    c.el.style.opacity = k;
    c.el.style.transform = `translateY(${(1 - k) * 22}px)`;
  }
  CHAPTERS.forEach((c, i) => railBtns[i].classList.toggle('on', p >= c.a && p < c.b));
  railBar.style.height = (p * 100).toFixed(2) + '%';
  // teardown labels (normalized image coords per frame → cover-fit transform)
  if (labels && pStory) {
    const F = labels.frames, f = p * (F.length - 1), i0 = Math.floor(f), i1 = Math.min(F.length - 1, i0 + 1), t = f - i0;
    const narrow = innerWidth < 700;
    lblEls.forEach((el, k) => {
      const A = F[i0][k], B = F[i1][k];
      let x = lerp(A[0], B[0], t), y = lerp(A[1], B[1], t), op = lerp(A[2], B[2], t);
      const pt = pStory.project(x, y);
      if (!pt.inside) op = 0;
      if (narrow && op > 0 && (pt.x < 8 || pt.x > pStory.cw - 8)) op = 0;
      if (op < .01) { if (el._v) { el.style.opacity = 0; el._v = false; } return; }
      el._v = true;
      const flip = pt.x > pStory.cw * (narrow ? .5 : .6);
      el.classList.toggle('flip', flip);
      el.style.opacity = op.toFixed(3);
      el.style.transform = `translate3d(${pt.x.toFixed(1)}px,${pt.y.toFixed(1)}px,0) translate(${flip ? '-100%' : '0'},-50%)`;
    });
  }
}

function updateHeader() {
  const r = heroTrack.getBoundingClientRect();
  hdr.classList.toggle('solid', r.bottom < innerHeight + 2 || $('#nav').classList.contains('open'));
}
addEventListener('scroll', updateHeader, { passive: true });

async function initHero() {
  const [story, L] = await Promise.all([resolveShot('story'), getJSON(`${SEQ}/story/labels.json`)]);
  labels = L && Array.isArray(L.frames) && L.frames.length ? L : null;
  if (labels) {
    const host = $('#labels');
    lblEls = labels.names.map(([num, name, desc]) => {
      const el = document.createElement('div'); el.className = 'lbl';
      el.innerHTML = `<i class="dot"></i><i class="ln"></i><div class="tx"><b><em>${num}</em>${name}</b><span>${desc}</span></div>`;
      host.appendChild(el); return el;
    });
  }
  pStory = makePlayer($('#cvStory'), story, { preload: 'now', concurrency: 6 });
  pStory.on('progress', (e) => updateHero(e.detail.progress));
  pStory.on('resize', () => updateHero(heroP));
  const coarse = Math.ceil(story.urls.length / 16) + 1;
  pStory.on('load', (e) => {
    if (loaderDone) return;
    const k = Math.min(1, e.detail.loaded / coarse);
    lbar.style.transform = `scaleX(${k})`; lpct.textContent = Math.round(k * 100) + '%';
    if (k >= 1) finishLoader();
  });
  pStory.bindScroll(heroTrack);
  updateHero(pStory.progress);
}

/* ======================================================================================
   BUILD — construction sequence pinned with phases
   ====================================================================================== */
const DEFAULT_PHASES = [
  { name: 'Подготовка участка', desc: 'Геодезия, расчистка, временные дороги и ограждение', from: 0, to: .1 },
  { name: 'Фундамент и цоколь', desc: 'Буронабивные сваи, монолитная плита, гидроизоляция', from: .1, to: .24 },
  { name: 'Каркас и остекление', desc: 'Монолитные колонны первого этажа и раздвижные порталы', from: .24, to: .4 },
  { name: 'Межэтажное перекрытие', desc: 'Монолитная плита с тиковым подшивом', from: .4, to: .52 },
  { name: 'Второй этаж', desc: 'Мастер-спальня и балкон-сад по всему фасаду', from: .52, to: .64 },
  { name: 'Тиковые ламели', desc: 'Солнцезащита и приватность второго этажа', from: .64, to: .76 },
  { name: 'Кровля', desc: 'Вынос 2 м, тиковый подшив, скрытый водосток', from: .76, to: .88 },
  { name: 'Благоустройство', desc: 'Бассейн, тропический сад, дорожки и подсветка', from: .88, to: 1 },
];
const PHASE_INFO = [
  { weeks: 2, note: 'Контроль: геодезист и геолог' },
  { weeks: 5, note: 'Бетон B25, лабораторные испытания' },
  { weeks: 7, note: 'Остекление Low-E, порталы 3,4 м' },
  { weeks: 3, note: 'Монолит + тик, выдержка 28 дней' },
  { weeks: 6, note: 'Инженерия закладывается параллельно' },
  { weeks: 3, note: 'Тик сорта A, пропитка маслом' },
  { weeks: 4, note: 'Гидроизоляция под сезон дождей' },
  { weeks: 6, note: 'Растения из собственного питомника' },
];
const BUILD_HOLD = .92; // last 8% of the track holds the finished house

async function initBuild() {
  const shot = await resolveShot('build');
  const raw = (shot.meta && Array.isArray(shot.meta.phases) && shot.meta.phases.length) ? shot.meta.phases : DEFAULT_PHASES;
  const phases = raw.map((ph, i) => ({
    name: ph.name, desc: ph.desc || '', from: +ph.from, to: +ph.to,
    weeks: +(ph.weeks || PHASE_INFO[i]?.weeks || 4), note: ph.note || PHASE_INFO[i]?.note || '',
  }));
  const totalW = phases.reduce((s, p) => s + p.weeks, 0);
  const track = $('#build');
  const list = $('#phases'), dots = $('#bdots');
  $('#bTot').textContent = pad2(phases.length);
  const go = (ph) => scrollToTrack(track, (ph.from + Math.min(.03, (ph.to - ph.from) * .35)) * BUILD_HOLD);
  const items = phases.map((ph, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<button type="button"><span class="n">${pad2(i + 1)}</span><span class="t">${ph.name}</span><span class="w">${ph.weeks} нед.</span><span class="d">${ph.desc}${ph.note ? `<em>${ph.note}</em>` : ''}</span></button><i class="pb"></i>`;
    li.querySelector('button').onclick = () => go(ph);
    list.appendChild(li);
    const d = document.createElement('button'); d.type = 'button'; d.setAttribute('role', 'tab'); d.setAttribute('aria-label', `${i + 1}. ${ph.name}`);
    d.onclick = () => go(ph); dots.appendChild(d);
    return { li, pb: li.querySelector('.pb'), dot: d };
  });
  const p = makePlayer($('#cvBuild'), shot, { smoothing: 8 });
  let active = -1;
  p.on('progress', (e) => {
    const pr = e.detail.progress;
    let idx = phases.findIndex((ph) => pr >= ph.from && pr < ph.to);
    if (idx < 0) idx = pr >= 1 ? phases.length - 1 : 0;
    const ph = phases[idx], within = clamp((pr - ph.from) / Math.max(1e-6, ph.to - ph.from), 0, 1);
    if (idx !== active) {
      active = idx;
      items.forEach((it, k) => { it.li.classList.toggle('on', k === idx); it.dot.classList.toggle('on', k === idx); it.dot.classList.toggle('done', k < idx); it.dot.setAttribute('aria-selected', k === idx); });
      $('#bNum').textContent = pad2(idx + 1); $('#bName').textContent = ph.name;
      const li = items[idx].li; if (list.scrollHeight > list.clientHeight) list.scrollTo({ top: li.offsetTop - list.clientHeight / 2, behavior: REDUCED ? 'auto' : 'smooth' });
    }
    items.forEach((it, k) => { it.pb.style.transform = `scaleX(${k < idx ? 1 : k === idx ? within : 0})`; });
    const wk = phases.slice(0, idx).reduce((s, q) => s + q.weeks, 0) + within * ph.weeks;
    $('#bWeek').textContent = `Неделя ${Math.max(1, Math.ceil(wk))} из ${totalW}`;
    $('#bBar').style.transform = `scaleX(${pr})`;
  });
  p.bindScroll(track, { map: (s) => Math.min(1, s / BUILD_HOLD) });
}

/* ======================================================================================
   ORBIT — drag-to-rotate turntable with inertia + idle autoplay
   ====================================================================================== */
async function initOrbit() {
  const shot = await resolveShot('orbit');
  const cv = $('#cvOrbit'), hintEl = $('#orbitHint'), degEl = $('#orbitDeg'), needle = $('#orbitNeedle'), play = $('#orbitPlay');
  const p = makePlayer(cv, shot, { loop: true, smoothing: 12 });
  p.bindDrag(cv);
  const AUTO = { fps: shot.real ? 15 : 9, idle: 2200 };
  p.autoplay(AUTO);
  p.on('progress', (e) => {
    const deg = Math.round(e.detail.progress * 360) % 360;
    degEl.textContent = deg + '°';
    needle.setAttribute('transform', `rotate(${-deg} 32 32)`);
    cv.setAttribute('aria-valuenow', deg);
  });
  p.on('dragstart', () => { hintEl.style.opacity = 0; });
  const step = (d) => { p.animateTo(p.progress + d, 700); hintEl.style.opacity = 0; };
  $('#orbitPrev').onclick = () => step(-1 / 8);
  $('#orbitNext').onclick = () => step(1 / 8);
  let on = !REDUCED;
  const sync = () => { play.textContent = on ? '❚❚' : '▶'; play.setAttribute('aria-pressed', on); play.setAttribute('aria-label', on ? 'Пауза автоповорота' : 'Включить автоповорот'); };
  play.onclick = () => { on = !on; on ? p.autoplay(AUTO) : p.stopAutoplay(); if (on) p.lastInteract = 0; sync(); };
  sync();
}

/* ======================================================================================
   DAY & NIGHT — slider / drag
   ====================================================================================== */
const TIME_KEYS = [[0, 6.5], [.34, 12], [.68, 18], [1, 21.5]];
const hoursAt = (p) => { for (let i = 1; i < TIME_KEYS.length; i++) { const [a, ha] = TIME_KEYS[i - 1], [b, hb] = TIME_KEYS[i]; if (p <= b) return lerp(ha, hb, (p - a) / (b - a)); } return 21.5; };
const fmtH = (h) => `${pad2(Math.floor(h))}:${pad2(Math.floor((h % 1) * 60 / 5) * 5)}`;
const moodAt = (p) => (p < .17 ? 0 : p < .51 ? 1 : p < .85 ? 2 : 3);
const MOODS = ['Утро', 'Полдень', 'Золотой час', 'Ночь'];
// placeholder grading (only while the real daynight render is missing)
const GRADE = [
  { p: 0,   tint: [255, 226, 196], to: .32, glow: [255, 200, 150], go: .06, br: 1.02, sa: .92 },
  { p: .34, tint: [255, 255, 255], to: 0,   glow: [255, 255, 255], go: 0,   br: 1.06, sa: 1.06 },
  { p: .68, tint: [255, 150, 80],  to: .5,  glow: [255, 140, 60],  go: .14, br: 1.0,  sa: 1.15 },
  { p: 1,   tint: [24, 36, 82],    to: .86, glow: [255, 170, 80],  go: .55, br: .8,   sa: .75 },
];
function grade(p) {
  let i = 1; while (i < GRADE.length - 1 && p > GRADE[i].p) i++;
  const A = GRADE[i - 1], B = GRADE[i], t = clamp((p - A.p) / (B.p - A.p), 0, 1);
  const mix = (a, b) => a.map((v, k) => Math.round(lerp(v, b[k], t)));
  return { tint: mix(A.tint, B.tint), to: lerp(A.to, B.to, t), glow: mix(A.glow, B.glow), go: lerp(A.go, B.go, t), br: lerp(A.br, B.br, t), sa: lerp(A.sa, B.sa, t), night: t * (i === 3 ? 1 : 0) };
}

async function initDayNight() {
  const shot = await resolveShot('daynight');
  const cv = $('#cvDay'), rangeEl = $('#dnRange'), timeEl = $('#dnTime'), labelEl = $('#dnLabel'), sun = $('#dnSun');
  const chips = $$('#dnChips .chip'), tint = $('#dnTint'), glow = $('#dnGlow');
  const p = makePlayer(cv, shot, { smoothing: 9, settle: false }); // fixed camera: blends = light transitions
  p.bindRange(rangeEl).bindDrag(cv, { keyboard: false });
  chips.forEach((c) => c.onclick = () => p.animateTo(+c.dataset.p, 1100));
  let lastMood = -1;
  p.on('progress', (e) => {
    const pr = e.detail.progress, h = hoursAt(pr), m = moodAt(pr);
    timeEl.textContent = fmtH(h);
    if (m !== lastMood) { lastMood = m; labelEl.textContent = MOODS[m]; chips.forEach((c, k) => c.classList.toggle('on', k === m)); }
    rangeEl.setAttribute('aria-valuetext', `${fmtH(h)}, ${MOODS[m].toLowerCase()}`);
    const t = clamp((h - 6) / (19 - 6), 0, 1), ang = Math.PI * (1 - t);
    if (h <= 19) { sun.setAttribute('cx', (70 + 62 * Math.cos(ang)).toFixed(1)); sun.setAttribute('cy', (70 - 62 * Math.sin(ang)).toFixed(1)); sun.setAttribute('fill', h > 16.5 ? '#f2a25c' : '#f4d9a6'); sun.setAttribute('r', 6); }
    else { sun.setAttribute('cx', 112); sun.setAttribute('cy', 22); sun.setAttribute('fill', '#dfe6f5'); sun.setAttribute('r', 5); }
    if (!shot.real) {
      const g = grade(pr);
      tint.style.background = `rgb(${g.tint})`; tint.style.opacity = g.to.toFixed(3);
      glow.style.background = `radial-gradient(ellipse 38% 30% at 50% 56%, rgba(${g.glow},.9), rgba(${g.glow},0) 70%)`; glow.style.opacity = g.go.toFixed(3);
      cv.style.filter = `brightness(${g.br.toFixed(3)}) saturate(${g.sa.toFixed(3)})`;
    }
  });
}

/* ======================================================================================
   INTERIORS — stills with hotspots
   ====================================================================================== */
async function initInteriors() {
  const hot = (await getJSON(`${SEQ}/stills/hotspots.json`)) || {};
  const img = $('#stImg'), layer = $('#hsLayer'), card = $('#hcard'), stage = $('#stage'), thumbs = $('#thumbs');
  let cur = -1, openBtn = null, busy = Promise.resolve();
  const tabs = STILLS.map((s, i) => {
    const b = document.createElement('button');
    b.className = 'thumb'; b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-label', s.name);
    b.innerHTML = `<img alt="" loading="lazy"><span>${s.name}</span>`;
    stillUrl(s.key).then((u) => { b.querySelector('img').src = u; });
    b.onclick = () => show(i);
    thumbs.appendChild(b); return b;
  });
  const closeCard = () => { card.classList.remove('on'); if (openBtn) openBtn.setAttribute('aria-expanded', 'false'); openBtn = null; };
  const openCard = (btn, h) => {
    if (openBtn === btn) { closeCard(); return; }
    closeCard(); openBtn = btn; btn.setAttribute('aria-expanded', 'true');
    $('#hcTitle').textContent = h.title; $('#hcText').textContent = h.text;
    const W = stage.clientWidth, H = stage.clientHeight, cw = Math.min(300, W * .7), chh = card.offsetHeight || 120;
    let x = h.x * W + 26, y = h.y * H - 30;
    if (x + cw > W - 12) x = h.x * W - 26 - cw;
    x = clamp(x, 12, W - cw - 12); y = clamp(y, 12, H - chh - 12);
    card.style.left = x + 'px'; card.style.top = y + 'px';
    card.classList.add('on');
  };
  $('#hcX').onclick = () => { const b = openBtn; closeCard(); b?.focus(); };
  stage.addEventListener('click', (e) => { if (e.target === img || e.target === layer) closeCard(); });
  function show(i) {
    i = (i + STILLS.length) % STILLS.length;
    if (i === cur) return;
    cur = i; const s = STILLS[i];
    closeCard();
    tabs.forEach((t, k) => { t.setAttribute('aria-selected', k === i); t.tabIndex = k === i ? 0 : -1; });
    $('#stIdx').textContent = `${pad2(i + 1)} / ${pad2(STILLS.length)}`; $('#stName').textContent = s.name;
    busy = busy.then(async () => {
      const u = await stillUrl(s.key);
      if (cur !== i) return;
      if (img.getAttribute('src')) { img.classList.add('out'); await new Promise((r) => setTimeout(r, REDUCED ? 0 : 320)); }
      img.src = u; img.alt = `Интерьер виллы LAVILLA — ${s.name.toLowerCase()}`;
      await Promise.race([img.decode().catch(() => {}), new Promise((r) => setTimeout(r, 700))]);
      img.classList.remove('out');
      layer.innerHTML = '';
      (hot[s.key] || []).forEach((h, k) => {
        const b = document.createElement('button');
        b.className = 'hs'; b.type = 'button'; b.textContent = '+';
        b.style.left = (h.x * 100) + '%'; b.style.top = (h.y * 100) + '%';
        b.setAttribute('aria-label', `${k + 1}. ${h.title}`); b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-controls', 'hcard');
        b.style.animationDelay = (k * .2) + 's';
        b.onclick = (e) => { e.stopPropagation(); openCard(b, h); };
        layer.appendChild(b);
      });
    });
  }
  $('#stPrev').onclick = () => show(cur - 1);
  $('#stNext').onclick = () => show(cur + 1);
  $('#gal').addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openBtn) { const b = openBtn; closeCard(); b.focus(); return; }
    if (e.target.matches('input,textarea,select')) return;
    if (e.key === 'ArrowLeft') { show(cur - 1); if (e.target.closest('#thumbs')) tabs[cur].focus(); e.preventDefault(); }
    if (e.key === 'ArrowRight') { show(cur + 1); if (e.target.closest('#thumbs')) tabs[cur].focus(); e.preventDefault(); }
  });
  // swipe on touch
  let sx = null;
  stage.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse' && !e.target.closest('button')) sx = e.clientX; });
  stage.addEventListener('pointerup', (e) => { if (sx !== null && Math.abs(e.clientX - sx) > 50) show(cur + (e.clientX < sx ? 1 : -1)); sx = null; });
  show(0);
  // project cards use the same stills
  $$('img[data-still]').forEach((im) => stillUrl(im.dataset.still).then((u) => { im.src = u; }));
}

/* ======================================================================================
   MASTERPLAN — crane move: top-down site plan → 3/4 aerial, legend pinned to the plan frames
   meta.json → "legend": [{ "x", "y", "label", "desc"? }] in normalized coords of frame 1 (top-down);
   optional "legendFade": [from, to] progress over which the legend fades out (default .16 → .34)
   ====================================================================================== */
const PLAN_LEGEND_PLACEHOLDER = [ // positioned on the fallback's first frame (story f_0049, frontal wide shot)
  { x: .47, y: .52, label: 'Вилла', desc: '140 м², два этажа' },
  { x: .30, y: .79, label: 'Бассейны', desc: 'две чаши 4 × 8 м' },
  { x: .48, y: .93, label: 'Дорожка', desc: 'камень, подсветка' },
  { x: .14, y: .86, label: 'Сад', desc: 'тропический, автополив' },
  { x: .86, y: .25, label: 'Буфер джунглей', desc: 'сохранённые деревья, 8–12 м' },
];
async function initMasterplan() {
  const shot = await resolveShot('masterplan');
  const raw = shot.meta && Array.isArray(shot.meta.legend) && shot.meta.legend.length ? shot.meta.legend : PLAN_LEGEND_PLACEHOLDER;
  const legend = raw.map((l) => ({ x: +l.x, y: +l.y, label: String(l.label || ''), desc: l.desc ? String(l.desc) : '' }));
  const [fa, fb] = Array.isArray(shot.meta?.legendFade) ? shot.meta.legendFade.map(Number) : [.16, .34];
  const track = $('#masterplan'), pinsEl = $('#mpPins'), list = $('#mpLegend'), grid = $('#mpGrid');
  const viewEl = $('#mpView'), bar = $('#mpBar');
  const pins = legend.map((l, i) => {
    const el = document.createElement('div'); el.className = 'mpin';
    el.innerHTML = `<i>${i + 1}</i><span>${l.label}</span>`;
    pinsEl.appendChild(el);
    const li = document.createElement('li');
    li.innerHTML = `<button type="button"><i>${i + 1}</i><b>${l.label}</b>${l.desc ? `<span>${l.desc}</span>` : ''}</button>`;
    const btn = li.querySelector('button');
    const hl = (on) => { el.classList.toggle('hl', on); li.classList.toggle('hl', on); };
    btn.onmouseenter = btn.onfocus = () => hl(true);
    btn.onmouseleave = btn.onblur = () => hl(false);
    btn.onclick = () => { if (p.progress > fa) scrollToTrack(track, 0); hl(true); setTimeout(() => hl(false), 1600); };
    list.appendChild(li);
    return { el, l };
  });
  const p = makePlayer($('#cvPlan'), shot, { smoothing: 8 });
  let prog = 0;
  const place = () => {
    const k = 1 - ss(fa, fb, prog);
    grid.style.opacity = (k * .55).toFixed(3);
    list.parentElement.classList.toggle('dim', k < .5);
    for (const { el, l } of pins) {
      const pt = p.project(l.x, l.y);
      const op = pt.inside ? k : 0;
      if (op < .01) { if (el._v !== false) { el.style.opacity = 0; el._v = false; } continue; }
      el._v = true;
      if (innerWidth < 700) pt.x = clamp(pt.x, 16, p.cw - 16); // keep edge pins whole on phones
      el.classList.toggle('flip', pt.x > p.cw * .62);
      el.style.opacity = op.toFixed(3);
      el.style.transform = `translate3d(${pt.x.toFixed(1)}px,${pt.y.toFixed(1)}px,0) translate(${el.classList.contains('flip') ? '-100%' : '0'},-50%)`;
    }
  };
  p.on('progress', (e) => {
    prog = e.detail.progress;
    viewEl.textContent = prog < (fa + fb) / 2 ? 'Вид сверху' : prog < .8 ? 'Подъём камеры' : 'Аэровид 3/4';
    bar.style.transform = `scaleX(${prog.toFixed(4)})`;
    place();
  });
  p.on('resize', place);
  p.on('ready', place);
  p.bindScroll(track);
}

/* ======================================================================================
   POOL — golden-hour dolly along the twin pools, scroll-linked with three captions
   ====================================================================================== */
async function initPool() {
  const shot = await resolveShot('pool');
  const track = $('#pool'), cv = $('#cvPool'), title = $('#poolTitle'), tint = $('#poolTint');
  const caps = $$('#pool .cap').map((el) => ({ el, a: +el.dataset.a, b: +el.dataset.b }));
  const steps = $$('#poolSteps button'), fill = $('#poolSteps .bar i');
  if (!shot.real) track.classList.add('placeholder'); // warm CSS grade stands in for the golden-hour render
  steps.forEach((b, i) => { b.onclick = () => scrollToTrack(track, caps[i].a + .04); });
  const p = makePlayer(cv, shot, { smoothing: 8 });
  p.on('progress', (e) => {
    const pr = e.detail.progress;
    const o = 1 - ss(.05, .11, pr);
    title.style.opacity = o.toFixed(3);
    title.style.transform = `translateY(${((1 - o) * -30).toFixed(1)}px)`;
    let on = -1;
    caps.forEach((c, i) => {
      const k = Math.min(ss(c.a, c.a + .04, pr), 1 - ss(c.b - .04, c.b, pr));
      c.el.style.opacity = k.toFixed(3);
      c.el.style.transform = `translateY(${((1 - k) * 22).toFixed(1)}px)`;
      if (pr >= c.a && pr < c.b) on = i;
    });
    steps.forEach((b, i) => { b.classList.toggle('on', i === on); b.setAttribute('aria-current', i === on ? 'step' : 'false'); });
    fill.style.transform = `scaleX(${pr.toFixed(4)})`;
    if (!shot.real) tint.style.opacity = (.42 + .3 * pr).toFixed(3); // sun sinks as the camera moves
  });
  p.bindScroll(track);
}

/* ======================================================================================
   MATERIALS — material wall: hover/click a tile → large view + spec card
   stills: assets/seq/stills/<key>.webp; until rendered, a cropped story frame (fb / pos / zoom)
   ====================================================================================== */
const MATERIALS = [
  { key: 'louvres', name: 'Тиковые ламели', fb: 188, pos: '62% 26%', zoom: 2.1,
    text: 'Вертикальные ламели второго этажа: тень в полдень, приватность спален и вид на джунгли сквозь фасад.',
    spec: { 'Материал': 'Тик сорта A, сечение 40 × 90 мм, масляная пропитка', 'Происхождение': 'Центральная Ява, сертифицированные плантации', 'Гарантия': '10 лет на геометрию и крепёж' } },
  { key: 'soffit', name: 'Тиковый подшив', fb: 307, pos: '40% 10%', zoom: 1.5,
    text: 'Подшив кровли и потолков из тиковой рейки со скрытой линейной подсветкой и вентиляционным зазором.',
    spec: { 'Материал': 'Тиковая рейка 20 мм по алюминиевой обрешётке', 'Происхождение': 'Джепара, Ява — столярный цех партнёра', 'Гарантия': '10 лет, обслуживание маслом раз в 2 года' } },
  { key: 'stone', name: 'Натуральный камень', fb: 210, pos: '50% 97%', zoom: 2.6,
    text: 'Настил террасы и бортов бассейнов: не скользит, не нагревается на солнце и не боится хлора.',
    spec: { 'Материал': 'Андезит, термообработанная поверхность R11', 'Происхождение': 'Карьеры Карангасема, Бали', 'Гарантия': '15 лет на основание и швы' } },
  { key: 'glass', name: 'Панорамное остекление', fb: 355, pos: '50% 45%', zoom: 1.25,
    text: 'Раздвижные порталы высотой до 3,4 м: сад и бассейн становятся частью гостиной.',
    spec: { 'Материал': 'Стеклопакет Low-E, закалённый триплекс 6 + 6 мм, профиль с терморазрывом', 'Происхождение': 'Стекло — Европа, сборка порталов — Сурабая', 'Гарантия': '10 лет на герметичность пакетов' } },
];
function materialSrc(m) {
  if (!m._src) m._src = loadImage(`${SEQ}/stills/${m.key}.webp`).then((im) => (im ? { url: im.src, real: true } : { url: frameUrl('story', m.fb), real: false }));
  return m._src;
}
const applyCrop = (img, m, real) => {
  img.style.objectPosition = real ? '50% 50%' : m.pos;
  img.style.transformOrigin = real ? '50% 50%' : m.pos;
  img.style.setProperty('--z', real ? 1 : m.zoom);
};
function initMaterials() {
  const sec = $('#materials'), wall = $('#matWall'), view = $('#matView');
  const layers = $$('#matView img'), nameEl = $('#msName'), textEl = $('#msText'), dl = $('#msSpec'), idxEl = $('#msIdx');
  let sel = -1, shown = -1, front = 0, token = 0;
  const tiles = MATERIALS.map((m, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'mtile'; b.setAttribute('role', 'tab'); b.id = `mt-${m.key}`;
    b.setAttribute('aria-selected', 'false'); b.tabIndex = i ? -1 : 0;
    b.setAttribute('aria-controls', 'matPanel');
    b.innerHTML = `<span class="im"><img alt="" loading="lazy"></span><span class="nm"><em>${pad2(i + 1)}</em>${m.name}</span>`;
    b.onclick = () => select(i);
    b.onpointerenter = (e) => { if (e.pointerType === 'mouse') show(i); };
    wall.appendChild(b);
    return b;
  });
  wall.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && sel >= 0) show(sel); });
  wall.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    e.preventDefault(); select((Math.max(0, sel) + d + MATERIALS.length) % MATERIALS.length); tiles[sel].focus();
  });
  function select(i) {
    sel = i;
    tiles.forEach((t, k) => { t.setAttribute('aria-selected', k === i); t.tabIndex = k === i ? 0 : -1; });
    $('#matPanel').setAttribute('aria-labelledby', tiles[i].id);
    show(i);
  }
  async function show(i) {
    if (i === shown) return;
    shown = i; const m = MATERIALS[i], my = ++token;
    tiles.forEach((t, k) => t.classList.toggle('pv', k === i));
    idxEl.textContent = `${pad2(i + 1)} / ${pad2(MATERIALS.length)}`;
    nameEl.textContent = m.name; textEl.textContent = m.text;
    dl.innerHTML = Object.entries(m.spec).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    const src = await materialSrc(m);
    if (my !== token) return;
    const next = layers[1 - front];
    next.src = src.url; next.alt = `${m.name} — фрагмент рендера виллы`;
    applyCrop(next, m, src.real);
    await Promise.race([next.decode().catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
    if (my !== token) return;
    next.classList.add('on'); layers[front].classList.remove('on'); front = 1 - front;
    view.classList.toggle('fallback', !src.real);
  }
  // load stills only when the section is close (keeps the first paint light)
  const io = new IntersectionObserver((es) => {
    if (!es.some((e) => e.isIntersecting)) return;
    io.disconnect();
    MATERIALS.forEach((m, i) => materialSrc(m).then((src) => { const im = tiles[i].querySelector('img'); im.src = src.url; applyCrop(im, m, src.real); }));
    if (sel < 0) select(0);
  }, { rootMargin: '120% 0px' });
  io.observe(sec);
}

/* ======================================================================================
   COST CALCULATOR (demo numbers)
   ====================================================================================== */
function initCost() {
  const st = { floors: 2, finish: 1, pool: 1, land: 1 };
  const RATE = [720, 980, 1350], FLOOR_K = { 1: 1, 2: 1.06, 3: 1.14 }, POOL = [0, 22000, 38000], LAND = [6000, 18000, 35000];
  const COLORS = ['#a8774a', '#c79a6b', '#7d8f78', '#5f7f8c', '#8aa36d', '#d8cbb3'];
  const NAMES = ['Конструктив и коробка', 'Инженерия', 'Отделка и интерьер', 'Бассейн', 'Ландшафт', 'Проект и разрешения'];
  const area = $('#cArea');
  const stack = $('#cStack'), legend = $('#cLegend'), gantt = $('#cGantt');
  NAMES.forEach((n, i) => {
    const s = document.createElement('i'); s.style.background = COLORS[i]; stack.appendChild(s);
    const d = document.createElement('div'); d.style.setProperty('--c', COLORS[i]); d.innerHTML = `<span>${n}</span><b>$0</b>`; legend.appendChild(d);
  });
  const G = ['Проект и PBG', 'Коробка', 'Инженерия', 'Отделка', 'Бассейн и сад'];
  G.forEach((n) => { const d = document.createElement('div'); d.innerHTML = `<span>${n}</span><i></i>`; gantt.appendChild(d); });
  $$('#cost .seg').forEach((seg) => seg.querySelectorAll('button').forEach((b) => b.onclick = () => {
    seg.querySelectorAll('button').forEach((x) => x.classList.remove('on')); b.classList.add('on');
    st[seg.dataset.k] = +b.dataset.v; calc();
  }));
  area.oninput = calc;
  function calc() {
    const a = +area.value, r = RATE[st.finish], fk = FLOOR_K[st.floors];
    $('#cAreaV').textContent = a + ' м²';
    const parts = [a * r * .45 * fk, a * r * .18, a * r * .37, POOL[st.pool], LAND[st.land] + (st.land ? a * 25 : 0)];
    const sub = parts.reduce((s, v) => s + v, 0);
    parts.push(sub * .07);
    const total = parts.reduce((s, v) => s + v, 0);
    $('#cTotal').textContent = fmtUSD(total);
    $('#cRange').textContent = `${fmtUSD(total * .92)} – ${fmtUSD(total * 1.08)}`;
    $('#cPerM').textContent = fmtUSD(total / a);
    [...stack.children].forEach((s, i) => { s.style.flexGrow = Math.max(0.0001, parts[i]); s.style.flexBasis = '0'; s.style.display = parts[i] ? '' : 'none'; });
    [...legend.children].forEach((d, i) => { d.querySelector('b').textContent = fmtUSD(parts[i]); d.style.opacity = parts[i] ? 1 : .4; });
    // schedule (months)
    const design = 2.5, shell = 2.5 + a / 70 + (st.floors - 1) * 1.1, mep = 1 + a / 160, fin = 1.5 + a / 120 + st.finish * .8, outdoor = (st.pool ? 1.2 : 0) + st.land * .5 + .5;
    const segs = [[0, design], [design, shell], [design + shell * .55, mep], [design + shell, fin], [design + shell + fin * .45, outdoor]];
    const months = Math.ceil(Math.max(...segs.map(([s, d]) => s + d)));
    $('#cMonths').textContent = months;
    [...gantt.children].forEach((d, i) => { const [s, dur] = segs[i], it = d.querySelector('i'); it.style.marginLeft = (s / months * 100) + '%'; it.style.width = (dur / months * 100) + '%'; });
  }
  calc();
}

/* ======================================================================================
   YIELD CALCULATOR (ported from legacy)
   ====================================================================================== */
function initYield() {
  const seg = $$('#seg button'), rate = $('#rate'), occ = $('#occ'), bars = $('#bars');
  const SEASON = [.78, .72, .8, .86, .9, 1.05, 1.18, 1.2, 1.02, .92, .88, 1.1];
  SEASON.forEach(() => bars.appendChild(document.createElement('i')));
  let price = 215000;
  function calc() {
    const r = +rate.value, o = +occ.value / 100;
    $('#rateV').textContent = '$' + r;
    $('#occV').textContent = Math.round(o * 100) + '%';
    const gross = r * 365 * o, net = gross * .62;
    $('#gross').textContent = fmtUSD(gross);
    $('#net').textContent = fmtUSD(net);
    $('#price').textContent = fmtUSD(price);
    $('#roi').textContent = (net / price * 100).toFixed(1).replace('.', ',') + '%';
    $('#payback').textContent = (price / net).toFixed(1).replace('.', ',');
    const max = Math.max(...SEASON);
    [...bars.children].forEach((b, i) => b.style.height = Math.min(100, SEASON[i] / max * o * 118) + '%');
  }
  seg.forEach((b) => b.onclick = () => {
    seg.forEach((x) => x.classList.remove('on')); b.classList.add('on');
    price = +b.dataset.price; rate.value = b.dataset.rate; calc();
  });
  rate.oninput = occ.oninput = calc; calc();
}

/* ======================================================================================
   REVIEWS carousel
   ====================================================================================== */
function initReviews() {
  const slides = $$('#revSlides blockquote'), cnt = $('#revCnt'), box = $('.rev');
  let i = 0, hold = false;
  const show = (k) => { i = (k + slides.length) % slides.length; slides.forEach((s, j) => s.classList.toggle('on', j === i)); cnt.textContent = `${i + 1} / ${slides.length}`; };
  $('#revPrev').onclick = () => show(i - 1);
  $('#revNext').onclick = () => show(i + 1);
  box.addEventListener('pointerenter', () => hold = true); box.addEventListener('pointerleave', () => hold = false);
  box.addEventListener('focusin', () => hold = true); box.addEventListener('focusout', () => hold = false);
  if (!REDUCED) setInterval(() => { if (!hold && !document.hidden) show(i + 1); }, 7000);
}

/* ======================================================================================
   Page chrome: nav, reveal, counters, timeline, form
   ====================================================================================== */
function initChrome() {
  const nav = $('#nav'), burger = $('#burger');
  burger.onclick = () => { const o = nav.classList.toggle('open'); burger.setAttribute('aria-expanded', o); updateHeader(); };
  $$('#nav a').forEach((a) => a.addEventListener('click', () => { nav.classList.remove('open'); burger.setAttribute('aria-expanded', 'false'); updateHeader(); }));

  // active section
  const map = [['build', 'build'], ['projects', 'projects'], ['daynight', 'projects'], ['masterplan', 'masterplan'], ['pool', 'masterplan'], ['interiors', 'interiors'], ['materials', 'materials'], ['services', 'services'], ['process', 'services'], ['cost', 'cost'], ['yield', 'yield'], ['reviews', 'yield'], ['contacts', 'contacts']]
    .map(([id, href]) => [document.getElementById(id), $(`#nav a[href="#${href}"]`)]);
  const links = $$('#nav a');
  const active = () => {
    let cur = null;
    for (const [el, a] of map) if (el.getBoundingClientRect().top < innerHeight * .4) cur = a;
    links.forEach((a) => { const on = a === cur; a.classList.toggle('on', on); on ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current'); });
  };
  addEventListener('scroll', active, { passive: true }); active();

  // reveal + counters
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    e.target.classList.add('in');
    e.target.querySelectorAll('[data-count]').forEach((el) => {
      const end = +el.dataset.count, suf = el.dataset.suf || '', t0 = performance.now();
      if (REDUCED) { el.textContent = end + suf; return; }
      const step = (t) => { const k = Math.min(1, (t - t0) / 1400); el.textContent = Math.round(end * (1 - Math.pow(1 - k, 3))) + suf; if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
    io.unobserve(e.target);
  }), { threshold: .15 });
  $$('.rv').forEach((el) => io.observe(el));

  // process timeline progress
  const tl = $('#tl'), line = $('#tlLine'), steps = $$('#tl li');
  const tlUpd = () => {
    const r = tl.getBoundingClientRect();
    const p = clamp((innerHeight * .8 - r.top) / (r.height + innerHeight * .3), 0, 1);
    line.style.transform = innerWidth <= 700 ? `scaleY(${p})` : `scaleX(${p})`;
    steps.forEach((s, i) => s.classList.toggle('on', p >= i / (steps.length - 1) - .001));
  };
  addEventListener('scroll', tlUpd, { passive: true }); addEventListener('resize', tlUpd); tlUpd();

  // project cards → contact form
  $$('.card').forEach((c) => {
    const pick = () => {
      $$('.card').forEach((x) => x.classList.remove('sel')); c.classList.add('sel');
      const sel = $('#fType'); [...sel.options].forEach((o) => { if (o.text === c.dataset.type) sel.value = o.value; });
      $('#fMsg').value = `Интересует ${c.querySelector('h3').textContent}`;
      $('#contacts').scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth' });
    };
    c.querySelector('.go').onclick = pick;
  });

  // form (front-end only)
  $('#form').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    if (!f.checkValidity()) { f.reportValidity(); return; }
    $('#ok').style.display = 'block';
    f.querySelector('button[type=submit]').style.display = 'none';
  };
  updateHeader();
}

/* ====================================================================================== */
initChrome();
initCost();
initYield();
initMaterials();
initReviews();
Promise.all([
  initHero().catch((e) => { console.error(e); finishLoader(); }),
  initBuild().catch(console.error),
  initOrbit().catch(console.error),
  initDayNight().catch(console.error),
  initMasterplan().catch(console.error),
  initPool().catch(console.error),
  initInteriors().catch(console.error),
]);
