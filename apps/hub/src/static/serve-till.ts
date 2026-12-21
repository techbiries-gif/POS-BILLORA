import * as fs from 'node:fs';
import * as path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive',
  '.exe': 'application/octet-stream',
};

const NO_CACHE = 'no-cache';
const IMMUTABLE = 'public, max-age=31536000, immutable';

/** Path prefixes that belong to the hub API, never to the SPA. */
const HUB_PREFIXES = ['/v1', '/hub', '/healthz', '/readyz'];

const isUnder = (p: string, prefix: string): boolean => p === prefix || p.startsWith(`${prefix}/`);

/** Decode and validate a URL pathname into safe segments; undefined if unsafe. */
export const safeSegments = (pathname: string): string[] | undefined => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return undefined;
  const segs = decoded.split('/').filter((s) => s !== '');
  if (segs.some((s) => s === '..' || s === '.')) return undefined;
  return segs;
};

const resolveInside = (base: string, segs: string[]): string | undefined => {
  const root = path.resolve(base);
  const full = path.resolve(root, ...segs);
  return full === root || full.startsWith(root + path.sep) ? full : undefined;
};

const statFile = (p: string): fs.Stats | undefined => {
  try {
    const st = fs.statSync(p);
    return st.isFile() ? st : undefined;
  } catch {
    return undefined;
  }
};

const sendFile = (
  reply: FastifyReply,
  file: string,
  st: fs.Stats,
  cacheControl: string,
): FastifyReply =>
  reply
    .code(200)
    .header(
      'content-type',
      CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    )
    .header('content-length', st.size)
    .header('cache-control', cacheControl)
    .send(fs.createReadStream(file));

const notFound = (reply: FastifyReply): FastifyReply =>
  reply.code(404).header('cache-control', NO_CACHE).send({ error: 'not_found' });

/**
 * Not-found handler that serves the till PWA (static files + SPA fallback) and
 * downloads. Anything under /v1, /hub, /healthz, /readyz, or a non-GET/HEAD
 * request gets a JSON 404.
 */
export const tillNotFoundHandler = (
  distDir: string,
  downloadsDir: string,
): ((req: FastifyRequest, reply: FastifyReply) => FastifyReply) => {
  return (req, reply) => {
    const pathname = (req.raw.url ?? req.url).split('?')[0] ?? '/';
    if (HUB_PREFIXES.some((p) => isUnder(pathname, p))) return notFound(reply);
    if (req.method !== 'GET' && req.method !== 'HEAD') return notFound(reply);

    const segs = safeSegments(pathname);
    if (segs === undefined) {
      // Path traversal or bad characters. For /downloads/ paths, return 404 instead of 400.
      if (pathname.startsWith('/downloads/') || pathname === '/downloads') {
        return notFound(reply);
      }
      return reply.code(400).header('cache-control', NO_CACHE).send({ error: 'bad_path' });
    }

    if (segs[0] === 'downloads') {
      const rest = segs.slice(1);
      const file = rest.length > 0 ? resolveInside(downloadsDir, rest) : undefined;
      const st = file === undefined ? undefined : statFile(file);
      if (file === undefined || st === undefined) return notFound(reply);
      return sendFile(reply, file, st, NO_CACHE);
    }

    if (segs.length > 0) {
      const file = resolveInside(distDir, segs);
      const st = file === undefined ? undefined : statFile(file);
      if (file !== undefined && st !== undefined) {
        return sendFile(reply, file, st, segs[0] === 'assets' ? IMMUTABLE : NO_CACHE);
      }
      // A missing hashed asset must not be answered with index.html.
      if (segs[0] === 'assets') return notFound(reply);
    }

    const index = path.resolve(distDir, 'index.html');
    const st = statFile(index);
    if (st === undefined) return notFound(reply);
    return sendFile(reply, index, st, NO_CACHE);
  };
};

/**
 * Serve the till PWA from `distDir` and release files from `downloadsDir`.
 * Installs the not-found handler on `app` (see tillNotFoundHandler).
 */
export const registerTillStatic = (
  app: FastifyInstance,
  distDir: string,
  downloadsDir: string,
): void => {
  app.setNotFoundHandler(tillNotFoundHandler(distDir, downloadsDir));
};
