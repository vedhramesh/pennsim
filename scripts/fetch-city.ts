// Fetches City of Philadelphia building footprints (L&I, with approx_hgt etc.)
// for FETCH_BBOX from the city's ArcGIS FeatureServer.
//
//   npm run fetch:city            -> data/raw/city-footprints.geojson(.gz), data/raw/city-layer.json
//   npm run fetch:city -- --dry-run   (prints the requests, touches nothing)
//
// Strategy: ask for every matching objectId first (not capped by maxRecordCount),
// then pull features in batches by id. More robust than offset paging.

import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { FETCH_BBOX } from '../shared/config';
import { describe, fetchWithRetry } from './lib/http';
import { RAW_DIR, fmtBytes, rel, writeJsonWithGz } from './lib/io';

const LAYER =
  'https://services.arcgis.com/fLeGjb7u4uXqeF9q/arcgis/rest/services/LI_BUILDING_FOOTPRINTS/FeatureServer/0';
const BATCH = 250;
const DRY = process.argv.includes('--dry-run');

type Params = Record<string, string | number | boolean>;

interface GeoJSONFeature {
  type: 'Feature';
  id?: number | string;
  geometry: { type: string; coordinates: unknown } | null;
  properties: Record<string, unknown> | null;
}

const b = FETCH_BBOX;
const SPATIAL: Params = {
  where: '1=1',
  geometry: [b.west, b.south, b.east, b.north].map((v) => v.toFixed(6)).join(','),
  geometryType: 'esriGeometryEnvelope',
  inSR: 4326,
  spatialRel: 'esriSpatialRelIntersects',
};

const toForm = (p: Params) => new URLSearchParams(Object.entries(p).map(([k, v]) => [k, String(v)]));

/**
 * '/query' goes out as a form POST (id lists get long); anything else as a plain GET.
 * ArcGIS likes to return HTTP 200 with {"error": ...}; treat that as a failure.
 */
async function arcgis<T>(params: Params, label: string, path = '/query'): Promise<T> {
  const res =
    path === '/query'
      ? await fetchWithRetry(
          LAYER + path,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: toForm(params),
          },
          { label },
        )
      : await fetchWithRetry(`${LAYER}${path}?${toForm(params)}`, {}, { label });
  const json = (await res.json()) as T & { error?: { code?: number; message?: string; details?: unknown } };
  if (json && typeof json === 'object' && 'error' in json && json.error) {
    const { code, message, details } = json.error;
    throw new Error(`${label}: ArcGIS error ${code}: ${message} ${JSON.stringify(details ?? [])}`);
  }
  return json;
}

function prop(p: Record<string, unknown> | null, name: string): unknown {
  if (!p) return undefined;
  const key = Object.keys(p).find((k) => k.toLowerCase() === name);
  return key === undefined ? undefined : p[key];
}

function summarize(features: GeoJSONFeature[]) {
  const heights: number[] = [];
  let nullHeight = 0;
  let zeroHeight = 0;
  const fcodes = new Map<string, number>();
  const geomTypes = new Map<string, number>();
  for (const f of features) {
    const h = prop(f.properties, 'approx_hgt');
    if (h === null || h === undefined) nullHeight++;
    else if (Number(h) === 0) zeroHeight++;
    else heights.push(Number(h));
    const fc = String(prop(f.properties, 'fcode') ?? 'missing');
    fcodes.set(fc, (fcodes.get(fc) ?? 0) + 1);
    const gt = f.geometry?.type ?? 'null';
    geomTypes.set(gt, (geomTypes.get(gt) ?? 0) + 1);
  }
  heights.sort((a, b) => a - b);
  const q = (x: number) => heights[Math.min(heights.length - 1, Math.floor(x * heights.length))]?.toFixed(1) ?? 'n/a';
  console.log(`  approx_hgt (ft): min ${q(0)}, median ${q(0.5)}, p95 ${q(0.95)}, max ${q(0.9999)}`);
  console.log(`  approx_hgt null: ${nullHeight}, zero: ${zeroHeight}`);
  console.log(`  fcode: ${[...fcodes].map(([k, v]) => `${k}=${v}`).join(', ')}`);
  console.log(`  geometry: ${[...geomTypes].map(([k, v]) => `${k}=${v}`).join(', ')}`);
}

async function main() {
  console.log(`City footprints, bbox S${b.south.toFixed(5)} W${b.west.toFixed(5)} N${b.north.toFixed(5)} E${b.east.toFixed(5)}`);
  if (DRY) {
    console.log(`  POST ${LAYER}/query`);
    console.log(`  ${toForm({ ...SPATIAL, returnIdsOnly: true, f: 'json' })}`);
    return;
  }

  // 1. Layer metadata: field list, OID field, FCODE domain if any. Saved for the build step.
  const meta = await arcgis<{ objectIdField?: string; fields?: { name: string }[] }>(
    { f: 'json' },
    'layer metadata',
    '',
  );
  await mkdir(RAW_DIR, { recursive: true });
  await writeFile(join(RAW_DIR, 'city-layer.json'), JSON.stringify(meta, null, 2));
  console.log(`  fields: ${(meta.fields ?? []).map((f) => f.name).join(', ')}`);

  // 2. All matching ids.
  const idsRes = await arcgis<{ objectIdFieldName?: string; objectIds?: number[] | null }>(
    { ...SPATIAL, returnIdsOnly: true, f: 'json' },
    'object ids',
  );
  const ids = (idsRes.objectIds ?? []).slice().sort((a, b) => a - b);
  const oidField = idsRes.objectIdFieldName ?? meta.objectIdField ?? 'OBJECTID';
  if (ids.length === 0) throw new Error('Query matched zero footprints. Bbox or service is wrong.');
  console.log(`  ${ids.length} footprints match; fetching in batches of ${BATCH}`);

  // 3. Features by id batch.
  const byId = new Map<string, GeoJSONFeature>();
  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    const fc = await arcgis<{ features?: GeoJSONFeature[] }>(
      { objectIds: batch.join(','), outFields: '*', outSR: 4326, returnGeometry: true, f: 'geojson' },
      `batch ${i / BATCH + 1}`,
    );
    for (const f of fc.features ?? []) {
      const id = String(f.id ?? prop(f.properties, oidField.toLowerCase()));
      byId.set(id, f);
    }
    process.stdout.write(`\r  ${byId.size}/${ids.length}`);
  }
  process.stdout.write('\n');

  const features = [...byId.values()];
  if (features.length < ids.length) {
    console.warn(`  WARNING: got ${features.length} of ${ids.length} features. Re-run; if it persists, tell Claude.`);
  }

  const out = join(RAW_DIR, 'city-footprints.geojson');
  const { bytes, gzBytes } = await writeJsonWithGz(out, {
    type: 'FeatureCollection',
    metadata: {
      source: 'City of Philadelphia, Building Footprints (LI_BUILDING_FOOTPRINTS)',
      service: LAYER,
      fetchedAt: new Date().toISOString(),
      bbox: FETCH_BBOX,
      objectIdField: oidField,
      expected: ids.length,
      received: features.length,
    },
    features,
  });
  summarize(features);
  console.log(`  wrote ${rel(out)} (${fmtBytes(bytes)}), .gz ${fmtBytes(gzBytes)}`);
}

main().catch((e) => {
  console.error(`\nfetch-city failed: ${describe(e)}`);
  process.exit(1);
});
