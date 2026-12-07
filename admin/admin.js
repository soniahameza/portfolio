/* Site editor (opens at <site address>/admin/).
   There is no server behind the site, so the editor works like this:
   - you sign in with a login and a password;
   - they unlock a GitHub access token that is stored, encrypted, in admin/auth.json;
   - with that token the editor saves texts and images straight into the GitHub repository,
     and GitHub Pages republishes the site a minute or two later. */
(() => {
'use strict';

const Model = window.SiteModel;
const $ = s => document.querySelector(s);
const API = 'https://api.github.com';
const CONTENT_PATH = 'data/content.js';
const AUTH_PATH = 'admin/auth.json';
const SESSION_KEY = 'site-editor-session';
const MIN_PASS = 10;
const KDF_ITER = 600000;          // PBKDF2 rounds: slows down password guessing
const MAX_SIDE = 2400;            // images are scaled down to this size before upload

let S = null;                     // session: { token, owner, repo, branch }
let C = null;                     // the content being edited
let dirty = false, saving = false, tab = 'cases', fid = 0;
let pvReady = false, pvTimer = 0, lastGo = '';
const PEND = {};                  // image path -> { blob, url, saved }: images added in this session
const openMap = new WeakMap();    // list -> index of the expanded item
const fresh = new Set();          // cases added in this session: their address follows the name until saved

/* ============ small helpers ============ */
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const btn = (text, cls, fn) => { const b = el('button', 'abtn' + (cls ? ' ' + cls : ''), text); b.type = 'button'; b.onclick = fn; return b; };
function status(text, bad) { const s = $('#st'); s.textContent = text || ''; s.classList.toggle('bad', !!bad); }
const enc = new TextEncoder(), dec = new TextDecoder();
const toB64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = b => Uint8Array.from(atob(b), c => c.charCodeAt(0));
const blobB64 = blob => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });

/* ============ GitHub ============ */
async function gh(path, opt, raw) {
  opt = opt || {};
  let r;
  try {
    r = await fetch(API + path, {
      method: opt.method || 'GET',
      cache: 'no-store',
      body: opt.body ? JSON.stringify(opt.body) : undefined,
      headers: Object.assign(
        { 'Accept': raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'Authorization': 'Bearer ' + S.token },
        opt.body ? { 'Content-Type': 'application/json' } : {})
    });
  } catch (e) { const err = new Error('network'); err.status = 0; throw err; }
  if (!r.ok) { const err = new Error('GitHub ' + r.status); err.status = r.status; throw err; }
  return raw ? r.text() : (r.status === 204 ? null : r.json());
}
function ghMsg(e) {
  const s = e && e.status;
  if (s === 401) return 'GitHub не принял токен: он введён с ошибкой или срок его действия истёк. Создайте новый токен и пройдите настройку заново.';
  if (s === 403) return 'GitHub отказал в доступе. Проверьте, что у токена есть право «Contents: Read and write» именно для этого репозитория.';
  if (s === 404) return 'Репозиторий не найден или у токена нет к нему доступа. Проверьте имя пользователя и название репозитория.';
  if (s === 409 || s === 422) return 'GitHub не принял изменения. Попробуйте ещё раз через минуту.';
  if (s === 0) return 'Нет связи с GitHub. Проверьте интернет и попробуйте ещё раз.';
  return 'Что-то пошло не так' + (s ? ' (код ' + s + ')' : '') + '. Попробуйте ещё раз.';
}
/* One commit with all changed files: [{ path, text }] or [{ path, b64 }]. */
async function commit(files, message, onStep) {
  const base = '/repos/' + S.owner + '/' + S.repo;
  const blobs = [];
  for (let i = 0; i < files.length; i++) {
    if (onStep) onStep(i + 1, files.length);
    const f = files[i];
    const b = await gh(base + '/git/blobs', { method: 'POST', body: f.b64 != null ? { content: f.b64, encoding: 'base64' } : { content: f.text, encoding: 'utf-8' } });
    blobs.push({ path: f.path, mode: '100644', type: 'blob', sha: b.sha });
  }
  for (let attempt = 0; ; attempt++) {
    try {
      const ref = await gh(base + '/git/ref/heads/' + S.branch);
      const head = await gh(base + '/git/commits/' + ref.object.sha);
      const tree = await gh(base + '/git/trees', { method: 'POST', body: { base_tree: head.tree.sha, tree: blobs } });
      const next = await gh(base + '/git/commits', { method: 'POST', body: { message: message, tree: tree.sha, parents: [ref.object.sha] } });
      await gh(base + '/git/refs/heads/' + S.branch, { method: 'PATCH', body: { sha: next.sha } });
      return;
    } catch (e) {
      if (attempt === 0 && (e.status === 409 || e.status === 422)) continue;   // the branch moved meanwhile: try once more
      throw e;
    }
  }
}
/* user.github.io/repo/admin/ -> { owner: 'user', repo: 'repo' } */
function detect() {
  const m = location.hostname.match(/^([a-z0-9-]+)\.github\.io$/i);
  if (!m) return { owner: '', repo: '' };
  const first = location.pathname.split('/').filter(Boolean)[0];
  return { owner: m[1], repo: first && first !== 'admin' ? first : location.hostname };
}

