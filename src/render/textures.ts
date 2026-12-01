// Procedural low-res textures, generated at startup (no image downloads).
// Each layer is 64x64 RGBA: R = luminance detail (~0.5 average), G = mask (mortar, joints,
// markings), B = secondary noise, A = 255. Shaders tint these with per-preset colors.
import * as THREE from 'three';

const S = 64;

function hash(x: number, y: number, s: number): number {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(x: number, y: number, period: number, seed: number): number {
  // tileable value noise on a 64px tile
  const fx = (x / S) * period;
  const fy = (y / S) * period;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const w = (a: number) => ((a % period) + period) % period;
  const v00 = hash(w(x0), w(y0), seed);
  const v10 = hash(w(x0 + 1), w(y0), seed);
  const v01 = hash(w(x0), w(y0 + 1), seed);
  const v11 = hash(w(x0 + 1), w(y0 + 1), seed);
  return (v00 * (1 - sx) + v10 * sx) * (1 - sy) + (v01 * (1 - sx) + v11 * sx) * sy;
}

const fbm = (x: number, y: number, seed: number) =>
  valueNoise(x, y, 4, seed) * 0.5 + valueNoise(x, y, 8, seed + 1) * 0.3 + valueNoise(x, y, 16, seed + 2) * 0.2;

type Painter = (x: number, y: number) => [number, number, number];

function layer(p: Painter): Uint8Array {
  const out = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const [r, g, b] = p(x, y);
      const i = (y * S + x) * 4;
      out[i] = Math.max(0, Math.min(255, Math.round(r * 255)));
      out[i + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      out[i + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
      out[i + 3] = 255;
    }
  return out;
}

/** Running-bond bricks. rows = brick courses per tile, cols = bricks per course. */
function bricks(rows: number, cols: number, mortar: number, seed: number, jitter = 0.18): Painter {
  const rh = S / rows;
  const cw = S / cols;
  return (x, y) => {
    const row = Math.floor(y / rh);
    const off = row % 2 ? cw / 2 : 0;
    const xx = (x + off) % S;
    const col = Math.floor(xx / cw);
    const inMortar = y % rh < mortar || xx % cw < mortar;
    const brickTone = 0.5 + (hash(col, row, seed) - 0.5) * jitter * 2;
    const n = fbm(x, y, seed + 7) - 0.5;
    return [inMortar ? 0.5 : brickTone + n * 0.12, inMortar ? 1 : 0, hash(col, row, seed + 3)];
  };
}

function concretePanels(seed: number): Painter {
  return (x, y) => {
    const seam = x % 32 === 0 || y % 21 === 0;
    const n = fbm(x, y, seed) - 0.5;
    const stain = Math.max(0, valueNoise(x, y * 0.5, 4, seed + 9) - 0.6) * 0.5;
    return [0.5 + n * 0.16 - stain, seam ? 0.7 : 0, hash(x >> 4, y >> 4, seed)];
  };
}

function glassGrid(seed: number): Painter {
  return (x, y) => {
    const mullion = x % 16 < 1 || y % 32 < 1;
    const refl = 0.5 + (valueNoise(x + y * 0.6, y, 2, seed) - 0.5) * 0.35;
    return [refl, mullion ? 1 : 0, hash(x >> 4, y >> 5, seed)];
  };
}

function stoneBlocks(seed: number): Painter {
  return (x, y) => {
    const row = Math.floor(y / 11);
    const bw = 16 + Math.floor(hash(row, 0, seed) * 10);
    const off = Math.floor(hash(row, 1, seed) * 20);
    const xx = (x + off) % S;
    const col = Math.floor(xx / bw);
    const joint = y % 11 < 1 || xx % bw < 1;
    const tone = 0.5 + (hash(col, row, seed) - 0.5) * 0.3 + (fbm(x, y, seed) - 0.5) * 0.22;
    return [joint ? 0.42 : tone, joint ? 0.8 : 0, hash(col, row, seed + 5)];
  };
}

function noiseLayer(seed: number, amp: number, speckle = 0): Painter {
  return (x, y) => {
    const n = fbm(x, y, seed) - 0.5;
    const s = speckle && hash(x, y, seed + 11) < speckle ? (hash(x, y, seed + 12) - 0.5) * 0.6 : 0;
    return [0.5 + n * amp + s, 0, hash(x >> 2, y >> 2, seed)];
  };
}

/** Wall layers: 0 brick, 1 furness brick, 2 concrete, 3 glass, 4 rowhouse brick, 5 stucco, 6 stone, 7 roof gravel */
export function makeWallTextures(): THREE.DataArrayTexture {
  const layers = [
    layer(bricks(8, 3, 1.2, 11)),
    layer(bricks(8, 3, 1.2, 23, 0.26)),
    layer(concretePanels(31)),
    layer(glassGrid(41)),
    layer(bricks(8, 3, 1.2, 53, 0.22)),
    layer(noiseLayer(61, 0.14)),
    layer(stoneBlocks(71)),
    layer(noiseLayer(81, 0.25, 0.25)),
  ];
  return pack(layers, true);
}

/** Ground layers indexed by GROUND id: base, grass, water, road, sidewalk, path, brick, parking, pitch, rail */
export function makeGroundTextures(): THREE.DataArrayTexture {
  const base: Painter = (x, y) => {
    const n = fbm(x, y, 101) - 0.5;
    const blade = (hash(x, y, 103) - 0.5) * 0.18;
    return [0.5 + n * 0.3 + blade, valueNoise(x, y, 4, 104) > 0.62 ? 1 : 0, 0];
  };
  const grass: Painter = (x, y) => {
    const n = fbm(x, y, 111) - 0.5;
    const blade = (hash(x, y, 113) - 0.5) * 0.3;
    return [0.5 + n * 0.22 + blade, 0, valueNoise(x, y, 8, 114)];
  };
  const water: Painter = (x, y) => {
    const n = valueNoise(x, y, 4, 121) * 0.6 + valueNoise(x, y, 8, 122) * 0.4;
    return [0.5 + (n - 0.5) * 0.5, n > 0.68 ? 1 : 0, 0];
  };
  const road: Painter = (x, y) => {
    const n = fbm(x, y, 131) - 0.5;
    const grit = (hash(x, y, 133) - 0.5) * 0.25;
    const crack = Math.abs(valueNoise(x, y, 4, 134) - 0.5) < 0.012 ? -0.25 : 0;
    return [0.5 + n * 0.18 + grit + crack, 0, 0];
  };
  const slabs = (seed: number, size: number): Painter => (x, y) => {
    const joint = x % size < 1 || y % size < 1;
    const tone = 0.5 + (hash(Math.floor(x / size), Math.floor(y / size), seed) - 0.5) * 0.14 + (fbm(x, y, seed) - 0.5) * 0.14;
    return [joint ? 0.32 : tone, joint ? 1 : 0, 0];
  };
  const herring: Painter = (x, y) => {
    // basket-weave brick paving
    const cell = 16;
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    const lx = x % cell;
    const ly = y % cell;
    const horiz = (cx + cy) % 2 === 0;
    const a = horiz ? ly : lx;
    const b = horiz ? lx : ly;
    const joint = a % 8 < 1 || b < 1;
    const tone = 0.5 + (hash(cx * 2 + (a >> 3), cy, 141) - 0.5) * 0.35;
    return [joint ? 0.62 : tone + (fbm(x, y, 142) - 0.5) * 0.1, joint ? 1 : 0, 0];
  };
  const pitch: Painter = (x, y) => {
    const stripe = Math.floor(x / 16) % 2;
    return [0.5 + (stripe ? 0.06 : -0.06) + (hash(x, y, 151) - 0.5) * 0.12, 0, 0];
  };
  const rail: Painter = (x, y) => {
    const tie = y % 10 < 3;
    const railLine = Math.abs(x - 20) < 2 || Math.abs(x - 44) < 2;
    const ballast = (hash(x, y, 161) - 0.5) * 0.4;
    return [railLine ? 0.8 : tie ? 0.38 : 0.5 + ballast, railLine ? 1 : tie ? 0.5 : 0, 0];
  };
  const layers = [
    layer(base),
    layer(grass),
    layer(water),
    layer(road),
    layer(slabs(171, 32)),
    layer(slabs(181, 21)),
    layer(herring),
    layer(road),
    layer(pitch),
    layer(rail),
  ];
  return pack(layers, true);
}

function pack(layers: Uint8Array[], mip: boolean): THREE.DataArrayTexture {
  const data = new Uint8Array(S * S * 4 * layers.length);
  layers.forEach((l, i) => data.set(l, i * S * S * 4));
  const t = new THREE.DataArrayTexture(data, S, S, layers.length);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.generateMipmaps = mip;
  t.anisotropy = 1;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/** Tree canopy sprite: RGBA, alpha-tested. */
/** Leaf-cluster atlas: 4 sprites side by side (256x64). R = shade, G = per-leaf random, A = mask. */
export function makeLeafTexture(): THREE.DataTexture {
  const W = 256;
  const H = 64;
  const data = new Uint8Array(W * H * 4);
  let seed = 9001;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let v = 0; v < 4; v++) {
    const leaves: { x: number; y: number; a: number; l: number; w: number; g: number }[] = [];
    for (let k = 0; k < 70; k++) {
      // clumped toward the middle, flatter bottom
      const ang = rnd() * Math.PI * 2;
      const rr = Math.sqrt(rnd()) * 0.44;
      leaves.push({ x: 0.5 + Math.cos(ang) * rr, y: 0.52 + Math.sin(ang) * rr * 0.9, a: rnd() * Math.PI, l: 0.055 + rnd() * 0.04, w: 0.025 + rnd() * 0.015, g: rnd() });
    }
    for (let y = 0; y < H; y++)
      for (let x = 0; x < 64; x++) {
        const u = (x + 0.5) / 64;
        const t = (y + 0.5) / H;
        let hit = -1;
        for (let k = leaves.length - 1; k >= 0; k--) {
          const L = leaves[k]!;
          const dx = u - L.x;
          const dy = t - L.y;
          const c = Math.cos(L.a);
          const sn = Math.sin(L.a);
          const a1 = (dx * c + dy * sn) / L.l;
          const a2 = (-dx * sn + dy * c) / L.w;
          if (a1 * a1 + a2 * a2 < 1) {
            hit = k;
            break;
          }
        }
        const i = (y * W + v * 64 + x) * 4;
        if (hit < 0) continue;
        const L = leaves[hit]!;
        const shade = 0.45 + 0.35 * (1 - t) + (L.g - 0.5) * 0.3;
        data[i] = Math.round(Math.max(0, Math.min(1, shade)) * 255);
        data[i + 1] = Math.round(L.g * 255);
        data[i + 3] = 255;
      }
  }
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Soft radial falloff for lamp light pools and blob shadows. */
export function makeRadialTexture(): THREE.DataTexture {
  const W = 64;
  const data = new Uint8Array(W * W * 4);
  for (let y = 0; y < W; y++)
    for (let x = 0; x < W; x++) {
      const r = Math.hypot((x + 0.5) / W - 0.5, (y + 0.5) / W - 0.5) * 2;
      const a = Math.max(0, 1 - r);
      const i = (y * W + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 255;
      data[i + 3] = Math.round(a * a * 255);
    }
  const t = new THREE.DataTexture(data, W, W, THREE.RGBAFormat);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
