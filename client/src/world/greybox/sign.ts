/**
 * Greybox status signs: flat plates that show a short state line. A board draws
 * any number of signs as one mesh over one canvas texture (one draw call), and a
 * sign is redrawn only when its state changes, so updates cost nothing the rest
 * of the time. Without a DOM (unit tests) the states are kept but not drawn.
 */
import * as THREE from 'three';
import type { SignState } from '../sign-state';
import { GE } from '../palette';

const W = 256;
const H = 96;
const css = (hex: number): string => `#${hex.toString(16).padStart(6, '0')}`;

export interface SignBoard {
  readonly object: THREE.Mesh;
  /** The state sign `index` shows, or null before the first `set`. */
  state(index: number): SignState | null;
  set(index: number, state: SignState): void;
  dispose(): void;
}

/** A board of signs of `width` metres each, centred at `positions` (in the board's own space), facing +z. */
export function createSignBoard(
  name: string,
  positions: readonly THREE.Vector3[],
  width = 2,
): SignBoard {
  const n = positions.length;
  const height = (width * H) / W;
  const canvas = typeof document === 'undefined' ? null : document.createElement('canvas');
  if (canvas) {
    canvas.width = W;
    canvas.height = H * n;
  }
  const texture = canvas ? new THREE.CanvasTexture(canvas) : null;
  if (texture) texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshBasicMaterial({ map: texture });

  // One quad per sign; sign `i` owns row `i` of the canvas (row 0 at the top).
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  positions.forEach((p, i) => {
    const x0 = p.x - width / 2;
    const x1 = p.x + width / 2;
    const y0 = p.y - height / 2;
    const y1 = p.y + height / 2;
    pos.push(x0, y0, p.z, x1, y0, p.z, x1, y1, p.z, x0, y1, p.z);
    const top = 1 - i / n;
    const bottom = 1 - (i + 1) / n;
    uv.push(0, bottom, 1, bottom, 1, top, 0, top);
    const b = i * 4;
    index.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  const object = new THREE.Mesh(geometry, material);
  object.name = name;

  const states: (SignState | null)[] = positions.map(() => null);
  const keys: string[] = positions.map(() => '');

  return {
    object,
    state: (i) => states[i] ?? null,
    set(i, state) {
      states[i] = state;
      const key = `${state.kind}|${state.text}|${state.badge ? `${state.badge.text}|${state.badge.warn}` : ''}`;
      if (key === keys[i]) return;
      keys[i] = key;
      const ctx = canvas?.getContext('2d');
      if (!ctx || !texture) return;
      const top = i * H;
      ctx.fillStyle = css(GE.paper);
      ctx.fillRect(0, top, W, H);
      ctx.lineWidth = 8;
      ctx.strokeStyle = css(state.stateColor);
      ctx.strokeRect(4, top + 4, W - 8, H - 8);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      let size = 44;
      ctx.font = `700 ${size}px sans-serif`;
      while (size > 20 && ctx.measureText(state.text).width > W - 32) {
        size -= 2;
        ctx.font = `700 ${size}px sans-serif`;
      }
      ctx.fillStyle = css(state.stateColor);
      ctx.fillText(state.text, W / 2, top + H / 2 + (state.badge ? 12 : 0));
      if (state.badge) {
        // A plate in the top-right corner, over the border; the text sits below it.
        const bw = 76;
        const bh = 36;
        ctx.fillStyle = css(state.badge.warn ? GE.roundWarn : GE.paperShadow);
        ctx.fillRect(W - bw - 6, top + 6, bw, bh);
        ctx.lineWidth = 3;
        ctx.strokeStyle = css(GE.ink);
        ctx.strokeRect(W - bw - 6, top + 6, bw, bh);
        ctx.font = '700 28px sans-serif';
        ctx.fillStyle = css(GE.ink);
        ctx.fillText(state.badge.text, W - bw / 2 - 6, top + 6 + bh / 2);
      }
      texture.needsUpdate = true;
    },
    dispose() {
      object.removeFromParent();
      geometry.dispose();
      material.dispose();
      texture?.dispose();
    },
  };
}
