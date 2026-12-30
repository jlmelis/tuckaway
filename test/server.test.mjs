import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { fakeDB, fakeR2, access } from './fake.mjs';

const env = { DB: fakeDB(), FILES: fakeR2() };
const O = 'https://notes.test';
async function call(who, method, path, data, extra = {}) {
  const raw = data instanceof Uint8Array;
  const r = await worker.fetch(new Request(O + path, {
    method, body: data === undefined ? undefined : raw ? data : JSON.stringify(data),
    headers: { ...(method === 'GET' ? {} : { origin: O }), ...extra },
  }), env, access(who && `${who}@x.com`));
  const type = r.headers.get('content-type') || '';
  return { status: r.status, headers: r.headers, data: type.includes('json') ? await r.json() : await r.text() };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const no = async (status, ...a) => { const r = await call(...a); assert.equal(r.status, status, JSON.stringify(r.data)); return r.data; };
const BOOK = 'book-house', NOTE = 'note-paint';
const note = (o = {}) => ({ base: 0, book: BOOK, title: 'Hallway paint', body: 'Harbour won the vote', checks: [{ t: 'Buy rollers', done: false }], tags: ['DIY'], pinned: false, ...o });

before(async () => {
  assert.equal((await ok('sam', 'GET', '/api/state')).me.admin, true);
  await ok('sam', 'PUT', `/api/books/${BOOK}`, { name: 'House' });
  await ok('sam', 'PUT', `/api/books/${BOOK}/members`, { email: 'Priya@x.com', role: 'edit' });
  await ok('sam', 'PUT', `/api/books/${BOOK}/members`, { email: 'jo@x.com', role: 'view' });
  await ok('sam', 'PUT', '/api/people', { email: 'lee@x.com' });
  await ok('sam', 'PUT', `/api/notes/${NOTE}`, note());
});

test('no Access, no data', async () => {
  assert.match(await no(403, null, 'GET', '/'), /sign-in is off/);
  await no(403, null, 'GET', '/api/state');
});
test('strangers are kept out, and only the first person becomes admin', async () => {
  assert.equal((await no(403, 'stranger', 'GET', '/api/state')).error, 'not-invited');
  assert.equal((await ok('priya', 'GET', '/api/state')).me.admin, false);
});
test('requests from other sites are refused', async () => {
  await no(403, 'sam', 'PUT', `/api/books/${BOOK}`, { name: 'x' }, { origin: 'https://evil.test' });
});
test('editor edits, viewer reads, outsider sees nothing', async () => {
  await ok('jo', 'GET', `/api/notes/${NOTE}`);
  await no(403, 'jo', 'PUT', `/api/notes/${NOTE}`, note({ base: 1, body: 'x' }));
  await no(403, 'jo', 'DELETE', `/api/notes/${NOTE}`);
  await no(403, 'jo', 'PUT', '/api/notes/jo-new-note', note());
  for (const [m, p, d] of [['GET', ''], ['PUT', '', note({ base: 1 })], ['DELETE', ''], ['GET', '/versions'], ['POST', '/restore', {}]]) await no(404, 'lee', m, `/api/notes/${NOTE}${p}`, d);
  assert.equal((await ok('lee', 'GET', '/api/search?q=harbour')).notes.length, 0);
  assert.equal((await ok('lee', 'GET', '/api/export')).notes.length, 0);
  assert.deepEqual((await ok('lee', 'GET', '/api/state')).books.map((b) => b.name), ['Just me']);
});
test('only owners share; only the admin brings in new people', async () => {
  await no(403, 'priya', 'PUT', `/api/books/${BOOK}/members`, { email: 'lee@x.com', role: 'edit' });
  await no(403, 'jo', 'PUT', `/api/books/${BOOK}/members`, { email: 'jo@x.com', role: 'edit' });
  await no(400, 'sam', 'PUT', `/api/books/${BOOK}/members`, { email: 'lee@x.com', role: 'own' });
  await ok('priya', 'PUT', '/api/books/priya-book', { name: 'Recipes' });
  await no(403, 'priya', 'PUT', '/api/books/priya-book/members', { email: 'new@x.com', role: 'edit' });
  await ok('priya', 'PUT', '/api/books/priya-book/members', { email: 'sam@x.com', role: 'edit' });
  await no(403, 'priya', 'GET', '/api/people');
  await no(403, 'priya', 'PUT', `/api/books/${BOOK}`, { name: 'Mine now' });
});
test('sharing offers everyone in Tuckaway by name, and nobody who was removed', async () => {
  await ok('sam', 'PUT', '/api/people', { email: 'gone@x.com' });
  assert.ok((await ok('priya', 'GET', '/api/state')).people.some((p) => p.email === 'gone@x.com'));
  await ok('sam', 'DELETE', '/api/people', { email: 'gone@x.com' });
  const people = (await ok('priya', 'GET', '/api/state')).people;
  assert.ok(people.some((p) => p.name === 'Lee') && !people.some((p) => p.email === 'gone@x.com'));
});
test('moving a note needs edit rights at both ends', async () => {
  await no(404, 'priya', 'PUT', `/api/notes/${NOTE}`, note({ base: 1, book: 'nowhere-here' }));
  const jo = (await ok('jo', 'GET', '/api/state')).books.find((b) => b.name === 'Just me').id;
  await no(404, 'priya', 'PUT', `/api/notes/${NOTE}`, note({ base: 1, book: jo }));
});
test('search finds titles, text, checklists, tags and accents, and marks the hit', async () => {
  await ok('sam', 'PUT', '/api/notes/note-lisbon', note({ title: 'Lisbon', body: 'Stay near Graça "for" the views', tags: ['travel'], checks: [] }));
  for (const q of ['hall', 'harbour vote', 'rollers', 'diy']) assert.equal((await ok('jo', 'GET', `/api/search?q=${encodeURIComponent(q)}`)).notes[0]?.id, NOTE, q);
  assert.match((await ok('sam', 'GET', '/api/search?q=graca')).notes[0].snip, /\u0002Graça\u0003/);
  for (const q of ['"', '" OR *', 'a AND', 'NEAR(', '']) await ok('sam', 'GET', `/api/search?q=${encodeURIComponent(q)}`);
});
test('two people edit at once: newest wins, the other is kept', async () => {
  const id = 'note-clash';
  await ok('sam', 'PUT', `/api/notes/${id}`, note({ body: 'start' }));
  const a = await ok('priya', 'PUT', `/api/notes/${id}`, note({ base: 1, body: 'from Priya' }));
  assert.equal(a.clash, null);
  const b = await ok('sam', 'PUT', `/api/notes/${id}`, note({ base: 1, body: 'from Sam' }));
  assert.equal(b.clash, 'Priya');
  assert.equal((await ok('jo', 'GET', `/api/notes/${id}`)).body, 'from Sam');
  const v = (await ok('jo', 'GET', `/api/notes/${id}/versions`)).versions;
  assert.deepEqual(v.map((x) => x.snip), ['from Priya', 'start']);
  assert.equal((await ok('jo', 'GET', `/api/notes/${id}/versions/${v[0].id}`)).body, 'from Priya');
  await no(404, 'sam', 'GET', `/api/notes/${NOTE}/versions/${v[0].id}`);
  // A repeated save (say, the reply was lost) changes nothing.
  assert.equal((await ok('sam', 'PUT', `/api/notes/${id}`, note({ base: 1, body: 'from Sam' }))).rev, b.rev);
});
test('simultaneous saves lose nothing', async () => {
  const id = 'note-race1';
  await ok('sam', 'PUT', `/api/notes/${id}`, note({ body: 'start' }));
  await Promise.all(['sam', 'priya', 'sam', 'priya'].map((w, i) => ok(w, 'PUT', `/api/notes/${id}`, note({ base: 1, body: `v${i}` }))));
  const all = [(await ok('sam', 'GET', `/api/notes/${id}`)).body, ...(await ok('sam', 'GET', `/api/notes/${id}/versions`)).versions.map((v) => v.snip)];
  assert.deepEqual(all.sort(), ['start', 'v0', 'v1', 'v2', 'v3']);
});
test('files follow the note’s access and are served safely', async () => {
  const png = new Uint8Array([1, 2, 3]);
  const f = await ok('priya', 'POST', `/api/notes/${NOTE}/files`, png, { 'content-type': 'image/png', 'x-name': encodeURIComponent('swatch é.png') });
  const h = await ok('priya', 'POST', `/api/notes/${NOTE}/files`, png, { 'content-type': 'text/html', 'x-name': 'x.html' });
  assert.equal((await call('jo', 'GET', `/api/files/${f.id}`)).headers.get('content-type'), 'image/png');
  const r = await call('jo', 'GET', `/api/files/${h.id}`);
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.match(r.headers.get('content-disposition'), /^attachment/);
  await no(404, 'lee', 'GET', `/api/files/${f.id}`);
  await no(404, 'lee', 'DELETE', `/api/files/${f.id}`);
  await no(403, 'jo', 'DELETE', `/api/files/${f.id}`);
  await no(403, 'jo', 'POST', `/api/notes/${NOTE}/files`, png);
  assert.equal((await ok('sam', 'GET', '/api/search?q=swatch')).notes[0].id, NOTE);
  await ok('sam', 'DELETE', `/api/files/${h.id}`);
});
test('trash, restore, delete forever, and the 30-day clean-up', async () => {
  const id = 'note-trash';
  await ok('sam', 'PUT', `/api/notes/${id}`, note({ title: 'Zebra' }));
  const f = await ok('sam', 'POST', `/api/notes/${id}/files`, new Uint8Array([1]), { 'content-type': 'image/png' });
  await no(400, 'sam', 'DELETE', `/api/notes/${id}?forever`);
  await ok('priya', 'DELETE', `/api/notes/${id}`);
  await no(410, 'sam', 'GET', `/api/notes/${id}`);
  await no(410, 'sam', 'GET', `/api/files/${f.id}`);
  await no(410, 'sam', 'PUT', `/api/notes/${id}`, note({ base: 1, body: 'late edit' }));
  assert.equal((await ok('sam', 'GET', '/api/search?q=zebra')).notes.length, 0);
  assert.equal((await ok('jo', 'GET', '/api/trash')).notes.length, 0);
  assert.equal((await ok('sam', 'GET', '/api/trash')).notes[0].id, id);
  await ok('sam', 'POST', `/api/notes/${id}/restore`, {});
  await ok('sam', 'DELETE', `/api/notes/${id}`);
  await worker.scheduled({}, env);
  assert.ok(env.FILES.m.has(f.id));
  env.DB.raw.exec(`UPDATE notes SET deleted = 5 WHERE id = '${id}'`);
  await worker.scheduled({}, env);
  assert.ok(!env.FILES.m.has(f.id));
  await no(404, 'sam', 'GET', `/api/notes/${id}`);
  await no(410, 'sam', 'PUT', `/api/notes/${id}`, note({ base: 1 }));
});
test('presence and change stamps', async () => {
  const s1 = (await ok('sam', 'GET', `/api/pulse?note=${NOTE}&editing=1`)).stamp;
  assert.deepEqual((await ok('jo', 'GET', `/api/pulse?note=${NOTE}`)).editing, ['Sam']);
  assert.deepEqual((await ok('lee', 'GET', `/api/pulse?note=${NOTE}`)).editing, []);
  await ok('priya', 'PUT', '/api/notes/note-stamp', note());
  assert.notEqual((await ok('sam', 'GET', '/api/pulse')).stamp, s1);
});
test('import dates are kept, future ones are not', async () => {
  await ok('sam', 'PUT', '/api/notes/note-old1', note({ created: 1e12, updated: 1.1e12 }));
  assert.equal((await ok('sam', 'GET', '/api/notes/note-old1')).updated, 1.1e12);
  await ok('sam', 'PUT', '/api/notes/note-fut1', note({ updated: 9e15 }));
  assert.ok((await ok('sam', 'GET', '/api/notes/note-fut1')).updated <= Date.now());
});
test('leaving, notebook deletion, and removing a person', async () => {
  await no(400, 'sam', 'PUT', `/api/books/${BOOK}/members`, { email: 'sam@x.com', role: null });
  await no(400, 'sam', 'DELETE', `/api/books/${BOOK}`);
  await ok('jo', 'PUT', `/api/books/${BOOK}/members`, { email: 'jo@x.com', role: null });
  await no(404, 'jo', 'GET', `/api/notes/${NOTE}`);
  await no(400, 'jo', 'DELETE', `/api/books/${(await ok('jo', 'GET', '/api/state')).books[0].id}`);
  const secret = (await ok('priya', 'GET', '/api/state')).books.find((b) => b.name === 'Just me').id;
  await no(400, 'sam', 'DELETE', '/api/people', { email: 'sam@x.com' });
  await ok('sam', 'DELETE', '/api/people', { email: 'priya@x.com' });
  await no(403, 'priya', 'GET', '/api/state');
  const mine = (await ok('sam', 'GET', '/api/state')).books;
  assert.equal(mine.find((b) => b.id === 'priya-book').role, 'own');
  assert.ok(!mine.some((b) => b.id === secret));
  await ok('sam', 'PUT', '/api/people', { email: 'priya@x.com' });
  assert.deepEqual((await ok('priya', 'GET', '/api/state')).books.map((b) => b.id), [secret]);
});
