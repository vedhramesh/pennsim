// Pulls Philadelphia's 2022 city LiDAR (PASDA, public) for the campus and crunches it down to
// three 1 m height grids in game coordinates. The raw tiles are hundreds of MB to ~1.7 GB each.
// They're streamed and processed on the fly, never saved to disk.
//
//   npm run fetch:lidar -- --dry-run   -> which tiles, how many GB (asks the server for sizes only)
//   npm run fetch:lidar                -> data/raw/lidar.bin.gz  (~5-15 MB; send this file)
//
// Safe to Ctrl+C or lose wifi: finished tiles are checkpointed in data/raw/lidar/, and a rerun
// only does the tiles still missing. A tile that dies halfway restarts that tile only.
//
// Source: City of Philadelphia 2022 LiDAR (Eagleview/Merrick), hosted by PASDA.
// PA State Plane South (NAD83 2011), US survey feet; NAVD88 (GEOID18) feet. LAS 1.4, format 6.
// Classes: 1 unclassified (buildings + trees), 2 ground, 9 water, 17 bridge deck, 7/18 noise, 20 ignored ground.

import { createGzip } from 'node:zlib';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { ORIGIN } from '../shared/config';
import { makeProjector } from '../shared/enu';

const INDEX_BASE = process.env.LIDAR_INDEX_BASE ?? 'https://www.pasda.psu.edu/download/phillyLiDAR/2022/Metadata_and_Reports/ESRI_shapefiles';
const LAS_BASE = process.env.LIDAR_LAS_BASE ?? 'https://www.pasda.psu.edu/download/phillyLiDAR/2022/LAS/Classified_LAS';
const DRY = process.argv.includes('--dry-run');
const CONC = Number(process.argv.find((a) => a.startsWith('--parallel='))?.split('=')[1] ?? 2);

// Game-coordinate box to sample: the playable area plus ~150 m (x = east, z = -north, meters).
const BOX = { x0: -1000, z0: -640, x1: 1260, z1: 760 };
const CELL = 1;
const W = Math.round((BOX.x1 - BOX.x0) / CELL);
const H = Math.round((BOX.z1 - BOX.z0) / CELL);

const RAW = join(process.cwd(), 'data', 'raw');
const WORK = join(RAW, 'lidar');
const OUT = join(RAW, 'lidar.bin.gz');
const FT = 1200 / 3937; // US survey foot in meters

const log = (...a: unknown[]) => console.log(...a);
const gb = (n: number) => `${(n / 1e9).toFixed(2)} GB`;

// ---------------------------------------------------------------- projection
// EPSG:2272/6565-style Lambert Conformal Conic, PA South, GRS80, output in US feet.
function makeLcc() {
  const a = 6378137;
  const f = 1 / 298.257222101;
  const e = Math.sqrt(f * (2 - f));
  const d = Math.PI / 180;
  const p1 = (40 + 58 / 60) * d;
  const p2 = (39 + 56 / 60) * d;
  const p0 = (39 + 20 / 60) * d;
  const l0 = -(77 + 45 / 60) * d;
  const m = (p: number) => Math.cos(p) / Math.sqrt(1 - e * e * Math.sin(p) ** 2);
  const t = (p: number) => Math.tan(Math.PI / 4 - p / 2) / ((1 - e * Math.sin(p)) / (1 + e * Math.sin(p))) ** (e / 2);
  const n = (Math.log(m(p1)) - Math.log(m(p2))) / (Math.log(t(p1)) - Math.log(t(p2)));
  const F = m(p1) / (n * t(p1) ** n);
  const r0 = a * F * t(p0) ** n;
  return (lat: number, lon: number): [number, number] => {
    const r = a * F * t(lat * d) ** n;
    const th = n * (lon * d - l0);
    return [(r * Math.sin(th) + 600000) / FT, (r0 - r * Math.cos(th)) / FT];
  };
}

