// Architectural kit for the photo-modelled landmarks: walls with real openings cut through them
// (pointed, round, segmental, Tudor and square heads) with reveals, glass, mullions, sills and hood
// moulds; buttresses; mansard roofs with dormers; porches, steps, pinnacles, towers and domes.
// Walls go into the textured building geometry (geo, no painted windows); everything else is
// vertex-coloured (lit). Coordinates are building-local (the chunk lifts them onto the terrain).
import earcut from 'earcut';
import * as THREE from 'three';
import { BFLAG } from '../../shared/format';
import { band, clean, edgeNormals, face, ledge } from '../world/buildingDetail';
import { KIND, type WallStyle } from '../world/GeoBuilder';
import type { LitBuilder } from '../world/LitBuilder';
import { edgePieces, insetRing, roofBand, simplifyRing, type Gate, type Ring } from './kit';
import type { HeroContext } from './types';

export type UV = [number, number];
type C3 = number[];

/** A wall's frame: origin a, unit tangent t (a->b), outward normal n = (tz, -tx). */
export interface Frame {
  ax: number;
  az: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  len: number;
}

export function frame(a: [number, number], b: [number, number]): Frame {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len = Math.hypot(dx, dz) || 1e-6;
  return { ax: a[0], az: a[1], tx: dx / len, tz: dz / len, nx: dz / len, nz: -dx / len, len };
}
/** The same frame pushed `o` metres along its normal (negative = into the building). */
export const shifted = (f: Frame, o: number): Frame => ({ ...f, ax: f.ax + f.nx * o, az: f.az + f.nz * o });
export const at = (f: Frame, u: number, y: number, o = 0) => new THREE.Vector3(f.ax + f.tx * u + f.nx * o, y, f.az + f.tz * u + f.nz * o);
export const xz = (f: Frame, u: number, o = 0): [number, number] => [f.ax + f.tx * u + f.nx * o, f.az + f.tz * u + f.nz * o];
const N = (f: Frame) => new THREE.Vector3(f.nx, 0, f.nz);
const T = (f: Frame) => new THREE.Vector3(f.tx, 0, f.tz);
const UP = new THREE.Vector3(0, 1, 0);

export type Shape = 'rect' | 'round' | 'pointed' | 'segment' | 'tudor';

export interface Opening {
  /** centre along the wall (m from a) */
  u: number;
  /** bottom (m) */
  y: number;
  w: number;
  h: number;
  shape: Shape;
  /** window (glass at the back), door (leaf + fanlight) or void (a passage: open behind) */
  kind?: 'window' | 'door' | 'void';
  /** how far the glass / door sits back from the wall face */
  depth?: number;
  /** vertical lights (mullions = lights - 1) */
  lights?: number;
  /** transom bar at this fraction of the height (0 = none) */
  transom?: number;
  hood?: boolean;
  sill?: boolean;
  /** flat stone surround (jambs + head) */
  surround?: boolean;
  /** lit from inside at night */
  lit?: boolean;
}

export interface Dress {
  reveal: C3;
  glass?: C3;
  frame?: C3;
  trim?: C3;
  door?: C3;
}

const archRise = (o: Opening) =>
  Math.min(o.h * 0.9, o.shape === 'round' ? o.w / 2 : o.shape === 'pointed' ? o.w * 0.866 : o.shape === 'segment' ? o.w * 0.16 : o.shape === 'tudor' ? o.w * 0.3 : 0);

/** Points of the head from the right springing to the left springing (inclusive). */
function archPts(shape: Shape, l: number, r: number, sp: number, rise: number): UV[] {
  const w = r - l;
  const c = (l + r) / 2;
  const out: UV[] = [];
  if (shape === 'round' || shape === 'segment') {
    const R = (w * w) / 4 / (2 * rise) + rise / 2;
    const cy = sp + rise - R;
    const a0 = Math.atan2(sp - cy, w / 2);
    const n = shape === 'round' ? 10 : 6;
    for (let k = 0; k <= n; k++) {
      const a = a0 + ((Math.PI - 2 * a0) * k) / n;
      out.push([c + R * Math.cos(a), cy + R * Math.sin(a)]);
    }
  } else {
    // two-centred (equilateral) arch, squashed to the rise for Tudor heads
    const ky = rise / (w * 0.866);
    const n = 5;
    for (let k = 0; k <= n; k++) {
      const ph = ((Math.PI / 3) * k) / n;
      out.push([l + w * Math.cos(ph), sp + w * Math.sin(ph) * ky]);
    }
    for (let k = 1; k <= n; k++) {
      const ph = (Math.PI * 2) / 3 + ((Math.PI / 3) * k) / n;
      out.push([r + w * Math.cos(ph), sp + w * Math.sin(ph) * ky]);
    }
  }
  return out;
}

