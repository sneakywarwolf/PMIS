// node test/installed.mjs <pmis resources folder> <artifacts.json>
// Starts the services from an installed (or staged) app and runs the report scenario against them, through the web server.
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { connect } from 'node:net';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runScenario } from './scenario.mjs';

const [root, outFile] = process.argv.slice(2).map((p) => path.resolve(p));
const { startStack, PORTS } = await import(pathToFileURL(path.join(root, 'runtime', 'stack.mjs')).href);
const dataDir = mkdtempSync(path.join(tmpdir(), 'pmis installed '));
// The test protects nothing; the shell uses the operating system's credential store.
const protector = { encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() };
const reachable = (host, port) => new Promise((resolve) => {
  const socket = connect({ host, port, timeout: 2000 });
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.on('timeout', () => { socket.destroy(); resolve(false); });
});

let stack;
try {
  // Twice: the second start uses the existing database.
  for (const round of [1, 2]) {
    stack = await startStack({ root, dataDir, protector, version: '1.1.7' });
    for (const nic of Object.values(networkInterfaces()).flat()) {
      if (nic.internal || nic.family !== 'IPv4') continue;
      for (const port of Object.values(PORTS)) assert.ok(!(await reachable(nic.address, port)), `port ${port} answers on ${nic.address}`);
    }
    if (round === 1) writeFileSync(outFile, JSON.stringify(await runScenario(`${stack.url}/api`, stack.password), null, 2));
    await stack.stop();
  }
  console.log('INSTALLED APP TEST PASSED');
} catch (error) {
  console.error(error);
  for (const log of ['logs/api.log', 'logs/web.log', 'pgdata.log']) {
    try { console.error(`--- ${log}\n${readFileSync(path.join(dataDir, log), 'utf8').slice(-3000)}`); } catch { /* not written */ }
  }
  await stack?.stop();
  process.exitCode = 1;
} finally {
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
}
