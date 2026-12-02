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
import { LitBuilder } from '../world/LitBuilder';
import { getWalkMaterial, makeLitMaterial } from '../render/materials';
import { ribbon } from '../world/walks';
import { registerPlacement } from './index';
import { heightAt, registerDeck } from '../world/terrain';
import { LOCUST_Y } from '../world/streetBits';
import { COL } from './kit';
import { BI } from '../player/skeleton';
import { Human, M, type Look, type RideTargets } from '../player/Human';

/** Local frame: rotation about Y by `theta` (local +z -> world (sin θ, cos θ)), then translate. */
export class Frame {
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
export const frameFor = (ctx: { lit: LitBuilder; col: ColBuilder; x: number; z: number; rot: number }) => new Frame(ctx.lit, ctx.col, ctx.x, ctx.z, Math.PI - ctx.rot);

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

// ------------------------------------------------------------------ the compass at 37th & Locust
// From Vedh's photo: a light grey granite disc about 3.4 m across set in a square slab of dark grey
// granite (square to Locust Walk). Outside in: a light ring of 16 slabs with N, E, S and W cut in
// it (tops toward the middle), a dark band, a light field, a dark eight-point star (long points at
// N / E / S / W out to the ring, short ones between), pink granite at the four in-between points
// (a block on the dark band with a small diamond inside it), and a pink disc in the middle.
// Built in world space: north is -z, east is +x. ctx.label carries Locust's bearing at the spot.
registerPlacement('compass', (ctx) => {
  const R = 1.7;
  // its own mesh: the inlay material pulls it toward the camera past the walk ribbons, which are
  // themselves pulled a few cm (getWalkMaterial), else Locust's bricks draw over it from above
  const lit = new LitBuilder();
  const cx = ctx.x;
  const cz = ctx.z;
  const l0 = 0;
  // compass bearing (degrees from north, clockwise) -> world direction
  const dirOf = (deg: number): [number, number] => [Math.sin((deg * Math.PI) / 180), -Math.cos((deg * Math.PI) / 180)];
  const at = (deg: number, r: number): [number, number] => {
    const d = dirOf(deg);
    return [cx + d[0] * r, cz + d[1] * r];
  };
  const LIGHT = [0.7, 0.69, 0.66];
  const DARK = [0.36, 0.36, 0.37];
  const SLAB = [0.4, 0.4, 0.41];
  const PINK = [0.66, 0.52, 0.48];
  const CUT = [0.22, 0.22, 0.23];
  const JOINT = [0.5, 0.5, 0.49];
  const disc = (r0: number, r1: number, y: number, col: number[], a0 = 0, a1 = 360, n = 48) => {
    // an annulus (or a pie slice of one) as quads
    const k = Math.max(2, Math.ceil((n * (a1 - a0)) / 360));
    for (let i = 0; i < k; i++) {
      const b0 = a0 + ((a1 - a0) * i) / k;
      const b1 = a0 + ((a1 - a0) * (i + 1)) / k;
      const ring: [number, number][] = r0 > 1e-4 ? [at(b0, r0), at(b0, r1), at(b1, r1), at(b1, r0)] : [at(b0, r1), at(b1, r1), [cx, cz]];
      lit.cap(ring, y, col);
    }
  };
  // the dark square slab, edges along Locust
  const along = Number(ctx.label ?? 99);
  const S = 2.35;
  {
    // as a grid, so it can follow the paving's height closely (see the end)
    const u = dirOf(along);
    const v = dirOf(along + 90);
    const n = 6;
    const pt = (i: number, j: number): [number, number] => {
      const a = -S + (2 * S * i) / n;
      const b = -S + (2 * S * j) / n;
      return [cx + u[0] * a + v[0] * b, cz + u[1] * a + v[1] * b];
    };
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) lit.cap([pt(i, j), pt(i + 1, j), pt(i + 1, j + 1), pt(i, j + 1)], 0.018, SLAB);
  }
  // the light ring, its 16 joints, and the letters
  disc(R * 0.78, R, 0.022, LIGHT, 0, 360, 64);
  for (let k = 0; k < 16; k++) {
    const a = k * 22.5 + 11.25;
    const p0 = at(a - 0.6, R * 0.78);
    const p1 = at(a - 0.6, R);
    const p2 = at(a + 0.6, R);
    const p3 = at(a + 0.6, R * 0.78);
    lit.cap([p0, p1, p2, p3], 0.0235, JOINT);
  }
  // letters: strokes in a 1 x 1 box (x right, y up), drawn with their tops toward the middle
  const LETTERS: Record<string, [number, number][][]> = {
    N: [[[0.1, 0], [0.1, 1]], [[0.1, 1], [0.9, 0]], [[0.9, 0], [0.9, 1]]],
    E: [[[0.15, 0], [0.15, 1]], [[0.15, 1], [0.85, 1]], [[0.15, 0.5], [0.7, 0.5]], [[0.15, 0], [0.85, 0]]],
    W: [[[0, 1], [0.25, 0]], [[0.25, 0], [0.5, 0.6]], [[0.5, 0.6], [0.75, 0]], [[0.75, 0], [1, 1]]],
    S: [[[0.88, 0.85], [0.7, 0.98], [0.3, 0.98], [0.12, 0.82], [0.15, 0.62], [0.35, 0.52], [0.7, 0.46], [0.88, 0.32], [0.88, 0.14], [0.68, 0.01], [0.28, 0.01], [0.1, 0.15]]],
  };
  const letter = (ch: string, bearing: number) => {
    const h = 0.25;
    const wdt = ch === 'W' ? 0.3 : 0.2;
    const rc = R * 0.89;
    const out = dirOf(bearing); // up the letter is toward the middle: -out
    const right: [number, number] = [-out[1], out[0]];
    // reading it from outside, standing at the letter facing the middle: right is (-out rotated)
    const P = (x: number, y: number): [number, number] => {
      const lx = (x - 0.5) * wdt;
      const ly = (y - 0.5) * h;
      return [cx + out[0] * (rc - ly) - right[0] * lx, cz + out[1] * (rc - ly) - right[1] * lx];
    };
    for (const stroke of LETTERS[ch]!) {
      for (let i = 0; i + 1 < stroke.length; i++) {
        const a = P(stroke[i]![0], stroke[i]![1]);
        const b = P(stroke[i + 1]![0], stroke[i + 1]![1]);
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const l = Math.hypot(dx, dz) || 1;
        const t = 0.018;
        const nx = (-dz / l) * t;
        const nz = (dx / l) * t;
        lit.cap([[a[0] - nx - (dx / l) * t * 0.5, a[1] - nz - (dz / l) * t * 0.5], [b[0] - nx + (dx / l) * t * 0.5, b[1] - nz + (dz / l) * t * 0.5], [b[0] + nx + (dx / l) * t * 0.5, b[1] + nz + (dz / l) * t * 0.5], [a[0] + nx - (dx / l) * t * 0.5, a[1] + nz - (dz / l) * t * 0.5]], 0.025, CUT);
      }
    }
  };
  letter('N', 0);
  letter('E', 90);
  letter('S', 180);
  letter('W', 270);
  // dark band and the light field inside it
  disc(R * 0.6, R * 0.78, 0.022, DARK, 0, 360, 64);
  disc(0, R * 0.6, 0.022, LIGHT, 0, 360, 64);
  // the star: long points at the cardinals, short ones between; each point is two triangles
  for (let k = 0; k < 8; k++) {
    const a = k * 45;
    const long = k % 2 === 0;
    const tip = at(a, long ? R * 0.78 : R * 0.5);
    const l = at(a - 22.5, R * 0.2);
    const r = at(a + 22.5, R * 0.2);
    lit.cap([[cx, cz], l, tip], 0.0245, DARK);
    lit.cap([[cx, cz], tip, r], 0.0245, long ? [0.33, 0.33, 0.34] : [0.39, 0.39, 0.4]);
  }
  // pink at the in-between points: a block across the dark band, a small diamond inside it
  for (let k = 0; k < 4; k++) {
    const a = 45 + k * 90;
    disc(R * 0.6, R * 0.78, 0.0255, PINK, a - 7, a + 7, 4);
    const c = at(a, R * 0.54);
    const d = 0.1;
    const u = dirOf(a);
    const v: [number, number] = [-u[1], u[0]];
    lit.cap([[c[0] + u[0] * d, c[1] + u[1] * d], [c[0] + v[0] * d, c[1] + v[1] * d], [c[0] - u[0] * d, c[1] - u[1] * d], [c[0] - v[0] * d, c[1] - v[1] * d]], 0.0255, PINK);
  }
  // the pink disc in the middle
  disc(0, R * 0.16, 0.026, PINK, 0, 360, 32);
  // Set into the paving, just proud of Locust's bricks. Locust's ribbon is 10 m wide with one
  // vertex each side, so across the walk it's a straight line between the ground heights at its
  // two edges (not the ground's own curve): follow that line, else the bricks cover the stone.
  // (The compass sits on Locust's centre line; the game lifts placements by heightAt(centre).)
  const h0 = heightAt(cx, cz);
  const u = dirOf(along);
  const v = dirOf(along + 90);
  const HW = 5;
  for (let i = l0; i < lit.pos.length; i += 3) {
    const x = lit.pos[i]!;
    const z = lit.pos[i + 2]!;
    const a = (x - cx) * u[0] + (z - cz) * u[1];
    const t = (x - cx) * v[0] + (z - cz) * v[1];
    const ex = cx + u[0] * a;
    const ez = cz + u[1] * a;
    const hA = heightAt(ex - v[0] * HW, ez - v[1] * HW);
    const hB = heightAt(ex + v[0] * HW, ez + v[1] * HW);
    const line = hA + ((hB - hA) * (t + HW)) / (2 * HW);
    const ground = heightAt(x, z);
    lit.pos[i + 1] = lit.pos[i + 1]! - 0.018 + Math.max(line, ground) - h0 + LOCUST_Y + 0.016;
  }
  const mesh = new THREE.Mesh(lit.toGeometry(), makeLitMaterial({ side: THREE.DoubleSide, inlay: true }));
  ctx.extras.push(mesh);
});

