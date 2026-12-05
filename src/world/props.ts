// Instanced props: trees (tapered trunk + branches + leaf clusters, peak-fall colours), Penn's
// walk lanterns and cobra-head street lights with night light pools, leaf litter under trees,
// and street furniture (benches, BigBelly bins, bike racks, bollards, hydrants, blue-light phones,
// picnic tables, Indego docks, flagpoles, drinking fountains).
import * as THREE from 'three';
import { PROP } from '../../shared/format';
import { makeLitMaterial, makeLitterMaterial, makePoolMaterial, makeTreeMaterial } from '../render/materials';
import type { ChunkData } from './chunkData';
import type { ColBuilder } from './GeoBuilder';
import { groundAt, surfaceAt } from './terrain';

interface PartSpec {
  verts: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  leaf: number[];
  emis: number[];
  idx: number[];
}

function spec(): PartSpec {
  return { verts: [], normals: [], uvs: [], colors: [], leaf: [], emis: [], idx: [] };
}

function addQuad(s: PartSpec, corners: number[][], n: number[], col: number[], leaf: number, emis = 0, uvs = [0, 0, 1, 0, 1, 1, 0, 1]) {
  const b = s.verts.length / 3;
  corners.forEach((c, i) => {
    s.verts.push(c[0]!, c[1]!, c[2]!);
    s.normals.push(n[0]!, n[1]!, n[2]!);
    s.uvs.push(uvs[i * 2]!, uvs[i * 2 + 1]!);
    s.colors.push(col[0]!, col[1]!, col[2]!);
    s.leaf.push(leaf);
    s.emis.push(emis);
  });
  s.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
}

/** Box from (x0,y0,z0) to (x1,y1,z1), outward faces. */
export function addBox(s: PartSpec, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, col: number[], emis = 0, leaf = 0) {
  addQuad(s, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], col, leaf, emis);
  addQuad(s, [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], col, leaf, emis);
  addQuad(s, [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], col, leaf, emis);
  addQuad(s, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], col, leaf, emis);
  addQuad(s, [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], col, leaf, emis);
  addQuad(s, [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], col, leaf, emis);
}

/** Tapered tube from a to b (radius r0 -> r1). uv.x wraps around, uv.y = metres along. leaf=0 bark, 2 = painted metal. */
function addTube(s: PartSpec, a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, sides: number, col: number[], leaf = 0, emis = 0, cap = false) {
  const axis = b.clone().sub(a);
  const len = axis.length();
  axis.normalize();
  const ref = Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(axis, ref).normalize();
  const v = new THREE.Vector3().crossVectors(axis, u).normalize();
  const base = s.verts.length / 3;
  for (let k = 0; k <= sides; k++) {
    const t = (k / sides) * Math.PI * 2;
    const n = u.clone().multiplyScalar(Math.cos(t)).addScaledVector(v, Math.sin(t));
    for (const [p, r, vy] of [
      [a, r0, 0],
      [b, r1, len],
    ] as const) {
      const q = p.clone().addScaledVector(n, r);
      s.verts.push(q.x, q.y, q.z);
      s.normals.push(n.x, n.y, n.z);
      s.uvs.push(k / sides, vy + a.y);
      s.colors.push(col[0]!, col[1]!, col[2]!);
      s.leaf.push(leaf);
      s.emis.push(emis);
    }
  }
  for (let k = 0; k < sides; k++) {
    const i = base + k * 2;
    s.idx.push(i, i + 2, i + 3, i, i + 3, i + 1);
  }
  if (cap) {
    const c = s.verts.length / 3;
    s.verts.push(b.x, b.y, b.z);
    s.normals.push(axis.x, axis.y, axis.z);
    s.uvs.push(0.5, 0.5);
    s.colors.push(col[0]!, col[1]!, col[2]!);
    s.leaf.push(leaf);
    s.emis.push(emis);
    for (let k = 0; k < sides; k++) s.idx.push(base + k * 2 + 1, base + k * 2 + 3, c);
  }
}

