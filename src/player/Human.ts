// The player: an original procedural human (1.78 m), anatomically proportioned, dressed in one of
// a few outfits, animated from motion capture (anims.json, CMU mocap retargeted by
// tools/mocap.ts). The model faces +z; its left is +x.
//
// Shapes: every part is a loft of cross-sections around the bind-pose bones. A cross-section has
// separate half-depths in front and behind plus Gaussian "muscle" bumps (pecs, shoulder blades,
// glutes...), so silhouettes read as a body rather than as tubes. Garments aren't the body
// painted: they're their own lofts that hang the way cloth does (straight down from the chest,
// straight down past the calf), with ease, cuffs, hems and a few folds.
//
// Skinning: weights come from each vertex's distance to the bones a part may follow
// (an envelope, ~bias/d^4, strongest 4), which gives soft knees, elbows and shoulders.
import * as THREE from 'three';
import { makeHumanMaterial } from '../render/humanMaterial';
import { makeLitMaterial } from '../render/materials';
import animData from './anims.json';
import { BI, BIND, BIND_TIP, BONE_NAMES, LANDMARK as J, PARENT, mirrorX, type BoneName, type V3 } from './skeleton';

/** 'overcoat' is for the people walking about (their coats come in their own colours); the player picks from OUTFITS. */
export type OutfitId = 'quarterzip' | 'hoodie' | 'puffer' | 'overcoat';
export const OUTFITS: { id: OutfitId; name: string }[] = [
  { id: 'quarterzip', name: 'Quarter-zip + jeans' },
  { id: 'hoodie', name: 'Hoodie + joggers' },
  { id: 'puffer', name: 'Puffer + chinos' },
];
/** An outfit the player can wear (anything else, e.g. an old saved choice, falls back to the first). */
export const playerOutfit = (id: string | null | undefined): OutfitId => (OUTFITS.some((o) => o.id === id) ? (id as OutfitId) : OUTFITS[0]!.id);
export const SKINS: { name: string; rgb: number[] }[] = [
  { name: 'Light', rgb: [0.93, 0.76, 0.64] },
  { name: 'Light-medium', rgb: [0.85, 0.64, 0.5] },
  { name: 'Medium', rgb: [0.71, 0.5, 0.36] },
  { name: 'Medium-deep', rgb: [0.55, 0.37, 0.25] },
  { name: 'Deep', rgb: [0.36, 0.24, 0.17] },
];

// material ids (humanMaterial.ts)
export const M = {
  skin: 0,
  hair: 1,
  knit: 2,
  rib: 3,
  denim: 4,
  chino: 5,
  wool: 6,
  puffer: 7,
  leather: 8,
  sneaker: 9,
  nylon: 10,
  shirt: 11,
  fleece: 12,
  sole: 13,
  elastic: 14,
  metal: 15,
} as const;
// part ids (aMat.w)
export const P = { torso: 0, armL: 1, armR: 2, legL: 3, legR: 4, head: 5, hand: 6, foot: 7, pack: 8, strap: 9, collar: 10, hair: 11, ear: 12, coatSkirt: 13, neck: 14 } as const;

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => mul(a, 1 / (len(a) || 1));
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const sstep = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const gauss = (x: number, c: number, s: number) => Math.exp(-((x - c) * (x - c)) / (s * s));
/** angular distance, wrapping */
const adist = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const gaussA = (a: number, c: number, s: number) => gauss(adist(a, c), 0, s);

// ------------------------------------------------------------------ mesh + envelope skinning
type Cand = [number, number]; // bone, bias

function segDist(p: V3, a: V3, b: V3): number {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return len(sub(p, lerp3(a, b, t)));
}

class MeshB {
  pos: number[] = [];
  col: number[] = [];
  mat: number[] = [];
  si: number[] = [];
  sw: number[] = [];
  idx: number[] = [];
  seams: [number, number][] = [];

  vert(p: V3, c: number[], m: number[], cands: Cand[]): number {
    // envelope weights: bias / d^4 over the allowed bones, keep the 4 strongest
    const ws = cands.map(([b, bias]) => {
      const d = Math.max(0.012, segDist(p, BIND[b]!, BIND_TIP[b]!));
      return [b, bias / (d * d * d * d)] as [number, number];
    });
    ws.sort((x, y) => y[1] - x[1]);
    const top = ws.slice(0, 4);
    const sum = top.reduce((s, x) => s + x[1], 0) || 1;
    for (let k = 0; k < 4; k++) {
      this.si.push(top[k]?.[0] ?? 0);
      this.sw.push(top[k] ? top[k]![1] / sum : 0);
    }
    this.pos.push(p[0], p[1], p[2]);
    this.col.push(c[0]!, c[1]!, c[2]!);
    this.mat.push(m[0]!, m[1]!, m[2]!, m[3]!);
    return this.pos.length / 3 - 1;
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aMat', new THREE.Float32BufferAttribute(this.mat, 4));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    const n = g.getAttribute('normal') as THREE.BufferAttribute;
    for (const [a, b] of this.seams) {
      const x = n.getX(a) + n.getX(b);
      const y = n.getY(a) + n.getY(b);
      const z = n.getZ(a) + n.getZ(b);
      const l = Math.hypot(x, y, z) || 1;
      n.setXYZ(a, x / l, y / l, z / l);
      n.setXYZ(b, x / l, y / l, z / l);
    }
    g.computeBoundingSphere();
    return g;
  }
}

/** A cross-section. Angle a: 0 = the part's front (az), +π/2 = its left (ax). */
interface Ring {
  c: V3;
  ax: V3;
  az: V3;
  rx: number;
  /** half-depth in front / behind */
  rf: number;
  rb: number;
  /** superellipse exponent (2 = ellipse) */
  pw?: number;
  /** extra radius by angle */
  bump?: (a: number) => number;
  v: number;
  color: number[];
  m: number;
}

function ringPoint(r: Ring, a: number): V3 {
  const pw = r.pw ?? 2;
  const s = Math.sin(a);
  const c = Math.cos(a);
  const k = 2 / pw;
  const sx = Math.sign(s) * Math.pow(Math.abs(s), k);
  const sz = Math.sign(c) * Math.pow(Math.abs(c), k);
  const e = r.bump ? r.bump(a) : 0;
  return add(r.c, add(mul(r.ax, (r.rx + e) * sx), mul(r.az, ((c >= 0 ? r.rf : r.rb) + e) * sz)));
}

function loft(m: MeshB, rings: Ring[], part: number, cands: Cand[] | ((p: V3) => Cand[]), opts: { capStart?: boolean; capEnd?: boolean; seg?: number } = {}): void {
  const seg = opts.seg ?? 16;
  const cf = typeof cands === 'function' ? cands : () => cands;
  const rows: number[][] = [];
  for (const r of rings) {
    const row: number[] = [];
    for (let k = 0; k <= seg; k++) {
      const a = Math.PI + (k / seg) * Math.PI * 2; // seam at the back
      const u = (((a / (Math.PI * 2)) % 1) + 1) % 1;
      const p = ringPoint(r, a);
      row.push(m.vert(p, r.color, [r.m, u, r.v, part], cf(p)));
    }
    m.seams.push([row[0]!, row[seg]!]);
    rows.push(row);
  }
  const P3 = (i: number): V3 => [m.pos[i * 3]!, m.pos[i * 3 + 1]!, m.pos[i * 3 + 2]!];
  let flip = false;
  if (rows.length > 1) {
    let acc = 0;
    for (let k = 0; k < seg; k += Math.max(1, seg >> 2)) {
      const a = P3(rows[0]![k]!);
      const b = P3(rows[1]![k]!);
      const c = P3(rows[0]![k + 1]!);
      acc += dot(cross(sub(b, a), sub(c, a)), sub(a, rings[0]!.c));
    }
    flip = acc < 0;
  }
  for (let i = 0; i < rows.length - 1; i++) {
    const A = rows[i]!;
    const Bv = rows[i + 1]!;
    for (let k = 0; k < seg; k++) {
      if (flip) m.idx.push(A[k]!, A[k + 1]!, Bv[k]!, A[k + 1]!, Bv[k + 1]!, Bv[k]!);
      else m.idx.push(A[k]!, Bv[k]!, A[k + 1]!, A[k + 1]!, Bv[k]!, Bv[k + 1]!);
    }
  }
  const along = rings.length > 1 ? sub(rings[rings.length - 1]!.c, rings[0]!.c) : ([0, 1, 0] as V3);
  const cap = (row: number[], r: Ring, outward: V3) => {
    const c = m.vert(r.c, r.color, [r.m, 0, r.v, part], cf(r.c));
    const a = P3(row[0]!);
    const b = P3(row[Math.max(1, seg >> 2)]!);
    const ok = dot(cross(sub(a, r.c), sub(b, r.c)), outward) > 0;
    for (let k = 0; k < seg; k++) {
      if (ok) m.idx.push(c, row[k]!, row[k + 1]!);
      else m.idx.push(c, row[k + 1]!, row[k]!);
    }
  };
  if (opts.capStart) cap(rows[0]!, rings[0]!, mul(along, -1));
  if (opts.capEnd) cap(rows[rows.length - 1]!, rings[rings.length - 1]!, along);
}

/** Axes for a limb running along `dir`: az = `front` made perpendicular, ax = the model's left. */
function limbAxes(dir: V3, front: V3 = [0, 0, 1]): { ax: V3; az: V3 } {
  const d = norm(dir);
  let az = norm(sub(front, mul(d, dot(front, d))));
  if (len(sub(front, mul(d, dot(front, d)))) < 0.05) az = norm(cross([1, 0, 0], d));
  let ax = norm(cross(d, az));
  if (ax[0] < 0 && Math.abs(ax[0]) > 0.2) ax = mul(ax, -1);
  return { ax, az };
}

// ------------------------------------------------------------------ body shapes
/** Torso rows: y, half-width, half-depth front, half-depth back, centre z. Adult man, medium build
 *  (hips ~98 cm round, waist ~85 cm, chest ~100 cm). */
