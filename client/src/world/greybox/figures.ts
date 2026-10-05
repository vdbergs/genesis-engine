/**
 * Greybox people and vehicles: boxes, spheres, cylinders and cones at real size
 * (a person is 1.8 m). Shared geometry and palette materials, so nothing is
 * freed per figure. Walking and wheel spin are functions of elapsed time only.
 */
import * as THREE from 'three';
import type { VisibleRole } from '@world/types';
import { greyboxMaterials as M } from './palette';
import { geo as shared, piece, type Vec3 } from './shapes';

export type FigureRole = VisibleRole | 'manager' | 'ceo';

/** A person: 0.8 m legs, 0.6 m body, 0.4 m head. */
export const PERSON_HEIGHT = 1.8;
const LEG = 0.8;
const BODY = 0.6;
const HEAD = 0.4;
/** The CEO stands taller than everyone else. */
const CEO_SCALE = 1.15;

/** Leg swing: peak angle (rad) and strides per second. */
const SWING_AMPLITUDE = 0.6;
const SWING_HZ = 1.8;
/** Wheels turn at this many radians per second while moving. */
const WHEEL_RAD_PER_S = 8;

/** Leg angle (rad) at `timeMs`: a function of elapsed time only. */
export const legSwing = (timeMs: number): number =>
  SWING_AMPLITUDE * Math.sin((timeMs / 1000) * SWING_HZ * Math.PI * 2);

/** Wheel angle (rad) at `timeMs`: a function of elapsed time only. */
export const wheelAngle = (timeMs: number): number => (timeMs / 1000) * WHEEL_RAD_PER_S;

// A cylinder lying on its side (axis along x), so `rotation.x` spins the wheel.
const wheelGeo = shared.cylinder.clone().rotateZ(Math.PI / 2);

function pivot(name: string, position: Vec3, ...children: THREE.Object3D[]): THREE.Group {
  const g = new THREE.Group();
  g.name = name;
  g.position.set(...position);
  if (children.length) g.add(...children);
  return g;
}

/** A limb hanging from a pivot at its top, so `rotation.x` swings it forward and back. */
function limb(name: string, x: number, y: number, size: Vec3): THREE.Group {
  return pivot(
    name,
    [x, y, 0],
    piece(`${name}.box`, shared.box, M.furniture, size, [0, -size[1] / 2, 0]),
  );
}

export interface GreyboxFigureParts {
  object: THREE.Group;
  body: THREE.Mesh;
  /** Pivot at the head's centre; holds the head sphere and any hat. */
  head: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  clipboard: THREE.Mesh;
  /** The cleaning crew's broom; an empty group for everyone else. */
  broom: THREE.Group;
  bodyY: number;
  headY: number;
}

/** The role's marker and where it attaches: the head pivot, the figure (at body height) or the broom hand. */
function marker(role: FigureRole): { mesh: THREE.Mesh; where: 'head' | 'body' | 'broom' } {
  const name = `figure.marker.${role}`;
  switch (role) {
    case 'worker':
      // Hard hat: a cone with a wide base so the brim reads from above.
      return {
        where: 'head',
        mesh: piece(name, shared.cone, M.wallCutTop, [0.56, 0.22, 0.56], [0, 0.09, 0]),
      };
    case 'reviewer':
    case 'critic':
      // Flat cap.
      return {
        where: 'head',
        mesh: piece(name, shared.box, M.furniture, [0.46, 0.06, 0.46], [0, 0.17, 0]),
      };
    case 'manager':
      // Tie: no hat.
      return {
        where: 'body',
        mesh: piece(name, shared.box, M.wall, [0.1, 0.4, 0.04], [0, 0.05, 0.17]),
      };
    case 'ceo':
      // Phone.
      return {
        where: 'body',
        mesh: piece(name, shared.box, M.wallCutTop, [0.1, 0.18, 0.04], [0.33, 0.1, 0.1]),
      };
    case 'rescue-senior':
      // Tool bag on the hip.
      return {
        where: 'body',
        mesh: piece(name, shared.box, M.wall, [0.22, 0.3, 0.14], [0.36, -0.2, -0.05]),
      };
    case 'rescue-chief':
      // Sash across the chest.
      return {
        where: 'body',
        mesh: piece(name, shared.box, M.wallCutTop, [0.56, 0.12, 0.36], [0, 0.15, 0]),
      };
    case 'cleaning-crew':
      // Broom: a thin cylinder.
      return {
        where: 'broom',
        mesh: piece(name, shared.cylinder, M.wall, [0.05, 1.4, 0.05], [0, -0.5, 0.12]),
      };
  }
}

