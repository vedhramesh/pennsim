// Statues and set pieces. All original designs (see DECISIONS.md):
//  heart   - a chunky heart with "love" in lowercase pixel script (in LOVE's spot)
//  zipper  - a giant half-open zipper (in the Button's spot)
//  mopBench - an empty bench, a mop, a bucket, a yellow puddle and a wet-floor sign
//  compass - inlaid compass rose
//  franklinStatue - the 1899 seated Franklin in front of College Hall (public domain)
//  locustBridge - Locust Walk's bridge over 38th Street
//  turf - Franklin Field's field and track
import * as THREE from 'three';
import type { ColBuilder } from '../world/GeoBuilder';
import type { LitBuilder } from '../world/LitBuilder';
import { getWalkMaterial } from '../render/materials';
import { ribbon } from '../world/walks';
import { registerPlacement } from './index';
import { heightAt, registerDeck } from '../world/terrain';
import { LOCUST_Y } from '../world/streetBits';
import { COL } from './kit';

/** Local frame: rotation about Y by `theta` (local +z -> world (sin θ, cos θ)), then translate. */
class Frame {
  private c: number;
  private s: number;
  constructor(readonly lit: LitBuilder, readonly col: ColBuilder, readonly x: number, readonly z: number, readonly theta: number) {
    this.c = Math.cos(theta);
    this.s = Math.sin(theta);
  }
  p(lx: number, ly: number, lz: number): THREE.Vector3 {
    return new THREE.Vector3(this.x + lx * this.c + lz * this.s, ly, this.z - lx * this.s + lz * this.c);
  }
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number[], e = 0, collide = false) {
    this.lit.box(this.x + x0, y0, this.z + z0, this.x + x1, y1, this.z + z1, color, e, this.theta, this.x, this.z);
    if (collide) this.collideBox(x0, y0, z0, x1, y1, z1);
  }
  collideBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    const corners = [this.p(x0, 0, z0), this.p(x1, 0, z0), this.p(x1, 0, z1), this.p(x0, 0, z1)];
    for (let i = 0; i < 4; i++) {
      const a = corners[i]!;
      const b = corners[(i + 1) % 4]!;
      this.col.quad(a.x, a.z, b.x, b.z, y0, y1);
    }
    this.col.cap([corners.map((c) => [c.x, c.z] as [number, number])], y1);
  }
  /** quad that faces local normal n */
  quad(a: number[], b: number[], c: number[], d: number[], n: number[], color: number[], e = 0) {
    const A = this.p(a[0]!, a[1]!, a[2]!);
    const B = this.p(b[0]!, b[1]!, b[2]!);
    const C = this.p(c[0]!, c[1]!, c[2]!);
    const D = this.p(d[0]!, d[1]!, d[2]!);
    const N = this.p(n[0]!, n[1]!, n[2]!).sub(this.p(0, 0, 0));
    const cr = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(C, A));
    if (cr.dot(N) >= 0) this.lit.quad(A, B, C, D, color, e);
    else this.lit.quad(A, D, C, B, color, e);
  }
  tri(a: number[], b: number[], c: number[], n: number[], color: number[]) {
    const A = this.p(a[0]!, a[1]!, a[2]!);
    const B = this.p(b[0]!, b[1]!, b[2]!);
    const C = this.p(c[0]!, c[1]!, c[2]!);
    const N = this.p(n[0]!, n[1]!, n[2]!).sub(this.p(0, 0, 0));
    const cr = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(C, A));
    if (cr.dot(N) >= 0) this.lit.tri(A, B, C, color);
    else this.lit.tri(A, C, B, color);
  }
  /** Extrude a closed outline drawn in the local XY plane between z0 (back) and z1 (front). */
  extrudeXY(outline: [number, number][], z0: number, z1: number, color: number[], sideColor = color) {
    const v2 = outline.map(([x, y]) => new THREE.Vector2(x, y));
    const faces = THREE.ShapeUtils.triangulateShape(v2, []);
    for (const [i, j, k] of faces) {
      const a = outline[i!]!;
      const b = outline[j!]!;
      const c = outline[k!]!;
      this.tri([a[0], a[1], z1], [b[0], b[1], z1], [c[0], c[1], z1], [0, 0, 1], color);
      this.tri([a[0], a[1], z0], [b[0], b[1], z0], [c[0], c[1], z0], [0, 0, -1], color);
    }
    const n = outline.length;
    let area = 0;
    for (let i = 0; i < n; i++) area += outline[i]![0] * outline[(i + 1) % n]![1] - outline[(i + 1) % n]![0] * outline[i]![1];
    const sgn = area > 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const a = outline[i]!;
      const b = outline[(i + 1) % n]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const nn = [dy * sgn, -dx * sgn, 0];
      this.quad([a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1], nn, sideColor);
    }
  }
  cyl(lx: number, lz: number, r0: number, r1: number, y0: number, y1: number, sides: number, color: number[], e = 0) {
    const w = this.p(lx, 0, lz);
    this.lit.cylinder(w.x, w.z, r0, r1, y0, y1, sides, color, e);
  }
  flat(poly: [number, number][], y: number, color: number[]) {
    const pts = poly.map(([lx, lz]) => {
      const w = this.p(lx, y, lz);
      return [w.x, w.z] as [number, number];
    });
    this.lit.cap(pts, y, color);
  }
}

