import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakeGitHub } from '../github/fake.js';
import { closeFinishedParents, SplitStore } from './splits.js';

const dirs: string[] = [];

function setup(): { github: FakeGitHub; store: SplitStore } {
  const dir = mkdtempSync(path.join(tmpdir(), 'genesis-splits-'));
  dirs.push(dir);
  const github = new FakeGitHub({
    issues: [
      { title: 'Parent', labels: ['genesis:parked', 'needs-you'] },
      { title: 'Part 1' },
      { title: 'Part 2' },
    ],
  });
  const store = new SplitStore(dir);
  store.record(1, [2, 3]);
  return { github, store };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('SplitStore', () => {
  it('reads as empty when nothing is stored, and finds parts and parents', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'genesis-splits-'));
    dirs.push(dir);
    const store = new SplitStore(dir);
    expect(store.all()).toEqual({});
    store.record(1, [2, 3]);
    expect(new SplitStore(dir).partsOf(1)).toEqual([2, 3]);
    expect(store.parentOf(3)).toBe(1);
    expect(store.parentOf(9)).toBeUndefined();
    store.remove(1);
    expect(store.all()).toEqual({});
  });
});

describe('closeFinishedParents', () => {
  it('leaves the parent open while a part is still open', async () => {
    const { github, store } = setup();
    await github.closeIssue(2);

    expect(await closeFinishedParents(github, store)).toEqual([]);

    expect(github.getIssue(1).state).toBe('open');
    expect(github.getComments(1)).toEqual([]);
    expect(store.partsOf(1)).toEqual([2, 3]);
  });

  it('closes the parent with a comment once every part is closed', async () => {
    const { github, store } = setup();
    await github.closeIssue(2);
    await github.closeIssue(3);

    expect(await closeFinishedParents(github, store)).toEqual([1]);

    const parent = github.getIssue(1);
    expect(parent.state).toBe('closed');
    expect(parent.labels).not.toContain('genesis:parked');
    expect(parent.labels).not.toContain('needs-you');
    expect(github.getComments(1)).toEqual(['All parts merged: #2, #3']);
    expect(store.all()).toEqual({});
  });

  it('leaves a parent that is not parked alone', async () => {
    const { github, store } = setup();
    await github.removeLabel(1, 'genesis:parked');
    await github.closeIssue(2);
    await github.closeIssue(3);

    expect(await closeFinishedParents(github, store)).toEqual([]);
    expect(github.getIssue(1).state).toBe('open');
  });
});
