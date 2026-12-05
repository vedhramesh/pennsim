// Landmarks modelled from photographs (Wikimedia Commons, see DECISIONS) on top of the real city
// footprints and LiDAR heights: College Hall and Claudia Cohen (Logan) Hall, Houston Hall, Irvine
// Auditorium, the Fisher Fine Arts Library, and the Quad's War Memorial Tower. What the photos
// show (window shapes and rhythm, buttresses, porches, gables, mansards, towers, domes) is built
// as geometry; spacing along each wall comes from the footprint, so bay counts are approximate.
import * as THREE from 'three';
import type { WallStyle } from '../world/GeoBuilder';
import { band, clean, edgeNormals, ledge } from '../world/buildingDetail';
import {
  archHood,
  at,
  battlements,
  bays,
  buttress,
  cornice,
  dormer,
  dressOpening,
  facadeRings,
  frame,
  lathe,
  litFace,
  mansard,
  openWall,
  outline,
  pinnacle,
  polygon,
  shifted,
  solid,
  steps,
  xz,
  type Dress,
  type Frame,
  type Opening,
  type Shape,
  type UV,
} from './arch';
import { rawHeightAt } from '../world/terrain';
import { registerHero } from './index';
import { COL, centroid, closestOnRing, insetRing, pointInRing, ringsOf, roofBand, simplifyRing, style, stringCourse, type Ring } from './kit';
import type { HeroContext } from './types';

type C3 = number[];

/** Wall edge of `outer` nearest (x, z): its frame and the distance along it. */
function edgeNear(outer: Ring, x: number, z: number): { f: Frame; u: number; edge: number } {
  const c = closestOnRing(outer, x, z);
  const a = outer[c.edge]!;
  const f = frame(a, outer[(c.edge + 1) % outer.length]!);
  return { f, u: Math.hypot(c.p[0] - a[0], c.p[1] - a[1]), edge: c.edge };
}

/**
 * The front wall: of the edges facing (dx, dz), the one nearest `hint` (u = the hint's projection),
 * or without a hint the longest (u = its middle).
 */
function frontEdge(outer: Ring, dx: number, dz: number, hint?: [number, number]): { f: Frame; u: number; edge: number } {
  let best: { f: Frame; u: number; edge: number; s: number } | null = null;
  for (let i = 0; i < outer.length; i++) {
    const f = frame(outer[i]!, outer[(i + 1) % outer.length]!);
    if (f.len < 3 || f.nx * dx + f.nz * dz < 0.8) continue;
    let u = f.len / 2;
    let s = -f.len;
    if (hint) {
      u = Math.min(Math.max((hint[0] - f.ax) * f.tx + (hint[1] - f.az) * f.tz, 0), f.len);
      s = Math.hypot(f.ax + f.tx * u - hint[0], f.az + f.tz * u - hint[1]);
    }
    if (!best || s < best.s) best = { f, u: Math.min(Math.max(u, 1.5), f.len - 1.5), edge: i, s };
  }
  if (best) return best;
  const [cx, cz] = centroid(outer);
  const c = edgeNear(outer, cx + dx * 1000, cz + dz * 1000);
  return { ...c, u: Math.min(Math.max(c.u, 1.5), c.f.len - 1.5) };
}

interface Row {
  y: number;
  h: number;
  w: number;
  shape: Shape;
  /** gap between a pair of windows (omit for one per bay) */
  pair?: number;
  lights?: number;
  transom?: number;
  hood?: boolean;
  sill?: boolean;
  surround?: boolean;
  depth?: number;
}

/** Windows in every bay, per row. `skip(u)` leaves a bay empty (porch, door, tower). */
function rowsFor(f: Frame, bayW: number, rows: Row[], skip?: (u: number) => boolean): Opening[] {
  const out: Opening[] = [];
  for (const u of bays(f.len, bayW)) {
    if (skip?.(u)) continue;
    for (const r of rows) {
      const base = { y: r.y, w: r.w, h: r.h, shape: r.shape, lights: r.lights, transom: r.transom, hood: r.hood, sill: r.sill, surround: r.surround, depth: r.depth };
      if (r.pair !== undefined && f.len > 2 * r.w + r.pair + 0.8) for (const s of [-1, 1]) out.push({ ...base, u: u + s * (r.w / 2 + r.pair / 2) });
      else out.push({ ...base, u });
    }
  }
  return out;
}

/** Buttresses between bays on every edge long enough to have two. */
function buttresses(ctx: HeroContext, rings: Ring[], bayW: number, y0: number, y1: number, w: number, d: number, color: C3, cap: C3, skip?: (x: number, z: number) => boolean): void {
  for (const r of rings)
    for (let i = 0; i < r.length; i++) {
      const f = frame(r[i]!, r[(i + 1) % r.length]!);
      const b = bays(f.len, bayW);
      if (b.length < 2) continue;
      for (let k = 0; k + 1 < b.length; k++) {
        const u = (b[k]! + b[k + 1]!) / 2;
        const p = xz(f, u);
        if (skip?.(p[0], p[1])) continue;
        buttress(ctx.lit, f, u, y0, y1, w, d, color, cap);
      }
    }
}

function chimneyStacks(ctx: HeroContext, ring: Ring, from: number, to: number, n: number, color: C3, cap: C3 = COL.stoneDark): void {
  const inner = insetRing(simplifyRing(ring, 3, 0.12), 2.5);
  for (let k = 0; k < n; k++) {
    const p = inner[Math.floor(((k + 0.5) / n) * inner.length)]!;
    if (!pointInRing(p, ring)) continue;
    ctx.lit.box(p[0] - 0.65, from, p[1] - 0.45, p[0] + 0.65, to, p[1] + 0.45, color);
    ctx.lit.box(p[0] - 0.8, to, p[1] - 0.6, p[0] + 0.8, to + 0.3, p[1] + 0.6, cap);
  }
}

/** Dormers along the long edges of a (simplified) roof ring. */
function dormers(ctx: HeroContext, ring: Ring, every: number, y: number, w: number, h: number, gable: number, win: Opening, wall: C3, roof: C3, d: Dress, skip?: (x: number, z: number) => boolean): void {
  const r = simplifyRing(ring, 3, 0.12);
  for (let i = 0; i < r.length; i++) {
    const f = frame(r[i]!, r[(i + 1) % r.length]!);
    if (f.len < every * 1.5) continue;
    for (const u of bays(f.len, every, 2.4)) {
      const p = xz(f, u);
      if (skip?.(p[0], p[1])) continue;
      dormer(ctx, f, u, y, w, h, gable, 0.1, 2.2, win, wall, roof, d);
    }
  }
}

/**
 * Entrance porch standing out from a wall: front with an arch over the top of a flight of steps,
 * a steep gable, solid sides, a ceiling, corner piers. The steps run out from its front.
 */
