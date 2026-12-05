// Ground height (m) anywhere in the world, from public/data/terrain.bin (LiDAR, smoothed).
// Flat zero until loaded or when the build had no LiDAR. Bridge decks register themselves so
// props and the player can stand on them.
import type { Manifest } from '../../shared/format';
import { fetchBundle } from './loader';

interface Grid {
  x0: number;
  z0: number;
  cell: number;
  w: number;
  h: number;
  d: Float32Array;
}
let grid: Grid | null = null;
let minY = 0;
const decks: ((x: number, z: number) => number | null)[] = [];
const masks = new Map<string, { size: number; m: Uint8Array; fine?: FineMask }>();
/** walkable-surface offset per ground type (255 = none): asphalt sits a curb down, Locust a couple of inches */
const OFFSET = new Float32Array(256);

export function setSurfaceOffsets(table: Record<number, number>): void {
  for (const [k, v] of Object.entries(table)) OFFSET[+k] = v;
}
/** the triangles touching the cells where the ground steps, for an exact lookup there */
export interface FineMask {
  cells: Map<number, number[]>;
  xz: Float32Array;
  idx: Uint32Array;
  type: Uint8Array;
}
export function registerGroundMask(i: number, j: number, size: number, m: Uint8Array, fine?: FineMask): void {
  masks.set(`${i}_${j}`, { size, m, fine });
}
/** The raster's type at a cell, or where the ground steps, the type of the triangle under (x, z). */
function cellType(e: { size: number; m: Uint8Array; fine?: FineMask }, li: number, lj: number, x: number, z: number): number {
  const c = lj * e.size + li;
  const tris = e.fine?.cells.get(c);
  if (tris) {
    const { xz, idx, type } = e.fine!;
    for (const k of tris) {
      const a = idx[k]!;
      const b = idx[k + 1]!;
      const d = idx[k + 2]!;
      const ax = xz[a * 2]!;
      const az = xz[a * 2 + 1]!;
      const bx = xz[b * 2]!;
      const bz = xz[b * 2 + 1]!;
      const dx = xz[d * 2]!;
      const dz = xz[d * 2 + 1]!;
      const s1 = (bx - ax) * (z - az) - (bz - az) * (x - ax);
      const s2 = (dx - bx) * (z - bz) - (dz - bz) * (x - bx);
      const s3 = (ax - dx) * (z - dz) - (az - dz) * (x - dx);
      if ((s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)) return type[a]!;
    }
  }
  return e.m[c]!;
}
export function dropGroundMask(i: number, j: number): void {
  masks.delete(`${i}_${j}`);
}
let maskSize = 200;
export function setMaskSize(n: number): void {
  maskSize = n;
}
/** Ground type id under (x, z) from the loaded chunks' 1 m rasters (255 = unknown / none). */
export function groundTypeAt(x: number, z: number): number {
  const i = Math.floor(x / maskSize);
  const j = Math.floor(z / maskSize);
  const e = masks.get(`${i}_${j}`);
  if (!e) return 255;
  const li = Math.min(e.size - 1, Math.floor(x - i * e.size));
  const lj = Math.min(e.size - 1, Math.floor(z - j * e.size));
  return cellType(e, li, lj, x, z);
}
// ---------------- lawn unevenness: gentle lumps (about ±4 cm) that fade out 1-2 m from any paving
const GRASS = 1;
function h2(ix: number, iz: number): number {
  const v = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453;
  return v - Math.floor(v);
}
function vnoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  let fx = x - ix;
  let fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fz = fz * fz * (3 - 2 * fz);
  const a = h2(ix, iz);
  const b = h2(ix + 1, iz);
  const c = h2(ix, iz + 1);
  const d = h2(ix + 1, iz + 1);
  return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
}
const RING = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [Math.cos((k / 8) * Math.PI * 2), Math.sin((k / 8) * Math.PI * 2)] as const);
/** Lump height on lawns. Only looks at the point's own chunk, so neighbouring chunks always agree. */
export function grassBumpAt(x: number, z: number): number {
  const i = Math.floor(x / maskSize);
  const j = Math.floor(z / maskSize);
  const e = masks.get(`${i}_${j}`);
  if (!e) return 0;
  const typeIn = (px: number, pz: number) => {
    const li = Math.floor(px - i * e.size);
    const lj = Math.floor(pz - j * e.size);
    if (li < 0 || lj < 0 || li >= e.size || lj >= e.size) return 255;
    return e.m[lj * e.size + li]!;
  };
  if (typeIn(x, z) !== GRASS) return 0;
  let fade = 1;
  for (const [r, f] of [
    [0.9, 0],
    [1.9, 0.5],
  ] as const) {
    if (RING.some(([cx, cz]) => typeIn(x + cx * r, z + cz * r) !== GRASS)) {
      fade = f;
      break;
    }
  }
  if (!fade) return 0;
  // about ±4 cm in all
  const raw = (vnoise(x / 7.5, z / 7.5) - 0.5) * 0.055 + (vnoise(x / 2.7 + 13.1, z / 2.7 + 7.7) - 0.5) * 0.02 + (vnoise(x / 0.9 + 3.3, z / 0.9 + 5.1) - 0.5) * 0.006;
  return raw * fade;
}

