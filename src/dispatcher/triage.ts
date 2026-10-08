/**
 * Triage: sets a new ticket's size and risk, asking Laya (the local decision model) when it is
 * configured. The rules always run, so their answer is logged and used whenever Laya is down or
 * not authoritative. With `local.laya.authoritative` on, Laya's answers decide while it is up.
 */

import type { GenesisConfig, LayaConfig, LayaThresholds } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import { LocalSystemOneProvider, type LayaDecider } from '../providers/local-systemone.js';
import { createModelClient } from '../providers/client-factory.js';
import { ProviderError } from '../providers/types.js';
import { buildLayaReport } from '../commands/laya.js';
import { createLayaFallbackFor, type LayaFallbackGuard } from './fallback.js';
import { checkLiveGate, DEFAULT_LIVE_MIN_AGREEMENT, DEFAULT_LIVE_MIN_SAMPLES } from './live-gate.js';
import { RuleClassifier, type IssueClassification, type IssueClassifier } from './classify.js';
import {
  CloudShadowDecider,
  defaultShadowDbPath,
  ShadowStore,
  type CloudAnswer,
  type CloudDecider,
  type LiveSink,
  type ShadowRow,
  type ShadowSink,
} from './shadow.js';

export type LayaReading =
  | {
      status: 'answered';
      difficulty: { score: number; probability: number };
      risk: { probability: number };
    }
  | { status: 'unavailable'; reason: string }
  | { status: 'not_configured' };

export interface TriageResult {
  size: IssueClassification['size'];
  risky: boolean;
  decidedBy: 'laya' | 'rules' | 'cloud';
  rules: { size: IssueClassification['size']; risky: boolean };
  laya: LayaReading;
}

export interface TriageOptions {
  classifier: IssueClassifier;
  laya?: { decider: LayaDecider; settings: LayaConfig };
  shadow?: { cloud: CloudDecider; sink: ShadowSink };
  /** Live mode: Laya's answer decides, the cloud is the fallback, and each decision is logged. */
  live?: { cloud: CloudDecider; log: LiveSink };
}

interface TimedCloud {
  answer?: CloudAnswer;
  latencyMs: number;
}

export type TriageFn = (issue: GitHubIssue) => Promise<TriageResult>;

function ticketText(issue: GitHubIssue): string {
  return `Ticket: ${issue.title}\n\n${issue.body}`;
}

export function sizeFromDifficulty(score: number, thresholds: LayaThresholds): IssueClassification['size'] {
  if (score < thresholds.small_below) return 'small';
  if (score >= thresholds.large_at_or_above) return 'large';
  return 'normal';
}

export async function triageIssue(issue: GitHubIssue, options: TriageOptions): Promise<TriageResult> {
  const rules = options.classifier.classify(issue);
  const ruleAnswer = { size: rules.size, risky: rules.risky };

  if (!options.laya) {
    return { ...ruleAnswer, decidedBy: 'rules', rules: ruleAnswer, laya: { status: 'not_configured' } };
  }

  const { decider, settings } = options.laya;
  const cloudRun = options.shadow && !options.live ? askCloud(options.shadow.cloud, ticketText(issue)) : undefined;
  const layaStart = performance.now();
  let laya: LayaReading;
  try {
    const [difficulty, risk] = await Promise.all([
      decider.decide({
        kind: 'score',
        question: `How hard is this change to make, from 0 (trivial) to 1 (very hard)? ${ticketText(issue)}`,
      }),
      decider.decide({
        kind: 'noul',
        question: `Does this change touch authentication, payments, data migrations or deleting data? ${ticketText(issue)}`,
      }),
    ]);
    if (difficulty.kind !== 'score' || risk.kind !== 'noul') {
      throw new ProviderError('ProviderError', 'Laya answered the wrong question kind');
    }
    laya = {
      status: 'answered',
      difficulty: { score: difficulty.score, probability: difficulty.probability },
      risk: { probability: risk.probability },
    };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    laya = { status: 'unavailable', reason: error.message };
  }
  const layaLatencyMs = performance.now() - layaStart;

  if (options.live) {
    return liveOutcome(issue, laya, ruleAnswer, settings, options.live);
  }

  const outcome: TriageResult =
    laya.status === 'answered' && settings.authoritative
      ? {
          size: sizeFromDifficulty(laya.difficulty.score, settings.thresholds),
          risky: laya.risk.probability >= settings.thresholds.risk_at_or_above,
          decidedBy: 'laya',
          rules: ruleAnswer,
          laya,
        }
      : { ...ruleAnswer, decidedBy: 'rules', rules: ruleAnswer, laya };

  if (options.shadow && cloudRun) {
    const sink = options.shadow.sink;
    void cloudRun.then((cloud) => {
      saveShadowRow(sink, shadowRow(issue, laya, layaLatencyMs, settings, cloud));
    });
  }
  return outcome;
}

