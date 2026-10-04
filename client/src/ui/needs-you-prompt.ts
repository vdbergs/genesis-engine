/**
 * Needs-you prompt: modal shown when an issue escalates beyond the available rungs.
 *
 * Allows the user to:
 * - Retry at a specific rung
 * - Dismiss the escalation
 */

import { createDialog, getDialogContent } from './dialog';
import type { FactoryTier } from '@world/types';
import type { CommandSender } from '../commands';

interface NeedsYouPromptOptions {
  issueNumber: number;
  issueTitle: string;
  factoryName: string;
  factoryTier: FactoryTier;
  maxRungIndex: number;
  sendCommand: CommandSender;
}

export function createNeedsYouPrompt(options: NeedsYouPromptOptions): {
  element: HTMLElement;
  show: () => void;
  hide: () => void;
} {
  const { issueNumber, issueTitle, factoryName, factoryTier, maxRungIndex, sendCommand } = options;

  const dialog = createDialog({
    title: 'Issue Needs You',
    onBackdropClick: () => {},
  });
  dialog.element.setAttribute('data-testid', 'needs-you-prompt-dialog');

  const content = getDialogContent(dialog.element);
  content.style.cssText += 'max-width: 600px;';

  // Issue summary
  const summary = document.createElement('div');
  summary.style.cssText = `
    background: #fef2f2;
    border-left: 4px solid #dc2626;
    padding: 1rem;
    margin-bottom: 1.5rem;
    border-radius: 0.375rem;
  `;

  const issueNumDiv = document.createElement('div');
  issueNumDiv.style.cssText = 'font-weight: 600; margin-bottom: 0.25rem;';
  issueNumDiv.textContent = `Issue #${issueNumber}`;

  const issueTitleDiv = document.createElement('div');
  issueTitleDiv.style.cssText = 'color: #374151; margin-bottom: 0.75rem;';
  issueTitleDiv.textContent = issueTitle;

  const factoryInfoDiv = document.createElement('div');
  factoryInfoDiv.style.cssText = 'font-size: 0.875rem; color: #6b7280;';
  const factoryLabel = document.createTextNode('Factory: ');
  const factoryNameEl = document.createElement('strong');
  factoryNameEl.textContent = factoryName;
  const factoryTierEl = document.createTextNode(` (${factoryTier})`);
  factoryInfoDiv.appendChild(factoryLabel);
  factoryInfoDiv.appendChild(factoryNameEl);
  factoryInfoDiv.appendChild(factoryTierEl);

  summary.appendChild(issueNumDiv);
  summary.appendChild(issueTitleDiv);
  summary.appendChild(factoryInfoDiv);
  content.appendChild(summary);

  // Message
  const message = document.createElement('p');
  message.style.cssText = `
    margin: 0 0 1.5rem 0;
    color: #374151;
    line-height: 1.5;
  `;
  message.textContent =
    'This issue has exhausted all available models. You can retry it at a specific rung or dismiss it.';
  content.appendChild(message);

  // Retry options
  const optionsDiv = document.createElement('fieldset');
  optionsDiv.style.cssText = `
    border: none;
    padding: 0;
    margin: 0 0 1.5rem 0;
  `;

  const legend = document.createElement('legend');
  legend.textContent = 'Retry at rung:';
  legend.style.cssText = `
    font-weight: 600;
    margin-bottom: 0.75rem;
    display: block;
  `;
  optionsDiv.appendChild(legend);

  const radioGroup = document.createElement('div');
  radioGroup.style.cssText = `
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  `;

  const rungLabels: Record<number, string> = {
    '-1': 'Local model',
    '0': 'Muse Spark',
    '1': 'Sonnet',
    '2': 'Opus',
  };

  // Bronze tier can't reach Opus (index 2), so cap at index 1
  const maxAllowedIndex = factoryTier === 'bronze' ? Math.min(maxRungIndex, 1) : maxRungIndex;

  for (let i = 0; i <= maxAllowedIndex && i <= 2; i++) {
    const label = document.createElement('label');
    label.style.cssText = `
      display: flex;
      align-items: center;
      gap: 0.5rem;
      cursor: pointer;
      padding: 0.5rem;
      border-radius: 0.375rem;
    `;
    label.addEventListener('mouseenter', () => {
      label.style.background = '#f3f4f6';
    });
    label.addEventListener('mouseleave', () => {
      label.style.background = '';
    });

    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'rung-option';
    radio.value = String(i);
    radio.style.cursor = 'pointer';

    const text = document.createElement('span');
    text.textContent = rungLabels[i] || `Rung ${i}`;

    label.appendChild(radio);
    label.appendChild(text);
    radioGroup.appendChild(label);
  }

  optionsDiv.appendChild(radioGroup);
  content.appendChild(optionsDiv);

  // Buttons
  const buttonContainer = document.createElement('div');
  buttonContainer.style.cssText = `
    display: flex;
    gap: 0.75rem;
    margin-top: 1.5rem;
  `;

  const dismissButton = document.createElement('button');
  dismissButton.textContent = 'Dismiss';
  dismissButton.setAttribute('aria-label', 'Dismiss this issue without retrying');
  dismissButton.style.cssText = `
    flex: 1;
    padding: 0.75rem;
    background: #f3f4f6;
    border: 1px solid #d1d5db;
    border-radius: 0.375rem;
    cursor: pointer;
    font-weight: 600;
    font-size: 0.875rem;
  `;
  dismissButton.addEventListener('click', () => {
    sendCommand.send({
      type: 'needsYou.dismiss',
      issueNumber,
    });
    dialog.hide();
  });

  const retryButton = document.createElement('button');
  retryButton.textContent = 'Retry';
  retryButton.setAttribute('aria-label', 'Retry the issue at the selected rung');
  retryButton.style.cssText = `
    flex: 1;
    padding: 0.75rem;
    background: #86efac;
    border: none;
    border-radius: 0.375rem;
    cursor: pointer;
    font-weight: 600;
    color: #166534;
    font-size: 0.875rem;
  `;
  retryButton.addEventListener('click', () => {
    const selected = radioGroup.querySelector('input[type="radio"]:checked') as HTMLInputElement | null;
    if (selected) {
      const rungIndex = parseInt(selected.value);
      sendCommand.send({
        type: 'needsYou.retry',
        issueNumber,
        rungIndex,
        tier: factoryTier,
      });
      dialog.hide();
    } else {
      alert('Please select a rung to retry');
    }
  });

  buttonContainer.appendChild(dismissButton);
  buttonContainer.appendChild(retryButton);
  content.appendChild(buttonContainer);

  return {
    element: dialog.element,
    show: () => dialog.show(),
    hide: () => dialog.hide(),
  };
}
