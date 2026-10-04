import { describe, it, expect, vi } from 'vitest';
import { createHQPanel } from './hq-panel';
import type { CommandSender } from '../commands';

describe('HQ Panel', () => {
  it('emits factory.openAll command when open all clicked', () => {
    const sentCommands: unknown[] = [];
    const sender: CommandSender = { send: vi.fn(async (cmd) => { sentCommands.push(cmd); }) };

    const panel = createHQPanel({ sendCommand: sender });
    document.body.appendChild(panel);

    const openAllButton = panel.querySelector('button:nth-of-type(1)') as HTMLButtonElement;
    expect(openAllButton.textContent).toContain('Open All');

    openAllButton.click();

    expect(sender.send).toHaveBeenCalledWith({
      type: 'factory.openAll',
    });

    document.body.removeChild(panel);
  });

  it('emits factory.closeAll command with confirmation', () => {
    const sender = { send: vi.fn() };

    const panel = createHQPanel({ sendCommand: sender });
    document.body.appendChild(panel);

    global.confirm = vi.fn(() => true);

    const closeAllButton = panel.querySelector('button:nth-of-type(2)') as HTMLButtonElement;
    expect(closeAllButton.textContent).toContain('Close All');

    closeAllButton.click();

    expect(sender.send).toHaveBeenCalledWith({
      type: 'factory.closeAll',
    });

    document.body.removeChild(panel);
  });

  it('does not emit closeAll command if confirm cancelled', () => {
    const sender = { send: vi.fn() };

    const panel = createHQPanel({ sendCommand: sender });
    document.body.appendChild(panel);

    global.confirm = vi.fn(() => false);

    const closeAllButton = panel.querySelector('button:nth-of-type(2)') as HTMLButtonElement;
    closeAllButton.click();

    expect(sender.send).not.toHaveBeenCalled();

    document.body.removeChild(panel);
  });
});
