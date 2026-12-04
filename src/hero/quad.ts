// The Quadrangle, from the build's reading of OSM and the LiDAR (scripts/lib/quad.ts, data/quad.json):
// every house walled up to its own eave and roofed on its own (slate, pitched to a ridge or sloped
// up to a flat top, by what the LiDAR says), with shaped gables on the wing ends, wall dormers,
// party chimneys and a stone cornice; the passages OSM maps through it, open to walk through (the
// floor is the ground, so they ramp where it does); the War Memorial Tower over the Fisher
// Hassenfeld Gate and Provost Tower; the Junior Balcony, McClelland Hall's roof, a terrace with a
// balustrade over the Lower Quad.
//
// Heights in the data are world y; here everything is local (world - ctx.base: the chunk lifts it).
import * as THREE from 'three';
import type { QuadHouse, QuadPassage } from '../../shared/format';
import { face, ledge } from '../world/buildingDetail';
import { KIND, type WallStyle } from '../world/GeoBuilder';
import { rawHeightAt } from '../world/terrain';
import { battlements, bays, dormer, dressOpening, frame, openWall, outline, solid, type Dress, type Frame, type Opening } from './arch';
import { heroHints, registerHero } from './index';
import { COL, ringsOf, simplifyRing, style } from './kit';
import { quadLegacy } from './landmarks';
import { memorialTower } from './photoLandmarks';
import type { HeroContext } from './types';
import { bestInset, segDist, simplifyRuns } from './quadRoof';

type P2 = [number, number];
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const LIME = [0.8, 0.77, 0.69];
const SLATE = [0.29, 0.31, 0.35];
const SLATE_D = [0.23, 0.25, 0.28];
const CHIMNEY = [0.42, 0.21, 0.16];
const FLAGS = [0.56, 0.54, 0.5];
const DECK = [0.62, 0.6, 0.56];
const TAR = [0.32, 0.31, 0.3];
const DRESS: Dress = { reveal: LIME, trim: LIME, frame: [0.9, 0.89, 0.85] };
/** the Memorial Tower's model (photoLandmarks.ts) is drawn to this parapet height over its gate */
const MEMORIAL_TOP = 24.2;

