// Pulls facade photos for the landmarks from Wikimedia Commons (run locally; needs internet).
//
//   npm run commons                      # all landmarks
//   npm run commons -- --only college-hall,irvine
//   npm run commons -- --dry-run         # list what it would pick, download nothing
//   npm run commons -- --max 3           # photos per building (default 4)
//
// Then `npm run assets` turns them into game textures.
//
// How it picks:
//   - searches Commons for each building, keeps JPEG/PNG photos >= 1000 px wide
//   - licenses: CC0 / public domain / CC BY / CC BY-SA only (no NonCommercial, no NoDerivatives)
//   - needs a camera location on the file page; the bearing from the building to the camera
//     decides which wall the photo shows (camera within 15-250 m of the building)
//   - skips black-and-white / sepia shots (old photos show a campus that no longer exists)
//   - picks the best photo per side, keeping chosen photos >= 80 degrees apart
//   - auto-crops sky off the top and a sliver off the edges
// Credits (author, license, link) go into facade.json and end up in the in-game credits.
// Photos it writes are named commons-*.jpg; your own photos in the same folder are left alone.
//
// Want them straight instead of auto-cropped? Each building folder gets _review.jpg with a 10%
// grid. Send those to Claude (or use tools/facade-picker.html) to get exact corners.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { ORIGIN } from '../shared/config';
import { makeProjector } from '../shared/enu';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const API = 'https://commons.wikimedia.org/w/api.php';
const UA = 'pennsim-facade-fetch/0.1 (personal non-commercial campus model; one-off)';
const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const ONLY = (() => {
  const i = args.indexOf('--only');
  return i >= 0 ? new Set(args[i + 1]!.split(',')) : null;
})();
const MAX = (() => {
  const i = args.indexOf('--max');
  return i >= 0 ? Math.max(1, Number(args[i + 1]) || 4) : 4;
})();