/** Quadratic fit state-plane feet -> game x/z, good to millimetres over the box. */
function makeTransform() {
  const proj = makeProjector(ORIGIN);
  const lcc = makeLcc();
  const S: [number, number, number, number][] = [];
  for (let i = 0; i <= 8; i++)
    for (let j = 0; j <= 8; j++) {
      const x = BOX.x0 + ((BOX.x1 - BOX.x0) * i) / 8;
      const z = BOX.z0 + ((BOX.z1 - BOX.z0) * j) / 8;
      const ll = proj.fromXZ(x, z);
      const [X, Y] = lcc(ll.lat, ll.lon);
      S.push([X, Y, x, z]);
    }
  const cx = S.reduce((s, q) => s + q[0], 0) / S.length;
  const cy = S.reduce((s, q) => s + q[1], 0) / S.length;
  const sc = 1 / 4000;
  const terms = (X: number, Y: number) => {
    const u = (X - cx) * sc;
    const v = (Y - cy) * sc;
    return [1, u, v, u * u, u * v, v * v];
  };
  const solve = (k: 2 | 3) => {
    const A = Array.from({ length: 6 }, () => new Array(7).fill(0));
    for (const q of S) {
      const t = terms(q[0], q[1]);
      for (let r = 0; r < 6; r++) {
        for (let c = 0; c < 6; c++) A[r]![c] += t[r]! * t[c]!;
        A[r]![6] += t[r]! * q[k];
      }
    }
    for (let c = 0; c < 6; c++) {
      let p = c;
      for (let r = c + 1; r < 6; r++) if (Math.abs(A[r]![c]) > Math.abs(A[p]![c])) p = r;
      [A[c], A[p]] = [A[p]!, A[c]!];
      for (let r = 0; r < 6; r++) {
        if (r === c) continue;
        const m = A[r]![c] / A[c]![c];
        for (let cc = c; cc < 7; cc++) A[r]![cc] -= m * A[c]![cc];
      }
    }
    return A.map((row, r) => row[6] / row[r]!);
  };
  const kx = solve(2);
  const kz = solve(3);
  const fn = (X: number, Y: number): [number, number] => {
    const u = (X - cx) * sc;
    const v = (Y - cy) * sc;
    const uu = u * u;
    const uv = u * v;
    const vv = v * v;
    return [
      kx[0]! + kx[1]! * u + kx[2]! * v + kx[3]! * uu + kx[4]! * uv + kx[5]! * vv,
      kz[0]! + kz[1]! * u + kz[2]! * v + kz[3]! * uu + kz[4]! * uv + kz[5]! * vv,
    ];
  };
  let worst = 0;
  for (const q of S) {
    const [x, z] = fn(q[0], q[1]);
    worst = Math.max(worst, Math.hypot(x - q[2], z - q[3]));
  }
  const corners = [
    [BOX.x0, BOX.z0],
    [BOX.x1, BOX.z0],
    [BOX.x0, BOX.z1],
    [BOX.x1, BOX.z1],
  ].map(([x, z]) => {
    const ll = proj.fromXZ(x!, z!);
    return lcc(ll.lat, ll.lon);
  });
  return { fn, worst, corners };
}

// ---------------------------------------------------------------- tile index (shapefile)
async function getBuf(url: string, cache: string): Promise<Buffer> {
  if (existsSync(cache)) return readFileSync(cache);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  writeFileSync(cache, b);
  return b;
}