/* ============ login and password ============ */
async function deriveKey(login, pass, salt, iter) {
  const base = await crypto.subtle.importKey('raw', enc.encode(login.trim().toLowerCase() + '\n' + pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(login, pass, data) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(login, pass, salt, KDF_ITER);
  const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, enc.encode(JSON.stringify(data))));
  return { v: 1, kdf: 'PBKDF2-SHA256', iter: KDF_ITER, salt: toB64(salt), iv: toB64(iv), data: toB64(box) };
}
async function unseal(login, pass, a) {
  const iter = Math.min(5000000, Math.max(100000, a.iter | 0));
  const key = await deriveKey(login, pass, fromB64(a.salt), iter);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(a.iv) }, key, fromB64(a.data));   // throws on a wrong login or password
  const s = JSON.parse(dec.decode(plain));
  if (!s || !s.token || !s.owner || !s.repo || !s.branch) throw new Error('bad auth file');
  return { token: String(s.token), owner: String(s.owner), repo: String(s.repo), branch: String(s.branch) };
}
/* The encrypted access file. null = the editor has not been set up yet. */
async function fetchAuth() {
  let r = await fetch('auth.json?t=' + Date.now(), { cache: 'no-store' });
  if (r.ok) return r.json();
  if (r.status !== 404) throw new Error('auth ' + r.status);
  const d = detect();          // right after setup GitHub Pages may not have published the file yet
  if (d.owner) {
    try {
      r = await fetch('https://raw.githubusercontent.com/' + d.owner + '/' + d.repo + '/HEAD/' + AUTH_PATH + '?t=' + Date.now(), { cache: 'no-store' });
      if (r.ok) return r.json();
    } catch (e) {}
  }
  return null;
}

function showGate(which) {
  $('#app').hidden = true;
  $('#gate').hidden = false;
  $('#loginForm').hidden = which !== 'login';
  $('#setupForm').hidden = which !== 'setup';
  $('#gateMsg').hidden = which !== 'msg';
}
$('#toSetup').onclick = () => { $('#stErr').textContent = ''; showGate('setup'); };
$('#toLogin').onclick = () => { $('#lgErr').textContent = ''; showGate('login'); };

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#lgErr'), b = $('#lgBtn');
  err.textContent = '';
  b.disabled = true; b.textContent = 'Проверяю…';
  try {
    const a = await fetchAuth();
    if (!a) { showGate('setup'); $('#stErr').textContent = 'Доступ ещё не настроен. Заполните эту форму один раз.'; return; }
    let s;
    try { s = await unseal($('#lgUser').value, $('#lgPass').value, a); }
    catch (x) { err.textContent = 'Неверный логин или пароль.'; return; }
    S = s;
    try { await gh('/repos/' + S.owner + '/' + S.repo); }
    catch (x) { S = null; err.textContent = ghMsg(x); return; }
    enter();
  } catch (x) {
    err.textContent = 'Не получилось проверить доступ. Проверьте интернет и попробуйте ещё раз.';
  } finally { b.disabled = false; b.textContent = 'Войти'; }
});

