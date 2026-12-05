// Accumulates building-material geometry (position, normal, aUV, aInfo, aInfo2) plus a plain
// collision soup. Also used by hero builders so landmarks get the same windows/lighting.
import earcut from 'earcut';
import * as THREE from 'three';

export const KIND = { wall: 0, roof: 1, parapet: 2, trim: 3, porchWall: 4, porchTrim: 5, roofMetal: 6 } as const;

export interface WallStyle {
  preset: number;
  seed: number;
  floorH: number;
  flags: number;
  /** top of the windowed part of the wall (eave height) */
  top: number;
  /** bottom of the wall (0, or skywalk underside) */
  minH: number;
  /** wall color override 0xRRGGBB, or -1 for the preset color */
  tint?: number;
  /** [secondary preset (255 none), share of walls in it 0..255, ground floor (0 none, 1 shopfront, 2 glass lobby), unused] */
  mix?: ArrayLike<number>;
  /** photo facade row, -1 none */
  fac?: number;
}

/** Per-wall random (which of a building's two materials this wall is in). Shared with buildingDetail. */
export function wallHash(ax: number, az: number, bx: number): number {
  const hx = Math.sin(Math.round(ax * 2) * 12.9898 + Math.round(az * 2) * 78.233 + Math.round(bx * 2) * 3.17) * 43758.5453;
  return hx - Math.floor(hx);
}

const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpN = new THREE.Vector3();

export class GeoBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  info: number[] = [];
  info2: number[] = [];
  tint: number[] = [];
  mix: number[] = [];
  /** per vertex: how far the ground beside this wall sits above the building's base (m) */
  gnd: number[] = [];
  fac: number[] = [];
  /** first vertex of every wall quad (4 verts each) */
  wallStarts: number[] = [];
  idx: number[] = [];
  /** per-wall random, so a building can be part one material, part another */
  private segHash = 0;

  private vert(x: number, y: number, z: number, n: THREE.Vector3, u: number, v: number, s: WallStyle, kind: number, segLen: number) {
    this.gnd.push(0);
    this.fac.push(s.fac ?? -1);
    const m = s.mix;
    this.mix.push(m ? m[0]! : 255, m ? m[1]! / 255 : 0, m ? m[2]! : 0, this.segHash);
    this.pos.push(x, y, z);
    this.nrm.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.info.push(s.preset, s.seed, segLen, s.floorH);
    this.info2.push(kind, s.top, s.flags, s.minH);
    const t = s.tint ?? -1;
    if (t < 0) this.tint.push(-1, -1, -1);
    else this.tint.push(((t >> 16) & 255) / 255, ((t >> 8) & 255) / 255, (t & 255) / 255);
    return this.pos.length / 3 - 1;
  }

  /** Adds a triangle, flipping it if its winding disagrees with `n`. */
  private tri(i0: number, i1: number, i2: number, n: THREE.Vector3) {
    const p = this.pos;
    tmpA.set(p[i1 * 3]! - p[i0 * 3]!, p[i1 * 3 + 1]! - p[i0 * 3 + 1]!, p[i1 * 3 + 2]! - p[i0 * 3 + 2]!);
    tmpB.set(p[i2 * 3]! - p[i0 * 3]!, p[i2 * 3 + 1]! - p[i0 * 3 + 1]!, p[i2 * 3 + 2]! - p[i0 * 3 + 2]!);
    tmpA.cross(tmpB);
    if (tmpA.dot(n) >= 0) this.idx.push(i0, i1, i2);
    else this.idx.push(i0, i2, i1);
  }

  /** Vertical wall quad along a->b from y0 to y1, facing `outward` (xz). */
  wall(ax: number, az: number, bx: number, bz: number, y0: number, y1: number, s: WallStyle, kind: number = KIND.wall, u0 = 0, fullLen?: number) {
    const dx = bx - ax;
    const dz = bz - az;
    const len0 = Math.hypot(dx, dz);
    const len = fullLen ?? len0;
    if (len0 < 1e-4 || y1 - y0 < 1e-4) return;
    // outward normal for positive-area (x->z CCW) rings is (dz, -dx)
    tmpN.set(dz / len0, 0, -dx / len0);
    if (kind === KIND.parapet) tmpN.negate();
    const n = tmpN.clone();
    this.segHash = wallHash(ax, az, bx);
    this.wallStarts.push(this.pos.length / 3);
    const a0 = this.vert(ax, y0, az, n, u0, y0, s, kind, len);
    const b0 = this.vert(bx, y0, bz, n, u0 + len0, y0, s, kind, len);
    const b1 = this.vert(bx, y1, bz, n, u0 + len0, y1, s, kind, len);
    const a1 = this.vert(ax, y1, az, n, u0, y1, s, kind, len);
    this.tri(a0, b0, b1, n);
    this.tri(a0, b1, a1, n);
  }

  /**
   * Planar wall face along a->b, given as a polygon with holes in (u = metres along the wall, y)
   * space: real window and door openings cut through the wall (hero buildings).
   */
  facePoly(ax: number, az: number, bx: number, bz: number, outer: [number, number][], holes: [number, number][][], s: WallStyle, kind: number = KIND.wall, uOff = 0, fullLen?: number) {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    const segLen = fullLen ?? len;
    if (len < 1e-4 || outer.length < 3) return;
    const tx = dx / len;
    const tz = dz / len;
    const n = new THREE.Vector3(tz, 0, -tx);
    this.segHash = wallHash(ax, az, bx);
    const flat: number[] = [];
    const hs: number[] = [];
    for (const [u, y] of outer) flat.push(u, y);
    for (const h of holes) {
      hs.push(flat.length / 2);
      for (const [u, y] of h) flat.push(u, y);
    }
    const tris = earcut(flat, hs, 2);
    const base = this.pos.length / 3;
    for (let k = 0; k < flat.length; k += 2) this.vert(ax + tx * flat[k]!, flat[k + 1]!, az + tz * flat[k]!, n, uOff + flat[k]!, flat[k + 1]!, s, kind, segLen);
    for (let k = 0; k < tris.length; k += 3) this.tri(base + tris[k]!, base + tris[k + 1]!, base + tris[k + 2]!, n);
  }

  /** Horizontal cap (roof or underside) over rings (outer + holes) at height y. */
  cap(rings: [number, number][][], y: number, s: WallStyle, up = true, kind: number = KIND.roof) {
    const flat: number[] = [];
    const holes: number[] = [];
    rings.forEach((r, i) => {
      if (i > 0) holes.push(flat.length / 2);
      for (const [x, z] of r) flat.push(x, z);
    });
    const tris = earcut(flat, holes, 2);
    const n = new THREE.Vector3(0, up ? 1 : -1, 0);
    const base = this.pos.length / 3;
    for (let k = 0; k < flat.length; k += 2) this.vert(flat[k]!, y, flat[k + 1]!, n, flat[k]!, flat[k + 1]!, s, kind, 1);
    for (let k = 0; k < tris.length; k += 3) this.tri(base + tris[k]!, base + tris[k + 1]!, base + tris[k + 2]!, n);
  }

  /** Arbitrary planar quad a-b-c-d, wound to face `want`. */
  freeQuad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, want: THREE.Vector3, s: WallStyle, kind: number) {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (n.lengthSq() < 1e-12) n.subVectors(c, a).cross(new THREE.Vector3().subVectors(d, a));
    if (n.dot(want) < 0) [b, d] = [d, b];
    this.freeTri(a, b, c, s, kind);
    this.freeTri(a, c, d, s, kind);
  }

  /** Arbitrary triangle (roof slopes). If `upward`, the winding is flipped so it faces up. */
  freeTri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, s: WallStyle, kind: number, upward = false) {
    let n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
    if (upward && n.y < 0) {
      [b, c] = [c, b];
      n = n.negate();
    }
    const ia = this.vert(a.x, a.y, a.z, n, a.x + a.z, a.y, s, kind, 1);
    const ib = this.vert(b.x, b.y, b.z, n, b.x + b.z, b.y, s, kind, 1);
    const ic = this.vert(c.x, c.y, c.z, n, c.x + c.z, c.y, s, kind, 1);
    this.idx.push(ia, ib, ic);
  }

  get empty() {
    return this.idx.length === 0;
  }

  toGeometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('aUV', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.info, 4));
    g.setAttribute('aInfo2', new THREE.Float32BufferAttribute(this.info2, 4));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 3));
    g.setAttribute('aMix', new THREE.Float32BufferAttribute(this.mix, 4));
    g.setAttribute('aGround', new THREE.Float32BufferAttribute(this.gnd, 1));
    g.setAttribute('aFac', new THREE.Float32BufferAttribute(this.fac, 1));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** Collision triangle soup (positions only). */
