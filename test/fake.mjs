// Stand-ins for D1, R2 and Access, so the tests need nothing installed.
import { DatabaseSync } from 'node:sqlite';

export function fakeDB() {
  const db = new DatabaseSync(':memory:');
  const run = (sql, args) => {
    const s = db.prepare(sql);
    if (s.columns().length) return { results: s.all(...args).map((r) => ({ ...r })), meta: { changes: 0 } };
    return { results: [], meta: { changes: Number(s.run(...args).changes) } };
  };
  const stmt = (sql, args = []) => ({
    bind: (...a) => {
      if (a.length > 100) throw new Error('D1 allows 100 bound values');
      return stmt(sql, a);
    },
    go: () => run(sql, args),
    async first() { return run(sql, args).results[0] ?? null; },
    async all() { return run(sql, args); },
    async run() { return run(sql, args); },
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    async batch(list) {
      db.exec('BEGIN');
      try { const out = list.map((s) => s.go()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

export function fakeR2() {
  const m = new Map();
  return {
    m,
    async put(k, v) { m.set(k, v); },
    async get(k) { return m.has(k) ? { body: m.get(k) } : null; },
    async delete(k) { for (const x of [k].flat()) m.delete(x); },
  };
}

export const access = (email, name) => (email ? { access: { aud: 'test', getIdentity: async () => ({ email, name }) } } : {});
