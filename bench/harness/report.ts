import fs from 'node:fs';
import path from 'node:path';
import type { BenchSuiteManifest } from './stats.js';

function escXml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function renderMarkdownReport(manifest: BenchSuiteManifest): string {
  const lines: string[] = [];
  lines.push(`# Conclave Benchmark Report — \`${manifest.suiteId}\``);
  lines.push('');
  lines.push(`- **Provenance:** \`${manifest.provenance.toUpperCase()}\``);
  lines.push(`- **Generated:** \`${manifest.createdAt}\``);
  lines.push(`- **Git SHA:** \`${manifest.gitSha}\``);
  lines.push(`- **Pinned Radar Snapshot:** \`${manifest.radarSnapshotId}\``);
  lines.push(`- **Tasks Evaluated:** \`n = ${Object.keys(manifest.taskHashes).length}\``);
  lines.push('');

  lines.push('## System Summary (Objective Grading)');
  lines.push('');
  lines.push('| System | Passed / n | Pass Rate (Wilson 95% CI) | Mean Score | Mean Calls | Mean Tokens | Mean Wall Time |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|');
  for (const s of manifest.systems) {
    lines.push(
      `| **${s.label}** (\`${s.systemId}\`) | ${s.tasksPassed} / ${s.tasksRun} | ${(s.passRate * 100).toFixed(1)}% [${(s.wilsonLow * 100).toFixed(0)}–${(s.wilsonHigh * 100).toFixed(0)}%] | ${(s.meanScore * 100).toFixed(1)} | ${s.meanCalls.toFixed(1)} | ${s.meanTokens.toLocaleString()} | ${(s.meanWallMs / 1000).toFixed(1)}s |`,
    );
  }
  lines.push('');

  if (manifest.pairwiseVsTeam.length > 0) {
    lines.push('## Paired Comparisons — Conclave Team vs Baselines');
    lines.push('');
    lines.push('| Baseline | Team Wins | Ties | Team Losses | Mean Score Delta | Paired Bootstrap 95% CI |');
    lines.push('|---|---:|---:|---:|---:|---:|');
    for (const p of manifest.pairwiseVsTeam) {
      const sign = p.meanDelta >= 0 ? '+' : '';
      lines.push(
        `| \`${p.baselineId}\` | ${p.teamWins} | ${p.ties} | ${p.teamLosses} | ${sign}${(p.meanDelta * 100).toFixed(1)} pts | [${(p.ciLow * 100).toFixed(1)}, ${(p.ciHigh * 100).toFixed(1)}] |`,
      );
    }
    lines.push('');
    for (const p of manifest.pairwiseVsTeam) {
      if (p.smallSampleNote) {
        lines.push(`> **Note (${p.baselineId}):** ${p.smallSampleNote}`);
      }
    }
    lines.push('');
  }

  lines.push('## Per-Task Breakdown');
  lines.push('');
  lines.push('| Task | Class | System | Verdict | Score | Calls | Wall Time | Models Used | Verification Summary |');
  lines.push('|---|---|---|---|---:|---:|---:|---|---|');
  for (const r of manifest.results) {
    lines.push(
      `| \`${r.taskId}\` | \`${r.taskClass}\` | \`${r.systemId}\` | ${r.passed ? 'PASS' : 'FAIL'} | ${(r.score * 100).toFixed(0)} | ${r.callsUsed} | ${(r.wallMs / 1000).toFixed(1)}s | \`${r.modelsUsed.join(', ') || '-'}\` | ${r.summary.replaceAll('|', '/')} |`,
    );
  }
  lines.push('');

  if (manifest.notes.length > 0) {
    lines.push('## Protocol Notes & Limitations');
    lines.push('');
    for (const n of manifest.notes) {
      lines.push(`- ${n}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function renderSummarySvg(manifest: BenchSuiteManifest): string {
  const width = 820;
  const rowH = 54;
  const topPad = 76;
  const bottomPad = 48;
  const height = topPad + Math.max(1, manifest.systems.length) * rowH + bottomPad;
  const labelW = 240;
  const barX = labelW + 16;
  const barMaxW = 360;
  const metaX = barX + barMaxW + 18;

  const rows = manifest.systems
    .map((s, idx) => {
      const y = topPad + idx * rowH;
      const isTeam = s.systemId === 'conclave_team';
      const fill = isTeam ? '#38bdf8' : '#64748b';
      const scoreW = Math.max(2, Math.round(s.meanScore * barMaxW));
      const ciLowX = barX + Math.round(s.wilsonLow * barMaxW);
      const ciHighX = barX + Math.round(s.wilsonHigh * barMaxW);
      const passX = barX + Math.round(s.passRate * barMaxW);

      return `
  <g transform="translate(0, ${y})">
    <text x="20" y="18" fill="${isTeam ? '#edf2f7' : '#cbd5e1'}" font-family="IBM Plex Sans, system-ui, sans-serif" font-size="13" font-weight="${isTeam ? '600' : '500'}">${escXml(s.label)}</text>
    <text x="20" y="34" fill="#6f7c8f" font-family="JetBrains Mono, monospace" font-size="10.5">${escXml(s.systemId)} · ${s.meanCalls.toFixed(1)} calls/task</text>
    <rect x="${barX}" y="8" width="${barMaxW}" height="14" rx="3" fill="#161b23" stroke="#232b37" stroke-width="1"/>
    <rect x="${barX}" y="8" width="${scoreW}" height="14" rx="3" fill="${fill}" opacity="${isTeam ? '0.95' : '0.7'}"/>
    <!-- Wilson 95% CI whisker for Pass Rate -->
    <line x1="${ciLowX}" y1="31" x2="${ciHighX}" y2="31" stroke="#94a3b8" stroke-width="1.5"/>
    <line x1="${ciLowX}" y1="27" x2="${ciLowX}" y2="35" stroke="#94a3b8" stroke-width="1.5"/>
    <line x1="${ciHighX}" y1="27" x2="${ciHighX}" y2="35" stroke="#94a3b8" stroke-width="1.5"/>
    <circle cx="${passX}" cy="31" r="3.5" fill="${isTeam ? '#38bdf8' : '#cbd5e1'}"/>
    <text x="${metaX}" y="19" fill="#edf2f7" font-family="JetBrains Mono, monospace" font-size="12" font-weight="600">score ${(s.meanScore * 100).toFixed(1)} · pass ${s.tasksPassed}/${s.tasksRun}</text>
    <text x="${metaX}" y="35" fill="#9aa6b8" font-family="JetBrains Mono, monospace" font-size="10.5">CI [${Math.round(s.wilsonLow * 100)}–${Math.round(s.wilsonHigh * 100)}%] · ${(s.meanWallMs / 1000).toFixed(1)}s</text>
  </g>`;
    })
    .join('\n');

  const gridTicks = [0, 25, 50, 75, 100]
    .map((pct) => {
      const gx = barX + Math.round((pct / 100) * barMaxW);
      return `<line x1="${gx}" y1="${topPad - 12}" x2="${gx}" y2="${height - bottomPad}" stroke="#1f2733" stroke-width="1"/>
  <text x="${gx}" y="${topPad - 18}" text-anchor="middle" fill="#6f7c8f" font-family="JetBrains Mono, monospace" font-size="10">${pct}%</text>`;
    })
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Conclave Benchmark Results">
  <rect width="${width}" height="${height}" rx="8" fill="#0b0d10" stroke="#232b37" stroke-width="1"/>
  <text x="20" y="28" fill="#edf2f7" font-family="IBM Plex Sans, system-ui, sans-serif" font-size="15" font-weight="600">Conclave Side-by-Side Benchmark — ${escXml(manifest.suiteId)}</text>
  <text x="20" y="46" fill="#9aa6b8" font-family="JetBrains Mono, monospace" font-size="11">PROVENANCE: ${escXml(manifest.provenance.toUpperCase())} · n=${Object.keys(manifest.taskHashes).length} tasks · radar=${escXml(manifest.radarSnapshotId)}</text>
  ${gridTicks}
  ${rows}
  <text x="20" y="${height - 16}" fill="#6f7c8f" font-family="JetBrains Mono, monospace" font-size="10.5">Top bar: mean objective score (0–100) · Lower whisker: pass rate with Wilson 95% CI · Generated from canonical manifest.json</text>
</svg>
`;
}

export function writeBenchmarkArtifacts(outDir: string, manifest: BenchSuiteManifest): {
  manifestPath: string;
  markdownPath: string;
  svgPath: string;
} {
  fs.mkdirSync(outDir, { recursive: true });
  const manifestPath = path.join(outDir, 'manifest.json');
  const markdownPath = path.join(outDir, 'report.md');
  const svgPath = path.join(outDir, 'summary.svg');

  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.writeFileSync(markdownPath, renderMarkdownReport(manifest), 'utf8');
  fs.writeFileSync(svgPath, renderSummarySvg(manifest), 'utf8');

  return { manifestPath, markdownPath, svgPath };
}
