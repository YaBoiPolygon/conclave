import type { EffortLevel } from '../types.js';

export interface CanonicalModelDef {
  canonicalId: string;
  displayName: string;
  lab: string;
  family: string;
  release: string;
  aliases: string[];
}

export interface ResolvedIdentity {
  canonicalId: string | null;
  displayName: string;
  lab: string;
  release: string;
  effort: EffortLevel;
  exactMatch: boolean;
  suggestedCanonicalId: string | null;
  similarity: number;
}

/**
 * Confirmed canonical release registry.
 * Distinct releases (e.g. Claude Opus 5.6 vs 5.5, GPT-6.3 Astra vs GPT-6.2 Sol,
 * Gemini 4 Neon vs Carbon vs Helium) NEVER share a canonical ID.
 * Effort variants are extracted orthogonally and stored in `effort`.
 */
export const CANONICAL_MODELS: CanonicalModelDef[] = [
  // Anthropic
  {
    canonicalId: 'anthropic/claude-opus-5.6',
    displayName: 'Claude Opus 5.6',
    lab: 'Anthropic',
    family: 'claude-opus',
    release: '5.6',
    aliases: ['claude-opus-5.6', 'claude-opus-5-6', 'claude opus 5.6', 'opus-5.6', 'claude-5.6-opus'],
  },
  {
    canonicalId: 'anthropic/claude-opus-5.5',
    displayName: 'Claude Opus 5.5',
    lab: 'Anthropic',
    family: 'claude-opus',
    release: '5.5',
    aliases: ['claude-opus-5.5', 'claude-opus-5-5', 'claude opus 5.5', 'opus-5.5', 'claude-5.5-opus'],
  },
  {
    canonicalId: 'anthropic/claude-sonnet-5.5',
    displayName: 'Claude Sonnet 5.5',
    lab: 'Anthropic',
    family: 'claude-sonnet',
    release: '5.5',
    aliases: ['claude-sonnet-5.5', 'claude-sonnet-5-5', 'claude sonnet 5.5', 'sonnet-5.5'],
  },
  {
    canonicalId: 'anthropic/claude-fable-5.2',
    displayName: 'Claude Fable 5.2',
    lab: 'Anthropic',
    family: 'claude-fable',
    release: '5.2',
    aliases: ['claude-fable-5.2', 'claude-fable-5-2', 'claude fable 5.2', 'fable-5.2'],
  },
  {
    canonicalId: 'anthropic/claude-haiku-5.5',
    displayName: 'Claude Haiku 5.5',
    lab: 'Anthropic',
    family: 'claude-haiku',
    release: '5.5',
    aliases: ['claude-haiku-5.5', 'claude-haiku-5-5', 'claude haiku 5.5'],
  },
  {
    canonicalId: 'anthropic/claude-opus-4.5',
    displayName: 'Claude Opus 4.5',
    lab: 'Anthropic',
    family: 'claude-opus',
    release: '4.5',
    aliases: ['claude-opus-4.5', 'claude-opus-4-5', 'claude opus 4.5', 'claude-4.5-opus'],
  },
  {
    canonicalId: 'anthropic/claude-sonnet-4.5',
    displayName: 'Claude Sonnet 4.5',
    lab: 'Anthropic',
    family: 'claude-sonnet',
    release: '4.5',
    aliases: ['claude-sonnet-4.5', 'claude-sonnet-4-5', 'claude sonnet 4.5', 'claude-4.5-sonnet'],
  },

  // OpenAI
  {
    canonicalId: 'openai/gpt-6.3-astra',
    displayName: 'GPT-6.3 Astra',
    lab: 'OpenAI',
    family: 'gpt-astra',
    release: '6.3',
    aliases: ['gpt-6.3-astra', 'gpt 6.3 astra', 'gpt-6-3-astra', 'gpt-6.3 astra', 'openai/gpt-6.3-astra'],
  },
  {
    canonicalId: 'openai/gpt-6.2-astra',
    displayName: 'GPT-6.2 Astra',
    lab: 'OpenAI',
    family: 'gpt-astra',
    release: '6.2',
    aliases: ['gpt-6.2-astra', 'gpt 6.2 astra', 'gpt-6-2-astra', 'openai/gpt-6.2-astra'],
  },
  {
    canonicalId: 'openai/gpt-6-astra',
    displayName: 'GPT-6 Astra',
    lab: 'OpenAI',
    family: 'gpt-astra',
    release: '6.0',
    aliases: ['gpt-6-astra', 'gpt 6 astra', 'gpt-6.0-astra', 'openai/gpt-6-astra'],
  },
  {
    canonicalId: 'openai/gpt-6.2-sol',
    displayName: 'GPT-6.2 Sol',
    lab: 'OpenAI',
    family: 'gpt-sol',
    release: '6.2',
    aliases: ['gpt-6.2-sol', 'gpt 6.2 sol', 'gpt-6-2-sol', 'openai/gpt-6.2-sol'],
  },
  {
    canonicalId: 'openai/gpt-6.1-sol',
    displayName: 'GPT-6.1 Sol',
    lab: 'OpenAI',
    family: 'gpt-sol',
    release: '6.1',
    aliases: ['gpt-6.1-sol', 'gpt 6.1 sol', 'gpt-6-1-sol'],
  },
  {
    canonicalId: 'openai/gpt-6-sol',
    displayName: 'GPT-6 Sol',
    lab: 'OpenAI',
    family: 'gpt-sol',
    release: '6.0',
    aliases: ['gpt-6-sol', 'gpt 6 sol', 'gpt-6.0-sol'],
  },
  {
    canonicalId: 'openai/gpt-6.1-terra',
    displayName: 'GPT-6.1 Terra',
    lab: 'OpenAI',
    family: 'gpt-terra',
    release: '6.1',
    aliases: ['gpt-6.1-terra', 'gpt 6.1 terra', 'gpt-6-1-terra'],
  },
  {
    canonicalId: 'openai/gpt-6-luna',
    displayName: 'GPT-6 Luna',
    lab: 'OpenAI',
    family: 'gpt-luna',
    release: '6.0',
    aliases: ['gpt-6-luna', 'gpt 6 luna'],
  },
  {
    canonicalId: 'openai/gpt-5.6-luna',
    displayName: 'GPT-5.6 Luna',
    lab: 'OpenAI',
    family: 'gpt-luna',
    release: '5.6',
    aliases: ['gpt-5.6-luna', 'gpt 5.6 luna'],
  },
  {
    canonicalId: 'openai/gpt-ada',
    displayName: 'GPT-Ada',
    lab: 'OpenAI',
    family: 'gpt-ada',
    release: '1.0',
    aliases: ['gpt-ada', 'gpt ada'],
  },
  {
    canonicalId: 'openai/o3',
    displayName: 'o3',
    lab: 'OpenAI',
    family: 'o-series',
    release: '3',
    aliases: ['o3', 'openai/o3'],
  },

  // Google DeepMind
  {
    canonicalId: 'google/gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    lab: 'Google DeepMind',
    family: 'gemini-neon',
    release: '4-neon',
    aliases: ['gemini-4-neon', 'gemini 4 neon', 'gemini neon', 'gemini-neon', 'google/gemini-4-neon'],
  },
  {
    canonicalId: 'google/gemini-4-carbon',
    displayName: 'Gemini 4 Carbon',
    lab: 'Google DeepMind',
    family: 'gemini-carbon',
    release: '4-carbon',
    aliases: ['gemini-4-carbon', 'gemini 4 carbon', 'gemini carbon', 'gemini-carbon', 'google/gemini-4-carbon'],
  },
  {
    canonicalId: 'google/gemini-helium',
    displayName: 'Gemini Helium',
    lab: 'Google DeepMind',
    family: 'gemini-helium',
    release: 'helium',
    aliases: ['gemini-helium', 'gemini helium', 'gemini-4-helium', 'google/gemini-helium'],
  },
  {
    canonicalId: 'google/gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    lab: 'Google DeepMind',
    family: 'gemini-hydrogen',
    release: '4-hydrogen',
    aliases: ['gemini-4-hydrogen', 'gemini 4 hydrogen', 'gemini hydrogen', 'gemini-hydrogen'],
  },
  {
    canonicalId: 'google/gemini-3-pro',
    displayName: 'Gemini 3 Pro',
    lab: 'Google DeepMind',
    family: 'gemini-pro',
    release: '3',
    aliases: ['gemini-3-pro', 'gemini 3 pro', 'gemini-3.0-pro'],
  },
  {
    canonicalId: 'google/gemini-2.5-pro',
    displayName: 'Gemini 2.5 Pro',
    lab: 'Google DeepMind',
    family: 'gemini-pro',
    release: '2.5',
    aliases: ['gemini-2.5-pro', 'gemini 2.5 pro'],
  },

  // Open-weights / Other Frontier Labs
  {
    canonicalId: 'deepseek/deepseek-r1',
    displayName: 'DeepSeek R1',
    lab: 'DeepSeek',
    family: 'deepseek-r',
    release: '1',
    aliases: ['deepseek-r1', 'deepseek r1'],
  },
  {
    canonicalId: 'deepseek/deepseek-v3',
    displayName: 'DeepSeek V3',
    lab: 'DeepSeek',
    family: 'deepseek-v',
    release: '3',
    aliases: ['deepseek-v3', 'deepseek v3'],
  },
  {
    canonicalId: 'xai/grok-4',
    displayName: 'Grok 4',
    lab: 'xAI',
    family: 'grok',
    release: '4',
    aliases: ['grok-4', 'grok 4'],
  },
  {
    canonicalId: 'alibaba/qwen3-235b-a22b',
    displayName: 'Qwen3 235B A22B',
    lab: 'Alibaba',
    family: 'qwen3',
    release: '235b-a22b',
    aliases: ['qwen3-235b-a22b', 'qwen3 235b a22b'],
  },
];

