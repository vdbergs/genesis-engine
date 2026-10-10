import { describe, expect, it } from 'vitest';
import { cooldownMarkers } from './cooldown';
import { COOLDOWN_REPLAY_ISSUE, cooldownBoard, cooldownReplay } from './cooldown-replay';
import { ENTITY_REGISTRY } from './entities';
import { legendCounts } from './legend-counts';
import { seededTown } from './legend-fixture';

const NOW = 1_000_000;
const MIN = 60_000;

describe('cooldownMarkers', () => {
  it('lists a ticket whose cooldown ends in the future, with the minutes left', () => {
    expect(cooldownMarkers(cooldownBoard(NOW + 25 * MIN), new Set(), NOW)).toEqual([
      { issue: COOLDOWN_REPLAY_ISSUE, minutesLeft: 25 },
    ]);
    expect(cooldownMarkers(cooldownBoard(NOW + 24 * MIN + 1), new Set(), NOW)[0]?.minutesLeft).toBe(25);
  });

  it('is empty once the cooldown end time has passed', () => {
    expect(cooldownMarkers(cooldownBoard(NOW), new Set(), NOW)).toEqual([]);
    expect(cooldownMarkers(cooldownBoard(NOW - MIN), new Set(), NOW)).toEqual([]);
    expect(cooldownMarkers(cooldownBoard(undefined), new Set(), NOW)).toEqual([]);
    expect(cooldownMarkers(null, new Set(), NOW)).toEqual([]);
  });

  it('skips a ticket the owner retried', () => {
    expect(cooldownMarkers(cooldownBoard(NOW + MIN), new Set([COOLDOWN_REPLAY_ISSUE]), NOW)).toEqual([]);
  });
});

describe('the town state', () => {
  it('clears the marker at once on an owner retry, and forgets the retry when the board drops the cooldown', () => {
    const { world } = seededTown();
    const until = Date.now() + 25 * MIN;
    world.setBoard(cooldownBoard(until));
    expect(world.cooldownMarkers).toEqual([{ issue: COOLDOWN_REPLAY_ISSUE, minutesLeft: 25 }]);
    expect(legendCounts(world.legendInput())['marker.cooldown']).toBe(1);

    world.clearCooldown(COOLDOWN_REPLAY_ISSUE);
    expect(world.cooldownMarkers).toEqual([]);
    expect(legendCounts(world.legendInput())['marker.cooldown']).toBe(0);
    world.setBoard(cooldownBoard(until));
    expect(world.cooldownMarkers).toEqual([]);

    world.setBoard(cooldownBoard(undefined));
    world.setBoard(cooldownBoard(until));
    expect(world.cooldownMarkers).toHaveLength(1);
  });

  it('plays the replay: marker on while cooling, off after', () => {
    const { world } = seededTown();
    const [idle, cooling, done] = cooldownReplay(Date.now());
    world.setBoard(idle!.board);
    expect(world.cooldownMarkers).toEqual([]);
    world.setBoard(cooling!.board);
    expect(world.cooldownMarkers).toHaveLength(1);
    world.setBoard(done!.board);
    expect(world.cooldownMarkers).toEqual([]);
  });

  it('has a legend entry', () => {
    expect(ENTITY_REGISTRY['marker.cooldown'].name).toBe('Failure cooldown');
  });
});
