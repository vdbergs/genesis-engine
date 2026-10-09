import { isPhoneLayout } from './phone';
import './hud.css';
import type { WorldSnapshot } from '@world/types';
import {
  alertColorVar,
  alertLabel,
  eventFactory,
  eventIcon,
  formatCountdown,
  feedEvents,
  formatEventText,
  formatPercent,
  formatRelativeTime,
  formatResetAt,
  latestEvents,
} from './format';
import { AlertTracker, type UsageAlert } from './alerts';
import type { ConnectionState, HudSource } from './source';
import { mountSavings, type SavingsOptions } from './savings';

/** The orchestrator pauses new work at this share of the 5-hour window. */
export const FIVE_HOUR_PAUSE_AT = 0.8;
const FIVE_HOUR_AMBER_AT = 0.6;
const FEED_CAP = 200;

const CONNECTION_LABEL: Record<ConnectionState, string> = {
  fixture: 'Demo data',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  live: 'Live',
  offline: 'Offline',
};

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

interface Meter {
  root: HTMLElement;
  reset: HTMLElement;
  update(fraction: number, marker: number, color: string, state: string, valueText: string): void;
}

function createMeter(key: 'weekly' | 'five-hour', label: string): Meter {
  const root = el('div', { cls: 'ge-meter', testid: `meter-${key}` });
  const labelEl = el('span', { cls: 'ge-meter-label', text: label });
  labelEl.id = `ge-meter-${key}-label`;
  const track = el('div', { cls: 'ge-meter-track', testid: `meter-${key}-track` });
  track.setAttribute('role', 'meter');
  track.setAttribute('aria-labelledby', labelEl.id);
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  const fill = el('div', { cls: 'ge-meter-fill', testid: `meter-${key}-fill` });
  const marker = el('div', { cls: 'ge-meter-marker', testid: `meter-${key}-limit` });
  track.append(fill, marker);
  const pct = el('span', { cls: 'ge-meter-pct ge-num', testid: `meter-${key}-percent` });
  const reset = el('span', { cls: 'ge-meter-reset', testid: `meter-${key}-reset` });
  // Text twin of the fill colour, so state is never colour alone.
  const state = el('span', { cls: 'ge-meter-state ge-sr-only', testid: `meter-${key}-state` });
  root.append(labelEl, track, pct, reset, state);
  return {
    root,
    reset,
    update(fraction, limit, color, stateText, valueText) {
      const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
      track.setAttribute('aria-valuenow', String(percent));
      track.setAttribute('aria-valuetext', valueText);
      fill.style.width = `${percent}%`;
      fill.style.setProperty('--meter-color', color);
      marker.style.left = `${Math.min(1, Math.max(0, limit)) * 100}%`;
      pct.textContent = formatPercent(fraction);
      state.textContent = stateText;
    },
  };
}

/**
 * Mounts the resource bar and event feed into `root`. Reads only from
 * `source`; returns a function that unmounts everything.
 */
