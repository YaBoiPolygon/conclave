import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ensureDir, getConclavePaths, readJsonIfExists, writeJsonAtomic } from '../storage.js';
import { CatalogSchema, type Catalog } from './host.js';

export const MODES = ['eco', 'balanced', 'max'] as const;
export type Mode = (typeof MODES)[number];
export const ModeChoiceSchema = z.enum(['eco', 'balanced', 'max', 'auto']);
export type ModeChoice = z.infer<typeof ModeChoiceSchema>;
export const StrategySchema = z.enum(['quality', 'spread']);
export type Strategy = z.infer<typeof StrategySchema>;
export const RememberSchema = z.enum(['ask', 'chat', 'project', 'everywhere']);
export type Remember = z.infer<typeof RememberSchema>;

const ChoiceSchema = z.object({
  accounts: z.array(z.string()).min(1),
  mode: ModeChoiceSchema.default('balanced'),
  strategy: StrategySchema.default('quality'),
  savedAt: z.string(),
});
export type SavedChoice = z.infer<typeof ChoiceSchema>;

export const SettingsSchema = z.object({
  /** Most child tasks one run may start, whatever the mode. */
  maxChildTasks: z.number().int().min(1).max(40).default(14),
  maxEffort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('xhigh'),
  /** Skip a pool once it is this full, 0.1 to 1. */
  maxPoolShare: z.number().min(0.1).max(1).default(0.95),
  /** Accounts that may take over automatically for the same model. */
  hotSpares: z.array(z.string()).default([]),
  confirmPlan: z.enum(['never', 'max', 'always']).default('max'),
  /** `auto` reads `t3 usage limits` when this T3 version has it. */
  usageSource: z.enum(['auto', 'estimate']).default('auto'),
  /** Research runs fetch cited public pages to check quotes. */
  checkCitations: z.boolean().default(true),
  /** Run generated code without OS containment. Off means those checks are skipped. */
  allowUncontained: z.boolean().default(false),
  /** Optional multiplier per account for the estimator, such as 5 for a "5x" plan. */
  planSize: z.record(z.string(), z.number().positive().max(100)).default({}),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const PreferencesSchema = z.object({
  schemaVersion: z.literal(2),
  settings: SettingsSchema.default({}),
  everywhere: ChoiceSchema.nullable().default(null),
  projects: z.record(z.string(), ChoiceSchema).default({}),
  chats: z.record(z.string(), ChoiceSchema).default({}),
});
export type Preferences = z.infer<typeof PreferencesSchema>;

const EMPTY: Preferences = PreferencesSchema.parse({ schemaVersion: 2 });

export function loadPreferences(homeDir?: string): Preferences {
  const file = getConclavePaths(homeDir).preferencesPath;
  let raw: unknown;
  try {
    raw = readJsonIfExists<unknown>(file);
  } catch {
    raw = undefined;
  }
  if (raw === null) return structuredClone(EMPTY);
  const parsed = PreferencesSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  // Unreadable preferences must never widen the allowlist, so ask again.
  if (fs.existsSync(file)) fs.renameSync(file, `${file}.unreadable-${Date.now()}`);
  return structuredClone(EMPTY);
}

export function savePreferences(prefs: Preferences, homeDir?: string): void {
  const chats = Object.entries(prefs.chats).sort((a, b) => b[1].savedAt.localeCompare(a[1].savedAt)).slice(0, 200);
  writeJsonAtomic(getConclavePaths(homeDir).preferencesPath, { ...prefs, chats: Object.fromEntries(chats) });
}

/** The narrowest remembered choice that applies, limited to accounts that still work. */
export function findSavedChoice(
  prefs: Preferences,
  where: { threadId?: string | null; projectDir?: string | null },
  catalog: Catalog,
): (SavedChoice & { scope: Exclude<Remember, 'ask'> }) | null {
  const options: Array<[Exclude<Remember, 'ask'>, SavedChoice | null | undefined]> = [
    ['chat', where.threadId ? prefs.chats[where.threadId] : null],
    ['project', where.projectDir ? prefs.projects[path.resolve(where.projectDir)] : null],
    ['everywhere', prefs.everywhere],
  ];
  for (const [scope, choice] of options) {
    if (!choice) continue;
    const accounts = choice.accounts.filter((id) => catalog.accounts.some((a) => a.id === id && a.usable));
    if (accounts.length > 0) return { ...choice, accounts, scope };
  }
  return null;
}

export function rememberChoice(
  prefs: Preferences,
  scope: Remember,
  where: { threadId?: string | null; projectDir?: string | null },
  choice: Omit<SavedChoice, 'savedAt'>,
  now = new Date(),
): boolean {
  const saved = { ...choice, savedAt: now.toISOString() };
  if (scope === 'chat' && where.threadId) prefs.chats[where.threadId] = saved;
  else if (scope === 'project' && where.projectDir) prefs.projects[path.resolve(where.projectDir)] = saved;
  else if (scope === 'everywhere') prefs.everywhere = saved;
  else return false;
  return true;
}

export function loadCatalog(homeDir?: string): Catalog | null {
  try {
    const parsed = CatalogSchema.safeParse(readJsonIfExists<unknown>(getConclavePaths(homeDir).catalogPath));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function saveCatalog(catalog: Catalog, homeDir?: string): void {
  writeJsonAtomic(getConclavePaths(homeDir).catalogPath, catalog);
}

export const DATA_VERSION = 2;

/**
 * Bring an older data folder up to date. Version 1 (Conclave 0.x) kept runs and
 * a quota ledger in shapes nothing reads now; they are moved aside, not deleted.
 */
export function migrateDataDir(homeDir?: string): { migrated: boolean; note: string | null } {
  const paths = getConclavePaths(homeDir);
  ensureDir(paths.home);
  let version: { schemaVersion?: number } | null = null;
  try {
    version = readJsonIfExists<{ schemaVersion?: number }>(paths.versionPath);
  } catch {
    version = null;
  }
  if (version?.schemaVersion === DATA_VERSION) return { migrated: false, note: null };
  if (typeof version?.schemaVersion === 'number' && version.schemaVersion > DATA_VERSION) {
    throw new Error(`${paths.home} was written by a newer Conclave (data version ${version.schemaVersion}). Update Conclave.`);
  }
  let note: string | null = null;
  const legacy = ['runs', 'quota', 'replay'].filter((d) => fs.existsSync(path.join(paths.home, d)));
  if (legacy.length > 0 && fs.existsSync(path.join(paths.home, 'quota'))) {
    const target = path.join(paths.home, 'legacy-v1');
    ensureDir(target);
    for (const dir of legacy) {
      const to = path.join(target, dir);
      if (!fs.existsSync(to)) fs.renameSync(path.join(paths.home, dir), to);
    }
    note = `Moved data from Conclave 0.x to ${target}.`;
  }
  writeJsonAtomic(paths.versionPath, { schemaVersion: DATA_VERSION, updatedAt: new Date().toISOString() });
  return { migrated: true, note };
}