function surfaceOffset(x: number, z: number): number {
  const i = Math.floor(x / maskSize);
  const j = Math.floor(z / maskSize);
  const e = masks.get(`${i}_${j}`);
  if (!e) return 0;
  const li = Math.min(e.size - 1, Math.floor(x - i * e.size));
  const lj = Math.min(e.size - 1, Math.floor(z - j * e.size));
  const t = cellType(e, li, lj, x, z);
  return t === GRASS ? OFFSET[t]! + grassBumpAt(x, z) : OFFSET[t]!;
}

export async function loadTerrain(m: Manifest): Promise<void> {
  if (!m.terrain) return;
  try {
    const b = await fetchBundle<{ x0: number; z0: number; cell: number; w: number; h: number; scale: number }>(m.terrain.url);
    const t = b.arrays.t as Int16Array;
    const d = new Float32Array(t.length);
    minY = Infinity;
    for (let i = 0; i < t.length; i++) {
      d[i] = t[i]! * b.meta.scale;
      minY = Math.min(minY, d[i]!);
    }
    grid = { ...b.meta, d };
  } catch (e) {
    console.warn('terrain failed to load; staying flat', e);
  }
  if (m.dip)
    try {
      const b = await fetchBundle<{ x0: number; z0: number; cell: number; w: number; h: number; scale: number }>(m.dip.url);
      const g = { ...b.meta, d: b.arrays.d as Int16Array };
      const bw = Math.ceil(g.w / DIP_BLOCK);
      const bh = Math.ceil(g.h / DIP_BLOCK);
      const on = new Uint8Array(bw * bh);
      for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) if (g.d[j * g.w + i]) on[Math.floor(j / DIP_BLOCK) * bw + Math.floor(i / DIP_BLOCK)] = 1;
      dip = g;
      dipBlocks = { bw, bh, on };
    } catch (e) {
      console.warn('no Locust dip', e);
    }
}

export const terrainIsFlat = () => !grid || grid.w <= 2;
export const terrainMin = () => (grid ? minY : 0);

/** Ground height everywhere, including Locust Walk's dip (the walk and its sloping beds). */
export function heightAt(x: number, z: number): number {
  return rawHeightAt(x, z) + dipAt(x, z);
}

