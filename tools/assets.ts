// Asset pipeline: your facade photos and optional .glb models -> game-ready files.
//
//   npm run assets
//
// Facades: drop photos in assets/facades/<building-slug>/  (slugs: see data/hero/registry.json)
//   - Name a photo after the direction the wall FACES: north.jpg, east.jpg, south.jpg, west.jpg
//     (also nw/ne/sw/se). Or give any name and set "facing" (compass degrees) in facade.json.
//   - Optional facade.json in the same folder:
//       { "front.jpg": { "facing": 0, "corners": [[x,y],[x,y],[x,y],[x,y]] } }
//     corners = top-left, top-right, bottom-right, bottom-left of the wall in the photo, in source
//     pixels. They straighten out the perspective. tools/facade-picker.html lets you click them.
//   - Output is shrunk to <=256 px and palette-quantized so it sits in the PS2 look.
//
// Models: assets/hero/<slug>.glb replaces a landmark; assets/statues/<slug>.glb replaces a statue
//   (slugs: heart, zipper, mop-bench, compass, franklin-statue). Model origin = footprint center /
//   statue spot, +x east, -z north, y up, 1 unit = 1 m.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SRC = join(ROOT, 'assets');
const PUB = join(ROOT, 'public');
const MAX = 256;

const DIRS: Record<string, number> = { north: 0, ne: 45, east: 90, se: 135, south: 180, sw: 225, west: 270, nw: 315 };

interface FacadeCfg {
  facing?: number | string;
  corners?: [number, number][];
  /** fractions of the image to trim (used when there are no corners), e.g. { top: 0.3 } */
  crop?: { top?: number; bottom?: number; left?: number; right?: number };
  credit?: { author: string; license: string; licenseUrl?: string; source: string; title?: string };
}

/** Solve the homography that maps dst (unit square scaled to w,h) -> src corners. */
function homography(src: [number, number][], w: number, h: number): number[] {
  const dst: [number, number][] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i]!;
    const [u, v] = src[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  // gaussian elimination
  const n = 8;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[p]![c]!)) p = r;
    [A[c], A[p]] = [A[p]!, A[c]!];
    [b[c], b[p]] = [b[p]!, b[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      for (let k = c; k < n; k++) A[r]![k]! -= f * A[c]![k]!;
      b[r]! -= f * b[c]!;
    }
  }
  return [...b.map((v, i) => v / A[i]![i]!), 1];
}

