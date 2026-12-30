// Tuckaway, in the browser. Plain JavaScript, no build tools.
// Every edit is kept on this device first, then sent. A bad connection never loses a note.
const $ = (s, el = document) => el.querySelector(s);
const app = $('#app');
const VERSION = '__VERSION__'; // filled in by build.mjs
const narrow = matchMedia('(max-width: 760px)');

// h('button.primary', {onclick}, 'Save') makes an element. Text is always text, never HTML.
export function h(spec, props, ...kids) {
  const [tag, ...cls] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && !k.includes('-') && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(9).filter((k) => k !== null && k !== undefined && k !== false));
  return el;
}
const icon = (d) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 22, height: 22, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v); const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.append(p); return s; };

/* ---------- this device's storage ---------- */
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('tuck:' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('tuck:' + k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem('tuck:' + k); } catch { /* storage is off */ } },
  keys(prefix) { try { return Object.keys(localStorage).filter((k) => k.startsWith('tuck:' + prefix)).map((k) => k.slice(5)); } catch { return []; } },
  clear() { this.keys('').forEach((k) => this.del(k)); },
};

/* ---------- talking to the server ---------- */
export async function api(method, path, data, headers) {
  let r;
  try {
    r = await fetch('/api/' + path, { method, redirect: 'manual', headers, body: data === undefined ? undefined : data instanceof Blob ? data : JSON.stringify(data) });
  } catch { throw Object.assign(new Error('You’re offline.'), { offline: true }); }
  if (r.type === 'opaqueredirect' || r.status === 401) { signedOut = true; showStatus(); throw Object.assign(new Error('Your sign-in ran out. Reload to sign in again.'), { offline: true }); }
  const out = await r.json().catch(() => ({ error: 'The server sent something unexpected.' }));
  if (!r.ok) throw Object.assign(new Error(out.error), { status: r.status, offline: r.status >= 500 });
  signedOut = false;
  return out;
}

export const uid = () => crypto.randomUUID();
let S = { me: null, books: [], notes: [], stamp: '' };
let book = 'all', q = '', results = null, cur = null, reading = false, signedOut = false, editing = [], lastType = 0;
export const getState = () => S;
const bookOf = (id) => S.books.find((b) => b.id === id);
const canEdit = (id) => { const b = bookOf(id); return !!b && b.role !== 'view'; };
const privateBook = () => S.books.find((b) => b.role === 'own' && b.members.length === 1) || S.books.find((b) => b.role === 'own');
const initial = (n) => (n || '?').trim()[0].toUpperCase();

function ago(t) {
  const m = Math.round((Date.now() - t) / 60000), d = new Date(t), now = new Date();
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (d.toDateString() === now.toDateString()) return `${Math.round(m / 60)} hr ago`;
  if (d.toDateString() === new Date(now - 864e5).toDateString()) return 'yesterday';
  return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

let toastTimer;
export function toast(text, label, act) {
  const t = $('#toast');
  const host = $('dialog[open]') || document.body; // stay above an open panel
  host.append(t);
  t.replaceChildren(h('span', {}, text), ...(label ? [h('button', { onclick: () => { t.hidden = true; act(); } }, label)] : []));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, label ? 9000 : 5000);
}
const oops = (e) => toast(e.message);

/* ---------- loading and staying up to date ---------- */
export async function load() {
  const s = await api('GET', 'state');
  if (store.get('me') !== s.me.email) { store.clear(); store.set('me', s.me.email); }
  S = s;
  const { stamp, ...keep } = s;
  store.set('state', keep);
  // Forget the copies of notes that are no longer ours to see.
  const seen = new Set(s.notes.map((n) => n.id));
  for (const k of store.keys('note:')) if (!seen.has(k.slice(5))) store.del(k);
  if (book !== 'all' && !bookOf(book)) book = 'all';
  overlayDrafts();
  drawSide(); drawList();
}
// Unsent edits show in the list straight away.
function overlayDrafts() {
  for (const k of store.keys('draft:')) { const d = store.get(k); if (d) summarize(d); }
}
function summarize(n) {
  const row = { id: n.id, book: n.book, title: n.title, snip: n.body.slice(0, 200) || n.checks.map((c) => c.t).filter(Boolean).join(', '), tags: n.tags, pinned: n.pinned ? 1 : 0, rev: n.rev, updated: Date.now(), name: S.me.name };
  const isNew = !S.notes.some((x) => x.id === n.id);
  S.notes = [row, ...S.notes.filter((x) => x.id !== n.id)].sort((a, b) => b.pinned - a.pinned || b.updated - a.updated);
  if (isNew) drawSide();
}

// The server says which version it's on. If this page is older, offer a reload.
let skipped = '';
function offerUpdate(version) {
  const bar = $('#update');
  if (!version || version === VERSION || version === skipped || !bar.hidden) return;
  bar.replaceChildren(h('span', {}, 'A new version of Tuckaway is ready.'), h('div.row', {},
    h('button.go', { type: 'button', onclick: async (e) => {
      e.target.disabled = true; e.target.textContent = 'Updating…';
      // Unsent edits are already on this device, so don't wait long for a slow connection.
      await Promise.race([sendAll(), new Promise((r) => setTimeout(r, 3000))]);
      location.reload();
    } }, 'Update'),
    h('button', { type: 'button', onclick: () => { skipped = version; bar.hidden = true; } }, 'Later')));
  bar.hidden = false;
}

