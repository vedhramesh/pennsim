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
const DRESS: Dress = { reveal: LIME, trim: LIME, frame: [0.9, 0.89, 0.85], door: [0.42, 0.26, 0.14] };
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
  // A passage cuts every outside wall in its way near either end: the strip as wide as the passage
  // from 1.6 m outside each mouth to 1.6 m in. (Its ends often sit on little jogs, or where two
  // houses meet, so a wall end a metre off the OSM point can still stand in the doorway.)
  const axisOf = (p: QuadPassage) => {
    const L = Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]) || 1;
    return { L, t: [(p.b[0] - p.a[0]) / L, (p.b[1] - p.a[1]) / L] as P2 };
  };
  /** the part of wall a->b (metres along it) inside passage p's strip at the mouth at s = ms, or null */
  const stripClip = (p: QuadPassage, ms: number, a: P2, b: P2): [number, number] | null => {
    const { t } = axisOf(p);
    const hw = p.w / 2;
    // a's and b's coordinates along the passage (s, from p.a) and across it (lat, + to the left)
    const S = (q: P2) => (q[0] - p.a[0]) * t[0] + (q[1] - p.a[1]) * t[1];
    const Lt = (q: P2) => (q[0] - p.a[0]) * -t[1] + (q[1] - p.a[1]) * t[0];
    let k0 = 0;
    let k1 = 1;
    for (const [v0, v1, lo, hi] of [
      [S(a), S(b), ms - 1.6, ms + 1.6],
      [Lt(a), Lt(b), -hw, hw],
    ] as const) {
      const dv = v1 - v0;
      if (Math.abs(dv) < 1e-9) {
        if (v0 < lo || v0 > hi) return null;
        continue;
      }
      let ka = (lo - v0) / dv;
      let kb = (hi - v0) / dv;
      if (ka > kb) [ka, kb] = [kb, ka];
      k0 = Math.max(k0, ka);
      k1 = Math.min(k1, kb);
      if (k1 - k0 <= 0) return null;
    }
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return len * (k1 - k0) < 0.05 ? null : [k0 * len, k1 * len];
  };
  const gatesOn = (a: P2, b: P2, f: Frame): { op: Opening; half: number }[] => {
    const out: { op: Opening; half: number }[] = [];
    for (const p of Q.passages)
      for (const ms of [0, axisOf(p).L]) {
        const c = stripClip(p, ms, a, b);
        if (!c) continue;
        const u = (c[0] + c[1]) / 2;
        const w = c[1] - c[0];
        const g = gl(f.ax + f.tx * u, f.az + f.tz * u);
        out.push({ op: { u, y: g - 0.05, w, h: passH(p), shape: p.tower === 'memorial' ? 'round' : 'tudor', kind: 'void', depth: 0.45, hood: true }, half: w / 2 });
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

  // ---- each house's door: on its longest wall onto a courtyard, a round-headed oak door in a stone
  // surround with a lantern either side (Vedh's photo of a walk in the Quad shows them; which wall
  // each house's door is on is a guess)
  const courts = ringsOf(ctx).slice(1);
  const inCourt = (p: P2) => courts.some((c) => {
    let inside = false;
    for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
      const [xi, zi] = c[i]!;
      const [xj, zj] = c[j]!;
      if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  });
  const doorAt = new Map<string, Opening>();
  houses.forEach((h, k) => {
    if (h.roof === 0 && h.eave - B < 6) return; // the balcony
    let best: { key: string; f: Frame; a: P2; b: P2 } | null = null;
    h.rings.forEach((r, ri) =>
      r.forEach((a, i) => {
        if (h.nb[ri]![i] !== -1) return;
        const b = r[(i + 1) % r.length]!;
        const f = frame(a, b);
        if (f.len < 6 || (best && best.f.len >= f.len)) return;
        if (!inCourt([(a[0] + b[0]) / 2 + f.nx * 1.5, (a[1] + b[1]) / 2 + f.nz * 1.5])) return;
        best = { key: `${k}:${ri}:${i}`, f, a, b };
      }),
    );
    if (!best) return;
    const { key, f, a, b } = best as { key: string; f: Frame; a: P2; b: P2 };
    const gates = gatesOn(a, b, f);
    const u = [f.len / 2, f.len / 3, (2 * f.len) / 3].find((uu) => gates.every((g) => Math.abs(g.op.u - uu) > g.half + 2.2) && uu > 1.6 && uu < f.len - 1.6);
    if (u === undefined) return;
    const g = gl(f.ax + f.tx * u, f.az + f.tz * u);
    doorAt.set(key, { u, y: g - 0.02, w: 1.45, h: 2.75, shape: 'round', kind: 'door', depth: 0.3, surround: true, hood: true });
    // lanterns on iron brackets either side
    for (const sd of [-1, 1]) {
      const x = f.ax + f.tx * (u + sd * 1.25) + f.nx * 0.22;
      const z = f.az + f.tz * (u + sd * 1.25) + f.nz * 0.22;
      const y = g + 2.55;
      ctx.lit.box(x - f.nx * 0.2 - 0.03, y + 0.32, z - f.nz * 0.2 - 0.03, x + 0.03, y + 0.36, z + 0.03, COL.iron);
      ctx.lit.box(x - 0.13, y - 0.18, z - 0.13, x + 0.13, y + 0.3, z + 0.13, [1, 0.84, 0.55], 1);
      ctx.lit.box(x - 0.16, y + 0.3, z - 0.16, x + 0.16, y + 0.38, z + 0.16, COL.iron);
    }
  });

  // ---- walls: every outside edge, from below the ground up to the house's eave (a parapet on flat roofs)
  const wallTop = (h: QuadHouse) => h.eave - B + (h.roof === 0 && h !== houses[Q.balcony?.house ?? -1] ? 0.9 : 0);
  houses.forEach((h, hk) => {
    h.rings.forEach((r, ri) => {
      for (let i = 0; i < r.length; i++) {
        const nb = h.nb[ri]![i]!;
        const above = over(h, nb);
        const door = doorAt.get(`${hk}:${ri}:${i}`);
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
        if (door) fits.push({ op: door, half: 0 });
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
          if (lo > u + 0.03) ctx.col.quad(...P(u), ...P(lo), y0, top);
          if (hi > lo + 0.03) ctx.col.quad(...P(lo), ...P(hi), cy, top);
          u = Math.max(u, hi);
        }
        if (u < f.len - 0.03) ctx.col.quad(...P(u), ...P(f.len), y0, top);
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

  // ---- the passages: stone-lined, lit, floored with flags; the floor is the ground. Each side is
  // a solid 0.5 m slab along the passage's edge line, run out to where that line crosses the
  // outermost wall at each end, so there's no gap or thin corner to squeeze into the hollow
  // building through.
  const outsideEdges: [P2, P2][] = [];
  for (const h of houses) h.rings.forEach((r, ri) => r.forEach((a, i) => h.nb[ri]![i] === -1 && outsideEdges.push([a, r[(i + 1) % r.length]!])));
  /** where the line q + t*s crosses an outside wall, s within [lo, hi] */
  const crossings = (q: P2, t: P2, lo: number, hi: number): number[] => {
    const out: number[] = [];
    for (const [a, b] of outsideEdges) {
      const ex = b[0] - a[0];
      const ez = b[1] - a[1];
      const den = t[0] * ez - t[1] * ex;
      if (Math.abs(den) < 1e-9) continue;
      const s = ((a[0] - q[0]) * ez - (a[1] - q[1]) * ex) / den;
      const k = ((a[0] - q[0]) * t[1] - (a[1] - q[1]) * t[0]) / den;
      if (k >= 0 && k <= 1 && s >= lo && s <= hi) out.push(s);
    }
    return out;
  };
  for (const p of Q.passages) {
    const hgt = passH(p);
    const { L, t } = axisOf(p);
    if (L < 0.5) continue;
    const hw = p.w / 2;
    const left: P2 = [-t[1], t[0]];
    const at = (s: number, lat: number): P2 => [p.a[0] + t[0] * s + left[0] * lat, p.a[1] + t[1] * s + left[1] * lat];
    const gA = gl(...p.a);
    const gB = gl(...p.b);
    const n = Math.max(1, Math.ceil(L / 1.5));
    for (let i = 0; i < n; i++) {
      const s0_ = (i / n) * L;
      const s1 = ((i + 1) / n) * L;
      const g0 = gl(...at(s0_, 0));
      const g1 = gl(...at(s1, 0));
      const [l0, l1, r0, r1] = [at(s0_, hw), at(s1, hw), at(s0_, -hw), at(s1, -hw)];
      // the vault and the flags (the sides are drawn with their slabs below)
      face(ctx.lit, V(l0[0], g0 + hgt, l0[1]), V(l1[0], g1 + hgt, l1[1]), V(r1[0], g1 + hgt, r1[1]), V(r0[0], g0 + hgt, r0[1]), DOWN, COL.stoneDark);
      ctx.col.tri(V(l0[0], g0 + hgt, l0[1]), V(l1[0], g1 + hgt, l1[1]), V(r1[0], g1 + hgt, r1[1]));
      ctx.col.tri(V(l0[0], g0 + hgt, l0[1]), V(r1[0], g1 + hgt, r1[1]), V(r0[0], g0 + hgt, r0[1]));
      face(ctx.lit, V(l0[0], g0 + 0.05, l0[1]), V(l1[0], g1 + 0.05, l1[1]), V(r1[0], g1 + 0.05, r1[1]), V(r0[0], g0 + 0.05, r0[1]), UP, FLAGS);
    }
    // each side: a solid 0.5 m slab along the side line, from where that line crosses the
    // outermost wall at one end to the other (closed at both ends)
    const y0 = Math.min(gA, gB) - 0.8;
    const y1 = Math.max(gA, gB) + hgt + 0.3;
    for (const sd of [1, -1]) {
      const q = at(0, sd * hw);
      const sa = Math.min(0, ...crossings(q, t, -1.7, 1.7));
      const sb = Math.max(L, ...crossings(q, t, L - 1.7, L + 1.7));
      const i0 = at(sa, sd * hw);
      const i1 = at(sb, sd * hw);
      const o0 = at(sa, sd * (hw + 0.5));
      const o1 = at(sb, sd * (hw + 0.5));
      ctx.col.quad(i0[0], i0[1], i1[0], i1[1], y0, y1);
      ctx.col.quad(o0[0], o0[1], o1[0], o1[1], y0, y1);
      ctx.col.quad(i0[0], i0[1], o0[0], o0[1], y0, y1);
      ctx.col.quad(i1[0], i1[1], o1[0], o1[1], y0, y1);
      const m = Math.max(1, Math.ceil((sb - sa) / 1.5));
      for (let i = 0; i < m; i++) {
        const sA = sa + ((sb - sa) * i) / m;
        const sB = sa + ((sb - sa) * (i + 1)) / m;
        const pA = at(sA, sd * hw);
        const pB = at(sB, sd * hw);
        const gAA = gl(...at(Math.max(0, Math.min(L, sA)), 0));
        const gBB = gl(...at(Math.max(0, Math.min(L, sB)), 0));
        face(ctx.lit, V(pA[0], gAA - 0.3, pA[1]), V(pB[0], gBB - 0.3, pB[1]), V(pB[0], gBB + hgt, pB[1]), V(pA[0], gAA + hgt, pA[1]), V(-left[0] * sd, 0, -left[1] * sd), i % 2 ? COL.stoneDark : [0.6, 0.57, 0.5]);
      }
    }
    // a lantern hanging in the middle
    const mid = at(L / 2, 0);
    const gm = gl(...mid) + hgt;
    ctx.lit.box(mid[0] - 0.02, gm - 0.5, mid[1] - 0.02, mid[0] + 0.02, gm, mid[1] + 0.02, COL.iron);
    ctx.lit.box(mid[0] - 0.16, gm - 0.85, mid[1] - 0.16, mid[0] + 0.16, gm - 0.5, mid[1] + 0.16, [1, 0.85, 0.6], 1);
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
