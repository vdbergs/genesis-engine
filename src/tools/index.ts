/**
 * Worktree tool kit for workers: file tools and sandboxed commands.
 *
 * Workers on chat-level providers (Ollama, and adapters through src/providers/types.ts)
 * use these tools to act on an issue's worktree. Every path is resolved inside the
 * worktree root; absolute paths, `..` escapes, and symlinks pointing outside are rejected.
 *
 * run_command only executes allow-listed commands from config, with a timeout and
 * capped output. No shell interpolation, and no network commands.
 *
 * Results come back as plain text suitable for a tool-result message; errors are
 * reported as tool errors, not thrown.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import type { ToolDefinition, ToolCall } from '../providers/types.js';
import type { ToolsConfig } from '../config/types.js';

/** Error code for tool operations. */
export type ToolErrorCode = 'PathEscape' | 'NotFound' | 'SymlinkEscape' | 'CommandNotAllowed' | 'Timeout' | 'OutputTooLarge' | 'ExecutionFailed';

/** Tool operation failure. */
export class ToolError extends Error {
  readonly code: ToolErrorCode;

  constructor(code: ToolErrorCode, message: string) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
  }
}

/** Input for read_file tool. */
export interface ReadFileInput {
  path: string;
}

/** Input for write_file tool. */
export interface WriteFileInput {
  path: string;
  content: string;
}

/** Input for list_files tool. */
export interface ListFilesInput {
  path?: string;
}

/** Input for search tool. */
export interface SearchInput {
  pattern: string;
  is_regex?: boolean;
  glob?: string;
}

/** Input for run_command tool. */
export interface RunCommandInput {
  command: string;
  args?: string[];
}

/**
 * Validates that a target path is strictly inside the worktree root.
 * Rejects absolute paths, `..` escapes, and symlinks pointing outside.
 * '.' and '' are allowed as they refer to the worktree root itself.
 */
function validatePathInside(worktreeRoot: string, target: string): string {
  const resolvedRoot = path.resolve(worktreeRoot);
  const resolvedTarget = path.resolve(worktreeRoot, target);

  // Check if the resolved target is inside or at the root
  const relative = path.relative(resolvedRoot, resolvedTarget);
  // Allow empty string and '.' as they refer to the root itself
  if (relative !== '' && relative !== '.' && path.isAbsolute(relative)) {
    throw new ToolError('PathEscape', `Path "${target}" would escape the worktree.`);
  }
  if (relative !== '' && relative !== '.') {
    const segments = relative.split(path.sep);
    if (segments[0] === '..') {
      throw new ToolError('PathEscape', `Path "${target}" would escape the worktree.`);
    }
  }

  // On Windows, also check case-insensitive paths
  if (process.platform === 'win32') {
    const targetLower = resolvedTarget.toLowerCase();
    const rootLower = resolvedRoot.toLowerCase();
    if (targetLower !== rootLower && !targetLower.startsWith(rootLower + path.sep)) {
      throw new ToolError('PathEscape', `Path "${target}" would escape the worktree.`);
    }
  }

  // Symlinks and Windows junctions: compare where the path really lands on disk, not
  // its spelling. The nearest existing ancestor is resolved with realpath (which
  // follows every link and junction in the chain); the parts that don't exist yet
  // (write_file creating new files) can't be links, so they are appended as-is.
  const realRoot = realpathSync.native(resolvedRoot);
  let existing = resolvedTarget;
  const missing: string[] = [];
  // lstat, not exists: a dangling link must count as present, or write_file would
  // create its target wherever the link points.
  while (!lstatSync(existing, { throwIfNoEntry: false }) && existing !== path.dirname(existing)) {
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  let realExisting: string;
  try {
    realExisting = realpathSync.native(existing);
  } catch {
    throw new ToolError('SymlinkEscape', `Path "${target}" goes through a broken symlink or junction.`);
  }
  const realTarget = path.join(realExisting, ...missing);
  if (!isInside(realRoot, realTarget)) {
    throw new ToolError('SymlinkEscape', `Path "${target}" resolves outside the worktree through a symlink or junction.`);
  }

  return resolvedTarget;
}

/** True when `candidate` is `root` or below it (case-insensitive on Windows). */
function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  const norm = process.platform === 'win32' ? rel.toLowerCase() : rel;
  return norm === '' || (!path.isAbsolute(norm) && norm.split(path.sep)[0] !== '..');
}