async function rectify(file: string, corners: [number, number][]): Promise<ReturnType<typeof sharp>> {
  const img = sharp(file).rotate().ensureAlpha();
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const d = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const [tl, tr, br, bl] = corners as [[number, number], [number, number], [number, number], [number, number]];
  const wPx = (d(tl, tr) + d(bl, br)) / 2;
  const hPx = (d(tl, bl) + d(tr, br)) / 2;
  const scale = Math.min(1, MAX / Math.max(wPx, hPx)) * 2; // supersample 2x, shrink later
  const W = Math.max(8, Math.round(wPx * scale));
  const H = Math.max(8, Math.round(hPx * scale));
  const Hm = homography(corners, W, H);
  const out = Buffer.alloc(W * H * 4);
  const C = info.channels;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const den = Hm[6]! * x + Hm[7]! * y + Hm[8]!;
      const u = (Hm[0]! * x + Hm[1]! * y + Hm[2]!) / den;
      const v = (Hm[3]! * x + Hm[4]! * y + Hm[5]!) / den;
      const x0 = Math.max(0, Math.min(info.width - 2, Math.floor(u)));
      const y0 = Math.max(0, Math.min(info.height - 2, Math.floor(v)));
      const fx = Math.max(0, Math.min(1, u - x0));
      const fy = Math.max(0, Math.min(1, v - y0));
      for (let ch = 0; ch < 4; ch++) {
        const p = (yy: number, xx: number) => data[(yy * info.width + xx) * C + ch]!;
        const top = p(y0, x0) * (1 - fx) + p(y0, x0 + 1) * fx;
        const bot = p(y0 + 1, x0) * (1 - fx) + p(y0 + 1, x0 + 1) * fx;
        out[(y * W + x) * 4 + ch] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  return sharp(out, { raw: { width: W, height: H, channels: 4 } });
}

async function main() {
  const manifest: {
    facades: Record<string, { url: string; facing: number; width: number; height: number; credit?: FacadeCfg['credit'] }[]>;
    hero: string[];
    statues: string[];
    credits: string[];
  } = { facades: {}, hero: [], statues: [], credits: [] };
  for (const d of ['facades', 'hero', 'statues']) rmSync(join(PUB, d), { recursive: true, force: true });

  const facDir = join(SRC, 'facades');
  if (existsSync(facDir)) {
    for (const slug of readdirSync(facDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
      const dir = join(facDir, slug);
      const cfgPath = join(dir, 'facade.json');
      const cfg: Record<string, FacadeCfg> = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, 'utf8')) : {};
      const photos = readdirSync(dir).filter((f) => /\.(jpe?g|png|webp|heic)$/i.test(f) && !f.startsWith('_'));
      for (const f of photos) {
        const c = cfg[f] ?? {};
        const stem = basename(f, extname(f)).toLowerCase();
        let facing = typeof c.facing === 'number' ? c.facing : DIRS[String(c.facing ?? stem).toLowerCase()];
        if (facing === undefined) {
          console.warn(`  ${slug}/${f}: can't tell which way it faces. Name it north/east/south/west.jpg or set "facing" in facade.json. Skipped.`);
          continue;
        }
        let img = c.corners?.length === 4 ? await rectify(join(dir, f), c.corners) : sharp(join(dir, f)).rotate();
        if (!c.corners && c.crop) {
          const buf = await img.toBuffer({ resolveWithObject: true });
          const { width: w, height: h } = buf.info;
          const l = Math.round(w * (c.crop.left ?? 0));
          const t = Math.round(h * (c.crop.top ?? 0));
          const cw = Math.max(8, w - l - Math.round(w * (c.crop.right ?? 0)));
          const ch = Math.max(8, h - t - Math.round(h * (c.crop.bottom ?? 0)));
          img = sharp(buf.data).extract({ left: l, top: t, width: cw, height: ch });
        }
        img = img.resize({ width: MAX, height: MAX, fit: 'inside', withoutEnlargement: true });
        const outDir = join(PUB, 'facades', slug);
        mkdirSync(outDir, { recursive: true });
        const outName = `${stem}.png`;
        const meta = await img.png({ palette: true, colors: 48, dither: 0.6 }).toFile(join(outDir, outName));
        (manifest.facades[slug] ??= []).push({ url: `facades/${slug}/${outName}`, facing, width: meta.width, height: meta.height, ...(c.credit ? { credit: c.credit } : {}) });
        if (c.credit) manifest.credits.push(`${slug}: "${c.credit.title ?? f}" by ${c.credit.author}, ${c.credit.license} (${c.credit.source})`);
        console.log(`  facade ${slug}/${f} -> ${meta.width}x${meta.height}, facing ${facing}°${c.corners ? ', rectified' : ''}`);
      }
    }
  }
  for (const kind of ['hero', 'statues'] as const) {
    const dir = join(SRC, kind);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.glb'))) {
      mkdirSync(join(PUB, kind), { recursive: true });
      copyFileSync(join(dir, f), join(PUB, kind, f));
      manifest[kind].push(basename(f, '.glb'));
      console.log(`  ${kind} model ${f}`);
    }
  }
  writeFileSync(join(PUB, 'assets-manifest.json'), JSON.stringify(manifest, null, 2));
  if (manifest.credits.length) {
    mkdirSync(join(PUB, 'facades'), { recursive: true });
    writeFileSync(
      join(PUB, 'facades', 'CREDITS.md'),
      `# Facade photo credits\n\nThese textures are modified (cropped, perspective-corrected, downscaled, color-reduced) versions of the photos below.\nEach texture is available under the same license as its source photo.\n\n${manifest.credits.map((c) => `- ${c}`).join('\n')}\n`,
    );
  }
  const n = Object.values(manifest.facades).flat().length;
  console.log(`assets: ${n} facade photos, ${manifest.hero.length} hero models, ${manifest.statues.length} statue models`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