/** Opening outline, counter-clockwise in (u, y), starting bottom-left. */
export function outline(o: Opening): UV[] {
  const l = o.u - o.w / 2;
  const r = o.u + o.w / 2;
  const rise = archRise(o);
  if (o.shape === 'rect' || rise < 1e-3) return [[l, o.y], [r, o.y], [r, o.y + o.h], [l, o.y + o.h]];
  return [[l, o.y], [r, o.y], ...archPts(o.shape, l, r, o.y + o.h - rise, rise)];
}

/** Height of the outline's head above u (for mullions running up into an arch). */
function headAt(pts: UV[], u: number): number {
  let best = -Infinity;
  for (let i = 2; i < pts.length; i++) {
    const p = pts[i - 1]!;
    const q = pts[i]!;
    const lo = Math.min(p[0], q[0]);
    const hi = Math.max(p[0], q[0]);
    if (u < lo - 1e-6 || u > hi + 1e-6 || hi - lo < 1e-6) continue;
    best = Math.max(best, p[1] + ((q[1] - p[1]) * (u - p[0])) / (q[0] - p[0]));
  }
  return best;
}

/** Flat polygon (u, y) on a frame plane at offset o, facing n (or the frame's normal). */
export function litFace(lit: LitBuilder, f: Frame, o: number, outer: UV[], holes: UV[][], color: C3, n = N(f), e = 0): void {
  const flat: number[] = [];
  const hs: number[] = [];
  for (const p of outer) flat.push(p[0], p[1]);
  for (const h of holes) {
    hs.push(flat.length / 2);
    for (const p of h) flat.push(p[0], p[1]);
  }
  const tris = earcut(flat, hs, 2);
  const V = (i: number) => at(f, flat[i * 2]!, flat[i * 2 + 1]!, o);
  const tmp = new THREE.Vector3();
  for (let k = 0; k < tris.length; k += 3) {
    const a = V(tris[k]!);
    let b = V(tris[k + 1]!);
    let c = V(tris[k + 2]!);
    tmp.subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (tmp.dot(n) < 0) [b, c] = [c, b];
    lit.tri(a, b, c, color, e);
  }
}

const GLASS: C3 = [0.13, 0.16, 0.2];
const FRAME: C3 = [0.85, 0.83, 0.78];