/** Words that name a serving variant or a preview, never a model of its own. */
const NOT_A_RELEASE = /^(preview|latest|exp|experimental|thinking|fast|turbo|beta|alpha|online|free)$/;

const FAMILY_SHAPES: Array<{
  regex: RegExp;
  build: (m: RegExpMatchArray) => { slug: string; display: string; family: string; release: string; word?: string };
  lab: string;
  prefix: string;
}> = [
  {
    // claude-sonnet-5-6, claude-sonnet-5.6, claude-opus-6
    regex: /^claude-([a-z]+)-(\d{1,2})(?:[.-](\d{1,2}))?$/,
    lab: 'Anthropic',
    prefix: 'anthropic',
    build: (m) => {
      const release = m[3] ? `${m[2]}.${m[3]}` : m[2]!;
      return { slug: `claude-${m[1]}-${release}`, display: `Claude ${title(m[1]!)} ${release}`, family: `claude-${m[1]}`, release, word: m[1] };
    },
  },
  {
    // gpt-6.2-sol, gpt-6-2-sol, gpt-7
    regex: /^gpt-(\d{1,2})(?:[.-](\d{1,2}))?(?:-([a-z]+))?$/,
    lab: 'OpenAI',
    prefix: 'openai',
    build: (m) => {
      const release = m[2] ? `${m[1]}.${m[2]}` : m[1]!;
      const word = m[3];
      return {
        slug: `gpt-${release}${word ? `-${word}` : ''}`,
        display: `GPT-${release}${word ? ` ${title(word)}` : ''}`,
        family: word ? `gpt-${word}` : 'gpt',
        release,
        word,
      };
    },
  },
  {
    // gemini-5-xenon, gemini-3.5-pro
    regex: /^gemini-(\d{1,2})(?:[.-](\d{1,2}))?-([a-z]+)$/,
    lab: 'Google DeepMind',
    prefix: 'google',
    build: (m) => {
      const release = m[2] ? `${m[1]}.${m[2]}` : m[1]!;
      return { slug: `gemini-${release}-${m[3]}`, display: `Gemini ${release} ${title(m[3]!)}`, family: `gemini-${m[3]}`, release, word: m[3] };
    },
  },
  {
    regex: /^grok-(\d{1,2})(?:[.-](\d{1,2}))?$/,
    lab: 'xAI',
    prefix: 'xai',
    build: (m) => {
      const release = m[2] ? `${m[1]}.${m[2]}` : m[1]!;
      return { slug: `grok-${release}`, display: `Grok ${release}`, family: 'grok', release };
    },
  },
];

