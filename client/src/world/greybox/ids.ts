/** Element IDs of the greybox scene: the asset manifest must have an entry for each. */

export const ROOM_NAMES = ['assembly', 'print', 'office', 'qa', 'dock'] as const;

export const HQ_ID = 'hq';
export const FACTORY_ID = 'factory';
export const TREE_ID = 'prop.tree';
export const LAMP_ID = 'prop.lamp';
export const ROAD_ID = 'road.strip';

export const GREYBOX_ELEMENT_IDS: readonly string[] = [
  HQ_ID,
  FACTORY_ID,
  ...ROOM_NAMES.map((room) => `factory.room.${room}`),
  TREE_ID,
  LAMP_ID,
  ROAD_ID,
];
