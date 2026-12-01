// Building blocks for hand-tuned landmarks: hipped/mansard roof bands, towers, crenellations,
// walls with walk-through gates, and facade-photo application.
import * as THREE from 'three';
import { BFLAG, presetIndex, type PresetName } from '../../shared/format';
import type { BuildingPart } from '../world/chunkData';
import { KIND, type WallStyle } from '../world/GeoBuilder';
import { signedArea } from '../world/LitBuilder';
import type { HeroContext } from './types';

export type Ring = [number, number][];

export const COL = {
  slate: [0.27, 0.3, 0.34],
  slateDark: [0.2, 0.22, 0.26],
  copper: [0.33, 0.55, 0.47],
  stone: [0.78, 0.74, 0.64],
  stoneDark: [0.55, 0.52, 0.46],
  serpentine: [0.5, 0.56, 0.45],
  brick: [0.62, 0.32, 0.23],
  brickDark: [0.45, 0.22, 0.17],
  terracotta: [0.72, 0.36, 0.22],
  concrete: [0.72, 0.7, 0.64],
  bronze: [0.42, 0.33, 0.2],
  patina: [0.36, 0.52, 0.44],
  iron: [0.12, 0.13, 0.13],
  wood: [0.5, 0.33, 0.18],
  white: [0.92, 0.9, 0.85],
  glassDark: [0.16, 0.2, 0.26],
};

export function style(ctx: HeroContext, part: BuildingPart, preset: PresetName, floorH: number, top: number): WallStyle {
  return { preset: presetIndex(preset), seed: ctx.seed, floorH, flags: part.flags & ~BFLAG.hero, top, minH: 0 };
}

/** Drop vertices closer than `minEdge` and nearly collinear ones (roofs hate tiny edges). */
export function simplifyRing(r: Ring, minEdge = 1.4, sin = 0.08): Ring {
  let out = r.slice();
  for (let pass = 0; pass < 4; pass++) {
    const next: Ring = [];
    for (let i = 0; i < out.length; i++) {
      const p = out[(i - 1 + out.length) % out.length]!;
      const c = out[i]!;
      const n = out[(i + 1) % out.length]!;
      const ax = c[0] - p[0];
      const az = c[1] - p[1];
      const bx = n[0] - c[0];
      const bz = n[1] - c[1];
      const la = Math.hypot(ax, az);
      const lb = Math.hypot(bx, bz);
      if (la < minEdge && next.length) continue;
      if (Math.abs((ax * bz - az * bx) / (la * lb || 1)) < sin && ax * bx + az * bz > 0) continue;
      next.push(c);
    }
    if (next.length < 3 || next.length === out.length) break;
    out = next;
  }
  return out.length >= 3 ? out : r;
}

/** Miter-offset a ring toward the building's material side by d (works for outer rings and holes). */
export function insetRing(r: Ring, d: number): Ring {
  const n = r.length;
  const out: Ring = [];
  for (let i = 0; i < n; i++) {
    const p = r[(i - 1 + n) % n]!;
    const c = r[i]!;
    const q = r[(i + 1) % n]!;
    const n1 = inward(p, c);
    const n2 = inward(c, q);
    let bx = n1[0] + n2[0];
    let bz = n1[1] + n2[1];
    const bl = Math.hypot(bx, bz);
    if (bl < 1e-6) {
      bx = n1[0];
      bz = n1[1];
    } else {
      bx /= bl;
      bz /= bl;
    }
    const cosHalf = Math.max(0.35, bx * n1[0] + bz * n1[1]);
    const m = Math.min(d / cosHalf, d * 1.6);
    out.push([c[0] + bx * m, c[1] + bz * m]);
  }
  return out;
}

function inward(a: [number, number], b: [number, number]): [number, number] {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l = Math.hypot(dx, dz) || 1;
  return [-dz / l, dx / l];
}

/**
 * Hipped/mansard roof over a footprint (outer + holes): sloped band from the eave line up to an
 * inset ring at `ridgeY`, then a flat cap. Rings must be oriented (outer +, holes -).
 */
