// Real-time co-editing: operational transform over Quill Deltas + Server-Sent Events.
//
// Model (classic central-server OT, as in Google Wave / ot.js):
//   - The server keeps, per open document, the current Delta, a revision number and a
//     log of recent operations.
//   - A client sends each local change as a Delta tagged with the revision it was based
//     on. The server transforms it past every op the client hadn't seen yet, applies it,
//     bumps the revision, persists, and broadcasts it to every connected client.
//   - Broadcasts go out on ONE ordered SSE stream per client, which also carries the
//     sender's own op back as its acknowledgement — so each client sees a single total
//     order and never has to reconcile two channels.
const Delta = require('quill-delta');
const { QuillDeltaToHtmlConverter } = require('quill-delta-to-html');
const { cleanHtml } = require('./sanitize');

const LOG_LIMIT = 1000; // ops kept for transforming late clients
const MAX_OP_JSON = 200 * 1024;
const MAX_DOC_JSON = 2 * 1024 * 1024;

class CollabError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Only formats the editor's toolbar can produce survive; everything else is dropped.
const FORMATS = {
  bold: (v) => v === true,
  italic: (v) => v === true,
  underline: (v) => v === true,
  strike: (v) => v === true,
  blockquote: (v) => v === true,
  header: (v) => v === 1 || v === 2 || v === 3,
  list: (v) => v === 'bullet' || v === 'ordered',
  link: (v) => typeof v === 'string' && /^(https?:|mailto:)/i.test(v) && v.length < 2048,
};

function sanitizeOps(ops) {
  if (!Array.isArray(ops)) throw new CollabError(400, 'ops must be an array.');
  const out = [];
  for (const op of ops) {
    if (!op || typeof op !== 'object') throw new CollabError(400, 'Invalid op.');
    let attributes;
    if (op.attributes && typeof op.attributes === 'object') {
      for (const [k, v] of Object.entries(op.attributes)) {
        // null means "remove this format" — allowed for known formats.
        if (FORMATS[k] && (v === null || FORMATS[k](v))) (attributes ||= {})[k] = v;
      }
    }
    if (typeof op.insert === 'string') out.push(attributes ? { insert: op.insert, attributes } : { insert: op.insert });
    else if (Number.isInteger(op.retain) && op.retain > 0) out.push(attributes ? { retain: op.retain, attributes } : { retain: op.retain });
    else if (Number.isInteger(op.delete) && op.delete > 0) out.push({ delete: op.delete });
    else if (op.insert !== undefined) continue; // embeds (images etc.) are not supported
    else throw new CollabError(400, 'Invalid op.');
  }
  return new Delta(out);
}

function deltaToHtml(delta) {
  const html = new QuillDeltaToHtmlConverter(delta.ops, { multiLineParagraph: false }).convert();
  return cleanHtml(html);
}

