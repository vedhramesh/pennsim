// Cars, built from real-world proportions: compact and midsize sedans, a fastback EV, a hatchback,
// a compact and a full-size SUV, a minivan, a pickup, and (rarely) a cargo van and a box truck.
// Generic shapes, no badges. Three of them (the midsize sedan, compact SUV and pickup) are a 2018
// Camry, a 2020 CR-V and a 2019 F-150 with photo textures from Wikimedia Commons (public/cars). Each model is two geometries: the paint (white, tinted per car by
// instance colour) and the trim (glass, tyres, lights, grille, plates) in fixed colours.
import earcut from 'earcut';
import * as THREE from 'three';
import { LitBuilder } from '../world/LitBuilder';

type ZY = [number, number];
type Kind = 'sedan' | 'hatch' | 'suv' | 'van' | 'pickup' | 'box';

interface Spec {
  name: string;
  kind: Kind;
  L: number;
  W: number;
  /** roof height */
  H: number;
  wb: number;
  wr: number;
  /** beltline (bottom of the side windows) */
  belt: number;
  hood: number;
  trunk: number;
  /** windscreen and rear window horizontal run */
  ws: number;
  rw: number;
  /** share of traffic (relative) */
  weight: number;
  /** colour palette: fleet white for work vehicles */
  fleet?: boolean;
  /** pickups: cab length from the windscreen base back, and the top of the bed walls */
  cab?: number;
  bedTop?: number;
  /** photo atlas in public/cars (tools/car-photos.py), credits in public/cars/CREDITS.md */
  photo?: { file: string; bodyLum: number };
}

// dimensions (m) typical of each class of car on US streets
export const CAR_SPECS: Spec[] = [
  { name: 'compact sedan', kind: 'sedan', L: 4.62, W: 1.8, H: 1.43, wb: 2.7, wr: 0.32, belt: 0.92, hood: 1.15, trunk: 0.95, ws: 0.85, rw: 0.62, weight: 18 },
  // 2018-24 Toyota Camry (XV70): length, width, height, wheelbase from the spec sheet; tyre, beltline,
  // hood, deck and pillars measured on the rectified Commons photos (tools/car-photos.py)
  { name: 'midsize sedan', kind: 'sedan', L: 4.88, W: 1.84, H: 1.445, wb: 2.825, wr: 0.33, belt: 1.0, hood: 1.3, trunk: 0.5, ws: 0.62, rw: 1.04, weight: 16, photo: { file: 'camry', bodyLum: 0.823 } },
  { name: 'fastback EV', kind: 'sedan', L: 4.72, W: 1.85, H: 1.44, wb: 2.88, wr: 0.34, belt: 0.92, hood: 1.0, trunk: 0.7, ws: 1.0, rw: 1.05, weight: 6 },
  { name: 'hatchback', kind: 'hatch', L: 4.28, W: 1.79, H: 1.46, wb: 2.63, wr: 0.31, belt: 0.95, hood: 1.0, trunk: 0, ws: 0.8, rw: 0.32, weight: 8 },
  // 2017-22 Honda CR-V (5th gen), same sources as the Camry
  { name: 'compact SUV', kind: 'suv', L: 4.6, W: 1.86, H: 1.69, wb: 2.66, wr: 0.37, belt: 1.15, hood: 1.35, trunk: 0, ws: 0.52, rw: 0.28, weight: 22, photo: { file: 'crv', bodyLum: 0.453 } },
  { name: 'full-size SUV', kind: 'suv', L: 5.35, W: 2.05, H: 1.92, wb: 3.07, wr: 0.4, belt: 1.25, hood: 1.35, trunk: 0, ws: 0.75, rw: 0.18, weight: 7 },
  { name: 'minivan', kind: 'suv', L: 5.15, W: 1.99, H: 1.77, wb: 3.0, wr: 0.36, belt: 1.05, hood: 0.95, trunk: 0, ws: 1.05, rw: 0.22, weight: 6 },
  // 2018-20 Ford F-150 SuperCrew, 5.5 ft bed (the photo's has a tonneau cover), same sources
  { name: 'pickup', kind: 'pickup', L: 5.89, W: 2.03, H: 1.96, wb: 3.68, wr: 0.42, belt: 1.42, hood: 1.75, trunk: 0, ws: 0.55, rw: 0.08, cab: 2.35, bedTop: 1.47, weight: 8, photo: { file: 'f150', bodyLum: 0.258 } },
  { name: 'cargo van', kind: 'van', L: 5.93, W: 2.02, H: 2.5, wb: 3.66, wr: 0.38, belt: 1.15, hood: 0.85, trunk: 0, ws: 0.75, rw: 0, weight: 2.5, fleet: true },
  { name: 'box truck', kind: 'box', L: 7.4, W: 2.4, H: 3.4, wb: 4.2, wr: 0.45, belt: 1.35, hood: 1.0, trunk: 0, ws: 0.4, rw: 0, weight: 0.6, fleet: true },
];

