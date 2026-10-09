import { describe, expect, it } from 'vitest';
import { readBuildInfo } from './build-info.js';

describe('readBuildInfo', () => {
  it('reads the build time from dist/cli.js and the short commit from git', () => {
    const seen: string[] = [];
    const info = readBuildInfo(
      'dist',
      (args) => (seen.push(args.join(' ')), 'abc1234\n'),
      (path) => (path.replace(/\\/g, '/') === 'dist/cli.js' ? 1234.6 : 0),
    );
    expect(info).toEqual({ builtAt: 1235, commit: 'abc1234' });
    expect(seen).toEqual(['rev-parse --short HEAD']);
  });

  it('falls back to unknown when git or the file fail', () => {
    const info = readBuildInfo('dist', () => { throw new Error('no git'); }, () => { throw new Error('no file'); });
    expect(info).toEqual({ builtAt: 0, commit: 'unknown' });
  });
});
