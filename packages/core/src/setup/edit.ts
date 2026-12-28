import { parse as parseToml } from 'smol-toml';

/**
 * Edits to other programs' config files. The text outside our own entry is never
 * rewritten, and every result is parsed again and compared before it is used.
 */
export type Entry = Record<string, unknown> & { command: string; args: string[] };

interface Member {
  key: string;
  start: number;
  valueStart: number;
  valueEnd: number;
}

const skipSpace = (text: string, at: number): number => {
  while (/\s/.test(text[at] ?? '')) at++;
  return at;
};
function skipString(text: string, at: number): number {
  for (at++; text[at] !== '"'; at++) if (text[at] === '\\') at++;
  return at + 1;
}
function skipValue(text: string, at: number): number {
  if (text[at] === '"') return skipString(text, at);
  if (text[at] !== '{' && text[at] !== '[') {
    while (at < text.length && !/[\s,}\]]/.test(text[at]!)) at++;
    return at;
  }
  let depth = 0;
  do {
    if (text[at] === '"') at = skipString(text, at);
    else {
      if (text[at] === '{' || text[at] === '[') depth++;
      if (text[at] === '}' || text[at] === ']') depth--;
      at++;
    }
  } while (depth > 0);
  return at;
}
/** The members of the object that starts at `open`. The text is known to be valid JSON. */
function membersOf(text: string, open: number): Member[] {
  const out: Member[] = [];
  let at = skipSpace(text, open + 1);
  while (text[at] !== '}') {
    const start = at;
    at = skipString(text, at);
    const key = JSON.parse(text.slice(start, at)) as string;
    const valueStart = skipSpace(text, skipSpace(text, at) + 1);
    const valueEnd = skipValue(text, valueStart);
    out.push({ key, start, valueStart, valueEnd });
    at = skipSpace(text, valueEnd);
    if (text[at] === ',') at = skipSpace(text, at + 1);
  }
  return out;
}