registerHero('quad', (ctx) => {
  const Q = heroHints.quad;
  if (!Q) {
    quadLegacy(ctx);
    return;
  }
  const B = ctx.base;
  const gl = (x: number, z: number) => rawHeightAt(x, z) - B;
  const part = ctx.parts[0]!;
  const s0: WallStyle = { ...style(ctx, part, 'collegiate', 3.2, 0), fac: part.fac };
  const outer = ringsOf(ctx)[0]!;
  const houses = Q.houses;

  // the Memorial Tower's model scaled to its real height over the gate
  const memPass = Q.passages.find((p) => p.tower === 'memorial');
  const memHouse = houses.find((h) => h.tower === 'memorial');
  let memK = 1;
  let memGate: P2 | null = null;
  if (memPass && memHouse?.top) {
    const da = Math.min(...outer.map((_, i) => segDist(memPass.a, outer[i]!, outer[(i + 1) % outer.length]!)));
    const db = Math.min(...outer.map((_, i) => segDist(memPass.b, outer[i]!, outer[(i + 1) % outer.length]!)));
    memGate = da <= db ? memPass.a : memPass.b;
    memK = Math.max(0.7, Math.min(1.4, (memHouse.top - B - gl(memGate[0], memGate[1])) / MEMORIAL_TOP));
  }
  const passH = (p: QuadPassage) => (p.tower === 'memorial' ? p.h * memK : p.h);

  // gates on an edge: where a passage meets it, as wide along the wall as the passage is across
  const gatesOn = (a: P2, b: P2, f: Frame): { op: Opening; half: number }[] => {
    const out: { op: Opening; half: number }[] = [];
    for (const p of Q.passages)
      for (const e of [p.a, p.b]) {
        if (segDist(e, a, b) > 0.35) continue;
        const u = (e[0] - f.ax) * f.tx + (e[1] - f.az) * f.tz;
        const dx = p.b[0] - p.a[0];
        const dz = p.b[1] - p.a[1];
        const dl = Math.hypot(dx, dz) || 1;
        const sin = Math.abs((dx / dl) * f.tz - (dz / dl) * f.tx);
        const w = Math.min(p.w * 1.6, p.w / Math.max(0.3, sin));
        const h = passH(p);
        out.push({ op: { u, y: gl(e[0], e[1]) - 0.05, w, h, shape: p.tower === 'memorial' ? 'round' : 'tudor', kind: 'void', depth: 0.45, hood: true }, half: w / 2 });
      }
    return out;
  };

  // A party wall with a much lower neighbour is a facade above it (Bodine and Morris over the
  // Junior Balcony, Provost Tower over its wings): local y it starts at, or null.
  const over = (h: QuadHouse, nb: number): number | null => {
    if (nb < 0) return null;
    const o = houses[nb]!;
    return h.eave - o.eave > 2.5 ? o.eave - 0.2 - B : null;
  };
  const solidFace: WallStyle = { ...solid(s0), fac: -1, tint: 0x86412f };

  // ---- walls: every outside edge, from below the ground up to the house's eave (a parapet on flat roofs)
  const wallTop = (h: QuadHouse) => h.eave - B + (h.roof === 0 && h !== houses[Q.balcony?.house ?? -1] ? 0.9 : 0);
  houses.forEach((h) => {
    h.rings.forEach((r, ri) => {
      for (let i = 0; i < r.length; i++) {
        const nb = h.nb[ri]![i]!;
        const above = over(h, nb);
        if (nb !== -1 && above === null) continue;
        const a = r[i]!;
        const b = r[(i + 1) % r.length]!;
        const f = frame(a, b);
        if (f.len < 0.05) continue;
        const top = wallTop(h);
        let gmin = Infinity;
        const n = Math.max(1, Math.ceil(f.len / 2));
        for (let k = 0; k <= n; k++) gmin = Math.min(gmin, gl(a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n));
        const y0 = above ?? Math.min(0, gmin) - 0.6;
        const gnd = above ?? Math.max(gl(a[0], a[1]), gl(b[0], b[1]));
        const gates = above === null ? gatesOn(a, b, f) : [];
        // gates that fit go in as arched openings; one at the end of an edge (a jog) is cut out
        const fits = gates.filter((g) => g.op.u - g.half > 0.25 && g.op.u + g.half < f.len - 0.25);
        const cuts = gates
          .filter((g) => !fits.includes(g))
          .map((g) => [Math.max(0, g.op.u - g.half), Math.min(f.len, g.op.u + g.half), g.op.y + g.op.h] as const)
          .filter((c) => c[1] - c[0] > 0.02);
        const P = (uu: number): P2 => [f.ax + f.tx * uu, f.az + f.tz * uu];
        const piece = (u0: number, u1: number, yb: number) => {
          if (u1 - u0 < 0.02 || top - yb < 0.05) return;
          const g0 = ctx.geo.gnd.length;
          const ops = fits.filter((g) => g.op.u > u0 && g.op.u < u1).map((g) => ({ ...g.op, u: g.op.u - u0 }));
          openWall(ctx, frame(P(u0), P(u1)), yb, top, { ...s0, top }, ops, DRESS);
          for (let k = g0; k < ctx.geo.gnd.length; k++) ctx.geo.gnd[k] = gnd;
        };
        let u = 0;
        for (const [c0, c1, cy] of cuts.sort((x, y) => x[0] - y[0])) {
          piece(u, c0, y0);
          piece(c0, c1, cy);
          u = Math.max(u, c1);
          // a stone frame round the opening: lintel, and jambs where the edge has room
          ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, Math.max(0, c0 - 0.3), Math.min(f.len, c1 + 0.3), cy, cy + 0.4, 0.12, LIME);
          const gy = cy - 3.6;
          if (c0 > 0.3) ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, c0 - 0.3, c0, gy - 0.3, cy, 0.1, LIME);
          if (c1 < f.len - 0.3) ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, c1, c1 + 0.3, gy - 0.3, cy, 0.1, LIME);
        }
        piece(u, f.len, y0);
        // collision, open at the gates
        const holes = gates.map((g) => [g.op.u - g.half, g.op.u + g.half, g.op.y + g.op.h + 0.1] as const).sort((x, y) => x[0] - y[0]);
        u = 0;
        for (const [c0, c1, cy] of holes) {
          const lo = Math.max(u, c0);
          const hi = Math.min(f.len, c1);
          if (lo > u) ctx.col.quad(...P(u), ...P(lo), y0, top);
          if (hi > lo) ctx.col.quad(...P(lo), ...P(hi), cy, top);
          u = Math.max(u, hi);
        }
        if (u < f.len) ctx.col.quad(...P(u), ...P(f.len), y0, top);
        // stone cornice under the eave
        if (h.roof !== 0) ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, 0, f.len, top - 0.32, top, 0.2, LIME, 7);
      }
    });
  });

  // ---- roofs
  houses.forEach((h, k) => {
    const eY = h.eave - B;
    const rY = Math.max(h.ridge - B, eY);
    h.rings.forEach((r0, ri) => {
      const nb0 = h.nb[ri]!;
      if (h.roof === 0) {
        const r = r0;
        const nb = nb0;
        const n = r.length;
        ctx.lit.cap(r, eY, k === Q.balcony?.house ? DECK : TAR);
        ctx.col.cap([r], eY);
        // parapet coping
        for (let i = 0; i < n; i++) {
          if ((nb[i] !== -1 && over(h, nb[i]!) === null) || k === Q.balcony?.house) continue;
          const f = frame(r[i]!, r[(i + 1) % n]!);
          ledge(ctx.lit, f.ax, f.az, f.tx, f.tz, f.nx, f.nz, -0.1, f.len + 0.1, eY + 0.9, eY + 1.05, 0.08, LIME);
        }
        return;
      }
      // the roof sits on the outline simplified to a metre (the walls' little jogs would stop the
      // slopes short); a lid at the eave under it covers any gap at a jog
      ctx.lit.cap(r0, eY - 0.03, SLATE_D);
      const { r, lab: nb } = simplifyRuns(r0, nb0, 1.0);
      const n = r.length;
      const t = r.map((a, i) => {
        const b = r[(i + 1) % n]!;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [(b[0] - a[0]) / l, (b[1] - a[1]) / l, l] as const;
      });
      // gable ends: a short outside edge square to the walls either side of it (pitched roofs)
      const gable = r.map((_, i) => {
        if (h.roof !== 1 || nb[i] !== -1) return false;
        const [tx, tz, l] = t[i]!;
        const p = t[(i - 1 + n) % n]!;
        const q = t[(i + 1) % n]!;
        return l >= 5 && l <= 16 && Math.abs(p[0] * tx + p[1] * tz) < 0.35 && Math.abs(q[0] * tx + q[1] * tz) < 0.35 && p[2] > 4 && q[2] > 4;
      });
      const w = r.map((_, i) => ((nb[i] === -1 && !gable[i]) || over(h, nb[i]!) !== null ? 1 : 0));
      const { d, q } = bestInset(r, w, h.roof === 1 ? 7.5 : 2.6);
      if (d < 0.3 || rY - eY < 0.3) {
        ctx.col.cap([r0], eY);
        return;
      }
      const rise = rY - eY;
      for (let i = 0; i < n; i++) {
        const a = r[i]!;
        const b = r[(i + 1) % n]!;
        const a2 = q[i]!;
        const b2 = q[(i + 1) % n]!;
        if (w[i]) {
          const A = V(a[0], eY, a[1]);
          const Bv = V(b[0], eY, b[1]);
          const B2 = V(b2[0], rY, b2[1]);
          const A2 = V(a2[0], rY, a2[1]);
          const nrm = new THREE.Vector3().subVectors(Bv, A).cross(new THREE.Vector3().subVectors(B2, A));
          if (nrm.y < 0) nrm.negate();
          face(ctx.lit, A, Bv, B2, A2, nrm, (i + k) % 3 ? SLATE : SLATE_D);
          ctx.col.tri(A, Bv, B2);
          ctx.col.tri(A, B2, A2);
          continue;
        }
        // a vertical face up to the ridge: a party wall where it shows over the neighbour, or a gable end
        const f = frame(a, b);
        const ua = (a2[0] - a[0]) * f.tx + (a2[1] - a[1]) * f.tz;
        const ub = (b2[0] - a[0]) * f.tx + (b2[1] - a[1]) * f.tz;
        if (gable[i]) {
          shapedGable(ctx, f, eY, rY, ua, ub, s0);
          continue;
        }
        const o = nb[i]! >= 0 ? houses[nb[i]!]! : null;
        if (o && Math.abs(o.ridge - h.ridge) < 0.3 && Math.abs(o.eave - h.eave) < 0.3) continue;
        const low = o ? Math.min(eY, o.eave - B) - 0.2 : eY;
        ctx.geo.facePoly(f.ax, f.az, b[0], b[1], [[0, low], [f.len, low], [f.len, eY], [ub, rY], [ua, rY], [0, eY]], [], { ...solidFace, top: rY }, KIND.wall);
        // a chimney stack on the party wall (one per pair, on the taller side)
        if (o && f.len > 4 && h.roof === 1 && (h.ridge > o.ridge + 0.3 || (Math.abs(h.ridge - o.ridge) <= 0.3 && k < nb[i]!))) {
          const cx = (a2[0] + b2[0]) / 2 - f.nx * 0.45;
          const cz = (a2[1] + b2[1]) / 2 - f.nz * 0.45;
          const rot = -Math.atan2(f.tz, f.tx);
          ctx.lit.box(cx - 1.1, rY - 1.5, cz - 0.42, cx + 1.1, rY + 1.7, cz + 0.42, CHIMNEY, 0, rot, cx, cz);
          ctx.lit.box(cx - 1.18, rY + 1.7, cz - 0.48, cx + 1.18, rY + 1.84, cz + 0.48, [0.6, 0.57, 0.52], 0, rot, cx, cz);
          for (const s of [-0.7, 0, 0.7]) ctx.lit.cylinder(cx + f.tx * s, cz + f.tz * s, 0.13, 0.11, rY + 1.85, rY + 2.25, 6, [0.55, 0.3, 0.22]);
        }
      }
      ctx.lit.cap(q, rY, SLATE_D);
      ctx.col.cap([q], rY);
      // wall dormers along the long slopes
      if (d >= 2 && rise >= 1.6)
        for (let i = 0; i < n; i++) {
          if (!w[i] || t[i]![2] < 6) continue;
          const f = frame(r[i]!, r[(i + 1) % n]!);
          const gates = gatesOn(r[i]!, r[(i + 1) % n]!, f);
          const y = eY - 0.15;
          const hh = 1.9;
          const gb = 0.75;
          const depth = Math.max(0.6, Math.min(d - 0.2, ((y + hh + gb - eY) * d) / rise - 0.12 + 0.25));
          for (const u of bays(f.len, 5.4, 1.8)) {
            if (gates.some((g) => Math.abs(g.op.u - u) < g.half + 1.6)) continue;
            dormer(ctx, f, u, y, 1.8, hh, gb, 0.12, depth, { u, y, w: 1.15, h: 1.25, shape: 'rect', lights: 2, transom: 0.62, surround: true, sill: true }, [0.5, 0.26, 0.2], SLATE, DRESS);
          }
        }
    });
  });

  // ---- the passages: stone-lined, lit, floored with flags; the floor is the ground
  for (const p of Q.passages) {
    const hgt = passH(p);
    const dx = p.b[0] - p.a[0];
    const dz = p.b[1] - p.a[1];
    const L = Math.hypot(dx, dz);
    if (L < 0.5) continue;
    const tx = dx / L;
    const tz = dz / L;
    const hw = p.w / 2;
    const n = Math.max(1, Math.ceil(L / 1.5));
    for (let i = 0; i < n; i++) {
      const s0_ = (i / n) * L - (i === 0 ? 0.3 : 0);
      const s1 = ((i + 1) / n) * L + (i === n - 1 ? 0.3 : 0);
      const P0: P2 = [p.a[0] + tx * s0_, p.a[1] + tz * s0_];
      const P1: P2 = [p.a[0] + tx * s1, p.a[1] + tz * s1];
      const g0 = gl(...P0);
      const g1 = gl(...P1);
      for (const sd of [-1, 1]) {
        const ox = -tz * hw * sd;
        const oz = tx * hw * sd;
        const A = V(P0[0] + ox, g0 - 0.3, P0[1] + oz);
        const Bv = V(P1[0] + ox, g1 - 0.3, P1[1] + oz);
        const C = V(P1[0] + ox, g1 + hgt, P1[1] + oz);
        const D = V(P0[0] + ox, g0 + hgt, P0[1] + oz);
        face(ctx.lit, A, Bv, C, D, V(tz * sd, 0, -tx * sd), i % 2 ? COL.stoneDark : [0.6, 0.57, 0.5]);
        ctx.col.tri(A, Bv, C);
        ctx.col.tri(A, C, D);
      }
      const c = (s: P2, sd: number, y: number) => V(s[0] - tz * hw * sd, y, s[1] + tx * hw * sd);
      face(ctx.lit, c(P0, -1, g0 + hgt), c(P1, -1, g1 + hgt), c(P1, 1, g1 + hgt), c(P0, 1, g0 + hgt), DOWN, COL.stoneDark);
      ctx.col.tri(c(P0, -1, g0 + hgt), c(P1, -1, g1 + hgt), c(P1, 1, g1 + hgt));
      ctx.col.tri(c(P0, -1, g0 + hgt), c(P1, 1, g1 + hgt), c(P0, 1, g0 + hgt));
      face(ctx.lit, c(P0, -1, g0 + 0.05), c(P1, -1, g1 + 0.05), c(P1, 1, g1 + 0.05), c(P0, 1, g0 + 0.05), UP, FLAGS);
    }
    // a lantern hanging in the middle
    const m: P2 = [(p.a[0] + p.b[0]) / 2, (p.a[1] + p.b[1]) / 2];
    const gm = gl(...m) + hgt;
    ctx.lit.box(m[0] - 0.02, gm - 0.5, m[1] - 0.02, m[0] + 0.02, gm, m[1] + 0.02, COL.iron);
    ctx.lit.box(m[0] - 0.16, gm - 0.85, m[1] - 0.16, m[0] + 0.16, gm - 0.5, m[1] + 0.16, [1, 0.85, 0.6], 1);
  }

  // ---- the gate towers
  if (memPass && memGate) {
    const g = gl(memGate[0], memGate[1]);
    const gp = ctx.geo.pos.length;
    const lp = ctx.lit.pos.length;
    const cp = ctx.col.pos.length;
    // on the frontage simplified past its little jogs (the gate sits at one), or the tower turns sideways
    memorialTower(ctx, simplifyRing(outer, 4, 0.15), memGate, s0);
    const remap = (a: number[], from: number) => {
      for (let i = from + 1; i < a.length; i += 3) a[i] = g + memK * a[i]!;
    };
    remap(ctx.geo.pos, gp);
    remap(ctx.lit.pos, lp);
    remap(ctx.col.pos, cp);
  }
  const prov = houses.find((h) => h.tower === 'provost');
  if (prov) {
    // Provost Tower: crenellated (on its outline smoothed past the jogs)
    const y = prov.eave - B;
    for (const r of prov.rings) battlements(ctx.lit, simplifyRing(r, 1.2, 0.12), y + 0.9, 1.1, 0.75, LIME);
  }

  // ---- the Junior Balcony: a balustrade round its open sides, steps up onto it at the gaps
  if (Q.balcony) {
    const h = houses[Q.balcony.house]!;
    const top = h.eave - B;
    const gaps = Q.balcony.gaps;
    h.rings.forEach((r, ri) => {
      for (let i = 0; i < r.length; i++) {
        if (h.nb[ri]![i] !== -1) continue;
        const a = r[i]!;
        const b = r[(i + 1) % r.length]!;
        const f = frame(a, b);
        const fi = { ...f, ax: f.ax - f.nx * 0.25, az: f.az - f.nz * 0.25 };
        // gaps on this edge (2.4 m wide)
        const cut = gaps.filter((gp) => segDist(gp, a, b) < 1.5).map((gp) => (gp[0] - f.ax) * f.tx + (gp[1] - f.az) * f.tz);
        const runs: [number, number][] = [];
        let u = 0.15;
        for (const c of cut.sort((x, y) => x - y)) {
          if (c - 1.2 > u) runs.push([u, c - 1.2]);
          u = c + 1.2;
        }
        if (u < f.len - 0.15) runs.push([u, f.len - 0.15]);
        for (const [u0, u1] of runs) {
          // plinth, balusters, rail
          ledge(ctx.lit, fi.ax, fi.az, f.tx, f.tz, f.nx, f.nz, u0, u1, top, top + 0.16, 0.2, LIME);
          const nb = Math.max(1, Math.floor((u1 - u0) / 0.32));
          for (let k = 0; k <= nb; k++) {
            const uu = u0 + ((u1 - u0) * k) / nb;
            ledge(ctx.lit, fi.ax + f.nx * 0.05, fi.az + f.nz * 0.05, f.tx, f.tz, f.nx, f.nz, uu - 0.06, uu + 0.06, top + 0.16, top + 0.82, 0.1, LIME, 9);
          }
          ledge(ctx.lit, fi.ax - f.nx * 0.02, fi.az - f.nz * 0.02, f.tx, f.tz, f.nx, f.nz, u0 - 0.05, u1 + 0.05, top + 0.82, top + 0.98, 0.24, LIME);
          const A: P2 = [fi.ax + f.tx * u0, fi.az + f.tz * u0];
          const Bp: P2 = [fi.ax + f.tx * u1, fi.az + f.tz * u1];
          ctx.col.quad(A[0], A[1], Bp[0], Bp[1], top, top + 1.0);
        }
        // up from the landing: two treads and a ramp you can walk
        for (const c of cut) {
          const P = (uu: number, o: number): P2 => [f.ax + f.tx * uu + f.nx * o, f.az + f.tz * uu + f.nz * o];
          const [gx, gz] = P(c, 1.4);
          const yl = Math.min(top - 0.05, gl(gx, gz));
          const rise = top - yl;
          if (rise < 0.06) continue;
          for (let st = 0; st < 2; st++) {
            const o0 = 0.9 - st * 0.45;
            ctx.lit.prism([P(c - 1.15, 0), P(c + 1.15, 0), P(c + 1.15, o0), P(c - 1.15, o0)], yl - 0.3, yl + (rise * (st + 1)) / 2, [0.7, 0.67, 0.6]);
          }
          const r0 = P(c - 1.15, 1.2);
          const r1 = P(c + 1.15, 1.2);
          const r2 = P(c + 1.15, 0);
          const r3 = P(c - 1.15, 0);
          ctx.col.tri(V(r0[0], yl, r0[1]), V(r1[0], yl, r1[1]), V(r2[0], top, r2[1]));
          ctx.col.tri(V(r0[0], yl, r0[1]), V(r2[0], top, r2[1]), V(r3[0], top, r3[1]));
        }
      }
    });
  }
});

