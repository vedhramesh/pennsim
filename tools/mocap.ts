// Motion capture -> the player's animation clips.
//
//   npx tsx tools/mocap.ts <cmu-bvh-dir>      (writes src/player/anims.json)
//
// Source: CMU Graphics Lab Motion Capture Database, BVH conversion by Bruce Hahne (cgspeed).
// "The data used in this project was obtained from mocap.cs.cmu.edu. The database was created
// with funding from NSF EIA-0196217." Free for research and commercial use.
//
// Retarget: for every bone we take the mocap joint's world rotation *relative to its T-pose*
// (so swing and twist both come across), and apply it on top of a fixed rotation that turns our
// bind-pose bone into the mocap T-pose bone. Proportions are ours; angles are theirs. The pelvis
// height is solved per frame so the lowest point of either sole is exactly as high off the
// ground as the actor's was (scaled by leg length): stance feet touch the ground, running has
// its flight phase.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { BI, BIND, BIND_TIP, BONE_NAMES, LEG_LENGTH, PARENT } from '../src/player/skeleton';

interface Joint {
  name: string;
  offset: THREE.Vector3;
  channels: string[];
  children: Joint[];
  end?: THREE.Vector3;
  parent?: Joint;
  ch0: number;
}
interface Bvh {
  root: Joint;
  joints: Map<string, Joint>;
  frames: number[][];
  dt: number;
}

function parseBvh(text: string): Bvh {
  const tok = text.split(/\s+/).filter(Boolean);
  let i = 0;
  const joints = new Map<string, Joint>();
  let nch = 0;
  const readJoint = (parent?: Joint): Joint => {
    const name = tok[i++]!;
    if (tok[i++] !== '{') throw new Error('bvh: expected {');
    const j: Joint = { name, offset: new THREE.Vector3(), channels: [], children: [], parent, ch0: 0 };
    joints.set(name, j);
    for (;;) {
      const t = tok[i++]!;
      if (t === 'OFFSET') j.offset.set(+tok[i++]!, +tok[i++]!, +tok[i++]!);
      else if (t === 'CHANNELS') {
        const n = +tok[i++]!;
        j.ch0 = nch;
        for (let k = 0; k < n; k++) j.channels.push(tok[i++]!);
        nch += n;
      } else if (t === 'JOINT') j.children.push(readJoint(j));
      else if (t === 'End') {
        i++; // Site
        i++; // {
        i++; // OFFSET
        j.end = new THREE.Vector3(+tok[i++]!, +tok[i++]!, +tok[i++]!);
        i++; // }
      } else if (t === '}') break;
      else throw new Error(`bvh: unexpected ${t}`);
    }
    return j;
  };
  while (tok[i] !== 'ROOT') i++;
  i++;
  const root = readJoint();
  while (tok[i] !== 'Frames:') i++;
  const n = +tok[i + 1]!;
  const dt = +tok[i + 4]!;
  i += 5;
  const frames: number[][] = [];
  for (let f = 0; f < n; f++) {
    const row: number[] = [];
    for (let k = 0; k < nch; k++) row.push(+tok[i++]!);
    frames.push(row);
  }
  return { root, joints, frames, dt };
}

interface Pose {
  pos: Map<string, THREE.Vector3>;
  rot: Map<string, THREE.Quaternion>;
  endPos: Map<string, THREE.Vector3>;
}

const D2R = Math.PI / 180;
function fk(b: Bvh, row: number[]): Pose {
  const pos = new Map<string, THREE.Vector3>();
  const rot = new Map<string, THREE.Quaternion>();
  const endPos = new Map<string, THREE.Vector3>();
  const walk = (j: Joint, pq: THREE.Quaternion, pp: THREE.Vector3) => {
    const t = j.offset.clone();
    const q = new THREE.Quaternion();
    j.channels.forEach((c, k) => {
      const v = row[j.ch0 + k]!;
      if (c === 'Xposition') t.x += v;
      else if (c === 'Yposition') t.y += v;
      else if (c === 'Zposition') t.z += v;
      else {
        const axis = c[0] === 'X' ? new THREE.Vector3(1, 0, 0) : c[0] === 'Y' ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
        q.multiply(new THREE.Quaternion().setFromAxisAngle(axis, v * D2R));
      }
    });
    const wp = pp.clone().add(t.clone().applyQuaternion(pq));
    const wq = pq.clone().multiply(q);
    pos.set(j.name, wp);
    rot.set(j.name, wq);
    if (j.end) endPos.set(j.name, wp.clone().add(j.end.clone().applyQuaternion(wq)));
    for (const c of j.children) walk(c, wq, wp);
  };
  walk(b.root, new THREE.Quaternion(), new THREE.Vector3());
  return { pos, rot, endPos };
}

