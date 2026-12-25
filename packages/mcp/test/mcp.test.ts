import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createConclaveMcpServer } from '../src/server.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-mcp-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Conclave MCP Server', () => {
  it('completes full SDK client/server round-trips for all 5 tools with 0 live calls', async () => {
    const tmp = makeTmpDir();
    const server = createConclaveMcpServer({ homeDir: tmp });
    const client = new Client({ name: 'conclave-test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const tools = await client.listTools();
      const names = tools.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        'conclave_models',
        'conclave_radar',
        'conclave_route',
        'conclave_run',
        'conclave_status',
      ]);

      // 1. conclave_radar
      const radarRes = await client.callTool({
        name: 'conclave_radar',
        arguments: { capability: 'frontend_webdev', limit: 3 },
      });
      const radarText = (radarRes.content as Array<{ type: string; text: string }>)[0]!.text;
      const radarJson = JSON.parse(radarText);
      expect(radarJson.synthetic).toBe(true);
      expect(radarJson.leaders.frontend_webdev.length).toBeGreaterThan(0);

      // 2. conclave_models
      const modelsRes = await client.callTool({
        name: 'conclave_models',
        arguments: { mode: 'mock' },
      });
      const modelsJson = JSON.parse((modelsRes.content as Array<{ type: string; text: string }>)[0]!.text);
      expect(modelsJson.availableCount).toBeGreaterThan(0);

      // 3. conclave_route (0 calls)
      const routeRes = await client.callTool({
        name: 'conclave_route',
        arguments: {
          prompt: 'Build an accessible coffee e-commerce website with cart and checkout',
          depth: 'standard',
          mode: 'mock',
        },
      });
      const routeJson = JSON.parse((routeRes.content as Array<{ type: string; text: string }>)[0]!.text);
      expect(routeJson.callsSpent).toBe(0);
      expect(routeJson.taskClass).toBe('app_building');
      expect(routeJson.stages.length).toBeGreaterThanOrEqual(3);

      // 4. conclave_run refuses live without confirmLive=true
      const blockedRes = await client.callTool({
        name: 'conclave_run',
        arguments: { prompt: 'hello', mode: 'live' },
      });
      expect(blockedRes.isError).toBe(true);

      // 5. conclave_run executes mock run end-to-end and conclave_status inspects it
      const runRes = await client.callTool({
        name: 'conclave_run',
        arguments: {
          prompt: 'Write a short technical architecture brief for an event-sourced prompt router',
          depth: 'quick',
          mode: 'mock',
          skipBrowserVerify: true,
        },
      });
      expect(runRes.isError).toBeFalsy();
      const runJson = JSON.parse((runRes.content as Array<{ type: string; text: string }>)[0]!.text);
      expect(runJson.runId).toMatch(/^run-/);

      const statusRes = await client.callTool({
        name: 'conclave_status',
        arguments: { runId: runJson.runId },
      });
      const statusJson = JSON.parse((statusRes.content as Array<{ type: string; text: string }>)[0]!.text);
      expect(statusJson.run.runId).toBe(runJson.runId);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