$('#setupForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#stErr'), b = $('#stBtn');
  const owner = $('#stOwner').value.trim(), repo = $('#stRepo').value.trim(), token = $('#stToken').value.trim();
  const login = $('#stUser').value.trim(), pass = $('#stPass').value;
  err.textContent = '';
  if (!owner || !repo || !token || !login) { err.textContent = 'Заполните все поля.'; return; }
  if (pass.length < MIN_PASS) { err.textContent = 'Пароль должен быть не короче ' + MIN_PASS + ' символов.'; return; }
  if (pass !== $('#stPass2').value) { err.textContent = 'Пароли не совпадают.'; return; }
  b.disabled = true; b.textContent = 'Проверяю токен…';
  try {
    S = { token: token, owner: owner, repo: repo, branch: '' };
    const info = await gh('/repos/' + owner + '/' + repo);
    S.branch = info.default_branch;
    b.textContent = 'Сохраняю доступ…';
    const sealed = await seal(login, pass, S);
    await commit([{ path: AUTH_PATH, text: JSON.stringify(sealed, null, 2) + '\n' }], 'Set up editor access');
    enter();
  } catch (x) {
    S = null;
    err.textContent = ghMsg(x);
  } finally { b.disabled = false; b.textContent = 'Сохранить и войти'; }
});

$('#logout').onclick = () => {
  if (dirty && !confirm('Есть несохранённые изменения. Выйти без сохранения?')) return;
  dirty = false;
  try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
  location.reload();
};
addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

function enter() {
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(S)); } catch (e) {}
  ['#lgPass', '#stPass', '#stPass2', '#stToken'].forEach(s => { $(s).value = ''; });
  $('#gate').hidden = true;
  $('#app').hidden = false;
  $('#pv').src = '../?preview=1';
  loadContent();
}
async function loadContent() {
  status('Загружаю…');
  let data = null, problem = '';
  try { data = Model.parse(await gh('/repos/' + S.owner + '/' + S.repo + '/contents/' + CONTENT_PATH + '?ref=' + encodeURIComponent(S.branch), null, true)); }
  catch (e) {
    if (e.status === 401) {                      // the token no longer works: back to the sign-in screen
      try { sessionStorage.removeItem(SESSION_KEY); } catch (x) {}
      S = null; showGate('login'); $('#lgErr').textContent = ghMsg(e); return;
    }
    if (e.status !== 404) problem = ghMsg(e);
  }
  if (!data) {                                    // fall back to the copy the site itself serves
    try { data = Model.parse(await (await fetch('../' + CONTENT_PATH + '?t=' + Date.now(), { cache: 'no-store' })).text()); } catch (e) {}
  }
  C = Model.normalize(data || {});
  draw();
  pushPreview(true);
  status(problem, !!problem);
}

/* ============ live preview (the site itself, in the frame on the right) ============ */
addEventListener('message', e => {
  if (e.origin !== location.origin || !e.data || e.data.type !== 'site-preview-ready') return;
  pvReady = true;
  pushPreview(true);
});
function goTarget() {
  if (tab === 'cases') { const i = openMap.get(C.projects); return i != null && C.projects[i] ? 'case-' + C.projects[i].slug : 'work'; }
  return tab === 'about' ? 'about' : tab === 'contact' ? 'contact' : 'home';
}
function pushPreview(force) {
  if (!pvReady || !C) return;
  const pending = {};
  Object.keys(PEND).forEach(k => { pending[k] = PEND[k].url; });
  const msg = { type: 'site-preview', content: C, pending: pending }, go = goTarget();
  if (force || go !== lastGo) { msg.go = go; lastGo = go; }     // move the preview only when you move in the editor
  $('#pv').contentWindow.postMessage(msg, location.origin);
}
function touch() {
  dirty = true;
  status('Есть несохранённые изменения');
  clearTimeout(pvTimer);
  pvTimer = setTimeout(pushPreview, 300);
}

