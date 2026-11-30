const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content_html TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS document_shares (
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (document_id, user_id)
);
-- Snapshots of a document. Consecutive saves by the same person within a few minutes
-- update one snapshot instead of creating many (see app.js recordVersion).
CREATE TABLE IF NOT EXISTS document_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content_html TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'edit' CHECK (kind IN ('created', 'imported', 'edit', 'restore')),
  restored_from INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_versions_doc ON document_versions(document_id, id);
CREATE INDEX IF NOT EXISTS idx_documents_owner ON documents(owner_id);
CREATE INDEX IF NOT EXISTS idx_shares_user ON document_shares(user_id);
`;

// Seeded demo accounts. Passwords are intentionally simple and documented in README.
const SEED_USERS = [
  { email: 'alice@ajaia.test', name: 'Alice Chen', password: 'password123' },
  { email: 'bob@ajaia.test', name: 'Bob Rivera', password: 'password123' },
  { email: 'carol@ajaia.test', name: 'Carol Singh', password: 'password123' },
];

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === candidate.length && crypto.timingSafeEqual(candidate, expected);
}

function seed(db) {
  const insertUser = db.prepare(
    'INSERT OR IGNORE INTO users (email, name, password_hash) VALUES (?, ?, ?)'
  );
  for (const u of SEED_USERS) insertUser.run(u.email, u.name, hashPassword(u.password));

  // Seed one welcome doc owned by Alice and shared with Bob, so sharing is demoable immediately.
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM documents').get();
  if (count === 0) {
    const alice = db.prepare('SELECT id FROM users WHERE email = ?').get('alice@ajaia.test');
    const bob = db.prepare('SELECT id FROM users WHERE email = ?').get('bob@ajaia.test');
    const title = 'Welcome to Ajaia Docs';
    const html =
      '<h1>Welcome to Ajaia Docs</h1><p>This document is owned by <strong>Alice</strong> and shared with <em>Bob</em> as an editor.</p><ol><li data-list="bullet">Try <u>formatting</u></li><li data-list="bullet">Try sharing</li><li data-list="bullet">Open <strong>History</strong> to see and restore earlier versions</li></ol>';
    const { lastInsertRowid } = db
      .prepare('INSERT INTO documents (owner_id, title, content_html) VALUES (?, ?, ?)')
      .run(alice.id, title, html);
    db.prepare(
      "INSERT INTO document_versions (document_id, user_id, title, content_html, kind) VALUES (?, ?, ?, ?, 'created')"
    ).run(lastInsertRowid, alice.id, title, html);
    db.prepare('INSERT INTO document_shares (document_id, user_id, role) VALUES (?, ?, ?)').run(
      lastInsertRowid,
      bob.id,
      'editor'
    );
  }
}

// Additive migrations for databases created by earlier versions of the app.
function migrate(db) {
  const cols = db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
  // Monotonic counter bumped on every content change; used to detect concurrent edits
  // (timestamps only have one-second precision).
  if (!cols.includes('revision')) {
    db.exec('ALTER TABLE documents ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
  }
  // Canonical rich-text state for live co-editing (Quill Delta JSON). content_html stays as
  // the derived, sanitized rendering used by previews, history, export and search.
  // NULL means "not yet converted": the first editor to open the doc supplies it.
  if (!cols.includes('content_delta')) {
    db.exec('ALTER TABLE documents ADD COLUMN content_delta TEXT');
  }
}

function openDb(file = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'app.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);
  seed(db);
  return db;
}

module.exports = { openDb, hashPassword, verifyPassword, SEED_USERS };
