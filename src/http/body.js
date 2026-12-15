export class HttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Read and parse a small JSON request body. Rejects wrong media types, invalid
 * JSON, empty bodies and oversized payloads with an HttpError the app converts
 * to a JSON response.
 */
export async function readJsonBody(req, { limitBytes = 8192 } = {}) {
  const contentType = String(req.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  if (contentType !== 'application/json') {
    throw new HttpError(415, 'unsupported_media_type', 'Content-Type must be application/json.');
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) {
      throw new HttpError(413, 'payload_too_large', 'Request body is too large.');
    }
    chunks.push(chunk);
  }

  if (size === 0) {
    throw new HttpError(400, 'invalid_json', 'Request body must contain valid JSON.');
  }

  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body must contain valid JSON.');
  }
}
