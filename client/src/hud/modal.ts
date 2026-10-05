const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

export interface Modal {
  open(): void;
  close(): void;
  isOpen(): boolean;
}

/**
 * Show `dialog` modally: focus moves in, Tab stays inside, Esc calls `onEscape`
 * (or closes), and focus returns to whatever had it before.
 */
export function makeModal(
  dialog: HTMLElement,
  backdrop: HTMLElement,
  options: { onEscape?: () => void } = {},
): Modal {
  let opener: HTMLElement | null = null;
  let shown = false;

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      (options.onEscape ?? close)();
    } else if (e.key === 'Tab') {
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  function open(): void {
    if (shown) return;
    shown = true;
    const active = document.activeElement;
    opener = active instanceof HTMLElement && active !== document.body ? active : null;
    dialog.hidden = false;
    backdrop.hidden = false;
    document.addEventListener('keydown', onKey, true);
    (dialog.querySelector<HTMLElement>(FOCUSABLE) ?? dialog).focus();
  }

  function close(): void {
    if (!shown) return;
    shown = false;
    dialog.hidden = true;
    backdrop.hidden = true;
    document.removeEventListener('keydown', onKey, true);
    if (opener?.isConnected) opener.focus();
    opener = null;
  }

  return { open, close, isOpen: () => shown };
}