export class ColBuilder {
  pos: number[] = [];
  idx: number[] = [];

  quad(ax: number, az: number, bx: number, bz: number, y0: number, y1: number) {
    // a wall of no length is a pole the player snags on (a corner of the Quad's gates did this)
    if (Math.abs(bx - ax) + Math.abs(bz - az) < 0.02 || y1 - y0 < 0.01) return;
    const i = this.pos.length / 3;
    this.pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az);
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  cap(rings: [number, number][][], y: number) {
    const flat: number[] = [];
    const holes: number[] = [];
    rings.forEach((r, i) => {
      if (i > 0) holes.push(flat.length / 2);
      for (const [x, z] of r) flat.push(x, z);
    });
    const tris = earcut(flat, holes, 2);
    const base = this.pos.length / 3;
    for (let k = 0; k < flat.length; k += 2) this.pos.push(flat[k]!, y, flat[k + 1]!);
    for (const t of tris) this.idx.push(base + t);
  }

  /** One triangle (ramps). */
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) {
    const i = this.pos.length / 3;
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    this.idx.push(i, i + 1, i + 2);
  }

  /** Axis-aligned-ish prism around a point (trunks, poles). */
  post(x: number, z: number, r: number, h: number, sides = 4, y0 = 0) {
    const ring: [number, number][] = [];
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2 + Math.PI / sides;
      ring.push([x + Math.cos(a) * r, z + Math.sin(a) * r]);
    }
    for (let k = 0; k < sides; k++) {
      const a = ring[k]!;
      const b = ring[(k + 1) % sides]!;
      this.quad(a[0], a[1], b[0], b[1], y0, y0 + h);
    }
    this.cap([ring], y0 + h);
  }

  /** Arbitrary triangles (from a hero builder's collision geometry). */
  addGeometry(g: THREE.BufferGeometry) {
    const p = g.getAttribute('position');
    const base = this.pos.length / 3;
    for (let k = 0; k < p.count; k++) this.pos.push(p.getX(k), p.getY(k), p.getZ(k));
    const ix = g.getIndex();
    if (ix) for (let k = 0; k < ix.count; k++) this.idx.push(base + ix.getX(k));
    else for (let k = 0; k < p.count; k++) this.idx.push(base + k);
  }

  toGeometry(): THREE.BufferGeometry | null {
    if (!this.idx.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setIndex(new THREE.Uint32BufferAttribute(this.idx, 1));
    return g;
  }
}