function toGeom(s: PartSpec): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(s.verts, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(s.normals, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(s.uvs, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(s.colors, 3));
  g.setAttribute('aLeaf', new THREE.Float32BufferAttribute(s.leaf, 1));
  g.setAttribute('aEmissive', new THREE.Float32BufferAttribute(s.emis, 1));
  g.setIndex(s.idx);
  g.computeBoundingSphere();
  return g;
}

function rng(seed: number) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deciduous tree ~`H` m tall: tapered trunk splitting into 4-5 limbs, and a crown made of
 * leaf-cluster cards scattered through an ellipsoid (so it reads as a volume from any angle).
 */
function deciduous(H: number, crownR: number, crownY: number, cards: number, seed: number): THREE.BufferGeometry {
  const s = spec();
  const r = rng(seed);
  const bark = [0.36, 0.31, 0.26];
  const split = crownY - crownR * 0.55;
  const tr = 0.17 + H * 0.012;
  addTube(s, new THREE.Vector3(0, -0.2, 0), new THREE.Vector3(0.05, split, 0.02), tr * 1.25, tr * 0.8, 9, bark);
  // root flare
  addTube(s, new THREE.Vector3(0, -0.2, 0), new THREE.Vector3(0, 0.45, 0), tr * 1.7, tr * 1.2, 9, bark);
  const limbs = 4 + Math.floor(r() * 2);
  const tips: THREE.Vector3[] = [];
  for (let k = 0; k < limbs; k++) {
    const a = (k / limbs) * Math.PI * 2 + r() * 0.8;
    const out = crownR * (0.45 + r() * 0.35);
    const tip = new THREE.Vector3(Math.cos(a) * out, crownY + crownR * (0.1 + r() * 0.5), Math.sin(a) * out);
    const from = new THREE.Vector3(0.05, split - 0.2, 0.02);
    addTube(s, from, tip, tr * 0.62, tr * 0.18, 6, bark);
    tips.push(tip);
    // a couple of twigs off each limb
    for (let q = 0; q < 2; q++) {
      const m = from.clone().lerp(tip, 0.55 + q * 0.2);
      const t2 = m.clone().add(new THREE.Vector3((r() - 0.5) * crownR * 0.8, crownR * (0.2 + r() * 0.4), (r() - 0.5) * crownR * 0.8));
      addTube(s, m, t2, tr * 0.2, tr * 0.06, 4, bark);
    }
  }
  // leaf clusters
  for (let k = 0; k < cards; k++) {
    let p: THREE.Vector3;
    do p = new THREE.Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
    while (p.lengthSq() > 1);
    p.multiply(new THREE.Vector3(crownR, crownR * 0.78, crownR)).add(new THREE.Vector3(0, crownY, 0));
    const size = crownR * (0.55 + r() * 0.35);
    const yaw = r() * Math.PI;
    const tilt = (r() - 0.5) * 1.1;
    const ax = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
    const up = new THREE.Vector3(-Math.sin(yaw) * Math.sin(tilt), Math.cos(tilt), Math.cos(yaw) * Math.sin(tilt));
    const n = new THREE.Vector3().crossVectors(ax, up).normalize();
    // outward-ish normal so the crown shades like a ball
    const outN = p.clone().sub(new THREE.Vector3(0, crownY, 0)).normalize().lerp(n, 0.3).normalize();
    const c = [
      p.clone().addScaledVector(ax, -size / 2).addScaledVector(up, -size / 2),
      p.clone().addScaledVector(ax, size / 2).addScaledVector(up, -size / 2),
      p.clone().addScaledVector(ax, size / 2).addScaledVector(up, size / 2),
      p.clone().addScaledVector(ax, -size / 2).addScaledVector(up, size / 2),
    ];
    const v = (r() * 4) | 0;
    const uv = [v * 0.25, 0, v * 0.25 + 0.25, 0, v * 0.25 + 0.25, 1, v * 0.25, 1];
    // colour channel carries a per-card random (0..1) for the shader's leaf palette
    const rnd = r();
    addQuad(s, c.map((q) => [q.x, q.y, q.z]), [outN.x, outN.y, outN.z], [rnd, k / cards, 0], 1, 0, uv);
  }
  return toGeom(s);
}

/**
 * A small multi-stemmed tree ~6 m (the understory trees in the Quad's beds): three or four thin
 * stems from one root, leaning out, a light open crown.
 */
function multiStem(seed: number): THREE.BufferGeometry {
  const s = spec();
  const r = rng(seed);
  const bark = [0.33, 0.3, 0.27];
  const stems = 3 + Math.floor(r() * 2);
  const tips: THREE.Vector3[] = [];
  for (let k = 0; k < stems; k++) {
    const a = (k / stems) * Math.PI * 2 + r() * 0.9;
    const lean = 0.5 + r() * 0.7;
    const top = new THREE.Vector3(Math.cos(a) * lean, 3.4 + r() * 1.2, Math.sin(a) * lean);
    const foot = new THREE.Vector3(Math.cos(a) * 0.08, -0.1, Math.sin(a) * 0.08);
    addTube(s, foot, top, 0.07, 0.035, 5, bark);
    for (let q = 0; q < 2; q++) {
      const m = foot.clone().lerp(top, 0.6 + q * 0.25);
      addTube(s, m, m.clone().add(new THREE.Vector3((r() - 0.5) * 1.6, 0.6 + r() * 0.8, (r() - 0.5) * 1.6)), 0.03, 0.012, 4, bark);
    }
    tips.push(top);
  }
  // leaf clusters round the stems' tops: a light, open crown
  const cards = 16;
  for (let k = 0; k < cards; k++) {
    const t = tips[k % tips.length]!;
    const p = t.clone().add(new THREE.Vector3((r() - 0.5) * 2.4, (r() - 0.2) * 1.6, (r() - 0.5) * 2.4));
    const size = 1.1 + r() * 0.6;
    const yaw = r() * Math.PI;
    const tilt = (r() - 0.5) * 1.1;
    const ax = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
    const up = new THREE.Vector3(-Math.sin(yaw) * Math.sin(tilt), Math.cos(tilt), Math.cos(yaw) * Math.sin(tilt));
    const outN = p.clone().sub(new THREE.Vector3(0, 4.2, 0)).normalize();
    const c = [
      p.clone().addScaledVector(ax, -size / 2).addScaledVector(up, -size / 2),
      p.clone().addScaledVector(ax, size / 2).addScaledVector(up, -size / 2),
      p.clone().addScaledVector(ax, size / 2).addScaledVector(up, size / 2),
      p.clone().addScaledVector(ax, -size / 2).addScaledVector(up, size / 2),
    ];
    const v = (r() * 4) | 0;
    addQuad(s, c.map((q) => [q.x, q.y, q.z]), [outN.x, outN.y, outN.z], [r(), k / cards, 0], 1, 0, [v * 0.25, 0, v * 0.25 + 0.25, 0, v * 0.25 + 0.25, 1, v * 0.25, 1]);
  }
  return toGeom(s);
}

function conifer(H: number, seed: number): THREE.BufferGeometry {
  const s = spec();
  const r = rng(seed);
  addTube(s, new THREE.Vector3(0, -0.2, 0), new THREE.Vector3(0, H * 0.95, 0), 0.22, 0.05, 7, [0.3, 0.22, 0.17]);
  const tiers = 7;
  for (let t = 0; t < tiers; t++) {
    const y = H * (0.18 + (t / tiers) * 0.78);
    const R = (1 - t / tiers) * H * 0.26 + 0.4;
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI + r() * 0.6;
      const ax = [Math.cos(a) * R, 0, Math.sin(a) * R];
      const hgt = H * 0.22;
      addQuad(
        s,
        [
          [-ax[0]!, y - hgt * 0.4, -ax[2]!],
          [ax[0]!, y - hgt * 0.4, ax[2]!],
          [ax[0]! * 0.25, y + hgt * 0.6, ax[2]! * 0.25],
          [-ax[0]! * 0.25, y + hgt * 0.6, -ax[2]! * 0.25],
        ],
        [0, 0.7, 0],
        [r(), 0.5, 1],
        1,
        0,
        [0, 0, 0.25, 0, 0.25, 1, 0, 1],
      );
    }
  }
  return toGeom(s);
}