/** Reveal, glass / door, mullions, transom, sill, hood and surround for one opening. */
export function dressOpening(lit: LitBuilder, f: Frame, op: Opening, d: Dress, seed = 0): void {
  const pts = outline(op);
  const dep = op.depth ?? 0.3;
  const kind = op.kind ?? 'window';
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % n]!;
    if (i === 0 && kind !== 'window') continue; // no sill face across a doorway
    const du = q[0] - p[0];
    const dy = q[1] - p[1];
    const nn = new THREE.Vector3(f.tx * -dy, du, f.tz * -dy).normalize();
    face(lit, at(f, p[0], p[1], 0), at(f, q[0], q[1], 0), at(f, q[0], q[1], -dep), at(f, p[0], p[1], -dep), nn, i === 0 ? d.trim ?? d.reveal : d.reveal);
  }
  const back = shifted(f, -dep);
  const l = op.u - op.w / 2;
  const r = op.u + op.w / 2;
  const rise = archRise(op);
  const sp = op.y + op.h - rise;
  const glass = d.glass ?? GLASS;
  const fr = d.frame ?? FRAME;
  const hsh = Math.abs(Math.sin(op.u * 12.9898 + op.y * 78.233 + seed * 37.7)) % 1;
  const e = op.lit === false ? 0 : hsh < 0.55 ? 1 : 0;
  if (kind === 'window') litFace(lit, f, -dep, pts, [], glass, N(f), e);
  else if (kind === 'door') {
    litFace(lit, f, -dep, pts, [], d.door ?? [0.3, 0.18, 0.1]);
    if (rise > 0.05) litFace(lit, f, -dep + 0.02, [[l, sp], [r, sp], ...archPts(op.shape, l, r, sp, rise).slice(1, -1)], [], glass, N(f), 0);
    // two leaves: a dark line down the middle
    ledge(lit, back.ax, back.az, f.tx, f.tz, f.nx, f.nz, op.u - 0.02, op.u + 0.02, op.y, sp, 0.03, [0.12, 0.08, 0.05]);
  }
  if (kind === 'window') {
    const lights = op.lights ?? 1;
    for (let k = 1; k < lights; k++) {
      const u = l + (op.w * k) / lights;
      const top = headAt(pts, u);
      ledge(lit, back.ax, back.az, f.tx, f.tz, f.nx, f.nz, u - 0.045, u + 0.045, op.y, Number.isFinite(top) ? top : op.y + op.h, 0.09, fr);
    }
    if (op.transom) {
      const y = op.y + op.h * op.transom;
      ledge(lit, back.ax, back.az, f.tx, f.tz, f.nx, f.nz, l, r, y - 0.04, y + 0.04, 0.09, fr);
    }
    // the frame against the reveal: a thin border on the glass plane
    ledge(lit, back.ax, back.az, f.tx, f.tz, f.nx, f.nz, l, l + 0.05, op.y, sp, 0.05, fr);
    ledge(lit, back.ax, back.az, f.tx, f.tz, f.nx, f.nz, r - 0.05, r, op.y, sp, 0.05, fr);
    ledge(lit, back.ax, back.az, f.tx, f.tz, f.nx, f.nz, l, r, op.y, op.y + 0.05, 0.05, fr);
  }
  const trim = d.trim ?? d.reveal;
  if (op.sill && kind === 'window') ledge(lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, l - 0.1, r + 0.1, op.y - 0.14, op.y, 0.12, trim);
  if (op.surround) {
    ledge(lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, l - 0.16, l, op.y, op.y + op.h, 0.05, trim);
    ledge(lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, r, r + 0.16, op.y, op.y + op.h, 0.05, trim);
    ledge(lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, l - 0.16, r + 0.16, op.y + op.h, op.y + op.h + 0.18, 0.06, trim);
  }
  if (op.hood) {
    if (rise < 0.05) ledge(lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, l - 0.14, r + 0.14, op.y + op.h, op.y + op.h + 0.14, 0.09, trim);
    else hoodMould(lit, f, archPts(op.shape, l, r, sp, rise), (l + r) / 2, sp, 0.13, 0.08, trim);
  }
}

/** Just the hood mould of an arched opening (e.g. a relieving arch drawn round a window group). */
export function archHood(lit: LitBuilder, f: Frame, op: Opening, color: C3, w = 0.13, proud = 0.08): void {
  const l = op.u - op.w / 2;
  const r = op.u + op.w / 2;
  const rise = archRise(op);
  hoodMould(lit, f, archPts(op.shape, l, r, op.y + op.h - rise, rise), op.u, op.y + op.h - rise, w, proud, color);
}