const SEARCHES: Record<string, string[]> = {
  'college-hall': ['College Hall University of Pennsylvania', 'College Hall Penn Philadelphia'],
  'fisher-fine-arts': ['Fisher Fine Arts Library', 'Furness Library University of Pennsylvania', 'Furness Building Penn'],
  'van-pelt': ['Van Pelt Library University of Pennsylvania', 'Van Pelt-Dietrich Library'],
  irvine: ['Irvine Auditorium', 'Irvine Auditorium University of Pennsylvania'],
  'houston-hall': ['Houston Hall University of Pennsylvania', 'Houston Hall Penn'],
  quad: ['Quadrangle University of Pennsylvania', 'Memorial Tower University of Pennsylvania', 'Penn Quadrangle dormitories'],
  harnwell: ['Harnwell College House'],
  harrison: ['Harrison College House'],
  rodin: ['Rodin College House'],
  'franklin-field': ['Franklin Field Philadelphia', 'Franklin Field University of Pennsylvania'],
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(params: Record<string, string>): Promise<any> {
  const url = `${API}?${new URLSearchParams({ format: 'json', formatversion: '2', maxlag: '5', ...params })}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60_000) });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      if (j.error?.code === 'maxlag') throw new Error('maxlag');
      if (j.error) throw new Error(`${j.error.code}: ${j.error.info}`);
      return j;
    } catch (e) {
      if (attempt === 4) throw e;
      await sleep(3000 * (attempt + 1));
    }
  }
}

async function download(url: string): Promise<Buffer> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(90_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt === 3) throw e;
      await sleep(4000 * (attempt + 1));
    }
  }
  throw new Error('unreachable');
}

const stripHtml = (s: string) => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

interface Candidate {
  title: string;
  thumb: string;
  width: number;
  height: number;
  license: string;
  licenseUrl: string;
  author: string;
  page: string;
  year: number | null;
  cam: { lat: number; lon: number } | null;
  bearing: number;
  dist: number;
  score: number;
  colorful?: number;
}

function licenseOk(l: string): boolean {
  if (/\bNC\b|\bND\b|non-?commercial|no ?deriv/i.test(l)) return false;
  return /CC0|public domain|^PD|CC BY(-SA)? ?\d|CC-BY|Attribution/i.test(l);
}

function bearingDeg(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const toR = Math.PI / 180;
  const y = Math.sin((b.lon - a.lon) * toR) * Math.cos(b.lat * toR);
  const x = Math.cos(a.lat * toR) * Math.sin(b.lat * toR) - Math.sin(a.lat * toR) * Math.cos(b.lat * toR) * Math.cos((b.lon - a.lon) * toR);
  return ((Math.atan2(y, x) / toR) + 360) % 360;
}

function distM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const toR = Math.PI / 180;
  const dlat = (b.lat - a.lat) * toR;
  const dlon = (b.lon - a.lon) * toR;
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dlon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

const angDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

async function search(q: string): Promise<string[]> {
  const j = await api({ action: 'query', list: 'search', srsearch: q, srnamespace: '6', srlimit: '50' });
  return (j.query?.search ?? []).map((s: any) => s.title as string);
}

async function details(titles: string[]): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < titles.length; i += 40) {
    const j = await api({
      action: 'query',
      titles: titles.slice(i, i + 40).join('|'),
      prop: 'imageinfo|coordinates',
      iiprop: 'url|size|mime|extmetadata',
      iiurlwidth: '1600',
      coprimary: 'all',
      colimit: 'max',
    });
    out.push(...(j.query?.pages ?? []));
    await sleep(300);
  }
  return out;
}

/** How colorful a photo is (0 = grayscale). Hasler-Süsstrunk metric on a small thumbnail. */
async function colorfulness(buf: Buffer): Promise<number> {
  const { data } = await sharp(buf).resize(160, 160, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  let mrg = 0;
  let myb = 0;
  const rg: number[] = [];
  const yb: number[] = [];
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    rg.push(r - g);
    yb.push(0.5 * (r + g) - b);
    mrg += r - g;
    myb += 0.5 * (r + g) - b;
    n++;
  }
  mrg /= n;
  myb /= n;
  const sd = (arr: number[], m: number) => Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length);
  return Math.hypot(sd(rg, mrg), sd(yb, myb)) + 0.3 * Math.hypot(mrg, myb);
}

/** Fraction of rows from the top that are sky (bright/blue, smooth), capped at 45%. */
async function skyCrop(buf: Buffer): Promise<number> {
  const W = 200;
  const { data, info } = await sharp(buf).resize(W).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const H = info.height;
  let cut = 0;
  for (let y = 0; y < H * 0.45; y++) {
    let sky = 0;
    for (let x = 1; x < W; x++) {
      const i = (y * W + x) * 3;
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      const lum = 0.3 * r + 0.59 * g + 0.11 * b;
      const edge = Math.abs(lum - (0.3 * data[i - 3]! + 0.59 * data[i - 2]! + 0.11 * data[i - 1]!));
      if (edge < 8 && ((b > r + 8 && lum > 110) || lum > 205)) sky++;
    }
    if (sky / W > 0.55) cut = y + 1;
    else if (y > cut + 3) break;
  }
  return Math.min(0.45, cut / H);
}

async function main() {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'public/data/manifest.json'), 'utf8')) as {
    heroes: { slug: string; name: string; x: number; z: number }[];
  };
  const P = makeProjector(ORIGIN);
  const seen = new Set<string>();
  const heroes = manifest.heroes.filter((h) => !seen.has(h.slug) && seen.add(h.slug) && SEARCHES[h.slug] && (!ONLY || ONLY.has(h.slug)));
  console.log(`Commons facade fetch for ${heroes.length} landmarks${DRY ? ' (dry run)' : ''}`);
  let total = 0;

  for (const h of heroes) {
    const center = P.fromXZ(h.x, h.z);
    const titles = new Set<string>();
    for (const q of SEARCHES[h.slug]!) for (const t of await search(q)) titles.add(t);
    const pages = await details([...titles]);
    const cands: Candidate[] = [];
    let noCam = 0;
    let badLicense = 0;
    for (const p of pages) {
      const ii = p.imageinfo?.[0];
      if (!ii || !/jpeg|png/.test(ii.mime) || ii.width < 1000) continue;
      const md = ii.extmetadata ?? {};
      const license = stripHtml(md.LicenseShortName?.value ?? '');
      if (!licenseOk(license)) {
        badLicense++;
        continue;
      }
      const coords = (p.coordinates ?? []) as { lat: number; lon: number; primary?: boolean | string }[];
      const camC = coords.find((c) => c.primary !== undefined && c.primary !== false) ?? coords[0];
      if (!camC) {
        noCam++;
        continue;
      }
      const cam = { lat: camC.lat, lon: camC.lon };
      const dist = distM(center, cam);
      if (dist < 15 || dist > 250) continue;
      const yearM = String(md.DateTimeOriginal?.value ?? '').match(/(1[89]\d\d|20\d\d)/);
      const year = yearM ? Number(yearM[1]) : null;
      let score = Math.min(1, ii.width / 2400) + (ii.width > ii.height ? 0.4 : 0);
      score += dist >= 25 && dist <= 130 ? 1 : 0.3;
      score += year === null ? 0 : year >= 2008 ? 0.8 : year >= 1990 ? 0.3 : -1.5;
      cands.push({
        title: p.title,
        thumb: ii.thumburl ?? ii.url,
        width: ii.width,
        height: ii.height,
        license,
        licenseUrl: md.LicenseUrl?.value ?? '',
        author: stripHtml(md.Artist?.value ?? 'Unknown').slice(0, 120),
        page: ii.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title)}`,
        year,
        cam,
        bearing: bearingDeg(center, cam),
        dist,
        score,
      });
    }
    cands.sort((a, b) => b.score - a.score);
    console.log(`\n${h.slug}: ${titles.size} search hits, ${cands.length} usable (${noCam} without camera location, ${badLicense} with restrictive licenses)`);

    // check the top few for color (skip B&W/sepia), then pick well-separated sides
    const picked: Candidate[] = [];
    for (const c of cands.slice(0, 14)) {
      if (picked.length >= MAX) break;
      if (picked.some((p) => angDiff(p.bearing, c.bearing) < 80)) continue;
      if (!DRY) {
        try {
          const small = await download(c.thumb.replace(/\/\d+px-/, '/320px-'));
          c.colorful = await colorfulness(small);
          if (c.colorful < 18) {
            console.log(`  skip (black & white / faded): ${c.title}`);
            continue;
          }
        } catch (e) {
          console.log(`  skip (download failed): ${c.title}: ${(e as Error).message}`);
          continue;
        }
        await sleep(400);
      }
      picked.push(c);
    }
    if (!picked.length) {
      console.log('  nothing usable; this building keeps its procedural walls');
      continue;
    }
    const dir = join(ROOT, 'assets', 'facades', h.slug);
    const cfgPath = join(dir, 'facade.json');
    const cfg: Record<string, any> = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, 'utf8')) : {};
    if (!DRY) {
      mkdirSync(dir, { recursive: true });
      // replace previous Commons picks, keep your own photos and their settings
      for (const f of readdirSync(dir)) if (f.startsWith('commons-')) rmSync(join(dir, f));
      for (const k of Object.keys(cfg)) if (k.startsWith('commons-')) delete cfg[k];
    }
    const reviews: { file: string; buf: Buffer }[] = [];
    for (const c of picked) {
      const facing = Math.round(c.bearing);
      const file = `commons-${facing.toString().padStart(3, '0')}.jpg`;
      console.log(`  ${file}: faces ${facing}°, ${Math.round(c.dist)} m away, ${c.license}, by ${c.author}${c.year ? `, ${c.year}` : ''}\n    ${c.page}`);
      if (DRY) continue;
      const buf = await download(c.thumb);
      const jpg = await sharp(buf).rotate().jpeg({ quality: 88 }).toBuffer();
      writeFileSync(join(dir, file), jpg);
      const top = await skyCrop(jpg);
      cfg[file] = {
        facing,
        crop: { top: +top.toFixed(3), bottom: 0.04, left: 0.04, right: 0.04 },
        credit: { author: c.author, license: c.license, licenseUrl: c.licenseUrl, source: c.page, title: c.title.replace(/^File:/, '') },
      };
      reviews.push({ file, buf: jpg });
      total++;
      await sleep(500);
    }
    if (!DRY) {
      writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
      await writeReview(join(dir, '_review.jpg'), reviews);
    }
  }
  console.log(`\nDone: ${total} photos. Now run: npm run assets`);
}

