// Planting in Locust Walk's mulch beds: clumps of small light green ferns, with the odd clump of
// flowers. Deterministic per 1 m cell (a hash), standing on the sloping bed (surfaceAt includes the
// dip). Low-poly, double-sided, built only near the player with the building detail.
import * as THREE from 'three';
import { GROUND } from '../../shared/format';
import type { LitBuilder } from './LitBuilder';
import { groundAt, groundTypeAt, surfaceAt } from './terrain';

const hash = (x: number, y: number, s: number) => {
  const h = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
  return h - Math.floor(h);
};

const FERN_A = [0.5, 0.7, 0.28];
const FERN_B = [0.62, 0.8, 0.36];
const FLOWERS = [
  [0.93, 0.92, 0.9], // white
  [0.62, 0.36, 0.72], // purple
  [0.9, 0.5, 0.62], // pink
  [0.95, 0.8, 0.3], // yellow
];

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** One arching frond from (x, y, z) toward angle a: rises, then droops, tapering. */
function frond(lit: LitBuilder, x: number, y: number, z: number, a: number, L: number, col: number[]): void {
  const dx = Math.cos(a);
  const dz = Math.sin(a);
  const px = -dz;
  const pz = dx;
  const w0 = 0.025;
  const w1 = 0.045;
  const m = [x + dx * L * 0.45, y + L * 0.62, z + dz * L * 0.45];
  const t = [x + dx * L, y + L * 0.3, z + dz * L];
  const tip = col.map((c) => Math.min(1, c * 1.12));
  lit.quad(v(x - px * w0, y, z - pz * w0), v(x + px * w0, y, z + pz * w0), v(m[0]! + px * w1, m[1]!, m[2]! + pz * w1), v(m[0]! - px * w1, m[1]!, m[2]! - pz * w1), col);
  lit.tri(v(m[0]! - px * w1, m[1]!, m[2]! - pz * w1), v(m[0]! + px * w1, m[1]!, m[2]! + pz * w1), v(t[0]!, t[1]!, t[2]!), tip);
}

/** Ferns and flowers on every mulch cell of the chunk (size m square at i, j). */
export function buildBeds(i0: number, j0: number, size: number, lit: LitBuilder): number {
  let n = 0;
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const cx = i0 * size + i + 0.5;
      const cz = j0 * size + j + 0.5;
      if (groundTypeAt(cx, cz) !== GROUND.mulch) continue;
      for (let rep = 0; rep < 2; rep++) {
      const r = hash(cx + rep * 0.37, cz, 1);
      if (r > 0.85) continue;
      const x = cx + (hash(cx + rep, cz, 2) - 0.5) * 0.85;
      const z = cz + (hash(cx, cz + rep, 3) - 0.5) * 0.85;
      if (groundTypeAt(x, z) !== GROUND.mulch) continue;
      const y = surfaceAt(x, z, groundAt(x, z)) - 0.01;
      const rot = hash(cx, cz, 4) * Math.PI * 2;
      if (r < 0.62) {
        // fern clump
        const k = 9 + Math.floor(hash(cx, cz, 5) * 4);
        const L = 0.2 + hash(cx + rep, cz, 6) * 0.16;
        const col = hash(cx, cz, 7) < 0.5 ? FERN_A : FERN_B;
        for (let f = 0; f < k; f++) frond(lit, x, y, z, rot + (f / k) * Math.PI * 2 + hash(f, cx, 8) * 0.4, L * (0.8 + hash(f, cz, 9) * 0.4), col);
      } else {
        // flowers over a few leaves
        const fc = FLOWERS[Math.floor(hash(cx, cz, 10) * FLOWERS.length)]!;
        for (let f = 0; f < 4; f++) frond(lit, x, y, z, rot + f * 1.57, 0.2, [0.3, 0.5, 0.2]);
        for (let f = 0; f < 7; f++) {
          const a = rot + f * 0.9;
          const rr = 0.05 + hash(f, cx + cz, 11) * 0.13;
          const fx = x + Math.cos(a) * rr;
          const fz = z + Math.sin(a) * rr;
          const fy = y + 0.17 + hash(f, cx, 12) * 0.08;
          const s = 0.035;
          lit.quad(v(fx - s, fy, fz - s), v(fx - s, fy, fz + s), v(fx + s, fy, fz + s), v(fx + s, fy, fz - s), fc);
        }
      }
      n++;
      }
    }
  return n;
}