export function roofBand(ctx: HeroContext, rings: Ring[], eaveY: number, ridgeY: number, inset: number, color: number[], capColor = color): void {
  const lit = ctx.lit;
  const simple = rings.map((r) => simplifyRing(r, 3, 0.12));
  // inset, then pull back any point that escaped the footprint (miters fold at sharp/reflex corners)
  const inner = simple.map((r) => insetRing(r, inset));
  const inFootprint = (p: [number, number]) => pointInRing(p, simple[0]!) && !simple.slice(1).some((h) => pointInRing(p, h));
  inner.forEach((ir, ri) =>
    ir.forEach((p, i) => {
      if (inFootprint(p)) return;
      const o = simple[ri]![i]!;
      // try a shorter inset along the same direction before giving up
      for (const f of [0.6, 0.35, 0.15]) {
        const q: [number, number] = [o[0] + (p[0] - o[0]) * f, o[1] + (p[1] - o[1]) * f];
        if (inFootprint(q)) {
          ir[i] = q;
          return;
        }
      }
      ir[i] = [o[0], o[1]];
    }),
  );
  simple.forEach((r, ri) => {
    const ir = inner[ri]!;
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % r.length]!;
      const a2 = ir[i]!;
      const b2 = ir[(i + 1) % r.length]!;
      // outward-facing slope: a,b at eave; b2,a2 at ridge. Winding chosen so the normal points up/out.
      const A = new THREE.Vector3(a[0], eaveY, a[1]);
      const B = new THREE.Vector3(b[0], eaveY, b[1]);
      const B2 = new THREE.Vector3(b2[0], ridgeY, b2[1]);
      const A2 = new THREE.Vector3(a2[0], ridgeY, a2[1]);
      const nrm = new THREE.Vector3().subVectors(A, B).cross(new THREE.Vector3().subVectors(B2, B));
      if (nrm.y >= 0) lit.quad(B, A, A2, B2, color);
      else lit.quad(A, B, B2, A2, color);
    }
  });
  // flat roof at the eave over the real footprint (robust for courtyards and thin wings);
  // the sloped band sits on top of it around the edges
  capRings(ctx, rings, eaveY + 0.05, capColor);
  // eave lip (thin dark line reads as a gutter shadow)
  for (const r of simple)
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % r.length]!;
      const out = [-(inward(a, b)[0]) * 0.35, -(inward(a, b)[1]) * 0.35];
      lit.quad(
        new THREE.Vector3(b[0] + out[0]!, eaveY - 0.35, b[1] + out[1]!),
        new THREE.Vector3(a[0] + out[0]!, eaveY - 0.35, a[1] + out[1]!),
        new THREE.Vector3(a[0] + out[0]!, eaveY + 0.05, a[1] + out[1]!),
        new THREE.Vector3(b[0] + out[0]!, eaveY + 0.05, b[1] + out[1]!),
        COL.slateDark,
      );
    }
}

/** Flat cap with holes using the lit builder (earcut via a temporary shape). */
export function capRings(ctx: HeroContext, rings: Ring[], y: number, color: number[]): void {
  if (!rings.length) return;
  const outer = rings[0]!.map(([x, z]) => new THREE.Vector2(x, z));
  const holes = rings.slice(1).map((r) => r.map(([x, z]) => new THREE.Vector2(x, z)));
  const faces = THREE.ShapeUtils.triangulateShape(outer, holes);
  const pts = [...outer, ...holes.flat()];
  for (const [i, j, k] of faces) {
    const a = new THREE.Vector3(pts[i!]!.x, y, pts[i!]!.y);
    const b = new THREE.Vector3(pts[j!]!.x, y, pts[j!]!.y);
    const c = new THREE.Vector3(pts[k!]!.x, y, pts[k!]!.y);
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (n.y >= 0) ctx.lit.tri(a, b, c, color);
    else ctx.lit.tri(a, c, b, color);
  }
}

