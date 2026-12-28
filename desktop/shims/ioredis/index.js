'use strict';
// In-memory stand-in for the ioredis client: only the commands PMIS calls. State is per process and lost on exit, which for a
// single-user desktop means signing in again (sessions) and fresh rate-limit/lockout counters.
const { EventEmitter } = require('events');

const store = new Map(); // key -> { value: string | Map(member -> score), expiresAt: number | null }

function live(key) {
  const e = store.get(key);
  if (e && e.expiresAt !== null && e.expiresAt <= Date.now()) {
    store.delete(key);
    return undefined;
  }
  return e;
}
const glob = (pattern) => new RegExp('^' + pattern.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
const bound = (v) => (v === '-inf' ? -Infinity : v === '+inf' ? Infinity : Number(v));

class MemoryRedis extends EventEmitter {
  constructor() {
    super();
    this.status = 'ready';
    setImmediate(() => this.emit('connect'));
    // Expired keys nobody reads again would otherwise stay forever.
    this.sweeper = setInterval(() => { for (const k of store.keys()) live(k); }, 60_000);
    this.sweeper.unref();
  }
  async connect() {}
  disconnect() { clearInterval(this.sweeper); }
  async quit() { this.disconnect(); return 'OK'; }
  duplicate() { return new MemoryRedis(); }
  async ping() { return 'PONG'; }

  async get(key) { const e = live(key); return e ? e.value : null; }
  async set(key, value, ...args) {
    let ttl = null;
    let nx = false;
    for (let i = 0; i < args.length; i++) {
      const a = String(args[i]).toUpperCase();
      if (a === 'PX') ttl = Number(args[++i]);
      else if (a === 'EX') ttl = Number(args[++i]) * 1000;
      else if (a === 'NX') nx = true;
      else throw new Error(`Unsupported SET option ${a}`);
    }
    if (nx && live(key)) return null;
    store.set(key, { value: String(value), expiresAt: ttl === null ? null : Date.now() + ttl });
    return 'OK';
  }
  async setex(key, seconds, value) { return this.set(key, value, 'EX', seconds); }
  async del(...keys) { let n = 0; for (const k of keys.flat()) if (live(k)) { store.delete(k); n++; } return n; }
  async exists(...keys) { return keys.flat().filter((k) => live(k)).length; }
  async incr(key) {
    const e = live(key);
    const next = (e ? Number(e.value) : 0) + 1;
    store.set(key, { value: String(next), expiresAt: e ? e.expiresAt : null });
    return next;
  }
  async pexpire(key, ms) { const e = live(key); if (!e) return 0; e.expiresAt = Date.now() + Number(ms); return 1; }
  async expire(key, seconds) { return this.pexpire(key, Number(seconds) * 1000); }
  async mget(...keys) { return Promise.all(keys.flat().map((k) => this.get(k))); }
  /** One pass returns every match, so the cursor is always '0'. */
  async scan(_cursor, ...args) {
    const at = args.findIndex((a) => String(a).toUpperCase() === 'MATCH');
    const re = glob(at >= 0 ? args[at + 1] : '*');
    return ['0', [...store.keys()].filter((k) => re.test(k) && live(k))];
  }

  async zadd(key, score, member) {
    const e = live(key) ?? { value: new Map(), expiresAt: null };
    const added = e.value.has(member) ? 0 : 1;
    e.value.set(member, Number(score));
    store.set(key, e);
    return added;
  }
  async zrangebyscore(key, min, max, withScores) {
    const rows = [...(live(key)?.value ?? [])].filter(([, s]) => s >= bound(min) && s <= bound(max)).sort((a, b) => a[1] - b[1]);
    return withScores ? rows.flatMap(([m, s]) => [m, String(s)]) : rows.map(([m]) => m);
  }
  async zremrangebyscore(key, min, max) {
    const set = live(key)?.value;
    if (!set) return 0;
    let n = 0;
    for (const [m, s] of set) if (s >= bound(min) && s <= bound(max)) { set.delete(m); n++; }
    return n;
  }

  pipeline() {
    const calls = [];
    const chain = new Proxy({}, {
      get: (_t, name) => name === 'exec'
        ? () => Promise.all(calls.map(([cmd, args]) => this[cmd](...args).then((r) => [null, r], (e) => [e, null])))
        : (...args) => { calls.push([name, args]); return chain; },
    });
    return chain;
  }
}

module.exports = MemoryRedis;
module.exports.default = MemoryRedis;
module.exports.Redis = MemoryRedis;
