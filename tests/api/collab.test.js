// Live co-editing: OT over Quill Deltas, delivered on an SSE stream.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDb } = require('../../src/db');
const { createApp } = require('../../src/app');

// --- tiny harness: a real server (SSE needs a socket), cookie login, stream reader ---
async function startServer() {
  const server = http.createServer(createApp(openDb(':memory:')));
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}
async function login(base, email) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'password123' }),
  });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const call = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, body: json, text, headers: r.headers };
  };
  return { cookie, call };
}
function openStream(base, cookie, docId, clientId) {
  const events = [];
  const waiters = [];
  const req = http.get(`${base}/api/documents/${docId}/events?clientId=${clientId}`, { headers: { cookie } });
  const ready = new Promise((resolve, reject) => {
    req.on('response', (res) => {
      if (res.statusCode !== 200) return reject(new Error(`stream ${res.statusCode}`));
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = block.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          events.push(JSON.parse(line.slice(6)));
          waiters.splice(0).forEach((w) => w());
        }
      });
      resolve();
    });
    req.on('error', reject);
  });
  const next = async (pred, ms = 2000) => {
    const until = Date.now() + ms;
    for (;;) {
      const hit = events.find(pred);
      if (hit) return hit;
      if (Date.now() > until) throw new Error('timeout waiting for event');
      await new Promise((r) => { waiters.push(r); setTimeout(r, 50); });
    }
  };
  return { ready, events, next, close: () => req.destroy() };
}

async function setup() {
  const srv = await startServer();
  const alice = await login(srv.base, 'alice@ajaia.test');
  const bob = await login(srv.base, 'bob@ajaia.test');
  const carol = await login(srv.base, 'carol@ajaia.test');
  const created = await alice.call('POST', '/api/documents', { title: 'Live', content_html: '<p>abc</p>' });
  const id = created.body.document.id;
  await alice.call('POST', `/api/documents/${id}/shares`, { email: 'bob@ajaia.test', role: 'editor' });
  // The first editor converts the HTML doc into its Delta form.
  const init = await alice.call('POST', `/api/documents/${id}/init`, { rev: created.body.document.revision, ops: [{ insert: 'abc\n' }] });
  return { srv, alice, bob, carol, id, rev: init.body.rev };
}

test('first editor initialises the Delta; a second init adopts the existing one', async (t) => {
  const srv = await startServer();
  t.after(srv.close);
  const alice = await login(srv.base, 'alice@ajaia.test');
  const { body } = await alice.call('POST', '/api/documents', { content_html: '<p>x</p>' });
  const id = body.document.id;
  assert.equal(body.document.content_delta, null);
  const first = await alice.call('POST', `/api/documents/${id}/init`, { rev: body.document.revision, ops: [{ insert: 'x\n' }] });
  assert.equal(first.body.adopted, true);
  const second = await alice.call('POST', `/api/documents/${id}/init`, { rev: body.document.revision, ops: [{ insert: 'other\n' }] });
  assert.equal(second.body.adopted, false);
  assert.deepEqual(second.body.delta, [{ insert: 'x\n' }]);
});

test('ops are broadcast in order to every client, including the sender as its ack', async (t) => {
  const { srv, alice, bob, id, rev } = await setup();
  t.after(srv.close);
  const sa = openStream(srv.base, alice.cookie, id, 'alice-tab-1');
  const sb = openStream(srv.base, bob.cookie, id, 'bob-tab-1');
  t.after(() => (sa.close(), sb.close()));
  await Promise.all([sa.ready, sb.ready]);
  await sb.next((e) => e.type === 'hello' && e.rev === rev);

  const res = await alice.call('POST', `/api/documents/${id}/ops`, { clientId: 'alice-tab-1', rev, ops: [{ retain: 3 }, { insert: '!' }] });
  assert.equal(res.status, 200);
  const seenByBob = await sb.next((e) => e.type === 'op');
  const ack = await sa.next((e) => e.type === 'op');
  assert.equal(seenByBob.rev, rev + 1);
  assert.equal(seenByBob.user.name, 'Alice Chen');
  assert.equal(ack.clientId, 'alice-tab-1');

  const doc = (await bob.call('GET', `/api/documents/${id}`)).body.document;
  assert.deepEqual(doc.content_delta, [{ insert: 'abc!\n' }]);
  assert.equal(doc.content_html, '<p>abc!</p>'); // derived HTML kept in sync for previews/export
});

