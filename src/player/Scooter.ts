// Electric kick scooters: the folding commuter kind (10-inch tyres, a 0.6 m deck 13 cm off the
// ground, bars at 1.04 m), parked at the bike racks and Indego docks, and the one you ride, standing
// on the deck, left foot forward. The model faces +z, ground at y = 0.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeLitMaterial } from '../render/materials';
import { groundAt, surfaceAt } from '../world/terrain';

type V3 = [number, number, number];
type RGB = [number, number, number];

export const SCOOTER = {
  wheelR: 0.125,
  rearZ: -0.36,
  frontZ: 0.4,
  deckTop: 0.14,
  /** the stem's foot (pivot for steering) and the bar */
  stemBase: [0, 0.16, 0.37] as V3,
  stemTop: [0, 1.0, 0.3] as V3,
  grip: [-0.22, 1.04, 0.3] as V3,
};

/** Body colours: black, graphite, white, silver, red, dark green, navy; the last is the dock fleet's. */
const COLOURS: RGB[] = [
  [0.04, 0.04, 0.045],
  [0.2, 0.21, 0.22],
  [0.85, 0.85, 0.83],
  [0.58, 0.59, 0.6],
  [0.6, 0.08, 0.07],
  [0.1, 0.28, 0.16],
  [0.08, 0.12, 0.3],
  [0.16, 0.36, 0.62],
];
export const scooterColour = (i: number): RGB => (i >= 11 ? COLOURS[7]! : COLOURS[Math.abs(i) % 7]!);

const BLACK: RGB = [0.035, 0.035, 0.04];
const GREY: RGB = [0.42, 0.43, 0.45];
const W: RGB = [1, 1, 1];

function paint(g: THREE.BufferGeometry, c: RGB, glow = 0): THREE.BufferGeometry {
  const g2 = g.index ? g.toNonIndexed() : g;
  g2.deleteAttribute('uv');
  const n = g2.attributes.position!.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set(c, i * 3);
  g2.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g2.setAttribute('aEmissive', new THREE.BufferAttribute(new Float32Array(n).fill(glow), 1));
  return g2;
}
const Y = new THREE.Vector3(0, 1, 0);
function tube(a: V3, b: V3, r: number, c: RGB, seg = 8): THREE.BufferGeometry {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const g = new THREE.CylinderGeometry(r, r, va.distanceTo(vb), seg, 1, true);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, vb.clone().sub(va).normalize()));
  g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  return paint(g, c);
}
function box(c: V3, s: V3, col: RGB, glow = 0): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(...s).translate(...c), col, glow);
}

/** A small solid-looking wheel about x at the origin: tyre, hub, and a slot so you can see it turn. */
function wheel(): THREE.BufferGeometry {
  const R = SCOOTER.wheelR;
  const tyre = new THREE.TorusGeometry(R - 0.03, 0.03, 6, 18).rotateY(Math.PI / 2);
  const hub = new THREE.CylinderGeometry(R - 0.045, R - 0.045, 0.045, 14).rotateZ(Math.PI / 2);
  return mergeGeometries([paint(tyre, BLACK), paint(hub, GREY), box([0, 0, R - 0.06], [0.05, 0.02, 0.035], BLACK)])!;
}

/** Deck and rear end (frame colour parts tinted, the rest in their own colours). */
function body(): { paint: THREE.BufferGeometry[]; trim: THREE.BufferGeometry[] } {
  const d = SCOOTER.deckTop;
  return {
    paint: [box([0, d - 0.03, -0.02], [0.17, 0.05, 0.64], W), tube([0, d - 0.02, 0.28], SCOOTER.stemBase, 0.03, W), box([0, d + 0.02, -0.42], [0.1, 0.02, 0.16], W)],
    trim: [
      box([0, d + 0.002, -0.02], [0.15, 0.006, 0.56], BLACK),
      box([0, SCOOTER.wheelR, -0.34], [0.04, 0.05, 0.12], GREY),
      box([0, d + 0.02, -0.5], [0.06, 0.02, 0.01], [0.7, 0.05, 0.04], 1),
    ],
  };
}