/** Shader-windowed walls along every ring edge, optionally leaving gates (walk-through gaps). */
export function heroWalls(ctx: HeroContext, rings: Ring[], s: WallStyle, y0: number, y1: number, gates: Gate[] = []): void {
  for (const r of rings)
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % r.length]!;
      for (const [t0, t1, gy] of edgePieces(a, b, gates)) {
        const ax = a[0] + (b[0] - a[0]) * t0;
        const az = a[1] + (b[1] - a[1]) * t0;
        const bx = a[0] + (b[0] - a[0]) * t1;
        const bz = a[1] + (b[1] - a[1]) * t1;
        const lo = Math.max(y0, gy);
        ctx.geo.wall(ax, az, bx, bz, lo, y1, s, KIND.wall);
        ctx.col.quad(ax, az, bx, bz, lo, y1);
      }
    }
}

export interface Gate {
  x: number;
  z: number;
  halfWidth: number;
  height: number;
}

/** Split edge a->b around gates: returns [t0, t1, bottomY] pieces (bottomY > 0 = lintel above a gate). */
export function edgePieces(a: [number, number], b: [number, number], gates: Gate[]): [number, number, number][] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!gates.length || len < 1e-6) return [[0, 1, 0]];
  const cuts: [number, number, number][] = [];
  for (const g of gates) {
    // distance from the gate center to the edge line, and the projection
    const t = ((g.x - a[0]) * (b[0] - a[0]) + (g.z - a[1]) * (b[1] - a[1])) / (len * len);
    const px = a[0] + (b[0] - a[0]) * t;
    const pz = a[1] + (b[1] - a[1]) * t;
    if (Math.hypot(px - g.x, pz - g.z) > 14) continue; // gate is not on this edge
    const w = g.halfWidth / len;
    const t0 = Math.max(0, t - w);
    const t1 = Math.min(1, t + w);
    if (t1 > t0) cuts.push([t0, t1, g.height]);
  }
  if (!cuts.length) return [[0, 1, 0]];
  cuts.sort((p, q) => p[0] - q[0]);
  const out: [number, number, number][] = [];
  let t = 0;
  for (const [c0, c1, h] of cuts) {
    if (c0 > t) out.push([t, c0, 0]);
    out.push([c0, c1, h]);
    t = Math.max(t, c1);
  }
  if (t < 1) out.push([t, 1, 0]);
  return out;
}