// our bone -> mocap joint whose rotation drives it, and the mocap segment it corresponds to
type Pt = (p: Pose) => THREE.Vector3;
const P = (n: string): Pt => (p) => p.pos.get(n)!.clone();
const E = (n: string): Pt => (p) => p.endPos.get(n)!.clone();
const MAP: Record<string, { joint: string | [string, string]; from: Pt; to: Pt }> = {
  hips: { joint: 'Hips', from: P('Hips'), to: P('Spine') },
  spine: { joint: 'Spine', from: P('Spine'), to: P('Spine1') },
  chest: { joint: 'Spine1', from: P('Spine1'), to: P('Neck1') },
  neck: { joint: ['Neck', 'Neck1'], from: P('Neck1'), to: P('Head') },
  head: { joint: 'Head', from: P('Head'), to: E('Head') },
  shoulderL: { joint: 'LeftShoulder', from: P('LeftShoulder'), to: P('LeftArm') },
  upperArmL: { joint: 'LeftArm', from: P('LeftArm'), to: P('LeftForeArm') },
  foreArmL: { joint: 'LeftForeArm', from: P('LeftForeArm'), to: P('LeftHand') },
  handL: { joint: 'LeftHand', from: P('LeftHand'), to: E('LeftHandIndex1') },
  shoulderR: { joint: 'RightShoulder', from: P('RightShoulder'), to: P('RightArm') },
  upperArmR: { joint: 'RightArm', from: P('RightArm'), to: P('RightForeArm') },
  foreArmR: { joint: 'RightForeArm', from: P('RightForeArm'), to: P('RightHand') },
  handR: { joint: 'RightHand', from: P('RightHand'), to: E('RightHandIndex1') },
  thighL: { joint: 'LeftUpLeg', from: P('LeftUpLeg'), to: P('LeftLeg') },
  shinL: { joint: 'LeftLeg', from: P('LeftLeg'), to: P('LeftFoot') },
  footL: { joint: 'LeftFoot', from: P('LeftFoot'), to: P('LeftToeBase') },
  toeL: { joint: 'LeftToeBase', from: P('LeftToeBase'), to: E('LeftToeBase') },
  thighR: { joint: 'RightUpLeg', from: P('RightUpLeg'), to: P('RightLeg') },
  shinR: { joint: 'RightLeg', from: P('RightLeg'), to: P('RightFoot') },
  footR: { joint: 'RightFoot', from: P('RightFoot'), to: P('RightToeBase') },
  toeR: { joint: 'RightToeBase', from: P('RightToeBase'), to: E('RightToeBase') },
};

const V = (a: number[]) => new THREE.Vector3(a[0], a[1], a[2]);
/** rotation taking frame (a1 primary, a2 secondary) onto (b1, b2) */
function frameRot(a1: THREE.Vector3, a2: THREE.Vector3, b1: THREE.Vector3, b2: THREE.Vector3): THREE.Quaternion {
  const basis = (p: THREE.Vector3, s: THREE.Vector3) => {
    const y = p.clone().normalize();
    const x = s.clone().sub(y.clone().multiplyScalar(s.dot(y))).normalize();
    const z = new THREE.Vector3().crossVectors(x, y);
    return new THREE.Matrix4().makeBasis(x, y, z);
  };
  const A = basis(a1, a2);
  const B = basis(b1, b2);
  return new THREE.Quaternion().setFromRotationMatrix(B.multiply(A.transpose()));
}

/** the vector to pair with a bone direction when aligning frames: forward for limbs, left for the trunk */
function secondaryFor(name: string): THREE.Vector3 {
  if (/^(hips|spine|chest|neck|head|foot|toe)/.test(name)) return new THREE.Vector3(1, 0, 0);
  return new THREE.Vector3(0, 0, 1);
}

