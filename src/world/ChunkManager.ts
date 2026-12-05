// Streams 200 m chunks around the player: fetch -> decode -> mesh (one build per frame) -> dispose when far.
import * as THREE from 'three';
import type { ChunkMeta, Manifest, ManifestChunk } from '../../shared/format';
import { HERO_BUILDERS, heroHints } from '../hero';
import type { FacadeInfo } from '../hero/types';
import type { CollisionWorld } from '../physics/CollisionWorld';
import { makeBuildingMaterial, makeGroundMaterial, makeLitMaterial } from '../render/materials';
import { meshBuildings, seedOf } from './buildingMesher';
import { buildBuildingDetail } from './buildingDetail';
import { buildBeds } from './beds';
import { CAR_SPECS, parkedPick } from '../traffic/carModels';
import { ChunkData } from './chunkData';
import { ColBuilder, GeoBuilder } from './GeoBuilder';
import { LitBuilder } from './LitBuilder';
import { fetchBundle } from './loader';
import { buildProps } from './props';
import { castShadows } from '../render/shadows';
import { buildBarriers, buildCurbs, buildDoors, buildMarkings, buildSkirts, buildStairs, groundMask, layerHeights } from './streetBits';
import { drape } from './drape';
import { baseUnder, dipAt, dropGroundMask, groundAt, liftRange, terrainIsFlat } from './terrain';
import { buildWalks } from './walks';
import { GROUND, GROUND_PRIORITY } from '../../shared/format';

/** y per ground layer: asphalt 15 cm down (curbs), overlapping layers a hair apart. */
const LAYER_Y: number[] = layerHeights(GROUND_PRIORITY);

interface Loaded {
  key: string;
  group: THREE.Group;
  data: ChunkData;
}

export interface ChunkStats {
  loaded: number;
  pending: number;
  total: number;
}

/** chunk-centre distance within which the building detail (sills, cornices...) is drawn */
const DETAIL_RADIUS = 110;

export class ChunkManager {
  readonly root = new THREE.Group();
  readonly buildingMat = makeBuildingMaterial();
  readonly groundMat = makeGroundMaterial();
  readonly litMat = makeLitMaterial();
  /** ferns and flowers: thin leaves seen from both sides */
  private readonly bedMat = Object.assign(makeLitMaterial(), { side: THREE.DoubleSide });
  readonly streetMat = makeLitMaterial({ side: THREE.DoubleSide });
  loadRadius = 560;
  unloadRadius = 760;
  maxConcurrent = 4;
  facades: Record<string, FacadeInfo[]> = {};
  /** named buildings seen so far, for the place label */
  readonly named: { name: string; x: number; z: number; r: number; minX: number; maxX: number; minZ: number; maxZ: number }[] = [];

  private loaded = new Map<string, Loaded>();
  private inflight = new Set<string>();
  private ready: { key: string; data: ChunkData }[] = [];
  private failed = new Set<string>();
  private byKey = new Map<string, ManifestChunk>();
  private seenNames = new Set<string>();

  constructor(private manifest: Manifest, private collision: CollisionWorld) {
    for (const c of manifest.chunks) this.byKey.set(c.key, c);
    this.root.name = 'chunks';
  }

  get stats(): ChunkStats {
    return { loaded: this.loaded.size, pending: this.inflight.size + this.ready.length, total: this.manifest.chunks.length };
  }

  private dist(c: ManifestChunk, x: number, z: number): number {
    const s = this.manifest.chunkSize;
    const cx = Math.max(c.i * s, Math.min(x, (c.i + 1) * s));
    const cz = Math.max(c.j * s, Math.min(z, (c.j + 1) * s));
    return Math.hypot(cx - x, cz - z);
  }

  /** Kick off fetches for chunks within radius, nearest first. */
  private request(x: number, z: number, radius: number): void {
    const want = this.manifest.chunks
      .filter((c) => !this.loaded.has(c.key) && !this.inflight.has(c.key) && !this.failed.has(c.key) && !this.ready.some((r) => r.key === c.key))
      .map((c) => ({ c, d: this.dist(c, x, z) }))
      .filter((o) => o.d <= radius)
      .sort((a, b) => a.d - b.d);
    for (const { c } of want) {
      if (this.inflight.size >= this.maxConcurrent) break;
      this.inflight.add(c.key);
      fetchBundle<ChunkMeta>(c.url)
        .then((b) => this.ready.push({ key: c.key, data: new ChunkData(b) }))
        .catch((e) => {
          console.warn('chunk failed', c.key, e);
          this.failed.add(c.key);
        })
        .finally(() => this.inflight.delete(c.key));
    }
  }

