// Replaces the Redis and queue libraries in the built copy with the in-process stand-ins.
import { cpSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const [pkg, shim] of [['ioredis', 'ioredis'], ['bullmq', 'bullmq'], ['@nestjs/bullmq', 'nestjs-bullmq']]) {
  const target = path.join(desktop, '.build', 'apps', 'backend', 'node_modules', pkg);
  rmSync(target, { recursive: true, force: true });
  cpSync(path.join(desktop, 'shims', shim), target, { recursive: true });
}
