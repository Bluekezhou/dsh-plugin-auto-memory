import test from 'node:test';
import assert from 'node:assert/strict';
import { installTaskWeb } from './task-web.js';
import { installDreamWeb } from './dream-web.js';
import { installSettings } from './settings.js';
import { installCenter } from './center.js';

test('all four routes require an owner; missing or invalid Peer fails closed', async () => {
  const routes = [], owner = { principal: { kind: 'owner' } };
  let admissions = 0;
  const ctx = {
    inject(keys, fn) { assert.ok(!keys.includes('connection')); fn(this); }, effect(fn) { fn(); },
    webServer: { register(route) { routes.push(route); } },
    connection: { admit() { admissions++; return { peer: owner }; } },
  };
  for (const install of [installSettings, installTaskWeb, installDreamWeb, installCenter]) install(ctx, {});
  assert.equal(routes.length, 4);
  for (const route of routes) {
    assert.equal(route.auth, 'required');
    const status = async (...args) => {
      const res = { writeHead(code) { this.code = code; }, end() {} };
      await route.handler({ method: 'DELETE' }, res, ...args);
      return res.code;
    };
    for (const peer of [undefined, null, {}, { principal: { kind: 'guest' } }]) assert.equal(await status(peer), 403);
    assert.equal(await status(owner), 405);
    assert.equal(admissions, 0);
    assert.equal(await status(), 403);
    assert.equal(admissions, 0);
  }
});
