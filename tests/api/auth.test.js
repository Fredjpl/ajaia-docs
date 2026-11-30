const test = require('node:test');
const assert = require('node:assert/strict');
const { makeApp, request } = require('./helpers');

test('R1: login succeeds with seeded account and sets session cookie', async () => {
  const app = makeApp();
  const res = await request(app).post('/api/auth/login').send({ email: 'alice@ajaia.test', password: 'password123' });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.email, 'alice@ajaia.test');
  assert.match(res.headers['set-cookie'][0], /ajaia_session=.+HttpOnly/);
});

test('R1: login rejects wrong password and missing fields', async () => {
  const app = makeApp();
  const bad = await request(app).post('/api/auth/login').send({ email: 'alice@ajaia.test', password: 'nope' });
  assert.equal(bad.status, 401);
  const missing = await request(app).post('/api/auth/login').send({ email: 'alice@ajaia.test' });
  assert.equal(missing.status, 400);
});

test('R2: protected endpoints return 401 without a session', async () => {
  const app = makeApp();
  for (const [method, path] of [['get', '/api/documents'], ['post', '/api/documents'], ['get', '/api/documents/1'], ['get', '/api/auth/me']]) {
    const res = await request(app)[method](path);
    assert.equal(res.status, 401, `${method} ${path}`);
  }
});

test('logout invalidates the session', async () => {
  const app = makeApp();
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email: 'bob@ajaia.test', password: 'password123' });
  assert.equal((await agent.get('/api/auth/me')).status, 200);
  await agent.post('/api/auth/logout');
  assert.equal((await agent.get('/api/auth/me')).status, 401);
});
