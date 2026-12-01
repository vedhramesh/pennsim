// Real roofs (data/roofs.json, heights measured from the LiDAR by the data build). Two kinds:
//
//  wing  [1, ax, az, bx, bz, halfWidth, eave, ridge, bands, endA, endB, pierA, pierB, brick]
//        a pitched metal roof along a -> b in `bands` sloped bands per side with a small step
//        between them, a narrow flat ridge, and at a gable end (end = 1) a brick end wall carried
//        0.6 m above the roof with a brick pier at the ridge up to pierA / pierB (0 = none).
//        An abutting end (0) runs on 1 m into the taller part it meets.
//  drum  [2, cx, cz, r, eave, rCrown, crown, rCentre, centre, bands]
//        a stepped conical metal roof from the tower's eave up to the crown ring at rCrown, then
//        down to the lower centre (a flat disc inside rCentre).
//  drum3 [3, cx, cz, r, eave, rail, rCentre, centre, n, r0, y0, r1, y1, ...]
//        a stepped drum roof from an explicit profile: a flat ledge from the wall to r0 at the
//        eave (with a railing `rail` m tall at the wall edge, if > 0), then the n profile points
//        (bands with vertical risers between them) to the crown, then down to the centre disc.
//
// Heights are above the part's base (the mesher lifts everything onto the terrain afterwards).
import * as THREE from 'three';
import { BFLAG } from '../../shared/format';
import { KIND, type ColBuilder, type GeoBuilder, type WallStyle } from './GeoBuilder';

const STEP = 0.4; // the little vertical step between bands
const OVER = 0.3; // overhang past the wall line

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** profile across a wing (u from +w to -w), as [u, y] points */
function wingProfile(w: number, yE: number, yR: number, bands: number): [number, number][] {
  const rf = 0.8;
  const run = (w + OVER - rf) / bands;
  // (the overhang dips below the eave, so the bands climb a touch more to meet the ridge exactly)
  const rise = Math.max(0.2, (yR - yE - STEP * (bands - 1)) / (bands - OVER / run));
  const slope = rise / run;
  const half: [number, number][] = [[w + OVER, yE - slope * OVER]];
  let y = yE - slope * OVER;
  for (let k = 0; k < bands; k++) {
    const u = w + OVER - (k + 1) * run;
    y += rise;
    half.push([u, y]);
    if (k < bands - 1) {
      y += STEP;
      half.push([u, y]);
    }
  }
  const out = [...half];
  for (let k = half.length - 1; k >= 0; k--) out.push([-half[k]![0], half[k]![1]]);
  return out;
}

/** y of the profile at u (top surface; at a step, the higher side) */
function profileAt(p: [number, number][], u: number): number {
  let best = -Infinity;
  for (let i = 0; i + 1 < p.length; i++) {
    const [u0, y0] = p[i]!;
    const [u1, y1] = p[i + 1]!;
    const lo = Math.min(u0, u1);
    const hi = Math.max(u0, u1);
    if (u < lo - 1e-6 || u > hi + 1e-6) continue;
    const y = hi - lo < 1e-6 ? Math.max(y0, y1) : y0 + ((y1 - y0) * (u - u0)) / (u1 - u0);
    best = Math.max(best, y);
  }
  return best;
}

/** 2D normal of a profile segment (pointing up, or outward for a vertical step) */
function segNormal(u0: number, y0: number, u1: number, y1: number): [number, number] {
  const du = u1 - u0;
  const dy = y1 - y0;
  if (Math.abs(du) < 1e-6) return [Math.sign(u0) || 1, 0];
  let nu = -dy;
  let ny = du;
  if (ny < 0) {
    nu = -nu;
    ny = -ny;
  }
  const l = Math.hypot(nu, ny) || 1;
  return [nu / l, ny / l];
}

/** plain brick (the end walls and piers): no windows, no trim band at the top, the photo's brick colour */
function brickStyle(s: WallStyle | null, tint: number): WallStyle {
  if (!s) return s as unknown as WallStyle; // (collision-only pass)
  return { ...s, flags: s.flags | BFLAG.noWindows, fac: -1, mix: [255, 0, 0, 0], top: 1e4, tint: tint >= 0 ? tint : s.tint };
}