// local +z faces compass `rot`: world dir = (sin rot, -cos rot) = (sin θ, cos θ) -> θ = π - rot
const frameFor = (ctx: { lit: LitBuilder; col: ColBuilder; x: number; z: number; rot: number }) => new Frame(ctx.lit, ctx.col, ctx.x, ctx.z, Math.PI - ctx.rot);

// ------------------------------------------------------------------ heart ("love")
const GLYPHS: Record<string, string[]> = {
  l: ['X..', 'X..', 'X..', 'X..', 'X..', '.XX'],
  o: ['....', '.XX.', 'X..X', 'X..X', 'X..X', '.XX.'],
  v: ['.....', 'X...X', 'X...X', '.X.X.', '.X.X.', '..X..'],
  e: ['....', '.XX.', 'X..X', 'XXXX', 'X...', '.XXX'],
};

registerPlacement('heart', (ctx) => {
  const f = frameFor(ctx);
  // plinth
  f.box(-1.3, 0, -0.6, 1.3, 0.75, 0.6, COL.stone, 0, true);
  f.box(-1.4, 0.75, -0.7, 1.4, 0.9, 0.7, COL.stoneDark);
  // heart outline (parametric heart curve), standing upright
  const pts: [number, number][] = [];
  const N = 40;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    pts.push([x * 0.105, y * 0.105 + 2.45]);
  }
  f.extrudeXY(pts, -0.35, 0.35, [0.86, 0.17, 0.27], [0.7, 0.12, 0.2]);
  f.collideBox(-1.7, 0.9, -0.36, 1.7, 3.9, 0.36);
  // "love" in lowercase pixel script, slanted, on the front face
  const px = 0.14;
  let cursor = 0;
  const word = 'love';
  const widths = [...word].map((ch) => GLYPHS[ch]![0]!.length);
  const total = widths.reduce((a, b) => a + b, 0) + (word.length - 1);
  const x0 = (-total * px) / 2;
  for (const ch of word) {
    const g = GLYPHS[ch]!;
    g.forEach((row, r) => {
      [...row].forEach((c, k) => {
        if (c !== 'X') return;
        const y = 2.75 - r * px;
        const slant = (5 - r) * px * 0.28;
        const x = x0 + (cursor + k) * px + slant;
        f.box(x, y, 0.35, x + px * 0.92, y + px * 0.92, 0.43, [0.98, 0.93, 0.82]);
      });
    });
    cursor += g[0]!.length + 1;
  }
  // small brass plaque on the plinth (the HUD shows its text when you're close)
  f.box(-0.35, 0.3, 0.6, 0.35, 0.6, 0.64, [0.75, 0.6, 0.3]);
});

