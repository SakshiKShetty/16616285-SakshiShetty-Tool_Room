export const SESSION_COOKIE_NAME = 'toolroom_session';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12-hour idle timeout (ASSUMPTIONS A-11)
const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);

/**
 * Parse a Cookie header into a plain name -> value map. First occurrence wins.
 * Values are decoded defensively; malformed pieces are ignored.
 */
export function parseCookies(header) {
  const cookies = Object.create(null);
  if (typeof header !== 'string' || header.trim() === '') return cookies;

  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    if (!name || Object.hasOwn(cookies, name)) continue;
    let value = part.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1);
    }
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

export function getCookie(req, name) {
  const cookies = parseCookies(req.headers?.cookie);
  return Object.hasOwn(cookies, name) ? cookies[name] : null;
}

export function getSessionToken(req) {
  return getCookie(req, SESSION_COOKIE_NAME);
}

/**
 * Session cookie attributes: HttpOnly keeps it away from JS, SameSite=Strict
 * prevents cross-site sending, Path=/ keeps it across page refreshes.
 * `Secure` is intentionally omitted because the LAN app is served over HTTP.
 */
export function serializeSessionCookie(token) {
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}`;
}

export function serializeClearedSessionCookie() {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}