function meshWing(r: number[], s: WallStyle, geo: GeoBuilder | null, col: ColBuilder | null): void {
  const [, ax, az, bx, bz, w, yE, yR, bands, endA, endB, pierA, pierB, brick] = r as number[];
  const L = Math.hypot(bx! - ax!, bz! - az!);
  const t: [number, number] = [(bx! - ax!) / L, (bz! - az!) / L];
  const n: [number, number] = [-t[1], t[0]];
  const P = (s2: number, u: number, y: number) => V(ax! + t[0] * s2 + n[0] * u, y, az! + t[1] * s2 + n[1] * u);
  const prof = wingProfile(w!, yE!, yR!, Math.max(1, Math.round(bands!)));
  const s0 = 0;
  const s1 = L;
  const metal = KIND.roofMetal;
  if (geo) {
    for (let i = 0; i + 1 < prof.length; i++) {
      const [u0, y0] = prof[i]!;
      const [u1, y1] = prof[i + 1]!;
      const [nu, ny] = segNormal(u0, y0, u1, y1);
      const want = V(n[0] * nu, ny, n[1] * nu);
      geo.freeQuad(P(s0, u0, y0), P(s1, u0, y0), P(s1, u1, y1), P(s0, u1, y1), want, s, metal);
    }
    // an abutting end: close the profile (hidden inside the taller part, except where the roof
    // runs past it)
    for (const [sAt, endT, out] of [
      [s0, endA, -1],
      [s1, endB, 1],
    ] as const) {
      if (endT !== 0) continue;
      const yb = yE! - 0.05;
      for (let i = 0; i + 1 < prof.length; i++) {
        const [u0, y0] = prof[i]!;
        const [u1, y1] = prof[i + 1]!;
        geo.freeQuad(P(sAt, u0, yb), P(sAt, u1, yb), P(sAt, u1, y1), P(sAt, u0, y0), V(t[0] * out, 0, t[1] * out), s, metal);
      }
    }
    // the underside of the overhang on both sides
    for (const side of [1, -1]) {
      const yo = prof[0]![1];
      geo.freeQuad(P(s0, side * w!, yE! - 0.02), P(s1, side * w!, yE! - 0.02), P(s1, side * (w! + OVER), yo), P(s0, side * (w! + OVER), yo), V(0, -1, 0), s, metal);
    }
  }
  if (col) {
    for (let i = 0; i + 1 < prof.length; i++) {
      const [u0, y0] = prof[i]!;
      const [u1, y1] = prof[i + 1]!;
      const a = P(s0, u0, y0);
      const b = P(s1, u0, y0);
      const c = P(s1, u1, y1);
      const d = P(s0, u1, y1);
      col.tri(a, b, c);
      col.tri(a, c, d);
    }
  }
  // gable ends: brick end wall carried above the roof, and the pier at the ridge
  const bs = brickStyle(s, brick ?? -1);
  const gable = (sEnd: number, inward: number, pier: number) => {
    const T = 0.5;
    const top: [number, number][] = [];
    for (const [u, y] of prof) if (Math.abs(u) <= w! + 1e-6) top.push([u, y + 0.6]);
    top.unshift([w!, profileAt(prof, w!) + 0.6]);
    top.push([-w!, profileAt(prof, -w!) + 0.6]);
    // outline in the wall plane, u from -w to +w along the wall
    const outline: [number, number][] = [[-w!, yE! - 0.05], [w!, yE! - 0.05], ...top];
    // dedupe consecutive equal points
    const clean = outline.filter((p, i) => i === 0 || Math.hypot(p[0] - outline[i - 1]![0], p[1] - outline[i - 1]![1]) > 1e-4);
    // a face of the wall in its vertical plane, looking along `out` (+-t)
    const face = (sAt: number, out: [number, number]) => {
      const sgn = out[0] * t[0] + out[1] * t[1] > 0 ? 1 : -1; // facePoly looks along +-t as the wall runs along +-n
      const o = P(sAt, -sgn * w!, 0);
      const e = P(sAt, sgn * w!, 0);
      const pts = clean.map(([u, y]) => [sgn > 0 ? u + w! : w! - u, y] as [number, number]);
      geo!.facePoly(o.x, o.z, e.x, e.z, pts, [], bs, KIND.wall);
    };
    if (geo) {
      face(sEnd, [-t[0] * inward, -t[1] * inward]);
      face(sEnd + inward * T, [t[0] * inward, t[1] * inward]);
      // coping along the top, and the ends of the wall above the eave
      for (let i = 0; i + 1 < top.length; i++) {
        const [u0, y0] = top[i]!;
        const [u1, y1] = top[i + 1]!;
        const [nu, ny] = segNormal(u0, y0, u1, y1);
        geo.freeQuad(P(sEnd, u0, y0), P(sEnd + inward * T, u0, y0), P(sEnd + inward * T, u1, y1), P(sEnd, u1, y1), V(n[0] * nu, ny, n[1] * nu), bs, KIND.trim);
      }
      for (const side of [1, -1]) {
        const yt = profileAt(prof, side * w!) + 0.6;
        geo.freeQuad(P(sEnd, side * w!, yE!), P(sEnd + inward * T, side * w!, yE!), P(sEnd + inward * T, side * w!, yt), P(sEnd, side * w!, yt), V(n[0] * side, 0, n[1] * side), bs, KIND.wall);
      }
    }
    if (col) {
      const a = P(sEnd, -w!, 0);
      const b = P(sEnd, w!, 0);
      col.quad(a.x, a.z, b.x, b.z, yE!, yR! + 0.6);
    }
    // the pier at the ridge
    if (pier > yR! + 1) {
      const hw = 1.1;
      const d0 = sEnd - inward * 0.2;
      const d1 = sEnd + inward * 0.9;
      const y0 = yR! - 1;
      const c = [P(d0, -hw, 0), P(d0, hw, 0), P(d1, hw, 0), P(d1, -hw, 0)];
      const ring = c.map((v) => [v.x, v.z] as [number, number]);
      // make it counter-clockwise (positive area) so the walls face out
      let area = 0;
      for (let i = 0; i < 4; i++) area += ring[i]![0] * ring[(i + 1) % 4]![1] - ring[(i + 1) % 4]![0] * ring[i]![1];
      if (area < 0) ring.reverse();
      if (geo) {
        for (let i = 0; i < 4; i++) {
          const p = ring[i]!;
          const q = ring[(i + 1) % 4]!;
          geo.wall(p[0], p[1], q[0], q[1], y0, pier, bs, KIND.wall);
        }
        geo.cap([ring], pier, bs, true, KIND.trim);
      }
      if (col) {
        for (let i = 0; i < 4; i++) col.quad(ring[i]![0], ring[i]![1], ring[(i + 1) % 4]![0], ring[(i + 1) % 4]![1], y0, pier);
      }
    }
  };
  if (endA === 1) gable(0, 1, pierA!);
  if (endB === 1) gable(L, -1, pierB!);
}

