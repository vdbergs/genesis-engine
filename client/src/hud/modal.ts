const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

export interface Modal {
  open(options?: { focus?: boolean }): void;
  close(options?: { restoreFocus?: boolean }): void;
  isOpen(): boolean;
}

interface ModalEntry {
  dialog: HTMLElement;
  backdrop: HTMLElement;
  onEscape?: () => void;
  focusDialog: boolean;
  fallbackFocus?: HTMLElement;
  opener: HTMLElement | null;
  // Tab is only held inside once focus was moved in.
  trapping: boolean;
  onClosed?: () => void;
}

function focusEntry(entry: ModalEntry): void {
  const first = entry.focusDialog ? null : entry.dialog.querySelector<HTMLElement>(FOCUSABLE);
  (first ?? entry.dialog).focus();
}

// Global modal manager: one focus trap, one visible modal, Esc closes only the top.
// Modals stack: opening a new one suspends (hides) the previous top; closing the top
// resumes the one below it. Every entry is on the stack at most once.
class ModalManager {
  private stack: ModalEntry[] = [];
  private onKey = (e: KeyboardEvent): void => {
    const top = this.top();
    if (!top) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      (top.onEscape ?? (() => this.close(top)))();
    } else if (e.key === 'Tab') {
      if (!top.trapping) return;
      const items = [...top.dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) {
        e.preventDefault();
        top.dialog.focus();
        return;
      }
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

  open(entry: ModalEntry, focus: boolean): void {
    if (this.stack.includes(entry)) return;
    const active = document.activeElement;
    entry.opener =
      active instanceof HTMLElement && active !== document.body
        ? active
        : (entry.fallbackFocus ?? null);

    const below = this.top();
    if (below) below.backdrop.hidden = true;
    else document.addEventListener('keydown', this.onKey, true);

    entry.dialog.hidden = false;
    entry.backdrop.hidden = false;
    this.stack.push(entry);
    entry.trapping = focus;
    if (focus) focusEntry(entry);
  }

  /** Close one entry wherever it sits in the stack. */
  close(entry: ModalEntry, restoreFocus = true): void {
    const index = this.stack.indexOf(entry);
    if (index < 0) return;
    const wasTop = index === this.stack.length - 1;
    const hadFocus = entry.dialog.contains(document.activeElement);
    this.stack.splice(index, 1);

    entry.dialog.hidden = true;
    entry.backdrop.hidden = true;
    const opener = entry.opener;
    entry.opener = null;
    entry.onClosed?.();

    if (this.stack.length === 0) {
      document.removeEventListener('keydown', this.onKey, true);
      if (restoreFocus) {
        const target = opener?.isConnected ? opener : entry.fallbackFocus;
        if (target?.isConnected) target.focus();
      }
    } else if (wasTop) {
      const next = this.top()!;
      next.backdrop.hidden = false;
      // Never leave focus on the hidden dialog, even when the caller skips restoring it.
      if (restoreFocus || hadFocus) {
        next.trapping = true;
        focusEntry(next);
      }
    }
  }

  closeAll(): void {
    while (this.stack.length > 0) this.close(this.top()!);
  }

  top(): ModalEntry | undefined {
    return this.stack[this.stack.length - 1];
  }
}

const manager = new ModalManager();

/** Close every open modal, top first. */
export function closeAllModals(): void {
  manager.closeAll();
}

/**
 * Show `dialog` modally: focus moves in, Tab stays inside, Esc calls `onEscape`
 * (or closes), and focus returns to whatever had it before. Modals stack: a new
 * one hides the previous until it closes, and only the top one traps focus.
 * `fallbackFocus` receives focus on close when nothing had it at open.
 */
export function makeModal(
  dialog: HTMLElement,
  backdrop: HTMLElement,
  options: { onEscape?: () => void; focusDialog?: boolean; fallbackFocus?: HTMLElement } = {},
): Modal {
  let shown = false;
  const entry: ModalEntry = {
    dialog,
    backdrop,
    onEscape: options.onEscape,
    focusDialog: options.focusDialog ?? false,
    fallbackFocus: options.fallbackFocus,
    opener: null,
    trapping: false,
    // The manager can close an entry itself (default Esc, closeAll).
    onClosed: () => {
      shown = false;
    },
  };

  return {
    open(openOptions) {
      if (shown) return;
      shown = true;
      manager.open(entry, openOptions?.focus !== false);
    },
    close(closeOptions) {
      if (!shown) return;
      shown = false;
      manager.close(entry, closeOptions?.restoreFocus !== false);
    },
    isOpen: () => shown,
  };
}