/* ============ images: scaled down and converted in the browser, uploaded on Save ============ */
const IMG_ERR = { type: 'нужен файл PNG, JPG, WebP или GIF', big: 'GIF больше 8 МБ', read: 'файл не читается как картинка' };
async function prepImage(file) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw { code: 'type' };
  if (file.type === 'image/gif') {                 // keep animation: GIFs go up as they are
    if (file.size > 8 * 1048576) throw { code: 'big' };
    return { blob: file, ext: 'gif' };
  }
  let bmp;
  try { bmp = await createImageBitmap(file); } catch (e) { throw { code: 'read' }; }
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const draw2 = fill => {
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const x = cv.getContext('2d');
    if (fill) { x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); }
    x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, 0, 0, w, h);
    return cv;
  };
  const out = (cv, type, q) => new Promise(res => cv.toBlob(res, type, q));
  let blob = await out(draw2(false), 'image/webp', .86), ext = 'webp';
  if (!blob || blob.type !== 'image/webp') {       // this browser cannot write WebP: fall back to JPEG
    blob = await out(draw2(true), 'image/jpeg', .88); ext = 'jpg';
  }
  if (!blob) throw { code: 'read' };
  return { blob: blob, ext: ext };
}
function newPath(name, ext) {
  const base = Model.slugify(String(name).replace(/\.[^.]+$/, '')) || 'image';
  const rnd = Array.from(crypto.getRandomValues(new Uint8Array(4)), b => b.toString(36).padStart(2, '0')).join('').slice(0, 6);
  return 'uploads/' + base + '-' + rnd + '.' + ext;
}
const thumb = v => PEND[v] ? PEND[v].url : /^https:\/\//i.test(v) ? v : '../' + v;

