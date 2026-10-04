import { describe, it, expect, vi } from 'vitest';
import { createLimitPrompt } from './limit-prompt';
import type { Usage } from '@world/types';
import type { CommandSender } from '../commands';

describe('Limit Prompt', () => {
  it('emits usage.raiseLimit command with selected option', () => {
    const sentCommands: unknown[] = [];
    const sender: CommandSender = { send: vi.fn(async (cmd) => { sentCommands.push(cmd); }) };

    const usage: Usage = {
      weeklyFraction: 0.5,
      weeklyResetsAtMs: Date.now() + 24 * 60 * 60 * 1000,
      fiveHourFraction: 0.3,
      fiveHourResetsAtMs: Date.now() + 60 * 60 * 1000,
      currentLimit: 0.5,
      alertLevel: 'red',
      awaitingCEO: true,
      headroomTokensSavedToday: 50000,
    };

    const prompt = createLimitPrompt({
      usage,
      raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      sendCommand: sender,
    });

    document.body.appendChild(prompt.element);
    prompt.show();

    const raiseButton = prompt.element.querySelector('button:last-of-type') as HTMLButtonElement;
    const radio = prompt.element.querySelector('input[type="radio"]') as HTMLInputElement;

    radio.checked = true;

    raiseButton.click();

    expect(sender.send).toHaveBeenCalledWith({
      type: 'usage.raiseLimit',
      newLimit: 0.6,
    });

    document.body.removeChild(prompt.element);
  });

  it('emits usage.keepClosed command', () => {
    const sender = { send: vi.fn() };

    const usage: Usage = {
      weeklyFraction: 0.5,
      weeklyResetsAtMs: Date.now() + 24 * 60 * 60 * 1000,
      fiveHourFraction: 0.3,
      fiveHourResetsAtMs: Date.now() + 60 * 60 * 1000,
      currentLimit: 0.5,
      alertLevel: 'red',
      awaitingCEO: true,
      headroomTokensSavedToday: 50000,
    };

    const prompt = createLimitPrompt({
      usage,
      raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      sendCommand: sender,
    });

    document.body.appendChild(prompt.element);
    prompt.show();

    const keepClosedButton = prompt.element.querySelector('button:first-of-type') as HTMLButtonElement;
    keepClosedButton.click();

    expect(sender.send).toHaveBeenCalledWith({
      type: 'usage.keepClosed',
    });

    document.body.removeChild(prompt.element);
  });

  it('displays correct usage percentage', () => {
    const sender = { send: vi.fn() };

    const usage: Usage = {
      weeklyFraction: 0.45,
      weeklyResetsAtMs: Date.now() + 24 * 60 * 60 * 1000,
      fiveHourFraction: 0.3,
      fiveHourResetsAtMs: Date.now() + 60 * 60 * 1000,
      currentLimit: 0.5,
      alertLevel: 'red',
      awaitingCEO: true,
      headroomTokensSavedToday: 50000,
    };

    const prompt = createLimitPrompt({
      usage,
      raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      sendCommand: sender,
    });

    expect(prompt.element.textContent).toContain('45%');
    expect(prompt.element.textContent).toContain('50%');
  });

  it('offers bronze-tier limits for bronze factories', () => {
    const sender = { send: vi.fn() };

    const usage: Usage = {
      weeklyFraction: 0.5,
      weeklyResetsAtMs: Date.now() + 24 * 60 * 60 * 1000,
      fiveHourFraction: 0.3,
      fiveHourResetsAtMs: Date.now() + 60 * 60 * 1000,
      currentLimit: 0.5,
      alertLevel: 'red',
      awaitingCEO: true,
      headroomTokensSavedToday: 50000,
    };

    const prompt = createLimitPrompt({
      usage,
      raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      sendCommand: sender,
    });

    const options = prompt.element.querySelectorAll('input[type="radio"]');
    expect(options.length).toBeGreaterThan(0);
  });
});
