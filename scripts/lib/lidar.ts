// Reads data/raw/lidar.bin.gz (made by scripts/fetch-lidar.ts) and turns it into
// a smooth, hole-free terrain grid in game coordinates, plus raw roof / bridge-deck grids.
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

export interface Lidar {
  x0: number;
  z0: number;
  cell: number;
  w: number;
  h: number;
  /** metres relative to `ref` (ground elevation at the origin); NaN = no data */
  ground: Float32Array;
  top: Float32Array;
  bridge: Float32Array;
  /** NAVD88 elevation (m) that became y = 0 */
  ref: number;
}

export function loadLidar(path: string): Lidar | null {
  if (!existsSync(path)) return null;
  const b = gunzipSync(readFileSync(path));
  if (b.toString('latin1', 0, 4) !== 'PSLD') throw new Error(`${path}: not a pennsim lidar file`);
  const hl = b.readUInt32LE(4);
  const h = JSON.parse(b.toString('utf8', 8, 8 + hl));
  const N = h.w * h.h;
  const o = 8 + hl;
  const grid = (k: number) => {
    const src = new Int16Array(b.buffer.slice(b.byteOffset + o + k * N * 2, b.byteOffset + o + (k + 1) * N * 2));
    const out = new Float32Array(N);
    for (let i = 0; i < N; i++) out[i] = src[i] === -32768 ? NaN : src[i]! / 10;
    return out;
  };
  const ground = grid(0);
  const top = grid(1);
  const bridge = grid(2);
  // throw away garbage returns (deep low-noise points, birds) before anything uses them
  for (const g of [ground, top, bridge]) for (let i = 0; i < N; i++) if (g[i]! < -20 || g[i]! > 400) g[i] = NaN;
  const ref = 0;
  return { x0: h.box.x0, z0: h.box.z0, cell: h.cell, w: h.w, h: h.h, ground, top, bridge, ref };
}

/** Shift everything so y = 0 is the ground around the origin (College Hall). Call once. */
export function setRef(l: Lidar): void {
  const vals: number[] = [];
  const ci = Math.floor((0 - l.x0) / l.cell);
  const cj = Math.floor((0 - l.z0) / l.cell);
  for (let r = 10; vals.length < 50 && r < 400; r += 10)
    for (let dj = -r; dj <= r; dj += 2)
      for (let di = -r; di <= r; di += 2) {
        const i = ci + di;
        const j = cj + dj;
        if (i < 0 || j < 0 || i >= l.w || j >= l.h) continue;
        const v = l.ground[j * l.w + i]!;
        if (!Number.isNaN(v)) vals.push(v);
      }
  vals.sort((a, b) => a - b);
  l.ref = vals.length ? vals[vals.length >> 1]! : 0;
  const N = l.w * l.h;
  for (const g of [l.ground, l.top, l.bridge]) for (let i = 0; i < N; i++) g[i] = g[i]! - l.ref;
}

/** Drop cells far below their neighbourhood (stray low returns where nothing else hit). */
export function dropPits(a: Float32Array, w: number, h: number, depth = 2.5): void {
  const src = new Float32Array(a);
  for (let j = 2; j < h - 2; j++)
    for (let i = 2; i < w - 2; i++) {
      const v = src[j * w + i]!;
      if (Number.isNaN(v)) continue;
      const nb: number[] = [];
      for (let dj = -2; dj <= 2; dj++)
        for (let di = -2; di <= 2; di++) {
          const q = src[(j + dj) * w + i + di]!;
          if ((di || dj) && !Number.isNaN(q)) nb.push(q);
        }
      if (nb.length < 8) continue;
      nb.sort((x, y) => x - y);
      if (v < nb[nb.length >> 2]! - depth) a[j * w + i] = NaN;
    }
}

export interface Terrain {
  x0: number;
  z0: number;
  cell: number;
  w: number;
  h: number;
  data: Float32Array;
  at(x: number, z: number): number;
}

