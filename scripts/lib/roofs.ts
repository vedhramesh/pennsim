// Roof heights from the LiDAR top surface: split a footprint into height tiers (e.g. Gutmann's
// 5-storey wings and 13-storey spine) by clustering the roof heights inside it.
import type { Lidar } from './lidar';

type Pt = [number, number];
type Ring = Pt[];
type Poly = Ring[];

function inRing(p: Pt, r: Ring): boolean {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i]!;
    const b = r[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
const inPoly = (p: Pt, poly: Poly) => inRing(p, poly[0]!) && !poly.slice(1).some((h) => inRing(p, h));
const area = (r: Ring) => {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!;
    const b = r[(i + 1) % r.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
};

function dp(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts;
  let best = 0;
  let idx = 0;
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!;
    const d = Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / L;
    if (d > best) {
      best = d;
      idx = i;
    }
  }
  if (best <= eps) return [a, b];
  return [...dp(pts.slice(0, idx + 1), eps).slice(0, -1), ...dp(pts.slice(idx), eps)];
}
function simplifyClosed(r: Ring, eps: number): Ring {
  if (r.length < 5) return r;
  // split at the two farthest-apart points so DP works on a closed ring
  let far = 0;
  for (let i = 1; i < r.length; i++) if (Math.hypot(r[i]![0] - r[0]![0], r[i]![1] - r[0]![1]) > Math.hypot(r[far]![0] - r[0]![0], r[far]![1] - r[0]![1])) far = i;
  const A = dp(r.slice(0, far + 1), eps);
  const B = dp([...r.slice(far), r[0]!], eps);
  return [...A.slice(0, -1), ...B.slice(0, -1)];
}

/** Trace the boundary of a cell mask into rings (grid coords -> world). */
function trace(mask: Uint8Array, w: number, h: number, x0: number, z0: number, cell: number): Poly[] {
  const at = (i: number, j: number) => i >= 0 && j >= 0 && i < w && j < h && mask[j * w + i] === 1;
  const next = new Map<number, number[]>();
  const K = (i: number, j: number) => j * (w + 1) + i;
  const add = (a: number, b: number) => {
    if (!next.has(a)) next.set(a, []);
    next.get(a)!.push(b);
  };
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      if (!at(i, j)) continue;
      if (!at(i, j - 1)) add(K(i, j), K(i + 1, j));
      if (!at(i + 1, j)) add(K(i + 1, j), K(i + 1, j + 1));
      if (!at(i, j + 1)) add(K(i + 1, j + 1), K(i, j + 1));
      if (!at(i - 1, j)) add(K(i, j + 1), K(i, j));
    }
  const rings: Ring[] = [];
  for (const start of [...next.keys()]) {
    while (next.get(start)?.length) {
      const ring: Ring = [];
      let cur = start;
      for (let guard = 0; guard < 100000; guard++) {
        const outs = next.get(cur);
        if (!outs?.length) break;
        const nx = outs.pop()!;
        ring.push([x0 + (cur % (w + 1)) * cell, z0 + Math.floor(cur / (w + 1)) * cell]);
        cur = nx;
        if (cur === start) break;
      }
      if (ring.length >= 4) rings.push(ring);
    }
  }
  const outers = rings.filter((r) => area(r) > 0).map((r) => [r] as Poly);
  for (const r of rings.filter((r) => area(r) < 0)) {
    const host = outers.find((o) => inRing(r[0]!, o[0]!));
    if (host) host.push(r);
  }
  return outers;
}

export interface RoofTiers {
  /** height of the lowest (full-footprint) roof above the footprint's base */
  base: number;
  tiers: { h: number; min: number; polys: Poly[] }[];
}

/**
 * Heights above `baseY` (the footprint's lowest ground). Returns null when there's too little
 * clean roof data. `clip` intersects tier polygons with the footprint.
 */
