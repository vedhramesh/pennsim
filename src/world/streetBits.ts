// Street-level detail per chunk: granite curbs where asphalt meets anything else (roads sit 15 cm
// down), fences / walls / hedges / Locust's low green railings, OSM stairs, and road markings.
import { BARRIER, GROUND, MARK } from '../../shared/format';
import type { ChunkData } from './chunkData';
import type { ColBuilder } from './GeoBuilder';
import type { LitBuilder } from './LitBuilder';
import * as THREE from 'three';
import { heightAt, registerGroundMask, setMaskSize, setSurfaceOffsets } from './terrain';
import { ledge } from './buildingDetail';

export const CURB = 0.15;
const isSunk = (t: number) => t === GROUND.road || t === GROUND.parking || t === GROUND.rail || t === GROUND.brick;

/** Ground layer heights: asphalt a curb (15 cm) below everything; brick plazas and the bed under
 *  Locust 5.5 cm down (Locust's paving sits ~4 cm down, a couple of inches below the grass). */
export const LOCUST_Y = -0.04;
const PAVE_Y = 0.06;
export function layerHeights(priority: number[]): number[] {
  const y = new Array(16).fill(0);
  priority.forEach((layer, i) => (y[layer] = (priority.length - i) * 0.012));
  y[GROUND.base] = 0;
  y[GROUND.road] = -CURB;
  y[GROUND.rail] = -CURB + 0.006;
  y[GROUND.parking] = -CURB + 0.012;
  y[GROUND.brick] = -0.055;
  y[GROUND.water] = -0.45;
  // the paving is all one level: sidewalk, the city's paths and plazas, the setts along the curb and
  // the tree pits in them used to sit 1-4 cm apart, which left open slits and ledges wherever two
  // met (the corners of every intersection). The regions don't overlap, so they needn't step apart.
  for (const t of [GROUND.sidewalk, GROUND.path, GROUND.setts, GROUND.pit]) y[t] = PAVE_Y;
  y[GROUND.pitch] = 0.036;
  y[GROUND.mulch] = 0.024;
  y[GROUND.grass] = 0.012;
  // and feet stand on what's drawn
  setSurfaceOffsets({
    [GROUND.road]: -CURB,
    [GROUND.rail]: -CURB,
    [GROUND.parking]: -CURB + 0.012,
    [GROUND.brick]: LOCUST_Y,
    [GROUND.sidewalk]: PAVE_Y,
    [GROUND.path]: PAVE_Y,
    [GROUND.setts]: PAVE_Y,
    [GROUND.pit]: PAVE_Y,
    [GROUND.pitch]: 0.036,
    [GROUND.mulch]: 0.024,
  });
  return y;
}

/**
 * The edges of the raised ground (paving, beds, pitches): a face from the ground's base up to the
 * layer's height, facing out, all round every region of that layer. Where the neighbour is as high
 * the face is hidden under it; where it's lower (lawn) it closes what was an open slit.
 */
