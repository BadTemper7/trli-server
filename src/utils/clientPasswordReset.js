import crypto from 'node:crypto';

export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
export const passwordIsStrong = password => typeof password === 'string' &&
  password.length >= 12 && password.length <= 128 &&
  /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password) && /[^A-Za-z0-9]/.test(password);
export const hashResetToken = token => crypto.createHash('sha256').update(token).digest('hex');
export const generateResetToken = () => crypto.randomBytes(32).toString('hex');
export const isResetToken = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);

// Only use the configured, trusted client URL: never accept a request-supplied redirect.
export function clientResetUrl(token, baseUrl=process.env.CLIENT_URL) {
  if (!isResetToken(token) || !baseUrl) throw new Error('Client password reset URL is not configured.');
  const url = new URL(baseUrl);
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') throw new Error('Client reset URL must use HTTPS.');
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Client reset URL must be HTTP(S).');
  url.pathname = '/reset-password';
  url.search = '';
  url.hash = '';
  url.searchParams.set('token', token);
  return url.toString();
}