/**
 * Truncates output to the configured max bytes, adding a note if truncated.
 */
function limitOutput(content: string, maxBytes: number): string {
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes <= maxBytes) {
    return content;
  }
  // Keep a little of the start and most of the end: a test run's failures and summary come
  // last, and cutting them off left workers fixing blind (2026-10-08).
  const head = Math.floor(maxBytes * 0.1);
  const keepTail = maxBytes - head;
  return `${content.slice(0, head)}\n\n[... ${bytes - maxBytes} bytes of output left out ...]\n\n${content.slice(-keepTail)}`;
}

/**
 * Handler for read_file tool: read a file from the worktree.
 */
export function handleReadFile(
  input: ReadFileInput,
  worktreeRoot: string,
  config: ToolsConfig,
): string {
  try {
    const target = validatePathInside(worktreeRoot, input.path);
    const content = readFileSync(target, 'utf8');
    return limitOutput(content, config.max_output_bytes);
  } catch (error) {
    if (error instanceof ToolError) {
      throw error;
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ToolError('NotFound', `File not found: "${input.path}"`);
    }
    throw new ToolError('ExecutionFailed', `Failed to read "${input.path}": ${String(error)}`);
  }
}

/**
 * Handler for write_file tool: write a file to the worktree.
 */
export function handleWriteFile(input: WriteFileInput, worktreeRoot: string): string {
  try {
    const target = validatePathInside(worktreeRoot, input.path);
    const dir = path.dirname(target);
    mkdirSync(dir, { recursive: true });
    writeFileSync(target, input.content, 'utf8');
    return `Written ${Buffer.byteLength(input.content, 'utf8')} bytes to "${input.path}"`;
  } catch (error) {
    if (error instanceof ToolError) {
      throw error;
    }
    throw new ToolError('ExecutionFailed', `Failed to write "${input.path}": ${String(error)}`);
  }
}

/**
 * Handler for list_files tool: list files in a directory within the worktree.
 */
export function handleListFiles(
  input: ListFilesInput,
  worktreeRoot: string,
  config: ToolsConfig,
): string {
  try {
    const targetPath = input.path ? input.path : '.';
    const target = validatePathInside(worktreeRoot, targetPath);
    const entries = readdirSync(target, { withFileTypes: true });
    const lines = entries.map((entry) => {
      const type = entry.isDirectory() ? '[DIR]' : '[FILE]';
      return `${type} ${entry.name}`;
    });
    const output = lines.join('\n');
    return limitOutput(output, config.max_output_bytes);
  } catch (error) {
    if (error instanceof ToolError) {
      throw error;
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      const dirPath = input.path ? input.path : '.';
      throw new ToolError('NotFound', `Directory not found: "${dirPath}"`);
    }
    throw new ToolError('ExecutionFailed', `Failed to list files: ${String(error)}`);
  }
}

/**
 * Handler for search tool: search for text or regex in files.
 * Optionally filters by glob pattern if provided.
 */