export function buildSkirts(chunk: ChunkData, lit: LitBuilder, size: number, layerY: number[]): void {
  const g = chunk.ground;
  const key = (a: number, b: number, t: number) => {
    const ax = Math.round(g.xz[a * 2]! * 100);
    const az = Math.round(g.xz[a * 2 + 1]! * 100);
    const bx = Math.round(g.xz[b * 2]! * 100);
    const bz = Math.round(g.xz[b * 2 + 1]! * 100);
    return (ax < bx || (ax === bx && az < bz) ? `${ax},${az},${bx},${bz}` : `${bx},${bz},${ax},${az}`) + `:${t}`;
  };
  const count = new Map<string, number>();
  const edges: [number, number, number, number][] = [];
  for (let k = 0; k < g.idx.length; k += 3) {
    const t = g.type[g.idx[k]!]!;
    if (isSunk(t) || (layerY[t] ?? 0) < 0.02) continue;
    for (let e = 0; e < 3; e++) {
      const a = g.idx[k + e]!;
      const b = g.idx[k + ((e + 1) % 3)]!;
      const c = g.idx[k + ((e + 2) % 3)]!;
      const kk = key(a, b, t);
      count.set(kk, (count.get(kk) ?? 0) + 1);
      edges.push([a, b, c, t]);
    }
  }
  const x0 = chunk.meta.i * size;
  const z0 = chunk.meta.j * size;
  const onBorder = (x: number, z: number) => Math.abs(x - x0) < 0.02 || Math.abs(x - x0 - size) < 0.02 || Math.abs(z - z0) < 0.02 || Math.abs(z - z0 - size) < 0.02;
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  for (const [a, b, c, t] of edges) {
    if (count.get(key(a, b, t)) !== 1) continue;
    const ax = g.xz[a * 2]!;
    const az = g.xz[a * 2 + 1]!;
    const bx = g.xz[b * 2]!;
    const bz = g.xz[b * 2 + 1]!;
    if (onBorder(ax, az) && onBorder(bx, bz)) continue;
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.02) continue;
    // outward: away from the triangle's third vertex
    let nx = -(bz - az) / len;
    let nz = (bx - ax) / len;
    if (nx * (g.xz[c * 2]! - ax) + nz * (g.xz[c * 2 + 1]! - az) > 0) {
      nx = -nx;
      nz = -nz;
    }
    const ly = layerY[t]!;
    const col = t === GROUND.mulch ? [0.27, 0.2, 0.15] : t === GROUND.pitch ? [0.24, 0.36, 0.2] : [0.5, 0.49, 0.46];
    const steps = Math.max(1, Math.ceil(len / 4));
    for (let s = 0; s < steps; s++) {
      const p0x = ax + ((bx - ax) * s) / steps;
      const p0z = az + ((bz - az) * s) / steps;
      const p1x = ax + ((bx - ax) * (s + 1)) / steps;
      const p1z = az + ((bz - az) * (s + 1)) / steps;
      const h0 = heightAt(p0x, p0z);
      const h1 = heightAt(p1x, p1z);
      const q = [V(p0x, h0 - 0.02, p0z), V(p1x, h1 - 0.02, p1z), V(p1x, h1 + ly, p1z), V(p0x, h0 + ly, p0z)];
      // face outward (toward n): in this order the quad's normal is (-uz, ux)
      const ux = p1x - p0x;
      const uz = p1z - p0z;
      if (-uz * nx + ux * nz > 0) lit.quad(q[0]!, q[1]!, q[2]!, q[3]!, col);
      else lit.quad(q[1]!, q[0]!, q[3]!, q[2]!, col);
    }
  }
}

/** 1 m raster of ground types (255 = nothing), so feet land on asphalt / sunken brick correctly. */
export function groundMask(chunk: ChunkData, size: number): void {
  const g = chunk.ground;
  const m = new Uint8Array(size * size).fill(255);
  const x0 = chunk.meta.i * size;
  const z0 = chunk.meta.j * size;
  for (let k = 0; k < g.idx.length; k += 3) {
    const a = g.idx[k]!;
    const t = g.type[a]!;
    const P = [a, g.idx[k + 1]!, g.idx[k + 2]!].map((v) => [g.xz[v * 2]! - x0, g.xz[v * 2 + 1]! - z0] as [number, number]);
    const zmin = Math.max(0, Math.floor(Math.min(P[0]![1], P[1]![1], P[2]![1])));
    const zmax = Math.min(size - 1, Math.ceil(Math.max(P[0]![1], P[1]![1], P[2]![1])));
    for (let j = zmin; j <= zmax; j++) {
      const z = j + 0.5;
      let lo = Infinity;
      let hi = -Infinity;
      for (let e = 0; e < 3; e++) {
        const p = P[e]!;
        const q = P[(e + 1) % 3]!;
        if (p[1] <= z !== q[1] <= z) {
          const x = p[0] + ((z - p[1]) / (q[1] - p[1])) * (q[0] - p[0]);
          lo = Math.min(lo, x);
          hi = Math.max(hi, x);
        }
      }
      if (lo > hi) continue;
      for (let i = Math.max(0, Math.round(lo)); i <= Math.min(size - 1, Math.round(hi) - 1); i++) m[j * size + i] = t;
    }
  }
  // Cells where the ground steps (a curb, the edge of Locust's sunken brick) are looked up exactly,
  // against the triangles that touch them: the 1 m raster put the step up to 70 cm off the curb,
  // so feet floated over the asphalt or sank into the curb at corners.
  const sunk = (v: number) => v !== 255 && isSunk(v);
  const edge = new Uint8Array(size * size);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const v = sunk(m[j * size + i]!);
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const ii = i + di;
          const jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= size || jj >= size) continue;
          if (sunk(m[jj * size + ii]!) !== v) {
            edge[j * size + i] = 1;
            dj = 2;
            break;
          }
        }
    }
  const cells = new Map<number, number[]>();
  for (let k = 0; k < g.idx.length; k += 3) {
    const xs = [0, 1, 2].map((e) => g.xz[g.idx[k + e]! * 2]! - x0);
    const zs = [0, 1, 2].map((e) => g.xz[g.idx[k + e]! * 2 + 1]! - z0);
    const i0 = Math.max(0, Math.floor(Math.min(...xs)));
    const i1 = Math.min(size - 1, Math.floor(Math.max(...xs)));
    const j0 = Math.max(0, Math.floor(Math.min(...zs)));
    const j1 = Math.min(size - 1, Math.floor(Math.max(...zs)));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const c = j * size + i;
        if (!edge[c]) continue;
        const l = cells.get(c);
        if (l) l.push(k);
        else cells.set(c, [k]);
      }
  }
  setMaskSize(size);
  registerGroundMask(chunk.meta.i, chunk.meta.j, size, m, { cells, xz: g.xz, idx: g.idx, type: g.type });
}

