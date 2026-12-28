import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  Council,
  doctor,
  doctorText,
  getConclavePaths,
  liveRadar,
  listRuns,
  loadCatalog,
  loadPreferences,
  migrateDataDir,
  PLAYBOOKS,
  PROTOCOL_VERSION,
  ProtocolError,
  savePreferences,
  scorePooled,
  SettingsSchema,
  VERSION,
  writeCard,
  type CouncilOptions,
} from '@conclave/core';
import { z } from 'zod';

export const INSTRUCTIONS = [
  'Conclave runs a council of the models in the user’s own T3 Code accounts. Use it only when the user asks for Conclave, a council or /conclave.',
  'You are its hands, not its head. Call conclave_start, then do exactly what each returned action says and report back until the action type is "final" or "pause".',
  'Never choose, change or suggest a model or account yourself, never answer its questions for the user, and never do a child’s work yourself.',
  'If an action has a card, first call T3’s html_render with the card’s path, title and height.',
  'Inside a Conclave child task, do not use these tools.',
].join('\n');

const RunId = z.string().describe('The runId from an earlier action.');

export function createServer(options: CouncilOptions = {}): McpServer {
  const home = options.home;
  const council = new Council({ radar: () => liveRadar(home), hostThreadId: process.env.T3CODE_THREAD_ID ?? null, ...options });
  const server = new McpServer({ name: 'conclave', version: VERSION }, { instructions: INSTRUCTIONS });
  const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }] });
  /** Protocol mistakes are the conductor's to fix, so they come back as instructions, not crashes. */
  const guard = async (fn: () => Promise<unknown> | unknown) => {
    try {
      return text(await fn());
    } catch (err) {
      const known = err instanceof ProtocolError;
      return { isError: true, ...text(known ? err.message : `Conclave failed: ${err instanceof Error ? err.message : err}. Tell the user; "/conclave doctor" may show the cause.`) };
    }
  };
  const read = { readOnlyHint: true, openWorldHint: false };
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  server.registerTool(
    'conclave_start',
    {
      title: 'Start a council',
      description: 'Start a council run for a user request. Returns the first action.',
      inputSchema: {
        request: z.string().min(1).max(200_000).describe('The user’s words after /conclave, unchanged, with any context a newcomer would need.'),
        projectDir: z.string().optional().describe('Absolute path of the project folder this chat works in.'),
        threadId: z.string().optional().describe('The T3 thread ID, if you know it.'),
        playbook: z.enum(PLAYBOOKS).optional().describe('Only if the kind of task is not obvious from the request.'),
        mode: z.enum(['eco', 'balanced', 'max', 'auto']).optional().describe('Only if the user named one.'),
        strategy: z.enum(['quality', 'spread']).optional().describe('Only if the user asked for it.'),
        maxTasks: z.number().int().min(1).max(40).optional().describe('Only if the user set a limit on child tasks.'),
        planOnly: z.boolean().optional().describe('Show the plan and stop. Spends nothing.'),
        askAccounts: z.boolean().optional().describe('Ask which accounts to use even if a choice is remembered.'),
      },
      annotations: write,
    },
    (args) => guard(() => council.start(args)),
  );
  server.registerTool('conclave_next', { title: 'Next action', description: 'Get the current action of a run. Use it after "continue", or when you lost track.', inputSchema: { runId: RunId }, annotations: write }, ({ runId }) => guard(() => council.next(runId)));
  server.registerTool(
    'conclave_report',
    {
      title: 'Report results',
      description: 'Report what happened for one or more actionIds and get the next action. Pass T3 tool results and the user’s answers unchanged. Repeating a report is safe.',
      inputSchema: {
        runId: RunId,
        reports: z.array(z.object({ actionId: z.string(), result: z.unknown().describe('The unchanged tool result, or {"<question id>": ["<label>"]} for questions.') })).min(1).max(12),
      },
      annotations: write,
    },
    ({ runId, reports }) => guard(() => council.report(runId, reports.map((r) => ({ actionId: r.actionId, result: r.result })))),
  );
  server.registerTool(
    'conclave_sync_accounts',
    {
      title: 'Read the T3 accounts',
      description: 'Pass the result of T3’s orchestrator_capabilities tool. With runId, returns that run’s next action.',
      inputSchema: { capabilities: z.unknown().describe('The orchestrator_capabilities result, unchanged.'), runId: RunId.optional() },
      annotations: write,
    },
    ({ capabilities, runId }) =>
      guard(async () => {
        const { catalog } = await council.sync(capabilities, runId);
        if (runId) return council.next(runId);
        return { usable: catalog.accounts.filter((a) => a.usable).map((a) => a.nickname), notUsable: catalog.accounts.filter((a) => !a.usable).map((a) => ({ account: a.nickname, why: a.unusableReason })), warnings: catalog.warnings };
      }),
  );
  server.registerTool(
    'conclave_resume',
    { title: 'Resume a run', description: 'Continue a paused, stopped or interrupted run. Without runId, the latest unfinished one of this chat. Finished stages are not run again.', inputSchema: { runId: RunId.optional(), threadId: z.string().optional() }, annotations: write },
    (args) => guard(() => council.resume(args)),
  );
  server.registerTool('conclave_cancel', { title: 'Cancel a run', description: 'Stop a run for good. Finished work is kept.', inputSchema: { runId: RunId }, annotations: { ...write, destructiveHint: true } }, ({ runId }) => guard(() => council.cancel(runId)));

  server.registerTool(
    'conclave_accounts',
    {
      title: 'Accounts and usage',
      description: 'Show the user’s accounts, their usage (measured or estimated) and which choices are remembered. Returns a card.',
      inputSchema: {},
      annotations: read,
    },
    () =>
      guard(async () => {
        const view = await council.overview();
        if (!view.catalog) return 'No accounts yet. Call T3’s orchestrator_capabilities, pass its result to conclave_sync_accounts, then call this again.';
        const { accounts } = view.catalog;
        const card = writeCard({ kind: 'usage', run: null, accounts, usageOf: view.usageOf, usageNote: view.probe.reason, measured: view.probe.available, now: council.now(), file: path.join(getConclavePaths(home).home, 'cards', 'usage.html') });
        const names = (ids: string[]) => ids.map((id) => accounts.find((a) => a.id === id)?.nickname ?? `${id} (gone)`);
        const p = loadPreferences(home);
        return {
          card,
          usage: view.probe.available ? 'read from T3 Code; rows marked "est." in the card are estimates' : `estimated. ${view.probe.reason}`,
          syncedAt: view.catalog.syncedAt,
          remembered: {
            everywhere: p.everywhere && { accounts: names(p.everywhere.accounts), mode: p.everywhere.mode, strategy: p.everywhere.strategy },
            projects: Object.entries(p.projects).map(([dir, c]) => ({ dir, accounts: names(c.accounts), mode: c.mode, strategy: c.strategy })),
            chats: Object.keys(p.chats).length,
          },
          do: 'Show the card. Say what is remembered. To change it, call conclave_preferences with forget; the next run then asks again.',
        };
      }),
  );
  server.registerTool(
    'conclave_preferences',
    {
      title: 'Preferences',
      description: 'Read or change settings, or forget remembered account choices. Change something only when the user asked for it.',
      inputSchema: {
        forget: z.enum(['chats', 'projects', 'everywhere', 'all']).optional(),
        settings: SettingsSchema.omit({ allowUncontained: true }).partial().strict().optional().describe('hotSpares takes account IDs or nicknames. Running generated code without a sandbox can only be allowed by the user, by hand; see docs/security.md.'),
      },
      annotations: write,
    },
    ({ forget, settings }) =>
      guard(() => {
        const prefs = loadPreferences(home);
        if (forget === 'chats' || forget === 'all') prefs.chats = {};
        if (forget === 'projects' || forget === 'all') prefs.projects = {};
        if (forget === 'everywhere' || forget === 'all') prefs.everywhere = null;
        if (settings) {
          const change = { ...settings };
          if (change.hotSpares) {
            const accounts = loadCatalog(home)?.accounts ?? [];
            change.hotSpares = change.hotSpares.map((s) => {
              const hit = accounts.find((a) => a.id === s || a.nickname.toLowerCase() === s.toLowerCase());
              if (!hit) throw new ProtocolError(`There is no account called "${s}".`);
              return hit.id;
            });
          }
          prefs.settings = SettingsSchema.parse({ ...prefs.settings, ...change });
        }
        if (forget || settings) savePreferences(prefs, home);
        return { settings: prefs.settings, remembered: { everywhere: prefs.everywhere !== null, projects: Object.keys(prefs.projects).length, chats: Object.keys(prefs.chats).length } };
      }),
  );
  server.registerTool(
    'conclave_history',
    { title: 'Past runs', description: 'List recent runs, newest first.', inputSchema: { limit: z.number().int().min(1).max(50).default(10) }, annotations: read },
    ({ limit }) =>
      guard(() =>
        listRuns(home)
          .slice(0, limit)
          .map((r) => ({ runId: r.id, at: r.createdAt, status: r.status, result: r.final?.trust ?? null, mode: r.mode, kind: r.intake.playbook, childTasks: r.attempts.length, request: r.prompt.slice(0, 100) })),
      ),
  );
  server.registerTool(
    'conclave_radar',
    {
      title: 'Benchmark ranking',
      description: 'How public benchmarks rank the models in the user’s accounts for one kind of work.',
      inputSchema: { capability: z.enum(['agentic_coding', 'algorithmic_coding', 'frontend_webdev', 'reasoning', 'math', 'writing', 'research', 'factuality', 'instruction_following', 'long_context']) },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ capability }) =>
      guard(async () => {
        const snapshot = await (options.radar?.() ?? liveRadar(home));
        if (!snapshot) return 'There is no benchmark data yet. Check the network, then try again.';
        const models = new Map((loadCatalog(home)?.accounts ?? []).flatMap((a) => a.models).map((m) => [m.id, m]));
        const rows = [...models.values()]
          .map((m) => ({ m, s: scorePooled(snapshot, m.canonicalId, 'high', { [capability]: 1 }) }))
          .sort((a, b) => Number(b.s.observationCount > 0) - Number(a.s.observationCount > 0) || b.s.score - a.s.score);
        return {
          updated: snapshot.createdAt,
          note: 'Scores are 0 to 100, pooled across sources, at high effort. Differences inside the ± are not meaningful.',
          models: rows.map(({ m, s }) => (s.observationCount === 0 ? { model: m.label, lab: m.lab, score: null, note: 'no public result yet' } : { model: m.label, lab: m.lab, score: Math.round(s.score), plusMinus: Math.round(s.uncertainty), results: s.observationCount })),
        };
      }),
  );
  server.registerTool('conclave_doctor', { title: 'Check the setup', description: 'Check the installation and explain fixes. Show the user the text as it is.', inputSchema: {}, annotations: read }, () => guard(async () => doctorText(await doctor({ home }))));

  const prompt = (name: string, title: string, description: string, body: (r: string) => string) =>
    server.registerPrompt(name, { title, description, argsSchema: { request: z.string().optional() } }, ({ request }) => ({ messages: [{ role: 'user', content: { type: 'text', text: body(request ?? '') } }] }));
  prompt('council', 'Run a council', 'Several of your models work on one request', (r) => `Run a Conclave council for this request: call conclave_start with it unchanged and follow the actions it returns.\n\n${r}`);
  prompt('council-plan', 'Plan a council', 'Show who would do what, without spending anything', (r) => `Call conclave_start with planOnly true and this request unchanged, then follow the actions it returns.\n\n${r}`);
  return server;
}

export async function serveStdio(options: CouncilOptions = {}): Promise<void> {
  migrateDataDir(options.home);
  await createServer(options).connect(new StdioServerTransport());
}

export { PROTOCOL_VERSION };
