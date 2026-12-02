// Other players: the same body as yours, in the outfit and skin they picked, with their name over
// their head and what they last said in a bubble above it. They're carried along at their last
// speed and direction between messages (up to a second) and eased onto each new one, so a few
// messages a second still look smooth. On a scooter they stand on one (with the riding pose);
// flying, they fly. Nobody collides with them. Past ~160 m they aren't drawn or animated.
import * as THREE from 'three';
import { FLAG, type Look, type State } from '../../shared/mp';
import { Character } from '../player/Character';
import { OUTFITS, umbrellaFor, type RideTargets, type Style } from '../player/Human';
import { RideScooter } from '../player/Scooter';
import { surfaceAt } from '../world/terrain';
import type { Peer } from './Multiplayer';

interface Avatar {
  peer: Peer;
  char: Character;
  scooter: RideScooter | null;
  rideT: RideTargets;
  tag: THREE.Sprite;
  bubble: THREE.Sprite | null;
  bubbleT: number;
  pos: THREE.Vector3;
  yaw: number;
  flyPitch: number;
  fly: boolean;
  ride: boolean;
  placed: boolean;
  lean: number;
}

const outfitOf = (i: number) => OUTFITS[Math.max(0, Math.min(OUTFITS.length - 1, i))]!.id;
const styleOf = (l: Look): Style => ({ body: l[2], hair: l[3], hairColor: l[4] });

/** A sprite of text on a dark rounded card, `h` m tall in the world. */
function textSprite(lines: string[], h: number, big = false): THREE.Sprite {
  const fs = big ? 30 : 34;
  const pad = 14;
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  g.font = `${big ? 500 : 700} ${fs}px system-ui, sans-serif`;
  const w = Math.ceil(Math.max(...lines.map((l) => g.measureText(l).width)) + pad * 2);
  const lh = fs * 1.2;
  c.width = Math.max(64, w);
  c.height = Math.ceil(lines.length * lh + pad * 1.4);
  g.font = `${big ? 500 : 700} ${fs}px system-ui, sans-serif`;
  g.fillStyle = big ? 'rgba(255,255,255,0.92)' : 'rgba(1,31,91,0.72)';
  g.beginPath();
  g.roundRect(0, 0, c.width, c.height, 16);
  g.fill();
  g.fillStyle = big ? '#111' : '#fff';
  g.textBaseline = 'middle';
  lines.forEach((l, i) => g.fillText(l, pad, pad * 0.7 + lh * (i + 0.5)));
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  sp.scale.set((h * c.width) / c.height, h, 1);
  sp.renderOrder = 5;
  return sp;
}

/** Word-wrap to lines of at most `n` characters (at most 4 lines). */
function wrap(text: string, n: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const w of text.split(' ')) {
    if ((line + ' ' + w).trim().length > n && line) {
      out.push(line);
      line = w;
    } else line = (line + ' ' + w).trim();
    while (line.length > n) {
      out.push(line.slice(0, n));
      line = line.slice(n);
    }
  }
  if (line) out.push(line);
  return out.slice(0, 4);
}

const disposeSprite = (s: THREE.Sprite) => {
  s.material.map?.dispose();
  s.material.dispose();
};

export class RemotePlayers {
  /** raining on your screen: everyone else walking about puts an umbrella up too (rain is per screen) */
  rain = false;
  readonly group = new THREE.Group();
  private av = new Map<number, Avatar>();
  private tmp = new THREE.Vector3();
  /** you: the same name tag and chat bubble over your own head, as the others see them */
  private me: { root: THREE.Object3D; tag: THREE.Sprite | null; bubble: THREE.Sprite | null; t: number } | null = null;

  /** Put your name over your own head (on joining a room; null when you leave it). */
  setSelf(root: THREE.Object3D, name: string | null): void {
    if (!this.me || this.me.root !== root) this.me = { root, tag: null, bubble: null, t: 0 };
    const me = this.me;
    if (me.tag) {
      root.remove(me.tag);
      disposeSprite(me.tag);
      me.tag = null;
    }
    if (!name) {
      if (me.bubble) {
        root.remove(me.bubble);
        disposeSprite(me.bubble);
        me.bubble = null;
      }
      return;
    }
    me.tag = textSprite([name], 0.26);
    me.tag.position.set(0, 2.12, 0);
    root.add(me.tag);
  }

  /** What you just said, over your own head. */
  saySelf(text: string): void {
    const me = this.me;
    if (!me) return;
    if (me.bubble) {
      me.root.remove(me.bubble);
      disposeSprite(me.bubble);
    }
    const lines = wrap(text, 26);
    me.bubble = textSprite(lines, 0.24 * lines.length + 0.1, true);
    me.bubble.position.set(0, 2.42 + (0.24 * lines.length + 0.1) / 2, 0);
    me.root.add(me.bubble);
    me.t = 5 + text.length * 0.06;
  }

  get count(): number {
    return this.av.size;
  }

  /** Where everyone is (as drawn), for the map. */
  positions(): { x: number; z: number; name: string }[] {
    const out: { x: number; z: number; name: string }[] = [];
    for (const a of this.av.values()) if (a.placed) out.push({ x: a.pos.x, z: a.pos.z, name: a.peer.name });
    return out;
  }