/** Curb faces + a granite top strip along every asphalt boundary edge (not along chunk borders). */
export function buildCurbs(chunk: ChunkData, lit: LitBuilder, size: number): void {
  const g = chunk.ground;
  const key = (a: number, b: number) => {
    const ax = Math.round(g.xz[a * 2]! * 100);
    const az = Math.round(g.xz[a * 2 + 1]! * 100);
    const bx = Math.round(g.xz[b * 2]! * 100);
    const bz = Math.round(g.xz[b * 2 + 1]! * 100);
    return ax < bx || (ax === bx && az < bz) ? `${ax},${az},${bx},${bz}` : `${bx},${bz},${ax},${az}`;
  };
  const count = new Map<string, number>();
  const edges: [number, number, number][] = [];
  for (let k = 0; k < g.idx.length; k += 3) {
    const t = g.type[g.idx[k]!]!;
    if (!isSunk(t)) continue;
    for (let e = 0; e < 3; e++) {
      const a = g.idx[k + e]!;
      const b = g.idx[k + ((e + 1) % 3)]!;
      const c = g.idx[k + ((e + 2) % 3)]!;
      const kk = key(a, b);
      count.set(kk, (count.get(kk) ?? 0) + 1);
      edges.push([a, b, c]);
    }
  }
  const x0 = chunk.meta.i * size;
  const z0 = chunk.meta.j * size;
  const onBorder = (x: number, z: number) => Math.abs(x - x0) < 0.02 || Math.abs(x - x0 - size) < 0.02 || Math.abs(z - z0) < 0.02 || Math.abs(z - z0 - size) < 0.02;
  const granite = [0.6, 0.59, 0.56];
  const face = [0.5, 0.49, 0.47];
  for (const [a, b, c] of edges) {
    if (count.get(key(a, b)) !== 1) continue;
    const ax = g.xz[a * 2]!;
    const az = g.xz[a * 2 + 1]!;
    const bx = g.xz[b * 2]!;
    const bz = g.xz[b * 2 + 1]!;
    if (onBorder(ax, az) && onBorder(bx, bz)) continue;
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    // inward normal (toward the asphalt) = toward the third vertex
    let nx = -(bz - az) / len;
    let nz = (bx - ax) / len;
    const cx = g.xz[c * 2]! - ax;
    const cz = g.xz[c * 2 + 1]! - az;
    const flip = nx * cx + nz * cz < 0;
    if (flip) {
      nx = -nx;
      nz = -nz;
    }
    const t = g.type[a]!;
    const asphalt = t !== GROUND.brick;
    const steps = Math.max(1, Math.ceil(len / 4));
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps;
      const t1 = (s + 1) / steps;
      const p0x = ax + (bx - ax) * t0;
      const p0z = az + (bz - az) * t0;
      const p1x = ax + (bx - ax) * t1;
      const p1z = az + (bz - az) * t1;
      const h0 = heightAt(p0x, p0z);
      const h1 = heightAt(p1x, p1z);
      // asphalt: a granite curb standing ~2-6 cm proud of the sidewalk/grass, 15 cm wide;
      // brick: just a face sealing the step down to the sunken paving
      const lo0 = h0 + (asphalt ? -CURB - 0.02 : -0.075);
      const lo1 = h1 + (asphalt ? -CURB - 0.02 : -0.075);
      const top0 = h0 + (asphalt ? 0.075 : 0.045);
      const top1 = h1 + (asphalt ? 0.075 : 0.045);
      const ox = -nx * 0.15;
      const oz = -nz * 0.15;
      const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
      const A = V(p0x, lo0, p0z);
      const B = V(p1x, lo1, p1z);
      const Bt = V(p1x, top1, p1z);
      const At = V(p0x, top0, p0z);
      const quads: THREE.Vector3[][] = [[A, B, Bt, At]];
      if (asphalt) {
        quads.push([At, Bt, V(p1x + ox, top1, p1z + oz), V(p0x + ox, top0, p0z + oz)]);
        quads.push([V(p0x + ox, top0, p0z + oz), V(p1x + ox, top1, p1z + oz), V(p1x + ox, h1 - 0.03, p1z + oz), V(p0x + ox, h0 - 0.03, p0z + oz)]);
      }
      quads.forEach((q, qi) => {
        const c = qi === 1 ? granite : face;
        if (!flip) lit.quad(q[0]!, q[1]!, q[2]!, q[3]!, c);
        else lit.quad(q[1]!, q[0]!, q[3]!, q[2]!, c);
      });
    }
  }
}