/** Fill NaNs with a push-pull pyramid (smooth, no seams), in place. */
export function fillHoles(src: Float32Array, w: number, h: number): void {
  const levels: { v: Float32Array; wt: Float32Array; w: number; h: number }[] = [];
  let v = new Float32Array(w * h);
  let wt = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const ok = !Number.isNaN(src[i]!);
    v[i] = ok ? src[i]! : 0;
    wt[i] = ok ? 1 : 0;
  }
  let cw = w;
  let ch = h;
  levels.push({ v, wt, w: cw, h: ch });
  while (cw > 1 || ch > 1) {
    const nw = Math.max(1, Math.ceil(cw / 2));
    const nh = Math.max(1, Math.ceil(ch / 2));
    const nv = new Float32Array(nw * nh);
    const nwt = new Float32Array(nw * nh);
    for (let j = 0; j < ch; j++)
      for (let i = 0; i < cw; i++) {
        const s = j * cw + i;
        const d = (j >> 1) * nw + (i >> 1);
        nv[d] = nv[d]! + v[s]! * wt[s]!;
        nwt[d] = nwt[d]! + wt[s]!;
      }
    for (let k = 0; k < nw * nh; k++) if (nwt[k]! > 0) nv[k] = nv[k]! / nwt[k]!;
    for (let k = 0; k < nw * nh; k++) nwt[k] = Math.min(1, nwt[k]!);
    v = nv;
    wt = nwt;
    cw = nw;
    ch = nh;
    levels.push({ v, wt, w: cw, h: ch });
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const L = levels[l]!;
    const U = levels[l + 1]!;
    for (let j = 0; j < L.h; j++)
      for (let i = 0; i < L.w; i++) {
        const k = j * L.w + i;
        if (L.wt[k]! >= 1) continue;
        // bilinear from the coarser level
        const fx = Math.min(U.w - 1, Math.max(0, (i - 0.5) / 2));
        const fz = Math.min(U.h - 1, Math.max(0, (j - 0.5) / 2));
        const i0 = Math.floor(fx);
        const j0 = Math.floor(fz);
        const i1 = Math.min(U.w - 1, i0 + 1);
        const j1 = Math.min(U.h - 1, j0 + 1);
        const tx = fx - i0;
        const tz = fz - j0;
        const up =
          (U.v[j0 * U.w + i0]! * (1 - tx) + U.v[j0 * U.w + i1]! * tx) * (1 - tz) + (U.v[j1 * U.w + i0]! * (1 - tx) + U.v[j1 * U.w + i1]! * tx) * tz;
        L.v[k] = L.v[k]! * L.wt[k]! + up * (1 - L.wt[k]!);
        L.wt[k] = 1;
      }
  }
  src.set(levels[0]!.v);
}

export function blur(src: Float32Array, w: number, h: number, r: number, passes = 2): void {
  const tmp = new Float32Array(w * h);
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        let s = 0;
        let n = 0;
        for (let d = -r; d <= r; d++) {
          const ii = i + d;
          if (ii < 0 || ii >= w) continue;
          s += src[j * w + ii]!;
          n++;
        }
        tmp[j * w + i] = s / n;
      }
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        let s = 0;
        let n = 0;
        for (let d = -r; d <= r; d++) {
          const jj = j + d;
          if (jj < 0 || jj >= h) continue;
          s += tmp[jj * w + i]!;
          n++;
        }
        src[j * w + i] = s / n;
      }
  }
}

export function sampler(t: { x0: number; z0: number; cell: number; w: number; h: number; data: Float32Array }) {
  return (x: number, z: number): number => {
    const fx = Math.min(t.w - 1.001, Math.max(0, (x - t.x0) / t.cell - 0.5));
    const fz = Math.min(t.h - 1.001, Math.max(0, (z - t.z0) / t.cell - 0.5));
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const d = t.data;
    const a = d[j * t.w + i]!;
    const b = d[j * t.w + i + 1]!;
    const c = d[(j + 1) * t.w + i]!;
    const e = d[(j + 1) * t.w + i + 1]!;
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + e * tx) * tz;
  };
}

/** Terrain at `cell` m over `box` (game coords). Flat zero when there's no LiDAR. */
export function buildTerrain(l: Lidar | null, box: { minX: number; minZ: number; maxX: number; maxZ: number }, cell = 2, relief = 6): Terrain {
  if (!l) {
    const t = { x0: box.minX, z0: box.minZ, cell: Math.max(box.maxX - box.minX, box.maxZ - box.minZ), w: 2, h: 2, data: new Float32Array(4) };
    return { ...t, at: () => 0 };
  }
  const x0 = Math.floor(box.minX / cell) * cell;
  const z0 = Math.floor(box.minZ / cell) * cell;
  const w = Math.ceil((box.maxX - x0) / cell);
  const h = Math.ceil((box.maxZ - z0) / cell);
  const data = new Float32Array(w * h).fill(NaN);
  const k = cell / l.cell;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      let s = 0;
      let n = 0;
      const li0 = Math.floor((x0 + i * cell - l.x0) / l.cell);
      const lj0 = Math.floor((z0 + j * cell - l.z0) / l.cell);
      for (let dj = 0; dj < k; dj++)
        for (let di = 0; di < k; di++) {
          const li = li0 + di;
          const lj = lj0 + dj;
          if (li < 0 || lj < 0 || li >= l.w || lj >= l.h) continue;
          const v = l.ground[lj * l.w + li]!;
          if (Number.isNaN(v)) continue;
          s += v;
          n++;
        }
      if (n) data[j * w + i] = s / n;
    }
  // knock out lone spikes (cars, planters mis-classed as ground) before filling
  const med = new Float32Array(data);
  for (let j = 1; j < h - 1; j++)
    for (let i = 1; i < w - 1; i++) {
      const v = data[j * w + i]!;
      if (Number.isNaN(v)) continue;
      const nb: number[] = [];
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (di || dj) {
        const q = data[(j + dj) * w + i + di]!;
        if (!Number.isNaN(q)) nb.push(q);
      }
      if (nb.length < 4) continue;
      nb.sort((a, b) => a - b);
      const m = nb[nb.length >> 1]!;
      if (Math.abs(v - m) > 0.8) med[j * w + i] = m;
    }
  data.set(med);
  fillHoles(data, w, h);
  // clip plateaus left by structures the footprint data doesn't know about (outside campus):
  // no ground is more than 6 m above the lowest quartile of its 120 m neighbourhood
  const B = Math.max(1, Math.round(40 / cell));
  const bw = Math.ceil(w / B);
  const bh = Math.ceil(h / B);
  const q = new Float32Array(bw * bh);
  for (let bj = 0; bj < bh; bj++)
    for (let bi = 0; bi < bw; bi++) {
      const v: number[] = [];
      for (let j = bj * B; j < Math.min(h, (bj + 1) * B); j += 2) for (let i = bi * B; i < Math.min(w, (bi + 1) * B); i += 2) v.push(data[j * w + i]!);
      v.sort((a, b) => a - b);
      q[bj * bw + bi] = v[Math.floor(v.length * 0.12)] ?? 0;
    }
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const bi = Math.floor(i / B);
      const bj = Math.floor(j / B);
      let lo = Infinity;
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const a = bi + di;
          const b = bj + dj;
          if (a >= 0 && b >= 0 && a < bw && b < bh) lo = Math.min(lo, q[b * bw + a]!);
        }
      const k = j * w + i;
      data[k] = Math.max(-24, Math.min(data[k]!, lo + relief));
    }
  blur(data, w, h, 1, 2);
  const t = { x0, z0, cell, w, h, data };
  return { ...t, at: sampler(t) };
}

