// Tuckaway server. One Worker, one D1 database, one R2 bucket, no dependencies.
// Cloudflare Access proves who someone is. This file decides what they may open.
import { SCHEMA, COLUMNS } from './schema.js';
import { frontDoor } from './door.js';
import { ASSETS, VERSION } from './assets.js';

const DAY = 86400000;
const MAX_NOTE = 1_000_000; // characters
const MAX_FILE = 25 * 1024 * 1024;
const HISTORY_GAP = 10 * 60000; // your own edits make a new history entry at most this often
const HISTORY_KEEP = 50;
const TRASH_DAYS = 30;
const INLINE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);
const ID = /^[A-Za-z0-9-]{8,64}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const CSP = "default-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin' };

class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...SAFE, 'content-type': 'application/json', 'cache-control': 'no-store' } });
const parse = (s) => { try { return JSON.parse(s); } catch { return []; } };
const newId = () => crypto.randomUUID();

let ready; // schema check, once per running copy
async function prepare(env) {
  ready ??= (async () => {
    await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
    const has = (t, c) => env.DB.prepare(`SELECT ${c} FROM ${t} LIMIT 0`).all().then(() => true, () => false);
    for (const [t, c, type] of COLUMNS) {
      if (await has(t, c)) continue;
      // Two copies starting together may both try; the second one finds it done.
      await env.DB.prepare(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`).run().catch(async (e) => { if (!(await has(t, c))) throw e; });
    }
  })();
  try { await ready; } catch (e) { ready = undefined; throw e; }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      // Fail closed: with Access off, nobody gets anything but setup help.
      if (!ctx.access) return page(SETUP, 403);
      const identity = await ctx.access.getIdentity();
      const email = String(identity?.email || '').trim().toLowerCase();
      if (!EMAIL.test(email)) return page('<h1>No email address</h1><p>Tuckaway needs a sign-in method that shares your email address.</p>', 403);

      const asset = ASSETS[url.pathname === '/' ? '/index.html' : url.pathname];
      if (asset && request.method === 'GET') {
        return new Response(asset.base64 ? Uint8Array.from(atob(asset.body), (c) => c.charCodeAt(0)) : asset.body, { headers: { ...SAFE, 'content-type': asset.type, 'content-security-policy': CSP, 'cache-control': 'no-cache' } });
      }
      if (!url.pathname.startsWith('/api/')) return page('<h1>Nothing here</h1><p><a href="/">Back to your notes</a></p>', 404);
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) throw new Fail(403, 'That request came from another site.');

      await prepare(env);
      const me = await signIn(env, email, identity.name);
      return await route(request, env, url, me, frontDoor(env, ctx.access.aud, identity.account_id));
    } catch (e) {
      if (e instanceof Fail) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong on the server.' }, 500);
    }
  },
  async scheduled(_event, env) {
    await prepare(env);
    const old = await env.DB.prepare('SELECT id FROM notes WHERE deleted > 0 AND deleted < ? LIMIT 200').bind(Date.now() - TRASH_DAYS * DAY).all();
    await purge(env, old.results.map((r) => r.id));
    await env.DB.prepare('DELETE FROM presence WHERE at < ?').bind(Date.now() - DAY).run();
  },
};

/* ---------- people ---------- */

async function signIn(env, email, name) {
  let u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (!u) {
    // The very first person in becomes the admin. After that, people must be added.
    await env.DB.prepare('INSERT INTO users (email, name, admin, disabled, started, created) SELECT ?, ?, 1, 0, 0, ? WHERE NOT EXISTS (SELECT 1 FROM users)')
      .bind(email, cleanName(name) || nameFrom(email), Date.now()).run();
    u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  }
  if (!u || u.disabled) throw new Fail(403, 'not-invited');
  if (!u.started) {
    const id = newId();
    const claimed = await env.DB.prepare('UPDATE users SET started = 1, name = ? WHERE email = ? AND started = 0').bind(cleanName(name) || u.name, email).run();
    if (claimed.meta.changes) {
      await env.DB.batch([
        env.DB.prepare('INSERT INTO books (id, name, rev, created) VALUES (?, ?, 1, ?)').bind(id, 'Just me', Date.now()),
        env.DB.prepare("INSERT INTO members (book_id, email, role) VALUES (?, ?, 'own')").bind(id, email),
        // Let the people they share with see that they've arrived.
        env.DB.prepare('UPDATE books SET rev = rev + 1 WHERE id IN (SELECT book_id FROM members WHERE email = ?)').bind(email),
      ]);
    }
    u.name = cleanName(name) || u.name;
  }
  return u;
}
const cleanName = (n) => { const s = String(n || '').trim().slice(0, 60); return s.includes('@') ? '' : s; };
const nameFrom = (email) => { const n = email.split('@')[0]; return n[0].toUpperCase() + n.slice(1); };
function cleanEmail(v) {
  const e = String(v || '').trim().toLowerCase();
  if (!EMAIL.test(e) || e.length > 200) throw new Fail(400, 'Enter a full email address.');
  return e;
}
async function addPerson(env, email, name) {
  await env.DB.prepare('INSERT INTO users (email, name, admin, disabled, started, created) VALUES (?, ?, 0, 0, 0, ?) ON CONFLICT(email) DO UPDATE SET disabled = 0')
    .bind(email, cleanName(name) || nameFrom(email), Date.now()).run();
}

/* ---------- access checks: every note and file goes through these ---------- */

async function roleIn(env, me, book) {
  const m = await env.DB.prepare('SELECT role FROM members WHERE book_id = ? AND email = ?').bind(book, me.email).first();
  return m?.role;
}
async function needRole(env, me, book, wanted) {
  const role = await roleIn(env, me, book);
  if (!role) throw new Fail(404, 'That notebook is not here, or is not shared with you.');
  if (wanted === 'own' && role !== 'own') throw new Fail(403, 'Only the notebook’s owner can do that.');
  if (wanted === 'edit' && role === 'view') throw new Fail(403, 'You can view this notebook, not change it.');
  return role;
}
async function getNote(env, me, id, wanted, trashed = false) {
  const n = await env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(id).first();
  if (!n || !(await roleIn(env, me, n.book_id))) throw new Fail(404, 'That note is not here, or is not shared with you.');
  await needRole(env, me, n.book_id, wanted);
  if (n.deleted && !trashed) throw new Fail(410, 'That note is in the trash.');
  return n;
}

/* ---------- routes ---------- */

async function body(request) {
  if (Number(request.headers.get('content-length')) > MAX_NOTE * 4) throw new Fail(413, 'That is too large.');
  const b = await request.json().catch(() => null);
  if (!b || typeof b !== 'object') throw new Fail(400, 'That request was not readable.');
  return b;
}

async function route(request, env, url, me, door) {
  const [, , kind, id, sub, subId] = url.pathname.split('/');
  const m = request.method;
  const db = env.DB;
  if (id && kind !== 'people' && !ID.test(id)) throw new Fail(404, 'Not found.');

  if (kind === 'state' && m === 'GET') return json(await state(env, me));
  if (kind === 'pulse' && m === 'GET') return json(await pulse(env, me, url));
  if (kind === 'search' && m === 'GET') return json(await search(env, me, url.searchParams.get('q'), url.searchParams.get('book')));
  if (kind === 'bulk' && m === 'POST') return json(await bulk(env, me, await body(request)));
  if (kind === 'trash' && m === 'GET') {
    const r = await db.prepare('SELECT n.id, n.title, n.book_id AS book, n.deleted, substr(n.body, 1, 160) AS snip FROM notes n JOIN members m ON m.book_id = n.book_id WHERE m.email = ? AND m.role != ? AND n.deleted > 0 ORDER BY n.deleted DESC LIMIT 200').bind(me.email, 'view').all();
    return json({ notes: r.results });
  }
  if (kind === 'export' && m === 'GET') {
    const r = await db.prepare('SELECT n.n, n.id, n.title, n.body, n.checks, n.tags, n.created, n.updated, b.name AS book FROM notes n JOIN members m ON m.book_id = n.book_id JOIN books b ON b.id = n.book_id WHERE m.email = ? AND n.deleted = 0 AND n.n > ? ORDER BY n.n LIMIT 50').bind(me.email, Number(url.searchParams.get('after')) || 0).all();
    const files = r.results.length ? (await db.prepare(`SELECT id, note_id, name FROM files WHERE note_id IN (${r.results.map(() => '?').join()})`).bind(...r.results.map((x) => x.id)).all()).results : [];
    return json({ notes: r.results.map((n) => ({ ...n, checks: parse(n.checks), tags: parse(n.tags), files: files.filter((f) => f.note_id === n.id) })) });
  }

  if (kind === 'me' && m === 'PUT') {
    const name = cleanName((await body(request)).name);
    if (!name) throw new Fail(400, 'Enter a name.');
    await db.batch([
      db.prepare('UPDATE users SET name = ? WHERE email = ?').bind(name, me.email),
      db.prepare('UPDATE books SET rev = rev + 1 WHERE id IN (SELECT book_id FROM members WHERE email = ?)').bind(me.email),
    ]);
    return json({ ok: true });
  }

  if (kind === 'people') {
    if (!me.admin) throw new Fail(403, 'Only the admin can manage people.');
    if (m === 'GET') {
      const people = (await db.prepare('SELECT email, name, admin, started FROM users WHERE disabled = 0 ORDER BY admin DESC, name').all()).results;
      const { emails, ...state } = await door.list();
      return json({ people: people.map((p) => ({ ...p, locked: !!emails && !p.admin && !emails.includes(p.email) })), door: state });
    }
    if (m === 'POST') { // let everyone on Tuckaway's list sign in
      const all = (await db.prepare('SELECT email FROM users WHERE disabled = 0').all()).results;
      return json({ door: await door.add(...all.map((p) => p.email)) });
    }
    const b = await body(request);
    const email = cleanEmail(b.email);
    if (m === 'PUT') {
      const share = (Array.isArray(b.books) ? b.books : []).slice(0, 30);
      for (const x of share) {
        if (!ID.test(String(x?.id)) || !['edit', 'view'].includes(x.role)) throw new Fail(400, 'Pick notebooks to share.');
        await needRole(env, me, x.id, 'own');
      }
      await addPerson(env, email, b.name);
      if (share.length && email !== me.email) {
        await db.batch(share.flatMap((x) => [
          db.prepare("INSERT INTO members (book_id, email, role) VALUES (?, ?, ?) ON CONFLICT(book_id, email) DO UPDATE SET role = excluded.role WHERE role != 'own'").bind(x.id, email, x.role), bump(db, x.id)]));
      }
      return json({ ok: true, door: await door.add(email) });
    }
    if (m === 'DELETE') {
      if (email === me.email) throw new Fail(400, 'You can’t remove yourself.');
      // Their shared notebooks pass to the admin so nobody else loses them. Their private ones stay sealed.
      const owned = (await db.prepare("SELECT m.book_id AS id FROM members m WHERE m.email = ? AND m.role = 'own' AND EXISTS (SELECT 1 FROM members o WHERE o.book_id = m.book_id AND o.email != m.email)").bind(email).all()).results;
      await db.batch([
        db.prepare('UPDATE users SET disabled = 1 WHERE email = ?').bind(email),
        db.prepare('UPDATE books SET rev = rev + 1 WHERE id IN (SELECT book_id FROM members WHERE email = ?)').bind(email),
        ...owned.map((b) => db.prepare("INSERT INTO members (book_id, email, role) VALUES (?, ?, 'own') ON CONFLICT(book_id, email) DO UPDATE SET role = 'own'").bind(b.id, me.email)),
        db.prepare('DELETE FROM members WHERE email = ? AND EXISTS (SELECT 1 FROM members o WHERE o.book_id = members.book_id AND o.email != members.email)').bind(email),
      ]);
      return json({ ok: true, door: await door.remove(email, me.email) });
    }
  }

  if (kind === 'books') {
    if (m === 'PUT' && sub === 'members') return json(await setMember(env, me, id, await body(request), door));
    if (m === 'PUT' && sub === 'mine') { // how this person keeps the notebook: nobody else sees it
      await needRole(env, me, id, 'view');
      const b = await body(request);
      await db.batch([db.prepare('UPDATE members SET starred = ?, shelf = ? WHERE book_id = ? AND email = ?').bind(b.starred ? 1 : 0, cleanName(b.shelf), id, me.email), bump(db, id)]);
      return json({ ok: true });
    }
    if (m === 'PUT' && !sub) {
      const b = await body(request);
      const name = cleanName(b.name), color = Number.isInteger(b.color) && b.color >= 0 && b.color < 10 ? b.color : null;
      if (!name) throw new Fail(400, 'Give the notebook a name.');
      if (await db.prepare('SELECT 1 FROM books WHERE id = ?').bind(id).first()) {
        await needRole(env, me, id, 'own');
        await db.prepare('UPDATE books SET name = ?, color = coalesce(?, color), rev = rev + 1 WHERE id = ?').bind(name, color, id).run();
      } else {
        await db.batch([
          db.prepare('INSERT INTO books (id, name, rev, created, color) VALUES (?, ?, 1, ?, ?)').bind(id, name, Date.now(), color),
          db.prepare("INSERT INTO members (book_id, email, role) VALUES (?, ?, 'own')").bind(id, me.email),
        ]);
      }
      return json({ ok: true });
    }
    if (m === 'DELETE' && !sub) {
      await needRole(env, me, id, 'own');
      if (await db.prepare('SELECT 1 FROM notes WHERE book_id = ? AND deleted = 0').bind(id).first()) throw new Fail(400, 'Move or delete its notes first.');
      if ((await db.prepare("SELECT count(*) AS c FROM members WHERE email = ? AND role = 'own'").bind(me.email).first()).c < 2) throw new Fail(400, 'This is your only notebook, so it has to stay.');
      const gone = await db.prepare('SELECT id FROM notes WHERE book_id = ?').bind(id).all();
      await purge(env, gone.results.map((r) => r.id));
      await db.batch([db.prepare('DELETE FROM members WHERE book_id = ?').bind(id), db.prepare('DELETE FROM books WHERE id = ?').bind(id)]);
      return json({ ok: true });
    }
  }

  if (kind === 'notes' && id) {
    if (!sub) {
      if (m === 'GET') return json(await fullNote(env, await getNote(env, me, id, 'view')));
      if (m === 'PUT') return json(await saveNote(env, me, id, await body(request)));
      if (m === 'DELETE') {
        const n = await getNote(env, me, id, 'edit', true);
        if (url.searchParams.has('forever')) { if (!n.deleted) throw new Fail(400, 'Move it to the trash first.'); await purge(env, [id]); }
        else await db.batch([db.prepare('UPDATE notes SET deleted = ? WHERE id = ?').bind(Date.now(), id), bump(db, n.book_id)]);
        return json({ ok: true });
      }
    }
    if (sub === 'restore' && m === 'POST') {
      const n = await getNote(env, me, id, 'edit', true);
      await db.batch([db.prepare('UPDATE notes SET deleted = 0 WHERE id = ?').bind(id), bump(db, n.book_id)]);
      return json({ ok: true });
    }
    if (sub === 'versions' && m === 'GET') {
      await getNote(env, me, id, 'view');
      if (subId) {
        const v = await db.prepare('SELECT * FROM versions WHERE id = ? AND note_id = ?').bind(subId, id).first();
        if (!v) throw new Fail(404, 'That version is gone.');
        return json({ title: v.title, body: v.body, checks: parse(v.checks), tags: parse(v.tags) });
      }
      return json({ versions: (await db.prepare('SELECT v.id, v.title, v.at, v.clash, coalesce(u.name, v.by) AS name, substr(v.body, 1, 200) AS snip, v.checks FROM versions v LEFT JOIN users u ON u.email = v.by WHERE v.note_id = ? ORDER BY v.id DESC').bind(id).all()).results.map((v) => ({ ...v, checks: parse(v.checks) })) });
    }
    if (sub === 'files' && m === 'POST') return json(await addFile(request, env, me, id));
  }

  if (kind === 'files' && id) {
    const f = await db.prepare('SELECT * FROM files WHERE id = ?').bind(id).first();
    if (!f) throw new Fail(404, 'That file is not here.');
    if (m === 'GET') {
      await getNote(env, me, f.note_id, 'view');
      const o = await env.FILES?.get(f.id);
      if (!o) throw new Fail(404, 'That file is missing from storage.');
      const inline = INLINE.has(f.type);
      return new Response(o.body, { headers: { ...SAFE, 'content-type': inline ? f.type : 'application/octet-stream', 'content-length': String(f.size), 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, no-cache' } });
    }
    if (m === 'DELETE') {
      const n = await getNote(env, me, f.note_id, 'edit');
      await env.FILES?.delete(f.id);
      await db.batch([db.prepare('DELETE FROM files WHERE id = ?').bind(id), ...index(db, n.id), bump(db, n.book_id)]);
      return json({ ok: true });
    }
  }
  throw new Fail(404, 'Not found.');
}

const bump = (db, book) => db.prepare('UPDATE books SET rev = rev + 1 WHERE id = ?').bind(book);

async function state(env, me) {
  const [books, members, notes, people] = await env.DB.batch([
    env.DB.prepare('SELECT b.id, b.name, b.color, m.role, m.starred, m.shelf, b.rev FROM members m JOIN books b ON b.id = m.book_id WHERE m.email = ? ORDER BY b.created').bind(me.email),
    env.DB.prepare("SELECT o.book_id AS book, o.email, o.role, u.name, u.started FROM members m JOIN members o ON o.book_id = m.book_id JOIN users u ON u.email = o.email WHERE m.email = ? ORDER BY o.role = 'own' DESC, u.name").bind(me.email),
    env.DB.prepare(`SELECT n.id, n.book_id AS book, n.title, substr(n.body, 1, 160) AS snip, substr(n.checks, 1, 2000) AS checks, n.tags, n.pinned, n.rev, n.created, n.updated, coalesce(u.name, n.updated_by) AS name, (SELECT f.id FROM files f WHERE f.note_id = n.id AND f.type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif') ORDER BY f.at LIMIT 1) AS pic FROM members m JOIN notes n ON n.book_id = m.book_id LEFT JOIN users u ON u.email = n.updated_by WHERE m.email = ? AND n.deleted = 0 ORDER BY n.pinned DESC, n.updated DESC`).bind(me.email),
    // Names to pick from when sharing. Everyone here was let in by the admin.
    env.DB.prepare('SELECT email, name FROM users WHERE disabled = 0 ORDER BY name COLLATE NOCASE'),
  ]);
  return {
    me: { email: me.email, name: me.name, admin: !!me.admin }, files: !!env.FILES, stamp: stampOf(books.results), people: people.results,
    books: books.results.map((b) => ({ ...b, members: members.results.filter((x) => x.book === b.id) })),
    notes: notes.results.map((n) => ({ ...n, tags: parse(n.tags), checks: undefined, snip: n.snip || checkText(n.checks) })),
  };
}
// The checklist was cut short for speed, so read the texts out rather than parsing it.
const checkText = (s) => [...s.matchAll(/"t":("(?:[^"\\]|\\.)*")/g)].map((x) => JSON.parse(x[1])).filter(Boolean).join(', ').slice(0, 200);
const stampOf = (rows) => rows.map((b) => `${b.id}:${b.rev}:${b.role}`).join();

async function pulse(env, me, url) {
  const note = url.searchParams.get('note');
  const books = await env.DB.prepare('SELECT b.id, m.role, b.rev FROM members m JOIN books b ON b.id = m.book_id WHERE m.email = ? ORDER BY b.created').bind(me.email).all();
  let editing = [];
  if (note && ID.test(note)) {
    const n = await getNote(env, me, note, 'view', true).catch(() => null);
    if (n) {
      if (url.searchParams.has('editing')) await env.DB.prepare('INSERT INTO presence (note_id, email, at) VALUES (?, ?, ?) ON CONFLICT(note_id, email) DO UPDATE SET at = excluded.at').bind(note, me.email, Date.now()).run();
      editing = (await env.DB.prepare('SELECT u.name FROM presence p JOIN users u ON u.email = p.email WHERE p.note_id = ? AND p.email != ? AND p.at > ?').bind(note, me.email, Date.now() - 45000).all()).results.map((r) => r.name);
    }
  }
  return { stamp: stampOf(books.results), editing, version: VERSION };
}

async function search(env, me, q, book) {
  const words = String(q || '').slice(0, 200).match(/[\p{L}\p{N}]+/gu);
  if (!words) return { notes: [] };
  const r = await env.DB.prepare("SELECT n.id, n.book_id AS book, n.title, n.tags, n.pinned, n.rev, n.updated, coalesce(u.name, n.updated_by) AS name, snippet(notes_fts, -1, char(2), char(3), '…', 18) AS snip FROM notes_fts JOIN notes n ON n.n = notes_fts.rowid JOIN members m ON m.book_id = n.book_id AND m.email = ? LEFT JOIN users u ON u.email = n.updated_by WHERE notes_fts MATCH ? AND n.deleted = 0 AND (? = '' OR n.book_id = ?) ORDER BY bm25(notes_fts, 8, 1, 4) LIMIT 100")
    .bind(me.email, words.slice(0, 12).map((w) => `"${w}"*`).join(' '), book || '', book || '').all();
  return { notes: r.results.map((n) => ({ ...n, tags: parse(n.tags) })) };
}

async function setMember(env, me, book, b, door) {
  const email = cleanEmail(b.email);
  const role = b.role;
  if (role !== null && role !== 'edit' && role !== 'view') throw new Fail(400, 'Pick “Can edit” or “Can view”.');
  const mine = await needRole(env, me, book, 'view');
  const leaving = email === me.email && role === null;
  if (!leaving && mine !== 'own') throw new Fail(403, 'Only the notebook’s owner can do that.');
  if (email === me.email && mine === 'own') throw new Fail(400, 'You own this notebook, so your access can’t change.');
  const target = await env.DB.prepare('SELECT role FROM members WHERE book_id = ? AND email = ?').bind(book, email).first();
  if (target?.role === 'own' && !leaving) throw new Fail(400, 'They own this notebook too, so their access can’t change.');
  if (role === null) {
    await env.DB.batch([env.DB.prepare('DELETE FROM members WHERE book_id = ? AND email = ?').bind(book, email), bump(env.DB, book)]);
    return { ok: true };
  }
  const known = await env.DB.prepare('SELECT 1 FROM users WHERE email = ? AND disabled = 0').bind(email).first();
  if (!known) {
    if (!me.admin) throw new Fail(403, 'They aren’t in Tuckaway yet. Ask your admin to add them first.');
    await addPerson(env, email);
  }
  await env.DB.batch([
    env.DB.prepare('INSERT INTO members (book_id, email, role) VALUES (?, ?, ?) ON CONFLICT(book_id, email) DO UPDATE SET role = excluded.role').bind(book, email, role),
    bump(env.DB, book),
  ]);
  return { ok: true, added: !known, door: known ? null : await door.add(email) };
}

/* ---------- notes ---------- */

async function fullNote(env, n) {
  const [files, by] = await env.DB.batch([
    env.DB.prepare('SELECT id, name, type, size FROM files WHERE note_id = ? ORDER BY at').bind(n.id),
    env.DB.prepare('SELECT name FROM users WHERE email = ?').bind(n.updated_by),
  ]);
  return { id: n.id, book: n.book_id, title: n.title, body: n.body, checks: parse(n.checks), tags: parse(n.tags), pinned: n.pinned, rev: n.rev, updated: n.updated, name: by.results[0]?.name || n.updated_by, files: files.results };
}

function cleanNote(b) {
  const text = (v, max) => String(v ?? '').slice(0, max);
  const list = (v) => (Array.isArray(v) ? v : []);
  if (String(b.body ?? '').length > MAX_NOTE) throw new Fail(413, 'That note is too long to save.');
  const n = {
    title: text(b.title, 500), body: text(b.body, MAX_NOTE), pinned: b.pinned ? 1 : 0,
    checks: JSON.stringify(list(b.checks).slice(0, 1000).map((c) => ({ t: text(c?.t, 1000), done: !!c?.done }))),
    tags: JSON.stringify([...new Set(list(b.tags).map((t) => text(t, 60).trim().replace(/^#+/, '').toLowerCase()).filter(Boolean))].slice(0, 50)),
  };
  if (n.checks.length > MAX_NOTE) throw new Fail(413, 'That checklist is too long to save.');
  return n;
}

// Rebuild the search entry from whatever the note says now.
const index = (db, id) => {
  const ids = [id].flat(), list = ids.map(() => '?').join();
  return [
  db.prepare(`DELETE FROM notes_fts WHERE rowid IN (SELECT n FROM notes WHERE id IN (${list}))`).bind(...ids),
  db.prepare("INSERT INTO notes_fts (rowid, title, body, extra) SELECT n, title, body, (SELECT coalesce(group_concat(json_extract(value, '$.t'), ', '), '') FROM json_each(checks)) || ' ' || (SELECT coalesce(group_concat(value, ' '), '') FROM json_each(tags)) || ' ' || (SELECT coalesce(group_concat(name, ' '), '') FROM files WHERE note_id = notes.id) FROM notes WHERE id IN (" + list + ')').bind(...ids),
  ];
};

async function saveNote(env, me, id, b) {
  const db = env.DB;
  const next = cleanNote(b);
  const now = Date.now();
  for (let attempt = 0; attempt < 4; attempt++) {
    const old = await db.prepare('SELECT * FROM notes WHERE id = ?').bind(id).first();
    if (!old) {
      if (b.base > 0) throw new Fail(410, 'That note was deleted.');
      if (!ID.test(String(b.book))) throw new Fail(400, 'Pick a notebook.');
      await needRole(env, me, b.book, 'edit');
      // Imports bring their own dates; never let one land in the future.
      const when = (v) => (Number.isFinite(v) && v > 0 ? Math.min(v, now) : now);
      const r = await db.batch([
        db.prepare('INSERT INTO notes (id, book_id, title, body, checks, tags, pinned, rev, created, updated, updated_by, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 0) ON CONFLICT(id) DO NOTHING').bind(id, b.book, next.title, next.body, next.checks, next.tags, next.pinned, when(b.created), when(b.updated), me.email),
        ...index(db, id), bump(db, b.book),
      ]);
      if (!r[0].meta.changes) continue;
      return { rev: 1, updated: when(b.updated), clash: null };
    }
    const note = await getNote(env, me, id, 'edit');
    // Only an explicit move changes the notebook, so an older copy can't drag the note back.
    const book = b.move && ID.test(String(b.book)) ? b.book : note.book_id;
    if (book !== note.book_id) await needRole(env, me, book, 'edit');
    const words = ['title', 'body', 'checks', 'tags'].some((k) => next[k] !== note[k]);
    if (!words && next.pinned === note.pinned && book === note.book_id) return { rev: note.rev, updated: note.updated, clash: null };

    // Someone saved since this person opened the note: the newest save wins, the other is kept in history.
    const clash = words && b.base !== note.rev;
    const last = await db.prepare('SELECT max(at) AS at FROM versions WHERE note_id = ?').bind(id).first();
    const keep = words && (clash || note.updated_by !== me.email || !(last.at > now - HISTORY_GAP));
    const updated = words ? now : note.updated;
    const steps = [
      db.prepare('UPDATE notes SET book_id = ?, title = ?, body = ?, checks = ?, tags = ?, pinned = ?, rev = rev + 1, updated = ?, updated_by = ? WHERE id = ? AND rev = ?')
        .bind(book, next.title, next.body, next.checks, next.tags, next.pinned, updated, words ? me.email : note.updated_by, id, note.rev),
      ...index(db, id), bump(db, note.book_id),
    ];
    if (book !== note.book_id) steps.push(bump(db, book));
    if (keep) {
      steps.unshift(db.prepare('INSERT INTO versions (note_id, title, body, checks, tags, by, at, clash) SELECT id, title, body, checks, tags, updated_by, ?, ? FROM notes WHERE id = ? AND rev = ?').bind(now, clash ? 1 : 0, id, note.rev));
      steps.push(db.prepare('DELETE FROM versions WHERE note_id = ? AND id NOT IN (SELECT id FROM versions WHERE note_id = ? ORDER BY id DESC LIMIT ?)').bind(id, id, HISTORY_KEEP));
    }
    const r = await db.batch(steps);
    if (!r[keep ? 1 : 0].meta.changes) continue; // someone saved in between: look again
    const other = clash && note.updated_by !== me.email ? await db.prepare('SELECT name FROM users WHERE email = ?').bind(note.updated_by).first() : null;
    return { rev: note.rev + 1, updated, clash: clash ? other?.name || 'your other device' : null };
  }
  throw new Fail(503, 'The note is busy. It will save again in a moment.');
}

// The same change to many notes at once. Notes this person can't edit are quietly left alone.
async function bulk(env, me, b) {
  const db = env.DB;
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).filter((x) => ID.test(x));
  if (!ids.length || ids.length > 90) throw new Fail(400, 'Pick between 1 and 90 notes.');
  const list = ids.map(() => '?').join();
  const mine = "book_id IN (SELECT book_id FROM members WHERE email = ? AND role != 'view')";
  const set = (sql, args, more = 'deleted = 0', moreArgs = []) => db.prepare(`UPDATE notes SET ${sql} WHERE id IN (${list}) AND ${mine} AND ${more}`).bind(...args, ...ids, me.email, ...moreArgs);
  const steps = [db.prepare(`UPDATE books SET rev = rev + 1 WHERE id IN (SELECT book_id FROM notes WHERE id IN (${list}) AND ${mine})`).bind(...ids, me.email)];
  if (b.op === 'move') { await needRole(env, me, String(b.book), 'edit'); steps.push(set('book_id = ?', [b.book]), bump(db, b.book)); }
  else if (b.op === 'trash') steps.push(set('deleted = ?', [Date.now()]));
  else if (b.op === 'restore') steps.push(set('deleted = 0', [], 'deleted > 0'));
  else if (b.op === 'pin' || b.op === 'unpin') steps.push(set('pinned = ?', [b.op === 'pin' ? 1 : 0]));
  else if (b.op === 'tag') {
    const tag = JSON.parse(cleanNote({ tags: [b.tag] }).tags)[0];
    if (!tag) throw new Fail(400, 'Type a tag.');
    steps.push(set("tags = json_insert(tags, '$[#]', ?), rev = rev + 1", [tag], 'deleted = 0 AND NOT EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)', [tag]), ...index(db, ids));
  } else throw new Fail(400, 'Not something Tuckaway can do.');
  return { changed: (await db.batch(steps))[1].meta.changes };
}

async function addFile(request, env, me, noteId) {
  if (!env.FILES) throw new Fail(400, 'File storage isn’t set up.');
  const n = await getNote(env, me, noteId, 'edit');
  if (Number(request.headers.get('content-length')) > MAX_FILE) throw new Fail(413, 'Files can be up to 25 MB.');
  const data = await request.arrayBuffer();
  if (!data.byteLength) throw new Fail(400, 'That file is empty.');
  if (data.byteLength > MAX_FILE) throw new Fail(413, 'Files can be up to 25 MB.');
  let name = 'file';
  try { name = decodeURIComponent(request.headers.get('x-name') || 'file'); } catch { /* keep the plain name */ }
  name = name.replace(/[\u0000-\u001f\u007f/\\]/g, ' ').trim().slice(0, 200) || 'file';
  const f = { id: newId(), name, type: (request.headers.get('content-type') || '').split(';')[0].slice(0, 100), size: data.byteLength };
  await env.FILES.put(f.id, data);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO files (id, note_id, name, type, size, at) VALUES (?, ?, ?, ?, ?, ?)').bind(f.id, noteId, f.name, f.type, f.size, Date.now()),
    ...index(env.DB, noteId), bump(env.DB, n.book_id),
  ]);
  return f;
}

async function purge(env, all) {
  for (let i = 0; i < all.length; i += 90) {
    const ids = all.slice(i, i + 90), list = ids.map(() => '?').join();
    const files = (await env.DB.prepare(`SELECT id FROM files WHERE note_id IN (${list})`).bind(...ids).all()).results.map((f) => f.id);
    for (let k = 0; k < files.length; k += 1000) await env.FILES?.delete(files.slice(k, k + 1000));
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM notes_fts WHERE rowid IN (SELECT n FROM notes WHERE id IN (${list}))`).bind(...ids),
      ...['files', 'versions', 'presence'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE note_id IN (${list})`).bind(...ids)),
      env.DB.prepare(`DELETE FROM notes WHERE id IN (${list})`).bind(...ids),
    ]);
  }
}

/* ---------- plain pages ---------- */

const SETUP = '<h1>One step left</h1><p>Tuckaway is running, but sign-in is off, so it is keeping everyone out.</p><p>In the Cloudflare dashboard, open <b>Workers &amp; Pages</b>, choose this Worker, open the <b>Access</b> tab, and protect <b>all traffic</b>. Then reload this page.</p>';
function page(html, status) {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Tuckaway</title><style>body{font:18px/1.5 system-ui,sans-serif;max-width:32em;margin:15vh auto;padding:0 20px;color:#1d1b2e;background:#fff}h1{line-height:1.1}a{color:#2f47e0}</style>${html}</html>`, { status, headers: { ...SAFE, 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' } });
}