/** A moulding following an arch head, `w` wide and `proud` out from the wall. */
function hoodMould(lit: LitBuilder, f: Frame, arc: UV[], cu: number, sp: number, w: number, proud: number, color: C3): void {
  const outPt = (i: number): UV => {
    const p = arc[i]!;
    const a = arc[Math.max(0, i - 1)]!;
    const b = arc[Math.min(arc.length - 1, i + 1)]!;
    // outward = right of the right-to-left travel along the head
    let nu = b[1] - a[1];
    let ny = -(b[0] - a[0]);
    const l = Math.hypot(nu, ny) || 1;
    nu /= l;
    ny /= l;
    if ((p[0] - cu) * nu + (p[1] - sp) * ny < 0) {
      nu = -nu;
      ny = -ny;
    }
    return [p[0] + nu * w, p[1] + ny * w];
  };
  const outer = arc.map((_, i) => outPt(i));
  for (let i = 0; i + 1 < arc.length; i++) {
    const p = arc[i]!;
    const q = arc[i + 1]!;
    const P = outer[i]!;
    const Q = outer[i + 1]!;
    face(lit, at(f, p[0], p[1], proud), at(f, q[0], q[1], proud), at(f, Q[0], Q[1], proud), at(f, P[0], P[1], proud), N(f), color);
    const eo = new THREE.Vector3(f.tx * (P[0] - p[0]), P[1] - p[1], f.tz * (P[0] - p[0])).normalize();
    face(lit, at(f, P[0], P[1], 0), at(f, Q[0], Q[1], 0), at(f, Q[0], Q[1], proud), at(f, P[0], P[1], proud), eo, color);
    face(lit, at(f, p[0], p[1], 0), at(f, q[0], q[1], 0), at(f, q[0], q[1], proud), at(f, p[0], p[1], proud), eo.clone().negate(), color);
  }
  // label stops: short returns at the springing
  for (const k of [0, arc.length - 1]) {
    const p = arc[k]!;
    const s = p[0] < cu ? -1 : 1;
    const u0 = s < 0 ? p[0] - w - 0.12 : p[0];
    const u1 = s < 0 ? p[0] : p[0] + w + 0.12;
    ledge(lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, u0, u1, p[1] - 0.12, p[1], proud, color);
  }
}

/** Keeps openings inside the wall and apart from each other. */
function fit(ops: Opening[], len: number, y0: number, y1: number): Opening[] {
  const out: Opening[] = [];
  for (const o of ops.slice().sort((a, b) => a.u - b.u)) {
    if (o.u - o.w / 2 < 0.2 || o.u + o.w / 2 > len - 0.2 || o.y + o.h > y1 - 0.12 || o.y < y0 - 1e-3) continue;
    if (out.some((p) => Math.abs(p.u - o.u) < (p.w + o.w) / 2 + 0.12 && o.y < p.y + p.h + 0.12 && p.y < o.y + o.h + 0.12)) continue;
    out.push(o);
  }
  return out;
}

/**
 * Wall a->b, y0..y1, with real openings. Openings whose bottom is at y0 (doors, gates) are cut
 * as notches in the outline; the rest are holes. Returns the openings actually used.
 */
export function openWall(ctx: HeroContext, f: Frame, y0: number, y1: number, s: WallStyle, ops: Opening[], d: Dress): Opening[] {
  const used = fit(ops, f.len, y0, y1);
  const holes: UV[][] = [];
  const outer: UV[] = [[0, y0]];
  for (const o of used) {
    const pts = outline(o);
    if (o.y <= y0 + 1e-3) {
      const [bl, br, ...rest] = pts;
      outer.push(bl!, ...rest.reverse(), br!);
    } else holes.push(pts);
  }
  outer.push([f.len, y0], [f.len, y1], [0, y1]);
  const b = xz(f, f.len);
  ctx.geo.facePoly(f.ax, f.az, b[0], b[1], outer, holes, s, KIND.wall);
  for (const o of used) dressOpening(ctx.lit, f, o, d, ctx.seed);
  return used;
}

export type OpeningsFor = (f: Frame, ring: number, edge: number) => Opening[];

/** Every edge of every ring as an openWall, with collision (gaps left at gates). */
export function facadeRings(ctx: HeroContext, rings: Ring[], y0: number, y1: number, s: WallStyle, openings: OpeningsFor, d: Dress, gates: Gate[] = []): void {
  rings.forEach((r, ri) => {
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % r.length]!;
      const f = frame(a, b);
      if (f.len < 0.05) continue;
      openWall(ctx, f, y0, y1, s, f.len > 1.2 ? openings(f, ri, i) : [], d);
      for (const [t0, t1, gy] of edgePieces(a, b, gates)) {
        const p = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
        const q = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
        ctx.col.quad(p[0]!, p[1]!, q[0]!, q[1]!, Math.max(y0, gy), y1);
      }
    }
  });
}

