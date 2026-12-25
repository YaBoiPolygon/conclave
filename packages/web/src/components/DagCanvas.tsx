import type { StageNode } from '../api.js';

interface DagCanvasProps {
  stages: StageNode[];
  selectedStageId: string | null;
  onSelectStage: (stageId: string) => void;
}

interface PositionedNode {
  stage: StageNode;
  col: number;
  row: number;
  x: number;
  y: number;
}

const NODE_W = 194;
const NODE_H = 92;
const COL_GAP = 42;
const ROW_GAP = 22;
const PAD_X = 14;
const PAD_Y = 14;

function statusColor(status: string): string {
  switch (status) {
    case 'completed':
      return '#22c55e';
    case 'running':
      return '#38bdf8';
    case 'routed':
      return '#7dd3fc';
    case 'failed':
      return '#f87171';
    case 'skipped':
    case 'canceled':
      return '#eab308';
    default:
      return '#64748b';
  }
}

function labAccent(lab: string | undefined): string {
  switch ((lab ?? '').toLowerCase()) {
    case 'openai':
      return '#34d399';
    case 'anthropic':
      return '#f59e0b';
    case 'google':
      return '#60a5fa';
    case 'deepseek':
      return '#a78bfa';
    default:
      return '#94a3b8';
  }
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function DagCanvas({ stages, selectedStageId, onSelectStage }: DagCanvasProps) {
  if (stages.length === 0) {
    return (
      <div className="empty-state">
        Enter a prompt and click <strong>Plan Route (0 calls)</strong> or <strong>Run Team</strong> to inspect the execution DAG.
      </div>
    );
  }

  // Assign topological column = 1 + max(dep col)
  const colById = new Map<string, number>();
  const stageById = new Map(stages.map((s) => [s.id, s]));

  const computeCol = (id: string, visiting = new Set<string>()): number => {
    if (colById.has(id)) return colById.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const node = stageById.get(id);
    if (!node || node.dependsOn.length === 0) {
      colById.set(id, 0);
      return 0;
    }
    const maxDep = Math.max(...node.dependsOn.map((d) => computeCol(d, visiting)));
    const col = maxDep + 1;
    colById.set(id, col);
    return col;
  };

  for (const s of stages) computeCol(s.id);

  const byCol = new Map<number, StageNode[]>();
  for (const s of stages) {
    const col = colById.get(s.id) ?? 0;
    const list = byCol.get(col) ?? [];
    list.push(s);
    byCol.set(col, list);
  }

  const maxCol = Math.max(...byCol.keys());
  const maxRows = Math.max(...Array.from(byCol.values()).map((l) => l.length));
  const totalHeight = PAD_Y * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP;
  const totalWidth = PAD_X * 2 + (maxCol + 1) * NODE_W + maxCol * COL_GAP;

  const positioned = new Map<string, PositionedNode>();
  for (const [col, list] of byCol.entries()) {
    const colHeight = list.length * NODE_H + Math.max(0, list.length - 1) * ROW_GAP;
    const offsetY = (totalHeight - colHeight) / 2;
    list.forEach((stage, row) => {
      positioned.set(stage.id, {
        stage,
        col,
        row,
        x: PAD_X + col * (NODE_W + COL_GAP),
        y: offsetY + row * (NODE_H + ROW_GAP),
      });
    });
  }

  const edges: Array<{ from: PositionedNode; to: PositionedNode; crossLab: boolean }> = [];
  for (const node of positioned.values()) {
    for (const depId of node.stage.dependsOn) {
      const from = positioned.get(depId);
      if (from) {
        edges.push({
          from,
          to: node,
          crossLab: node.stage.requireDifferentLabFrom.includes(depId),
        });
      }
    }
  }

  return (
    <div className="dag-wrap" role="region" aria-label="Execution stage DAG">
      <svg
        width="100%"
        viewBox={`0 0 ${totalWidth} ${totalHeight}`}
        style={{ display: 'block', width: '100%', height: 'auto', minWidth: Math.min(totalWidth, 560) }}
      >
        <defs>
          <marker id="arrow-std" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#475569" />
          </marker>
          <marker id="arrow-div" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#38bdf8" />
          </marker>
        </defs>

        {edges.map(({ from, to, crossLab }) => {
          const x1 = from.x + NODE_W;
          const y1 = from.y + NODE_H / 2;
          const x2 = to.x;
          const y2 = to.y + NODE_H / 2;
          const midX = (x1 + x2) / 2;
          const d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2 - 2} ${y2}`;
          return (
            <g key={`${from.stage.id}->${to.stage.id}`}>
              <path
                d={d}
                fill="none"
                stroke={crossLab ? '#38bdf8' : '#3b4759'}
                strokeWidth={crossLab ? 1.8 : 1.4}
                strokeDasharray={crossLab ? '4 3' : undefined}
                markerEnd={crossLab ? 'url(#arrow-div)' : 'url(#arrow-std)'}
              />
              {crossLab && (
                <g transform={`translate(${midX - 18}, ${(y1 + y2) / 2 - 9})`}>
                  <rect width="36" height="16" rx="3" fill="#0b0d10" stroke="#38bdf8" strokeWidth="1" />
                  <text x="18" y="11" textAnchor="middle" fill="#7dd3fc" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
                    ≠ lab
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {Array.from(positioned.values()).map(({ stage, x, y }) => {
          const selected = stage.id === selectedStageId;
          const picked = stage.routeDecision?.selected;
          const isLocalVerifier = stage.role === 'verifier' && !picked;
          const dotCol = statusColor(stage.status);
          const lCol = isLocalVerifier ? '#38bdf8' : labAccent(picked?.lab);
          const scoreLabel = picked
            ? `${picked.weightedScore.toFixed(1)} ±${picked.uncertainty.toFixed(1)}`
            : isLocalVerifier
              ? '0 model calls'
              : 'unrouted';

          return (
            <g
              key={stage.id}
              className="dag-node"
              transform={`translate(${x}, ${y})`}
              role="button"
              tabIndex={0}
              aria-label={`Stage ${stage.title}, status ${stage.status}, model ${picked?.displayName ?? (isLocalVerifier ? 'local verifier' : 'none')}`}
              aria-pressed={selected}
              onClick={() => onSelectStage(stage.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectStage(stage.id);
                }
              }}
            >
              <rect
                className="node-bg"
                width={NODE_W}
                height={NODE_H}
                rx="6"
                fill={selected ? '#14212c' : '#11151b'}
                stroke={selected ? '#38bdf8' : '#2a3444'}
                strokeWidth={selected ? 1.8 : 1.1}
              />
              {/* Top left lab stripe */}
              <rect x="0" y="0" width="3.5" height={NODE_H} rx="2" fill={picked || isLocalVerifier ? lCol : '#475569'} />

              {/* Status dot & role */}
              <circle cx="16" cy="18" r="4" fill={dotCol} />
              <text x="26" y="21" fill="#94a3b8" fontSize="10" fontFamily="JetBrains Mono, monospace">
                {stage.role.toUpperCase()}
              </text>
              <text x={NODE_W - 10} y="21" textAnchor="end" fill={dotCol} fontSize="10" fontFamily="JetBrains Mono, monospace">
                {stage.status}
              </text>

              {/* Stage title */}
              <text x="14" y="42" fill="#edf2f7" fontSize="12.5" fontWeight="600" fontFamily="IBM Plex Sans, sans-serif">
                {truncate(stage.title, 26)}
              </text>

              {/* Selected model */}
              <text x="14" y="61" fill={picked || isLocalVerifier ? lCol : '#64748b'} fontSize="11" fontFamily="JetBrains Mono, monospace">
                {truncate(picked ? picked.displayName : isLocalVerifier ? 'Local Verifier (bwrap/axe)' : 'No eligible model', 26)}
              </text>

              {/* Score & duration footer */}
              <text x="14" y="80" fill="#a0aec0" fontSize="10.5" fontFamily="JetBrains Mono, monospace">
                {scoreLabel}
              </text>
              <text x={NODE_W - 10} y="80" textAnchor="end" fill="#6f7c8f" fontSize="10" fontFamily="JetBrains Mono, monospace">
                {stage.durationMs != null ? `${(stage.durationMs / 1000).toFixed(1)}s` : picked?.lab ?? (isLocalVerifier ? 'local' : '')}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