// paint, weighted toward the white / black / grey / silver that fill real streets
const PAINT: [number[], number][] = [
  [[0.92, 0.92, 0.9], 23],
  [[0.06, 0.06, 0.07], 21],
  [[0.38, 0.39, 0.41], 17],
  [[0.68, 0.69, 0.7], 11],
  [[0.12, 0.2, 0.42], 9],
  [[0.55, 0.06, 0.07], 8],
  [[0.2, 0.3, 0.22], 2],
  [[0.35, 0.25, 0.17], 2],
  [[0.75, 0.68, 0.55], 2],
  [[0.85, 0.42, 0.1], 1],
  [[0.86, 0.72, 0.18], 1],
  [[0.3, 0.45, 0.55], 3],
];

const GLASS = [0.1, 0.12, 0.15];
const TYRE = [0.06, 0.06, 0.065];
const HUB = [0.55, 0.56, 0.57];
const TRIM_BLACK = [0.08, 0.08, 0.09];
const HEAD = [0.95, 0.93, 0.85];
const TAIL = [0.7, 0.05, 0.05];
const PLATE = [0.88, 0.88, 0.82];
const BOX = [0.93, 0.93, 0.91];

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function quadN(lit: LitBuilder, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, n: THREE.Vector3, col: number[], e = 0): void {
  const x = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  if (x.dot(n) >= 0) lit.quad(a, b, c, d, col, e);
  else lit.quad(a, d, c, b, col, e);
}

/** Side profile (z, y) extruded across ±hw: both sides plus the skin around it. */
function extrude(lit: LitBuilder, prof: ZY[], hw: number, col: number[]): void {
  const flat = prof.flatMap((p) => [p[0], p[1]]);
  const tris = earcut(flat);
  for (const s of [-1, 1]) {
    const n = V(s, 0, 0);
    for (let k = 0; k < tris.length; k += 3) {
      const P = (i: number) => V(s * hw, prof[tris[k + i]!]![1], prof[tris[k + i]!]![0]);
      let a = P(0);
      let b = P(1);
      let c = P(2);
      const x = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
      if (x.dot(n) < 0) [b, c] = [c, b];
      lit.tri(a, b, c, col);
    }
  }
  // skin: outward normal of each profile edge (the profile's centre is inside)
  let cz = 0;
  let cy = 0;
  for (const p of prof) {
    cz += p[0] / prof.length;
    cy += p[1] / prof.length;
  }
  for (let i = 0; i < prof.length; i++) {
    const p = prof[i]!;
    const q = prof[(i + 1) % prof.length]!;
    let nz = q[1] - p[1];
    let ny = -(q[0] - p[0]);
    if (nz * ((p[0] + q[0]) / 2 - cz) + ny * ((p[1] + q[1]) / 2 - cy) < 0) {
      nz = -nz;
      ny = -ny;
    }
    quadN(lit, V(-hw, p[1], p[0]), V(hw, p[1], p[0]), V(hw, q[1], q[0]), V(-hw, q[1], q[0]), V(0, ny, nz), col);
  }
}

