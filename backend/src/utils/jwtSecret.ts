import crypto from 'crypto';
import type { Request } from 'express';

// Ephemeral per-process fallback used ONLY in non-production development when JWT_SECRET is unset
let devEphemeralSecret: string | null = null;

/**
 * Returns the JWT signing/verification secret.
 * Fail-closed in production: refuses to use any hardcoded fallback string.
 */
export function getJwtSecret(): string {
  const envSecret = process.env.JWT_SECRET?.trim();
  if (envSecret) {
    return envSecret;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('FATAL: JWT_SECRET environment variable is not configured in production.');
  }

  if (!devEphemeralSecret) {
    devEphemeralSecret = crypto.randomBytes(32).toString('hex');
  }
  return devEphemeralSecret;
}

/**
 * Derives a short HMAC digest of the active PIN so changing ADMIN_PIN / SUPER_ADMIN_PIN
 * immediately revokes all previously issued JWTs.
 */
export function getPinDigest(pin: string): string {
  return crypto
    .createHmac('sha256', getJwtSecret())
    .update(`pin_revocation:${pin.trim()}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * Encrypts sensitive secrets at rest using AES-256-GCM (derived from JWT_SECRET).
 */
export function encryptAtRest(plaintext: string): string {
  const key = crypto.createHash('sha256').update(getJwtSecret()).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts AES-256-GCM encrypted secrets at rest.
 * Backward-compatible with legacy unencrypted values.
 */
export function decryptAtRest(stored: string): string {
  if (!stored || !stored.startsWith('enc:v1:')) {
    return stored;
  }
  const parts = stored.split(':');
  if (parts.length !== 5) {
    throw new Error('Malformed encrypted secret format');
  }
  const [, , ivHex, tagHex, dataHex] = parts;
  const key = crypto.createHash('sha256').update(getJwtSecret()).digest();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Resolves the trusted client IP (relies on Express `trust proxy: 1` instead of spoofable raw headers).
 */
export function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}
