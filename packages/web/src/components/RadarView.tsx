import { Fragment, useEffect, useMemo, useState } from 'react';
import { api, labClass, type RadarHistoryResponse, type RadarSnapshot } from '../api.js';

interface RadarViewProps {
  snapshot: RadarSnapshot | null;
  onRefreshed: (snapshot: RadarSnapshot) => void;
  offlineOnly: boolean;
}

const CAPABILITY_LABELS: Record<string, string> = {
  agentic_coding: 'Agentic Coding',
  algorithmic_coding: 'Algorithmic Coding',
  frontend_webdev: 'Frontend & WebDev',
  math: 'Quantitative Math',
  reasoning: 'Deep Reasoning',
  research: 'Research & Synthesis',
  writing: 'Technical Writing',
  science: 'Scientific QA',
  factuality: 'Factuality',
  instruction_following: 'Instruction Following',
  tool_use: 'Tool Use',
  long_context: 'Long Context',
  vision_spatial: 'Vision & Spatial',
  cad_3d: '3D / CAD',
  latency: 'Latency',
  reliability: 'Reliability',
};

export function RadarView({ snapshot, onRefreshed, offlineOnly }: RadarViewProps) {
  const [selectedCap, setSelectedCap] = useState<string>('agentic_coding');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [showUnresolved, setShowUnresolved] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [history, setHistory] = useState<RadarHistoryResponse | null>(null);

  useEffect(() => {
    void api.radarHistory().then(setHistory).catch(() => undefined);
  }, [snapshot?.snapshotId]);

  const capabilitiesWithCounts = useMemo(() => {
    if (!snapshot) return [];
    return Object.entries(snapshot.capabilityLeaders)
      .map(([cap, leaders]) => ({ cap, count: leaders.length }))
      .sort((a, b) => b.count - a.count);
  }, [snapshot]);

  useEffect(() => {
    if (snapshot && (snapshot.capabilityLeaders[selectedCap]?.length ?? 0) === 0 && capabilitiesWithCounts[0]) {
      setSelectedCap(capabilitiesWithCounts[0].cap);
    }
  }, [snapshot, selectedCap, capabilitiesWithCounts]);

  async function handleRefresh() {
    setRefreshing(true);
    setWarnings([]);
    try {
      const rep = await api.refreshRadar();
      onRefreshed(rep.snapshot);
      setWarnings(rep.warnings);
    } catch (err) {
      setWarnings([err instanceof Error ? err.message : String(err)]);
    } finally {
      setRefreshing(false);
    }
  }

  if (!snapshot) {
    return <div className="empty-state">Loading benchmark radar snapshot...</div>;
  }

  const leaders = snapshot.capabilityLeaders[selectedCap] ?? [];
  const profileByKey = new Map(snapshot.models.map((m) => [m.key, m]));
  const okSources = snapshot.sources.filter((s) => s.status === 'ok' || s.status === 'not_modified').length;

  return (
    <>
      <section className="metrics-strip" aria-label="Radar summary metrics">
        <div className="metric-card">
          <div className="metric-label">Snapshot Provenance</div>
          <div className="metric-value" style={{ fontSize: 14 }}>
            <span className={snapshot.synthetic ? 'pill warn' : 'pill ok'}>
              {snapshot.synthetic ? 'SYNTHETIC FALLBACK' : 'LIVE PUBLIC EVIDENCE'}
            </span>
          </div>
          <div className="metric-sub mono">{snapshot.createdAt.slice(0, 19).replace('T', ' ')}Z</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Canonical Observations</div>
          <div className="metric-value">{snapshot.totalObservations.toLocaleString()}</div>
          <div className="metric-sub">{snapshot.deduplicatedCount} cross-site mirrors merged</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Canonical Profiles</div>
          <div className="metric-value">{snapshot.models.length}</div>
          <div className="metric-sub">(model, effort) tuples</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Discovery Catalog</div>
          <div className="metric-value">{snapshot.catalog.length}</div>
          <div className="metric-sub">OpenRouter (separate from scores)</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Sources Active</div>
          <div className="metric-value">
            {okSources}/{snapshot.sources.length}
          </div>
          <div className="metric-sub">{snapshot.unresolvedAliases.length} unresolved aliases</div>
        </div>
      </section>

      {warnings.length > 0 && (
        <div className="error-banner">{warnings.join(' · ')}</div>
      )}

      <div className="radar-grid">
        {/* Capability Rail */}
        <aside className="panel" aria-label="Capabilities">
          <div className="panel-header">
            <h2 className="panel-title">Capabilities</h2>
          </div>
          <div className="cap-list">
            {capabilitiesWithCounts.map(({ cap, count }) => (
              <button
                key={cap}
                type="button"
                className={`cap-btn ${selectedCap === cap ? 'active' : ''}`}
                onClick={() => {
                  setSelectedCap(cap);
                  setExpandedKey(null);
                }}
              >
                <span>{CAPABILITY_LABELS[cap] ?? cap}</span>
                <span className="mono" style={{ fontSize: 11, opacity: 0.8 }}>{count}</span>
              </button>
            ))}
          </div>
        </aside>

        {/* Ranked Capability Leaderboard */}
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">
                {CAPABILITY_LABELS[selectedCap] ?? selectedCap} — Empirical-Bayes Shrinkage Ranking
              </h2>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn"
                onClick={() => setShowUnresolved((v) => !v)}
              >
                {showUnresolved ? 'Hide' : 'Show'} Unresolved ({snapshot.unresolvedAliases.length})
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={refreshing || offlineOnly}
                onClick={() => void handleRefresh()}
              >
                {refreshing ? 'Refreshing...' : 'Refresh Live Radar'}
              </button>
            </div>
          </div>

          <div className="table-wrap">
            {leaders.length === 0 ? (
              <div className="empty-state">No observations recorded for this capability in the current snapshot.</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Model</th>
                    <th>Lab</th>
                    <th>Effort</th>
                    <th>Composite Score</th>
                    <th>Uncertainty</th>
                    <th>Coverage</th>
                    <th>Obs (n)</th>
                    <th>Latest Data</th>
                  </tr>
                </thead>
                <tbody>
                  {leaders.slice(0, 25).map((entry, idx) => {
                    const expanded = expandedKey === entry.key;
                    const profile = profileByKey.get(entry.key);
                    const capDetail = profile?.capabilities[selectedCap];
                    return (
                      <Fragment key={entry.key}>
                        <tr
                          className={expanded ? 'selected-row' : undefined}
                          style={{ cursor: 'pointer' }}
                          onClick={() => setExpandedKey(expanded ? null : entry.key)}
                        >
                          <td className="mono" style={{ color: 'var(--muted)' }}>{idx + 1}</td>
                          <td>
                            <div style={{ fontWeight: 500 }}>{entry.displayName}</div>
                            <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{entry.canonicalModelId}</div>
                          </td>
                          <td><span className={labClass(entry.lab)}>{entry.lab}</span></td>
                          <td className="mono" style={{ fontSize: 11.5 }}>{entry.effort}</td>
                          <td>
                            <div className="score-bar-wrap">
                              <span className="mono" style={{ fontWeight: 600, minWidth: 38 }}>{entry.score.toFixed(1)}</span>
                              <div className="score-bar-track">
                                <div className="score-bar-fill" style={{ width: `${Math.min(100, Math.max(0, entry.score))}%` }} />
                              </div>
                            </div>
                          </td>
                          <td className="mono" style={{ color: 'var(--text-secondary)' }}>±{entry.uncertainty.toFixed(1)}</td>
                          <td className="mono">{Math.round(entry.observedCoverage * 100)}%</td>
                          <td className="mono">{entry.observationCount}</td>
                          <td className="mono" style={{ color: 'var(--muted)', fontSize: 11.5 }}>{entry.latestObservedDate ?? '—'}</td>
                        </tr>
                        {expanded && capDetail && (
                          <tr>
                            <td colSpan={9} style={{ background: 'var(--bg)', padding: '10px 14px' }}>
                              <div className="metric-label" style={{ marginBottom: 6 }}>
                                Underlying Benchmark Evidence ({capDetail.contributions.length} observations · imputed prior weight {Math.round(capDetail.imputedContribution * 100)}%)
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                {capDetail.contributions.slice(0, 10).map((c) => (
                                  <div
                                    key={c.observationId}
                                    className="mono"
                                    style={{
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      gap: 12,
                                      fontSize: 11.5,
                                      padding: '4px 8px',
                                      borderRadius: 4,
                                      background: 'var(--surface)',
                                      border: '1px solid var(--border)',
                                    }}
                                  >
                                    <span>
                                      [{c.sourceId}] <strong>{c.benchmarkName}</strong> ({c.harness})
                                    </span>
                                    <span>
                                      raw={c.rawScore.toFixed(2)} → norm=<strong>{c.normalizedScore.toFixed(1)}</strong> · wt={c.effectiveWeight.toFixed(2)} · {c.observedDate ?? 'n/a'}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>

      {/* Source Health & Attribution Table */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Public Source Health, Freshness & Licensing</h2>
          <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
            History points: {history?.points.length ?? 0} · Gaps (&gt;36h): {history?.gaps.length ?? 0}
          </span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Source</th>
                <th>Kind</th>
                <th>Status</th>
                <th>Last Valid Data</th>
                <th>Count</th>
                <th>License</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.sources.map((s) => (
                <tr key={s.sourceId}>
                  <td>
                    <div style={{ fontWeight: 500 }}>{s.name}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{s.sourceId}</div>
                  </td>
                  <td><span className="pill">{s.kind}</span></td>
                  <td>
                    <span
                      className={
                        s.status === 'ok' || s.status === 'not_modified'
                          ? 'pill ok'
                          : s.status === 'disabled' || s.status === 'withheld'
                            ? 'pill'
                            : 'pill warn'
                      }
                    >
                      {s.status}
                    </span>
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>{s.lastValidDataDate ?? '—'}</td>
                  <td className="mono">{s.kind === 'discovery' ? `${s.catalogCount} catalog` : `${s.observationCount} obs`}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{s.license}</td>
                  <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{s.degradedReason ?? s.attribution}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {showUnresolved && (
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Unresolved Model Aliases (Excluded from Composite Rankings)</h2>
          </div>
          <div className="table-wrap">
            {snapshot.unresolvedAliases.length === 0 ? (
              <div className="empty-state">All upstream labels resolved cleanly to canonical model IDs.</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Raw Upstream Label</th>
                    <th>Obs</th>
                    <th>Suggested Canonical ID</th>
                    <th>Similarity</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.unresolvedAliases.slice(0, 40).map((a) => (
                    <tr key={`${a.sourceId}:${a.rawLabel}`}>
                      <td className="mono">{a.sourceId}</td>
                      <td className="mono">{a.rawLabel}</td>
                      <td className="mono">{a.observationCount}</td>
                      <td className="mono" style={{ color: 'var(--text-secondary)' }}>{a.suggestedCanonicalId ?? '—'}</td>
                      <td className="mono">{Math.round(a.similarity * 100)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}
    </>
  );
}
