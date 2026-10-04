import { describe, it, expect, vi } from 'vitest';
import { createFactoryPanel } from './factory-panel';
import type { Factory } from '@world/types';
import type { CommandSender } from '../commands';

describe('Factory Panel', () => {
  it('emits factory.close command when close button clicked', () => {
    const sentCommands: unknown[] = [];
    const sender: CommandSender = { send: vi.fn(async (cmd) => { sentCommands.push(cmd); }) };

    const factory: Factory = {
      id: 'owner/test-repo',
      name: 'test-repo',
      repo: 'https://github.com/owner/test-repo',
      tier: 'silver',
      isOpen: true,
      nameplate: 'normal',
      zones: [
        {
          id: 'main',
          agents: [
            {
              id: 'worker-1',
              role: 'worker',
              model: 'muse',
              activity: 'idle',
              currentIssue: null,
              contextFill: 0,
            },
          ],
        },
      ],
      dockQueue: [],
    };

    const panel = createFactoryPanel({
      factory,
      onClose: vi.fn(),
      sendCommand: sender,
    });

    document.body.appendChild(panel);

    const toggleButton = panel.querySelector('button:nth-of-type(1)') as HTMLButtonElement;
    expect(toggleButton.textContent).toContain('Close Factory');

    // Mock confirm to return true
    global.confirm = vi.fn(() => true);

    toggleButton.click();

    expect(sender.send).toHaveBeenCalledWith({
      type: 'factory.close',
      factoryId: 'owner/test-repo',
    });

    document.body.removeChild(panel);
  });

  it('emits factory.open command when open button clicked', () => {
    const sentCommands: unknown[] = [];
    const sender: CommandSender = { send: vi.fn(async (cmd) => { sentCommands.push(cmd); }) };

    const factory: Factory = {
      id: 'owner/test-repo',
      name: 'test-repo',
      repo: 'https://github.com/owner/test-repo',
      tier: 'bronze',
      isOpen: false,
      nameplate: 'normal',
      zones: [
        {
          id: 'main',
          agents: [],
        },
      ],
      dockQueue: [],
    };

    const panel = createFactoryPanel({
      factory,
      onClose: vi.fn(),
      sendCommand: sender,
    });

    document.body.appendChild(panel);

    const toggleButton = panel.querySelector('button:nth-of-type(1)') as HTMLButtonElement;
    expect(toggleButton.textContent).toContain('Open Factory');

    toggleButton.click();

    expect(sender.send).toHaveBeenCalledWith({
      type: 'factory.open',
      factoryId: 'owner/test-repo',
    });

    document.body.removeChild(panel);
  });

  it('displays factory details correctly', () => {
    const sender = { send: vi.fn() };

    const factory: Factory = {
      id: 'owner/my-repo',
      name: 'my-repo',
      repo: 'https://github.com/owner/my-repo',
      tier: 'gold',
      isOpen: true,
      nameplate: 'normal',
      zones: [],
      dockQueue: [
        { number: 42, title: 'Add feature', waitingMs: 300000 },
        { number: 41, title: 'Fix bug', waitingMs: 600000 },
      ],
    };

    const panel = createFactoryPanel({
      factory,
      onClose: vi.fn(),
      sendCommand: sender,
    });

    expect(panel.textContent).toContain('my-repo');
    expect(panel.textContent).toContain('GOLD');
    expect(panel.textContent).toContain('OPEN');
    expect(panel.textContent).toContain('Dock Queue (2)');
    expect(panel.textContent).toContain('#42');
    expect(panel.textContent).toContain('#41');
  });

  it('displays active issues correctly', () => {
    const sender = { send: vi.fn() };

    const factory: Factory = {
      id: 'owner/test-repo',
      name: 'test-repo',
      repo: 'https://github.com/owner/test-repo',
      tier: 'silver',
      isOpen: true,
      nameplate: 'normal',
      zones: [
        {
          id: 'main',
          agents: [
            {
              id: 'worker-1',
              role: 'worker',
              model: 'muse',
              activity: 'working',
              currentIssue: 123,
              contextFill: 0.5,
            },
            {
              id: 'reviewer-1',
              role: 'reviewer',
              model: 'sonnet',
              activity: 'reviewing',
              currentIssue: 124,
              contextFill: 0.3,
            },
          ],
        },
      ],
      dockQueue: [],
    };

    const panel = createFactoryPanel({
      factory,
      onClose: vi.fn(),
      sendCommand: sender,
    });

    expect(panel.textContent).toContain('#123');
    expect(panel.textContent).toContain('worker');
    expect(panel.textContent).toContain('#124');
    expect(panel.textContent).toContain('reviewer');
  });

  it('calls onClose when close panel button clicked', () => {
    const onClose = vi.fn();
    const sender = { send: vi.fn() };

    const factory: Factory = {
      id: 'owner/test-repo',
      name: 'test-repo',
      repo: 'https://github.com/owner/test-repo',
      tier: 'silver',
      isOpen: true,
      nameplate: 'normal',
      zones: [],
      dockQueue: [],
    };

    const panel = createFactoryPanel({
      factory,
      onClose,
      sendCommand: sender,
    });

    document.body.appendChild(panel);

    const closeButton = panel.querySelector('button:nth-of-type(2)') as HTMLButtonElement;
    expect(closeButton.textContent).toContain('Close Panel');

    closeButton.click();

    expect(onClose).toHaveBeenCalled();

    document.body.removeChild(panel);
  });
});