/** Penn's walk lantern: black fluted post, ring, glass lantern with a cap (~3.9 m). */
function lanternGeometry(): THREE.BufferGeometry {
  const s = spec();
  const black = [0.07, 0.08, 0.075];
  addTube(s, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.7, 0), 0.16, 0.13, 8, black, 2);
  addTube(s, new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0, 3.2, 0), 0.075, 0.06, 8, black, 2);
  addTube(s, new THREE.Vector3(0, 3.2, 0), new THREE.Vector3(0, 3.3, 0), 0.14, 0.14, 8, black, 2, 0, true);
  addTube(s, new THREE.Vector3(0, 3.3, 0), new THREE.Vector3(0, 3.85, 0), 0.13, 0.2, 6, [1.0, 0.88, 0.64], 2, 1);
  addTube(s, new THREE.Vector3(0, 3.85, 0), new THREE.Vector3(0, 4.05, 0), 0.24, 0.05, 6, black, 2, 0, true);
  return toGeom(s);
}

/** Cobra-head street light: tall gray pole, curved arm, flat luminaire (~8.5 m). */
function cobraGeometry(): THREE.BufferGeometry {
  const s = spec();
  const gray = [0.5, 0.52, 0.52];
  addTube(s, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 8.2, 0), 0.13, 0.08, 8, gray, 2);
  addTube(s, new THREE.Vector3(0, 7.9, 0), new THREE.Vector3(0, 8.45, 1.0), 0.05, 0.05, 5, gray, 2);
  addTube(s, new THREE.Vector3(0, 8.45, 1.0), new THREE.Vector3(0, 8.5, 2.2), 0.05, 0.05, 5, gray, 2);
  addBox(s, -0.22, 8.38, 2.0, 0.22, 8.55, 2.9, [0.45, 0.47, 0.47]);
  addBox(s, -0.17, 8.36, 2.08, 0.17, 8.38, 2.82, [1.0, 0.9, 0.72], 1);
  return toGeom(s);
}

