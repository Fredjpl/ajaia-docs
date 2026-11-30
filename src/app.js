const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const { verifyPassword } = require('./db');
const { cleanHtml } = require('./sanitize');
const { fileToDocument, MAX_UPLOAD_BYTES, SUPPORTED_EXTENSIONS } = require('./importers');
const { htmlToMarkdown } = require('./exporters');
const { createCollab } = require('./collab');

const SESSION_COOKIE = 'ajaia_session';
const MAX_TITLE = 200;
const MAX_CONTENT_BYTES = 1024 * 1024; // 1 MB of HTML per document

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  // ---------- helpers ----------
  const q = {
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    userById: db.prepare('SELECT id, email, name FROM users WHERE id = ?'),
    sessionUser: db.prepare(
      'SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'
    ),
    createSession: db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    otherUsers: db.prepare('SELECT id, email, name FROM users WHERE id != ? ORDER BY name'),
    doc: db.prepare(
      `SELECT d.*, u.name AS owner_name, u.email AS owner_email
       FROM documents d JOIN users u ON u.id = d.owner_id WHERE d.id = ?`
    ),
    share: db.prepare('SELECT role FROM document_shares WHERE document_id = ? AND user_id = ?'),
    owned: db.prepare(
      `SELECT d.id, d.title, d.content_html, d.updated_at, d.created_at,
              (SELECT COUNT(*) FROM document_shares s WHERE s.document_id = d.id) AS share_count
       FROM documents d WHERE d.owner_id = ? ORDER BY d.updated_at DESC, d.id DESC`
    ),
    sharedWithMe: db.prepare(
      `SELECT d.id, d.title, d.content_html, d.updated_at, d.created_at, s.role, u.name AS owner_name, u.email AS owner_email
       FROM document_shares s
       JOIN documents d ON d.id = s.document_id
       JOIN users u ON u.id = d.owner_id
       WHERE s.user_id = ? ORDER BY d.updated_at DESC, d.id DESC`
    ),
    insertDoc: db.prepare('INSERT INTO documents (owner_id, title, content_html) VALUES (?, ?, ?)'),
    deleteDoc: db.prepare('DELETE FROM documents WHERE id = ?'),
    listShares: db.prepare(
      `SELECT u.id AS user_id, u.email, u.name, s.role FROM document_shares s
       JOIN users u ON u.id = s.user_id WHERE s.document_id = ? ORDER BY u.name`
    ),
    upsertShare: db.prepare(
      `INSERT INTO document_shares (document_id, user_id, role) VALUES (?, ?, ?)
       ON CONFLICT(document_id, user_id) DO UPDATE SET role = excluded.role`
    ),
    deleteShare: db.prepare('DELETE FROM document_shares WHERE document_id = ? AND user_id = ?'),
    latestVersion: db.prepare(
      `SELECT id, user_id, kind, updated_at >= datetime('now', ?) AS recent
       FROM document_versions WHERE document_id = ? ORDER BY id DESC LIMIT 1`
    ),
    insertVersion: db.prepare(
      `INSERT INTO document_versions (document_id, user_id, title, content_html, kind, restored_from)
       VALUES (?, ?, ?, ?, ?, ?)`
    ),
    touchVersion: db.prepare(
      "UPDATE document_versions SET title = ?, content_html = ?, updated_at = datetime('now') WHERE id = ?"
    ),
    listVersions: db.prepare(
      `SELECT v.id, v.title, v.kind, v.restored_from, v.created_at, v.updated_at,
              u.id AS user_id, u.name AS user_name, u.email AS user_email
       FROM document_versions v JOIN users u ON u.id = v.user_id
       WHERE v.document_id = ? ORDER BY v.id DESC LIMIT 100`
    ),
    version: db.prepare(
      `SELECT v.*, u.name AS user_name FROM document_versions v JOIN users u ON u.id = v.user_id
       WHERE v.id = ? AND v.document_id = ?`
    ),
  };

  // Saves arrive every ~second while typing, so a burst of edits by the same person
  // within VERSION_WINDOW is folded into one snapshot. A different editor, a restore,
  // or a pause starts a new snapshot — that's the granularity people care about.
  const VERSION_WINDOW = '-5 minutes';
  function recordVersion(docId, userId, title, html, kind = 'edit', restoredFrom = null) {
    const last = q.latestVersion.get(VERSION_WINDOW, docId);
    if (kind === 'edit' && last && last.user_id === userId && last.kind === 'edit' && last.recent) {
      q.touchVersion.run(title, html, last.id);
    } else {
      q.insertVersion.run(docId, userId, title, html, kind, restoredFrom);
    }
  }

  const wrap = (fn) => (req, res, next) => {
    try {
      const out = fn(req, res, next);
      if (out && typeof out.catch === 'function') out.catch(next);
    } catch (e) {
      next(e);
    }
  };

  const collab = createCollab(db, { recordVersion });

  function requireAuth(req, _res, next) {
    const token = req.cookies[SESSION_COOKIE];
    const user = token ? q.sessionUser.get(token) : null;
    if (!user) return next(new HttpError(401, 'Please log in.'));
    req.user = user;
    next();
  }

  // Resolve the caller's role on a document: 'owner' | 'editor' | 'viewer' | null.
  function loadDocWithRole(req) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Document not found.');
    const doc = q.doc.get(id);
    if (!doc) throw new HttpError(404, 'Document not found.');
    let role = null;
    if (doc.owner_id === req.user.id) role = 'owner';
    else role = q.share.get(id, req.user.id)?.role ?? null;
    // 404 rather than 403 so we don't reveal which document ids exist.
    if (!role) throw new HttpError(404, 'Document not found.');
    return { doc, role };
  }

  function validateTitle(title) {
    if (typeof title !== 'string') throw new HttpError(400, 'Title must be a string.');
    const t = title.trim();
    if (!t) throw new HttpError(400, 'Title cannot be empty.');
    if (t.length > MAX_TITLE) throw new HttpError(400, `Title must be ${MAX_TITLE} characters or fewer.`);
    return t;
  }

  function validateContent(content) {
    if (typeof content !== 'string') throw new HttpError(400, 'Content must be a string of HTML.');
    if (Buffer.byteLength(content) > MAX_CONTENT_BYTES) throw new HttpError(413, 'Document is too large.');
    return cleanHtml(content);
  }

  function serializeDoc(doc, role) {
    return {
      id: doc.id,
      title: doc.title,
      content_html: doc.content_html,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
      revision: doc.revision,
      content_delta: doc.content_delta ? JSON.parse(doc.content_delta) : null,
      owner: { id: doc.owner_id, name: doc.owner_name, email: doc.owner_email },
      role,
    };
  }

  // ---------- auth ----------
  app.post('/api/auth/login', wrap((req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
      throw new HttpError(400, 'Email and password are required.');
    }
    const user = q.userByEmail.get(email.trim().toLowerCase());
    if (!user || !verifyPassword(password, user.password_hash)) {
      throw new HttpError(401, 'Invalid email or password.');
    }
    const token = crypto.randomBytes(32).toString('hex');
    q.createSession.run(token, user.id);
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 3600 * 1000,
    });
    res.json({ user: { id: user.id, email: user.email, name: user.name } });
  }));

  app.post('/api/auth/logout', (req, res) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) q.deleteSession.run(token);
    res.clearCookie(SESSION_COOKIE);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => res.json({ user: req.user }));

  app.get('/api/users', requireAuth, (req, res) => res.json({ users: q.otherUsers.all(req.user.id) }));

  // ---------- documents ----------
  // A short plain-text preview for dashboard cards, so the full HTML never ships in the list.
  const withSnippet = ({ content_html, ...doc }) => ({
    ...doc,
    snippet: String(content_html || '')
      .replace(/<\/(p|h[1-3]|li|blockquote|pre)>/gi, ' ')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160),
  });

  app.get('/api/documents', requireAuth, (req, res) => {
    res.json({
      owned: q.owned.all(req.user.id).map(withSnippet),
      shared: q.sharedWithMe.all(req.user.id).map(withSnippet),
    });
  });

  app.post('/api/documents', requireAuth, wrap((req, res) => {
    const body = req.body || {};
    const title = body.title === undefined ? 'Untitled document' : validateTitle(body.title);
    const content = body.content_html === undefined ? '' : validateContent(body.content_html);
    const { lastInsertRowid } = q.insertDoc.run(req.user.id, title, content);
    recordVersion(lastInsertRowid, req.user.id, title, content, 'created');
    res.status(201).json({ document: serializeDoc(q.doc.get(lastInsertRowid), 'owner') });
  }));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
  app.post('/api/documents/import', requireAuth, (req, res, next) => {
    upload.single('file')(req, res, async (err) => {
      try {
        if (err) {
          if (err.code === 'LIMIT_FILE_SIZE') throw new HttpError(413, 'File is too large (max 2 MB).');
          throw new HttpError(400, err.message);
        }
        if (!req.file) throw new HttpError(400, `No file uploaded. Supported: ${SUPPORTED_EXTENSIONS.join(', ')}`);
        const { title, content_html } = await fileToDocument(req.file);
        const { lastInsertRowid } = q.insertDoc.run(req.user.id, title, content_html);
        recordVersion(lastInsertRowid, req.user.id, title, content_html, 'imported');
        res.status(201).json({ document: serializeDoc(q.doc.get(lastInsertRowid), 'owner') });
      } catch (e) {
        next(e);
      }
    });
  });

  app.get('/api/documents/:id', requireAuth, wrap((req, res) => {
    const { doc, role } = loadDocWithRole(req);
    res.json({ document: serializeDoc(doc, role) });
  }));

  app.patch('/api/documents/:id', requireAuth, wrap((req, res) => {
    const { doc, role } = loadDocWithRole(req);
    if (role === 'viewer') throw new HttpError(403, 'You have view-only access to this document.');
    const body = req.body || {};
    if (body.title === undefined && body.content_html === undefined) {
      throw new HttpError(400, 'Nothing to update.');
    }
    const title = body.title === undefined ? doc.title : validateTitle(body.title);
    const content = body.content_html === undefined ? doc.content_html : validateContent(body.content_html);
    // Optimistic concurrency: a client that says which revision it edited gets a 409
    // instead of silently overwriting someone else's newer save.
    if (body.base_revision !== undefined && Number(body.base_revision) !== doc.revision) {
      const editor = lastEditor(doc.id);
      return res.status(409).json({
        error: `${editor ? editor.name : 'Someone'} changed this document while you were editing.`,
        document: serializeDoc(doc, role),
        last_editor: editor,
      });
    }
    const contentChanged = content !== doc.content_html;
    if (contentChanged) {
      // Whole-document replacement (API clients). Live editors use /ops instead.
      db.prepare(
        "UPDATE documents SET title = ?, content_html = ?, content_delta = NULL, revision = revision + 1, updated_at = datetime('now') WHERE id = ?"
      ).run(title, content, doc.id);
      recordVersion(doc.id, req.user.id, title, content);
      collab.reset(doc.id, req.user, 'replaced');
    } else if (title !== doc.title) {
      // Title-only change: no revision bump, so it never conflicts with live text edits.
      db.prepare("UPDATE documents SET title = ?, updated_at = datetime('now') WHERE id = ?").run(title, doc.id);
      recordVersion(doc.id, req.user.id, title, doc.content_html);
      collab.notifyTitle(doc.id, title, req.user);
    }
    res.json({ document: serializeDoc(q.doc.get(doc.id), role) });
  }));

  // ---------- live co-editing (see src/collab.js) ----------
  function lastEditor(docId) {
    return db
      .prepare(
        `SELECT u.id, u.name FROM document_versions v JOIN users u ON u.id = v.user_id
         WHERE v.document_id = ? ORDER BY v.id DESC LIMIT 1`
      )
      .get(docId) || null;
  }
  const CLIENT_ID = /^[A-Za-z0-9_-]{6,64}$/;
  function clientIdOf(value) {
    if (typeof value !== 'string' || !CLIENT_ID.test(value)) throw new HttpError(400, 'Invalid clientId.');
    return value;
  }
  function requireEditor(req) {
    const ctx = loadDocWithRole(req);
    if (ctx.role === 'viewer') throw new HttpError(403, 'You have view-only access to this document.');
    return ctx;
  }

  // Ordered event stream for one open editor (ops, acks, presence, cursors, resets).
  app.get('/api/documents/:id/events', requireAuth, wrap((req, res) => {
    const { doc } = loadDocWithRole(req);
    collab.subscribe(doc.id, req.user, clientIdOf(req.query.clientId), res);
  }));

  // First editor of a not-yet-converted document supplies its Delta.
  app.post('/api/documents/:id/init', requireAuth, wrap((req, res) => {
    const { doc } = requireEditor(req);
    const { rev, ops } = req.body || {};
    res.json(collab.init(doc.id, Number(rev), ops));
  }));

  // One local change, as a Delta based on revision `rev`. The ack arrives on /events.
  app.post('/api/documents/:id/ops', requireAuth, wrap((req, res) => {
    const { doc } = requireEditor(req);
    const { clientId, rev, ops } = req.body || {};
    res.json({ rev: collab.applyOp(doc.id, req.user, clientIdOf(clientId), Number(rev), ops, doc.title) });
  }));

  app.post('/api/documents/:id/cursor', requireAuth, wrap((req, res) => {
    const { doc } = requireEditor(req);
    const { clientId, rev, index, length } = req.body || {};
    collab.setCursor(doc.id, clientIdOf(clientId), Number(rev), index, length);
    res.status(204).end();
  }));

  // ---------- export ----------
  app.get('/api/documents/:id/export.md', requireAuth, wrap((req, res) => {
    const { doc } = loadDocWithRole(req);
    const md = htmlToMarkdown(doc.content_html);
    const filename = (doc.title.replace(/[^\w\- ]+/g, '').trim() || 'document').slice(0, 80) + '.md';
    res.set('Content-Type', 'text/markdown; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(md.startsWith('# ') ? md : `# ${doc.title}\n\n${md}`);
  }));

  // ---------- version history ----------
  // Anyone with access can browse history; only owners/editors can restore.
  app.get('/api/documents/:id/versions', requireAuth, wrap((req, res) => {
    const { doc } = loadDocWithRole(req);
    res.json({ versions: q.listVersions.all(doc.id) });
  }));

  app.get('/api/documents/:id/versions/:versionId', requireAuth, wrap((req, res) => {
    const { doc } = loadDocWithRole(req);
    const v = q.version.get(Number(req.params.versionId), doc.id);
    if (!v) throw new HttpError(404, 'Version not found.');
    res.json({ version: v });
  }));

  app.post('/api/documents/:id/versions/:versionId/restore', requireAuth, wrap((req, res) => {
    const { doc, role } = loadDocWithRole(req);
    if (role === 'viewer') throw new HttpError(403, 'You have view-only access to this document.');
    const v = q.version.get(Number(req.params.versionId), doc.id);
    if (!v) throw new HttpError(404, 'Version not found.');
    db.prepare(
      "UPDATE documents SET title = ?, content_html = ?, content_delta = NULL, revision = revision + 1, updated_at = datetime('now') WHERE id = ?"
    ).run(v.title, v.content_html, doc.id);
    // A restore is itself a version, so it can be undone by restoring the one before it.
    recordVersion(doc.id, req.user.id, v.title, v.content_html, 'restore', v.id);
    collab.reset(doc.id, req.user, 'restore');
    res.json({ document: serializeDoc(q.doc.get(doc.id), role) });
  }));

  app.delete('/api/documents/:id', requireAuth, wrap((req, res) => {
    const { doc, role } = loadDocWithRole(req);
    if (role !== 'owner') throw new HttpError(403, 'Only the owner can delete this document.');
    q.deleteDoc.run(doc.id);
    collab.close(doc.id);
    res.json({ ok: true });
  }));

  // ---------- sharing ----------
  function requireOwner(req) {
    const ctx = loadDocWithRole(req);
    if (ctx.role !== 'owner') throw new HttpError(403, 'Only the owner can manage sharing.');
    return ctx;
  }

  app.get('/api/documents/:id/shares', requireAuth, wrap((req, res) => {
    const { doc } = requireOwner(req);
    res.json({ shares: q.listShares.all(doc.id) });
  }));

  app.post('/api/documents/:id/shares', requireAuth, wrap((req, res) => {
    const { doc } = requireOwner(req);
    const { email, role = 'viewer' } = req.body || {};
    if (typeof email !== 'string' || !email.trim()) throw new HttpError(400, 'Email is required.');
    if (!['viewer', 'editor'].includes(role)) throw new HttpError(400, 'Role must be "viewer" or "editor".');
    const target = q.userByEmail.get(email.trim().toLowerCase());
    if (!target) throw new HttpError(404, `No user with email ${email.trim()}.`);
    if (target.id === doc.owner_id) throw new HttpError(400, 'You already own this document.');
    q.upsertShare.run(doc.id, target.id, role);
    res.status(201).json({ shares: q.listShares.all(doc.id) });
  }));

  app.delete('/api/documents/:id/shares/:userId', requireAuth, wrap((req, res) => {
    const { doc } = requireOwner(req);
    q.deleteShare.run(doc.id, Number(req.params.userId));
    res.json({ shares: q.listShares.all(doc.id) });
  }));

  // ---------- static frontend ----------
  app.use('/vendor/quill', express.static(path.join(path.dirname(require.resolve('quill/package.json')), 'dist')));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.')));
  // SPA fallback: hash routing means index.html is all we need.
  app.get('*', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  // ---------- errors ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON body.' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong on our side.' : err.message });
  });

  return app;
}

module.exports = { createApp };
