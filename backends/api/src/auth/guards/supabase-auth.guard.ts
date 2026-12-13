import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { SupabaseTokenVerifier } from '../supabase-token-verifier';
import { errors as joseErrors } from 'jose';
import { accountRole } from '@ecomsaas/domain';
import { extractBearerToken } from '../../common/auth/extract-bearer-token';
import type { AuthUser } from '../types/auth-user';

interface RequestLike {
  headers?: Record<string, string | string[] | undefined>;
  user?: AuthUser;
}

@Injectable()
export class SupabaseAuthGuard implements CanActivate {
  constructor(private readonly verifier: SupabaseTokenVerifier) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestLike>();
    const token = extractBearerToken(request.headers?.authorization);

    if (!token) {
      throw new UnauthorizedException('Missing bearer token');
    }

    try {
      const payload = await this.verifier.verify(token);

      const metadata = payload.app_metadata;
      const role = accountRole(
        metadata && typeof metadata === 'object' && 'role' in metadata ? metadata.role : undefined
      );
      request.user = {
        id: payload.sub,
        email: typeof payload.email === 'string' ? payload.email : null,
        role,
      };

      return true;
    } catch (err) {
      if (err instanceof joseErrors.JWTExpired) {
        throw new UnauthorizedException('Token has expired');
      }
      if (err instanceof UnauthorizedException || err instanceof ServiceUnavailableException) {
        throw err;
      }
      throw new UnauthorizedException('Invalid or expired token');
    }
  }
}
