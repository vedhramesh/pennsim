// The occasional leaf coming down from the trees near you: it leaves a crown somewhere up in the
// canopy, see-saws and tumbles down, lies on the ground a few seconds, then is gone.
import * as THREE from 'three';
import { PROP } from '../../shared/format';
import { makeLitMaterial } from '../render/materials';
import type { ChunkData } from './chunkData';
import { surfaceAt } from './terrain';

interface Leaf {
  x: number;
  y: number;
  z: number;
  vy: number;
  ph: number;
  sw: number;
  spin: number;
  rot: number;
  ground: number;
  life: number;
}

const COLS = [
  [0.85, 0.45, 0.1],
  [0.92, 0.7, 0.18],
  [0.7, 0.2, 0.08],
  [0.55, 0.33, 0.15],
  [0.8, 0.58, 0.16],
];
const MAX = 900;
const TREE_H: Record<number, number> = { [PROP.tree]: 8, [PROP.treeTall]: 10.5, [PROP.avenue]: 20, [PROP.smallTree]: 6 };

export class Leaves {
  readonly mesh: THREE.InstancedMesh;
  private leaves: Leaf[] = [];
  private trees: { x: number; z: number; h: number }[] = [];
  private lastScan = new THREE.Vector3(1e9, 0, 1e9);
  private acc = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();

  constructor() {
    const g = new THREE.PlaneGeometry(0.07, 0.08);
    g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 3).fill(1), 3));
    g.setAttribute('aEmissive', new THREE.Float32BufferAttribute(new Float32Array(g.getAttribute('position').count), 1));
    const mat = makeLitMaterial({ side: THREE.DoubleSide });
    mat.side = THREE.DoubleSide;
    this.mesh = new THREE.InstancedMesh(g, mat, MAX);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.name = 'falling leaves';
  }

  update(dt: number, px: number, pz: number, chunks: { forEachLoaded(fn: (d: ChunkData) => void): void }): void {
    dt = Math.min(dt, 0.1);
    if (Math.hypot(px - this.lastScan.x, pz - this.lastScan.z) > 15) {
      this.lastScan.set(px, 0, pz);
      this.trees.length = 0;
      chunks.forEachLoaded((d) => {
        const { xz, kind, scale } = d.props;
        for (let i = 0; i < kind.length; i++) {
          const h = TREE_H[kind[i]!];
          if (!h) continue;
          const x = xz[i * 2]!;
          const z = xz[i * 2 + 1]!;
          if (Math.abs(x - px) < 45 && Math.abs(z - pz) < 45) this.trees.push({ x, z, h: (h * scale[i]!) / 40 });
        }
      });
    }
    // about twenty leaves a second from the trees around you
    this.acc += dt * (this.trees.length ? 22 : 0);
    while (this.acc > 1 && this.leaves.length < MAX) {
      this.acc -= 1;
      const t = this.trees[Math.floor(Math.random() * this.trees.length)]!;
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * t.h * 0.3;
      const x = t.x + Math.cos(a) * r;
      const z = t.z + Math.sin(a) * r;
      this.leaves.push({ x, z, y: surfaceAt(t.x, t.z) + t.h * (0.55 + Math.random() * 0.3), vy: 0.55 + Math.random() * 0.4, ph: Math.random() * 6.28, sw: 0.3 + Math.random() * 0.5, spin: (Math.random() - 0.5) * 6, rot: Math.random() * 6.28, ground: surfaceAt(x, z) + 0.01, life: 4 + Math.random() * 3 });
    }
    if (this.acc > 1) this.acc = 0;
    let n = 0;
    const col = new THREE.Color();
    for (let i = this.leaves.length - 1; i >= 0; i--) {
      const l = this.leaves[i]!;
      if (l.y > l.ground) {
        l.ph += dt * 2.4;
        l.y = Math.max(l.ground, l.y - l.vy * dt * (0.7 + 0.5 * Math.abs(Math.sin(l.ph))));
        l.x += Math.cos(l.ph) * l.sw * dt;
        l.z += Math.sin(l.ph * 0.7) * l.sw * 0.6 * dt;
        l.rot += l.spin * dt;
      } else {
        l.life -= dt;
        if (l.life <= 0) {
          this.leaves[i] = this.leaves[this.leaves.length - 1]!;
          this.leaves.pop();
          continue;
        }
      }
    }
    for (const l of this.leaves) {
      const flat = l.y <= l.ground;
      this.e.set(flat ? -Math.PI / 2 : Math.sin(l.ph) * 1.1, l.rot, flat ? 0 : Math.cos(l.ph) * 0.8);
      this.q.setFromEuler(this.e);
      const fade = flat ? Math.min(1, l.life) : 1;
      this.s.setScalar(fade);
      this.p.set(l.x, l.y, l.z);
      this.m.compose(this.p, this.q, this.s);
      this.mesh.setMatrixAt(n, this.m);
      const c = COLS[Math.floor(Math.abs(l.rot * 7.3)) % COLS.length]!;
      col.setRGB(c[0]!, c[1]!, c[2]!);
      this.mesh.setColorAt(n, col);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