// ------------------------------------------------------------------ giant zipper
registerPlacement('zipper', (ctx) => {
  const f = frameFor(ctx);
  const brass = [0.8, 0.66, 0.3];
  const tape = [0.12, 0.17, 0.33];
  const L = 7;
  const zipEnd = 0.8; // teeth meshed from -L/2 to zipEnd, then the V opens
  // tapes
  const tapeW = 0.55;
  f.flat([[-L / 2, -tapeW * 2], [zipEnd, -tapeW * 2], [zipEnd, tapeW * 2], [-L / 2, tapeW * 2]], 0.04, tape);
  const open = (side: number): [number, number][] => [
    [zipEnd, side * 0.05],
    [L / 2, side * 1.1],
    [L / 2, side * (1.1 + tapeW * 2)],
    [zipEnd, side * tapeW * 2],
  ];
  f.flat(open(1), 0.045, tape);
  f.flat(open(-1), 0.045, tape);
  // meshed teeth
  const tw = 0.32;
  for (let x = -L / 2 + 0.2, k = 0; x < zipEnd; x += tw * 0.75, k++) {
    const s = k % 2 ? 1 : -1;
    f.box(x, 0.04, s * 0.02 - 0.28, x + tw * 0.62, 0.34, s * 0.02 + 0.28, brass);
  }
  // open teeth along the V
  for (const s of [1, -1]) {
    for (let t = 0.08; t < 1; t += 0.11) {
      const x = zipEnd + (L / 2 - zipEnd) * t;
      const z = s * (0.05 + 1.05 * t) + s * 0.22;
      f.box(x - tw * 0.3, 0.04, z - 0.2, x + tw * 0.3, 0.32, z + 0.2, brass);
    }
  }
  // stopper + slider + standing pull tab
  f.box(-L / 2 - 0.1, 0.04, -0.4, -L / 2 + 0.15, 0.4, 0.4, brass);
  f.box(zipEnd - 0.35, 0.04, -0.6, zipEnd + 0.75, 0.7, 0.6, [0.72, 0.6, 0.28], 0, true);
  f.box(zipEnd - 0.1, 0.7, -0.15, zipEnd + 0.4, 0.95, 0.15, brass);
  // pull tab leaning up
  const tab: [number, number][] = [[0, 0], [0.5, 0], [0.62, 1.9], [-0.12, 1.9]];
  const tf = new Frame(ctx.lit, ctx.col, f.p(zipEnd + 0.1, 0, 0).x, f.p(zipEnd + 0.1, 0, 0).z, f.theta + Math.PI / 2);
  tf.extrudeXY(tab.map(([x, y]) => [x - 0.25, y + 0.85]), -0.08, 0.08, brass);
  f.collideBox(-L / 2, 0, -0.7, zipEnd, 0.35, 0.7);
});

