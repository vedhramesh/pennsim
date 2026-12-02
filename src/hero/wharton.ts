// Wharton's Huntsman Hall and Steinberg-Dietrich Hall, from Vedh's photos (round 35):
//  - Huntsman from Walnut St: a grey metal sunshade across the upper third of each of the tower's
//    top-floor openings (huntsmanHoods), and the tall brick-pier timber pergola beside the tower
//    (huntsmanPergola; where and how tall from the LiDAR: a 12 m strip just east of the tower,
//    outside the footprint, running north-south).
//  - Huntsman's Locust Walk entrance: a tall glass wall between orange sandstone piers, two pairs
//    of steel-framed glass doors with JON M HUNTSMAN HALL over them, potted topiaries either side
//    (huntsmanLocust; where: the footpath from Locust Walk meets the south wall there).
//  - Steinberg-Dietrich from Locust Walk: a raised terrace across the front (0.8 m, LiDAR) with
//    steps up the middle, brick planter walls, the glass bay over the recessed entrance, and a
//    pergola on white columns in front of each wing (LiDAR: ~5 m tall, ~15 m long, ~4.5 m deep).
import * as THREE from 'three';
import { registerPlacement } from './index';
import { frameFor } from './statues';
import { heightAt } from '../world/terrain';

const BRICK_H = [0.62, 0.33, 0.25];
const SANDSTONE = [0.8, 0.47, 0.33];
const SANDSTONE_DK = [0.66, 0.37, 0.25];
const TIMBER = [0.42, 0.36, 0.3];
const STEEL = [0.62, 0.62, 0.6];
const GLASS = [0.2, 0.26, 0.31];
const MULLION = [0.32, 0.33, 0.34];
const HOOD = [0.5, 0.52, 0.54];
const HOOD_DK = [0.38, 0.4, 0.42];
const BRICK_S = [0.58, 0.28, 0.21];
const STONE = [0.74, 0.71, 0.64];
const WHITE = [0.9, 0.89, 0.85];
const PERGOLA = [0.36, 0.29, 0.23];
const SHRUB = [0.2, 0.33, 0.15];
const POT = [0.62, 0.36, 0.22];

/** A text plane (letters on transparent), `w` x `h` m, facing `dir` (world), centred on `at`. */
function letters(text: string, at: THREE.Vector3, dir: THREE.Vector3, w: number, h: number, color: string): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = Math.max(32, Math.round((1024 * h) / w));
  const g = c.getContext('2d')!;
  g.fillStyle = color;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let fs = c.height * 0.8;
  g.font = `600 ${fs}px Georgia, 'Times New Roman', serif`;
  // spread the letters out like the real lettering (and fit the width)
  const spaced = text.split('').join(' ');
  while (g.measureText(spaced).width > c.width * 0.98 && fs > 8) g.font = `600 ${(fs *= 0.95)}px Georgia, 'Times New Roman', serif`;
  g.fillText(spaced, c.width / 2, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  m.position.copy(at);
  m.rotation.y = Math.atan2(dir.x, dir.z);
  m.renderOrder = 2;
  return m;
}

