// Path-aligned paving ribbons for Penn's brick walks (Locust Walk & co.).
import * as THREE from 'three';
import { getWalkMaterial } from '../render/materials';
import type { ChunkData } from './chunkData';
import { LOCUST_Y } from './streetBits';
import { GROUND } from '../../shared/format';
import { groundTypeAt, heightAt, terrainIsFlat } from './terrain';

/** Points (bridge ends) where walk ribbons must stop flush instead of overlapping. */
const noExtend: [number, number][] = [];
export function setNoExtend(points: [number, number][]): void {
  noExtend.length = 0;
  noExtend.push(...points);
}

/** Stone inlays set into Locust's paving (the compass): [x, z, radius]. Side walks crossing one
 *  dip under Locust's paving inside the radius, so their ribbons never cover the stone. */
const inlays: [number, number, number][] = [];
export function setInlays(c: [number, number, number][]): void {
  inlays.length = 0;
  inlays.push(...c);
}
const nearInlay = (x: number, z: number, pad: number): boolean => inlays.some(([ix, iz, r]) => Math.hypot(x - ix, z - iz) < r + pad);

/** Points [s, e) re-spaced so no segment is longer than `step` m (so ribbons can follow the ground). */
function resample(xz: ArrayLike<number>, us: ArrayLike<number>, s: number, e: number, step: number) {
  const ox: number[] = [];
  const ou: number[] = [];
  for (let i = s; i < e; i++) {
    const x = xz[i * 2]!;
    const z = xz[i * 2 + 1]!;
    ox.push(x, z);
    ou.push(us[i]!);
    if (i + 1 < e) {
      const nx = xz[i * 2 + 2]!;
      const nz = xz[i * 2 + 3]!;
      const k = Math.floor(Math.hypot(nx - x, nz - z) / step);
      for (let q = 1; q <= k; q++) {
        const t = q / (k + 1);
        ox.push(x + (nx - x) * t, z + (nz - z) * t);
        ou.push(us[i]! + (us[i + 1]! - us[i]!) * t);
      }
    }
  }
  return { xz: ox, u: ou };
}

export interface RibbonOpts {
  y: (i: number, style: number) => number;
}

/** Build one mesh for all walks in a chunk. Returns null if there are none. */
export function buildWalks(chunk: ChunkData): THREE.Mesh | null {
  const w = chunk.walks;
  if (!w || !w.half.length) return null;
  const pos: number[] = [];
  const nrm: number[] = [];
  const att: number[] = [];
  const idx: number[] = [];
  // stretches (by u, per side) where the curb would run into another walk
  const offs = new Map<number, [number, number, number][]>();
  if (w.coff) for (let k = 0; k + 3 < w.coff.length; k += 4) {
    const r = w.coff[k]!;
    if (!offs.has(r)) offs.set(r, []);
    offs.get(r)!.push([w.coff[k + 1]!, w.coff[k + 2]!, w.coff[k + 3]!]);
  }
  for (let r = 0; r < w.half.length; r++) {
    const s = w.start[r]!;
    const e = w.start[r + 1]!;
    const hw = w.half[r]!;
    const style = w.style[r]!;
    // Locust Walk on top, then the others, each ribbon a hair apart so overlaps never flicker
    // Locust sits a couple of inches below the grass; other walks just above their path bed
    const y = style === 1 || style === 3 ? LOCUST_Y + (r % 4) * 0.003 : 0.088 + (r % 4) * 0.004;
    const flat = terrainIsFlat();
    const v0 = pos.length / 3;
    const p0 = pos.length;
    // a walk crossing an inlay gets short segments there (a side walk dips under right at the stone)
    let crosses = false;
    for (const [ix, iz, ir] of inlays)
        for (let v = s; v + 1 < e && !crosses; v++) {
          const ax = w.xz[v * 2]!;
          const az = w.xz[v * 2 + 1]!;
          const dx = w.xz[v * 2 + 2]! - ax;
          const dz = w.xz[v * 2 + 3]! - az;
          const t = Math.max(0, Math.min(1, ((ix - ax) * dx + (iz - az) * dz) / Math.max(1e-9, dx * dx + dz * dz)));
          crosses = Math.hypot(ax + dx * t - ix, az + dz * t - iz) < ir + hw + 2;
        }
    if (flat && !crosses) ribbon(w.xz, w.u, s, e, hw, style, y, pos, nrm, att, idx);
    else {
      const rs = resample(w.xz, w.u, s, e, crosses ? 0.75 : 3);
      ribbon(rs.xz, rs.u, 0, rs.u.length, hw, style, y, pos, nrm, att, idx);
      for (let k = p0; k < pos.length; k += 3) pos[k + 1] = pos[k + 1]! + heightAt(pos[k]!, pos[k + 2]!);
    }
    // a side walk running onto Locust dips under Locust's paving instead of sitting on top of it
    if (style !== 1 && style !== 3)
      for (let k = p0; k < pos.length; k += 3)
        if (groundTypeAt(pos[k]!, pos[k + 2]!) === GROUND.brick || (crosses && nearInlay(pos[k]!, pos[k + 2]!, 0))) pos[k + 1] = heightAt(pos[k]!, pos[k + 2]!) + LOCUST_Y - 0.015;
    // streets win: wherever a walk's paving reaches onto a road it drops under the asphalt, so
    // the road (and its crosswalk paint) is what you see
    for (let k = p0; k < pos.length; k += 3) if (groundTypeAt(pos[k]!, pos[k + 2]!) === GROUND.road) pos[k + 1] = heightAt(pos[k]!, pos[k + 2]!) - 0.22;
    curbStrips(v0, pos.length / 3, hw, style, pos, nrm, att, idx, w.u[s]!, w.u[e - 1]!, offs.get(r) ?? []);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('aWalk', new THREE.Float32BufferAttribute(att, 4));
  g.setIndex(idx);
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, getWalkMaterial());
  m.name = 'walks';
  return m;
}