  /** Load everything within `radius` before gameplay starts. */
  async preload(x: number, z: number, radius: number, onProgress: (f: number) => void): Promise<void> {
    const needed = this.manifest.chunks.filter((c) => this.dist(c, x, z) <= radius).map((c) => c.key);
    const total = needed.length || 1;
    while (true) {
      this.request(x, z, radius);
      while (this.ready.length) this.build(this.ready.shift()!);
      const done = needed.filter((k) => this.loaded.has(k) || this.failed.has(k)).length;
      onProgress(done / total);
      if (done >= needed.length) break;
      await new Promise((r) => setTimeout(r, 16));
    }
  }

  update(x: number, z: number): void {
    this.request(x, z, this.loadRadius);
    const r = this.ready.shift();
    if (r) this.build(r);
    const built = { n: r ? 1 : 0 };
    for (const [key, l] of this.loaded) {
      const c = this.byKey.get(key)!;
      const d = this.dist(c, x, z);
      if (d > this.unloadRadius) this.unload(key, l);
      else this.detail(l, d, built);
    }
  }

  /**
   * Sills, lintels, cornices, coping, eaves: real geometry on the generic buildings, built only for
   * chunks near the player (they're centimetres deep, sub-pixel further out) and freed again past
   * the radius. At most one chunk's worth per frame so walking never hitches.
   */
  private detail(l: Loaded, d: number, built: { n: number }): void {
    const has = l.group.getObjectByName('bdetail');
    if (has && d > DETAIL_RADIUS + 40) {
      l.group.remove(has);
      has.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      return;
    }
    if (has || d > DETAIL_RADIUS || built.n > 0) return;
    built.n++;
    const g = new THREE.Group();
    g.name = 'bdetail';
    const det = new LitBuilder();
    const beds = new LitBuilder();
    try {
      buildBuildingDetail(l.data, det, this.heroMode);
      buildBeds(l.data.meta.i, l.data.meta.j, this.manifest.chunkSize, beds);
    } catch (e) {
      console.warn('building detail failed', l.key, e);
    }
    if (!det.empty) {
      const m = new THREE.Mesh(det.toGeometry(), this.litMat);
      castShadows(m);
      g.add(m);
    }
    if (!beds.empty) g.add(new THREE.Mesh(beds.toGeometry(), this.bedMat));
    l.group.add(g);
  }

  /** Every loaded chunk's data (parked cars for the traffic renderer). */
  forEachLoaded(fn: (data: ChunkData) => void): void {
    for (const l of this.loaded.values()) fn(l.data);
  }

  private readonly heroMode = (slug: string) => (heroHints.glbHeroes.has(slug) ? 'glb' : HERO_BUILDERS[slug] ? 'builder' : 'none') as 'glb' | 'builder' | 'none';