function seg(pts: Float32Array, s: number, e: number): [number, number][] {
  const o: [number, number][] = [];
  for (let i = s; i < e; i++) o.push([pts[i * 2]!, pts[i * 2 + 1]!]);
  return o;
}

/** Walk a polyline in ~step metre pieces, calling back with each piece's ends. */
function along(pts: [number, number][], step: number, fn: (a: [number, number], b: [number, number], u: number) => void) {
  let u = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k++) {
      const p: [number, number] = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
      const q: [number, number] = [a[0] + ((b[0] - a[0]) * (k + 1)) / n, a[1] + ((b[1] - a[1]) * (k + 1)) / n];
      fn(p, q, u);
      u += len / n;
    }
  }
}

export function buildBarriers(chunk: ChunkData, lit: LitBuilder, col: ColBuilder): void {
  const b = chunk.barriers;
  if (!b) return;
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  for (let r = 0; r < b.kind.length; r++) {
    const pts = seg(b.xz, b.start[r]!, b.start[r + 1]!);
    const kind = b.kind[r]!;
    const H = b.h[r]!;
    if (kind === BARRIER.wall || kind === BARRIER.hedge) {
      const t = kind === BARRIER.hedge ? 0.45 : 0.18;
      const colr = kind === BARRIER.hedge ? [0.2, 0.3, 0.15] : [0.58, 0.47, 0.4];
      along(pts, 2, (a, q) => {
        const dx = q[0] - a[0];
        const dz = q[1] - a[1];
        const l = Math.hypot(dx, dz) || 1;
        const nx = (-dz / l) * t;
        const nz = (dx / l) * t;
        const ya = heightAt(a[0], a[1]);
        const yq = heightAt(q[0], q[1]);
        const shade = kind === BARRIER.hedge ? 0.85 + 0.3 * Math.abs(Math.sin(a[0] * 1.7 + a[1] * 2.3)) : 1;
        const cc = colr.map((v) => v * shade);
        lit.quad(V(a[0] + nx, ya - 0.1, a[1] + nz), V(q[0] + nx, yq - 0.1, q[1] + nz), V(q[0] + nx, yq + H, q[1] + nz), V(a[0] + nx, ya + H, a[1] + nz), cc);
        lit.quad(V(q[0] - nx, yq - 0.1, q[1] - nz), V(a[0] - nx, ya - 0.1, a[1] - nz), V(a[0] - nx, ya + H, a[1] - nz), V(q[0] - nx, yq + H, q[1] - nz), cc);
        const top = kind === BARRIER.hedge ? cc.map((v) => v * 1.15) : [0.66, 0.64, 0.6];
        lit.quad(V(a[0] + nx, ya + H, a[1] + nz), V(q[0] + nx, yq + H, q[1] + nz), V(q[0] - nx, yq + H, q[1] - nz), V(a[0] - nx, ya + H, a[1] - nz), top);
        col.quad(a[0], a[1], q[0], q[1], Math.min(ya, yq) - 0.1, Math.max(ya, yq) + H);
      });
      continue;
    }
    // railings: posts + rails (+ pickets for iron fences, hoops for Locust's low rails)
    const dark = kind === BARRIER.lowRail ? [0.09, 0.17, 0.11] : kind === BARRIER.guardRail ? [0.55, 0.56, 0.55] : [0.07, 0.07, 0.075];
    const postGap = kind === BARRIER.lowRail ? 1.4 : 2.4;
    let next = 0;
    along(pts, 0.5, (a, q, u) => {
      const ya = heightAt(a[0], a[1]);
      const yq = heightAt(q[0], q[1]);
      if (u >= next) {
        lit.box(a[0] - 0.03, ya, a[1] - 0.03, a[0] + 0.03, ya + H + 0.04, a[1] + 0.03, dark);
        next = u + postGap;
      }
      const rails = kind === BARRIER.lowRail ? [H] : kind === BARRIER.guardRail ? [H - 0.25, H] : [0.12, H - 0.08, H];
      for (const rh of rails) lit.quad(V(a[0], ya + rh - 0.025, a[1]), V(q[0], yq + rh - 0.025, q[1]), V(q[0], yq + rh + 0.025, q[1]), V(a[0], ya + rh + 0.025, a[1]), dark);
      if (kind === BARRIER.fence) {
        for (const t of [0, 0.5]) {
          const x = a[0] + (q[0] - a[0]) * t;
          const z = a[1] + (q[1] - a[1]) * t;
          const y = ya + (yq - ya) * t;
          lit.box(x - 0.012, y, z - 0.012, x + 0.012, y + H + 0.1, z + 0.012, dark);
        }
      }
      col.quad(a[0], a[1], q[0], q[1], Math.min(ya, yq), Math.max(ya, yq) + H);
    });
  }
}

