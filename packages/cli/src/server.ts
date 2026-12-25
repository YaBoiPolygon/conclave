import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AdapterRegistry,
  CONCLAVE_VERSION,
  analyzePromptIntake,
  assertPathInside,
  buildExecutionDag,
  buildSyntheticTestRadarSnapshot,
  computeHistoryGaps,
  executeConclaveRun,
  getConclavePaths,
  listRuns,
  loadLatestRadarSnapshot,
  loadRadarHistory,
  loadRunEvents,
  loadRunManifest,
  readQuotaLedger,
  refreshRadar,
  routeStages,
  verifySandboxContainment,
  type RunDepth,
  type RunEvent,
  type RunMode,
} from '@conclave/core';

export interface ConclaveServerOptions {
  port?: number;
  host?: string;
  homeDir?: string;
  webDistDir?: string;
  benchResultsDir?: string;
  token?: string;
  allowLiveRuns?: boolean;
}

export interface RunningConclaveServer {
  server: http.Server;
  url: string;
  port: number;
  token: string;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const LOCALHOST_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

export function isValidLocalHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  return LOCALHOST_HOST_RE.test(hostHeader.trim());
}

export function isValidLocalOriginHeader(originHeader: string | undefined): boolean {
  if (!originHeader) return true; // non-browser curl/SDK clients omit Origin
  try {
    const parsed = new URL(originHeader);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1')
    );
  } catch {
    return false;
  }
}

function resolveDefaultWebDistDir(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(thisDir, '../../web/dist'),
    path.resolve(process.cwd(), 'packages/web/dist'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'index.html'))) return c;
  }
  return candidates[0]!;
}

