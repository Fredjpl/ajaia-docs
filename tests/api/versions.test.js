const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, loginAs } = require('./helpers');

async function setup() {
  const app = makeApp();
  const alice = await loginAs(app, 'alice@ajaia.test');
  const bob = await loginAs(app, 'bob@ajaia.test');
  const carol = await loginAs(app, 'carol@ajaia.test');
  const { body } = await alice.post('/api/documents').send({ title: 'Spec', content_html: '<p>v1</p>' });
  return { alice, bob, carol, id: body.document.id };
}

test('creating a doc records a "created" version', async () => {
  const { alice, id } = await setup();
  const { body } = await alice.get(`/api/documents/${id}/versions`);
  assert.equal(body.versions.length, 1);
  assert.equal(body.versions[0].kind, 'created');
  assert.equal(body.versions[0].user_name, 'Alice Chen');
});

test('rapid saves by the same person fold into one snapshot; another editor starts a new one', async () => {
  const { alice, bob, id } = await setup();
  await alice.post(`/api/documents/${id}/shares`).send({ email: 'bob@ajaia.test', role: 'editor' });
  await alice.patch(`/api/documents/${id}`).send({ content_html: '<p>v2</p>' });
  await alice.patch(`/api/documents/${id}`).send({ content_html: '<p>v3</p>' });
  await alice.patch(`/api/documents/${id}`).send({ content_html: '<p>v3</p>' }); // no-op: no new version
  await bob.patch(`/api/documents/${id}`).send({ content_html: '<p>v4 by bob</p>' });

  const { body } = await alice.get(`/api/documents/${id}/versions`);
  assert.deepEqual(body.versions.map((v) => [v.user_name, v.kind]), [
    ['Bob Rivera', 'edit'],
    ['Alice Chen', 'edit'],
    ['Alice Chen', 'created'],
  ]);
  const aliceEdit = await alice.get(`/api/documents/${id}/versions/${body.versions[1].id}`);
  assert.equal(aliceEdit.body.version.content_html, '<p>v3</p>');
});

test('restore brings back old content and is itself recorded as a version', async () => {
  const { alice, id } = await setup();
  await alice.patch(`/api/documents/${id}`).send({ title: 'Spec v2', content_html: '<p>changed</p>' });
  const first = (await alice.get(`/api/documents/${id}/versions`)).body.versions.at(-1);

  const restored = await alice.post(`/api/documents/${id}/versions/${first.id}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.document.content_html, '<p>v1</p>');
  assert.equal(restored.body.document.title, 'Spec');

  const { body } = await alice.get(`/api/documents/${id}/versions`);
  assert.equal(body.versions.length, 3);
  assert.equal(body.versions[0].kind, 'restore');
  assert.equal(body.versions[0].restored_from, first.id);
});

test('viewers can browse history but not restore; outsiders get 404', async () => {
  const { alice, bob, carol, id } = await setup();
  await alice.post(`/api/documents/${id}/shares`).send({ email: 'bob@ajaia.test', role: 'viewer' });
  const list = await bob.get(`/api/documents/${id}/versions`);
  assert.equal(list.status, 200);
  const vid = list.body.versions[0].id;
  assert.equal((await bob.post(`/api/documents/${id}/versions/${vid}/restore`)).status, 403);
  assert.equal((await carol.get(`/api/documents/${id}/versions`)).status, 404);
  assert.equal((await carol.get(`/api/documents/${id}/versions/${vid}`)).status, 404);
});

test('a version id from another document is not reachable', async () => {
  const { alice, id } = await setup();
  const other = (await alice.post('/api/documents').send({ title: 'Other' })).body.document.id;
  const otherVid = (await alice.get(`/api/documents/${other}/versions`)).body.versions[0].id;
  assert.equal((await alice.get(`/api/documents/${id}/versions/${otherVid}`)).status, 404);
  assert.equal((await alice.post(`/api/documents/${id}/versions/${otherVid}/restore`)).status, 404);
});

test('dashboard list includes a plain-text snippet, not full HTML', async () => {
  const { alice } = await setup();
  const { body } = await alice.get('/api/documents');
  const doc = body.owned.find((d) => d.title === 'Spec');
  assert.equal(doc.snippet, 'v1');
  assert.equal(doc.content_html, undefined);
});