async function poll() {
  if (document.hidden || !S.me) return;
  await sendAll();
  try {
    const typing = cur && Date.now() - lastType < 30000;
    const p = await api('GET', `pulse${cur && !cur.fresh ? `?note=${cur.id}${typing ? '&editing=1' : ''}` : ''}`);
    offerUpdate(p.version);
    if (p.stamp !== S.stamp) {
      await load();
      if (cur && !cur.fresh && !store.get('draft:' + cur.id)) {
        const row = S.notes.find((n) => n.id === cur.id);
        if (!row) { const t = cur.title; closeNote(); toast(`“${t || 'Untitled'}” was moved or deleted.`); }
        else if (row.rev !== cur.rev || !$('.note').dataset.role.startsWith(bookOf(cur.book)?.role)) await openNote(cur.id, true);
      }
    }
    if (editing.join() !== p.editing.join()) editing = p.editing;
  } catch (e) { if (!e.offline) oops(e); }
  showStatus();
}

/* ---------- saving ---------- */
const sending = new Map();
let saveTimer;
const content = (n) => ({ title: n.title, body: n.body, checks: n.checks, tags: n.tags, pinned: n.pinned, book: n.book });
const blank = (n) => !n.title.trim() && !n.body.trim() && !n.checks.some((c) => c.t.trim()) && !n.tags.length;

function changed(redrawList = true) {
  lastType = Date.now();
  if (cur.fresh && blank(cur)) { store.del('draft:' + cur.id); S.notes = S.notes.filter((n) => n.id !== cur.id); drawList(); return; }
  if (!store.set('draft:' + cur.id, { id: cur.id, base: cur.rev || 0, rev: cur.rev, seq: uid(), ...content(cur) })) toast('This device is out of space for offline copies. Stay online while you write.');
  summarize(cur);
  if (redrawList) drawList();
  showStatus();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(sendAll, 900);
}
async function sendAll() {
  for (const k of store.keys('draft:')) await send(k.slice(6)).catch(() => {});
}
// One save at a time per note. If more was typed while sending, it goes again.
export function send(id) {
  if (!sending.has(id)) sending.set(id, sendNow(id).finally(() => { sending.delete(id); showStatus(); }));
  return sending.get(id);
}
async function sendNow(id) {
  for (;;) {
    const d = store.get('draft:' + id);
    if (!d) return;
    let r;
    try {
      r = await api('PUT', 'notes/' + id, { base: d.base, ...content(d) });
    } catch (e) {
      if (e.offline) throw e;
      return rescue(d, e);
    }
    const after = store.get('draft:' + id);
    const mine = cur?.id === id;
    if (mine) { cur.rev = r.rev; cur.fresh = false; cur.updated = r.updated; cur.name = S.me.name; }
    const row = S.notes.find((n) => n.id === id);
    if (row) row.rev = r.rev;
    if (r.clash) toast(`${r.clash === 'your other device' ? 'Your other device' : r.clash} changed this too. Their version is in History.`, 'History', () => historyPanel(id));
    if (after?.seq === d.seq) {
      store.del('draft:' + id);
      if (mine) store.set('note:' + id, { ...cur });
      return;
    }
    if (after) store.set('draft:' + id, { ...after, base: r.rev, rev: r.rev });
  }
}
// The note can't take the edit any more (deleted, or access changed). Keep the words in a private note.
async function rescue(d, e) {
  if (e.status === 413 || e.status === 400) { toast(e.message); throw e; }
  const home = privateBook();
  store.del('draft:' + d.id);
  if (!home || blank(d)) return;
  const id = uid();
  store.set('draft:' + id, { ...d, id, base: 0, rev: 0, seq: uid(), book: home.id, title: `${d.title || 'Untitled'} (my copy)` });
  if (cur?.id === d.id) closeNote();
  await load().catch(() => {});
  toast(`That note can’t be changed any more, so your edit is saved in ${home.name}.`);
  await send(id);
}

function showStatus() {
  const s = $('.status'), f = $('.flag');
  if (s && cur) {
    const waiting = store.get('draft:' + cur.id);
    s.textContent = signedOut ? 'Kept on this device. Reload to sign in and save.'
      : waiting ? (navigator.onLine ? 'Saving…' : 'Kept on this device. It will save when you’re back online.')
      : cur.fresh ? 'New note' : cur.name === S.me.name && Date.now() - cur.updated < 60000 ? 'Saved' : `Edited by ${cur.name}, ${ago(cur.updated)}`;
  }
  if (f && cur) {
    const text = signedOut ? 'You’re signed out. Reload to sign in again; nothing you typed is lost.'
      : editing.length ? `${editing.join(' and ')} ${editing.length > 1 ? 'are' : 'is'} editing this note right now.`
      : !canEdit(cur.book) ? `You can view this notebook. ${bookOf(cur.book)?.members.find((m) => m.role === 'own')?.name || 'Its owner'} decides who can change it.` : '';
    f.textContent = text; f.hidden = !text;
  }
}