interface Retargeted {
  local: THREE.Quaternion[][]; // [frame][bone]
  root: THREE.Vector3[]; // hips world position (model units, m), heading-normalised
}

/** Sole contact points in bind pose: [bone, point] — heel and ball on the foot, tip on the toe. */
const SOLE: [number, THREE.Vector3][] = [];
for (const s of ['L', 'R'] as const) {
  const x = BIND[BI[`foot${s}`]]![0];
  SOLE.push([BI[`foot${s}`], new THREE.Vector3(x, 0.0, -0.075)], [BI[`foot${s}`], new THREE.Vector3(x, 0.0, 0.13)], [BI[`toe${s}`], new THREE.Vector3(x, 0.0, 0.2)]);
}

/** World transforms of our skeleton for given local rotations and pelvis position. */
function ourFk(local: THREE.Quaternion[], hips: THREE.Vector3) {
  const wq: THREE.Quaternion[] = [];
  const wp: THREE.Vector3[] = [];
  for (let i = 0; i < BONE_NAMES.length; i++) {
    const p = PARENT[i]!;
    if (p < 0) {
      wq[i] = local[i]!.clone();
      wp[i] = hips.clone();
    } else {
      wq[i] = wq[p]!.clone().multiply(local[i]!);
      const off = V(BIND[i]!).sub(V(BIND[p]!));
      wp[i] = wp[p]!.clone().add(off.applyQuaternion(wq[p]!));
    }
  }
  return { wq, wp };
}
function lowestSole(local: THREE.Quaternion[], hips: THREE.Vector3): number {
  const { wq, wp } = ourFk(local, hips);
  let lo = Infinity;
  for (const [b, pt] of SOLE) {
    const w = wp[b]!.clone().add(pt.clone().sub(V(BIND[b]!)).applyQuaternion(wq[b]!));
    lo = Math.min(lo, w.y);
  }
  return lo;
}

