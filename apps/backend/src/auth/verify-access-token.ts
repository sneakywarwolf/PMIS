import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { RedisService } from '../redis/redis.service';
import { PrismaService } from '../prisma/prisma.service';

export type AuthUser = {
  id: string;
  username: string;
  fullName: string | null;
  email: string;
  role: string;
  assignedTlId: string | null;
  isActive: boolean;
  isForcePasswordChange: boolean;
  /** Generation of the session making this request (see RedisService.getSessionGeneration). */
  sessionGeneration: number;
  sessionId?: string;
};

/**
 * Always rejects a session that has been idle past security.sessionTimeoutMinutes.
 * Pass `touchTtlSeconds` to also count this call as activity (HTTP requests do;
 * socket handshakes don't, so a held-open connection can't keep a session alive).
 */
export async function verifyAccessToken(
  token: string,
  jwt: JwtService,
  redis: RedisService,
  prisma: PrismaService,
  touchTtlSeconds?: () => Promise<number>,
): Promise<AuthUser> {
  let payload: any;
  try {
    payload = jwt.verify(token, { secret: process.env.JWT_ACCESS_SECRET, algorithms: ['HS256'] });
  } catch {
    throw new UnauthorizedException('Invalid or expired token');
  }
  // A refresh token (the only kind that carries a jti) is not an access token, even if both secrets were configured alike.
  if (payload.jti) throw new UnauthorizedException('Invalid or expired token');

  const sessionGeneration: number = payload.gen ?? 0; // tokens issued before generations existed count as 0
  if (sessionGeneration !== (await redis.getSessionGeneration(payload.sub))) {
    throw new UnauthorizedException('Session has ended');
  }

  // Single-session enforcement: a newer login elsewhere overwrites the pointer.
  if (payload.sessionId && (await redis.getActiveSession(payload.sub)) !== payload.sessionId) {
    throw new UnauthorizedException('Session has been signed in elsewhere');
  }

  // Inactivity enforcement (tokens issued before sessionId existed are exempt,
  // same as the single-session check above).
  if (payload.sessionId && !(await redis.isSessionActive(payload.sessionId))) {
    throw new UnauthorizedException('Session expired due to inactivity');
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: {
      id: true,
      username: true,
      fullName: true,
      email: true,
      role: true,
      assignedTlId: true,
      isActive: true,
      isForcePasswordChange: true,
    },
  });
  if (!user || !user.isActive) throw new UnauthorizedException('User account is inactive or deleted');

  // Only a fully-valid request counts as activity.
  if (payload.sessionId && touchTtlSeconds) {
    await redis.touchSessionActivity(payload.sessionId, await touchTtlSeconds());
  }
  return { ...user, sessionGeneration, sessionId: payload.sessionId } as AuthUser;
}

/**
 * For a connection that outlives its handshake: the account and the session it was opened with must still stand.
 * Returns the current role, or null once the user was deactivated, reset, signed out or signed in elsewhere.
 */
export async function currentRole(
  session: { id: string; sessionId?: string; sessionGeneration: number },
  redis: RedisService,
  prisma: PrismaService,
): Promise<string | null> {
  if (session.sessionGeneration !== (await redis.getSessionGeneration(session.id))) return null;
  if (session.sessionId && (await redis.getActiveSession(session.id)) !== session.sessionId) return null;
  const user = await prisma.user.findUnique({ where: { id: session.id }, select: { role: true, isActive: true, isForcePasswordChange: true } });
  return user?.isActive && !user.isForcePasswordChange ? user.role : null;
}

export function accessTokenFromCookieHeader(header?: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === 'access_token') {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

// Socket handshakes: same checks as the HTTP guard, and no socket access while
// a forced password change is pending.
export async function authenticateSocket(
  cookieHeader: string | undefined,
  jwt: JwtService,
  redis: RedisService,
  prisma: PrismaService,
): Promise<AuthUser | null> {
  const token = accessTokenFromCookieHeader(cookieHeader);
  if (!token) return null;
  try {
    const user = await verifyAccessToken(token, jwt, redis, prisma);
    return user.isForcePasswordChange ? null : user;
  } catch {
    return null;
  }
}
