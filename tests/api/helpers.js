const request = require('supertest');
const { openDb } = require('../../src/db');
const { createApp } = require('../../src/app');

function makeApp() {
  return createApp(openDb(':memory:'));
}

async function loginAs(app, email) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password: 'password123' });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status}`);
  return agent;
}

module.exports = { makeApp, loginAs, request };
