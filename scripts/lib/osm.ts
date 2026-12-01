// Minimal Overpass JSON (out geom) reader: ways -> polylines/rings, multipolygon relations -> polygons.
import type { Projector } from '../../shared/enu';
import { orient, pointInRing, signedArea, type MultiPoly, type Poly, type Pt, type Ring } from './geom';

export interface OsmNode {
  type: 'node';
  id: number;
  lat: number;
  lon: number;
  tags?: Record<string, string>;
}
export interface OsmWay {
  type: 'way';
  id: number;
  tags?: Record<string, string>;
  geometry?: ({ lat: number; lon: number } | null)[];
}
export interface OsmRelation {
  type: 'relation';
  id: number;
  tags?: Record<string, string>;
  members?: { type: string; ref: number; role: string; geometry?: ({ lat: number; lon: number } | null)[] }[];
}
export type OsmElement = OsmNode | OsmWay | OsmRelation;

export interface OsmLine {
  id: string;
  tags: Record<string, string>;
  pts: Pt[];
  closed: boolean;
}
export interface OsmArea {
  id: string;
  tags: Record<string, string>;
  poly: MultiPoly;
}
export interface OsmPoint {
  id: string;
  tags: Record<string, string>;
  p: Pt;
}

export interface OsmData {
  lines: OsmLine[];
  areas: OsmArea[];
  points: OsmPoint[];
}

const AREA_KEYS = ['building', 'landuse', 'leisure', 'natural', 'amenity', 'water', 'area:highway', 'man_made', 'tourism', 'historic'];

/** Does a closed way represent an area? (Simplified version of the OSM area rules.) */
function closedWayIsArea(tags: Record<string, string>): boolean {
  if (tags.area === 'yes') return true;
  if (tags.area === 'no') return false;
  if (tags.highway && tags.highway !== 'pedestrian') return false;
  if (tags.barrier || tags.railway) return false;
  if (tags.natural === 'tree_row' || tags.natural === 'coastline' || tags.waterway === 'river' || tags.waterway === 'stream')
    return false;
  if (tags.highway === 'pedestrian') return tags.area === 'yes';
  return AREA_KEYS.some((k) => k in tags) || tags.waterway === 'riverbank';
}

function geomToPts(P: Projector, g: OsmWay['geometry']): Pt[] {
  const out: Pt[] = [];
  for (const n of g ?? []) if (n) out.push(P.toXZ(n.lat, n.lon));
  return out;
}

const key = (p: Pt) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`;

/** Join open member ways into closed rings by matching endpoints. */
function assembleRings(segments: Pt[][]): Ring[] {
  const rings: Ring[] = [];
  const pool = segments.filter((s) => s.length >= 2).map((s) => s.slice());
  while (pool.length) {
    let cur = pool.pop()!;
    let guard = 0;
    while (key(cur[0]!) !== key(cur[cur.length - 1]!) && guard++ < 10000) {
      const endK = key(cur[cur.length - 1]!);
      const idx = pool.findIndex((s) => key(s[0]!) === endK || key(s[s.length - 1]!) === endK);
      if (idx < 0) break;
      let next = pool.splice(idx, 1)[0]!;
      if (key(next[0]!) !== endK) next = next.slice().reverse();
      cur = cur.concat(next.slice(1));
    }
    if (key(cur[0]!) === key(cur[cur.length - 1]!) && cur.length >= 4) {
      cur.pop();
      rings.push(cur);
    }
    // Unclosed leftovers (clipped at the fetch edge) are dropped.
  }
  return rings;
}

function ringsToMulti(outers: Ring[], inners: Ring[]): MultiPoly {
  const polys: Poly[] = outers.map((o) => [o]);
  for (const h of inners) {
    const host = polys.find((p) => pointInRing(h[0]!, p[0]!));
    if (host) host.push(h);
  }
  return polys.map(orient);
}

export function parseOsm(elements: OsmElement[], P: Projector): OsmData {
  const lines: OsmLine[] = [];
  const areas: OsmArea[] = [];
  const points: OsmPoint[] = [];
  for (const e of elements) {
    const tags = e.tags ?? {};
    if (e.type === 'node') {
      if (e.tags) points.push({ id: `n${e.id}`, tags, p: P.toXZ(e.lat, e.lon) });
    } else if (e.type === 'way') {
      const pts = geomToPts(P, e.geometry);
      if (pts.length < 2) continue;
      const closed = pts.length >= 4 && key(pts[0]!) === key(pts[pts.length - 1]!);
      if (closed && closedWayIsArea(tags)) {
        const ring = pts.slice(0, -1);
        if (Math.abs(signedArea(ring)) > 0.5) areas.push({ id: `w${e.id}`, tags, poly: [orient([ring])] });
      }
      lines.push({ id: `w${e.id}`, tags, pts, closed });
    } else if (e.type === 'relation') {
      if (tags.type !== 'multipolygon' && tags.type !== 'boundary') continue;
      const outers: Pt[][] = [];
      const inners: Pt[][] = [];
      for (const m of e.members ?? []) {
        if (m.type !== 'way' || !m.geometry) continue;
        const pts = geomToPts(P, m.geometry);
        (m.role === 'inner' ? inners : outers).push(pts);
      }
      const poly = ringsToMulti(assembleRings(outers), assembleRings(inners));
      if (poly.length) areas.push({ id: `r${e.id}`, tags, poly });
    }
  }
  return { lines, areas, points };
}