export function handleSearch(
  input: SearchInput,
  worktreeRoot: string,
  config: ToolsConfig,
): string {
  try {
    const isRegex = input.is_regex ?? false;
    const pattern = isRegex ? new RegExp(input.pattern) : input.pattern;
    const globPattern = input.glob;
    const results: string[] = [];

    // Simple glob matching (basic * and ** support)
    function matchesGlob(relPath: string, glob: string): boolean {
      // Normalize both paths to use forward slashes for comparison
      const normalizedPath = relPath.replace(/\\/g, '/');
      const normalizedGlob = glob.replace(/\\/g, '/');
      const parts = normalizedGlob.split('/');
      const pathParts = normalizedPath.split('/');
      let globIdx = 0;
      let pathIdx = 0;

      while (globIdx < parts.length && pathIdx < pathParts.length) {
        const globPart = parts[globIdx];
        if (globPart === '**') {
          if (globIdx === parts.length - 1) return true;
          const nextPattern = parts.slice(globIdx + 1).join('/');
          while (pathIdx <= pathParts.length) {
            if (matchesGlob(pathParts.slice(pathIdx).join('/'), nextPattern)) return true;
            pathIdx++;
          }
          return false;
        }
        const pathPart = pathParts[pathIdx];
        if (globPart === '*' || pathPart === globPart || globPart.includes('*')) {
          const regex = new RegExp(`^${globPart.replace(/\./g, '\\.').replace(/\*/g, '.*')}$`);
          if (!regex.test(pathPart)) return false;
        } else if (globPart !== pathPart) {
          return false;
        }
        globIdx++;
        pathIdx++;
      }
      return globIdx === parts.length && pathIdx === pathParts.length;
    }

    // Simple recursive file search
    function search(dir: string, maxDepth: number = 10): void {
      if (maxDepth <= 0) return;
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        // Skip common directories
        if (entry.isDirectory()) {
          if (!['node_modules', '.git', '.genesis', 'dist', 'build'].includes(entry.name)) {
            search(fullPath, maxDepth - 1);
          }
        } else if (entry.isFile()) {
          const relPath = path.relative(worktreeRoot, fullPath);
          if (globPattern && !matchesGlob(relPath, globPattern)) {
            continue;
          }
          try {
            const content = readFileSync(fullPath, 'utf8');
            const lines = content.split('\n');
            lines.forEach((line, index) => {
              const lineNum = index + 1;
              let matches = false;
              if (isRegex && pattern instanceof RegExp) {
                matches = pattern.test(line);
              } else {
                matches = line.includes(pattern as string);
              }
              if (matches) {
                results.push(`${relPath}:${lineNum}: ${line.slice(0, 100)}`);
              }
            });
          } catch {
            // Skip binary files or read errors
          }
        }
      }
    }

    search(worktreeRoot);
    const output = results.length > 0 ? results.join('\n') : 'No matches found.';
    return limitOutput(output, config.max_output_bytes);
  } catch (error) {
    if (error instanceof ToolError) {
      throw error;
    }
    throw new ToolError('ExecutionFailed', `Search failed: ${String(error)}`);
  }
}

/**
 * How to start npm without a shell. On Windows `npm` is a `.cmd` shim, and Node refuses
 * to spawn `.cmd` files without `shell: true`, which would hand the arguments to cmd.exe
 * (`&&`, `|`, `>` would run). Instead run npm's own entry point with this Node binary.
 */