function benchGeometry(): THREE.BufferGeometry {
  const s = spec();
  const wood = [0.52, 0.36, 0.22];
  const iron = [0.08, 0.09, 0.085];
  for (const x of [-0.75, 0.75]) {
    addBox(s, x - 0.04, 0, -0.25, x + 0.04, 0.42, -0.19, iron);
    addBox(s, x - 0.04, 0, 0.18, x + 0.04, 0.42, 0.24, iron);
    addBox(s, x - 0.04, 0.4, -0.27, x + 0.04, 0.44, 0.26, iron);
    addBox(s, x - 0.04, 0.42, -0.28, x + 0.04, 0.9, -0.22, iron);
    addBox(s, x - 0.04, 0.6, 0.12, x + 0.04, 0.64, 0.26, iron); // armrest
  }
  for (let k = 0; k < 4; k++) addBox(s, -0.9, 0.44, -0.22 + k * 0.12, 0.9, 0.48, -0.13 + k * 0.12, wood);
  for (let k = 0; k < 3; k++) addBox(s, -0.9, 0.54 + k * 0.12, -0.28, 0.9, 0.63 + k * 0.12, -0.24, wood);
  return toGeom(s);
}

/** The Quad's walks: a backless bench of dark wooden slats on two black steel legs, 1.8 m long. */
function benchFlatGeometry(): THREE.BufferGeometry {
  const s = spec();
  const wood = [0.3, 0.21, 0.15];
  const iron = [0.07, 0.07, 0.07];
  for (const x of [-0.62, 0.62]) {
    addBox(s, x - 0.035, 0, -0.2, x + 0.035, 0.42, -0.15, iron);
    addBox(s, x - 0.035, 0, 0.15, x + 0.035, 0.42, 0.2, iron);
    addBox(s, x - 0.035, 0.38, -0.22, x + 0.035, 0.42, 0.22, iron);
  }
  for (let k = 0; k < 6; k++) addBox(s, -0.9, 0.42, -0.24 + k * 0.08, 0.9, 0.46, -0.18 + k * 0.08, wood);
  return toGeom(s);
}

