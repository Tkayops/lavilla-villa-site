// Scroll-scrubbed playback of the Blender/Cycles render (assets/seq/f_0001.webp …).
// Drives the same overlays as the live 3D: captions, stage list, teardown labels and header state.
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export async function runSequence({ frames, dir = 'assets/seq/story', ext = 'webp', labelsUrl = 'assets/seq/story/labels.json' }) {
  const glCanvas = document.getElementById('gl');
  const canvas = document.createElement('canvas');
  canvas.id = 'seq'; canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:0;display:block';
  glCanvas.replaceWith(canvas);
  const ctx = canvas.getContext('2d');
  const story = document.getElementById('story'), photo = document.getElementById('photo'), hdr = document.getElementById('hdr');
  const shade = document.getElementById('shade'), stagesEl = document.getElementById('stages'), labelsEl = document.getElementById('labels');
  const caps = [...document.querySelectorAll('.cap')].map(el => ({ el, a: +el.dataset.a, b: +el.dataset.b }));
  const stages = [...document.querySelectorAll('#stages div')].map(el => ({ el, a: +el.dataset.a, b: +el.dataset.b }));

  // teardown labels pre-projected per frame by the manifest export
  let L = null;
  try { L = await (await fetch(labelsUrl)).json(); } catch { /* labels are optional */ }
  const lblEls = (L?.names || []).map(([num, name, desc]) => {
    const el = document.createElement('div'); el.className = 'lbl';
    el.innerHTML = `<i class="dot"></i><i class="ln"></i><div class="tx"><b><em>${num}</em>${name}</b><span>${desc}</span></div>`;
    labelsEl.appendChild(el); return el;
  });

  // load frames coarse-to-fine so scrubbing works before everything has arrived
  const imgs = new Array(frames).fill(null);
  const order = [];
  for (const step of [16, 8, 4, 2, 1]) for (let i = 0; i < frames; i += step) if (!order.includes(i)) order.push(i);
  const load = (i) => new Promise(res => {
    const im = new Image(); im.decoding = 'async';
    im.onload = () => { imgs[i] = im; res(); }; im.onerror = () => res();
    im.src = `${dir}/f_${String(i + 1).padStart(4, '0')}.${ext}`;
  });
  await load(0);
  document.getElementById('loader')?.classList.add('done');
  (async () => { const q = order.slice(1); const workers = Array.from({ length: 6 }, async () => { while (q.length) await load(q.shift()); }); await Promise.all(workers); })();
  const nearest = (i) => { for (let d = 0; d < frames; d++) { if (imgs[i - d]) return imgs[i - d]; if (imgs[i + d]) return imgs[i + d]; } return null; };

  let target = 0, cur = 0, visible = true, drawn = -1, cover = { s: 1, ox: 0, oy: 0, w: 1920, h: 1080 };
  const readScroll = () => {
    const r = story.getBoundingClientRect();
    target = Math.min(1, Math.max(0, -r.top / (story.offsetHeight - innerHeight)));
    visible = r.bottom > 0;
    hdr.classList.toggle('solid', r.bottom < innerHeight * .5);
    hdr.classList.toggle('hide', photo.getBoundingClientRect().bottom > 80);
  };
  const resize = () => {
    const dpr = Math.min(devicePixelRatio, 2);
    canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr; drawn = -1;
  };
  addEventListener('scroll', readScroll, { passive: true }); addEventListener('resize', resize);
  resize(); readScroll(); cur = target;

  const frame = () => {
    cur += (target - cur) * .12;
    if (Math.abs(target - cur) < 1e-4) cur = target;
    const fi = Math.round(cur * (frames - 1));
    const im = nearest(fi);
    if (visible && im && (fi !== drawn || im !== imgs[drawn])) {
      const s = Math.max(canvas.width / im.width, canvas.height / im.height);
      const w = im.width * s, h = im.height * s, ox = (canvas.width - w) / 2, oy = (canvas.height - h) / 2;
      ctx.drawImage(im, ox, oy, w, h); drawn = imgs[fi] ? fi : -1;
      const k = canvas.width / innerWidth; cover = { s, ox: ox / k, oy: oy / k, w: w / k, h: h / k };
    }
    // overlays (same timings as the live 3D)
    shade.style.opacity = visible ? 1 : 0;
    for (const c of caps) {
      const o = ss(c.a, c.a + .025, cur) * (1 - ss(c.b - .025, c.b, cur));
      c.el.style.opacity = visible ? o : 0; c.el.style.transform = `translateY(${(1 - o) * 24}px)`;
    }
    stagesEl.style.opacity = ss(.02, .06, cur) * (visible ? 1 : 0);
    for (const s of stages) s.el.classList.toggle('on', cur >= s.a && cur < s.b);
    if (L) {
      const row = L.frames[fi] || [];
      lblEls.forEach((el, i) => {
        const [x, y, o] = row[i] || [0, 0, 0];
        el.style.opacity = visible ? o : 0;
        el.style.transform = `translate(${cover.ox + x * cover.w - 5}px,${cover.oy + y * cover.h - 5}px)`;
      });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
