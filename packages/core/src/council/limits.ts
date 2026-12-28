/** Why a child task failed. Unknown stays unknown: guessing "quota" would bench a healthy account. */
export type FailureKind =
  | 'quota_exhausted'
  | 'rate_limited'
  | 'overloaded'
  | 'auth'
  | 'model_unavailable'
  | 'timeout'
  | 'cancelled'
  | 'unknown';

export interface Failure {
  kind: FailureKind;
  /** When the limit lifts, if the message says. */
  resetAt: string | null;
  /** The part of the message that decided it. */
  evidence: string;
}

interface Pattern {
  kind: FailureKind;
  regex: RegExp;
  drivers?: string[];
}

/** First match wins. Wording collected from T3 Code's own adapters and tests; see docs/quotas.md. */
const PATTERNS: Pattern[] = [
  { kind: 'quota_exhausted', regex: /you['’]ve hit your (?:\w+[ -]){0,2}(?:usage |session |weekly |monthly )?limit/i },
  { kind: 'quota_exhausted', regex: /(?:usage|session|weekly|monthly|5-hour|five-hour) limit (?:has been )?(?:reached|exceeded)/i },
  { kind: 'quota_exhausted', regex: /reached (?:your|their|the) [\w\s]{0,30}usage limit/i },
  { kind: 'quota_exhausted', regex: /\busageLimitExceeded\b|\bGoUsageLimitError\b|subscription quota exceeded|insufficient (?:account )?(?:funds|quota)/i },
  { kind: 'quota_exhausted', regex: /(?:reached|hit|used up) (?:your|the) (?:[\w-]+ ){0,4}quota\b/i },
  { kind: 'quota_exhausted', regex: /exhausted your (?:capacity|quota)|quota (?:exhausted|exceeded)|exceeded your current quota/i, },
  { kind: 'quota_exhausted', regex: /RESOURCE_EXHAUSTED|individual quota reached/i, drivers: ['antigravity'] },
  { kind: 'overloaded', regex: /\boverloaded\b|serverOverloaded|\b529\b|at capacity|no capacity available|\b503\b[^.\n]{0,40}(?:unavailable|overload)/i },
  { kind: 'rate_limited', regex: /rate[ -]limit(?:ed| reached| exceeded)?|too many requests|\b429\b|RESOURCE_EXHAUSTED/i },
  { kind: 'auth', regex: /not (?:logged|signed) in|please (?:log|sign) in|run \/login|authentication[ _](?:failed|error|required)|invalid api key|unauthori[sz]ed|\b401\b|SUBSCRIPTION_REQUIRED|(?:token|session|credentials?) (?:has |have )?expired/i },
  { kind: 'model_unavailable', regex: /(?:model|provider instance)(?:[^.\n]|\.\d){0,80}(?:not found|not available|unavailable|not supported|does not exist|is disabled)|unknown model|no access to (?:the )?model/i },
  { kind: 'timeout', regex: /timed? ?out|deadline exceeded|ETIMEDOUT/i },
  { kind: 'cancelled', regex: /cancell?ed by (?:the )?user|interrupted by (?:the )?user/i },
];

export function classifyFailure(input: { text: string; status?: string; driver?: string; now?: Date; timeZone?: string }): Failure {
  const text = input.text.slice(0, 8000);
  for (const pattern of PATTERNS) {
    if (pattern.drivers && !pattern.drivers.includes(input.driver ?? '')) continue;
    const match = text.match(pattern.regex);
    if (!match) continue;
    const limited = pattern.kind === 'quota_exhausted' || pattern.kind === 'rate_limited' || pattern.kind === 'overloaded';
    const start = Math.max(0, (match.index ?? 0) - 40);
    return {
      kind: pattern.kind,
      resetAt: limited ? parseResetTime(text, input.now ?? new Date(), input.timeZone) : null,
      evidence: text.slice(start, start + 200).replace(/\s+/g, ' ').trim(),
    };
  }
  if (input.status === 'cancelled' || input.status === 'interrupted') {
    return { kind: 'cancelled', resetAt: null, evidence: `T3 reported "${input.status}".` };
  }
  return { kind: 'unknown', resetAt: null, evidence: text.slice(0, 200).replace(/\s+/g, ' ').trim() || 'No message was given.' };
}

/**
 * T3's summary of a failed task can say "quota reached" while only the child's own last message
 * says when it resets. That message is model text, so it counts only when it is a short limit notice.
 */
export function withLastMessage(input: Parameters<typeof classifyFailure>[0], lastMessage: string | null): Failure {
  const failure = classifyFailure(input);
  const limited = failure.kind === 'quota_exhausted' || failure.kind === 'rate_limited';
  if (!lastMessage || lastMessage.length > 600 || failure.resetAt || !(limited || failure.kind === 'unknown')) return failure;
  const last = classifyFailure({ ...input, text: lastMessage });
  if (last.kind !== 'quota_exhausted' && last.kind !== 'rate_limited') return failure;
  return limited ? { ...failure, resetAt: last.resetAt } : last;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Offset of `timeZone` from UTC at `at`, in ms. */
function zoneOffset(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(at));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(at / 1000) * 1000;
}

function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, timeZone: string): number {
  const guess = Date.UTC(y, mo, d, h, mi);
  const first = guess - zoneOffset(guess, timeZone);
  return guess - zoneOffset(first, timeZone); // second pass settles daylight-saving edges
}

/** Read "resets 5:20pm (Europe/Berlin)", "try again at Nov 11th, 2026 3:37 PM", "in 2h 5m" or an ISO time. */
export function parseResetTime(text: string, now: Date, localZone?: string): string | null {
  const nowMs = now.getTime();
  const future = (ms: number) => (Number.isFinite(ms) && ms > nowMs && ms < nowMs + 40 * 86_400_000 ? new Date(ms).toISOString() : null);

  const iso = text.match(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})\b/);
  if (iso) {
    const hit = future(Date.parse(iso[0]));
    if (hit) return hit;
  }

  const rel = text.match(/(?:resets?|again|retry|available|wait)[^.\n]{0,30}?\b(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:d(?:ays?)?|h(?:(?:ou)?rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)\b[\s,]*(?:and\s+)?)+)/i);
  if (rel) {
    let ms = 0;
    for (const m of rel[1]!.matchAll(/(\d+(?:\.\d+)?)\s*(d|h|m|s)/gi)) {
      ms += Number(m[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 }[m[2]!.toLowerCase() as 'd' | 'h' | 'm' | 's'];
    }
    if (ms > 0) return future(nowMs + ms);
  }

  const clock = text.match(
    /(?:resets?|again)(?:\s+(?:at|on))?\s+(?:([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4}),?\s+)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b\.?(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z_+-]+)*)\))?/i,
  );
  if (clock) {
    let zone = clock[7] ?? localZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: zone });
    } catch {
      zone = 'UTC';
    }
    const hour = (Number(clock[4]) % 12) + (clock[6]!.toLowerCase() === 'p' ? 12 : 0);
    const minute = Number(clock[5] ?? 0);
    const local = new Date(nowMs + zoneOffset(nowMs, zone));
    if (clock[1]) {
      const month = MONTHS.indexOf(clock[1].toLowerCase());
      if (month < 0) return null;
      const year = clock[3] ? Number(clock[3]) : local.getUTCFullYear();
      const at = zonedToUtc(year, month, Number(clock[2]), hour, minute, zone);
      return future(at) ?? (clock[3] ? null : future(zonedToUtc(year + 1, month, Number(clock[2]), hour, minute, zone)));
    }
    const today = zonedToUtc(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, minute, zone);
    return future(today) ?? future(zonedToUtc(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1, hour, minute, zone));
  }
  return null;
}