export function buildStairs(chunk: ChunkData, lit: LitBuilder, col: ColBuilder): void {
  const st = chunk.stairs;
  if (!st) return;
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const stone = [0.63, 0.61, 0.57];
  const nose = [0.7, 0.68, 0.64];
  const cheek = [0.55, 0.53, 0.5];
  for (let r = 0; r < st.info.length / 4; r++) {
    const pts = seg(st.xz, st.start[r]!, st.start[r + 1]!);
    // flags: 1 handrails, 2 heights fixed by the data (the Quad's flights); otherwise the flight
    // starts on the ground at its foot
    const flags = Math.round(st.info[r * 4 + 3]!);
    const y0 = flags & 2 ? st.info[r * 4]! : heightAt(pts[0]![0], pts[0]![1]);
    const rise = st.info[r * 4 + 1]!;
    const half = st.info[r * 4 + 2]!;
    const rail = (flags & 1) === 1;
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
    const n = Math.max(2, Math.round(rise / 0.16));
    const riser = rise / n;
    const tread = total / n;
    // point + direction at distance d along the polyline
    const at = (d: number) => {
      let acc = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!;
        const b = pts[i]!;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (acc + l >= d || i === pts.length - 1) {
          const t = l ? Math.min(1, (d - acc) / l) : 0;
          return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, dx: (b[0] - a[0]) / (l || 1), dz: (b[1] - a[1]) / (l || 1) };
        }
        acc += l;
      }
      return { x: pts[0]![0], z: pts[0]![1], dx: 1, dz: 0 };
    };
    for (let k = 0; k < n; k++) {
      const A = at(k * tread);
      const B = at((k + 1) * tread);
      const nx = -A.dz * half;
      const nz = A.dx * half;
      const ytop = y0 + (k + 1) * riser;
      const ybot = Math.min(y0 + k * riser, heightAt(A.x, A.z)) - 0.05;
      // riser face, tread, sides
      lit.quad(V(A.x - nx, ybot, A.z - nz), V(A.x + nx, ybot, A.z + nz), V(A.x + nx, ytop, A.z + nz), V(A.x - nx, ytop, A.z - nz), stone);
      lit.quad(V(A.x - nx, ytop, A.z - nz), V(A.x + nx, ytop, A.z + nz), V(B.x + nx, ytop, B.z + nz), V(B.x - nx, ytop, B.z - nz), k % 2 ? stone : nose);
      for (const sgn of [-1, 1]) {
        const ex = sgn * nx;
        const ez = sgn * nz;
        lit.quad(V(A.x + ex, ybot, A.z + ez), V(B.x + ex, ybot, B.z + ez), V(B.x + ex, ytop + 0.12, B.z + ez), V(A.x + ex, ytop + 0.12, A.z + ez), cheek);
      }
      // walkable slope for the capsule
      const base = col.pos.length / 3;
      const yl = y0 + k * riser;
      col.pos.push(A.x - nx, yl, A.z - nz, A.x + nx, yl, A.z + nz, B.x + nx, ytop, B.z + nz, B.x - nx, ytop, B.z - nz);
      col.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      if (rail) {
        for (const sgn of [-1, 1]) {
          const ex = sgn * (half - 0.08);
          const px = A.x - A.dz * ex;
          const pz = A.z + A.dx * ex;
          if (k % 3 === 0) lit.box(px - 0.02, ytop, pz - 0.02, px + 0.02, ytop + 0.9, pz + 0.02, [0.08, 0.08, 0.085]);
          const qx = B.x - B.dz * ex;
          const qz = B.z + B.dx * ex;
          lit.quad(V(px, ytop + 0.86, pz), V(qx, ytop + riser + 0.86, qz), V(qx, ytop + riser + 0.92, qz), V(px, ytop + 0.92, pz), [0.08, 0.08, 0.085]);
        }
      }
    }
  }
}