export function npmInvocation(
  platform: NodeJS.Platform = process.platform,
  execPath: string = process.execPath,
  npmExecPath: string | null = process.env.npm_execpath ?? null,
): { command: string; prefix: string[] } {
  if (platform !== 'win32') {
    return { command: 'npm', prefix: [] };
  }
  const candidates = [
    npmExecPath && /npm-cli\.js$/i.test(npmExecPath) ? npmExecPath : undefined,
    path.join(path.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  const cli = candidates.find((c): c is string => !!c && existsSync(c));
  if (!cli) {
    throw new ToolError('ExecutionFailed', 'Could not find npm-cli.js next to Node; refusing to run npm through a shell.');
  }
  return { command: execPath, prefix: [cli] };
}

/**
 * Tools config for the final verify step: the verify command is always allowed, and it
 * gets `verify_timeout_ms` (the full suite takes minutes, other commands get 30 s).
 */
export function verifyToolsConfig(tools: ToolsConfig, command: string): ToolsConfig {
  return {
    ...tools,
    command_timeout_ms: Math.max(tools.command_timeout_ms, tools.verify_timeout_ms ?? 0),
    allowed_commands: tools.allowed_commands.includes(command) ? tools.allowed_commands : [...tools.allowed_commands, command],
  };
}

/** Script names in a folder's package.json; the four standard ones when it has none. */
export function packageScripts(dir: string): Set<string> {
  const scripts = new Set(['test', 'lint', 'typecheck', 'build']);
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    for (const name of Object.keys(pkg.scripts ?? {})) scripts.add(name);
  } catch {
    // No or unreadable package.json: the standard names only.
  }
  return scripts;
}

/** The program and arguments for an allow-listed command; throws ToolError when not allowed. */
function prepareRunCommand(input: RunCommandInput, worktreeRoot: string, config: ToolsConfig): { command: string; args: string[] } {
  if (!config.allowed_commands.includes(input.command)) {
    throw new ToolError(
      'CommandNotAllowed',
      `Command "${input.command}" is not in the allow-list. Allowed: ${config.allowed_commands.join(', ')}`,
    );
  }
  const args = input.args ?? [];
  // Translate npm script names to npm run commands. `--` keeps worker-supplied
  // arguments away from npm's own options (--prefix, --userconfig, --script-shell).
  // Any script in the worktree's package.json (verify, test:e2e:verify, ...) runs through
  // npm; spawning it as a program fails with ENOENT, which every worker round hit after #204.
  if (packageScripts(worktreeRoot).has(input.command)) {
    const npm = npmInvocation();
    return { command: npm.command, args: [...npm.prefix, 'run', input.command, ...(args.length ? ['--', ...args] : [])] };
  }
  return { command: input.command, args };
}

interface CommandOutcome {
  stdout: string;
  stderr: string;
  status: number | null;
  timedOut: boolean;
  error?: Error;
}

/** The tool result for a finished command, or a ToolError: the same rules for the sync and async runners. */
function interpretCommand(input: RunCommandInput, config: ToolsConfig, outcome: CommandOutcome): string {
  if (outcome.timedOut) {
    throw new ToolError('Timeout', `Command "${input.command}" timed out after ${config.command_timeout_ms}ms`);
  }
  if (outcome.error) {
    throw new ToolError('ExecutionFailed', `Command failed: ${outcome.error.message}`);
  }
  const output = outcome.stdout || '';
  // Warnings (stderr) first and the command's own output last, so a test run ends with its
  // failures and summary, which is the part a reader (and the tail kept below) needs.
  const combined = outcome.stderr ? `Stderr:\n${outcome.stderr}\n\nOutput:\n${output}` : output;
  if (outcome.status !== null && outcome.status !== 0) {
    // A failing command must not look like a pass: the worker's test step relies on this.
    const detail = limitOutput(combined, config.max_output_bytes);
    throw new ToolError('ExecutionFailed', `Command "${input.command}" exited with code ${outcome.status}:\n${detail}`);
  }
  return limitOutput(combined, config.max_output_bytes);
}

function asToolError(error: unknown): ToolError {
  return error instanceof ToolError ? error : new ToolError('ExecutionFailed', `Failed to run command: ${String(error)}`);
}

/**
 * Handler for run_command tool: run allow-listed commands with timeout and output limits.
 * Supports npm script names (test, lint, typecheck, build) by translating them to `npm run`.
 * Nothing ever runs through a shell, on any platform. Synchronous: only for short commands;
 * long ones (verify, browser tests) use {@link handleRunCommandAsync}, so `genesis run` keeps
 * serving every other ticket meanwhile.
 */
export function handleRunCommand(input: RunCommandInput, worktreeRoot: string, config: ToolsConfig): string {
  try {
    const { command, args } = prepareRunCommand(input, worktreeRoot, config);
    const result = spawnSync(command, args, {
      cwd: worktreeRoot,
      encoding: 'utf8',
      timeout: config.command_timeout_ms,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    const errno = result.error as NodeJS.ErrnoException | undefined;
    return interpretCommand(input, config, {
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      status: result.status,
      timedOut: errno?.code === 'ETIMEDOUT' || Boolean(result.signal),
      error: errno && errno.code !== 'ETIMEDOUT' ? errno : undefined,
    });
  } catch (error) {
    throw asToolError(error);
  }
}

/**
 * The same as {@link handleRunCommand}, without blocking: the command runs as a child process
 * while the event loop stays free. `genesis run` drives every ticket, agent session and tool
 * permission check in one process, so a synchronous 10-minute verify used to freeze all the
 * other tickets (owner's performance check, 2026-10-08).
 */
export function handleRunCommandAsync(input: RunCommandInput, worktreeRoot: string, config: ToolsConfig): Promise<string> {
  let prepared: { command: string; args: string[] };
  try {
    prepared = prepareRunCommand(input, worktreeRoot, config);
  } catch (error) {
    return Promise.reject(asToolError(error));
  }
  return new Promise<string>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const child = spawn(prepared.command, prepared.args, { cwd: worktreeRoot, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, config.command_timeout_ms);
    const finish = (outcome: CommandOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        resolve(interpretCommand(input, config, outcome));
      } catch (error) {
        reject(asToolError(error));
      }
    };
    child.on('error', (error) => finish({ stdout, stderr, status: null, timedOut, error }));
    child.on('close', (status) => finish({ stdout, stderr, status, timedOut }));
  });
}

/**
 * `npm run <script>` in `dir` without blocking, with the Headroom-bypassing ANTHROPIC_BASE_URL
 * removed from the env. Resolves `{ ok, output }` (never rejects); used by the flight's verify
 * and the inventory rebuild, which used to freeze `genesis run` while they ran.
 */
export function npmRunAsync(dir: string, script: string, timeoutMs: number): Promise<{ ok: boolean; output: string }> {
  const npm = npmInvocation();
  const env = { ...process.env };
  delete env.ANTHROPIC_BASE_URL;
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const child = spawn(npm.command, [...npm.prefix, 'run', script], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      output += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      output += chunk;
    });
    const timer = setTimeout(() => {
      output += `\nTimed out after ${timeoutMs}ms`;
      killTree(child.pid);
    }, timeoutMs);
    const finish = (ok: boolean, extra = ''): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, output: extra ? `${output}\n${extra}` : output });
    };
    child.on('error', (error) => finish(false, error.message));
    child.on('close', (status) => finish(status === 0));
  });
}