// ------------------------------------------------------------------ seated Benjamin Franklin (John J. Boyle, 1899 - public domain)
// The 1899 seated Franklin by John J. Boyle (public domain), matched to Commons photos (see
// DECISIONS): an open knee-length coat over a waistcoat, long hair, sitting upright in an armchair
// with the coat falling over the seat to the base; right hand on the right knee holding a tricorn
// hat, left hand on a cane by the chair arm, left foot forward. The body is the game's own person
// model posed seated and frozen, about 1.5x life. Granite pedestal: base slab, plinth, a die with
// corner piers ending in scroll consoles and a blank recessed panel (no inscription: we don't have
// it verbatim), a moulded cap, then the bronze plinth plate.
registerPlacement('franklinStatue', (ctx) => {
  const f = frameFor(ctx);
  const granite = [0.66, 0.64, 0.6];
  const graniteD = [0.58, 0.56, 0.52];
  // pedestal
  f.box(-1.3, 0, -1.3, 1.3, 0.22, 1.3, graniteD, 0, true);
  f.box(-1.04, 0.22, -1.04, 1.04, 0.5, 1.04, granite, 0, true);
  f.box(-0.98, 0.5, -0.98, 0.98, 0.56, 0.98, granite);
  f.box(-0.92, 0.56, -0.92, 0.92, 0.62, 0.92, graniteD);
  f.box(-0.8, 0.62, -0.8, 0.8, 2.2, 0.8, granite, 0, true);
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      // corner pier, topped by a scroll console stepping out under the cap
      const x0 = sx < 0 ? -0.9 : 0.62;
      const z0 = sz < 0 ? -0.9 : 0.62;
      f.box(x0, 0.62, z0, x0 + 0.28, 1.86, z0 + 0.28, granite);
      const steps: [number, number, number][] = [
        [1.86, 1.96, 0.015],
        [1.96, 2.06, 0.04],
        [2.06, 2.14, 0.065],
        [2.14, 2.2, 0.085],
      ];
      for (const [y0, y1, o] of steps) f.box(x0 - (sx < 0 ? o : 0), y0, z0 - (sz < 0 ? o : 0), x0 + 0.28 + (sx > 0 ? o : 0), y1, z0 + 0.28 + (sz > 0 ? o : 0), granite);
    }
  // recessed panel with a raised border, each face
  for (let k = 0; k < 4; k++) {
    const g = new Frame(ctx.lit, ctx.col, ctx.x, ctx.z, Math.PI - ctx.rot + (k * Math.PI) / 2);
    g.box(-0.5, 0.86, 0.8, 0.5, 0.92, 0.83, granite);
    g.box(-0.5, 1.7, 0.8, 0.5, 1.76, 0.83, granite);
    g.box(-0.5, 0.92, 0.8, -0.44, 1.7, 0.83, granite);
    g.box(0.44, 0.92, 0.8, 0.5, 1.7, 0.83, granite);
    g.box(-0.44, 0.92, 0.79, 0.44, 1.7, 0.805, graniteD);
  }
  f.box(-0.96, 2.2, -0.96, 0.96, 2.27, 0.96, granite);
  f.box(-1.02, 2.27, -1.02, 1.02, 2.32, 1.02, graniteD);
  f.box(-1.07, 2.32, -1.07, 1.07, 2.5, 1.07, granite, 0, true);
  f.box(-1.03, 2.5, -1.03, 1.03, 2.55, 1.03, granite);
  // bronze plate
  const plate = [0.2, 0.17, 0.13];
  f.box(-0.8, 2.55, -0.78, 0.8, 2.63, 0.78, plate);

  // ---- the figure (model frame: faces +z, his left is +x, life-size metres)
  const S = 1.5;
  const Y0 = 2.63;
  const ZO = -0.16;
  const at = (x: number, y: number, z: number) => f.p(x * S, Y0 + y * S, (z + ZO) * S);
  const dirW = (x: number, y: number, z: number) => f.p(x, y, z).sub(f.p(0, 0, 0));
  const BR = [0.33, 0.26, 0.19];
  const BRx = [0.4, 0.32, 0.23]; // face and hands catch the light (rubbed and polished)
  const BRd = [0.25, 0.2, 0.15];
  const shade = (c: number[], ny: number) => {
    const k = ny < 0 ? 0.78 + 0.22 * (1 + ny) : 1;
    const g = Math.max(0, ny) * 0.18; // a little verdigris on the tops
    return [c[0]! * k * (1 - g) + 0.27 * g, c[1]! * k * (1 - g) + 0.33 * g, c[2]! * k * (1 - g) + 0.26 * g];
  };
  const pose: RideTargets = {
    hips: new THREE.Vector3(0, 0.6, 0),
    feet: [new THREE.Vector3(-0.19, 0.008, 0.4), new THREE.Vector3(0.15, 0.008, 0.6)],
    grips: [new THREE.Vector3(-0.2, 0.6, 0.38), new THREE.Vector3(0.31, 0.71, 0.27)],
    lean: -0.04,
  };
  const look: Look = {
    skin: BR,
    hair: BR,
    hairStyle: 'long',
    top: { kind: 'overcoat', color: BR, m: M.wool, hemY: 0.5, ease: 0.03, collar: 'coat', rib: BR },
    shirt: BR,
    pants: { m: M.wool, color: BR, fit: 'straight' },
    shoes: { kind: 'chelsea', color: BR, sole: BR },
    pack: null,
    shape: { shoulder: 1, hip: 1.08, waist: 1.18, bust: 0 },
  };
  const body = Human.bake(look, pose);
  const lit = ctx.lit;
  const base = lit.pos.length / 3;
  for (let i = 0; i < body.mat.length; i++) {
    const p = at(body.pos[i * 3]!, body.pos[i * 3 + 1]!, body.pos[i * 3 + 2]!);
    const n = dirW(body.nrm[i * 3]!, body.nrm[i * 3 + 1]!, body.nrm[i * 3 + 2]!);
    const m = body.mat[i]!;
    const c = shade(m === M.skin ? BRx : m === M.hair ? BRd : BR, body.nrm[i * 3 + 1]!);
    lit.pos.push(p.x, p.y, p.z);
    lit.nrm.push(n.x, n.y, n.z);
    lit.col.push(c[0]!, c[1]!, c[2]!);
    lit.emis.push(0);
  }
  for (const i of body.index) lit.idx.push(base + i);

  // world-space quad / rod helpers for the bronze bits (model-frame points)
  const quadM = (a: number[], b: number[], c: number[], d: number[], out: number[], color: number[]) => {
    const A = at(a[0]!, a[1]!, a[2]!);
    const B = at(b[0]!, b[1]!, b[2]!);
    const C = at(c[0]!, c[1]!, c[2]!);
    const D = at(d[0]!, d[1]!, d[2]!);
    const cr = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(C, A));
    if (cr.dot(dirW(out[0]!, out[1]!, out[2]!)) >= 0) lit.quad(A, B, C, D, color);
    else lit.quad(A, D, C, B, color);
  };
  const boxM = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number[]) => {
    quadM([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0], shade(color, 1));
    quadM([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], color);
    quadM([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [0, 0, -1], color);
    quadM([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], [1, 0, 0], color);
    quadM([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], color);
  };
  const rod = (a: THREE.Vector3, b: THREE.Vector3, r: number, color: number[], sides = 6) => {
    const ax = new THREE.Vector3().subVectors(b, a).normalize();
    const u = new THREE.Vector3(1, 0, 0).cross(ax);
    if (u.lengthSq() < 1e-4) u.set(0, 0, 1).cross(ax);
    u.normalize();
    const v = new THREE.Vector3().crossVectors(ax, u);
    for (let i = 0; i < sides; i++) {
      const t0 = (i / sides) * Math.PI * 2;
      const t1 = ((i + 1) / sides) * Math.PI * 2;
      const o0 = u.clone().multiplyScalar(Math.cos(t0) * r).addScaledVector(v, Math.sin(t0) * r);
      const o1 = u.clone().multiplyScalar(Math.cos(t1) * r).addScaledVector(v, Math.sin(t1) * r);
      const mid = o0.clone().add(o1);
      quadM([a.x + o0.x, a.y + o0.y, a.z + o0.z], [a.x + o1.x, a.y + o1.y, a.z + o1.z], [b.x + o1.x, b.y + o1.y, b.z + o1.z], [b.x + o0.x, b.y + o0.y, b.z + o0.z], [mid.x, mid.y, mid.z], color);
    }
  };

  // ---- armchair, mostly under the coat: seat, arms on turned front posts, a back to mid-back
  boxM(-0.3, 0.36, -0.32, 0.3, 0.45, 0.2, BRd);
  boxM(-0.3, 0.45, -0.36, 0.3, 1.0, -0.3, BRd);
  boxM(-0.32, 0.98, -0.38, 0.32, 1.04, -0.28, BR);
  for (const sx of [-1, 1]) {
    boxM(sx * 0.3 - 0.035, 0.66, -0.34, sx * 0.3 + 0.035, 0.7, 0.24, BR);
    rod(new THREE.Vector3(sx * 0.3, 0, 0.2), new THREE.Vector3(sx * 0.3, 0.68, 0.2), 0.028, BR, 8);
    rod(new THREE.Vector3(sx * 0.3, 0.45, -0.31), new THREE.Vector3(sx * 0.3, 0.67, -0.31), 0.022, BR, 6);
  }
  // the coat falling over the seat: down each side and between the legs to the plate
  for (const sx of [-1, 1]) {
    quadM([sx * 0.29, 0.47, -0.3], [sx * 0.29, 0.47, 0.18], [sx * 0.35, 0.01, 0.24], [sx * 0.35, 0.01, -0.33], [sx, 0, 0], BR);
    quadM([sx * 0.29, 0.47, 0.18], [sx * 0.12, 0.45, 0.24], [sx * 0.16, 0.01, 0.3], [sx * 0.35, 0.01, 0.24], [0, 0, 1], BR);
  }
  quadM([-0.12, 0.45, 0.24], [0.12, 0.45, 0.24], [0.16, 0.01, 0.3], [-0.16, 0.01, 0.3], [0, 0, 1], BRd);

  // ---- cane in the left hand, down by the chair's front post
  const hL = body.joints[BI.handL]!;
  const top = new THREE.Vector3(hL.x + 0.01, hL.y - 0.05, hL.z + 0.06);
  rod(top, new THREE.Vector3(top.x + 0.02, 0.0, top.z + 0.12), 0.011, BRd, 6);
  rod(new THREE.Vector3(top.x - 0.03, top.y + 0.015, top.z), new THREE.Vector3(top.x + 0.035, top.y + 0.015, top.z), 0.018, BR, 6);

  // ---- tricorn hat held upright against the outside of the right knee, crown turned out, one
  // corner up under his hand (as in the photos)
  const knee = body.joints[BI.shinR]!;
  const hc = new THREE.Vector3(knee.x - 0.1, knee.y - 0.07, knee.z - 0.03);
  const hatUp = new THREE.Vector3(-1, -0.12, 0.08).normalize(); // crown axis
  const hatF = new THREE.Vector3(0, 0, 1).addScaledVector(hatUp, -hatUp.z).normalize();
  const hatS = new THREE.Vector3().crossVectors(hatUp, hatF);
  const hp = (r: number, ang: number, h: number) =>
    hc.clone().addScaledVector(hatF, Math.cos(ang) * r).addScaledVector(hatS, Math.sin(ang) * r).addScaledVector(hatUp, h);
  const crownR = 0.085;
  for (let i = 0; i < 10; i++) {
    const a0 = (i / 10) * Math.PI * 2;
    const a1 = ((i + 1) / 10) * Math.PI * 2;
    const p = [hp(crownR, a0, 0), hp(crownR, a1, 0), hp(crownR * 0.95, a1, 0.1), hp(crownR * 0.95, a0, 0.1)];
    const out = hp(1, (a0 + a1) / 2, 0).sub(hc);
    quadM([p[0]!.x, p[0]!.y, p[0]!.z], [p[1]!.x, p[1]!.y, p[1]!.z], [p[2]!.x, p[2]!.y, p[2]!.z], [p[3]!.x, p[3]!.y, p[3]!.z], [out.x, out.y, out.z], BR);
    const c = hp(0, 0, 0.1);
    const q = [hp(crownR * 0.95, a0, 0.1), hp(crownR * 0.95, a1, 0.1)];
    quadM([c.x, c.y, c.z], [q[0]!.x, q[0]!.y, q[0]!.z], [q[1]!.x, q[1]!.y, q[1]!.z], [c.x, c.y, c.z], [hatUp.x, hatUp.y, hatUp.z], BR);
  }
  // brim cocked up on three sides into a triangle
  const corner = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3].map((a) => a + Math.PI / 2);
  for (let i = 0; i < 3; i++) {
    const a0 = corner[i]!;
    const a1 = corner[(i + 1) % 3]!;
    const b0 = hp(0.18, a0, 0.0);
    const b1 = hp(0.18, a1, 0.0);
    const t0 = hp(0.2, a0, 0.085);
    const t1 = hp(0.2, a1, 0.085);
    const out = hp(1, (a0 + a1) / 2, 0).sub(hc);
    quadM([b0.x, b0.y, b0.z], [b1.x, b1.y, b1.z], [t1.x, t1.y, t1.z], [t0.x, t0.y, t0.z], [out.x, out.y, out.z], BR);
    const c = hc;
    quadM([c.x, c.y, c.z], [b0.x, b0.y, b0.z], [b1.x, b1.y, b1.z], [c.x, c.y, c.z], [-hatUp.x, -hatUp.y, -hatUp.z], BRd);
  }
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
  // openings in the railing (and its curb) where a building's door opens onto the deck (build-data)
  const gaps = ctx.gaps ?? [];
  const inGap = (a: number, b: number, s: number) => {
    for (let k = 0; k + 2 < gaps.length; k += 3) if (gaps[k + 2] === s && b > gaps[k]! && a < gaps[k + 1]!) return true;
    return false;
  };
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
      if (inGap(x0, x1, s)) continue;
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
