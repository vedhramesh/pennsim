// Cars on the real street network (OSM: one-ways, lanes), signals where OSM has them, stop signs
// where OSM tags them, parked cars along the curbs. A junction is the whole cluster of OSM nodes
// that make it up (divided roads split one crossing into several nodes), with one stop line all
// round it. Cars keep their lane, never drive into anything in front of them (any car, you, a
// person on the road), stop at the line on red (and on yellow if they can), take turns at stop
// signs, and side-street cars give way at unsignalized junctions. Everything is drawn with one
// instanced mesh pair per model.
import * as THREE from 'three';
import { GROUND, type Manifest } from '../../shared/format';
import { makeCarPhotoMaterial, makeLitMaterial } from '../render/materials';
import type { ChunkData } from '../world/chunkData';
import { LitBuilder } from '../world/LitBuilder';
import { assetUrl, fetchGzJson } from '../world/loader';
import { groundAt, groundTypeAt } from '../world/terrain';
import { CAR_SPECS, carModels, parkedPick, pickCar } from './carModels';

interface TData {
  bikes?: number[];
  nodes: [number, number, number, number][];
  edges: { a: number; b: number; p: number[]; c: string; o: number; l: number; h: number; s?: number; k?: number[] }[];
  walks: { p: number[]; h: number; L?: number }[];
}
interface Edge {
  a: number;
  b: number;
  pts: [number, number][];
  cum: number[];
  len: number;
  cls: string;
  rank: number;
  ow: number;
  lanes: number;
  half: number;
  /** stop sign on this street: 1 travelling a→b, 2 travelling b→a */
  stop: number;
  /** parked cars along its left and right curbs (looking a→b) */
  park: [boolean, boolean];
  /** distance along it (each way) to where it enters the junction at its far end: the stop line */
  line: [number, number];
}
interface Way {
  e: number;
  dir: 1 | -1;
}
interface Junction {
  x: number;
  z: number;
  /** stop-line radius round the centre */
  r: number;
  sig: boolean;
  stop: boolean;
  /** travel angle (mod pi) of signal axis 0: the biggest street through it */
  ax0: number;
  offset: number;
  /** highest street rank through it (side streets give way to it) */
  rank: number;
  /** next car allowed through at a stop sign */
  holder: Car | null;
  holdT: number;
}
interface Car {
  id: number;
  way: Way;
  next: Way | null;
  /** the way after `next` when `next` is a connector inside a junction */
  after: Way | null;
  s: number;
  v: number;
  v0: number;
  lane: number;
  off: number;
  model: number;
  color: THREE.Color;
  /** junction it has been let into (it won't stop again until it's out) */
  through: Junction | null;
  waited: Junction | null;
  stopT: number;
  /** car it was waiting behind last frame (0: none), and how long it's been stood still */
  leader: number;
  still: number;
  /** the exit lane it has claimed through the junction it's crossing */
  claim: { key: string; way: Way; seen: boolean } | null;
  /** what it's waiting for and how far off (debugging) */
  why: string;
  gap: number;
  yaw: number;
  x: number;
  z: number;
  dead: boolean;
}

const CYCLE = { green: 22, yellow: 3.5, allRed: 2 };
const PERIOD = 2 * (CYCLE.green + CYCLE.yellow + CYCLE.allRed);
const SPEED: Record<string, number> = { trunk: 13, primary: 12.5, primary_link: 10, secondary: 11.5, secondary_link: 9, tertiary: 10.5, tertiary_link: 9, residential: 9, unclassified: 9, living_street: 5 };
const RANK: Record<string, number> = { trunk: 5, primary: 4, primary_link: 3, secondary: 3, secondary_link: 2, tertiary: 2, tertiary_link: 2, residential: 1, unclassified: 1, living_street: 0 };

/** 0 green, 1 yellow, 2 red for axis `ax` at time t. */
function lightFor(j: Junction, ax: number, t: number): number {
  let u = (t + j.offset) % PERIOD;
  if (ax === 1) u = (u + PERIOD / 2) % PERIOD;
  if (u < CYCLE.green) return 0;
  if (u < CYCLE.green + CYCLE.yellow) return 1;
  return 2;
}
const modPi = (a: number) => ((a % Math.PI) + Math.PI) % Math.PI;
const axisOf = (j: Junction, ang: number) => {
  const d = Math.abs(modPi(ang) - j.ax0);
  return Math.min(d, Math.PI - d) < Math.PI / 4 ? 0 : 1;
};

export class Traffic {
  readonly group = new THREE.Group();
  private nodes: { x: number; z: number; sig: boolean; stop: boolean; out: Way[]; j: number }[] = [];
  private edges: Edge[] = [];
  private junctions: Junction[] = [];
  private cars: Car[] = [];
  /** moving cars for the sound: id, where, how fast */
  carsForSound(): { id: number; x: number; y: number; z: number; v: number }[] {
    return this.cars.map((c) => ({ id: c.id, x: c.x, y: groundAt(c.x, c.z), z: c.z, v: c.v }));
  }
  /** exit lanes claimed by a car crossing a junction: key → car id */
  private claims = new Map<string, number>();
  private nextId = 1;
  private fresh = 3;
  private lastP = new THREE.Vector3(1e9, 0, 1e9);
  private time = 0;
  private ready = false;
  private paint: THREE.InstancedMesh[] = [];
  private trim: THREE.InstancedMesh[] = [];
  private parkedCount: number[] = [];
  private lastParked = new THREE.Vector3(1e9, 0, 1e9);
  private lastChunks = -1;
  private lamps: THREE.InstancedMesh | null = null;
  private lampInfo: { j: Junction; ax: number; kind: number }[] = [];
  private readonly target: number;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly pos = new THREE.Vector3();
  private readonly col = new THREE.Color();
  /** parked scooters from the data: x, z, heading, colour, ... */
  bikes: number[] = [];
  /** walking lines, shared with the people */
  walks: { pts: [number, number][]; half: number; locust: boolean }[] = [];

