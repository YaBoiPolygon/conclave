import { afterEach, describe, expect, it } from 'vitest';
import { loadRun, type Action } from '../src/index.js';
import { FakeHost, USERS, type UserName } from './fake-host.js';

const hosts: FakeHost[] = [];
const host = (user: UserName) => {
  const h = new FakeHost(USERS[user]);
  hosts.push(h);
  return h;
};
const isType = (a: Action, type: 'final') => {
  expect(a.type, JSON.stringify(a).slice(0, 600)).toBe(type);
  return a as Extract<Action, { type: 'final' }>;
};
const runOf = (h: FakeHost, a: Action) => loadRun(h.home, a.runId!);
afterEach(() => hosts.splice(0).forEach((h) => h.dispose()));

describe('every kind of user gets a finished run', () => {
  const requests = {
    build: 'build a unit converter web page',
    write: 'write a short blog post about tides',
    review: 'review this project for bugs',
    math: 'prove that the sum of two even numbers is even',
    research: 'research the history of the metre and cite sources',
  };
  for (const user of Object.keys(USERS) as UserName[]) {
    for (const mode of ['eco', 'balanced', 'max'] as const) {
      it(`${user}, ${mode}`, async () => {
        const h = host(user);
        for (const [playbook, request] of Object.entries(requests)) {
          const before = h.calls.length;
          const end = isType(await h.run({ request, mode }), 'final');
          const run = runOf(h, end);
          expect(run.status, `${playbook}: ${end.message}`).toBe('done');
          expect(run.intake.playbook).toBe(playbook);
          const used = h.calls.length - before;
          expect(used).toBeGreaterThan(0);
          expect(used).toBeLessThanOrEqual(run.budget);
          for (const c of h.calls) expect(run.approved).toContain(c.args.target.providerInstanceId);
        }
      });
    }
  }
});
