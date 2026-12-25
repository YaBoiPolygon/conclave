import type { Capability, RunDepth, StageNode } from '../types.js';
import type { IntakeAnalysis } from './intake.js';

export interface DagValidationResult {
  valid: boolean;
  errors: string[];
  topologicalOrder: string[];
}

export function validateStageDag(stages: StageNode[], maxNodes = 12): DagValidationResult {
  const errors: string[] = [];
  if (stages.length === 0) {
    return { valid: false, errors: ['DAG must contain at least one stage'], topologicalOrder: [] };
  }
  if (stages.length > maxNodes) {
    errors.push(`DAG stage count ${stages.length} exceeds bound ${maxNodes}`);
  }

  const byId = new Map<string, StageNode>();
  for (const s of stages) {
    if (byId.has(s.id)) errors.push(`Duplicate stage ID: ${s.id}`);
    byId.set(s.id, s);
    const weightValues = Object.values(s.capabilityWeights);
    const weightSum = weightValues.reduce((a, b) => a + b, 0);
    if (s.role !== 'verifier' && weightSum <= 0) {
      errors.push(`Stage ${s.id} must declare positive capability weights`);
    }
  }

  // Kahn's topological sort for cycle & dangling dependency detection
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const s of stages) {
    inDegree.set(s.id, 0);
    adj.set(s.id, []);
  }

  for (const s of stages) {
    for (const dep of s.dependsOn) {
      if (!byId.has(dep)) {
        errors.push(`Stage ${s.id} depends on unknown stage ${dep}`);
        continue;
      }
      if (dep === s.id) {
        errors.push(`Stage ${s.id} cannot depend on itself`);
        continue;
      }
      adj.get(dep)!.push(s.id);
      inDegree.set(s.id, (inDegree.get(s.id) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const order: string[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    order.push(curr);
    for (const next of adj.get(curr) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (order.length !== stages.length) {
    errors.push('DAG contains a cycle');
  }

  return { valid: errors.length === 0, errors, topologicalOrder: order };
}

function criticWeightsFor(intake: IntakeAnalysis): Partial<Record<Capability, number>> {
  switch (intake.taskClass) {
    case 'app_building':
      return { frontend_webdev: 0.4, agentic_coding: 0.35, reasoning: 0.25 };
    case 'algorithmic_coding':
    case 'debugging':
      return { algorithmic_coding: 0.4, agentic_coding: 0.3, reasoning: 0.3 };
    case 'quantitative_reasoning':
    case 'exam_style':
      return { math: 0.45, reasoning: 0.45, factuality: 0.1 };
    case 'research':
      return { factuality: 0.5, research: 0.35, reasoning: 0.15 };
    default:
      return { reasoning: 0.45, instruction_following: 0.3, factuality: 0.25 };
  }
}

export function buildExecutionDag(intake: IntakeAnalysis, depth: RunDepth): StageNode[] {
  const baseWeights = intake.capabilityWeights as Record<string, number>;
  const criticWeights = criticWeightsFor(intake) as Record<string, number>;

  // Quick depth: single best specialist + local verification
  if (depth === 'quick') {
    const role = intake.taskClass === 'app_building' || intake.taskClass === 'debugging' ? 'implementer' : 'specialist';
    return [
      {
        id: 'draft',
        title: 'Primary Specialist Draft',
        role,
        dependsOn: [],
        capabilityWeights: baseWeights,
        requireDifferentLabFrom: [],
        requiredModalities: intake.requiredModalities,
        acceptanceChecks: intake.acceptanceChecks,
        promptTemplateVersion: 'v1',
        status: 'pending',
      },
      {
        id: 'verify',
        title: 'Independent Verification',
        role: 'verifier',
        dependsOn: ['draft'],
        capabilityWeights: {},
        requireDifferentLabFrom: [],
        requiredModalities: ['text'],
        acceptanceChecks: intake.acceptanceChecks,
        promptTemplateVersion: 'v1',
        status: 'pending',
      },
    ];
  }

  // Standard depth: Architect (for complex app/code/research) -> Draft -> Cross-Lab Critique -> Verify
  if (depth === 'standard') {
    const isBuildTask =
      intake.taskClass === 'app_building' ||
      intake.taskClass === 'debugging' ||
      intake.taskClass === 'algorithmic_coding';

    const stages: StageNode[] = [];
    if (isBuildTask) {
      stages.push({
        id: 'architect',
        title: 'Architecture & Acceptance Spec',
        role: 'architect',
        dependsOn: [],
        capabilityWeights: { reasoning: 0.45, ...baseWeights },
        requireDifferentLabFrom: [],
        requiredModalities: ['text'],
        acceptanceChecks: ['spec_complete'],
        promptTemplateVersion: 'v1',
        status: 'pending',
      });
    }

    stages.push({
      id: 'draft',
      title: isBuildTask ? 'Specialist Implementation' : 'Specialist Solution Draft',
      role: isBuildTask ? 'implementer' : 'specialist',
      dependsOn: isBuildTask ? ['architect'] : [],
      capabilityWeights: baseWeights,
      requireDifferentLabFrom: [],
      requiredModalities: intake.requiredModalities,
      acceptanceChecks: intake.acceptanceChecks,
      promptTemplateVersion: 'v1',
      status: 'pending',
    });

    stages.push({
      id: 'critique',
      title: 'Cross-Lab Adversarial Critique',
      role: 'critic',
      dependsOn: ['draft'],
      capabilityWeights: criticWeights,
      requireDifferentLabFrom: ['draft'],
      requiredModalities: ['text'],
      acceptanceChecks: ['structured_findings'],
      promptTemplateVersion: 'v1',
      status: 'pending',
    });

    stages.push({
      id: 'verify',
      title: 'Independent Verification',
      role: 'verifier',
      dependsOn: ['draft', 'critique'],
      capabilityWeights: {},
      requireDifferentLabFrom: [],
      requiredModalities: ['text'],
      acceptanceChecks: intake.acceptanceChecks,
      promptTemplateVersion: 'v1',
      status: 'pending',
    });

    return stages;
  }

  // Max depth: Architect -> Independent Dual-Lab Drafts (A & B) -> Cross-Lab Critique -> Independent Synthesis -> Verify
  const primaryRole = intake.taskClass === 'app_building' || intake.taskClass === 'debugging' ? 'implementer' : 'specialist';
  return [
    {
      id: 'architect',
      title: 'Architecture & Verification Plan',
      role: 'architect',
      dependsOn: [],
      capabilityWeights: { reasoning: 0.5, research: 0.25, instruction_following: 0.25 },
      requireDifferentLabFrom: [],
      requiredModalities: ['text'],
      acceptanceChecks: ['spec_complete'],
      promptTemplateVersion: 'v1',
      status: 'pending',
    },
    {
      id: 'draft_a',
      title: 'Independent Candidate A',
      role: primaryRole,
      dependsOn: ['architect'],
      capabilityWeights: baseWeights,
      requireDifferentLabFrom: [],
      requiredModalities: intake.requiredModalities,
      acceptanceChecks: intake.acceptanceChecks,
      promptTemplateVersion: 'v1',
      status: 'pending',
    },
    {
      id: 'draft_b',
      title: 'Independent Candidate B (Cross-Lab)',
      role: primaryRole,
      dependsOn: ['architect'],
      capabilityWeights: baseWeights,
      requireDifferentLabFrom: ['draft_a'],
      requiredModalities: intake.requiredModalities,
      acceptanceChecks: intake.acceptanceChecks,
      promptTemplateVersion: 'v1',
      status: 'pending',
    },
    {
      id: 'critique',
      title: 'Cross-Lab Comparative Critique',
      role: 'critic',
      dependsOn: ['draft_a', 'draft_b'],
      capabilityWeights: criticWeights,
      requireDifferentLabFrom: ['draft_a'],
      requiredModalities: ['text'],
      acceptanceChecks: ['structured_findings'],
      promptTemplateVersion: 'v1',
      status: 'pending',
    },
    {
      id: 'synthesize',
      title: 'Evidence-Guided Synthesis',
      role: 'synthesizer',
      dependsOn: ['draft_a', 'draft_b', 'critique'],
      capabilityWeights: baseWeights,
      requireDifferentLabFrom: [],
      requiredModalities: intake.requiredModalities,
      acceptanceChecks: intake.acceptanceChecks,
      promptTemplateVersion: 'v1',
      status: 'pending',
    },
    {
      id: 'verify',
      title: 'Independent Verification',
      role: 'verifier',
      dependsOn: ['synthesize'],
      capabilityWeights: {},
      requireDifferentLabFrom: [],
      requiredModalities: ['text'],
      acceptanceChecks: intake.acceptanceChecks,
      promptTemplateVersion: 'v1',
      status: 'pending',
    },
  ];
}
