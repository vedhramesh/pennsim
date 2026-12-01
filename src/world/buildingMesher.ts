import { baseUnder, liftRange, rawHeightAt } from './terrain';
// Procedural buildings: footprint extrusion + parapet + flat roof, or walls + hipped roof when the
// data says the roof is pitched. Merged per chunk into one mesh.
import * as THREE from 'three';
import { BFLAG } from '../../shared/format';
import { insetRing, pointInRing, simplifyRing, type Ring } from '../hero/kit';
import type { BuildingPart, ChunkData } from './chunkData';
import { ColBuilder, GeoBuilder, KIND, type WallStyle } from './GeoBuilder';
import { meshPorchEdge, parsePorches, porchesOnEdge } from './porches';
import { meshRoofs } from './roofs';

export function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10007) / 10007;
}

const PARAPET = 0.9;

function minDim(r: Ring): number {
  let per = 0;
  let area = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    per += Math.hypot(r[i]![0] - r[j]![0], r[i]![1] - r[j]![1]);
    area += r[j]![0] * r[i]![1] - r[i]![0] * r[j]![1];
  }
  return (2 * Math.abs(area)) / (per || 1);
}

/** Hipped roof: slopes from the eave ring up to an inset ring at the ridge height, flat between. */
function hipRoof(geo: GeoBuilder, part: BuildingPart, style: WallStyle, eave: number, ridge: number): void {
  const rings = part.rings.map((r) => simplifyRing(r as Ring, 1.2, 0.05));
  const md = minDim(rings[0]!);
  const inset = Math.max(0.8, Math.min(md * 0.46, (ridge - eave) * 1.6));
  const inner = rings.map((r) => insetRing(r, inset));
  const inside = (p: [number, number]) => pointInRing(p, rings[0]!) && !rings.slice(1).some((h) => pointInRing(p, h));
  inner.forEach((ir, ri) =>
    ir.forEach((p, i) => {
      if (inside(p)) return;
      const o = rings[ri]![i]!;
      for (const f of [0.6, 0.35, 0.15]) {
        const q: [number, number] = [o[0] + (p[0] - o[0]) * f, o[1] + (p[1] - o[1]) * f];
        if (inside(q)) {
          ir[i] = q;
          return;
        }
      }
      ir[i] = [o[0], o[1]];
    }),
  );
  rings.forEach((r, ri) => {
    const ir = inner[ri]!;
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % r.length]!;
      const a2 = ir[i]!;
      const b2 = ir[(i + 1) % r.length]!;
      const A = new THREE.Vector3(a[0], eave, a[1]);
      const B = new THREE.Vector3(b[0], eave, b[1]);
      const A2 = new THREE.Vector3(a2[0], ridge, a2[1]);
      const B2 = new THREE.Vector3(b2[0], ridge, b2[1]);
      geo.freeTri(A, B, B2, style, KIND.roof, true);
      geo.freeTri(A, B2, A2, style, KIND.roof, true);
    }
  });
  geo.cap(inner as [number, number][][], ridge, style, true, KIND.roof);
}

export function meshBuildings(
  chunk: ChunkData,
  geo: GeoBuilder,
  col: ColBuilder,
  heroMode: (slug: string) => 'builder' | 'glb' | 'none',
): void {
  for (const part of chunk.parts) {
    const b = chunk.meta.buildings[part.building]!;
    const base = baseUnder(part.rings[0]!);
    const g0 = geo.pos.length;
    const c0 = col.pos.length;
    const w0 = geo.wallStarts.length;
    meshPart(part, b, geo, col, heroMode);
    liftRange(geo.pos, g0, base);
    liftRange(col.pos, c0, base);
    // where the ground beside a wall is higher than the base, the windows start above it
    for (let k = w0; k < geo.wallStarts.length; k++) {
      const v = geo.wallStarts[k]!;
      const lift = Math.max(rawHeightAt(geo.pos[v * 3]!, geo.pos[v * 3 + 2]!), rawHeightAt(geo.pos[(v + 1) * 3]!, geo.pos[(v + 1) * 3 + 2]!)) - base;
      if (lift > 0.05) for (let q = 0; q < 4; q++) geo.gnd[v + q] = lift;
    }
  }
}

