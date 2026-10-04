/**
 * Factory panel: shows factory details and controls.
 *
 * Displays:
 * - Name, repo, tier, open/closed status
 * - Current issues with rung and agent
 * - Dock queue (PRs waiting for review)
 * - Open/Close toggle switch
 */

import type { Factory } from '@world/types';
import type { CommandSender } from '../commands';

interface FactoryPanelOptions {
  factory: Factory;
  onClose: () => void;
  sendCommand: CommandSender;
}

export function createFactoryPanel(options: FactoryPanelOptions): HTMLElement {
  const panel = document.createElement('div');
  panel.className = 'factory-panel';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', `Factory: ${options.factory.name}`);
  panel.style.cssText = `
    position: fixed;
    right: 1rem;
    bottom: 1rem;
    width: 360px;
    max-height: 80vh;
    background: white;
    border-radius: 0.5rem;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
    overflow: auto;
    z-index: 100;
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 0.875rem;
  `;

  const { factory, sendCommand } = options;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `
    padding: 1rem;
    border-bottom: 1px solid #e5e7eb;
  `;

  const headerTop = document.createElement('div');
  headerTop.style.cssText = `
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 0.5rem;
  `;

  const titleDiv = document.createElement('div');
  const title = document.createElement('h3');
  title.textContent = factory.name;
  title.style.cssText = `
    margin: 0;
    font-size: 1rem;
    font-weight: 600;
  `;
  titleDiv.appendChild(title);

  const statusSpan = document.createElement('span');
  statusSpan.setAttribute('aria-live', 'polite');
  statusSpan.style.cssText = `
    display: inline-block;
    padding: 0.25rem 0.5rem;
    border-radius: 0.25rem;
    font-size: 0.75rem;
    font-weight: 500;
    background: ${factory.isOpen ? '#dcfce7' : '#fee2e2'};
    color: ${factory.isOpen ? '#15803d' : '#991b1b'};
  `;
  statusSpan.textContent = factory.isOpen ? 'OPEN' : 'CLOSED';

  headerTop.appendChild(titleDiv);
  headerTop.appendChild(statusSpan);

  const details = document.createElement('div');
  details.style.cssText = `
    font-size: 0.75rem;
    color: #6b7280;
  `;

  const tierDiv = document.createElement('div');
  const tierLabel = document.createElement('span');
  tierLabel.textContent = 'Tier: ';
  const tierValue = document.createElement('strong');
  tierValue.textContent = factory.tier.toUpperCase();
  tierDiv.appendChild(tierLabel);
  tierDiv.appendChild(tierValue);

  const repoDiv = document.createElement('div');
  repoDiv.style.marginTop = '0.25rem';
  const repoLink = document.createElement('a');
  repoLink.href = factory.repo;
  repoLink.target = '_blank';
  repoLink.rel = 'noopener';
  repoLink.style.cssText = 'color: #0066cc; text-decoration: underline;';
  repoLink.textContent = 'View Repo';
  repoDiv.appendChild(repoLink);

  details.appendChild(tierDiv);
  details.appendChild(repoDiv);

  header.appendChild(headerTop);
  header.appendChild(details);

  // Current issues
  const issuesSection = document.createElement('section');
  issuesSection.setAttribute('aria-label', 'Current Issues');
  issuesSection.style.cssText = `
    padding: 1rem;
    border-bottom: 1px solid #e5e7eb;
  `;

  const issuesTitle = document.createElement('h4');
  issuesTitle.textContent = 'Current Issues';
  issuesTitle.style.cssText = `
    margin: 0 0 0.75rem 0;
    font-size: 0.875rem;
    font-weight: 600;
  `;
  issuesSection.appendChild(issuesTitle);

  const issuesList = document.createElement('ul');
  issuesList.style.cssText = `
    list-style: none;
    padding: 0;
    margin: 0;
  `;

  const allIssues = factory.zones.flatMap((z) =>
    z.agents
      .filter((a) => a.currentIssue !== null)
      .map((a) => ({
        issue: a.currentIssue,
        rung: 'rung' in a ? a.rung : 0,
        agent: a.role,
      })),
  );

  if (allIssues.length === 0) {
    const emptyItem = document.createElement('li');
    emptyItem.textContent = 'No active issues';
    emptyItem.style.color = '#9ca3af';
    issuesList.appendChild(emptyItem);
  } else {
    const uniqueIssues = Array.from(new Map(allIssues.map((i) => [i.issue, i])).values());
    uniqueIssues.forEach((item) => {
      const li = document.createElement('li');
      li.style.cssText = `
        padding: 0.5rem 0;
        border-bottom: 1px solid #f3f4f6;
      `;

      const issueNum = document.createElement('div');
      issueNum.style.fontWeight = '500';
      issueNum.textContent = `#${item.issue}`;

      const agentInfo = document.createElement('div');
      agentInfo.style.cssText = 'color: #6b7280; font-size: 0.75rem;';
      agentInfo.textContent = `Agent: ${item.agent}`;

      li.appendChild(issueNum);
      li.appendChild(agentInfo);
      issuesList.appendChild(li);
    });
  }

  issuesSection.appendChild(issuesList);

  // Dock queue
  const dockSection = document.createElement('section');
  dockSection.setAttribute('aria-label', 'Dock Queue');
  dockSection.style.cssText = `
    padding: 1rem;
    border-bottom: 1px solid #e5e7eb;
  `;

  const dockTitle = document.createElement('h4');
  dockTitle.textContent = `Dock Queue (${factory.dockQueue.length})`;
  dockTitle.style.cssText = `
    margin: 0 0 0.75rem 0;
    font-size: 0.875rem;
    font-weight: 600;
  `;
  dockSection.appendChild(dockTitle);

  const dockList = document.createElement('ul');
  dockList.style.cssText = `
    list-style: none;
    padding: 0;
    margin: 0;
  `;

  if (factory.dockQueue.length === 0) {
    const emptyItem = document.createElement('li');
    emptyItem.textContent = 'No PRs waiting';
    emptyItem.style.color = '#9ca3af';
    dockList.appendChild(emptyItem);
  } else {
    factory.dockQueue.forEach((pr) => {
      const li = document.createElement('li');
      li.style.cssText = `
        padding: 0.5rem 0;
        border-bottom: 1px solid #f3f4f6;
      `;

      const prNum = document.createElement('div');
      prNum.style.fontWeight = '500';
      prNum.textContent = `PR #${pr.number}`;

      const waitingText = formatWaitingTime(pr.waitingMs);
      const waitInfo = document.createElement('div');
      waitInfo.style.cssText = 'color: #6b7280; font-size: 0.75rem;';
      waitInfo.textContent = `Waiting ${waitingText}`;

      li.appendChild(prNum);
      li.appendChild(waitInfo);
      dockList.appendChild(li);
    });
  }

  dockSection.appendChild(dockList);

  // Controls
  const controls = document.createElement('div');
  controls.style.cssText = `
    padding: 1rem;
    display: flex;
    gap: 0.5rem;
  `;

  const closeButton = document.createElement('button');
  closeButton.textContent = 'Close Panel';
  closeButton.setAttribute('aria-label', 'Close factory panel');
  closeButton.style.cssText = `
    flex: 1;
    padding: 0.5rem;
    background: #f3f4f6;
    border: 1px solid #d1d5db;
    border-radius: 0.375rem;
    cursor: pointer;
    font-size: 0.875rem;
    font-weight: 500;
  `;
  closeButton.addEventListener('click', options.onClose);
  closeButton.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      options.onClose();
    }
  });

  const toggleButton = document.createElement('button');
  toggleButton.textContent = factory.isOpen ? 'Close Factory' : 'Open Factory';
  toggleButton.setAttribute(
    'aria-label',
    factory.isOpen ? 'Close this factory' : 'Open this factory',
  );
  toggleButton.style.cssText = `
    flex: 1;
    padding: 0.5rem;
    background: ${factory.isOpen ? '#fecaca' : '#86efac'};
    border: none;
    border-radius: 0.375rem;
    cursor: pointer;
    font-size: 0.875rem;
    font-weight: 600;
    color: ${factory.isOpen ? '#991b1b' : '#166534'};
  `;
  toggleButton.addEventListener('click', () => {
    if (factory.isOpen) {
      if (confirm(`Close factory ${factory.name}? Running work will finish, but no new issues will be taken.`)) {
        sendCommand.send({
          type: 'factory.close',
          factoryId: factory.id,
        });
      }
    } else {
      sendCommand.send({
        type: 'factory.open',
        factoryId: factory.id,
      });
    }
  });

  controls.appendChild(toggleButton);
  controls.appendChild(closeButton);

  panel.appendChild(header);
  panel.appendChild(issuesSection);
  panel.appendChild(dockSection);
  panel.appendChild(controls);

  return panel;
}

function formatWaitingTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h`;
}
