/**
 * Agent SDK messages to staff log lines: what the staff board's terminal shows for a
 * Claude Code session. Pure, so it is tested with hand-built messages.
 */

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { StaffLineKind } from './index.js';

/** Most characters of a tool result kept; the end is cut, the start is usually what matters. */
export const MAX_OUTPUT_TEXT = 2000;
const MAX_TOOL_TEXT = 200;

interface Block {
  type?: string;
  text?: string;
  name?: string;
  input?: Record<string, unknown>;
  content?: unknown;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A path relative to the session's working directory when it is inside it. */
function shortPath(value: unknown, cwd?: string): string {
  if (typeof value !== 'string') return '';
  const path = value.replace(/\\/g, '/');
  if (cwd) {
    const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
    if (path.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return path.slice(root.length + 1);
  }
  return path;
}

/** One line for a tool call: `Bash: npm test`, `Edit: src/x.ts`, `Grep: "foo" in src`. */
export function toolLine(name: string, input: Record<string, unknown> = {}, cwd?: string): string {
  const str = (key: string): string => (typeof input[key] === 'string' ? (input[key] as string) : '');
  switch (name) {
    case 'Bash':
      return `Bash: ${cut(str('command').split(/\r?\n/)[0] ?? '', MAX_TOOL_TEXT)}`;
    case 'Read':
    case 'Write':
    case 'Edit':
      return `${name}: ${shortPath(input.file_path, cwd)}`;
    case 'Glob':
    case 'Grep': {
      const pattern = name === 'Grep' ? `"${str('pattern')}"` : str('pattern');
      const where = shortPath(input.path, cwd);
      return `${name}: ${cut(pattern, MAX_TOOL_TEXT)}${where ? ` in ${where}` : ''}`;
    }
    case 'Agent':
    case 'Task':
      return `Scout: ${cut(str('description') || str('prompt'), MAX_TOOL_TEXT)}`;
    default:
      return `${name}: ${cut(JSON.stringify(input) ?? '', 120)}`;
  }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return (content as Block[])
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
  }
  return '';
}

/**
 * The staff lines for one session message: assistant text → `say`, tool calls → `tool`,
 * tool results → `output`. System, result and stream messages give nothing, and so do a
 * scout's own messages (they carry `parent_tool_use_id`): the lead's `Scout:` line and the
 * scout's answer (a tool result) say what matters.
 */
export function staffLinesFromAgentMessage(message: SDKMessage, cwd?: string): Array<{ kind: StaffLineKind; text: string }> {
  if (message.type !== 'assistant' && message.type !== 'user') return [];
  if ((message as { parent_tool_use_id?: string | null }).parent_tool_use_id) return [];
  const content = (message.message as { content?: unknown }).content;
  if (!Array.isArray(content)) return [];
  const lines: Array<{ kind: StaffLineKind; text: string }> = [];
  for (const block of content as Block[]) {
    if (message.type === 'assistant') {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
        lines.push({ kind: 'say', text: block.text.trim() });
      } else if (block.type === 'tool_use' && typeof block.name === 'string') {
        lines.push({ kind: 'tool', text: toolLine(block.name, block.input, cwd) });
      }
    } else if (block.type === 'tool_result') {
      const text = resultText(block.content).trim();
      if (text !== '') lines.push({ kind: 'output', text: cut(text, MAX_OUTPUT_TEXT) });
    }
  }
  return lines;
}