// ------------------------------------------------------------------ the bench where nobody sits
registerPlacement('mopBench', (ctx) => {
  const f = frameFor(ctx);
  const wood = COL.wood;
  const iron = COL.iron;
  // bench
  for (const x of [-0.85, 0.85]) {
    f.box(x - 0.05, 0, -0.25, x + 0.05, 0.45, 0.25, iron);
    f.box(x - 0.05, 0.45, -0.3, x + 0.05, 0.95, -0.22, iron);
  }
  for (let k = 0; k < 4; k++) f.box(-1.0, 0.43, -0.24 + k * 0.13, 1.0, 0.47, -0.14 + k * 0.13, wood);
  for (let k = 0; k < 3; k++) f.box(-1.0, 0.6 + k * 0.12, -0.31, 1.0, 0.68 + k * 0.12, -0.25, wood);
  f.collideBox(-1.0, 0, -0.3, 1.0, 0.47, 0.25);
  // yellow puddle in front of it
  const puddle: [number, number][] = [];
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    const r = 0.95 + 0.25 * Math.sin(a * 3 + 1) + 0.12 * Math.sin(a * 5);
    puddle.push([Math.cos(a) * r * 1.3, 0.9 + Math.sin(a) * r * 0.8]);
  }
  f.flat(puddle, 0.025, [0.86, 0.78, 0.16]);
  // mop leaning on the bench
  const mf = new Frame(ctx.lit, ctx.col, f.p(1.25, 0, 0.05).x, f.p(1.25, 0, 0.05).z, f.theta);
  const lean = 0.42;
  for (let k = 0; k < 12; k++) {
    const t0 = k / 12;
    const t1 = (k + 1) / 12;
    mf.box(-0.025 - lean * t0, 0.25 + t0 * 1.35, -0.025, 0.025 - lean * t0, 0.25 + t1 * 1.35, 0.025, [0.75, 0.7, 0.62]);
  }
  for (let k = 0; k < 7; k++) mf.box(-0.2 + k * 0.06, 0, -0.06, -0.15 + k * 0.06, 0.3, 0.06, [0.88, 0.86, 0.8]);
  // bucket with wringer
  f.cyl(-1.55, 0.35, 0.25, 0.28, 0, 0.42, 8, [0.95, 0.8, 0.12]);
  f.box(-1.75, 0.42, 0.25, -1.35, 0.55, 0.45, [0.25, 0.25, 0.27]);
  f.collideBox(-1.83, 0, 0.07, -1.27, 0.42, 0.63);
  // wet floor sign
  const sf = new Frame(ctx.lit, ctx.col, f.p(0.4, 0, 1.9).x, f.p(0.4, 0, 1.9).z, f.theta + 0.5);
  sf.quad([-0.25, 0, 0.18], [0.25, 0, 0.18], [0.2, 0.7, 0.02], [-0.2, 0.7, 0.02], [0, 0.2, 1], [0.98, 0.84, 0.1]);
  sf.quad([0.25, 0, -0.18], [-0.25, 0, -0.18], [-0.2, 0.7, -0.02], [0.2, 0.7, -0.02], [0, 0.2, -1], [0.98, 0.84, 0.1]);
  sf.quad([-0.08, 0.3, 0.13], [0.08, 0.3, 0.13], [0.08, 0.46, 0.08], [-0.08, 0.46, 0.08], [0, 0.2, 1], [0.1, 0.1, 0.1]);
});

// ------------------------------------------------------------------ compass rose
registerPlacement('compass', (ctx) => {
  const f = frameFor({ ...ctx, rot: 0 });
  const ring: [number, number][] = [];
  for (let i = 0; i < 24; i++) ring.push([Math.cos((i / 24) * Math.PI * 2) * 3.8, Math.sin((i / 24) * Math.PI * 2) * 3.8]);
  f.flat(ring, 0.02, [0.56, 0.55, 0.53]);
  const inner = ring.map(([x, z]) => [x * 0.9, z * 0.9] as [number, number]);
  f.flat(inner, 0.025, [0.82, 0.78, 0.7]);
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const len = k % 2 ? 2.1 : 3.3;
    const w = k % 2 ? 0.35 : 0.5;
    const tip: [number, number] = [Math.sin(a) * len, -Math.cos(a) * len];
    const l: [number, number] = [Math.sin(a - Math.PI / 2) * w, -Math.cos(a - Math.PI / 2) * w];
    const r: [number, number] = [Math.sin(a + Math.PI / 2) * w, -Math.cos(a + Math.PI / 2) * w];
    f.flat([[0, 0], l, tip], 0.03, k === 0 ? [0.6, 0.08, 0.08] : [0.42, 0.24, 0.19]);
    f.flat([[0, 0], tip, r], 0.03, k === 0 ? [0.85, 0.2, 0.18] : [0.75, 0.63, 0.5]);
  }
});