function binGeometry(): THREE.BufferGeometry {
  const s = spec();
  addBox(s, -0.33, 0, -0.33, 0.33, 1.2, 0.33, [0.16, 0.3, 0.2]);
  addBox(s, -0.35, 1.2, -0.35, 0.35, 1.28, 0.35, [0.2, 0.21, 0.22]);
  addBox(s, -0.3, 1.28, -0.3, 0.3, 1.31, 0.3, [0.08, 0.1, 0.14]); // solar panel
  addBox(s, -0.2, 0.75, 0.33, 0.2, 0.95, 0.34, [0.12, 0.12, 0.12]); // hopper door
  return toGeom(s);
}

function bikeRackGeometry(): THREE.BufferGeometry {
  const s = spec();
  const steel = [0.42, 0.43, 0.44];
  for (const x of [-1.2, -0.4, 0.4, 1.2]) {
    addTube(s, new THREE.Vector3(x, 0, -0.35), new THREE.Vector3(x, 0.78, -0.3), 0.025, 0.025, 5, steel, 2);
    addTube(s, new THREE.Vector3(x, 0.78, -0.3), new THREE.Vector3(x, 0.82, 0), 0.025, 0.025, 5, steel, 2);
    addTube(s, new THREE.Vector3(x, 0.82, 0), new THREE.Vector3(x, 0.78, 0.3), 0.025, 0.025, 5, steel, 2);
    addTube(s, new THREE.Vector3(x, 0.78, 0.3), new THREE.Vector3(x, 0, 0.35), 0.025, 0.025, 5, steel, 2);
  }
  return toGeom(s);
}

function bollardGeometry(): THREE.BufferGeometry {
  const s = spec();
  addTube(s, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.95, 0), 0.1, 0.09, 8, [0.06, 0.06, 0.065], 2, 0, true);
  addTube(s, new THREE.Vector3(0, 0.8, 0), new THREE.Vector3(0, 0.84, 0), 0.105, 0.105, 8, [0.55, 0.55, 0.5], 2);
  return toGeom(s);
}

function hydrantGeometry(): THREE.BufferGeometry {
  const s = spec();
  const body = [0.78, 0.66, 0.16];
  addTube(s, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.1, 0), 0.17, 0.16, 8, body, 2);
  addTube(s, new THREE.Vector3(0, 0.1, 0), new THREE.Vector3(0, 0.62, 0), 0.12, 0.12, 8, body, 2);
  addTube(s, new THREE.Vector3(0, 0.62, 0), new THREE.Vector3(0, 0.78, 0), 0.14, 0.04, 8, [0.62, 0.64, 0.64], 2, 0, true);
  addTube(s, new THREE.Vector3(-0.2, 0.45, 0), new THREE.Vector3(0.2, 0.45, 0), 0.05, 0.05, 6, body, 2, 0, true);
  addTube(s, new THREE.Vector3(0, 0.42, 0), new THREE.Vector3(0, 0.42, 0.2), 0.07, 0.07, 6, body, 2, 0, true);
  return toGeom(s);
}

function bluePhoneGeometry(): THREE.BufferGeometry {
  const s = spec();
  addBox(s, -0.17, 0, -0.17, 0.17, 2.3, 0.17, [0.15, 0.16, 0.18]);
  addBox(s, -0.12, 1.1, 0.17, 0.12, 1.45, 0.19, [0.55, 0.56, 0.58]); // call box
  addBox(s, -0.05, 1.3, 0.19, 0.05, 1.38, 0.2, [0.9, 0.2, 0.15], 0.6);
  addTube(s, new THREE.Vector3(0, 2.3, 0), new THREE.Vector3(0, 2.62, 0), 0.13, 0.13, 8, [0.25, 0.5, 1.0], 2, 1);
  addTube(s, new THREE.Vector3(0, 2.62, 0), new THREE.Vector3(0, 2.7, 0), 0.15, 0.06, 8, [0.15, 0.16, 0.18], 2, 0, true);
  return toGeom(s);
}

