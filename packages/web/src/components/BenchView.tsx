import { useEffect, useState } from 'react';
import { api, type BenchSuiteManifest } from '../api.js';

export function BenchView() {
  const [suites, setSuites] = useState<BenchSuiteManifest[]>([]);
  const [selectedSuiteId, setSelectedSuiteId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api
      .bench()
      .then((res) => {
        setSuites(res.suites);
        if (res.suites[0]) setSelectedSuiteId(res.suites[0].suiteId);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="empty-state">Loading benchmark evaluation manifests...</div>;
  }

  if (error) {
    return <div className="error-banner">{error}</div>;
  }

  if (suites.length === 0) {
    return (
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Pre-Registered Side-by-Side Benchmark Suite</h2>
        </div>
        <div className="empty-state">
          <p style={{ margin: '0 0 8px' }}>No recorded benchmark result manifests found in <code>bench/results/</code> yet.</p>
          <p className="mono" style={{ fontSize: 12, color: 'var(--muted)', margin: 0 }}>
            Run the pre-registered benchmark harness to populate verified paired comparisons (B1 / B2 / B3 / Team).
          </p>
        </div>
      </section>
    );
  }

  const suite = suites.find((s) => s.suiteId === selectedSuiteId) ?? suites[0]!;
  const taskIds = Array.from(new Set(suite.results.map((r) => r.taskId)));

  return (
    <>
      <section className="panel">
        <div className="panel-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 className="panel-title">Side-by-Side Evaluation Suite</h2>
            <span className={suite.provenance === 'live' ? 'pill ok' : 'pill warn'}>
              PROVENANCE: {suite.provenance.toUpperCase()}
            </span>
            <span className="pill">radar: {suite.radarSnapshotId}</span>
            <span className="pill">tasks: n={taskIds.length}</span>
          </div>
          {suites.length > 1 && (
            <select
              aria-label="Select benchmark suite"
              className="select mono"
              value={suite.suiteId}
              onChange={(e) => setSelectedSuiteId(e.target.value)}
            >
              {suites.map((s) => (
                <option key={s.suiteId} value={s.suiteId}>
                  {s.suiteId} ({s.provenance})
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>System</th>
                <th>Passed / n</th>
                <th>Pass Rate (Wilson 95% CI)</th>
                <th>Mean Score</th>
                <th>Mean Calls</th>
                <th>Mean Tokens</th>
                <th>Mean Wall Time</th>
              </tr>
            </thead>
            <tbody>
              {suite.systems.map((sys) => (
                <tr key={sys.systemId}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{sys.label}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{sys.systemId}</div>
                  </td>
                  <td className="mono">
                    {sys.tasksPassed} / {sys.tasksRun}
                  </td>
                  <td>
                    <div className="score-bar-wrap">
                      <span className="mono" style={{ fontWeight: 600, minWidth: 44 }}>
                        {Math.round(sys.passRate * 100)}%
                      </span>
                      <div className="score-bar-track">
                        <div className="score-bar-fill" style={{ width: `${Math.round(sys.passRate * 100)}%` }} />
                      </div>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                        [{Math.round(sys.wilsonLow * 100)}–{Math.round(sys.wilsonHigh * 100)}%]
                      </span>
                    </div>
                  </td>
                  <td className="mono">{(sys.meanScore * 100).toFixed(1)}</td>
                  <td className="mono">{sys.meanCalls.toFixed(1)}</td>
                  <td className="mono">{Math.round(sys.meanTokens).toLocaleString()}</td>
                  <td className="mono">{(sys.meanWallMs / 1000).toFixed(1)}s</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {suite.pairwiseVsTeam.length > 0 && (
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Paired Outcomes — Conclave Team vs Baselines (Paired Bootstrap)</h2>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Baseline</th>
                  <th>Team Wins</th>
                  <th>Ties</th>
                  <th>Team Losses</th>
                  <th>Mean Score Delta</th>
                  <th>Bootstrap 95% CI</th>
                </tr>
              </thead>
              <tbody>
                {suite.pairwiseVsTeam.map((p) => (
                  <tr key={p.baselineId}>
                    <td className="mono" style={{ fontWeight: 500 }}>{p.baselineId}</td>
                    <td className="mono" style={{ color: 'var(--pass)' }}>{p.teamWins}</td>
                    <td className="mono">{p.ties}</td>
                    <td className="mono" style={{ color: p.teamLosses > 0 ? 'var(--fail)' : 'var(--muted)' }}>{p.teamLosses}</td>
                    <td className="mono">
                      {p.meanDelta >= 0 ? '+' : ''}
                      {(p.meanDelta * 100).toFixed(1)} pts
                    </td>
                    <td className="mono" style={{ color: 'var(--text-secondary)' }}>
                      [{(p.ciLow * 100).toFixed(1)}, {(p.ciHigh * 100).toFixed(1)}]
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Per-Task Objective Grading Matrix</h2>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Task</th>
                <th>Class</th>
                <th>System</th>
                <th>Verdict</th>
                <th>Score</th>
                <th>Models Used</th>
                <th>Calls / Wall</th>
                <th>Evidence Summary</th>
              </tr>
            </thead>
            <tbody>
              {suite.results.map((r) => (
                <tr key={`${r.taskId}:${r.systemId}`}>
                  <td>
                    <div style={{ fontWeight: 500 }}>{r.title}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{r.taskId}</div>
                  </td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{r.taskClass}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{r.systemId}</td>
                  <td>
                    <span className={r.passed ? 'pill ok' : 'pill fail'}>
                      {r.passed ? 'PASS' : 'FAIL'}
                    </span>
                  </td>
                  <td className="mono">{(r.score * 100).toFixed(0)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{r.modelsUsed.join(', ') || '—'}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>
                    {r.callsUsed} · {(r.wallMs / 1000).toFixed(1)}s
                  </td>
                  <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{r.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {suite.notes.length > 0 && (
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Protocol & Caveats</h2>
          </div>
          <div className="panel-body">
            <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)', fontSize: 13 }}>
              {suite.notes.map((n, i) => (
                <li key={i} style={{ marginBottom: 4 }}>{n}</li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </>
  );
}
