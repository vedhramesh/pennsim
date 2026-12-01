import { surfaceAt } from '../world/terrain';
// Static collision: one MeshBVH per chunk (plus extras for hero geometry), capsule resolution,
// camera raycasts, and the invisible wall at the edge of the playable polygon.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

interface Entry {
  bvh: MeshBVH;
  box: THREE.Box3;
}

const tmpBox = new THREE.Box3();
const tmpSeg = new THREE.Line3();
const triPoint = new THREE.Vector3();
const capPoint = new THREE.Vector3();
const dir = new THREE.Vector3();
const ray = new THREE.Ray();

export class CollisionWorld {
  private entries = new Map<string, Entry>();
  private boundary: [number, number][] = [];
  private holes: [number, number][][] = [];

  setBoundary(rings: [number, number][][]): void {
    this.boundary = rings[0] ?? [];
    this.holes = rings.slice(1);
  }

  add(key: string, geom: THREE.BufferGeometry): void {
    this.remove(key);
    const bvh = new MeshBVH(geom);
    geom.computeBoundingBox();
    this.entries.set(key, { bvh, box: geom.boundingBox!.clone().expandByScalar(0.5) });
  }

  remove(key: string): void {
    const e = this.entries.get(key);
    if (e) {
      e.bvh.geometry.dispose();
      this.entries.delete(key);
    }
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /**
   * Push a capsule (segment start..end, radius) out of all geometry.
   * Mutates `segment`; returns true if anything was hit.
   */
  resolveCapsule(segment: THREE.Line3, radius: number): boolean {
    let hit = false;
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      tmpBox.makeEmpty();
      tmpBox.expandByPoint(segment.start);
      tmpBox.expandByPoint(segment.end);
      tmpBox.min.addScalar(-radius);
      tmpBox.max.addScalar(radius);
      for (const e of this.entries.values()) {
        if (!e.box.intersectsBox(tmpBox)) continue;
        e.bvh.shapecast({
          intersectsBounds: (box) => box.intersectsBox(tmpBox),
          intersectsTriangle: (tri) => {
            const d = tri.closestPointToSegment(segment, triPoint, capPoint);
            if (d < radius) {
              const depth = radius - d;
              dir.subVectors(capPoint, triPoint);
              if (dir.lengthSq() < 1e-10) tri.getNormal(dir);
              dir.normalize();
              segment.start.addScaledVector(dir, depth);
              segment.end.addScaledVector(dir, depth);
              moved = true;
              hit = true;
            }
          },
        });
      }
      if (!moved) break;
    }
    return hit;
  }

  /** Distance to the first hit along a ray (or Infinity). */
  raycast(origin: THREE.Vector3, direction: THREE.Vector3, far: number): number {
    ray.origin.copy(origin);
    ray.direction.copy(direction);
    let best = far;
    tmpSeg.start.copy(origin);
    tmpSeg.end.copy(origin).addScaledVector(direction, far);
    tmpBox.makeEmpty().expandByPoint(tmpSeg.start).expandByPoint(tmpSeg.end);
    for (const e of this.entries.values()) {
      if (!e.box.intersectsBox(tmpBox)) continue;
      const h = e.bvh.raycastFirst(ray, THREE.DoubleSide, 0, best);
      if (h && h.distance < best) best = h.distance;
    }
    return best;
  }

  /** Height of the walkable surface under (x, z) from y0 downward (0 = ground). */
  groundBelow(x: number, y0: number, z: number): number {
    const d = this.raycast(new THREE.Vector3(x, y0, z), new THREE.Vector3(0, -1, 0), y0 + 0.01);
    // the level you're on: under the Locust bridge that's the street, not the deck overhead
    const t = surfaceAt(x, z, y0);
    return Number.isFinite(d) && d <= y0 ? Math.max(t, y0 - d) : t;
  }

  /** Keep a point inside the playable polygon (invisible walls). Returns the corrected point. */
  clampToBoundary(p: THREE.Vector3, margin = 0.6): void {
    if (this.boundary.length < 3) return;
    const inside = pointIn(p.x, p.z, this.boundary) && !this.holes.some((h) => pointIn(p.x, p.z, h));
    let best = Infinity;
    let bx = 0;
    let bz = 0;
    for (const ring of [this.boundary, ...this.holes]) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, az] = ring[j]!;
        const [cx, cz] = ring[i]!;
        const dx = cx - ax;
        const dz = cz - az;
        const l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.z - az) * dz) / l2));
        const qx = ax + dx * t;
        const qz = az + dz * t;
        const d = Math.hypot(p.x - qx, p.z - qz);
        if (d < best) {
          best = d;
          bx = qx;
          bz = qz;
        }
      }
    }
    if (inside && best >= margin) return;
    // move to `margin` inside from the closest edge point
    let nx = p.x - bx;
    let nz = p.z - bz;
    const l = Math.hypot(nx, nz) || 1;
    nx /= l;
    nz /= l;
    if (!inside) {
      nx = -nx;
      nz = -nz;
    }
    p.x = bx + nx * margin;
    p.z = bz + nz * margin;
  }

  isInside(x: number, z: number): boolean {
    return this.boundary.length < 3 || (pointIn(x, z, this.boundary) && !this.holes.some((h) => pointIn(x, z, h)));
  }
}

function pointIn(x: number, z: number, r: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!;
    const [xj, zj] = r[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
