/**
 * Guardrails for edits made through the manager's console.
 *
 * The loader validates shape; these refuse edits that would break the plan's
 * hard rules (docs/model-routing-plan.md): Claude effort stays at or below
 * medium, Bronze never reaches Opus, model IDs live only in `models`, and the
 * weekly limit and 5-hour pause stay at the plan's values unless the owner
 * explicitly raises them. Pure functions over the raw document, with no Node
 * imports, so the client's fixture mode can run the same checks.
 */

/** Weekly allowance the plan gives the factory unless the owner raises it. */
export const PLAN_WEEKLY_LIMIT = 0.5;

/** Share of the 5-hour window at which the plan pauses Claude work. */
export const PLAN_FIVE_HOUR_PAUSE = 0.8;

/** Highest weekly limit the plan offers at all (the top raise option). */
export const MAX_WEEKLY_LIMIT = 0.99;

const EFFORT_RANK: Record<string, number> = {
  minimal: 0,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 5,
};
const MAX_EFFORT_RANK = EFFORT_RANK.medium!;

/** A refused edit: where it is and why. */
export interface GuardrailViolation {
  path: string;
  message: string;
}

export interface GuardrailOptions {
  /** The owner explicitly raised the weekly limit or 5-hour pause above the plan's value. */
  explicitRaise?: boolean;
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Every `{ model, effort }` assignment in the document, with its path. */
function assignments(doc: Obj): { path: string; value: Obj }[] {
  const out: { path: string; value: Obj }[] = [];
  const roles = isObj(doc.roles) ? doc.roles : {};
  for (const [name, value] of Object.entries(roles)) {
    if (isObj(value)) out.push({ path: `roles.${name}`, value });
  }
  if (Array.isArray(doc.escalation)) {
    doc.escalation.forEach((step, index) => {
      if (isObj(step)) out.push({ path: `escalation.${index}`, value: step });
    });
  }
  const tiers = isObj(doc.tiers) ? doc.tiers : {};
  for (const [tier, override] of Object.entries(tiers)) {
    if (!isObj(override)) continue;
    for (const slot of ['critic', 'reviewer']) {
      const value = override[slot];
      if (isObj(value)) out.push({ path: `tiers.${tier}.${slot}`, value });
    }
  }
  return out;
}

/** Model keys whose definition is an Opus model (the key itself, or an id containing "opus"). */
function opusKeys(doc: Obj): Set<string> {
  const keys = new Set<string>(['opus']);
  if (isObj(doc.models)) {
    for (const [key, def] of Object.entries(doc.models)) {
      if (isObj(def) && typeof def.id === 'string' && /opus/i.test(def.id)) keys.add(key);
    }
  }
  return keys;
}

/** Does this value look like a provider model ID rather than a models-section key? */
function looksLikeModelId(value: string, doc: Obj): boolean {
  if (isObj(doc.models)) {
    if (value in doc.models) return false;
    for (const def of Object.values(doc.models)) {
      if (isObj(def) && def.id === value) return true;
    }
  }
  return /[-:/.]/.test(value) && /\d/.test(value);
}

/** The model references in the document: every field that must name a `models` key. */
function modelRefs(doc: Obj): { path: string; value: string }[] {
  const out: { path: string; value: string }[] = [];
  for (const { path, value } of assignments(doc)) {
    if (typeof value.model === 'string') out.push({ path: `${path}.model`, value: value.model });
  }
  const tiers = isObj(doc.tiers) ? doc.tiers : {};
  for (const [tier, override] of Object.entries(tiers)) {
    if (!isObj(override)) continue;
    for (const slot of ['max_rung', 'start_rung']) {
      const value = override[slot];
      if (typeof value === 'string') out.push({ path: `tiers.${tier}.${slot}`, value });
    }
  }
  return out;
}

/** Does the tier's ladder reach a model in `targets`? Mirrors the ladder's max_rung rule. */
function tierReaches(doc: Obj, tier: Obj, targets: Set<string>): string | null {
  const escalation = Array.isArray(doc.escalation) ? doc.escalation : [];
  const rungs = escalation.map((step) => (isObj(step) && typeof step.model === 'string' ? step.model : null));
  const maxRung = typeof tier.max_rung === 'string' ? tier.max_rung : null;
  const startRung = typeof tier.start_rung === 'string' ? tier.start_rung : null;

  if (startRung && targets.has(startRung)) return 'it starts on an Opus rung';
  if (maxRung && targets.has(maxRung)) return 'its highest rung is Opus';
  // Rungs after the last rung holding max_rung are cut off; with no max_rung nothing is.
  let lastAllowed = rungs.length - 1;
  if (maxRung) {
    const at = rungs.lastIndexOf(maxRung);
    if (at !== -1) lastAllowed = at;
  }
  for (let i = 0; i <= lastAllowed; i += 1) {
    const model = rungs[i];
    if (model && targets.has(model)) return 'its escalation ladder climbs to Opus';
  }
  return null;
}

/** Check a candidate config document against the plan's hard rules. Empty means allowed. */
export function checkGuardrails(doc: unknown, options: GuardrailOptions = {}): GuardrailViolation[] {
  if (!isObj(doc)) return [];
  const out: GuardrailViolation[] = [];

  // 1. Claude effort never above medium (plan principle 3). Refused, not silently clamped.
  for (const { path, value } of assignments(doc)) {
    const effort = value.effort;
    if (typeof effort === 'string' && (EFFORT_RANK[effort] ?? 0) > MAX_EFFORT_RANK) {
      out.push({
        path: `${path}.effort`,
        message: `effort "${effort}" is above medium; the plan caps Claude effort at medium`,
      });
    }
  }
  const cap = isObj(doc.limits) ? doc.limits.claude_max_effort : undefined;
  if (typeof cap === 'string' && (EFFORT_RANK[cap] ?? 0) > MAX_EFFORT_RANK) {
    out.push({
      path: 'limits.claude_max_effort',
      message: `the effort cap "${cap}" is above medium; the plan fixes it at medium or lower`,
    });
  }

  // 2. Bronze never reaches Opus (plan "Factory tiers").
  const tiers = isObj(doc.tiers) ? doc.tiers : {};
  const bronze = tiers.bronze;
  if (isObj(bronze)) {
    const opus = opusKeys(doc);
    const reason = tierReaches(doc, bronze, opus);
    if (reason) {
      out.push({
        path: 'tiers.bronze.max_rung',
        message: `Bronze never uses Opus, but ${reason}; set Bronze's highest rung below Opus`,
      });
    }
    for (const slot of ['critic', 'reviewer']) {
      const value = bronze[slot];
      if (isObj(value) && typeof value.model === 'string' && opus.has(value.model)) {
        out.push({
          path: `tiers.bronze.${slot}.model`,
          message: 'Bronze never uses Opus; pick a cheaper model for this role',
        });
      }
    }
  }

  // 3. Model IDs live only in the `models` section; everything else uses its keys.
  for (const { path, value } of modelRefs(doc)) {
    if (looksLikeModelId(value, doc)) {
      out.push({
        path,
        message: `"${value}" is a model ID; model IDs belong only in the models section, so use a models key here`,
      });
    }
  }

  // 4. Weekly limit and 5-hour pause stay at the plan's values without an explicit raise.
  const usage = isObj(doc.usage) ? doc.usage : {};
  const weekly = usage.weekly_limit_default;
  if (typeof weekly === 'number') {
    if (weekly > MAX_WEEKLY_LIMIT) {
      out.push({
        path: 'usage.weekly_limit_default',
        message: `${Math.round(weekly * 100)}% is above the highest limit the plan allows (${Math.round(MAX_WEEKLY_LIMIT * 100)}%)`,
      });
    } else if (weekly > PLAN_WEEKLY_LIMIT && !options.explicitRaise) {
      out.push({
        path: 'usage.weekly_limit_default',
        message: `the plan's weekly limit is ${Math.round(PLAN_WEEKLY_LIMIT * 100)}%; going above it needs an explicit raise`,
      });
    }
  }
  const pause = usage.five_hour_pause;
  if (typeof pause === 'number' && pause > PLAN_FIVE_HOUR_PAUSE && !options.explicitRaise) {
    out.push({
      path: 'usage.five_hour_pause',
      message: `the plan pauses Claude work at ${Math.round(PLAN_FIVE_HOUR_PAUSE * 100)}% of the 5-hour window; going above it needs an explicit raise`,
    });
  }
  if (Array.isArray(usage.raise_options)) {
    usage.raise_options.forEach((option, index) => {
      if (typeof option === 'number' && option > MAX_WEEKLY_LIMIT) {
        out.push({
          path: `usage.raise_options.${index}`,
          message: `${Math.round(option * 100)}% is above the highest limit the plan allows (${Math.round(MAX_WEEKLY_LIMIT * 100)}%)`,
        });
      }
    });
  }

  return out;
}
