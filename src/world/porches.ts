// Covered porches, loggias and recessed entrances (data/porches.json, resolved onto the footprint by
// the data build). A building's walls are its footprint extruded, so the space under a porch would
// be solid: here the wall a porch sits on is rebuilt with the porch carved out of its ground floor.
//
// Porch record: [Ax, Az, Bx, Bz, depth, ceiling, floor (< 0: |floor|, level with a deck in front, no steps), arch (0 flat, 1 round, 2 pointed),
// front thickness, then (from, to, top) per opening, metres along A->B]. A and B lie on one footprint
// edge and A->B runs the same way the edge does. Heights are above the building's base (the mesher
// lifts everything onto the terrain afterwards).
//
//   front plane (offset 0): piers between the openings, the arch spandrels above them
//   offset T (front thickness): the same, seen from inside; jambs and arch soffits between
//   offset depth: the back wall (windowed like the rest of the facade: the doors are here)
//   between T and depth: the side walls, the ceiling; the floor under all of it, steps out front
import * as THREE from 'three';
import { ColBuilder, GeoBuilder, KIND, type WallStyle } from './GeoBuilder';

export interface Porch {
  A: [number, number];
  B: [number, number];
  d: number;
  h: number;
  f: number;
  arch: number;
  T: number;
  ops: [number, number, number][];
  /** set per edge: where A and B sit along it */
  uA: number;
  uB: number;
  /** ground in front of the porch above the building's base (set by the mesher) */
  g: number;
  /** level with what's in front of it (a bridge deck): no steps up */
  flat: boolean;
}

export function parsePorches(raw: number[][] | undefined): Porch[] {
  if (!raw) return [];
  return raw.map((p) => {
    const ops: [number, number, number][] = [];
    for (let k = 9; k + 2 < p.length; k += 3) ops.push([p[k]!, p[k + 1]!, p[k + 2]!]);
    ops.sort((x, y) => x[0] - y[0]);
    return { A: [p[0]!, p[1]!], B: [p[2]!, p[3]!], d: p[4]!, h: p[5]!, f: Math.max(0.03, Math.abs(p[6]!)), arch: p[7]!, T: Math.min(p[8]!, p[4]!), ops, uA: 0, uB: 0, g: 0, flat: p[6]! < 0 };
  });
}

/** The porches lying on edge a->c (both ends within 10 cm of it), in order along it. */
export function porchesOnEdge(all: Porch[], a: [number, number], c: [number, number]): Porch[] {
  if (!all.length) return [];
  const L = Math.hypot(c[0] - a[0], c[1] - a[1]);
  if (L < 1e-3) return [];
  const tx = (c[0] - a[0]) / L;
  const tz = (c[1] - a[1]) / L;
  const out: Porch[] = [];
  for (const p of all) {
    const uA = (p.A[0] - a[0]) * tx + (p.A[1] - a[1]) * tz;
    const uB = (p.B[0] - a[0]) * tx + (p.B[1] - a[1]) * tz;
    const oA = Math.abs((p.A[0] - a[0]) * tz - (p.A[1] - a[1]) * tx);
    const oB = Math.abs((p.B[0] - a[0]) * tz - (p.B[1] - a[1]) * tx);
    if (oA > 0.1 || oB > 0.1 || uA < -0.1 || uB > L + 0.1 || uB <= uA) continue;
    out.push({ ...p, uA: Math.max(0, uA), uB: Math.min(L, uB) });
  }
  return out.sort((p, q) => p.uA - q.uA);
}

/** The opening's outline from its left jamb top, over the arch, to its right jamb top. */
function archCurve(u0: number, u1: number, top: number, arch: number, f: number): [number, number][] {
  const w = u1 - u0;
  if (arch === 0 || w < 0.3) return [
    [u0, top],
    [u1, top],
  ];
  const rise = arch === 1 ? w / 2 : w * 0.866;
  const spring = Math.max(f + 0.6, top - rise);
  const sy = (top - spring) / rise; // squash if the opening is too low for a full arch
  const pts: [number, number][] = [];
  const N = 10;
  if (arch === 1) {
    for (let k = 0; k <= N; k++) {
      const t = Math.PI - (k / N) * Math.PI;
      pts.push([(u0 + u1) / 2 + (w / 2) * Math.cos(t), spring + (w / 2) * Math.sin(t) * sy]);
    }
  } else {
    // equilateral pointed arch: the left half is centred on the right jamb and vice versa
    for (let k = 0; k <= N / 2; k++) {
      const t = Math.PI - (k / (N / 2)) * ((2 * Math.PI) / 3);
      pts.push([u1 + w * Math.cos(t), spring + w * Math.sin(t) * sy]);
    }
    for (let k = 1; k <= N / 2; k++) {
      const t = Math.PI / 3 - (k / (N / 2)) * (Math.PI / 3);
      pts.push([u0 + w * Math.cos(t), spring + w * Math.sin(t) * sy]);
    }
  }
  return pts;
}