  private unload(key: string, l: Loaded): void {
    this.root.remove(l.group);
    l.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry && !(m as any).isInstancedMesh) m.geometry.dispose();
      if ((m as any).isInstancedMesh) (m as unknown as THREE.InstancedMesh).dispose();
    });
    this.collision.remove(key);
    this.loaded.delete(key);
    dropGroundMask(this.byKey.get(key)!.i, this.byKey.get(key)!.j);
  }

  private build({ key, data }: { key: string; data: ChunkData }): void {
    if (this.loaded.has(key)) return;
    const group = new THREE.Group();
    group.name = `chunk ${key}`;
    const geo = new GeoBuilder();
    const col = new ColBuilder();
    const lit = new LitBuilder();
    const extras: THREE.Object3D[] = [];
    meshBuildings(data, geo, col, this.heroMode);

    // hero landmarks
    const heroParts = new Map<number, number[]>();
    data.parts.forEach((p, i) => {
      const b = data.meta.buildings[p.building]!;
      if (b.hero && HERO_BUILDERS[b.hero] && !heroHints.glbHeroes.has(b.hero)) heroParts.set(p.building, [...(heroParts.get(p.building) ?? []), i]);
    });
    for (const [bi, idxs] of heroParts) {
      const b = data.meta.buildings[bi]!;
      const base = Math.min(...idxs.map((i) => baseUnder(data.parts[i]!.rings[0]!)));
      const g0 = geo.pos.length;
      const l0 = lit.pos.length;
      const c0 = col.pos.length;
      const e0 = extras.length;
      try {
        HERO_BUILDERS[b.hero!]!({
          slug: b.hero!,
          name: b.name ?? b.hero!,
          chunk: data,
          parts: idxs.map((i) => data.parts[i]!),
          geo,
          lit,
          col,
          seed: seedOf(b.id),
          base,
          facades: this.facades[b.hero!] ?? [],
          extras,
        });
      } catch (e) {
        console.warn('hero builder failed', b.hero, e);
      }
      liftRange(geo.pos, g0, base);
      liftRange(lit.pos, l0, base);
      liftRange(col.pos, c0, base);
      for (const o of extras.slice(e0)) o.position.y += base;
    }

    // place-name index
    for (const p of data.parts) {
      const b = data.meta.buildings[p.building]!;
      if (!b.name || this.seenNames.has(b.id)) continue;
      this.seenNames.add(b.id);
      let sx = 0;
      let sz = 0;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      const ring = p.rings[0]!;
      for (const [x, z] of ring) {
        sx += x;
        sz += z;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      this.named.push({ name: b.name, x: sx / ring.length, z: sz / ring.length, r: (maxX - minX) / 2 + 12, minX, maxX, minZ, maxZ });
    }

    if (!geo.empty) {
      const m = new THREE.Mesh(geo.toGeometry(), this.buildingMat);
      m.name = 'buildings';
      group.add(m);
    }
    if (!lit.empty) {
      const m = new THREE.Mesh(lit.toGeometry(), this.litMat);
      m.name = 'hero-detail';
      group.add(m);
    }
    groundMask(data, this.manifest.chunkSize);
    const g = data.ground;
    if (g.idx.length) {
      const gg = new THREE.BufferGeometry();
      if (terrainIsFlat()) {
        const pos = new Float32Array((g.xz.length / 2) * 3);
        const type = new Float32Array(g.xz.length / 2);
        for (let i = 0; i < g.xz.length / 2; i++) {
          pos[i * 3] = g.xz[i * 2]!;
          pos[i * 3 + 1] = (LAYER_Y[g.type[i]!] ?? 0) + dipAt(g.xz[i * 2]!, g.xz[i * 2 + 1]!);
          pos[i * 3 + 2] = g.xz[i * 2 + 1]!;
          type[i] = g.type[i]!;
        }
        gg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        gg.setAttribute('aType', new THREE.BufferAttribute(type, 1));
        gg.setIndex(new THREE.BufferAttribute(g.idx, 1));
      } else {
        const d = drape(g.xz, g.type, g.idx, (t) => LAYER_Y[t] ?? 0);
        gg.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
        gg.setAttribute('normal', new THREE.BufferAttribute(d.nrm, 3));
        gg.setAttribute('aType', new THREE.BufferAttribute(d.type, 1));
        gg.setIndex(new THREE.BufferAttribute(d.idx, 1));
      }
      gg.computeBoundingSphere();
      const gm = new THREE.Mesh(gg, this.groundMat);
      gm.name = 'ground';
      gm.renderOrder = -1;
      group.add(gm);
    }
    // street level: curbs, fences/walls/railings, stairs, road paint
    {
      const size = this.manifest.chunkSize;
      const street = new LitBuilder();
      try {
        buildCurbs(data, street, size);
        buildSkirts(data, street, size, LAYER_Y);
        buildBarriers(data, street, col);
        buildStairs(data, street, col);
        buildMarkings(data, street, LAYER_Y[GROUND.road] ?? -0.15);
        buildDoors(data, street, col);
      } catch (e) {
        console.warn('street detail failed', key, e);
      }
      if (!street.empty) {
        const m = new THREE.Mesh(street.toGeometry(), this.streetMat);
        m.name = 'street';
        group.add(m);
      }
    }
    // parked cars are solid (the traffic module draws them)
    const pk = data.parked;
    if (pk)
      for (let k = 0; k + 2 < pk.length; k += 3) {
        const sp = CAR_SPECS[parkedPick(pk[k]!, pk[k + 1]!).model]!;
        const x = pk[k]!;
        const z = pk[k + 1]!;
        const sn = Math.sin(pk[k + 2]!);
        const cs = Math.cos(pk[k + 2]!);
        const P = (u: number, v: number): [number, number] => [x + u * cs + v * sn, z - u * sn + v * cs];
        const q = [P(-sp.W / 2, -sp.L / 2), P(sp.W / 2, -sp.L / 2), P(sp.W / 2, sp.L / 2), P(-sp.W / 2, sp.L / 2)];
        // on the street (under the Locust bridge, not on its deck)
        const y0 = groundAt(x, z) - 0.2;
        for (let i = 0; i < 4; i++) col.quad(q[i]![0], q[i]![1], q[(i + 1) % 4]![0], q[(i + 1) % 4]![1], y0, y0 + sp.H * 0.85);
        col.cap([q], y0 + sp.H * 0.85);
      }
    const walks = buildWalks(data);
    if (walks) group.add(walks);
    for (const o of buildProps(data, col)) group.add(o);
    for (const o of extras) group.add(o);

    // sun shadow casters: buildings, hero detail, street furniture, trees and props, hero extras
    for (const o of group.children)
      if (o.name === 'buildings' || o.name === 'hero-detail' || o.name === 'street' || o.userData.caster || extras.includes(o)) castShadows(o);

    const cg = col.toGeometry();
    if (cg) this.collision.add(key, cg);
    this.root.add(group);
    this.loaded.set(key, { key, group, data });
  }
}
