import { describe, it, expect, vi } from 'vitest';
import { createNeedsYouPrompt } from './needs-you-prompt';

describe('Needs-You Prompt', () => {
  it('emits needsYou.retry command with selected rung', () => {
    const sender = { send: vi.fn() };

    const prompt = createNeedsYouPrompt({
      issueNumber: 42,
      issueTitle: 'Add feature',
      factoryName: 'my-repo',
      factoryTier: 'silver',
      maxRungIndex: 1,
      sendCommand: sender,
    });

    document.body.appendChild(prompt.element);
    prompt.show();

    const retryButton = prompt.element.querySelector('button:last-of-type') as HTMLButtonElement;
    const radio = prompt.element.querySelector('input[type="radio"]') as HTMLInputElement;

    radio.checked = true;

    retryButton.click();

    expect(sender.send).toHaveBeenCalledWith({
      type: 'needsYou.retry',
      issueNumber: 42,
      rungIndex: expect.any(Number),
      tier: 'silver',
    });

    document.body.removeChild(prompt.element);
  });

  it('emits needsYou.dismiss command', () => {
    const sender = { send: vi.fn() };

    const prompt = createNeedsYouPrompt({
      issueNumber: 42,
      issueTitle: 'Add feature',
      factoryName: 'my-repo',
      factoryTier: 'gold',
      maxRungIndex: 2,
      sendCommand: sender,
    });

    document.body.appendChild(prompt.element);
    prompt.show();

    const dismissButton = prompt.element.querySelector('button:first-of-type') as HTMLButtonElement;
    dismissButton.click();

    expect(sender.send).toHaveBeenCalledWith({
      type: 'needsYou.dismiss',
      issueNumber: 42,
    });

    document.body.removeChild(prompt.element);
  });

  it('displays issue summary correctly', () => {
    const sender = { send: vi.fn() };

    const prompt = createNeedsYouPrompt({
      issueNumber: 123,
      issueTitle: 'Fix critical bug',
      factoryName: 'critical-repo',
      factoryTier: 'bronze',
      maxRungIndex: 1,
      sendCommand: sender,
    });

    expect(prompt.element.textContent).toContain('#123');
    expect(prompt.element.textContent).toContain('Fix critical bug');
    expect(prompt.element.textContent).toContain('critical-repo');
    expect(prompt.element.textContent).toContain('bronze');
  });

  it('only offers rungs up to tier max', () => {
    const sender = { send: vi.fn() };

    const prompt = createNeedsYouPrompt({
      issueNumber: 42,
      issueTitle: 'Add feature',
      factoryName: 'my-repo',
      factoryTier: 'bronze',
      maxRungIndex: 0, // Bronze can only go up to first rung
      sendCommand: sender,
    });

    const options = prompt.element.querySelectorAll('input[type="radio"]') as NodeListOf<HTMLInputElement>;
    expect(options.length).toBe(1); // Only one option available
  });

  it('never offers Opus rung to bronze factories', () => {
    const sender = { send: vi.fn() };

    const prompt = createNeedsYouPrompt({
      issueNumber: 42,
      issueTitle: 'Add feature',
      factoryName: 'my-repo',
      factoryTier: 'bronze',
      maxRungIndex: 2, // Even if this index is high, bronze can't access Opus
      sendCommand: sender,
    });

    const text = prompt.element.textContent || '';
    expect(text).not.toContain('Opus');
  });

  it('offers all rungs to gold factories', () => {
    const sender = { send: vi.fn() };

    const prompt = createNeedsYouPrompt({
      issueNumber: 42,
      issueTitle: 'Add feature',
      factoryName: 'my-repo',
      factoryTier: 'gold',
      maxRungIndex: 2, // Gold can access Opus
      sendCommand: sender,
    });

    const options = prompt.element.querySelectorAll('input[type="radio"]') as NodeListOf<HTMLInputElement>;
    expect(options.length).toBeGreaterThan(2);
  });
});
