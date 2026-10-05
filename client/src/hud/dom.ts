export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts: { cls?: string; testid?: string; text?: string; label?: string } = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts.cls) node.className = opts.cls;
  if (opts.testid) node.dataset.testid = opts.testid;
  if (opts.text !== undefined) node.textContent = opts.text;
  if (opts.label) node.setAttribute('aria-label', opts.label);
  if (node instanceof HTMLButtonElement) node.type = 'button';
  return node;
}

/** A modal dialog inside a backdrop, both hidden until opened. */
export function modalShell(
  root: HTMLElement,
  opts: { cls: string; testid: string; titleId: string; alert?: boolean },
): { backdrop: HTMLElement; dialog: HTMLElement } {
  const backdrop = el('div', { cls: 'ge-modal-backdrop', testid: `${opts.testid}-backdrop` });
  const dialog = el('div', { cls: `${opts.cls} ge-modal`, testid: opts.testid });
  dialog.setAttribute('role', opts.alert ? 'alertdialog' : 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', opts.titleId);
  dialog.tabIndex = -1;
  dialog.hidden = true;
  backdrop.hidden = true;
  backdrop.append(dialog);
  root.append(backdrop);
  return { backdrop, dialog };
}