function title(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * Identity for releases newer than the registry above. Only a name that matches
 * a lab's naming shape EXACTLY gets one: any extra word ("experimental",
 * "distill", a parameter count) leaves the label unresolved.
 */
export function deriveStructuralIdentity(normalized: string): CanonicalModelDef | null {
  for (const shape of FAMILY_SHAPES) {
    const m = normalized.match(shape.regex);
    if (!m) continue;
    const built = shape.build(m);
    if (built.word && NOT_A_RELEASE.test(built.word)) return null;
    return {
      canonicalId: `${shape.prefix}/${built.slug}`,
      displayName: built.display,
      lab: shape.lab,
      family: built.family,
      release: built.release,
      aliases: [],
    };
  }
  return null;
}

/** Metadata for a canonical ID, from the registry or its own structure. */
export function describeCanonicalModel(canonicalId: string): CanonicalModelDef | null {
  return (
    CANONICAL_MODELS.find((m) => m.canonicalId === canonicalId) ??
    deriveStructuralIdentity(canonicalId.replace(/^[a-z0-9_-]+\//, ''))
  );
}

const EFFORT_PATTERNS: Array<{ regex: RegExp; effort: EffortLevel }> = [
  { regex: /(?:[_\-\s(]|^)xhigh(?:\)|$)/i, effort: 'xhigh' },
  { regex: /(?:[_\-\s(]|^)extra[\s_-]?high(?:\)|$)/i, effort: 'xhigh' },
  { regex: /(?:[_\-\s(]|^)max(?:[\s_-]?effort)?(?:\)|$)/i, effort: 'max' },
  { regex: /(?:[_\-\s(]|^)high(?:[\s_-]?effort)?(?:\)|$)/i, effort: 'high' },
  { regex: /(?:[_\-\s(]|^)medium(?:[\s_-]?effort)?(?:\)|$)/i, effort: 'medium' },
  { regex: /(?:[_\-\s(]|^)low(?:[\s_-]?effort)?(?:\)|$)/i, effort: 'low' },
  { regex: /(?:[_\-\s(]|^)none(?:[\s_-]?effort)?(?:\)|$)/i, effort: 'none' },
];

export function extractEffort(rawLabel: string, explicitEffort?: string | null): {
  baseLabel: string;
  effort: EffortLevel;
} {
  let effort: EffortLevel = 'unknown';
  if (explicitEffort) {
    const clean = explicitEffort.trim().toLowerCase();
    if (clean === 'none' || clean === 'low' || clean === 'medium' || clean === 'high' || clean === 'xhigh' || clean === 'max') {
      effort = clean;
    }
  }

  let base = rawLabel.trim();
  // Strip trailing parenthetical or suffix effort markers
  const suffixMatch = base.match(/^(.*?)(?:[_\-\s]+|\s*\()(xhigh|extra[\s_-]?high|high|medium|low|max|none|unknown)(?:\s*effort)?\)?$/i);
  if (suffixMatch && suffixMatch[1] && suffixMatch[2]) {
    const token = suffixMatch[2].toLowerCase().replace(/[\s_-]/g, '');
    const parsedEffort: EffortLevel =
      token === 'extrahigh' || token === 'xhigh'
        ? 'xhigh'
        : token === 'high' || token === 'medium' || token === 'low' || token === 'max' || token === 'none' || token === 'unknown'
          ? token
          : 'unknown';
    if (effort === 'unknown') effort = parsedEffort;
    base = suffixMatch[1].trim();
  } else if (effort === 'unknown') {
    for (const pat of EFFORT_PATTERNS) {
      if (pat.regex.test(base)) {
        effort = pat.effort;
        break;
      }
    }
  }

  return { baseLabel: base, effort };
}

function normalizeLookupKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/^[a-z0-9_-]+\//, '') // remove provider prefix for alias comparison
    .replace(/\(\d{4}-\d{2}-\d{2}\)/g, '')
    .replace(/[-_](?:202\d[-_]?\d{2}[-_]?\d{2})$/, '') // keep date-versioned fallback check separate
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

const EXACT_ALIAS_MAP = new Map<string, CanonicalModelDef>();
for (const def of CANONICAL_MODELS) {
  EXACT_ALIAS_MAP.set(normalizeLookupKey(def.canonicalId), def);
  EXACT_ALIAS_MAP.set(normalizeLookupKey(def.displayName), def);
  for (const alias of def.aliases) {
    EXACT_ALIAS_MAP.set(normalizeLookupKey(alias), def);
  }
}

export function inferLabFromLabel(label: string, labHint?: string): string {
  if (labHint && labHint.trim() && labHint.trim().toLowerCase() !== 'unknown') {
    const l = labHint.trim();
    if (/anthropic/i.test(l)) return 'Anthropic';
    if (/openai/i.test(l)) return 'OpenAI';
    if (/google|deepmind/i.test(l)) return 'Google DeepMind';
    if (/deepseek/i.test(l)) return 'DeepSeek';
    if (/x\.?ai/i.test(l)) return 'xAI';
    if (/meta/i.test(l)) return 'Meta';
    if (/alibaba|qwen/i.test(l)) return 'Alibaba';
    if (/mistral/i.test(l)) return 'Mistral';
    return l;
  }
  const lower = label.toLowerCase();
  if (lower.includes('claude') || lower.includes('anthropic')) return 'Anthropic';
  if (lower.includes('gpt') || lower.includes('openai') || /^o[134](?:\b|-)/.test(lower)) return 'OpenAI';
  if (lower.includes('gemini') || lower.includes('google')) return 'Google DeepMind';
  if (lower.includes('deepseek')) return 'DeepSeek';
  if (lower.includes('grok')) return 'xAI';
  if (lower.includes('qwen')) return 'Alibaba';
  if (lower.includes('llama') || lower.includes('muse')) return 'Meta';
  if (lower.includes('mistral')) return 'Mistral';
  return 'Unknown';
}

function tokenJaccard(a: string, b: string): number {
  const tokA = new Set(a.split(/[-_\s./]+/).filter(Boolean));
  const tokB = new Set(b.split(/[-_\s./]+/).filter(Boolean));
  if (tokA.size === 0 || tokB.size === 0) return 0;
  let inter = 0;
  for (const t of tokA) {
    if (tokB.has(t)) inter++;
  }
  return inter / (tokA.size + tokB.size - inter);
}

/**
 * Resolves a raw benchmark model string into a canonical identity + effort.
 * IMPORTANT: Never auto-merges fuzzy matches or differing release numbers.
 * Unmatched labels return `canonicalId: null` with optional `suggestedCanonicalId`
 * so `conclave radar --unresolved` surfaces them transparently.
 */
export function resolveModelIdentity(
  rawLabel: string,
  options: { explicitEffort?: string | null; labHint?: string } = {},
): ResolvedIdentity {
  const { baseLabel, effort } = extractEffort(rawLabel, options.explicitEffort);

  // Check exact match including dated suffix first (preserve distinct dated revisions unless base matches)
  const rawNormalized = baseLabel
    .toLowerCase()
    .replace(/^[a-z0-9_-]+\//, '')
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  const exactDirect = EXACT_ALIAS_MAP.get(rawNormalized);
  if (exactDirect) {
    return {
      canonicalId: exactDirect.canonicalId,
      displayName: exactDirect.displayName,
      lab: exactDirect.lab,
      release: exactDirect.release,
      effort,
      exactMatch: true,
      suggestedCanonicalId: null,
      similarity: 1,
    };
  }

  // Also check version-dot-to-dash equivalence strictly when release digits match
  const normalizedWithoutDate = normalizeLookupKey(baseLabel);
  const exactNorm = EXACT_ALIAS_MAP.get(normalizedWithoutDate);
  if (exactNorm) {
    // Only accept date-stripped match if the raw label explicitly had a YYYY-MM-DD date suffix
    // and no conflicting variant tag (like -mini, -fast, -preview, -lite, -turbo).
    const hasVariantModifier = /\b(mini|nano|lite|flash|fast|turbo|preview|thinking|distill|gguf|quant)\b/i.test(baseLabel);
    const hasDateSuffix = /[-_](?:202\d[-_]?\d{2}[-_]?\d{2})$/.test(baseLabel);
    if (hasDateSuffix && !hasVariantModifier) {
      return {
        canonicalId: exactNorm.canonicalId,
        displayName: exactNorm.displayName,
        lab: exactNorm.lab,
        release: exactNorm.release,
        effort,
        exactMatch: true,
        suggestedCanonicalId: null,
        similarity: 1,
      };
    }
  }

  const derived = deriveStructuralIdentity(rawNormalized);
  if (derived) {
    return {
      canonicalId: derived.canonicalId,
      displayName: derived.displayName,
      lab: derived.lab,
      release: derived.release,
      effort,
      exactMatch: true,
      suggestedCanonicalId: null,
      similarity: 1,
    };
  }

  // Compute fuzzy suggestion ONLY (never auto-merged!)
  let bestDef: CanonicalModelDef | null = null;
  let bestSim = 0;
  for (const def of CANONICAL_MODELS) {
    const sim = tokenJaccard(rawNormalized, normalizeLookupKey(def.displayName));
    if (sim > bestSim) {
      bestSim = sim;
      bestDef = def;
    }
  }

  const lab = inferLabFromLabel(baseLabel, options.labHint);
  return {
    canonicalId: null,
    displayName: baseLabel,
    lab,
    release: rawNormalized,
    effort,
    exactMatch: false,
    suggestedCanonicalId: bestSim >= 0.45 && bestDef ? bestDef.canonicalId : null,
    similarity: Number(bestSim.toFixed(3)),
  };
}

export function makeProfileKey(canonicalModelId: string, effort: EffortLevel): string {
  return `${canonicalModelId}@${effort}`;
}
