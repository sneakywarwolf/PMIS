import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Redis = require('../shims/ioredis/index.js');
const { Queue } = require('../shims/bullmq/index.js');

test('SET NX PX: one winner, and the key expires', async () => {
  const r = new Redis();
  assert.equal(await r.set('lock', 'a', 'PX', 20, 'NX'), 'OK');
  assert.equal(await r.set('lock', 'b', 'PX', 20, 'NX'), null);
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(await r.get('lock'), null);
  await r.quit();
});

test('counters, scan, sorted sets and pipelines', async () => {
  const r = new Redis();
  assert.equal(await r.incr('n:1'), 1);
  assert.equal(await r.incr('n:1'), 2);
  assert.deepEqual(await r.scan('0', 'MATCH', 'n:*', 'COUNT', 10), ['0', ['n:1']]);
  await r.zadd('z', 5, 'u1');
  assert.deepEqual(await r.zrangebyscore('z', 0, '+inf', 'WITHSCORES'), ['u1', '5']);
  assert.equal(await r.zremrangebyscore('z', '-inf', 10), 1);
  const pipe = r.pipeline();
  pipe.exists('n:1');
  pipe.exists('missing');
  assert.deepEqual(await pipe.exec(), [[null, 1], [null, 0]]);
  await r.quit();
});

test('queue runs jobs one at a time and survives a failing one', async () => {
  const q = new Queue('t');
  const seen = [];
  await q.add('a', { n: 1 });
  await q.add('a', { n: 2 });
  const done = new Promise((resolve) => q.process(async (job) => {
    seen.push(job.data.n);
    if (job.data.n === 1) throw new Error('expected failure');
    resolve();
  }));
  await done;
  assert.deepEqual(seen, [1, 2]);
});