const TORSO: number[][] = [
  [0.775, 0.148, 0.08, 0.092, -0.004],
  [0.82, 0.165, 0.09, 0.104, -0.006],
  [0.87, 0.176, 0.097, 0.11, -0.008],
  [0.92, 0.178, 0.1, 0.108, -0.01],
  [0.97, 0.17, 0.1, 0.1, -0.012],
  [1.02, 0.158, 0.102, 0.094, -0.014],
  [1.07, 0.152, 0.104, 0.092, -0.016],
  [1.12, 0.155, 0.106, 0.095, -0.018],
  [1.18, 0.163, 0.11, 0.1, -0.021],
  [1.24, 0.172, 0.116, 0.106, -0.024],
  [1.3, 0.178, 0.119, 0.11, -0.027],
  [1.35, 0.177, 0.113, 0.11, -0.029],
  [1.39, 0.174, 0.1, 0.104, -0.031],
  [1.425, 0.168, 0.087, 0.096, -0.033],
  [1.45, 0.148, 0.073, 0.085, -0.036],
  [1.475, 0.108, 0.062, 0.071, -0.039],
  [1.505, 0.063, 0.053, 0.058, -0.042],
];
function torsoAt0(y: number): { rx: number; rf: number; rb: number; dz: number } {
  const T = TORSO;
  if (y <= T[0]![0]!) return { rx: T[0]![1]!, rf: T[0]![2]!, rb: T[0]![3]!, dz: T[0]![4]! };
  for (let i = 1; i < T.length; i++) {
    const a = T[i - 1]!;
    const b = T[i]!;
    if (y <= b[0]!) {
      const t = (y - a[0]!) / (b[0]! - a[0]!);
      const s = t * t * (3 - 2 * t) * 0.5 + t * 0.5;
      return { rx: a[1]! + (b[1]! - a[1]!) * s, rf: a[2]! + (b[2]! - a[2]!) * s, rb: a[3]! + (b[3]! - a[3]!) * s, dz: a[4]! + (b[4]! - a[4]!) * s };
    }
  }
  const l = T[T.length - 1]!;
  return { rx: l[1]!, rf: l[2]!, rb: l[3]!, dz: l[4]! };
}
/** Body shape the next buildBody uses (NPCs: broader / narrower shoulders, hips, waist, bust). */
export interface Shape {
  shoulder: number;
  hip: number;
  waist: number;
  bust: number;
}
const NEUTRAL: Shape = { shoulder: 1, hip: 1, waist: 1, bust: 0 };
let SHAPE: Shape = NEUTRAL;
function torsoAt(y: number): { rx: number; rf: number; rb: number; dz: number } {
  const t = torsoAt0(y);
  if (SHAPE === NEUTRAL) return t;
  const wHip = gauss(y, 0.9, 0.1);
  const wWaist = gauss(y, 1.08, 0.07);
  const wSh = sstep(1.3, 1.42, y);
  const f = 1 + (SHAPE.hip - 1) * wHip + (SHAPE.waist - 1) * wWaist + (SHAPE.shoulder - 1) * wSh;
  const d = 1 + (f - 1) * 0.6;
  return { rx: t.rx * f, rf: t.rf * d + SHAPE.bust * gauss(y, 1.27, 0.06), rb: t.rb * d * (1 + (SHAPE.hip - 1) * 0.6 * wHip), dz: t.dz };
}
/** Muscle relief on the torso (softened onto close-fitting clothes). */
function torsoBump(y: number, a: number): number {
  let e = 0;
  e += 0.007 * gauss(y, 1.27, 0.04) * (gaussA(a, 0.5, 0.38) + gaussA(a, -0.5, 0.38)); // pecs
  e += 0.006 * gauss(y, 1.32, 0.055) * (gaussA(a, 2.55, 0.38) + gaussA(a, -2.55, 0.38)); // shoulder blades
  e += 0.004 * gauss(y, 1.24, 0.07) * (gaussA(a, 1.75, 0.35) + gaussA(a, -1.75, 0.35)); // lats
  e -= 0.006 * gaussA(a, Math.PI, 0.13) * sstep(0.95, 1.02, y) * sstep(1.44, 1.38, y); // spine
  e += 0.012 * gauss(y, 0.872, 0.045) * (gaussA(a, 2.5, 0.5) + gaussA(a, -2.5, 0.5)); // glutes
  e -= 0.01 * gaussA(a, Math.PI, 0.16) * sstep(0.93, 0.86, y); // cleft
  e += 0.003 * gauss(y, 1.05, 0.05) * gaussA(a, 0, 0.6); // belly
  return e;
}

// ------------------------------------------------------------------ outfits
interface Look {
  skin: number[];
  hair: number[];
  top: { kind: OutfitId; color: number[]; m: number; hemY: number; ease: number; collar: 'zip' | 'hood' | 'stand' | 'coat'; rib?: number[] };
  shirt?: number[];
  pants: { m: number; color: number[]; fit: 'slim' | 'straight' | 'jogger' };
  shoes: { kind: 'sneaker' | 'boot' | 'chelsea'; color: number[]; sole: number[] };
  pack: number[] | null;
  hairStyle?: HairStyle;
  shape?: Shape;
}
export type HairStyle = 'short' | 'buzz' | 'curly' | 'long' | 'ponytail' | 'bun';
export type { Look };

/** The player's body and hair (settings; synced to other players), any of them with any outfit. */
export interface Style {
  /** index into BODIES */
  body: number;
  /** index into HAIRS */
  hair: number;
  /** index into HAIR_COLORS */
  hairColor: number;
}
export const DEFAULT_STYLE: Style = { body: 0, hair: 0, hairColor: 0 };
/** the NPCs' two builds: the default, and narrower shoulders and waist, wider hips, a bust */
export const BODIES: { name: string; shape?: Shape }[] = [{ name: 'Masculine' }, { name: 'Feminine', shape: { shoulder: 0.9, hip: 1.1, waist: 0.9, bust: 0.018 } }];
export const HAIRS: { id: HairStyle; name: string }[] = [
  { id: 'short', name: 'Short' },
  { id: 'buzz', name: 'Buzz cut' },
  { id: 'curly', name: 'Curly' },
  { id: 'long', name: 'Long' },
  { id: 'ponytail', name: 'Ponytail' },
  { id: 'bun', name: 'Bun' },
];
export const HAIR_COLORS: { name: string; rgb: number[] }[] = [
  { name: 'Black', rgb: [0.075, 0.06, 0.05] },
  { name: 'Dark brown', rgb: [0.16, 0.1, 0.06] },
  { name: 'Brown', rgb: [0.3, 0.18, 0.09] },
  { name: 'Blonde', rgb: [0.72, 0.6, 0.38] },
  { name: 'Red', rgb: [0.5, 0.2, 0.08] },
  { name: 'Grey', rgb: [0.55, 0.54, 0.52] },
];
const pickOf = <T,>(a: T[], i: number): T => a[Math.max(0, Math.min(a.length - 1, Math.round(i) || 0))]!;

function lookFor(id: OutfitId, skin: number[], style: Style = DEFAULT_STYLE): Look {
  const look = lookFor0(id, skin);
  look.hair = pickOf(HAIR_COLORS, style.hairColor).rgb;
  look.hairStyle = pickOf(HAIRS, style.hair).id;
  const sh = pickOf(BODIES, style.body).shape;
  if (sh) look.shape = sh;
  return look;
}
function lookFor0(id: OutfitId, skin: number[]): Look {
  const hair = [0.075, 0.06, 0.05];
  switch (id) {
    case 'quarterzip':
      return {
        skin,
        hair,
        top: { kind: id, color: [0.13, 0.17, 0.3], m: M.knit, hemY: 0.83, ease: 0.012, collar: 'zip', rib: [0.11, 0.15, 0.27] },
        pants: { m: M.denim, color: [0.25, 0.33, 0.48], fit: 'slim' },
        shoes: { kind: 'sneaker', color: [0.92, 0.91, 0.88], sole: [0.95, 0.94, 0.9] },
        pack: [0.55, 0.12, 0.1],
      };
    case 'hoodie':
      return {
        skin,
        hair,
        top: { kind: id, color: [0.56, 0.56, 0.57], m: M.fleece, hemY: 0.8, ease: 0.02, collar: 'hood', rib: [0.5, 0.5, 0.51] },
        pants: { m: M.fleece, color: [0.11, 0.11, 0.12], fit: 'jogger' },
        shoes: { kind: 'sneaker', color: [0.2, 0.2, 0.22], sole: [0.9, 0.89, 0.86] },
        pack: [0.12, 0.16, 0.28],
      };
    case 'puffer':
      return {
        skin,
        hair,
        top: { kind: id, color: [0.22, 0.26, 0.17], m: M.puffer, hemY: 0.86, ease: 0.04, collar: 'stand' },
        pants: { m: M.chino, color: [0.67, 0.58, 0.43], fit: 'straight' },
        shoes: { kind: 'boot', color: [0.34, 0.21, 0.12], sole: [0.16, 0.12, 0.09] },
        pack: [0.15, 0.15, 0.15],
      };
    case 'overcoat':
    default:
      // (people on the street build their own coats; a player asking for this gets the first outfit)
      return lookFor0('quarterzip', skin);
  }
}

// envelope candidates per region
const B = BI;
const torsoCands = (p: V3): Cand[] => {
  const c: Cand[] = [
    [B.hips, 1],
    [B.spine, 1],
    [B.chest, 1],
  ];
  if (p[1] > 1.4) c.push([B.neck, 0.6], [B.shoulderL, p[0] > 0.04 ? 0.5 : 0.05], [B.shoulderR, p[0] < -0.04 ? 0.5 : 0.05]);
  if (p[1] < 0.95) c.push([p[0] >= 0 ? B.thighL : B.thighR, 0.22 * sstep(0.95, 0.8, p[1]) + 1e-4]);
  return c;
};
const armCands = (s: 'L' | 'R'): Cand[] => [
  [B[`shoulder${s}`], 0.5],
  [B[`upperArm${s}`], 1],
  [B[`foreArm${s}`], 1],
  [B[`hand${s}`], 0.7],
  [B.chest, 0.25],
];
const legCands = (s: 'L' | 'R'): Cand[] => [
  [B.hips, 0.3],
  [B[`thigh${s}`], 1],
  [B[`shin${s}`], 1],
  [B[`foot${s}`], 0.6],
];

/** The torso garment radius at height y: hangs straight from the chest below it. */
function topShell(y: number, hemY: number, ease: number, flare = 0): { rx: number; rf: number; rb: number; dz: number } {
  const b = torsoAt(y);
  const chest = torsoAt(1.3);
  if (y >= 1.3) return { rx: b.rx + ease, rf: b.rf + ease, rb: b.rb + ease, dz: b.dz };
  const t = (1.3 - y) / Math.max(0.05, 1.3 - hemY);
  const hang = 1 - 0.05 * t;
  return {
    rx: Math.max(b.rx, chest.rx * hang) + ease + flare,
    rf: Math.max(b.rf, chest.rf * hang * 0.97) + ease + flare * 0.7,
    rb: Math.max(b.rb, chest.rb * hang) + ease + flare * 0.8,
    dz: b.dz * 0.6 + chest.dz * 0.4,
  };
}

