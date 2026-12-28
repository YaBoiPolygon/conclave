const W = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'], DAY = 864e5;
const bad = (m) => { throw new Error(m); };
const day = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? ''); if (!m) bad('date'); const d = new Date(0); d.setUTCFullYear(+m[1], +m[2] - 1, +m[3]); if (iso(d.getTime()) !== s) bad('date'); return d.getTime(); };
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const make = (y, m, d) => { const x = new Date(0); x.setUTCFullYear(y, m, d); return x.getTime(); };
const wd = (t) => (new Date(t).getUTCDay() + 6) % 7;
export function occurrences(rule, limit) {
  const { freq, interval = 1, count, until, byWeekday, byMonthDay, exclude = [] } = rule;
  const start = day(rule.start), end = until === undefined ? Infinity : day(until), skip = new Set(exclude.map((x) => iso(day(x))));
  if (!['daily', 'weekly', 'monthly', 'yearly'].includes(freq)) bad('freq');
  for (const n of [interval, count ?? 1]) if (!Number.isInteger(n) || n < 1) bad('number');
  if (count !== undefined && until !== undefined) bad('count and until');
  let days = null, dates = null;
  if (byWeekday !== undefined) {
    if (!Array.isArray(byWeekday) || !byWeekday.length || freq === 'yearly') bad('byWeekday');
    days = byWeekday.map((s) => { const m = /^(-?[1-5])?(MO|TU|WE|TH|FR|SA|SU)$/.exec(s); if (!m || (m[1] && freq !== 'monthly')) bad('weekday'); return [m[1] ? +m[1] : 0, W.indexOf(m[2])]; });
  }
  if (byMonthDay !== undefined) {
    if (!Array.isArray(byMonthDay) || !byMonthDay.length || !['monthly', 'daily'].includes(freq)) bad('byMonthDay');
    dates = byMonthDay; if (!dates.every((n) => Number.isInteger(n) && n !== 0 && Math.abs(n) <= 31)) bad('day');
  }
  const s = new Date(start), ok = (t) => {
    const x = new Date(t), d = x.getUTCDate(), len = new Date(make(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
    if (days && !days.some(([p, w]) => w === wd(t) && (p === 0 || p === Math.ceil(d / 7) || p === -Math.ceil((len - d + 1) / 7)))) return false;
    if (dates && !dates.some((n) => n === d || n === d - len - 1)) return false;
    if (freq === 'weekly' && !days) return wd(t) === wd(start);
    if (freq === 'monthly' && !days && !dates) return d === s.getUTCDate();
    if (freq === 'yearly') return d === s.getUTCDate() && x.getUTCMonth() === s.getUTCMonth();
    return true;
  };
  const out = []; let used = 0, idle = 0;
  for (let k = 0; idle < 5000 && out.length < limit; k += interval) {
    let from, n;
    if (freq === 'daily') { from = start + k * DAY; n = 1; } else if (freq === 'weekly') { from = start - wd(start) * DAY + 7 * k * DAY; n = 7; } else { const y = s.getUTCFullYear(), m = s.getUTCMonth(); from = freq === 'monthly' ? make(y, m + k, 1) : make(y + k, m, 1); n = Math.round((freq === 'monthly' ? make(y, m + k + 1, 1) : make(y + k, m + 1, 1)) - from) / DAY; }
    if (from > end || !(from < 8.6e15) || new Date(from).getUTCFullYear() > 9999) break;
    let any = false;
    for (let t = from; t < from + n * DAY; t += DAY) {
      if (t < start || !ok(t)) continue;
      if (t > end || (count !== undefined && used >= count) || out.length >= limit) return out;
      any = true; used++; if (!skip.has(iso(t))) out.push(iso(t));
    }
    idle = any ? 0 : idle + 1;
  }
  return out;
}