/**
 * One footprint edge a->c with porches on it: walls (into geo, unless null) and collision (into col).
 * minH..top is the wall's full height; n is the edge's outward normal.
 */
export function meshPorchEdge(
  a: [number, number],
  c: [number, number],
  n: [number, number],
  porches: Porch[],
  minH: number,
  top: number,
  style: WallStyle,
  geo: GeoBuilder | null,
  col: ColBuilder | null,
): void {
  const Le = Math.hypot(c[0] - a[0], c[1] - a[1]);
  const t: [number, number] = [(c[0] - a[0]) / Le, (c[1] - a[1]) / Le];
  // the wall over every porch on this edge, and the solid wall between them
  const yTop = Math.min(top, Math.max(...porches.map((p) => p.g + p.f + p.h)));
  const at = (u: number, o: number): [number, number] => [a[0] + t[0] * u - n[0] * o, a[1] + t[1] * u - n[1] * o];
  const V = (u: number, o: number, y: number) => {
    const p = at(u, o);
    return new THREE.Vector3(p[0], y, p[1]);
  };
  const TRIM = KIND.trim;
  // face pieces: out = faces +n (u0 -> u1 along the edge), in = faces -n
  const quadOut = (u0: number, u1: number, y0: number, y1: number, o: number, kind: number) => {
    if (!geo || u1 - u0 < 1e-3 || y1 - y0 < 1e-3) return;
    const p0 = at(u0, o);
    const p1 = at(u1, o);
    geo.wall(p0[0], p0[1], p1[0], p1[1], y0, y1, style, kind, u0, Le);
  };
  const quadIn = (u0: number, u1: number, y0: number, y1: number, o: number, kind: number) => {
    if (!geo || u1 - u0 < 1e-3 || y1 - y0 < 1e-3) return;
    const p0 = at(u0, o);
    const p1 = at(u1, o);
    geo.wall(p1[0], p1[1], p0[0], p0[1], y0, y1, style, kind, Le - u1, Le);
  };
  // side wall at u from offset o0 to o1, facing +t (dir 1) or -t (dir -1)
  const side = (u: number, o0: number, o1: number, y0: number, y1: number, dir: number, kind: number) => {
    if (!geo || o1 - o0 < 1e-3 || y1 - y0 < 1e-3) return;
    const p0 = at(u, dir > 0 ? o0 : o1);
    const p1 = at(u, dir > 0 ? o1 : o0);
    geo.wall(p0[0], p0[1], p1[0], p1[1], y0, y1, style, kind);
  };
  const rect = (u0: number, u1: number, o0: number, o1: number, y: number, up: boolean, kind: number = TRIM) => {
    if (!geo || u1 - u0 < 1e-3 || o1 - o0 < 1e-3) return;
    geo.cap([[at(u0, o0), at(u1, o0), at(u1, o1), at(u0, o1)]], y, style, up, kind);
  };
  /** a polygon in (u, y) on the plane at offset o, facing out (+n) or in (-n) */
  const poly = (pts: [number, number][], o: number, out: boolean, kind: number) => {
    if (!geo || pts.length < 3) return;
    if (out) {
      const p0 = at(0, o);
      const p1 = at(Le, o);
      geo.facePoly(p0[0], p0[1], p1[0], p1[1], pts, [], style, kind, 0, Le);
    } else {
      const p0 = at(Le, o);
      const p1 = at(0, o);
      geo.facePoly(p0[0], p0[1], p1[0], p1[1], pts.map(([u, y]) => [Le - u, y] as [number, number]), [], style, kind, 0, Le);
    }
  };
  const colQuad = (p0: [number, number], p1: [number, number], y0: number, y1: number) => {
    if (col && y1 - y0 > 1e-3) col.quad(p0[0], p0[1], p1[0], p1[1], y0, y1);
  };
  const colRect = (u0: number, u1: number, o0: number, o1: number, y: number) => {
    if (col) col.cap([[at(u0, o0), at(u1, o0), at(u1, o1), at(u0, o1)]], y);
  };

  // ---- the rest of the wall: above the porches the whole width, beside them the full height
  if (geo && top > yTop) geo.wall(a[0], a[1], c[0], c[1], yTop, top, style, KIND.wall);
  colQuad(a, c, yTop, top);
  let u = 0;
  for (const p of porches) {
    quadOut(u, p.uA, minH, yTop, 0, KIND.wall);
    colQuad(at(u, 0), at(p.uA, 0), minH, yTop);
    u = p.uB;
  }
  quadOut(u, Le, minH, yTop, 0, KIND.wall);
  colQuad(at(u, 0), at(Le, 0), minH, yTop);

  for (const p of porches) {
    const W = p.uB - p.uA;
    const g = p.g;
    const f = g + p.f;
    const IN = KIND.porchTrim;
    const ceil = Math.min(yTop, f + p.h);
    const T = p.T;
    const deep = p.d > T + 0.05;
    // opening tops are given above the porch floor
    const ops = p.ops.map(([o0, o1, tp]) => [p.uA + Math.max(0, o0), p.uA + Math.min(W, o1), Math.min(ceil, f + Math.max(0.8, tp))] as [number, number, number]);
    // the strip of wall between this porch's ceiling and the tallest one's on this edge
    quadOut(p.uA, p.uB, ceil, yTop, 0, KIND.wall);
    colQuad(at(p.uA, 0), at(p.uB, 0), ceil, yTop);
    // piers: the solid bits between openings, front and back, from the ground to the ceiling
    let s = p.uA;
    const piers: [number, number][] = [];
    for (const [o0, o1] of ops) {
      if (o0 > s + 1e-3) piers.push([s, o0]);
      s = Math.max(s, o1);
    }
    if (p.uB > s + 1e-3) piers.push([s, p.uB]);
    for (const [s0, s1] of piers) {
      quadOut(s0, s1, minH, ceil, 0, TRIM);
      if (deep) quadIn(s0, s1, f, ceil, T, IN);
      // collision: a box per pier
      colQuad(at(s0, 0), at(s1, 0), minH, ceil);
      colQuad(at(s0, T), at(s1, T), minH, ceil);
      colQuad(at(s0, 0), at(s0, T), minH, ceil);
      colQuad(at(s1, 0), at(s1, T), minH, ceil);
    }
    for (const [o0, o1, tp] of ops) {
      const curve = archCurve(o0, o1, tp, p.arch, f);
      const spring = curve[0]![1];
      // spandrel over the opening, front and (if there's a room behind) back
      if (ceil - Math.min(...curve.map((q) => q[1])) > 1e-3) {
        const sp: [number, number][] = [...curve, [o1, ceil], [o0, ceil]];
        poly(sp, 0, true, TRIM);
        if (deep) poly(sp, T, false, IN);
      }
      // jambs and the soffit under the arch, through the front's thickness
      side(o0, 0, T, f, spring, 1, IN);
      side(o1, 0, T, f, spring, -1, IN);
      if (geo)
        for (let k = 0; k + 1 < curve.length; k++) {
          const [ua, ya] = curve[k]!;
          const [ub, yb] = curve[k + 1]!;
          const mid = (ua + ub) / 2;
          // faces down and in, toward the middle of the opening
          const want = new THREE.Vector3(t[0] * ((o0 + o1) / 2 - mid), -1, t[1] * ((o0 + o1) / 2 - mid));
          geo.freeQuad(V(ua, 0, ya), V(ub, 0, yb), V(ub, T, yb), V(ua, T, ya), want, style, IN);
        }
      if (!deep) {
        // a shallow portal: the doors fill the back of the opening
        poly([[o0, f], [o1, f], ...[...curve].reverse()], T, true, KIND.porchWall);
        colQuad(at(o0, T), at(o1, T), f, Math.max(...curve.map((q) => q[1])));
      }
      // floor through the opening, and steps up to it
      rect(o0, o1, 0, T, f, true, IN);
      colRect(o0, o1, 0, T, f);
      if (f - g > 0.15 && !p.flat) {
        const nS = Math.ceil((f - g) / 0.17);
        const r = (f - g) / nS;
        for (let k = 0; k < nS; k++) {
          const oF = -(nS - k) * 0.3;
          quadOut(o0, o1, k ? g + k * r : minH, g + (k + 1) * r, oF, TRIM);
          rect(o0, o1, oF, oF + 0.3, g + (k + 1) * r, true);
        }
        // collision: a ramp from the foot of the steps to the sill (steps are too fiddly to walk)
        if (col) {
          const g0 = V(o0, -nS * 0.3, g);
          const g1 = V(o1, -nS * 0.3, g);
          const s0 = V(o0, 0, f);
          const s1 = V(o1, 0, f);
          col.tri(g0, g1, s1);
          col.tri(g0, s1, s0);
        }
      } else quadOut(o0, o1, minH, f, 0, TRIM);
    }
    if (deep) {
      // the room behind the front: back wall (with the doors and the ground-floor windows), sides, ceiling, floor
      quadOut(p.uA, p.uB, minH, ceil, p.d, KIND.porchWall);
      side(p.uA, T, p.d, f, ceil, 1, IN);
      side(p.uB, T, p.d, f, ceil, -1, IN);
      rect(p.uA, p.uB, T, p.d, ceil, false, IN);
      rect(p.uA, p.uB, T, p.d, f, true, IN);
      colQuad(at(p.uA, p.d), at(p.uB, p.d), minH, ceil);
      colQuad(at(p.uA, 0), at(p.uA, p.d), minH, ceil);
      colQuad(at(p.uB, 0), at(p.uB, p.d), minH, ceil);
      colRect(p.uA, p.uB, T, p.d, f);
    }
    colRect(p.uA, p.uB, 0, p.d, ceil);
  }
}