function picnicGeometry(): THREE.BufferGeometry {
  const s = spec();
  const wood = [0.55, 0.4, 0.26];
  addBox(s, -0.9, 0.72, -0.38, 0.9, 0.77, 0.38, wood);
  for (const z of [-0.65, 0.65]) addBox(s, -0.9, 0.42, z - 0.14, 0.9, 0.46, z + 0.14, wood);
  for (const x of [-0.7, 0.7]) {
    addBox(s, x - 0.04, 0, -0.75, x + 0.04, 0.42, 0.75, [0.2, 0.2, 0.2]);
    addBox(s, x - 0.04, 0.42, -0.08, x + 0.04, 0.72, 0.08, [0.2, 0.2, 0.2]);
  }
  return toGeom(s);
}

function bikeShareGeometry(): THREE.BufferGeometry {
  const s = spec();
  addBox(s, -0.3, 0, -0.2, 0.3, 2.0, 0.2, [0.15, 0.32, 0.6]); // kiosk
  addBox(s, -0.22, 1.2, 0.2, 0.22, 1.6, 0.21, [0.1, 0.12, 0.15], 0.3);
  addBox(s, 0.3, 0.02, -0.1, 5.4, 0.08, 0.1, [0.35, 0.36, 0.38]); // base rail
  for (let k = 0; k < 5; k++) {
    const x = 0.9 + k * 1.0;
    addBox(s, x - 0.06, 0, -0.08, x + 0.06, 0.8, 0.08, [0.35, 0.36, 0.38]); // dock
    if (k === 3) continue;
    const blue = [0.12, 0.38, 0.72];
    // bike: two wheels (thin boxes), frame, seat, bars
    addBox(s, x - 0.02, 0, 0.15, x + 0.02, 0.66, 0.81, [0.1, 0.1, 0.1]);
    addBox(s, x - 0.02, 0, -0.81 + 1.62, x + 0.02, 0.66, -0.15 + 1.62, [0.1, 0.1, 0.1]);
    addBox(s, x - 0.04, 0.35, 0.45, x + 0.04, 0.75, 1.3, blue);
    addBox(s, x - 0.06, 0.9, 1.1, x + 0.06, 0.95, 1.3, [0.08, 0.08, 0.08]);
    addBox(s, x - 0.25, 0.95, 0.4, x + 0.25, 0.99, 0.46, [0.1, 0.1, 0.1]);
  }
  return toGeom(s);
}

function flagpoleGeometry(): THREE.BufferGeometry {
  const s = spec();
  addTube(s, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 10, 0), 0.08, 0.04, 8, [0.85, 0.85, 0.83], 2, 0, true);
  // flag: navy field + red/white stripes, as a few quads
  const W = 2.2;
  const Hh = 1.3;
  for (let k = 0; k < 7; k++) {
    const y0 = 9.75 - Hh + (k * Hh) / 7;
    const c = k % 2 ? [0.9, 0.9, 0.88] : [0.7, 0.12, 0.14];
    addQuad(s, [[0.05, y0, 0], [0.05 + W, y0, 0], [0.05 + W, y0 + Hh / 7, 0], [0.05, y0 + Hh / 7, 0]], [0, 0, 1], c, 2);
  }
  addQuad(s, [[0.05, 9.75 - Hh * 0.46, 0.005], [0.05 + W * 0.42, 9.75 - Hh * 0.46, 0.005], [0.05 + W * 0.42, 9.75, 0.005], [0.05, 9.75, 0.005]], [0, 0, 1], [0.13, 0.16, 0.38], 2);
  return toGeom(s);
}

function fountainGeometry(): THREE.BufferGeometry {
  const s = spec();
  addBox(s, -0.22, 0, -0.22, 0.22, 0.85, 0.22, [0.45, 0.46, 0.46]);
  addBox(s, -0.28, 0.85, -0.3, 0.28, 0.95, 0.3, [0.6, 0.61, 0.6]);
  return toGeom(s);
}