/**
 * Raised granite curbs along both edges of a ribbon (vertices [v0, v1) laid out as left/right
 * pairs): an inner face up from the paving, a 14 cm top that stands a few cm proud of the paving
 * and of the ground beside it, and an outer face down to that ground. Drawn with style + 10.
 */
function curbStrips(v0: number, v1: number, hw: number, style: number, pos: number[], nrm: number[], att: number[], idx: number[], uLo: number, uHi: number, off: [number, number, number][] = []) {
  const n = (v1 - v0) / 2;
  const cs = style + 10;
  const quad = (p: number[][], nx: number, ny: number, nz: number, ua: number, ub: number, sd: number) => {
    const k = pos.length / 3;
    for (const q of p) pos.push(q[0]!, q[1]!, q[2]!);
    for (let i = 0; i < 4; i++) nrm.push(nx, ny, nz);
    att.push(ua, sd, hw, cs, ub, sd, hw, cs, ub, sd, hw, cs, ua, sd, hw, cs);
    idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
  };
  for (const side of [0, 1]) {
    for (let i = 0; i < n - 1; i++) {
      const a = v0 + i * 2 + side;
      const b = a + 2;
      let ax = pos[a * 3]!;
      let ay = pos[a * 3 + 1]!;
      let az = pos[a * 3 + 2]!;
      let bx = pos[b * 3]!;
      let by = pos[b * 3 + 1]!;
      let bz = pos[b * 3 + 2]!;
      // clip to the walk's own length (not the overlap added at its ends)
      let ua0 = att[a * 4]!;
      let ub0 = att[b * 4]!;
      if (ub0 <= uLo || ua0 >= uHi) continue;
      const lerp = (t: number) => [ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t] as const;
      if (ua0 < uLo) {
        const t = (uLo - ua0) / (ub0 - ua0);
        [ax, ay, az] = lerp(t);
        ua0 = uLo;
      }
      if (ub0 > uHi) {
        const t = (uHi - att[a * 4]!) / (ub0 - att[a * 4]!);
        const q = [pos[a * 3]! + (pos[b * 3]! - pos[a * 3]!) * t, pos[a * 3 + 1]! + (pos[b * 3 + 1]! - pos[a * 3 + 1]!) * t, pos[a * 3 + 2]! + (pos[b * 3 + 2]! - pos[a * 3 + 2]!) * t];
        [bx, by, bz] = [q[0]!, q[1]!, q[2]!];
        ub0 = uHi;
      }
      const o = a + (side === 0 ? 1 : -1);
      let nx = ax - pos[o * 3]!;
      let nz = az - pos[o * 3 + 2]!;
      const nl = Math.hypot(nx, nz) || 1;
      nx /= nl;
      nz /= nl;
      // no curb where another path, walk, road or plaza continues beside this edge
      const gt = groundTypeAt((ax + bx) / 2 + nx * 0.6, (az + bz) / 2 + nz * 0.6);
      if (gt !== 255 && gt !== GROUND.grass && gt !== GROUND.base) continue;
      const W = 0.14;
      const sd = side === 0 ? 1 : -1;
      // cut out the stretches where this edge runs into another walk
      let keep: [number, number][] = [[ua0, ub0]];
      for (const [os, o0, o1] of off) {
        if (os !== sd) continue;
        keep = keep.flatMap(([k0, k1]): [number, number][] => (o1 <= k0 || o0 >= k1 ? [[k0, k1]] : ([[k0, o0], [o1, k1]] as [number, number][]).filter(([x, y]) => y - x > 0.05)));
      }
      const span = ub0 - ua0 || 1;
      const sax = ax, say = ay, saz = az, sbx = bx, sby = by, sbz = bz;
      for (const [k0, k1] of keep) {
        const t0 = (k0 - ua0) / span;
        const t1 = (k1 - ua0) / span;
        const pax = sax + (sbx - sax) * t0, pay = say + (sby - say) * t0, paz = saz + (sbz - saz) * t0;
        const pbx = sax + (sbx - sax) * t1, pby = say + (sby - say) * t1, pbz = saz + (sbz - saz) * t1;
        const ga = heightAt(pax + nx * (W + 0.2), paz + nz * (W + 0.2));
        const gb = heightAt(pbx + nx * (W + 0.2), pbz + nz * (W + 0.2));
        const ta = Math.max(pay, ga + 0.012) + 0.035;
        const tb = Math.max(pby, gb + 0.012) + 0.035;
        // inner face (faces the walk), top, outer face (faces the verge)
        quad([[pax, pay - 0.02, paz], [pbx, pby - 0.02, pbz], [pbx, tb, pbz], [pax, ta, paz]], -nx, 0, -nz, k0, k1, sd);
        quad([[pax, ta, paz], [pbx, tb, pbz], [pbx + nx * W, tb, pbz + nz * W], [pax + nx * W, ta, paz + nz * W]], 0, 1, 0, k0, k1, sd);
        quad([[pax + nx * W, ta, paz + nz * W], [pbx + nx * W, tb, pbz + nz * W], [pbx + nx * W, gb - 0.06, pbz + nz * W], [pax + nx * W, ga - 0.06, paz + nz * W]], nx, 0, nz, k0, k1, sd);
      }
    }
  }
}

