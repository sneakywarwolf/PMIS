import { Test } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { AccountLockService } from './account-lock.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';

describe('AuthService.refreshTokens — single-session enforcement', () => {
  let service: AuthService;
  let jwtService: { verify: jest.Mock; sign: jest.Mock };
  let redisService: {
    getRefreshTokenUserId: jest.Mock;
    getSessionGeneration: jest.Mock;
    getActiveSession: jest.Mock;
    revokeRefreshToken: jest.Mock;
    storeRefreshToken: jest.Mock;
    setActiveSession: jest.Mock;
    touchSessionActivity: jest.Mock;
    isSessionActive: jest.Mock;
  };
  let prisma: { user: { findUnique: jest.Mock } };

  beforeEach(async () => {
    jwtService = { verify: jest.fn(), sign: jest.fn().mockReturnValue('signed-token') };
    redisService = {
      getRefreshTokenUserId: jest.fn().mockResolvedValue('u1'),
      getSessionGeneration: jest.fn().mockResolvedValue(0),
      getActiveSession: jest.fn(),
      revokeRefreshToken: jest.fn().mockResolvedValue(true),
      storeRefreshToken: jest.fn(),
      setActiveSession: jest.fn(),
      touchSessionActivity: jest.fn(),
      isSessionActive: jest.fn().mockResolvedValue(true),
    };
    prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'u1', isActive: true, username: 'u', assignedTlId: null }) },
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwtService },
        { provide: RedisService, useValue: redisService },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: AuditService, useValue: { log: jest.fn() } },
        { provide: AccountLockService, useValue: { getActive: jest.fn().mockResolvedValue(null), lock: jest.fn() } },
        {
          provide: SettingsService,
          useValue: { get: jest.fn().mockResolvedValue({ settings: { security: { sessionTimeoutMinutes: 15 } } }) },
        },
      ],
    }).compile();
    service = moduleRef.get(AuthService);
  });

  it('reuses the refresh token\'s sessionId when it still matches the active session', async () => {
    jwtService.verify.mockReturnValue({ sub: 'u1', jti: 'jti-1', sessionId: 'session-A' });
    redisService.getActiveSession.mockResolvedValue('session-A');

    await service.refreshTokens('rt', '1.2.3.4', 'jest');

    expect(redisService.setActiveSession).toHaveBeenCalledWith('u1', 'session-A', expect.any(Number));
  });

  it('refuses to refresh a session that has been idle past the timeout (does not revive it)', async () => {
    jwtService.verify.mockReturnValue({ sub: 'u1', jti: 'jti-1', sessionId: 'session-A' });
    redisService.getActiveSession.mockResolvedValue('session-A');
    redisService.isSessionActive.mockResolvedValue(false);

    await expect(service.refreshTokens('rt', '1.2.3.4', 'jest')).rejects.toThrow(UnauthorizedException);
    expect(redisService.touchSessionActivity).not.toHaveBeenCalled();
    expect(redisService.revokeRefreshToken).not.toHaveBeenCalled();
  });

  it('a refresh re-arms the idle timer for the configured timeout (15 min)', async () => {
    jwtService.verify.mockReturnValue({ sub: 'u1', jti: 'jti-1', sessionId: 'session-A' });
    redisService.getActiveSession.mockResolvedValue('session-A');

    await service.refreshTokens('rt', '1.2.3.4', 'jest');

    expect(redisService.touchSessionActivity).toHaveBeenCalledWith('session-A', 900);
  });

  it('refuses the second of two simultaneous refreshes with the same token (only one DEL wins)', async () => {
    jwtService.verify.mockReturnValue({ sub: 'u1', jti: 'jti-1', sessionId: 'session-A' });
    redisService.getActiveSession.mockResolvedValue('session-A');
    redisService.revokeRefreshToken.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    const results = await Promise.allSettled([
      service.refreshTokens('rt', '1.2.3.4', 'jest'),
      service.refreshTokens('rt', '1.2.3.4', 'jest'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(redisService.storeRefreshToken).toHaveBeenCalledTimes(1);
  });

  it('rejects refreshing a token whose session has been superseded by a newer login', async () => {
    jwtService.verify.mockReturnValue({ sub: 'u1', jti: 'jti-old', sessionId: 'session-OLD' });
    redisService.getActiveSession.mockResolvedValue('session-NEW');

    await expect(service.refreshTokens('rt', '1.2.3.4', 'jest')).rejects.toThrow(UnauthorizedException);
    expect(redisService.setActiveSession).not.toHaveBeenCalled();
    expect(redisService.revokeRefreshToken).not.toHaveBeenCalled();
  });
});
