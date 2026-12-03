// Fetches the City of Philadelphia's impervious-surface polygons (2015 planimetrics: the paved
// ground traced off 3" leaf-off aerials, one polygon per surface type) for FETCH_BBOX, from PASDA's
// copy of the layer. The build uses the paved kinds to pave what OSM doesn't map: the plazas,
// patios, courtyards and wide walks round campus that were coming out as lawn.
//
//   npm run fetch:paving            -> data/raw/paving.geojson(.gz)
//   npm run fetch:paving -- --dry-run   (prints the requests, touches nothing)
//
// FCODE (the layer's own list): 2200 parking, 2210 sidewalks (all paved walking surface, campus
// walks and plazas included), 2220 asphalt/concrete slabs (patios, courts, terraces, turf fields),
// 2230 driveways, 2240 alleys, 2250 parking islands, 2300 compacted earth. Roads (1000s) aren't
// fetched: OSM has those. Grass (9999) isn't either.
//
// Same approach as fetch-city: every matching object id first, then the features by id.

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { FETCH_BBOX } from '../shared/config';
import { describe, fetchWithRetry } from './lib/http';
import { RAW_DIR, fmtBytes, rel, writeJsonWithGz } from './lib/io';

/** the same layer on PASDA's other hosts, tried in turn if one's down */
const HOSTS = [
  'https://services.pasda.psu.edu/arcgis/rest/services/pasda/CityPhilly/MapServer/11',
  'https://maps.pasda.psu.edu/arcgis/rest/services/pasda/CityPhilly/MapServer/11',
  'https://imagery.pasda.psu.edu/arcgis/rest/services/pasda/CityPhilly/MapServer/11',
];
const CODES = [2200, 2210, 2220, 2230, 2240, 2250, 2300];
/** small batches: the campus walk network comes back as a few huge polygons */
const BATCH = 40;
const DRY = process.argv.includes('--dry-run');

type Params = Record<string, string | number | boolean>;
interface Feature {
  type: 'Feature';
  id?: number | string;
  geometry: { type: string; coordinates: unknown } | null;
  properties: Record<string, unknown> | null;
}

const b = FETCH_BBOX;
const SPATIAL: Params = {
  where: `FCODE IN (${CODES.join(',')})`,
  geometry: [b.west, b.south, b.east, b.north].map((v) => v.toFixed(6)).join(','),
  geometryType: 'esriGeometryEnvelope',
  inSR: 4326,
  spatialRel: 'esriSpatialRelIntersects',
};
const toForm = (p: Params) => new URLSearchParams(Object.entries(p).map(([k, v]) => [k, String(v)]));

let layer = HOSTS[0]!;

/** A query as a form POST (id lists get long). ArcGIS answers errors with HTTP 200 + {"error"}. */
async function query<T>(params: Params, label: string): Promise<T> {
  const res = await fetchWithRetry(
    layer + '/query',
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: toForm(params) },
    { label },
  );
  const json = (await res.json()) as T & { error?: { code?: number; message?: string } };
  if (json && typeof json === 'object' && 'error' in json && json.error) throw new Error(`${label}: ArcGIS error ${json.error.code}: ${json.error.message}`);
  return json;
}

async function main() {
  console.log(`Impervious surfaces, bbox S${b.south.toFixed(5)} W${b.west.toFixed(5)} N${b.north.toFixed(5)} E${b.east.toFixed(5)}`);
  if (DRY) {
    console.log(`  POST ${layer}/query\n  ${toForm({ ...SPATIAL, returnIdsOnly: true, f: 'json' })}`);
    return;
  }
  // 1. every matching id (from the first host that answers)
  let ids: number[] = [];
  let oidField = 'OBJECTID';
  for (const h of HOSTS) {
    layer = h;
    try {
      const r = await query<{ objectIdFieldName?: string; objectIds?: number[] | null }>({ ...SPATIAL, returnIdsOnly: true, f: 'json' }, 'object ids');
      ids = (r.objectIds ?? []).slice().sort((x, y) => x - y);
      oidField = r.objectIdFieldName ?? oidField;
      break;
    } catch (e) {
      console.warn(`  ${new URL(h).host}: ${describe(e)}; trying the next host`);
    }
  }
  if (!ids.length) throw new Error('no polygons matched (or every PASDA host failed)');
  console.log(`  ${ids.length} polygons via ${new URL(layer).host}; fetching in batches of ${BATCH}`);

  // 2. the polygons
  const byId = new Map<string, Feature>();
  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    const fc = await query<{ features?: Feature[] }>(
      { objectIds: batch.join(','), outFields: `FCODE,${oidField}`, outSR: 4326, returnGeometry: true, geometryPrecision: 7, f: 'geojson' },
      `batch ${i / BATCH + 1}`,
    );
    for (const f of fc.features ?? []) {
      const id = String(f.id ?? f.properties?.[oidField] ?? byId.size);
      byId.set(id, { type: 'Feature', geometry: f.geometry, properties: { FCODE: Number(f.properties?.FCODE ?? f.properties?.fcode) } });
    }
    process.stdout.write(`\r  ${byId.size}/${ids.length}`);
  }
  process.stdout.write('\n');
  const features = [...byId.values()];
  if (features.length < ids.length) console.warn(`  WARNING: got ${features.length} of ${ids.length}. Re-run; if it keeps happening, tell Claude.`);

  await mkdir(RAW_DIR, { recursive: true });
  const out = join(RAW_DIR, 'paving.geojson');
  const { bytes, gzBytes } = await writeJsonWithGz(out, {
    type: 'FeatureCollection',
    metadata: {
      source: 'City of Philadelphia, Impervious Surfaces 2015 (via PASDA, pasda/CityPhilly/MapServer/11)',
      service: layer,
      fetchedAt: new Date().toISOString(),
      bbox: FETCH_BBOX,
      expected: ids.length,
      received: features.length,
    },
    features,
  });
  const n = new Map<number, number>();
  for (const f of features) n.set(Number(f.properties?.FCODE), (n.get(Number(f.properties?.FCODE)) ?? 0) + 1);
  console.log(`  FCODE: ${[...n].sort((x, y) => x[0] - y[0]).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  console.log(`  wrote ${rel(out)} (${fmtBytes(bytes)}), .gz ${fmtBytes(gzBytes)}`);
}

main().catch((e) => {
  console.error(`\nfetch-paving failed: ${describe(e)}`);
  process.exit(1);
});