/** Square tower with optional spire/crenellations. Visual + collision. */
export function tower(
  ctx: HeroContext,
  x: number,
  z: number,
  half: number,
  y0: number,
  y1: number,
  s: WallStyle,
  cap: 'spire' | 'crenel' | 'pyramid' | 'flat',
  capColor: number[] = COL.slate,
  rot = 0,
): void {
  const c = Math.cos(rot);
  const sn = Math.sin(rot);
  const P = (dx: number, dz: number): [number, number] => [x + dx * c - dz * sn, z + dx * sn + dz * c];
  // positive-area ring (x->z CCW)
  const ring: Ring = [P(-half, -half), P(-half, half), P(half, half), P(half, -half)];
  if (signedArea(ring) < 0) ring.reverse();
  for (let i = 0; i < 4; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % 4]!;
    ctx.geo.wall(a[0], a[1], b[0], b[1], y0, y1, s, KIND.wall);
    ctx.col.quad(a[0], a[1], b[0], b[1], y0, y1);
  }
  const trim = COL.stone;
  if (cap === 'crenel') {
    ctx.lit.prism(insetRing(ring, -0.3), y1, y1 + 0.5, trim);
    const m = half * 2;
    const n = Math.max(2, Math.round(m / 1.6));
    for (let i = 0; i < 4; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % 4]!;
      for (let k = 0; k < n; k += 2) {
        const t0 = k / n;
        const t1 = (k + 1) / n;
        const p0: [number, number] = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
        const p1: [number, number] = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
        const nx = -(inward(a, b)[0]) * 0.3;
        const nz = -(inward(a, b)[1]) * 0.3;
        const ii = inward(a, b);
        const merlon: Ring = [
          [p0[0] + nx, p0[1] + nz],
          [p1[0] + nx, p1[1] + nz],
          [p1[0] + ii[0] * 0.5, p1[1] + ii[1] * 0.5],
          [p0[0] + ii[0] * 0.5, p0[1] + ii[1] * 0.5],
        ];
        ctx.lit.prism(merlon, y1 + 0.5, y1 + 1.6, trim);
      }
    }
    // corner pinnacles
    for (const p of ring) ctx.lit.cylinder(p[0], p[1], 0.5, 0.05, y1 + 0.5, y1 + 4, 4, trim);
    ctx.lit.cap(ring, y1 + 0.45, COL.slateDark);
  } else if (cap === 'spire') {
    ctx.lit.prism(insetRing(ring, -0.25), y1, y1 + 0.6, trim);
    ctx.lit.pyramid(ring, y1 + 0.6, x, z, y1 + 0.6 + half * 3.2, capColor);
  } else if (cap === 'pyramid') {
    ctx.lit.prism(insetRing(ring, -0.3), y1, y1 + 0.5, trim);
    ctx.lit.pyramid(insetRing(ring, -0.3), y1 + 0.5, x, z, y1 + 0.5 + half * 1.3, capColor);
  } else {
    ctx.lit.prism(insetRing(ring, -0.3), y1, y1 + 0.6, trim);
  }
  ctx.col.cap([ring], y1);
}

/** Lit-geometry facade decorations: horizontal string course around rings at height y. */
export function stringCourse(ctx: HeroContext, rings: Ring[], y: number, h: number, out: number, color: number[]): void {
  for (const r of rings) {
    const outer = insetRing(r, -out);
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % r.length]!;
      const a2 = outer[i]!;
      const b2 = outer[(i + 1) % r.length]!;
      // front face
      ctx.lit.quad(
        new THREE.Vector3(b2[0], y, b2[1]),
        new THREE.Vector3(a2[0], y, a2[1]),
        new THREE.Vector3(a2[0], y + h, a2[1]),
        new THREE.Vector3(b2[0], y + h, b2[1]),
        color,
      );
      // top face
      ctx.lit.quad(
        new THREE.Vector3(b2[0], y + h, b2[1]),
        new THREE.Vector3(a2[0], y + h, a2[1]),
        new THREE.Vector3(a[0], y + h, a[1]),
        new THREE.Vector3(b[0], y + h, b[1]),
        color,
      );
    }
  }
}

export function pointInRing(p: [number, number], r: Ring): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!;
    const [xj, zj] = r[j]!;
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** The ring's area-weighted centroid. */
export function centroid(r: Ring): [number, number] {
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j]![0] * r[i]![1] - r[i]![0] * r[j]![1];
    a += f;
    cx += (r[j]![0] + r[i]![0]) * f;
    cz += (r[j]![1] + r[i]![1]) * f;
  }
  return Math.abs(a) < 1e-9 ? r[0]! : [cx / (3 * a), cz / (3 * a)];
}

/** Closest point on a ring to (x, z), plus the edge direction there. */
export function closestOnRing(r: Ring, x: number, z: number): { p: [number, number]; d: number; dir: number; edge: number } {
  let best = { p: r[0]!, d: Infinity, dir: 0, edge: 0 };
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!;
    const b = r[(i + 1) % r.length]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / l2));
    const p: [number, number] = [a[0] + dx * t, a[1] + dz * t];
    const d = Math.hypot(p[0] - x, p[1] - z);
    if (d < best.d) best = { p, d, dir: Math.atan2(dz, dx), edge: i };
  }
  return best;
}

/** Rings of all parts, oriented (outer +, holes -), as returned by the data build. */
export const ringsOf = (ctx: HeroContext) => ctx.parts.flatMap((p) => p.rings as Ring[]);