function buildBody(look: Look): THREE.BufferGeometry {
  SHAPE = look.shape ?? NEUTRAL;
  try {
    return buildBody0(look);
  } finally {
    SHAPE = NEUTRAL;
  }
}
function buildBody0(look: Look): THREE.BufferGeometry {
  const m = new MeshB();
  const top = look.top;
  const coat = top.kind === 'overcoat';
  const puff = top.kind === 'puffer';

  // ---- trousers: the pelvis part (waist to crotch); cloth bridges the cleft. Under the overcoat
  // it can't be seen, and leaving it out stops it pushing through the coat as the legs swing.
  const pantsEase = look.pants.fit === 'jogger' ? 0.014 : 0.009;
  if (!coat) {
    const rings: Ring[] = [];
    for (let y = 0.775; y <= 1.045; y += 0.025) {
      const b = torsoAt(y);
      const bump = (a: number) => Math.max(0, torsoBump(y, a)) * 0.7;
      rings.push({ c: [0, y, b.dz], ax: [1, 0, 0], az: [0, 0, 1], rx: b.rx + pantsEase, rf: b.rf + pantsEase, rb: b.rb + pantsEase, pw: 2.15, bump, v: y, color: look.pants.color, m: look.pants.m });
    }
    loft(m, rings, P.torso, torsoCands, { seg: 24, capStart: true });
  }

  // ---- top: chest hangs straight to the hem; knits get a ribbed band
  {
    const rings: Ring[] = [];
    const y0 = coat ? 0.86 : top.hemY;
    const step = puff ? 0.02 : 0.022;
    for (let y = y0; y <= 1.505 + 1e-6; y += step) {
      const s = topShell(y, top.hemY, top.ease);
      let color = top.color;
      let mm: number = top.m;
      let rx = s.rx;
      let rf = s.rf;
      let rb = s.rb;
      if (top.rib && y < top.hemY + 0.055) {
        color = top.rib;
        mm = M.rib;
        rx -= 0.008;
        rf -= 0.006;
        rb -= 0.006;
      }
      const relief = puff ? 0 : 0.45;
      const yy = y;
      const bump = (a: number) =>
        Math.max(-0.002, torsoBump(yy, a)) * relief + (puff ? 0.012 * Math.abs(Math.sin(((yy - top.hemY) / 0.1) * Math.PI)) * (0.7 + 0.3 * Math.abs(Math.cos(a))) : 0);
      rings.push({ c: [0, y, s.dz], ax: [1, 0, 0], az: [0, 0, 1], rx, rf, rb, pw: y > 1.38 ? 2.25 : 2.12, bump, v: y, color, m: mm });
    }
    loft(m, rings, P.torso, torsoCands, { seg: 28, capEnd: true });
  }

  // ---- overcoat skirt: hips to just above the knee, flaring a little, moving with the legs
  if (coat) {
    const rings: Ring[] = [];
    for (let y = 0.9; y >= top.hemY - 1e-6; y -= 0.03) {
      const fl = (0.9 - y) * 0.13;
      const s = topShell(0.9, top.hemY, top.ease + 0.008, fl);
      rings.push({ c: [0, y, s.dz], ax: [1, 0, 0], az: [0, 0, 1], rx: s.rx, rf: s.rf + 0.01, rb: s.rb, pw: 2.1, v: y, color: top.color, m: M.wool });
    }
    loft(
      m,
      rings,
      P.coatSkirt,
      (p) => {
        const low = sstep(0.88, top.hemY, p[1]);
        const side = Math.min(1, Math.abs(p[0]) / 0.1);
        return [
          [B.hips, 1],
          [p[0] >= 0 ? B.thighL : B.thighR, 0.0001 + 2.2 * low * side * (p[2] > 0 ? 1 : 0.6)],
          [p[0] >= 0 ? B.shinL : B.shinR, 0.0001 + 0.4 * low * low * side],
        ];
      },
      { seg: 28 },
    );
  }

  // ---- collars
  const neckRing = (y: number, r: number, color: number[], mm: number, dz = -0.04, bump?: (a: number) => number): Ring => ({ c: [0, y, dz], ax: [1, 0, 0], az: [0, 0, 1], rx: r, rf: r * 0.94, rb: r, bump, v: y, color, m: mm });
  const neckCands: Cand[] = [
    [B.chest, 1],
    [B.neck, 1],
  ];
  if (top.collar === 'zip' || top.collar === 'stand') {
    const c = top.color;
    const r = puff ? 0.012 : 0;
    loft(m, [neckRing(1.47, 0.088 + r, c, top.m), neckRing(1.51, 0.072 + r, c, top.m), neckRing(1.565, 0.067 + r, c, top.m), neckRing(1.568, 0.06 + r, c, top.m)], P.collar, neckCands, { seg: 20 });
  } else if (top.collar === 'hood') {
    // the hood lies folded round the back of the neck and on the upper back
    const back = (a: number) => 0.032 * Math.max(0, -Math.cos(a)) ** 1.4;
    loft(m, [neckRing(1.44, 0.112, top.color, M.fleece, -0.05, back), neckRing(1.495, 0.1, top.color, M.fleece, -0.06, (a) => back(a) * 1.5), neckRing(1.545, 0.078, top.color, M.fleece, -0.066, (a) => back(a) * 1.1)], P.collar, neckCands, { seg: 22 });
  } else {
    const sh = look.shirt ?? [0.9, 0.86, 0.76];
    // shirt collar standing round the neck, then the coat's turned-down collar
    loft(m, [neckRing(1.48, 0.068, sh, M.shirt), neckRing(1.548, 0.061, sh, M.shirt), neckRing(1.551, 0.055, sh, M.shirt)], P.collar, neckCands, { seg: 20 });
    const lap = (a: number) => 0.01 * Math.max(0, Math.cos(a));
    loft(m, [neckRing(1.43, 0.118, top.color, M.wool, -0.04, lap), neckRing(1.495, 0.092, top.color, M.wool, -0.045, lap), neckRing(1.53, 0.083, top.color, M.wool, -0.05)], P.collar, neckCands, { seg: 22 });
  }

  // ---- neck: sternocleidomastoids make a soft V in front
  {
    const sk = look.skin;
    const rings: Ring[] = [];
    for (const row of [
      [1.47, 0.064, 0.056, 0.062, -0.04],
      [1.51, 0.056, 0.052, 0.056, -0.037],
      [1.55, 0.052, 0.05, 0.053, -0.03],
      [1.59, 0.05, 0.05, 0.052, -0.022],
      [1.625, 0.05, 0.05, 0.054, -0.016],
    ]) {
      const [y, rx, rf, rb, dz] = row as [number, number, number, number, number];
      const scm = (a: number) => 0.004 * (gaussA(a, 0.6, 0.3) + gaussA(a, -0.6, 0.3)) * sstep(1.48, 1.56, y);
      rings.push({ c: [0, y, dz], ax: [1, 0, 0], az: [0, 0, 1], rx, rf, rb, bump: scm, v: y, color: sk, m: M.skin });
    }
    loft(m, rings, P.neck, [
      [B.chest, 0.5],
      [B.neck, 1],
      [B.head, 0.6],
    ], { seg: 16 });
  }

  buildHead(m, look);

  // ---- arms: sleeves (deltoid, biceps / triceps, a straighter forearm, cuff) and bare hands
  for (const side of ['L', 'R'] as const) {
    const S = (v: V3): V3 => (side === 'L' ? v : mirrorX(v));
    const sleeve = top.color;
    const sm = top.m;
    const e = top.ease * (coat ? 0.9 : puff ? 0.75 : 0.8);
    const cuff = top.rib ?? sleeve;
    const cuffM = top.rib ? M.rib : sm;
    const sh = S(J.upperArmL);
    const el = S(J.foreArmL);
    const wr = S(J.handL);
    const st: [number, number, number, number, number[], number][] = [
      // t (0 shoulder, 1 elbow, 2 wrist), half-width (side), front, back, colour, material
      // a rounded deltoid cap rather than a cut-off tube
      // the deltoid: narrow at the top so the outline carries on down the slope of the shoulder,
      // widest ~5 cm below the joint
      [-0.02, 0.012, 0.013, 0.013, sleeve, sm],
      [0.02, 0.03, 0.032, 0.033, sleeve, sm],
      [0.06, 0.042, 0.045, 0.046, sleeve, sm],
      [0.12, 0.05, 0.054, 0.055, sleeve, sm],
      [0.2, 0.052, 0.056, 0.056, sleeve, sm],
      [0.32, 0.049, 0.053, 0.053, sleeve, sm],
      [0.5, 0.044, 0.05, 0.05, sleeve, sm],
      [0.7, 0.041, 0.047, 0.045, sleeve, sm],
      [0.92, 0.04, 0.043, 0.043, sleeve, sm],
      [1.05, 0.041, 0.044, 0.044, sleeve, sm],
      [1.25, 0.04, 0.045, 0.043, sleeve, sm],
      [1.55, 0.036, 0.04, 0.038, sleeve, sm],
      [1.82, 0.032, 0.036, 0.034, cuff, cuffM],
      [1.93, 0.031, 0.035, 0.033, cuff, cuffM],
    ];
    const rings: Ring[] = st.map(([t, rx, rf, rb, color, mm]) => {
      const first = t <= 1;
      const a = first ? sh : el;
      const b = first ? el : wr;
      const tt = first ? t : t - 1;
      const c = lerp3(a, b, tt);
      const { ax, az } = limbAxes(sub(b, a));
      const bump = puff
        ? () => 0.008 * Math.abs(Math.sin(((t * 0.29) / 0.09) * Math.PI))
        : (a2: number) => 0.003 * gauss(t, 1.02, 0.08) * (1 + Math.cos(a2 * 3)); // folds at the elbow
      // ease grows in from the top of the cap
      const ee = e * sstep(-0.02, 0.12, t);
      return { c, ax, az, rx: rx + ee, rf: rf + ee, rb: rb + ee, bump, v: t, color, m: mm };
    });
    loft(m, rings, side === 'L' ? P.armL : P.armR, armCands(side), { seg: 16, capStart: true });
    // wrist skin just inside the cuff
    const wristRings: Ring[] = [1.86, 1.95, 2.0].map((t) => {
      const c = lerp3(el, wr, t - 1);
      const { ax, az } = limbAxes(sub(wr, el));
      return { c, ax, az, rx: 0.021, rf: 0.03, rb: 0.028, v: t, color: look.skin, m: M.skin };
    });
    loft(m, wristRings, P.hand, armCands(side), { seg: 12 });
    buildHand(m, side, look.skin);
  }

  // ---- legs (trousers): thigh, knee, calf; the cloth hangs straight off the calf
  for (const side of ['L', 'R'] as const) {
    const S = (v: V3): V3 => (side === 'L' ? v : mirrorX(v));
    const hip = S(J.thighL);
    const knee = S(J.shinL);
    const ank = S(J.footL);
    const pc = look.pants.color;
    const pm = look.pants.m;
    const fit = look.pants.fit;
    const boot = look.shoes.kind !== 'sneaker';
    // [t (0 hip, 1 knee, 2 ankle), side half-width, front, back]
    const prof: number[][] =
      fit === 'jogger'
        ? [
            [-0.12, 0.098, 0.1, 0.11],
            [0.08, 0.09, 0.094, 0.098],
            [0.35, 0.081, 0.085, 0.085],
            [0.7, 0.068, 0.07, 0.07],
            [0.95, 0.061, 0.063, 0.064],
            [1.2, 0.059, 0.06, 0.066],
            [1.5, 0.052, 0.052, 0.056],
            [1.76, 0.045, 0.046, 0.047],
            [1.8, 0.04, 0.041, 0.041],
            [1.9, 0.039, 0.04, 0.04],
          ]
        : fit === 'slim'
          ? [
              [-0.12, 0.094, 0.098, 0.108],
              [0.08, 0.087, 0.09, 0.094],
              [0.35, 0.077, 0.08, 0.08],
              [0.7, 0.065, 0.066, 0.066],
              [0.95, 0.059, 0.06, 0.061],
              [1.2, 0.057, 0.058, 0.06],
              [1.5, 0.055, 0.055, 0.056],
              [boot ? 1.76 : 1.86, 0.055, 0.056, 0.056],
              [boot ? 1.8 : 1.92, 0.054, 0.056, 0.056],
            ]
          : [
              [-0.12, 0.096, 0.1, 0.11],
              [0.08, 0.089, 0.093, 0.097],
              [0.35, 0.08, 0.083, 0.083],
              [0.7, 0.069, 0.07, 0.07],
              [0.95, 0.063, 0.064, 0.064],
              [1.2, 0.061, 0.062, 0.062],
              [1.5, 0.059, 0.06, 0.06],
              [boot ? 1.76 : 1.86, 0.059, 0.06, 0.06],
              [boot ? 1.8 : 1.92, 0.058, 0.06, 0.059],
            ];
    const rows = coat ? prof.filter((r) => r[0]! >= 0.35) : prof;
    const rings: Ring[] = rows.map((row) => {
      const [t, rx, rf, rb] = row as [number, number, number, number];
      const first = t <= 1;
      const a = first ? hip : knee;
      const b = first ? knee : ank;
      const tt = first ? t : t - 1;
      const c = lerp3(a, b, tt);
      const { ax, az } = limbAxes(sub(b, a));
      const rib = fit === 'jogger' && t > 1.77;
      // soft folds behind the knee and where the hem breaks on the shoe
      const fold = (a2: number) => 0.003 * gauss(t, 1.02, 0.1) * (1 + Math.cos(a2 * 4)) * (Math.cos(a2) < 0 ? 1 : 0.4) + 0.003 * gauss(t, 1.85, 0.06) * (1 + Math.cos(a2 * 3));
      return { c: t < 0 ? add(c, [0, 0, -0.005]) : c, ax, az, rx, rf, rb, pw: 2.05, bump: fold, v: t, color: rib ? (look.top.rib ?? pc) : pc, m: rib ? M.rib : pm };
    });
    loft(m, rings, side === 'L' ? P.legL : P.legR, legCands(side), { seg: 18 });
    buildShoe(m, side, look);
  }

  if (look.pack) buildPack(m, look);
  return m.geometry();
}

