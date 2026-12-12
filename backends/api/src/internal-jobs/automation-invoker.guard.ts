import {
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify, errors as joseErrors } from 'jose';
import { extractBearerToken } from '../common/auth/extract-bearer-token';

const GOOGLE_TOKEN_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const GOOGLE_JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

interface RequestLike {
  headers?: Record<string, string | string[] | undefined>;
}

interface GoogleServiceAccountPayload {
  email?: string;
  email_verified?: boolean;
}

@Injectable()
export class AutomationInvokerGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestLike>();
    const token = extractBearerToken(request.headers?.authorization);

    if (!token) {
      throw new UnauthorizedException('Missing bearer token');
    }

    const host = getHeaderValue(request.headers, 'host');
    if (!host) {
      throw new UnauthorizedException('Missing host header');
    }

    const protocol = getHeaderValue(request.headers, 'x-forwarded-proto') ?? 'https';
    const expectedInvoker = this.config.get<string>('AUTOMATION_INVOKER_EMAIL')?.trim();
    if (!expectedInvoker) {
      throw new UnauthorizedException('Automation invoker not configured');
    }

    const audience = buildAcceptedAudiences(protocol, host);

    try {
      const { payload } = await jwtVerify<GoogleServiceAccountPayload>(token, GOOGLE_JWKS, {
        issuer: GOOGLE_TOKEN_ISSUERS,
        audience,
        algorithms: ['RS256'],
      });

      if (payload.email !== expectedInvoker || payload.email_verified === false) {
        throw new UnauthorizedException('Unexpected automation invoker');
      }

      return true;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }

      if (error instanceof joseErrors.JWTExpired) {
        throw new UnauthorizedException('Token has expired');
      }

      throw new UnauthorizedException('Invalid automation token');
    }
  }
}

function buildAcceptedAudiences(protocol: string, host: string): string[] {
  const base = `${protocol}://${host}`;
  return [base, `${base}/`];
}

function getHeaderValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  key: string
): string | null {
  const raw = headers?.[key];
  const value = Array.isArray(raw) ? raw[0] : raw;

  if (!value) {
    return null;
  }

  return value.split(',')[0]?.trim() ?? null;
}