function porch(ctx: HeroContext, f: Frame, u: number, o: { w: number; d: number; wall: number; gable: number; floor: number; arch: Shape; archW: number; archH: number; color: C3; roof: C3; dress: Dress; steps: number; tread: number; stepColor: C3; pinnacles?: C3 }): void {
  const lit = ctx.lit;
  const l = u - o.w / 2;
  const r = u + o.w / 2;
  const front = shifted(f, o.d);
  const archOp: Opening = { u, y: o.floor, w: o.archW, h: o.archH, shape: o.arch, kind: 'void', depth: 0.6 };
  const pent: UV[] = [[l, 0], [r, 0], [r, o.wall], [u, o.wall + o.gable], [l, o.wall]];
  litFace(lit, front, 0, pent, [outline(archOp)], o.color);
  dressOpening(lit, front, archOp, o.dress);
  // the arch's back: the same face again, inside, so the reveal closes
  litFace(lit, shifted(f, o.d - 0.6), 0, [[l, o.floor], [r, o.floor], [r, o.wall - 0.3], [l, o.wall - 0.3]], [outline(archOp)], o.color, new THREE.Vector3(-f.nx, 0, -f.nz));
  // sides (outside and inside faces) and ceiling
  const quadN = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, dd: THREE.Vector3, n: THREE.Vector3, col: C3) => {
    const x = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (x.dot(n) >= 0) lit.quad(a, b, c, dd, col);
    else lit.quad(a, dd, c, b, col);
  };
  for (const s of [-1, 1]) {
    const uu = s < 0 ? l : r;
    const tn = new THREE.Vector3(f.tx * s, 0, f.tz * s);
    const P = (oo: number, y: number) => at(f, uu, y, oo);
    quadN(P(0, 0), P(o.d, 0), P(o.d, o.wall), P(0, o.wall), tn, o.color);
    const ui = uu - s * 0.4;
    const I = (oo: number, y: number) => at(f, ui, y, oo);
    quadN(I(0, o.floor), I(o.d - 0.6, o.floor), I(o.d - 0.6, o.wall - 0.3), I(0, o.wall - 0.3), tn.clone().negate(), o.color);
    const a = xz(f, uu);
    const b = xz(f, uu, o.d);
    ctx.col.quad(a[0], a[1], b[0], b[1], 0, o.wall);
  }
  quadN(at(f, l + 0.4, o.wall - 0.3, 0), at(f, r - 0.4, o.wall - 0.3, 0), at(f, r - 0.4, o.wall - 0.3, o.d - 0.6), at(f, l + 0.4, o.wall - 0.3, o.d - 0.6), new THREE.Vector3(0, -1, 0), o.color.map((v) => v * 0.7));
  // floor of the porch (walkable) at the top of the steps
  ledge(lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, l + 0.4, r - 0.4, -0.3, o.floor, o.d, o.stepColor);
  const fp = [xz(f, l + 0.4), xz(f, r - 0.4), xz(f, r - 0.4, o.d), xz(f, l + 0.4, o.d)] as [number, number][];
  ctx.col.cap([fp], o.floor);
  for (let i = 0; i < 4; i++) ctx.col.quad(fp[i]![0], fp[i]![1], fp[(i + 1) % 4]![0], fp[(i + 1) % 4]![1], -0.3, o.floor);
  // gable roof
  const ridge = o.wall + o.gable;
  const ov = 0.25;
  for (const s of [-1, 1]) {
    const e = s < 0 ? l - ov : r + ov;
    const eY = o.wall - (o.gable * ov) / (o.w / 2);
    const n = new THREE.Vector3(f.tx * s * o.gable, o.w / 2, f.tz * s * o.gable).normalize();
    const A = at(f, u, ridge, o.d + ov);
    const B = at(f, e, eY, o.d + ov);
    const C = at(f, e, eY, -0.5);
    const D = at(f, u, ridge, -0.5);
    const x = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(C, A));
    if (x.dot(n) >= 0) lit.quad(A, B, C, D, o.roof);
    else lit.quad(A, D, C, B, o.roof);
  }
  // corner piers, pinnacles
  for (const uu of [l, r]) ledge(lit, front.ax, front.az, f.tx, f.tz, f.nx, f.nz, uu - 0.35, uu + 0.35, 0, o.wall + 0.2, 0.25, o.color);
  if (o.pinnacles)
    for (const uu of [l, r]) {
      const p = xz(f, uu, o.d + 0.1);
      pinnacle(lit, p[0], p[1], o.wall + 0.2, 0.3, 1.6, 1.4, o.pinnacles);
    }
  steps(ctx, front, u, o.archW + 0.2, o.floor, o.steps, o.tread, o.stepColor, o.color);
}

/** Is (x, z) within r of p? */
const near = (p: [number, number], r: number) => (x: number, z: number) => Math.hypot(x - p[0], z - p[1]) < r;

// ------------------------------------------------------------------ College Hall (Thomas Richards, 1872)
// Photos: green serpentine; rough basement with segmental windows; tall square-headed windows, then
// two storeys of paired pointed windows with hood moulds, dark red frames; stepped buttresses;
// corbelled cornice; slate mansard with gabled dormers; the north front's centre has a Gothic porch
// over a flight of steps, a big pointed window above it, a stone gable and red pinnacles.
const SERP: C3 = COL.serpentine;
const SERP_DARK: C3 = [0.4, 0.45, 0.36];
const SERP_TRIM: C3 = [0.66, 0.67, 0.58];
const RED_FRAME: C3 = [0.42, 0.16, 0.12];
const RED_TRIM: C3 = [0.58, 0.27, 0.19];

function richards(ctx: HeroContext, eave: number, rows: Row[], bayW: number, front: { dx: number; dz: number; hint?: [number, number] } | null, opts: { porch: boolean; mansardRise: number; door?: boolean }): void {
  const rings = ringsOf(ctx);
  const outer = rings[0]!;
  const part = ctx.parts[0]!;
  const s: WallStyle = { ...solid(style(ctx, part, 'stone', 4.4, eave)), tint: 0x8f9a78 };
  const dress: Dress = { reveal: SERP_DARK, trim: SERP_TRIM, frame: RED_FRAME, door: [0.34, 0.16, 0.1] };
  const fr = front ? frontEdge(outer, front.dx, front.dz, front.hint) : null;
  const fp = fr ? xz(fr.f, fr.u) : ([1e9, 1e9] as [number, number]);
  const centre = near(fp, 4.6);
  facadeRings(
    ctx,
    rings,
    0,
    eave,
    s,
    (f, ri, ei) => {
      const isFront = fr && ri === 0 && ei === fr.edge;
      const ops = rowsFor(f, bayW, rows, (u) => !!isFront && Math.abs(u - fr!.u) < 3.4);
      if (isFront && fr) {
        // the door at the top of the porch steps, the big window over it
        if (opts.porch || opts.door) ops.push({ u: fr.u, y: opts.porch ? 2.0 : 0, w: 1.8, h: 3.3, shape: 'pointed', kind: 'door', depth: 0.45, hood: !opts.porch });
        ops.push({ u: fr.u, y: rows[2]!.y, w: 2.6, h: rows[2]!.h + 1.4, shape: 'pointed', lights: 3, transom: 0.55, hood: true, sill: true });
      }
      return ops;
    },
    dress,
  );
  buttresses(ctx, rings, bayW, 1.9, eave - 1, 0.7, 0.5, SERP, SERP_TRIM, centre);
  // water table over the basement, cornice
  for (const r0 of rings) {
    const r = clean(r0);
    band(ctx.lit, r, edgeNormals(r), -0.02, 0.12, 1.85, 2.05, SERP_TRIM, SERP_TRIM, SERP_DARK);
  }
  cornice(ctx.lit, rings, eave, 0.45, SERP_TRIM);
  ctx.col.cap(rings, eave);
  mansard(ctx, rings, eave, opts.mansardRise, 1.5, 1.4, 6, COL.slate, COL.slateDark);
  dormers(ctx, outer, bayW, eave + 0.2, 1.6, 2.4, 1.1, { u: 0, y: 0, w: 0.75, h: 1.45, shape: 'pointed', hood: false }, SERP, COL.slate, { ...dress, trim: RED_TRIM }, (x, z) => centre(x, z) || Math.hypot(x - fp[0], z - fp[1]) < 5.5);
  chimneyStacks(ctx, outer, eave - 2, eave + opts.mansardRise + 3.2, 4, SERP, SERP_TRIM);
  if (!fr) return;
  const f = fr.f;
  // centre gable over the front and the red pinnacles either side of it
  const pw = Math.min(5.6, f.len - 0.3);
  dormer(ctx, f, fr.u, eave - 0.4, pw, 3.6, 3.0, -0.25, 3.2, { u: 0, y: 0, w: Math.min(1.9, pw * 0.45), h: 2.4, shape: 'pointed', lights: 2, hood: true }, SERP, COL.slate, dress);
  for (const s2 of [-1, 1]) {
    const p = xz(f, fr.u + (s2 * (pw + 0.5)) / 2, 0.1);
    pinnacle(ctx.lit, p[0], p[1], eave - 0.8, 0.55, 5.6, 2.6, RED_TRIM, RED_TRIM);
  }
  if (opts.porch)
    porch(ctx, f, fr.u, { w: 5.4, d: 2.6, wall: 8.2, gable: 3.6, floor: 2.0, arch: 'pointed', archW: 2.6, archH: 4.9, color: SERP_TRIM, roof: COL.slate, dress, steps: 12, tread: 0.3, stepColor: [0.62, 0.62, 0.58], pinnacles: SERP_TRIM });
}

