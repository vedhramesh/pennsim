// Hand-tuned landmark buildings. Each builder gets the real city footprint and dresses it up:
// shader-windowed walls, pitched roof bands, towers, gates. Collision follows the footprint
// except where a gate deliberately opens a passage.
import * as THREE from 'three';
import { KIND } from '../world/GeoBuilder';
import { heroHints, registerHero } from './index';
import { facadeMeshes } from './facades';
import { memorialTower } from './photoLandmarks';
import {
  COL,
  capRings,
  centroid,
  closestOnRing,
  heroWalls,
  insetRing,
  pointInRing,
  ringsOf,
  roofBand,
  simplifyRing,
  stringCourse,
  style,
  tower,
  type Gate,
  type Ring,
} from './kit';
import type { HeroContext } from './types';

function bbox(r: Ring) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of r) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}

/** Point `d` meters inside the building from the closest outer-wall point to (x, z). */
function anchorInside(outer: Ring, x: number, z: number, d: number): [number, number] {
  const c = closestOnRing(outer, x, z);
  const nx = -Math.sin(c.dir); // inward normal of a positive ring edge is (-dz, dx)
  const nz = Math.cos(c.dir);
  return [c.p[0] + nx * d, c.p[1] + nz * d];
}

function chimneys(ctx: HeroContext, ring: Ring, y: number, n: number, color = COL.brickDark, eave = y - 8): void {
  const inner = insetRing(simplifyRing(ring, 3, 0.12), 2.5);
  for (let k = 0; k < n; k++) {
    const p = inner[Math.floor(((k + 0.5) / n) * inner.length)]!;
    if (!pointInRing(p, ring)) continue;
    ctx.lit.box(p[0] - 0.6, eave, p[1] - 0.6, p[0] + 0.6, y + 2.6, p[1] + 0.6, color);
    ctx.lit.box(p[0] - 0.75, y + 2.6, p[1] - 0.75, p[0] + 0.75, y + 2.9, p[1] + 0.75, COL.stoneDark);
  }
}

// ------------------------------------------------------------------ Van Pelt Library
registerHero('van-pelt', (ctx) => {
  const rings = ringsOf(ctx);
  const part = ctx.parts[0]!;
  const h = Math.min(part.height, 30);
  const s = style(ctx, part, 'collegiate', 5.2, h - 1.6);
  heroWalls(ctx, rings, s, 0, h);
  stringCourse(ctx, rings, 4.8, 0.7, 0.4, COL.concrete);
  stringCourse(ctx, rings, h - 1.6, 1.6, 0.6, COL.concrete);
  ctx.geo.cap(rings, h, s, true, KIND.roof);
  ctx.col.cap(rings, h);
  const [cx, cz] = centroid(rings[0]!);
  ctx.lit.box(cx - 9, h, cz - 6, cx + 9, h + 4.5, cz + 6, COL.concrete);
  ctx.extras.push(...facadeMeshes(rings, ctx.facades, h));
});

// ------------------------------------------------------------------ High Rises (Harnwell, Harrison, Rodin)
for (const slug of ['harnwell', 'harrison', 'rodin']) {
  registerHero(slug, (ctx) => {
    const rings = ringsOf(ctx);
    const part = ctx.parts[0]!;
    const h = part.height;
    const s = style(ctx, part, 'concrete', h / 24, h - 0.3);
    heroWalls(ctx, rings, s, 0, h + 1);
    stringCourse(ctx, rings, 0, 3.4, 0.5, COL.concrete);
    stringCourse(ctx, rings, h - 0.4, 1.4, 0.35, COL.concrete);
    ctx.geo.cap(rings, h + 1, s, true, KIND.roof);
    ctx.col.cap(rings, h + 1);
    const [cx, cz] = centroid(rings[0]!);
    ctx.lit.box(cx - 7, h + 1, cz - 5, cx + 7, h + 6, cz + 5, COL.concrete);
    ctx.lit.box(cx - 2, h + 6, cz - 2, cx + 2, h + 9, cz + 2, [0.6, 0.58, 0.54]);
    ctx.extras.push(...facadeMeshes(rings, ctx.facades, h));
  });
}