/** Axis-aligned box. */
function box(lit: LitBuilder, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, col: number[], e = 0): void {
  lit.box(x0, y0, z0, x1, y1, z1, col, e);
}

function triN(lit: LitBuilder, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, n: THREE.Vector3, col: number[]): void {
  const x = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  if (x.dot(n) >= 0) lit.tri(a, b, c, col);
  else lit.tri(a, c, b, col);
}

function wheel(lit: LitBuilder, x: number, z: number, r: number, w: number): void {
  const n = 10;
  const s = Math.sign(x);
  const xi = x - (s * w) / 2;
  const xo = x + (s * w) / 2;
  const out = V(s, 0, 0);
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2;
    const a1 = ((k + 1) / n) * Math.PI * 2;
    const P = (xx: number, a: number, rr = r) => V(xx, r + Math.sin(a) * rr, z + Math.cos(a) * rr);
    const am = (a0 + a1) / 2;
    quadN(lit, P(xi, a0), P(xo, a0), P(xo, a1), P(xi, a1), V(0, Math.sin(am), Math.cos(am)), TYRE);
    // outer face: tyre wall, then the hub
    quadN(lit, P(xo, a0), P(xo, a1), P(xo, a1, r * 0.6), P(xo, a0, r * 0.6), out, TYRE);
    triN(lit, V(xo + s * 0.004, r, z), P(xo + s * 0.004, a0, r * 0.6), P(xo + s * 0.004, a1, r * 0.6), out, HUB);
  }
}

export interface CarGeo {
  spec: Spec;
  /** photo atlas extents (see makeCarPhotoMaterial), when the model has a photo */
  photo?: { file: string; bodyLum: number; side: [number, number, number, number]; face: [number, number, number] };
  paint: THREE.BufferGeometry;
  trim: THREE.BufferGeometry;
  /** half length / width for collision and spacing */
  hl: number;
  hw: number;
}