/** Append a ribbon (miter-joined strip) for points [s, e) of a flat xz array. */
export function ribbon(
  xz: ArrayLike<number>,
  us: ArrayLike<number>,
  s: number,
  e: number,
  hw: number,
  style: number,
  y: number | ((i: number, u: number) => number),
  pos: number[],
  nrm: number[],
  att: number[],
  idx: number[],
  extend = true,
): void {
  const n = e - s;
  if (n < 2) return;
  const P = (i: number) => [xz[(s + i) * 2]!, xz[(s + i) * 2 + 1]!] as const;
  const base = pos.length / 3;
  // overlap the ends a little to close junction gaps, except where a walk meets the bridge deck
  const extFor = (i: number) => {
    if (!extend) return 0;
    const [x, z] = P(i);
    return noExtend.some(([px, pz]) => Math.hypot(px - x, pz - z) < 6) ? 0 : Math.min(hw * 0.6, 3);
  };
  for (let i = 0; i < n; i++) {
    const [x, z] = P(i);
    const [px, pz] = P(Math.max(0, i - 1));
    const [nx, nz] = P(Math.min(n - 1, i + 1));
    let tx = nx - px;
    let tz = nz - pz;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;
    // miter: average of adjacent segment normals, scaled to keep width
    let miter = 1;
    if (i > 0 && i < n - 1) {
      const [ax, az] = [x - px, z - pz];
      const al = Math.hypot(ax, az) || 1;
      const d = (ax / al) * tx + (az / al) * tz;
      miter = 1 / Math.max(0.5, d);
    }
    const ox = -tz * hw * miter;
    const oz = tx * hw * miter;
    let cx = x;
    let cz = z;
    let u = us[s + i]!;
    if (i === 0) {
      const ext = extFor(0);
      cx -= tx * ext;
      cz -= tz * ext;
      u -= ext;
    } else if (i === n - 1) {
      const ext = extFor(n - 1);
      cx += tx * ext;
      cz += tz * ext;
      u += ext;
    }
    const yy = typeof y === 'number' ? y : y(i, u);
    pos.push(cx + ox, yy, cz + oz, cx - ox, yy, cz - oz);
    nrm.push(0, 1, 0, 0, 1, 0);
    att.push(u, 1, hw, style, u, -1, hw, style);
  }
  for (let i = 0; i < n - 1; i++) {
    const a = base + i * 2;
    // left = +normal side. Order so the triangles face up (+y).
    const ax = pos[a * 3]!;
    const az = pos[a * 3 + 2]!;
    const bx = pos[(a + 1) * 3]!;
    const bz = pos[(a + 1) * 3 + 2]!;
    const cx = pos[(a + 2) * 3]!;
    const cz = pos[(a + 2) * 3 + 2]!;
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (ny >= 0) idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    else idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
}