function retarget(b: Bvh, from: number, to: number, opts: { heading?: number } = {}): Retargeted & { scale: number; heading: number; mocapClear: number[] } {
  const T = fk(b, b.frames[0]!);
  // scale from leg lengths
  const legM =
    T.pos.get('LeftUpLeg')!.distanceTo(T.pos.get('LeftLeg')!) + T.pos.get('LeftLeg')!.distanceTo(T.pos.get('LeftFoot')!);
  const scale = LEG_LENGTH / legM;
  // per-bone alignment: our bind bone -> mocap T-pose bone
  const C: THREE.Quaternion[] = [];
  const Tinv: THREE.Quaternion[] = [];
  const jointRot = (p: Pose, j: string | [string, string]) =>
    typeof j === 'string' ? p.rot.get(j)!.clone() : p.rot.get(j[0])!.clone().slerp(p.rot.get(j[1])!, 0.5);
  BONE_NAMES.forEach((n, i) => {
    const m = MAP[n]!;
    const dT = m.to(T).sub(m.from(T));
    const dO = V(BIND_TIP[i]!).sub(V(BIND[i]!));
    const sec = secondaryFor(n);
    C[i] = frameRot(dO, sec, dT, sec);
    Tinv[i] = jointRot(T, m.joint).invert();
  });
  const poses: Pose[] = [];
  for (let f = from; f < to; f++) poses.push(fk(b, b.frames[f]!));
  // heading: travel direction over the span (or given), so the motion runs along +z
  let heading = opts.heading;
  if (heading === undefined) {
    const a = poses[0]!.pos.get('Hips')!;
    const z = poses[poses.length - 1]!.pos.get('Hips')!;
    const dx = z.x - a.x;
    const dz = z.z - a.z;
    heading = Math.hypot(dx, dz) > 1 ? Math.atan2(dx, dz) : (() => {
      // standing: face where the pelvis faces on average
      let sx = 0;
      let sz = 0;
      for (const p of poses) {
        const l = p.pos.get('LeftUpLeg')!.clone().sub(p.pos.get('RightUpLeg')!);
        sx += -l.z;
        sz += l.x;
      }
      return Math.atan2(sx, sz);
    })();
  }
  const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -heading);
  // mocap ground: the lowest sole point seen, ankle / toe heights relative to their T-pose values
  const tAnk = T.pos.get('LeftFoot')!.y;
  const tToe = T.pos.get('LeftToeBase')!.y;
  const tEnd = T.endPos.get('LeftToeBase')!.y;
  const soleM = (p: Pose) =>
    Math.min(
      p.pos.get('LeftFoot')!.y - tAnk,
      p.pos.get('RightFoot')!.y - tAnk,
      p.pos.get('LeftToeBase')!.y - tToe,
      p.pos.get('RightToeBase')!.y - tToe,
      p.endPos.get('LeftToeBase')!.y - tEnd,
      p.endPos.get('RightToeBase')!.y - tEnd,
    );
  const soles = poses.map(soleM);
  const ground = [...soles].sort((a, c) => a - c)[Math.floor(soles.length * 0.03)]!;
  const out: Retargeted & { scale: number; heading: number; mocapClear: number[] } = { local: [], root: [], scale, heading, mocapClear: [] };
  const H0 = BIND[0]![1];
  for (let k = 0; k < poses.length; k++) {
    const p = poses[k]!;
    const world: THREE.Quaternion[] = BONE_NAMES.map((n, i) => {
      const dq = jointRot(p, MAP[n]!.joint).multiply(Tinv[i]!);
      return yaw.clone().multiply(dq).multiply(C[i]!);
    });
    // CMU's clavicles don't really move (and their T-pose was nudged by the BVH conversion,
    // which would hunch the shoulders): our clavicles just ride on the chest
    for (const n of ['shoulderL', 'shoulderR'] as const) world[BI[n]] = world[BI.chest]!.clone();
    const local = world.map((q, i) => (PARENT[i]! < 0 ? q.clone() : world[PARENT[i]!]!.clone().invert().multiply(q)));
    // horizontal pelvis motion (heading frame), vertical from the sole clearance
    const hp = p.pos.get('Hips')!.clone().applyQuaternion(yaw).multiplyScalar(scale);
    const clear = Math.max(0, (soles[k]! - ground) * scale);
    out.mocapClear.push(clear);
    const lo = lowestSole(local, new THREE.Vector3(0, H0, 0));
    out.root.push(new THREE.Vector3(hp.x, H0 + clear - lo, hp.z));
    out.local.push(local);
  }
  return out;
}

const angle = (a: THREE.Quaternion, b: THREE.Quaternion) => 2 * Math.acos(Math.min(1, Math.abs(a.dot(b))));

/** best loop [a, b) with b - a in [minF, maxF]: poses and pelvis velocity match at the seam */
function findLoop(r: Retargeted, minF: number, maxF: number, skip: number): [number, number] {
  let best = Infinity;
  let ba = 0;
  let bb = 0;
  const n = r.local.length;
  const vel = (k: number) => r.root[Math.min(n - 1, k + 2)]!.clone().sub(r.root[Math.max(0, k - 2)]!);
  for (let a = skip; a < n - minF - 2; a += 1)
    for (let b = a + minF; b <= Math.min(n - 3, a + maxF); b++) {
      let d = 0;
      for (let i = 0; i < BONE_NAMES.length; i++) d += angle(r.local[a]![i]!, r.local[b]![i]!) * (i === 0 ? 2 : 1);
      d += vel(a).distanceTo(vel(b)) * 20;
      d += Math.abs(r.root[a]!.y - r.root[b]!.y) * 30;
      if (d < best) {
        best = d;
        ba = a;
        bb = b;
      }
    }
  return [ba, bb];
}

interface Clip {
  fps: number;
  /** [frame][bone] quaternion xyzw */
  q: number[][][];
  /** [frame] pelvis offset from its bind position: x lateral, y vertical, z fore-aft (m) */
  root: number[][];
  /** metres travelled per loop (0 for idle), at this skeleton's size */
  distance: number;
  /** natural speed m/s */
  speed: number;
  loop: boolean;
}

