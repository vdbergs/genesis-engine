/**
 * Greybox palette: neutral light-to-mid greys plus the state colours. Shared
 * flat `MeshStandardMaterial`s (no textures); never disposed per asset.
 */
import * as THREE from 'three';
import { GE } from '../palette';

export const GREY = {
  ground: 0xdcdcdc,
  floor: 0xc4c4c4,
  wall: 0xb4b4b4,
  wallCutTop: 0xd0d0d0,
  wallTop: 0x8a8a8a,
  floorActive: 0xdadada,
  floorQuiet: 0x9a9a9a,
  floorDim: 0x7e7e7e,
  furniture: 0x9c9c9c,
  figure: 0xa8a8a8,
  road: 0x6e6e6e,
  roadDash: 0xe4e4e4,
} as const;

/** The only colours allowed in greybox: status, so the mechanics stay readable. */
export const STATE = {
  gaugeGreen: GE.gaugeGreen,
  gaugeAmber: GE.gaugeAmber,
  gaugeRed: GE.gaugeRed,
  needsYou: GE.needsYou,
  dim: GE.dim,
} as const;

const flat = (color: number): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 1, metalness: 0 });

export const greyboxMaterials = {
  ground: flat(GREY.ground),
  floor: flat(GREY.floor),
  wall: flat(GREY.wall),
  wallCutTop: flat(GREY.wallCutTop),
  wallTop: flat(GREY.wallTop),
  floorActive: flat(GREY.floorActive),
  floorQuiet: flat(GREY.floorQuiet),
  floorDim: flat(GREY.floorDim),
  furniture: flat(GREY.furniture),
  figure: flat(GREY.figure),
  road: flat(GREY.road),
  roadDash: flat(GREY.roadDash),
  /** White, tinted per vertex with the greys above: merged shells draw many greys in one call. */
  vertexGrey: new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    flatShading: true,
    roughness: 1,
    metalness: 0,
  }),
  gaugeGreen: flat(STATE.gaugeGreen),
  gaugeAmber: flat(STATE.gaugeAmber),
  gaugeRed: flat(STATE.gaugeRed),
  needsYou: flat(STATE.needsYou),
  dim: flat(STATE.dim),
} as const;
