// People walking around: ten kinds of passer-by (heights from 1.58 to 1.92 m, different builds,
// skin tones, hair and clothes), each with the same motion-captured walk as you. They wander the
// walking network (OSM paths, walks, sidewalks, crossings) at their own pace, and wait at signal
// crossings until the cars on that street have a red. Locust Walk gets a crowd of its own, about
// half of them looking at their phones. Everyone keeps their own line across the path, drifts
// out to pass slower people, and steps round you if they see you coming; you can't walk through
// anyone: bump into someone and they stagger a step aside and carry on.
import * as THREE from 'three';
import { Human, M, SKINS, type HairStyle, type Look, type OutfitId, type Shape } from '../player/Human';
import { castShadows } from '../render/shadows';
import { groundAt, surfaceAt } from '../world/terrain';

type C = number[];
interface Kind {
  name: string;
  height: number;
  /** extra width for a heavier build */
  build: number;
  outfit: OutfitId;
  skin: number;
  hair: C;
  hairStyle: HairStyle;
  top: C;
  pants: C;
  pantsM: number;
  fit: 'slim' | 'straight' | 'jogger';
  shoes: 'sneaker' | 'boot' | 'chelsea';
  shoeC: C;
  pack: C | null;
  shape?: Shape;
  shirt?: C;
}

const FEM: Shape = { shoulder: 0.9, hip: 1.1, waist: 0.9, bust: 0.018 };
const HEAVY: Shape = { shoulder: 1.04, hip: 1.08, waist: 1.18, bust: 0.004 };

const KINDS: Kind[] = [
  { name: 'tall guy in a navy puffer', height: 1.91, build: 1, outfit: 'puffer', skin: 4, hair: [0.04, 0.035, 0.03], hairStyle: 'buzz', top: [0.1, 0.13, 0.24], pants: [0.62, 0.54, 0.4], pantsM: M.chino, fit: 'straight', shoes: 'sneaker', shoeC: [0.92, 0.91, 0.88], pack: [0.25, 0.26, 0.28] },
  { name: 'woman in a camel coat', height: 1.6, build: 1, outfit: 'overcoat', skin: 1, hair: [0.09, 0.06, 0.045], hairStyle: 'long', top: [0.6, 0.45, 0.3], pants: [0.07, 0.07, 0.075], pantsM: M.chino, fit: 'slim', shoes: 'chelsea', shoeC: [0.3, 0.19, 0.11], pack: null, shape: FEM, shirt: [0.12, 0.12, 0.13] },
  { name: 'student in a red hoodie', height: 1.76, build: 1, outfit: 'hoodie', skin: 3, hair: [0.05, 0.04, 0.035], hairStyle: 'curly', top: [0.58, 0.1, 0.11], pants: [0.42, 0.42, 0.43], pantsM: M.fleece, fit: 'jogger', shoes: 'sneaker', shoeC: [0.15, 0.15, 0.16], pack: [0.1, 0.12, 0.2] },
  { name: 'older man in a charcoal overcoat', height: 1.74, build: 1.04, outfit: 'overcoat', skin: 0, hair: [0.62, 0.61, 0.59], hairStyle: 'short', top: [0.2, 0.2, 0.21], pants: [0.24, 0.24, 0.26], pantsM: M.wool, fit: 'straight', shoes: 'chelsea', shoeC: [0.07, 0.06, 0.06], pack: null, shirt: [0.82, 0.84, 0.88] },
  { name: 'woman in a black puffer', height: 1.67, build: 1, outfit: 'puffer', skin: 0, hair: [0.72, 0.6, 0.38], hairStyle: 'ponytail', top: [0.06, 0.06, 0.07], pants: [0.06, 0.06, 0.065], pantsM: M.fleece, fit: 'slim', shoes: 'sneaker', shoeC: [0.94, 0.93, 0.9], pack: null, shape: FEM },
  { name: 'guy in a green quarter-zip', height: 1.8, build: 1, outfit: 'quarterzip', skin: 2, hair: [0.06, 0.045, 0.035], hairStyle: 'short', top: [0.12, 0.25, 0.17], pants: [0.2, 0.27, 0.4], pantsM: M.denim, fit: 'straight', shoes: 'boot', shoeC: [0.36, 0.23, 0.13], pack: [0.55, 0.12, 0.1] },
  { name: 'woman in an olive parka', height: 1.7, build: 1, outfit: 'puffer', skin: 4, hair: [0.04, 0.035, 0.03], hairStyle: 'bun', top: [0.33, 0.35, 0.2], pants: [0.28, 0.36, 0.5], pantsM: M.denim, fit: 'slim', shoes: 'boot', shoeC: [0.12, 0.09, 0.07], pack: [0.15, 0.15, 0.15], shape: FEM },
  { name: 'stocky guy in a grey hoodie', height: 1.68, build: 1.1, outfit: 'hoodie', skin: 2, hair: [0.05, 0.04, 0.03], hairStyle: 'buzz', top: [0.62, 0.62, 0.63], pants: [0.1, 0.1, 0.11], pantsM: M.fleece, fit: 'jogger', shoes: 'sneaker', shoeC: [0.2, 0.2, 0.22], pack: null, shape: HEAVY },
  { name: 'tall woman in a cream quarter-zip', height: 1.77, build: 1, outfit: 'quarterzip', skin: 1, hair: [0.25, 0.15, 0.08], hairStyle: 'long', top: [0.86, 0.82, 0.73], pants: [0.45, 0.55, 0.68], pantsM: M.denim, fit: 'slim', shoes: 'sneaker', shoeC: [0.9, 0.89, 0.86], pack: [0.35, 0.22, 0.14], shape: FEM },
  { name: 'man in a tan trench', height: 1.84, build: 1, outfit: 'overcoat', skin: 3, hair: [0.04, 0.035, 0.03], hairStyle: 'short', top: [0.62, 0.53, 0.38], pants: [0.12, 0.14, 0.22], pantsM: M.chino, fit: 'straight', shoes: 'chelsea', shoeC: [0.22, 0.13, 0.08], pack: null, shirt: [0.86, 0.87, 0.9] },
];