/** A greybox person, origin at foot level, facing +z. */
export function buildGreyboxFigure(role: FigureRole = 'worker'): GreyboxFigureParts {
  const object = new THREE.Group();
  object.name = 'figure';
  const bodyY = LEG + BODY / 2;
  const headY = LEG + BODY + HEAD / 2;

  const body = piece('figure.body', shared.box, M.figure, [0.5, BODY, 0.3], [0, bodyY, 0]);
  const skull = piece('figure.head', shared.sphere, M.figure, [HEAD, HEAD, HEAD], [0, 0, 0]);
  const head = pivot('figure.head-pivot', [0, headY, 0], skull);
  const leftLeg = limb('figure.leg-l', -0.12, LEG, [0.14, LEG, 0.16]);
  const rightLeg = limb('figure.leg-r', 0.12, LEG, [0.14, LEG, 0.16]);
  const leftArm = pivot('figure.arm-l', [-0.32, LEG + BODY - 0.1, 0]);
  const rightArm = pivot('figure.arm-r', [0.32, LEG + BODY - 0.1, 0]);
  const clipboard = piece(
    'figure.clipboard',
    shared.box,
    M.wallCutTop,
    [0.24, 0.32, 0.03],
    [0, -0.45, 0.12],
  );
  const broom = new THREE.Group();
  broom.name = 'figure.broom';
  rightArm.add(clipboard, broom);

  const { mesh, where } = marker(role);
  if (where === 'head') head.add(mesh);
  else if (where === 'broom') broom.add(mesh);
  else {
    mesh.position.y += bodyY;
    object.add(mesh);
  }
  // Reviewers always carry a clipboard; the cleaning crew carries a broom instead.
  clipboard.visible = role === 'reviewer' || role === 'critic';
  broom.visible = !clipboard.visible;

  object.add(body, head, leftArm, rightArm, leftLeg, rightLeg);
  if (role === 'ceo') object.scale.setScalar(CEO_SCALE);
  return {
    object,
    body,
    head,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    clipboard,
    broom,
    bodyY,
    headY,
  };
}

export interface GreyboxVehicleParts {
  object: THREE.Group;
  wheels: THREE.Mesh[];
}

/** Four wheels (cylinders on their side) at the corners. */
function wheels(x: number, z: number, size: Vec3, y: number): THREE.Mesh[] {
  return [-x, x].flatMap((wx) =>
    [-z, z].map((wz) =>
      piece(`vehicle.wheel-${wx < 0 ? 'l' : 'r'}${wz < 0 ? 'b' : 'f'}`, wheelGeo, M.wall, size, [
        wx,
        y,
        wz,
      ]),
    ),
  );
}

function vehicle(name: string, body: THREE.Mesh[], tyres: THREE.Mesh[]): GreyboxVehicleParts {
  const object = new THREE.Group();
  object.name = name;
  object.add(...body, ...tyres);
  return { object, wheels: tyres };
}

/** Low box body, seat box and four cylinder wheels. Faces +z. */
export function buildGreyboxGoKart(): GreyboxVehicleParts {
  return vehicle(
    'vehicle.go-kart',
    [
      piece('vehicle.go-kart.body', shared.box, M.furniture, [1.2, 0.3, 2], [0, 0.35, 0]),
      piece('vehicle.go-kart.seat', shared.box, M.wall, [0.6, 0.3, 0.5], [0, 0.65, -0.3]),
    ],
    wheels(0.6, 0.7, [0.2, 0.4, 0.4], 0.2),
  );
}

/** Cab box plus cargo box and four wheels. Faces +z. */
export function buildGreyboxTruck(): GreyboxVehicleParts {
  return vehicle(
    'vehicle.truck',
    [
      piece('vehicle.truck.cab', shared.box, M.furniture, [2, 1.8, 1.6], [0, 1.2, 1.8]),
      piece('vehicle.truck.cargo', shared.box, M.wall, [2.2, 1.6, 3.6], [0, 1.1, -1]),
    ],
    wheels(1, 1.8, [0.4, 0.7, 0.7], 0.35),
  );
}

/** Spin the wheels while moving; stopped wheels hold their last angle. */
export function spinWheels(tyres: readonly THREE.Mesh[], moving: boolean, timeMs: number): void {
  if (!moving) return;
  for (const w of tyres) w.rotation.x = wheelAngle(timeMs);
}

/** Swing the legs while walking, stand them straight otherwise. */
export function swingLegs(
  left: THREE.Object3D,
  right: THREE.Object3D,
  walking: boolean,
  timeMs: number,
): void {
  const a = walking ? legSwing(timeMs) : 0;
  left.rotation.x = a;
  right.rotation.x = -a;
}
