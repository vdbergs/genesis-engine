/**
 * Render quality and effect toggles. Pure so the auto-switch can be unit
 * tested without a WebGL context.
 */
export type Quality = 'high' | 'low';

export interface FxSettings {
  outlines: boolean;
  grain: boolean;
  grade: boolean;
}

export const FX_ALL_ON: FxSettings = { outlines: true, grain: true, grade: true };

/** Below this fps for `LOW_FPS_MS` the quality drops to low on its own. */
export const LOW_FPS_THRESHOLD = 45;
export const LOW_FPS_MS = 3000;

/**
 * Effects for a quality setting. Low drops outlines and grain; the colour
 * grade is a few multiplies, so it stays. `toggles` are the user's own
 * switches and can only turn effects off.
 */
export function effectsFor(quality: Quality, toggles: FxSettings = FX_ALL_ON): FxSettings {
  return {
    outlines: toggles.outlines && quality === 'high',
    grain: toggles.grain && quality === 'high',
    grade: toggles.grade,
  };
}

/** Highest device pixel ratio the renderer uses; phones report 3. */
export const MAX_PIXEL_RATIO = 2;
/** Screens narrower than this (CSS px) count as small. */
export const SMALL_SCREEN_WIDTH = 820;

export interface DeviceInfo {
  touch: boolean;
  /** Viewport width in CSS px. */
  width: number;
  pixelRatio: number;
}

export interface QualityPreset {
  quality: Quality;
  pixelRatio: number;
  shadows: boolean;
}

/** Light settings for touch or small screens: no shadows, no outlines or grain. */
export function presetFor(device: DeviceInfo): QualityPreset {
  const light = device.touch || device.width < SMALL_SCREEN_WIDTH;
  return {
    quality: light ? 'low' : 'high',
    pixelRatio: Math.min(device.pixelRatio, MAX_PIXEL_RATIO),
    shadows: !light,
  };
}

export interface RenderOptions {
  /** `?fx=off` disables every effect. */
  fxEnabled: boolean;
  toggles: FxSettings;
  quality: Quality;
  /** Auto-switch is off when the quality was pinned with `?quality=`. */
  autoQuality: boolean;
  testScene: boolean;
}

/**
 * Query string: `?fx=off`, `?quality=high|low`, per-effect `?outlines=off`,
 * `?grain=off`, `?grade=off`, and `?scene=test` for the primitive test scene.
 */
export function parseRenderOptions(search: string): RenderOptions {
  const params = new URLSearchParams(search);
  const off = (name: string): boolean => params.get(name) === 'off';
  const pinned = params.get('quality');
  return {
    fxEnabled: !off('fx'),
    toggles: {
      outlines: !off('outlines'),
      grain: !off('grain'),
      grade: !off('grade'),
    },
    quality: pinned === 'low' ? 'low' : 'high',
    autoQuality: pinned !== 'low' && pinned !== 'high',
    testScene: params.get('scene') === 'test',
  };
}

/**
 * Watches fps readings and drops to low once fps has stayed under the
 * threshold for the whole hold time. Any reading at or above the threshold
 * resets the timer. It never switches back up on its own.
 */
export class QualityMonitor {
  private lowSince: number | null = null;
  private current: Quality;

  constructor(
    initial: Quality = 'high',
    private readonly threshold = LOW_FPS_THRESHOLD,
    private readonly holdMs = LOW_FPS_MS,
  ) {
    this.current = initial;
  }

  get quality(): Quality {
    return this.current;
  }

  /** Set the quality by hand (resets the timer). */
  set(quality: Quality): void {
    this.current = quality;
    this.lowSince = null;
  }

  /**
   * Feed an fps reading taken at `nowMs`. Readings of 0 (nothing measured
   * yet) are ignored. Returns the quality after this reading.
   */
  update(fps: number, nowMs: number): Quality {
    if (this.current === 'low' || fps <= 0) return this.current;
    if (fps >= this.threshold) {
      this.lowSince = null;
    } else if (this.lowSince === null) {
      this.lowSince = nowMs;
    } else if (nowMs - this.lowSince >= this.holdMs) {
      this.current = 'low';
      this.lowSince = null;
    }
    return this.current;
  }
}