function lookOf(k: Kind): Look {
  const ease = k.outfit === 'puffer' ? 0.04 : k.outfit === 'hoodie' ? 0.02 : k.outfit === 'overcoat' ? 0.024 : 0.012;
  const m = k.outfit === 'puffer' ? M.puffer : k.outfit === 'hoodie' ? M.fleece : k.outfit === 'overcoat' ? M.wool : M.knit;
  const collar = k.outfit === 'puffer' ? 'stand' : k.outfit === 'hoodie' ? 'hood' : k.outfit === 'overcoat' ? 'coat' : 'zip';
  const hemY = k.outfit === 'overcoat' ? 0.53 : k.outfit === 'puffer' ? 0.86 : k.outfit === 'hoodie' ? 0.8 : 0.83;
  return {
    skin: SKINS[k.skin]!.rgb,
    hair: k.hair,
    hairStyle: k.hairStyle,
    top: { kind: k.outfit, color: k.top, m, hemY, ease, collar, rib: k.top.map((c) => c * 0.88) },
    ...(k.outfit === 'overcoat' ? { shirt: k.shirt ?? [0.9, 0.88, 0.84] } : {}),
    pants: { m: k.pantsM, color: k.pants, fit: k.fit },
    shoes: { kind: k.shoes, color: k.shoeC, sole: k.shoes === 'sneaker' ? [0.93, 0.92, 0.88] : [0.08, 0.07, 0.06] },
    pack: k.pack,
    shape: k.shape,
  };
}

interface Walker {
  h: Human;
  kind: number;
  line: number;
  seg: number;
  t: number;
  dir: 1 | -1;
  /** where across the path they walk (m right of the middle), where they'd like to be, how fast it's changing */
  lat: number;
  latWant: number;
  latV: number;
  speed: number;
  v: number;
  x: number;
  z: number;
  /** height of the level they're walking on (the Locust bridge deck, or the street under it) */
  y: number;
  yaw: number;
  locust: boolean;
  phone: boolean;
  /** stagger after a bump: time left, and which way they were knocked */
  bump: number;
  bumpDir: number;
}

const GRID = 6;
/** how close two people's centres can get (shoulder to shoulder) */
const BODY_R = 0.28;
const YOU_R = 0.3;

export class People {
  readonly group = new THREE.Group();
  private walkers: Walker[] = [];
  private lines: { pts: [number, number][]; half: number; locust: boolean }[] = [];
  private locustLines: number[] = [];
  private grid = new Map<string, [number, number][]>();
  private readonly target: number;
  private readonly crowd: number;
  private filled = false;
  private fillT = 0;
  private last = new THREE.Vector3(1e9, 0, 1e9);
  private youV = 0;
  /** positions for the cars to give way to */
  readonly spots: { x: number; z: number; y: number }[] = [];

  constructor(mobile: boolean) {
    this.target = mobile ? 10 : 22;
    this.crowd = mobile ? 9 : 24;
  }