// ------------------------------------------------------------------ seated Benjamin Franklin (John J. Boyle, 1899 - public domain)
registerPlacement('franklinStatue', (ctx) => {
  const f = frameFor(ctx);
  const granite = [0.62, 0.6, 0.57];
  const bronze = COL.bronze;
  const pat = COL.patina;
  // pedestal
  f.box(-1.8, 0, -1.8, 1.8, 0.4, 1.8, granite, 0, true);
  f.box(-1.4, 0.4, -1.4, 1.4, 2.6, 1.4, granite, 0, true);
  f.box(-1.55, 2.6, -1.55, 1.55, 2.85, 1.55, granite);
  const y = 2.85;
  // chair
  f.box(-0.85, y, -0.8, 0.85, y + 0.9, 0.55, bronze);
  f.box(-0.85, y + 0.9, -0.8, 0.85, y + 2.6, -0.55, pat);
  f.box(-0.95, y + 0.9, -0.6, -0.75, y + 1.35, 0.5, bronze);
  f.box(0.75, y + 0.9, -0.6, 0.95, y + 1.35, 0.5, bronze);
  // figure (seated, coat, one hand on a cane)
  f.box(-0.62, y + 0.9, -0.45, 0.62, y + 1.25, 0.65, pat); // lap
  for (const s of [-1, 1]) {
    f.box(s * 0.3 - 0.2, y, 0.45, s * 0.3 + 0.2, y + 1.0, 0.75, bronze); // shins
    f.box(s * 0.3 - 0.22, y, 0.62, s * 0.3 + 0.22, y + 0.15, 0.95, [0.3, 0.24, 0.15]); // shoes
  }
  f.box(-0.6, y + 1.2, -0.5, 0.6, y + 2.35, 0.15, pat); // torso (coat)
  f.box(-0.68, y + 1.2, -0.45, -0.55, y + 2.2, 0.2, bronze);
  f.box(0.55, y + 1.2, -0.45, 0.68, y + 2.2, 0.2, bronze);
  f.box(-0.78, y + 1.3, -0.1, -0.58, y + 2.15, 0.25, pat); // arms
  f.box(0.58, y + 1.3, -0.1, 0.78, y + 2.15, 0.25, pat);
  f.box(0.6, y + 1.25, 0.2, 0.76, y + 1.4, 0.55, bronze); // forearm forward
  f.box(-0.22, y + 2.35, -0.3, 0.22, y + 2.85, 0.1, bronze); // head
  f.box(-0.26, y + 2.45, -0.35, 0.26, y + 2.8, -0.12, pat); // long hair
  f.box(-0.08, y + 2.5, 0.1, 0.08, y + 2.6, 0.18, bronze); // nose
  f.cyl(0.72, 0.6, 0.04, 0.04, y, y + 1.5, 4, [0.28, 0.22, 0.14]); // cane
});

