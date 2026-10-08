/**
 * Unit tests for the worktree tool kit.
 *
 * Tests run in a temporary directory and cover each tool, path escape attempts,
 * non-allow-listed commands, timeouts, and oversized output. No real repos or
 * network access.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, beforeEach } from 'vitest';
import {
  createToolDefinitions,
  executeTool,
  handleListFiles,
  handleReadFile,
  handleRunCommand,
  handleRunCommandAsync,
  handleSearch,
  handleWriteFile,
  npmInvocation,
  ToolError,
  packageScripts,
  verifyToolsConfig,
} from './index.js';
import type { ToolsConfig } from '../config/types.js';
import type { ToolCall } from '../providers/types.js';

interface TestFixture {
  worktreeRoot: string;
  config: ToolsConfig;
}

const fixtures: TestFixture[] = [];

function makeFixture(): TestFixture {
  const worktreeRoot = mkdtempSync(path.join(tmpdir(), 'genesis-tools-'));
  const config: ToolsConfig = {
    command_timeout_ms: 5000,
    allowed_commands: ['test', 'lint', 'typecheck', 'build', 'echo', 'cat', 'node'],
    max_output_bytes: 10000,
  };
  const fixture = { worktreeRoot, config };
  fixtures.push(fixture);
  return fixture;
}

afterAll(() => {
  fixtures.length = 0;
});

describe('verifyToolsConfig', () => {
  const tools: ToolsConfig = { command_timeout_ms: 30_000, allowed_commands: ['test'], max_output_bytes: 1000, verify_timeout_ms: 900_000 };

  it('allows the verify command and gives it the long timeout', () => {
    const verify = verifyToolsConfig(tools, 'verify');
    expect(verify.allowed_commands).toEqual(['test', 'verify']);
    expect(verify.command_timeout_ms).toBe(900_000);
    expect(tools.allowed_commands).toEqual(['test']); // the original is untouched
  });

  it('keeps the normal timeout when no verify timeout is set', () => {
    expect(verifyToolsConfig({ ...tools, verify_timeout_ms: undefined }, 'test').command_timeout_ms).toBe(30_000);
  });
});

describe('tool definitions', () => {
  it('creates definitions for all five tools', () => {
    const defs = createToolDefinitions();
    expect(defs).toHaveLength(5);
    expect(defs.map((d) => d.name)).toEqual(['read_file', 'write_file', 'list_files', 'search', 'run_command']);
    defs.forEach((def) => {
      expect(def.description).toBeTruthy();
      expect(def.inputSchema).toBeDefined();
    });
  });
});

describe('path validation', () => {
  let fixture: TestFixture;

  beforeEach(() => {
    fixture = makeFixture();
  });

  it('allows normal relative paths', () => {
    const file = path.join(fixture.worktreeRoot, 'test.txt');
    writeFileSync(file, 'hello');
    const result = handleReadFile({ path: 'test.txt' }, fixture.worktreeRoot, fixture.config);
    expect(result).toBe('hello');
  });

  it('rejects absolute paths', () => {
    const absPath = path.join(fixture.worktreeRoot, 'test.txt');
    expect(() => {
      handleReadFile({ path: absPath }, fixture.worktreeRoot, fixture.config);
    }).toThrow(ToolError);
  });

  it('rejects .. escape attempts', () => {
    expect(() => {
      handleReadFile({ path: '../escaped.txt' }, fixture.worktreeRoot, fixture.config);
    }).toThrow(ToolError);
  });

  it('rejects .. in the middle of paths', () => {
    mkdirSync(path.join(fixture.worktreeRoot, 'subdir'));
    expect(() => {
      handleReadFile({ path: 'subdir/../../escaped.txt' }, fixture.worktreeRoot, fixture.config);
    }).toThrow(ToolError);
  });

  it('allows paths in subdirectories', () => {
    const subdir = path.join(fixture.worktreeRoot, 'src');
    mkdirSync(subdir);
    const file = path.join(subdir, 'file.ts');
    writeFileSync(file, 'code');
    const result = handleReadFile({ path: 'src/file.ts' }, fixture.worktreeRoot, fixture.config);
    expect(result).toBe('code');
  });
});

describe('read_file', () => {
  let fixture: TestFixture;

  beforeEach(() => {
    fixture = makeFixture();
  });

  it('reads a file', () => {
    const file = path.join(fixture.worktreeRoot, 'test.txt');
    writeFileSync(file, 'hello world');
    const result = handleReadFile({ path: 'test.txt' }, fixture.worktreeRoot, fixture.config);
    expect(result).toBe('hello world');
  });

  it('reads a file with unicode', () => {
    const file = path.join(fixture.worktreeRoot, 'unicode.txt');
    writeFileSync(file, 'café ☕');
    const result = handleReadFile({ path: 'unicode.txt' }, fixture.worktreeRoot, fixture.config);
    expect(result).toBe('café ☕');
  });

  it('throws NotFound for missing file', () => {
    expect(() => {
      handleReadFile({ path: 'missing.txt' }, fixture.worktreeRoot, fixture.config);
    }).toThrow(ToolError);
  });

  it('truncates large output', () => {
    const file = path.join(fixture.worktreeRoot, 'large.txt');
    const large = 'x'.repeat(20000);
    writeFileSync(file, large);
    const result = handleReadFile({ path: 'large.txt' }, fixture.worktreeRoot, fixture.config);
    expect(result.length).toBeLessThan(20000);
    expect(result).toContain('bytes of output left out');
  });
});

describe('write_file', () => {
  let fixture: TestFixture;

  beforeEach(() => {
    fixture = makeFixture();
  });

  it('writes a file', () => {
    handleWriteFile({ path: 'new.txt', content: 'hello' }, fixture.worktreeRoot);
    const file = path.join(fixture.worktreeRoot, 'new.txt');
    const content = readFileSync(file, 'utf8');
    expect(content).toBe('hello');
  });

  it('overwrites existing files', () => {
    const file = path.join(fixture.worktreeRoot, 'test.txt');
    writeFileSync(file, 'original');
    handleWriteFile({ path: 'test.txt', content: 'updated' }, fixture.worktreeRoot);
    const content = readFileSync(file, 'utf8');
    expect(content).toBe('updated');
  });

  it('returns a success message', () => {
    const result = handleWriteFile({ path: 'test.txt', content: 'hello' }, fixture.worktreeRoot);
    expect(result).toContain('Written');
    expect(result).toContain('bytes');
  });

  it('rejects .. escapes in write', () => {
    expect(() => {
      handleWriteFile({ path: '../outside.txt', content: 'bad' }, fixture.worktreeRoot);
    }).toThrow(ToolError);
  });

  it('creates parent directories when writing to a new subdirectory', () => {
    handleWriteFile({ path: 'src/components/App.tsx', content: 'export default App;' }, fixture.worktreeRoot);
    const file = path.join(fixture.worktreeRoot, 'src', 'components', 'App.tsx');
    const content = readFileSync(file, 'utf8');
    expect(content).toBe('export default App;');
  });
});

describe('list_files', () => {
  let fixture: TestFixture;

  beforeEach(() => {
    fixture = makeFixture();
  });

  it('lists root directory', () => {
    writeFileSync(path.join(fixture.worktreeRoot, 'file1.txt'), 'a');
    writeFileSync(path.join(fixture.worktreeRoot, 'file2.txt'), 'b');
    mkdirSync(path.join(fixture.worktreeRoot, 'subdir'));
    const result = handleListFiles({}, fixture.worktreeRoot, fixture.config);
    expect(result).toContain('[FILE] file1.txt');
    expect(result).toContain('[FILE] file2.txt');
    expect(result).toContain('[DIR] subdir');
  });

  it('lists a subdirectory', () => {
    const subdir = path.join(fixture.worktreeRoot, 'src');
    mkdirSync(subdir);
    writeFileSync(path.join(subdir, 'index.ts'), 'code');
    const result = handleListFiles({ path: 'src' }, fixture.worktreeRoot, fixture.config);
    expect(result).toContain('[FILE] index.ts');
  });

  it('throws NotFound for missing directory', () => {
    expect(() => {
      handleListFiles({ path: 'missing' }, fixture.worktreeRoot, fixture.config);
    }).toThrow(ToolError);
  });

  it('rejects .. escapes', () => {
    expect(() => {
      handleListFiles({ path: '..' }, fixture.worktreeRoot, fixture.config);
    }).toThrow(ToolError);
  });
});

describe('search', () => {
  let fixture: TestFixture;

  beforeEach(() => {
    fixture = makeFixture();
  });

  it('finds literal text matches', () => {
    writeFileSync(path.join(fixture.worktreeRoot, 'file.txt'), 'hello world\nfoo bar');
    const result = handleSearch({ pattern: 'hello' }, fixture.worktreeRoot, fixture.config);
    expect(result).toContain('file.txt:1:');
    expect(result).toContain('hello world');
  });

  it('supports regex patterns', () => {
    writeFileSync(path.join(fixture.worktreeRoot, 'file.ts'), 'const x = 123\nconst y = 456');
    const result = handleSearch({ pattern: 'const \\w+ = \\d+', is_regex: true }, fixture.worktreeRoot, fixture.config);
    expect(result).toContain('file.ts:1:');
    expect(result).toContain('file.ts:2:');
  });

  it('returns "No matches found" when nothing matches', () => {
    writeFileSync(path.join(fixture.worktreeRoot, 'file.txt'), 'hello');
    const result = handleSearch({ pattern: 'xyz' }, fixture.worktreeRoot, fixture.config);
    expect(result).toBe('No matches found.');
  });

  it('searches in subdirectories', () => {
    const subdir = path.join(fixture.worktreeRoot, 'src');
    mkdirSync(subdir);
    writeFileSync(path.join(subdir, 'code.ts'), 'function test() {}');
    const result = handleSearch({ pattern: 'function' }, fixture.worktreeRoot, fixture.config);
    expect(result).toContain('src');
  });

  it('skips node_modules and other common directories', () => {
    mkdirSync(path.join(fixture.worktreeRoot, 'node_modules'));
    writeFileSync(path.join(fixture.worktreeRoot, 'node_modules', 'package.txt'), 'package stuff');
    const result = handleSearch({ pattern: 'package' }, fixture.worktreeRoot, fixture.config);
    expect(result).toBe('No matches found.');
  });

  it('filters results by glob pattern', () => {
    const srcDir = path.join(fixture.worktreeRoot, 'src');
    mkdirSync(srcDir);
    writeFileSync(path.join(srcDir, 'index.ts'), 'export const foo = 123;');
    writeFileSync(path.join(srcDir, 'index.test.ts'), 'test foo: 123');
    const testDir = path.join(fixture.worktreeRoot, 'test');
    mkdirSync(testDir);
    writeFileSync(path.join(testDir, 'run.ts'), 'run foo: 123');
    const result = handleSearch({ pattern: 'foo', glob: 'src/*.ts' }, fixture.worktreeRoot, fixture.config);
    // Normalize path separators for the assertion
    const normalizedResult = result.replace(/\\/g, '/');
    expect(normalizedResult).toContain('src/index.ts');
    expect(normalizedResult).not.toContain('test/run.ts');
  });
});

describe('run_command', () => {
  let fixture: TestFixture;

  beforeEach(() => {
    fixture = makeFixture();
  });

  it('runs an allow-listed command', () => {
    // Use 'node': 'echo' is a shell builtin on Windows, not an executable
    const result = handleRunCommand({ command: 'node', args: ['--version'] }, fixture.worktreeRoot, fixture.config);
    expect(result).toMatch(/v\d+\.\d+\.\d+/);
  });

  it('throws when the command exits non-zero', () => {
    writeFileSync(
      path.join(fixture.worktreeRoot, 'package.json'),
      JSON.stringify({ scripts: { test: 'node -e "process.exit(3)"' } }),
    );
    expect(() =>
      handleRunCommand({ command: 'test' }, fixture.worktreeRoot, fixture.config),
    ).toThrow(/exited with code 3/);
  });

  it('runs any package.json script through npm, such as verify and test:e2e:verify (#204 hit ENOENT)', () => {
    writeFileSync(
      path.join(fixture.worktreeRoot, 'package.json'),
      JSON.stringify({ scripts: { verify: 'node -e "console.log(1234)"', 'test:e2e:verify': 'node -e "console.log(5678)"' } }),
    );
    expect(packageScripts(fixture.worktreeRoot)).toEqual(new Set(['test', 'lint', 'typecheck', 'build', 'verify', 'test:e2e:verify']));
    const config = verifyToolsConfig(fixture.config, 'verify');
    expect(handleRunCommand({ command: 'verify' }, fixture.worktreeRoot, config)).toContain('1234');
    const ui = verifyToolsConfig(fixture.config, 'test:e2e:verify');
    expect(handleRunCommand({ command: 'test:e2e:verify' }, fixture.worktreeRoot, ui)).toContain('5678');
  });

  it('rejects non-allow-listed commands', () => {
    expect(() => {
      handleRunCommand({ command: 'curl', args: ['https://example.com'] }, fixture.worktreeRoot, fixture.config);
    }).toThrow(ToolError);
  });

  it('times out after the configured duration', () => {
    const shortTimeout: ToolsConfig = { ...fixture.config, command_timeout_ms: 100 };
    // Use node with a timeout: node -e "setTimeout(()=>{},5000)" sleeps for 5 seconds
    try {
      handleRunCommand(
        { command: 'node', args: ['-e', 'setTimeout(()=>{},5000)'] },
        fixture.worktreeRoot,
        shortTimeout,
      );
      throw new Error('Expected timeout error');
    } catch (error) {
      expect(error instanceof ToolError).toBe(true);
      if (error instanceof ToolError) {
        expect(error.code).toBe('Timeout');
      }
    }
  });

  it('passes command arguments without shell interpolation', () => {
    // Test that arguments are passed safely (literal strings, no shell expansion)
    const result = handleRunCommand({ command: 'node', args: ['-e', "console.log(process.argv.slice(1).join(' '))", '$VAR', '$(whoami)'] }, fixture.worktreeRoot, fixture.config);
    // The arguments should be literal, not expanded by shell
    expect(result).toContain('$VAR');
    expect(result).toContain('$(whoami)');
  });

  it('returns output in the result', () => {
    const result = handleRunCommand({ command: 'node', args: ['-e', "console.log('test123')"] }, fixture.worktreeRoot, fixture.config);
    expect(result).toContain('test123');
  });

  it('truncates oversized command output', () => {
    const smallConfig: ToolsConfig = { ...fixture.config, max_output_bytes: 10 };
    // Create a command that produces larger output
    const result = handleRunCommand({ command: 'node', args: ['-e', "console.log('a'.repeat(50))"] }, fixture.worktreeRoot, smallConfig);
    expect(result).toContain('bytes of output left out');
  });

  it('runs a real npm script from the default allow-list', () => {
    // Create a minimal package.json with a test script
    const packageJson = {
      name: 'test-pkg',
      version: '1.0.0',
      scripts: {
        test: 'node -e "console.log(\'ok\')"',
      },
    };
    writeFileSync(path.join(fixture.worktreeRoot, 'package.json'), JSON.stringify(packageJson, null, 2));

    // Run the test script (default allow-listed)
    const result = handleRunCommand({ command: 'test' }, fixture.worktreeRoot, fixture.config);

    // Verify it succeeded and returned the expected output
    expect(result).toContain('ok');
  });

  it('does not let npm script arguments run shell commands (QA round 3 exploit)', () => {
    const packageJson = { name: 'test-pkg', version: '1.0.0', scripts: { test: 'node -e "console.log(\'ok\')"' } };
    writeFileSync(path.join(fixture.worktreeRoot, 'package.json'), JSON.stringify(packageJson, null, 2));
    const marker = path.join(fixture.worktreeRoot, 'INJECTED.txt');

    try {
      handleRunCommand(
        { command: 'test', args: ['&&', 'echo', 'INJECTED', '>', marker] },
        fixture.worktreeRoot,
        fixture.config,
      );
    } catch {
      // The script may reject the extra arguments; all that matters is nothing was injected.
    }

    expect(existsSync(marker)).toBe(false);
  });
});

describe('symlink and junction escapes (QA round 5)', () => {
  let fixture: TestFixture;
  let outside: string;

  beforeEach(() => {
    fixture = makeFixture();
    outside = mkdtempSync(path.join(tmpdir(), 'genesis-outside-'));
    writeFileSync(path.join(outside, 'secret.txt'), 'outside secret');
    // 'junction' needs no admin rights on Windows; elsewhere Node makes a normal directory symlink.
    symlinkSync(outside, path.join(fixture.worktreeRoot, 'escape'), 'junction');
  });

  it('read_file refuses a path through a link that points outside', () => {
    expect(() => handleReadFile({ path: 'escape/secret.txt' }, fixture.worktreeRoot, fixture.config)).toThrow(ToolError);
  });

  it('write_file refuses, and nothing is written outside', () => {
    expect(() => handleWriteFile({ path: 'escape/new.txt', content: 'x' }, fixture.worktreeRoot)).toThrow(ToolError);
    expect(existsSync(path.join(outside, 'new.txt'))).toBe(false);
  });

  it('list_files refuses to list the linked directory', () => {
    expect(() => handleListFiles({ path: 'escape' }, fixture.worktreeRoot, fixture.config)).toThrow(ToolError);
  });

  it('write_file refuses a dangling link instead of creating its target outside', () => {
    const target = path.join(outside, 'not-yet');
    symlinkSync(target, path.join(fixture.worktreeRoot, 'dangling'), 'junction');
    expect(() => handleWriteFile({ path: 'dangling/x.txt', content: 'x' }, fixture.worktreeRoot)).toThrow(ToolError);
    expect(existsSync(target)).toBe(false);
  });

  it('still allows a link that stays inside the worktree', () => {
    mkdirSync(path.join(fixture.worktreeRoot, 'real'));
    writeFileSync(path.join(fixture.worktreeRoot, 'real', 'a.txt'), 'inside');
    symlinkSync(path.join(fixture.worktreeRoot, 'real'), path.join(fixture.worktreeRoot, 'alias'), 'junction');
    expect(handleReadFile({ path: 'alias/a.txt' }, fixture.worktreeRoot, fixture.config)).toContain('inside');
  });
});

describe('npmInvocation', () => {
  it('runs npm directly on non-Windows platforms', () => {
    expect(npmInvocation('linux', '/usr/bin/node', null)).toEqual({ command: 'npm', prefix: [] });
  });

  it('runs npm-cli.js with node on Windows instead of the npm.cmd shim', () => {
    // A fake Windows Node install: node.exe with node_modules/npm/bin/npm-cli.js beside it.
    const nodeDir = mkdtempSync(path.join(tmpdir(), 'fake-node-'));
    const cli = path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    mkdirSync(path.dirname(cli), { recursive: true });
    writeFileSync(cli, '');
    const nodeExe = path.join(nodeDir, 'node.exe');

    const inv = npmInvocation('win32', nodeExe, null);
    expect(inv.command).toBe(nodeExe);
    expect(inv.prefix).toEqual([cli]);
  });

  it('refuses rather than falling back to a shell when npm-cli.js is missing', () => {
    expect(() => npmInvocation('win32', path.join('Z:', 'nowhere', 'node.exe'), null)).toThrow(ToolError);
  });
});

describe('executeTool', () => {
  let fixture: TestFixture;

  beforeEach(() => {
    fixture = makeFixture();
  });

  it('executes read_file via the dispatcher', () => {
    writeFileSync(path.join(fixture.worktreeRoot, 'test.txt'), 'hello');
    const call: ToolCall = { name: 'read_file', input: { path: 'test.txt' } };
    const result = executeTool(call, fixture.worktreeRoot, fixture.config);
    expect(result).toBe('hello');
  });

  it('executes write_file via the dispatcher', () => {
    const call: ToolCall = { name: 'write_file', input: { path: 'new.txt', content: 'hello' } };
    executeTool(call, fixture.worktreeRoot, fixture.config);
    const file = path.join(fixture.worktreeRoot, 'new.txt');
    const content = readFileSync(file, 'utf8');
    expect(content).toBe('hello');
  });

  it('executes list_files via the dispatcher', () => {
    writeFileSync(path.join(fixture.worktreeRoot, 'file.txt'), 'a');
    const call: ToolCall = { name: 'list_files', input: {} };
    const result = executeTool(call, fixture.worktreeRoot, fixture.config);
    expect(result).toContain('[FILE] file.txt');
  });

  it('executes search via the dispatcher', () => {
    writeFileSync(path.join(fixture.worktreeRoot, 'file.txt'), 'hello world');
    const call: ToolCall = { name: 'search', input: { pattern: 'hello' } };
    const result = executeTool(call, fixture.worktreeRoot, fixture.config);
    expect(result).toContain('hello');
  });

  it('executes run_command via the dispatcher', () => {
    const call: ToolCall = { name: 'run_command', input: { command: 'node', args: ['-e', "console.log('test')"] } };
    const result = executeTool(call, fixture.worktreeRoot, fixture.config);
    expect(result).toContain('test');
  });

  it('throws for unknown tool names', () => {
    const call: ToolCall = { name: 'unknown_tool', input: {} };
    expect(() => {
      executeTool(call, fixture.worktreeRoot, fixture.config);
    }).toThrow(ToolError);
  });
});

describe('handleRunCommandAsync (keeps genesis run responsive)', () => {
  const nodeTools = (timeout: number): ToolsConfig => ({ allowed_commands: ['node'], command_timeout_ms: timeout, max_output_bytes: 100_000 });
  const cwd = process.cwd();

  it('runs a slow command without blocking: timers keep firing while it runs', async () => {
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 50);
    try {
      const output = await handleRunCommandAsync({ command: 'node', args: ['-e', 'setTimeout(()=>console.log("done"),800)'] }, cwd, nodeTools(10_000));
      expect(output.trim()).toBe('done');
      expect(ticks).toBeGreaterThan(5);
    } finally {
      clearInterval(timer);
    }
  });

  it('fails like the sync runner on a non-zero exit, a timeout or a command off the allow-list', async () => {
    await expect(handleRunCommandAsync({ command: 'node', args: ['-e', 'process.exit(3)'] }, cwd, nodeTools(10_000))).rejects.toMatchObject({ code: 'ExecutionFailed' });
    await expect(handleRunCommandAsync({ command: 'node', args: ['-e', 'setTimeout(()=>{},5000)'] }, cwd, nodeTools(300))).rejects.toMatchObject({ code: 'Timeout' });
    await expect(handleRunCommandAsync({ command: 'rm', args: ['-rf', '.'] }, cwd, nodeTools(1000))).rejects.toMatchObject({ code: 'CommandNotAllowed' });
  });
});

describe('long output keeps its end', () => {
  it('keeps the end of a long test run (the failures and summary) and puts warnings first', async () => {
    const tools: ToolsConfig = { allowed_commands: ['node'], command_timeout_ms: 20_000, max_output_bytes: 2_000 };
    const script = 'console.error("warning noise");for(let i=0;i<500;i++)console.log("pass line "+i);console.log("FAIL src/x.test.ts > breaks");process.exit(1)';
    const error = await handleRunCommandAsync({ command: 'node', args: ['-e', script] }, process.cwd(), tools).catch((e: Error) => e);
    const message = (error as Error).message;
    expect(message).toContain('FAIL src/x.test.ts > breaks');
    expect(message.indexOf('warning noise')).toBeLessThan(message.indexOf('FAIL src/x.test.ts'));
    expect(message).toContain('bytes of output left out');
  });
});