// ------------------------------------------------------------------ The Quadrangle, without data (with walk-in gates)
/** The old Quad (heuristic gates, one roof all round): only when the build had no OSM for it (see quad.ts). */
export function quadLegacy(ctx: HeroContext): void {
  const rings = ringsOf(ctx);
  const part = ctx.parts[0]!;
  const eave = 13.5;
  const s = style(ctx, part, 'collegiate', 3.5, eave);
  const outer = rings[0]!;
  const holes = rings.slice(1);
  const gates: Gate[] = [];
  const passages: { a: [number, number]; b: [number, number] }[] = [];
  const GH = 4.6;
  const GW = 2.3;

  const addPassage = (a: [number, number], b: [number, number]) => {
    gates.push({ x: a[0], z: a[1], halfWidth: GW, height: GH }, { x: b[0], z: b[1], halfWidth: GW, height: GH });
    passages.push({ a, b });
  };
  // Memorial Tower gate: on the north side, nearest 37th Street (~x -300), into the closest courtyard
  const b = bbox(outer);
  const mt = closestOnRing(outer, -300, b.minZ - 30);
  let mtInner: { p: [number, number]; d: number } | null = null;
  for (const h of holes) {
    const c = closestOnRing(h, mt.p[0], mt.p[1]);
    if (!mtInner || c.d < mtInner.d) mtInner = c;
  }
  if (mtInner) addPassage(mt.p, mtInner.p);
  // one more gate into every other courtyard, through its thinnest wall to the outside
  for (const h of holes) {
    if (mtInner && h.some((p) => Math.hypot(p[0] - mtInner!.p[0], p[1] - mtInner!.p[1]) < 0.01)) continue;
    let best: { a: [number, number]; b: [number, number]; d: number } | null = null;
    for (let i = 0; i < h.length; i += Math.max(1, Math.floor(h.length / 40))) {
      const p = h[i]!;
      const c = closestOnRing(outer, p[0], p[1]);
      if (!best || c.d < best.d) best = { a: c.p, b: p, d: c.d };
    }
    if (best && best.d < 25) addPassage(best.a, best.b);
  }

  heroWalls(ctx, rings, s, 0, eave, gates);
  stringCourse(ctx, rings, eave - 0.5, 0.5, 0.25, COL.stone);
  roofBand(ctx, rings, eave, 19.5, 4.6, COL.slate, COL.slateDark);
  ctx.col.cap(rings, eave);

  // passage tunnels: side walls + ceiling, stone-lined
  for (const { a, b: q } of passages) {
    const dx = q[0] - a[0];
    const dz = q[1] - a[1];
    const l = Math.hypot(dx, dz) || 1;
    const px = (-dz / l) * GW;
    const pz = (dx / l) * GW;
    const ext = 0.6; // reach a bit past each wall face
    const a0: [number, number] = [a[0] - (dx / l) * ext, a[1] - (dz / l) * ext];
    const b0: [number, number] = [q[0] + (dx / l) * ext, q[1] + (dz / l) * ext];
    for (const side of [1, -1]) {
      const sa: [number, number] = [a0[0] + px * side, a0[1] + pz * side];
      const sb: [number, number] = [b0[0] + px * side, b0[1] + pz * side];
      const v = (p: [number, number], y: number) => new THREE.Vector3(p[0], y, p[1]);
      // face toward the passage center
      if (side > 0) ctx.lit.quad(v(sb, 0), v(sa, 0), v(sa, GH), v(sb, GH), COL.stoneDark);
      else ctx.lit.quad(v(sa, 0), v(sb, 0), v(sb, GH), v(sa, GH), COL.stoneDark);
      ctx.col.quad(sa[0], sa[1], sb[0], sb[1], 0, GH);
    }
    const c1 = new THREE.Vector3(a0[0] + px, GH, a0[1] + pz);
    const c2 = new THREE.Vector3(b0[0] + px, GH, b0[1] + pz);
    const c3 = new THREE.Vector3(b0[0] - px, GH, b0[1] - pz);
    const c4 = new THREE.Vector3(a0[0] - px, GH, a0[1] - pz);
    const n = new THREE.Vector3().subVectors(c2, c1).cross(new THREE.Vector3().subVectors(c3, c1));
    if (n.y < 0) ctx.lit.quad(c1, c2, c3, c4, COL.stoneDark);
    else ctx.lit.quad(c1, c4, c3, c2, COL.stoneDark);
    // stone surround on both faces
    for (const e of [a0, b0]) {
      for (const side of [1, -1]) {
        const cx = e[0] + px * side * 1.15;
        const cz = e[1] + pz * side * 1.15;
        ctx.lit.box(cx - 0.45, 0, cz - 0.45, cx + 0.45, GH + 0.6, cz + 0.45, COL.stone);
      }
    }
  }
  // War Memorial Tower over the first passage (modelled from photos: photoLandmarks.ts)
  if (passages[0]) memorialTower(ctx, outer, passages[0].a, s);
  chimneys(ctx, outer, 18.5, 10, COL.brickDark);
  ctx.extras.push(...facadeMeshes(rings, ctx.facades, eave));
}

