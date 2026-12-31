import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose';
import { env } from '../config/env.js';

export interface VerifiedJwtUser {
  id: string;
  email: string;
  fullName?: string;
}

let cachedJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let cachedJwksUrl = '';

function getSupabaseJwks(supabaseUrl: string) {
  const normalized = supabaseUrl.replace(/\/+$/, '');
  const jwksUrl = `${normalized}/auth/v1/.well-known/jwks.json`;
  if (!cachedJwks || cachedJwksUrl !== jwksUrl) {
    cachedJwks = createRemoteJWKSet(new URL(jwksUrl));
    cachedJwksUrl = jwksUrl;
  }
  return cachedJwks;
}

export async function signLocalAccessToken(user: VerifiedJwtUser): Promise<string> {
  const secret = new TextEncoder().encode(env.JWT_SECRET);
  return new SignJWT({
    email: user.email,
    role: 'authenticated',
    ...(user.fullName ? { full_name: user.fullName } : {}),
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(user.id)
    .setIssuedAt()
    .setIssuer('cafepulse-local')
    .setAudience('authenticated')
    .setExpirationTime('7d')
    .sign(secret);
}

export async function verifyAccessToken(token: string): Promise<VerifiedJwtUser> {
  if (env.AUTH_MODE === 'supabase') {
    if (env.SUPABASE_URL) {
      try {
        const jwks = getSupabaseJwks(env.SUPABASE_URL);
        const { payload } = await jwtVerify(token, jwks, {
          audience: 'authenticated',
        });
        return extractUserFromPayload(payload);
      } catch (jwksErr) {
        if (!env.SUPABASE_JWT_SECRET) {
          throw jwksErr;
        }
      }
    }

    if (env.SUPABASE_JWT_SECRET) {
      const secret = new TextEncoder().encode(env.SUPABASE_JWT_SECRET);
      const { payload } = await jwtVerify(token, secret, {
        algorithms: ['HS256'],
        audience: 'authenticated',
      });
      return extractUserFromPayload(payload);
    }

    throw new Error('Supabase auth verification is not configured');
  }

  const secret = new TextEncoder().encode(env.JWT_SECRET);
  const { payload } = await jwtVerify(token, secret, {
    algorithms: ['HS256'],
    issuer: 'cafepulse-local',
    audience: 'authenticated',
  });
  return extractUserFromPayload(payload);
}

function extractUserFromPayload(payload: Record<string, unknown>): VerifiedJwtUser {
  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  const email = typeof payload.email === 'string' ? payload.email : '';
  const userMeta =
    typeof payload.user_metadata === 'object' && payload.user_metadata !== null
      ? (payload.user_metadata as Record<string, unknown>)
      : undefined;
  const fullName =
    typeof payload.full_name === 'string'
      ? payload.full_name
      : typeof userMeta?.full_name === 'string'
        ? userMeta.full_name
        : undefined;

  if (!sub) {
    throw new Error('JWT missing subject (sub)');
  }

  return {
    id: sub,
    email,
    fullName,
  };
}