registerHero('college-hall', (ctx) => {
  richards(
    ctx,
    15.6,
    [
      { y: 0.55, h: 1.0, w: 1.05, shape: 'segment', pair: 0.55, depth: 0.25 },
      { y: 2.75, h: 3.0, w: 1.1, shape: 'rect', pair: 0.55, transom: 0.72, sill: true },
      { y: 7.0, h: 3.4, w: 1.1, shape: 'pointed', pair: 0.55, hood: true, sill: true, lights: 2 },
      { y: 11.5, h: 2.9, w: 1.0, shape: 'pointed', pair: 0.55, hood: true, sill: true },
    ],
    4.6,
    { dx: 0, dz: -1, hint: [0.6, -25] },
    { porch: true, mansardRise: 5.4 },
  );
});

// Claudia Cohen (formerly Logan) Hall, Richards 1874: the same green serpentine and mansard as College
// Hall, four storeys over the basement; its entrance faces College Hall across the walk.
registerHero('cohen-hall', (ctx) => {
  richards(
    ctx,
    17.4,
    [
      { y: 0.55, h: 0.95, w: 1.05, shape: 'segment', pair: 0.5, depth: 0.25 },
      { y: 2.6, h: 2.7, w: 1.05, shape: 'rect', pair: 0.5, transom: 0.72, sill: true },
      { y: 6.6, h: 2.6, w: 1.05, shape: 'segment', pair: 0.5, sill: true, hood: true },
      { y: 10.4, h: 2.6, w: 1.05, shape: 'segment', pair: 0.5, sill: true, hood: true },
      { y: 14.0, h: 2.3, w: 1.0, shape: 'pointed', pair: 0.5, sill: true, hood: true },
    ],
    4.4,
    { dx: 1, dz: 0 },
    { porch: false, door: true, mansardRise: 5.0 },
  );
});

