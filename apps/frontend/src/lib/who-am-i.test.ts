import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askWhoAmI } from './who-am-i.ts';

const refuse = (status?: number) => Object.assign(new Error('no'), status ? { response: { status } } : {});
const after = (errors: Error[]) => { let calls = 0; return { ask: async () => { const e = errors[calls++]; if (e) throw e; return 'me'; }, calls: () => calls }; };
const noWait = async () => {};

test('too many requests, a server error or no connection is asked again', async () => {
  const server = after([refuse(429), refuse(502), refuse()]);
  assert.equal(await askWhoAmI(server.ask, noWait), 'me');
  assert.equal(server.calls(), 4);
});

test('a session that is not valid is taken at once', async () => {
  for (const status of [401, 403]) {
    const server = after([refuse(status)]);
    await assert.rejects(askWhoAmI(server.ask, noWait));
    assert.equal(server.calls(), 1);
  }
});

test('it gives up in the end', async () => {
  const server = after(Array.from({ length: 20 }, () => refuse(429)));
  await assert.rejects(askWhoAmI(server.ask, noWait));
  assert.equal(server.calls(), 7);
});
