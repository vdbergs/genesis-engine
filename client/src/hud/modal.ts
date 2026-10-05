const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

export interface Modal {
  open(options?: { focus?: boolean }): void;
  close(): void;
  isOpen(): boolean;
}

interface ModalEntry {
  dialog: HTMLElement;
  backdrop: HTMLElement;
  onEscape?: () => void;
  focusDialog: boolean;
  opener: HTMLElement | null;
}

function focusEntry(entry: ModalEntry): void {
  const first = entry.focusDialog ? null : entry.dialog.querySelector<HTMLElement>(FOCUSABLE);
  (first ?? entry.dialog).focus();
}

// Global modal manager: one focus trap, one active modal, Esc closes only the top.
class ModalManager {
  private stack: ModalEntry[] = [];
  private onKey = (e: KeyboardEvent): void => {
    const top = this.stack[this.stack.length - 1];
    if (!top) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      (top.onEscape ?? (() => this.closeTop()))();
    } else if (e.key === 'Tab') {
      const items = [...top.dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (active === top.dialog || !top.dialog.contains(active)) {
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

  open(entry: ModalEntry, focus: boolean = true): void {
    const active = document.activeElement;
    entry.opener = active instanceof HTMLElement && active !== document.body ? active : null;
    entry.dialog.hidden = false;
    entry.backdrop.hidden = false;

    if (this.stack.length === 0) {
      document.addEventListener('keydown', this.onKey, true);
    }
    this.stack.push(entry);
    if (focus) {
      focusEntry(entry);
    }
  }

  closeTop(): void {
    const top = this.stack.pop();
    if (!top) return;

    top.dialog.hidden = true;
    top.backdrop.hidden = true;

    if (this.stack.length === 0) {
      document.removeEventListener('keydown', this.onKey, true);
      if (top.opener?.isConnected) top.opener.focus();
    } else {
      const next = this.stack[this.stack.length - 1]!;
      focusEntry(next);
    }
    top.opener = null;
  }

  closeAll(): void {
    while (this.stack.length > 0) {
      this.closeTop();
    }
  }

  top(): ModalEntry | undefined {
    return this.stack[this.stack.length - 1];
  }

  isAnyOpen(): boolean {
    return this.stack.length > 0;
  }
}

const manager = new ModalManager();

/**
 * Show `dialog` modally: focus moves in, Tab stays inside, Esc calls `onEscape`
 * (or closes), and focus returns to whatever had it before. Only one modal is
 * active at a time; opening a new one closes the previous.
 */
export function makeModal(
  dialog: HTMLElement,
  backdrop: HTMLElement,
  options: { onEscape?: () => void; focusDialog?: boolean } = {},
): Modal {
  const entry: ModalEntry = {
    dialog,
    backdrop,
    onEscape: options.onEscape,
    focusDialog: options.focusDialog ?? false,
    opener: null,
  };
  let shown = false;

  function open(openOptions?: { focus?: boolean }): void {
    if (shown) return;
    shown = true;
    manager.open(entry, openOptions?.focus !== false);
  }

  function close(): void {
    if (!shown) return;
    shown = false;
    // Only close if we're the top modal.
    if (manager.top() === entry) {
      manager.closeTop();
    }
  }

  return { open, close, isOpen: () => shown };
}