export function buildMarkings(chunk: ChunkData, lit: LitBuilder, roadY: number): void {
  const mk = chunk.marks;
  if (!mk) return;
  const white = [0.86, 0.86, 0.82];
  const yellow = [0.86, 0.68, 0.16];
  for (let k = 0; k < mk.kind.length; k++) {
    const q = mk.q.subarray(k * 8, k * 8 + 8);
    const c = mk.kind[k] === MARK.yellow ? yellow : white;
    // long lines: cut into 4 m pieces so they follow the ground
    const ax = (q[0]! + q[6]!) / 2;
    const az = (q[1]! + q[7]!) / 2;
    const bx = (q[2]! + q[4]!) / 2;
    const bz = (q[3]! + q[5]!) / 2;
    const hx = (q[0]! - q[6]!) / 2;
    const hz = (q[1]! - q[7]!) / 2;
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 4));
    for (let s = 0; s < n; s++) {
      const x0 = ax + ((bx - ax) * s) / n;
      const z0 = az + ((bz - az) * s) / n;
      const x1 = ax + ((bx - ax) * (s + 1)) / n;
      const z1 = az + ((bz - az) * (s + 1)) / n;
      const y0 = heightAt(x0, z0) + roadY + 0.015;
      const y1 = heightAt(x1, z1) + roadY + 0.015;
      lit.quad(
        new THREE.Vector3(x0 - hx, y0, z0 - hz),
        new THREE.Vector3(x1 - hx, y1, z1 - hz),
        new THREE.Vector3(x1 + hx, y1, z1 + hz),
        new THREE.Vector3(x0 + hx, y0, z0 + hz),
        c,
      );
    }
  }
}

/**
 * Doors set into building walls: photo-placed ones (data/facades.json) and ones where a path,
 * walk or stair meets a wall. Styles: 0 masonry (stone surround, panelled wood, transom),
 * 1 glass in a dark frame, 2 rowhouse, 3 Gothic (pointed arch, wood), 4 glass under a canopy.
 */
const STEP_STONE = [0.64, 0.62, 0.58];
const CHEEK_STONE = [0.56, 0.54, 0.5];

/**
 * A flight of stone steps up to a raised door: a 1 m landing at the sill, then 0.3 m treads down
 * to the ground in front (which may be lower than the door's own ground, e.g. down into Locust's
 * dip), with stone cheek walls either side once it's more than a few steps. Walkable.
 */
