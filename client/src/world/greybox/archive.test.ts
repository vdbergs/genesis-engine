import { describe, it, expect } from 'vitest';
import { BOX_CAP } from '../archive-trips';
import { ArchiveMesh } from './archive';

describe('greybox archive', () => {
  it('stacks one box per archived ticket and puts the total on the sign', () => {
    const archive = new ArchiveMesh();
    archive.setCount(3);
    expect(archive.group.getObjectByName('archive.boxes')!.children).toHaveLength(3);
    expect(archive.signText).toBe('Archive 3');
    archive.dispose();
  });

  it('caps the stack while the sign carries the whole total', () => {
    const archive = new ArchiveMesh();
    archive.setCount(BOX_CAP + 30);
    expect(archive.group.getObjectByName('archive.boxes')!.children).toHaveLength(BOX_CAP);
    expect(archive.signText).toBe(`Archive ${BOX_CAP + 30}`);
    archive.dispose();
  });

  it('shows the truck with its load on the road and hides it when parked', () => {
    const archive = new ArchiveMesh();
    archive.updateTruck({ x: 4, z: 2, heading: 0, loaded: 3 });
    expect(archive.truck.visible).toBe(true);
    expect(archive.truck.getObjectByName('archive.truck.cargo')!.children).toHaveLength(3);
    archive.updateTruck({ x: 5, z: 2, heading: 0, loaded: 0 });
    expect(archive.truck.getObjectByName('archive.truck.cargo')!.children).toHaveLength(0);
    archive.updateTruck(null);
    expect(archive.truck.visible).toBe(false);
    archive.dispose();
  });
});
