/**
 * Approval policy: match an action against the configured rules.
 *
 * Precedence is deny, then ask, then allow; an action no rule matches is ask.
 * Patterns are globs on the action's subject (`*` any text, `**` also crosses
 * slashes in paths, `?` one character). Shell commands are split on chain
 * operators and every segment must pass; the strictest segment wins, and a
 * command with substitution or redirection can never be plain allow.
 */

import { isAbsolute, relative, resolve } from 'node:path';
import type {
  ApprovalAction,
  ApprovalLevel,
  ApprovalRule,
  ApprovalsConfig,
  PolicyDecision,
} from './types.js';

const LEVELS: readonly ApprovalLevel[] = ['deny', 'ask', 'allow'];
const SEVERITY: Record<ApprovalLevel, number> = { allow: 0, ask: 1, deny: 2 };

/** Placeholder in a command pattern that expands to each `tools.allowed_commands` entry. */
export const ALLOWED_COMMAND_TOKEN = '{allowed_command}';

/** Split a shell command into the commands it chains together. */
export function splitCommand(command: string): string[] {
  return command
    .split(/&&|\|\||[;|&\n\r]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** True when a command can run something the pattern never saw. */
function hasHiddenExecution(command: string): boolean {
  return /\$\(|`|[<>]/.test(command);
}

/** Turn a glob into a regex. In path kinds `*` stops at a slash. */
export function globToRegExp(pattern: string, pathLike: boolean): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += pathLike ? '[^/]*' : '.*';
      }
    } else if (ch === '?') {
      out += pathLike ? '[^/]' : '.';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`, 'i');
}

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

/** `inside:<relative path>` for paths in the worktree, `outside:<absolute path>` otherwise. */
export function fileSubject(path: string, worktree: string): string {
  const abs = resolve(worktree, path);
  const rel = relative(resolve(worktree), abs);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    return `outside:${toPosix(abs)}`;
  }
  return `inside:${toPosix(rel)}`;
}

/** Normalise a branch reference: `refs/heads/main` and `origin/main` are both `main`. */
function normaliseRef(ref: string): string {
  return ref.replace(/^refs\/heads\//, '').replace(/^origin\//, '');
}

/** Describe an action as the (kind, subject) pair rules match on. */
export function subjectOf(action: ApprovalAction): { kind: string; subject: string } {
  switch (action.kind) {
    case 'file.edit':
    case 'file.delete':
      return { kind: action.kind, subject: fileSubject(action.path, action.worktree) };
    case 'command':
      return { kind: 'command', subject: action.command.trim() };
    case 'git':
      return {
        kind: 'git',
        subject: `${action.op} ${action.ref ? normaliseRef(action.ref) : ''}`.trim(),
      };
    case 'config':
      return { kind: 'config', subject: action.key };
    case 'usage':
      return { kind: 'usage', subject: action.op };
    case 'credential':
      return { kind: 'credential', subject: action.target };
    case 'network':
      return { kind: 'network', subject: action.target };
    case 'service':
      return { kind: 'service', subject: action.name };
    case 'agent':
      return { kind: 'agent', subject: action.op };
    case 'pr':
      return { kind: 'pr', subject: action.op };
    case 'disable':
      return { kind: 'disable', subject: action.target };
    default: {
      // Actions from newer callers still get a verdict (the default).
      const unknown = action as { kind?: unknown };
      return { kind: String(unknown.kind ?? 'unknown'), subject: '' };
    }
  }
}

interface CompiledRule {
  kind: string;
  match: string;
  regex: RegExp;
}

function expand(rule: ApprovalRule, allowedCommands: readonly string[]): string[] {
  if (!rule.match.includes(ALLOWED_COMMAND_TOKEN)) return [rule.match];
  return allowedCommands.map((cmd) => rule.match.split(ALLOWED_COMMAND_TOKEN).join(cmd));
}

/** A policy compiled from the config; reuse it for many evaluations. */
export class ApprovalPolicy {
  private readonly rules: Record<ApprovalLevel, CompiledRule[]>;

  /**
   * @param config the `approvals` section
   * @param allowedCommands `tools.allowed_commands`, expanded into `{allowed_command}` patterns
   */
  constructor(config: ApprovalsConfig, allowedCommands: readonly string[] = []) {
    this.rules = { allow: [], ask: [], deny: [] };
    for (const level of LEVELS) {
      for (const rule of config[level] ?? []) {
        const pathLike = rule.kind.startsWith('file.');
        for (const match of expand(rule, allowedCommands)) {
          this.rules[level].push({
            kind: rule.kind,
            match,
            regex: globToRegExp(match, pathLike),
          });
        }
      }
    }
  }

  /** Decide what to do with an action. */
  evaluate(action: ApprovalAction): PolicyDecision {
    const { kind, subject } = subjectOf(action);
    if (kind !== 'command') return this.evaluateSubject(kind, subject);

    const segments = splitCommand(subject);
    if (segments.length === 0) return this.evaluateSubject(kind, subject);

    let worst: PolicyDecision | undefined;
    for (const segment of segments) {
      let decision = this.evaluateSubject(kind, segment);
      if (decision.level === 'allow' && hasHiddenExecution(segment)) {
        decision = {
          ...decision,
          level: 'ask',
          rule: null,
          reason: `"${segment}" uses substitution or redirection, so it cannot be pre-approved`,
        };
      }
      if (!worst || SEVERITY[decision.level] > SEVERITY[worst.level]) worst = decision;
    }
    return { ...worst!, subject };
  }

  private evaluateSubject(kind: string, subject: string): PolicyDecision {
    for (const level of LEVELS) {
      for (const rule of this.rules[level]) {
        if (rule.kind === kind && rule.regex.test(subject)) {
          return {
            level,
            kind,
            subject,
            rule: { level, kind, match: rule.match },
            reason: `${level} by rule ${kind} "${rule.match}"`,
          };
        }
      }
    }
    return {
      level: 'ask',
      kind,
      subject,
      rule: null,
      reason: `no rule covers ${kind} "${subject}", so it needs the owner`,
    };
  }
}
