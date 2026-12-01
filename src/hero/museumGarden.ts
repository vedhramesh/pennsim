// The Penn Museum's Warden Garden, from Vedh's photo (taken on the brick walk at the South Street
// end, looking across the garden at the entrance pavilion), with OSM for the paths and steps and
// the LiDAR for the levels: South Street's sidewalk ~2.8 m below the garden (a flight of steps
// either side of the gatehouse), the garden, and a terrace 0.85 m up along the museum, under the
// pavilion. Garden frame: s runs from the pavilion toward South Street (local +z), t across it
// (local -x); s = 0 is the terrace path, the pavilion's face is at s = -7.2 (the OSM footprint).
//
// From the photo: the pavilion's brick gable with ornamental diamond bands, a round window with a
// six-pointed star, a white marble arch with a cartouche over a tall wooden door, a lower
// vestibule with an arched door and lanterns; the terrace wall with urns on its piers and short
// flights down at the paths; a long pool with a fountain on the axis, dry grasses at its far end;
// clipped hedges, cafe tables on the lawns; a mulch strip with a granite bench on the near walk.
// Left out: the bronze statue at the lower door (an artwork) and the lettering over the door
// (not legible in the photo).
import * as THREE from 'three';
import { registerPlacement } from './index';
import { frameFor } from './statues';
import { heightAt } from '../world/terrain';

const BRICK = [0.5, 0.31, 0.24];
const BRICK_DK = [0.4, 0.24, 0.19];
const BRICK_LT = [0.62, 0.42, 0.32];
const MARBLE = [0.9, 0.89, 0.85];
const MARBLE_DK = [0.78, 0.77, 0.72];
const STONE = [0.8, 0.78, 0.72];
const GRANITE = [0.64, 0.63, 0.6];
const WOOD = [0.4, 0.15, 0.11];
const WOOD_DK = [0.3, 0.11, 0.08];
const TILE = [0.44, 0.22, 0.16];
const HEDGE = [0.19, 0.31, 0.13];
const HEDGE_TOP = [0.25, 0.38, 0.16];
const WATER = [0.18, 0.27, 0.29];
const MULCH = [0.24, 0.16, 0.11];
const STRAW = [0.7, 0.6, 0.42];
const IRON = [0.1, 0.1, 0.1];
const GLOW = [1.0, 0.82, 0.52];
const CAFE = [0.88, 0.88, 0.86];