// ------------------------------------------------------------------ Houston Hall (1896)
// Photos: grey schist with limestone trim, Tudor Gothic: mullioned and transomed square windows in
// stone surrounds, a steep slate roof, two steep cross gables on the Spruce Street front, a broad
// flight of steps. Vedh's photo of the Spruce Street front (round 42): the entrance bay in the
// middle (the footprint's little canted bay) with a Tudor-arched oak double door with leaded
// lights and a lantern either side, a four-light window over it, and a curved parapet gable with
// a small window, ball finials and the Penn flag on a pole; the gabled wings either side with
// quoined corners and a two-storey canted bay window on their inner faces; between the wings a
// terrace on a rubble stone wall with a balustrade of fat turned balusters, and the steps up to it
// split by an iron handrail; slate dormers and two stone chimneys. Not measured: the terrace's
// depth and height, the bays' size.
registerHero('houston-hall', (ctx) => {
  const rings = ringsOf(ctx);
  const outer = rings[0]!;
  const part = ctx.parts[0]!;
  const eave = 9.6;
  const s: WallStyle = { ...solid(style(ctx, part, 'stone', 4.2, eave)), tint: 0x8c8a82 };
  const grey: C3 = [0.55, 0.54, 0.5];
  const rubble: C3 = [0.45, 0.44, 0.41];
  const lime: C3 = [0.8, 0.78, 0.71];
  const pave: C3 = [0.63, 0.62, 0.59];
  const dress: Dress = { reveal: [0.47, 0.46, 0.43], trim: lime, frame: [0.85, 0.84, 0.8], door: [0.47, 0.27, 0.12] };
  // the entrance bay: the south-facing edge nearest the middle of the Spruce front
  const fr = frontEdge(outer, 0, 1, entranceBay(outer) ?? centreFront(outer));
  const f = fr.f;
  const uC = f.len / 2;
  // the terrace (and the door sill) stands 1.25 m over the pavement at the foot of the steps
  const foot = xz(f, uC, 2.4 + 7 * 0.34 + 0.5);
  const G = rawHeightAt(foot[0], foot[1]) - ctx.base;
  const T = G + 1.25;
  const rows: Row[] = [
    { y: T + 0.8, h: 2.5, w: 2.3, shape: 'rect', lights: 4, transom: 0.64, surround: true, sill: true },
    { y: 6.0, h: 2.2, w: 2.3, shape: 'rect', lights: 4, transom: 0.7, surround: true, sill: true },
  ];
  const door: Opening = { u: uC, y: T, w: 2.0, h: 3.0, shape: 'tudor', kind: 'door', depth: 0.45, surround: true, hood: true, lights: 2 };
  const over: Opening = { u: uC, y: 5.4, w: Math.min(2.8, f.len - 0.6), h: 2.4, shape: 'rect', lights: 4, transom: 0.62, surround: true, sill: true };
  facadeRings(
    ctx,
    rings,
    0,
    eave,
    s,
    (g, ri, ei) => (ri === 0 && ei === fr.edge ? [door, over] : rowsFor(g, 4.6, rows)),
    dress,
  );
  ctx.col.cap(rings, eave);
  roofBand(ctx, rings, eave, eave + 6.2, 5.6, COL.slate, COL.slateDark);
  for (const r0 of rings) {
    const r = clean(r0);
    band(ctx.lit, r, edgeNormals(r), -0.02, 0.14, eave - 0.35, eave, lime, lime, grey);
  }
  // quoins: long and short stones up the corners of the front's walls
  for (let i = 0; i < outer.length; i++) {
    const g = frame(outer[i]!, outer[(i + 1) % outer.length]!);
    if (g.nz < 0.5 || g.len < 2) continue;
    for (let k = 0; (k + 1) * 0.34 < eave; k++) {
      const L = k % 2 ? 0.32 : 0.6;
      const y = k * 0.34;
      ledge(ctx.lit, g.ax, g.az, g.tx, g.tz, g.nx, g.nz, 0, Math.min(L, g.len / 2), y + 0.02, y + 0.32, 0.04, lime, 5);
      ledge(ctx.lit, g.ax, g.az, g.tx, g.tz, g.nx, g.nz, g.len - Math.min(L, g.len / 2), g.len, y + 0.02, y + 0.32, 0.04, lime, 5);
    }
  }
  // the wings: the nearest long south-facing wall each side of the entrance, with their gables
  const fc = xz(f, uC);
  for (const s2 of [-1, 1]) {
    let best: { g: Frame; d: number } | null = null;
    for (let i = 0; i < outer.length; i++) {
      if (i === fr.edge) continue;
      const g = frame(outer[i]!, outer[(i + 1) % outer.length]!);
      if (g.len < 9 || g.nz < 0.8) continue;
      const m = xz(g, g.len / 2);
      const along = (m[0] - fc[0]) * f.tx + (m[1] - fc[1]) * f.tz;
      if (along * s2 < 6 || Math.abs(along) > 40) continue;
      if (!best || Math.abs(along) < best.d) best = { g, d: Math.abs(along) };
    }
    if (best) crossGable(ctx, best.g, best.g.len / 2, Math.min(12, best.g.len - 1), eave, 6.6, 10, grey, COL.slate, dress, lime);
  }
  // the wings' inner faces: the first wall square to the entrance either way along the front
  const innerFace = (dir: 1 | -1): { g: Frame; u: number } | null => {
    for (let k = 1; k < 8; k++) {
      const i = (((dir > 0 ? fr.edge - k : fr.edge + k) % outer.length) + outer.length) % outer.length;
      const g = frame(outer[i]!, outer[(i + 1) % outer.length]!);
      if (g.len < 1.8) continue;
      // faces along the front, toward the entrance
      if ((g.nx * f.tx + g.nz * f.tz) * dir > 0.8) {
        const m = xz(g, g.len / 2);
        return { g, u: (m[0] - f.ax) * f.tx + (m[1] - f.az) * f.tz };
      }
    }
    return null;
  };
  const faceL = innerFace(-1);
  const faceR = innerFace(1);
  // (u runs along the entrance bay's wall, which way round depends on the ring)
  const uL = Math.min(faceL?.u ?? uC - 6, faceR?.u ?? uC + 6) + 0.05;
  const uR = Math.max(faceL?.u ?? uC - 6, faceR?.u ?? uC + 6) - 0.05;
  // two-storey canted bay windows on the wings' inner faces
  for (const fcw of [faceL, faceR]) {
    if (!fcw) continue;
    const g = fcw.g;
    const w = Math.min(2.4, g.len - 0.4);
    const u0 = g.len / 2 - w / 2;
    const u1 = g.len / 2 + w / 2;
    const p = 0.75;
    const q = 0.45;
    const P = (u: number, o: number): [number, number] => xz(g, u, o);
    const facets: [[number, number], [number, number]][] = [
      [P(u0, 0), P(u0 + q, p)],
      [P(u0 + q, p), P(u1 - q, p)],
      [P(u1 - q, p), P(u1, 0)],
    ];
    for (const [a2, b2] of facets) {
      const h = frame(a2, b2);
      const glassW = Math.max(0.3, h.len - 0.34);
      const wins: Opening[] = [T + 0.8, 6.0].map((y) => ({ u: h.len / 2, y, w: glassW, h: 2.2, shape: 'rect' as Shape, lights: h.len > 1.2 ? 2 : 1, transom: 0.65, surround: false, sill: false }));
      litFace(ctx.lit, h, 0, [[0, T], [h.len, T], [h.len, eave - 0.7], [0, eave - 0.7]], wins.map(outline), grey);
      for (const o of wins) dressOpening(ctx.lit, h, o, dress);
      // stone mullion posts at the angles, a string course between the storeys
      ledge(ctx.lit, h.ax, h.az, h.tx, h.tz, h.nx, h.nz, -0.06, 0.12, T, eave - 0.7, 0.05, lime);
      ledge(ctx.lit, h.ax, h.az, h.tx, h.tz, h.nx, h.nz, -0.02, h.len + 0.02, 4.9, 5.25, 0.06, lime);
    }
    // its roof: a stone cap
    ctx.lit.prism([P(u0, 0), P(u0 + q, p + 0.08), P(u1 - q, p + 0.08), P(u1, 0)], eave - 0.7, eave - 0.45, lime);
    ctx.col.quad(...P(u0, 0), ...P(u0 + q, p), T, eave - 0.7);
    ctx.col.quad(...P(u0 + q, p), ...P(u1 - q, p), T, eave - 0.7);
    ctx.col.quad(...P(u1 - q, p), ...P(u1, 0), T, eave - 0.7);
  }
  // the terrace between the wings, 2.4 m out past the entrance, on a rubble wall
  const D = 2.4;
  const back = -3.5;
  const corner = (u: number, o: number) => xz(f, u, o);
  const ter: [number, number][] = [corner(uL, back), corner(uR, back), corner(uR, D), corner(uL, D)];
  ctx.lit.cap(ter, T, pave);
  ctx.col.cap([ter], T);
  const front = shifted(f, D);
  const ws = 4.4; // the steps' width
  litFace(ctx.lit, front, 0, [[uL, G - 0.6], [uR, G - 0.6], [uR, T], [uL, T]], [], rubble);
  ctx.col.quad(...corner(uL, D), ...corner(uR, D), G - 0.6, T);
  for (const u of [uL, uR]) {
    // the terrace's ends, where they stand out past the wings (drawn both ways round)
    const a2 = corner(u, D);
    const b2 = corner(u, back);
    for (const g of [frame(b2, a2), frame(a2, b2)]) litFace(ctx.lit, g, 0, [[0, G - 0.6], [g.len, G - 0.6], [g.len, T], [0, T]], [], rubble);
    ctx.col.quad(a2[0], a2[1], b2[0], b2[1], G - 0.6, T);
  }
  // the balustrade along the front (a gap for the steps), with piers and ball finials
  const runs: [number, number][] = [
    [uL + 0.3, uC - ws / 2 - 0.3],
    [uC + ws / 2 + 0.3, uR - 0.3],
  ];
  // (the balustrade's centre line 0.25 m in from the terrace's edge: nowhere to stand outside it)
  const bal = shifted(f, D - 0.25);
  const plinth = shifted(f, D - 0.43);
  const coping = shifted(f, D - 0.46);
  for (const [u0, u1] of runs) {
    if (u1 - u0 < 0.6) continue;
    ledge(ctx.lit, plinth.ax, plinth.az, f.tx, f.tz, f.nx, f.nz, u0, u1, T, T + 0.2, 0.36, lime);
    const n = Math.max(1, Math.floor((u1 - u0) / 0.32));
    for (let k = 0; k < n; k++) {
      const u = u0 + ((u1 - u0) * (k + 0.5)) / n;
      const c = xz(bal, u, 0);
      lathe(ctx.lit, c[0], c[1], [[0.07, T + 0.2], [0.11, T + 0.3], [0.13, T + 0.45], [0.09, T + 0.62], [0.06, T + 0.72], [0.09, T + 0.8], [0.09, T + 0.82]], 6, lime);
    }
    ledge(ctx.lit, coping.ax, coping.az, f.tx, f.tz, f.nx, f.nz, u0 - 0.02, u1 + 0.02, T + 0.82, T + 0.98, 0.42, lime);
    const a2 = xz(bal, u0, 0);
    const b2 = xz(bal, u1, 0);
    ctx.col.quad(a2[0], a2[1], b2[0], b2[1], T, T + 1.0);
  }
  for (const u of [uL + 0.05, uC - ws / 2 - 0.3, uC + ws / 2 + 0.3, uR - 0.05]) {
    const c = xz(bal, u, 0);
    ctx.lit.box(c[0] - 0.27, T, c[1] - 0.27, c[0] + 0.27, T + 1.1, c[1] + 0.27, lime, 0, -Math.atan2(f.tz, f.tx), c[0], c[1]);
    ctx.lit.box(c[0] - 0.32, T + 1.1, c[1] - 0.32, c[0] + 0.32, T + 1.2, c[1] + 0.32, lime, 0, -Math.atan2(f.tz, f.tx), c[0], c[1]);
    lathe(ctx.lit, c[0], c[1], [[0.12, T + 1.2], [0.22, T + 1.34], [0.27, T + 1.52], [0.22, T + 1.7], [0.1, T + 1.8], [0.01, T + 1.82]], 8, lime);
    ctx.col.post(c[0], c[1], 0.3, T + 1.2, 4, 0);
  }
  // the steps down to the street, and the iron handrail up their middle
  const nSt = 7;
  const rise = (T - G) / nSt;
  for (let k = 0; k < nSt; k++) {
    const top = T - k * rise;
    const g = shifted(front, k * 0.34);
    // the lowest steps splay out a little wider
    const w = ws + Math.max(0, k - 3) * 0.5;
    ledge(ctx.lit, g.ax, g.az, f.tx, f.tz, f.nx, f.nz, uC - w / 2, uC + w / 2, k === nSt - 1 ? G - 0.4 : top - rise, top, 0.34, pave);
    const p = [xz(front, uC - w / 2, k * 0.34), xz(front, uC + w / 2, k * 0.34), xz(front, uC + w / 2, (k + 1) * 0.34), xz(front, uC - w / 2, (k + 1) * 0.34)];
    for (let i = 0; i < 4; i++) ctx.col.quad(p[i]![0], p[i]![1], p[(i + 1) % 4]![0], p[(i + 1) % 4]![1], G - 0.4, top);
    ctx.col.cap([p], top);
  }
  const run = nSt * 0.34;
  const railA = at(f, uC, T + 0.95, D - 0.3);
  const railB = at(f, uC, G + rise + 0.95, D + run - 0.2);
  bar(ctx, railA, railB, 0.03, COL.iron);
  for (const [o, y] of [[D - 0.3, T], [D + run - 0.2, G + rise], [D + run / 2 - 0.25, (T + G) / 2]] as const) bar(ctx, at(f, uC, y, o), at(f, uC, y + 0.97, o), 0.025, COL.iron);
  // lanterns either side of the door
  for (const s2 of [-1, 1]) {
    const p = xz(f, uC + s2 * 1.65, 0.2);
    ctx.lit.box(p[0] - 0.14, T + 2.25, p[1] - 0.14, p[0] + 0.14, T + 2.75, p[1] + 0.14, [1, 0.82, 0.5], 1);
    ctx.lit.box(p[0] - 0.17, T + 2.75, p[1] - 0.17, p[0] + 0.17, T + 2.85, p[1] + 0.17, COL.iron);
    ctx.lit.box(p[0] - 0.05, T + 2.1, p[1] - 0.05, p[0] + 0.05, T + 2.25, p[1] + 0.05, COL.iron);
  }
  // the curved parapet gable over the entrance bay: a small window, ball finials, the flag
  const cb = shifted(f, 0.02);
  const top: UV[] = [];
  const hw = f.len / 2 + 0.3;
  for (let k = 0; k <= 10; k++) {
    const a = (Math.PI * k) / 10;
    top.push([uC + hw * Math.cos(a), eave + 0.9 + 1.9 * Math.sin(a)]);
  }
  const small: Opening = { u: uC, y: eave + 0.9, w: 1.2, h: 0.9, shape: 'rect', lights: 2, surround: true };
  litFace(ctx.lit, cb, 0, [[uC - hw, eave - 0.4], [uC + hw, eave - 0.4], [uC + hw, eave + 0.9], ...top.slice(1, -1), [uC - hw, eave + 0.9]], [outline(small)], grey);
  dressOpening(ctx.lit, cb, small, dress);
  // its shoulders: battlemented, a ball on each corner and on top
  for (const s2 of [-1, 1]) {
    const u = uC + s2 * (hw + 0.25);
    ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, u - 0.3, u + 0.3, eave - 0.4, eave + 0.95, 0.5, grey);
    const c = xz(f, u, 0.25);
    lathe(ctx.lit, c[0], c[1], [[0.08, eave + 0.95], [0.2, eave + 1.08], [0.24, eave + 1.25], [0.2, eave + 1.42], [0.08, eave + 1.52], [0.01, eave + 1.53]], 8, lime);
  }
  const ct = xz(f, uC, 0.25);
  const yt = eave + 2.8;
  lathe(ctx.lit, ct[0], ct[1], [[0.1, yt], [0.22, yt + 0.12], [0.26, yt + 0.3], [0.22, yt + 0.48], [0.1, yt + 0.58], [0.01, yt + 0.6]], 8, lime);
  // the flagpole behind it and the flag (red and blue)
  const fp = xz(f, uC, -1.2);
  ctx.lit.cylinder(fp[0], fp[1], 0.05, 0.035, eave + 1.5, eave + 8.5, 6, [0.85, 0.85, 0.85]);
  const fl = [fp[0] + f.tx * 0.05, fp[1] + f.tz * 0.05];
  const fy = eave + 7.1;
  const fx = (k: number, y: number) => new THREE.Vector3(fl[0]! + f.tx * k, y, fl[1]! + f.tz * k);
  const nrm = new THREE.Vector3(f.nx, 0, f.nz);
  face2(ctx, fx(0, fy + 0.7), fx(1.8, fy + 0.7), fx(1.8, fy + 1.35), fx(0, fy + 1.35), nrm, [0.62, 0.1, 0.14]);
  face2(ctx, fx(0, fy + 0.05), fx(1.8, fy + 0.05), fx(1.8, fy + 0.7), fx(0, fy + 0.7), nrm, [0.08, 0.16, 0.42]);
  // slate dormers over the recessed bays either side of the entrance
  for (const fcw of [faceL, faceR]) {
    if (!fcw) continue;
    const uD = (fcw.u + uC) / 2;
    const p = xz(f, uD);
    // the wall behind: the nearest south-facing edge at that point
    let best: { g: Frame; d: number; u: number } | null = null;
    for (let i = 0; i < outer.length; i++) {
      const g = frame(outer[i]!, outer[(i + 1) % outer.length]!);
      if (g.nz < 0.8 || g.len < 1.6) continue;
      const u = (p[0] - g.ax) * g.tx + (p[1] - g.az) * g.tz;
      if (u < 0.6 || u > g.len - 0.6) continue;
      const d = Math.abs((p[0] - g.ax) * g.nx + (p[1] - g.az) * g.nz);
      if (!best || d < best.d) best = { g, d, u };
    }
    if (!best) continue;
    dormer(ctx, best.g, best.u, eave - 0.15, 1.6, 1.8, 0.7, 0.15, 2.4, { u: best.u, y: eave - 0.15, w: 1.1, h: 1.2, shape: 'rect', lights: 2, transom: 0.6, surround: true, sill: true }, grey, COL.slate, dress);
  }
  chimneyStacks(ctx, outer, eave, eave + 8.6, 2, grey, lime);
});

