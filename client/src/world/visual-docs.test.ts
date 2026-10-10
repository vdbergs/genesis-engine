import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string): string =>
  readFileSync(new URL(`../../../docs/visual/${name}`, import.meta.url), 'utf8');

describe.each(['style-guide.md', 'asset-list.md'])('docs/visual/%s', (name) => {
  const text = read(name);

  it('describes the Town v2 layout', () => {
    expect(text).toContain('town-v2-plan.png');
    expect(text).toMatch(/bottom-left/i);
  });

  it('no longer puts HQ in the middle or a road from HQ to every factory', () => {
    expect(text).not.toMatch(/HQ in the middle/i);
    expect(text).not.toMatch(/HQ in the centre/i);
    expect(text).not.toMatch(/(road|paths?)[^.|]*(to|from) HQ/i);
    expect(text).not.toMatch(/HQ[- ]centred/i);
  });

  it('says reference 01 outranks the style guide', () => {
    expect(text).toMatch(/outranks? the (style )?guide/i);
  });
});
