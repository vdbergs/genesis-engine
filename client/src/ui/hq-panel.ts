/**
 * HQ panel: headquarters controls for managing all factories.
 *
 * Provides:
 * - Close all factories (with confirmation)
 * - Open all factories
 */

import type { CommandSender } from '../commands';

interface HQPanelOptions {
  sendCommand: CommandSender;
}

export function createHQPanel(options: HQPanelOptions): HTMLElement {
  const panel = document.createElement('div');
  panel.className = 'hq-panel';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Headquarters Controls');
  panel.style.cssText = `
    position: fixed;
    top: 1rem;
    left: 1rem;
    width: 300px;
    background: white;
    border-radius: 0.5rem;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
    z-index: 100;
    font-family: system-ui, -apple-system, sans-serif;
  `;

  const { sendCommand } = options;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `
    padding: 1rem;
    border-bottom: 1px solid #e5e7eb;
  `;

  const title = document.createElement('h2');
  title.textContent = 'Headquarters';
  title.style.cssText = `
    margin: 0;
    font-size: 1.125rem;
    font-weight: 700;
  `;
  header.appendChild(title);

  // Controls
  const controls = document.createElement('div');
  controls.style.cssText = `
    padding: 1rem;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  `;

  const openAllButton = document.createElement('button');
  openAllButton.textContent = 'Open All Factories';
  openAllButton.setAttribute('aria-label', 'Open all factories');
  openAllButton.style.cssText = `
    padding: 0.75rem;
    background: #86efac;
    border: none;
    border-radius: 0.375rem;
    cursor: pointer;
    font-weight: 600;
    color: #166534;
    font-size: 0.875rem;
  `;
  openAllButton.addEventListener('click', () => {
    sendCommand.send({
      type: 'factory.openAll',
    });
  });

  const closeAllButton = document.createElement('button');
  closeAllButton.textContent = 'Close All Factories';
  closeAllButton.setAttribute('aria-label', 'Close all factories');
  closeAllButton.style.cssText = `
    padding: 0.75rem;
    background: #fecaca;
    border: none;
    border-radius: 0.375rem;
    cursor: pointer;
    font-weight: 600;
    color: #991b1b;
    font-size: 0.875rem;
  `;
  closeAllButton.addEventListener('click', () => {
    if (confirm('Close all factories? Running work will finish, but no new issues will be taken.')) {
      sendCommand.send({
        type: 'factory.closeAll',
      });
    }
  });

  controls.appendChild(openAllButton);
  controls.appendChild(closeAllButton);

  panel.appendChild(header);
  panel.appendChild(controls);

  return panel;
}