interface Tile {
  name: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

async function tileIndex(): Promise<Tile[]> {
  const shp = await getBuf(`${INDEX_BASE}/Philadelphia_Tiles.shp`, join(WORK, 'Philadelphia_Tiles.shp'));
  const dbf = await getBuf(`${INDEX_BASE}/Philadelphia_Tiles.dbf`, join(WORK, 'Philadelphia_Tiles.dbf'));
  // .dbf: field table, then fixed-width records
  const nRec = dbf.readUInt32LE(4);
  const hLen = dbf.readUInt16LE(8);
  const rLen = dbf.readUInt16LE(10);
  const fields: { name: string; len: number; off: number }[] = [];
  let off = 1;
  for (let p = 32; dbf[p] !== 0x0d && p < hLen; p += 32) {
    const name = dbf.toString('latin1', p, p + 11).replace(/\0.*$/, '');
    const len = dbf[p + 16]!;
    fields.push({ name, len, off });
    off += len;
  }
  const rows: string[][] = [];
  for (let i = 0; i < nRec; i++) {
    const base = hLen + i * rLen;
    rows.push(fields.map((fl) => dbf.toString('latin1', base + fl.off, base + fl.off + fl.len).trim()));
  }
  const nameOf = (row: string[]): string | null => {
    for (const v of row) {
      const m = /Philadelphia_(\d+)/i.exec(v);
      if (m) return `Philadelphia_${m[1]}`;
    }
    for (const v of row) if (/^\d{3}$/.test(v) && +v >= 100 && +v <= 999) return `Philadelphia_${v}`;
    return null;
  };
  // .shp: 100-byte header, then records; each polygon record starts with its bbox
  const tiles: Tile[] = [];
  let p = 100;
  let i = 0;
  while (p + 8 <= shp.length) {
    const len = shp.readInt32BE(p + 4) * 2;
    const c = p + 8;
    const type = shp.readInt32LE(c);
    if (type !== 0) {
      const name = nameOf(rows[i] ?? []);
      if (name) tiles.push({ name, minX: shp.readDoubleLE(c + 4), minY: shp.readDoubleLE(c + 12), maxX: shp.readDoubleLE(c + 20), maxY: shp.readDoubleLE(c + 28) });
    }
    p = c + len;
    i++;
  }
  if (!tiles.length) {
    log('Could not find tile names in the index. Send Claude this:');
    log(JSON.stringify({ fields: fields.map((f) => f.name), sample: rows.slice(0, 3) }));
    process.exit(1);
  }
  return tiles;
}

// ---------------------------------------------------------------- grids
interface Acc {
  ox: number; // cell offset of this accumulator in the global grid
  oz: number;
  w: number;
  h: number;
  gSum: Float64Array;
  gCnt: Uint16Array;
  top: Float32Array;
  brg: Float32Array;
}
const makeAcc = (ox: number, oz: number, w: number, h: number): Acc => ({
  ox,
  oz,
  w,
  h,
  gSum: new Float64Array(w * h),
  gCnt: new Uint16Array(w * h),
  top: new Float32Array(w * h).fill(-1e9),
  brg: new Float32Array(w * h).fill(-1e9),
});

function merge(into: Acc, a: Acc) {
  for (let j = 0; j < a.h; j++)
    for (let i = 0; i < a.w; i++) {
      const s = j * a.w + i;
      const d = (j + a.oz - into.oz) * into.w + (i + a.ox - into.ox);
      into.gSum[d] = into.gSum[d]! + a.gSum[s]!;
      into.gCnt[d] = Math.min(65535, into.gCnt[d]! + a.gCnt[s]!);
      if (a.top[s]! > into.top[d]!) into.top[d] = a.top[s]!;
      if (a.brg[s]! > into.brg[d]!) into.brg[d] = a.brg[s]!;
    }
}

const CK = join(WORK, 'checkpoint.bin');
const CKJ = join(WORK, 'checkpoint.json');
function saveCk(g: Acc, done: string[]) {
  const parts = [g.gSum, g.gCnt, g.top, g.brg].map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength));
  writeFileSync(CK + '.tmp', Buffer.concat(parts));
  renameSync(CK + '.tmp', CK);
  writeFileSync(CKJ, JSON.stringify({ box: BOX, cell: CELL, done }));
}
function loadCk(g: Acc): string[] {
  if (!existsSync(CK) || !existsSync(CKJ)) return [];
  const j = JSON.parse(readFileSync(CKJ, 'utf8'));
  if (JSON.stringify(j.box) !== JSON.stringify(BOX) || j.cell !== CELL) return [];
  const b = readFileSync(CK);
  let o = 0;
  for (const a of [g.gSum, g.gCnt, g.top, g.brg]) {
    const n = a.byteLength;
    Buffer.from(a.buffer, a.byteOffset, n).set(b.subarray(o, o + n));
    o += n;
  }
  return j.done as string[];
}

// ---------------------------------------------------------------- one tile, streamed
async function runTile(t: Tile, xf: (X: number, Y: number) => [number, number], unit: number, label: string): Promise<Acc | null> {
  // this tile's footprint in game coords -> a small local accumulator
  const cs = [xf(t.minX, t.minY), xf(t.maxX, t.minY), xf(t.minX, t.maxY), xf(t.maxX, t.maxY)];
  const lx0 = Math.max(0, Math.floor((Math.min(...cs.map((c) => c[0])) - 3 - BOX.x0) / CELL));
  const lx1 = Math.min(W, Math.ceil((Math.max(...cs.map((c) => c[0])) + 3 - BOX.x0) / CELL));
  const lz0 = Math.max(0, Math.floor((Math.min(...cs.map((c) => c[1])) - 3 - BOX.z0) / CELL));
  const lz1 = Math.min(H, Math.ceil((Math.max(...cs.map((c) => c[1])) + 3 - BOX.z0) / CELL));
  if (lx1 <= lx0 || lz1 <= lz0) return null;

  for (let attempt = 1; attempt <= 6; attempt++) {
    const acc = makeAcc(lx0, lz0, lx1 - lx0, lz1 - lz0);
    try {
      await streamTile(t, acc, xf, unit, label);
      return acc;
    } catch (e) {
      log(`  ${label} failed (${(e as Error).message}); retry ${attempt}/5 in ${attempt * 10}s`);
      await new Promise((r) => setTimeout(r, attempt * 10000));
    }
  }
  throw new Error(`${t.name} kept failing. Rerun later; finished tiles are kept.`);
}