function build(sp: Spec): CarGeo {
  const paint = new LitBuilder();
  const trim = new LitBuilder();
  const W = sp.W;
  const hw = W / 2 - 0.04;
  const L = sp.L;
  const clr = Math.max(0.16, sp.wr * 0.5);
  const white = [1, 1, 1];
  const zFront = L / 2;
  const zRear = -L / 2;
  const zA = zFront - sp.hood; // windscreen base
  let zC = sp.kind === 'sedan' ? zRear + sp.trunk : zRear + 0.12; // rear window base
  if (sp.kind === 'pickup') zC = zA - (sp.cab ?? 2.0);
  if (sp.kind === 'box') zC = zA - 1.6;
  const belt = sp.belt;
  const beltF = belt - (sp.kind === 'van' || sp.kind === 'box' ? 0.05 : 0.14);
  // lower body
  const prof: ZY[] = [
    [zRear + 0.06, clr],
    [zFront - 0.14, clr],
    [zFront, clr + 0.3],
    [zFront - 0.05, beltF],
    [zA, belt],
    [sp.kind === 'sedan' ? zC : zRear + 0.1, belt],
    [zRear, belt - 0.1],
  ];
  if (sp.kind === 'pickup' || sp.kind === 'box') prof.splice(5, 1, [zC, belt]);
  extrude(paint, prof, hw, white);
  // greenhouse
  const top = sp.H;
  const zAt = zA - sp.ws;
  const zCt = zC + sp.rw;
  const rw = hw * (sp.kind === 'van' || sp.kind === 'box' ? 0.97 : 0.84);
  const bw = hw * 0.97;
  const g = sp.kind === 'van' ? white : GLASS;
  const sideGlass = sp.kind === 'van' || sp.kind === 'box' ? white : GLASS;
  // windscreen, rear window, sides, roof
  quadN(trim, V(-bw, belt, zA), V(bw, belt, zA), V(rw, top - 0.04, zAt), V(-rw, top - 0.04, zAt), V(0, sp.ws, top - belt), GLASS);
  if (sp.kind !== 'box') quadN(sp.kind === 'van' ? paint : trim, V(-bw, belt, zC), V(bw, belt, zC), V(rw, top - 0.04, zCt), V(-rw, top - 0.04, zCt), V(0, sp.rw, -(top - belt)), g);
  for (const s of [-1, 1]) {
    const n = V(s, (bw - rw) / (top - belt), 0);
    quadN(sp.kind === 'van' || sp.kind === 'box' ? paint : trim, V(s * bw, belt, zA), V(s * bw, belt, zC), V(s * rw, top - 0.04, zCt), V(s * rw, top - 0.04, zAt), n, sideGlass);
    if (sp.kind === 'van' || sp.kind === 'box') {
      // cab door windows
      const zb = zA - 0.15;
      const zf = zA - Math.min(1.1, (zA - zC) * 0.6);
      quadN(trim, V(s * (bw + 0.006), belt + 0.1, zb), V(s * (bw + 0.006), belt + 0.1, zf), V(s * (bw * 0.5 + rw * 0.5 + 0.006), top * 0.55 + belt * 0.45, zf), V(s * (bw * 0.5 + rw * 0.5 + 0.006), top * 0.55 + belt * 0.45, zb), V(s, 0, 0), GLASS);
    }
    // B-pillar and the paint strip along the roof edge
    if (sp.kind !== 'van' && sp.kind !== 'box') {
      const zm = (zA + zC) / 2 + 0.1;
      quadN(paint, V(s * (bw + 0.004), belt, zm - 0.05), V(s * (bw + 0.004), belt, zm + 0.05), V(s * (rw + 0.004), top - 0.04, zm + 0.05), V(s * (rw + 0.004), top - 0.04, zm - 0.05), n, white);
    }
  }
  quadN(paint, V(-rw, top - 0.04, zAt), V(rw, top - 0.04, zAt), V(rw, top, zCt), V(-rw, top, zCt), V(0, 1, 0), white);
  // pickup bed / box body
  if (sp.kind === 'pickup') {
    const bt = sp.bedTop ?? belt + 0.42;
    box(paint, -hw, belt - 0.02, zRear, -hw + 0.08, bt, zC, white);
    box(paint, hw - 0.08, belt - 0.02, zRear, hw, bt, zC, white);
    box(paint, -hw, belt - 0.02, zRear, hw, bt, zRear + 0.08, white);
    box(trim, -hw + 0.08, belt - 0.02, zRear + 0.08, hw - 0.08, belt, zC, TRIM_BLACK);
  }
  if (sp.kind === 'box') {
    box(trim, -W / 2, clr + 0.25, zRear, W / 2, sp.H, zC - 0.1, BOX);
    box(trim, -W / 2 + 0.1, clr + 0.05, zRear + 0.05, W / 2 - 0.1, clr + 0.3, zC - 0.2, TRIM_BLACK);
  }
  // wheels
  const tw = sp.kind === 'box' ? 0.32 : 0.24;
  for (const z of [sp.wb / 2, -sp.wb / 2]) for (const s of [-1, 1]) wheel(trim, s * (hw - tw / 2 + 0.03), z + (zFront + zRear) * 0, sp.wr, tw);
  // lights, grille, plates, bumpers
  const fz = zFront + 0.005;
  const rz = zRear - 0.005;
  const ly = clr + 0.3 + (beltF - clr - 0.3) * 0.55;
  for (const s of [-1, 1]) {
    quadN(trim, V(s * (hw - 0.05), ly - 0.07, fz - 0.03), V(s * (hw - 0.32), ly - 0.07, fz - 0.01), V(s * (hw - 0.32), ly + 0.06, fz - 0.03), V(s * (hw - 0.05), ly + 0.06, fz - 0.05), V(0, 0, 1), HEAD, 1);
    const ty = sp.kind === 'box' ? clr + 0.5 : belt - 0.22;
    quadN(trim, V(s * (hw - 0.04), ty - 0.08, rz), V(s * (hw - 0.3), ty - 0.08, rz), V(s * (hw - 0.3), ty + 0.08, rz), V(s * (hw - 0.04), ty + 0.08, rz), V(0, 0, -1), TAIL, 1);
  }
  quadN(trim, V(-hw * 0.45, ly - 0.12, fz - 0.02), V(hw * 0.45, ly - 0.12, fz - 0.02), V(hw * 0.45, ly + 0.05, fz - 0.03), V(-hw * 0.45, ly + 0.05, fz - 0.03), V(0, 0, 1), TRIM_BLACK);
  quadN(trim, V(-0.26, clr + 0.12, fz + 0.002), V(0.26, clr + 0.12, fz + 0.002), V(0.26, clr + 0.27, fz + 0.002), V(-0.26, clr + 0.27, fz + 0.002), V(0, 0, 1), PLATE);
  quadN(trim, V(-0.26, clr + 0.25, rz - 0.002), V(0.26, clr + 0.25, rz - 0.002), V(0.26, clr + 0.4, rz - 0.002), V(-0.26, clr + 0.4, rz - 0.002), V(0, 0, -1), PLATE);
  // (the photo cars have their bumpers in the photo)
  if (!sp.photo) {
    box(trim, -hw - 0.01, clr - 0.02, zFront - 0.25, hw + 0.01, clr + 0.12, zFront + 0.02, TRIM_BLACK);
    box(trim, -hw - 0.01, clr - 0.02, zRear - 0.02, hw + 0.01, clr + 0.12, zRear + 0.25, TRIM_BLACK);
  }
  // mirrors
  for (const s of [-1, 1]) box(paint, s > 0 ? hw : -hw - 0.16, belt + 0.02, zA - 0.25, s > 0 ? hw + 0.16 : -hw, belt + 0.16, zA - 0.12, white);
  // same extents as tools/car-photos.py ranges()
  // nose up to the hood's leading edge, tail up to the trunk lid / tailgate (an SUV's tailgate glass too)
  const noseTop = sp.belt - 0.12;
  const tailTop = sp.kind === 'suv' ? sp.H : sp.kind === 'pickup' ? (sp.bedTop ?? belt + 0.42) + 0.01 : sp.belt - 0.08;
  const photo = sp.photo && { ...sp.photo, side: [-L / 2 - 0.1, L / 2 + 0.1, 0, sp.H + 0.1] as [number, number, number, number], face: [W / 2, noseTop, tailTop] as [number, number, number] };
  return { spec: sp, paint: paint.toGeometry(), trim: trim.toGeometry(), hl: L / 2, hw: W / 2, photo };
}