interface Shared {
  trees: THREE.BufferGeometry[][];
  conifers: THREE.BufferGeometry[];
  lantern: THREE.BufferGeometry;
  cobra: THREE.BufferGeometry;
  furniture: Record<number, { g: THREE.BufferGeometry; col: (c: ColBuilder, x: number, z: number, y: number, rot: number) => void }>;
  pool: THREE.BufferGeometry;
  litter: THREE.BufferGeometry;
  treeMat: THREE.ShaderMaterial;
  litMat: THREE.ShaderMaterial;
  poolMat: THREE.ShaderMaterial;
  litterMat: THREE.ShaderMaterial;
}
let shared: Shared | null = null;

function boxCol(hx: number, hz: number, h: number) {
  return (c: ColBuilder, x: number, z: number, y: number, rot: number) => {
    const cs = Math.cos(rot);
    const sn = Math.sin(rot);
    const pts: [number, number][] = [
      [-hx, -hz],
      [hx, -hz],
      [hx, hz],
      [-hx, hz],
    ].map(([a, b]) => [x + a! * cs + b! * sn, z - a! * sn + b! * cs]);
    for (let i = 0; i < 4; i++) c.quad(pts[i]![0], pts[i]![1], pts[(i + 1) % 4]![0], pts[(i + 1) % 4]![1], y, y + h);
    c.cap([pts], y + h);
  };
}
const postCol = (r: number, h: number) => (c: ColBuilder, x: number, z: number, y: number) => c.post(x, z, r, h, 6, y);

function getShared(): Shared {
  if (shared) return shared;
  const pool = new THREE.PlaneGeometry(9, 9);
  pool.rotateX(-Math.PI / 2);
  pool.translate(0, 0.06, 0);
  const litter = new THREE.PlaneGeometry(1, 1);
  litter.rotateX(-Math.PI / 2);
  litter.translate(0, 0.035, 0);
  shared = {
    trees: [
      [deciduous(8, 3.3, 5.6, 22, 11), deciduous(8, 3.0, 5.3, 20, 12), deciduous(8, 3.6, 5.9, 24, 13)],
      [deciduous(10.5, 3.6, 7.6, 24, 21), deciduous(10.5, 3.2, 7.9, 22, 22)],
      // Locust Walk's avenue (20 m nominal): clear trunk to ~10 m, a broad high crown
      [deciduous(20, 6.4, 14.6, 40, 31), deciduous(20, 5.8, 15.2, 36, 32), deciduous(20, 7.0, 14.2, 44, 33)],
      // the Quad's beds: small multi-stemmed trees (6 m nominal)
      [multiStem(41), multiStem(42), multiStem(43)],
    ],
    conifers: [conifer(9, 31), conifer(9, 32)],
    lantern: lanternGeometry(),
    cobra: cobraGeometry(),
    furniture: {
      [PROP.bench]: { g: benchGeometry(), col: boxCol(0.9, 0.3, 0.5) },
      [PROP.benchFlat]: { g: benchFlatGeometry(), col: boxCol(0.9, 0.25, 0.46) },
      [PROP.bin]: { g: binGeometry(), col: boxCol(0.35, 0.35, 1.3) },
      [PROP.bikeRack]: { g: bikeRackGeometry(), col: boxCol(1.25, 0.36, 0.85) },
      [PROP.bollard]: { g: bollardGeometry(), col: postCol(0.11, 0.95) },
      [PROP.hydrant]: { g: hydrantGeometry(), col: postCol(0.16, 0.8) },
      [PROP.bluePhone]: { g: bluePhoneGeometry(), col: boxCol(0.18, 0.18, 2.7) },
      [PROP.picnic]: { g: picnicGeometry(), col: boxCol(0.95, 0.8, 0.8) },
      [PROP.bikeShare]: { g: bikeShareGeometry(), col: boxCol(0.35, 0.25, 2.0) },
      [PROP.flagpole]: { g: flagpoleGeometry(), col: postCol(0.1, 10) },
      [PROP.fountain]: { g: fountainGeometry(), col: boxCol(0.3, 0.3, 0.95) },
    },
    pool,
    litter,
    treeMat: makeTreeMaterial(),
    litMat: makeLitMaterial(),
    poolMat: makePoolMaterial(),
    litterMat: makeLitterMaterial(),
  };
  return shared;
}