// ------------------------------------------------------------------ hair beyond a short cut
/** A surface given as rows of points, both faces (thin hair). */
function sheet(m: MeshB, rows: { p: V3; c: Cand[] }[][], col: number[]): void {
  const ids = rows.map((r) => r.map((q, k) => m.vert(q.p, col, [M.hair, k / Math.max(1, r.length - 1), 0, P.hair], q.c)));
  for (let i = 0; i + 1 < ids.length; i++)
    for (let k = 0; k + 1 < ids[i]!.length; k++) {
      const a = ids[i]![k]!;
      const b = ids[i]![k + 1]!;
      const c = ids[i + 1]![k]!;
      const d = ids[i + 1]![k + 1]!;
      m.idx.push(a, b, c, b, d, c, a, c, b, b, c, d);
    }
}
function buildHairExtra(m: MeshB, look: Look, headCands: Cand[]): void {
  const st = look.hairStyle ?? 'short';
  const col = look.hair;
  const neckC: Cand[] = [
    [B.head, 1],
    [B.neck, 1],
    [B.chest, 0.5],
  ];
  if (st === 'long') {
    // falls from the crown over the back of the head to below the shoulders, open at the face
    const rows: { p: V3; c: Cand[] }[][] = [];
    const N = 12;
    for (let i = 0; i <= 8; i++) {
      const y = 1.71 - i * 0.045;
      const row: { p: V3; c: Cand[] }[] = [];
      for (let k = 0; k <= N; k++) {
        const a = Math.PI * 0.42 + (k / N) * Math.PI * 1.16; // left side, round the back, right side
        const r = i < 3 ? 0.093 + i * 0.004 : 0.105 + (i - 3) * 0.006;
        const back = -Math.cos(a);
        const rz = r * (0.95 + 0.1 * Math.max(0, back));
        row.push({ p: [Math.sin(a) * r, y, HEAD_C[2] + Math.cos(a) * rz - (i >= 4 ? 0.015 * (i - 3) * Math.max(0, back) : 0)], c: i < 4 ? headCands : neckC });
      }
      rows.push(row);
    }
    sheet(m, rows, col);
  } else if (st === 'ponytail' || st === 'bun') {
    const base: V3 = st === 'bun' ? [0, 1.745, HEAD_C[2] - 0.088] : [0, 1.715, HEAD_C[2] - 0.095];
    if (st === 'bun') {
      const rings: Ring[] = [];
      for (let i = 0; i <= 5; i++) {
        const t = i / 5;
        rings.push({ c: [base[0], base[1] - 0.005 + t * 0.012, base[2] - t * 0.055], ax: [1, 0, 0], az: [0, 1, 0], rx: 0.004 + 0.038 * Math.sin(Math.PI * t), rf: 0.004 + 0.034 * Math.sin(Math.PI * t), rb: 0.004 + 0.034 * Math.sin(Math.PI * t), pw: 2, bump: () => 0, v: t, color: col, m: M.hair } as unknown as Ring);
      }
      loft(m, rings, P.hair, headCands, { seg: 10 });
    } else {
      const rings: Ring[] = [];
      for (let i = 0; i <= 6; i++) {
        const t = i / 6;
        const r = 0.024 * (1 - t * 0.6) + (i === 0 ? 0.004 : 0);
        rings.push({ c: [0, base[1] - t * 0.24, base[2] - 0.03 - Math.sin(t * 2.2) * 0.03], ax: [1, 0, 0], az: [0, 0, 1], rx: r, rf: r, rb: r, pw: 2, bump: () => 0, v: t, color: col, m: M.hair } as unknown as Ring);
      }
      loft(m, rings, P.hair, neckC, { seg: 8 });
    }
  }
}

// ------------------------------------------------------------------ head
const HEAD_C: V3 = [0, 1.67, 0.004];
/** Skull + face: position by latitude (-π/2 chin .. +π/2 crown) and angle (0 = face, +π/2 = left). */
function headPoint(lat: number, a: number): V3 {
  let rx = 0.076;
  const ry = 0.117;
  let rz = 0.099;
  const y = Math.sin(lat);
  const cl = Math.cos(lat);
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  // jaw narrows toward the chin; the face is flatter than the back of the skull
  rx *= 1 - 0.33 * sstep(-0.1, -0.95, y);
  if (ca > 0) rz *= 1 - 0.06 * sstep(0.2, -0.4, y) - 0.12 * sstep(-0.5, -1, y);
  else rz *= 1 + 0.06 * sstep(-0.5, 0.2, y) * -ca; // occiput
  if (y > 0.6) {
    rx *= 1 - 0.03 * (y - 0.6);
    rz *= 1 - 0.03 * (y - 0.6);
  }
  let p: V3 = [rx * cl * sa, ry * y, rz * cl * ca];
  // facial relief (front only)
  const f = Math.pow(Math.max(0, ca), 2.5);
  const ax = sa * 0.076; // ~metres across the face
  let dzF = 0;
  dzF += 0.0055 * gauss(lat, 0.13, 0.08) * gauss(ax, 0, 0.045); // brow ridge
  dzF -= 0.0065 * gauss(lat, -0.03, 0.08) * (gauss(ax, 0.032, 0.014) + gauss(ax, -0.032, 0.014)); // eye sockets
  const nose = sstep(0.06, -0.42, lat) * sstep(-0.56, -0.44, lat) * 0.021; // bridge out to the tip
  dzF += nose * gauss(ax, 0, 0.011 + 0.006 * sstep(-0.2, -0.5, lat));
  dzF += 0.004 * gauss(lat, -0.5, 0.06) * (gauss(ax, 0.013, 0.008) + gauss(ax, -0.013, 0.008)); // nostril wings
  dzF += 0.004 * gauss(lat, -0.17, 0.12) * (gauss(ax, 0.042, 0.016) + gauss(ax, -0.042, 0.016)); // cheekbones
  dzF += 0.005 * gauss(lat, -0.74, 0.08) * gauss(ax, 0, 0.022); // lips
  dzF -= 0.002 * gauss(lat, -0.83, 0.04) * gauss(ax, 0, 0.02); // under the lip
  dzF += 0.006 * gauss(lat, -1.02, 0.12) * gauss(ax, 0, 0.022); // chin
  p = [p[0], p[1], p[2] + dzF * f];
  const jaw = 0.004 * gauss(lat, -0.75, 0.2) * Math.pow(Math.abs(sa), 4); // jaw corners
  p = [p[0] + Math.sign(sa) * jaw, p[1], p[2]];
  return add(HEAD_C, p);
}

