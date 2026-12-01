// Real geometry on the generic buildings, close to the player: the stone sills and lintels the wall
// shader paints under / over each window become actual ledges that catch light and throw shadows,
// the painted trim band at the top becomes a projecting cornice, parapets get coping, pitched roofs
// get an eave that overhangs the wall, and curtain walls get mullion caps. Every piece sits exactly
// on something the shader already draws (same window grid, same seeds), so nothing new is invented
// per building; it just stops being flat.
import * as THREE from 'three';
import { BFLAG } from '../../shared/format';
import { PRESET_COLORS, WIN_SHAPE } from '../render/materials';
import { seedOf } from './buildingMesher';
import type { BuildingPart, ChunkData } from './chunkData';
import { wallHash } from './GeoBuilder';
import type { LitBuilder } from './LitBuilder';
import { baseUnder, rawHeightAt } from './terrain';

type Ring = [number, number][];

const PARAPET = 0.9; // same as buildingMesher
const fract = (x: number) => x - Math.floor(x);
const f32 = Math.fround;

const va = new THREE.Vector3();
const vb = new THREE.Vector3();
const vn = new THREE.Vector3();

/** Quad facing `n` whatever order the corners come in. */
export function face(lit: LitBuilder, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, n: THREE.Vector3, color: number[]): void {
  vn.subVectors(b, a).cross(vb.subVectors(c, a));
  if (vn.dot(n) >= 0) lit.quad(a, b, c, d, color);
  else lit.quad(a, d, c, b, color);
}

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);

/** Outward unit normal of each edge (positive rings: (dz, -dx); holes come the other way round). */
export function edgeNormals(r: Ring): [number, number][] {
  return r.map((a, i) => {
    const b = r[(i + 1) % r.length]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
  });
}

/** Ring pushed out by d with mitred corners (sharp corners clamped so they don't spike). */
export function offsetRing(r: Ring, d: number, nrm: [number, number][]): Ring {
  const n = r.length;
  return r.map((p, i) => {
    const n0 = nrm[(i - 1 + n) % n]!;
    const n1 = nrm[i]!;
    let mx = n0[0] + n1[0];
    let mz = n0[1] + n1[1];
    const ml = Math.hypot(mx, mz);
    if (ml < 1e-6) return [p[0] + n1[0] * d, p[1] + n1[1] * d];
    mx /= ml;
    mz /= ml;
    const k = Math.max(0.35, mx * n1[0] + mz * n1[1]);
    return [p[0] + (mx * d) / k, p[1] + (mz * d) / k];
  });
}

/** Drop repeated points (zero-length edges break the normals). */
export function clean(r: Ring): Ring {
  const out: Ring = [];
  for (const p of r) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.02) out.push([p[0], p[1]]);
  }
  while (out.length > 2 && Math.hypot(out[0]![0] - out[out.length - 1]![0], out[0]![1] - out[out.length - 1]![1]) < 0.02) out.pop();
  return out;
}

/**
 * A band running round the ring between offsets o0 and o1 (m out from the wall face), y0..y1:
 * its outer face, top and underside (and inner face when it straddles the wall, like coping).
 */
export function band(lit: LitBuilder, r: Ring, nrm: [number, number][], o0: number, o1: number, y0: number, y1: number, color: number[], top = color, under = color): void {
  const A = offsetRing(r, o0, nrm);
  const B = offsetRing(r, o1, nrm);
  const n = r.length;
  const V = (p: [number, number], y: number) => new THREE.Vector3(p[0], y, p[1]);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const out = new THREE.Vector3(nrm[i]![0], 0, nrm[i]![1]);
    face(lit, V(B[i]!, y0), V(B[j]!, y0), V(B[j]!, y1), V(B[i]!, y1), out, color);
    face(lit, V(A[i]!, y1), V(A[j]!, y1), V(B[j]!, y1), V(B[i]!, y1), UP, top);
    face(lit, V(A[i]!, y0), V(A[j]!, y0), V(B[j]!, y0), V(B[i]!, y0), DOWN, under);
    if (o0 < -0.05) face(lit, V(A[i]!, y0), V(A[j]!, y0), V(A[j]!, y1), V(A[i]!, y1), out.clone().negate(), color);
  }
}

/** Eave of a pitched roof: the roof plane carried out past the wall, a fascia board, a soffit. */
function eave(lit: LitBuilder, r: Ring, nrm: [number, number][], y: number, over: number, slope: number, roof: number[], fascia: number[], soffit: number[]): void {
  const O = offsetRing(r, over, nrm);
  const yo = y - over * slope;
  const fh = 0.2;
  const n = r.length;
  const V = (p: [number, number], yy: number) => new THREE.Vector3(p[0], yy, p[1]);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const out = new THREE.Vector3(nrm[i]![0], 0, nrm[i]![1]);
    const roofN = new THREE.Vector3(nrm[i]![0] * slope, 1, nrm[i]![1] * slope).normalize();
    face(lit, V(r[i]!, y), V(r[j]!, y), V(O[j]!, yo), V(O[i]!, yo), roofN, roof);
    face(lit, V(O[i]!, yo - fh), V(O[j]!, yo - fh), V(O[j]!, yo), V(O[i]!, yo), out, fascia);
    face(lit, V(r[i]!, yo - fh), V(r[j]!, yo - fh), V(O[j]!, yo - fh), V(O[i]!, yo - fh), DOWN, soffit);
  }
}

