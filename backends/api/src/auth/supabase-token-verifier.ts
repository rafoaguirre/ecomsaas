import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PublicServiceUnavailableException } from '../common/public-service-unavailable.exception';
import { ConfigService } from '@nestjs/config';
import {
  createRemoteJWKSet,
  customFetch,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyOptions,
} from 'jose';

@Injectable()
export class SupabaseTokenVerifier {
  private readonly options: JWTVerifyOptions;
  private readonly verifySignature: (token: string) => Promise<{ payload: JWTPayload }>;

  constructor(config: ConfigService) {
    const base = new URL(config.getOrThrow<string>('SUPABASE_URL'));
    const mode = config.get<string>('SUPABASE_JWT_MODE') ?? 'jwks';
    const issuer = new URL('/auth/v1', base).href;
    if (mode === 'hs256') {
      const secret = config.get<string>('SUPABASE_JWT_SECRET');
      if (!secret?.trim()) throw new Error('hs256 requires SUPABASE_JWT_SECRET');
      const key = new TextEncoder().encode(secret);
      this.verifySignature = (token) => jwtVerify(token, key, this.options);
    } else if (mode === 'jwks') {
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
      if (base.protocol !== 'https:' && !(local && base.protocol === 'http:'))
        throw new Error('Hosted Supabase signing keys require HTTPS');
      const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'), {
        timeoutDuration: 4000,
        [customFetch]: async (url, init) => {
          try {
            const response = await fetch(url, init);
            if (response.status !== 200) throw new Error();
            return response;
          } catch {
            throw new PublicServiceUnavailableException('session');
          }
        },
      });
      this.verifySignature = (token) => jwtVerify(token, keys, this.options);
    } else {
      throw new Error('SUPABASE_JWT_MODE must be jwks or hs256');
    }
    this.options = {
      issuer,
      audience: 'authenticated',
      requiredClaims: ['exp', 'sub'],
      algorithms: [mode === 'hs256' ? 'HS256' : 'ES256'],
    };
  }

  async verify(token: string) {
    const { payload } = await this.verifySignature(token);
    if (payload.role !== 'authenticated' || typeof payload.sub !== 'string' || !payload.sub.trim())
      throw new UnauthorizedException('Invalid session');
    return { sub: payload.sub, email: payload.email, app_metadata: payload.app_metadata };
  }
}