// ------------------------------------------------------------------ Locust Walk bridge over 38th Street (the "1949 Bridge")
// Matched to 2025 photos: red brick down the middle, wide bands of gray engraved donor bricks,
// a low concrete plinth each side carrying gray vertical-bar railings that sweep up from ~1.1 m on
// the ramps to ~2.4 m over the street, black bollards at each end, a tall gray lamp near the crown.
// Deck heights come from the LiDAR profile (every 2 m) when the build had it.
registerPlacement('locustBridge', (ctx) => {
  const [lenS, widS] = (ctx.label ?? '112|8').split('|');
  const L = Math.max(60, Number(lenS) || 112);
  const W = Math.max(6, Number(widS) || 8);
  const hw = W / 2;
  const f = new Frame(ctx.lit, ctx.col, ctx.x, ctx.z, -ctx.rot); // local +x along the walk (a -> b)
  const cr = Math.cos(ctx.rot);
  const sr = Math.sin(ctx.rot);
  const world = (lx: number, lz: number): [number, number] => {
    const p = f.p(lx, 0, lz);
    return [p.x, p.z];
  };
  const ground = (lx: number, lz = 0) => {
    const [x, z] = world(lx, lz);
    return heightAt(x, z);
  };
  const prof = ctx.profile && ctx.profile.length > 4 ? ctx.profile : null;
  const yAt = (lx: number): number => {
    const ends = (ground(-L / 2) + ground(L / 2)) / 2;
    let y: number;
    if (prof) {
      const k = Math.min(prof.length - 1.001, Math.max(0, (lx + L / 2) / 2));
      const i = Math.floor(k);
      y = prof[i]! + (prof[i + 1]! - prof[i]!) * (k - i);
    } else y = ends + 5.2 * (1 - Math.pow(Math.min(1, Math.abs((2 * lx) / L)), 2.4));
    // meet Locust's paving (a few cm below the ground) exactly at both ends
    const e = Math.max(0, 1 - (L / 2 - Math.abs(lx)) / 4);
    return y + (ground(lx) + LOCUST_Y - y) * e * e;
  };
  // open where the deck clears whatever is under it by more than ~3 m (38th St + sidewalks)
  const clear = (lx: number) => yAt(lx) - Math.max(ground(lx, -hw), ground(lx, hw), ground(lx));
  const xs: number[] = [];
  for (let x = -L / 2; x <= L / 2 + 1e-6; x += 1) xs.push(Math.min(L / 2, x));
  const open = xs.map((x) => clear(x) > 3.2);
  const openLo = xs[open.indexOf(true)] ?? 0;
  const openHi = xs[open.lastIndexOf(true)] ?? 0;
  const isOpen = (x: number) => x >= openLo && x <= openHi && openHi > openLo;
  const railH = (lx: number) => {
    const d = Math.max(0, Math.max(openLo - lx, lx - openHi)); // distance outside the span
    const t = Math.min(1, d / 14);
    return 2.4 - 1.3 * (t * t * (3 - 2 * t));
  };

  registerDeck((x, z) => {
    const dx = x - ctx.x;
    const dz = z - ctx.z;
    const along = dx * cr + dz * sr;
    const across = -dx * sr + dz * cr;
    if (Math.abs(along) > L / 2 || Math.abs(across) > hw + 0.1) return null;
    return yAt(along);
  });

  const concrete = [0.66, 0.64, 0.6];
  const darkConcrete = [0.5, 0.49, 0.46];
  const rail = [0.46, 0.49, 0.5];
  const railDark = [0.34, 0.36, 0.37];

  // deck surface: style 2 (red centre, gray engraved donor bricks)
  const dir: [number, number] = [cr, sr];
  const pxz: number[] = [];
  const us: number[] = [];
  for (const x of xs) {
    pxz.push(ctx.x + dir[0] * x, ctx.z + dir[1] * x);
    us.push(x + L / 2);
  }
  const pos: number[] = [];
  const nrm: number[] = [];
  const att: number[] = [];
  const idx: number[] = [];
  ribbon(pxz, us, 0, xs.length, hw, 2, (_i, u) => yAt(u - L / 2) + 0.03, pos, nrm, att, idx, false);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('aWalk', new THREE.Float32BufferAttribute(att, 4));
  g.setIndex(idx);
  g.computeBoundingSphere();
  ctx.extras.push(new THREE.Mesh(g, getWalkMaterial()));

  const PL = 0.45; // plinth height above the deck
  for (let i = 0; i < xs.length - 1; i++) {
    const x0 = xs[i]!;
    const x1 = xs[i + 1]!;
    const y0 = yAt(x0);
    const y1 = yAt(x1);
    const op = isOpen(x0) && isOpen(x1);
    // walkable deck
    const A = f.p(x0, y0, -hw);
    const B = f.p(x1, y1, -hw);
    const C = f.p(x1, y1, hw);
    const D = f.p(x0, y0, hw);
    const ci = ctx.col.pos.length / 3;
    ctx.col.pos.push(A.x, A.y, A.z, B.x, B.y, B.z, C.x, C.y, C.z, D.x, D.y, D.z);
    ctx.col.idx.push(ci, ci + 1, ci + 2, ci, ci + 2, ci + 3);
    const h0 = railH(x0);
    const h1 = railH(x1);
    for (const s of [-1, 1]) {
      const zi = s * hw;
      const zo = s * (hw + 0.4);
      // plinth: inner face, top, outer face down to the soffit (open span) or the ground
      f.quad([x0, y0, zi], [x1, y1, zi], [x1, y1 + PL, zi], [x0, y0 + PL, zi], [0, 0, -s], concrete);
      f.quad([x0, y0 + PL, zi], [x1, y1 + PL, zi], [x1, y1 + PL, zo], [x0, y0 + PL, zo], [0, 1, 0], concrete);
      const b0 = op ? y0 - 0.95 : ground(x0, zo) - 0.3;
      const b1 = op ? y1 - 0.95 : ground(x1, zo) - 0.3;
      f.quad([x0, b0, zo], [x1, b1, zo], [x1, y1 + PL, zo], [x0, y0 + PL, zo], [0, 0, s], op ? darkConcrete : concrete);
      // railing: top rail + bottom rail + flat vertical bars every 12 cm, posts every 2 m
      const rz = s * (hw + 0.2);
      f.quad([x0, y0 + PL + h0 - 0.06, rz], [x1, y1 + PL + h1 - 0.06, rz], [x1, y1 + PL + h1, rz], [x0, y0 + PL + h0, rz], [0, 0, -s], railDark);
      f.quad([x0, y0 + PL + 0.06, rz], [x1, y1 + PL + 0.06, rz], [x1, y1 + PL + 0.12, rz], [x0, y0 + PL + 0.12, rz], [0, 0, -s], railDark);
      for (let k = 0; k < 8; k++) {
        const t = k / 8;
        const bx = x0 + (x1 - x0) * t;
        const by = y0 + (y1 - y0) * t + PL;
        const bh = h0 + (h1 - h0) * t;
        f.box(bx - 0.02, by + 0.06, rz - 0.008, bx + 0.02, by + bh - 0.03, rz + 0.008, rail);
      }
      if (i % 2 === 0) f.box(x0 - 0.05, y0 + PL, rz - 0.05, x0 + 0.05, y0 + PL + h0 + 0.04, rz + 0.05, railDark);
      // collision: you can't climb or fall off
      const P0 = f.p(x0, 0, zo);
      const P1 = f.p(x1, 0, zo);
      ctx.col.quad(P0.x, P0.z, P1.x, P1.z, Math.min(b0, b1), Math.max(y0, y1) + PL + Math.max(h0, h1));
      const Q0 = f.p(x0, 0, zi);
      const Q1 = f.p(x1, 0, zi);
      ctx.col.quad(Q0.x, Q0.z, Q1.x, Q1.z, Math.min(y0, y1) - 0.2, Math.max(y0, y1) + PL + Math.max(h0, h1));
    }
    // underside + fascia over the street
    if (op) f.quad([x0, y0 - 0.95, -hw - 0.4], [x1, y1 - 0.95, -hw - 0.4], [x1, y1 - 0.95, hw + 0.4], [x0, y0 - 0.95, hw + 0.4], [0, -1, 0], [0.42, 0.41, 0.39]);
  }
  // abutment walls facing the street
  for (const [x, sgn] of [[openLo, -1], [openHi, 1]] as const) {
    if (openHi <= openLo) break;
    const y = yAt(x) - 0.95;
    const a = f.p(x, 0, -hw - 0.4);
    const b = f.p(x, 0, hw + 0.4);
    const g0 = Math.min(ground(x, -hw), ground(x, hw)) - 0.3;
    f.quad([x, g0, -hw - 0.4], [x, g0, hw + 0.4], [x, y, hw + 0.4], [x, y, -hw - 0.4], [-sgn, 0, 0], darkConcrete);
    ctx.col.quad(a.x, a.z, b.x, b.z, g0, y);
  }
  // black bollards at both entrances
  for (const s of [-1, 1]) {
    const bx = s * (L / 2 - 1.0);
    const by = yAt(bx);
    for (const z of [-1.3, 1.3]) {
      f.cyl(bx, z, 0.08, 0.08, by, by + 1.0, 8, [0.08, 0.08, 0.09]);
      f.cyl(bx, z, 0.09, 0.09, by + 0.9, by + 0.93, 8, [0.15, 0.15, 0.16]);
      f.collideBox(bx - 0.1, by, z - 0.1, bx + 0.1, by + 1.0, z + 0.1);
    }
  }
  // tall gray lamp with an arm, near the crown on the south side
  {
    const lx = (openLo + openHi) / 2 + 6;
    const lz = hw + 0.55;
    const ly = yAt(lx) + PL;
    f.cyl(lx, lz, 0.1, 0.075, ly, ly + 7.5, 8, [0.62, 0.63, 0.63]);
    f.box(lx - 0.04, ly + 7.35, lz - 1.6, lx + 0.04, ly + 7.45, lz, [0.62, 0.63, 0.63]);
    f.box(lx - 0.18, ly + 7.18, lz - 1.95, lx + 0.18, ly + 7.38, lz - 1.35, [0.55, 0.56, 0.56]);
    f.box(lx - 0.14, ly + 7.16, lz - 1.9, lx + 0.14, ly + 7.18, lz - 1.4, [1, 0.9, 0.7], 1);
  }
});