registerPlacement('museumGarden', (ctx) => {
  const f = frameFor(ctx);
  const y0 = heightAt(ctx.x, ctx.z);
  const W = (s: number, t: number, y = 0) => f.p(-t, y, s);
  const ground = (s: number, t: number) => {
    const w = W(s, t);
    return heightAt(w.x, w.z) - y0;
  };
  const median = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1]!;
  const span = (a: number, b: number, n: number) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
  // garden level: the lawn round the pool; the terrace 0.85 m up (LiDAR), never under the ground
  const g = median(span(8, 22, 8).flatMap((s) => span(-14, 14, 8).map((t) => ground(s, t))));
  // (outside the pavilion and its vestibule, which stand on whatever is under them)
  const underPav = (s: number, t: number) => (s < -6.6 && Math.abs(t + 0.6) < 8.5) || (s < -2.9 && Math.abs(t + 0.6) < 4.4);
  const terr = span(-7.4, 4.5, 24).flatMap((s) => span(-19.4, 19.4, 60).filter((t) => !underPav(s, t)).map((t) => ground(s, t) + 0.08));
  const tl = Math.min(g + 1.2, Math.max(g + 0.85, ...terr));

  /** box in garden coordinates (s along the axis, t across) */
  const B = (s0: number, s1: number, t0: number, t1: number, ya: number, yb: number, color: number[], collide = false, e = 0) =>
    f.box(-t1, ya, s0, -t0, yb, s1, color, e, collide);
  /** a prism with an outline in the (s, y) plane, between t0 and t1 */
  const prismSY = (pts: [number, number][], t0: number, t1: number, color: number[], top = color) => {
    const v2 = pts.map(([s, y]) => new THREE.Vector2(s, y));
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(v2, [])) {
      const a = pts[i!]!;
      const b = pts[j!]!;
      const c = pts[k!]!;
      f.tri([-t0, a[1], a[0]], [-t0, b[1], b[0]], [-t0, c[1], c[0]], [1, 0, 0], color);
      f.tri([-t1, a[1], a[0]], [-t1, b[1], b[0]], [-t1, c[1], c[0]], [-1, 0, 0], color);
    }
    let area = 0;
    for (let i = 0; i < pts.length; i++) area += pts[i]![0] * pts[(i + 1) % pts.length]![1] - pts[(i + 1) % pts.length]![0] * pts[i]![1];
    const sg = area > 0 ? 1 : -1;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      const ns = (b[1] - a[1]) * sg;
      const ny = -(b[0] - a[0]) * sg;
      f.quad([-t0, a[1], a[0]], [-t0, b[1], b[0]], [-t1, b[1], b[0]], [-t1, a[1], a[0]], [0, ny, ns], ny > 0.3 ? top : color);
    }
  };
  /** collision ramp (stairs): a sloped quad from (sa, ya) to (sb, yb) across t0..t1 */
  const ramp = (sa: number, ya: number, sb: number, yb: number, t0: number, t1: number) => {
    const a = W(sa, t0, ya);
    const b = W(sa, t1, ya);
    const c = W(sb, t1, yb);
    const d = W(sb, t0, yb);
    ctx.col.tri(a, b, c);
    ctx.col.tri(a, c, d);
  };
  /** a clipped hedge, in ~1.6 m pieces with a little variation */
  let hs = 1;
  const rnd = () => ((hs = (hs * 16807) % 2147483647) / 2147483647);
  const hedge = (s0: number, s1: number, t0: number, t1: number, h: number) => {
    const alongS = s1 - s0 > t1 - t0;
    const L = alongS ? s1 - s0 : t1 - t0;
    const n = Math.max(1, Math.round(L / 1.6));
    for (let i = 0; i < n; i++) {
      const a = i / n;
      const b = (i + 1) / n;
      const hh = h + (rnd() - 0.5) * 0.06;
      const k = 0.9 + rnd() * 0.15;
      const c = HEDGE.map((v) => v * k);
      const ct = HEDGE_TOP.map((v) => v * k);
      const [p0, p1, q0, q1] = alongS ? [s0 + (s1 - s0) * a, s0 + (s1 - s0) * b, t0, t1] : [s0, s1, t0 + (t1 - t0) * a, t0 + (t1 - t0) * b];
      B(p0, p1, q0, q1, g - 0.25, g + hh - 0.08, c);
      B(p0 + 0.06, p1 - 0.06, q0 + 0.06, q1 - 0.06, g + hh - 0.08, g + hh, ct);
    }
    f.collideBox(-t1, g - 0.25, s0, -t0, g + h, s1);
  };
  const mirror = (fn: (sg: number) => void) => [1, -1].forEach(fn);

  // ------------------------------------------------------------ the terrace along the museum
  B(-7.4, 4.5, -19.4, 19.4, g - 0.3, tl, [0.52, 0.33, 0.27], true);
  const gaps: [number, number][] = [[-9.2, -6.8], [6.8, 9.2]];
  const wallRuns: [number, number][] = [[-19.4, -9.2], [-6.8, 6.8], [9.2, 19.4]];
  for (const [t0, t1] of wallRuns) {
    B(4.1, 4.55, t0, t1, g - 0.25, tl + 0.45, BRICK, true);
    B(4.0, 4.65, t0, t1, tl + 0.45, tl + 0.53, STONE);
  }
  // piers with urns either side of each flight, and at the ends
  for (const tc of [-9.5, -6.5, 6.5, 9.5, -19.1, 19.1]) {
    B(3.95, 4.7, tc - 0.32, tc + 0.32, g - 0.25, tl + 0.95, BRICK_DK, true);
    B(3.88, 4.77, tc - 0.39, tc + 0.39, tl + 0.95, tl + 1.05, STONE);
    const [ul, us] = [-tc, 4.32];
    f.cyl(ul, us, 0.17, 0.17, tl + 1.05, tl + 1.2, 10, STONE);
    f.cyl(ul, us, 0.12, 0.3, tl + 1.2, tl + 1.45, 10, STONE);
    f.cyl(ul, us, 0.3, 0.29, tl + 1.45, tl + 1.62, 10, STONE);
    f.cyl(ul, us, 0.33, 0.33, tl + 1.62, tl + 1.68, 10, MARBLE_DK);
  }
  // short flights at the paths, down to the garden
  const rise = (tl - g) / 5;
  for (const [t0, t1] of gaps) {
    for (let k = 0; k < 4; k++) B(4.5 + k * 0.32, 4.5 + (k + 1) * 0.32, t0, t1, g - 0.25, tl - (k + 1) * rise, STONE);
    ramp(4.5, tl, 4.5 + 5 * 0.32, g, t0, t1);
  }
  // low hedges along the foot of the wall
  mirror((sg) => {
    const [a, b] = sg > 0 ? [10.0, 18.6] : [-18.6, -10.0];
    hedge(4.65, 5.5, a, b, 0.75);
    const [c, d] = sg > 0 ? [2.9, 6.0] : [-6.0, -2.9];
    hedge(4.65, 5.5, c, d, 0.75);
  });

  // ------------------------------------------------------------ the entrance pavilion
  const tp = -0.6; // the footprint's centre line
  const sF = -6.95; // the face of the gable, a little in front of the footprint's wall
  const E = tl + 14.0; // eaves and apex (LiDAR)
  const A = tl + 18.7;
  const HW = 8.1;
  const U = (u: number) => -(tp + u); // local x of a point u m across the face (u + = toward +t)
  f.extrudeXY([[U(-HW), g - 0.3], [U(HW), g - 0.3], [U(HW), E], [U(0), A], [U(-HW), E]], sF - 0.35, sF, BRICK);
  // the rakes: a projecting brick cornice up each side, and short eave returns
  const rake = (side: number) => {
    const out = HW + 0.35;
    const k = (A - E) / HW;
    f.extrudeXY([[U(side * out), E - 0.35 * k - 0.45], [U(side * out), E - 0.35 * k], [U(0), A + 0.12], [U(0), A - 0.42]], sF, sF + 0.35, BRICK_DK);
  };
  rake(1);
  rake(-1);
  // its sides, back to the main building (the footprint there is cut out: data/cuts.json)
  const sBack = -11.9;
  for (const side of [1, -1]) {
    const [t0, t1] = side > 0 ? [tp + HW - 0.35, tp + HW] : [tp - HW, tp - HW + 0.35];
    B(sBack, sF - 0.3, t0, t1, g - 0.3, E, BRICK, true);
    B(sBack, sF - 0.3, t0 - (side > 0 ? 0 : 0.06), t1 + (side > 0 ? 0.06 : 0), tl + 11.25, tl + 11.95, BRICK_LT);
  }
  f.collideBox(-(tp + HW), tl - 0.1, sBack, -(tp - HW), E, sF);
  // the roof (tile), back into the main building
  for (const side of [1, -1]) {
    const a = W(sF + 0.35, tp + side * (HW + 0.4), E - 0.45);
    const b = W(sBack - 0.4, tp + side * (HW + 0.4), E - 0.45);
    const c = W(sBack - 0.4, tp, A - 0.05);
    const d = W(sF + 0.35, tp, A - 0.05);
    ctx.lit.quad(a, b, c, d, TILE);
  }
  // ornamental bands: a row of small light diamonds, and larger lozenges with pendants below it
  const diamond = (u: number, v: number, w: number, h: number, color: number[]) =>
    f.extrudeXY([[U(u), v - h / 2], [U(u + w / 2), v], [U(u), v + h / 2], [U(u - w / 2), v]], sF, sF + 0.04, color);
  for (let u = 3.1; u <= HW - 0.3; u += 0.75) for (const sg of [1, -1]) diamond(sg * u, tl + 11.6, 0.42, 0.42, STONE);
  f.extrudeXY([[U(-HW), tl + 11.25], [U(HW), tl + 11.25], [U(HW), tl + 11.3], [U(-HW), tl + 11.3]], sF, sF + 0.05, BRICK_LT);
  f.extrudeXY([[U(-HW), tl + 11.9], [U(HW), tl + 11.9], [U(HW), tl + 11.95], [U(-HW), tl + 11.95]], sF, sF + 0.05, BRICK_LT);
  for (const u of [4.3, 6.4])
    for (const sg of [1, -1]) {
      diamond(sg * u, tl + 9.6, 0.8, 1.15, STONE);
      diamond(sg * u, tl + 9.6, 0.4, 0.55, BRICK_DK.map((x) => x * 1.1));
      diamond(sg * u, tl + 8.75, 0.22, 0.22, STONE);
    }
  // the round window with the six-pointed star
  const vO = tl + 15.6;
  const ring = (cu: number, cv: number, r0: number, r1: number, z0: number, z1: number, color: number[], n = 24, a0 = 0, a1 = Math.PI * 2) => {
    for (let k = 0; k < n; k++) {
      const p = a0 + ((a1 - a0) * k) / n;
      const q = a0 + ((a1 - a0) * (k + 1)) / n;
      f.extrudeXY(
        [[U(cu + Math.cos(p) * r0), cv + Math.sin(p) * r0], [U(cu + Math.cos(q) * r0), cv + Math.sin(q) * r0], [U(cu + Math.cos(q) * r1), cv + Math.sin(q) * r1], [U(cu + Math.cos(p) * r1), cv + Math.sin(p) * r1]],
        z0,
        z1,
        color,
      );
    }
  };
  const disc = (cu: number, cv: number, r: number, z0: number, z1: number, color: number[], n = 24) =>
    f.extrudeXY(Array.from({ length: n }, (_, k) => [U(cu + Math.cos((k / n) * Math.PI * 2) * r), cv + Math.sin((k / n) * Math.PI * 2) * r] as [number, number]), z0, z1, color);
  ring(0, vO, 0.82, 1.08, sF, sF + 0.12, MARBLE);
  disc(0, vO, 0.84, sF, sF + 0.03, [0.3, 0.2, 0.17]);
  for (const ph of [Math.PI / 2, -Math.PI / 2]) {
    const tri = [0, 1, 2].map((k) => [U(Math.cos(ph + (k * 2 * Math.PI) / 3) * 0.66), vO + Math.sin(ph + (k * 2 * Math.PI) / 3) * 0.66] as [number, number]);
    f.extrudeXY(tri, sF + 0.03, sF + 0.07, MARBLE);
  }
  // the white marble arch over the upper door: pilasters, entablature, arch, tympanum, cartouche
  const vD = tl + 4.2; // the upper door's sill
  const vI = tl + 8.6; // its head
  const vS = tl + 9.2; // where the arch springs
  B(sF, sF + 0.4, tp - 2.95, tp + 2.95, tl + 3.95, vD, MARBLE);
  for (const sg of [1, -1]) {
    const [u0, u1] = sg > 0 ? [2.05, 2.65] : [-2.65, -2.05];
    B(sF, sF + 0.28, tp + u0, tp + u1, vD, vI, MARBLE);
    B(sF, sF + 0.34, tp + u0 - 0.06, tp + u1 + 0.06, vI, vS, MARBLE_DK);
  }
  B(sF, sF + 0.22, tp - 2.05, tp + 2.05, vI, vS, MARBLE);
  ring(0, vS, 2.05, 2.65, sF, sF + 0.28, MARBLE, 16, 0, Math.PI);
  f.extrudeXY(Array.from({ length: 17 }, (_, k) => [U(Math.cos((k / 16) * Math.PI) * 2.05), vS + Math.sin((k / 16) * Math.PI) * 2.05] as [number, number]), sF, sF + 0.08, MARBLE);
  const ell = Array.from({ length: 20 }, (_, k) => [U(Math.cos((k / 20) * Math.PI * 2) * 0.5), vS + 1.05 + Math.sin((k / 20) * Math.PI * 2) * 0.66] as [number, number]);
  f.extrudeXY(ell, sF + 0.08, sF + 0.16, MARBLE_DK);
  B(sF, sF + 0.34, tp - 0.25, tp + 0.25, vS + 2.4, vS + 2.85, MARBLE_DK);
  // the door: dark red wood in panels
  B(sF, sF + 0.03, tp - 1.5, tp + 1.5, vD, vI, WOOD);
  for (let i = 0; i < 2; i++)
    for (let j = 0; j < 5; j++) {
      const u0 = -1.35 + i * 1.4;
      const v0 = vD + 0.2 + j * 0.84;
      B(sF + 0.03, sF + 0.06, tp + u0, tp + u0 + 1.3, v0, v0 + 0.7, WOOD_DK);
    }
  // the vestibule in front: the lower arched door, the plain band above it, lanterns
  const sV = -3.9;
  B(sF, sV, tp - 3.7, tp + 3.7, g - 0.3, tl + 3.95, BRICK, true);
  // a stone step along its front (the ground under the old footprint rises toward it)
  const stepTop = Math.min(tl + 0.32, Math.max(tl + 0.12, ...span(sV, sV + 1.0, 6).flatMap((s) => span(tp - 4.3, tp + 4.3, 18).map((t) => ground(s, t) + 0.06))));
  B(sV, sV + 0.95, tp - 4.3, tp + 4.3, g - 0.3, stepTop, STONE, true);
  B(sF, sV + 0.12, tp - 3.82, tp + 3.82, tl + 3.95, tl + 4.12, STONE);
  B(sV, sV + 0.05, tp - 3.3, tp + 3.3, tl + 3.55, tl + 3.88, STONE);
  const vA = tl + 2.45;
  const archXY = (r: number, n = 12): [number, number][] => [
    [U(-r), tl],
    [U(r), tl],
    ...Array.from({ length: n + 1 }, (_, k) => [U(Math.cos((k / n) * Math.PI) * r), vA + Math.sin((k / n) * Math.PI) * r] as [number, number]),
  ];
  ring(0, vA, 1.1, 1.42, sV, sV + 0.06, BRICK_LT, 12, 0, Math.PI);
  f.extrudeXY(archXY(1.1), sV, sV + 0.03, WOOD);
  B(sV + 0.03, sV + 0.05, tp - 0.03, tp + 0.03, tl, vA + 1.05, WOOD_DK);
  const lantern = (s: number, t: number, v: number, out: number) => {
    B(s, s + out, t - 0.04, t + 0.04, v + 0.2, v + 0.27, IRON);
    B(s + out - 0.14, s + out + 0.14, t - 0.14, t + 0.14, v - 0.2, v + 0.22, GLOW, false, 1);
    B(s + out - 0.17, s + out + 0.17, t - 0.17, t + 0.17, v + 0.22, v + 0.3, IRON);
    B(s + out - 0.17, s + out + 0.17, t - 0.17, t + 0.17, v - 0.26, v - 0.2, IRON);
  };
  for (const sg of [1, -1]) {
    lantern(sV, tp + sg * 2.25, tl + 2.3, 0.3);
    lantern(sF, tp + sg * 5.6, tl + 6.3, 0.35);
  }
  // a stone finial at the apex
  B(sF - 0.1, sF + 0.4, tp - 0.3, tp + 0.3, A - 0.1, A + 0.5, STONE);
  f.cyl(U(0), sF + 0.15, 0.2, 0.12, A + 0.5, A + 1.0, 8, STONE);
  f.cyl(U(0), sF + 0.15, 0.12, 0.0, A + 1.0, A + 1.35, 8, STONE);

  // ------------------------------------------------------------ the pool and fountain
  const p0 = 8.5;
  const p1 = 22.0;
  const pw = 2.2;
  B(p0 - 0.35, p1 + 0.35, -pw - 0.35, -pw, g - 0.25, g + 0.32, MARBLE, true);
  B(p0 - 0.35, p1 + 0.35, pw, pw + 0.35, g - 0.25, g + 0.32, MARBLE, true);
  B(p0 - 0.35, p0, -pw, pw, g - 0.25, g + 0.32, MARBLE, true);
  B(p1, p1 + 0.35, -pw, pw, g - 0.25, g + 0.32, MARBLE, true);
  B(p0, p1, -pw, pw, g - 0.25, g + 0.2, WATER, true);
  const sc = (p0 + p1) / 2;
  f.cyl(0, sc, 0.22, 0.18, g + 0.2, g + 0.32, 10, STONE);
  for (const sg of [1, -1]) {
    f.cyl(-sg * 1.4, p0 - 0.9, 0.5, 0.0, g, g + 0.95, 9, STRAW);
    f.cyl(-sg * 0.7, p0 - 0.8, 0.42, 0.0, g, g + 0.8, 9, STRAW.map((x) => x * 0.92));
    f.cyl(-sg * 2.0, p0 - 0.7, 0.38, 0.0, g, g + 0.75, 9, STRAW.map((x) => x * 1.05));
  }
  {
    // the jet: a bell of spray falling back into the pool (translucent)
    const prof = [new THREE.Vector2(0.03, 0.0), new THREE.Vector2(0.06, 0.45), new THREE.Vector2(0.16, 0.78), new THREE.Vector2(0.34, 0.86), new THREE.Vector2(0.55, 0.6), new THREE.Vector2(0.7, 0.0)];
    const geo = new THREE.LatheGeometry(prof, 18);
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xeef3f4, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide }));
    const w = W(sc, 0, g + 0.32);
    m.position.set(w.x, w.y, w.z);
    m.renderOrder = 3;
    ctx.extras.push(m);
    const ripple = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.9, 20), new THREE.MeshBasicMaterial({ color: 0xdfe9ea, transparent: true, opacity: 0.35, depthWrite: false }));
    ripple.rotation.x = -Math.PI / 2;
    ripple.position.set(w.x, g + 0.215, w.z);
    ripple.renderOrder = 3;
    ctx.extras.push(ripple);
  }

  // ------------------------------------------------------------ hedges, lawns, tables
  mirror((sg) => {
    const T = (a: number, b: number): [number, number] => (sg > 0 ? [a, b] : [-b, -a]);
    hedge(24.0, 25.7, ...T(2.4, 6.3), 1.15);
    hedge(24.0, 25.7, ...T(9.7, 19.0), 1.15);
    hedge(10.0, 18.6, ...T(2.95, 4.15), 0.95);
    hedge(18.6, 19.9, ...T(2.95, 6.3), 0.95);
    hedge(18.6, 19.9, ...T(9.7, 17.5), 0.95);
    for (const [s, t] of [[9.5, 12.0], [13.0, 13.8], [11.5, 16.4], [16.0, 11.4]] as [number, number][]) {
      const tt = sg * t;
      f.cyl(-tt, s, 0.05, 0.05, ground(s, tt), ground(s, tt) + 0.72, 6, CAFE);
      f.cyl(-tt, s, 0.4, 0.4, ground(s, tt) + 0.72, ground(s, tt) + 0.75, 14, CAFE);
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2 + s;
        const cs = s + Math.cos(a) * 0.7;
        const ct = tt + Math.sin(a) * 0.7;
        const gy = ground(cs, ct);
        B(cs - 0.2, cs + 0.2, ct - 0.2, ct + 0.2, gy + 0.43, gy + 0.46, CAFE);
        for (const [ds, dt] of [[-0.17, -0.17], [0.17, -0.17], [-0.17, 0.17], [0.17, 0.17]] as [number, number][]) B(cs + ds - 0.02, cs + ds + 0.02, ct + dt - 0.02, ct + dt + 0.02, gy, gy + 0.43, CAFE);
        const bs = cs + Math.cos(a) * 0.19;
        const bt = ct + Math.sin(a) * 0.19;
        B(bs - 0.03, bs + 0.03, bt - 0.03, bt + 0.03, gy + 0.46, gy + 0.85, CAFE);
        B(bs - 0.05, bs + 0.05, bt - 0.05, bt + 0.05, gy + 0.7, gy + 0.85, CAFE);
      }
    }
  });
  // the mulch strip and the granite bench by the near walk
  {
    const n = 20;
    for (const [t0, t1] of [[-19.5, -9.6], [-6.4, 6.4], [9.6, 19.5]] as [number, number][])
      for (let i = 0; i < n; i++) {
        const a = t0 + ((t1 - t0) * i) / n;
        const b = t0 + ((t1 - t0) * (i + 1)) / n;
        f.quad([-a, ground(25.75, a) + 0.04, 25.75], [-b, ground(25.75, b) + 0.04, 25.75], [-b, ground(27.35, b) + 0.04, 27.35], [-a, ground(27.35, a) + 0.04, 27.35], [0, 1, 0], MULCH);
      }
    const gy = ground(26.6, 0);
    B(26.32, 26.88, -0.95, 0.95, gy + 0.4, gy + 0.5, GRANITE, true);
    for (const t of [-0.62, 0.62]) {
      B(26.4, 26.8, t - 0.13, t + 0.13, gy, gy + 0.4, GRANITE);
      B(26.36, 26.84, t - 0.16, t + 0.16, gy + 0.3, gy + 0.4, GRANITE);
    }
  }

  // ------------------------------------------------------------ the steps down to South Street
  // two flights either side of the gatehouse (OSM), garden level down to the sidewalk (LiDAR),
  // with brick cheek walls; a brick wall with a stone coping along the rest of the edge
  for (const tc of [7.1, -9.2]) {
    const sa = 30.9;
    const sb = 37.4;
    const ya = ground(30.0, tc);
    const yb = Math.min(ya - 0.5, ground(38.6, tc));
    const n = Math.max(3, Math.round((ya - yb) / 0.165));
    const r = (ya - yb) / n;
    const tr = (sb - sa) / (n - 1);
    for (let k = 0; k < n - 1; k++) B(sa + k * tr, sa + (k + 1) * tr, tc - 1.5, tc + 1.5, yb - 0.3, ya - (k + 1) * r, STONE);
    ramp(sa, ya, sb + tr * 0.5, yb, tc - 1.5, tc + 1.5);
    for (const sg of [1, -1]) {
      const t0 = tc + sg * 1.5;
      const t1 = tc + sg * 1.85;
      prismSY([[sa - 0.4, yb - 0.3], [sb + 0.3, yb - 0.3], [sb + 0.3, yb + 0.55], [sa - 0.4, ya + 0.55]], Math.min(t0, t1), Math.max(t0, t1), BRICK, STONE);
      f.collideBox(-Math.max(t0, t1), yb - 0.3, sa - 0.4, -Math.min(t0, t1), ya + 0.55, sb + 0.3);
    }
  }
  for (const [t0, t1] of [[-20, -11.05], [8.95, 20]] as [number, number][]) {
    const lo = Math.min(...span(t0, t1, 6).map((t) => ground(31.6, t)));
    B(30.6, 31.0, t0, t1, lo - 0.3, g + 0.45, BRICK, true);
    B(30.5, 31.1, t0, t1, g + 0.45, g + 0.53, STONE);
  }
});
