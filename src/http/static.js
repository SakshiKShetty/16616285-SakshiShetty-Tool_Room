import fs from 'node:fs';
import path from 'node:path';

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
});

const STATIC_SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
});

/**
 * Serve a file from publicDir for GET/HEAD. Returns true when a response was
 * sent; returns false for missing, directory, escaped or unsupported paths so
 * the app can return its JSON 404/405. This is intentionally tiny and local:
 * no directory listing, no symlink following beyond normal path resolution,
 * no external assets.
 */
export function serveStatic(req, res, pathname, { publicDir }) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (typeof publicDir !== 'string' || publicDir === '') return false;

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return false;

  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (relative === '') return false;

  const root = path.resolve(publicDir);
  const filePath = path.resolve(root, relative);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) return false;

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  let body;
  try {
    body = fs.readFileSync(filePath);
  } catch {
    return false;
  }

  const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
    ...STATIC_SECURITY_HEADERS,
  });
  if (req.method === 'HEAD') {
    res.end();
  } else {
    res.end(body);
  }
  return true;
}