/** A front face (two-sided: a flag) as two triangles each way. */
function face2(ctx: HeroContext, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, n: THREE.Vector3, color: C3): void {
  ctx.lit.quad(a, b, c, d, color);
  ctx.lit.quad(a, d, c, b, color);
  void n;
}

/** A thin square iron bar from a to b. */
function bar(ctx: HeroContext, a: THREE.Vector3, b: THREE.Vector3, r: number, color: C3): void {
  const d = new THREE.Vector3().subVectors(b, a).normalize();
  const side = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(d, side).normalize().multiplyScalar(r);
  const v = new THREE.Vector3().crossVectors(d, u).normalize().multiplyScalar(r);
  const c = [u.clone().add(v), u.clone().sub(v), u.clone().negate().sub(v), u.clone().negate().add(v)];
  for (let k = 0; k < 4; k++) {
    const p = c[k]!;
    const q = c[(k + 1) % 4]!;
    ctx.lit.quad(a.clone().add(p), b.clone().add(p), b.clone().add(q), a.clone().add(q), color);
  }
}

/** The entrance bay: a short south-facing wall between two canted ones (the footprint's little bay). */
function entranceBay(outer: Ring): [number, number] | null {
  const n = outer.length;
  const F = (i: number) => frame(outer[((i % n) + n) % n]!, outer[(((i + 1) % n) + n) % n]!);
  for (let i = 0; i < n; i++) {
    const g = F(i);
    if (g.nz < 0.8 || g.len < 2.5 || g.len > 6.5) continue;
    let p = F(i - 1);
    if (p.len < 0.3) p = F(i - 2);
    let q = F(i + 1);
    if (q.len < 0.3) q = F(i + 2);
    const dp = p.tx * g.tx + p.tz * g.tz;
    const dq = q.tx * g.tx + q.tz * g.tz;
    if (dp > 0.3 && dp < 0.9 && dq > 0.3 && dq < 0.9 && p.len < 2.5 && q.len < 2.5) return xz(g, g.len / 2);
  }
  return null;
}