/* ============ form building blocks ============ */
function F(o, k, label, type, after) {
  const w = el('div', 'fld'), id = 'f' + (++fid), l = el('label', '', label);
  l.htmlFor = id;
  let i;
  if (type === 'area' || type === 'lines') {
    i = el('textarea');
    i.rows = type === 'lines' ? 4 : 3;
    i.value = type === 'lines' ? (o[k] || []).join('\n') : (o[k] || '');
    i.oninput = () => { o[k] = type === 'lines' ? i.value.split('\n').map(s => s.trim()).filter(Boolean) : i.value; touch(); };
  } else if (type && type.options) {
    i = el('select');
    type.options.forEach(pair => { const op = el('option', '', pair[1]); op.value = pair[0]; i.append(op); });
    i.value = o[k] || '';
    i.onchange = () => { o[k] = i.value; touch(); };
  } else {
    i = el('input');
    i.type = 'text';
    i.value = o[k] == null ? '' : o[k];
    i.oninput = () => { o[k] = i.value; touch(); };
    if (after) i.onchange = after;
  }
  i.id = id;
  w.append(l, i);
  return w;
}
function CHK(o, k, label, allow) {
  const w = el('label', 'chk'), i = el('input');
  i.type = 'checkbox';
  i.checked = !!o[k];
  i.onchange = () => {
    if (allow && !allow(i.checked)) { i.checked = !i.checked; return; }
    o[k] = i.checked; touch(); draw();
  };
  w.append(i, el('span', '', label));
  return w;
}
function IMG(o, k, label, multi) {
  const w = el('div', 'fld'), id = 'f' + (++fid), row = el('div', 'thumbs');
  w.append(el('span', 'cap', label));
  if (multi && !Array.isArray(o[k])) o[k] = [];
  (multi ? o[k] : (o[k] ? [o[k]] : [])).forEach((v, n) => {
    const t = el('div', 'th'), im = el('img');
    im.src = thumb(v); im.alt = '';
    t.append(im);
    if (multi && n > 0) {
      const mv = el('button', 'mv', '←'); mv.type = 'button'; mv.title = 'Передвинуть раньше';
      mv.onclick = () => { const a = o[k]; const x = a[n - 1]; a[n - 1] = a[n]; a[n] = x; touch(); draw(); };
      t.append(mv);
    }
    const x = el('button', 'x', '×'); x.type = 'button'; x.title = 'Убрать';
    x.onclick = () => { if (multi) o[k].splice(n, 1); else o[k] = ''; touch(); draw(); };
    t.append(x);
    row.append(t);
  });
  const inp = el('input');
  inp.type = 'file'; inp.accept = 'image/png,image/jpeg,image/webp,image/gif'; inp.multiple = !!multi; inp.id = id; inp.hidden = true;
  const pick = el('label', 'abtn', multi ? 'Добавить картинки' : (o[k] ? 'Заменить картинку' : 'Загрузить картинку'));
  pick.htmlFor = id;
  inp.onchange = async () => {
    let bad = '';
    for (const f of Array.from(inp.files)) {
      status('Готовлю ' + f.name + '…');
      try {
        const r = await prepImage(f), path = newPath(f.name, r.ext);
        PEND[path] = { blob: r.blob, url: URL.createObjectURL(r.blob), saved: false };
        if (multi) o[k].push(path); else o[k] = path;
      } catch (e) { bad = 'Не получилось добавить ' + f.name + ': ' + (IMG_ERR[e && e.code] || 'попробуйте другой файл') + '.'; break; }
    }
    touch(); draw();
    if (bad) status(bad, true);
  };
  w.append(row, inp, pick);
  return w;
}
/* A list of items that can be opened, reordered, removed and added. */
function L(arr, o) {
  const w = el('div', 'lst');
  arr.forEach((it, n) => {
    const d = el('details', 'it'), sum = el('summary', '', o.title(it) || 'Без названия'), bd = el('div', 'bd'), ctl = el('div', 'ctl');
    if (o.badge && o.badge(it)) sum.append(el('small', '', o.badge(it)));
    d.open = openMap.get(arr) === n;
    d.ontoggle = () => {
      if (d.open) {                                  // one open item at a time
        openMap.set(arr, n);
        Array.from(w.children).forEach(x => { if (x !== d && x.open) x.open = false; });
      } else if (openMap.get(arr) === n) openMap.delete(arr);
      pushPreview();
    };
    bd.addEventListener('input', () => { sum.firstChild.textContent = o.title(it) || 'Без названия'; });   // keep the heading in step with the name
    o.fields(it).forEach(f => bd.append(f));
    const move = dn => { const m = n + dn; if (m < 0 || m >= arr.length) return; const x = arr[n]; arr[n] = arr[m]; arr[m] = x; openMap.set(arr, m); touch(); draw(); };
    const del = btn('Удалить', 'warn', () => {
      const why = o.keep ? o.keep(it) : '';
      if (why) { status(why, true); return; }
      if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'Нажмите ещё раз, чтобы удалить'; return; }
      arr.splice(n, 1); openMap.delete(arr); touch(); draw();
    });
    ctl.append(btn('↑ Выше', '', () => move(-1)), btn('↓ Ниже', '', () => move(1)), del);
    bd.append(ctl);
    d.append(sum, bd);
    w.append(d);
  });
  w.append(btn(o.add, '', () => { arr.push(o.make()); openMap.set(arr, arr.length - 1); touch(); draw(); }));
  return w;
}

/* ============ cases ============ */
const homeCount = () => C.projects.filter(p => p.home).length;
function uniqueSlug(base, self) {
  base = base || 'case';
  let s = base, n = 2;
  while (C.projects.some(p => p !== self && p.slug === s)) s = base + '-' + n++;
  return s;
}
function newCase() {
  const p = { slug: '', name: 'New case', cat: '', year: String(new Date().getFullYear()), home: true, cover: '', shots: [],
              about: '', done: [], role: '', team: [], link: '', linkLabel: '', bg: '#d9d9d9', ink: '#101011', art: C.projects.length % 5 };
  p.slug = uniqueSlug('new-case', p);
  fresh.add(p);
  return p;
}
/* A new case gets its link address from its name (kept for good once saved). */
function renameCase(p) {
  if (!fresh.has(p)) return;
  const old = p.slug;
  p.slug = uniqueSlug(Model.slugify(p.name), p);
  C.services.forEach(s => { if (s.case === old) s.case = p.slug; });
  pushPreview();
}

