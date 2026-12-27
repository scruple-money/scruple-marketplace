import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ApiError } from '@scruple-marketplace/shared';

export const DEFAULT_MAX_JSON_BODY_BYTES = 64 * 1024;

export function firstHeaderValue(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return '';
  return raw.split(',')[0]?.trim() ?? '';
}

export function isHttpsRequest(req: IncomingMessage): boolean {
  const forwardedProto = firstHeaderValue(req.headers['x-forwarded-proto']).toLowerCase();
  if (forwardedProto === 'https') return true;
  if (forwardedProto === 'http') return false;
  return Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
}

/**
 * Build CORS headers that cleanly support browser `credentials: 'include'` cookies
 * as well as non-browser REST and MCP clients.
 */
export function buildCorsHeaders(
  req: IncomingMessage,
  configuredCorsOrigin = '*',
): Record<string, string> {
  const trimmed = configuredCorsOrigin.trim() || '*';
  const reqOrigin = firstHeaderValue(req.headers.origin);

  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id',
  };

  if (trimmed === '*') {
    if (reqOrigin) {
      headers['Access-Control-Allow-Origin'] = reqOrigin;
      headers['Access-Control-Allow-Credentials'] = 'true';
      headers.Vary = 'Origin';
    } else {
      headers['Access-Control-Allow-Origin'] = '*';
    }
    return headers;
  }

  const allowedOrigins = trimmed
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);

  if (reqOrigin && allowedOrigins.includes(reqOrigin)) {
    headers['Access-Control-Allow-Origin'] = reqOrigin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers.Vary = 'Origin';
  } else {
    headers['Access-Control-Allow-Origin'] = allowedOrigins[0] ?? trimmed;
    headers['Access-Control-Allow-Credentials'] = 'true';
    if (allowedOrigins.length > 1) {
      headers.Vary = 'Origin';
    }
  }

  return headers;
}

export function sendJson(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  corsOrigin = '*',
  options?: {
    method?: string;
    extraHeaders?: Record<string, string | string[]>;
  },
): void {
  const method = (options?.method ?? req.method ?? 'GET').toUpperCase();
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  const headers: Record<string, string | string[]> = {
    ...buildCorsHeaders(req, corsOrigin),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(payload.byteLength),
    'Cache-Control': 'private, no-store',
    ...(options?.extraHeaders ?? {}),
  };
  res.writeHead(statusCode, headers);
  if (method === 'HEAD') {
    res.end();
  } else {
    res.end(payload);
  }
}

export function sendApiError(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  error: string,
  message: string,
  corsOrigin = '*',
  details?: Record<string, unknown>,
  extraHeaders?: Record<string, string | string[]>,
): void {
  const payload: ApiError = details ? { error, message, details } : { error, message };
  sendJson(req, res, statusCode, payload, corsOrigin, { extraHeaders });
}

export class BodyReadError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'BodyReadError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export async function readRawBody(
  req: IncomingMessage,
  maxBytes = DEFAULT_MAX_JSON_BODY_BYTES,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new BodyReadError(
        413,
        'payload_too_large',
        `Request body exceeds maximum size of ${maxBytes} bytes.`,
      );
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks);
}

export async function readJsonBody(
  req: IncomingMessage,
  options?: { maxBytes?: number; allowEmpty?: boolean },
): Promise<unknown> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_JSON_BODY_BYTES;
  const rawBuf = await readRawBody(req, maxBytes);
  const raw = rawBuf.toString('utf8').trim();
  if (!raw) {
    if (options?.allowEmpty) {
      return {};
    }
    throw new BodyReadError(400, 'invalid_json', 'Request body must be non-empty JSON.');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new BodyReadError(400, 'invalid_json', 'Request body contains malformed JSON.');
  }
}
