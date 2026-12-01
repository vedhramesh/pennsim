// Vertex-colored geometry builder for hero details, statues, the character, etc.
import earcut from 'earcut';
import * as THREE from 'three';

const va = new THREE.Vector3();
const vb = new THREE.Vector3();

export class LitBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  emis: number[] = [];
  idx: number[] = [];

  private v(p: THREE.Vector3 | number[], n: THREE.Vector3 | number[], c: number[], e: number): number {
    if (Array.isArray(p)) this.pos.push(p[0]!, p[1]!, p[2]!);
    else this.pos.push(p.x, p.y, p.z);
    if (Array.isArray(n)) this.nrm.push(n[0]!, n[1]!, n[2]!);
    else this.nrm.push(n.x, n.y, n.z);
    this.col.push(c[0]!, c[1]!, c[2]!);
    this.emis.push(e);
    return this.pos.length / 3 - 1;
  }

  /** Flat-shaded triangle (normal from winding: counter-clockwise = front). */
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, color: number[], e = 0): void {
    const n = va.subVectors(b, a).cross(vb.subVectors(c, a)).normalize().clone();
    const i = this.v(a, n, color, e);
    this.v(b, n, color, e);
    this.v(c, n, color, e);
    this.idx.push(i, i + 1, i + 2);
  }

  /** Flat quad a,b,c,d in counter-clockwise order seen from the front. */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, color: number[], e = 0): void {
    const n = va.subVectors(b, a).cross(vb.subVectors(c, a)).normalize().clone();
    const i = this.v(a, n, color, e);
    this.v(b, n, color, e);
    this.v(c, n, color, e);
    this.v(d, n, color, e);
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** Axis-aligned box, optionally rotated about Y around (cx, cz). */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number[], e = 0, rotY = 0, cx = 0, cz = 0): void {
    const P = (x: number, y: number, z: number) => {
      if (!rotY) return new THREE.Vector3(x, y, z);
      const dx = x - cx;
      const dz = z - cz;
      const c = Math.cos(rotY);
      const s = Math.sin(rotY);
      return new THREE.Vector3(cx + dx * c + dz * s, y, cz - dx * s + dz * c);
    };
    const p000 = P(x0, y0, z0), p100 = P(x1, y0, z0), p110 = P(x1, y1, z0), p010 = P(x0, y1, z0);
    const p001 = P(x0, y0, z1), p101 = P(x1, y0, z1), p111 = P(x1, y1, z1), p011 = P(x0, y1, z1);
    this.quad(p001, p101, p111, p011, color, e); // +z
    this.quad(p100, p000, p010, p110, color, e); // -z
    this.quad(p101, p100, p110, p111, color, e); // +x
    this.quad(p000, p001, p011, p010, color, e); // -x
    this.quad(p011, p111, p110, p010, color, e); // +y
    this.quad(p000, p100, p101, p001, color, e); // -y
  }

  /** Extrude a polygon (x,z ring, any winding) from y0 to y1 with walls + top cap. */
  prism(ring: [number, number][], y0: number, y1: number, color: number[], topColor = color, e = 0, bottom = false): void {
    const r = signedArea(ring) > 0 ? ring : ring.slice().reverse();
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % r.length]!;
      // positive area ring => outward normal (dz, -dx); quad CCW seen from outside
      this.quad(new THREE.Vector3(b[0], y0, b[1]), new THREE.Vector3(a[0], y0, a[1]), new THREE.Vector3(a[0], y1, a[1]), new THREE.Vector3(b[0], y1, b[1]), color, e);
    }
    this.cap(r, y1, topColor, true, e);
    if (bottom) this.cap(r, y0, color, false, e);
  }

  cap(ring: [number, number][], y: number, color: number[], up = true, e = 0): void {
    const flat = ring.flatMap((p) => p);
    const tris = earcut(flat, undefined, 2);
    const n = [0, up ? 1 : -1, 0];
    const base = this.pos.length / 3;
    for (const p of ring) this.v([p[0], y, p[1]], n, color, e);
    for (let k = 0; k < tris.length; k += 3) {
      const a = base + tris[k]!;
      const b = base + tris[k + 1]!;
      const c = base + tris[k + 2]!;
      // earcut winding vs up: check and flip
      const ay = this.pos;
      const cross = (ay[b * 3]! - ay[a * 3]!) * (ay[c * 3 + 2]! - ay[a * 3 + 2]!) - (ay[b * 3 + 2]! - ay[a * 3 + 2]!) * (ay[c * 3]! - ay[a * 3]!);
      // for +y normal with x right, z toward viewer, CCW-from-above means cross < 0
      if ((cross < 0) === up) this.idx.push(a, b, c);
      else this.idx.push(a, c, b);
    }
  }

  /** Vertical cylinder (low-poly). */
  cylinder(cx: number, cz: number, r0: number, r1: number, y0: number, y1: number, sides: number, color: number[], e = 0, capTop = true): void {
    for (let k = 0; k < sides; k++) {
      const a0 = (k / sides) * Math.PI * 2;
      const a1 = ((k + 1) / sides) * Math.PI * 2;
      const p0 = new THREE.Vector3(cx + Math.cos(a0) * r0, y0, cz + Math.sin(a0) * r0);
      const p1 = new THREE.Vector3(cx + Math.cos(a1) * r0, y0, cz + Math.sin(a1) * r0);
      const p2 = new THREE.Vector3(cx + Math.cos(a1) * r1, y1, cz + Math.sin(a1) * r1);
      const p3 = new THREE.Vector3(cx + Math.cos(a0) * r1, y1, cz + Math.sin(a0) * r1);
      if (r1 > 1e-4) this.quad(p1, p0, p3, p2, color, e);
      else this.tri(p1, p0, p3, color, e);
    }
    if (capTop && r1 > 1e-4) {
      const ring: [number, number][] = [];
      for (let k = 0; k < sides; k++) ring.push([cx + Math.cos((k / sides) * Math.PI * 2) * r1, cz + Math.sin((k / sides) * Math.PI * 2) * r1]);
      this.cap(ring, y1, color, true, e);
    }
  }

  /** Pyramid/spire over a ring, apex at (cx, yTop, cz). */
  pyramid(ring: [number, number][], y0: number, cx: number, cz: number, yTop: number, color: number[]): void {
    const r = signedArea(ring) > 0 ? ring : ring.slice().reverse();
    const apex = new THREE.Vector3(cx, yTop, cz);
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % r.length]!;
      this.tri(new THREE.Vector3(b[0], y0, b[1]), new THREE.Vector3(a[0], y0, a[1]), apex, color);
    }
  }

  merge(other: LitBuilder): void {
    const base = this.pos.length / 3;
    this.pos.push(...other.pos);
    this.nrm.push(...other.nrm);
    this.col.push(...other.col);
    this.emis.push(...other.emis);
    for (const i of other.idx) this.idx.push(base + i);
  }

  get empty(): boolean {
    return this.idx.length === 0;
  }

  toGeometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aEmissive', new THREE.Float32BufferAttribute(this.emis, 1));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

export function signedArea(r: [number, number][]): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j]![0] * r[i]![1] - r[i]![0] * r[j]![1];
  return a / 2;
}