async function liveOutcome(
  issue: GitHubIssue,
  laya: LayaReading,
  ruleAnswer: TriageResult['rules'],
  settings: LayaConfig,
  live: NonNullable<TriageOptions['live']>,
): Promise<TriageResult> {
  const record = (result: TriageResult, reason: string | null): TriageResult => {
    try {
      live.log.saveLive({
        ticketId: issue.number,
        decidedBy: result.decidedBy,
        source: reason === null ? 'laya' : 'cloud-fallback',
        fallback: reason !== null,
        reason,
        size: result.size,
        risky: result.risky,
      });
    } catch (error) {
      console.warn(`Laya live: could not save the decision (${error instanceof Error ? error.message : String(error)})`);
    }
    return result;
  };

  if (laya.status === 'answered') {
    return record(
      {
        size: sizeFromDifficulty(laya.difficulty.score, settings.thresholds),
        risky: laya.risk.probability >= settings.thresholds.risk_at_or_above,
        decidedBy: 'laya',
        rules: ruleAnswer,
        laya,
      },
      null,
    );
  }

  const reason = laya.status === 'unavailable' ? laya.reason : 'Laya is not configured';
  if (settings.fallback?.enabled === false) {
    throw new ProviderError('ProviderError', `Laya is unavailable and local.laya.fallback.enabled is false: ${reason}`);
  }
  try {
    const cloud = await live.cloud.decide(ticketText(issue));
    return record(
      {
        size: sizeFromDifficulty(cloud.score, settings.thresholds),
        risky: cloud.risky,
        decidedBy: 'cloud',
        rules: ruleAnswer,
        laya,
      },
      reason,
    );
  } catch (error) {
    const cloudError = error instanceof Error ? error.message : String(error);
    console.warn(`Laya live: cloud fallback failed (${cloudError}); the rules decide`);
    return record(
      { ...ruleAnswer, decidedBy: 'rules', rules: ruleAnswer, laya },
      `${reason}; cloud failed: ${cloudError}`,
    );
  }
}

/** Never rejects: a failed cloud call is recorded as missing rather than failing triage. */
async function askCloud(cloud: CloudDecider, ticket: string): Promise<TimedCloud> {
  const start = performance.now();
  try {
    const answer = await cloud.decide(ticket);
    return { answer, latencyMs: performance.now() - start };
  } catch (error) {
    console.warn(`Laya shadow: cloud call missing (${error instanceof Error ? error.message : String(error)})`);
    return { latencyMs: performance.now() - start };
  }
}