  constructor(mobile: boolean) {
    this.target = mobile ? 14 : 30;
  }

  async load(m: Manifest): Promise<void> {
    if (!m.traffic) return;
    const d = await fetchGzJson<TData>(m.traffic.url);
    this.nodes = d.nodes.map(([x, z, sig, stop]) => ({ x, z, sig: !!sig, stop: !!stop, out: [], j: -1 }));
    this.edges = d.edges.map((e) => {
      const pts: [number, number][] = [];
      for (let i = 0; i < e.p.length; i += 2) pts.push([e.p[i]!, e.p[i + 1]!]);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
      return { a: e.a, b: e.b, pts, cum, len: cum[cum.length - 1]!, cls: e.c, rank: RANK[e.c] ?? 1, ow: e.o, lanes: e.l, half: e.h, stop: e.s ?? 0, park: [!!e.k?.[0], !!e.k?.[1]] as [boolean, boolean], line: [cum[cum.length - 1]!, cum[cum.length - 1]!] as [number, number] };
    });
    this.edges.forEach((e, i) => {
      if (e.ow >= 0) this.nodes[e.a]!.out.push({ e: i, dir: 1 });
      if (e.ow <= 0) this.nodes[e.b]!.out.push({ e: i, dir: -1 });
    });
    this.buildJunctions();
    this.bikes = d.bikes ?? [];
    this.walks = d.walks.map((w) => {
      const pts: [number, number][] = [];
      for (let i = 0; i < w.p.length; i += 2) pts.push([w.p[i]!, w.p[i + 1]!]);
      return { pts, half: w.h, locust: !!w.L };
    });
    this.buildMeshes();
    this.buildSignals();
    this.ready = true;
  }