/** Bay centres along a wall of length len, about `target` apart, `margin` clear of each end. */
export function bays(len: number, target: number, margin = 1.2): number[] {
  const n = Math.floor((len - 2 * margin) / target + 0.35);
  if (n < 1) return len > 2.6 ? [len / 2] : [];
  const sp = (len - 2 * margin) / n;
  return Array.from({ length: n }, (_, k) => margin + sp * (k + 0.5));
}

/** Plain wall style for hero walls: the shader's texture and colour, no painted windows. */
export const solid = (s: WallStyle): WallStyle => ({ ...s, flags: s.flags | BFLAG.noWindows });

/** Stepped buttress against a wall at u, with sloped weatherings. */
export function buttress(lit: LitBuilder, f: Frame, u: number, y0: number, y1: number, w: number, d: number, color: C3, cap: C3 = color): void {
  const ym = y0 + (y1 - y0) * 0.55;
  ledge(lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, u - w / 2, u + w / 2, y0, ym, d, color);
  slope(lit, f, u - w / 2, u + w / 2, ym, d, d * 0.55, 0.35, cap);
  ledge(lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, u - w / 2, u + w / 2, ym, y1 - 0.5, d * 0.55, color);
  slope(lit, f, u - w / 2, u + w / 2, y1 - 0.5, d * 0.55, 0, 0.5, cap);
}

/** A weathering: sloped top from depth d0 at y down... up to depth d1 at y + h. */
function slope(lit: LitBuilder, f: Frame, u0: number, u1: number, y: number, d0: number, d1: number, h: number, color: C3): void {
  const n = new THREE.Vector3(f.nx * h, d0 - d1, f.nz * h).normalize();
  face(lit, at(f, u0, y, d0), at(f, u1, y, d0), at(f, u1, y + h, d1), at(f, u0, y + h, d1), n, color);
  for (const [u, s] of [
    [u0, -1],
    [u1, 1],
  ] as const) {
    const t = T(f).multiplyScalar(s);
    const a = at(f, u, y, 0);
    const b = at(f, u, y, d0);
    const c = at(f, u, y + h, d1);
    const dd = at(f, u, y + h, 0);
    face(lit, a, b, c, dd, t, color);
  }
}

/** Square pinnacle: shaft + pyramid spike. */
export function pinnacle(lit: LitBuilder, x: number, z: number, y0: number, half: number, shaft: number, spike: number, color: C3, tip: C3 = color): void {
  lit.box(x - half, y0, z - half, x + half, y0 + shaft, z + half, color);
  const r = half * 1.15;
  lit.box(x - r, y0 + shaft, z - r, x + r, y0 + shaft + 0.12, z + r, color);
  lit.pyramid(
    [
      [x - half, z - half],
      [x + half, z - half],
      [x + half, z + half],
      [x - half, z + half],
    ],
    y0 + shaft + 0.12,
    x,
    z,
    y0 + shaft + 0.12 + spike,
    tip,
  );
}

