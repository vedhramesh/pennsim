// 2D geometry helpers for the data build. Coordinates are game x,z meters.
import polygonClipping from 'polygon-clipping';
import type { Geom as PCGeom, MultiPolygon as PCMulti, Polygon as PCPoly } from 'polygon-clipping';

export type Pt = [number, number];
export type Ring = Pt[]; // open ring (first != last)
export type Poly = Ring[]; // outer + holes
export type MultiPoly = Poly[];

export interface BBox2 {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export function signedArea(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j]![0] * r[i]![1] - r[i]![0] * r[j]![1];
  return a / 2;
}

export function ringCentroid(r: Ring): Pt {
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [x0, z0] = r[j]!;
    const [x1, z1] = r[i]!;
    const f = x0 * z1 - x1 * z0;
    a += f;
    cx += (x0 + x1) * f;
    cz += (z0 + z1) * f;
  }
  if (Math.abs(a) < 1e-9) {
    const n = r.length;
    return [r.reduce((s, p) => s + p[0], 0) / n, r.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

export function bboxOf(rings: Ring[]): BBox2 {
  const b = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  for (const r of rings)
    for (const [x, z] of r) {
      if (x < b.minX) b.minX = x;
      if (x > b.maxX) b.maxX = x;
      if (z < b.minZ) b.minZ = z;
      if (z > b.maxZ) b.maxZ = z;
    }
  return b;
}

export const bboxHit = (a: BBox2, b: BBox2) => a.minX <= b.maxX && a.maxX >= b.minX && a.minZ <= b.maxZ && a.maxZ >= b.minZ;

/** Drop the closing duplicate, near-duplicate points and almost-collinear points. */
export function cleanRing(input: Ring, minEdge = 0.12, collinearSin = 0.02): Ring | null {
  let r = input.slice();
  if (r.length > 1) {
    const a = r[0]!;
    const b = r[r.length - 1]!;
    if (a[0] === b[0] && a[1] === b[1]) r.pop();
  }
  let changed = true;
  let guard = 0;
  while (changed && r.length >= 3 && guard++ < 20) {
    changed = false;
    const out: Ring = [];
    for (let i = 0; i < r.length; i++) {
      const prev = out.length ? out[out.length - 1]! : r[r.length - 1]!;
      const cur = r[i]!;
      if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) < minEdge) {
        changed = true;
        continue;
      }
      out.push(cur);
    }
    r = out;
    if (r.length < 3) return null;
    const out2: Ring = [];
    for (let i = 0; i < r.length; i++) {
      const p = r[(i - 1 + r.length) % r.length]!;
      const c = r[i]!;
      const n = r[(i + 1) % r.length]!;
      const ax = c[0] - p[0];
      const az = c[1] - p[1];
      const bx = n[0] - c[0];
      const bz = n[1] - c[1];
      const la = Math.hypot(ax, az);
      const lb = Math.hypot(bx, bz);
      const cross = (ax * bz - az * bx) / (la * lb || 1);
      const dot = ax * bx + az * bz;
      if (Math.abs(cross) < collinearSin && dot > 0) {
        changed = true;
        continue;
      }
      out2.push(c);
    }
    r = out2;
  }
  if (r.length < 3 || Math.abs(signedArea(r)) < 0.5) return null;
  return r;
}

/** Force winding: outer rings positive signed area, holes negative (x,z shoelace). */
export function orient(poly: Poly): Poly {
  return poly.map((r, i) => {
    const a = signedArea(r);
    const wantPositive = i === 0;
    return (a > 0) === wantPositive ? r : r.slice().reverse();
  });
}

export function pointInRing(p: Pt, r: Ring): boolean {
  let inside = false;
  const [x, z] = p;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!;
    const [xj, zj] = r[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInPoly(p: Pt, poly: Poly): boolean {
  if (!poly[0] || !pointInRing(p, poly[0])) return false;
  for (let i = 1; i < poly.length; i++) if (pointInRing(p, poly[i]!)) return false;
  return true;
}

export const pointInMulti = (p: Pt, m: MultiPoly) => m.some((poly) => pointInPoly(p, poly));

export function closestOnSegment(p: Pt, a: Pt, b: Pt): Pt {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return [a[0] + dx * t, a[1] + dz * t];
}

/** Segment intersection point, or null. */
export function segIntersect(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const r0 = b[0] - a[0];
  const r1 = b[1] - a[1];
  const s0 = d[0] - c[0];
  const s1 = d[1] - c[1];
  const den = r0 * s1 - r1 * s0;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * s1 - (c[1] - a[1]) * s0) / den;
  const u = ((c[0] - a[0]) * r1 - (c[1] - a[1]) * r0) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [a[0] + t * r0, a[1] + t * r1];
}

export function polylineLength(pts: Pt[]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  return l;
}

/** Points every `step` meters along a polyline with their direction (radians, atan2(dz, dx)). */
export function samplePolyline(pts: Pt[], step: number, offset0 = step / 2): { p: Pt; dir: number }[] {
  const out: { p: Pt; dir: number }[] = [];
  let carry = offset0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) continue;
    const dir = Math.atan2(b[1] - a[1], b[0] - a[0]);
    let t = carry;
    while (t <= len) {
      out.push({ p: [a[0] + ((b[0] - a[0]) * t) / len, a[1] + ((b[1] - a[1]) * t) / len], dir });
      t += step;
    }
    carry = t - len;
  }
  return out;
}

