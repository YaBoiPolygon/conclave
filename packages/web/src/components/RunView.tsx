import { useEffect, useRef, useState } from 'react';
import { api, labClass, type RunEvent, type RunManifest, type StageNode } from '../api.js';
import { DagCanvas } from './DagCanvas.js';

interface RunViewProps {
  activeRun: RunManifest | null;
  onRunUpdated: (manifest: RunManifest) => void;
  allowLiveRuns: boolean;
  offlineOnly: boolean;
}

const DEFAULT_PROMPT =
  'Build an accessible specialty coffee e-commerce storefront with category filtering, search, cart quantity/tax math, and checkout validation.';

export function RunView({ activeRun, onRunUpdated, allowLiveRuns, offlineOnly }: RunViewProps) {
  const [prompt, setPrompt] = useState(activeRun?.prompt ?? DEFAULT_PROMPT);
  const [depth, setDepth] = useState<'quick' | 'standard' | 'max'>(activeRun?.depth ?? 'standard');
  const [mode, setMode] = useState<'dry-run' | 'mock' | 'replay' | 'live'>('mock');
  const [confirmLive, setConfirmLive] = useState(false);

  const [stages, setStages] = useState<StageNode[]>(activeRun?.stages ?? []);
  const [manifest, setManifest] = useState<RunManifest | null>(activeRun);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [selectedStageId, setSelectedStageId] = useState<string | null>(activeRun?.stages[0]?.id ?? null);
  const [deckTab, setDeckTab] = useState<'verify' | 'files' | 'output' | 'events'>('verify');
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [routeMeta, setRouteMeta] = useState<{ taskClass: string; radarSnapshotId: string; synthetic: boolean } | null>(
    activeRun
      ? { taskClass: activeRun.taskClass, radarSnapshotId: activeRun.radarSnapshotId, synthetic: activeRun.radarSynthetic }
      : null,
  );
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    if (activeRun && activeRun.runId !== manifest?.runId) {
      setManifest(activeRun);
      setPrompt(activeRun.prompt);
      setDepth(activeRun.depth);
      setStages(activeRun.stages);
      setSelectedStageId(activeRun.stages[0]?.id ?? null);
      setRouteMeta({
        taskClass: activeRun.taskClass,
        radarSnapshotId: activeRun.radarSnapshotId,
        synthetic: activeRun.radarSynthetic,
      });
      void api.runEvents(activeRun.runId).then((r) => setEvents(r.events)).catch(() => undefined);
      if (activeRun.materializedFiles.length > 0) {
        const first = activeRun.materializedFiles[0]!;
        setSelectedFile(first);
        void api.runFile(activeRun.runId, first).then((f) => setFileContent(f.content)).catch(() => setFileContent(''));
      } else {
        setSelectedFile(null);
        setFileContent('');
      }
    }
  }, [activeRun, manifest?.runId]);

  useEffect(() => {
    return () => {
      esRef.current?.close();
    };
  }, []);

  // Auto-plan on initial load if no run is active
  useEffect(() => {
    if (!activeRun && stages.length === 0) {
      void handleDryRun();
    }
  }, []);

  async function handleDryRun() {
    setError(null);
    setBusy(true);
    try {
      const res = await api.routeDryRun({ prompt, depth, mode: mode === 'live' ? 'dry-run' : mode });
      setStages(res.stages);
      setSelectedStageId(res.stages[0]?.id ?? null);
      setRouteMeta({
        taskClass: res.intake.taskClass,
        radarSnapshotId: res.radarSnapshotId,
        synthetic: res.radarSynthetic,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleStartRun() {
    setError(null);
    if (mode === 'dry-run') {
      await handleDryRun();
      return;
    }
    if (mode === 'live' && !confirmLive && !allowLiveRuns) {
      setError('Check "Confirm Live Calls" to authorize live model execution.');
      return;
    }
    setBusy(true);
    setEvents([]);
    try {
      const started = await api.startRun({
        prompt,
        depth,
        mode,
        maxCalls: depth === 'max' ? 8 : 6,
        confirmLive,
      });
      setRunningId(started.runId);
      setDeckTab('events');

      esRef.current?.close();
      const es = new EventSource(started.streamUrl);
      esRef.current = es;

      const onEvent = (e: MessageEvent) => {
        try {
          const ev = JSON.parse(e.data) as RunEvent;
          setEvents((prev) => [...prev, ev]);
          if (ev.stageId && (ev.type === 'stage.started' || ev.type === 'stage.completed' || ev.type === 'stage.failed')) {
            setStages((prev) =>
              prev.map((s) =>
                s.id === ev.stageId
                  ? {
                      ...s,
                      status:
                        ev.type === 'stage.started'
                          ? 'running'
                          : ev.type === 'stage.completed'
                            ? 'completed'
                            : 'failed',
                    }
                  : s,
              ),
            );
          }
          // Refresh full manifest snapshot on major milestones
          if (ev.type === 'plan.validated' || ev.type === 'stage.completed' || ev.type === 'run.finished') {
            void api.run(started.runId).then((m) => {
              setManifest(m);
              setStages(m.stages);
              setRouteMeta({ taskClass: m.taskClass, radarSnapshotId: m.radarSnapshotId, synthetic: m.radarSynthetic });
              if (!selectedStageId && m.stages[0]) setSelectedStageId(m.stages[0].id);
              onRunUpdated(m);
            }).catch(() => undefined);
          }
        } catch {
          // ignore malformed frame
        }
      };

      const eventTypes = [
        'run.started',
        'intake.completed',
        'plan.validated',
        'stage.routed',
        'stage.started',
        'stage.completed',
        'stage.failed',
        'stage.rerouted',
        'critique.recorded',
        'workspace.materialized',
        'verify.check',
        'repair.started',
        'run.finished',
        'run.canceled',
      ];
      for (const t of eventTypes) es.addEventListener(t, onEvent);

      es.addEventListener('done', () => {
        es.close();
        setRunningId(null);
        setBusy(false);
        void api.run(started.runId).then((m) => {
          setManifest(m);
          setStages(m.stages);
          onRunUpdated(m);
          if (m.verificationChecks.length > 0) setDeckTab('verify');
          else if (m.materializedFiles.length > 0) setDeckTab('files');
          else setDeckTab('output');
          if (m.materializedFiles.length > 0) {
            const first = m.materializedFiles[0]!;
            setSelectedFile(first);
            void api.runFile(m.runId, first).then((f) => setFileContent(f.content)).catch(() => undefined);
          }
        });
      });

      es.onerror = () => {
        es.close();
        setRunningId(null);
        setBusy(false);
      };
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      setRunningId(null);
    }
  }

  async function handleCancel() {
    if (!runningId) return;
    try {
      await api.cancelRun(runningId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSelectFile(relPath: string) {
    setSelectedFile(relPath);
    if (!manifest) return;
    try {
      const f = await api.runFile(manifest.runId, relPath);
      setFileContent(f.content);
    } catch (err) {
      setFileContent(`Error loading file: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const selectedStage = stages.find((s) => s.id === selectedStageId) ?? stages[0] ?? null;

  return (
    <>
      <section className="panel" aria-label="Prompt composer">
        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="composer-row">
            <input
              aria-label="Task prompt"
              className="input prompt-input"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe the engineering, math, writing, or web app task..."
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  void handleDryRun();
                }
              }}
            />
            <select
              aria-label="Execution depth"
              className="select mono"
              value={depth}
              onChange={(e) => setDepth(e.target.value as 'quick' | 'standard' | 'max')}
            >
              <option value="quick">depth: quick</option>
              <option value="standard">depth: standard</option>
              <option value="max">depth: max</option>
            </select>
            <select
              aria-label="Execution mode"
              className="select mono"
              value={mode}
              onChange={(e) => setMode(e.target.value as 'dry-run' | 'mock' | 'replay' | 'live')}
            >
              <option value="mock">mode: mock (0 live calls)</option>
              <option value="dry-run">mode: dry-run (0 calls)</option>
              <option value="replay">mode: replay (0 live calls)</option>
              <option value="live" disabled={offlineOnly}>
                mode: live {offlineOnly ? '(offline)' : '(opt-in)'}
              </option>
            </select>
            <button type="button" className="btn" disabled={busy || !prompt.trim()} onClick={() => void handleDryRun()}>
              Plan Route (0 calls)
            </button>
            {runningId ? (
              <button type="button" className="btn btn-danger" onClick={() => void handleCancel()}>
                Cancel Run
              </button>
            ) : (
              <button type="button" className="btn btn-primary" disabled={busy || !prompt.trim()} onClick={() => void handleStartRun()}>
                Run Team
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {routeMeta && (
                <>
                  <span className="pill accent">task: {routeMeta.taskClass}</span>
                  <span className={routeMeta.synthetic ? 'pill warn' : 'pill ok'}>
                    radar: {routeMeta.radarSnapshotId} {routeMeta.synthetic ? '(synthetic)' : '(live)'}
                  </span>
                </>
              )}
              {manifest && (
                <>
                  <span
                    className={
                      manifest.status === 'verified'
                        ? 'pill ok'
                        : manifest.status === 'running'
                          ? 'pill accent'
                          : manifest.status === 'failed' || manifest.status === 'blocked'
                            ? 'pill fail'
                            : 'pill warn'
                    }
                  >
                    status: {manifest.status}
                  </span>
                  <span className="pill">
                    mode: {manifest.mode} · calls: {manifest.callsUsed}/{manifest.maxCalls}
                  </span>
                </>
              )}
            </div>
            {mode === 'live' && !offlineOnly && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#fde047' }}>
                <input type="checkbox" checked={confirmLive} onChange={(e) => setConfirmLive(e.target.checked)} />
                Confirm live CLI model calls against nightly quota
              </label>
            )}
          </div>

          {error && <div className="error-banner">{error}</div>}
        </div>
      </section>

      <div className="run-grid">
        {/* Left: Interactive DAG */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Execution DAG & Dynamic Routing</h2>
            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
              Click any node to inspect benchmark evidence · dashed edge = cross-lab enforcement
            </span>
          </div>
          <DagCanvas stages={stages} selectedStageId={selectedStage?.id ?? null} onSelectStage={setSelectedStageId} />
        </section>

        {/* Right: Stage Evidence Inspector */}
        <section className="panel" aria-label="Stage evidence inspector">
          <div className="panel-header">
            <h2 className="panel-title">Stage Evidence Inspector</h2>
            {selectedStage && <span className="mono" style={{ fontSize: 11, color: 'var(--accent)' }}>{selectedStage.id}</span>}
          </div>
          <div className="panel-body">
            {!selectedStage ? (
              <div className="empty-state">Select a stage node to inspect routing evidence.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: 15 }}>{selectedStage.title}</strong>
                    <span className="pill">{selectedStage.role}</span>
                  </div>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 4 }}>
                    weights:{' '}
                    {Object.entries(selectedStage.capabilityWeights)
                      .map(([k, v]) => `${k}=${Math.round(v * 100)}%`)
                      .join(', ')}
                  </div>
                </div>

                {selectedStage.routeDecision?.selected ? (
                  <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 5, padding: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div>
                        <div style={{ fontWeight: 600 }}>{selectedStage.routeDecision.selected.displayName}</div>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {selectedStage.routeDecision.selected.route} · {selectedStage.routeDecision.selected.routeModelId}
                        </div>
                      </div>
                      <span className={labClass(selectedStage.routeDecision.selected.lab)}>
                        {selectedStage.routeDecision.selected.lab}
                      </span>
                    </div>
                    <div
                      className="mono"
                      style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginTop: 10, fontSize: 12 }}
                    >
                      <div>
                        <div style={{ color: 'var(--muted)', fontSize: 10 }}>SCORE</div>
                        <div>
                          {selectedStage.routeDecision.selected.weightedScore.toFixed(1)} ±
                          {selectedStage.routeDecision.selected.uncertainty.toFixed(1)}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--muted)', fontSize: 10 }}>UTILITY</div>
                        <div>{selectedStage.routeDecision.selected.riskAdjustedUtility.toFixed(1)}</div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--muted)', fontSize: 10 }}>COVERAGE</div>
                        <div>{Math.round(selectedStage.routeDecision.selected.observedCoverage * 100)}%</div>
                      </div>
                    </div>
                  </div>
                ) : selectedStage.role === 'verifier' ? (
                  <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 5, padding: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div>
                        <div style={{ fontWeight: 600 }}>Deterministic Local Verifier</div>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                          bwrap sandbox · Playwright Chromium · axe-core WCAG · 0 model calls
                        </div>
                      </div>
                      <span className="pill accent">local</span>
                    </div>
                  </div>
                ) : (
                  <div className="error-banner">No eligible model found for this stage under current constraints.</div>
                )}

                {selectedStage.routeDecision?.diversityNote && (
                  <div className="pill accent" style={{ whiteSpace: 'normal', lineHeight: 1.4 }}>
                    {selectedStage.routeDecision.diversityNote}
                  </div>
                )}
                {selectedStage.routeDecision?.substitutionNote && (
                  <div className="pill warn" style={{ whiteSpace: 'normal', lineHeight: 1.4 }}>
                    {selectedStage.routeDecision.substitutionNote}
                  </div>
                )}

                {selectedStage.routeDecision && selectedStage.routeDecision.runnersUp.length > 0 && (
                  <div>
                    <div className="metric-label">Runners-Up (Why #1 Won)</div>
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Model</th>
                            <th>Lab</th>
                            <th>Score</th>
                            <th>Utility</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedStage.routeDecision.runnersUp.slice(0, 4).map((r) => (
                            <tr key={`${r.route}:${r.routeModelId}`}>
                              <td className="mono" style={{ fontSize: 11.5 }}>{r.displayName}</td>
                              <td><span className={labClass(r.lab)}>{r.lab}</span></td>
                              <td className="mono" style={{ fontSize: 11.5 }}>
                                {r.weightedScore.toFixed(1)} ±{r.uncertainty.toFixed(1)}
                              </td>
                              <td className="mono" style={{ fontSize: 11.5 }}>{r.riskAdjustedUtility.toFixed(1)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {selectedStage.routeDecision && selectedStage.routeDecision.rejected.length > 0 && (
                  <div>
                    <div className="metric-label">Rejected Candidates ({selectedStage.routeDecision.rejected.length})</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {selectedStage.routeDecision.rejected.slice(0, 4).map((rej) => (
                        <div
                          key={`${rej.route}:${rej.routeModelId}`}
                          className="mono"
                          style={{
                            fontSize: 11,
                            color: 'var(--text-secondary)',
                            background: 'var(--bg)',
                            border: '1px solid var(--border)',
                            borderRadius: 4,
                            padding: '5px 8px',
                          }}
                        >
                          <strong>{rej.displayName}</strong> ({rej.lab}): {rej.rejectionReason ?? 'ineligible'}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selectedStage.critiqueFindings && selectedStage.critiqueFindings.length > 0 && (
                  <div>
                    <div className="metric-label">Cross-Lab Critique Findings ({selectedStage.critiqueFindings.length})</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {selectedStage.critiqueFindings.map((f) => (
                        <div
                          key={f.id}
                          style={{
                            background: 'var(--bg)',
                            border: '1px solid var(--border)',
                            borderRadius: 4,
                            padding: 8,
                            fontSize: 12,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                            <span className={f.severity === 'high' ? 'pill fail' : f.severity === 'medium' ? 'pill warn' : 'pill'}>
                              {f.severity} · {f.category}
                            </span>
                            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{f.disposition}</span>
                          </div>
                          <div>{f.evidence}</div>
                          <div style={{ color: 'var(--text-secondary)', marginTop: 4 }}>Fix: {f.checkableCorrection}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Bottom Deliverable & Verification Deck */}
      <section className="panel">
        <div className="panel-header">
          <div className="sub-tabs" role="tablist" aria-label="Run deliverable tabs">
            <button
              type="button"
              role="tab"
              aria-selected={deckTab === 'verify'}
              className={`sub-tab ${deckTab === 'verify' ? 'active' : ''}`}
              onClick={() => setDeckTab('verify')}
            >
              Verification ({manifest?.verificationChecks.length ?? 0})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={deckTab === 'files'}
              className={`sub-tab ${deckTab === 'files' ? 'active' : ''}`}
              onClick={() => setDeckTab('files')}
            >
              Materialized Files ({manifest?.materializedFiles.length ?? 0})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={deckTab === 'output'}
              className={`sub-tab ${deckTab === 'output' ? 'active' : ''}`}
              onClick={() => setDeckTab('output')}
            >
              Final Output
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={deckTab === 'events'}
              className={`sub-tab ${deckTab === 'events' ? 'active' : ''}`}
              onClick={() => setDeckTab('events')}
            >
              Event Trace ({events.length})
            </button>
          </div>
          {manifest && (
            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
              {manifest.runId}
            </span>
          )}
        </div>

        <div className="panel-body">
          {deckTab === 'verify' && (
            <>
              {!manifest || manifest.verificationChecks.length === 0 ? (
                <div className="empty-state">
                  No verification checks recorded for this view yet. Execute a run to see Playwright, axe-core, and sandbox verification evidence.
                </div>
              ) : (
                <div className="verify-grid">
                  {manifest.verificationChecks.map((chk) => (
                    <div key={chk.id} className="verify-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: 13 }}>{chk.name}</strong>
                        <span className={chk.passed ? 'pill ok' : chk.blocked ? 'pill warn' : 'pill fail'}>
                          {chk.passed ? 'PASS' : chk.blocked ? 'BLOCKED' : 'FAIL'}
                        </span>
                      </div>
                      <div style={{ color: 'var(--text-secondary)', fontSize: 12.5, marginTop: 6 }}>{chk.summary}</div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 6 }}>
                        kind={chk.kind} · {chk.durationMs}ms
                      </div>
                      {chk.artifacts
                        .filter((a) => a.endsWith('.png'))
                        .map((a) => {
                          const base = a.split('/').pop() ?? a;
                          return (
                            <img
                              key={a}
                              className="verify-shot"
                              src={api.artifactUrl(manifest.runId, base)}
                              alt={`${chk.name} screenshot (${base})`}
                              loading="lazy"
                            />
                          );
                        })}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {deckTab === 'files' && (
            <>
              {!manifest || manifest.materializedFiles.length === 0 ? (
                <div className="empty-state">No materialized workspace files for this run.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div className="sub-tabs">
                    {manifest.materializedFiles.map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={`sub-tab mono ${selectedFile === f ? 'active' : ''}`}
                        onClick={() => void handleSelectFile(f)}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                  <pre className="code-block">{fileContent || '(select a file above)'}</pre>
                </div>
              )}
            </>
          )}

          {deckTab === 'output' && (
            <pre className="code-block">{manifest?.finalOutput ?? 'No text deliverable produced yet.'}</pre>
          )}

          {deckTab === 'events' && (
            <>
              {events.length === 0 ? (
                <div className="empty-state">No run events recorded yet.</div>
              ) : (
                <div className="event-list">
                  {events.map((ev) => (
                    <div key={`${ev.seq}-${ev.type}`} className="event-row">
                      <span style={{ color: 'var(--muted)' }}>#{ev.seq}</span>
                      <span style={{ color: 'var(--muted)' }}>{ev.timestamp.slice(11, 19)}</span>
                      <span style={{ color: 'var(--accent)' }}>{ev.type}</span>
                      <span style={{ color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {ev.stageId ? `[${ev.stageId}] ` : ''}
                        {JSON.stringify(ev.payload)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </>
  );
}