// ---------------- Locust's dip: the walk sits ~30 cm below the doors and lawns along it, the beds
// slope down to its curbs (public/data/dip.bin, cm on a 0.5 m raster). Buildings ignore it.
let dip: { x0: number; z0: number; cell: number; w: number; h: number; d: Int16Array; scale: number } | null = null;
/** 4 m blocks of the dip raster that have any drop in them */
let dipBlocks: { bw: number; bh: number; on: Uint8Array } | null = null;
const DIP_BLOCK = 8;
export function dipAt(x: number, z: number): number {
  const g = dip;
  if (!g) return 0;
  const fx = (x - g.x0) / g.cell - 0.5;
  const fz = (z - g.z0) / g.cell - 0.5;
  if (fx < 0 || fz < 0 || fx >= g.w - 1 || fz >= g.h - 1) return 0;
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const tx = fx - i;
  const tz = fz - j;
  const r0 = j * g.w + i;
  const r1 = r0 + g.w;
  const d = g.d;
  if (!(d[r0] || d[r0 + 1] || d[r1] || d[r1 + 1])) return 0;
  return ((d[r0]! * (1 - tx) + d[r0 + 1]! * tx) * (1 - tz) + (d[r1]! * (1 - tx) + d[r1 + 1]! * tx) * tz) * g.scale;
}
/** True if (x, z) is anywhere near the dip (ground there needs finer triangles). */
export function nearDip(x0: number, z0: number, x1: number, z1: number): boolean {
  const g = dip;
  const b = dipBlocks;
  if (!g || !b) return false;
  const s = g.cell * DIP_BLOCK;
  const i0 = Math.max(0, Math.floor((x0 - g.x0) / s) - 1);
  const i1 = Math.min(b.bw - 1, Math.floor((x1 - g.x0) / s) + 1);
  const j0 = Math.max(0, Math.floor((z0 - g.z0) / s) - 1);
  const j1 = Math.min(b.bh - 1, Math.floor((z1 - g.z0) / s) + 1);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (b.on[j * b.bw + i]) return true;
  return false;
}

/** Terrain height without Locust's dip: what buildings stand on. */
export function rawHeightAt(x: number, z: number): number {
  const g = grid;
  if (!g || g.w <= 2) return 0;
  const fx = Math.min(g.w - 1.001, Math.max(0, (x - g.x0) / g.cell - 0.5));
  const fz = Math.min(g.h - 1.001, Math.max(0, (z - g.z0) / g.cell - 0.5));
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const tx = fx - i;
  const tz = fz - j;
  const d = g.d;
  const r0 = j * g.w + i;
  const r1 = r0 + g.w;
  return (d[r0]! * (1 - tx) + d[r0 + 1]! * tx) * (1 - tz) + (d[r1]! * (1 - tx) + d[r1 + 1]! * tx) * tz;
}

/** Lowest ground under a footprint ring (sampled along edges + centre), ignoring Locust's dip. */
export function baseUnder(ring: ArrayLike<readonly [number, number]> | [number, number][]): number {
  let lo = Infinity;
  const n = ring.length;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    cx += a[0];
    cz += a[1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const k = Math.max(1, Math.ceil(len / 4));
    for (let s = 0; s < k; s++) lo = Math.min(lo, rawHeightAt(a[0] + ((b[0] - a[0]) * s) / k, a[1] + ((b[1] - a[1]) * s) / k));
  }
  if (n) lo = Math.min(lo, rawHeightAt(cx / n, cz / n));
  return Number.isFinite(lo) ? lo : 0;
}

export function registerDeck(fn: (x: number, z: number) => number | null): void {
  decks.push(fn);
}

/** True where a registered deck (the Locust Walk bridge) covers this point. */
export function onDeck(x: number, z: number): boolean {
  for (const f of decks) if (f(x, z) !== null) return true;
  return false;
}

/** Ground surface, ignoring bridge decks: terrain plus the paving's offset. What cars drive on. */
export function groundAt(x: number, z: number): number {
  return heightAt(x, z) + surfaceOffset(x, z);
}

/** How far up onto a deck you can step from below it (the ramps meet the ground, so walking on is smooth). */
const DECK_STEP = 0.6;

/**
 * Walkable surface: terrain (+ the paving's offset: asphalt 15 cm down, Locust ~4 cm), or a bridge deck.
 * Pass `from` (the height you're at now) to pick the right level where a deck crosses over something:
 * you're on the deck only if you're already near or above it, otherwise you're underneath on the ground.
 * Without `from` the highest surface wins (spawns, teleports).
 */
export function surfaceAt(x: number, z: number, from?: number): number {
  let y = groundAt(x, z);
  for (const f of decks) {
    const d = f(x, z);
    if (d !== null && d > y && (from === undefined || from >= d - DECK_STEP)) y = d;
  }
  return y;
}

/** Add dy to every y in a flat xyz array from index `start` (in floats). */
export function liftRange(pos: number[], start: number, dy: number): void {
  if (!dy) return;
  for (let i = start + 1; i < pos.length; i += 3) pos[i] = pos[i]! + dy;
}
