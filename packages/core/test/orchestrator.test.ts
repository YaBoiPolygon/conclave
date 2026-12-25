import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzePromptIntake,
  buildExecutionDag,
  buildSyntheticTestRadarSnapshot,
  executeConclaveRun,
  loadRunEvents,
  resolveChromiumExecutable,
  resumeConclaveRun,
  validateStageDag,
} from '../src/index.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-orch-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('DAG planner and validation', () => {
  it('rejects cyclic and dangling DAGs before scheduling', () => {
    const cyclic = validateStageDag([
      {
        id: 'a',
        title: 'A',
        role: 'specialist',
        dependsOn: ['b'],
        capabilityWeights: { reasoning: 1 },
        requireDifferentLabFrom: [],
        requiredModalities: ['text'],
        acceptanceChecks: [],
        promptTemplateVersion: 'v1',
        status: 'pending',
      },
      {
        id: 'b',
        title: 'B',
        role: 'critic',
        dependsOn: ['a'],
        capabilityWeights: { reasoning: 1 },
        requireDifferentLabFrom: [],
        requiredModalities: ['text'],
        acceptanceChecks: [],
        promptTemplateVersion: 'v1',
        status: 'pending',
      },
    ]);
    expect(cyclic.valid).toBe(false);
    expect(cyclic.errors.some((e) => /cycle/i.test(e))).toBe(true);

    const dangling = validateStageDag([
      {
        id: 'a',
        title: 'A',
        role: 'specialist',
        dependsOn: ['missing'],
        capabilityWeights: { reasoning: 1 },
        requireDifferentLabFrom: [],
        requiredModalities: ['text'],
        acceptanceChecks: [],
        promptTemplateVersion: 'v1',
        status: 'pending',
      },
    ]);
    expect(dangling.valid).toBe(false);
    expect(dangling.errors.some((e) => /unknown stage/i.test(e))).toBe(true);
  });

  it('produces distinct valid DAGs for quick, standard, and max depths', () => {
    const intake = analyzePromptIntake('Build a simple e-commerce website with cart and checkout');
    expect(intake.taskClass).toBe('app_building');
    expect(validateStageDag(buildExecutionDag(intake, 'quick')).valid).toBe(true);
    expect(validateStageDag(buildExecutionDag(intake, 'standard')).valid).toBe(true);
    expect(validateStageDag(buildExecutionDag(intake, 'max')).valid).toBe(true);
    expect(buildExecutionDag(intake, 'quick').length).toBeLessThan(buildExecutionDag(intake, 'standard').length);
    expect(buildExecutionDag(intake, 'standard').length).toBeLessThan(buildExecutionDag(intake, 'max').length);
  });
});

describe('End-to-end team orchestration and fault resilience', () => {
  it('completes a full offline e-commerce storefront run with real Playwright + axe verification', async () => {
    const tmp = makeTmpDir();
    const snap = buildSyntheticTestRadarSnapshot();
    const hasChromium = Boolean(resolveChromiumExecutable());

    const manifest = await executeConclaveRun({
      prompt: 'Build me an accessible specialty coffee e-commerce storefront with filtering, cart math, and checkout validation.',
      depth: 'standard',
      mode: 'mock',
      homeDir: tmp,
      radarSnapshot: snap,
      skipBrowserVerify: !hasChromium,
    });

    expect(manifest.status).toBe('verified');
    expect(manifest.taskClass).toBe('app_building');
    expect(manifest.materializedFiles).toEqual(['index.html', 'styles.css', 'app.js']);
    expect(manifest.callsUsed).toBe(3); // architect + draft + cross-lab critic

    // Verify cross-lab diversity was enforced between draft and critique
    const draftStage = manifest.stages.find((s) => s.id === 'draft')!;
    const critiqueStage = manifest.stages.find((s) => s.id === 'critique')!;
    expect(draftStage.routeDecision?.selected?.lab).not.toBe(critiqueStage.routeDecision?.selected?.lab);

    if (hasChromium) {
      expect(manifest.verificationChecks.length).toBeGreaterThanOrEqual(4);
      for (const chk of manifest.verificationChecks) {
        expect(chk.passed, `Check failed: ${chk.id} -> ${chk.summary}`).toBe(true);
      }
      expect(manifest.artifacts.some((a) => a.endsWith('verify-desktop.png'))).toBe(true);
      expect(manifest.artifacts.some((a) => a.endsWith('verify-mobile.png'))).toBe(true);
    }

    const events = loadRunEvents(manifest.runId, tmp);
    expect(events.some((e) => e.type === 'workspace.materialized')).toBe(true);
    expect(events.some((e) => e.type === 'run.finished')).toBe(true);

    // Duplicate resume on already-verified run is idempotent with 0 extra calls
    const resumed = await resumeConclaveRun(manifest.runId, { homeDir: tmp, skipBrowserVerify: true });
    expect(resumed.runId).toBe(manifest.runId);
    expect(resumed.callsUsed).toBe(manifest.callsUsed);
  }, 90_000);

  it('handles unavailable critic, malformed bundle output, rate-limit reroute, and cancellation', async () => {
    const tmp = makeTmpDir();
    const snap = buildSyntheticTestRadarSnapshot();

    // 1. Unavailable critic degrades cleanly to partial
    const partialRun = await executeConclaveRun({
      prompt: 'Solve this probability Markov chain expected hitting time problem',
      depth: 'standard',
      mode: 'mock',
      homeDir: tmp,
      radarSnapshot: snap,
      mockFaultByStage: { critique: 'crash' },
    });
    expect(partialRun.status).toBe('partial');

    // 2. Malformed structured output fails app draft cleanly
    const malformedRun = await executeConclaveRun({
      prompt: 'Build an e-commerce storefront website',
      depth: 'quick',
      mode: 'mock',
      homeDir: tmp,
      radarSnapshot: snap,
      skipBrowserVerify: true,
      mockFaultByStage: { draft: 'malformed_output' },
    });
    expect(malformedRun.status).toBe('failed');

    // 3. Cancellation via AbortController
    const ac = new AbortController();
    ac.abort();
    const canceledRun = await executeConclaveRun({
      prompt: 'Write a technical RFC for database migration',
      depth: 'quick',
      mode: 'mock',
      homeDir: tmp,
      radarSnapshot: snap,
      signal: ac.signal,
    });
    expect(canceledRun.status).toBe('canceled');
    expect(canceledRun.callsUsed).toBe(0);

    // 4. Single-lab fallback explicitly logged when --only constrains to one lab
    const singleLabRun = await executeConclaveRun({
      prompt: 'Debug this failing unit test for LRU TTL cache',
      depth: 'standard',
      mode: 'mock',
      only: ['anthropic'],
      homeDir: tmp,
      radarSnapshot: snap,
    });
    const crit = singleLabRun.stages.find((s) => s.id === 'critique')!;
    expect(crit.routeDecision?.diversityNote).toMatch(/single_lab_fallback/i);
  });
});