/** A ledge on a wall (sill, lintel, mullion cap): u0..u1 along the wall from a, y0..y1, `depth` proud. */
export function ledge(lit: LitBuilder, ax: number, az: number, tx: number, tz: number, nx: number, nz: number, u0: number, u1: number, y0: number, y1: number, depth: number, color: number[], mask = 15): void {
  const P = (u: number, y: number, o: number) => new THREE.Vector3(ax + tx * u + nx * o, y, az + tz * u + nz * o);
  const n = new THREE.Vector3(nx, 0, nz);
  const t = new THREE.Vector3(tx, 0, tz);
  const d = depth;
  if (mask & 1) face(lit, P(u0, y0, d), P(u1, y0, d), P(u1, y1, d), P(u0, y1, d), n, color);
  if (mask & 2) face(lit, P(u0, y1, 0), P(u1, y1, 0), P(u1, y1, d), P(u0, y1, d), UP, color);
  if (mask & 4) face(lit, P(u0, y0, 0), P(u1, y0, 0), P(u1, y0, d), P(u0, y0, d), DOWN, color);
  if (mask & 8) {
    face(lit, P(u1, y0, 0), P(u1, y0, d), P(u1, y1, d), P(u1, y1, 0), t, color);
    face(lit, P(u0, y0, 0), P(u0, y0, d), P(u0, y1, d), P(u0, y1, 0), t.clone().negate(), color);
  }
}

/** Faces of a ledge: front, top, underside, ends. */
export const LEDGE = { front: 1, top: 2, under: 4, ends: 8 } as const;

const TRADITIONAL = new Set([0, 1, 4, 6]); // collegiate, furness, rowhouse, stone: the shader paints sills + trim
const MODERN_FRAME = [0.16, 0.17, 0.18];
const mul = (c: number[], k: number) => [c[0]! * k, c[1]! * k, c[2]! * k];

export interface DetailStats {
  windows: number;
}

/**
 * Detail geometry for one chunk's generic buildings into `lit`, in world coordinates (lifted onto
 * the terrain like the walls). Skips hero buildings (they have their own builders), photo-facade
 * buildings (their ledges come from the facade spec), skywalks and the low-detail buffer ring.
 */
export function buildBuildingDetail(chunk: ChunkData, lit: LitBuilder, heroMode: (slug: string) => 'builder' | 'glb' | 'none'): DetailStats {
  const stats: DetailStats = { windows: 0 };
  const doors = chunk.doors;
  for (const part of chunk.parts) {
    const b = chunk.meta.buildings[part.building]!;
    if (b.hero && heroMode(b.hero) !== 'none') continue;
    if (part.fac >= 0) continue;
    if (part.flags & (BFLAG.buffer | BFLAG.skywalk | BFLAG.hero)) continue;
    const l0 = lit.pos.length;
    partDetail(part, seedOf(b.id), doors, lit, stats);
    const base = baseUnder(part.rings[0]!);
    for (let k = l0 + 1; k < lit.pos.length; k += 3) lit.pos[k]! += base;
  }
  return stats;
}