const brand = () => h('div.brand', {}, h('img', { src: '/icon.svg', alt: '', width: 36, height: 36 }), h('span', {}, 'Tuckaway', h('small', {}, 'Your shared notebook')));

/* ---------- the notebook list ---------- */
const pickBook = (id) => { book = id; q = ''; results = null; drawSide(); drawList(true); };
function bookButtons(counts) {
  const b = (id, name, n) => h('button', { type: 'button', 'aria-pressed': String(!q && book === id), onclick: () => pickBook(id) }, h('span', {}, name), counts && h('span', {}, String(n)));
  return [b('all', 'All notes', S.notes.length), ...S.books.map((x) => b(x.id, x.name, S.notes.filter((n) => n.book === x.id).length))];
}
function drawSide() {
  $('.side').replaceChildren(brand(), ...bookButtons(true),
    h('button.add', { type: 'button', onclick: () => namePanel() }, h('span', {}, 'New notebook')),
    h('div.grow'), h('button.add', { type: 'button', onclick: settingsPanel }, h('span', {}, 'Settings')));
  const c = $('.chips'), at = c.scrollLeft;
  c.replaceChildren(...bookButtons(false), h('button', { type: 'button', onclick: () => namePanel() }, 'New notebook'));
  c.scrollLeft = at;
}

