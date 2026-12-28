import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultResult, USERS } from '../../core/test/fake-host.js';

/** The shipped bundle, over real stdio, driven the way the Skill says. */
const bundle = path.resolve('packages/cli/dist/conclave.mjs');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-mcp-'));
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-mcp-proj-'));
const client = new Client({ name: 'test', version: '1' });
type Result = { isError?: boolean; content: Array<{ text: string }> };
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as unknown as Result;
  const text = r.content[0]!.text;
  return { isError: r.isError ?? false, text, json: () => JSON.parse(text) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
};

beforeAll(() => client.connect(new StdioClientTransport({ command: process.execPath, args: [bundle, 'mcp'], env: { ...(process.env as Record<string, string>), CONCLAVE_HOME: home, CONCLAVE_OFFLINE_ONLY: '1', T3CODE_THREAD_ID: '' } })));
afterAll(async () => {
  await client.close();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
});

describe('the shipped MCP server', () => {
  it('explains itself and keeps its tool list small', async () => {
    expect(client.getInstructions()).toMatch(/hands, not its head/);
    const { tools } = await client.listTools();
    expect(tools.length).toBeLessThanOrEqual(12);
    // Every session of every agent pays for this text.
    expect(JSON.stringify(tools).length).toBeLessThan(12_000);
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toEqual(['council', 'council-plan']);
  });

  it('runs a whole council over stdio', { timeout: 60_000 }, async () => {
    let action = (await call('conclave_start', { request: 'balanced: write a short note about rain', projectDir: project })).json();
    const seen: string[] = [];
    let radarNote = '';
    for (let i = 0; i < 30 && action.type !== 'final'; i++) {
      seen.push(action.type);
      if (action.card) {
        const html = fs.readFileSync(action.card.path, 'utf8');
        if (html.includes('No benchmark data')) radarNote = 'said so';
      }
      if (action.type === 'sync') action = (await call('conclave_sync_accounts', { runId: action.runId, capabilities: USERS.twoLabs })).json();
      else if (action.type === 'ask') {
        const result = Object.fromEntries(action.questions.map((q: { id: string; options: Array<{ label: string }> }) => [q.id, q.id.startsWith('accounts') ? q.options.map((o) => o.label) : [q.options[0]!.label]]));
        action = (await call('conclave_report', { runId: action.runId, reports: [{ actionId: action.actionId, result }] })).json();
      } else if (action.type === 'delegate') {
        const reports = action.tasks.map((t: any, n: number) => { // eslint-disable-line @typescript-eslint/no-explicit-any
          const [brief, result] = [...t.arguments.task.matchAll(/(\/\S+?\.(?:md|json))\b/g)].map((m: string[]) => m[1]!);
          fs.writeFileSync(result!, JSON.stringify(defaultResult(path.basename(brief!).split('.')[0]!, fs.readFileSync(brief!, 'utf8'))));
          return { actionId: t.actionId, result: { taskId: `t${i}${n}`, childThreadId: 'c', status: 'completed', workState: 'result_available', summary: 'done', providerInstanceId: t.arguments.target.providerInstanceId, model: t.arguments.target.model } };
        });
        action = (await call('conclave_report', { runId: action.runId, reports })).json();
      } else action = (await call('conclave_next', { runId: action.runId })).json();
    }
    expect(seen.slice(0, 2)).toEqual(['sync', 'ask']);
    expect(action.type).toBe('final');
    expect(action.message).toContain('Answer from draft');
    // Offline there is no real benchmark data, and a live run must not pretend otherwise.
    expect(radarNote).toBe('said so');
    const history = JSON.parse((await call('conclave_history')).text);
    expect(history[0]).toMatchObject({ status: 'done', result: 'reviewed', childTasks: 2 });
  });

  it('returns mistakes as instructions', async () => {
    const r = await call('conclave_report', { runId: '20260101-00000000', reports: [{ actionId: 'x', result: {} }] });
    expect(r.isError).toBe(true);
    expect((await call('conclave_preferences', { settings: { hotSpares: ['Nobody'] } })).text).toMatch(/no account called/);
    expect((await call('conclave_preferences', { settings: { maxChildTasks: 5 } })).json().settings.maxChildTasks).toBe(5);
  });
});