export function mountHud(
  root: HTMLElement,
  source: HudSource,
  onBadge?: () => void,
  options: {
    fetchSavings?: SavingsOptions['fetchSavings'];
    savingsPollMs?: number;
    /** The live town feed's disconnected flag; shows a banner while true. */
    townFeed?: { disconnected: boolean; onChange(listener: () => void): () => void };
  } = {},
): () => void {
  root.classList.add('ge-hud');

  const bar = el('header', { cls: 'ge-panel ge-resource-bar', testid: 'resource-bar' });
  bar.setAttribute('aria-label', 'Resource usage');
  const weekly = createMeter('weekly', 'Weekly');
  const fiveHour = createMeter('five-hour', '5-hour');
  const badge = el('button', {
    cls: 'ge-badge',
    testid: 'paused-badge',
    text: 'Paused · awaiting CEO',
  });
  badge.title = 'Show the limit options';
  badge.addEventListener('click', () => onBadge?.());
  const savings = mountSavings(root, {
    fetchSavings: options.fetchSavings ?? (() => Promise.reject(new Error('no savings source'))),
    pollMs: options.savingsPollMs,
  });
  const conn = el('span', { cls: 'ge-conn', testid: 'connection-state' });
  conn.setAttribute('role', 'status');
  bar.append(weekly.root, fiveHour.root, badge, savings.item, conn);

  const banner = el('div', { cls: 'ge-disconnected', testid: 'town-disconnected' });
  banner.setAttribute('role', 'alert');
  banner.textContent = 'Disconnected: the town is not receiving live updates. Retrying...';
  banner.hidden = true;
  root.append(banner);
  const townFeed = options.townFeed;
  const showBanner = (): void => {
    banner.hidden = !townFeed?.disconnected;
  };
  const stopBanner = townFeed?.onChange(showBanner);
  showBanner();

  const feed = el('aside', { cls: 'ge-panel ge-feed', testid: 'event-feed' });
  feed.setAttribute('aria-label', 'Event feed');
  const toggle = el('button', { cls: 'ge-feed-toggle', testid: 'event-feed-toggle' });
  toggle.type = 'button';
  toggle.setAttribute('aria-controls', 'ge-feed-list');
  const toggleCount = el('span', { testid: 'event-feed-count' });
  toggle.append(el('span', { text: 'Events' }), toggleCount);
  const list = el('ul', { cls: 'ge-feed-list', testid: 'event-feed-list' });
  list.id = 'ge-feed-list';
  feed.append(toggle, list);

  const live = el('div', { cls: 'ge-sr-only', testid: 'hud-live' });
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');

  // Alert toast: appears on a new `usage_alert`; text label, never colour alone.
  // Never takes focus; reach the Dismiss button by Tab, or press Escape from the page.
  const toast = el('div', { cls: 'ge-panel ge-toast', testid: 'alert-toast' });
  toast.setAttribute('role', 'status');
  toast.hidden = true;
  const toastIcon = el('span', { cls: 'ge-toast-icon', text: '⚠' });
  toastIcon.setAttribute('aria-hidden', 'true');
  const toastLevel = el('strong', { testid: 'alert-toast-level' });
  const toastText = el('span', { testid: 'alert-toast-text' });
  const toastClose = el('button', {
    cls: 'ge-toast-close',
    testid: 'alert-toast-dismiss',
    text: 'Dismiss',
  });
  toastClose.type = 'button';
  toast.append(toastIcon, toastLevel, toastText, toastClose);

  root.append(bar, toast, feed, live);

  // Each live alert shows once; a dismissed one stays dismissed when the fixture loop replays it.
  const alerts = new AlertTracker();
  let shown: UsageAlert | null = null;

  function dismissToast(): void {
    if (shown) alerts.dismiss(shown);
    shown = null;
    toast.hidden = true;
  }
  toastClose.addEventListener('click', dismissToast);
  const onEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || toast.hidden || e.defaultPrevented) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // Leave Escape to dialogs and panels unless focus is on the page, the canvas or the toast.
    const target = e.target as HTMLElement | null;
    if (
      target &&
      target !== document.body &&
      target.tagName !== 'CANVAS' &&
      !toast.contains(target)
    ) {
      return;
    }
    dismissToast();
  };
  document.addEventListener('keydown', onEscape);

  function showAlert(): void {
    const alert = alerts.next(snapshot);
    if (!alert) return;
    shown = alert;
    toastLevel.textContent = `${alertLabel(alert.level)}:`;
    toastText.textContent = alert.message;
    toast.dataset.level = alert.level;
    toast.hidden = false;
  }

  // On a phone the feed starts as a closed tab so the world stays visible.
  let collapsed = isPhoneLayout();
  feed.dataset.collapsed = String(collapsed);
  toggle.setAttribute('aria-expanded', String(!collapsed));
  toggle.addEventListener('click', () => {
    collapsed = !collapsed;
    feed.dataset.collapsed = String(collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
  });

  let snapshot: WorldSnapshot = source.snapshot();
  let announced = '';
  const stamps: { el: HTMLElement; at: number }[] = [];

  function renderFeed(): void {
    const names = new Map(snapshot.factories.map((f) => [f.id, f.name]));
    const events = latestEvents(feedEvents(snapshot.events, snapshot.issueTitles), FEED_CAP);
    toggleCount.textContent = String(events.length);
    stamps.length = 0;
    list.replaceChildren();
    if (events.length === 0) {
      list.append(
        el('li', {
          cls: 'ge-feed-empty',
          testid: 'event-feed-empty',
          text: 'Nothing has happened yet.',
        }),
      );
      return;
    }
    for (const event of events) {
      const item = el('li', { cls: 'ge-feed-item', testid: 'event-feed-item' });
      item.tabIndex = 0;
      item.dataset.kind = event.kind;
      const icon = el('span', { cls: 'ge-feed-icon', text: eventIcon(event) });
      icon.setAttribute('aria-hidden', 'true');
      const text = el('span', { cls: 'ge-feed-text', text: formatEventText(event, snapshot.issueTitles) });
      const meta = el('span', { cls: 'ge-feed-meta' });
      const time = el('time', { testid: 'event-feed-time' });
      time.dateTime = new Date(event.timestamp).toISOString();
      meta.append(
        el('span', { cls: 'ge-feed-factory', text: eventFactory(event, names) }),
        ' · ',
        time,
      );
      item.append(icon, text, meta);
      stamps.push({ el: time, at: event.timestamp });
      list.append(item);
    }
  }

  /** Cheap per-second update: countdowns and relative times only. */
  function tick(): void {
    const now = Date.now();
    const u = snapshot.hq.usage;
    weekly.reset.textContent = `resets ${formatResetAt(u.weeklyResetsAtMs, now)}`;
    fiveHour.reset.textContent = `resets ${formatCountdown(u.fiveHourResetsAtMs - now)}`;
    for (const s of stamps) s.el.textContent = formatRelativeTime(s.at, now);
  }

  function renderBar(): void {
    const u = snapshot.hq.usage;
    const label = alertLabel(u.alertLevel);
    weekly.update(
      u.weeklyFraction,
      u.currentLimit,
      alertColorVar(u.alertLevel),
      label,
      `${formatPercent(u.weeklyFraction)} of the weekly allowance, limit ${formatPercent(u.currentLimit)}. ${label}`,
    );
    // The 5-hour bar turns amber near its guard and red once the pause point is hit.
    const fiveLevel =
      u.fiveHourFraction >= FIVE_HOUR_PAUSE_AT
        ? 'red'
        : u.fiveHourFraction >= FIVE_HOUR_AMBER_AT
          ? 'amber'
          : 'green';
    const fiveLabel = alertLabel(fiveLevel);
    fiveHour.update(
      u.fiveHourFraction,
      FIVE_HOUR_PAUSE_AT,
      alertColorVar(fiveLevel),
      fiveLabel,
      `${formatPercent(u.fiveHourFraction)} of the 5-hour window, pause at ${formatPercent(FIVE_HOUR_PAUSE_AT)}. ${fiveLabel}`,
    );
    badge.hidden = !u.awaitingCEO;
    const state = source.connection();
    conn.dataset.state = state;
    conn.textContent = CONNECTION_LABEL[state];

    const message = u.awaitingCEO ? 'Paused, awaiting CEO' : '';
    if (message !== announced) {
      announced = message;
      live.textContent = message;
    }
  }

  function render(): void {
    snapshot = source.snapshot();
    showAlert();
    renderBar();
    renderFeed();
    tick();
  }

  render();
  const unsubscribe = source.subscribe(render);
  const timer = setInterval(tick, 1000);

  // The phone layout stacks the HQ buttons and the toast under the resource bar,
  // whose height changes as it wraps; publish where it ends.
  const syncBarBottom = (): void => {
    const barBottom = Math.ceil(bar.getBoundingClientRect().bottom);
    root.style.setProperty('--ge-bar-bottom', `${barBottom}px`);
    // The legend sits under the launcher row, whose height is not a constant.
    let launchBottom = barBottom;
    root.querySelectorAll('.ge-hq-controls, .ge-ref-controls').forEach((l) => {
      launchBottom = Math.max(launchBottom, Math.ceil(l.getBoundingClientRect().bottom));
    });
    root.style.setProperty('--ge-launch-bottom', `${launchBottom}px`);
  };
  const barObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncBarBottom);
  barObserver?.observe(bar);
  // The launchers are mounted into `root` after the HUD, so pick them up as they appear.
  const observeLaunchers = (): void => {
    root.querySelectorAll('.ge-hq-controls, .ge-ref-controls').forEach((l) => barObserver?.observe(l));
    syncBarBottom();
  };
  const launcherWatch = typeof MutationObserver === 'undefined' ? null : new MutationObserver(observeLaunchers);
  launcherWatch?.observe(root, { childList: true });
  window.addEventListener('resize', syncBarBottom);
  window.addEventListener('orientationchange', syncBarBottom);
  observeLaunchers();

  return () => {
    barObserver?.disconnect();
    launcherWatch?.disconnect();
    window.removeEventListener('resize', syncBarBottom);
    window.removeEventListener('orientationchange', syncBarBottom);
    clearInterval(timer);
    savings.destroy();
    unsubscribe();
    stopBanner?.();
    banner.remove();
    document.removeEventListener('keydown', onEscape);
    toast.remove();
    bar.remove();
    feed.remove();
    live.remove();
    root.classList.remove('ge-hud');
  };
}