/** Kill a process and its children (npm spawns node, which spawns test workers). */
export function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

/** Handler type for tool calls. */
export type ToolHandler = (input: unknown, worktreeRoot: string, config: ToolsConfig) => string;

/**
 * Create tool definitions for the worker tool kit.
 */
export function createToolDefinitions(): ToolDefinition[] {
  return [
    {
      name: 'read_file',
      description: 'Read a file from the issue worktree. Path is relative to the worktree root.',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Path to the file, relative to the worktree root.',
          },
        },
        required: ['path'],
      },
    },
    {
      name: 'write_file',
      description: 'Write or create a file in the issue worktree. Path is relative to the worktree root.',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Path to the file, relative to the worktree root.',
          },
          content: {
            type: 'string',
            description: 'Content to write to the file.',
          },
        },
        required: ['path', 'content'],
      },
    },
    {
      name: 'list_files',
      description: 'List files and directories in a directory within the worktree.',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Directory path, relative to the worktree root. Defaults to the root.',
          },
        },
      },
    },
    {
      name: 'search',
      description: 'Search for text or regex patterns in files within the worktree.',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Text or regex pattern to search for.',
          },
          is_regex: {
            type: 'boolean',
            description: 'Whether pattern is a regex. Defaults to false (literal text).',
          },
          glob: {
            type: 'string',
            description: 'Optional glob pattern to limit search scope.',
          },
        },
        required: ['pattern'],
      },
    },
    {
      name: 'run_command',
      description: 'Run an allow-listed command in the worktree. No shell interpolation; commands must be allow-listed in config.',
      inputSchema: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'The command name (must be in the allow-list).',
          },
          args: {
            type: 'array',
            items: { type: 'string' },
            description: 'Command arguments.',
          },
        },
        required: ['command'],
      },
    },
  ];
}

/**
 * {@link executeTool} without blocking for run_command (the long one); the file tools are quick
 * and run as before.
 */
export async function executeToolAsync(call: ToolCall, worktreeRoot: string, config: ToolsConfig): Promise<string> {
  if (call.name === 'run_command') return handleRunCommandAsync(call.input as RunCommandInput, worktreeRoot, config);
  return executeTool(call, worktreeRoot, config);
}

/**
 * Execute a tool call, returning the result or throwing a ToolError.
 */
export function executeTool(
  call: ToolCall,
  worktreeRoot: string,
  config: ToolsConfig,
): string {
  const { name, input } = call;

  switch (name) {
    case 'read_file':
      return handleReadFile(input as ReadFileInput, worktreeRoot, config);
    case 'write_file':
      return handleWriteFile(input as WriteFileInput, worktreeRoot);
    case 'list_files':
      return handleListFiles(input as ListFilesInput, worktreeRoot, config);
    case 'search':
      return handleSearch(input as SearchInput, worktreeRoot, config);
    case 'run_command':
      return handleRunCommand(input as RunCommandInput, worktreeRoot, config);
    default:
      throw new ToolError('ExecutionFailed', `Unknown tool: "${name}"`);
  }
}