async function streamTile(t: Tile, acc: Acc, xf: (X: number, Y: number) => [number, number], unit: number, label: string) {
  const res = await fetch(`${LAS_BASE}/${t.name}.las`);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length') ?? 0);
  let head: Buffer | null = null;
  let hdrBuf = Buffer.alloc(0);
  let dataStart = 0;
  let recLen = 0;
  let sx = 0, sy = 0, sz = 0, ox = 0, oy = 0, oz = 0;
  let carry = Buffer.alloc(0);
  let seen = 0;
  let lastPct = -1;
  const t0 = Date.now();
  const zm = unit; // vertical in same unit as horizontal (feet for this dataset)
  const invC = 1 / CELL;

  const eat = (buf: Buffer) => {
    const n = Math.floor(buf.length / recLen);
    for (let k = 0; k < n; k++) {
      const b = k * recLen;
      // format 6+: intensity u16 @12, returns @14, class flags @15, classification @16
      const flags = buf[b + 15]!;
      if (flags & 4) continue; // withheld
      const cls = buf[b + 16]!;
      if (cls === 7 || cls === 18 || cls === 8) continue; // noise
      const X = buf.readInt32LE(b) * sx + ox;
      const Y = buf.readInt32LE(b + 4) * sy + oy;
      const [x, z] = xf(X, Y);
      const i = Math.floor((x - BOX.x0) * invC) - acc.ox;
      const j = Math.floor((z - BOX.z0) * invC) - acc.oz;
      if (i < 0 || j < 0 || i >= acc.w || j >= acc.h) continue;
      const e = (buf.readInt32LE(b + 8) * sz + oz) * zm;
      const c = j * acc.w + i;
      if (cls === 2 || cls === 9 || cls === 20) {
        acc.gSum[c] = acc.gSum[c]! + e;
        if (acc.gCnt[c]! < 65535) acc.gCnt[c]!++;
      }
      if (cls === 17 && e > acc.brg[c]!) acc.brg[c] = e;
      if (e > acc.top[c]!) acc.top[c] = e;
    }
    return n * recLen;
  };

  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    let buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    seen += buf.length;
    if (!head) {
      hdrBuf = Buffer.concat([hdrBuf, buf]);
      if (hdrBuf.length < 375) continue;
      if (hdrBuf.toString('latin1', 0, 4) !== 'LASF') throw new Error('not a LAS file');
      dataStart = hdrBuf.readUInt32LE(96);
      if (hdrBuf.length < dataStart) continue;
      head = hdrBuf;
      recLen = head.readUInt16LE(105);
      const fmt = head[104]! & 0x3f;
      if (fmt < 6 || fmt > 10) throw new Error(`point format ${fmt}; this script reads LAS 1.4 formats 6-10`);
      sx = head.readDoubleLE(131);
      sy = head.readDoubleLE(139);
      sz = head.readDoubleLE(147);
      ox = head.readDoubleLE(155);
      oy = head.readDoubleLE(163);
      oz = head.readDoubleLE(171);
      buf = head.subarray(dataStart);
    }
    if (carry.length) buf = Buffer.concat([carry, buf]);
    const used = eat(buf);
    carry = Buffer.from(buf.subarray(used));
    const pct = total ? Math.floor((seen / total) * 20) * 5 : -1;
    if (pct !== lastPct && pct >= 0) {
      lastPct = pct;
      const mbs = seen / 1e6 / Math.max(1, (Date.now() - t0) / 1000);
      log(`  ${label} ${pct}%  (${mbs.toFixed(1)} MB/s)`);
    }
  }
  if (total && seen < total) throw new Error(`connection dropped at ${((seen / total) * 100).toFixed(0)}%`);
}

