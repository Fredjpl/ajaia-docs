const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, loginAs } = require('./helpers');

async function setup() {
  const app = makeApp();
  const alice = await loginAs(app, 'alice@ajaia.test');
  const bob = await loginAs(app, 'bob@ajaia.test');
  const carol = await loginAs(app, 'carol@ajaia.test');
  const { body } = await alice.post('/api/documents').send({ title: 'Roadmap', content_html: '<p>v1</p>' });
  return { app, alice, bob, carol, id: body.document.id };
}

test('R13: users without access get 404', async () => {
  const { carol, id } = await setup();
  assert.equal((await carol.get(`/api/documents/${id}`)).status, 404);
  assert.equal((await carol.patch(`/api/documents/${id}`).send({ title: 'x' })).status, 404);
});

test('R9/R10/R11: viewer share appears under "shared", can read but not edit', async () => {
  const { alice, bob, id } = await setup();
  const share = await alice.post(`/api/documents/${id}/shares`).send({ email: 'BOB@ajaia.test', role: 'viewer' });
  assert.equal(share.status, 201);
  assert.deepEqual(share.body.shares.map((s) => [s.email, s.role]), [['bob@ajaia.test', 'viewer']]);

  const bobList = await bob.get('/api/documents');
  const shared = bobList.body.shared.find((d) => d.id === id);
  assert.ok(shared, 'doc listed under shared');
  assert.equal(shared.role, 'viewer');
  assert.equal(shared.owner_name, 'Alice Chen');
  assert.ok(!bobList.body.owned.some((d) => d.id === id), 'not listed under owned');

  const read = await bob.get(`/api/documents/${id}`);
  assert.equal(read.status, 200);
  assert.equal(read.body.document.role, 'viewer');
  assert.equal((await bob.patch(`/api/documents/${id}`).send({ content_html: '<p>hacked</p>' })).status, 403);
});

test('R12: editor can edit but cannot share or delete', async () => {
  const { alice, bob, id } = await setup();
  await alice.post(`/api/documents/${id}/shares`).send({ email: 'bob@ajaia.test', role: 'editor' });

  const edit = await bob.patch(`/api/documents/${id}`).send({ content_html: '<p>v2 by bob</p>' });
  assert.equal(edit.status, 200);
  assert.equal((await alice.get(`/api/documents/${id}`)).body.document.content_html, '<p>v2 by bob</p>');

  assert.equal((await bob.post(`/api/documents/${id}/shares`).send({ email: 'carol@ajaia.test' })).status, 403);
  assert.equal((await bob.get(`/api/documents/${id}/shares`)).status, 403);
  assert.equal((await bob.delete(`/api/documents/${id}`)).status, 403);
});

test('R14: owner can change role and revoke access', async () => {
  const { alice, bob, id } = await setup();
  await alice.post(`/api/documents/${id}/shares`).send({ email: 'bob@ajaia.test', role: 'viewer' });
  const upgraded = await alice.post(`/api/documents/${id}/shares`).send({ email: 'bob@ajaia.test', role: 'editor' });
  assert.equal(upgraded.body.shares.length, 1);
  assert.equal(upgraded.body.shares[0].role, 'editor');

  const bobId = upgraded.body.shares[0].user_id;
  const revoked = await alice.delete(`/api/documents/${id}/shares/${bobId}`);
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.shares.length, 0);
  assert.equal((await bob.get(`/api/documents/${id}`)).status, 404);
});

test('R16: share validation (unknown user, bad role, self-share)', async () => {
  const { alice, id } = await setup();
  assert.equal((await alice.post(`/api/documents/${id}/shares`).send({ email: 'nobody@x.com' })).status, 404);
  assert.equal((await alice.post(`/api/documents/${id}/shares`).send({ email: 'bob@ajaia.test', role: 'admin' })).status, 400);
  assert.equal((await alice.post(`/api/documents/${id}/shares`).send({ email: 'alice@ajaia.test' })).status, 400);
  assert.equal((await alice.post(`/api/documents/${id}/shares`).send({})).status, 400);
});
