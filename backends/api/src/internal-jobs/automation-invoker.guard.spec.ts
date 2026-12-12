import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('jose', () => {
  class JWTExpired extends Error {}

  return {
    createRemoteJWKSet: vi.fn(() => Symbol('jwks')),
    jwtVerify: vi.fn(),
    errors: { JWTExpired },
  };
});

import { errors as joseErrors, jwtVerify } from 'jose';
import { AutomationInvokerGuard } from './automation-invoker.guard';

function createHttpExecutionContext(request: Record<string, unknown>): ExecutionContext {
  const http = {
    getRequest: () => request,
    getResponse: () => ({}),
    getNext: () => ({}),
  };

  return {
    switchToHttp: () => http,
  } as unknown as ExecutionContext;
}

function createGuard(expectedInvoker = 'scheduler@example.iam.gserviceaccount.com') {
  const config = {
    get: vi.fn().mockReturnValue(expectedInvoker),
  } as unknown as ConfigService;

  return new AutomationInvokerGuard(config);
}

function createRequest(token?: string): Record<string, unknown> {
  return {
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      host: 'service-abc-uc.a.run.app',
      'x-forwarded-proto': 'https',
    },
  };
}

describe('AutomationInvokerGuard', () => {
  beforeEach(() => {
    vi.mocked(jwtVerify).mockReset();
  });

  it('allows valid Google scheduler token', async () => {
    vi.mocked(jwtVerify).mockResolvedValue({
      payload: {
        email: 'scheduler@example.iam.gserviceaccount.com',
        email_verified: true,
      },
    } as never);

    const guard = createGuard();
    const allowed = await guard.canActivate(
      createHttpExecutionContext(createRequest('valid-token'))
    );

    expect(allowed).toBe(true);
    expect(jwtVerify).toHaveBeenCalledWith(
      'valid-token',
      expect.anything(),
      expect.objectContaining({
        audience: ['https://service-abc-uc.a.run.app', 'https://service-abc-uc.a.run.app/'],
        algorithms: ['RS256'],
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
      })
    );
  });

  it('throws when bearer token is missing', async () => {
    const guard = createGuard();

    await expect(
      guard.canActivate(createHttpExecutionContext(createRequest()))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('throws when automation invoker email is not configured', async () => {
    const guard = createGuard('');

    await expect(
      guard.canActivate(createHttpExecutionContext(createRequest('valid-token')))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('throws when invoker email does not match', async () => {
    vi.mocked(jwtVerify).mockResolvedValue({
      payload: {
        email: 'other@example.iam.gserviceaccount.com',
        email_verified: true,
      },
    } as never);

    const guard = createGuard();

    await expect(
      guard.canActivate(createHttpExecutionContext(createRequest('valid-token')))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('maps expired tokens to unauthorized', async () => {
    vi.mocked(jwtVerify).mockRejectedValue(
      new joseErrors.JWTExpired('expired', {}, 'exp', 'check_failed')
    );

    const guard = createGuard();

    await expect(
      guard.canActivate(createHttpExecutionContext(createRequest('expired-token')))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