function buildHead(m: MeshB, look: Look): void {
  const sk = look.skin;
  const rows: number[][] = [];
  const NL = 22;
  const NA = 28;
  const headCands: Cand[] = [
    [B.neck, 0.35],
    [B.head, 1],
  ];
  for (let i = 0; i <= NL; i++) {
    const lat = -Math.PI / 2 + (i / NL) * Math.PI;
    const row: number[] = [];
    for (let k = 0; k <= NA; k++) {
      const a = Math.PI + (k / NA) * Math.PI * 2;
      const u = (((a / (Math.PI * 2)) % 1) + 1) % 1;
      row.push(m.vert(headPoint(lat, a), sk, [M.skin, u, lat, P.head], headCands));
    }
    m.seams.push([row[0]!, row[NA]!]);
    rows.push(row);
  }
  for (let i = 0; i < rows.length - 1; i++)
    for (let k = 0; k < NA; k++) {
      const A = rows[i]!;
      const Bv = rows[i + 1]!;
      m.idx.push(A[k]!, A[k + 1]!, Bv[k]!, A[k + 1]!, Bv[k + 1]!, Bv[k]!);
    }
  // hair: a short men's cut sitting on the skull, from the hairline up
  const hairline = (a: number) => {
    const ca = Math.cos(a);
    const sa = Math.abs(Math.sin(a));
    if (ca > 0.55) return 0.34 - 0.06 * (1 - ca); // forehead, a touch higher at the temples
    if (ca > -0.1) {
      // temples, over the ears, sideburns in front of them
      const ear = gauss(sa, 1, 0.12);
      return 0.22 - 0.38 * sstep(0.55, 0.1, ca) + 0.22 * ear * sstep(0.3, -0.05, ca);
    }
    return -0.42 - 0.1 * sstep(-0.6, -1, ca); // nape
  };
  const HR = 9;
  const hrows: number[][] = [];
  for (let i = 0; i <= HR; i++) {
    const row: number[] = [];
    for (let k = 0; k <= NA; k++) {
      const a = Math.PI + (k / NA) * Math.PI * 2;
      const ca = Math.cos(a);
      const lo = hairline(a);
      const lat = lo + ((Math.PI / 2 - lo) * i) / HR;
      const p0 = headPoint(lat, a);
      const out = norm(sub(p0, HEAD_C));
      const up = i / HR;
      const hs = look.hairStyle ?? 'short';
      let th = 0.0015 + 0.0075 * Math.pow(up, 1.1) + 0.003 * Math.max(0, ca) * up * up + (ca < 0 ? 0.0015 * up : 0);
      if (hs === 'buzz') th *= 0.35;
      else if (hs === 'curly') th = th * 2.3 + 0.006 * up * (0.6 + 0.4 * Math.sin(a * 9) * Math.sin(lat * 11));
      else if (hs !== 'short') th = th * 1.25 + 0.003 * up;
      const u = (((a / (Math.PI * 2)) % 1) + 1) % 1;
      row.push(m.vert(add(p0, mul(out, th)), look.hair, [M.hair, u, up, P.hair], headCands));
    }
    m.seams.push([row[0]!, row[NA]!]);
    hrows.push(row);
  }
  for (let i = 0; i < hrows.length - 1; i++)
    for (let k = 0; k < NA; k++) {
      const A = hrows[i]!;
      const Bv = hrows[i + 1]!;
      m.idx.push(A[k]!, A[k + 1]!, Bv[k]!, A[k + 1]!, Bv[k + 1]!, Bv[k]!);
    }
  buildHairExtra(m, look, headCands);
  // ears
  for (const s of [1, -1]) {
    const base: V3 = [s * 0.074, 1.655, -0.012];
    const rings: Ring[] = [
      [-0.03, 0.006, 0.006],
      [-0.02, 0.012, 0.008],
      [-0.002, 0.016, 0.01],
      [0.016, 0.017, 0.01],
      [0.03, 0.012, 0.009],
      [0.037, 0.004, 0.006],
    ].map(([dy, r, d]) => ({ c: add(base, [s * 0.006, dy!, -dy! * 0.25]), ax: [1, 0, 0] as V3, az: [0, 0, 1] as V3, rx: d!, rf: r! * 0.9, rb: r!, v: dy!, color: sk, m: M.skin }));
    loft(m, rings, P.ear, headCands, { seg: 10, capStart: true, capEnd: true });
  }
}

// ------------------------------------------------------------------ hands: palm, four fingers, thumb, relaxed curl
function buildHand(m: MeshB, side: 'L' | 'R', sk: number[]): void {
  const sgn = side === 'L' ? 1 : -1;
  const wr: V3 = side === 'L' ? J.handL : mirrorX(J.handL);
  const tip: V3 = side === 'L' ? J.fingerL : mirrorX(J.fingerL);
  const d = norm(sub(tip, wr));
  const inward: V3 = [-sgn, 0, 0]; // the palm faces the thigh
  let fz = norm(cross(d, [sgn, 0, 0]));
  if (fz[2] < 0) fz = mul(fz, -1);
  const cands: Cand[] = [
    [side === 'L' ? B.handL : B.handR, 1],
    [side === 'L' ? B.foreArmL : B.foreArmR, 0.15],
  ];
  const ax: V3 = [sgn, 0, 0];
  const palm: Ring[] = [
    [0, 0.017, 0.026],
    [0.02, 0.016, 0.034],
    [0.06, 0.015, 0.042],
    [0.095, 0.013, 0.043],
    [0.105, 0.011, 0.04],
  ].map(([t, th, w]) => ({ c: add(add(wr, mul(d, t!)), mul(inward, 0.002)), ax, az: fz, rx: th!, rf: w!, rb: w!, pw: 2.6, v: t!, color: sk, m: M.skin }));
  loft(m, palm, P.hand, cands, { seg: 12 });
  const knuck = add(wr, mul(d, 0.1));
  // index (front) .. little (back): [front offset, length, radius]
  for (const [off, L, r] of [
    [0.03, 0.085, 0.0085],
    [0.01, 0.094, 0.0088],
    [-0.01, 0.088, 0.0084],
    [-0.029, 0.07, 0.0075],
  ] as [number, number, number][]) {
    let p = add(knuck, mul(fz, off));
    let dir = d;
    const pts: V3[] = [p];
    const segs = [0.45, 0.3, 0.25];
    const curl = [0.25, 0.42, 0.3];
    for (let k = 0; k < 3; k++) {
      dir = norm(add(mul(dir, Math.cos(curl[k]!)), mul(inward, Math.sin(curl[k]!))));
      p = add(p, mul(dir, L * segs[k]!));
      pts.push(p);
    }
    const rings: Ring[] = pts.map((c, k) => {
      const dd = norm(sub(pts[Math.min(pts.length - 1, k + 1)]!, pts[Math.max(0, k - 1)]!));
      const a = limbAxes(dd, fz);
      const rr = r * (1 - 0.18 * (k / 3)) * (k === 3 ? 0.8 : 1);
      return { c, ax: a.ax, az: a.az, rx: rr * 0.95, rf: rr, rb: rr, v: k, color: sk, m: M.skin };
    });
    loft(m, rings, P.hand, cands, { seg: 8, capEnd: true });
  }
  // thumb: from the base of the palm, forward and down, curled across
  {
    let p = add(add(wr, mul(d, 0.025)), mul(fz, 0.03));
    let dir = norm(add(mul(d, 0.6), mul(fz, 0.6)));
    const pts: V3[] = [p];
    for (const [L, c] of [
      [0.035, 0.2],
      [0.03, 0.3],
      [0.025, 0.25],
    ] as [number, number][]) {
      dir = norm(add(mul(dir, Math.cos(c)), mul(inward, Math.sin(c) * 0.6)));
      p = add(p, mul(dir, L));
      pts.push(p);
    }
    const rings: Ring[] = pts.map((c, k) => {
      const dd = norm(sub(pts[Math.min(pts.length - 1, k + 1)]!, pts[Math.max(0, k - 1)]!));
      const a = limbAxes(dd, inward);
      const rr = [0.013, 0.0105, 0.0095, 0.0075][k]!;
      return { c, ax: a.ax, az: a.az, rx: rr, rf: rr, rb: rr, v: k, color: sk, m: M.skin };
    });
    loft(m, rings, P.hand, cands, { seg: 8, capEnd: true });
  }
}

// ------------------------------------------------------------------ shoes
function buildShoe(m: MeshB, side: 'L' | 'R', look: Look): void {
  const s = look.shoes;
  const ank: V3 = side === 'L' ? J.footL : mirrorX(J.footL);
  const x = ank[0];
  const foot = side === 'L' ? B.footL : B.footR;
  const toe = side === 'L' ? B.toeL : B.toeR;
  const shin = side === 'L' ? B.shinL : B.shinR;
  // heel -> toe: [z from the ankle, half width, top y, bottom y]
  const prof: number[][] =
    s.kind === 'sneaker'
      ? [
          [-0.082, 0.026, 0.06, 0.004],
          [-0.072, 0.039, 0.088, 0.0],
          [-0.04, 0.043, 0.098, 0.0],
          [0.0, 0.045, 0.092, 0.0],
          [0.05, 0.048, 0.075, 0.0],
          [0.1, 0.05, 0.064, 0.0],
          [0.14, 0.047, 0.056, 0.0],
          [0.175, 0.039, 0.048, 0.003],
          [0.2, 0.025, 0.04, 0.008],
          [0.21, 0.008, 0.032, 0.014],
        ]
      : [
          [-0.08, 0.025, 0.058, 0.004],
          [-0.07, 0.037, 0.085, 0.0],
          [-0.04, 0.041, 0.094, 0.0],
          [0.0, 0.043, 0.088, 0.0],
          [0.05, 0.045, 0.072, 0.0],
          [0.1, 0.046, 0.06, 0.0],
          [0.14, 0.042, 0.052, 0.0],
          [0.172, 0.034, 0.045, 0.004],
          [0.195, 0.02, 0.037, 0.01],
          [0.203, 0.006, 0.03, 0.016],
        ];
  const rings: Ring[] = prof.map(([z, hw, ty, by]) => ({
    c: [x, (ty! + by!) / 2, ank[2] + z!] as V3,
    ax: [1, 0, 0] as V3,
    az: [0, 1, 0] as V3,
    rx: hw!,
    rf: (ty! - by!) / 2,
    rb: (ty! - by!) / 2,
    pw: 3.2,
    v: z!,
    color: s.color,
    m: s.kind === 'sneaker' ? M.sneaker : M.leather,
  }));
  const v0 = m.pos.length / 3;
  loft(
    m,
    rings,
    P.foot,
    (p) => {
      const ball = sstep(0.11, 0.15, p[2] - ank[2]);
      return [
        [foot, 1 - ball + 0.001],
        [toe, ball + 0.001],
      ];
    },
    { seg: 14, capStart: true, capEnd: true },
  );
  for (let i = v0; i < m.pos.length / 3; i++) {
    const y = m.pos[i * 3 + 1]!;
    if (y < 0.016) {
      m.pos[i * 3 + 1] = Math.max(0, y);
      m.col[i * 3] = s.sole[0]!;
      m.col[i * 3 + 1] = s.sole[1]!;
      m.col[i * 3 + 2] = s.sole[2]!;
      m.mat[i * 4] = M.sole;
    }
  }
  const top = s.kind === 'sneaker' ? 0.11 : s.kind === 'chelsea' ? 0.168 : 0.19;
  const shaft: Ring[] = [
    [0.075, 0.045],
    [0.11, 0.041],
    [top, 0.043],
  ]
    .filter(([y]) => y! <= top + 1e-6)
    .map(([y, r]) => ({ c: [x, y!, ank[2] - 0.012] as V3, ax: [1, 0, 0] as V3, az: [0, 0, 1] as V3, rx: r!, rf: r! * 1.1, rb: r! * 1.05, v: y!, color: s.color, m: s.kind === 'sneaker' ? M.sneaker : M.leather }));
  loft(m, shaft, P.foot, [
    [foot, 1],
    [shin, 0.6],
  ], { seg: 14 });
}

