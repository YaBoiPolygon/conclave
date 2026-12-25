import type { Capability, TaskClass } from '../types.js';

export interface IntakeAnalysis {
  taskClass: TaskClass;
  deliverable: string;
  capabilityWeights: Partial<Record<Capability, number>>;
  requiredModalities: string[];
  acceptanceChecks: string[];
  provisional: boolean;
  rationale: string;
}

const RULES: Array<{
  taskClass: TaskClass;
  regex: RegExp;
  deliverable: string;
  weights: Partial<Record<Capability, number>>;
  checks: string[];
}> = [
  {
    taskClass: 'app_building',
    regex: /\b(e-?commerce|storefront|website|web\s*app|dashboard|frontend|landing\s*page|ui\s*app|react\s*app|shop|cart|checkout)\b/i,
    deliverable: 'Runnable web application workspace',
    weights: { frontend_webdev: 0.45, agentic_coding: 0.35, instruction_following: 0.1, vision_spatial: 0.1 },
    checks: ['workspace_materialize', 'playwright_functional', 'axe_accessibility', 'mobile_viewport', 'console_errors'],
  },
  {
    taskClass: 'debugging',
    regex: /\b(debug|bugfix|bug\s*fix|regression|fix\s+the\s+bug|failing\s+test|stack\s*trace|race\s+condition|memory\s+leak|segfault)\b/i,
    deliverable: 'Verified code patch and root-cause explanation',
    weights: { agentic_coding: 0.5, algorithmic_coding: 0.3, reasoning: 0.2 },
    checks: ['sandbox_containment', 'unit_tests', 'regression_check'],
  },
  {
    taskClass: 'algorithmic_coding',
    regex: /\b(algorithm|dynamic\s+programming|graph|tree|scheduler|interval|leetcode|competitive|parser|compiler|data\s+structure|implement\s+(?:a|an)\s+(?:function|class|module|lru|cache|heap|trie))\b/i,
    deliverable: 'Verified code implementation and complexity analysis',
    weights: { algorithmic_coding: 0.55, agentic_coding: 0.25, math: 0.2 },
    checks: ['sandbox_containment', 'hidden_unit_tests'],
  },
  {
    taskClass: 'quantitative_reasoning',
    regex: /\b(prove|theorem|probability|markov|eigenvalue|integral|differential|optimize|equation|combinatorics|matrix|expected\s+value|math|calculate|solve\s+for)\b/i,
    deliverable: 'Step-by-step derivation with recomputed final answer',
    weights: { math: 0.55, reasoning: 0.3, science: 0.15 },
    checks: ['numeric_recomputation'],
  },
  {
    taskClass: 'exam_style',
    regex: /\b(exam|multiple\s+choice|quiz|mcq|test\s+question|sat|gre|usmle|bar\s+exam|concurrency\s+question|answer\s+key)\b/i,
    deliverable: 'Independent reasoned answers with justification',
    weights: { reasoning: 0.45, science: 0.25, factuality: 0.2, instruction_following: 0.1 },
    checks: ['independent_agreement'],
  },
  {
    taskClass: 'research',
    regex: /\b(research|literature\s+review|compare\s+papers|synthesize|corpus|cite|primary\s+sources|survey|analyze\s+evidence|fact-?check)\b/i,
    deliverable: 'Source-grounded research synthesis with explicit verification status',
    weights: { research: 0.45, factuality: 0.3, long_context: 0.15, writing: 0.1 },
    checks: ['citation_grounding'],
  },
  {
    taskClass: 'design',
    regex: /\b(3d|cad|openscad|blender|mesh|architecture\s+diagram|ux\s+design|wireframe|visual\s+design|spatial)\b/i,
    deliverable: 'Structured design specification and geometry/layout artifacts',
    weights: { cad_3d: 0.4, vision_spatial: 0.35, frontend_webdev: 0.25 },
    checks: ['rubric_review'],
  },
  {
    taskClass: 'writing',
    regex: /\b(write\s+(?:an?|the)\s+(?:rfc|essay|report|blog|article|memo|proposal|readme|documentation|post)|draft\s+(?:an?|the)|copywriting|technical\s+spec)\b/i,
    deliverable: 'Structured document evaluated against task rubric',
    weights: { writing: 0.55, instruction_following: 0.25, reasoning: 0.2 },
    checks: ['writing_rubric'],
  },
];

export function analyzePromptIntake(prompt: string, provisional = true): IntakeAnalysis {
  const clean = prompt.trim();
  const requiredModalities = ['text'];
  if (/\b(screenshot|image|diagram|photo|visual\s+inspection)\b/i.test(clean)) {
    requiredModalities.push('image');
  }

  for (const rule of RULES) {
    if (rule.regex.test(clean)) {
      return {
        taskClass: rule.taskClass,
        deliverable: rule.deliverable,
        capabilityWeights: rule.weights,
        requiredModalities,
        acceptanceChecks: rule.checks,
        provisional,
        rationale: `Classified as "${rule.taskClass}" via local intake heuristic (${provisional ? 'provisional zero-call' : 'confirmed'}).`,
      };
    }
  }

  return {
    taskClass: 'general',
    deliverable: 'Structured verified response',
    capabilityWeights: { reasoning: 0.4, instruction_following: 0.3, writing: 0.2, factuality: 0.1 },
    requiredModalities,
    acceptanceChecks: ['rubric_review'],
    provisional,
    rationale: `Defaulted to "general" task class (${provisional ? 'provisional zero-call' : 'confirmed'}).`,
  };
}