  setNetwork(lines: { pts: [number, number][]; half: number; locust?: boolean }[]): void {
    this.lines = lines.filter((l) => l.pts.length > 1).map((l) => ({ pts: l.pts, half: l.half, locust: !!l.locust }));
    this.lines.forEach((l, li) => {
      if (l.locust) this.locustLines.push(li);
      l.pts.forEach((p, pi) => {
        const k = `${Math.floor(p[0] / GRID)},${Math.floor(p[1] / GRID)}`;
        if (!this.grid.has(k)) this.grid.set(k, []);
        this.grid.get(k)!.push([li, pi]);
      });
    });
  }

  /** how far either side of the middle someone can walk on this line */
  private room(li: number): number {
    const l = this.lines[li]!;
    return l.locust ? Math.max(0.5, l.half - 1.2) : Math.min(l.half * 0.6, 0.9);
  }

  private pos(w: Walker): [number, number, number, number] {
    const l = this.lines[w.line]!;
    const a = l.pts[w.seg]!;
    const b = l.pts[w.seg + 1]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    const ux = (dx / len) * w.dir;
    const uz = (dz / len) * w.dir;
    // right of travel is (-uz, ux)
    return [a[0] + dx * w.t - uz * w.lat, a[1] + dz * w.t + ux * w.lat, ux, uz];
  }

  private spawn(px: number, pz: number, locust: boolean, visible: (x: number, z: number) => boolean): void {
    const pool = locust ? this.locustLines : null;
    if (!this.lines.length || (pool && !pool.length)) return;
    for (let tries = 0; tries < 12; tries++) {
      const li = pool ? pool[Math.floor(Math.random() * pool.length)]! : Math.floor(Math.random() * this.lines.length);
      const l = this.lines[li]!;
      const seg = Math.floor(Math.random() * (l.pts.length - 1));
      const t = Math.random();
      const a = l.pts[seg]!;
      const b = l.pts[seg + 1]!;
      const p: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const d = Math.hypot(p[0] - px, p[1] - pz);
      // first fill: anywhere but on top of you; after that, out of the way where they won't pop in
      if (d > (locust ? 100 : 140) || d < (this.filled ? 30 : 6)) continue;
      // never appear where you can see: only behind you, off to the side, or out past the haze
      if (this.filled && visible(p[0], p[1])) continue;
      const room = this.room(li);
      const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
      // most people keep right; on Locust they're spread right across
      const lat = locust ? (Math.random() * 2 - 1) * room : (Math.random() < 0.8 ? 1 : -1) * room;
      if (this.walkers.some((o) => Math.hypot(o.x - p[0], o.z - p[1]) < 1.2)) continue;
      const kind = Math.floor(Math.random() * KINDS.length);
      const k = KINDS[kind]!;
      const h = new Human(k.outfit, k.skin, { look: lookOf(k), key: `npc${kind}` });
      h.root.scale.setScalar(k.height / 1.78);
      h.root.scale.x *= k.build;
      h.root.scale.z *= k.build;
      const phone = locust ? Math.random() < 0.5 : Math.random() < 0.12;
      h.setPhone(phone);
      castShadows(h.root);
      this.group.add(h.root);
      const w: Walker = { h, kind, line: li, seg, t, dir, lat, latWant: lat, latV: 0, speed: (1.15 + Math.random() * 0.45) * (phone ? 0.85 : 1), v: 1.1, x: p[0], z: p[1], y: 0, yaw: 0, locust, phone, bump: 0, bumpDir: 0 };
      const q = this.pos(w);
      w.x = q[0];
      w.z = q[1];
      w.yaw = Math.atan2(q[2], q[3]);
      // Locust walkers may start up on the bridge; everyone else starts on the ground (under it, on 38th)
      w.y = l.locust ? surfaceAt(w.x, w.z) : groundAt(w.x, w.z);
      this.walkers.push(w);
      return;
    }
  }