// ------------------------------------------------------------------ Franklin Field (stands around the turf)
registerHero('franklin-field', (ctx) => {
  const part = ctx.parts[0]!;
  const raw = ringsOf(ctx);
  const outer = simplifyRing(raw[0]!, 2.5, 0.06);
  const H = 22;
  const LOW = 2.6;
  const s = style(ctx, part, 'collegiate', 5.5, H);
  const fc = heroHints.fieldCenter ?? centroid(outer);
  const n = outer.length;
  // an edge faces the field if its outward normal points at the field center
  const facesField = outer.map((a, i) => {
    const b = outer[(i + 1) % n]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l = Math.hypot(dx, dz) || 1;
    const mx = (a[0] + b[0]) / 2;
    const mz = (a[1] + b[1]) / 2;
    const tx = fc[0] - mx;
    const tz = fc[1] - mz;
    const tl = Math.hypot(tx, tz) || 1;
    return (dz / l) * (tx / tl) + (-dx / l) * (tz / tl) > 0.35;
  });
  const vInner = outer.map((_, i) => facesField[i]! && facesField[(i - 1 + n) % n]!);
  const vh = vInner.map((inner) => (inner ? LOW : H));
  // walls (brick arcade outside, low field wall inside)
  for (let i = 0; i < n; i++) {
    const a = outer[i]!;
    const b = outer[(i + 1) % n]!;
    const top = Math.min(vh[i]!, vh[(i + 1) % n]!);
    ctx.geo.wall(a[0], a[1], b[0], b[1], 0, top, { ...s, top: facesField[i] ? 0 : H }, KIND.wall);
    ctx.col.quad(a[0], a[1], b[0], b[1], 0, top);
  }
  // seating bowl: band from the eave line up to an inset ring at full height, striped like bleachers
  const inner = insetRing(outer, 16);
  const rows = 9;
  for (let i = 0; i < n; i++) {
    const a = outer[i]!;
    const b = outer[(i + 1) % n]!;
    const a2 = inner[i]!;
    const b2 = inner[(i + 1) % n]!;
    const ha = vh[i]!;
    const hb = vh[(i + 1) % n]!;
    for (let r = 0; r < rows; r++) {
      const t0 = r / rows;
      const t1 = (r + 1) / rows;
      const L = (p: [number, number], q: [number, number], t: number, y0: number) =>
        new THREE.Vector3(p[0] + (q[0] - p[0]) * t, y0 + (H - y0) * t, p[1] + (q[1] - p[1]) * t);
      const A0 = L(a, a2, t0, ha);
      const B0 = L(b, b2, t0, hb);
      const B1 = L(b, b2, t1, hb);
      const A1 = L(a, a2, t1, ha);
      const col = r % 2 ? [0.5, 0.5, 0.53] : [0.62, 0.61, 0.6];
      const nrm = new THREE.Vector3().subVectors(B0, A0).cross(new THREE.Vector3().subVectors(B1, A0));
      if (nrm.y >= 0) ctx.lit.quad(A0, B0, B1, A1, col);
      else ctx.lit.quad(B0, A0, A1, B1, col);
      // collision for the bowl so you can climb the bleachers
      const ci = ctx.col.pos.length / 3;
      ctx.col.pos.push(A0.x, A0.y, A0.z, B0.x, B0.y, B0.z, B1.x, B1.y, B1.z, A1.x, A1.y, A1.z);
      ctx.col.idx.push(ci, ci + 1, ci + 2, ci, ci + 2, ci + 3);
    }
    // filler triangles where a wall steps between low and high
    if (ha !== hb) {
      const lowP = ha < hb ? a : b;
      const highP = ha < hb ? b : a;
      const lo = Math.min(ha, hb);
      ctx.lit.tri(new THREE.Vector3(lowP[0], lo, lowP[1]), new THREE.Vector3(highP[0], lo, highP[1]), new THREE.Vector3(highP[0], H, highP[1]), COL.brick);
      ctx.lit.tri(new THREE.Vector3(highP[0], lo, highP[1]), new THREE.Vector3(lowP[0], lo, lowP[1]), new THREE.Vector3(highP[0], H, highP[1]), COL.brick);
    }
  }
  capRings(ctx, [inner], H, COL.concrete);
  // press box + light towers on the high side
  const far = inner.reduce((p, q) => (Math.hypot(q[0] - fc[0], q[1] - fc[1]) > Math.hypot(p[0] - fc[0], p[1] - fc[1]) ? q : p));
  ctx.lit.box(far[0] - 6, H, far[1] - 3, far[0] + 6, H + 4, far[1] + 3, COL.concrete);
  for (let k = 0; k < 4; k++) {
    const p = inner[Math.floor(((k + 0.5) / 4) * n)]!;
    ctx.lit.cylinder(p[0], p[1], 0.35, 0.3, H, H + 14, 6, COL.iron);
    ctx.lit.box(p[0] - 1.6, H + 14, p[1] - 0.4, p[0] + 1.6, H + 16, p[1] + 0.4, [1, 0.95, 0.8], 1);
  }
  ctx.col.cap([inner], H);
  ctx.extras.push(...facadeMeshes([outer], ctx.facades, H));
});
