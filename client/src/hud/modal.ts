const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

export interface Modal {
  /**
   * Show the modal. `focus: false` shows it without taking focus or trapping Tab
   * (a panel opened by selecting in the scene); a later `open()` with focus makes it modal.
   */
  open(options?: { focus?: boolean }): void;
  /** Hide it. `restoreFocus: false` skips returning focus to the opener. */
  close(options?: { restoreFocus?: boolean }): void;
  isOpen(): boolean;
}

interface ModalEntry {
  dialog: HTMLElement;
  backdrop: HTMLElement;
  onEscape?: () => void;
  focusDialog: boolean;
  fallbackFocus?: HTMLElement;
  /** What had focus when it opened; focus goes back there on close. */
  opener: HTMLElement | null;
  /** Holds focus and Tab. False while shown with `focus: false`. */
  trapping: boolean;
  onClosed(): void;
}

const visible = (node: HTMLElement | null | undefined): node is HTMLElement =>
  !!node && node.isConnected && !node.closest('[hidden]');

/**
 * One manager for every modal in the HUD: only the top modal is shown, it alone traps
 * focus, and Esc reaches only it. Opening a modal while another is shown hides the one
 * below until the new one closes; it then comes back with focus. Every entry is on the
 * stack at most once, wherever it is closed from.
 */
class ModalManager {
  private stack: ModalEntry[] = [];

  /** Capture phase: the top modal gets Esc and Tab before anything else. */
  private onKey = (e: KeyboardEvent): void => {
    this.prune();
    const top = this.top();
    if (!top) return;
    if (e.key === 'Escape') {
      // A panel shown without focus behaves like the old non-modal panel: other dialogs
      // handle Esc first (see onPassiveEscape).
      if (!top.trapping && !top.dialog.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.escape(top);
    } else if (e.key === 'Tab' && top.trapping) {
      const items = [...top.dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const active = document.activeElement;
      if (items.length === 0) {
        e.preventDefault();
        top.dialog.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (active === top.dialog || !top.dialog.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  /** Bubble phase: Esc closes a passively shown top panel unless something else took it. */
  private onPassiveEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    this.prune();
    const top = this.top();
    if (!top || top.trapping) return;
    e.preventDefault();
    this.escape(top);
  };

  open(entry: ModalEntry, focus: boolean): void {
    this.prune();
    if (this.stack.includes(entry)) {
      if (focus && !entry.trapping) this.trap(entry);
      return;
    }
    const active = document.activeElement;
    entry.opener =
      active instanceof HTMLElement && active !== document.body
        ? active
        : (entry.fallbackFocus ?? null);
    entry.trapping = focus;
    entry.dialog.setAttribute('aria-modal', String(focus));
    entry.dialog.hidden = false;

    const below = this.top();
    if (!below) {
      document.addEventListener('keydown', this.onKey, true);
      document.addEventListener('keydown', this.onPassiveEscape);
    }
    if (below && !focus && below.trapping) {
      // A passive panel never covers a modal the user is answering: it waits beneath.
      entry.backdrop.hidden = true;
      this.stack.splice(this.stack.length - 1, 0, entry);
      return;
    }
    if (below) below.backdrop.hidden = true;
    entry.backdrop.hidden = false;
    this.stack.push(entry);
    if (focus) focusEntry(entry);
  }

  /** Close one entry wherever it sits in the stack. */
  close(entry: ModalEntry, restoreFocus: boolean): void {
    const index = this.stack.indexOf(entry);
    if (index < 0) return;
    const wasTop = index === this.stack.length - 1;
    const hadFocus = entry.dialog.contains(document.activeElement);
    this.stack.splice(index, 1);
    entry.dialog.hidden = true;
    entry.backdrop.hidden = true;
    const opener = entry.opener;
    entry.opener = null;
    entry.trapping = false;
    entry.onClosed();
    this.prune();

    const next = this.top();
    if (!next) {
      document.removeEventListener('keydown', this.onKey, true);
      document.removeEventListener('keydown', this.onPassiveEscape);
    } else if (wasTop) {
      next.backdrop.hidden = false;
    }
    if (!wasTop) return;

    if (next?.trapping && (restoreFocus || hadFocus)) {
      focusEntry(next);
    } else if (restoreFocus) {
      const target = visible(opener) ? opener : entry.fallbackFocus;
      if (visible(target)) target.focus();
    }
    // Never leave focus on a hidden dialog.
    if (entry.dialog.contains(document.activeElement))
      (document.activeElement as HTMLElement).blur();
  }

  closeAll(): void {
    while (this.stack.length > 0) this.close(this.top()!, true);
  }

  private escape(entry: ModalEntry): void {
    if (entry.onEscape) entry.onEscape();
    else this.close(entry, true);
  }

  private trap(entry: ModalEntry): void {
    entry.trapping = true;
    entry.dialog.setAttribute('aria-modal', 'true');
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !entry.dialog.contains(active))
      entry.opener = active;
    if (entry === this.top()) focusEntry(entry);
  }

  /** Drop entries whose dialog was removed from the page (a destroyed panel). */
  private prune(): void {
    const gone = this.stack.filter((entry) => !entry.dialog.isConnected);
    if (gone.length === 0) return;
    this.stack = this.stack.filter((entry) => entry.dialog.isConnected);
    for (const entry of gone) {
      entry.opener = null;
      entry.trapping = false;
      entry.onClosed();
    }
    const top = this.top();
    if (top) top.backdrop.hidden = false;
    else {
      document.removeEventListener('keydown', this.onKey, true);
      document.removeEventListener('keydown', this.onPassiveEscape);
    }
  }

  private top(): ModalEntry | undefined {
    return this.stack[this.stack.length - 1];
  }
}

function focusEntry(entry: ModalEntry): void {
  const first = entry.focusDialog ? null : entry.dialog.querySelector<HTMLElement>(FOCUSABLE);
  (first ?? entry.dialog).focus();
}

const manager = new ModalManager();

/** Close every open modal, top first. */
export function closeAllModals(): void {
  manager.closeAll();
}

/**
 * Show `dialog` modally through the shared manager: focus moves in (the first control,
 * or the dialog itself with `focusDialog`), Tab stays inside, Esc calls `onEscape` (or
 * closes), and focus returns to whatever had it before, else to `fallbackFocus`.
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
    // The manager can close an entry itself (default Esc, closeAllModals, removal).
    onClosed: () => {
      shown = false;
    },
  };

  return {
    open(openOptions) {
      shown = true;
      manager.open(entry, openOptions?.focus !== false);
    },
    close(closeOptions) {
      if (!shown) return;
      manager.close(entry, closeOptions?.restoreFocus !== false);
    },
    isOpen: () => shown,
  };
}