/* ---------- the list of notes ---------- */
function marked(text, words) {
  if (!words.length) return [text];
  const rx = new RegExp(`(?<![\\p{L}\\p{N}])(${words.map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).join('|') || '$^'})`, 'giu');
  return text.split(rx).map((p, i) => (i % 2 ? h('mark', {}, p) : p));
}
// List previews drop the formatting marks.
const plain = (s) => s.replace(/^\s*(#{1,3}|[-*•])\s+/gm, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\[([^\]\n]+)\]\([^\s)]*\)?/g, '$1').replace(/\s+/g, ' ');
const fromServer = (s) => plain(s).split(/\u0002(.*?)\u0003/s).map((p, i) => (i % 2 ? h('mark', {}, p) : p));

function drawList(top) {
  const box = $('.items');
  const at = box.scrollTop, here = bookOf(book);
  const words = q.match(/[\p{L}\p{N}]+/gu) || [];
  const list = q ? results || [] : S.notes.filter((n) => book === 'all' || n.book === book);
  $('.list h1').textContent = q ? 'Search' : here?.name || 'All notes';
  $('.share').hidden = !!q || !here;
  $('.chips').hidden = !!q;
  $('.new').hidden = !!here && here.role === 'view';
  if ($('#search').value !== q) $('#search').value = q;
  box.replaceChildren(
    ...(q && results ? [h('small', {}, `${list.length}${list.length === 100 ? '+' : ''} note${list.length === 1 ? '' : 's'}`)] : []),
    ...list.map((n) => h('button.item', { type: 'button', 'data-id': n.id, 'aria-current': String(cur?.id === n.id), onclick: () => { location.hash = n.id; } },
      n.pinned ? h('i', {}, 'Pinned') : null,
      h('b', {}, marked(n.title || 'Untitled', q ? words : [])),
      n.snip && h('span.snip', {}, q ? fromServer(n.snip) : plain(n.snip)),
      h('small', {}, `${bookOf(n.book)?.name || ''} · ${n.name}, ${ago(n.updated)}`))),
    ...(list.length ? [] : [h('p.empty', {}, q ? (results ? 'Nothing matches that. Try a shorter word.' : 'Looking…') : S.notes.length ? 'No notes here yet.' : 'Welcome to Tuckaway, a notebook you can share with your family or team. Write your first note, or bring your old ones in from Settings.')]));
  box.scrollTop = top ? 0 : at;
}
let findTimer, findTurn = 0;
function onFind(e) {
  q = e.target.value.trimStart();
  const turn = ++findTurn;
  clearTimeout(findTimer);
  if (!q.trim()) { q = ''; results = null; drawSide(); return drawList(true); }
  findTimer = setTimeout(async () => {
    try {
      const r = await api('GET', 'search?q=' + encodeURIComponent(q));
      if (turn === findTurn) { results = r.notes; drawList(true); }
    } catch (err) {
      if (turn !== findTurn) return;
      // Offline: look through what this device has.
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      results = S.notes.filter((n) => { const t = `${n.title} ${n.snip} ${n.tags.join(' ')}`.toLowerCase(); return words.every((w) => t.includes(w)); });
      drawList(true); oops(err);
    }
  }, 180);
  drawSide(); drawList();
}
function findTag(t) { $('#search').value = t; if (narrow.matches) location.hash = ''; onFind({ target: $('#search') }); }

/* ---------- one note ---------- */
function newNote() {
  const home = book !== 'all' && canEdit(book) ? bookOf(book) : privateBook();
  if (!home) return;
  q = ''; results = null;
  cur = { id: uid(), book: home.id, title: '', body: '', checks: [], tags: [], pinned: 0, rev: 0, files: [], fresh: true, updated: Date.now(), name: S.me.name };
  reading = false; editing = [];
  history.pushState(null, '', '#' + cur.id);
  drawNote(); drawSide(); drawList();
  $('#title').focus();
}
async function openNote(id, quiet) {
  const draft = store.get('draft:' + id);
  let n;
  try { n = await api('GET', 'notes/' + id); store.set('note:' + id, n); }
  catch (e) {
    n = e.offline && (store.get('note:' + id) || (draft && { files: [], updated: Date.now(), name: S.me.name, ...draft }));
    if (!n && draft && e.status === 404) n = { files: [], updated: Date.now(), name: S.me.name, ...draft, fresh: true };
    if (!n) { if (location.hash.slice(1) === id) closeNote(); return toast(e.offline ? 'That note isn’t on this device, and you’re offline.' : e.message); }
  }
  if (location.hash.slice(1) !== id) return; // they've moved on
  if (quiet && store.get('draft:' + id)) return; // they started typing while this loaded
  if (draft) n = { ...n, ...content(draft), rev: draft.base, fresh: !draft.base };
  const f = quiet && document.activeElement, hold = f && f.id ? [f.id, f.selectionStart, f.selectionEnd] : null;
  const scroll = quiet ? $('.page')?.scrollTop : 0;
  cur = n;
  if (!quiet) { reading = !canEdit(n.book); editing = []; lastType = 0; }
  if (!canEdit(n.book)) reading = true;
  drawNote();
  $('.page').scrollTop = scroll || 0;
  if (hold) { const el = document.getElementById(hold[0]); el?.focus(); try { el.setSelectionRange(hold[1], hold[2]); } catch { /* not a text box */ } }
  for (const el of document.querySelectorAll('.item')) el.setAttribute('aria-current', String(el.dataset.id === id));
  if (!quiet) poll();
}
function closeNote() {
  if (cur && store.get('draft:' + cur.id)) send(cur.id).catch(() => {});
  cur = null; editing = [];
  if (location.hash) history.replaceState(null, '', location.pathname);
  drawNote(); drawList();
}

function growBox(cls, id, label, hint, value, oninput, keys) {
  const box = h('div.grow-box.' + cls, { 'data-v': value });
  box.append(h('textarea', { id, rows: 1, 'aria-label': label, placeholder: hint, value, onkeydown: keys, oninput: (e) => { box.dataset.v = e.target.value; oninput(e.target.value); } }));
  return box;
}

function drawNote() {
  const pane = $('.note');
  app.toggleAttribute('data-open', !!cur);
  if (!cur) return pane.replaceChildren(h('p.none', {}, 'Pick a note, or start a new one.'));
  const n = cur, b = bookOf(n.book), edit = canEdit(n.book);
  pane.dataset.role = b?.role || '';
  const others = b?.members.length || 1;
  const bar = h('div.bar.row', {},
    h('button.back', { type: 'button', 'aria-label': 'Back to notes', onclick: closeNote }, icon('M15 5l-7 7 7 7')),
    edit ? h('select', { id: 'move', 'aria-label': 'Notebook', onchange: (e) => { n.book = e.target.value; changed(); drawNote(); drawSide(); toast(`Moved to ${bookOf(n.book).name}.`); } },
      ...S.books.filter((x) => x.role !== 'view').map((x) => h('option', { value: x.id, selected: x.id === n.book }, x.name))) : h('span', {}, b?.name || ''),
    h('span.grow'),
    edit && h('button', { type: 'button', 'aria-pressed': String(reading), onclick: () => { reading = !reading; drawNote(); } }, reading ? 'Edit' : 'Read'),
    h('button', { type: 'button', onclick: notePanel }, 'More'),
    h('button.tint', { type: 'button', onclick: () => sharePanel(n.book) }, others > 1 ? `Shared, ${others}` : 'Share'));

  const pics = h('div.pics', { hidden: !n.files.length }, ...n.files.map((f) => {
    const src = '/api/files/' + f.id;
    const x = edit && !reading && h('button', { type: 'button', 'aria-label': 'Remove ' + f.name, onclick: () => removeFile(f) }, 'Remove');
    return /^image\/(png|jpeg|gif|webp|avif)$/.test(f.type) ? h('figure', {}, h('a', { href: src, target: '_blank', rel: 'noopener' }, h('img', { src, alt: f.name, loading: 'lazy' })), x) : h('div.doc', {}, h('a', { href: src, download: f.name }, f.name), x);
  }));

  const write = edit && !reading;
  const page = h('div', {},
    write ? growBox('title', 'title', 'Title', 'Title', n.title, (v) => { n.title = v.replace(/\n/g, ' '); changed(); }, (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#body').focus(); } }) : h('h1', {}, n.title || 'Untitled'),
    h('small.status', { role: 'status' }), pics,
    write ? growBox(n.checks.length || n.files.length ? 'text' : 'text.tall', 'body', 'Note', 'Start typing. It saves as you go.', n.body, (v) => { n.body = v; changed(); }) : n.body.trim() ? render(n.body) : null,
    h('div.checks', {}), h('div.tags', {}, ...n.tags.map((t) => h('button', { type: 'button', title: write ? 'Remove tag' : 'Find this tag', 'aria-label': `${write ? 'Remove' : 'Find'} tag ${t}`, onclick: () => { if (!write) return findTag(t); n.tags = n.tags.filter((x) => x !== t); changed(); drawNote(); } }, `#${t}${write ? ' ×' : ''}`))));

  pane.replaceChildren(bar, h('p.flag', { hidden: true }), h('div.page', {}, page), ...(write ? [h('div.tools.row', {},
    h('button.gray', { type: 'button', onclick: () => addCheck(n.checks.length) }, 'Checklist'),
    S.files !== false && h('label.pick', {}, 'Photo or file', h('input.vh', { type: 'file', multiple: true, onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } })),
    h('input.bare', { type: 'text', id: 'tag', 'aria-label': 'Add a tag', placeholder: 'Add tag', maxLength: 60, enterKeyHint: 'done', onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(e.target.value); } }, onblur: (e) => { if (e.target.value.trim()) addTag(e.target.value, true); } }))] : []));
  drawChecks(); showStatus();
}
function addTag(v, leaving) {
  const t = v.trim().replace(/^#+/, '').toLowerCase();
  if (t && !cur.tags.includes(t)) { cur.tags = [...cur.tags, t]; changed(); }
  drawNote();
  if (!leaving) $('#tag')?.focus();
}

function drawChecks() {
  const n = cur, edit = canEdit(n.book), write = edit && !reading;
  $('.checks').replaceChildren(...n.checks.map((c, i) => {
    const row = h('div.check' + (c.done ? '.done' : ''), {},
      h('input', { type: 'checkbox', 'aria-label': c.t || 'List item', checked: c.done, disabled: !edit, onchange: (e) => { c.done = e.target.checked; row.classList.toggle('done', c.done); changed(); } }),
      write ? h('input', { type: 'text', 'aria-label': 'List item', placeholder: 'List item', value: c.t, maxLength: 1000, enterKeyHint: 'next', oninput: (e) => { c.t = e.target.value; changed(); },
        onkeydown: (e) => {
          if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addCheck(i + 1); }
          if (e.key === 'Backspace' && !c.t) { e.preventDefault(); n.checks.splice(i, 1); changed(); drawChecks(); focusCheck(Math.max(0, i - 1)); }
        } }) : h('span', {}, c.t));
    return row;
  }));
}
const focusCheck = (i) => document.querySelectorAll('.check input[type=text]')[i]?.focus();
function addCheck(i) { cur.checks.splice(i, 0, { t: '', done: false }); changed(); drawChecks(); focusCheck(i); }

async function addFiles(files) {
  const n = cur;
  if (n.fresh && !store.get('draft:' + n.id)) { // the note has to exist before it can hold a file
    if (blank(n)) n.title = files[0].type.startsWith('image/') ? 'Photo' : files[0].name;
    changed();
  }
  for (const f of files) {
    if (f.size > 25 * 1024 * 1024) { toast(`${f.name} is over 25 MB, so it wasn’t added.`); continue; }
    toast(`Adding ${f.name}…`);
    try {
      await send(n.id);
      n.files.push(await upload(n.id, f));
      toast('Added.');
    } catch (e) { toast(e.offline ? 'You’re offline, so the file wasn’t added. Try again when you’re connected.' : e.message); }
  }
  if (cur === n) drawNote();
}
export const upload = (noteId, f) => api('POST', `notes/${noteId}/files`, f, { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'file') });
async function removeFile(f) {
  if (!confirm(`Remove ${f.name}? This can’t be undone.`)) return;
  try { await api('DELETE', 'files/' + f.id); cur.files = cur.files.filter((x) => x.id !== f.id); drawNote(); } catch (e) { oops(e); }
}