/** Contact sheet with a labelled 10% grid so corners can be read off by eye. */
async function writeReview(path: string, items: { file: string; buf: Buffer }[]): Promise<void> {
  const tiles: Buffer[] = [];
  for (const it of items) {
    const resized = await sharp(it.buf).resize(900, 600, { fit: 'inside' }).toBuffer({ resolveWithObject: true });
    const { width, height } = resized.info;
    const img = sharp(resized.data);
    let grid = '';
    for (let k = 1; k < 10; k++) {
      const x = (width * k) / 10;
      const y = (height * k) / 10;
      grid += `<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="#ff0" stroke-opacity="0.55"/><line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="#ff0" stroke-opacity="0.55"/>`;
      grid += `<text x="${x + 2}" y="12" font-size="11" fill="#ff0">${k * 10}</text><text x="2" y="${y - 2}" font-size="11" fill="#ff0">${k * 10}</text>`;
    }
    grid += `<rect x="0" y="${height - 22}" width="${width}" height="22" fill="#000" fill-opacity="0.6"/><text x="6" y="${height - 6}" font-size="15" fill="#fff">${it.file}</text>`;
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${grid}</svg>`);
    tiles.push(await img.composite([{ input: svg, top: 0, left: 0 }]).png().toBuffer());
  }
  if (!tiles.length) return;
  const metas = await Promise.all(tiles.map((t) => sharp(t).metadata()));
  const W = Math.max(...metas.map((m) => m.width ?? 0));
  const H = metas.reduce((s, m) => s + (m.height ?? 0) + 8, 0);
  let y = 0;
  const comps = tiles.map((t, i) => {
    const c = { input: t, top: y, left: 0 };
    y += (metas[i]!.height ?? 0) + 8;
    return c;
  });
  await sharp({ create: { width: W, height: H, channels: 3, background: '#111' } }).composite(comps).jpeg({ quality: 80 }).toFile(path);
}

main().catch((e) => {
  console.error(`\ncommons fetch failed: ${(e as Error).message}`);
  process.exit(1);
});