/** Resample a frame range to `fps`, make it loop seamlessly (drift spread over the loop). */
function makeClip(r: Retargeted, a: number, b: number, srcDt: number, fps: number, loop: boolean, startAt = 0): Clip {
  const span = b - a; // frames (source)
  const dur = span * srcDt;
  const nOut = Math.max(2, Math.round(dur * fps));
  const sample = (t: number) => {
    // t in source frames from a
    const f = a + t;
    const i0 = Math.max(0, Math.min(r.local.length - 1, Math.floor(f)));
    const i1 = Math.min(r.local.length - 1, i0 + 1);
    const u = f - Math.floor(f);
    const q = r.local[i0]!.map((x, k) => x.clone().slerp(r.local[i1]![k]!, u));
    const p = r.root[i0]!.clone().lerp(r.root[i1]!, u);
    return { q, p };
  };
  const first = sample(0);
  const last = sample(span);
  // fore-aft travel per loop and lateral drift
  const travel = last.p.z - first.p.z;
  const drift = last.p.x - first.p.x;
  const H0 = BIND[0]![1];
  const frames: { q: THREE.Quaternion[]; p: THREE.Vector3 }[] = [];
  for (let k = 0; k < nOut; k++) {
    const t = (k / nOut) * span;
    const s = sample(t);
    const w = k / nOut;
    if (loop) {
      // spread the seam mismatch (last vs first) linearly over the loop
      s.q = s.q.map((q, i) => {
        const corr = first.q[i]!.clone().multiply(last.q[i]!.clone().invert());
        const part = new THREE.Quaternion().slerp(corr, w);
        return part.multiply(q).normalize();
      });
      s.p.y += (first.p.y - last.p.y) * w;
    }
    // in place: remove the mean forward travel and lateral drift
    s.p.z -= first.p.z + travel * w;
    s.p.x -= first.p.x + drift * w;
    frames.push(s);
  }
  // rotate the loop to start at `startAt` (0..1)
  const shift = Math.round(startAt * nOut) % nOut;
  const rot = frames.slice(shift).concat(frames.slice(0, shift));
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  return {
    fps,
    q: rot.map((f) => f.q.map((q) => [round(q.x), round(q.y), round(q.z), round(q.w)])),
    root: rot.map((f) => [round(f.p.x), round(f.p.y - H0), round(f.p.z)]),
    distance: round(Math.abs(travel)),
    speed: round(Math.abs(travel) / dur),
    loop,
  };
}

/** phase (0..1) of left heel strike: left ankle furthest ahead of the pelvis */
function leftStrike(r: Retargeted, a: number, b: number): number {
  let best = -Infinity;
  let at = a;
  for (let k = a; k < b; k++) {
    const { wp } = ourFk(r.local[k]!, r.root[k]!.clone().setX(0).setZ(0));
    const z = wp[BI.footL]!.z;
    if (z > best) {
      best = z;
      at = k;
    }
  }
  return (at - a) / (b - a);
}

function survey(dir: string, files: string[], minS: number, maxS: number) {
  for (const file of files) {
    try {
      const b = parseBvh(readFileSync(join(dir, file), 'utf8'));
      const r = retarget(b, 1, b.frames.length);
      const [a, e] = findLoop(r, Math.round(minS / b.dt), Math.round(maxS / b.dt), Math.round(0.25 / b.dt));
      const c = makeClip(r, a, e, b.dt, 30, true);
      const el = (k: number, bi: number) => (2 * Math.acos(Math.min(1, Math.abs(c.q[k]![bi]![3]!))) * 180) / Math.PI;
      let eMax = 0;
      let eMin = 999;
      for (let k = 0; k < c.q.length; k++) {
        eMax = Math.max(eMax, el(k, BI.foreArmL), el(k, BI.foreArmR));
        eMin = Math.min(eMin, el(k, BI.foreArmL), el(k, BI.foreArmR));
      }
      console.log(`${file}: ${((e - a) * b.dt).toFixed(2)} s cycle, ${c.distance.toFixed(2)} m, ${c.speed.toFixed(2)} m/s, elbow ${eMin.toFixed(0)}-${eMax.toFixed(0)}°`);
    } catch (err) {
      console.log(file, 'failed', (err as Error).message);
    }
  }
}