function doorSteps(lit: LitBuilder, col: ColBuilder | undefined, x: number, z: number, nx: number, nz: number, w: number, yGround: number, rise: number): void {
  const n = Math.max(1, Math.ceil(rise / 0.17));
  const tread = 0.3;
  const landing = 1.0;
  const top = yGround + rise;
  const run = landing + (n - 1) * tread;
  const footY = Math.min(yGround, heightAt(x + nx * (run + 0.3), z + nz * (run + 0.3)));
  const r = (top - footY) / n;
  const tx = nz;
  const tz = -nx;
  const hw = w / 2 + 0.45;
  const box = (o0: number, o1: number, u0: number, u1: number, y0: number, y1: number, c: number[]) => {
    ledge(lit, x + nx * o0, z + nz * o0, tx, tz, nx, nz, u0, u1, y0, y1, o1 - o0, c);
    if (!col) return;
    const P = (u: number, o: number): [number, number] => [x + tx * u + nx * o, z + tz * u + nz * o];
    const q = [P(u0, o0), P(u1, o0), P(u1, o1), P(u0, o1)];
    for (let i = 0; i < 4; i++) col.quad(q[i]![0], q[i]![1], q[(i + 1) % 4]![0], q[(i + 1) % 4]![1], y0, y1);
    col.cap([q], y1);
  };
  box(0, landing, -hw, hw, footY - 0.3, top, STEP_STONE);
  for (let i = 1; i < n; i++) box(landing + (i - 1) * tread, landing + i * tread, -hw, hw, footY - 0.3, top - i * r, STEP_STONE);
  if (n >= 4)
    for (const s of [-1, 1]) {
      const u0 = s < 0 ? -hw - 0.35 : hw;
      const u1 = s < 0 ? -hw : hw + 0.35;
      // a parapet that steps down with the flight
      for (let i = 0; i < n; i++) {
        const o0 = i === 0 ? 0 : landing + (i - 1) * tread;
        const o1 = i === 0 ? landing : landing + i * tread;
        box(o0, o1, u0, u1, footY - 0.3, top - i * r + 0.7, CHEEK_STONE);
      }
    }
}