  /** At the end of a segment: carry on, or turn onto another line that meets here. */
  private advance(w: Walker): void {
    const l = this.lines[w.line]!;
    const atIdx = w.dir === 1 ? w.seg + 1 : w.seg;
    const p = l.pts[atIdx]!;
    let near: [number, number][] = [];
    for (let gx = -1; gx <= 1; gx++)
      for (let gz = -1; gz <= 1; gz++)
        for (const c of this.grid.get(`${Math.floor(p[0] / GRID) + gx},${Math.floor(p[1] / GRID) + gz}`) ?? []) {
          if (c[0] === w.line) continue;
          const q = this.lines[c[0]]!.pts[c[1]]!;
          if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 2.2) near.push(c);
        }
    const end = w.dir === 1 ? atIdx >= l.pts.length - 1 : atIdx <= 0;
    // the Locust crowd mostly stays on Locust
    if (w.locust) {
      const on = near.filter((c) => this.lines[c[0]]!.locust);
      if (on.length && (end || Math.random() < 0.9)) near = on;
      else if (!end) near = [];
    }
    if (near.length && (end || Math.random() < (w.locust ? 0.2 : 0.35))) {
      const [li, pi] = near[Math.floor(Math.random() * near.length)]!;
      const nl = this.lines[li]!;
      const dir: 1 | -1 = pi >= nl.pts.length - 1 ? -1 : pi <= 0 ? 1 : Math.random() < 0.5 ? 1 : -1;
      w.line = li;
      w.dir = dir;
      w.seg = dir === 1 ? pi : pi - 1;
      w.t = dir === 1 ? 0 : 1;
      const room = this.room(li);
      w.latWant = Math.max(-room, Math.min(room, w.latWant));
      return;
    }
    if (end) {
      w.dir = w.dir === 1 ? -1 : 1;
      w.lat = -w.lat;
      w.latWant = -w.latWant;
      return;
    }
    w.seg += w.dir;
    w.t = w.dir === 1 ? 0 : 1;
  }

  /**
   * `visible(x, z)`: could you see someone standing there? People only appear and disappear
   * where you can't.
   */
  update(dt: number, player: THREE.Vector3, canCross: (x: number, z: number) => boolean, crossing: (x: number, z: number) => boolean, visible: (x: number, z: number) => boolean): void {
    dt = Math.min(dt, 0.1);
    // teleported: the new place fills up at once, like it was there all along
    // how fast you're going (people see a scooter coming sooner)
    const moved = Math.hypot(player.x - this.last.x, player.z - this.last.z);
    this.youV = moved < 40 && dt > 0 ? this.youV + (moved / dt - this.youV) * Math.min(1, dt * 5) : 0;
    if (moved > 40) {
      this.filled = false;
      this.fillT = 0;
    }
    this.last.set(player.x, 0, player.z);
    for (let i = this.walkers.length - 1; i >= 0; i--) {
      const w = this.walkers[i]!;
      const d = Math.hypot(w.x - player.x, w.z - player.z);
      if ((d > (w.locust ? 110 : 170) && (!this.filled || !visible(w.x, w.z))) || d > 240) {
        this.group.remove(w.h.root);
        w.h.setPhone(false);
        this.walkers.splice(i, 1);
      }
    }
    let nLocust = 0;
    for (const w of this.walkers) if (w.locust) nLocust++;
    // fill up a few a frame (all at once would stall the frame building bodies)
    for (let k = 0; k < (this.filled ? 2 : 6); k++) {
      if (nLocust < this.crowd) {
        this.spawn(player.x, player.z, true, visible);
        nLocust++;
      }
      if (this.walkers.length - nLocust < this.target) this.spawn(player.x, player.z, false, visible);
    }
    if (!this.filled && nLocust >= this.crowd && this.walkers.length - nLocust >= this.target) this.filled = true;
    // (or a few seconds in, if you're nowhere near Locust)
    if (this.lines.length && !this.filled && (this.fillT += dt) > 4) this.filled = true;
    this.spots.length = 0;
    for (const w of this.walkers) {
      const l = this.lines[w.line]!;
      const a = l.pts[w.seg]!;
      const b = l.pts[w.seg + 1]!;
      const len = Math.max(0.05, Math.hypot(b[0] - a[0], b[1] - a[1]));
      const room = this.room(w.line);
      let want = w.speed;
      const [x, z, ux, uz] = this.pos(w);
      // you: seen coming (unless they're on their phone and you're nearly on top of them), they
      // step round you if there's room, or stop
      const rx = player.x - w.x;
      const rz = player.z - w.z;
      const ahead = rx * ux + rz * uz;
      const side = rx * -uz + rz * ux; // + : you're to their right
      const sees = (w.phone ? 1.0 : 3.2) + this.youV * (w.phone ? 0.15 : 0.6);
      if (ahead > 0 && ahead < sees && Math.abs(side) < 0.75) {
        const away = side > 0 ? -1 : 1;
        const to = w.lat + away * 0.9;
        if (Math.abs(to) <= room + 0.05) w.latWant = to;
        else if (Math.abs(w.lat - away * 0.9) <= room) w.latWant = w.lat - away * 0.9;
        else want = 0;
      }
      // everyone else: pass slower people where there's room, else fall in behind
      for (const o of this.walkers) {
        if (o === w) continue;
        const ox = o.x - w.x;
        const oz = o.z - w.z;
        if (Math.abs(ox) > 3 || Math.abs(oz) > 3) continue;
        const ah = ox * ux + oz * uz;
        const sd = ox * -uz + oz * ux;
        if (ah > 0 && ah < 2.2 && Math.abs(sd) < 0.6) {
          const same = o.line === w.line && o.dir === w.dir;
          if (same && o.v < w.speed * 0.9 && room > 0.9) {
            const go = w.lat + (w.lat > 0 ? -1 : 1) * 0.8;
            const alt = w.lat + (w.lat > 0 ? 1 : -1) * 0.8;
            if (Math.abs(go) <= room) w.latWant = go;
            else if (Math.abs(alt) <= room) w.latWant = alt;
            else want = Math.min(want, o.v);
          } else if (!same && room > 0.9) {
            // someone coming the other way: both keep to their right a little more
            w.latWant = Math.max(-room, Math.min(room, w.latWant + 0.5 * dt * 4));
            if (ah < 0.9) want = Math.min(want, 0.4);
          } else want = Math.min(want, ah < 0.9 ? 0 : o.v * 0.9);
        }
      }
      const nx = x + ux * 2;
      const nz = z + uz * 2;
      // (up on the Locust bridge the street is underneath you, not in front of you)
      if (w.y < groundAt(x, z) + 1.5 && !crossing(x, z) && crossing(nx, nz) && !canCross(nx, nz)) want = 0;
      // bumped: lurch, slow, then on their way
      if (w.bump > 0) {
        w.bump -= dt;
        want *= 0.35;
      }
      w.v += (want - w.v) * Math.min(1, dt * 4);
      // drift across toward where they want to be (a sidestep is quicker)
      const latMax = w.bump > 0 ? 1.6 : 0.7;
      w.latWant = Math.max(-room, Math.min(room, w.latWant));
      w.latV += (Math.max(-latMax, Math.min(latMax, (w.latWant - w.lat) * 2.5)) - w.latV) * Math.min(1, dt * 8);
      w.lat += w.latV * dt;
      w.t += ((w.v * dt) / len) * w.dir;
      while (w.t > 1 || w.t < 0) {
        const over = w.t > 1 ? (w.t - 1) * len : -w.t * len;
        this.advance(w);
        const nl = this.lines[w.line]!;
        const na = nl.pts[w.seg]!;
        const nb = nl.pts[w.seg + 1]!;
        const nlen = Math.max(0.05, Math.hypot(nb[0] - na[0], nb[1] - na[1]));
        w.t += (over / nlen) * w.dir;
        if (Math.abs(over) < 1e-6) break;
      }
      const q = this.pos(w);
      const k = Math.min(1, dt * 6);
      w.x += (q[0] - w.x) * k;
      w.z += (q[1] - w.z) * k;
      // solid: you can't walk through anyone. Bump them and they get knocked a step aside.
      const bx = player.x - w.x;
      const bz = player.z - w.z;
      const bd = Math.hypot(bx, bz);
      const minD = BODY_R + YOU_R;
      if (bd < minD && Math.abs(player.y - w.y) < 1.6) {
        const nxp = bd > 1e-4 ? bx / bd : -uz;
        const nzp = bd > 1e-4 ? bz / bd : ux;
        player.x = w.x + nxp * minD;
        player.z = w.z + nzp * minD;
        if (w.bump <= 0) {
          // knocked to the side away from you
          const s = nxp * -uz + nzp * ux > 0 ? -1 : 1;
          w.bump = 0.7;
          w.bumpDir = s;
          w.latV = s * 1.6;
          w.latWant = Math.max(-room, Math.min(room, w.lat + s * 0.8));
          w.v *= 0.3;
        }
      }
      const yaw = Math.atan2(q[2], q[3]);
      let dy = yaw - w.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      const turn = dy * Math.min(1, dt * 6);
      w.yaw += turn;
      w.y = surfaceAt(w.x, w.z, w.y + 0.05);
      w.h.root.position.set(w.x, w.y, w.z);
      // a stagger twists them toward the knock for a moment
      w.h.root.rotation.y = w.yaw + (w.bump > 0 ? w.bumpDir * 0.35 * Math.sin((w.bump / 0.7) * Math.PI) : 0);
      const sc = KINDS[w.kind]!.height / 1.78;
      const yr = turn / Math.max(dt, 1e-3) + (w.bump > 0 ? w.bumpDir * 4 * (w.bump / 0.7) : 0);
      w.h.animate(dt, Math.max(w.v, Math.abs(w.latV) * 0.8) / sc, true, 0, yr);
      this.spots.push({ x: w.x, z: w.z, y: w.y });
    }
  }
}
