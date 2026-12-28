import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { CloudUserRole } from '@douyin-assistant/shared';

export interface CloudTokenClaims {
  sub: string;
  username: string;
  displayName: string;
  role: CloudUserRole;
  tv?: number;
  iat: number;
  exp: number;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = String(storedHash || '').split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = scryptSync(password, salt, 64);
    if (keyBuf.length !== derived.length) return false;
    return timingSafeEqual(keyBuf, derived);
  } catch {
    return false;
  }
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str: string): Buffer {
  const norm = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  return Buffer.from(norm + pad, 'base64');
}

export function signToken(
  payload: Omit<CloudTokenClaims, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds = 30 * 24 * 3600,
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const full: CloudTokenClaims = {
    ...payload,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  };
  const headerPart = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const bodyPart = base64UrlEncode(JSON.stringify(full));
  const data = `${headerPart}.${bodyPart}`;
  const sig = base64UrlEncode(createHmac('sha256', secret).update(data).digest());
  return `${data}.${sig}`;
}

export function verifyToken(
  token: string,
  secret: string,
): { valid: true; claims: CloudTokenClaims; shouldRefresh: boolean } | { valid: false; error: string } {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3) {
    return { valid: false, error: 'Token 格式无效' };
  }
  const [h, b, s] = parts;
  const data = `${h}.${b}`;
  const expectedSig = base64UrlEncode(createHmac('sha256', secret).update(data).digest());
  try {
    const bufA = Buffer.from(s);
    const bufB = Buffer.from(expectedSig);
    if (bufA.length !== bufB.length || !timingSafeEqual(bufA, bufB)) {
      return { valid: false, error: 'Token 签名无效' };
    }
    const claims = JSON.parse(base64UrlDecode(b).toString('utf8')) as CloudTokenClaims;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!claims.exp || nowSec >= claims.exp) {
      return { valid: false, error: '登录已过期，请重新登录' };
    }
    const remainingSec = claims.exp - nowSec;
    return {
      valid: true,
      claims,
      shouldRefresh: remainingSec < 15 * 24 * 3600,
    };
  } catch {
    return { valid: false, error: 'Token 解析失败' };
  }
}