// ------------------------------------------------------------------ backpack
function buildPack(m: MeshB, look: Look): void {
  const c = look.pack!;
  const t = look.top;
  const ease = t.ease;
  const sh = topShell(1.22, t.hemY, ease);
  const zc = sh.dz - sh.rb - 0.068;
  const cands: Cand[] = [
    [B.chest, 1],
    [B.spine, 0.5],
  ];
  const rings: Ring[] = [
    [0.98, 0.68],
    [1.0, 0.92],
    [1.06, 1],
    [1.3, 1],
    [1.39, 0.94],
    [1.42, 0.72],
  ].map(([y, k]) => ({ c: [0, y!, zc] as V3, ax: [1, 0, 0] as V3, az: [0, 0, 1] as V3, rx: 0.15 * k!, rf: 0.064 * k!, rb: 0.064 * k!, pw: 3.6, v: y!, color: c, m: M.nylon }));
  loft(m, rings, P.pack, cands, { seg: 18, capStart: true, capEnd: true });
  const pk: Ring[] = [
    [1.03, 0.7],
    [1.05, 1],
    [1.19, 1],
    [1.22, 0.7],
  ].map(([y, k]) => ({ c: [0, y!, zc - 0.058] as V3, ax: [1, 0, 0] as V3, az: [0, 0, 1] as V3, rx: 0.11 * k!, rf: 0.028 * k!, rb: 0.028 * k!, pw: 3, v: y!, color: c.map((v) => v * 0.92), m: M.nylon }));
  loft(m, pk, P.pack, cands, { seg: 12, capStart: true, capEnd: true });
  for (const s of [1, -1]) {
    const surf = (y: number, a: number, out: number): V3 => {
      const q = topShell(y, t.hemY, ease);
      const rz = Math.cos(a) >= 0 ? q.rf : q.rb;
      return [Math.sin(a) * (q.rx + out), y, q.dz + Math.cos(a) * (rz + out)];
    };
    const pts: V3[] = [
      [s * 0.085, 1.415, zc + 0.03],
      surf(1.462, s * 2.55, 0.012),
      [s * 0.1, 1.5, -0.045],
      surf(1.44, s * 0.66, 0.012),
      surf(1.3, s * 0.7, 0.012),
      surf(1.16, s * 0.95, 0.012),
      surf(1.06, s * 1.4, 0.01),
      [s * 0.135, 1.02, zc + 0.04],
    ];
    const rings2: Ring[] = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[Math.min(pts.length - 1, i + 1)]!;
      const d = norm(sub(b, a));
      const outward = norm([p[0], 0, p[2] + 0.03]);
      let az = norm(cross(d, cross(outward, d)));
      if (dot(az, outward) < 0) az = mul(az, -1);
      const ax = norm(cross(d, az));
      return { c: p, ax, az, rx: 0.026, rf: 0.006, rb: 0.006, pw: 4, v: i, color: c.map((v) => v * 0.85), m: M.nylon };
    });
    loft(m, rings2, P.strap, torsoCands, { seg: 6 });
  }
}

// ------------------------------------------------------------------ animation
interface Clip {
  fps: number;
  q: number[][][];
  root: number[][];
  distance: number;
  speed: number;
  loop: boolean;
  takeoff?: number;
  land?: number;
}
const CLIPS = (animData as unknown as { clips: Record<string, Clip> }).clips;
/** natural speeds of the walk and run clips at this skeleton's size (the controller uses them) */
export const WALK_SPEED = CLIPS.walk!.speed;
export const RUN_SPEED = CLIPS.run!.speed;
export const MOCAP_CREDIT = (animData as unknown as { source: string }).source;

const NB = BONE_NAMES.length;
class Pose {
  q: THREE.Quaternion[] = Array.from({ length: NB }, () => new THREE.Quaternion());
  root = new THREE.Vector3();
}
const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();

/** Sample a clip at time t (s), or at phase t (0..1) for loops when `phase`. */
function sample(c: Clip, t: number, out: Pose, phase = false): void {
  const n = c.q.length;
  let f: number;
  if (c.loop) {
    const u = phase ? t : (t * c.fps) / n;
    f = (((u % 1) + 1) % 1) * n;
  } else f = Math.max(0, Math.min(n - 1.001, t * c.fps));
  const i0 = Math.floor(f) % n;
  const i1 = c.loop ? (i0 + 1) % n : Math.min(n - 1, i0 + 1);
  const w = f - Math.floor(f);
  const A = c.q[i0]!;
  const Bq = c.q[i1]!;
  for (let k = 0; k < NB; k++) {
    qa.set(A[k]![0]!, A[k]![1]!, A[k]![2]!, A[k]![3]!);
    qb.set(Bq[k]![0]!, Bq[k]![1]!, Bq[k]![2]!, Bq[k]![3]!);
    out.q[k]!.copy(qa).slerp(qb, w);
  }
  const ra = c.root[i0]!;
  const rb = c.root[i1]!;
  out.root.set(ra[0]! + (rb[0]! - ra[0]!) * w, ra[1]! + (rb[1]! - ra[1]!) * w, ra[2]! + (rb[2]! - ra[2]!) * w);
}

/** out = weighted mix of poses (weights sum to 1); quaternions summed in one hemisphere */
function blend(out: Pose, poses: Pose[], ws: number[]): void {
  let bi = 0;
  for (let i = 1; i < ws.length; i++) if (ws[i]! > ws[bi]!) bi = i;
  for (let k = 0; k < NB; k++) {
    const ref = poses[bi]!.q[k]!;
    let x = 0;
    let y = 0;
    let z = 0;
    let w = 0;
    for (let i = 0; i < poses.length; i++) {
      const q = poses[i]!.q[k]!;
      const s = (q.x * ref.x + q.y * ref.y + q.z * ref.z + q.w * ref.w < 0 ? -1 : 1) * ws[i]!;
      x += q.x * s;
      y += q.y * s;
      z += q.z * s;
      w += q.w * s;
    }
    out.q[k]!.set(x, y, z, w).normalize();
  }
  out.root.set(0, 0, 0);
  for (let i = 0; i < poses.length; i++) out.root.addScaledVector(poses[i]!.root, ws[i]!);
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);
/** Looking at a phone in the right hand: elbow by the side, forearm up in front, head down. */
/**
 * Flying: right arm straight up past the head, left arm back along the side, legs together with the
 * right knee a little bent, toes pointed, head tipped back (the body itself is pitched forward by
 * the caller, so the head looks where you're going). Local bone rotations, bind = arms hanging.
 */
const FLY: [number, THREE.Quaternion][] = (
  [
    ['upperArmR', -2.9, 0, -0.08],
    ['foreArmR', -0.1, 0, 0],
    ['handR', 0, 0, 0],
    ['upperArmL', 0.3, 0, 0.14],
    ['foreArmL', -0.15, 0, 0],
    ['handL', 0, 0, 0],
    ['thighL', 0.05, 0, -0.03],
    ['shinL', 0.12, 0, 0],
    ['footL', 0.75, 0, 0],
    ['thighR', -0.08, 0, 0.03],
    ['shinR', 0.75, 0, 0],
    ['footR', 0.7, 0, 0],
    ['neck', -0.3, 0, 0],
    ['head', -0.4, 0, 0],
  ] as [BoneName, number, number, number][]
).map(([b, x, y, z]) => [BI[b], new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'XYZ'))]);
const PHONE = {
  upper: new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.32, 0.5, 0.1, 'XYZ')),
  fore: new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.72, -0.9, 0, 'XYZ')),
  hand: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.25, 0, 0, 'XYZ')),
  neck: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.22, 0, 0, 'XYZ')),
  head: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.38, 0, 0, 'XYZ')),
};
/** Riding something: where the feet and hands go (in the model's own frame, which the ride shares). */
export interface RideTargets {
  /** where the balls of the feet go: right, left */
  feet: [THREE.Vector3, THREE.Vector3];
  /** where the pelvis sits */
  hips: THREE.Vector3;
  grips: [THREE.Vector3, THREE.Vector3]; // right, left
  /** how far forward the rider leans (rad) */
  lean: number;
}
const X_AXIS = new THREE.Vector3(1, 0, 0);
const _v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const _q = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
const bindDir = (i: number): THREE.Vector3 => {
  const a = BIND[i]!;
  const b = BIND_TIP[i]!;
  return new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
};
const bindLen = (i: number, j: number): number => Math.hypot(BIND[j]![0] - BIND[i]![0], BIND[j]![1] - BIND[i]![1], BIND[j]![2] - BIND[i]![2]);
/** two-bone IK: joint `out` between root a and target t (lengths l1, l2), bending toward `pole` */
function solve2(a: THREE.Vector3, t: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3, out: THREE.Vector3): void {
  const u = _v[3]!.copy(t).sub(a);
  const d = Math.max(Math.abs(l1 - l2) + 1e-3, Math.min(l1 + l2 - 1e-3, u.length()));
  u.normalize();
  const v = _v[4]!.copy(pole).addScaledVector(u, -pole.dot(u)).normalize();
  const ca = (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d);
  const sa = Math.sqrt(Math.max(0, 1 - ca * ca));
  out.copy(a).addScaledVector(u, l1 * ca).addScaledVector(v, l1 * sa);
}
let phoneGeo: THREE.BufferGeometry | null = null;
let phoneMat: THREE.ShaderMaterial | null = null;

// ---------------------------------------------------------------- umbrellas (rain, src/world/Weather.ts)
/** canopy colours, as two alternating panels */
const UMBRELLAS: [number[], number[]][] = [
  [[0.06, 0.06, 0.07], [0.06, 0.06, 0.07]], // black
  [[0.07, 0.09, 0.21], [0.07, 0.09, 0.21]], // navy
  [[0.56, 0.07, 0.08], [0.56, 0.07, 0.08]], // red
  [[0.6, 0.08, 0.12], [0.02, 0.12, 0.38]], // Penn red and blue
  [[0.08, 0.23, 0.12], [0.08, 0.23, 0.12]], // green
  [[0.86, 0.66, 0.1], [0.86, 0.66, 0.1]], // yellow
  [[0.3, 0.31, 0.33], [0.3, 0.31, 0.33]], // grey
  [[0.2, 0.09, 0.2], [0.2, 0.09, 0.2]], // plum
];
export const UMBRELLA_PENN = 3;
/** how often each colour turns up (black most) */
const UMBRELLA_ODDS = [0.36, 0.16, 0.1, 0.12, 0.08, 0.05, 0.09, 0.04];
/** an umbrella colour for a random number in 0..1 */
export function umbrellaFor(r: number): number {
  let acc = 0;
  for (let i = 0; i < UMBRELLA_ODDS.length; i++) if (r < (acc += UMBRELLA_ODDS[i]!)) return i;
  return 0;
}
const umbGeos = new Map<number, THREE.BufferGeometry>();
let umbMat: THREE.ShaderMaterial | null = null;
/**
 * An umbrella, open, in its own frame: grip at the origin, shaft straight up. Eight panels on ribs,
 * a domed canopy ~1.05 m across with its rim 0.57 m over the grip, scalloped between the ribs;
 * a darker underside; metal shaft, dark handle.
 */
