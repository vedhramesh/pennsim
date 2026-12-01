// Debug-only: find "invisible walls" — collision with nothing visible in front of it.
// Loaded with ?scan=1; tools/colscan.py drives it.
import * as THREE from 'three';
import { acceleratedRaycast, computeBoundsTree } from 'three-mesh-bvh';
import type { Game } from '../core/Game';
import { surfaceAt } from '../world/terrain';

(THREE.BufferGeometry.prototype as any).computeBoundsTree = computeBoundsTree;
(THREE.Mesh.prototype as any).raycast = acceleratedRaycast;

export interface ScanHit {
  x: number;
  z: number;
  y: number;
  gap: number;
}

export function installScanner(game: Game): void {
  const rc = new THREE.Raycaster();
  const dirs: THREE.Vector3[] = [];
  for (let k = 0; k < 8; k++) dirs.push(new THREE.Vector3(Math.cos((k / 8) * Math.PI * 2), 0, Math.sin((k / 8) * Math.PI * 2)));
  const seg = new THREE.Line3();
  const up = new THREE.Vector3(0, 1, 0);
  const visibles = (): THREE.Object3D[] => {
    const out: THREE.Object3D[] = [];
    game.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.visible) return;
      if (o.name === 'sky' || o === game.character.root || game.character.root.children.includes(o) || o === game.character.shadowMesh) return;
      if ((m as any).isInstancedMesh) {
        out.push(m);
        return;
      }
      const g = m.geometry as any;
      if (!g.boundsTree && g.index !== undefined && g.attributes.position) g.computeBoundsTree();
      out.push(m);
    });
    return out;
  };

  (window as any).__game = game;
  (window as any).__probe = (x: number, y: number, z: number, dx: number, dz: number) => {
    game.scene.updateMatrixWorld(true);
    const o = new THREE.Vector3(x, y, z);
    const d = new THREE.Vector3(dx, 0, dz).normalize();
    const ray = new THREE.Ray(o, d);
    const cols: [string, number][] = [];
    for (const [k, e] of (game.collision as any).entries) {
      const h = e.bvh.raycastFirst(ray, THREE.DoubleSide, 0, 5);
      if (h) cols.push([k, +h.distance.toFixed(2)]);
    }
    rc.set(o, d);
    rc.near = 0;
    rc.far = 6;
    rc.firstHitOnly = false;
    const vh = rc.intersectObjects(visibles(), false).slice(0, 6).map((h) => [h.object.name || h.object.type, (h.object.parent?.name ?? ''), +h.distance.toFixed(2)]);
    return { cols, vh };
  };
  (window as any).__colscan = async (x0: number, z0: number, x1: number, z1: number, step = 3): Promise<ScanHit[]> => {
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;
    (game as any).controller.teleport(cx, 0, cz);
    await new Promise((r) => setTimeout(r, 400));
    await game.chunks.preload(cx, cz, Math.hypot(x1 - x0, z1 - z0) / 2 + 60, () => {});
    game.scene.updateMatrixWorld(true);
    const vis = visibles();
    const hits: ScanHit[] = [];
    const o = new THREE.Vector3();
    for (let x = x0; x <= x1; x += step)
      for (let z = z0; z <= z1; z += step) {
        if (!game.collision.isInside(x, z)) continue;
        // inside a building (or under the bridge deck): there's a roof above us; walls are seen from behind there
        const gy = surfaceAt(x, z);
        if (game.collision.raycast(new THREE.Vector3(x, gy + 0.5, z), up, 400) < 400) continue;
        for (const y of [gy + 0.35, gy + 1.0]) {
          // skip points that are themselves inside something solid
          seg.start.set(x, y, z);
          seg.end.set(x, y + 0.01, z);
          if (game.collision.resolveCapsule(seg, 0.05)) continue;
          o.set(x, y, z);
          for (const d of dirs) {
            const dc = game.collision.raycast(o, d, 2.2);
            if (!(dc < 2.2)) continue;
            rc.set(o, d);
            rc.near = 0;
            rc.far = dc + 0.6;
            rc.firstHitOnly = true;
            const vh = rc.intersectObjects(vis, false);
            if (vh.length) continue;
            hits.push({ x: +(x + d.x * dc).toFixed(1), z: +(z + d.z * dc).toFixed(1), y, gap: +dc.toFixed(2) });
          }
        }
      }
    return hits;
  };
}