function shadowRow(
  issue: GitHubIssue,
  laya: LayaReading,
  layaLatencyMs: number,
  settings: LayaConfig,
  cloud: TimedCloud,
): ShadowRow {
  const layaSize = laya.status === 'answered' ? sizeFromDifficulty(laya.difficulty.score, settings.thresholds) : null;
  const layaRisky =
    laya.status === 'answered' ? laya.risk.probability >= settings.thresholds.risk_at_or_above : null;
  const cloudSize = cloud.answer ? sizeFromDifficulty(cloud.answer.score, settings.thresholds) : null;
  const cloudRisky = cloud.answer ? cloud.answer.risky : null;
  const agreed =
    layaSize !== null && cloudSize !== null ? layaSize === cloudSize && layaRisky === cloudRisky : null;
  return {
    ticketId: issue.number,
    layaSize,
    layaRisky,
    layaLatencyMs,
    cloudSize,
    cloudRisky,
    cloudLatencyMs: cloud.latencyMs,
    cloudStatus: cloud.answer ? 'answered' : 'missing',
    agreed,
  };
}

function saveShadowRow(sink: ShadowSink, row: ShadowRow): void {
  try {
    sink.save(row);
  } catch (error) {
    console.warn(`Laya shadow: could not save the row (${error instanceof Error ? error.message : String(error)})`);
  }
}

export interface CreateTriageOptions {
  /** Where shadow rows are saved when `local.laya.shadow` is on. */
  shadowDbPath?: string;
  /** Guards the Laya decider with the Ollama probe; build one per process and share it with routing and pass/fail. */
  fallback?: LayaFallbackGuard;
}

/** Triage from the shipped config: Laya is asked when `local.laya` is set up. */
export function createTriage(config: GenesisConfig, options: CreateTriageOptions = {}): TriageFn {
  const classifier = new RuleClassifier(
    config.dispatcher.rules ?? { risk_keywords: [], risk_labels: [], small_keywords: [] },
  );
  const layaSettings = config.local.laya;
  const guard = options.fallback ?? createLayaFallbackFor(config);
  const laya = layaSettings
    ? { decider: guard.wrap(new LocalSystemOneProvider(layaSettings)), settings: layaSettings }
    : undefined;
  const dbPath = options.shadowDbPath ?? defaultShadowDbPath();
  const live = layaSettings?.triage_mode === 'live' ? openLive(config, layaSettings, dbPath) : undefined;
  const shadow = layaSettings?.shadow === true && !live ? openShadow(config, layaSettings, dbPath) : undefined;
  return (issue) => triageIssue(issue, { classifier, laya, shadow, live });
}

/**
 * Live triage, if the gate still holds. Config can be edited by hand or in the config panel, so the gate is
 * checked here too; when it fails, triage stays in shadow mode. The cloud decider is always built: it is the fallback.
 */
function openLive(config: GenesisConfig, settings: LayaConfig, dbPath: string): TriageOptions['live'] | undefined {
  let store: ShadowStore;
  try {
    store = new ShadowStore(dbPath);
  } catch (error) {
    console.warn(`Laya triage stays in shadow mode: cannot open ${dbPath} (${error instanceof Error ? error.message : String(error)})`);
    return undefined;
  }
  const gate = checkLiveGate(buildLayaReport(store.rows()), {
    min_agreement: settings.live_min_agreement ?? DEFAULT_LIVE_MIN_AGREEMENT,
    min_samples: settings.live_min_samples ?? DEFAULT_LIVE_MIN_SAMPLES,
  });
  if (!gate.ok) {
    store.close();
    console.warn(`Laya triage stays in shadow mode: ${gate.message}`);
    return undefined;
  }
  const client = createModelClient('claude', config.compression);
  return { cloud: new CloudShadowDecider(client, config.models.sonnet.id, settings.timeout_ms), log: store };
}

function openShadow(
  config: GenesisConfig,
  settings: LayaConfig,
  dbPath: string,
): TriageOptions['shadow'] | undefined {
  let sink: ShadowStore;
  try {
    sink = new ShadowStore(dbPath);
  } catch (error) {
    console.warn(`Laya shadow mode is off: cannot open ${dbPath} (${error instanceof Error ? error.message : String(error)})`);
    return undefined;
  }
  const client = createModelClient('claude', config.compression);
  return {
    cloud: new CloudShadowDecider(client, config.models.sonnet.id, settings.timeout_ms),
    sink,
  };
}