function meshDrum(r: number[], s: WallStyle, geo: GeoBuilder | null, col: ColBuilder | null): void {
  const [, cx, cz, R, yE, rC, yC, rI, yI, bandsF] = r as number[];
  const bands = Math.max(1, Math.round(bandsF!));
  // radial profile, outside in: [r, y]
  const prof: [number, number][] = [];
  const run = (R! + OVER - rC!) / bands;
  const rise = Math.max(0.2, (yC! - yE! - STEP * (bands - 1)) / (bands - OVER / run));
  let y = yE! - (rise / run) * OVER;
  prof.push([R! + OVER, y]);
  for (let k = 0; k < bands; k++) {
    const rr = R! + OVER - (k + 1) * run;
    y += rise;
    prof.push([rr, y]);
    if (k < bands - 1) {
      y += STEP;
      prof.push([rr, y]);
    }
  }
  if (Math.abs(y - yC!) > 0.05) prof.push([rC!, yC!]);
  if (yI! < yC! - 0.3) prof.push([rI!, yI!]);
  const N = 64;
  const at = (k: number, rr: number, yy: number) => {
    const a = (k / N) * Math.PI * 2;
    return V(cx! + Math.cos(a) * rr, yy, cz! + Math.sin(a) * rr);
  };
  const metal = KIND.roofMetal;
  for (let k = 0; k < N; k++) {
    const am = ((k + 0.5) / N) * Math.PI * 2;
    const rx = Math.cos(am);
    const rz = Math.sin(am);
    for (let i = 0; i + 1 < prof.length; i++) {
      const [r0, y0] = prof[i]!;
      const [r1, y1] = prof[i + 1]!;
      // 2D normal in (r, y): up, or outward for a vertical step
      let nr: number;
      let ny: number;
      if (Math.abs(r1 - r0) < 1e-6) {
        nr = 1;
        ny = 0;
      } else {
        nr = y1 - y0;
        ny = r0 - r1;
        if (ny < 0) {
          nr = -nr;
          ny = -ny;
        }
      }
      const a = at(k, r0, y0);
      const b = at(k + 1, r0, y0);
      const c = at(k + 1, r1, y1);
      const d = at(k, r1, y1);
      if (geo) geo.freeQuad(a, b, c, d, V(rx * nr, ny, rz * nr), s, metal);
      if (col) {
        col.tri(a, b, c);
        col.tri(a, c, d);
      }
    }
    // the centre disc
    const [rl, yl] = prof[prof.length - 1]!;
    const a = at(k, rl, yl);
    const b = at(k + 1, rl, yl);
    const c = V(cx!, yl, cz!);
    if (geo) geo.freeTri(a, b, c, s, metal, true);
    if (col) col.tri(a, b, c);
    // underside of the overhang
    if (geo) geo.freeQuad(at(k, R!, yE! - 0.02), at(k + 1, R!, yE! - 0.02), at(k + 1, R! + OVER, prof[0]![1]), at(k, R! + OVER, prof[0]![1]), V(0, -1, 0), s, metal);
  }
}