function createCollab(db, { recordVersion }) {
  const sessions = new Map(); // docId -> session

  const loadRow = db.prepare('SELECT id, title, revision, content_delta FROM documents WHERE id = ?');
  const saveOp = db.prepare(
    "UPDATE documents SET content_delta = ?, content_html = ?, revision = ?, updated_at = datetime('now') WHERE id = ?"
  );
  const saveInit = db.prepare('UPDATE documents SET content_delta = ? WHERE id = ? AND content_delta IS NULL');

  function session(docId) {
    let s = sessions.get(docId);
    if (!s) {
      const row = loadRow.get(docId);
      s = {
        docId,
        rev: row.revision,
        delta: row.content_delta ? new Delta(JSON.parse(row.content_delta)) : null,
        log: [],
        clients: new Map(), // clientId -> { res, user, cursor }
      };
      sessions.set(docId, s);
    }
    return s;
  }

  function send(res, msg) {
    res.write(`data: ${JSON.stringify(msg)}\n\n`);
  }
  function broadcast(s, msg) {
    for (const c of s.clients.values()) send(c.res, msg);
  }
  const presenceOf = (s) =>
    [...s.clients.entries()].map(([clientId, c]) => ({ clientId, user: c.user, cursor: c.cursor }));

  // GET /events — the ordered stream for one open editor tab.
  function subscribe(docId, user, clientId, res) {
    const s = session(docId);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // don't let proxies buffer the stream
    });
    res.write('retry: 1000\n\n');
    s.clients.set(clientId, { res, user: { id: user.id, name: user.name }, cursor: null });
    send(res, { type: 'hello', rev: s.rev, initialized: Boolean(s.delta) });
    broadcast(s, { type: 'presence', clients: presenceOf(s) });
    const keepAlive = setInterval(() => res.write(': ping\n\n'), 15000);
    res.on('close', () => {
      clearInterval(keepAlive);
      if (s.clients.get(clientId)?.res === res) s.clients.delete(clientId);
      broadcast(s, { type: 'presence', clients: presenceOf(s) });
    });
  }

  // First editor to open a legacy (HTML-only) doc supplies its Delta form.
  function init(docId, baseRev, ops) {
    const s = session(docId);
    if (s.delta) return { rev: s.rev, delta: s.delta.ops, adopted: false };
    if (baseRev !== s.rev) throw new CollabError(409, 'Document changed; reload.', 'resync');
    const delta = sanitizeOps(ops);
    if (JSON.stringify(delta.ops).length > MAX_DOC_JSON) throw new CollabError(413, 'Document is too large.');
    s.delta = delta;
    saveInit.run(JSON.stringify(delta.ops), docId);
    return { rev: s.rev, delta: null, adopted: true };
  }

  function applyOp(docId, user, clientId, baseRev, ops, title) {
    const s = session(docId);
    if (!s.delta) throw new CollabError(409, 'Document not initialised; reload.', 'resync');
    if (!Number.isInteger(baseRev) || baseRev > s.rev || baseRev < s.rev - s.log.length) {
      throw new CollabError(409, 'Too far behind; reload.', 'resync');
    }
    if (JSON.stringify(ops ?? null).length > MAX_OP_JSON) throw new CollabError(413, 'Change is too large.');
    let delta = sanitizeOps(ops);
    // Transform past everything this client hadn't seen. Server ops win ties (priority=true).
    for (const entry of s.log) if (entry.rev > baseRev) delta = entry.delta.transform(delta, true);

    const next = s.delta.compose(delta);
    const json = JSON.stringify(next.ops);
    if (json.length > MAX_DOC_JSON) throw new CollabError(413, 'Document is too large.');
    s.delta = next;
    s.rev += 1;
    s.log.push({ rev: s.rev, delta, clientId });
    if (s.log.length > LOG_LIMIT) s.log.shift();

    const html = deltaToHtml(next);
    saveOp.run(json, html, s.rev, docId);
    recordVersion(docId, user.id, title, html);
    // Keep everyone's stored cursor in step with the new text.
    for (const c of s.clients.values()) if (c.cursor) c.cursor = shiftCursor(c.cursor, delta);
    broadcast(s, { type: 'op', rev: s.rev, ops: delta.ops, clientId, user: { id: user.id, name: user.name } });
    return s.rev;
  }

  function shiftCursor(cursor, delta) {
    const index = delta.transformPosition(cursor.index);
    const end = delta.transformPosition(cursor.index + cursor.length);
    return { index, length: Math.max(0, end - index) };
  }

  function setCursor(docId, clientId, baseRev, index, length) {
    const s = session(docId);
    const c = s.clients.get(clientId);
    if (!c || !Number.isInteger(index) || index < 0) return;
    let cursor = { index, length: Number.isInteger(length) && length > 0 ? length : 0 };
    for (const entry of s.log) if (entry.rev > baseRev && entry.clientId !== clientId) cursor = shiftCursor(cursor, entry.delta);
    c.cursor = cursor;
    broadcast(s, { type: 'cursor', clientId, user: c.user, cursor });
  }

  // Content replaced outside the op stream (restore, legacy PATCH): clients reload.
  function reset(docId, byUser, reason) {
    const s = sessions.get(docId);
    if (!s) return;
    const row = loadRow.get(docId);
    s.rev = row.revision;
    s.delta = row.content_delta ? new Delta(JSON.parse(row.content_delta)) : null;
    s.log = [];
    for (const c of s.clients.values()) c.cursor = null;
    broadcast(s, { type: 'reset', rev: s.rev, reason, user: byUser ? { id: byUser.id, name: byUser.name } : null });
  }

  function notifyTitle(docId, title, byUser) {
    const s = sessions.get(docId);
    if (s) broadcast(s, { type: 'title', title, user: { id: byUser.id, name: byUser.name } });
  }

  function close(docId) {
    const s = sessions.get(docId);
    if (!s) return;
    broadcast(s, { type: 'deleted' });
    for (const c of s.clients.values()) c.res.end();
    sessions.delete(docId);
  }

  return { subscribe, init, applyOp, setCursor, reset, notifyTitle, close, CollabError };
}

module.exports = { createCollab, sanitizeOps, deltaToHtml, CollabError };