function umbrellaGeometry(c: number): THREE.BufferGeometry {
  const have = umbGeos.get(c);
  if (have) return have;
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const cr = new THREE.Vector3();
  const tri = (a: number[], b: number[], d: number[], cc: number[], up: boolean) => {
    const A = new THREE.Vector3(...(a as [number, number, number]));
    const B = new THREE.Vector3(...(b as [number, number, number]));
    const D = new THREE.Vector3(...(d as [number, number, number]));
    cr.subVectors(B, A).cross(new THREE.Vector3().subVectors(D, A)).normalize();
    let pts = [a, b, d];
    if ((cr.y > 0) !== up) {
      pts = [a, d, b];
      cr.negate();
    }
    for (const q of pts) {
      pos.push(q[0]!, q[1]!, q[2]!);
      nrm.push(cr.x, cr.y, cr.z);
      col.push(cc[0]!, cc[1]!, cc[2]!);
    }
  };
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, cc: number[]) => {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).toNonIndexed();
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const P = g.getAttribute('position');
    const N = g.getAttribute('normal');
    for (let i = 0; i < P.count; i++) {
      pos.push(P.getX(i), P.getY(i), P.getZ(i));
      nrm.push(N.getX(i), N.getY(i), N.getZ(i));
      col.push(cc[0]!, cc[1]!, cc[2]!);
    }
  };
  const [pa, pb] = UMBRELLAS[c] ?? UMBRELLAS[0]!;
  const RIBS = 8;
  const R = 0.53;
  const TOP = 0.8;
  const RIM = 0.57;
  const MR = 0.3;
  const MY = 0.75;
  const at = (r: number, y: number, a: number) => [r * Math.cos(a), y, r * Math.sin(a)];
  for (let g = 0; g < RIBS; g++) {
    const a0 = (g / RIBS) * Math.PI * 2;
    const a1 = ((g + 1) / RIBS) * Math.PI * 2;
    const am = (a0 + a1) / 2;
    const apex = [0, TOP, 0];
    const m0 = at(MR, MY, a0);
    const m1 = at(MR, MY, a1);
    const mm = at(MR * 0.96, MY + 0.008, am);
    const r0 = at(R, RIM, a0);
    const r1 = at(R, RIM, a1);
    const rm = at(R * 0.9, RIM + 0.035, am); // the panel sags in between the ribs
    const cc = g % 2 ? pb : pa;
    const under = cc.map((v) => v * 0.55 + 0.02);
    for (const [up, k] of [
      [true, cc],
      [false, under],
    ] as const) {
      tri(apex, m0, mm, k, up);
      tri(apex, mm, m1, k, up);
      tri(m0, r0, rm, k, up);
      tri(m0, rm, mm, k, up);
      tri(mm, rm, r1, k, up);
      tri(mm, r1, m1, k, up);
    }
  }
  box(-0.009, -0.03, -0.009, 0.009, TOP, 0.009, [0.55, 0.56, 0.58]); // shaft
  box(-0.016, -0.17, -0.016, 0.016, -0.03, 0.016, [0.1, 0.08, 0.06]); // handle
  box(-0.008, TOP, -0.008, 0.008, TOP + 0.06, 0.008, [0.1, 0.1, 0.1]); // tip
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aEmissive', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3), 1));
  geo.computeBoundingSphere();
  umbGeos.set(c, geo);
  return geo;
}
/** Holding an umbrella up in the right hand: elbow down and in, forearm up across the chest, fist in front of the chin (shaft over the middle of the head). */
const UMB = {
  upper: new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.65, 0, 0.5, 'XYZ')),
  fore: new THREE.Quaternion().setFromEuler(new THREE.Euler(-2.2, 0, 0.5, 'XYZ')),
  hand: new THREE.Quaternion(),
};
const UMB_CHAIN = [BI.spine, BI.chest, BI.shoulderR, BI.upperArmR, BI.foreArmR, BI.handR];
/** a dark slab with a dim screen on both faces */
function phoneGeometry(): THREE.BufferGeometry {
  if (phoneGeo) return phoneGeo;
  const body = new THREE.BoxGeometry(0.01, 0.15, 0.072);
  const n = body.attributes.position!.count;
  const col = new Float32Array(n * 3);
  const nrm = body.attributes.normal!;
  for (let i = 0; i < n; i++) {
    const screen = Math.abs(nrm.getX(i)) > 0.5;
    col.set(screen ? [0.32, 0.4, 0.52] : [0.05, 0.05, 0.06], i * 3);
  }
  body.setAttribute('color', new THREE.BufferAttribute(col, 3));
  // the screen glows a little (shows at night)
  const em = new Float32Array(n);
  for (let i = 0; i < n; i++) em[i] = Math.abs(nrm.getX(i)) > 0.5 ? 0.6 : 0;
  body.setAttribute('aEmissive', new THREE.BufferAttribute(em, 1));
  phoneGeo = body;
  return body;
}
/** ?pose=bind shows the model without animation (for checking shapes) */
const BIND_POSE = typeof location !== 'undefined' && new URLSearchParams(location.search).get('pose') === 'bind';

export class Human {
  readonly root = new THREE.Group();
  private mesh: THREE.SkinnedMesh;
  private bones: THREE.Bone[] = [];
  private outfit: OutfitId;
  private skin: number;
  readonly material = makeHumanMaterial();
  /** 0 invisible .. 1 solid (people fading in far off) */
  setFade(f: number): void {
    (this.material.uniforms.uFade as { value: number }).value = f;
    if (this.phone) this.phone.visible = f > 0.5;
  }
  private phase = 0;
  private idleT = 0;
  private wMove = 0;
  private wRun = 0;
  private airT = -1;
  private airDur = 0.6;
  private landT = -1;
  private lean = 0;
  private wasGrounded = true;
  private fly = false;
  private wFly = 0;
  private pIdle = new Pose();
  private pWalk = new Pose();
  private pRun = new Pose();
  private pLoco = new Pose();
  private pJump = new Pose();
  private pOut = new Pose();
  private leanQ = new THREE.Quaternion();
  private phone: THREE.Mesh | null = null;
  private umb: THREE.Mesh | null = null;
  private umbC = -1;
  private readonly umbQ = new THREE.Quaternion();
  private ride: RideTargets | null = null;
  private gR: THREE.Quaternion[] = [];
  private gP: THREE.Vector3[] = [];

  private static cache = new Map<string, THREE.BufferGeometry>();

  /** `npc`: a custom look; bodies with the same key share one geometry. */
  private style: Style = DEFAULT_STYLE;
  constructor(outfit: OutfitId = 'overcoat', skin = 2, npc?: { look: Look; key: string }, style: Style = DEFAULT_STYLE) {
    this.outfit = outfit;
    this.skin = skin;
    this.style = style;
    for (let i = 0; i < NB; i++) {
      const b = new THREE.Bone();
      b.name = BONE_NAMES[i]!;
      const p = BIND[i]!;
      const pi = PARENT[i]!;
      const pp = pi >= 0 ? BIND[pi]! : ([0, 0, 0] as V3);
      b.position.set(p[0] - pp[0], p[1] - pp[1], p[2] - pp[2]);
      if (pi >= 0) this.bones[pi]!.add(b);
      this.bones.push(b);
    }
    let geo: THREE.BufferGeometry;
    if (npc) {
      geo = Human.cache.get(npc.key) ?? buildBody(npc.look);
      Human.cache.set(npc.key, geo);
    } else geo = buildBody(lookFor(outfit, pickOf(SKINS, skin).rgb, style));
    this.mesh = new THREE.SkinnedMesh(geo, this.material);
    this.mesh.add(this.bones[0]!);
    this.mesh.bind(new THREE.Skeleton(this.bones));
    this.mesh.frustumCulled = false;
    this.root.add(this.mesh);
    this.animate(0, 0, true, 0, 0);
  }

  /** Take off (true) or stop flying `drop` metres up (false): you fall in the jump clip's air pose. */
  setFly(on: boolean, drop = 0): void {
    this.fly = on;
    if (!on) {
      this.airT = 0;
      this.airDur = Math.max(0.3, Math.sqrt((2 * drop) / 24));
      this.landT = -1;
      this.wasGrounded = false;
    }
  }

  /** Sit on a bike (targets updated by the caller every frame), or null to get off. */
  setRide(t: RideTargets | null): void {
    this.ride = t;
  }

  /** Hands on the grips, feet where they go, leaning to the bars (two-bone IK per limb). */
  private ridePose(): void {
    const r = this.ride!;
    const L = this.pOut.q;
    if (!this.gR.length)
      for (let k = 0; k < NB; k++) {
        this.gR.push(new THREE.Quaternion());
        this.gP.push(new THREE.Vector3());
      }
    for (let k = 0; k < NB; k++) L[k]!.identity();
    L[BI.hips]!.setFromAxisAngle(X_AXIS, r.lean * 0.6);
    L[BI.spine]!.setFromAxisAngle(X_AXIS, r.lean * 0.25);
    L[BI.chest]!.setFromAxisAngle(X_AXIS, r.lean * 0.15);
    // eyes up the road
    L[BI.neck]!.setFromAxisAngle(X_AXIS, -r.lean * 0.45);
    L[BI.head]!.setFromAxisAngle(X_AXIS, -r.lean * 0.4);
    const hips = r.hips;
    // forward kinematics for everything above the limbs
    const fk = (i: number) => {
      const p = PARENT[i]!;
      if (p < 0) {
        this.gR[i]!.copy(L[i]!);
        this.gP[i]!.copy(hips);
        return;
      }
      this.gR[i]!.multiplyQuaternions(this.gR[p]!, L[i]!);
      const o = BIND[i]!;
      const po = BIND[p]!;
      this.gP[i]!.set(o[0] - po[0], o[1] - po[1], o[2] - po[2]).applyQuaternion(this.gR[p]!).add(this.gP[p]!);
    };
    for (let k = 0; k < NB; k++) fk(k);
    // a limb: joints a -> b -> c, aiming c at `target` with the middle joint bent toward `pole`
    const limb = (a: number, b: number, c: number, target: THREE.Vector3, pole: THREE.Vector3, endDir?: THREE.Vector3) => {
      const A = this.gP[a]!;
      const K = _v[0]!;
      solve2(A, target, bindLen(a, b), bindLen(b, c), pole, K);
      const d1 = _v[1]!.copy(K).sub(A).normalize();
      const d2 = _v[2]!.copy(target).sub(K).normalize();
      const pa = PARENT[a]!;
      // upper bone: shortest turn from its rest direction; lower bone: hinge on from the upper
      const gA = _q[0]!.setFromUnitVectors(bindDir(a), d1);
      L[a]!.copy(this.gR[pa]!).invert().multiply(gA);
      const gB = _q[1]!.setFromUnitVectors(_v[3]!.copy(bindDir(b)).applyQuaternion(gA), d2).multiply(gA);
      L[b]!.copy(gA).invert().multiply(gB);
      if (endDir) {
        const gC = _q[2]!.setFromUnitVectors(_v[3]!.copy(bindDir(c)).applyQuaternion(gB), endDir).multiply(gB);
        L[c]!.copy(gB).invert().multiply(gC);
      } else {
        // feet: level, toes a touch down
        L[c]!.copy(gB).invert().multiply(_q[2]!.setFromAxisAngle(X_AXIS, 0.12));
      }
    };
    const kneePole = new THREE.Vector3(0, 0.35, 1);
    for (const [th, sh, ft, ped] of [
      [BI.thighR, BI.shinR, BI.footR, r.feet[0]],
      [BI.thighL, BI.shinL, BI.footL, r.feet[1]],
    ] as const) {
      // ankle a little above and behind the ball of the foot
      const t = new THREE.Vector3(ped.x, ped.y + 0.075, ped.z - 0.09);
      limb(th, sh, ft, t, kneePole);
    }
    for (const [ua, fa, hd, grip, s] of [
      [BI.upperArmR, BI.foreArmR, BI.handR, r.grips[0], -1],
      [BI.upperArmL, BI.foreArmL, BI.handL, r.grips[1], 1],
    ] as const) {
      const A = this.gP[ua]!;
      const toGrip = new THREE.Vector3().copy(grip).sub(A).normalize();
      const wrist = new THREE.Vector3().copy(grip).addScaledVector(toGrip, -0.07);
      limb(ua, fa, hd, wrist, new THREE.Vector3(s * 0.8, -0.5, -0.4), toGrip);
    }
    for (let k = 0; k < NB; k++) this.bones[k]!.quaternion.copy(L[k]!);
    this.bones[0]!.position.copy(hips);
  }

