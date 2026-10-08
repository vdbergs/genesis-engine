/**
 * Switch-over: retire the seed factory (cubefarm) once the parity report says Genesis can take over (Phase 3).
 *
 * Retiring is gated on a green parity report no more than 7 days old (`npm run parity:retire` writes it).
 * It sets `scheduler.trigger` to `internal`, which hands run starts to the Genesis scheduler and leaves the
 * run loop's own settings (`interval_minutes`) alone. The original and retired config bytes are kept in
 * .state/cubefarm-backup.json so `restore` can put the config back exactly.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LocalBoard } from '../board/index.js';

export const MAX_REPORT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type GateResult = { ok: true } | { ok: false; message: string };

/** Refuses unless the saved parity report is present, green and no more than 7 days old. */
export function checkGate(reportPath: string, manifestPath: string, now: number): GateResult {
  const refuse = (message: string): GateResult => ({ ok: false, message });
  if (!existsSync(reportPath)) {
    return refuse(`No parity report at ${reportPath}. Run \`npm run parity:retire\` to produce one.`);
  }
  let report: { ok?: unknown; generatedAt?: unknown; manifestSha256?: unknown };
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8')) as typeof report;
  } catch {
    return refuse(`The parity report at ${reportPath} is not valid JSON. Run \`npm run parity:retire\` again.`);
  }
  if (report === null || typeof report !== 'object') {
    return refuse(`The parity report at ${reportPath} is not a report. Run \`npm run parity:retire\` again.`);
  }
  const manifestHash = existsSync(manifestPath) ? createHash('sha256').update(readFileSync(manifestPath)).digest('hex') : undefined;
  if (manifestHash === undefined || report.manifestSha256 !== manifestHash) {
    return refuse(`The parity report was not made from ${manifestPath}. Run \`npm run parity:retire\` again.`);
  }
  const generatedAt = typeof report.generatedAt === 'string' ? Date.parse(report.generatedAt) : Number.NaN;
  if (Number.isNaN(generatedAt)) {
    return refuse('The parity report has no valid generatedAt time. Run `npm run parity:retire` again.');
  }
  if (generatedAt > now) {
    return refuse('The parity report is dated in the future. Run `npm run parity:retire` again.');
  }
  if (now - generatedAt > MAX_REPORT_AGE_MS) {
    return refuse('The parity report is more than 7 days old. Run `npm run parity:retire` for a fresh one.');
  }
  if (report.ok !== true) {
    return refuse('The parity report is red: some seed-factory duties have no replacement yet. See `npm run parity:retire`.');
  }
  return { ok: true };
}

export interface PlannedChange {
  what: string;
  from: string;
  to: string;
}

export interface RetirementPlan {
  changes: PlannedChange[];
  /** Things outside this repo's config that the owner stops by hand. */
  manual: string[];
}

const TRIGGER_LINE = /^(\s+trigger:\s*)cubefarm(?=\s|$)/;

/** The config with the cubefarm trigger turned off, or null when it is not on. Only that line changes. */
function retiredConfig(configText: string): string | null {
  const lines = configText.split('\n');
  let inScheduler = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^scheduler:/.test(line)) inScheduler = true;
    else if (/^\S/.test(line) && !line.startsWith('#')) inScheduler = false;
    else if (inScheduler && TRIGGER_LINE.test(line)) {
      lines[i] = line.replace(TRIGGER_LINE, '$1internal');
      return lines.join('\n');
    }
  }
  return null;
}

/** The value of an explicit `scheduler.trigger` line, or undefined when the config does not set one. */
function configuredTrigger(configText: string): string | undefined {
  let inScheduler = false;
  for (const line of configText.split('\n')) {
    if (/^scheduler:/.test(line)) inScheduler = true;
    else if (/^\S/.test(line) && !line.startsWith('#')) inScheduler = false;
    else if (inScheduler) {
      const m = /^\s+trigger:\s*([^\s#]+)/.exec(line);
      if (m) return m[1];
    }
  }
  return undefined;
}

/** Exactly what retiring changes, for `--dry-run`. */
export function planRetirement(configText: string): RetirementPlan {
  return {
    changes: retiredConfig(configText) === null ? [] : [{ what: 'scheduler.trigger', from: 'cubefarm', to: 'internal' }],
    manual: [
      'Stop the cubefarm launcher (tools/start-cubefarm.ps1) and its gateway profile; they run outside this config.',
    ],
  };
}

interface Backup {
  createdAt: string;
  original: string;
  retired: string;
  ticket: number;
}

export interface SwitchoverPaths {
  configPath: string;
  reportPath: string;
  /** The parity manifest the report must have been made from. */
  manifestPath: string;
  backupPath: string;
}

export interface SwitchoverOptions extends SwitchoverPaths {
  /** A getter lets the caller open the board only when a command needs it (never for a dry run). */
  board: LocalBoard | (() => LocalBoard);
  now: number;
}

export interface SwitchoverResult {
  code: number;
  message: string;
}

function readBackup(path: string): Backup | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Backup) : undefined;
}

