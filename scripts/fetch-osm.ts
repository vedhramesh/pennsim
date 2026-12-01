// Fetches OpenStreetMap data for FETCH_BBOX via the Overpass API:
// building names/tags, every highway (roads, footways, steps, lamps, crossings),
// landuse/leisure/natural (grass, parks, water, trees), waterways, railways,
// barriers, artwork/historic points, bridges.
//
//   npm run fetch:osm             -> data/raw/osm.json(.gz)
//   npm run fetch:osm -- --dry-run    (prints the queries)
//   OVERPASS_URL=https://... npm run fetch:osm   (try this server first)
//
// Public Overpass servers are often overloaded, so this asks for the area in small tiles
// (each finishes fast), rotates between several servers, backs off politely, and saves every
// finished tile to data/raw/osm-tiles/ so a rerun only fetches what's still missing.
//
// Data © OpenStreetMap contributors, ODbL.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FETCH_BBOX } from '../shared/config';
import { USER_AGENT, describe } from './lib/http';
import { RAW_DIR, fmtBytes, rel, writeJsonWithGz } from './lib/io';

const SERVERS = [
  ...(process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : []),
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const DRY = process.argv.includes('--dry-run');
const TILES_X = 3;
const TILES_Y = 2;
const TILE_DIR = join(RAW_DIR, 'osm-tiles');
const REQUEST_TIMEOUT_MS = 200_000; // stays under Node's 300 s headers timeout

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface OsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  tags?: Record<string, string>;
}
interface OverpassResponse {
  osm3s?: unknown;
  remark?: string;
  elements?: OsmElement[];
}

function queryFor(s: number, w: number, n: number, e: number): string {
  const bbox = [s, w, n, e].map((v) => v.toFixed(6)).join(',');
  // Full geometry (out geom). Relations aren't clipped on purpose: a clipped multipolygon ring
  // is broken, and the build step clips properly.
  return `[out:json][timeout:170][maxsize:536870912][bbox:${bbox}];
(
  nwr["building"];
  nwr["building:part"];
  nwr["highway"];
  nwr["entrance"];
  nwr["door"];
  nwr["area:highway"];
  nwr["landuse"];
  nwr["leisure"];
  nwr["natural"];
  nwr["amenity"];
  nwr["waterway"];
  nwr["water"];
  nwr["railway"];
  nwr["barrier"];
  nwr["tourism"];
  nwr["historic"];
  nwr["man_made"];
  nwr["bridge"];
);
out geom;`;
}

function tiles() {
  const b = FETCH_BBOX;
  const out: { key: string; q: string }[] = [];
  for (let i = 0; i < TILES_X; i++)
    for (let j = 0; j < TILES_Y; j++) {
      const w = b.west + ((b.east - b.west) * i) / TILES_X;
      const e = b.west + ((b.east - b.west) * (i + 1)) / TILES_X;
      const s = b.south + ((b.north - b.south) * j) / TILES_Y;
      const n = b.south + ((b.north - b.south) * (j + 1)) / TILES_Y;
      out.push({ key: `t${i}${j}`, q: queryFor(s, w, n, e) });
    }
  return out;
}

class Retryable extends Error {
  constructor(msg: string, readonly waitMs: number) {
    super(msg);
  }
}