/* ---------- reading view: headings, bold, lists, links ---------- */
export function inline(text) {
  const out = []; let at = 0;
  for (const m of text.matchAll(/\*\*(.+?)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g)) {
    out.push(text.slice(at, m.index));
    out.push(m[1] ? h('strong', {}, m[1]) : h('a', { href: m[3] || m[0], target: '_blank', rel: 'noopener noreferrer' }, m[2] || m[0]));
    at = m.index + m[0].length;
  }
  return [...out, text.slice(at)];
}
export function render(text) {
  const root = h('div.read'); let ul, para = [];
  const flush = () => { if (para.length) root.append(h('p', {}, inline(para.join('\n')))); para = []; };
  for (const line of text.split('\n')) {
    const head = line.match(/^(#{1,3})\s+(.+)/), li = line.match(/^\s*[-*•]\s+(.+)/);
    if (!li) ul = null;
    if (head) { flush(); root.append(h('h' + (head[1].length + 2), {}, inline(head[2]))); }
    else if (li) { flush(); if (!ul) root.append(ul = h('ul')); ul.append(h('li', {}, inline(li[1]))); }
    else if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  return root;
}

/* ---------- panels ---------- */
export function panel(title, sub, ...kids) {
  $('dialog')?.close();
  const d = h('dialog', { 'aria-label': title, onclose: () => { const t = $('#toast'); document.body.append(t); d.remove(); }, onclick: (e) => { if (e.target === d) d.close(); } },
    h('div.body', {}, h('div.head', {}, h('div.grow', {}, h('h2', {}, title), sub && h('p', {}, sub)), h('button.gray', { type: 'button', onclick: () => d.close() }, 'Done')), ...kids));
  document.body.append(d);
  d.showModal();
  return d;
}
const line = (label, act, cls = '') => h('button' + cls, { type: 'button', onclick: act }, label);
const person = (p, i, note, ...end) => h('div', {}, h('span.dot.c' + (i % 5), { 'aria-hidden': 'true' }, initial(p.name)), h('span.grow', {}, h('b', {}, p.name + (p.email === S.me.email ? ' (you)' : '')), h('small', {}, note)), ...end);

function emailForm(label, extra, button, act, choices) {
  const err = h('p.err', { role: 'alert', hidden: true });
  const input = h('input', { type: 'text', inputMode: 'email', autocapitalize: 'none', spellcheck: false, id: 'invite', placeholder: choices?.length ? 'Name or email' : 'name@example.com', autocomplete: 'off', oninput: () => { err.hidden = true; suggest(); } });
  const picks = h('div.lines.picks');
  const matches = () => { const t = input.value.trim().toLowerCase(); return (choices || []).filter((p) => p.name.toLowerCase().includes(t) || p.email.includes(t)); };
  const suggest = () => picks.replaceChildren(...(matches().length ? [h('b.cap', {}, 'Already in Tuckaway')] : []), ...matches().slice(0, 6).map((p) => h('div', {}, h('span.dot.c4', { 'aria-hidden': 'true' }, initial(p.name)), h('span.grow', {}, h('b', {}, p.name), h('small', {}, p.email)), h('button.tint', { type: 'button', 'aria-label': `Add ${p.name}`, onclick: () => run(p.email) }, 'Add'))));
  const run = async (email) => {
    go.disabled = true;
    try { await act(email); } catch (x) { err.textContent = x.message; err.hidden = false; }
    go.disabled = false;
  };
  const go = h('button.primary', {}, button);
  queueMicrotask(suggest);
  return h('form', { noValidate: true, onsubmit: async (e) => {
    e.preventDefault();
    const typed = input.value.trim(), found = typed && !typed.includes('@') ? matches() : [];
    if (found.length > 1) { err.textContent = 'More than one person matches. Pick one below.'; err.hidden = false; return; }
    run(found[0]?.email || typed);
  } }, h('label.name', { htmlFor: 'invite' }, label), input, h('div.row', {}, extra, go), err, picks);
}
const inviteText = () => `I’ve set up a shared notebook for us. Open ${location.origin} and sign in with this email address.`;
const inviteBox = (email) => h('div.box', {},
  h('p', {}, h('b', {}, `${email} is on the list. `), 'Tuckaway doesn’t send email, so let them know yourself. Their address also has to be allowed in your Cloudflare Access policy.'),
  h('button.tint', { type: 'button', onclick: async () => {
    try { if (navigator.share) await navigator.share({ text: inviteText() }); else { await navigator.clipboard.writeText(inviteText()); toast('Copied. Paste it into a message.'); } } catch (e) { if (e.name !== 'AbortError') toast(inviteText()); }
  } }, navigator.share ? 'Send them the link' : 'Copy an invite message'));

function sharePanel(id, box) {
  const b = bookOf(id);
  if (!b) return;
  const own = b.role === 'own';
  const set = async (email, role) => { await api('PUT', `books/${id}/members`, { email, role }); await load(); if (cur) drawNote(); };
  const role = h('select', { id: 'role', 'aria-label': 'What they can do' }, h('option', { value: 'edit' }, 'Can edit'), h('option', { value: 'view' }, 'Can view'));
  panel(`Who can open ${b.name}`, own ? 'This covers every note in the notebook.' : 'Only the owner can change who has access.',
    own && emailForm('Add someone', role, 'Add', async (email) => {
      const r = await api('PUT', `books/${id}/members`, { email, role: role.value });
      await load(); if (cur) drawNote();
      sharePanel(id, r.added ? inviteBox(email) : null);
    }, (S.people || []).filter((p) => !b.members.some((x) => x.email === p.email))), box,
    h('div.lines', {}, h('b.cap', {}, 'Can open it now'), b.members.map((p, i) => person(p, i, p.started ? p.email : `${p.email} · hasn’t signed in yet`,
      own && p.role !== 'own' ? h('select.bare', { 'aria-label': `Access for ${p.name}`, onchange: async (e) => {
        try { await set(p.email, e.target.value === 'remove' ? null : e.target.value); } catch (x) { oops(x); }
        sharePanel(id);
      } }, h('option', { value: 'edit', selected: p.role === 'edit' }, 'Can edit'), h('option', { value: 'view', selected: p.role === 'view' }, 'Can view'), h('option', { value: 'remove' }, 'Remove'))
        : h('b', {}, { own: 'Owner', edit: 'Can edit', view: 'Can view' }[p.role])))),
    h('div.lines', {},
      own && line('Rename notebook', () => namePanel(b)),
      own ? line('Delete notebook', async () => { if (!confirm(`Delete ${b.name}? It has to be empty first.`)) return; try { await api('DELETE', 'books/' + id); $('dialog').close(); await load(); } catch (e) { oops(e); } }, '.danger')
        : line('Leave this notebook', async () => { if (!confirm(`Leave ${b.name}? You’ll need to be added again to come back.`)) return; try { await api('PUT', `books/${id}/members`, { email: S.me.email, role: null }); $('dialog').close(); if (cur?.book === id) closeNote(); await load(); } catch (e) { oops(e); } }, '.danger')));
}
function namePanel(b) {
  const err = h('p.err', { role: 'alert' });
  const input = h('input', { id: 'bookname', value: b?.name || '', maxLength: 60, placeholder: 'Recipes, Trips, Clients…', autocomplete: 'off' });
  const d = panel(b ? 'Rename notebook' : 'New notebook', b ? '' : 'It’s private until you share it.', h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const id = b?.id || uid();
    try { await api('PUT', 'books/' + id, { name: input.value }); d.close(); if (!b) book = id; await load(); if (cur) drawNote(); } catch (x) { err.textContent = x.message; }
  } }, h('label.name', { htmlFor: 'bookname' }, 'Name'), h('div.row', {}, input, h('button.primary.fit', {}, b ? 'Rename' : 'Create')), err));
  input.focus();
}
function notePanel() {
  const n = cur, edit = canEdit(n.book);
  const d = panel(n.title || 'Untitled', '', h('div.lines', {},
    edit && line(n.pinned ? 'Unpin' : 'Pin to the top', () => { n.pinned = n.pinned ? 0 : 1; if (!blank(n)) changed(); d.close(); }),
    line('History', () => historyPanel(n.id)),
    edit && line('Move to trash', async () => {
      d.close();
      try {
        const sent = !n.fresh || store.get('draft:' + n.id);
        if (sent) { await send(n.id); await api('DELETE', 'notes/' + n.id); }
        closeNote();
        if (!sent) return;
        await load();
        toast('Moved to trash', 'Undo', async () => { try { await api('POST', `notes/${n.id}/restore`, {}); await load(); location.hash = n.id; } catch (e) { oops(e); } });
      } catch (e) { oops(e); }
    }, '.danger')));
}
async function historyPanel(id) {
  try {
    await send(id).catch(() => {});
    const { versions } = await api('GET', `notes/${id}/versions`);
    panel('History', versions.length ? 'Older versions of this note, newest first.' : 'No older versions yet. They appear here as the note changes.', h('div.lines', {}, versions.map((v) =>
      line(h('span.grow', {}, h('b', {}, v.title || 'Untitled'), h('small', {}, `By ${v.name}, replaced ${ago(v.at)}${v.clash ? ' · edited at the same time as someone else' : ''}`), h('small', {}, (v.snip || v.checks.map((c) => c.t).join(', ')).slice(0, 120))), async () => {
        try {
          const old = await api('GET', `notes/${id}/versions/${v.id}`);
          const d = panel(old.title || 'Untitled', `By ${v.name}, replaced ${ago(v.at)}`, old.body.trim() && render(old.body), old.checks.length && h('ul', {}, old.checks.map((c) => h('li', {}, `${c.t}${c.done ? ' (done)' : ''}`))),
            h('div.row', {}, h('button.gray', { type: 'button', onclick: () => historyPanel(id) }, 'Back'), cur?.id === id && canEdit(cur.book) && h('button.primary', { type: 'button', onclick: () => { Object.assign(cur, old); changed(); drawNote(); d.close(); toast('Brought back. The version you replaced is in History too.'); } }, 'Bring this version back')));
        } catch (e) { oops(e); }
      }))));
  } catch (e) { oops(e); }
}
async function trashPanel() {
  try {
    const { notes } = await api('GET', 'trash');
    const again = async (p) => { try { await p; await load(); trashPanel(); } catch (e) { oops(e); } };
    panel('Trash', notes.length ? 'Notes are deleted for good after 30 days.' : 'The trash is empty.', h('div.lines', {}, notes.map((n) => h('div', {},
      h('span.grow', {}, h('b', {}, n.title || 'Untitled'), h('small', {}, `${bookOf(n.book)?.name || ''} · deleted ${ago(n.deleted)}`)),
      h('button.tint', { type: 'button', onclick: () => again(api('POST', `notes/${n.id}/restore`, {})) }, 'Restore'),
      h('button.danger', { type: 'button', 'aria-label': `Delete ${n.title || 'Untitled'} forever`, onclick: () => { if (confirm(`Delete “${n.title || 'Untitled'}” forever? This can’t be undone.`)) again(api('DELETE', `notes/${n.id}?forever`)); } }, 'Delete')))));
  } catch (e) { oops(e); }
}
async function peoplePanel(box) {
  try {
    const { people } = await api('GET', 'people');
    panel('People', 'Everyone who can sign in to this Tuckaway. They only see notebooks shared with them.',
      emailForm('Add someone', null, 'Add', async (email) => { await api('PUT', 'people', { email }); await load(); peoplePanel(inviteBox(email)); }), box instanceof Node && box,
      h('div.lines', {}, people.map((p, i) => person(p, i, p.started ? p.email : `${p.email} · hasn’t signed in yet`, p.admin ? h('b', {}, 'Admin') : h('button.danger', { type: 'button', 'aria-label': `Remove ${p.name}`, onclick: async () => {
        if (!confirm(`Remove ${p.name}? They lose access right away. Notebooks they shared pass to you; their private ones stay locked.`)) return;
        try { await api('DELETE', 'people', { email: p.email }); await load(); peoplePanel(); } catch (e) { oops(e); }
      } }, 'Remove')))));
  } catch (e) { oops(e); }
}
function settingsPanel() {
  const name = h('input', { id: 'myname', value: S.me.name, maxLength: 60, autocomplete: 'name' });
  const tools = import('/transfer.js');
  panel('Settings', `Signed in as ${S.me.email}`,
    h('form', { onsubmit: async (e) => { e.preventDefault(); try { await api('PUT', 'me', { name: name.value }); await load(); toast('Name saved.'); } catch (x) { oops(x); } } }, h('label.name', { htmlFor: 'myname' }, 'Your name'), h('div.row', {}, name, h('button.tint.fit', {}, 'Save'))),
    h('div.lines', {},
      S.me.admin && line('People', () => peoplePanel()),
      line('Trash', trashPanel),
      h('div', {}, h('span.grow', {}, h('b', {}, 'Bring in old notes'), h('small', {}, 'From an .enex export file')), h('label.pick', {}, 'Choose file', h('input.vh', { type: 'file', accept: '.enex', onchange: async (e) => { const f = e.target.files[0]; if (f) (await tools).importNotes(f); } }))),
      h('div', {}, h('span.grow', {}, h('b', {}, 'Export everything'), h('small', {}, 'A zip of plain text notes and files')), h('button.gray', { type: 'button', onclick: async (e) => { e.target.disabled = true; await (await tools).exportNotes(); e.target.disabled = false; } }, 'Export')),
      line('Sign out', async () => {
        await sendAll();
        if (store.keys('draft:').length && !confirm('Some edits haven’t been saved to the server yet. Sign out and lose them?')) return;
        store.clear(); location.href = '/cdn-cgi/access/logout';
      })), h('small', {}, `Tuckaway version ${VERSION.slice(0, 7)}`));
}