// ---------------------------------------------------------------- Huntsman: the tower's sunshades
// The tower is built with 33 faces (data/roofs.json drum.bays), its top-floor openings (data/
// facades.json drum bands) 2.6 m wide from 34.1 to 40.8 m up; a hood across the top third of each.
registerPlacement('huntsmanHoods', (ctx) => {
  const R = 23.76;
  const N = 33;
  const rc = R * Math.cos(Math.PI / N);
  const top = 40.75;
  const bot = 38.55;
  const hw = 1.3;
  const P = (a: number, u: number, r: number, y: number) => {
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    return new THREE.Vector3(ctx.x + ca * r - sa * u, y, ctx.z + sa * r + ca * u);
  };
  for (let k = 0; k < N; k++) {
    const a = ((k + 0.5) / N) * Math.PI * 2;
    // the slope: top against the wall, bottom 0.65 m out; slats every 0.35 m; cheeks either side
    const out = 0.65;
    ctx.lit.quad(P(a, -hw, rc + 0.02, top), P(a, hw, rc + 0.02, top), P(a, hw, rc + out, bot), P(a, -hw, rc + out, bot), HOOD);
    for (let s = 1; s < 6; s++) {
      const f = s / 6;
      const y = top + (bot - top) * f;
      const r = rc + 0.03 + out * f;
      ctx.lit.quad(P(a, -hw, r, y - 0.03), P(a, hw, r, y - 0.03), P(a, hw, r + 0.02, y + 0.03), P(a, -hw, r + 0.02, y + 0.03), HOOD_DK);
    }
    for (const u of [-hw, hw]) ctx.lit.tri(P(a, u, rc + 0.02, top), P(a, u, rc + out, bot), P(a, u, rc + 0.02, bot), HOOD_DK);
  }
});

// ---------------------------------------------------------------- Huntsman: the pergola
// A row of tall brick piers along x (north-south), cross beams over each reaching back toward the
// building, and timber slats along the top (the LiDAR's 12 m).
registerPlacement('huntsmanPergola', (ctx) => {
  const f = frameFor(ctx);
  const y0 = heightAt(ctx.x, ctx.z);
  const g = (lx: number, lz: number) => {
    const w = f.p(lx, 0, lz);
    return heightAt(w.x, w.z) - y0;
  };
  const L = 28;
  const n = 7;
  const H = 11.0;
  for (let i = 0; i < n; i++) {
    const x = -L / 2 + (L * i) / (n - 1);
    const b = Math.min(g(x, 0), g(x - 0.4, 0), g(x + 0.4, 0)) - 0.2;
    f.box(x - 0.42, b, -0.42, x + 0.42, H, 0.42, BRICK_H, 0, true);
    f.box(x - 0.5, H - 0.3, -0.5, x + 0.5, H - 0.15, 0.5, STONE);
    // cross beam (two timbers either side of the pier) out toward the building and past the pier
    for (const s of [-0.5, 0.36]) f.box(x + s, H - 0.15, -4.2, x + s + 0.14, H + 0.3, 1.6, TIMBER);
  }
  // longitudinal beams, then slats across them
  for (const z of [-3.6, -1.2, 1.0]) f.box(-L / 2 - 1.2, H + 0.3, z - 0.1, L / 2 + 1.2, H + 0.6, z + 0.1, TIMBER);
  for (let z = -4.0; z <= 1.45; z += 0.42) f.box(-L / 2 - 1.5, H + 0.6, z - 0.05, L / 2 + 1.5, H + 0.75, z + 0.05, TIMBER.map((v) => v * 0.92));
});