/** The middle of the Spruce front: the midpoint of the south-facing walls' span along the front. */
function centreFront(outer: Ring): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  let z = 0;
  let n = 0;
  for (let i = 0; i < outer.length; i++) {
    const g = frame(outer[i]!, outer[(i + 1) % outer.length]!);
    if (g.nz < 0.8) continue;
    for (const k of [0, g.len]) {
      const p = xz(g, k);
      lo = Math.min(lo, p[0]);
      hi = Math.max(hi, p[0]);
      z += p[1];
      n++;
    }
  }
  return [(lo + hi) / 2, n ? z / n : 0];
}

/** Steep gable standing out of a roof over wall frame f at u: gable wall with windows + roof. */
function crossGable(ctx: HeroContext, f: Frame, u: number, w: number, eave: number, rise: number, depth: number, wall: C3, roof: C3, d: Dress, trim: C3): void {
  const lit = ctx.lit;
  const g = shifted(f, 0.05);
  const l = u - w / 2;
  const r = u + w / 2;
  const win: Opening = { u, y: eave + 0.8, w: 2.2, h: 2.2, shape: 'rect', lights: 3, transom: 0.64, surround: true, sill: true };
  const attic: Opening = { u, y: eave + 3.8, w: 1.0, h: 1.2, shape: 'rect', lights: 2, surround: true };
  litFace(lit, g, 0, [[l, eave - 0.05], [r, eave - 0.05], [u, eave + rise]], [outline(win), outline(attic)], wall);
  dressOpening(lit, g, win, d);
  dressOpening(lit, g, attic, d);
  const ov = 0.35;
  for (const s of [-1, 1]) {
    const e = s < 0 ? l - ov : r + ov;
    const eY = eave - (rise * ov) / (w / 2);
    const n = new THREE.Vector3(f.tx * s * rise, w / 2, f.tz * s * rise).normalize();
    const A = at(f, u, eave + rise, ov);
    const B = at(f, e, eY, ov);
    const C = at(f, e, eY, -depth);
    const D = at(f, u, eave + rise, -depth);
    const x = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(C, A));
    if (x.dot(n) >= 0) lit.quad(A, B, C, D, roof);
    else lit.quad(A, D, C, B, roof);
    // coping along the gable edge
    const k0 = at(f, u, eave + rise + 0.12, 0.12);
    const k1 = at(f, s < 0 ? l - 0.1 : r + 0.1, eave, 0.12);
    const k2 = at(f, s < 0 ? l - 0.1 : r + 0.1, eave, -0.25);
    const k3 = at(f, u, eave + rise + 0.12, -0.25);
    const y2 = new THREE.Vector3().subVectors(k1, k0).cross(new THREE.Vector3().subVectors(k2, k0));
    if (y2.dot(n) >= 0) lit.quad(k0, k1, k2, k3, trim);
    else lit.quad(k0, k3, k2, k1, trim);
  }
  const p = xz(f, u, 0.1);
  pinnacle(lit, p[0], p[1], eave + rise - 0.2, 0.2, 0.6, 0.6, trim);
}

// ------------------------------------------------------------------ Irvine Auditorium (Trumbauer, 1932)
// Photos: red brick with limestone trim; buttresses with limestone weatherings; tall arched windows;
// a big octagonal central tower with arched windows, a steep slate roof and a slender lead spire.
registerHero('irvine', (ctx) => {
  const rings = ringsOf(ctx);
  const outer = rings[0]!;
  const part = ctx.parts[0]!;
  const eave = 21;
  const s: WallStyle = solid(style(ctx, part, 'collegiate', 7, eave));
  const lime: C3 = [0.82, 0.79, 0.71];
  const brick: C3 = [0.56, 0.28, 0.21];
  const dress: Dress = { reveal: [0.5, 0.26, 0.2], trim: lime, frame: [0.3, 0.33, 0.32] };
  facadeRings(
    ctx,
    rings,
    0,
    eave,
    s,
    (f) =>
      rowsFor(f, 6.4, [
        { y: 2.4, h: 2.4, w: 1.5, shape: 'rect', lights: 2, transom: 0.6, surround: true, sill: true },
        { y: 9.5, h: 8.0, w: 2.4, shape: 'pointed', lights: 3, transom: 0.55, hood: true, sill: true },
      ]),
    dress,
  );
  buttresses(ctx, rings, 6.4, 0, eave - 1.2, 1.0, 0.9, brick, lime);
  cornice(ctx.lit, rings, eave, 0.4, lime, 0);
  ctx.col.cap(rings, eave);
  roofBand(ctx, rings, eave, eave + 6, 7, COL.slate, COL.slateDark);
  // the octagonal tower
  const [cx, cz] = centroid(outer);
  const f0 = edgeNear(outer, cx, cz - 1000).f;
  const rot = Math.atan2(f0.tz, f0.tx) + Math.PI / 8;
  const R = 10.5;
  const oct = polygon(cx, cz, R, 8, rot);
  const t0 = eave + 2;
  const t1 = 35;
  const s2: WallStyle = { ...s, floorH: 8, top: t1 };
  facadeRings(
    ctx,
    [oct],
    t0,
    t1,
    s2,
    (f) => [
      { u: f.len * 0.3, y: 26, w: 1.6, h: 5.0, shape: 'round', hood: true, sill: true, transom: 0.7 },
      { u: f.len * 0.7, y: 26, w: 1.6, h: 5.0, shape: 'round', hood: true, sill: true, transom: 0.7 },
    ],
    dress,
  );
  cornice(ctx.lit, [oct], t1, 0.45, lime, 0.8);
  for (const r of [oct]) {
    const c = clean(r);
    band(ctx.lit, c, edgeNormals(c), -0.02, 0.15, 24.6, 25.0, lime, lime, brick);
  }
  ctx.lit.pyramid(polygon(cx, cz, R + 0.5, 8, rot), t1, cx, cz, 46, COL.slate);
  // the spire: an octagonal collar, a slender lead spire and pinnacles round its foot
  const lead: C3 = [0.62, 0.64, 0.62];
  lathe(ctx.lit, cx, cz, [[1.9, 44.2], [1.9, 46.6], [1.5, 46.6], [1.3, 47.4], [0.001, 55.4]], 8, lead, rot);
  for (let k = 0; k < 4; k++) {
    const a = rot + (k / 4) * Math.PI * 2;
    pinnacle(ctx.lit, cx + Math.cos(a) * 2.2, cz + Math.sin(a) * 2.2, 44.6, 0.16, 1.6, 1.4, lead);
  }
});

