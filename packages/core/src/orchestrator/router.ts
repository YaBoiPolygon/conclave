import { scoreModelForVector } from '../radar/scoring.js';
import type {
  CandidateDecision,
  QuotaPoolStatus,
  RadarSnapshot,
  ReachableModel,
  StageNode,
  StageRouteDecision,
} from '../types.js';

export interface RouteOptions {
  snapshot: RadarSnapshot;
  reachableModels: ReachableModel[];
  pools: QuotaPoolStatus[];
  provisional?: boolean;
  riskPenaltyLambda?: number;
  tieBandPoints?: number;
}

/**
 * Dynamically routes every non-verifier stage in a validated DAG using the
 * pinned RadarSnapshot and currently reachable model routes. Zero hardcoded
 * provider-to-task ownership: rankings emerge purely from live evidence,
 * uncertainty penalization, availability, and cross-lab diversity constraints.
 */
export function routeStages(stages: StageNode[], options: RouteOptions): Map<string, StageRouteDecision> {
  const lambda = options.riskPenaltyLambda ?? 0.35;
  const tieBand = options.tieBandPoints ?? 1.5;
  const poolMap = new Map(options.pools.map((p) => [p.poolId, p]));
  const decisions = new Map<string, StageRouteDecision>();
  const chosenLabByStage = new Map<string, string>();
  const labUsageCounts = new Map<string, number>();

  for (const stage of stages) {
    if (stage.role === 'verifier') {
      decisions.set(stage.id, {
        stageId: stage.id,
        radarSnapshotId: options.snapshot.snapshotId,
        selected: null,
        runnersUp: [],
        rejected: [],
        diversityNote: 'Local deterministic verifier (no model call)',
        provisional: options.provisional ?? false,
      });
      continue;
    }

    const avoidLabs = new Set<string>();
    for (const refStage of stage.requireDifferentLabFrom) {
      const lab = chosenLabByStage.get(refStage);
      if (lab) avoidLabs.add(lab);
    }

    const scoredCandidates: CandidateDecision[] = [];
    const rejected: CandidateDecision[] = [];

    for (const model of options.reachableModels) {
      const vec = scoreModelForVector(
        options.snapshot,
        model.canonicalModelId,
        model.effort,
        stage.capabilityWeights as Record<string, number>,
      );
      const riskAdjustedUtility = Number((vec.weightedScore - lambda * vec.uncertainty).toFixed(2));
      const pool = poolMap.get(model.poolId);
      const tieBreakNotes: string[] = [];

      if (model.localSubscription) tieBreakNotes.push('local_subscription');
      if (pool?.minRemainingFraction !== null && pool?.minRemainingFraction !== undefined) {
        tieBreakNotes.push(`pool_headroom=${Math.round(pool.minRemainingFraction * 100)}%`);
      }
      if (vec.effortMismatch) tieBreakNotes.push(`effort_fallback=${vec.matchedKey}`);
      if (vec.observedCoverage === 0) tieBreakNotes.push('unobserved_in_radar_prior_only');

      let rejectionReason: string | null = null;
      if (!model.available) {
        rejectionReason = model.unavailableReason ?? 'Route unavailable or in cooldown';
      } else if (stage.requiredModalities.includes('image') && !model.supportsVision) {
        rejectionReason = 'Missing required image/vision modality';
      }

      const candidate: CandidateDecision = {
        route: model.route,
        routeModelId: model.routeModelId,
        canonicalModelId: model.canonicalModelId,
        displayName: model.displayName,
        lab: model.lab,
        effort: model.effort,
        poolId: model.poolId,
        weightedScore: vec.weightedScore,
        uncertainty: vec.uncertainty,
        riskAdjustedUtility,
        observedCoverage: vec.observedCoverage,
        eligible: rejectionReason === null,
        rejectionReason,
        tieBreakNotes,
      };

      if (candidate.eligible) scoredCandidates.push(candidate);
      else rejected.push(candidate);
    }

    // Deduplicate identical (canonicalModelId, effort) across routes, preferring local subscription & highest pool headroom
    const bestPerModel = new Map<string, CandidateDecision>();
    for (const cand of scoredCandidates) {
      const mk = `${cand.canonicalModelId}@${cand.effort}@${cand.route}`;
      const existing = bestPerModel.get(mk);
      if (!existing || cand.riskAdjustedUtility > existing.riskAdjustedUtility) {
        bestPerModel.set(mk, cand);
      }
    }
    const eligible = [...bestPerModel.values()];

    const sortCandidates = (list: CandidateDecision[]): CandidateDecision[] => {
      return [...list].sort((a, b) => {
        const diff = b.riskAdjustedUtility - a.riskAdjustedUtility;
        if (Math.abs(diff) > tieBand) return diff;

        // Practical tie-breaking within <= tieBand points:
        // 1. Local subscription over billed API
        const aLocal = a.route !== 'openrouter-api' && a.route !== 'openai-compat-api' ? 1 : 0;
        const bLocal = b.route !== 'openrouter-api' && b.route !== 'openai-compat-api' ? 1 : 0;
        if (aLocal !== bLocal) return bLocal - aLocal;

        // 2. Quota pool headroom
        const aPool = poolMap.get(a.poolId)?.minRemainingFraction ?? 0.5;
        const bPool = poolMap.get(b.poolId)?.minRemainingFraction ?? 0.5;
        if (Math.abs(aPool - bPool) > 0.1) return bPool - aPool;

        // 3. Lab diversity (fewer prior stages in this DAG)
        const aCount = labUsageCounts.get(a.lab) ?? 0;
        const bCount = labUsageCounts.get(b.lab) ?? 0;
        if (aCount !== bCount) return aCount - bCount;

        // 4. Higher observed coverage
        if (Math.abs(a.observedCoverage - b.observedCoverage) > 0.05) {
          return b.observedCoverage - a.observedCoverage;
        }
        return diff;
      });
    };

    const sortedAll = sortCandidates(eligible);
    let selected: CandidateDecision | null = null;
    let diversityNote: string | null = null;

    if (avoidLabs.size > 0) {
      const crossLab = sortedAll.filter((c) => !avoidLabs.has(c.lab));
      if (crossLab.length > 0) {
        selected = crossLab[0]!;
        diversityNote = `Cross-lab constraint enforced: selected ${selected.lab} (distinct from ${[...avoidLabs].join(', ')})`;
      } else if (sortedAll.length > 0) {
        selected = sortedAll[0]!;
        diversityNote = `single_lab_fallback: no reachable eligible model outside ${[...avoidLabs].join(', ')}; logged explicitly`;
      }
    } else if (sortedAll.length > 0) {
      selected = sortedAll[0]!;
    }

    if (selected) {
      chosenLabByStage.set(stage.id, selected.lab);
      labUsageCounts.set(selected.lab, (labUsageCounts.get(selected.lab) ?? 0) + 1);
    }

    const runnersUp = sortedAll
      .filter((c) => !selected || c.routeModelId !== selected.routeModelId || c.route !== selected.route)
      .slice(0, 4);

    decisions.set(stage.id, {
      stageId: stage.id,
      radarSnapshotId: options.snapshot.snapshotId,
      selected,
      runnersUp,
      rejected: rejected.slice(0, 8),
      diversityNote,
      substitutionNote: null,
      provisional: options.provisional ?? false,
    });
  }

  return decisions;
}
