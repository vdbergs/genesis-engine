import { issueUrl, referenceName, type ReferenceList, type ReferencesApi } from '../data';

export interface ReferencesPanel {
  open(): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

const STATUS_LABEL = { new: 'New', briefed: 'Briefed', applied: 'Applied' } as const;
/** The server's limit is 10 MB; check early so a big file fails before the upload. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts: { cls?: string; testid?: string; text?: string } = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts.cls) node.className = opts.cls;
  if (opts.testid) node.dataset.testid = opts.testid;
  if (opts.text !== undefined) node.textContent = opts.text;
  return node;
}

/** The file's bytes as base64, without the data-URL prefix. */
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('could not read the file'));
    reader.readAsDataURL(file);
  });
}

/**
 * The reference board: the owner uploads an image plus a note (saved through a PR with a
 * brief stub, which the CEO then picks up), and sees each reference's status and issues.
 */
export function mountReferencesPanel(root: HTMLElement, api: ReferencesApi): ReferencesPanel {
  const launcher = el('div', { cls: 'ge-panel ge-ref-controls', testid: 'references-controls' });
  const openBtn = el('button', { cls: 'ge-btn', testid: 'references-open', text: 'References' });
  openBtn.type = 'button';
  launcher.append(openBtn);

  const backdrop = el('div', { cls: 'ge-con-backdrop', testid: 'references-backdrop' });
  backdrop.hidden = true;
  const dialog = el('section', { cls: 'ge-panel ge-console', testid: 'references-panel' });
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'ge-ref-title');
  dialog.tabIndex = -1;

  const head = el('header', { cls: 'ge-con-head' });
  const title = el('h2', { cls: 'ge-con-title', text: 'References' });
  title.id = 'ge-ref-title';
  const closeX = el('button', { cls: 'ge-agent-close', testid: 'references-close', text: '×' });
  closeX.type = 'button';
  closeX.setAttribute('aria-label', 'Close references');
  head.append(title, closeX);

  const body = el('div', { cls: 'ge-con-body' });
  const form = el('form', { cls: 'ge-con-section', testid: 'references-form' });
  const formTitle = el('h3', { cls: 'ge-con-h3', text: 'Add a reference' });
  const intro = el('p', {
    cls: 'ge-con-intro',
    text: 'A PNG or JPG plus a note on what you like about it. It is added through a PR and the CEO writes the brief.',
  });
  const fileRow = el('label', { cls: 'ge-con-row' });
  const fileInput = el('input', { cls: 'ge-con-input', testid: 'references-file' });
  fileInput.type = 'file';
  fileInput.accept = 'image/png,image/jpeg';
  fileRow.append(el('span', { text: 'Image' }), fileInput);
  const noteRow = el('label', { cls: 'ge-con-row' });
  const noteInput = el('textarea', { cls: 'ge-con-input', testid: 'references-note' });
  noteInput.rows = 3;
  noteRow.append(el('span', { text: 'Note' }), noteInput);
  const addBtn = el('button', {
    cls: 'ge-btn ge-btn-primary',
    testid: 'references-add',
    text: 'Add reference',
  });
  addBtn.type = 'submit';
  const status = el('p', { cls: 'ge-con-status', testid: 'references-status' });
  status.setAttribute('role', 'status');
  form.append(formTitle, intro, fileRow, noteRow, addBtn, status);

  const listTitle = el('h3', { cls: 'ge-con-h3', text: 'Board' });
  const list = el('ul', { cls: 'ge-ref-list', testid: 'references-list' });
  body.append(form, listTitle, list);
  dialog.append(head, body);
  backdrop.append(dialog);
  root.append(launcher, backdrop);

  let loadToken = 0;
  let busy = false;

  function render(board: ReferenceList): void {
    list.replaceChildren();
    if (board.references.length === 0) {
      list.append(el('li', { cls: 'ge-con-hint', text: 'No references yet.' }));
      return;
    }
    for (const ref of board.references) {
      const item = el('li', { cls: 'ge-ref-item', testid: `reference-${ref.number}` });
      const img = el('img', { cls: 'ge-ref-thumb' });
      img.src = api.imageUrl(ref);
      img.alt = `Reference ${ref.number}: ${ref.name}`;
      const info = el('div');
      const nn = String(ref.number).padStart(2, '0');
      info.append(
        el('strong', { text: `${nn} ${ref.name}` }),
        document.createTextNode(` · ${ref.addedAt} `),
      );
      const badge = el('span', {
        cls: `ge-ref-status ge-ref-${ref.status}`,
        testid: 'reference-status',
        text: STATUS_LABEL[ref.status],
      });
      info.append(badge);
      const issues = el('div', { cls: 'ge-con-hint', testid: 'reference-issues' });
      if (ref.issueNumbers.length === 0) issues.textContent = 'No issues yet';
      else {
        issues.append('Issues: ');
        ref.issueNumbers.forEach((n, i) => {
          if (i > 0) issues.append(', ');
          const url = issueUrl(board, n);
          if (!url) {
            issues.append(`#${n}`);
            return;
          }
          const a = el('a', { text: `#${n}` });
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          issues.append(a);
        });
      }
      info.append(issues);
      item.append(img, info);
      list.append(item);
    }
  }

  async function load(): Promise<void> {
    const token = ++loadToken;
    try {
      const board = await api.list();
      if (token === loadToken) render(board);
    } catch (err) {
      if (token !== loadToken) return;
      list.replaceChildren(
        el('li', {
          cls: 'ge-con-error',
          text: `Could not load references: ${err instanceof Error ? err.message : String(err)}`,
        }),
      );
    }
  }

  async function add(e: Event): Promise<void> {
    e.preventDefault();
    if (busy) return;
    const file = fileInput.files?.[0];
    if (!file) {
      status.textContent = 'Choose an image first.';
      return;
    }
    if (!referenceName(file.name)) {
      status.textContent = 'Images must be .png or .jpg.';
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      status.textContent = 'That image is over 10 MB.';
      return;
    }
    busy = true;
    addBtn.disabled = true;
    status.textContent = 'Adding the reference and opening a PR…';
    try {
      const note = noteInput.value.trim();
      const result = await api.add({
        filename: file.name,
        data: await readBase64(file),
        ...(note ? { note } : {}),
      });
      if (result.ok) {
        status.textContent = result.message;
        form.reset();
        void load();
      } else {
        status.textContent = result.error;
      }
    } catch (err) {
      status.textContent = `Could not reach the orchestrator: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      busy = false;
      addBtn.disabled = false;
    }
  }

  const isOpen = (): boolean => !backdrop.hidden;

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };

  function open(): void {
    if (isOpen()) return;
    backdrop.hidden = false;
    status.textContent = '';
    document.addEventListener('keydown', onKey, true);
    dialog.focus();
    void load();
  }

  function close(): void {
    if (!isOpen()) return;
    backdrop.hidden = true;
    loadToken += 1;
    document.removeEventListener('keydown', onKey, true);
    openBtn.focus();
  }

  openBtn.addEventListener('click', open);
  closeX.addEventListener('click', close);
  form.addEventListener('submit', (e) => void add(e));

  return {
    open,
    close,
    isOpen,
    destroy() {
      document.removeEventListener('keydown', onKey, true);
      launcher.remove();
      backdrop.remove();
    },
  };
}