/* ---------- start ---------- */
function frame() {
  const glass = icon('M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.5 15.5L20 20');
  app.className = 'on';
  app.replaceChildren(h('nav.side', { 'aria-label': 'Notebooks' }),
    h('section.list', { 'aria-label': 'Notes' },
      h('header.mast', {}, brand(), h('button', { type: 'button', onclick: settingsPanel }, 'Settings')),
      h('div.top', {}, h('div.row', {}, h('h1'), h('button.tint.share', { type: 'button', onclick: () => sharePanel(book) }, 'Share')),
        h('div.find', {}, glass, h('input.bare', { id: 'search', type: 'search', 'aria-label': 'Search every notebook', placeholder: 'Search every notebook', autocomplete: 'off', oninput: onFind }))),
      h('div.chips'), h('div.items'), h('button.new.primary', { type: 'button', onclick: newNote }, 'New note')),
    h('main.note'));
  drawSide(); drawList(); drawNote();
}
function route() {
  const id = location.hash.slice(1);
  if (!id) { if (cur) closeNote(); } else if (cur?.id !== id) openNote(id);
}
async function start() {
  const saved = store.get('state');
  if (saved?.me) { S = { stamp: '', ...saved }; frame(); overlayDrafts(); drawList(); }
  try { await load0(); } catch (e) {
    if (e.message === 'not-invited') { store.clear(); app.className = ''; return app.replaceChildren(h('div.boot', {}, h('h1', {}, 'You’re not on the list yet'), h('p', {}, 'Ask whoever runs this Tuckaway to add your email address, then reload.'), h('p', {}, h('a', { href: '/cdn-cgi/access/logout' }, 'Sign in with a different address')))); }
    if (!S.me) return app.replaceChildren(h('p.boot', {}, e.message));
    oops(e);
  }
  route();
  addEventListener('popstate', route);
  addEventListener('online', poll);
  addEventListener('offline', showStatus);
  document.addEventListener('visibilitychange', () => (document.hidden ? sendAll() : poll()));
  setInterval(poll, 15000);
  sendAll();
  navigator.serviceWorker?.register('/sw.js').catch(() => {});
}
async function load0() { // the first load also draws the frame
  if (!S.me) { const s = await api('GET', 'state'); S = s; frame(); }
  await load();
}
start();