function resolveDefaultBenchResultsDir(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(thisDir, '../../../bench/results'),
    path.resolve(process.cwd(), 'bench/results'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0]!;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 256_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(new Error('JSON body must be an object'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

function extractToken(req: http.IncomingMessage, url: URL): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const hdr = req.headers['x-conclave-token'];
  if (typeof hdr === 'string' && hdr.trim()) {
    return hdr.trim();
  }
  const q = url.searchParams.get('token');
  if (q && q.trim()) return q.trim();
  return null;
}

function loadBenchManifests(benchResultsDir: string): unknown[] {
  if (!fs.existsSync(benchResultsDir)) return [];
  const entries = fs.readdirSync(benchResultsDir, { withFileTypes: true });
  const results: unknown[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(benchResultsDir, entry.name, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      try {
        results.push(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
      } catch {
        // skip corrupted manifest
      }
    }
  }
  return results;
}

export async function startConclaveServer(options: ConclaveServerOptions = {}): Promise<RunningConclaveServer> {
  const host = options.host ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error(`Conclave server refuses to bind non-loopback address "${host}". Use 127.0.0.1.`);
  }

  const token = options.token ?? crypto.randomBytes(24).toString('hex');
  const homeDir = options.homeDir;
  const webDistDir = options.webDistDir ?? resolveDefaultWebDistDir();
  const benchResultsDir = options.benchResultsDir ?? resolveDefaultBenchResultsDir();
  const allowLiveRuns = options.allowLiveRuns ?? process.env.CONCLAVE_SERVER_ALLOW_LIVE === '1';

  const activeRuns = new Map<
    string,
    { controller: AbortController; subscribers: Set<http.ServerResponse>; events: RunEvent[]; finished: boolean }
  >();

  const checkToken = (req: http.IncomingMessage, url: URL): boolean => {
    const provided = extractToken(req, url);
    if (!provided || provided.length !== token.length) return false;
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(token));
  };

  const server = http.createServer(async (req, res) => {
    try {
      // 1. Strict Host header check (prevents DNS rebinding)
      if (!isValidLocalHostHeader(req.headers.host)) {
        sendJson(res, 403, { error: 'Forbidden: invalid Host header (localhost only)' });
        return;
      }

      // 2. Strict Origin check on any Origin-bearing request
      if (!isValidLocalOriginHeader(req.headers.origin)) {
        sendJson(res, 403, { error: 'Forbidden: cross-origin requests are blocked' });
        return;
      }

      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      const pathname = decodeURIComponent(url.pathname);

      // --- API Routes ---
      if (pathname.startsWith('/api/')) {
        if (pathname === '/api/health' && method === 'GET') {
          sendJson(res, 200, {
            ok: true,
            version: CONCLAVE_VERSION,
            offlineOnly: process.env.CONCLAVE_OFFLINE_ONLY === '1',
            allowLiveRuns,
          });
          return;
        }

        if (pathname === '/api/radar' && method === 'GET') {
          const snap = loadLatestRadarSnapshot(homeDir) ?? buildSyntheticTestRadarSnapshot();
          sendJson(res, 200, snap);
          return;
        }

        if (pathname === '/api/radar/history' && method === 'GET') {
          const points = loadRadarHistory(homeDir);
          const gaps = computeHistoryGaps(points);
          sendJson(res, 200, { points, gaps });
          return;
        }

        if (pathname === '/api/radar/refresh' && method === 'POST') {
          if (!checkToken(req, url)) {
            sendJson(res, 401, { error: 'Unauthorized: launch token required' });
            return;
          }
          const report = await refreshRadar({ homeDir, force: true });
          sendJson(res, 200, report);
          return;
        }

        if (pathname === '/api/models' && method === 'GET') {
          const reqMode = (url.searchParams.get('mode') ?? 'dry-run') as RunMode;
          const mode: RunMode =
            process.env.CONCLAVE_OFFLINE_ONLY === '1' && (reqMode === 'live' || reqMode === 'dry-run')
              ? 'mock'
              : reqMode;
          const registry = new AdapterRegistry({ homeDir });
          const discovered = await registry.discoverReachableModels({ mode });
          sendJson(res, 200, { mode, ...discovered });
          return;
        }

        if (pathname === '/api/quota' && method === 'GET') {
          const ledger = readQuotaLedger(homeDir);
          const sandbox = await verifySandboxContainment();
          sendJson(res, 200, { ledger, sandbox });
          return;
        }

        if (pathname === '/api/bench' && method === 'GET') {
          const suites = loadBenchManifests(benchResultsDir);
          sendJson(res, 200, { suites });
          return;
        }

        if (pathname === '/api/route' && method === 'POST') {
          const body = await readJsonBody(req);
          const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
          if (!prompt) {
            sendJson(res, 400, { error: 'prompt is required' });
            return;
          }
          const depth = (['quick', 'standard', 'max'].includes(String(body.depth))
            ? String(body.depth)
            : 'standard') as RunDepth;
          const reqMode = (['dry-run', 'mock', 'replay'].includes(String(body.mode))
            ? String(body.mode)
            : 'dry-run') as 'dry-run' | 'mock' | 'replay';
          const effectiveMode =
            process.env.CONCLAVE_OFFLINE_ONLY === '1' && reqMode === 'dry-run' ? 'mock' : reqMode;

          const intake = analyzePromptIntake(prompt);
          const stages = buildExecutionDag(intake, depth);
          const radar = loadLatestRadarSnapshot(homeDir) ?? buildSyntheticTestRadarSnapshot();
          const registry = new AdapterRegistry({ homeDir });
          const { models, pools } = await registry.discoverReachableModels({
            mode: effectiveMode,
            only: Array.isArray(body.only) ? body.only.map(String) : undefined,
            exclude: Array.isArray(body.exclude) ? body.exclude.map(String) : undefined,
          });
          const decisions = routeStages(stages, { snapshot: radar, reachableModels: models, pools });
          const routedStages = stages.map((s) => ({
            ...s,
            status: 'routed' as const,
            routeDecision: decisions.get(s.id) ?? null,
          }));
          sendJson(res, 200, {
            intake,
            depth,
            mode: effectiveMode,
            radarSnapshotId: radar.snapshotId,
            radarSynthetic: radar.synthetic,
            pools,
            stages: routedStages,
          });
          return;
        }

        if (pathname === '/api/runs' && method === 'GET') {
          const runs = listRuns(homeDir);
          sendJson(res, 200, { runs });
          return;
        }

        if (pathname === '/api/runs' && method === 'POST') {
          if (!checkToken(req, url)) {
            sendJson(res, 401, { error: 'Unauthorized: launch token required' });
            return;
          }
          const body = await readJsonBody(req);
          const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
          if (!prompt) {
            sendJson(res, 400, { error: 'prompt is required' });
            return;
          }
          const depth = (['quick', 'standard', 'max'].includes(String(body.depth))
            ? String(body.depth)
            : 'standard') as RunDepth;
          const mode = (['mock', 'replay', 'dry-run', 'live'].includes(String(body.mode))
            ? String(body.mode)
            : 'mock') as RunMode;

          if (mode === 'live' && !allowLiveRuns && body.confirmLive !== true) {
            sendJson(res, 403, {
              error: 'Live runs require explicit opt-in (confirmLive: true or --allow-live).',
            });
            return;
          }
          if (mode === 'live' && process.env.CONCLAVE_OFFLINE_ONLY === '1') {
            sendJson(res, 403, { error: 'Live runs disabled when CONCLAVE_OFFLINE_ONLY=1.' });
            return;
          }

          const runId = `run-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
          const controller = new AbortController();
          const state = {
            controller,
            subscribers: new Set<http.ServerResponse>(),
            events: [] as RunEvent[],
            finished: false,
          };
          activeRuns.set(runId, state);

          void executeConclaveRun({
            prompt,
            depth,
            mode,
            maxCalls: typeof body.maxCalls === 'number' ? Math.min(12, Math.max(1, body.maxCalls)) : 6,
            only: Array.isArray(body.only) ? body.only.map(String) : undefined,
            exclude: Array.isArray(body.exclude) ? body.exclude.map(String) : undefined,
            homeDir,
            skipBrowserVerify: body.skipBrowserVerify === true,
            signal: controller.signal,
            runIdOverride: runId,
            onEvent: (ev) => {
              state.events.push(ev);
              const frame = `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`;
              for (const sub of state.subscribers) {
                try {
                  sub.write(frame);
                } catch {
                  state.subscribers.delete(sub);
                }
              }
            },
          })
            .catch(() => {
              // errors already recorded in run manifest/events
            })
            .finally(() => {
              state.finished = true;
              for (const sub of state.subscribers) {
                try {
                  sub.write(`event: done\ndata: ${JSON.stringify({ runId })}\n\n`);
                  sub.end();
                } catch {
                  // ignore
                }
              }
              state.subscribers.clear();
              setTimeout(() => activeRuns.delete(runId), 60_000).unref();
            });

          sendJson(res, 202, { runId, status: 'running', streamUrl: `/api/runs/${runId}/stream` });
          return;
        }

        const runMatch = pathname.match(/^\/api\/runs\/([a-zA-Z0-9._-]+)(?:\/(.*))?$/);
        if (runMatch) {
          const runId = runMatch[1]!;
          const subPath = runMatch[2] ?? '';

          if (!subPath && method === 'GET') {
            const manifest = loadRunManifest(runId, homeDir);
            if (!manifest) {
              sendJson(res, 404, { error: 'Run not found' });
              return;
            }
            sendJson(res, 200, manifest);
            return;
          }

          if (subPath === 'events' && method === 'GET') {
            const events = loadRunEvents(runId, homeDir);
            sendJson(res, 200, { runId, events });
            return;
          }

          if (subPath === 'cancel' && method === 'POST') {
            if (!checkToken(req, url)) {
              sendJson(res, 401, { error: 'Unauthorized: launch token required' });
              return;
            }
            const active = activeRuns.get(runId);
            if (!active || active.finished) {
              sendJson(res, 404, { error: 'No active in-flight run with that ID' });
              return;
            }
            active.controller.abort();
            sendJson(res, 200, { runId, canceling: true });
            return;
          }

          if (subPath === 'stream' && method === 'GET') {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache, no-transform',
              Connection: 'keep-alive',
              'X-Accel-Buffering': 'no',
            });
            const active = activeRuns.get(runId);
            if (active) {
              for (const ev of active.events) {
                res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
              }
              if (active.finished) {
                res.write(`event: done\ndata: ${JSON.stringify({ runId })}\n\n`);
                res.end();
              } else {
                active.subscribers.add(res);
                req.on('close', () => active.subscribers.delete(res));
              }
            } else {
              const stored = loadRunEvents(runId, homeDir);
              for (const ev of stored) {
                res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
              }
              res.write(`event: done\ndata: ${JSON.stringify({ runId })}\n\n`);
              res.end();
            }
            return;
          }

          if (subPath.startsWith('artifacts/') && method === 'GET') {
            if (!checkToken(req, url)) {
              sendJson(res, 401, { error: 'Unauthorized: launch token required for artifact access' });
              return;
            }
            const rel = subPath.slice('artifacts/'.length);
            const runArtifactsDir = path.join(getConclavePaths(homeDir).runsDir, runId, 'artifacts');
            try {
              const safePath = assertPathInside(runArtifactsDir, rel);
              if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
                sendJson(res, 404, { error: 'Artifact not found' });
                return;
              }
              const ext = path.extname(safePath).toLowerCase();
              res.writeHead(200, {
                'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
              });
              fs.createReadStream(safePath).pipe(res);
            } catch {
              sendJson(res, 403, { error: 'Forbidden: path traversal rejected' });
            }
            return;
          }

          if (subPath.startsWith('files/') && method === 'GET') {
            if (!checkToken(req, url)) {
              sendJson(res, 401, { error: 'Unauthorized: launch token required for file access' });
              return;
            }
            const rel = subPath.slice('files/'.length);
            const manifest = loadRunManifest(runId, homeDir);
            if (!manifest?.workspaceDir) {
              sendJson(res, 404, { error: 'Workspace not found for run' });
              return;
            }
            try {
              const safePath = assertPathInside(manifest.workspaceDir, rel);
              if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
                sendJson(res, 404, { error: 'File not found' });
                return;
              }
              const content = fs.readFileSync(safePath, 'utf8');
              sendJson(res, 200, { path: rel, content, bytes: Buffer.byteLength(content, 'utf8') });
            } catch {
              sendJson(res, 403, { error: 'Forbidden: path traversal rejected' });
            }
            return;
          }
        }

        sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
        return;
      }

      // --- Static Dashboard Assets ---
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      const relAsset = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      let fullPath: string;
      try {
        fullPath = assertPathInside(webDistDir, relAsset);
      } catch {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        // SPA fallback to index.html for client-side navigation routes
        fullPath = path.join(webDistDir, 'index.html');
        if (!fs.existsSync(fullPath)) {
          res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Conclave web UI is not built yet. Run `npm run build` in the repository root.');
          return;
        }
      }

      const ext = path.extname(fullPath).toLowerCase();
      if (ext === '.html') {
        // Inject localhost launch token meta tag so the browser UI can call protected local APIs
        const html = fs.readFileSync(fullPath, 'utf8');
        const injected = html.replace(
          '</head>',
          `  <meta name="conclave-token" content="${token}" />\n  </head>`,
        );
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(injected);
        return;
      }

      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(fullPath).pipe(res);
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(options.port ?? 4173, host, () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind Conclave localhost server');
  }

  return {
    server,
    port: addr.port,
    url: `http://${host}:${addr.port}`,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        for (const active of activeRuns.values()) {
          active.controller.abort();
          for (const sub of active.subscribers) sub.end();
        }
        server.close(() => resolve());
      }),
  };
}