  /** Hold a phone and look at it (people on Locust). */
  setPhone(on: boolean): void {
    if (on === !!this.phone) return;
    if (on) {
      this.phone = new THREE.Mesh(phoneGeometry(), (phoneMat ??= makeLitMaterial()));
      this.phone.position.set(0.0, -0.085, 0.03);
      this.phone.rotation.set(0, 0, 0);
      this.phone.castShadow = true;
      this.bones[BI.handR]!.add(this.phone);
    } else {
      this.phone!.removeFromParent();
      this.phone = null;
    }
  }

  /** Hold an umbrella (colour index, see umbrellaFor) up over your head, or put it away (null). */
  setUmbrella(c: number | null): void {
    if ((c ?? -1) === this.umbC) return;
    if (this.umb) {
      this.umb.removeFromParent();
      this.umb = null;
    }
    this.umbC = c ?? -1;
    if (c === null) return;
    this.umb = new THREE.Mesh(umbrellaGeometry(c), (umbMat ??= makeLitMaterial()));
    this.umb.position.set(0, -0.075, 0.01); // the fist, a little way along the hand
    this.umb.castShadow = true;
    this.umb.frustumCulled = false;
    this.bones[BI.handR]!.add(this.umb);
  }

  get object(): THREE.SkinnedMesh {
    return this.mesh;
  }

  setLook(outfit: OutfitId, skin: number, style: Style = this.style): void {
    if (outfit === this.outfit && skin === this.skin && style.body === this.style.body && style.hair === this.style.hair && style.hairColor === this.style.hairColor) return;
    this.outfit = outfit;
    this.skin = skin;
    this.style = { ...style };
    const old = this.mesh.geometry;
    this.mesh.geometry = buildBody(lookFor(outfit, pickOf(SKINS, skin).rgb, style));
    old.dispose();
  }

  /**
   * speed m/s; grounded; vy vertical speed; yawRate rad/s (turning, for leaning into turns).
   * Locomotion is phase-locked to the distance travelled (walk and run share a phase that starts
   * at the left heel strike), so planted feet don't slide.
   */
  animate(dt: number, speed: number, grounded: boolean, vy: number, yawRate: number): void {
    if (BIND_POSE) return;
    if (this.ride) {
      this.ridePose();
      return;
    }
    this.idleT += dt;
    const moving = grounded && speed > 0.05;
    this.wMove += (sstep(0.08, 0.7, moving ? speed : 0) - this.wMove) * (1 - Math.exp(-dt * (moving ? 7 : 5)));
    this.wRun += (sstep(WALK_SPEED * 1.15, RUN_SPEED * 0.85, speed) - this.wRun) * (1 - Math.exp(-dt * 6));
    const L = CLIPS.walk!.distance * (1 - this.wRun) + CLIPS.run!.distance * this.wRun;
    // past a run the legs can't keep up stride for stride: let the
    // cadence rise slowly so it reads as an all-out sprint instead of a blur
    const top = RUN_SPEED * 1.1;
    const pace = speed > top ? top + (speed - top) * 0.3 : speed;
    if (grounded) this.phase = (this.phase + (Math.max(pace, 0.35 * this.wMove) * dt) / L) % 1;

    // jump: in the air the clip's airborne stretch is mapped onto the predicted air time; on
    // landing the clip's own landing plays out
    const jc = CLIPS.jump!;
    if (this.fly) {
      this.airT = -1;
      this.landT = -1;
      this.wasGrounded = false;
    }
    this.wFly += ((this.fly ? 1 : 0) - this.wFly) * (1 - Math.exp(-dt * 5));
    if (!grounded && this.wasGrounded) {
      this.airT = 0;
      this.airDur = vy > 0.5 ? (2 * vy) / 24 : 0.45;
      this.landT = -1;
    }
    if (grounded && !this.wasGrounded && this.airT >= 0) {
      this.landT = 0;
      this.airT = -1;
    }
    this.wasGrounded = grounded;
    let wJump = 0;
    if (this.airT >= 0) {
      this.airT += dt;
      const take = jc.takeoff ?? 0.35;
      const land = jc.land ?? take + 0.35;
      const u = Math.min(1, this.airT / Math.max(0.2, this.airDur));
      sample(jc, take - 0.05 + u * (land - take + 0.05), this.pJump);
      wJump = Math.min(1, this.airT / 0.08);
    } else if (this.landT >= 0) {
      this.landT += dt;
      const land = jc.land ?? 0.7;
      sample(jc, land + this.landT * (moving ? 1.6 : 1), this.pJump);
      wJump = 1 - sstep(0.12, moving ? 0.25 : 0.45, this.landT);
      if (wJump <= 0) this.landT = -1;
    }

    sample(CLIPS.idle!, this.idleT, this.pIdle);
    sample(CLIPS.walk!, this.phase, this.pWalk, true);
    sample(CLIPS.run!, this.phase, this.pRun, true);
    blend(this.pLoco, [this.pWalk, this.pRun], [1 - this.wRun, this.wRun]);
    const wm = this.wMove;
    if (wJump > 0) blend(this.pOut, [this.pIdle, this.pLoco, this.pJump], [(1 - wm) * (1 - wJump), wm * (1 - wJump), wJump]);
    else blend(this.pOut, [this.pIdle, this.pLoco], [1 - wm, wm]);

    // lean into turns (centripetal): roll toward the inside of the turn, more the faster you go
    const want = Math.max(-0.22, Math.min(0.22, -yawRate * speed * 0.03));
    this.lean += (want - this.lean) * (1 - Math.exp(-dt * 6));
    this.leanQ.setFromAxisAngle(Z_AXIS, this.lean);

    if (this.wFly > 0.002) for (const [b, q] of FLY) this.pOut.q[b]!.slerp(q, this.wFly);
    if (this.umb && this.wFly < 0.5) {
      this.pOut.q[BI.upperArmR]!.copy(UMB.upper);
      this.pOut.q[BI.foreArmR]!.copy(UMB.fore);
      this.pOut.q[BI.handR]!.copy(UMB.hand);
    } else if (this.phone && this.wFly < 0.5) {
      this.pOut.q[BI.upperArmR]!.copy(PHONE.upper);
      this.pOut.q[BI.foreArmR]!.copy(PHONE.fore);
      this.pOut.q[BI.handR]!.copy(PHONE.hand);
      this.pOut.q[BI.neck]!.multiply(PHONE.neck);
      this.pOut.q[BI.head]!.multiply(PHONE.head);
    }
    for (let k = 0; k < NB; k++) this.bones[k]!.quaternion.copy(this.pOut.q[k]!);
    this.bones[0]!.quaternion.premultiply(this.leanQ);
    this.bones[0]!.position.set(BIND[0]![0] + this.pOut.root.x, BIND[0]![1] + this.pOut.root.y, BIND[0]![2] + this.pOut.root.z);
    if (this.umb) {
      // keep the umbrella upright whatever the arm's doing: undo the rotations down to the hand
      const q = this.umbQ.copy(this.bones[0]!.quaternion);
      for (const b of UMB_CHAIN) q.multiply(this.bones[b]!.quaternion);
      this.umb.quaternion.copy(q).invert();
    }
  }

  /**
   * A body frozen in a pose (statues): the ride targets place the hips, hands and feet, then the
   * skinning is applied once on the CPU. Model frame: faces +z, left is +x, y up, metres.
   */
  static bake(look: Look, pose: RideTargets): { pos: Float32Array; nrm: Float32Array; mat: Float32Array; index: number[]; joints: THREE.Vector3[] } {
    const geo = buildBody(look);
    const key = '\u0000bake';
    Human.cache.set(key, geo);
    const h = new Human('quarterzip', 0, { look, key });
    Human.cache.delete(key);
    h.setRide(pose);
    h.ridePose();
    h.mesh.updateMatrixWorld(true);
    h.mesh.skeleton.update();
    const bm = h.mesh.skeleton.boneMatrices!;
    const P = geo.getAttribute('position');
    const N = geo.getAttribute('normal');
    const SI = geo.getAttribute('skinIndex');
    const SW = geo.getAttribute('skinWeight');
    const A = geo.getAttribute('aMat');
    const n = P.count;
    const pos = new Float32Array(n * 3);
    const nrm = new Float32Array(n * 3);
    const mat = new Float32Array(n);
    const m4 = new THREE.Matrix4();
    const v = new THREE.Vector3();
    const w3 = new THREE.Vector3();
    const accP = new THREE.Vector3();
    const accN = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      accP.set(0, 0, 0);
      accN.set(0, 0, 0);
      for (let k = 0; k < 4; k++) {
        const w = SW.getComponent(i, k);
        if (w <= 0) continue;
        m4.fromArray(bm, SI.getComponent(i, k) * 16);
        accP.addScaledVector(v.fromBufferAttribute(P, i).applyMatrix4(m4), w);
        accN.addScaledVector(w3.fromBufferAttribute(N, i).transformDirection(m4), w);
      }
      accN.normalize();
      pos.set([accP.x, accP.y, accP.z], i * 3);
      nrm.set([accN.x, accN.y, accN.z], i * 3);
      mat[i] = A ? A.getX(i) : 0;
    }
    const ix = geo.getIndex();
    const index = ix ? Array.from(ix.array as ArrayLike<number>) : Array.from({ length: n }, (_, i) => i);
    const joints = h.bones.map((b) => b.getWorldPosition(new THREE.Vector3()));
    geo.dispose();
    h.material.dispose();
    return { pos, nrm, mat, index, joints };
  }
}

export type { BoneName };
