// Cut flat ground triangles on a square grid so they can follow the terrain.
import { grassBumpAt, heightAt, nearDip } from './terrain';

type P = [number, number];

function clip(poly: P[], axis: 0 | 1, at: number, keepBelow: boolean): P[] {
  const out: P[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const ia = keepBelow ? a[axis] <= at : a[axis] >= at;
    const ib = keepBelow ? b[axis] <= at : b[axis] >= at;
    if (ia) out.push(a);
    if (ia !== ib) {
      const t = (at - a[axis]) / (b[axis] - a[axis]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

function split(poly: P[], axis: 0 | 1, step: number): P[][] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of poly) {
    lo = Math.min(lo, p[axis]);
    hi = Math.max(hi, p[axis]);
  }
  const pieces: P[][] = [];
  let rest = poly;
  for (let k = Math.floor(lo / step) + 1; k * step < hi; k++) {
    const at = k * step;
    const below = clip(rest, axis, at, true);
    if (below.length >= 3) pieces.push(below);
    rest = clip(rest, axis, at, false);
    if (rest.length < 3) break;
  }
  if (rest.length >= 3) pieces.push(rest);
  return pieces;
}

/**
 * Returns draped xyz positions, per-vertex type, normals and an index buffer. Lawns (type 1) are
 * cut finer and get gentle lumps; their normals follow the lumps so the light picks them out.
 */
export function drape(xz: Float32Array, type: Uint8Array, idx: Uint32Array, layerY: (t: number) => number, step = 4) {
  const pos: number[] = [];
  const typ: number[] = [];
  const nrm: number[] = [];
  const out: number[] = [];
  for (let k = 0; k < idx.length; k += 3) {
    const ia = idx[k]!;
    const tri: P[] = [
      [xz[ia * 2]!, xz[ia * 2 + 1]!],
      [xz[idx[k + 1]! * 2]!, xz[idx[k + 1]! * 2 + 1]!],
      [xz[idx[k + 2]! * 2]!, xz[idx[k + 2]! * 2 + 1]!],
    ];
    const t = type[ia]!;
    const ly = layerY(t);
    const lawn = t === 1;
    // Locust's beds slope over 2.6 m: cut finer there so neighbouring layers meet on the slope
    const bx0 = Math.min(tri[0]![0], tri[1]![0], tri[2]![0]);
    const bx1 = Math.max(tri[0]![0], tri[1]![0], tri[2]![0]);
    const bz0 = Math.min(tri[0]![1], tri[1]![1], tri[2]![1]);
    const bz1 = Math.max(tri[0]![1], tri[1]![1], tri[2]![1]);
    const st = nearDip(bx0, bz0, bx1, bz1) ? 0.75 : lawn ? 2 : step;
    for (const strip of split(tri, 0, st))
      for (const piece of split(strip, 1, st)) {
        const base = pos.length / 3;
        for (const [x, z] of piece) {
          let b = 0;
          let gx = 0;
          let gz = 0;
          if (lawn) {
            b = grassBumpAt(x, z);
            gx = (grassBumpAt(x + 0.5, z) - grassBumpAt(x - 0.5, z)) / 1.0;
            gz = (grassBumpAt(x, z + 0.5) - grassBumpAt(x, z - 0.5)) / 1.0;
          }
          pos.push(x, heightAt(x, z) + ly + b, z);
          typ.push(t);
          const l = Math.hypot(gx * 4, 1, gz * 4);
          nrm.push((-gx * 4) / l, 1 / l, (-gz * 4) / l);
        }
        for (let i = 1; i < piece.length - 1; i++) out.push(base, base + i, base + i + 1);
      }
  }
  return { pos: new Float32Array(pos), type: new Float32Array(typ), nrm: new Float32Array(nrm), idx: new Uint32Array(out) };
}
