/**
 * Accessible dialog/modal component with keyboard trapping and focus management.
 *
 * - Esc closes the dialog
 * - Focus is trapped within the dialog
 * - Focus is returned to the trigger element on close
 */

export interface DialogOptions {
  title: string;
  onClose?: () => void;
  onBackdropClick?: () => void;
}

export function createDialog(options: DialogOptions): {
  element: HTMLElement;
  show: () => void;
  hide: () => void;
  focus: () => void;
} {
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  dialog.className = 'dialog-overlay';
  dialog.style.cssText = `
    display: none;
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    z-index: 1000;
    padding: 2rem;
    align-items: center;
    justify-content: center;
  `;

  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  backdrop.addEventListener('click', () => {
    options.onBackdropClick?.();
  });
  Object.assign(backdrop.style, {
    position: 'absolute',
    inset: 0,
    zIndex: -1,
  });

  const content = document.createElement('div');
  content.className = 'dialog-content';
  content.style.cssText = `
    background: white;
    border-radius: 0.5rem;
    box-shadow: 0 10px 40px rgba(0, 0, 0, 0.2);
    padding: 1.5rem;
    max-width: 90vw;
    max-height: 90vh;
    overflow: auto;
    position: relative;
    z-index: 1;
  `;

  const title = document.createElement('h2');
  title.id = 'dialog-title';
  title.textContent = options.title;
  title.style.cssText = `
    margin: 0 0 1rem 0;
    font-size: 1.5rem;
    font-weight: 600;
  `;
  content.appendChild(title);

  dialog.appendChild(backdrop);
  dialog.appendChild(content);

  let previousFocus: HTMLElement | null = null;
  let isShown = false;

  function show() {
    previousFocus = document.activeElement as HTMLElement;
    dialog.style.display = 'flex';
    isShown = true;
    focusFirstFocusable();
  }

  function hide() {
    dialog.style.display = 'none';
    isShown = false;
    options.onClose?.();
    if (previousFocus) {
      previousFocus.focus();
    }
  }

  function focusFirstFocusable() {
    const focusable = content.querySelectorAll(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    if (focusable.length > 0) {
      (focusable[0] as HTMLElement).focus();
    }
  }

  function focus() {
    focusFirstFocusable();
  }

  // Keyboard handling
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      hide();
    }

    // Focus trap
    if (isShown && e.key === 'Tab') {
      const focusable = Array.from(
        content.querySelectorAll(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ) as HTMLElement[];

      if (focusable.length === 0) return;

      const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
      let nextIndex = currentIndex;

      if (e.shiftKey) {
        nextIndex = currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1;
      } else {
        nextIndex = currentIndex === focusable.length - 1 ? 0 : currentIndex + 1;
      }

      e.preventDefault();
      focusable[nextIndex].focus();
    }
  });

  return { element: dialog, show, hide, focus };
}

export function getDialogContent(dialog: HTMLElement): HTMLElement {
  return dialog.querySelector('.dialog-content') as HTMLElement;
}