// ------------------------------------------------------------------ Franklin Field turf + track + yard lines
registerPlacement('turf', (ctx) => {
  const poly = ctx.poly;
  if (!poly || poly.length < 3) return;
  // principal axis of the turf polygon
  let mx = 0;
  let mz = 0;
  for (const [x, z] of poly) {
    mx += x;
    mz += z;
  }
  mx /= poly.length;
  mz /= poly.length;
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  for (const [x, z] of poly) {
    sxx += (x - mx) ** 2;
    szz += (z - mz) ** 2;
    sxz += (x - mx) * (z - mz);
  }
  const angle = 0.5 * Math.atan2(2 * sxz, sxx - szz); // long axis direction
  ctx.lit.cap(poly, 0.035, [0.62, 0.32, 0.24]); // track-colored base
  const f = new Frame(ctx.lit, ctx.col, ctx.x, ctx.z, -angle);
  // infield
  const fl = 64;
  const fw = 32;
  const oval: [number, number][] = [];
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    const r = Math.cos(a) > 0 ? 1 : 1;
    oval.push([Math.cos(a) * (fl + 4) * r, Math.sin(a) * (fw + 4)]);
  }
  f.flat(oval.map(([x, z]) => [Math.max(-fl - 8, Math.min(fl + 8, x)), z] as [number, number]), 0.04, [0.3, 0.55, 0.24]);
  // mowing stripes + yard lines
  for (let k = -5; k <= 5; k++) {
    const x0 = k * 9.14 - 4.57;
    if (k % 2 === 0) f.flat([[x0, -fw + 7], [x0 + 9.14, -fw + 7], [x0 + 9.14, fw - 7], [x0, fw - 7]], 0.045, [0.34, 0.6, 0.27]);
    f.flat([[k * 9.14 - 0.12, -fw + 7], [k * 9.14 + 0.12, -fw + 7], [k * 9.14 + 0.12, fw - 7], [k * 9.14 - 0.12, fw - 7]], 0.05, [0.95, 0.95, 0.92]);
  }
  // end zones (school colors)
  for (const s of [-1, 1]) {
    const x0 = s * 50.3;
    const x1 = s * 59.4;
    f.flat([[Math.min(x0, x1), -fw + 7], [Math.max(x0, x1), -fw + 7], [Math.max(x0, x1), fw - 7], [Math.min(x0, x1), fw - 7]], 0.05, s > 0 ? [0.6, 0.06, 0.08] : [0.05, 0.13, 0.36]);
  }
  // goal posts
  for (const s of [-1, 1]) {
    const x = s * 59.4;
    f.cyl(x, 0, 0.12, 0.12, 0, 3, 6, [0.95, 0.85, 0.2]);
    f.box(x - 0.08, 3, -2.8, x + 0.08, 3.16, 2.8, [0.95, 0.85, 0.2]);
    f.cyl(x, -2.8, 0.07, 0.07, 3, 9, 4, [0.95, 0.85, 0.2]);
    f.cyl(x, 2.8, 0.07, 0.07, 3, 9, 4, [0.95, 0.85, 0.2]);
  }
});

// ------------------------------------------------------------------ placeholder slot
// An empty glbSlot shows a stand-in until a model is dropped in at assets/statues/<slug>.glb.
// Covenant gets two plain red cylinders (Vedh's call, local-only build).
registerPlacement('glbSlot', (ctx) => {
  const red = [0.7, 0.1, 0.08];
  // centred on Locust Walk (the build puts it there, heading = the walk's, label = its half-width):
  // one 15 m cylinder beyond each edge of the walk
  const half = Number(ctx.label) || 5;
  const nx = Math.cos(ctx.rot);
  const nz = -Math.sin(ctx.rot);
  for (const s of [-1, 1]) {
    const x = ctx.x + nx * s * (half + 1.6);
    const z = ctx.z + nz * s * (half + 1.6);
    ctx.lit.cylinder(x, z, 0.9, 0.9, -0.5, 15, 20, red);
    ctx.col.post(x, z, 0.9, 15.5, 12, -0.5);
  }
});
