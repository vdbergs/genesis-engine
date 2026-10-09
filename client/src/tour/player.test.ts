import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorldStore } from '../data/store';
import { startWorldData } from '../data';
import { FixtureBoardApi } from '../data/board-api';
import { FixtureConfigApi } from '../data/config-api';
import { FixtureStaffApi } from '../data/staff-api';
import { END_CAPTION, START_CAPTION, stepCaption } from './captions';
import { MAX_SPEED, MIN_SPEED, TourPlayer, parseSpeed } from './player';
import { MECHANICS, TOUR_LENGTH_MS, TOUR_STEPS } from './tour';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const make = (speed = 1) => {
  const store = new WorldStore();
  const player = new TourPlayer(store, speed, () => 1_000_000);
  return { store, player };
};

describe('stepCaption', () => {
  it('gives every tour step a caption', () => {
    TOUR_STEPS.forEach((step) => expect(stepCaption(step).trim()).not.toBe(''));
  });
});

describe('parseSpeed', () => {
  it('defaults to 1 and clamps', () => {
    expect(parseSpeed(null)).toBe(1);
    expect(parseSpeed('abc')).toBe(1);
    expect(parseSpeed('-3')).toBe(1);
    expect(parseSpeed('2')).toBe(2);
    expect(parseSpeed('1000')).toBe(MAX_SPEED);
    expect(parseSpeed('0.001')).toBe(MIN_SPEED);
  });
});

describe('TourPlayer', () => {
  it('runs the whole tour on a fake clock with no errors', () => {
    const { store, player } = make();
    expect(player.current.caption).toBe(START_CAPTION);
    for (let t = 0; t <= TOUR_LENGTH_MS; t += 100) player.tick(100);
    expect(player.finished).toBe(true);
    expect(player.errors).toEqual([]);
    expect(player.current.caption).toBe(END_CAPTION);
    expect(MECHANICS.filter((m) => !store.getState().mechanics.includes(m))).toEqual([]);
  });

  it('pause freezes the world until resumed', () => {
    const { store, player } = make();
    player.tick(1500);
    const played = player.current.played;
    player.setPaused(true);
    player.tick(60_000);
    expect(player.current.played).toBe(played);
    expect(store.getState().events.length).toBeGreaterThan(0);
    player.setPaused(false);
    player.tick(5000);
    expect(player.current.played).toBeGreaterThan(played);
  });

  it('steps one step at a time', () => {
    const { player } = make();
    player.step();
    expect(player.current.played).toBe(1);
    player.step();
    expect(player.current.played).toBe(2);
  });

  it('speed scales the clock', () => {
    const { player } = make(4);
    player.tick(500);
    expect(player.time).toBe(2000);
  });

  it('restart starts over with an empty world and keeps speed', () => {
    const { store, player } = make(2);
    player.tick(10_000);
    expect(store.getState().mechanics.length).toBeGreaterThan(0);
    player.restart();
    expect(player.time).toBe(0);
    expect(player.current.caption).toBe(START_CAPTION);
    expect(store.getState().mechanics).toEqual([]);
    expect(player.speed).toBe(2);
  });
});

describe('startWorldData("?tour")', () => {
  it('never calls the server apis and uses the fixture ones', () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('fetch called');
    });
    const socketSpy = vi.fn(() => {
      throw new Error('WebSocket called');
    });
    const xhrSpy = vi.fn(() => {
      throw new Error('XMLHttpRequest called');
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('WebSocket', socketSpy);
    vi.stubGlobal('XMLHttpRequest', xhrSpy);
    vi.useFakeTimers();

    const data = startWorldData('?tour&speed=16');
    const tour = data.tour;
    expect(tour).toBeDefined();
    for (let t = 0; t <= TOUR_LENGTH_MS; t += 100) {
      tour?.tick(100);
      vi.advanceTimersByTime(100);
    }
    expect(tour?.finished).toBe(true);
    expect(data.board).toBeInstanceOf(FixtureBoardApi);
    expect(data.staff).toBeInstanceOf(FixtureStaffApi);
    expect(data.config).toBeInstanceOf(FixtureConfigApi);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(socketSpy).not.toHaveBeenCalled();
    expect(xhrSpy).not.toHaveBeenCalled();
    data.stop();
  });
});
