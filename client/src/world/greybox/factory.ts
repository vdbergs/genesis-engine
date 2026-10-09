/**
 * Greybox factory shell: a roofless cutaway with five rooms. Factory-local, the
 * front (road side) is +z and the footprint is 16 m by 8 m. The static shell is
 * one vertex-coloured mesh and the five floors another, so a factory costs five
 * draw calls (shell, floors, chimney, roller door, signs) however many rooms it has.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Agent, Factory } from '@world/types';
import { roadStartZ } from '../roads';
import type { Vec2 } from '../visuals';
import { lineSignState, roomSignState, type SignState } from '../sign-state';
import type { LineState } from '../line-stage';
import { GREY, greyboxMaterials as M } from './palette';
import { createSignBoard } from './sign';

export const ROOM_NAMES = ['assembly', 'print', 'office', 'qa', 'dock'] as const;
export type RoomName = (typeof ROOM_NAMES)[number];

/** A person is 1.8 m and a storey is 3 m (style guide section 4a). */
export const STOREY = 3;
export const NEAR_WALL = 1;
export const FAR_WALL = 3;
export const FLOOR_THICKNESS = 0.1;
const WALL_THICKNESS = 0.3;
const TOP_THICKNESS = 0.1;
export const DOOR_HEIGHT = 2.6;

/** Half the footprint's diagonal: anything drawn around the building sits outside this. */
export const FOOTPRINT_RADIUS = Math.hypot(8, 4);

/** An axis-aligned box on the footprint: centre `x`,`z`, size `w` by `d`, from `y` up `h`. */
interface Block {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  y?: number;
}

/** Room floors: `x0..x1` by `z0..z1`, at height `y`. */
export const ROOMS: Record<RoomName, { x0: number; x1: number; z0: number; z1: number; y: number }> =
  {
    print: { x0: -8, x1: -2, z0: -4, z1: 0, y: 0 },
    qa: { x0: -8, x1: -2, z0: 0, z1: 4, y: 0 },
    assembly: { x0: -2, x1: 8, z0: -4, z1: 0.5, y: 0 },
    dock: { x0: -2, x1: 8, z0: 0.5, z1: 4, y: 0 },
    // One storey above the north end of the main hall; open at the front.
    office: { x0: 2, x1: 6, z0: -4, z1: -0.5, y: STOREY },
  };

/** A room's anchor: the middle of its floor, on top of the slab. Room contents are placed from here. */
export function roomOrigin(name: RoomName): THREE.Vector3 {
  const r = ROOMS[name];
  return new THREE.Vector3((r.x0 + r.x1) / 2, r.y + FLOOR_THICKNESS, (r.z0 + r.z1) / 2);
}

/** The roller door sits in a gap of the front wall. */
const DOOR = { x: 1, w: 4 };

/** Where the existing props stand, room-local from each room's anchor. */
export const ANCHORS = {
  /** Dock crates, beside the roller door; the stacks grow towards +x and +z. */
  dock: { x: 1.5, z: -1.25 },
  /** The review press, in the middle of the print room. */
  print: { x: 0, z: 0 },
  /** The nameplate hangs this high over the manager's office. */
  nameplateY: 12 - (STOREY + FLOOR_THICKNESS),
} as const;

/** Zone pads are 3 m square; they line up in front of the assembly line, inside the hall. */
const ZONE_Z = 0.6;
const ZONE_SPAN = 6.7;
const ZONE_SPACING = 3.2;

/** Zone origin `index` of `count`, room-local in the assembly hall. */
export function zoneSpot(index: number, count: number): Vec2 {
  const spacing = count > 1 ? Math.min(ZONE_SPACING, ZONE_SPAN / (count - 1)) : 0;
  return { x: (index - (count - 1) / 2) * spacing, z: ZONE_Z };
}

/** The visitors' aisle: in at the roller door, across the yard, through the hall doorway. */
const AISLE_X = 3.75;
const YARD_Z = 2.5;

/**
 * Waypoints from HQ to a spot at a zone (`zone` assembly-local, `spot` zone-local),
 * factory-local: down the road, in at the roller door, through the yard into the hall.
 */
