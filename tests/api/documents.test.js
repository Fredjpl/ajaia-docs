const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, loginAs } = require('./helpers');

test('R3/R4/R6: create, rename, edit, and reopen a document with formatting preserved', async () => {
  const app = makeApp();
  const alice = await loginAs(app, 'alice@ajaia.test');

  const created = await alice.post('/api/documents').send({});
  assert.equal(created.status, 201);
  assert.equal(created.body.document.title, 'Untitled document');
  assert.equal(created.body.document.role, 'owner');
  const id = created.body.document.id;

  const html =
    '<h1>Plan</h1><p><strong>bold</strong> <em>italic</em> <u>under</u></p>' +
    '<ol><li data-list="bullet">a</li><li data-list="ordered">b</li></ol>';
  const patched = await alice.patch(`/api/documents/${id}`).send({ title: '  Q3 Plan  ', content_html: html });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.document.title, 'Q3 Plan');

  const reopened = await alice.get(`/api/documents/${id}`);
  assert.equal(reopened.status, 200);
  assert.equal(reopened.body.document.title, 'Q3 Plan');
  assert.equal(reopened.body.document.content_html, html);

  const list = await alice.get('/api/documents');
  assert.ok(list.body.owned.some((d) => d.id === id && d.title === 'Q3 Plan'));
});

test('R15: stored HTML is sanitized', async () => {
  const app = makeApp();
  const alice = await loginAs(app, 'alice@ajaia.test');
  const { body } = await alice.post('/api/documents').send({
    title: 'XSS',
    content_html: '<p onclick="x()">hi<script>alert(1)</script><img src=x onerror="alert(1)"></p><a href="javascript:alert(1)">l</a>',
  });
  const html = body.document.content_html;
  assert.doesNotMatch(html, /script|onerror|onclick|javascript:|<img/i);
  assert.match(html, /<p>hi<\/p>/);
});

test('R16: validation rejects bad titles and content', async () => {
  const app = makeApp();
  const alice = await loginAs(app, 'alice@ajaia.test');
  const { body } = await alice.post('/api/documents').send({});
  const id = body.document.id;

  assert.equal((await alice.patch(`/api/documents/${id}`).send({ title: '   ' })).status, 400);
  assert.equal((await alice.patch(`/api/documents/${id}`).send({ title: 'x'.repeat(201) })).status, 400);
  assert.equal((await alice.patch(`/api/documents/${id}`).send({ content_html: 42 })).status, 400);
  assert.equal((await alice.patch(`/api/documents/${id}`).send({})).status, 400);
  assert.equal((await alice.get('/api/documents/abc')).status, 404);
});

test('owner can delete; document is gone afterwards', async () => {
  const app = makeApp();
  const alice = await loginAs(app, 'alice@ajaia.test');
  const { body } = await alice.post('/api/documents').send({ title: 'Temp' });
  assert.equal((await alice.delete(`/api/documents/${body.document.id}`)).status, 200);
  assert.equal((await alice.get(`/api/documents/${body.document.id}`)).status, 404);
});