/** Gabled dormer on a roof slope above wall frame f, centred at u, front `back` m behind the wall. */
export function dormer(ctx: HeroContext, f: Frame, u: number, y: number, w: number, h: number, gable: number, back: number, depth: number, win: Opening, wall: C3, roof: C3, d: Dress): void {
  const lit = ctx.lit;
  const ff = shifted(f, -back);
  const l = u - w / 2;
  const r = u + w / 2;
  const front: UV[] = [[l, y], [r, y], [r, y + h], [u, y + h + gable], [l, y + h]];
  const op = { ...win, u, y: y + Math.max(0.25, (h - win.h) * 0.4) };
  litFace(lit, ff, 0, front, [outline(op)], wall);
  dressOpening(lit, ff, op, d, ctx.seed);
  // cheeks back into the roof
  face(lit, at(ff, l, y), at(ff, l, y, -depth), at(ff, l, y + h, -depth), at(ff, l, y + h), T(f).negate(), wall);
  face(lit, at(ff, r, y), at(ff, r, y, -depth), at(ff, r, y + h, -depth), at(ff, r, y + h), T(f), wall);
  // little gable roof, a bit proud of the front
  const ov = 0.18;
  const ridgeY = y + h + gable;
  for (const s of [-1, 1]) {
    const e = s < 0 ? l - ov : r + ov;
    const eY = y + h - (gable * ov) / (w / 2);
    const n = new THREE.Vector3(f.tx * s * gable, w / 2, f.tz * s * gable).normalize();
    face(lit, at(ff, u, ridgeY, ov), at(ff, e, eY, ov), at(ff, e, eY, -depth), at(ff, u, ridgeY, -depth), n, roof);
  }
  // the barge boards' underside
  face(lit, at(ff, l - ov, y + h - 0.02, ov), at(ff, r + ov, y + h - 0.02, ov), at(ff, r + ov, y + h - 0.02, 0), at(ff, l - ov, y + h - 0.02, 0), new THREE.Vector3(0, -1, 0), wall);
}

/** Mansard: steep lower slope (rise1 over inset1), then a low hip to the top. Returns the break rings. */
export function mansard(ctx: HeroContext, rings: Ring[], eave: number, rise1: number, inset1: number, rise2: number, inset2: number, slate: C3, slateDark: C3): Ring[] {
  roofBand(ctx, rings, eave, eave + rise1, inset1, slate, slateDark);
  const simple = rings.map((r) => simplifyRing(r, 3, 0.12));
  const inner = simple.map((r) => insetRing(r, inset1));
  roofBand(ctx, inner, eave + rise1, eave + rise1 + rise2, inset2, slateDark, slateDark);
  return simple;
}

/** Cornice round the rings at y: a fascia, a projecting corona and a row of corbels under it. */
export function cornice(lit: LitBuilder, rings: Ring[], y: number, proud: number, color: C3, corbelEvery = 0.9): void {
  for (const r0 of rings) {
    const r = clean(r0);
    if (r.length < 3) continue;
    const nrm = edgeNormals(r);
    band(lit, r, nrm, -0.02, proud * 0.35, y - 0.6, y - 0.25, color, color, color.map((c) => c * 0.8));
    band(lit, r, nrm, -0.02, proud, y - 0.25, y, color, color, color.map((c) => c * 0.65));
    if (corbelEvery > 0)
      for (let i = 0; i < r.length; i++) {
        const f = frame(r[i]!, r[(i + 1) % r.length]!);
        const n = Math.floor(f.len / corbelEvery);
        for (let k = 1; k < n; k++) {
          const u = (f.len * k) / n;
          ledge(lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, u - 0.11, u + 0.11, y - 0.95, y - 0.6, proud * 0.6, color);
        }
      }
  }
}

/** Flight of steps descending from a wall: top at yTop, n risers, centred at u, w wide. */
export function steps(ctx: HeroContext, f: Frame, u: number, w: number, yTop: number, n: number, tread: number, color: C3, cheek?: C3): void {
  const rise = yTop / n;
  for (let k = 0; k < n; k++) {
    const top = yTop - k * rise;
    const o0 = k * tread;
    const g = shifted(f, o0);
    ledge(ctx.lit, g.ax, g.az, f.tx, f.tz, f.nx, f.nz, u - w / 2, u + w / 2, k === n - 1 ? -0.3 : top - rise, top, tread, color);
    const p = [xz(f, u - w / 2, o0), xz(f, u + w / 2, o0), xz(f, u + w / 2, o0 + tread), xz(f, u - w / 2, o0 + tread)] as [number, number][];
    for (let i = 0; i < 4; i++) ctx.col.quad(p[i]![0], p[i]![1], p[(i + 1) % 4]![0], p[(i + 1) % 4]![1], -0.3, top);
    ctx.col.cap([p], top);
  }
  if (cheek) {
    const run = n * tread;
    for (const s of [-1, 1]) {
      const uc = u + s * (w / 2 + 0.25);
      const g = shifted(f, 0);
      ledge(ctx.lit, g.ax, g.az, f.tx, f.tz, f.nx, f.nz, uc - 0.25, uc + 0.25, -0.3, yTop + 0.75, run * 0.45, cheek);
      ledge(ctx.lit, g.ax, g.az, f.tx, f.tz, f.nx, f.nz, uc - 0.25, uc + 0.25, -0.3, yTop * 0.45 + 0.6, run + 0.1, cheek);
      const a = xz(f, uc - 0.25);
      const b = xz(f, uc + 0.25);
      const c = xz(f, uc + 0.25, run);
      const dd = xz(f, uc - 0.25, run);
      ctx.col.quad(a[0], a[1], dd[0], dd[1], 0, yTop + 0.75);
      ctx.col.quad(b[0], b[1], c[0], c[1], 0, yTop + 0.75);
    }
  }
}