export function buildProps(chunk: ChunkData, col: ColBuilder): THREE.Object3D[] {
  const S = getShared();
  const { xz, kind, scale, rot } = chunk.props;
  const n = kind.length;
  if (!n) return [];
  const out: THREE.Object3D[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const sc = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const groups = new Map<THREE.BufferGeometry, { mat: THREE.Material; list: THREE.Matrix4[] }>();
  const push = (g: THREE.BufferGeometry, mat: THREE.Material, mx: THREE.Matrix4) => {
    if (!groups.has(g)) groups.set(g, { mat, list: [] });
    groups.get(g)!.list.push(mx.clone());
  };
  const litterList: THREE.Matrix4[] = [];
  const poolList: THREE.Matrix4[] = [];
  for (let i = 0; i < n; i++) {
    const k = kind[i]!;
    const x = xz[i * 2]!;
    const z = xz[i * 2 + 1]!;
    // street furniture stands on the ground: under the Locust bridge, not on top of it
    const y = surfaceAt(x, z, groundAt(x, z));
    const s = scale[i]! / 40;
    const a = (rot[i]! / 255) * Math.PI * 2;
    p.set(x, y, z);
    q.setFromAxisAngle(up, a);
    if (k === PROP.tree || k === PROP.treeTall || k === PROP.conifer || k === PROP.avenue || k === PROP.smallTree) {
      const set = k === PROP.conifer ? S.conifers : S.trees[k === PROP.smallTree ? 3 : k === PROP.avenue ? 2 : k === PROP.treeTall ? 1 : 0]!;
      const g = set[Math.abs(i * 7 + (x | 0)) % set.length]!;
      sc.set(s, s * (0.92 + ((i * 37) % 10) / 50), s);
      push(g, S.treeMat, m.compose(p, q, sc));
      col.post(x, z, (k === PROP.smallTree ? 0.18 : 0.28) * s, 2.5, 6, y);
      if (k !== PROP.conifer) {
        const r = (k === PROP.smallTree ? 3 : k === PROP.avenue ? 9 : k === PROP.treeTall ? 8.5 : 7.5) * s;
        litterList.push(m.compose(p, q, sc.set(r, 1, r)).clone());
      }
    } else if (k === PROP.lamp) {
      const cobra = s > 1.1;
      q.setFromAxisAngle(up, a + (cobra ? 0 : 0));
      push(cobra ? S.cobra : S.lantern, S.litMat, m.compose(p, q, sc.set(1, 1, 1)));
      poolList.push(m.compose(p, new THREE.Quaternion(), sc.set(cobra ? 1.4 : 1, 1, cobra ? 1.4 : 1)).clone());
      col.post(x, z, cobra ? 0.14 : 0.13, cobra ? 8 : 3.9, 6, y);
    } else {
      const f = S.furniture[k];
      if (!f) continue;
      push(f.g, S.litMat, m.compose(p, q, sc.set(1, 1, 1)));
      f.col(col, x, z, y, a);
    }
  }
  for (const [g, { mat, list }] of groups) {
    const mesh = new THREE.InstancedMesh(g, mat, list.length);
    list.forEach((mx, j) => mesh.setMatrixAt(j, mx));
    mesh.computeBoundingSphere();
    mesh.userData.caster = true;
    out.push(mesh);
  }
  if (litterList.length) {
    const mesh = new THREE.InstancedMesh(S.litter, S.litterMat, litterList.length);
    litterList.forEach((mx, j) => mesh.setMatrixAt(j, mx));
    mesh.computeBoundingSphere();
    mesh.renderOrder = 1;
    out.push(mesh);
  }
  if (poolList.length) {
    const pools = new THREE.InstancedMesh(S.pool, S.poolMat, poolList.length);
    poolList.forEach((mx, j) => pools.setMatrixAt(j, mx));
    pools.computeBoundingSphere();
    pools.renderOrder = 1;
    out.push(pools);
  }
  return out;
}

export { spec as propSpec, toGeom as propGeom, addQuad, addTube };
