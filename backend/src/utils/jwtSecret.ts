import crypto from 'crypto';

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