  /** Junction nodes (3+ streets) within 14 m of each other are one junction. */
  private buildJunctions(): void {
    const deg = new Map<number, number>();
    for (const e of this.edges) {
      deg.set(e.a, (deg.get(e.a) ?? 0) + 1);
      deg.set(e.b, (deg.get(e.b) ?? 0) + 1);
    }
    const jn = this.nodes.map((_, i) => i).filter((i) => (deg.get(i) ?? 0) >= 3 || this.nodes[i]!.sig || this.nodes[i]!.stop);
    const parent = new Map<number, number>(jn.map((i) => [i, i]));
    const find = (i: number): number => (parent.get(i) === i ? i : find(parent.get(i)!));
    for (let a = 0; a < jn.length; a++)
      for (let b = a + 1; b < jn.length; b++) {
        const p = this.nodes[jn[a]!]!;
        const q = this.nodes[jn[b]!]!;
        if (Math.hypot(p.x - q.x, p.z - q.z) < 14) parent.set(find(jn[a]!), find(jn[b]!));
      }
    const groups = new Map<number, number[]>();
    for (const i of jn) {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r)!.push(i);
    }
    for (const members of groups.values()) {
      let x = 0;
      let z = 0;
      for (const i of members) {
        x += this.nodes[i]!.x / members.length;
        z += this.nodes[i]!.z / members.length;
      }
      const touching = this.edges.filter((e) => members.includes(e.a) || members.includes(e.b));
      const spread = Math.max(0, ...members.map((i) => Math.hypot(this.nodes[i]!.x - x, this.nodes[i]!.z - z)));
      const widest = touching.reduce((a, e) => (e.half > a.half ? e : a), touching[0]!);
      let ax0 = 0;
      if (widest) {
        const end = members.includes(widest.a) ? 0 : widest.pts.length - 1;
        const nb = end === 0 ? 1 : widest.pts.length - 2;
        ax0 = modPi(Math.atan2(widest.pts[nb]![1] - widest.pts[end]![1], widest.pts[nb]![0] - widest.pts[end]![0]));
      }
      const ji = this.junctions.length;
      const maxHalf = Math.max(4, ...touching.map((e) => e.half));
      this.junctions.push({
        x,
        z,
        r: spread + maxHalf + 2.2,
        sig: members.some((i) => this.nodes[i]!.sig),
        stop: members.some((i) => this.nodes[i]!.stop),
        ax0,
        offset: ((((Math.sin(ji * 12.9898) * 43758.5453) % 1) + 1) % 1) * PERIOD,
        rank: Math.max(...touching.map((e) => e.rank)),
        holder: null,
        holdT: 0,
      });
      for (const i of members) this.nodes[i]!.j = ji;
    }
    // where each street first enters the junction circle at its far end, going each way
    for (const e of this.edges) {
      for (const dir of [1, -1] as const) {
        const j = this.nodes[dir === 1 ? e.b : e.a]!.j;
        if (j < 0) continue;
        const J = this.junctions[j]!;
        const pts = dir === 1 ? e.pts : [...e.pts].reverse();
        let s = 0;
        let found = Math.hypot(pts[0]![0] - J.x, pts[0]![1] - J.z) < J.r ? 0 : -1;
        for (let i = 1; i < pts.length && found < 0; i++) {
          const a = pts[i - 1]!;
          const b = pts[i]!;
          const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
          // first t in [0,1] with |a + t(b-a) - J| = r
          const dx = b[0] - a[0];
          const dz = b[1] - a[1];
          const fx = a[0] - J.x;
          const fz = a[1] - J.z;
          const A = dx * dx + dz * dz;
          const B = 2 * (fx * dx + fz * dz);
          const C = fx * fx + fz * fz - J.r * J.r;
          const disc = B * B - 4 * A * C;
          if (A > 0 && disc >= 0) {
            const t = (-B - Math.sqrt(disc)) / (2 * A);
            if (t >= 0 && t <= 1) found = s + t * l;
          }
          s += l;
        }
        e.line[dir === 1 ? 0 : 1] = found < 0 ? e.len : found;
      }
    }
  }

  private buildMeshes(): void {
    const models = carModels();
    const mat = makeLitMaterial();
    const loader = new THREE.TextureLoader();
    models.forEach((g, i) => {
      const cap = 700;
      let pm: THREE.Material = mat;
      let tm: THREE.Material = mat;
      if (g.photo) {
        // photo-textured model: the flat colours until the atlas arrives
        const ranges = { side: new THREE.Vector4(...g.photo.side), face: new THREE.Vector4(g.photo.face[0], g.photo.face[1], g.photo.face[2], 0) };
        const tex = loader.load(assetUrl(`cars/${g.photo.file}.webp`), () => {
          for (const m of [pmat, tmat]) m.uniforms.uReady!.value = 1;
        });
        tex.flipY = false;
        tex.colorSpace = THREE.NoColorSpace;
        tex.anisotropy = 4;
        const pmat = makeCarPhotoMaterial(tex, ranges, g.photo.bodyLum, true);
        const tmat = makeCarPhotoMaterial(tex, ranges, g.photo.bodyLum, false);
        pm = pmat;
        tm = tmat;
      }
      const p = new THREE.InstancedMesh(g.paint, pm, cap);
      p.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      const t = new THREE.InstancedMesh(g.trim, tm, cap);
      for (const im of [p, t]) {
        im.count = 0;
        im.frustumCulled = false;
        im.userData.caster = true;
        im.name = `cars ${i}`;
        this.group.add(im);
      }
      this.paint.push(p);
      this.trim.push(t);
      this.parkedCount.push(0);
    });
  }

  // ---------------------------------------------------------------- geometry along edges
  private at(w: Way, s: number, off: number, out: { x: number; z: number; dx: number; dz: number }): void {
    const e = this.edges[w.e]!;
    const ss = w.dir === 1 ? s : e.len - s;
    let i = 1;
    while (i < e.cum.length - 1 && e.cum[i]! < ss) i++;
    const a = e.pts[i - 1]!;
    const b = e.pts[i]!;
    const l = e.cum[i]! - e.cum[i - 1]! || 1;
    const t = Math.max(0, Math.min(1, (ss - e.cum[i - 1]!) / l));
    let dx = (b[0] - a[0]) / l;
    let dz = (b[1] - a[1]) / l;
    if (w.dir === -1) {
      dx = -dx;
      dz = -dz;
    }
    // right of travel is (-dz, dx)
    out.x = a[0] + (b[0] - a[0]) * t - dz * off;
    out.z = a[1] + (b[1] - a[1]) * t + dx * off;
    out.dx = dx;
    out.dz = dz;
  }
  private endNode(w: Way): number {
    const e = this.edges[w.e]!;
    return w.dir === 1 ? e.b : e.a;
  }
  private startNode(w: Way): number {
    const e = this.edges[w.e]!;
    return w.dir === 1 ? e.a : e.b;
  }
  /** Travel angle at the end of a way (into its end node). */
  private inAngle(w: Way): number {
    const e = this.edges[w.e]!;
    const [p, q] = w.dir === 1 ? [e.pts[e.pts.length - 2]!, e.pts[e.pts.length - 1]!] : [e.pts[1]!, e.pts[0]!];
    return Math.atan2(q[1] - p[1], q[0] - p[0]);
  }
  private outAngle(w: Way): number {
    const e = this.edges[w.e]!;
    const [p, q] = w.dir === 1 ? [e.pts[0]!, e.pts[1]!] : [e.pts[e.pts.length - 1]!, e.pts[e.pts.length - 2]!];
    return Math.atan2(q[1] - p[1], q[0] - p[0]);
  }
  /**
   * Lateral offset (m right of the centreline, looking along the way) of lane k (0 = leftmost):
   * the lanes share the street that's left once the parked cars along each curb have theirs.
   */
  private laneOff(w: Way, k: number): number {
    const e = this.edges[w.e]!;
    const l = -e.half + (e.park[0] ? 2.35 : 0.7);
    const r = e.half - (e.park[1] ? 2.35 : 0.7);
    const carL = w.dir === 1 ? l : -r;
    const carR = w.dir === 1 ? r : -l;
    if (e.ow) {
      const n = Math.max(1, e.lanes);
      return carL + (Math.min(n - 1, k) + 0.5) * ((carR - carL) / n);
    }
    // two-way: my half is from the middle of what's free over to my curb
    const mid = (carL + carR) / 2;
    const n = this.perDir(e);
    return mid + (Math.min(n - 1, k) + 0.5) * ((carR - mid) / n);
  }

  private perDir(e: Edge): number {
    return Math.max(1, e.ow ? e.lanes : Math.floor(e.lanes / 2));
  }
  /** Can a car in lane `lane` of `n` make the turn from `a` onto `b`? (left from the left lane, right from the right) */
  private laneFits(a: Way, b: Way, lane: number, n: number): boolean {
    if (n < 2) return true;
    const t = this.turn(a, b);
    if (t < -0.6) return lane === 0;
    if (t > 0.6) return lane === n - 1;
    return true;
  }
  private chooseNext(w: Way, lane = -1): Way | null {
    const n = this.nodes[this.endNode(w)]!;
    let opts = n.out.filter((o) => o.e !== w.e);
    if (lane >= 0) opts = opts.filter((o) => this.laneFits(w, o, lane, this.perDir(this.edges[w.e]!)));
    if (!opts.length) return null;
    const ain = this.inAngle(w);
    // mostly straight on, sometimes a turn; never a U-turn
    const weights = opts.map((o) => {
      const d = Math.abs(((this.outAngle(o) - ain + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      return d < 0.5 ? 4 : d > 2.6 ? 0.05 : 1;
    });
    let r = Math.random() * weights.reduce((x, y) => x + y, 0);
    for (let i = 0; i < opts.length; i++) {
      r -= weights[i]!;
      if (r <= 0) return opts[i]!;
    }
    return opts[0]!;
  }

  // ---------------------------------------------------------------- simulation
  private spawn(px: number, pz: number, visible: (x: number, z: number) => boolean, fresh: boolean): void {
    for (let tries = 0; tries < 16; tries++) {
      const e = Math.floor(Math.random() * this.edges.length);
      const edge = this.edges[e]!;
      if (edge.len < 20) continue;
      const dir: 1 | -1 = edge.ow === 1 ? 1 : edge.ow === -1 ? -1 : Math.random() < 0.5 ? 1 : -1;
      const w = { e, dir };
      const s = 8 + Math.random() * (edge.len - 16);
      const o = { x: 0, z: 0, dx: 0, dz: 0 };
      const lane = Math.floor(Math.random() * Math.max(1, edge.ow ? edge.lanes : Math.floor(edge.lanes / 2)));
      const off = this.laneOff(w, lane);
      this.at(w, s, off, o);
      const d = Math.hypot(o.x - px, o.z - pz);
      if (d < (fresh ? 40 : 70) || d > 260) continue;
      // only where you can't see it appear
      if (!fresh && visible(o.x, o.z)) continue;
      if (this.cars.some((c) => Math.hypot(c.x - o.x, c.z - o.z) < 12)) continue;
      if (this.junctions.some((j) => Math.hypot(j.x - o.x, j.z - o.z) < j.r + 3)) continue;
      const pick = pickCar(Math.random(), Math.random());
      this.cars.push({ id: this.nextId++, way: w, next: null, after: null, s, v: 5, v0: (SPEED[edge.cls] ?? 9) * (0.85 + Math.random() * 0.2), lane, off, model: pick.model, color: pick.color, through: null, waited: null, stopT: 0, leader: 0, still: 0, claim: null, why: '', gap: 0, yaw: Math.atan2(o.dx, o.dz), x: o.x, z: o.z, dead: false });
      this.plan(this.cars[this.cars.length - 1]!);
      return;
    }
  }

  /** The junction a car is heading into (its way's end, or the next way's end) and the street it arrives on. */
  private aheadJunction(c: Car): { J: Junction; w: Way } | null {
    for (const w of [c.way, c.next]) {
      if (!w) continue;
      const j = this.nodes[this.endNode(w)]!.j;
      if (j < 0) continue;
      const J = this.junctions[j]!;
      if (J === c.through) continue;
      // a connector inside the junction itself (both ends in it): we're already in
      if (this.nodes[this.startNode(w)]!.j === j && w === c.way) continue;
      return { J, w };
    }
    return null;
  }

  /** Is anyone (other than `c`) inside junction J, crossing it? */
  private occupied(J: Junction, c: Car): boolean {
    for (const d of this.cars) {
      if (d === c) continue;
      if (Math.hypot(d.x - J.x, d.z - J.z) < J.r - 1 && d.v > 0.3) return true;
    }
    return false;
  }

  /** A connector inside one junction (both ends in the same cluster). */
  private internal(w: Way | null): boolean {
    if (!w) return false;
    const j = this.nodes[this.startNode(w)]!.j;
    return j >= 0 && j === this.nodes[this.endNode(w)]!.j;
  }
  /** Fill in the next way (and the one after, through a junction's inner connector). */
  private plan(c: Car): void {
    if (!c.next) c.next = this.chooseNext(c.way);
    c.after = this.internal(c.next) ? this.chooseNext(c.next!) : null;
  }
  /** The street a car leaves junction J on, from where it is now. */
  private exitOf(c: Car, J: Junction): Way | null {
    const ji = this.junctions.indexOf(J);
    if (this.nodes[this.endNode(c.way)]!.j === ji) return this.internal(c.next) ? c.after : c.next;
    if (this.internal(c.way)) return c.next;
    return c.way;
  }
  /** Let a car into junction J: it won't stop again till it's out, and it holds its exit lane. */
  private enter(c: Car, J: Junction): void {
    c.through = J;
    const ex = this.exitOf(c, J);
    if (!ex || c.claim) return;
    const key = this.laneKey(ex, this.laneOff(ex, c.lane));
    if (this.claims.has(key)) return;
    this.claims.set(key, c.id);
    c.claim = { key, way: ex, seen: c.way === ex };
  }
  private bury(): void {
    for (const c of this.cars)
      if (c.dead && c.claim && this.claims.get(c.claim.key) === c.id) this.claims.delete(c.claim.key);
    this.cars = this.cars.filter((c) => !c.dead);
  }
  private laneKey(w: Way, off: number): string {
    return `${w.e}:${w.dir}:${Math.round(off * 2)}`;
  }
  /** Signed turn from the end of `a` onto `b` (radians; negative = left). */
  private turn(a: Way, b: Way): number {
    const d = this.outAngle(b) - this.inAngle(a);
    return Math.atan2(Math.sin(d), Math.cos(d));
  }
  /** Is a car in J (or committed to it) crossing `c`'s path (not going the same way or straight the opposite way)? */
  private crossing(J: Junction, c: Car): boolean {
    for (const d of this.cars) {
      if (d === c || (d.through !== J && Math.hypot(d.x - J.x, d.z - J.z) > J.r - 0.5)) continue;
      const dy = Math.abs(Math.atan2(Math.sin(d.yaw - c.yaw), Math.cos(d.yaw - c.yaw)));
      if (dy > 0.5 && dy < 2.6) return true;
    }
    return false;
  }
  /** Oncoming traffic a left turn has to wait for: coming the other way, close, and moving. */
  private oncoming(J: Junction, c: Car): boolean {
    for (const d of this.cars) {
      if (d === c || d.v < 1) continue;
      const dist = Math.hypot(d.x - J.x, d.z - J.z);
      if (dist > J.r + 35) continue;
      const dy = Math.abs(Math.atan2(Math.sin(d.yaw - c.yaw), Math.cos(d.yaw - c.yaw)));
      if (dy < 2.4) continue;
      // heading towards the junction (or in it)
      if ((J.x - d.x) * Math.sin(d.yaw) + (J.z - d.z) * Math.cos(d.yaw) > -J.r * 0.5) return true;
    }
    return false;
  }

  update(dt: number, player: THREE.Vector3, people: { x: number; z: number; y: number }[], visible: (x: number, z: number) => boolean = () => false): void {
    if (!this.ready) return;
    dt = Math.min(dt, 0.1);
    this.time += dt;
    const px = player.x;
    const pz = player.z;
    // just arrived (start, teleport): the streets fill straight away
    if (Math.hypot(px - this.lastP.x, pz - this.lastP.z) > 40) this.fresh = 3;
    this.lastP.set(px, 0, pz);
    this.fresh = Math.max(0, this.fresh - dt);
    for (const c of this.cars) {
      const d = Math.hypot(c.x - px, c.z - pz);
      if ((d > 300 && !visible(c.x, c.z)) || d > 420) c.dead = true;
    }
    this.bury();
    for (let k = 0; k < (this.fresh > 0 ? 4 : 2) && this.cars.length < this.target; k++) this.spawn(px, pz, visible, this.fresh > 0);
    const o = { x: 0, z: 0, dx: 0, dz: 0 };
    const byId = new Map(this.cars.map((c) => [c.id, c]));
    // only people down on the street (not up on the Locust bridge over 38th) are in the way
    const onRoad = [{ x: px, z: pz, y: player.y }, ...people].filter((b) => groundTypeAt(b.x, b.z) === GROUND.road && b.y < groundAt(b.x, b.z) + 1.5);
    for (const c of this.cars) {
      const sp = CAR_SPECS[c.model]!;
      const fx = Math.sin(c.yaw);
      const fz = Math.cos(c.yaw);
      let gap = 1e9;
      let lead = 0;
      let leader = 0;
      c.why = '';
      // the right lane for the turn coming up: left turns from the left lane, right from the right
      const le = this.edges[c.way.e]!;
      const nl = this.perDir(le);
      const endJi = this.nodes[this.endNode(c.way)]!.j;
      if (nl > 1 && endJi >= 0 && c.through !== this.junctions[endJi]) {
        const ex = this.exitOf(c, this.junctions[endJi]!);
        if (ex && !this.laneFits(c.way, ex, c.lane, nl)) {
          const t = this.turn(c.way, ex);
          const want = t < 0 ? 0 : nl - 1;
          const offW = this.laneOff(c.way, want);
          const left = le.len - c.s;
          const clear = !this.cars.some((d) => d !== c && d.way.e === c.way.e && d.way.dir === c.way.dir && Math.abs(d.off - offW) < 1.2 && Math.abs(d.s - c.s) < 9);
          if (clear && left > 10) {
            c.lane = want;
            c.off = offW;
          } else if (left < 25) {
            // missed it: carry on the way this lane goes instead
            const alt = this.chooseNext(c.way, c.lane);
            if (alt) {
              c.next = alt;
              c.after = null;
              this.plan(c);
            }
          }
        }
      }
      // anything in the lane ahead: any car, you, a person on the road
      for (const d of this.cars) {
        if (d === c) continue;
        const rx = d.x - c.x;
        const rz = d.z - c.z;
        if (Math.abs(rx) > 40 || Math.abs(rz) > 40) continue;
        const ahead = rx * fx + rz * fz;
        if (ahead <= 0 || ahead > 40) continue;
        const dsp = CAR_SPECS[d.model]!;
        const dyaw = d.yaw - c.yaw;
        const cs = Math.abs(Math.cos(dyaw));
        const sn = Math.abs(Math.sin(dyaw));
        const halfW = (dsp.W / 2) * cs + (dsp.L / 2) * sn;
        const lat = Math.abs(rx * fz - rz * fx);
        if (lat > sp.W / 2 + halfW + 0.35) continue;
        // a stand-off (each waiting on the other, both stopped a while): the older car goes
        // (with room, after a few seconds; jammed into each other, only after a long while, out of pure mercy)
        if (d.leader === c.id && c.leader === d.id && c.id < d.id && c.still > (d.gap > 0.5 ? 3 : 20) && d.still > 3) continue;
        const g = ahead - sp.L / 2 - ((dsp.L / 2) * cs + (dsp.W / 2) * sn) - 0.2;
        if (g < gap) {
          gap = g;
          c.why = 'car';
          lead = Math.max(0, d.v * Math.cos(dyaw));
          leader = d.id;
        }
      }
      // the same lane further along the road (round bends the straight look-ahead can't see)
      const ce = this.edges[c.way.e]!;
      const nOff = c.next ? this.laneOff(c.next, c.lane) : 0;
      for (const d of this.cars) {
        if (d === c) continue;
        let along = -1;
        if (d.way.e === c.way.e && d.way.dir === c.way.dir && d.s > c.s && Math.abs(d.off - c.off) < 1.2) along = d.s - c.s;
        else if (c.next && d.way.e === c.next.e && d.way.dir === c.next.dir && Math.abs(d.off - nOff) < 1.2) along = ce.len - c.s + d.s;
        if (along < 0 || along > 50) continue;
        const g = along - sp.L / 2 - CAR_SPECS[d.model]!.L / 2 - 0.2;
        if (g < gap) {
          gap = g;
          c.why = 'lane';
          lead = d.v;
          leader = d.id;
        }
      }
      for (const b of onRoad) {
        const rx = b.x - c.x;
        const rz = b.z - c.z;
        const ahead = rx * fx + rz * fz;
        if (ahead > 0 && ahead < 25 && Math.abs(rx * fz - rz * fx) < sp.W / 2 + 0.7) {
          const g = ahead - sp.L / 2 - 1.5;
          if (g < gap) {
            gap = g;
            c.why = 'person';
            lead = 0;
            leader = 0;
          }
        }
      }
      // the junction ahead: lights, stop signs, giving way
      const aj = this.aheadJunction(c);
      if (aj) {
        const J = aj.J;
        const ae = this.edges[aj.w.e]!;
        const signed = aj.w.dir === 1 ? ae.stop & 1 : ae.stop & 2;
        const dist = Math.hypot(c.x - J.x, c.z - J.z);
        // distance to the stop line along the road (where it crosses the junction's circle)
        const lineS = ae.line[aj.w.dir === 1 ? 0 : 1];
        const toLine = (aj.w === c.way ? lineS - c.s : ce.len - c.s + lineS) - sp.L / 2;
        let hold = false;
        let why = '';
        if (J.sig) {
          const st = lightFor(J, axisOf(J, Math.atan2(fz, fx)), this.time);
          const stopDist = (c.v * c.v) / 6 + 1;
          hold = st === 2 || (st === 1 && toLine > stopDist);
          why = 'light';
          // turning left across the oncoming lanes: wait for a gap
          if (!hold && aj.w === c.way) {
            const ex = this.exitOf(c, J);
            if (ex && this.turn(c.way, ex) < -0.6 && this.oncoming(J, c)) { hold = true; why = 'left'; }
          }
          // and never into a box someone's still clearing across your path
          if (!hold && toLine < 10 && this.crossing(J, c)) { hold = true; why = 'box'; }
        } else if (J.stop || signed) {
          if (c.waited !== J) {
            hold = true;
            why = 'stop';
            if (toLine < 3 && c.v < 0.4) {
              c.stopT += dt;
              if (c.stopT > 1.2 && !this.occupied(J, c) && (!J.holder || J.holder === c || this.time - J.holdT > 5)) {
                c.waited = J;
                J.holder = c;
                J.holdT = this.time;
                hold = false;
              }
            }
          }
        } else {
          // no lights, no sign: a car off a smaller street gives way while anyone is crossing
          // and nobody pulls out across someone already crossing
          const rank = this.edges[c.way.e]!.rank;
          if ((rank < J.rank && this.occupied(J, c)) || this.crossing(J, c)) { hold = true; why = 'yield'; }
        }
        // where it's going: one car at a time into each exit lane, and never into a full one
        const ex = aj.w === c.way ? this.exitOf(c, J) : null;
        if (!hold && ex && toLine < 12) {
          const off = this.laneOff(ex, c.lane);
          const key = this.laneKey(ex, off);
          const who = this.claims.get(key);
          const hd = who !== undefined && who !== c.id ? byId.get(who) : undefined;
          // following the car that holds it is fine if it's already out there, or right in front in this lane
          const follow = !!hd && ((!!hd.claim?.seen && hd.way === hd.claim.way && hd.s > sp.L + 2) || (hd.way.e === c.way.e && hd.way.dir === c.way.dir && hd.s > c.s && Math.abs(hd.off - c.off) < 1));
          if (who !== undefined && who !== c.id && !follow) { hold = true; why = 'claim'; }
          else
            for (const d of this.cars) {
              if (d === c || d.way.e !== ex.e || d.way.dir !== ex.dir || Math.abs(d.off - off) > 0.6) continue;
              if (d.s < sp.L + 3) {
                hold = true;
                why = 'room';
                break;
              }
            }
        }
        // too close to stop for anything but a light: go (and don't stop half in the box)
        if (hold && why !== 'light' && why !== 'stop' && toLine < (c.v * c.v) / 14 - 0.5) hold = false;
        // (IDM keeps ~2 m to whatever it stops for; at a line, pull right up to it)
        if (hold && toLine > -0.5 && toLine + 2 < gap) {
          gap = toLine + 2;
          c.why = why;
          lead = 0;
          leader = 0;
        }
        // across the line and allowed: through, don't stop again inside
        // nobody goes in side by side with a car already going in (lanes merge and fan out in there)
        if (!hold && toLine < 3)
          for (const d of this.cars)
            if (d !== c && d.through === J && Math.hypot(d.x - c.x, d.z - c.z) < 5.5 && Math.hypot(d.x - J.x, d.z - J.z) < J.r + 3) {
              hold = true;
              why = 'side';
              if (toLine > -0.5 && toLine + 2 < gap) {
                gap = toLine + 2;
                c.why = why;
              }
              break;
            }
        // front at the line and nothing to wait for: committed
        if ((!hold || toLine < -0.5) && (toLine < 0.5 || dist < J.r) && c.through !== J) this.enter(c, J);
      }
      c.gap = gap;
      // intelligent-driver model
      const a0 = 2.0;
      const b0 = 3.0;
      const sStar = 2.2 + c.v * 1.4 + (c.v * (c.v - lead)) / (2 * Math.sqrt(a0 * b0));
      let acc = a0 * (1 - Math.pow(c.v / c.v0, 4) - Math.pow(Math.max(0, sStar) / Math.max(0.05, gap), 2));
      acc = Math.max(-9, Math.min(a0, acc));
      c.v = Math.max(0, c.v + acc * dt);
      if (gap < 0.4) c.v = 0;
      c.leader = leader;
      c.still = c.v < 0.2 ? c.still + dt : 0;
      // gridlocked out of sight for a long while: gone (real traffic clears; this just tidies up)
      if (c.still > 40 && Math.hypot(c.x - px, c.z - pz) > 90 && !visible(c.x, c.z)) c.dead = true;
      c.s += c.v * dt;
      const e = this.edges[c.way.e]!;
      if (c.s >= e.len) {
        if (!c.next) {
          c.dead = true;
          continue;
        }
        const leaving = this.junctions[this.nodes[this.endNode(c.way)]!.j];
        if (leaving && leaving.holder === c) leaving.holder = null;
        c.s -= e.len;
        // driving off the end of a street into a junction counts as going in, whatever the distance
        const endJ = this.nodes[this.endNode(c.way)]!.j;
        c.way = c.next;
        c.next = c.after ?? this.chooseNext(c.way);
        c.after = null;
        this.plan(c);
        if (endJ >= 0 && c.through !== this.junctions[endJ]) this.enter(c, this.junctions[endJ]!);
        const ne = this.edges[c.way.e]!;
        c.lane = Math.min(c.lane, this.perDir(ne) - 1);
        c.off = this.laneOff(c.way, c.lane);
        c.stopT = 0;
        c.v0 = (SPEED[this.edges[c.way.e]!.cls] ?? 9) * (0.85 + Math.random() * 0.2);
      }
      // claimed exit lane: let it go once clear of the junction mouth
      if (c.claim) {
        const on = c.way === c.claim.way;
        if (on) c.claim.seen = true;
        if ((on && c.s > sp.L + 4) || (!on && c.claim.seen)) {
          if (this.claims.get(c.claim.key) === c.id) this.claims.delete(c.claim.key);
          c.claim = null;
        }
      }
      // out of the junction it was let through: forget it
      if (c.through && Math.hypot(c.x - c.through.x, c.z - c.through.z) > c.through.r + 2) {
        c.through = null;
        c.waited = null;
      }
      this.at(c.way, Math.min(c.s, this.edges[c.way.e]!.len), c.off, o);
      const yaw = Math.atan2(o.dx, o.dz);
      let dy = yaw - c.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      c.yaw += dy * Math.min(1, dt * 4);
      const k = Math.min(1, dt * 6);
      c.x += (o.x - c.x) * k;
      c.z += (o.z - c.z) * k;
    }
    this.bury();
    // you can't stand inside a car (one on the street you're on: not when you're up on the bridge over it)
    for (const c of this.cars) {
      const sp = CAR_SPECS[c.model]!;
      const gy = groundAt(c.x, c.z);
      if (player.y > gy + sp.H || player.y < gy - 1.0) continue;
      const rx = player.x - c.x;
      const rz = player.z - c.z;
      const sn = Math.sin(c.yaw);
      const cs = Math.cos(c.yaw);
      const lz = rx * sn + rz * cs;
      const lx = rx * cs - rz * sn;
      const ex = sp.W / 2 + 0.35 - Math.abs(lx);
      const ez = sp.L / 2 + 0.35 - Math.abs(lz);
      if (ex > 0 && ez > 0) {
        if (ex < ez) {
          const push = Math.sign(lx) * ex;
          player.x += cs * push;
          player.z -= sn * push;
        } else {
          const push = Math.sign(lz) * ez;
          player.x += sn * push;
          player.z += cs * push;
        }
      }
    }
    this.updateLamps();
  }

  // ---------------------------------------------------------------- drawing
  /** Parked cars from the loaded chunks near you; rebuilt when you've moved or chunks changed. */
  render(px: number, pz: number, chunks: { forEachLoaded(fn: (d: ChunkData) => void): void }): void {
    if (!this.ready) return;
    let n = 0;
    chunks.forEachLoaded(() => n++);
    if (n !== this.lastChunks || Math.hypot(px - this.lastParked.x, pz - this.lastParked.z) > 25) {
      this.lastChunks = n;
      this.lastParked.set(px, 0, pz);
      this.parkedCount.fill(0);
      chunks.forEachLoaded((d) => {
        const pk = d.parked;
        if (!pk) return;
        for (let k = 0; k + 2 < pk.length; k += 3) {
          const x = pk[k]!;
          const z = pk[k + 1]!;
          if (Math.hypot(x - px, z - pz) > 230) continue;
          const pick = parkedPick(x, z);
          const i = this.parkedCount[pick.model]!;
          if (i >= 640) continue;
          this.pos.set(x, groundAt(x, z), z);
          this.q.setFromAxisAngle(this.up, pk[k + 2]!);
          this.m.compose(this.pos, this.q, this.one);
          this.paint[pick.model]!.setMatrixAt(i, this.m);
          this.trim[pick.model]!.setMatrixAt(i, this.m);
          this.paint[pick.model]!.setColorAt(i, pick.color);
          this.parkedCount[pick.model] = i + 1;
        }
      });
    }
    const counts = this.parkedCount.slice();
    for (const c of this.cars) {
      const i = counts[c.model]!;
      if (i >= 700) continue;
      this.pos.set(c.x, groundAt(c.x, c.z), c.z);
      this.q.setFromAxisAngle(this.up, c.yaw);
      this.m.compose(this.pos, this.q, this.one);
      this.paint[c.model]!.setMatrixAt(i, this.m);
      this.trim[c.model]!.setMatrixAt(i, this.m);
      this.paint[c.model]!.setColorAt(i, c.color);
      counts[c.model] = i + 1;
    }
    counts.forEach((cnt, i) => {
      for (const im of [this.paint[i]!, this.trim[i]!]) {
        im.count = cnt;
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
      }
    });
  }

  /** A post on the near right corner of every street arriving at a signalized junction. */
  private buildSignals(): void {
    const lit = new LitBuilder();
    const lampPos: THREE.Matrix4[] = [];
    const dark = [0.12, 0.12, 0.13];
    const pole = [0.3, 0.31, 0.32];
    this.junctions.forEach((J, ji) => {
      if (!J.sig) return;
      const arrivals: Way[] = [];
      this.edges.forEach((e, i) => {
        const ja = this.nodes[e.a]!.j;
        const jb = this.nodes[e.b]!.j;
        if (jb === ji && ja !== ji && e.ow >= 0) arrivals.push({ e: i, dir: 1 });
        if (ja === ji && jb !== ji && e.ow <= 0) arrivals.push({ e: i, dir: -1 });
      });
      for (const w of arrivals) {
        const e = this.edges[w.e]!;
        const ang = this.inAngle(w);
        const dx = Math.cos(ang);
        const dz = Math.sin(ang);
        const ax = axisOf(J, ang);
        // where this street meets the stop circle, then out to its right-hand curb
        const x = J.x - dx * (J.r - 0.5) - dz * (e.half + 0.9);
        const z = J.z - dz * (J.r - 0.5) + dx * (e.half + 0.9);
        const y = groundAt(x, z);
        lit.cylinder(x, z, 0.08, 0.07, y, y + 4.6, 6, pole);
        const yaw = Math.atan2(-dx, -dz);
        const head = new THREE.Matrix4().makeRotationY(yaw);
        const hp = new THREE.Vector3(x, y + 3.35, z);
        lit.box(x - 0.18, hp.y, z - 0.14, x + 0.18, hp.y + 1.0, z + 0.14, dark, 0, yaw, x, z);
        for (let k = 0; k < 3; k++) {
          const lp = new THREE.Vector3(0, 0.83 - k * 0.32, 0.15).applyMatrix4(head).add(hp);
          lampPos.push(new THREE.Matrix4().compose(lp, new THREE.Quaternion().setFromAxisAngle(this.up, yaw), new THREE.Vector3(1, 1, 1)));
          this.lampInfo.push({ j: J, ax, kind: k });
        }
        // pedestrian head facing across the street it guards
        const pyaw = Math.atan2(dz, -dx);
        const pm = new THREE.Matrix4().makeRotationY(pyaw);
        const pp = new THREE.Vector3(x, y + 2.3, z);
        lit.box(x - 0.17, y + 2.3, z - 0.17, x + 0.17, y + 2.95, z + 0.17, dark, 0, pyaw, x, z);
        for (let k = 0; k < 2; k++) {
          const lp = new THREE.Vector3(0, 0.48 - k * 0.3, 0.18).applyMatrix4(pm).add(pp);
          lampPos.push(new THREE.Matrix4().compose(lp, new THREE.Quaternion().setFromAxisAngle(this.up, pyaw), new THREE.Vector3(1, 1, 1)));
          this.lampInfo.push({ j: J, ax, kind: 3 + k });
        }
      }
    });
    if (!lit.empty) {
      const mesh = new THREE.Mesh(lit.toGeometry(), makeLitMaterial());
      mesh.userData.caster = true;
      mesh.name = 'signals';
      this.group.add(mesh);
    }
    if (lampPos.length) {
      const disc = new THREE.CircleGeometry(0.12, 10);
      const mat = new THREE.MeshBasicMaterial({ toneMapped: false });
      const im = new THREE.InstancedMesh(disc, mat, lampPos.length);
      lampPos.forEach((mx, i) => im.setMatrixAt(i, mx));
      im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(lampPos.length * 3), 3);
      im.name = 'signal lamps';
      this.lamps = im;
      this.group.add(im);
    }
  }

  private updateLamps(): void {
    const im = this.lamps;
    if (!im) return;
    const ON: number[][] = [
      [1.0, 0.12, 0.08],
      [1.0, 0.72, 0.1],
      [0.2, 1.0, 0.45],
      [0.95, 0.95, 0.9],
      [1.0, 0.45, 0.1],
    ];
    this.lampInfo.forEach((l, i) => {
      const st = lightFor(l.j, l.ax, this.time);
      let on: boolean;
      if (l.kind < 3) on = st === l.kind;
      else {
        // walk across this street while its cars have the red and the cross street is green
        const walk = st === 2 && lightFor(l.j, 1 - l.ax, this.time) === 0;
        on = l.kind === 3 ? walk : !walk;
      }
      const c = ON[l.kind]!;
      const k = on ? 1.6 : 0.08;
      this.col.setRGB(c[0]! * k, c[1]! * k, c[2]! * k);
      im.setColorAt(i, this.col);
    });
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  }

  /** Can a person step off the curb near (x, z)? At a signal: only while some street has the red. */
  canCross(x: number, z: number): boolean {
    for (const J of this.junctions) {
      if (!J.sig || Math.hypot(J.x - x, J.z - z) > J.r + 6) continue;
      return lightFor(J, 0, this.time) === 2 || lightFor(J, 1, this.time) === 2;
    }
    return true;
  }
}
