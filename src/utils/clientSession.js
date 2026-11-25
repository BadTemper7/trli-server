import jwt from 'jsonwebtoken';

// The HttpOnly first-party cookie remains the preferred client session.
// Short-lived, tab-scoped bearer credentials are a fallback for mobile browsers
// that refuse cookies across origins. Never place these tokens in localStorage.
export const CLIENT_FALLBACK_LIFETIME_SECONDS = 4 * 60 * 60;

export function clientClaims(user) {
  return {sub: String(user._id), role: 'CLIENT', tv: Number(user.sessionVersion || 0)};
}

export function issueClientCredentials(user) {
  const claims = clientClaims(user);
  return {
    cookieToken: jwt.sign(claims, process.env.JWT_SECRET, {expiresIn: process.env.JWT_EXPIRES_IN || '7d'}),
    fallbackToken: jwt.sign({...claims, type: 'client-fallback'}, process.env.JWT_SECRET, {expiresIn: CLIENT_FALLBACK_LIFETIME_SECONDS}),
  };
}

export function validateClientClaims(claims, user) {
  return claims && claims.role === 'CLIENT' && String(claims.sub) === String(user._id) &&
    Number(claims.tv || 0) === Number(user.sessionVersion || 0) &&
    (claims.type === undefined || claims.type === 'client-fallback');
}

export function preferredClientToken(req) {
  // A valid fallback overrides a stale or blocked cookie on mobile browsers.
  const header = String(req?.headers?.authorization || '');
  const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
  return bearer || req?.cookies?.token || null;
}