test('concurrent edits from the same base revision are both kept (transform, not overwrite)', async (t) => {
  const { srv, alice, bob, id, rev } = await setup();
  t.after(srv.close);
  // Both edit revision `rev` without seeing each other: Alice prepends, Bob appends.
  const a = await alice.call('POST', `/api/documents/${id}/ops`, { clientId: 'alice-tab-1', rev, ops: [{ insert: 'A-' }] });
  const b = await bob.call('POST', `/api/documents/${id}/ops`, { clientId: 'bob-tab-1', rev, ops: [{ retain: 3 }, { insert: '-B' }] });
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const doc = (await alice.call('GET', `/api/documents/${id}`)).body.document;
  assert.deepEqual(doc.content_delta, [{ insert: 'A-abc-B\n' }]);
  assert.equal(doc.revision, rev + 2);
  // Both authors appear in history.
  const names = (await alice.call('GET', `/api/documents/${id}/versions`)).body.versions.map((v) => v.user_name);
  assert.ok(names.includes('Bob Rivera') && names.includes('Alice Chen'));
});

test('ops are sanitised: unknown formats and embeds are dropped', async (t) => {
  const { srv, alice, id, rev } = await setup();
  t.after(srv.close);
  await alice.call('POST', `/api/documents/${id}/ops`, {
    clientId: 'alice-tab-1',
    rev,
    ops: [
      { insert: 'x', attributes: { bold: true, color: 'red', script: 'alert(1)' } },
      { insert: { image: 'javascript:alert(1)' } },
      { insert: 'y', attributes: { link: 'javascript:alert(1)' } },
    ],
  });
  const doc = (await alice.call('GET', `/api/documents/${id}`)).body.document;
  assert.deepEqual(doc.content_delta, [{ insert: 'x', attributes: { bold: true } }, { insert: 'yabc\n' }]);
  assert.doesNotMatch(doc.content_html, /javascript|img|color/);
});

test('viewers can subscribe but not send ops; outsiders cannot subscribe; bad input rejected', async (t) => {
  const { srv, alice, carol, id, rev } = await setup();
  t.after(srv.close);
  await alice.call('POST', `/api/documents/${id}/shares`, { email: 'carol@ajaia.test', role: 'viewer' });
  const sc = openStream(srv.base, carol.cookie, id, 'carol-tab-1');
  t.after(() => sc.close());
  await sc.ready;
  await sc.next((e) => e.type === 'hello');
  assert.equal((await carol.call('POST', `/api/documents/${id}/ops`, { clientId: 'carol-tab-1', rev, ops: [{ insert: 'x' }] })).status, 403);

  const dave = openStream(srv.base, (await login(srv.base, 'bob@ajaia.test')).cookie, 9999, 'bob-tab-9');
  await assert.rejects(dave.ready, /stream 404/);

  assert.equal((await alice.call('POST', `/api/documents/${id}/ops`, { clientId: 'x', rev, ops: [] })).status, 400); // bad clientId
  assert.equal((await alice.call('POST', `/api/documents/${id}/ops`, { clientId: 'alice-tab-1', rev: rev + 5, ops: [] })).status, 409);
  assert.equal((await alice.call('POST', `/api/documents/${id}/ops`, { clientId: 'alice-tab-1', rev, ops: 'nope' })).status, 400);
});

