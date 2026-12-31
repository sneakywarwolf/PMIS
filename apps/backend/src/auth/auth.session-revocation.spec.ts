import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { AuthService } from './auth.service';
import { verifyAccessToken } from './verify-access-token';
import { UsersService } from '../users/users.service';
import { RedisService } from '../redis/redis.service';

jest.setTimeout(30_000);

// An admin reset (or a deactivation) must win against a sign-in, token refresh or password change that is already in
// flight. Real services, real RedisService methods, real JWT and argon2; only the storage underneath is in memory.
const PASSWORD = 'Old-Passw0rd!x1';
const NEXT = 'Next-Passw0rd!x1';

function memoryRedis() {
  const m = new Map<string, string>();
  const redis: any = Object.create(RedisService.prototype);
  Object.assign(redis, {
    get: async (k: string) => m.get(k) ?? null,
    set: async (k: string, v: string) => (m.set(k, v), 'OK'),
    setex: async (k: string, _t: number, v: string) => (m.set(k, v), 'OK'),
    del: async (k: string) => (m.delete(k) ? 1 : 0),
    incr: async (k: string) => {
      const n = Number(m.get(k) ?? 0) + 1;
      m.set(k, String(n));
      return n;
    },
    expire: async () => 1,
    exists: async (k: string) => (m.has(k) ? 1 : 0),
    scan: async (_c: string, _m: string, pattern: string) => ['0', [...m.keys()].filter((k) => k.startsWith(pattern.slice(0, -1)))],
  });
  return redis as RedisService;
}

async function setup() {
  process.env.JWT_ACCESS_SECRET = 'access-secret-for-tests';
  const row: any = {
    id: 'u1', username: 'alice', email: 'alice@x.com', fullName: 'Alice', role: 'TESTER', isActive: true, assignedTlId: null,
    isForcePasswordChange: false,
    passwordHash: await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 4096, timeCost: 2, parallelism: 1 }),
  };
  const prisma: any = {
    user: {
      findUnique: jest.fn(async ({ where }: any) => (where.id === row.id || where.username === row.username ? { ...row } : null)),
      findFirst: jest.fn(async () => null),
      update: jest.fn(async ({ data }: any) => ({ ...Object.assign(row, data) })),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.passwordHash !== row.passwordHash) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
  };
  const redis = memoryRedis();
  const jwt = new JwtService({});
  const audit: any = { log: jest.fn() };
  const settings: any = {
    getLockoutPolicy: async () => ({ maxAttempts: 5, durationMinutes: 15 }),
    get: async () => ({ settings: { security: { sessionTimeoutMinutes: 15, passwordMinLength: 12, passwordRequireComplexity: true } } }),
    validatePassword: async () => [],
  };
  const config: any = { get: (k: string) => (k === 'JWT_ACCESS_SECRET' ? process.env.JWT_ACCESS_SECRET : 'refresh-secret-for-tests') };
  const locks: any = { getActive: async () => null, lock: jest.fn() };
  const auth = new AuthService(prisma, jwt, redis, config, audit, settings, locks);
  const users = new UsersService(prisma, audit, { create: jest.fn() } as any, settings, redis);
  const login = () => auth.validateUser('alice', PASSWORD, 'ip', 'ua');
  const reset = () => users.forcePasswordReset('u1', 'admin', 'ip', 'ua', 'ADMIN');
  const verify = (token: string) => verifyAccessToken(token, jwt, redis, prisma);
  return { auth, users, redis, prisma, row, audit, settings, login, reset, verify };
}

/** Runs `during` once, at the first call of `target[method]` made while the request under test is in flight. */
function interleave(target: any, method: string, during: () => Promise<unknown>) {
  const original = target[method].bind(target);
  let done = false;
  target[method] = async (...args: any[]) => {
    const result = await original(...args);
    if (!done) {
      done = true;
      await during();
    }
    return result;
  };
}

/** The tokens of a request that raced a reset are refused (or the request itself is). */
async function expectRefused(request: Promise<{ access_token: string }>, verify: (t: string) => Promise<unknown>) {
  const issued = await request.catch(() => null);
  if (issued) await expect(verify(issued.access_token)).rejects.toThrow();
}

describe('session revocation against requests already in flight', () => {
  it('a sign-in that read the old password before the reset gets no usable session', async () => {
    const t = await setup();
    interleave(t.redis, 'incrementLoginAttempts', t.reset); // the user row is read; the password not yet checked
    await expectRefused(t.login(), t.verify);
  });

  it('a sign-in that is reset just before its session is stored gets no usable session', async () => {
    const t = await setup();
    interleave(t.redis, 'storeRefreshToken', t.reset);
    await expectRefused(t.login(), t.verify);
  });

  it('a token refresh that passed its checks before the reset gets no usable session, and cannot be refreshed again', async () => {
    const t = await setup();
    const session = await t.login();
    interleave(t.redis, 'revokeRefreshToken', t.reset);
    await expectRefused(t.auth.refreshTokens(session.refresh_token, 'ip', 'ua'), t.verify);
    await expect(t.auth.refreshTokens(session.refresh_token, 'ip', 'ua')).rejects.toThrow();
  });

  it('a session issued before the reset is refused while the reset is still writing', async () => {
    const t = await setup();
    const session = await t.login();
    const write = t.prisma.user.update.getMockImplementation();
    let duringWrite: unknown = 'accepted';
    t.prisma.user.update.mockImplementation(async (args: any) => {
      const result = await write(args);
      duringWrite = await t.verify(session.access_token).then(() => 'accepted', () => 'refused');
      return result;
    });
    await t.reset();
    expect(duringWrite).toBe('refused');
  });

  it('a password change in flight during a reset does not replace the temporary password', async () => {
    const t = await setup();
    const session = await t.login();
    const { sessionGeneration } = await t.verify(session.access_token);
    let temporaryHash = '';
    // Reset lands after the current password was checked, before the new one is written.
    t.settings.validatePassword = async () => {
      await t.reset();
      temporaryHash = t.row.passwordHash;
      return [];
    };
    await expect(t.auth.changePassword('u1', { currentPassword: PASSWORD, newPassword: NEXT }, 'ip', 'ua', sessionGeneration)).rejects.toThrow(/session has ended/i);
    expect(t.row.passwordHash).toBe(temporaryHash);
    expect(t.row.isForcePasswordChange).toBe(true);
  });

  it('a session from before the reset cannot use the forced change to pick the password', async () => {
    const t = await setup();
    const session = await t.login();
    const { sessionGeneration } = await t.verify(session.access_token); // the request passed the guard, then the reset lands
    await t.reset();
    await expect(t.auth.changePassword('u1', { newPassword: NEXT }, 'ip', 'ua', sessionGeneration)).rejects.toThrow(/session has ended/i);
  });

  it('a password change still signs the caller in and ends the earlier session', async () => {
    const t = await setup();
    const session = await t.login();
    const { sessionGeneration } = await t.verify(session.access_token);
    const fresh = await t.auth.changePassword('u1', { currentPassword: PASSWORD, newPassword: NEXT }, 'ip', 'ua', sessionGeneration);
    await expect(t.verify(fresh.access_token)).resolves.toMatchObject({ id: 'u1' });
    await expect(t.verify(session.access_token)).rejects.toThrow();
  });

  it('reactivating a deactivated account does not revive its sessions', async () => {
    const t = await setup();
    const session = await t.login();
    await t.users.softDelete('u1', 'admin', 'ip', 'ua', 'ADMIN');
    t.row.isActive = true;
    await expect(t.verify(session.access_token)).rejects.toThrow();
  });
});