function meshPart(part: ChunkData['parts'][number], b: ChunkData['meta']['buildings'][number], geo: GeoBuilder, col: ColBuilder, heroMode: (slug: string) => 'builder' | 'glb' | 'none'): void {
  {
    const mode = b.hero ? heroMode(b.hero) : 'none';
    const heroHandled = mode === 'builder';
    const skywalk = (part.flags & BFLAG.skywalk) !== 0;
    const buffer = (part.flags & BFLAG.buffer) !== 0;
    const pitched = part.roof === 1 && part.roofH > 0.5 && part.height - part.roofH > 2.5;
    const eave = pitched ? part.height - part.roofH : part.height;

    // porches carved out of the ground floor (data/porches.json)
    const porches = heroHandled || mode === 'glb' ? [] : parsePorches(b.porch);
    if (porches.length) {
      // the porch floor follows the ground in front of it, not the lowest corner of the building
      const base = baseUnder(part.rings[0]!);
      for (const p of porches) {
        const mx = (p.A[0] + p.B[0]) / 2;
        const mz = (p.A[1] + p.B[1]) / 2;
        const L = Math.hypot(p.B[0] - p.A[0], p.B[1] - p.A[1]) || 1;
        const nx = (p.B[1] - p.A[1]) / L;
        const nz = -(p.B[0] - p.A[0]) / L;
        p.g = Math.max(0, rawHeightAt(mx + nx * 1.0, mz + nz * 1.0) - base);
      }
    }
    const onEdge = (a: [number, number], c: [number, number]) => porchesOnEdge(porches, a, c);
    const outward = (a: [number, number], c: [number, number]): [number, number] => {
      const L = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
      return [(c[1] - a[1]) / L, -(c[0] - a[0]) / L];
    };
    // collision: the footprint prism (to the eave for pitched roofs)
    if (!heroHandled) {
      for (const ring of part.rings)
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i]!;
          const c = ring[(i + 1) % ring.length]!;
          const pe = onEdge(a, c);
          if (pe.length) meshPorchEdge(a, c, outward(a, c), pe, part.minH, eave, null as unknown as WallStyle, null, col);
          else col.quad(a[0], a[1], c[0], c[1], part.minH, eave);
        }
      col.cap(part.rings, eave);
      if (skywalk) col.cap(part.rings, part.minH);
      if (b.roofs) meshRoofs(b.roofs, null as unknown as WallStyle, null, col);
    }
    if (heroHandled || mode === 'glb') return;

    const style: WallStyle = {
      preset: part.preset,
      seed: seedOf(b.id),
      floorH: part.floorH,
      flags: part.flags,
      top: eave,
      minH: part.minH,
      tint: part.tint,
      mix: part.mix ?? undefined,
      fac: part.fac,
    };
    const customRoof = (part.flags & BFLAG.customRoof) !== 0;
    const parapet = !pitched && !skywalk && !buffer && !customRoof && part.height > 4.5 ? PARAPET : 0;
    for (const ring of part.rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!;
        const c = ring[(i + 1) % ring.length]!;
        const pe = onEdge(a, c);
        if (pe.length) meshPorchEdge(a, c, outward(a, c), pe, part.minH, eave + parapet, style, geo, null);
        else geo.wall(a[0], a[1], c[0], c[1], part.minH, eave + parapet, style, KIND.wall);
        if (parapet) geo.wall(a[0], a[1], c[0], c[1], eave, eave + parapet, style, KIND.parapet);
      }
    }
    if (pitched) {
      geo.cap(part.rings, eave, style, true, KIND.roof);
      hipRoof(geo, part, style, eave, part.height);
    } else {
      geo.cap(part.rings, part.height, style, true, KIND.roof);
    }
    if (skywalk) geo.cap(part.rings, part.minH, style, false, KIND.roof);
    // a real roof (data/roofs.json) on top of the flat one
    if (b.roofs) meshRoofs(b.roofs, style, geo, null);
  }
}