async function ask(server: string, query: string): Promise<OverpassResponse> {
  let res: Response;
  try {
    res = await fetch(server, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
      body: new URLSearchParams({ data: query }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    throw new Retryable(`network: ${describe(e)}`, 10_000);
  }
  if (res.status === 429) throw new Retryable('HTTP 429 (rate limited)', 45_000);
  if (res.status === 502 || res.status === 503 || res.status === 504) throw new Retryable(`HTTP ${res.status} (server busy)`, 20_000);
  if (!res.ok) throw new Retryable(`HTTP ${res.status}`, 10_000);
  const json = (await res.json()) as OverpassResponse;
  // Overpass reports timeouts / out-of-memory as HTTP 200 with a "remark".
  if (json.remark && /error|timed out|out of memory/i.test(json.remark)) throw new Retryable(`Overpass: ${json.remark.slice(0, 160)}`, 20_000);
  if (!json.elements) throw new Retryable('no elements in response', 10_000);
  return json;
}

async function fetchTile(key: string, query: string, startAt: number): Promise<{ data: OverpassResponse; server: string }> {
  const rounds = 4;
  for (let round = 0; round < rounds; round++) {
    for (let k = 0; k < SERVERS.length; k++) {
      const server = SERVERS[(startAt + k) % SERVERS.length]!;
      const host = new URL(server).host;
      process.stdout.write(`  ${key}: ${host} ... `);
      const t0 = Date.now();
      try {
        const data = await ask(server, query);
        console.log(`ok (${data.elements!.length} elements, ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
        return { data, server };
      } catch (e) {
        const wait = e instanceof Retryable ? e.waitMs : 10_000;
        console.log(`failed: ${(e as Error).message}`);
        await sleep(wait * (round + 1) * 0.5);
      }
    }
    if (round < rounds - 1) console.log(`  ${key}: every server failed; waiting a minute before round ${round + 2}/${rounds}`);
    await sleep(60_000);
  }
  throw new Error(`tile ${key}: all servers failed ${rounds} times. Overpass is having a bad day; rerun later (finished tiles are kept).`);
}

function count(els: OsmElement[], pred: (t: Record<string, string>, e: OsmElement) => boolean) {
  return els.filter((e) => e.tags && pred(e.tags, e)).length;
}

function summarize(els: OsmElement[]) {
  const byType = { node: 0, way: 0, relation: 0 };
  for (const e of els) byType[e.type]++;
  console.log(`  elements: ${els.length} (nodes ${byType.node}, ways ${byType.way}, relations ${byType.relation})`);
  console.log(`  buildings: ${count(els, (t) => !!t.building)} (named: ${count(els, (t) => !!t.building && !!t.name)})`);
  const hw = new Map<string, number>();
  for (const e of els) if (e.type === 'way' && e.tags?.highway) hw.set(e.tags.highway, (hw.get(e.tags.highway) ?? 0) + 1);
  const top = [...hw].sort((a, b) => b[1] - a[1]).slice(0, 10);
  console.log(`  highway ways: ${top.map(([k, v]) => `${k}=${v}`).join(', ')}`);
  console.log(`  trees: ${count(els, (t, e) => e.type === 'node' && t.natural === 'tree')}, tree rows: ${count(els, (t) => t.natural === 'tree_row')}`);
  console.log(`  street lamps: ${count(els, (t) => t.highway === 'street_lamp')}`);
  console.log(`  water: ${count(els, (t) => t.natural === 'water' || !!t.waterway)}`);
  const art = els.filter((e) => e.tags?.tourism === 'artwork' && e.tags.name).map((e) => e.tags!.name);
  console.log(`  named artwork (${art.length}): ${art.slice(0, 15).join('; ')}${art.length > 15 ? '; ...' : ''}`);
}

async function main() {
  const list = tiles();
  console.log(`OSM via Overpass, ${list.length} tiles over ${FETCH_BBOX.south.toFixed(5)},${FETCH_BBOX.west.toFixed(5)} .. ${FETCH_BBOX.north.toFixed(5)},${FETCH_BBOX.east.toFixed(5)}`);
  if (DRY) {
    console.log(list[0]!.q);
    return;
  }
  mkdirSync(TILE_DIR, { recursive: true });
  const merged = new Map<string, OsmElement>();
  let osm3s: unknown;
  const used = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const { key, q } = list[i]!;
    const file = join(TILE_DIR, `${key}.json`);
    let data: OverpassResponse;
    if (existsSync(file)) {
      data = JSON.parse(readFileSync(file, 'utf8')) as OverpassResponse;
      console.log(`  ${key}: cached (${data.elements?.length ?? 0} elements)`);
    } else {
      const r = await fetchTile(key, q, i);
      data = r.data;
      used.add(r.server);
      writeFileSync(file, JSON.stringify(data));
      await sleep(3000); // be polite between tiles
    }
    osm3s ??= data.osm3s;
    for (const e of data.elements ?? []) merged.set(`${e.type}${e.id}`, e);
  }
  const elements = [...merged.values()];
  const out = join(RAW_DIR, 'osm.json');
  const { bytes, gzBytes } = await writeJsonWithGz(out, {
    metadata: {
      source: 'OpenStreetMap via Overpass API',
      license: 'ODbL 1.0, © OpenStreetMap contributors',
      servers: [...used],
      fetchedAt: new Date().toISOString(),
      bbox: FETCH_BBOX,
      tiles: list.length,
    },
    osm3s,
    elements,
  });
  summarize(elements);
  console.log(`  wrote ${rel(out)} (${fmtBytes(bytes)}), .gz ${fmtBytes(gzBytes)}`);
  rmSync(TILE_DIR, { recursive: true, force: true });
}

main().catch((e) => {
  console.error(`\nfetch-osm failed: ${describe(e)}`);
  process.exit(1);
});