/**
 * A Jacobean shaped gable on a wing end: the wall carried up past the roof in three stepped
 * tiers with curved shoulders, stone-coped, a finial on top, an attic window in it.
 */
function shapedGable(ctx: HeroContext, f: Frame, eY: number, rY: number, ua: number, ub: number, s0: WallStyle): void {
  const L = f.len;
  const uc = (ua + ub) / 2;
  const rake = (u: number) => eY + (rY - eY) * Math.max(0, 1 - Math.abs(u - uc) / Math.max(0.5, u < uc ? uc : L - uc));
  const pts: [number, number][] = [[0, eY - 0.3], [L, eY - 0.3]];
  // right half, from the eave up to the top (mirrored for the left)
  const half = (side: 1 | -1): [number, number][] => {
    const out: [number, number][] = [];
    const span = side > 0 ? L - uc : uc;
    const at = (frac: number) => (side > 0 ? L - frac * span : frac * span);
    const tiers = [0.34, 0.68, 0.9];
    let y = eY + 0.55;
    out.push([at(0), y]);
    for (let k = 0; k < tiers.length; k++) {
      const fr = tiers[k]!;
      const next = k === tiers.length - 1 ? rY + 0.7 : rake(at(tiers[k + 1]!)) + 0.5;
      const r = Math.min(0.5, span * 0.08);
      out.push([at(fr - r / span), y]);
      // convex quarter round up to the next tier
      for (let s = 1; s <= 4; s++) {
        const a = (s / 4) * (Math.PI / 2);
        out.push([at(fr - (r / span) * Math.cos(a)), y + (next - y) * Math.sin(a)]);
      }
      y = next;
    }
    out.push([at(1), y]);
    return out;
  };
  const right = half(1);
  const left = half(-1).reverse();
  const outer: [number, number][] = [...pts, ...right.slice(0, -1), ...left.slice(1)];
  // attic window
  const win: Opening = { u: uc, y: eY + 0.7, w: 1.2, h: Math.min(1.6, (rY - eY) * 0.45), shape: 'rect', lights: 2, transom: 0.62, surround: true, sill: true };
  const b: [number, number] = [f.ax + f.tx * L, f.az + f.tz * L];
  ctx.geo.facePoly(f.ax, f.az, b[0], b[1], outer, rY - eY > 2.4 ? [outline(win)] : [], { ...solid(s0), fac: -1, tint: 0x86412f, top: rY + 1 }, KIND.wall);
  if (rY - eY > 2.4) dressOpening(ctx.lit, f, win, DRESS);
  // coping on the tiers' level tops, the finial, the kneelers
  for (const side of [right, left]) {
    for (let k = 1; k < side.length; k++) {
      const p = side[k - 1]!;
      const q = side[k]!;
      if (Math.abs(p[1] - q[1]) > 1e-3) continue;
      const u0 = Math.min(p[0], q[0]);
      const u1 = Math.max(p[0], q[0]);
      ledge(ctx.lit, f.ax - f.nx * 0.35, f.az - f.nz * 0.35, f.tx, f.tz, f.nx, f.nz, u0 - 0.06, u1 + 0.06, p[1] - 0.02, p[1] + 0.14, 0.47, LIME);
    }
  }
  const top = right[right.length - 1]![1];
  const cx = f.ax + f.tx * uc - f.nx * 0.12;
  const cz = f.az + f.tz * uc - f.nz * 0.12;
  ctx.lit.box(cx - 0.18, top, cz - 0.18, cx + 0.18, top + 0.55, cz + 0.18, LIME);
  ctx.lit.cylinder(cx, cz, 0.12, 0.02, top + 0.55, top + 0.95, 6, LIME);
}
