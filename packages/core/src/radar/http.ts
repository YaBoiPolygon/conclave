import { CONCLAVE_VERSION } from '../types.js';

export const ALLOWED_RADAR_ORIGINS = new Set([
  'https://epoch.ai',
  'https://livebench.ai',
  'https://openrouter.ai',
  'https://www.swebench.com',
  'https://openlm.ai',
  'https://www.tbench.ai',
  'https://scale.com',
  'https://api.artificialanalysis.ai',
  'https://artificialanalysis.ai',
]);

export interface SafeFetchOptions {
  etag?: string | null;
  lastModified?: string | null;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  allowedOrigins?: Set<string>;
}

export interface SafeFetchResponse {
  status: number;
  notModified: boolean;
  rateLimited: boolean;
  retryAfterSeconds: number | null;
  etag: string | null;
  lastModified: string | null;
  contentType: string;
  finalUrl: string;
  body: Buffer;
}

export const RADAR_USER_AGENT = `ConclaveRadar/${CONCLAVE_VERSION} (+https://github.com/YaBoiPolygon/conclave)`;

function assertAllowedOrigin(urlString: string, allowedOrigins: Set<string>): URL {
  const parsed = new URL(urlString);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Disallowed URL scheme: ${parsed.protocol}`);
  }
  if (!allowedOrigins.has(parsed.origin)) {
    throw new Error(`Origin not in radar allowlist: ${parsed.origin}`);
  }
  return parsed;
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const asNum = Number(header.trim());
  if (Number.isFinite(asNum) && asNum >= 0) return Math.min(86400, Math.ceil(asNum));
  const asDate = Date.parse(header);
  if (!Number.isNaN(asDate)) {
    const diffSec = Math.ceil((asDate - Date.now()) / 1000);
    return Math.max(1, Math.min(86400, diffSec));
  }
  return null;
}

export async function safeRadarFetch(
  urlString: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResponse> {
  if (process.env.CONCLAVE_OFFLINE_ONLY === '1' && !options.fetchImpl) {
    throw new Error('Live network fetch blocked by CONCLAVE_OFFLINE_ONLY=1');
  }

  const allowedOrigins = options.allowedOrigins ?? ALLOWED_RADAR_ORIGINS;
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const maxBytes = options.maxBytes ?? 12 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 3;

  let currentUrl = assertAllowedOrigin(urlString, allowedOrigins).toString();
  let redirects = 0;

  while (true) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers: Record<string, string> = {
      'User-Agent': RADAR_USER_AGENT,
      Accept: '*/*',
      ...(options.headers ?? {}),
    };
    if (options.etag) headers['If-None-Match'] = options.etag;
    if (options.lastModified) headers['If-Modified-Since'] = options.lastModified;

    let res: Response;
    try {
      res = await fetchFn(currentUrl, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || redirects >= maxRedirects) {
        throw new Error(`Exceeded redirect cap (${maxRedirects}) or missing Location header for ${currentUrl}`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = assertAllowedOrigin(nextUrl, allowedOrigins).toString();
      redirects++;
      continue;
    }

    const etag = res.headers.get('etag');
    const lastModified = res.headers.get('last-modified');
    const contentType = res.headers.get('content-type') ?? 'application/octet-stream';

    if (res.status === 304) {
      return {
        status: 304,
        notModified: true,
        rateLimited: false,
        retryAfterSeconds: null,
        etag,
        lastModified,
        contentType,
        finalUrl: currentUrl,
        body: Buffer.alloc(0),
      };
    }

    if (res.status === 429) {
      return {
        status: 429,
        notModified: false,
        rateLimited: true,
        retryAfterSeconds: parseRetryAfter(res.headers.get('retry-after')) ?? 300,
        etag,
        lastModified,
        contentType,
        finalUrl: currentUrl,
        body: Buffer.alloc(0),
      };
    }

    const declaredLen = Number(res.headers.get('content-length') ?? '0');
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      throw new Error(`Response content-length ${declaredLen} exceeds maxBytes ${maxBytes}`);
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    if (res.body) {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel();
            throw new Error(`Streamed response exceeded maxBytes ${maxBytes} for ${currentUrl}`);
          }
          chunks.push(value);
        }
      }
    } else {
      const ab = await res.arrayBuffer();
      if (ab.byteLength > maxBytes) {
        throw new Error(`Buffered response exceeded maxBytes ${maxBytes} for ${currentUrl}`);
      }
      chunks.push(new Uint8Array(ab));
    }

    return {
      status: res.status,
      notModified: false,
      rateLimited: false,
      retryAfterSeconds: null,
      etag,
      lastModified,
      contentType,
      finalUrl: currentUrl,
      body: Buffer.concat(chunks),
    };
  }
}