function partDetail(part: BuildingPart, seed: number, doors: Float32Array | null, lit: LitBuilder, stats: DetailStats): void {
  const pitched = part.roof === 1 && part.roofH > 0.5 && part.height - part.roofH > 2.5;
  const top = pitched ? part.height - part.roofH : part.height;
  const parapet = !pitched && part.height > 4.5 ? PARAPET : 0;
  const pi = part.preset;
  const base = baseUnder(part.rings[0]!);
  const sd = f32(seed);
  const mix = part.mix;
  const sec = mix ? mix[0]! : 255;
  const share = mix ? f32(mix[1]! / 255) : 0;
  const shop = mix ? mix[2]! > 0.5 : false;
  const floorH = part.floorH;
  const noWin = (part.flags & BFLAG.noWindows) !== 0;

  // ---- per wall: the shader's window grid, with real sills / lintels / mullions on it
  for (const ring0 of part.rings) {
    const ring = ring0 as Ring;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const c = ring[(i + 1) % ring.length]!;
      const dx = c[0] - a[0];
      const dz = c[1] - a[1];
      const segLen = Math.hypot(dx, dz);
      if (segLen < 1e-4 || noWin) continue;
      const tx = dx / segLen;
      const tz = dz / segLen;
      const nx = tz;
      const nz = -tx;
      const pp = sec < 7 && f32(wallHash(a[0], a[1], c[0])) < share ? sec : pi;
      const ws = WIN_SHAPE[pp]!;
      const colW = ws[0]! * (0.86 + 0.28 * fract(sd * 7.1));
      const wy = Math.min(0.92, ws[1]! * (0.85 + 0.3 * fract(sd * 3.7)));
      const wz = Math.min(0.9, ws[2]! * (0.9 + 0.2 * fract(sd * 5.3)));
      const n = Math.floor(segLen / colW);
      if (n < 1) continue;
      const off = (segLen - n * colW) * 0.5;
      let gnd = Math.max(rawHeightAt(a[0], a[1]), rawHeightAt(c[0], c[1])) - base;
      if (gnd <= 0.05) gnd = 0;
      const floors = Math.floor((top - 0.45) / floorH);
      let first = Math.floor(part.minH / floorH + 0.001);
      first = Math.max(first, Math.ceil((gnd - 0.15) / floorH));
      if (shop && part.minH < 0.5) first = Math.max(first, Math.ceil((gnd + floorH - 0.15) / floorH));
      if (first >= floors) continue;
      const trim = mul(PRESET_COLORS[pp]![1]!, 0.95);

      if (pp === 3) {
        // curtain wall: aluminium mullion caps between the panes, transoms at each floor
        const y0 = (first + ws[3]!) * floorH;
        const y1 = (floors - 1 + ws[3]! + wz) * floorH;
        for (let k = 0; k <= n; k++) {
          const u = off + k * colW;
          ledge(lit, a[0], a[1], tx, tz, nx, nz, u - 0.035, u + 0.035, y0, y1, 0.07, MODERN_FRAME, 9);
        }
        for (let f = first; f < floors; f++) {
          const y = (f + ws[3]!) * floorH;
          ledge(lit, a[0], a[1], tx, tz, nx, nz, off - 0.035, off + n * colW + 0.035, y - 0.06, y, 0.05, MODERN_FRAME, 7);
        }
        stats.windows += n * (floors - first);
        continue;
      }
      if (!TRADITIONAL.has(pp)) continue;

      const half = (wy * 0.5 + 0.035) * colW;
      for (let k = 0; k < n; k++) {
        const u = off + (k + 0.5) * colW;
        const wx = a[0] + tx * u;
        const wzz = a[1] + tz * u;
        for (let f = first; f < floors; f++) {
          const yb = (f + ws[3]!) * floorH;
          const yt = (f + ws[3]! + wz) * floorH;
          // a door in front of this window (ground floor): no ledges across it
          if (doors && f === first && doorAt(doors, wx, wzz, half + 0.3, yb + base)) continue;
          ledge(lit, a[0], a[1], tx, tz, nx, nz, u - half, u + half, yb - 0.045 * floorH, yb, 0.085, trim, 7);
          if (pi !== 4) ledge(lit, a[0], a[1], tx, tz, nx, nz, u - half, u + half, yt, yt + 0.05 * floorH, 0.04, trim, 5);
          stats.windows++;
        }
      }
    }
  }

  // ---- roofline: cornice where the shader paints the top trim band, coping on parapets, eaves
  const trimP = PRESET_COLORS[pi]![1]!;
  const roofC = mul(PRESET_COLORS[pi]![3]!, 0.92 + 0.16 * seed);
  const trad = TRADITIONAL.has(pi);
  if (top < 3) return;
  for (const ring0 of part.rings) {
    const r = clean(ring0 as Ring);
    if (r.length < 3) continue;
    const nrm = edgeNormals(r);
    if (trad && !pitched) {
      const t = mul(trimP, 0.95);
      band(lit, r, nrm, -0.01, 0.05, top - 0.55, top - 0.22, t, t, mul(t, 0.8));
      band(lit, r, nrm, -0.01, 0.24, top - 0.22, top, t, t, mul(t, 0.7));
    }
    if (parapet) {
      const cc = trad ? mul(trimP, 0.9) : pi === 3 ? [0.3, 0.32, 0.34] : mul(PRESET_COLORS[pi]![1]!, 0.85);
      band(lit, r, nrm, -0.1, 0.07, top + parapet, top + parapet + 0.09, cc, mul(cc, 1.05), mul(cc, 0.75));
    }
    if (pitched) {
      const md = minDim(r);
      const rise = part.height - top;
      const inset = Math.max(0.8, Math.min(md * 0.46, rise * 1.6));
      const slope = Math.min(1.2, rise / inset);
      eave(lit, r, nrm, top, 0.35, slope, roofC, mul(trimP, 0.9), mul(trimP, 0.6));
    }
  }
}

function minDim(r: Ring): number {
  let per = 0;
  let area = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    per += Math.hypot(r[i]![0] - r[j]![0], r[i]![1] - r[j]![1]);
    area += r[j]![0] * r[i]![1] - r[i]![0] * r[j]![1];
  }
  return (2 * Math.abs(area)) / (per || 1);
}

/** True if a door (x, z, angle, width, sill y, ...) sits within `reach` of (x, z) and below y. */
function doorAt(d: Float32Array, x: number, z: number, reach: number, y: number): boolean {
  for (let k = 0; k + 6 < d.length; k += 7) {
    const h = Math.hypot(d[k]! - x, d[k + 1]! - z);
    if (h < reach + d[k + 3]! * 0.5 && y < d[k + 4]! + 3.4) return true;
  }
  return false;
}