/** Buffer a polyline into a set of simple convex pieces (quads + octagon joints) to be unioned. */
export function bufferPolylinePieces(pts: Pt[], half: number): Poly[] {
  const pieces: Poly[] = [];
  const oct = (c: Pt): Poly => {
    const r: Ring = [];
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
      r.push([c[0] + Math.cos(a) * half, c[1] + Math.sin(a) * half]);
    }
    return [r];
  };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l = Math.hypot(dx, dz);
    if (l < 1e-6) continue;
    const nx = (-dz / l) * half;
    const nz = (dx / l) * half;
    pieces.push([
      [
        [a[0] + nx, a[1] + nz],
        [b[0] + nx, b[1] + nz],
        [b[0] - nx, b[1] - nz],
        [a[0] - nx, a[1] - nz],
      ],
    ]);
  }
  for (let i = 1; i < pts.length - 1; i++) pieces.push(oct(pts[i]!));
  return pieces;
}

export function squarePoly(b: BBox2): Poly {
  return [
    [
      [b.minX, b.minZ],
      [b.maxX, b.minZ],
      [b.maxX, b.maxZ],
      [b.minX, b.maxZ],
    ],
  ];
}

// ---------- polygon-clipping wrappers (never throw; log + degrade instead) ----------

/** Round to 1 cm and drop repeated points: polygon-clipping is far more robust on snapped input. */
function snapMulti(m: MultiPoly): MultiPoly {
  const out: MultiPoly = [];
  for (const poly of m) {
    const rings: Ring[] = [];
    for (const r of poly) {
      const s: Ring = [];
      for (const [x, z] of r) {
        const p: Pt = [Math.round(x * 100) / 100, Math.round(z * 100) / 100];
        const prev = s[s.length - 1];
        if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) s.push(p);
      }
      if (s.length > 1 && s[0]![0] === s[s.length - 1]![0] && s[0]![1] === s[s.length - 1]![1]) s.pop();
      if (s.length >= 3 && Math.abs(signedArea(s)) > 0.01) rings.push(s);
    }
    if (rings.length) out.push(rings);
  }
  return out;
}

const toPC = (m: MultiPoly): PCMulti => snapMulti(m) as unknown as PCMulti;
const fromPC = (m: PCMulti): MultiPoly =>
  m
    .map((poly) =>
      poly
        .map((ring) => {
          const r = ring.map((p) => [p[0], p[1]] as Pt);
          if (r.length > 1 && r[0]![0] === r[r.length - 1]![0] && r[0]![1] === r[r.length - 1]![1]) r.pop();
          return r;
        })
        .filter((r) => r.length >= 3),
    )
    .filter((p) => p.length > 0);

let clipFailures = 0;
export const clipFailureCount = () => clipFailures;

function safe(op: () => PCMulti, fallback: MultiPoly): MultiPoly {
  try {
    return fromPC(op());
  } catch {
    clipFailures++;
    return fallback;
  }
}

export function union(polys: MultiPoly): MultiPoly {
  if (polys.length === 0) return [];
  if (polys.length === 1) return polys;
  const all = toPC(polys) as unknown as PCPoly[];
  try {
    return fromPC(polygonClipping.union(all[0]!, ...(all.slice(1) as PCGeom[])));
  } catch {
    // Fall back to incremental union, skipping pieces that break the clipper.
    let acc: MultiPoly = [polys[0]!];
    for (let i = 1; i < polys.length; i++) {
      try {
        acc = fromPC(polygonClipping.union(toPC(acc), toPC([polys[i]!])));
      } catch {
        clipFailures++;
      }
    }
    return acc;
  }
}

export const intersect = (a: MultiPoly, b: MultiPoly): MultiPoly =>
  a.length && b.length ? safe(() => polygonClipping.intersection(toPC(a), toPC(b)), []) : [];

export function difference(a: MultiPoly, b: MultiPoly): MultiPoly {
  if (!a.length) return [];
  if (!b.length) return a;
  try {
    return fromPC(polygonClipping.difference(toPC(a), toPC(b)));
  } catch {
    clipFailures++;
    // Never fall back to `a` whole: overlapping coplanar ground flickers. Do it piece by piece
    // and drop only what still fails.
    const out: MultiPoly = [];
    for (const poly of a) {
      try {
        out.push(...fromPC(polygonClipping.difference(toPC([poly]), toPC(b))));
      } catch {
        for (const sub of b) {
          // last resort: subtract the blockers one at a time
          try {
            const r = fromPC(polygonClipping.difference(toPC([poly]), toPC([sub])));
            poly.splice(0, poly.length, ...(r[0] ?? []));
          } catch {
            /* drop this blocker */
          }
        }
      }
    }
    return out;
  }
}

export function multiArea(m: MultiPoly): number {
  let a = 0;
  for (const poly of m) poly.forEach((r, i) => (a += (i === 0 ? 1 : -1) * Math.abs(signedArea(r))));
  return a;
}

/** Outward buffer of a polygon by `d` meters (union of edge strips + vertex octagons + the polygon). */
export function bufferPolygon(poly: Poly, d: number): MultiPoly {
  const pieces: MultiPoly = [poly];
  for (const ring of poly) {
    const closed = [...ring, ring[0]!];
    pieces.push(...bufferPolylinePieces(closed, d));
    for (const p of ring) {
      const r: Ring = [];
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        r.push([p[0] + Math.cos(a) * d, p[1] + Math.sin(a) * d]);
      }
      pieces.push([r]);
    }
  }
  return union(pieces);
}

/** Seeded RNG (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