// ---------------------------------------------------------------- Huntsman: the Locust Walk entrance
registerPlacement('huntsmanLocust', (ctx) => {
  const f = frameFor(ctx);
  const y0 = heightAt(ctx.x, ctx.z);
  const g = (lx: number, lz: number) => {
    const w = f.p(lx, 0, lz);
    return heightAt(w.x, w.z) - y0;
  };
  const b = Math.min(g(-5, 1), g(5, 1), g(0, 1), 0) - 0.15;
  const GW = 3.55; // half the glass wall's width
  const TOP = 11.0;
  const Z = 0.3; // out past the building's string courses
  // the glass wall: panes between mullions, transoms at 3.6, 5.3, 5.9, 7.1 m (photo) and above
  f.box(-GW, b, 0, GW, TOP, Z + 0.06, GLASS);
  for (const x of [-GW, -GW / 2, 0, GW / 2, GW]) f.box(x - 0.05, 3.6, Z + 0.06, x + 0.05, TOP, Z + 0.14, MULLION);
  for (const y of [3.6, 5.3, 5.9, 7.1, 8.6, 10.0]) f.box(-GW, y - 0.05, Z + 0.06, GW, y + 0.05, Z + 0.14, MULLION);
  // the steel door frame: two pairs of doors under a transom, the name on its top rail
  const DW = 2.75;
  f.box(-DW, b, Z + 0.06, DW, 3.55, Z + 0.32, STEEL);
  f.box(-DW + 0.12, 0, Z + 0.1, DW - 0.12, 2.65, Z + 0.34, GLASS);
  f.box(-DW + 0.12, 2.82, Z + 0.1, DW - 0.12, 3.3, Z + 0.34, GLASS);
  for (const x of [-DW + 0.12, -1.35, -0.06, 0.06, 1.35, DW - 0.12]) f.box(x - 0.06, 0, Z + 0.34, x + 0.06, 3.3, Z + 0.38, STEEL);
  for (const x of [-DW + 0.12, 0.06]) for (const y of [0.15, 1.05]) f.box(x, y, Z + 0.34, x + 2.57, y + 0.1, Z + 0.37, STEEL);
  f.box(-DW + 0.12, 2.65, Z + 0.34, DW - 0.12, 2.82, Z + 0.38, STEEL);
  for (const x of [-0.7, 0.7]) for (const s of [-1, 1]) f.box(x + s * 0.1 - 0.02, 1.0, Z + 0.38, x + s * 0.1 + 0.02, 1.3, Z + 0.45, [0.75, 0.75, 0.73]);
  {
    const at = f.p(0, 3.43, Z + 0.335);
    const dir = f.p(0, 0, 1).sub(f.p(0, 0, 0)).normalize();
    ctx.extras.push(letters('JON M HUNTSMAN HALL', at, dir, 4.2, 0.24, '#e4e1da'));
  }
  // the sandstone piers either side: big blocks, stepping out a little lower down
  for (const s of [-1, 1]) {
    const x0 = s * GW;
    const x1 = s * (GW + 2.3);
    const [a0, a1] = s < 0 ? [x1, x0] : [x0, x1];
    f.box(a0, b, 0, a1, TOP + 0.5, 0.75, SANDSTONE, 0, true);
    f.box(a0 - (s < 0 ? 0.3 : 0), b, 0, a1 + (s > 0 ? 0.3 : 0), 4.4, 1.05, SANDSTONE, 0, true);
    // the joints between the blocks (0.6 m courses, 1.2 m blocks, staggered)
    for (let y = 0.6, r = 0; y < TOP; y += 0.6, r++) {
      const d = y < 4.4 ? 1.06 : 0.76;
      f.box(a0 - (y < 4.4 && s < 0 ? 0.3 : 0), y - 0.02, d - 0.01, a1 + (y < 4.4 && s > 0 ? 0.3 : 0), y + 0.02, d + 0.005, SANDSTONE_DK);
      for (let x = a0 + (r % 2 ? 0.6 : 1.2); x < a1 - 0.2; x += 1.2) f.box(x - 0.02, y, d - 0.01, x + 0.02, y + 0.6, d + 0.005, SANDSTONE_DK);
    }
    // a potted topiary in front of each pier
    const px = s * (GW + 1.3);
    f.cyl(px, 1.65, 0.3, 0.38, g(px, 1.65), g(px, 1.65) + 0.55, 10, POT);
    f.cyl(px, 1.65, 0.32, 0.0, g(px, 1.65) + 0.55, g(px, 1.65) + 1.75, 10, SHRUB);
  }
  // a top band across the portal
  f.box(-GW - 2.3, TOP, 0, GW + 2.3, TOP + 0.5, 0.75, SANDSTONE);
});