let models: CarGeo[] | null = null;
export const carModels = () => (models ??= CAR_SPECS.map(build));

/** Deterministic pick of a model and a paint for a car with this seed (0..1 values). */
export function pickCar(r1: number, r2: number): { model: number; color: THREE.Color } {
  const total = CAR_SPECS.reduce((a, s) => a + s.weight, 0);
  let t = r1 * total;
  let model = 0;
  for (let i = 0; i < CAR_SPECS.length; i++) {
    t -= CAR_SPECS[i]!.weight;
    if (t <= 0) {
      model = i;
      break;
    }
  }
  const sp = CAR_SPECS[model]!;
  let col = PAINT[0]![0];
  if (sp.fleet && r2 < 0.8) col = [0.94, 0.94, 0.92];
  else {
    const pt = PAINT.reduce((a, p) => a + p[1], 0);
    let u = (sp.fleet ? (r2 - 0.8) / 0.2 : r2) * pt;
    for (const [c, w] of PAINT) {
      u -= w;
      if (u <= 0) {
        col = c;
        break;
      }
    }
  }
  return { model, color: new THREE.Color(col[0]!, col[1]!, col[2]!) };
}

const h01 = (x: number, z: number, k: number) => {
  const v = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453;
  return v - Math.floor(v);
};
/** The car parked at (x, z): the same every time (renderer and collision agree). */
export const parkedPick = (x: number, z: number) => pickCar(h01(x, z, 1), h01(x, z, 2));