function meshDrum3(r: number[], s: WallStyle, geo: GeoBuilder | null, col: ColBuilder | null): void {
  const [, cx, cz, R, yE, rail, rI, yI, nF] = r as number[];
  const n = Math.round(nF!);
  const prof: [number, number][] = [[R!, yE!]];
  for (let i = 0; i < n; i++) prof.push([r[9 + i * 2]!, r[10 + i * 2]!]);
  const [rC, yC] = prof[prof.length - 1]!;
  if (yI! < yC - 0.3) prof.push([rI!, yI!]);
  const N = 72;
  const at = (k: number, rr: number, yy: number) => {
    const a = (k / N) * Math.PI * 2;
    return V(cx! + Math.cos(a) * rr, yy, cz! + Math.sin(a) * rr);
  };
  const metal = KIND.roofMetal;
  for (let k = 0; k < N; k++) {
    const am = ((k + 0.5) / N) * Math.PI * 2;
    const rx = Math.cos(am);
    const rz = Math.sin(am);
    for (let i = 0; i + 1 < prof.length; i++) {
      const [r0, y0] = prof[i]!;
      const [r1, y1] = prof[i + 1]!;
      if (Math.abs(r1 - r0) < 1e-6 && Math.abs(y1 - y0) < 1e-6) continue;
      const [nr, ny] = segNormal(r0, y0, r1, y1);
      const a = at(k, r0, y0);
      const b = at(k + 1, r0, y0);
      const c = at(k + 1, r1, y1);
      const d = at(k, r1, y1);
      // the ledge is roofing felt (a flat roof), the bands and risers metal
      const kind = i === 0 && Math.abs(y1 - y0) < 0.05 ? KIND.roof : metal;
      if (geo) geo.freeQuad(a, b, c, d, V(rx * nr, ny, rz * nr), s, kind);
      if (col) {
        col.tri(a, b, c);
        col.tri(a, c, d);
      }
    }
    const [rl, yl] = prof[prof.length - 1]!;
    const a = at(k, rl, yl);
    const b = at(k + 1, rl, yl);
    const c = V(cx!, yl, cz!);
    if (geo) geo.freeTri(a, b, c, s, KIND.roof, true);
    if (col) col.tri(a, b, c);
    // the railing round the ledge: a top rail and a post every other segment (~2 m)
    if (geo && rail! > 0) {
      const rr = R! - 0.12;
      const y0 = yE! + rail! - 0.06;
      const y1 = yE! + rail!;
      const out = V(rx, 0, rz);
      geo.freeQuad(at(k, rr, y0), at(k + 1, rr, y0), at(k + 1, rr, y1), at(k, rr, y1), out, s, KIND.trim);
      geo.freeQuad(at(k, rr, y0), at(k + 1, rr, y0), at(k + 1, rr, y1), at(k, rr, y1), out.clone().negate(), s, KIND.trim);
      geo.freeQuad(at(k, rr, yE! + rail! * 0.5 - 0.03), at(k + 1, rr, yE! + rail! * 0.5 - 0.03), at(k + 1, rr, yE! + rail! * 0.5), at(k, rr, yE! + rail! * 0.5), out, s, KIND.trim);
      if (k % 2 === 0) {
        const w = 0.05 / rr;
        const a0 = (k / N) * Math.PI * 2;
        const p = (da: number, dr: number, yy: number) => V(cx! + Math.cos(a0 + da) * (rr + dr), yy, cz! + Math.sin(a0 + da) * (rr + dr));
        geo.freeQuad(p(-w, 0.05, yE!), p(w, 0.05, yE!), p(w, 0.05, y1), p(-w, 0.05, y1), out, s, KIND.trim);
        geo.freeQuad(p(-w, -0.05, yE!), p(-w, 0.05, yE!), p(-w, 0.05, y1), p(-w, -0.05, y1), V(-rz, 0, rx), s, KIND.trim);
        geo.freeQuad(p(w, -0.05, yE!), p(w, 0.05, yE!), p(w, 0.05, y1), p(w, -0.05, y1), V(rz, 0, -rx), s, KIND.trim);
      }
    }
  }
}

/** Draw a part's real roofs (meta.roofs) into the building mesh and collision. */
export function meshRoofs(roofs: number[][], style: WallStyle, geo: GeoBuilder | null, col: ColBuilder | null): void {
  for (const r of roofs) {
    if (r[0] === 1) meshWing(r, style, geo, col);
    else if (r[0] === 2) meshDrum(r, style, geo, col);
    else if (r[0] === 3) meshDrum3(r, style, geo, col);
  }
}