/** Solid of revolution with `sides` facets: profile [(radius, y)] from bottom to top. */
export function lathe(lit: LitBuilder, x: number, z: number, profile: UV[], sides: number, color: C3, rot = 0): void {
  for (let i = 0; i + 1 < profile.length; i++) {
    const [r0, y0] = profile[i]!;
    const [r1, y1] = profile[i + 1]!;
    for (let k = 0; k < sides; k++) {
      const a0 = rot + (k / sides) * Math.PI * 2;
      const a1 = rot + ((k + 1) / sides) * Math.PI * 2;
      const am = (a0 + a1) / 2;
      const P = (r: number, y: number, a: number) => new THREE.Vector3(x + Math.cos(a) * r, y, z + Math.sin(a) * r);
      const n = new THREE.Vector3(Math.cos(am) * (y1 - y0), r0 - r1, Math.sin(am) * (y1 - y0));
      if (n.lengthSq() < 1e-10) continue;
      n.normalize();
      if (r0 < 1e-4) triN(lit, P(0, y0, am), P(r1, y1, a0), P(r1, y1, a1), n, color);
      else if (r1 < 1e-4) triN(lit, P(r0, y0, a0), P(r0, y0, a1), P(0, y1, am), n, color);
      else face(lit, P(r0, y0, a0), P(r0, y0, a1), P(r1, y1, a1), P(r1, y1, a0), n, color);
    }
  }
}

function triN(lit: LitBuilder, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, n: THREE.Vector3, color: C3): void {
  const x = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  if (x.dot(n) >= 0) lit.tri(a, b, c, color);
  else lit.tri(a, c, b, color);
}

/** Regular polygon ring (positive orientation) of radius r (to the corners) around (x, z). */
export function polygon(x: number, z: number, r: number, sides: number, rot = 0): Ring {
  const out: Ring = [];
  for (let k = 0; k < sides; k++) {
    const a = rot + (k / sides) * Math.PI * 2;
    out.push([x + Math.cos(a) * r, z + Math.sin(a) * r]);
  }
  return out;
}

/** Square ring (positive orientation) of half-size h around (x, z), turned by rot (radians). */
export function square(x: number, z: number, hx: number, hz = hx, rot = 0): Ring {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const P = (u: number, v: number): [number, number] => [x + u * c - v * s, z + u * s + v * c];
  return [P(-hx, -hz), P(hx, -hz), P(hx, hz), P(-hx, hz)];
}

/** Battlements along a ring: a parapet wall with merlons, on top of y. */
export function battlements(lit: LitBuilder, ring: Ring, y: number, h: number, merlon: number, color: C3, cap: C3 = color): void {
  const r = clean(ring);
  const nrm = edgeNormals(r);
  band(lit, r, nrm, -0.35, 0.12, y, y + h * 0.45, color, cap, color);
  for (let i = 0; i < r.length; i++) {
    const f = frame(r[i]!, r[(i + 1) % r.length]!);
    const n = Math.max(2, Math.round(f.len / (merlon * 2)));
    for (let k = 0; k < n; k++) {
      const u = ((k + 0.25) / n) * f.len;
      const g = shifted(f, -0.35);
      ledge(lit, g.ax, g.az, f.tx, f.tz, f.nx, f.nz, u, u + f.len / n / 2, y + h * 0.45, y + h, 0.47, color);
    }
  }
}