export function roofTiers(l: Lidar, part: Poly, baseY: number, clip: (a: Poly[], b: Poly[]) => Poly[]): RoofTiers | null {
  const ring = part[0]!;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of ring) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const i0 = Math.max(0, Math.floor((minX - l.x0) / l.cell) - 1);
  const i1 = Math.min(l.w - 1, Math.ceil((maxX - l.x0) / l.cell) + 1);
  const j0 = Math.max(0, Math.floor((minZ - l.z0) / l.cell) - 1);
  const j1 = Math.min(l.h - 1, Math.ceil((maxZ - l.z0) / l.cell) + 1);
  const w = i1 - i0 + 1;
  const h = j1 - j0 + 1;
  if (w < 4 || h < 4) return null;
  const inside = new Uint8Array(w * h);
  const v = new Float32Array(w * h).fill(NaN);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const cx = l.x0 + (i0 + i + 0.5) * l.cell;
      const cz = l.z0 + (j0 + j + 0.5) * l.cell;
      if (!inPoly([cx, cz], part)) continue;
      inside[j * w + i] = 1;
      const t = l.top[(j0 + j) * l.w + i0 + i]!;
      if (!Number.isNaN(t)) v[j * w + i] = t - baseY;
    }
  // keep smooth roof cells only (trees over the roof are rough), away from the footprint edge
  const keep = new Uint8Array(w * h);
  const vals: number[] = [];
  for (let j = 1; j < h - 1; j++)
    for (let i = 1; i < w - 1; i++) {
      const k = j * w + i;
      if (!inside[k] || Number.isNaN(v[k]!)) continue;
      let edge = false;
      const nb: number[] = [];
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const q = (j + dj) * w + i + di;
          if (!inside[q]) edge = true;
          if (!Number.isNaN(v[q]!)) nb.push(v[q]!);
        }
      if (edge || nb.length < 6) continue;
      nb.sort((a, b) => a - b);
      if (Math.abs(v[k]! - nb[nb.length >> 1]!) > 0.6 || v[k]! < 2.5) continue;
      keep[k] = 1;
      vals.push(v[k]!);
    }
  if (vals.length < 25) return null;
  // histogram peaks (0.5 m bins), at least 8% of roof and 3 m apart
  const maxV = Math.min(250, Math.max(...vals));
  const nb = Math.ceil(maxV / 0.5) + 2;
  const hist = new Float32Array(nb);
  for (const x of vals) hist[Math.min(nb - 1, Math.floor(x / 0.5))]!++;
  const sm = hist.map((_, i) => (hist[i - 1] ?? 0) * 0.25 + hist[i]! * 0.5 + (hist[i + 1] ?? 0) * 0.25);
  const minMass = Math.max(20, vals.length * 0.08);
  let peaks: number[] = [];
  for (let i = 0; i < nb; i++) {
    const m = sm[i]!;
    if (m >= (sm[i - 1] ?? 0) && m >= (sm[i + 1] ?? 0)) {
      let mass = 0;
      for (let d = -3; d <= 3; d++) mass += hist[i + d] ?? 0;
      if (mass >= minMass) peaks.push(i);
    }
  }
  peaks.sort((a, b) => sm[b]! - sm[a]!);
  const chosen: number[] = [];
  for (const p of peaks) if (chosen.every((c) => Math.abs(c - p) * 0.5 >= 3)) chosen.push(p);
  peaks = chosen.slice(0, 4).sort((a, b) => a - b);
  if (!peaks.length) return null;
  const levels = peaks.map((p) => {
    const near = vals.filter((x) => Math.abs(x - (p + 0.5) * 0.5) < 1.5).sort((a, b) => a - b);
    return near[Math.floor(near.length * 0.8)] ?? (p + 0.5) * 0.5;
  });
  if (levels.length === 1) return { base: levels[0]!, tiers: [] };
  // each kept cell -> the highest level it reaches (cells in between drop to the lower one)
  const lvl = new Int8Array(w * h).fill(-1);
  for (let k = 0; k < w * h; k++) {
    if (!keep[k]) continue;
    let L = 0;
    for (let q = 0; q < levels.length; q++) if (v[k]! >= levels[q]! - 1.2) L = q;
    lvl[k] = L;
  }
  const tiers: RoofTiers['tiers'] = [];
  for (let q = 1; q < levels.length; q++) {
    let mask = new Uint8Array(w * h);
    for (let k = 0; k < w * h; k++) if (lvl[k]! >= q) mask[k] = 1;
    // close then open by one cell to tidy the outline
    const grow = (m: Uint8Array, on: number) => {
      const o = new Uint8Array(m);
      for (let j = 1; j < h - 1; j++)
        for (let i = 1; i < w - 1; i++) {
          const k = j * w + i;
          if (m[k] === on) continue;
          if (m[k - 1] === on || m[k + 1] === on || m[k - w] === on || m[k + w] === on) o[k] = on;
        }
      return o;
    };
    mask = grow(mask, 1);
    mask = grow(mask, 0);
    mask = grow(mask, 0);
    mask = grow(mask, 1);
    const polys = trace(mask, w, h, l.x0 + i0 * l.cell, l.z0 + j0 * l.cell, l.cell)
      .map((p) => p.map((r) => simplifyClosed(r, 0.75)).filter((r) => r.length >= 3))
      .filter((p) => p.length && Math.abs(area(p[0]!)) >= 30);
    if (!polys.length) continue;
    const clipped = clip(polys, [part]).filter((p) => Math.abs(area(p[0]!)) >= 30);
    if (!clipped.length) continue;
    tiers.push({ h: levels[q]!, min: levels[q - 1]!, polys: clipped });
  }
  return { base: levels[0]!, tiers };
}