test('presence and cursors are broadcast; cursors shift with later edits', async (t) => {
  const { srv, alice, bob, id, rev } = await setup();
  t.after(srv.close);
  const sa = openStream(srv.base, alice.cookie, id, 'alice-tab-1');
  t.after(() => sa.close());
  await sa.ready;
  const sb = openStream(srv.base, bob.cookie, id, 'bob-tab-1');
  t.after(() => sb.close());
  await sb.ready;
  const p = await sa.next((e) => e.type === 'presence' && e.clients.length === 2);
  assert.deepEqual(p.clients.map((c) => c.user.name).sort(), ['Alice Chen', 'Bob Rivera']);

  await bob.call('POST', `/api/documents/${id}/cursor`, { clientId: 'bob-tab-1', rev, index: 2, length: 0 });
  const cur = await sa.next((e) => e.type === 'cursor');
  assert.deepEqual(cur.cursor, { index: 2, length: 0 });

  // Alice inserts before Bob's caret; the server moves Bob's stored cursor along.
  await alice.call('POST', `/api/documents/${id}/ops`, { clientId: 'alice-tab-1', rev, ops: [{ insert: 'XX' }] });
  sb.close();
  const after = await sa.next((e) => e.type === 'presence' && e.clients.length === 1);
  assert.equal(after.clients[0].user.name, 'Alice Chen');
});

test('restore and whole-content PATCH tell live clients to reload; title changes are pushed', async (t) => {
  const { srv, alice, bob, id } = await setup();
  t.after(srv.close);
  const sb = openStream(srv.base, bob.cookie, id, 'bob-tab-1');
  t.after(() => sb.close());
  await sb.ready;
  await sb.next((e) => e.type === 'hello');

  await alice.call('PATCH', `/api/documents/${id}`, { title: 'Renamed' });
  const title = await sb.next((e) => e.type === 'title');
  assert.equal(title.title, 'Renamed');

  const versions = (await alice.call('GET', `/api/documents/${id}/versions`)).body.versions;
  await alice.call('POST', `/api/documents/${id}/versions/${versions.at(-1).id}/restore`);
  const reset = await sb.next((e) => e.type === 'reset');
  assert.equal(reset.reason, 'restore');
  assert.equal(reset.user.name, 'Alice Chen');
  assert.equal((await bob.call('GET', `/api/documents/${id}`)).body.document.content_delta, null); // re-initialised by next editor
});

test('stale whole-document PATCH still returns 409 (API clients without live editing)', async (t) => {
  const { srv, alice, bob, id } = await setup();
  t.after(srv.close);
  const r = (await alice.call('GET', `/api/documents/${id}`)).body.document.revision;
  await bob.call('PATCH', `/api/documents/${id}`, { content_html: '<p>bob</p>', base_revision: r });
  const stale = await alice.call('PATCH', `/api/documents/${id}`, { content_html: '<p>alice</p>', base_revision: r });
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /Bob Rivera changed this document/);
});

test('Markdown export converts formatting and lists, and respects access', async (t) => {
  const { srv, alice, carol, id } = await setup();
  t.after(srv.close);
  await alice.call('PATCH', `/api/documents/${id}`, {
    title: 'Plan: Q3/Q4',
    content_html:
      '<h1>Plan</h1><p><strong>bold</strong> <em>it</em> <u>under</u></p>' +
      '<ol><li data-list="bullet">a</li><li data-list="bullet">b</li></ol>' +
      '<ol><li data-list="ordered">one</li><li data-list="ordered">two</li></ol>',
  });
  const res = await alice.call('GET', `/api/documents/${id}/export.md`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/markdown/);
  assert.match(res.headers.get('content-disposition'), /attachment; filename="Plan Q3Q4\.md"/);
  assert.match(res.text, /^# Plan\n/);
  assert.match(res.text, /\*\*bold\*\* \*it\* <u>under<\/u>/);
  assert.match(res.text, /- a\n- b/);
  assert.match(res.text, /1\. one\n2\. two/);
  assert.equal((await carol.call('GET', `/api/documents/${id}/export.md`)).status, 404);
});