// ------------------------------------------------------------------ Fisher Fine Arts Library (Furness, 1891)
// Photos: red sandstone, brick and terracotta; round-arched windows; steep red roofs with dormers; a
// massive square tower (LiDAR: ~11 m square, about 28 m high) whose top is a battlemented parapet over
// an arcade of small arched windows, a big paired arched window lower down; in front of the tower's
// west face, a gabled porch with a great round arch over a flight of steps.
const SAND: C3 = [0.55, 0.24, 0.18];
const TERRA: C3 = [0.66, 0.31, 0.21];
const TILE: C3 = [0.46, 0.21, 0.16];

registerHero('fisher-fine-arts', (ctx) => {
  const rings = ringsOf(ctx);
  const outer = rings[0]!;
  const part = ctx.parts[0]!;
  const eave = 13.5;
  const s: WallStyle = { ...solid(style(ctx, part, 'furness', 4.4, eave)), tint: 0x9c4a36 };
  const dress: Dress = { reveal: [0.46, 0.2, 0.15], trim: TERRA, frame: [0.22, 0.14, 0.12], door: [0.3, 0.16, 0.1] };
  // the tower stands on the footprint's west notch, the edge nearest (71, -29.5)
  const tw = edgeNear(outer, 71, -29.5);
  const tf = tw.f;
  const L = tf.len;
  const a = xz(tf, 0);
  const b = xz(tf, L);
  const towerRing: Ring = [a, b, xz(tf, L, -L), xz(tf, 0, -L)];
  const inTower = (x: number, z: number) => pointInRing([x, z], insetRing(towerRing, -0.4));
  facadeRings(
    ctx,
    rings,
    0,
    eave,
    s,
    (f) => {
      const ops = rowsFor(
        f,
        4.2,
        [
          { y: 1.6, h: 3.0, w: 1.5, shape: 'round', lights: 2, transom: 0.66, hood: true, sill: true },
          { y: 6.4, h: 2.6, w: 1.15, shape: 'round', pair: 0.35, hood: true, sill: true },
        ],
        (u) => inTower(...xz(f, u)),
      );
      return ops;
    },
    dress,
  );
  stringCourse(ctx, rings, 4.2, 0.6, 0.25, TERRA);
  stringCourse(ctx, rings, 8.6, 0.4, 0.2, TERRA);
  cornice(ctx.lit, rings, eave, 0.35, TERRA, 0.7);
  ctx.col.cap(rings, eave);
  roofBand(ctx, rings, eave, 21.5, 6, TILE, [0.36, 0.18, 0.14]);
  dormers(ctx, outer, 7.5, eave + 0.2, 1.8, 2.2, 1.3, { u: 0, y: 0, w: 0.9, h: 1.3, shape: 'round' }, [0.58, 0.29, 0.21], TILE, dress, (x, z) => inTower(x, z) || Math.hypot(x - 77, z - 29) < 9);
  chimneyStacks(ctx, outer, eave, 24.5, 3, [0.5, 0.25, 0.19], TERRA);
  // tower
  const top = 27.6;
  const sT: WallStyle = { ...s, floorH: 6, top, tint: 0x8e3d2e };
  facadeRings(
    ctx,
    [towerRing],
    0,
    top,
    sT,
    (f) => {
      const ops: Opening[] = [];
      for (let k = 0; k < 5; k++) ops.push({ u: f.len * (0.2 + k * 0.15), y: 22.6, w: 0.85, h: 1.7, shape: 'round', depth: 0.35 });
      for (const s2 of [-1, 1]) ops.push({ u: f.len * 0.42 + s2 * 0.95, y: 13.2, w: 1.55, h: 4.6, shape: 'round', lights: 2, transom: 0.68, sill: true });
      return ops;
    },
    dress,
  );
  for (const y of [eave - 0.6, 20.8, 25.0]) {
    const c = clean(towerRing);
    band(ctx.lit, c, edgeNormals(c), -0.02, 0.22, y, y + 0.5, TERRA, TERRA, SAND);
  }
  // relieving arch round the big window pair
  for (let i = 0; i < 4; i++) {
    const f = frame(towerRing[i]!, towerRing[(i + 1) % 4]!);
    archHood(ctx.lit, f, { u: f.len * 0.42, y: 12.6, w: 4.4, h: 6.0, shape: 'round' }, SAND, 0.32, 0.14);
  }
  battlements(ctx.lit, towerRing, top, 2.0, 0.55, SAND, TERRA);
  ctx.col.cap([towerRing], top);
  const [tcx, tcz] = centroid(towerRing);
  ctx.lit.box(tcx - 0.06, top, tcz - 0.06, tcx + 0.06, top + 6.5, tcz + 0.06, [0.75, 0.75, 0.72]);
  // the porch on the tower's west face, toward its south end (left in the photos is the tower's window)
  porch(ctx, tf, Math.min(L - 3.6, 3.7), { w: 6.6, d: 3.6, wall: 6.4, gable: 4.0, floor: 1.35, arch: 'round', archW: 4.0, archH: 4.6, color: SAND, roof: TILE, dress: { ...dress, trim: SAND }, steps: 8, tread: 0.3, stepColor: [0.6, 0.55, 0.5] });
});