export function visitPoints(distance: number, zone: Vec2, spot: Vec2): Vec2[] {
  const hall = roomOrigin('assembly');
  const x = hall.x + zone.x + spot.x;
  const z = hall.z + zone.z + spot.z;
  return [
    { x: 0, z: roadStartZ(distance) },
    { x: 0, z: YARD_Z },
    { x: AISLE_X, z: YARD_Z },
    { x: AISLE_X, z },
    { x, z },
  ];
}

const unit = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const chimneyGeo = new THREE.CylinderGeometry(0.6, 0.6, 8, 16).translate(0, 4, 0);
const doorGeo = unit.clone().scale(DOOR.w, 1, 0.2);
/** Vertices per box: the floor slabs are recoloured room by room in these runs. */
const BOX_VERTICES = unit.getAttribute('position').count;

const color = new THREE.Color();

function blockGeometry(b: Block, hex: number): THREE.BufferGeometry {
  const g = unit
    .clone()
    .scale(b.w, b.h, b.d)
    .translate(b.x, b.y ?? 0, b.z);
  color.setHex(hex);
  const colors = new Float32Array(BOX_VERTICES * 3);
  for (let i = 0; i < BOX_VERTICES; i++) color.toArray(colors, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

/** A wall along x at `z` from `x0` to `x1`, split around its doorway gaps. */
function wallAlongX(z: number, x0: number, x1: number, h: number, gaps: [number, number][] = []) {
  return segments(x0, x1, gaps).map(([a, b]): Block => ({
    x: (a + b) / 2,
    z,
    w: b - a,
    d: WALL_THICKNESS,
    h,
  }));
}

/** A wall along z at `x` from `z0` to `z1`, split around its doorway gaps. */
function wallAlongZ(x: number, z0: number, z1: number, h: number, gaps: [number, number][] = []) {
  return segments(z0, z1, gaps).map(([a, b]): Block => ({
    x,
    z: (a + b) / 2,
    w: WALL_THICKNESS,
    d: b - a,
    h,
  }));
}

function segments(from: number, to: number, gaps: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  let at = from;
  for (const [g0, g1] of [...gaps].sort((a, b) => a[0] - b[0])) {
    if (g0 > at) out.push([at, g0]);
    at = g1;
  }
  if (at < to) out.push([at, to]);
  return out;
}

const X0 = -8;
const X1 = 8;
const Z0 = -4;
const Z1 = 4;
const T = WALL_THICKNESS;

// Walls sit just inside the footprint. Near walls (front, right, interior) are cut to 1 m, far walls (back, left) stand 3 m.
const NEAR_BLOCKS: Block[] = [
  ...wallAlongX(Z1 - T / 2, X0, X1, NEAR_WALL, [[DOOR.x - DOOR.w / 2, DOOR.x + DOOR.w / 2]]),
  ...wallAlongZ(X1 - T / 2, Z0, Z1, NEAR_WALL),
  // Print | qa, and the main hall | yard.
  ...wallAlongX(0, X0, -2, NEAR_WALL, [[-6, -4]]),
  ...wallAlongX(0.5, -2, X1, NEAR_WALL, [[1.5, 6]]),
  // Left rooms | main hall, with a doorway into each.
  ...wallAlongZ(-2, Z0, Z1, NEAR_WALL, [
    [-2.5, -0.5],
    [1.5, 3],
  ]),
];
const FAR_BLOCKS: Block[] = [
  ...wallAlongX(Z0 + T / 2, X0, X1, FAR_WALL),
  ...wallAlongZ(X0 + T / 2, Z0, Z1, FAR_WALL),
];

const office = ROOMS.office;
const OFFICE_Y = office.y + FLOOR_THICKNESS;
// The office's back and side walls; its front stays open.
const OFFICE_BLOCKS: Block[] = [
  { x: (office.x0 + office.x1) / 2, z: Z0 + T / 2, w: office.x1 - office.x0, d: T },
  { x: office.x0 + T / 2, z: (office.z0 + office.z1) / 2, w: T, d: office.z1 - office.z0 },
  { x: office.x1 - T / 2, z: (office.z0 + office.z1) / 2, w: T, d: office.z1 - office.z0 },
].map((b) => ({ ...b, h: FAR_WALL, y: OFFICE_Y }));

/** The darker cap on top of a wall block: a hair wider so it never z-fights the wall. */
const capOf = (b: Block): Block => ({
  ...b,
  w: b.w + 0.02,
  d: b.d + 0.02,
  h: TOP_THICKNESS,
  y: (b.y ?? 0) + b.h - TOP_THICKNESS,
});

const FIXTURES: Block[] = [
  // Assembly line: a long conveyor along the back wall with four stations on it.
  { x: 3, z: -3.1, w: 9, d: 0.8, h: 0.8 },
  ...[-0.3, 2.1, 4.5, 6.9].map((x): Block => ({ x, z: -3.1, w: 1.2, d: 1, h: 1.4 })),
  // Print room: the printer.
  { x: -6.2, z: -3.2, w: 1.6, d: 1, h: 1.2 },
  // QA crash-test bay: a few barriers.
  { x: -6.5, z: 2.5, w: 1.6, d: 0.4, h: 0.8 },
  { x: -5, z: 3.2, w: 1.6, d: 0.4, h: 0.8 },
  { x: -3.5, z: 2.5, w: 1.6, d: 0.4, h: 0.8 },
  // Manager's desk.
  { x: 4, z: -2.8, w: 1.8, d: 0.8, h: 0.75, y: OFFICE_Y },
];

const WALLS = [...NEAR_BLOCKS, ...FAR_BLOCKS, ...OFFICE_BLOCKS];

/** Everything that never moves or changes, in one geometry: walls, their darker tops, fixtures. */
const shellGeo = mergeGeometries(
  [
    ...WALLS.map((b) => blockGeometry(b, GREY.wall)),
    ...WALLS.map(capOf).map((b) => blockGeometry(b, GREY.wallTop)),
    ...FIXTURES.map((b) => blockGeometry(b, GREY.furniture)),
  ],
  false,
);

const floorBlock = (name: RoomName): Block => {
  const r = ROOMS[name];
  return {
    x: (r.x0 + r.x1) / 2,
    z: (r.z0 + r.z1) / 2,
    w: r.x1 - r.x0,
    d: r.z1 - r.z0,
    h: FLOOR_THICKNESS,
    y: r.y,
  };
};

export type FloorShade = 'active' | 'quiet' | 'dim';
const SHADE: Record<FloorShade, number> = {
  active: GREY.floorActive,
  quiet: GREY.floorQuiet,
  dim: GREY.floorDim,
};

/**
 * The floor colour of `room` under `root` (a factory or its shell), read back from
 * the floors mesh, or null when there is no greybox floor.
 */
export function floorColor(root: THREE.Object3D, room: RoomName): number | null {
  const floors = root.getObjectByName('factory.floors');
  if (!(floors instanceof THREE.Mesh)) return null;
  const colors = (floors.geometry as THREE.BufferGeometry).getAttribute('color');
  const first = ROOM_NAMES.indexOf(room) * BOX_VERTICES;
  return color.fromBufferAttribute(colors, first).getHex();
}

export interface FactoryShell {
  readonly group: THREE.Group;
  /** A room's anchor, named `factory.room.<name>`: zones, clutter, docks and the nameplate attach here. */
  room(name: RoomName): THREE.Group;
  /** A room's status sign, named `sign.<name>`. */
  sign(name: RoomName): SignState | null;
  /** Follow the factory: room floors, signs, and the roller door. */
  setFactory(factory: Factory): void;
  /** The sign board the production line's sign is drawn on (shared with the room signs). */
  readonly lineSignObject: THREE.Object3D;
  /** Whether a raycast hit on `lineSignObject` lands on the line's sign rather than a room's. */
  isLineSignHit(hit: THREE.Intersection): boolean;
  /** The world position of the line's sign. */
  lineSignPosition(): THREE.Vector3;
  lineSign(): SignState | null;
  /** Show the ticket and stage this factory's line is on, or Idle for null. */
  setLine(line: LineState | null): void;
  dispose(): void;
}

const working = (a: Agent): boolean => a.activity === 'working';
const compacting = (a: Agent): boolean => a.activity === 'compacting';
const reviewing = (a: Agent): boolean => a.activity === 'reviewing';

/** Which rooms are busy: assembly works, print compacts, the office has anyone, qa reviews, the dock has a queue. */
export function activeRooms(factory: Factory): Record<RoomName, boolean> {
  const agents = factory.zones.flatMap((z) => z.agents);
  const open = factory.isOpen;
  return {
    assembly: open && agents.some(working),
    print: open && agents.some(compacting),
    office: open && agents.length > 0,
    qa: open && agents.some(reviewing),
    dock: open && factory.dockQueue.length > 0,
  };
}

function part(name: string, geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function createFactoryShell(factory: Factory): FactoryShell {
  const group = new THREE.Group();
  group.name = 'factory';

  // The floors are the one piece of geometry each factory owns: their colours follow its state.
  const floorGeo = mergeGeometries(
    ROOM_NAMES.map((name) => blockGeometry(floorBlock(name), GREY.floorQuiet)),
    false,
  );
  const floorColors = floorGeo.getAttribute('color') as THREE.BufferAttribute;
  const floors = part('factory.floors', floorGeo, M.vertexGrey);
  floors.castShadow = false;

  const rooms = {} as Record<RoomName, THREE.Group>;
  for (const name of ROOM_NAMES) {
    const room = new THREE.Group();
    room.name = `factory.room.${name}`;
    room.position.copy(roomOrigin(name));
    rooms[name] = room;
  }

  // One status sign per room, at the room's back edge where the default camera reads it. The room
  // holds an empty slot (`sign.<name>`); all five plates are drawn as one mesh, in factory-local space.
  const spots = ROOM_NAMES.map((name) => {
    const r = ROOMS[name];
    const slot = new THREE.Group();
    slot.name = `sign.${name}`;
    slot.position.set(0, 1.8, (r.z0 - r.z1) / 2 + 0.3);
    rooms[name].add(slot);
    return rooms[name].position.clone().add(slot.position);
  });
  // The line sign (the ticket and stage this factory's line is on, over the front door) is a sixth
  // plate on the same board, so it costs no extra draw call.
  const signs = createSignBoard('factory.signs', [...spots, new THREE.Vector3(0, 4.2, Z1 + 0.3)]);
  const LINE_SIGN = spots.length;
  signs.set(LINE_SIGN, lineSignState(null));

  const chimney = part('factory.chimney', chimneyGeo, M.furniture);
  chimney.position.set(7, 0, -3.2);

  // The roller door: raised to a band over the opening when open, down to the floor when closed.
  const door = part('factory.roller-door', doorGeo, M.wallCutTop);
  door.position.set(DOOR.x, 0, Z1 - 0.1);

  group.add(
    part('factory.shell', shellGeo, M.vertexGrey),
    floors,
    chimney,
    door,
    ...Object.values(rooms),
    signs.object,
  );

  const setFactory = (f: Factory): void => {
    const active = activeRooms(f);
    ROOM_NAMES.forEach((name, i) => {
      // A closed factory dims every room.
      color.setHex(SHADE[!f.isOpen ? 'dim' : active[name] ? 'active' : 'quiet']);
      for (let v = i * BOX_VERTICES; v < (i + 1) * BOX_VERTICES; v++)
        floorColors.setXYZ(v, color.r, color.g, color.b);
    });
    floorColors.needsUpdate = true;
    ROOM_NAMES.forEach((name, i) => signs.set(i, roomSignState(f, name)));
    door.scale.y = f.isOpen ? 0.2 : DOOR_HEIGHT;
    door.position.y = f.isOpen ? DOOR_HEIGHT - 0.2 : 0;
  };
  setFactory(factory);

  return {
    group,
    room: (name) => rooms[name],
    sign: (name) => signs.state(ROOM_NAMES.indexOf(name)),
    setFactory,
    lineSignObject: signs.object,
    isLineSignHit: (hit) => hit.object === signs.object && Math.floor((hit.faceIndex ?? -1) / 2) === LINE_SIGN,
    lineSignPosition: () => signs.object.localToWorld(new THREE.Vector3(0, 4.2, Z1 + 0.3)),
    lineSign: () => signs.state(LINE_SIGN),
    setLine: (l) => signs.set(LINE_SIGN, lineSignState(l)),
    // The floors are ours; the rest is shared module-wide, materials are the shared palette.
    dispose: () => {
      floorGeo.dispose();
      signs.dispose();
      group.removeFromParent();
    },
  };
}