// ---------------------------------------------------------------- main
async function main() {
  mkdirSync(WORK, { recursive: true });
  const { fn, worst, corners } = makeTransform();
  log(`projection fit: worst error ${(worst * 1000).toFixed(1)} mm`);
  const all = await tileIndex();
  // index coordinates: feet (~2.6M) or metres (~0.8M)?
  const unit = all[0]!.minX > 1.5e6 ? FT : 1;
  const xf = unit === FT ? fn : (X: number, Y: number) => fn(X / FT, Y / FT);
  const cX = corners.map((c) => c[0] * (unit === FT ? 1 : FT));
  const cY = corners.map((c) => c[1] * (unit === FT ? 1 : FT));
  const need = { minX: Math.min(...cX), maxX: Math.max(...cX), minY: Math.min(...cY), maxY: Math.max(...cY) };
  const tiles = all.filter((t) => t.maxX >= need.minX && t.minX <= need.maxX && t.maxY >= need.minY && t.minY <= need.maxY);
  log(`${all.length} tiles in the city index; ${tiles.length} cover campus: ${tiles.map((t) => t.name.replace('Philadelphia_', '')).join(', ')}`);

  if (DRY) {
    let sum = 0;
    for (const t of tiles) {
      const r = await fetch(`${LAS_BASE}/${t.name}.las`, { method: 'HEAD' });
      const n = Number(r.headers.get('content-length') ?? 0);
      sum += n;
      log(`  ${t.name}.las  ${gb(n)}`);
    }
    log(`total download: ${gb(sum)} (streamed, nothing big is saved to disk)`);
    return;
  }

  const g = makeAcc(0, 0, W, H);
  const done = new Set(loadCk(g));
  if (done.size) log(`resuming: ${done.size} tile(s) already done`);
  const queue = tiles.filter((t) => !done.has(t.name));
  let k = 0;
  const worker = async () => {
    while (k < queue.length) {
      const t = queue[k++]!;
      const label = `[${tiles.length - queue.length + k}/${tiles.length}] ${t.name}`;
      log(`${label} start`);
      const a = await runTile(t, xf, unit, label);
      if (a) merge(g, a);
      done.add(t.name);
      saveCk(g, [...done]);
      log(`${label} done`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(CONC, 4)) }, worker));

  // pack: decimetres in Int16, -32768 = no data
  const N = W * H;
  const ground = new Int16Array(N).fill(-32768);
  const top = new Int16Array(N).fill(-32768);
  const bridge = new Int16Array(N).fill(-32768);
  let gCells = 0;
  const gVals: number[] = [];
  for (let c = 0; c < N; c++) {
    if (g.gCnt[c]) {
      const v = g.gSum[c]! / g.gCnt[c]!;
      ground[c] = Math.round(v * 10);
      gCells++;
      if (c % 97 === 0) gVals.push(v);
    }
    if (g.top[c]! > -1e8) top[c] = Math.round(g.top[c]! * 10);
    if (g.brg[c]! > -1e8) bridge[c] = Math.round(g.brg[c]! * 10);
  }
  gVals.sort((a, b) => a - b);
  const stats = {
    groundCoverage: +(gCells / N).toFixed(3),
    groundMin: +(gVals[0] ?? 0).toFixed(1),
    groundMedian: +(gVals[gVals.length >> 1] ?? 0).toFixed(1),
    groundMax: +(gVals[gVals.length - 1] ?? 0).toFixed(1),
  };
  const header = Buffer.from(
    JSON.stringify({
      format: 'pennsim-lidar-1',
      source: 'City of Philadelphia 2022 LiDAR via PASDA (public)',
      box: BOX,
      cell: CELL,
      w: W,
      h: H,
      units: 'decimetres NAVD88, Int16 LE, -32768 = none',
      grids: ['ground', 'top', 'bridge'],
      note: 'ground = mean of ground/water points; top = highest non-noise return; bridge = highest bridge-deck return. No NAD83->WGS84 shift applied (~1 m).',
      tiles: tiles.map((t) => t.name),
      stats,
    }),
  );
  const len = Buffer.alloc(8);
  len.write('PSLD', 0, 'latin1');
  len.writeUInt32LE(header.length, 4);
  const body = Buffer.concat([len, header, ...[ground, top, bridge].map((a) => Buffer.from(a.buffer))]);
  await pipeline(Readable.from([body]), createGzip({ level: 9 }), createWriteStream(OUT));
  log(`\nwrote ${OUT}`);
  log(`ground: ${(stats.groundCoverage * 100).toFixed(0)}% of cells, ${stats.groundMin}..${stats.groundMax} m (median ${stats.groundMedian} m)`);
  log('Send that lidar.bin.gz file to Claude. You can delete data/raw/lidar/ afterwards.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
