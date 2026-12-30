// Runs when the Worker starts. Every statement is safe to run again,
// so a fresh database sets itself up. New columns go in COLUMNS below.
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    email TEXT PRIMARY KEY, name TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0, started INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS books (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS members (
    book_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('own', 'edit', 'view')),
    PRIMARY KEY (book_id, email)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS members_email ON members (email)`,
  `CREATE TABLE IF NOT EXISTS notes (
    n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, book_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
    checks TEXT NOT NULL, tags TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL,
    created INTEGER NOT NULL, updated INTEGER NOT NULL, updated_by TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS notes_book ON notes (book_id, deleted)`,
  `CREATE INDEX IF NOT EXISTS notes_deleted ON notes (deleted) WHERE deleted > 0`,
  `CREATE TABLE IF NOT EXISTS versions (
    id INTEGER PRIMARY KEY, note_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, checks TEXT NOT NULL,
    tags TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL, clash INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS versions_note ON versions (note_id, at)`,
  `CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY, note_id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS files_note ON files (note_id)`,
  `CREATE TABLE IF NOT EXISTS presence (
    note_id TEXT NOT NULL, email TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (note_id, email)) WITHOUT ROWID`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(title, body, extra, tokenize = 'unicode61 remove_diacritics 2')`,
];

// Columns added since the first version: [table, column, type].
export const COLUMNS = [
  ['books', 'color', 'INTEGER'],
  ['members', 'starred', 'INTEGER NOT NULL DEFAULT 0'],
  ['members', 'shelf', "TEXT NOT NULL DEFAULT ''"],
];