function describePlan(plan: RetirementPlan): string {
  const changes = plan.changes.map((c) => `  ${c.what}: ${c.from} -> ${c.to}`);
  return [...changes, ...plan.manual.map((m) => `  by hand: ${m}`)].join('\n');
}

const boardOf = (board: LocalBoard | (() => LocalBoard)): LocalBoard => (typeof board === 'function' ? board() : board);

export function retire(options: SwitchoverOptions & { dryRun?: boolean }): SwitchoverResult {
  const { configPath, reportPath, manifestPath, backupPath, now } = options;
  const gate = checkGate(reportPath, manifestPath, now);
  if (!gate.ok) return { code: 1, message: `switchover: refusing to retire cubefarm. ${gate.message}` };

  const original = readFileSync(configPath, 'utf8');
  const retired = retiredConfig(original);
  if (retired === null) {
    const trigger = configuredTrigger(original);
    if (trigger === undefined) {
      return {
        code: 1,
        message: 'switchover: scheduler.trigger is not set, so it defaults to cubefarm. Set `trigger: cubefarm` under `scheduler:` in the config and run this again.',
      };
    }
    return {
      code: 0,
      message: existsSync(backupPath)
        ? 'switchover: cubefarm is already retired; nothing to change.'
        : `switchover: scheduler.trigger is ${trigger}, not cubefarm; nothing to retire.`,
    };
  }
  const plan = planRetirement(original);
  if (options.dryRun) return { code: 0, message: `switchover (dry run): retiring cubefarm would change:\n${describePlan(plan)}` };

  // All or nothing: the backup and config go first, and a failed board write undoes both.
  const backupFile: Backup = { createdAt: new Date(now).toISOString(), original, retired, ticket: 0 };
  let ticketNumber: number | undefined;
  let board: LocalBoard | undefined;
  try {
    board = boardOf(options.board);
    mkdirSync(dirname(backupPath), { recursive: true });
    writeFileSync(backupPath, JSON.stringify(backupFile, null, 2));
    writeFileSync(configPath, retired);
    const ticket = board.addTicket({
      title: 'Retire cubefarm',
      body: `cubefarm was retired on ${backupFile.createdAt}.\n\n${describePlan(plan)}\n\nRestore with \`genesis switchover restore\`.`,
      labels: ['switchover'],
      source: 'switchover',
      state: 'closed',
    });
    ticketNumber = ticket.number;
    writeFileSync(backupPath, JSON.stringify({ ...backupFile, ticket: ticket.number }, null, 2));
  } catch (error) {
    if (board && ticketNumber !== undefined) {
      try {
        board.addComment(ticketNumber, 'genesis', 'Retirement rolled back: the config is as it was and cubefarm is still on.');
      } catch {
        // The rollback below matters more than the note.
      }
    }
    writeFileSync(configPath, original);
    rmSync(backupPath, { force: true });
    return {
      code: 1,
      message: `switchover: retiring failed, nothing changed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  return { code: 0, message: `switchover: cubefarm retired.\n${describePlan(plan)}` };
}

export function restore(options: SwitchoverOptions & { force?: boolean }): SwitchoverResult {
  const { configPath, backupPath } = options;
  const backup = readBackup(backupPath);
  if (!backup) return { code: 1, message: 'switchover: nothing to restore; no retirement backup was found.' };

  if (readFileSync(configPath, 'utf8') !== backup.retired && !options.force) {
    return {
      code: 1,
      message: 'switchover: the config changed after cubefarm was retired; restoring would overwrite those edits. Use --force to restore anyway.',
    };
  }
  writeFileSync(configPath, backup.original);
  let note = '';
  try {
    if (backup.ticket > 0) boardOf(options.board).addComment(backup.ticket, 'genesis', 'Restored: cubefarm is back on, the config is as it was before retirement.');
  } catch (error) {
    note = `\nswitchover: the board note failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  rmSync(backupPath, { force: true });
  return { code: 0, message: `switchover: cubefarm restored; the config is as it was.${note}` };
}
