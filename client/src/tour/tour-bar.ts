import { el } from '../hud/dom';
import type { TourPlayer } from './player';
import { TOUR_LENGTH_MS } from './tour';

/** The command the owner runs to record the sign-off (#286); the web view never calls the server. */
export const SIGNOFF_COMMAND = 'genesis greybox signoff';

export interface TourBar {
  destroy(): void;
}

/** A caption bar for the sign-off tour: what is playing, with pause, step and restart; at the end, sign off or not yet. */
export function mountTourBar(root: HTMLElement, player: TourPlayer): TourBar {
  const bar = el('div', { cls: 'ge-tour-bar', testid: 'tour-bar' });
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Sign-off tour');
  const caption = el('div', { cls: 'ge-tour-caption', testid: 'tour-caption' });
  caption.setAttribute('aria-live', 'polite');
  const progress = el('div', { cls: 'ge-tour-progress', testid: 'tour-progress' });

  const controls = el('div', { cls: 'ge-tour-controls' });
  const pause = el('button', { cls: 'ge-hq-btn', testid: 'tour-pause' });
  const step = el('button', { cls: 'ge-hq-btn', testid: 'tour-step', text: 'Step' });
  const restart = el('button', { cls: 'ge-hq-btn', testid: 'tour-restart', text: 'Restart' });
  controls.append(pause, step, restart);

  const end = el('div', { cls: 'ge-tour-end', testid: 'tour-end' });
  const signoff = el('button', { cls: 'ge-hq-btn', testid: 'tour-signoff', text: 'Sign off the greybox' });
  const notYet = el('button', { cls: 'ge-hq-btn', testid: 'tour-not-yet', text: 'Not yet' });
  end.append(signoff, notYet);

  const note = el('div', { cls: 'ge-tour-note', testid: 'tour-signoff-note' });
  const noteText = el('span', { text: 'To sign off, run this in a terminal:' });
  const command = el('code', { testid: 'tour-signoff-command', text: SIGNOFF_COMMAND });
  const copy = el('button', { cls: 'ge-hq-btn', testid: 'tour-copy', text: 'Copy' });
  note.append(noteText, command, copy);
  note.hidden = true;

  bar.append(caption, progress, controls, end, note);
  root.append(bar);

  const render = (): void => {
    const { caption: text } = player.current;
    caption.textContent = text;
    progress.textContent = `${Math.round((Math.min(player.time, TOUR_LENGTH_MS) / TOUR_LENGTH_MS) * 100)}%`;
    pause.textContent = player.paused ? 'Resume' : 'Pause';
    const finished = player.finished;
    step.disabled = finished;
    pause.disabled = finished;
    end.hidden = !finished;
    if (!finished) note.hidden = true;
  };

  pause.addEventListener('click', () => player.setPaused(!player.paused));
  step.addEventListener('click', () => player.step());
  restart.addEventListener('click', () => player.restart());
  signoff.addEventListener('click', () => {
    note.hidden = false;
  });
  notYet.addEventListener('click', () => {
    note.hidden = true;
    player.restart();
  });
  copy.addEventListener('click', () => {
    void navigator.clipboard?.writeText(SIGNOFF_COMMAND).then(
      () => (copy.textContent = 'Copied'),
      () => undefined,
    );
  });

  const off = player.onChange(render);
  render();
  return {
    destroy() {
      off();
      bar.remove();
    },
  };
}
