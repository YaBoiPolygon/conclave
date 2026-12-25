import { useCallback, useEffect, useState } from 'react';
import { api, type HealthInfo, type QuotaResponse, type RadarSnapshot, type RunManifest } from './api.js';
import { BenchView } from './components/BenchView.js';
import { HistoryView } from './components/HistoryView.js';
import { RadarView } from './components/RadarView.js';
import { RunView } from './components/RunView.js';

type ViewId = 'run' | 'radar' | 'bench' | 'history';

export function App() {
  const [view, setView] = useState<ViewId>('run');
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [radar, setRadar] = useState<RadarSnapshot | null>(null);
  const [quota, setQuota] = useState<QuotaResponse | null>(null);
  const [runs, setRuns] = useState<RunManifest[]>([]);
  const [activeRun, setActiveRun] = useState<RunManifest | null>(null);

  const loadRuns = useCallback(() => {
    void api
      .runs()
      .then((res) => {
        setRuns(res.runs);
        setActiveRun((curr) => curr ?? res.runs[0] ?? null);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void api.health().then(setHealth).catch(() => undefined);
    void api.radar().then(setRadar).catch(() => undefined);
    void api.quota().then(setQuota).catch(() => undefined);
    loadRuns();
  }, [loadRuns]);

  // Keyboard shortcuts: 1-4 switch views when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '1') setView('run');
      else if (e.key === '2') setView('radar');
      else if (e.key === '3') setView('bench');
      else if (e.key === '4') setView('history');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleRunUpdated = useCallback(
    (manifest: RunManifest) => {
      setActiveRun(manifest);
      setRuns((prev) => [manifest, ...prev.filter((r) => r.runId !== manifest.runId)]);
      void api.quota().then(setQuota).catch(() => undefined);
    },
    [],
  );

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true">C</div>
          <div>
            <div className="brand-title">Conclave</div>
          </div>
          <span className="brand-sub">v{health?.version ?? '0.1.0'} · evidence router</span>
        </div>

        <nav className="nav-tabs" aria-label="Primary views">
          {(
            [
              { id: 'run', label: 'Run', key: '1' },
              { id: 'radar', label: 'Radar', key: '2' },
              { id: 'bench', label: 'Bench', key: '3' },
              { id: 'history', label: 'History', key: '4' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`nav-tab ${view === tab.id ? 'active' : ''}`}
              aria-current={view === tab.id ? 'page' : undefined}
              onClick={() => setView(tab.id)}
            >
              <span>{tab.label}</span>
              <span className="kbd">{tab.key}</span>
            </button>
          ))}
        </nav>

        <div className="status-pills">
          <span className={radar && !radar.synthetic ? 'pill ok' : 'pill warn'}>
            <span className={radar && !radar.synthetic ? 'dot ok' : 'dot warn'} />
            radar: {radar ? `${radar.models.length} profiles` : 'loading'}
          </span>
          <span className={quota?.sandbox.verified ? 'pill ok' : 'pill warn'}>
            <span className={quota?.sandbox.verified ? 'dot ok' : 'dot warn'} />
            bwrap: {quota?.sandbox.verified ? 'enforced' : 'unavailable'}
          </span>
          {health?.offlineOnly && <span className="pill warn">OFFLINE ONLY</span>}
        </div>
      </header>

      <main className="main">
        {view === 'run' && (
          <RunView
            activeRun={activeRun}
            onRunUpdated={handleRunUpdated}
            allowLiveRuns={health?.allowLiveRuns ?? false}
            offlineOnly={health?.offlineOnly ?? false}
          />
        )}
        {view === 'radar' && (
          <RadarView
            snapshot={radar}
            onRefreshed={setRadar}
            offlineOnly={health?.offlineOnly ?? false}
          />
        )}
        {view === 'bench' && <BenchView />}
        {view === 'history' && (
          <HistoryView
            runs={runs}
            onRefreshRuns={loadRuns}
            onOpenInRunView={(manifest) => {
              setActiveRun(manifest);
              setView('run');
            }}
          />
        )}
      </main>
    </div>
  );
}