// ---------------------------------------------------------------- Steinberg-Dietrich: the front
// Frame: x along the front (t = -x), z out toward Locust Walk; z = 0 is the recessed centre's wall.
registerPlacement('sdhFront', (ctx) => {
  const f = frameFor(ctx);
  const y0 = heightAt(ctx.x, ctx.z);
  const g = (t: number, o: number) => {
    const w = f.p(-t, 0, o);
    return heightAt(w.x, w.z) - y0;
  };
  /** box in (t along the front, o out from the centre wall) */
  const B = (t0: number, t1: number, o0: number, o1: number, ya: number, yb: number, c: number[], col = false) => f.box(-t1, ya, o0, -t0, yb, o1, c, 0, col);
  const walk = Math.min(g(0, 8.5), g(-10, 8.5), g(10, 8.5));
  // the terrace: 0.8 m over the walk (LiDAR), and never under the ground it covers
  let T = walk + 0.8;
  for (let t = -20; t <= 20; t += 2) for (let o = 0.5; o <= 5.5; o += 1) T = Math.max(T, g(t, o) + 0.03);
  const base = walk - 0.3;
  const W = 20.5;
  const FRONT = 5.6;
  // terrace and its front: brick planter walls with shrubs either side of the steps
  B(-W, W, -2.5, FRONT, base, T, [0.55, 0.38, 0.3], true);
  for (const [t0, t1] of [[-W, -4.7], [4.7, W]] as [number, number][]) {
    B(t0, t1, FRONT - 0.45, FRONT, base, T + 0.45, BRICK_S, true);
    B(t0 - 0.03, t1 + 0.03, FRONT - 0.5, FRONT + 0.05, T + 0.45, T + 0.52, STONE);
    B(t0 + 0.2, t1 - 0.2, FRONT - 1.4, FRONT - 0.45, T, T + 0.85, SHRUB, true);
  }
  // the steps up the middle
  const n = 5;
  const r = (T - walk) / n;
  for (let k = 0; k < n; k++) B(-4.7, 4.7, FRONT + k * 0.32 - 0.01, FRONT + (k + 1) * 0.32, base, T - k * r, STONE, false);
  {
    const a = f.p(4.7, T, FRONT);
    const b2 = f.p(-4.7, T, FRONT);
    const c = f.p(-4.7, walk, FRONT + n * 0.32);
    const d = f.p(4.7, walk, FRONT + n * 0.32);
    ctx.col.tri(a, b2, c);
    ctx.col.tri(a, c, d);
  }
  // the glass bay over the entrance (to 2 m under the 13 m roof)
  const gt0 = -3.7;
  const gt1 = 3.3;
  const gy0 = T + 3.9;
  const gy1 = walk + 11.2;
  B(gt0, gt1, 0, 0.06, gy0, gy1, GLASS);
  for (let k = 0; k <= 4; k++) {
    const t = gt0 + ((gt1 - gt0) * k) / 4;
    B(t - 0.06, t + 0.06, 0.06, 0.16, gy0, gy1, MULLION);
  }
  for (const y of [gy0, gy0 + (gy1 - gy0) * 0.5, gy1]) B(gt0, gt1, 0.06, 0.18, y - 0.07, y + 0.07, MULLION);
  // a pergola in front of each wing: white round columns, a beam along the front, rafters back to the wall
  for (const [t0, t1] of [[-W + 0.3, -5.4], [5.0, W - 0.3]] as [number, number][]) {
    const H = T + 4.1;
    const front = FRONT - 1.0;
    const cols = 4;
    for (let k = 0; k < cols; k++) {
      const t = t0 + 0.4 + ((t1 - t0 - 0.8) * k) / (cols - 1);
      f.cyl(-t, front, 0.2, 0.17, T, H - 0.35, 12, WHITE);
      f.cyl(-t, front, 0.26, 0.26, H - 0.4, H - 0.3, 12, WHITE);
      f.collideBox(-t - 0.2, T, front - 0.2, -t + 0.2, H, front + 0.2);
    }
    B(t0, t1, front - 0.15, front + 0.15, H - 0.3, H + 0.05, PERGOLA);
    B(t0, t1, 0.9, 1.2, H - 0.3, H + 0.05, PERGOLA);
    for (let t = t0; t <= t1 + 0.01; t += 0.55) B(t - 0.05, t + 0.05, 0.9, front + 0.55, H + 0.05, H + 0.35, PERGOLA);
  }
});