export function buildDoors(chunk: ChunkData, lit: LitBuilder, col?: ColBuilder): void {
  const d = chunk.doors;
  if (!d) return;
  for (let k = 0; k + 8 < d.length; k += 9) {
    const x = d[k]!;
    const z = d[k + 1]!;
    const a = d[k + 2]!;
    const w = d[k + 3]!;
    const rise = d[k + 7]!;
    const y = d[k + 4]! + rise;
    const style = Math.round(d[k + 5]!);
    const hOver = d[k + 6]!;
    const nx = Math.sin(a);
    const nz = Math.cos(a);
    const tx = nz;
    const tz = -nx;
    if (rise > 0.05) doorSteps(lit, col, x, z, nx, nz, Math.max(w, d[k + 8]! - 0.9), d[k + 4]!, rise);
    const P = (t: number, h: number, o: number) => new THREE.Vector3(x + tx * t + nx * o, y + h, z + tz * t + nz * o);
    const quad = (t0: number, h0: number, t1: number, h1: number, o: number, c: number[], e = 0) => lit.quad(P(t0, h0, o), P(t1, h0, o), P(t1, h1, o), P(t0, h1, o), c, e);
    const hw = w / 2;
    const glass = [0.2, 0.26, 0.31];
    const frame = [0.13, 0.14, 0.15];
    let H = hOver > 0 ? hOver : style === 1 || style === 4 || style === 5 ? 2.6 : 2.5;
    if (style === 1 || style === 4 || style === 5) {
      // 5: the same glass doors in light aluminium frames (e.g. 1920 Commons)
      const fr = style === 5 ? [0.8, 0.81, 0.8] : frame;
      quad(-hw - 0.08, 0, hw + 0.08, H + 0.12, 0.04, fr);
      const leaves = Math.max(1, Math.round(w / 0.95));
      for (let q = 0; q < leaves; q++) {
        const t0 = -hw + (w * q) / leaves + 0.03;
        const t1 = -hw + (w * (q + 1)) / leaves - 0.03;
        quad(t0, 0.05, t1, H, 0.05, glass);
        const hx = q % 2 ? t0 + 0.08 : t1 - 0.08;
        quad(hx - 0.025, 0.95, hx + 0.025, 1.65, 0.065, [0.75, 0.76, 0.76]);
      }
      if (style === 4) {
        // flat canopy projecting 1.6 m on two thin posts
        lit.quad(P(-hw - 0.6, H + 0.45, 0.04), P(hw + 0.6, H + 0.45, 0.04), P(hw + 0.6, H + 0.45, 1.7), P(-hw - 0.6, H + 0.45, 1.7), [0.7, 0.69, 0.66]);
        lit.quad(P(-hw - 0.6, H + 0.25, 1.7), P(hw + 0.6, H + 0.25, 1.7), P(hw + 0.6, H + 0.45, 1.7), P(-hw - 0.6, H + 0.45, 1.7), [0.62, 0.61, 0.58]);
        lit.quad(P(hw + 0.6, H + 0.25, 0.04), P(-hw - 0.6, H + 0.25, 0.04), P(-hw - 0.6, H + 0.25, 1.7), P(hw + 0.6, H + 0.25, 1.7), [0.5, 0.49, 0.47]);
      }
    } else if (style === 3) {
      // Collegiate Gothic: limestone surround, pointed (two-centred) arch, studded oak doors
      const stone = [0.78, 0.74, 0.64];
      const oak = [0.32, 0.2, 0.11];
      const spring = H - hw * 0.9;
      const arch = (t: number, rise: number) => (t <= -hw || t >= hw ? spring : spring + rise * Math.sqrt(Math.max(0, 1 - (t / hw) ** 2)));
      quad(-hw - 0.35, 0, hw + 0.35, H + 0.55, 0.05, stone);
      const steps = 8;
      for (let q = 0; q < steps; q++) {
        const t0 = -hw + (w * q) / steps;
        const t1 = -hw + (w * (q + 1)) / steps;
        const top0 = arch(t0, hw * 0.95);
        const top1 = arch(t1, hw * 0.95);
        lit.quad(P(t0, 0, 0.08), P(t1, 0, 0.08), P(t1, top1, 0.08), P(t0, top0, 0.08), oak);
      }
      quad(-0.02, 0, 0.02, spring, 0.085, [0.12, 0.08, 0.05]);
      for (let r = 0; r < 3; r++) quad(-hw + 0.05, 0.4 + r * 0.7, hw - 0.05, 0.44 + r * 0.7, 0.085, [0.1, 0.09, 0.08]);
      H = spring + hw * 0.95;
    } else {
      const stone = style === 2 ? [0.78, 0.76, 0.7] : [0.72, 0.69, 0.62];
      const wood = style === 2 ? [0.12, 0.13, 0.12] : [0.3, 0.17, 0.1];
      quad(-hw - 0.22, 0, hw + 0.22, H + 0.65, 0.05, stone);
      quad(-hw, 0, hw, H, 0.07, wood);
      if (w > 1.4) quad(-0.02, 0, 0.02, H, 0.075, [0.1, 0.07, 0.05]);
      for (const s of w > 1.4 ? [-hw / 2, hw / 2] : [0]) {
        const pw = (w > 1.4 ? hw : w) * 0.32;
        quad(s - pw, 0.25, s + pw, 1.05, 0.075, wood.map((c) => c * 0.8));
        quad(s - pw, 1.25, s + pw, H - 0.2, 0.075, wood.map((c) => c * 0.8));
      }
      quad(-hw, H + 0.08, hw, H + 0.5, 0.07, [0.2, 0.24, 0.28]);
      quad(hw * 0.55, 1.0, hw * 0.55 + 0.05, 1.12, 0.09, [0.75, 0.62, 0.3]);
    }
    // threshold step + a light over the door
    const slab = [0.6, 0.59, 0.56];
    lit.quad(P(-hw - 0.3, 0.12, 0.0), P(hw + 0.3, 0.12, 0.0), P(hw + 0.3, 0.12, 0.55), P(-hw - 0.3, 0.12, 0.55), slab);
    lit.quad(P(-hw - 0.3, -0.15, 0.55), P(hw + 0.3, -0.15, 0.55), P(hw + 0.3, 0.12, 0.55), P(-hw - 0.3, 0.12, 0.55), slab);
    if (style !== 4) lit.box(x + nx * 0.18 - 0.09, y + H + 0.72, z + nz * 0.18 - 0.09, x + nx * 0.18 + 0.09, y + H + 0.9, z + nz * 0.18 + 0.09, [1, 0.88, 0.62], 1);
  }
}