/* ============ the editor form ============ */
const TABS = [['cases', 'Кейсы'], ['about', 'About me'], ['contact', 'Контакты'], ['main', 'Главная и шапка']];
function draw() {
  const b = $('#body'), top = b.scrollTop, MIN = Model.MIN_HOME;
  const H4 = t => el('h4', '', t), note = t => el('p', 'note', t);
  b.innerHTML = '';
  fid = 0;
  $('#tabs').innerHTML = '';
  TABS.forEach(pair => {
    const x = el('button', tab === pair[0] ? 'on' : '', pair[1]);
    x.type = 'button';
    x.onclick = () => { tab = pair[0]; draw(); $('#body').scrollTop = 0; pushPreview(); };
    $('#tabs').append(x);
  });

  if (tab === 'cases') {
    b.append(
      note('Все кейсы показаны на странице Portfolio в этом порядке. На главной сейчас ' + homeCount() + ' из ' + C.projects.length + ' (нужно минимум ' + MIN + '). Обложка лучше горизонтальная, 16:9.'),
      L(C.projects, {
        title: p => p.name,
        badge: p => p.home ? 'на главной' : '',
        add: 'Добавить кейс',
        make: newCase,
        keep: p => C.projects.length <= 1 ? 'Нужен хотя бы один кейс.'
                 : p.home && homeCount() <= MIN ? 'На главной должно остаться минимум ' + MIN + ' кейсов. Сначала включите на главной другой кейс.' : '',
        fields: p => [
          CHK(p, 'home', 'Показывать на главной странице', on => {
            if (!on && homeCount() <= MIN) { status('На главной должно быть минимум ' + MIN + ' кейсов. Сначала включите другой кейс.', true); return false; }
            return true;
          }),
          F(p, 'name', 'Название', '', () => renameCase(p)),
          F(p, 'cat', 'Тип кейса (строка под названием)'),
          F(p, 'year', 'Год'),
          IMG(p, 'cover', 'Обложка'),
          F(p, 'about', 'О проекте', 'area'),
          F(p, 'done', 'Что сделано (каждый пункт с новой строки)', 'lines'),
          F(p, 'role', 'Моя роль', 'area'),
          F(p, 'team', 'Команда (каждый с новой строки)', 'lines'),
          IMG(p, 'shots', 'Картинки внутри кейса', true),
          F(p, 'link', 'Ссылка на полный кейс, например Behance (https://…)'),
          F(p, 'linkLabel', 'Текст кнопки со ссылкой')
        ]
      }));
  }

  if (tab === 'about') {
    const cases = { options: [['', 'Без кейса']].concat(C.projects.map(p => [p.slug, p.name])) };
    b.append(
      F(C, 'aboutTitle', 'Заголовок', 'area'),
      F(C, 'aboutText', 'Текст о себе', 'area'),
      H4('Цифры'),
      L(C.stats, { title: x => x.n + ' ' + x.l, add: 'Добавить цифру', make: () => ({ n: '10+', l: 'label' }), fields: x => [F(x, 'n', 'Число'), F(x, 'l', 'Подпись')] }),
      H4('Опыт (слева направо)'),
      L(C.experience, { title: x => x.title, add: 'Добавить место работы', make: () => ({ years: '', title: 'Role', place: '' }), fields: x => [F(x, 'years', 'Годы'), F(x, 'title', 'Должность'), F(x, 'place', 'Где')] }),
      H4('Услуги'),
      L(C.services, { title: x => x.title, add: 'Добавить услугу', make: () => ({ title: 'Service', sub: '', case: '' }), fields: x => [F(x, 'title', 'Название'), F(x, 'sub', 'Подпись'), F(x, 'case', 'Кейс, который появляется при наведении', cases)] }),
      H4('Отзывы'),
      L(C.reviews, { title: x => x.project, add: 'Добавить отзыв', make: () => ({ project: 'Project', text: '', author: '' }), fields: x => [F(x, 'project', 'Проект (лицевая сторона карточки)'), F(x, 'text', 'Текст отзыва', 'area'), F(x, 'author', 'Кто написал')] }),
      H4('Форматы работы'),
      L(C.plans, { title: x => x.title, add: 'Добавить формат', make: () => ({ label: '', title: 'Format', price: '', note: '', points: [], button: 'Discuss' }),
        fields: x => [F(x, 'label', 'Метка'), F(x, 'title', 'Название'), F(x, 'price', 'Цена'), F(x, 'note', 'Пояснение к цене'), F(x, 'points', 'Пункты (каждый с новой строки)', 'lines'), F(x, 'button', 'Текст кнопки')] }));
  }

  if (tab === 'contact') {
    b.append(
      note('Ссылки должны начинаться с https://. Для почты просто впишите адрес. Пример для Telegram: https://t.me/ваш_ник'),
      F(C, 'pillText', 'Плашка в заголовке: текст'),
      F(C, 'pillUrl', 'Плашка в заголовке: ссылка'),
      F(C, 'email', 'Почта (вторая плашка)'),
      H4('Список контактов'),
      L(C.contacts, { title: x => x.label, add: 'Добавить контакт', make: () => ({ label: 'Link', text: '', url: 'https://' }), fields: x => [F(x, 'label', 'Название'), F(x, 'text', 'Что показать'), F(x, 'url', 'Ссылка или почта')] }));
  }

  if (tab === 'main') {
    b.append(
      F(C, 'name', 'Имя в шапке'),
      F(C, 'role', 'Подпись под именем'),
      F(C, 'city', 'Город'),
      F(C, 'hello', 'Приветствие на главной', 'area'),
      note('Какие кейсы крутятся на главной, выбирается во вкладке «Кейсы» галочкой «Показывать на главной странице».'));
  }
  b.scrollTop = top;
}