/** Stem, bars and front fork, relative to the stem base (it steers about the stem). */
function front(): { paint: THREE.BufferGeometry[]; trim: THREE.BufferGeometry[] } {
  const b = SCOOTER.stemBase;
  const t = SCOOTER.stemTop;
  const rel = (p: V3): V3 => [p[0] - b[0], p[1] - b[1], p[2] - b[2]];
  const g = SCOOTER.grip;
  return {
    paint: [tube(rel(b), rel(t), 0.022, W), tube(rel([0, b[1], b[2]]), rel([0, SCOOTER.wheelR, SCOOTER.frontZ]), 0.02, W)],
    trim: [
      tube(rel([-0.2, g[1], g[2]]), rel([0.2, g[1], g[2]]), 0.013, GREY),
      tube(rel([-0.27, g[1], g[2]]), rel([-0.16, g[1], g[2]]), 0.02, BLACK),
      tube(rel([0.16, g[1], g[2]]), rel([0.27, g[1], g[2]]), 0.02, BLACK),
      box(rel([0, t[1] + 0.01, t[2] + 0.02]), [0.08, 0.04, 0.05], BLACK),
      box(rel([0, 0.42, 0.37]), [0.06, 0.035, 0.03], [0.95, 0.95, 0.85], 1.2),
    ],
  };
}

let parkedGeo: { paint: THREE.BufferGeometry; trim: THREE.BufferGeometry } | null = null;
function parkedGeometry(): { paint: THREE.BufferGeometry; trim: THREE.BufferGeometry } {
  if (parkedGeo) return parkedGeo;
  const bd = body();
  const fr = front();
  const atStem = (g: THREE.BufferGeometry) => g.translate(...SCOOTER.stemBase);
  parkedGeo = {
    paint: mergeGeometries([...bd.paint, ...fr.paint.map(atStem)])!,
    trim: mergeGeometries([...bd.trim, ...fr.trim.map(atStem), wheel().translate(0, SCOOTER.wheelR, SCOOTER.frontZ), wheel().translate(0, SCOOTER.wheelR, SCOOTER.rearZ)])!,
  };
  return parkedGeo;
}

export interface ParkedScooter {
  x: number;
  z: number;
  h: number;
  colour: number;
  /** the level it was left on (under or on the Locust bridge); rack scooters sit on the highest surface */
  y?: number;
}

/** All the parked scooters; the ones within 140 m of you are drawn (two instanced meshes). */
export class ParkedScooters {
  readonly group = new THREE.Group();
  readonly list: ParkedScooter[] = [];
  private paint: THREE.InstancedMesh;
  private trim: THREE.InstancedMesh;
  private lastX = 1e9;
  private lastZ = 1e9;
  private dirty = true;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly c = new THREE.Color();
  private readonly e = new THREE.Euler();

  constructor() {
    const g = parkedGeometry();
    const mat = makeLitMaterial();
    const cap = 700;
    this.paint = new THREE.InstancedMesh(g.paint, mat, cap);
    this.paint.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.trim = new THREE.InstancedMesh(g.trim, mat, cap);
    for (const im of [this.paint, this.trim]) {
      im.count = 0;
      im.frustumCulled = false;
      im.userData.caster = true;
      im.name = 'scooters';
      this.group.add(im);
    }
  }

  /** flat: x, z, heading, colour per scooter */
  load(flat: number[] | undefined): void {
    if (!flat) return;
    for (let i = 0; i + 3 < flat.length; i += 4) this.list.push({ x: flat[i]!, z: flat[i + 1]!, h: flat[i + 2]!, colour: flat[i + 3]! });
    this.dirty = true;
  }

