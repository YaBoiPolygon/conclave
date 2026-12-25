import { useEffect, useMemo, useState } from 'react';
import { api, type RunEvent, type RunManifest, type StageNode } from '../api.js';
import { DagCanvas } from './DagCanvas.js';

interface HistoryViewProps {
  runs: RunManifest[];
  onRefreshRuns: () => void;
  onOpenInRunView: (manifest: RunManifest) => void;
}

export function HistoryView({ runs, onRefreshRuns, onOpenInRunView }: HistoryViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(runs[0]?.runId ?? null);
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [cursor, setCursor] = useState<number>(0);
  const [playing, setPlaying] = useState(false);
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);

  const filteredRuns = useMemo(
    () => (modeFilter === 'all' ? runs : runs.filter((r) => r.mode === modeFilter)),
    [runs, modeFilter],
  );

  const selectedRun = useMemo(
    () => filteredRuns.find((r) => r.runId === selectedId) ?? filteredRuns[0] ?? null,
    [filteredRuns, selectedId],
  );

  useEffect(() => {
    if (!selectedRun) {
      setEvents([]);
      setCursor(0);
      return;
    }
    setPlaying(false);
    setSelectedStageId(selectedRun.stages[0]?.id ?? null);
    void api
      .runEvents(selectedRun.runId)
      .then((res) => {
        setEvents(res.events);
        setCursor(res.events.length);
      })
      .catch(() => {
        setEvents([]);
        setCursor(0);
      });
  }, [selectedRun?.runId]);

  useEffect(() => {
    if (!playing) return;
    if (cursor >= events.length) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      setCursor((c) => Math.min(events.length, c + 1));
    }, 320);
    return () => clearTimeout(timer);
  }, [playing, cursor, events.length]);

  // Reconstruct stage statuses at replay cursor (strictly 0 model calls)
  const replayedStages: StageNode[] = useMemo(() => {
    if (!selectedRun) return [];
    if (cursor >= events.length) return selectedRun.stages;
    const statusById = new Map<string, string>();
    for (const s of selectedRun.stages) statusById.set(s.id, 'pending');
    for (const ev of events.slice(0, cursor)) {
      if (!ev.stageId) continue;
      if (ev.type === 'stage.routed') statusById.set(ev.stageId, 'routed');
      else if (ev.type === 'stage.started') statusById.set(ev.stageId, 'running');
      else if (ev.type === 'stage.completed') statusById.set(ev.stageId, 'completed');
      else if (ev.type === 'stage.failed') statusById.set(ev.stageId, 'failed');
    }
    return selectedRun.stages.map((s) => ({
      ...s,
      status: statusById.get(s.id) ?? s.status,
    }));
  }, [selectedRun, events, cursor]);

  return (
    <div className="history-grid">
      <section className="panel" aria-label="Stored runs list">
        <div className="panel-header">
          <h2 className="panel-title">Run History ({filteredRuns.length})</h2>
          <div style={{ display: 'flex', gap: 6 }}>
            <select
              aria-label="Filter runs by mode"
              className="select mono"
              style={{ padding: '4px 6px', fontSize: 11.5 }}
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value)}
            >
              <option value="all">all modes</option>
              <option value="live">live</option>
              <option value="mock">mock</option>
              <option value="replay">replay</option>
              <option value="dry-run">dry-run</option>
            </select>
            <button type="button" className="btn" style={{ padding: '4px 8px', fontSize: 12 }} onClick={onRefreshRuns}>
              Refresh
            </button>
          </div>
        </div>

        {filteredRuns.length === 0 ? (
          <div className="empty-state">No stored runs match this filter yet.</div>
        ) : (
          <div style={{ maxHeight: 620, overflowY: 'auto' }}>
            {filteredRuns.map((r) => (
              <button
                key={r.runId}
                type="button"
                className={`run-list-item ${selectedRun?.runId === r.runId ? 'active' : ''}`}
                onClick={() => setSelectedId(r.runId)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, width: '100%' }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--accent)' }}>{r.taskClass}</span>
                  <span
                    className={
                      r.status === 'verified'
                        ? 'pill ok'
                        : r.status === 'failed' || r.status === 'blocked'
                          ? 'pill fail'
                          : 'pill warn'
                    }
                  >
                    {r.status}
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', width: '100%' }}>
                  {r.prompt}
                </div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                  {r.mode} · {r.depth} · {r.callsUsed} calls · {r.createdAt.slice(0, 19).replace('T', ' ')}Z
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="panel" aria-label="Zero-call event trace replay">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Zero-Call Event Trace Replay</h2>
          </div>
          {selectedRun && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn"
                disabled={events.length === 0}
                onClick={() => {
                  setCursor(0);
                  setPlaying(true);
                }}
              >
                Replay from Start
              </button>
              <button
                type="button"
                className="btn"
                disabled={events.length === 0}
                onClick={() => setPlaying((p) => !p)}
              >
                {playing ? 'Pause' : 'Play'}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => onOpenInRunView(selectedRun)}>
                Open in Run Inspector
              </button>
            </div>
          )}
        </div>

        {!selectedRun ? (
          <div className="empty-state">Select a stored run on the left to scrub and replay its immutable event trace (0 model calls).</div>
        ) : (
          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 13 }}>{selectedRun.prompt}</div>
              <span className="pill">
                event {cursor} / {events.length} (0 model calls)
              </span>
            </div>

            {events.length > 0 && (
              <input
                type="range"
                aria-label="Replay event cursor"
                min={0}
                max={events.length}
                value={cursor}
                onChange={(e) => {
                  setPlaying(false);
                  setCursor(Number(e.target.value));
                }}
                style={{ width: '100%', accentColor: '#38bdf8' }}
              />
            )}

            <div className="panel" style={{ borderColor: 'var(--border)' }}>
              <DagCanvas
                stages={replayedStages}
                selectedStageId={selectedStageId}
                onSelectStage={setSelectedStageId}
              />
            </div>

            <div className="event-list">
              {events.slice(0, cursor).map((ev) => (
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
          </div>
        )}
      </section>
    </div>
  );
}
