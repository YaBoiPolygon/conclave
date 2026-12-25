import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { isValidLocalHostHeader, isValidLocalOriginHeader, startConclaveServer } from '../src/server.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-cli-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function rawHttpRequest(options: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        path: options.path,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe('Conclave CLI', () => {
  it('supports --version, radar, models --mock, dry-run routing, mock run, and runs inspection', async () => {
    const tmp = makeTmpDir();
    const capture = async (argv: string[]) => {
      let stdout = '';
      let stderr = '';
      const code = await runCli(argv, {
        homeDir: tmp,
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        },
      });
      return { code, stdout, stderr };
    };

    const ver = await capture(['--version', '--json']);
    expect(ver.code).toBe(0);
    expect(JSON.parse(ver.stdout).version).toBe('0.1.0');

    const radar = await capture(['radar', 'frontend_webdev', '--json']);
    expect(radar.code).toBe(0);
    expect(JSON.parse(radar.stdout).leaders.frontend_webdev.length).toBeGreaterThan(0);

    const models = await capture(['models', '--mock', '--json']);
    expect(models.code).toBe(0);
    expect(JSON.parse(models.stdout).models.length).toBeGreaterThan(0);

    const dry = await capture([
      'Build a specialty coffee storefront with filtering and cart',
      '--dry-run',
      '--mock',
      '--json',
    ]);
    expect(dry.code).toBe(0);
    const dryJson = JSON.parse(dry.stdout);
    expect(dryJson.callsSpent).toBe(0);
    expect(dryJson.intake.taskClass).toBe('app_building');

    const run = await capture([
      'Write a concise architecture note on consensus protocols',
      '--mock',
      '--depth',
      'quick',
      '--skip-browser-verify',
      '--json',
    ]);
    expect(run.code).toBe(0);
    const runJson = JSON.parse(run.stdout);
    expect(runJson.runId).toMatch(/^run-/);

    const listed = await capture(['runs', '--json']);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.stdout).runs.some((r: { runId: string }) => r.runId === runJson.runId)).toBe(true);
  });
});

describe('Conclave Localhost Dashboard Server Security & API', () => {
  it('validates Host/Origin headers, enforces launch token on mutations/artifacts, blocks traversal, and streams mock runs', async () => {
    expect(isValidLocalHostHeader('127.0.0.1:4173')).toBe(true);
    expect(isValidLocalHostHeader('localhost:4173')).toBe(true);
    expect(isValidLocalHostHeader('evil.rebind.example:4173')).toBe(false);
    expect(isValidLocalOriginHeader('http://127.0.0.1:4173')).toBe(true);
    expect(isValidLocalOriginHeader('https://evil.example')).toBe(false);

    const tmp = makeTmpDir();
    const running = await startConclaveServer({ port: 0, homeDir: tmp, token: 'test-launch-token-123456' });

    try {
      // DNS rebinding Host rejected
      const badHost = await rawHttpRequest({
        port: running.port,
        path: '/api/health',
        headers: { Host: 'attacker.example:4173' },
      });
      expect(badHost.status).toBe(403);

      // Cross-origin request rejected
      const badOrigin = await rawHttpRequest({
        port: running.port,
        path: '/api/health',
        headers: { Host: `127.0.0.1:${running.port}`, Origin: 'https://evil.example' },
      });
      expect(badOrigin.status).toBe(403);

      // Missing launch token rejected on POST /api/runs
      const noTok = await rawHttpRequest({
        port: running.port,
        path: '/api/runs',
        method: 'POST',
        headers: { Host: `127.0.0.1:${running.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'test', mode: 'mock' }),
      });
      expect(noTok.status).toBe(401);

      // Valid dry-run route preview
      const routeRes = await rawHttpRequest({
        port: running.port,
        path: '/api/route',
        method: 'POST',
        headers: { Host: `127.0.0.1:${running.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Solve a number theory olympiad proof', mode: 'mock', depth: 'standard' }),
      });
      expect(routeRes.status).toBe(200);
      expect(JSON.parse(routeRes.body).stages.length).toBeGreaterThanOrEqual(3);

      // Valid tokenized mock run start + SSE stream completion
      const startRes = await rawHttpRequest({
        port: running.port,
        path: '/api/runs',
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${running.port}`,
          'Content-Type': 'application/json',
          Authorization: `Bearer ${running.token}`,
        },
        body: JSON.stringify({
          prompt: 'Write a short technical memo on benchmark shrinkage',
          mode: 'mock',
          depth: 'quick',
          skipBrowserVerify: true,
        }),
      });
      expect(startRes.status).toBe(202);
      const { runId } = JSON.parse(startRes.body) as { runId: string };

      // Stream until SSE closes with event: done
      const sseRes = await rawHttpRequest({
        port: running.port,
        path: `/api/runs/${runId}/stream`,
        headers: { Host: `127.0.0.1:${running.port}` },
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.body).toContain('event: run.finished');
      expect(sseRes.body).toContain('event: done');

      // Artifact path traversal rejected even with valid token
      const traversal = await rawHttpRequest({
        port: running.port,
        path: `/api/runs/${runId}/artifacts/%2e%2e%2fmanifest.json?token=${running.token}`,
        headers: { Host: `127.0.0.1:${running.port}` },
      });
      expect(traversal.status).toBe(403);
    } finally {
      await running.close();
    }
  });
});