  nearest(x: number, z: number, r: number): number {
    let best = -1;
    let bd = r;
    this.list.forEach((b, i) => {
      const d = Math.hypot(b.x - x, b.z - z);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }

  take(i: number): ParkedScooter {
    this.dirty = true;
    return this.list.splice(i, 1)[0]!;
  }

  put(b: ParkedScooter): void {
    this.list.push(b);
    this.dirty = true;
  }

  update(px: number, pz: number): void {
    if (!this.dirty && Math.hypot(px - this.lastX, pz - this.lastZ) < 20) return;
    this.dirty = false;
    this.lastX = px;
    this.lastZ = pz;
    let n = 0;
    for (const b of this.list) {
      if (Math.abs(b.x - px) > 140 || Math.abs(b.z - pz) > 140 || n >= 700) continue;
      this.p.set(b.x, surfaceAt(b.x, b.z, b.y ?? groundAt(b.x, b.z)), b.z);
      // standing on its kickstand, leaning a little to its left
      this.q.setFromEuler(this.e.set(0, b.h, 0.09, 'YXZ'));
      this.m.compose(this.p, this.q, this.one);
      this.paint.setMatrixAt(n, this.m);
      this.trim.setMatrixAt(n, this.m);
      const col = scooterColour(b.colour);
      this.paint.setColorAt(n, this.c.setRGB(col[0], col[1], col[2]));
      n++;
    }
    for (const im of [this.paint, this.trim]) {
      im.count = n;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
  }
}

/** The scooter you're on: wheels turn, the stem steers. */
export class RideScooter {
  readonly root = new THREE.Group();
  private frontG = new THREE.Group();
  private wheelF = new THREE.Group();
  private wheelR = new THREE.Group();
  private paintMesh: THREE.Mesh[] = [];
  private steer = 0;
  private readonly axis = new THREE.Vector3(...SCOOTER.stemTop).sub(new THREE.Vector3(...SCOOTER.stemBase)).normalize();

  constructor() {
    const mat = makeLitMaterial();
    const bd = body();
    const fr = front();
    const bodyPaint = new THREE.Mesh(mergeGeometries(bd.paint)!, mat);
    const frontPaint = new THREE.Mesh(mergeGeometries(fr.paint)!, mat);
    this.paintMesh.push(bodyPaint, frontPaint);
    this.root.add(bodyPaint, new THREE.Mesh(mergeGeometries(bd.trim)!, mat));
    this.frontG.position.set(...SCOOTER.stemBase);
    this.frontG.add(frontPaint, new THREE.Mesh(mergeGeometries(fr.trim)!, mat));
    this.wheelF.add(new THREE.Mesh(wheel(), mat));
    this.wheelF.position.set(0, SCOOTER.wheelR - SCOOTER.stemBase[1], SCOOTER.frontZ - SCOOTER.stemBase[2]);
    this.frontG.add(this.wheelF);
    this.wheelR.add(new THREE.Mesh(wheel(), mat));
    this.wheelR.position.set(0, SCOOTER.wheelR, SCOOTER.rearZ);
    this.root.add(this.frontG, this.wheelR);
    this.root.traverse((o) => {
      o.castShadow = true;
    });
  }

  setColour(i: number): void {
    const c = scooterColour(i);
    for (const m of this.paintMesh) {
      const col = m.geometry.attributes.color as THREE.BufferAttribute;
      for (let k = 0; k < col.count; k++) col.setXYZ(k, c[0], c[1], c[2]);
      col.needsUpdate = true;
    }
  }

  /** speed m/s, steer angle (rad, + = left) */
  update(dt: number, speed: number, steer: number): void {
    const spin = (speed / SCOOTER.wheelR) * dt;
    this.wheelF.rotation.x += spin;
    this.wheelR.rotation.x += spin;
    this.steer += (Math.max(-0.5, Math.min(0.5, steer)) - this.steer) * Math.min(1, dt * 8);
    this.frontG.quaternion.setFromAxisAngle(this.axis, this.steer);
  }

  /** Where the grips are now (right, left), in the scooter's frame. */
  grips(out: [THREE.Vector3, THREE.Vector3]): void {
    for (const [i, s] of [[0, 1], [1, -1]] as const) {
      out[i]!.set(SCOOTER.grip[0] * s, SCOOTER.grip[1], SCOOTER.grip[2]).sub(this.frontG.position).applyQuaternion(this.frontG.quaternion).add(this.frontG.position);
    }
  }

  /** Where the balls of the feet go (right, left): left foot forward, right behind, both on the deck. */
  feet(out: [THREE.Vector3, THREE.Vector3]): void {
    out[0]!.set(-0.045, SCOOTER.deckTop, -0.12);
    out[1]!.set(0.04, SCOOTER.deckTop, 0.2);
  }
}