// 1-D sliding min (or max) over runs, NaN treated as missing.
function slide(src: Float32Array, dst: Float32Array, n: number, stride: number, start: number, r: number, isMin: boolean) {
  const q: number[] = [];
  const val = (i: number) => {
    const v = src[start + i * stride]!;
    return Number.isNaN(v) ? (isMin ? Infinity : -Infinity) : v;
  };
  let head = 0;
  for (let i = 0, added = 0; i < n; i++) {
    while (added < n && added <= i + r) {
      const v = val(added);
      while (q.length > head && (isMin ? val(q[q.length - 1]!) >= v : val(q[q.length - 1]!) <= v)) q.pop();
      q.push(added++);
    }
    while (q[head]! < i - r) head++;
    const v = val(q[head]!);
    dst[start + i * stride] = Number.isFinite(v) ? v : NaN;
  }
}

function morph(a: Float32Array, w: number, h: number, r: number, isMin: boolean): Float32Array {
  const t = new Float32Array(a.length);
  const o = new Float32Array(a.length);
  for (let j = 0; j < h; j++) slide(a, t, w, 1, j * w, r, isMin);
  for (let i = 0; i < w; i++) slide(t, o, h, w, i, r, isMin);
  return o;
}

/**
 * Ground estimate when the file has no ground class (first fetch had a byte-offset bug):
 * the highest-return surface with buildings masked out, morphologically opened so trees,
 * cars, lamps and anything narrower than ~2r metres disappear.
 */
export function groundFromTop(l: Lidar, isBuilding: Uint8Array, r = 18): number {
  const N = l.w * l.h;
  const a = new Float32Array(N);
  for (let i = 0; i < N; i++) a[i] = isBuilding[i] ? NaN : l.top[i]!;
  dropPits(a, l.w, l.h);
  const opened = morph(morph(a, l.w, l.h, r, true), l.w, l.h, r, false);
  let n = 0;
  for (let i = 0; i < N; i++) {
    const v = isBuilding[i] ? NaN : opened[i]!;
    l.ground[i] = v;
    if (!Number.isNaN(v)) n++;
  }
  return n / N;
}

export function coverage(a: Float32Array): number {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (!Number.isNaN(a[i]!)) n++;
  return n / a.length;
}

/** Scanline-fill polygons (game coords) into a mask aligned with the LiDAR grid. */
export function rasterize(l: { x0: number; z0: number; cell: number; w: number; h: number }, rings: [number, number][][], pad = 0): Uint8Array {
  const m = new Uint8Array(l.w * l.h);
  for (const ring of rings) {
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of ring) {
      minZ = Math.min(minZ, p[1]);
      maxZ = Math.max(maxZ, p[1]);
    }
    const j0 = Math.max(0, Math.floor((minZ - pad - l.z0) / l.cell));
    const j1 = Math.min(l.h - 1, Math.floor((maxZ + pad - l.z0) / l.cell));
    for (let j = j0; j <= j1; j++) {
      const z = l.z0 + (j + 0.5) * l.cell;
      const xs: number[] = [];
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k]!;
        const b = ring[(k + 1) % ring.length]!;
        if (a[1] <= z !== b[1] <= z) xs.push(a[0] + ((z - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.floor((xs[k]! - pad - l.x0) / l.cell));
        const i1 = Math.min(l.w - 1, Math.floor((xs[k + 1]! + pad - l.x0) / l.cell));
        for (let i = i0; i <= i1; i++) m[j * l.w + i] = 1;
      }
    }
  }
  return m;
}