function setMember(text: string, open: number, key: string, value: unknown): string {
  const list = membersOf(text, open);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const unit = text.match(/\n([ \t]+)"/)?.[1] ?? (text.trim() === '{}' || text.includes('\n') ? '  ' : '');
  const indentAt = (i: number) => text.slice(0, i).match(/(?:^|\n)([ \t]*)[^\n]*$/)?.[1] ?? '';
  const inner = list.length > 0 ? indentAt(list[0]!.start) : indentAt(open) + unit;
  const body = unit ? JSON.stringify(value, null, unit).replaceAll('\n', eol + inner) : JSON.stringify(value);
  const old = list.find((m) => m.key === key);
  if (old) return text.slice(0, old.valueStart) + body + text.slice(old.valueEnd);
  const member = `${JSON.stringify(key)}:${unit ? ' ' : ''}${body}`;
  const last = list.at(-1);
  if (last) {
    const gap = text.slice(0, last.start).match(/\s*$/)![0];
    return `${text.slice(0, last.valueEnd)},${gap}${member}${text.slice(last.valueEnd)}`;
  }
  const close = skipSpace(text, open + 1);
  return unit ? `${text.slice(0, open + 1)}${eol}${inner}${member}${eol}${indentAt(open)}${text.slice(close)}` : `${text.slice(0, open + 1)}${member}${text.slice(close)}`;
}

function removeMember(text: string, open: number, key: string): string {
  const list = membersOf(text, open);
  const i = list.findIndex((m) => m.key === key);
  if (i < 0) return text;
  if (list.length === 1) return text.slice(0, open + 1) + text.slice(skipSpace(text, list[0]!.valueEnd));
  if (i === list.length - 1) return text.slice(0, list[i - 1]!.valueEnd) + text.slice(list[i]!.valueEnd);
  return text.slice(0, list[i]!.start) + text.slice(list[i + 1]!.start);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function readJsonServer(raw: string, name: string): { entry: unknown; hasList: boolean } {
  const text = raw.replace(/^\uFEFF/, '').trim();
  const data = text ? (JSON.parse(text) as unknown) : {};
  if (!isObject(data)) throw new Error('It is not a JSON object.');
  if (data.mcpServers !== undefined && !isObject(data.mcpServers)) throw new Error('"mcpServers" is not an object.');
  return { entry: data.mcpServers?.[name], hasList: data.mcpServers !== undefined };
}

/** Set or, with null, remove `mcpServers.<name>`. `dropList` also removes the list if that leaves it empty. */
export function editJsonServer(raw: string, name: string, entry: Entry | null, dropList = false): string {
  readJsonServer(raw, name);
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  let text = raw.slice(bom.length);
  if (!text.trim()) text = '{}\n';
  const before = JSON.parse(text) as Record<string, unknown>;
  const open = text.indexOf('{');
  const list = () => membersOf(text, open).find((m) => m.key === 'mcpServers');
  const expected = structuredClone(before);
  if (entry) {
    if (!list()) text = setMember(text, open, 'mcpServers', {});
    text = setMember(text, list()!.valueStart, name, entry);
    expected.mcpServers = { ...(expected.mcpServers as object | undefined), [name]: entry };
  } else if (list()) {
    text = removeMember(text, list()!.valueStart, name);
    const servers = expected.mcpServers as Record<string, unknown>;
    delete servers[name];
    if (dropList && Object.keys(servers).length === 0) {
      text = removeMember(text, open, 'mcpServers');
      delete expected.mcpServers;
    }
  }
  if (!same(JSON.parse(text), expected)) throw new Error('The edit could not be made safely.');
  return bom + text;
}

const BEGIN = '# >>> conclave (managed by "conclave install") >>>';
const END = '# <<< conclave <<<';

function splitToml(raw: string): { before: string; after: string; ours: boolean } {
  const start = raw.indexOf(BEGIN);
  const stop = raw.indexOf(END, start);
  if (start < 0 || stop < 0) return { before: raw, after: '', ours: false };
  return { before: raw.slice(0, start), after: raw.slice(stop + END.length).replace(/^\r?\n/, ''), ours: true };
}

/** Whether the file has a server of this name that is not in our own marked block, however it is written. */
export function hasForeignToml(raw: string, name: string): boolean {
  const { before, after } = splitToml(raw);
  const data = parseToml((before + after).replace(/^\uFEFF/, '')) as { mcp_servers?: unknown };
  return isObject(data.mcp_servers) && name in data.mcp_servers;
}

export function editTomlServer(raw: string, name: string, entry: Entry | null): string {
  const { before, after, ours } = splitToml(raw);
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  let next: string;
  if (entry) {
    const lines = [BEGIN, `[mcp_servers.${name}]`, `command = ${JSON.stringify(entry.command)}`, `args = [${entry.args.map((a) => JSON.stringify(a)).join(', ')}]`, 'tool_timeout_sec = 120', END, ''];
    const lead = ours || !before ? '' : before.endsWith('\n') ? eol : eol + eol;
    next = before + lead + lines.join(eol) + after;
  } else {
    // Take back the blank line that was added in front.
    next = ours ? before.replace(/\r?\n(?=$)/, '') + after : raw;
    if (after && before && !next.slice(0, next.length - after.length).endsWith('\n')) next = `${next.slice(0, next.length - after.length)}${eol}${after}`;
  }
  const parsed = parseToml(next.replace(/^\uFEFF/, '')) as { mcp_servers?: Record<string, { command?: unknown }> };
  const rest = parseToml((before + after).replace(/^\uFEFF/, '')) as { mcp_servers?: Record<string, unknown> };
  if (entry && parsed.mcp_servers?.[name]?.command !== entry.command) throw new Error('The edit could not be made safely.');
  if (entry) delete parsed.mcp_servers![name];
  if (parsed.mcp_servers && Object.keys(parsed.mcp_servers).length === 0 && !rest.mcp_servers) delete parsed.mcp_servers;
  if (!same(parsed, rest)) throw new Error('The edit could not be made safely.');
  return next;
}