  add(p: Peer): void {
    if (this.av.has(p.id)) return;
    const char = new Character(outfitOf(p.look[0]), p.look[1], styleOf(p.look));
    const tag = textSprite([p.name], 0.26);
    char.root.add(tag);
    tag.position.set(0, 2.12, 0);
    this.group.add(char.root, char.shadowMesh);
    char.root.visible = false;
    this.av.set(p.id, {
      peer: p,
      char,
      scooter: null,
      rideT: { feet: [new THREE.Vector3(), new THREE.Vector3()], grips: [new THREE.Vector3(), new THREE.Vector3()], hips: new THREE.Vector3(0, 1.04, -0.04), lean: 0.15 },
      tag,
      bubble: null,
      bubbleT: 0,
      pos: new THREE.Vector3(),
      yaw: 0,
      flyPitch: 0,
      fly: false,
      ride: false,
      placed: false,
      lean: 0,
    });
  }

  remove(id: number): void {
    const a = this.av.get(id);
    if (!a) return;
    this.group.remove(a.char.root, a.char.shadowMesh);
    disposeSprite(a.tag);
    if (a.bubble) disposeSprite(a.bubble);
    a.char.root.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry) o.geometry.dispose();
    });
    this.av.delete(id);
  }

  clear(): void {
    for (const id of [...this.av.keys()]) this.remove(id);
  }

  setLook(id: number, look: Look): void {
    this.av.get(id)?.char.setLook(outfitOf(look[0]), look[1], styleOf(look));
  }

  say(id: number, text: string): void {
    const a = this.av.get(id);
    if (!a) return;
    if (a.bubble) {
      a.char.root.remove(a.bubble);
      disposeSprite(a.bubble);
    }
    const lines = wrap(text, 26);
    a.bubble = textSprite(lines, 0.24 * lines.length + 0.1, true);
    a.bubble.position.set(0, 2.42 + (0.24 * lines.length + 0.1) / 2, 0);
    a.char.root.add(a.bubble);
    a.bubbleT = 5 + text.length * 0.06;
  }

  update(dt: number, cam: THREE.Vector3): void {
    const now = performance.now();
    if (this.me?.bubble && (this.me.t -= dt) <= 0) {
      this.me.root.remove(this.me.bubble);
      disposeSprite(this.me.bubble);
      this.me.bubble = null;
    }
    for (const a of this.av.values()) {
      const s = a.peer.s;
      if (!s) continue;
      // where they are now: their last position carried on at their last speed (up to 1 s)
      const age = Math.min(1, (now - a.peer.t) / 1000);
      const tx = s[0]! + s[4]! * age;
      const ty = s[1]! + s[5]! * age;
      const tz = s[2]! + s[6]! * age;
      this.tmp.set(tx, ty, tz);
      if (!a.placed || a.pos.distanceTo(this.tmp) > 8) {
        a.pos.copy(this.tmp);
        a.yaw = s[3]!;
        a.placed = true;
      } else {
        a.pos.lerp(this.tmp, 1 - Math.exp(-10 * dt));
        let d = s[3]! - a.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        a.yaw += d * (1 - Math.exp(-10 * dt));
      }
      const far = Math.hypot(a.pos.x - cam.x, a.pos.z - cam.z) > 160;
      a.char.root.visible = !far;
      a.char.shadowMesh.visible = !far;
      if (far) continue;
      const flags = s[7]!;
      const flying = (flags & FLAG.flying) !== 0;
      const riding = (flags & FLAG.riding) !== 0;
      const grounded = (flags & FLAG.ground) !== 0 && !flying;
      const speed = Math.hypot(s[4]!, s[6]!);
      const h = a.char.human;
      const ground = surfaceAt(a.pos.x, a.pos.z, a.pos.y + 0.05);
      if (flying !== a.fly) {
        a.fly = flying;
        h.setFly(flying, Math.max(0, a.pos.y - ground));
      }
      if (riding !== a.ride) {
        a.ride = riding;
        if (riding && !a.scooter) {
          a.scooter = new RideScooter();
          a.scooter.setColour(a.peer.id % 7);
          a.char.root.add(a.scooter.root);
        }
        if (a.scooter) a.scooter.root.visible = riding;
        h.setRide(riding ? a.rideT : null);
      }
      h.setUmbrella(this.rain && !flying && !riding ? umbrellaFor(((a.peer.id * 0.618034) % 1 + 1) % 1) : null);
      const root = a.char.root;
      root.position.copy(a.pos);
      if (riding && a.scooter) {
        const want = Math.max(-0.4, Math.min(0.4, -speed * 0.04 * Math.sign(s[3]! - a.yaw)));
        a.lean += (want - a.lean) * Math.min(1, dt * 6);
        root.rotation.set(0, a.yaw, a.lean, 'XYZ');
        a.scooter.update(dt, speed, 0);
        a.scooter.feet(a.rideT.feet);
        a.scooter.grips(a.rideT.grips);
        a.rideT.lean = 0.12 + Math.min(0.12, Math.max(0, speed - 4) * 0.015);
      } else if (flying || a.flyPitch > 0.01) {
        const want = flying ? 0.12 + Math.min(1, speed / 12) * 1.18 : 0;
        a.flyPitch += (want - a.flyPitch) * (1 - Math.exp(-dt * 3));
        const p = a.flyPitch;
        root.rotation.set(p, a.yaw, 0, 'YXZ');
        root.position.x -= Math.sin(a.yaw) * Math.sin(p);
        root.position.y += 1 - Math.cos(p);
        root.position.z -= Math.cos(a.yaw) * Math.sin(p);
      } else root.rotation.set(0, a.yaw, 0, 'XYZ');
      a.char.animate(dt, riding ? 0 : speed, grounded || riding, s[5]!, ground);
      if (a.bubble && (a.bubbleT -= dt) <= 0) {
        root.remove(a.bubble);
        disposeSprite(a.bubble);
        a.bubble = null;
      }
      // the name tag only near enough to read
      a.tag.visible = Math.hypot(a.pos.x - cam.x, a.pos.z - cam.z) < 45;
    }
  }
}
