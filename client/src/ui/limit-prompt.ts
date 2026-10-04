/**
 * Limit prompt: modal shown when weekly Claude limit is reached.
 *
 * Allows the user to:
 * - Raise the limit to a new percentage
 * - Keep factories closed until the next reset
 */

import { createDialog, getDialogContent } from './dialog';
import type { Usage } from '@world/types';
import type { CommandSender } from '../commands';

interface LimitPromptOptions {
  usage: Usage;
  raiseOptions: number[];
  sendCommand: CommandSender;
}

export function createLimitPrompt(options: LimitPromptOptions): {
  element: HTMLElement;
  show: () => void;
  hide: () => void;
} {
  const { usage, raiseOptions, sendCommand } = options;

  const dialog = createDialog({
    title: 'Weekly Limit Reached',
    onBackdropClick: () => {},
  });
  dialog.element.setAttribute('data-testid', 'limit-prompt-dialog');

  const content = getDialogContent(dialog.element);
  content.style.cssText += 'max-width: 500px;';

  // Message
  const message = document.createElement('p');
  message.style.cssText = `
    margin: 0 0 1.5rem 0;
    color: #374151;
    line-height: 1.5;
  `;
  message.textContent =
    'Weekly Claude usage has reached 50% of your allocation. Choose whether to raise the limit or wait until the next weekly reset.';
  content.appendChild(message);

  // Usage info
  const infoBox = document.createElement('div');
  infoBox.setAttribute('aria-live', 'polite');
  infoBox.style.cssText = `
    background: #fef2f2;
    border: 1px solid #fecaca;
    border-radius: 0.375rem;
    padding: 1rem;
    margin-bottom: 1.5rem;
    font-size: 0.875rem;
  `;

  const usageDiv = document.createElement('div');
  usageDiv.style.marginBottom = '0.5rem';
  const usageLabel = document.createElement('strong');
  usageLabel.textContent = 'Current usage: ';
  const usageValue = document.createTextNode(`${Math.round(usage.weeklyFraction * 100)}%`);
  usageDiv.appendChild(usageLabel);
  usageDiv.appendChild(usageValue);

  const limitDiv = document.createElement('div');
  limitDiv.style.marginBottom = '0.5rem';
  const limitLabel = document.createElement('strong');
  limitLabel.textContent = 'Weekly limit: ';
  const limitValue = document.createTextNode(`${Math.round(usage.currentLimit * 100)}%`);
  limitDiv.appendChild(limitLabel);
  limitDiv.appendChild(limitValue);

  const resetDiv = document.createElement('div');
  const resetLabel = document.createElement('strong');
  resetLabel.textContent = 'Resets: ';
  const weeklyResetDate = new Date(usage.weeklyResetsAtMs);
  const resetValue = document.createTextNode(
    `${weeklyResetDate.toLocaleDateString()} at ${weeklyResetDate.toLocaleTimeString()}`,
  );
  resetDiv.appendChild(resetLabel);
  resetDiv.appendChild(resetValue);

  infoBox.appendChild(usageDiv);
  infoBox.appendChild(limitDiv);
  infoBox.appendChild(resetDiv);
  content.appendChild(infoBox);

  // Raise options
  const optionsDiv = document.createElement('fieldset');
  optionsDiv.style.cssText = `
    border: none;
    padding: 0;
    margin: 0 0 1.5rem 0;
  `;

  const legend = document.createElement('legend');
  legend.textContent = 'Raise limit to:';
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

  raiseOptions.forEach((pct) => {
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
    radio.name = 'raise-option';
    radio.value = String(pct);
    radio.style.cursor = 'pointer';

    const text = document.createElement('span');
    text.textContent = `${Math.round(pct * 100)}%`;

    label.appendChild(radio);
    label.appendChild(text);
    radioGroup.appendChild(label);
  });

  optionsDiv.appendChild(radioGroup);
  content.appendChild(optionsDiv);

  // Buttons
  const buttonContainer = document.createElement('div');
  buttonContainer.style.cssText = `
    display: flex;
    gap: 0.75rem;
    margin-top: 1.5rem;
  `;

  const keepClosedButton = document.createElement('button');
  keepClosedButton.textContent = 'Keep Closed Until Reset';
  keepClosedButton.setAttribute('aria-label', 'Keep all factories closed until the weekly limit resets');
  keepClosedButton.style.cssText = `
    flex: 1;
    padding: 0.75rem;
    background: #f3f4f6;
    border: 1px solid #d1d5db;
    border-radius: 0.375rem;
    cursor: pointer;
    font-weight: 600;
    font-size: 0.875rem;
  `;
  keepClosedButton.addEventListener('click', () => {
    sendCommand.send({
      type: 'usage.keepClosed',
    });
    dialog.hide();
  });

  const raiseButton = document.createElement('button');
  raiseButton.textContent = 'Raise Limit';
  raiseButton.setAttribute('aria-label', 'Raise the weekly limit to the selected percentage');
  raiseButton.style.cssText = `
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
  raiseButton.addEventListener('click', () => {
    const selected = radioGroup.querySelector('input[type="radio"]:checked') as HTMLInputElement | null;
    if (selected) {
      const pct = parseFloat(selected.value);
      sendCommand.send({
        type: 'usage.raiseLimit',
        newLimit: pct,
      });
      dialog.hide();
    } else {
      alert('Please select a limit option');
    }
  });

  buttonContainer.appendChild(keepClosedButton);
  buttonContainer.appendChild(raiseButton);
  content.appendChild(buttonContainer);

  return {
    element: dialog.element,
    show: () => dialog.show(),
    hide: () => dialog.hide(),
  };
}