function main() {
  const dir = process.argv[2] ?? '/home/claude/una-dinosauria/cmu-mocap/data';
  if (process.argv[3] === 'survey') {
    survey(dir, ['007/07_01.bvh', '007/07_05.bvh', '007/07_06.bvh', '007/07_12.bvh', '008/08_01.bvh', '008/08_02.bvh', '016/16_15.bvh', '016/16_16.bvh', '016/16_21.bvh', '016/16_22.bvh', '016/16_31.bvh', '016/16_32.bvh', '016/16_47.bvh', '035/35_01.bvh', '002/02_01.bvh'], 0.85, 1.4);
    survey(dir, ['009/09_01.bvh', '009/09_02.bvh', '009/09_05.bvh', '016/16_35.bvh', '016/16_45.bvh', '016/16_46.bvh', '035/35_17.bvh', '035/35_18.bvh', '035/35_22.bvh', '002/02_03.bvh'], 0.5, 0.85);
    return;
  }
  const load = (f: string) => parseBvh(readFileSync(join(dir, f), 'utf8'));
  const clips: Record<string, Clip> = {};
  const report: string[] = [];

  // walk: 16_21, a natural brisk walk (1.7 m/s); run: 16_46, an easy run (4.1 m/s), same person
  for (const [name, file, minS, maxS] of [
    ['walk', '016/16_21.bvh', 0.85, 1.2],
    ['run', '016/16_46.bvh', 0.55, 0.8],
  ] as [string, string, number, number][]) {
    const b = load(file);
    const r = retarget(b, 1, b.frames.length);
    const [a, e] = findLoop(r, Math.round(minS / b.dt), Math.round(maxS / b.dt), Math.round(0.25 / b.dt));
    const start = leftStrike(r, a, e);
    clips[name] = makeClip(r, a, e, b.dt, 30, true, start);
    report.push(`${name}: ${file} frames ${a}-${e} (${((e - a) * b.dt).toFixed(2)} s), ${clips[name]!.distance.toFixed(2)} m per cycle, ${clips[name]!.speed.toFixed(2)} m/s, scale ${r.scale.toFixed(4)}`);
  }

  // idle: 82_08 opens with ~8 s of standing still (weight shifts, small sway) before the walk
  {
    const b = load('082/82_08.bvh');
    const r = retarget(b, 1, 1 + Math.round(7.6 / b.dt));
    const [la, lb] = findLoop(r, Math.round(3.5 / b.dt), Math.round(6.5 / b.dt), 0);
    clips.idle = makeClip(r, la, lb, b.dt, 30, true);
    clips.idle.distance = 0;
    clips.idle.speed = 0;
    report.push(`idle: 082/82_08.bvh loop ${la}-${lb} (${((lb - la) * b.dt).toFixed(2)} s)`);
  }

  // jump: 16_01 standing jump; keep the whole thing, we index it by air time at runtime
  {
    const b = load('016/16_01.bvh');
    const r = retarget(b, 1, b.frames.length);
    // airborne frames: sole clearance above 3 cm
    const air = r.mocapClear.map((c) => c > 0.03);
    let s = air.indexOf(true);
    let e = s;
    while (e < air.length && air[e]) e++;
    const pre = Math.max(0, s - Math.round(0.35 / b.dt));
    const post = Math.min(air.length - 1, e + Math.round(0.45 / b.dt));
    const clip = makeClip(r, pre, post, b.dt, 30, false);
    (clip as Clip & { takeoff: number; land: number }).takeoff = Math.round(((s - pre) * b.dt) * 1000) / 1000;
    (clip as Clip & { takeoff: number; land: number }).land = Math.round(((e - pre) * b.dt) * 1000) / 1000;
    clip.distance = 0;
    clip.speed = 0;
    clips.jump = clip;
    report.push(`jump: 016/16_01.bvh air ${s}-${e} (${((e - s) * b.dt).toFixed(2)} s), clip ${pre}-${post}`);
  }

  const out = {
    source: 'CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu; created with funding from NSF EIA-0196217), BVH conversion by B. Hahne. Retargeted by tools/mocap.ts.',
    bones: BONE_NAMES,
    clips,
  };
  writeFileSync(join(process.cwd(), 'src/player/anims.json'), JSON.stringify(out));
  console.log(report.join('\n'));
}

main();