// ------------------------------------------------------------------ War Memorial Tower (Cope & Stewardson)
// Photo: two square towers of dark diapered brick with limestone quoins and string courses, each
// capped by a green copper ogee dome and finial; between them a round-arched gateway, a two-storey
// limestone oriel over it, mullioned windows, and a balustrade with a chimney stack behind.
export function memorialTower(ctx: HeroContext, outer: Ring, gate: [number, number], s0: WallStyle): void {
  const g = edgeNear(outer, gate[0], gate[1]);
  const f = shifted(g.f, 0.7); // the tower front stands proud of the range either side
  const u = g.u;
  const lime: C3 = [0.8, 0.77, 0.69];
  const brick: C3 = [0.44, 0.24, 0.19];
  const s: WallStyle = { ...solid(s0), tint: 0x6a3a2d, floorH: 4.2 };
  const dress: Dress = { reveal: lime, trim: lime, frame: [0.9, 0.89, 0.85] };
  const D = 4.2; // depth of the tower block behind its front
  const tw = 5.6; // each tower's width
  const cw = 7.4; // centre bay
  const towerTop = 24.2;
  const centreTop = 21.6;
  const mull = (y: number, w = 2.2, h = 2.1): Opening => ({ u: 0, y, w, h, shape: 'rect', lights: 3, transom: 0.62, surround: true, sill: true });
  for (const sd of [-1, 1]) {
    const uc = u + sd * (cw / 2 + tw / 2);
    const ring: Ring = [xz(f, uc - tw / 2, 0), xz(f, uc + tw / 2, 0), xz(f, uc + tw / 2, -D), xz(f, uc - tw / 2, -D)];
    const st: WallStyle = { ...s, top: towerTop };
    facadeRings(
      ctx,
      [ring],
      0,
      towerTop,
      st,
      (ff, _ri, ei) => {
        if (ei !== 0) return ei === 2 ? [{ ...mull(18.6, 1.4, 1.8), u: ff.len / 2 }] : [];
        return [
          { u: ff.len / 2, y: 1.4, w: 1.5, h: 1.7, shape: 'rect', lights: 2, surround: true, sill: true },
          ...[5.4, 9.6, 13.8].map((y) => ({ ...mull(y), u: ff.len / 2 })),
          { ...mull(18.4, 1.3, 1.6), lights: 1, u: ff.len / 2 },
        ];
      },
      dress,
    );
    // quoins, string courses, cornice
    const fr0 = frame(ring[0]!, ring[1]!);
    for (const uu of [0, fr0.len - 0.5]) ledge(ctx.lit, fr0.ax, fr0.az, fr0.tx, fr0.tz, fr0.nx, fr0.nz, uu, uu + 0.5, 0, towerTop, 0.06, lime);
    const c = clean(ring);
    for (const y of [4.6, 8.8, 13.0, 17.2]) band(ctx.lit, c, edgeNormals(c), -0.02, 0.1, y, y + 0.28, lime, lime, lime);
    cornice(ctx.lit, [ring], towerTop + 0.5, 0.3, lime, 0);
    ctx.col.cap([ring], towerTop + 0.5);
    // the dome on an octagonal base, finials at the corners
    const [tx, tz] = centroid(ring);
    const rot = Math.atan2(f.tz, f.tx);
    lathe(ctx.lit, tx, tz, [[2.7, towerTop + 0.5], [2.7, towerTop + 1.1], [2.85, towerTop + 1.8], [2.7, towerTop + 2.7], [2.2, towerTop + 3.6], [1.45, towerTop + 4.4], [0.75, towerTop + 5.1], [0.3, towerTop + 5.8], [0.14, towerTop + 6.3], [0.001, towerTop + 6.6]], 8, COL.patina, rot + Math.PI / 8);
    ctx.lit.box(tx - 0.05, towerTop + 6.4, tz - 0.05, tx + 0.05, towerTop + 8.4, tz + 0.05, COL.patina);
    for (const p of ring) {
      const q = [p[0] + (tx - p[0]) * 0.08, p[1] + (tz - p[1]) * 0.08];
      pinnacle(ctx.lit, q[0]!, q[1]!, towerTop + 0.5, 0.16, 0.6, 0.7, lime);
    }
  }
  // centre: the front with the gateway, the oriel above it, the balustrade, the back above the passage
  const l = u - cw / 2;
  const r = u + cw / 2;
  const gateOp: Opening = { u, y: 0, w: 3.6, h: 4.6, shape: 'round', kind: 'void', depth: 0.75, hood: true };
  const front: Opening[] = [gateOp, ...[15.4, 18.4].map((y) => ({ ...mull(y, 2.6, 2.0), u }))];
  const cf = frame(xz(f, l), xz(f, r));
  openWall(ctx, cf, 0, centreTop, { ...s, top: centreTop }, front.map((o) => ({ ...o, u: o.u - l })), dress);
  ctx.col.quad(...xz(f, l), ...xz(f, u - 1.8), 0, centreTop);
  ctx.col.quad(...xz(f, u + 1.8), ...xz(f, r), 0, centreTop);
  ctx.col.quad(...xz(f, u - 1.8), ...xz(f, u + 1.8), 4.6, centreTop);
  const bf = frame(xz(f, r, -D), xz(f, l, -D));
  ctx.geo.facePoly(bf.ax, bf.az, ...xz(f, l, -D), [[0, 4.6], [cw, 4.6], [cw, centreTop], [0, centreTop]], [], { ...s, top: centreTop });
  ctx.lit.cap(
    [xz(f, l, 0), xz(f, r, 0), xz(f, r, -D), xz(f, l, -D)],
    centreTop,
    COL.slateDark,
  );
  // oriel: a two-storey limestone bay on a corbelled base
  const ob = shifted(f, 0.95);
  const ow = 3.2;
  const orielOps: Opening[] = [6.4, 10.0].map((y) => ({ u, y, w: 2.5, h: 2.3, shape: 'rect' as Shape, lights: 3, transom: 0.62, depth: 0.15 }));
  litFace(ctx.lit, ob, 0, [[u - ow / 2, 5.6], [u + ow / 2, 5.6], [u + ow / 2, 13.2], [u - ow / 2, 13.2]], orielOps.map(outline), lime);
  for (const op of orielOps) dressOpening(ctx.lit, ob, op, dress);
  for (const sd of [-1, 1]) {
    const uu = u + (sd * ow) / 2;
    const P = (o: number, y: number) => at(f, uu, y, o);
    const q = [P(0, 5.6), P(0.95, 5.6), P(0.95, 13.2), P(0, 13.2)];
    const n = new THREE.Vector3(f.tx * sd, 0, f.tz * sd);
    const x = new THREE.Vector3().subVectors(q[1]!, q[0]!).cross(new THREE.Vector3().subVectors(q[2]!, q[0]!));
    if (x.dot(n) >= 0) ctx.lit.quad(q[0]!, q[1]!, q[2]!, q[3]!, lime);
    else ctx.lit.quad(q[0]!, q[3]!, q[2]!, q[1]!, lime);
  }
  ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, u - ow / 2 - 0.1, u + ow / 2 + 0.1, 13.2, 13.7, 1.1, lime);
  for (let k = 0; k < 3; k++) ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, u - ow / 2 + k * 0.25, u + ow / 2 - k * 0.25, 4.9 + k * 0.25, 5.15 + k * 0.25, 0.95 - k * 0.3, lime);
  // balustrade + chimney stack
  ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, l, r, centreTop, centreTop + 0.2, 0.1, lime);
  for (let k = 0; k <= 12; k++) {
    const uu = l + 0.3 + (k * (cw - 0.6)) / 12;
    ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, uu - 0.07, uu + 0.07, centreTop + 0.2, centreTop + 0.85, 0.12, lime);
  }
  ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, l, r, centreTop + 0.85, centreTop + 1.05, 0.14, lime);
  const cs = xz(f, u, -2.2);
  ctx.lit.box(cs[0] - 1.0, centreTop - 1, cs[1] - 0.6, cs[0] + 1.0, centreTop + 3.2, cs[1] + 0.6, brick);
  for (const k of [-0.55, 0, 0.55]) ctx.lit.box(cs[0] + k - 0.2, centreTop + 3.2, cs[1] - 0.2, cs[0] + k + 0.2, centreTop + 3.9, cs[1] + 0.2, [0.62, 0.3, 0.2]);
}