/* ============ save ============ */
async function save() {
  if (saving || !C) return;
  const need = Math.min(Model.MIN_HOME, C.projects.length);
  if (homeCount() < need) { status('На главной должно быть минимум ' + need + ' кейсов: отметьте их во вкладке «Кейсы».', true); return; }
  saving = true;
  $('#save').disabled = true;
  clearTimeout(pvTimer);
  try {
    const used = new Set();
    JSON.stringify(C, (k, v) => { if (typeof v === 'string' && PEND[v]) used.add(v); return v; });
    const files = [];
    for (const path of used) if (!PEND[path].saved) files.push({ path: path, b64: await blobB64(PEND[path].blob) });
    const images = files.length;
    files.push({ path: CONTENT_PATH, text: Model.serialize(C) });
    status('Сохраняю…');
    await commit(files, 'Update site content', (i, n) => status(i <= images ? 'Загружаю картинки: ' + i + ' из ' + images + '…' : 'Сохраняю…'));
    used.forEach(path => { PEND[path].saved = true; });
    fresh.clear();
    dirty = false;
    status('Сохранено. На сайте изменения появятся через пару минут.');
  } catch (e) {
    status('Не сохранилось. ' + ghMsg(e), true);
  } finally {
    saving = false;
    $('#save').disabled = false;
  }
}
$('#save').onclick = save;

/* ============ start ============ */
(async function init() {
  if (!/^https?:$/.test(location.protocol) || !window.crypto || !crypto.subtle) {
    $('#gateMsg').textContent = 'Редактор работает только на опубликованном сайте: откройте его по адресу сайта, добавив в конце /admin/';
    showGate('msg');
    return;
  }
  const d = detect();
  $('#stOwner').value = d.owner;
  $('#stRepo').value = d.repo;
  try {
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    if (s && s.token && s.owner && s.repo && s.branch) { S = s; enter(); return; }
  } catch (e) {}
  showGate('login');
  try { if ((await fetchAuth()) === null) showGate('setup'); } catch (e) {}
})();
})();
