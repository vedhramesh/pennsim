// Fetches the tall buildings around campus (Center City, University City, Drexel, the river) from
// the City of Philadelphia's building footprints, for the distant skyline backdrop.
//
//   npm run fetch:skyline      -> data/raw/skyline.geojson(.gz)
//   then npm run build:data
//
// Only footprints with max_hgt over 110 ft (~34 m) in a box from ~52nd St to the Delaware.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, fetchWithRetry } from './lib/http';
import { RAW_DIR, fmtBytes, rel, writeJsonWithGz } from './lib/io';

const LAYER = 'https://services.arcgis.com/fLeGjb7u4uXqeF9q/arcgis/rest/services/LI_BUILDING_FOOTPRINTS/FeatureServer/0';
const BOX = { west: -75.235, south: 39.925, east: -75.13, north: 39.98 };
const MIN_FT = 110;
const BATCH = 200;

type Params = Record<string, string | number | boolean>;
const toForm = (p: Params) => new URLSearchParams(Object.entries(p).map(([k, v]) => [k, String(v)]));

async function query<T>(params: Params, label: string): Promise<T> {
  const res = await fetchWithRetry(
    `${LAYER}/query`,
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: toForm(params) },
    { label },
  );
  const json = (await res.json()) as T & { error?: { code?: number; message?: string } };
  if (json && typeof json === 'object' && 'error' in json && json.error) throw new Error(`${label}: ArcGIS error ${json.error.code}: ${json.error.message}`);
  return json;
}

async function main() {
  const spatial: Params = {
    where: `max_hgt > ${MIN_FT}`,
    geometry: [BOX.west, BOX.south, BOX.east, BOX.north].join(','),
    geometryType: 'esriGeometryEnvelope',
    inSR: 4326,
    spatialRel: 'esriSpatialRelIntersects',
  };
  console.log(`Skyline: footprints taller than ${MIN_FT} ft between ${BOX.west},${BOX.south} and ${BOX.east},${BOX.north}`);
  const idsRes = await query<{ objectIds?: number[] | null }>({ ...spatial, returnIdsOnly: true, f: 'json' }, 'object ids');
  const ids = (idsRes.objectIds ?? []).slice().sort((a, b) => a - b);
  if (!ids.length) throw new Error('no tall buildings matched; the service or field names changed?');
  console.log(`  ${ids.length} buildings; fetching in batches of ${BATCH}`);
  const features: unknown[] = [];
  for (let i = 0; i < ids.length; i += BATCH) {
    const fc = await query<{ features?: unknown[] }>(
      {
        objectIds: ids.slice(i, i + BATCH).join(','),
        outFields: 'max_hgt,approx_hgt,base_elevation,building_name',
        outSR: 4326,
        returnGeometry: true,
        // ~1.5 m simplification: plenty for something a few km away
        maxAllowableOffset: 0.000015,
        geometryPrecision: 6,
        f: 'geojson',
      },
      `batch ${i / BATCH + 1}`,
    );
    features.push(...(fc.features ?? []));
    process.stdout.write(`\r  ${features.length}/${ids.length}`);
  }
  process.stdout.write('\n');
  await mkdir(RAW_DIR, { recursive: true });
  const out = join(RAW_DIR, 'skyline.geojson');
  const { bytes, gzBytes } = await writeJsonWithGz(out, {
    type: 'FeatureCollection',
    metadata: { source: 'City of Philadelphia, Building Footprints (LI_BUILDING_FOOTPRINTS)', service: LAYER, fetchedAt: new Date().toISOString(), box: BOX, minFt: MIN_FT },
    features,
  });
  console.log(`  wrote ${rel(out)} (${fmtBytes(bytes)}), .gz ${fmtBytes(gzBytes)}`);
}

main().catch((e) => {
  console.error(`\nfetch-skyline failed: ${describe(e)}`);
  process.exit(1);
});
