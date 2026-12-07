/* Portfolio site logic. Texts, cases and images come from data/content.js, which is edited in /admin. */
(() => {
'use strict';
const Model = window.SiteModel;
const $ = s => document.querySelector(s);
const mod = (a, n) => ((a % n) + n) % n;
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const REDUCE = matchMedia('(prefers-reduced-motion:reduce)').matches;
const PREVIEW = new URLSearchParams(location.search).has('preview') && window.parent !== window;   // opened inside the editor

/* ---------- content ---------- */
let C, PROJECTS, HOME, N, M = 0;      // HOME = cases shown on the home ring, N = how many, M = cards in the ring
let PENDING = {};                      // editor preview only: image path -> local blob URL of a not yet published image
function load(data) {
  C = Model.normalize(data);
  PROJECTS = C.projects;
  HOME = PROJECTS.filter(p => p.home);
  if (!HOME.length) HOME = PROJECTS.slice();
  N = HOME.length;
}
const RAW = JSON.stringify(window.SITE_CONTENT || {});
load(window.SITE_CONTENT || {});

/* Only https links and plain e-mail addresses become links. */
const href = u => {
  u = String(u || '').trim();
  if (/^https:\/\/[^\s"'<>]+$/i.test(u)) return u;
  return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(u) ? 'mailto:' + u : '';
};
/* Images: files from /uploads (added in the editor) or full https addresses. */
const img = v => {
  v = String(v || '').trim();
  if (PENDING[v]) return PENDING[v];
  return /^uploads\/[A-Za-z0-9._-]+$/.test(v) || /^https:\/\/[^\s"'<>]+$/i.test(v) ? v : '';
};
const col = (c, d) => /^#[0-9a-f]{3,8}$/i.test(String(c || '')) ? c : d;

/* ---------- covers: the uploaded image, or a drawn placeholder while there is none ---------- */
function art(k, c) {
  if (k === 0) return `<circle cx="352" cy="118" r="78" fill="${c}"/><circle cx="246" cy="64" r="18" fill="none" stroke="${c}" stroke-width="2.5"/>`;
  if (k === 1) return [0, 1, 2, 3, 4, 5].map(i => `<rect x="${230 + i * 42}" y="-60" width="20" height="300" fill="${c}" transform="rotate(22 340 110)"/>`).join('');
  if (k === 2) return Array.from({ length: 15 }, (_, i) => `<circle cx="${250 + (i % 5) * 46}" cy="${52 + Math.floor(i / 5) * 50}" r="${6 + (i * 7 % 5) * 3.4}" fill="${c}"/>`).join('');
  if (k === 3) return `<path d="M286 198V112a68 68 0 0 1 136 0v86z" fill="${c}"/>`;
  return Array.from({ length: 14 }, (_, i) => `<rect x="350" y="34" width="4" height="62" fill="${c}" transform="rotate(${i * 360 / 14} 352 116)"/>`).join('') + `<circle cx="352" cy="116" r="16" fill="${c}"/>`;
}
function cover(p, k = 0, image, attrs = 'class="cover"', lazy = false) {
  const src = img(image);
  if (src) return `<div ${attrs}><img src="${esc(src)}" alt="${esc(p.name)}"${lazy ? ' loading="lazy"' : ''} decoding="async" draggable="false"></div>`;
  const pb = col(p.bg, '#d9d9d9'), pi = col(p.ink, '#101011'), v = k % 3;
  const bg = v === 0 ? pb : v === 1 ? pi : '#19191b', ink = v === 0 ? pi : pb;
  return `<div ${attrs}><svg viewBox="0 0 480 270" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${esc(p.name)}">
  <rect width="480" height="270" fill="${bg}"/>${art(((p.art | 0) + k) % 5, ink)}
  <text x="24" y="38" fill="${ink}" font-family="Switzer,sans-serif" font-size="13">${esc(p.cat)}${p.year ? ', ' + esc(p.year) : ''}</text>
  <text x="22" y="244" fill="${ink}" font-family="Switzer,sans-serif" font-weight="600" font-size="42" letter-spacing="-1.8">${esc(p.name)}</text></svg></div>`;
}

/* ---------- headline letters that push apart under the cursor ---------- */
function split(el) {
  const t = el.textContent;
  el.setAttribute('aria-label', t);
  el.innerHTML = t.split(' ').map(w => `<span class="w" aria-hidden="true">${[...w].map(c => `<span class="ch">${esc(c)}</span>`).join('')}</span>`).join(' ');
}
let spreadEl = null;
function spread(el, x) {
  if (spreadEl && spreadEl !== el) spreadEl.querySelectorAll('.ch').forEach(c => { c.style.transform = ''; c._x = 0; });
  spreadEl = el;
  if (!el) return;
  el.querySelectorAll('.ch').forEach(c => {
    const r = c.getBoundingClientRect(), cx = r.left + r.width / 2 - (c._x || 0), dx = cx - x, rad = Math.max(160, r.height * 1.6);
    const f = Math.max(0, 1 - Math.abs(dx) / rad), push = (dx / rad) * f * r.height * .9;
    c._x = push;
    c.style.transform = `translateX(${push}px) scale(${1 + f * f * .35},${1 + f * f * .12})`;
  });
}

/* ---------- home: vertical half-ring of covers ---------- */
const ring = $('#ring');
const STEP = .5;
let cards = [], W, H, cw, ch, ax, cy, RR, pos = 0, target = 0, active = -1;
function buildRing() {
  ring.innerHTML = '';
  cards = [];
  M = N ? N * Math.max(3, Math.ceil(14 / N)) : 0;      // repeat the cases so the ring never shows a gap
  for (let i = 0; i < M; i++) {
    const p = HOME[i % N], a = document.createElement('a');
    a.className = 'card';
    a.href = '#case-' + p.slug;
    a.draggable = false;
    a.dataset.cur = 'Open';
    a.setAttribute('aria-label', 'Open project ' + p.name);
    if (i >= N) a.tabIndex = -1;
    a.innerHTML = cover(p, 0, p.cover);
    ring.appendChild(a);
    cards.push(a);
  }
  active = -1;
}
function measure() {
  W = ring.clientWidth; H = ring.clientHeight;
  if (!W) return;
  const m = W < 800;
  cw = m ? Math.min(W * .64, H * .5) : Math.min(W * .24, H * .48, 440);
  ch = cw / 1.8;
  ax = m ? W * .58 : W * .62;
  cy = m ? H * .56 : H * .52;
  RR = ch * 2.1;
  cards.forEach(c => { c.style.width = cw + 'px'; c.style.height = ch + 'px'; });
  const cap = $('#cap');
  cap.style.left = (ax + cw / 2 + 34) + 'px';
  cap.style.top = cy + 'px';
  cap.style.width = Math.max(120, W - (ax + cw / 2 + 34) - 24) + 'px';
}
function setCap(i) {
  const p = HOME[i], cap = $('#cap');
  cap.classList.add('swap');
  setTimeout(() => {
    $('#capName').textContent = p.name;
    $('#capCat').textContent = p.cat;
    cap.classList.remove('swap');
  }, active < 0 ? 0 : 320);
}
function drawRing() {
  if (!N) return;
  pos += (target - pos) * .06;
  const a = mod(Math.round(pos), N);
  if (a !== active) { setCap(a); active = a; }
  cards.forEach((c, i) => {
    let d = mod(i - pos, M);
    if (d > M / 2) d -= M;
    const ang = d * STEP, ad = Math.abs(d);
    if (Math.abs(ang) > 2.5) { c.style.visibility = 'hidden'; return; }
    c.style.visibility = 'visible';
    c.style.zIndex = 10 - Math.round(ad * 2);
    const far = Math.max(0, ad - .15);
    c.style.opacity = Math.max(0, Math.min(1, 4.6 - ad));
    c.style.filter = far < .02 ? 'none' : `blur(${Math.min(20, far * 6).toFixed(1)}px) brightness(${Math.max(.18, 1 - far * .3).toFixed(2)}) saturate(1.25)`;
    c.style.transform = `translate(${ax - RR * (1 - Math.cos(ang)) - cw / 2}px,${cy + RR * Math.sin(ang) - ch / 2}px) scale(${1 + .06 * Math.max(0, 1 - ad)})`;
  });
}
let down = null, snapT;
ring.addEventListener('pointerdown', e => { down = { y: e.clientY, t: target, moved: false, card: e.target.closest('.card') }; ring.setPointerCapture(e.pointerId); });
ring.addEventListener('pointermove', e => {
  if (!down) return;
  const dy = e.clientY - down.y;
  if (Math.abs(dy) > 6) down.moved = true;
  target = down.t - dy / (RR * .48);
});
const up = () => {
  if (!down) return;
  const d = down; down = null;
  if (!d.moved && d.card) { location.hash = d.card.getAttribute('href'); return; }
  target = Math.round(target + (target - pos) * 1.2);
};
ring.addEventListener('pointerup', up);
ring.addEventListener('pointercancel', up);
ring.addEventListener('click', e => { if (e.detail !== 0) e.preventDefault(); });
$('#home').addEventListener('wheel', e => {
  e.preventDefault();
  target += e.deltaY / 420;
  clearTimeout(snapT);
  snapT = setTimeout(() => { target = Math.round(target); }, 160);
}, { passive: false });
addEventListener('keydown', e => {
  if (!$('#home').classList.contains('active')) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') target = Math.round(target) + 1;
  if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') target = Math.round(target) - 1;
});
addEventListener('resize', measure);

/* ---------- everything that is filled in from the content ---------- */
function renderWork() {
  $('#workCount').textContent = PROJECTS.length + ' selected projects';
  $('#bento').innerHTML = PROJECTS.map((p, i) => `<a class="tile rv" style="--i:${Math.min(i, 8) + 1}" href="#case-${p.slug}" data-cur="Open">${cover(p, 0, p.cover, 'class="cover"', i > 3)}
    <div class="meta"><b>${esc(p.name)}</b><span>${esc(p.cat)}</span></div></a>`).join('') +
    `<a class="tile cta rv${PROJECTS.length % 2 ? '' : ' wide'}" style="--i:${Math.min(PROJECTS.length, 8) + 1}" href="#contact"><span class="lbl">Open slot</span><h2>Your project could be next →</h2></a>`;
}
function renderStatic() {
  document.title = C.name ? C.name + (C.role ? ', ' + C.role : '') : 'Portfolio';
  $('#cName').textContent = C.name;
  $('#cRole').textContent = C.role;
  $('#cCity').textContent = C.city;
  $('#cHello').textContent = C.hello;
  const ll = $('#loadLbl');
  if (ll) ll.textContent = C.name ? C.name + ', selected work' : 'Selected work';
  $('#abTitle').textContent = C.aboutTitle;
  $('#abText').textContent = C.aboutText;
  $('#abStats').innerHTML = C.stats.map(x => `<div><b>${esc(x.n)}</b><span class="lbl">${esc(x.l)}</span></div>`).join('');
  $('#tl').innerHTML = C.experience.map(x => `<div><span>${esc(x.years)}</span><b>${esc(x.title)}</b><span>${esc(x.place)}</span></div>`).join('');
  $('#svc').innerHTML = C.services.map(x => {
    const p = PROJECTS.find(q => q.slug === x.case);
    return p ? `<a href="#case-${p.slug}" data-peek="${p.slug}"><b>${esc(x.title)}</b><span>${esc(x.sub)}</span></a>`
             : `<div><b>${esc(x.title)}</b><span>${esc(x.sub)}</span></div>`;
  }).join('');
  $('#flips').innerHTML = C.reviews.map(r => `<button class="flip" type="button" aria-pressed="false" data-cur="Flip"><div class="in">
    <div class="face"><span class="lbl">Review</span><h3>${esc(r.project)}</h3><span class="lbl">Click to read</span></div>
    <div class="face back"><p>${esc(r.text)}</p><span class="lbl">${esc(r.author)}</span></div></div></button>`).join('');
  $('#plans').innerHTML = C.plans.map((p, i) => `<div class="plan${i % 2 ? ' hot' : ''}"><span class="lbl">${esc(p.label)}</span><h3>${esc(p.title)}</h3>
    <div class="price">${esc(p.price)} <small>${esc(p.note)}</small></div><ul>${p.points.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
    <a class="btn" href="#contact" data-mag>${esc(p.button)}</a></div>`).join('');
  const p1 = $('#pill1'), p2 = $('#pill2'), h1 = href(C.pillUrl), h2 = href(C.email);
  p1.textContent = C.pillText;
  h1 ? p1.setAttribute('href', h1) : p1.removeAttribute('href');
  p1.hidden = !C.pillText;
  p2.textContent = C.email;
  h2 ? p2.setAttribute('href', h2) : p2.removeAttribute('href');
  p2.hidden = !C.email;
  $('#links').innerHTML = C.contacts.map(x => {
    const h = href(x.url), ext = h.startsWith('https');
    return `<a ${h ? `href="${esc(h)}"` : ''}${ext ? ' target="_blank" rel="noopener"' : ''}><span class="lbl">${esc(x.label)}</span><b>${esc(x.text)}</b><i>→</i></a>`;
  }).join('');
}
$('#flips').addEventListener('click', e => {
  const f = e.target.closest('.flip');
  if (f) f.setAttribute('aria-pressed', f.classList.toggle('on'));
});

function renderCase(slug) {
  if (!PROJECTS.length) return;
  let i = PROJECTS.findIndex(p => p.slug === slug);
  if (i < 0) i = 0;
  const p = PROJECTS[i], n = PROJECTS[(i + 1) % PROJECTS.length], lk = href(p.link);
  const row = (label, html, k) => html ? `<div class="row rv" style="--i:${k}"><span class="lbl">${label}</span>${html}</div>` : '';
  const ul = a => a.length ? `<ul>${a.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  $('#info').innerHTML = `<span class="lbl rv">${esc(p.cat)}</span>
   <h1 class="rv" style="--i:1" data-spread>${esc(p.name)}</h1>
   ${p.about ? `<div class="rv" style="--i:2"><span class="lbl">About the project</span><p style="margin-top:8px;white-space:pre-line">${esc(p.about)}</p></div>` : ''}
   ${row('What was done', ul(p.done), 3)}${row('My role', p.role ? `<p>${esc(p.role)}</p>` : '', 4)}${row('Year', p.year ? `<p>${esc(p.year)}</p>` : '', 5)}${row('Team', ul(p.team), 6)}
   ${lk.startsWith('https') ? `<a class="btn rv" style="--i:7" href="${esc(lk)}" target="_blank" rel="noopener" data-mag>${esc(p.linkLabel || 'View the full case')} →</a>` : ''}`;
  const shots = p.shots.length ? p.shots : (img(p.cover) ? [p.cover] : [null, null, null, null, null, null]);
  $('#shots').innerHTML = shots.map((s, k) => cover(p, k, s, `class="cover rv${k % 3 === 0 ? ' wide' : ''}" style="--i:${Math.min(k, 6) + 2}"`, k > 1)).join('');
  $('#next').href = '#case-' + n.slug;
  $('#next').innerHTML = `<div><span class="lbl">Next project</span><h2 data-spread>${esc(n.name)}</h2></div>${cover(n, 0, n.cover, 'class="cover"', true)}`;
  document.querySelectorAll('#case [data-spread]').forEach(split);
}

let current = null, busy = false, lenis = null;
function applyContent() {
  renderStatic();
  buildRing();
  renderWork();
  if (current && current.startsWith('case-')) renderCase(current.slice(5));
  measure();
}

/* ---------- pages: soft fade between views, smooth scroll inside them ---------- */
function apply(h) {
  let id = h;
  if (h.startsWith('case-')) { renderCase(h.slice(5)); id = 'case'; }
  let v = document.getElementById(id);
  if (!v || !v.classList.contains('view')) { id = 'home'; v = $('#home'); }
  document.querySelectorAll('.view').forEach(x => x.classList.remove('active', 'out'));
  void v.offsetWidth;
  v.classList.add('active');
  v.scrollTop = 0;
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === (id === 'case' ? 'work' : id)));
  if (lenis) { lenis.destroy(); lenis = null; }
  const inner = v.querySelector('.inner');
  if (inner && window.Lenis && !REDUCE) {
    try { lenis = new Lenis({ wrapper: v, content: inner, lerp: .075, wheelMultiplier: .9 }); } catch (e) { lenis = null; }
  }
  current = h;
  if (id === 'home') measure();
}
function route() {
  const h = location.hash.slice(1) || 'home';
  if (h === current) return;
  if (current === null || REDUCE) { apply(h); return; }
  if (busy) return;
  busy = true;
  const old = document.querySelector('.view.active');
  if (old) old.classList.add('out');
  setTimeout(() => { apply(location.hash.slice(1) || 'home'); busy = false; route(); }, 520);
}
addEventListener('hashchange', route);

/* ---------- cursor, magnetic buttons, spreading text, case preview on services ---------- */
const cur = $('#cur');
let mx = innerWidth / 2, my = innerHeight / 2, px = mx, py = my, mag = null;
const FINE = matchMedia('(hover:hover) and (pointer:fine)').matches && !REDUCE;
if (FINE) document.documentElement.classList.add('cc');
document.addEventListener('pointermove', e => {
  if (e.pointerType === 'touch') return;
  mx = e.clientX; my = e.clientY;
  const t = e.target.closest ? e.target : document.body;
  const pk = FINE && t.closest('[data-peek]'), peek = $('#peek');
  if (pk) {
    if (peek.dataset.p !== pk.dataset.peek) {
      peek.dataset.p = pk.dataset.peek;
      const p = PROJECTS.find(x => x.slug === pk.dataset.peek);
      peek.innerHTML = p ? cover(p, 0, p.cover) : '';
    }
    requestAnimationFrame(() => peek.classList.add('on'));
  } else peek.classList.remove('on');
  const l = t.closest('[data-cur]');
  if (pk) cur.dataset.s = 'hide';
  else if (l) { cur.dataset.s = 'label'; $('#curT').textContent = l.dataset.cur; }
  else cur.dataset.s = t.closest('a,button') ? 'link' : t.closest('.ring') ? 'drag' : '';
  if (!FINE) return;
  const m = t.closest('[data-mag]');
  if (mag && mag !== m) { mag.style.transform = ''; mag._x = mag._y = 0; }
  mag = m;
  if (m) {
    const r = m.getBoundingClientRect();
    const dx = (mx - (r.left + r.width / 2 - (m._x || 0))) * .38, dy = (my - (r.top + r.height / 2 - (m._y || 0))) * .38;
    m._x = dx; m._y = dy;
    m.style.transform = `translate(${dx}px,${dy}px)`;
  }
  spread(t.closest('[data-spread]'), mx);
});

function frame(t) {
  requestAnimationFrame(frame);
  px += (mx - px) * .16; py += (my - py) * .16;
  cur.style.transform = $('#peek').style.transform = `translate(${px}px,${py}px)`;
  if (lenis) lenis.raf(t);
  if (W && $('#home').classList.contains('active')) drawRing();
}

/* ---------- clock: Minsk time next to the visitor's own ---------- */
function clock() {
  const d = new Date(), f = z => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: z }).format(d);
  try { $('#tMinsk').textContent = f('Europe/Minsk'); $('#tYou').textContent = 'Your time ' + f(undefined); } catch (e) {}
}
clock();
setInterval(clock, 20000);

/* ---------- start: loader with covers piling up in the centre ---------- */
document.querySelectorAll('[data-spread]').forEach(split);
(function boot() {
  const L = $('#loader'), S = $('#stack'), rot = [-6, 4, -3, 6, 0];
  applyContent();
  route();
  requestAnimationFrame(frame);
  if (REDUCE || PREVIEW) { L.remove(); return; }
  S.innerHTML = HOME.slice(0, 5).map((p, i) => cover(p, 0, p.cover, `class="cover" style="--r:${rot[i % 5]}deg"`)).join('');
  const els = [...S.children];
  let k = 0, n = 0;
  const cnt = setInterval(() => {
    const c = $('#count');
    n = Math.min(100, n + 2);
    if (c) c.textContent = n;
    if (!c || n >= 100) clearInterval(cnt);
  }, 46);
  const tm = setInterval(() => {
    if (k < els.length) { els[k++].classList.add('in'); return; }
    clearInterval(tm);
    setTimeout(() => { L.classList.add('done'); apply(current); setTimeout(() => L.remove(), 1300); }, 500);
  }, 420);
})();

/* ---------- keep content fresh: the browser may hold an older copy of data/content.js for a few minutes ---------- */
if (/^https?:$/.test(location.protocol) && !PREVIEW) {
  fetch('data/content.js', { cache: 'no-cache' })
    .then(r => r.ok ? r.text() : '')
    .then(t => { const d = Model.parse(t); if (d && JSON.stringify(d) !== RAW) { load(d); applyContent(); } })
    .catch(() => {});
}

/* ---------- editor preview: /admin shows this page in a frame and sends it the draft ---------- */
if (PREVIEW) {
  addEventListener('message', e => {
    if (e.origin !== location.origin || !e.data || e.data.type !== 'site-preview') return;
    PENDING = e.data.pending || {};
    load(e.data.content);
    applyContent();
    if (e.data.go && e.data.go !== current) location.hash = e.data.go;
  });
  window.parent.postMessage({ type: 'site-preview-ready' }, location.origin);
}
})();
