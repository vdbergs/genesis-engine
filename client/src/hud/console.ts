import type { GenesisConfig, ModelDefinition, TierName } from '@config/types';
import {
  diffConfig,
  formatValue,
  pathKey,
  toPatch,
  type ConfigApi,
  type ConfigFieldError,
  type ConfigPayload,
  type BoardApi,
  type WorldStore,
} from '../data';

export interface ManagerConsole {
  open(): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

export interface ConsoleOptions {
  api: ConfigApi;
  /** Where the factories come from; their tiers are edited here. */
  store: WorldStore;
  /** Where a running ticket is parked from; without it the console shows no Park buttons. */
  board?: Pick<BoardApi, 'move'>;
}

type Path = string[];

const TIERS: { id: TierName; label: string; hint: string }[] = [
  { id: 'bronze', label: 'Bronze', hint: 'Experiments. Never uses Opus.' },
  { id: 'silver', label: 'Silver', hint: 'Normal projects. The default.' },
  { id: 'gold', label: 'Gold', hint: 'Must not break. Opus review.' },
];
const EFFORTS = ['low', 'medium'] as const;
const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]';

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

function getIn(root: unknown, path: Path): unknown {
  let node = root;
  for (const key of path) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** Set a value at `path`, creating objects on the way; `undefined` removes the key and empty parents. */
function setIn(root: Record<string, unknown>, path: Path, value: unknown): void {
  const parents: Record<string, unknown>[] = [root];
  for (const key of path.slice(0, -1)) {
    const parent = parents[parents.length - 1]!;
    if (typeof parent[key] !== 'object' || parent[key] === null) {
      if (value === undefined) return;
      parent[key] = {};
    }
    parents.push(parent[key] as Record<string, unknown>);
  }
  const last = path[path.length - 1]!;
  if (value === undefined) delete parents[parents.length - 1]![last];
  else parents[parents.length - 1]![last] = value;
  // Drop objects emptied by the removal (a role's effort, a factory's whole entry).
  for (let i = parents.length - 1; i > 0; i -= 1) {
    if (Object.keys(parents[i]!).length > 0) break;
    delete parents[i - 1]![path[i - 1]!];
  }
}

const isOpus = (key: string, def: ModelDefinition | undefined): boolean =>
  key === 'opus' || /opus/i.test(def?.id ?? '');

const roleLabel = (role: string): string => role.replace(/_/g, ' ');

/**
 * The manager's console: view and edit models, roles, factory tiers and usage
 * limits. It reads the config through `api`, shows what would change, and only
 * the server's answer to a save changes anything. Opened from the HQ button or
 * Shift+M; Esc or Cancel closes it.
 */
export function mountConsole(root: HTMLElement, options: ConsoleOptions): ManagerConsole {
  const { api, store, board } = options;

  const launcher = el('div', { cls: 'ge-panel ge-hq-controls', testid: 'hq-controls' });
  launcher.setAttribute('role', 'group');
  launcher.setAttribute('aria-label', 'HQ controls');
  const openBtn = el('button', {
    cls: 'ge-btn',
    testid: 'console-open',
    text: "Manager's console",
  });
  openBtn.type = 'button';
  openBtn.setAttribute('aria-keyshortcuts', 'Shift+M');
  openBtn.title = 'Shift+M';
  launcher.append(openBtn);

  // Drain and restart: finish running tickets, take nothing new, restart on the new build.
  const drainBtn = el('button', { cls: 'ge-btn', testid: 'console-drain' });
  drainBtn.type = 'button';
  const renderDrainBtn = (): void => {
    drainBtn.textContent = store.getState().draining ? 'Cancel lunch break' : 'Lunch break and restart';
  };
  renderDrainBtn();
  const unsubscribeDrain = store.subscribe('hq', renderDrainBtn);
  drainBtn.addEventListener('click', () => {
    const cancel = store.getState().draining !== null;
    drainBtn.disabled = true;
    void api.requestDrain?.(cancel).then(
      () => {
        drainBtn.disabled = false;
      },
      (err: unknown) => {
        drainBtn.disabled = false;
        drainBtn.title = err instanceof Error ? err.message : String(err);
      },
    );
  });
  if (api.requestDrain) launcher.append(drainBtn);

  const backdrop = el('div', { cls: 'ge-con-backdrop', testid: 'console-backdrop' });
  backdrop.hidden = true;
  const dialog = el('section', { cls: 'ge-panel ge-console', testid: 'manager-console' });
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'ge-con-title');
  dialog.tabIndex = -1;

  const head = el('header', { cls: 'ge-con-head' });
  const title = el('h2', {
    cls: 'ge-con-title',
    testid: 'console-title',
    text: "Manager's console",
  });
  title.id = 'ge-con-title';
  const closeX = el('button', { cls: 'ge-agent-close', testid: 'console-close', text: '×' });
  closeX.type = 'button';
  closeX.setAttribute('aria-label', "Close manager's console");
  head.append(title, closeX);

  const body = el('div', { cls: 'ge-con-body', testid: 'console-body' });
  const foot = el('footer', { cls: 'ge-con-foot' });
  const summary = el('div', { cls: 'ge-con-summary', testid: 'console-error-summary' });
  summary.setAttribute('role', 'alert');
  summary.tabIndex = -1;
  const changesTitle = el('h3', { cls: 'ge-con-h3', text: 'What will change' });
  changesTitle.id = 'ge-con-changes-title';
  const changesList = el('ul', { cls: 'ge-con-changes', testid: 'console-changes' });
  changesList.setAttribute('aria-labelledby', 'ge-con-changes-title');
  const actions = el('div', { cls: 'ge-con-actions' });
  const status = el('p', { cls: 'ge-con-status', testid: 'console-status' });
  status.setAttribute('role', 'status');
  const saveBtn = el('button', {
    cls: 'ge-btn ge-btn-primary',
    testid: 'console-save',
    text: 'Save',
  });
  saveBtn.type = 'button';
  const cancelBtn = el('button', { cls: 'ge-btn', testid: 'console-cancel', text: 'Cancel' });
  cancelBtn.type = 'button';
  actions.append(status, saveBtn, cancelBtn);
  foot.append(summary, changesTitle, changesList, actions);

  // Running tickets, each with a Park button: parking stops the run at its next step boundary.
  const running = el('section', { cls: 'ge-con-running', testid: 'console-running' });
  const runningList = el('ul', { cls: 'ge-con-changes', testid: 'console-running-list' });
  running.append(el('h3', { cls: 'ge-con-h3', text: 'Running tickets' }), runningList);
  const renderRunning = (): void => {
    const state = store.getState();
    const numbers = new Set<number>();
    for (const f of state.factories) {
      for (const z of f.zones) for (const a of z.agents) if (a.role === 'worker' && a.currentIssue !== null) numbers.add(a.currentIssue);
    }
    runningList.replaceChildren();
    for (const n of [...numbers].sort((a, b) => a - b)) {
      const li = el('li');
      const park = el('button', { cls: 'ge-btn', testid: `console-park-${n}`, text: 'Park' });
      park.type = 'button';
      park.addEventListener('click', () => {
        park.disabled = true;
        void board?.move(n, 'parked').then(
          (outcome) => {
            if (!outcome.ok) {
              park.disabled = false;
              park.title = outcome.error;
            }
          },
          (err: unknown) => {
            park.disabled = false;
            park.title = err instanceof Error ? err.message : String(err);
          },
        );
      });
      li.append(el('span', { text: `#${n} ${state.issueTitles[String(n)] ?? ''} ` }), park);
      runningList.append(li);
    }
    running.hidden = numbers.size === 0;
  };
  renderRunning();
  const unsubscribeRunning = store.subscribe('factories', renderRunning);

  dialog.append(head, body, ...(board ? [running] : []), foot);
  backdrop.append(dialog);
  root.append(launcher, backdrop);

  let payload: ConfigPayload | null = null;
  let original: GenesisConfig | null = null;
  let draft: GenesisConfig | null = null;
  let errors = new Map<string, string>();
  let saving = false;
  let discardArmed = false;
  let opener: HTMLElement | null = null;
  let raiseBox: HTMLInputElement | null = null;
  let raiseRow: HTMLElement | null = null;
  let ladderBox: HTMLElement | null = null;
  const errorSlots = new Map<string, HTMLElement>();
  const controls = new Map<string, HTMLElement>();
  let loadToken = 0;

  const draftObj = (): Record<string, unknown> => draft as unknown as Record<string, unknown>;

  /** A labelled control with a slot for the server's error next to it. */
  function field(path: Path, label: string, control: HTMLElement, cls = ''): HTMLElement {
    const key = pathKey(path);
    const row = el('div', { cls: `ge-con-row ${cls}`.trim() });
    const id = `ge-con-${key.replace(/[^\w-]/g, '_')}`;
    control.id = id;
    control.dataset.testid = `console-field-${key}`;
    control.dataset.path = key;
    const lab = el('label', { cls: 'ge-con-label', text: label });
    lab.htmlFor = id;
    const err = el('p', { cls: 'ge-con-error', testid: `console-error-${key}` });
    err.id = `${id}-error`;
    err.hidden = true;
    control.setAttribute('aria-describedby', err.id);
    errorSlots.set(key, err);
    controls.set(key, control);
    row.append(lab, control, err);
    return row;
  }

  function modelSelect(
    path: Path,
    label: string,
    opts: { exclude?: (k: string) => boolean; none?: string },
  ): HTMLElement {
    const models = payload!.config.models as Record<string, ModelDefinition>;
    const select = el('select', { cls: 'ge-con-input' });
    if (opts.none) select.append(new Option(opts.none, ''));
    for (const [key, def] of Object.entries(models)) {
      if (opts.exclude?.(key)) continue;
      select.append(new Option(`${key} · ${def.id}`, key));
    }
    select.value = (getIn(draft, path) as string | undefined) ?? '';
    select.addEventListener('change', () =>
      edit(path, select.value === '' ? undefined : select.value),
    );
    return field(path, label, select);
  }

  function effortSelect(path: Path, label: string): HTMLElement {
    const select = el('select', { cls: 'ge-con-input' });
    select.append(new Option('(none)', ''));
    for (const effort of EFFORTS) select.append(new Option(effort, effort));
    select.value = (getIn(draft, path) as string | undefined) ?? '';
    select.addEventListener('change', () =>
      edit(path, select.value === '' ? undefined : select.value),
    );
    return field(path, label, select);
  }

  function percentInput(path: Path, label: string, hint: string): HTMLElement {
    const input = el('input', { cls: 'ge-con-input ge-con-num' });
    input.type = 'number';
    input.min = '0';
    input.max = '100';
    input.step = '5';
    const current = getIn(draft, path);
    input.value = typeof current === 'number' ? String(Math.round(current * 100)) : '';
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      // Anything that is not a number goes to the server as typed, so its error shows here.
      const n = Number(raw);
      edit(path, raw === '' || !Number.isFinite(n) ? raw : Math.round(n) / 100);
    });
    const row = field(path, label, input, 'ge-con-percent');
    row.append(el('span', { cls: 'ge-con-hint', text: hint }));
    return row;
  }

  function section(titleText: string, testid: string, intro?: string): HTMLElement {
    const sec = el('section', { cls: 'ge-con-section', testid });
    const h = el('h3', { cls: 'ge-con-h3', text: titleText });
    sec.append(h);
    if (intro) sec.append(el('p', { cls: 'ge-con-intro', text: intro }));
    return sec;
  }

  function tierPicker(): HTMLElement {
    const sec = section(
      'Factory tiers',
      'console-tiers',
      'Each factory has a tier. It decides who reviews its work and how far a stuck issue may climb.',
    );
    const factories = store.getState().factories;
    if (factories.length === 0) {
      sec.append(el('p', { cls: 'ge-con-intro', text: 'No factories yet.' }));
      return sec;
    }
    for (const factory of factories) {
      const path = ['factories', factory.id, 'tier'];
      const key = pathKey(path);
      const set = el('fieldset', {
        cls: 'ge-con-tierset',
        testid: `console-factory-${factory.id}`,
      });
      set.append(el('legend', { text: factory.name }));
      const current = (getIn(draft, path) as TierName | undefined) ?? factory.tier;
      const group = el('div', { cls: 'ge-con-tiers' });
      for (const tier of TIERS) {
        const id = `ge-con-tier-${factory.id.replace(/[^\w-]/g, '_')}-${tier.id}`;
        const label = el('label', {
          cls: `ge-con-tier ge-con-tier-${tier.id}`,
          testid: `console-tier-label-${factory.id}-${tier.id}`,
        });
        label.htmlFor = id;
        const radio = el('input', { testid: `console-tier-${factory.id}-${tier.id}` });
        radio.type = 'radio';
        radio.name = `ge-con-tier-${factory.id}`;
        radio.id = id;
        radio.value = tier.id;
        radio.checked = tier.id === current;
        radio.dataset.path = key;
        radio.setAttribute(
          'aria-describedby',
          `${id}-hint ge-con-err-${key.replace(/[^\w-]/g, '_')}`,
        );
        radio.addEventListener('change', () => {
          if (!radio.checked) return;
          // Back at what it was before (an unlisted factory is Silver) means no change.
          const unlisted = original!.factories?.[factory.id] === undefined;
          edit(path, unlisted && tier.id === factory.tier ? undefined : tier.id);
        });
        const hint = el('span', { cls: 'ge-con-hint', text: tier.hint });
        hint.id = `${id}-hint`;
        label.append(radio, el('span', { cls: 'ge-con-tier-name', text: tier.label }), hint);
        group.append(label);
        if (tier.id === 'silver') controls.set(key, radio);
      }
      const err = el('p', { cls: 'ge-con-error', testid: `console-error-${key}` });
      err.id = `ge-con-err-${key.replace(/[^\w-]/g, '_')}`;
      err.hidden = true;
      errorSlots.set(key, err);
      set.append(group, err);
      sec.append(set);
    }
    return sec;
  }

  function tierSettings(): HTMLElement {
    const sec = section(
      'Tier settings',
      'console-tier-settings',
      'Who reviews and who judges, per tier. Bronze never offers Opus.',
    );
    const grid = el('div', { cls: 'ge-con-tiercols' });
    const rungs = [
      ...new Set(
        draft!.escalation.flatMap((step) => (typeof step === 'string' ? [] : [step.model])),
      ),
    ];
    for (const tier of TIERS) {
      const models = payload!.config.models as Record<string, ModelDefinition>;
      const bronze = tier.id === 'bronze';
      const exclude = bronze ? (k: string): boolean => isOpus(k, models[k]) : undefined;
      const col = el('fieldset', {
        cls: `ge-con-tiercol ge-con-tier-${tier.id}`,
        testid: `console-tier-settings-${tier.id}`,
      });
      col.append(el('legend', { text: tier.label }));
      const base = ['tiers', tier.id];
      col.append(modelSelect([...base, 'critic', 'model'], 'Critic model', { exclude }));
      col.append(effortSelect([...base, 'critic', 'effort'], 'Critic effort'));
      col.append(
        modelSelect([...base, 'reviewer', 'model'], 'Reviewer model', {
          exclude,
          none: '(role default)',
        }),
      );
      col.append(effortSelect([...base, 'reviewer', 'effort'], 'Reviewer effort'));
      const rungSelect = el('select', { cls: 'ge-con-input' });
      // Bronze must always have a cap, so it has no "no cap" choice.
      if (!bronze) rungSelect.append(new Option('(no cap)', ''));
      for (const rung of rungs) {
        if (bronze && isOpus(rung, models[rung])) continue;
        rungSelect.append(new Option(rung, rung));
      }
      rungSelect.value = (getIn(draft, [...base, 'max_rung']) as string | undefined) ?? '';
      rungSelect.addEventListener('change', () =>
        edit([...base, 'max_rung'], rungSelect.value === '' ? undefined : rungSelect.value),
      );
      col.append(field([...base, 'max_rung'], 'Highest rung', rungSelect));
      const start = getIn(draft, [...base, 'start_rung']);
      if (typeof start === 'string') {
        col.append(el('p', { cls: 'ge-con-hint', text: `Starts at ${start}.` }));
      }
      grid.append(col);
    }
    sec.append(grid);
    return sec;
  }

  function roleSection(): HTMLElement {
    const sec = section('Roles', 'console-roles', 'Which model does each job.');
    const grid = el('div', { cls: 'ge-con-roles' });
    for (const role of Object.keys(draft!.roles)) {
      const item = el('div', { cls: 'ge-con-role', testid: `console-role-${role}` });
      item.append(
        modelSelect(['roles', role, 'model'], `${roleLabel(role)} model`, {}),
        effortSelect(['roles', role, 'effort'], `${roleLabel(role)} effort`),
      );
      grid.append(item);
    }
    sec.append(grid);
    return sec;
  }

  function ladderSection(): HTMLElement {
    const sec = section(
      'Escalation ladder',
      'console-ladder-section',
      'A stuck issue climbs one rung each time its model runs out of rounds.',
    );
    ladderBox = el('div', { cls: 'ge-con-ladder', testid: 'console-ladder' });
    sec.append(ladderBox);
    return sec;
  }

  function renderLadder(): void {
    if (!ladderBox || !draft) return;
    const rungs = draft.escalation;
    const list = el('ol', { cls: 'ge-con-rungs' });
    rungs.forEach((step) => {
      const item = el('li', { testid: 'console-rung' });
      item.textContent =
        typeof step === 'string'
          ? 'Needs you'
          : `${step.model}${step.effort ? ` (${step.effort})` : ''} · ${step.max_rounds} ${step.max_rounds === 1 ? 'round' : 'rounds'}`;
      list.append(item);
    });
    const reach = el('ul', { cls: 'ge-con-reach' });
    for (const tier of TIERS) {
      const override = draft.tiers[tier.id];
      const models: (string | null)[] = rungs.map((s) => (typeof s === 'string' ? null : s.model));
      let from = override.start_rung ? models.indexOf(override.start_rung) : 0;
      if (from < 0) from = 0;
      let to = models.length - 1;
      if (override.max_rung) {
        const at = models.lastIndexOf(override.max_rung);
        if (at >= 0) to = at;
      }
      const chain = models.slice(from, to + 1).filter((m): m is string => m !== null);
      const item = el('li', { testid: `console-ladder-tier-${tier.id}` });
      item.className = `ge-con-tier-${tier.id}`;
      item.textContent = `${tier.label}: ${[...chain, 'Needs you'].join(' → ')}`;
      reach.append(item);
    }
    ladderBox.replaceChildren(list, reach);
  }

  function usageSection(): HTMLElement {
    const plan = payload!.plan;
    const sec = section(
      'Usage limits',
      'console-usage',
      `The plan gives the factory ${Math.round(plan.weeklyLimit * 100)}% of the weekly allowance and pauses Claude work at ${Math.round(plan.fiveHourPause * 100)}% of the 5-hour window.`,
    );
    sec.append(
      percentInput(
        ['usage', 'weekly_limit_default'],
        'Weekly limit (%)',
        'Restored at every weekly reset.',
      ),
      percentInput(['usage', 'five_hour_pause'], '5-hour pause (%)', 'Claude work pauses here.'),
    );
    raiseRow = el('div', { cls: 'ge-con-raise' });
    raiseBox = el('input', { testid: 'console-explicit-raise' });
    raiseBox.type = 'checkbox';
    raiseBox.id = 'ge-con-raise';
    raiseBox.addEventListener('change', refresh);
    const lab = el('label', {
      text: ` I mean to go above the plan's values (${Math.round(plan.weeklyLimit * 100)}% weekly, ${Math.round(plan.fiveHourPause * 100)}% 5-hour).`,
    });
    lab.htmlFor = raiseBox.id;
    lab.prepend(raiseBox);
    raiseRow.append(lab);
    sec.append(raiseRow);
    const options = (draft!.usage.raise_options ?? [])
      .map((o) => `${Math.round(o * 100)}%`)
      .join(', ');
    sec.append(
      el('p', { cls: 'ge-con-hint', text: `When the limit is hit, the CEO offers: ${options}.` }),
    );
    return sec;
  }

  function aboveThePlan(): boolean {
    const plan = payload!.plan;
    const usage = draft!.usage;
    return (
      usage.weekly_limit_default > plan.weeklyLimit || usage.five_hour_pause > plan.fiveHourPause
    );
  }

  /** The user changed a field: update the draft, clear its error, redraw the derived parts. */
  function edit(path: Path, value: unknown): void {
    // A reviewer needs a model, so "(role default)" drops the whole override.
    const dropReviewer = value === undefined && path[2] === 'reviewer' && path[3] === 'model';
    setIn(draftObj(), dropReviewer ? path.slice(0, -1) : path, value);
    const key = pathKey(path);
    errors.delete(key);
    // The refusal list was about the last save; any edit makes it stale.
    showSummary([]);
    discardArmed = false;
    status.textContent = '';
    refresh();
  }

  function showErrors(): void {
    for (const [key, slot] of errorSlots) {
      const message = errors.get(key);
      slot.hidden = !message;
      slot.textContent = message ? `✖ ${message}` : '';
      const control = controls.get(key);
      if (control) {
        if (message) control.setAttribute('aria-invalid', 'true');
        else control.removeAttribute('aria-invalid');
      }
    }
  }

  function refresh(): void {
    if (!original || !draft) return;
    const changes = diffConfig(original, draft);
    changesList.replaceChildren();
    if (changes.length === 0) {
      changesList.append(
        el('li', { cls: 'ge-con-none', testid: 'console-no-changes', text: 'No changes yet.' }),
      );
    }
    for (const change of changes) {
      const item = el('li', { testid: 'console-change' });
      item.dataset.path = pathKey(change.path);
      item.append(
        el('span', { cls: 'ge-con-path', text: pathKey(change.path) }),
        ` ${formatValue(change.from, change.path)} → ${formatValue(change.to, change.path)}`,
      );
      changesList.append(item);
    }
    saveBtn.disabled = saving || changes.length === 0;
    if (raiseRow) {
      const needed = aboveThePlan();
      raiseRow.hidden = !needed;
      if (!needed && raiseBox) raiseBox.checked = false;
    }
    renderLadder();
    showErrors();
  }

  function build(): void {
    errorSlots.clear();
    controls.clear();
    body.replaceChildren(
      tierPicker(),
      tierSettings(),
      roleSection(),
      ladderSection(),
      usageSection(),
    );
    refresh();
  }

  function showSummary(list: ConfigFieldError[]): void {
    summary.replaceChildren();
    summary.hidden = list.length === 0;
    if (list.length === 0) return;
    summary.append(
      el('strong', {
        text: list.some((e) => e.kind === 'guardrail')
          ? 'Not saved. The plan refuses:'
          : 'Not saved:',
      }),
    );
    const ul = el('ul');
    for (const e of list) {
      const li = el('li', { testid: 'console-error-item' });
      li.append(el('span', { cls: 'ge-con-path', text: e.path || 'config' }), ` ${e.message}`);
      ul.append(li);
    }
    summary.append(ul);
  }

  async function load(): Promise<void> {
    const token = ++loadToken;
    original = draft = payload = null;
    errors = new Map();
    saveBtn.disabled = true;
    changesList.replaceChildren();
    showSummary([]);
    status.textContent = '';
    body.replaceChildren(
      el('p', { cls: 'ge-con-intro', testid: 'console-loading', text: 'Loading the config…' }),
    );
    try {
      const loaded = await api.getConfig();
      if (token !== loadToken) return;
      payload = loaded;
      original = loaded.config;
      draft = structuredClone(loaded.config);
      build();
    } catch (err) {
      if (token !== loadToken) return;
      const retry = el('button', { cls: 'ge-btn', testid: 'console-retry', text: 'Try again' });
      retry.type = 'button';
      retry.addEventListener('click', () => void load());
      const message = el('p', { cls: 'ge-con-error', testid: 'console-load-error' });
      message.setAttribute('role', 'alert');
      message.textContent = `✖ Could not load the config: ${err instanceof Error ? err.message : String(err)}`;
      body.replaceChildren(message, retry);
      retry.focus();
    }
  }

  async function save(): Promise<void> {
    if (!original || !draft || saving) return;
    const changes = diffConfig(original, draft);
    if (changes.length === 0) return;
    saving = true;
    saveBtn.disabled = true;
    status.textContent = 'Saving…';
    try {
      const result = await api.saveConfig({
        changes: toPatch(changes),
        explicitRaise: !!raiseBox?.checked && aboveThePlan(),
      });
      if (!isOpen()) return;
      if (result.ok) {
        original = result.config;
        draft = structuredClone(result.config);
        errors = new Map();
        showSummary([]);
        build();
        const parts = [
          result.applied.length > 0 ? `Applied now: ${result.applied.join(', ')}.` : '',
          result.restartRequired.length > 0
            ? `Needs a restart to take effect: ${result.restartRequired.join(', ')}.`
            : '',
        ];
        status.textContent = `Saved. ${parts.filter(Boolean).join(' ')}`.trim();
      } else {
        errors = new Map(result.errors.filter((e) => e.path).map((e) => [e.path, e.message]));
        status.textContent = 'Not saved.';
        showSummary(result.errors);
        showErrors();
        const first = [...errors.keys()].map((k) => controls.get(k)).find((c) => c);
        (first ?? summary).focus();
      }
    } catch (err) {
      status.textContent = `Could not reach the orchestrator: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      saving = false;
      refresh();
    }
  }

  const isOpen = (): boolean => !backdrop.hidden;

  function trapTab(e: KeyboardEvent): void {
    const nodes = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (n) => n.getClientRects().length > 0,
    );
    if (nodes.length === 0) return;
    const first = nodes[0]!;
    const last = nodes[nodes.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === dialog)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  const onDialogKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      // Unsaved edits survive one stray Esc.
      if (original && draft && diffConfig(original, draft).length > 0 && !discardArmed) {
        discardArmed = true;
        status.textContent = 'You have unsaved changes. Press Esc again to discard them.';
        return;
      }
      close();
    } else if (e.key === 'Tab') {
      trapTab(e);
    }
  };

  function open(): void {
    if (isOpen()) return;
    const active = document.activeElement;
    opener = active instanceof HTMLElement && active !== document.body ? active : openBtn;
    backdrop.hidden = false;
    discardArmed = false;
    document.addEventListener('keydown', onDialogKey, true);
    dialog.focus();
    void load();
  }

  function close(): void {
    if (!isOpen()) return;
    backdrop.hidden = true;
    loadToken += 1;
    document.removeEventListener('keydown', onDialogKey, true);
    const target = opener?.isConnected ? opener : openBtn;
    opener = null;
    target.focus();
  }

  const onShortcut = (e: KeyboardEvent): void => {
    if (e.key !== 'M' || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    const target = e.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName))
    )
      return;
    e.preventDefault();
    if (isOpen()) close();
    else open();
  };

  openBtn.addEventListener('click', open);
  closeX.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);
  saveBtn.addEventListener('click', () => void save());
  document.addEventListener('keydown', onShortcut);

  return {
    open,
    close,
    isOpen,
    destroy() {
      document.removeEventListener('keydown', onShortcut);
      document.removeEventListener('keydown', onDialogKey, true);
      unsubscribeDrain();
      unsubscribeRunning();
      launcher.remove();
      backdrop.remove();
    },
  };
}
