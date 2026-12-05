// Turns data/raw/* into compact chunk files the game loads.
//
//   npm run build:data
//
// Inputs:  data/raw/city-footprints.geojson(.gz)  (required)
//          data/raw/osm.json(.gz)                  (optional; ground layers, names, trees, lamps, boundary snapping)
//          data/raw/paving.geojson(.gz)            (optional; the city's paved surfaces: plazas, patios, lots)
//          data/boundary.json, data/hero/registry.json, data/overrides/buildings.json, data/placements.json
// Outputs: public/data/manifest.json, public/data/chunks/*.bin, public/data/minimap.bin, data/build-report.txt

import earcut from 'earcut';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { CHUNK_SIZE_M, ORIGIN } from '../shared/config';
import { makeProjector } from '../shared/enu';
import {
  BFLAG,
  GROUND,
  GROUND_PRIORITY,
  PROP,
  BARRIER,
  MARK,
  PRESETS,
  encodeBundle,
  presetIndex,
  type ChunkMeta,
  type HeroBuilding,
  type Manifest,
  type ManifestChunk,
  type Placement,
  type PresetName,
} from '../shared/format';
import {
  bboxHit,
  bboxOf,
  bufferPolygon,
  bufferPolylinePieces,
  cleanRing,
  clipFailureCount,
  difference,
  hashStr,
  intersect,
  multiArea,
  orient,
  pointInMulti,
  pointInPoly,
  ringCentroid,
  rng,
  samplePolyline,
  segIntersect,
  signedArea,
  squarePoly,
  union,
  type BBox2,
  type MultiPoly,
  type Poly,
  type Pt,
  type Ring,
  closestOnSegment,
  pointInRing,
} from './lib/geom';
import { ROOT, fmtBytes } from './lib/io';
import { buildTerrain, coverage, groundFromTop, loadLidar, rasterize, setRef } from './lib/lidar';
import { roofTiers } from './lib/roofs';
import { parseOsm, type OsmData } from './lib/osm';
import { quadExtract, quadOsmLines, type QuadCfg, type QuadResult } from './lib/quad';

const P = makeProjector(ORIGIN);
const RAW = join(ROOT, 'data', 'raw');
const OUT = join(ROOT, 'public', 'data');
const FT = 0.3048;
const BUFFER_M = 150;
const report: string[] = [];
const log = (s: string) => {
  console.log(s);
  report.push(s);
};

function readMaybeGz(base: string): string | null {
  if (existsSync(base)) return readFileSync(base, 'utf8');
  if (existsSync(`${base}.gz`)) return gunzipSync(readFileSync(`${base}.gz`)).toString('utf8');
  return null;
}
const readJson = <T>(p: string): T => JSON.parse(readFileSync(join(ROOT, p), 'utf8')) as T;

// ---------------------------------------------------------------- inputs

const cityText = readMaybeGz(join(RAW, 'city-footprints.geojson'));
if (!cityText) throw new Error('data/raw/city-footprints.geojson(.gz) missing. Run npm run fetch:city first.');
const city = JSON.parse(cityText) as {
  features: { id?: number; geometry: { type: string; coordinates: number[][][] | number[][][][] }; properties: Record<string, any> }[];
};

const osmText = readMaybeGz(join(RAW, 'osm.json'));
const osm: OsmData | null = osmText ? parseOsm(JSON.parse(osmText).elements ?? [], P) : null;
log(`city footprints: ${city.features.length}; OSM: ${osm ? `${osm.lines.length} lines, ${osm.areas.length} areas, ${osm.points.length} points` : 'NOT PRESENT (ground layers, lamps and street snapping skipped)'}`);

interface BoundaryVertex {
  name: string;
  lat: number;
  lon: number;
  snap?: { streets?: string[]; east?: boolean };
  /** regex of a street whose line the edge to the next vertex should trace */
  follow?: string;
}
const boundaryCfg = readJson<{ vertices: BoundaryVertex[] }>('data/boundary.json');
const registry = readJson<{ buildings: { slug: string; match: string; preset?: PresetName; procedural?: boolean }[] }>(
  'data/hero/registry.json',
);
const overrides = readJson<Record<string, any>>('data/overrides/buildings.json');
/** data/paths.json: footways that are brick in photos whatever OSM's surface says */
const pathsCfg = existsSync(join(ROOT, 'data', 'paths.json')) ? readJson<{ brick?: string[]; add?: { id: string; pts: Pt[]; width?: number; surface?: string }[] }>('data/paths.json') : {};
const brickWays = new Set<string>(pathsCfg.brick ?? []);
// footpaths OSM doesn't have (from photos), drawn like any other footway
if (osm) for (const a of pathsCfg.add ?? []) osm.lines.push({ id: a.id, tags: { highway: 'footway', ...(a.width ? { width: String(a.width) } : {}), ...(a.surface ? { surface: a.surface } : {}) }, pts: a.pts, closed: false });
// the Quad's flights and the Little Quad's fence (data/quad.json), drawn like OSM's
const quadCfg: QuadCfg | null = existsSync(join(ROOT, 'data', 'quad.json')) ? readJson<QuadCfg>('data/quad.json') : null;
if (osm && quadCfg) osm.lines.push(...quadOsmLines(quadCfg));
const facadeCfg = existsSync(join(ROOT, 'data', 'facades.json')) ? readJson<{ facades: Record<string, FacadeSpec> }>('data/facades.json').facades : {};
const placementsCfg = readJson<{
  items: { slug: string; kind: string; label?: string; lat: number; lon: number; osm?: string; radius?: number; rotDeg?: number; cross?: string[]; fixed?: boolean }[];
  spawn: { lat: number; lon: number; headingDeg: number; at?: string; toward?: number };
}>('data/placements.json');

// ---------------------------------------------------------------- boundary

function streetSegments(re: RegExp): [Pt, Pt][] {
  const segs: [Pt, Pt][] = [];
  if (!osm) return segs;
  for (const l of osm.lines) {
    if (!l.tags.highway || !l.tags.name || !re.test(l.tags.name)) continue;
    if (/footway|pedestrian|path|steps|cycleway|service|construction/.test(l.tags.highway)) continue;
    for (let i = 1; i < l.pts.length; i++) segs.push([l.pts[i - 1]!, l.pts[i]!]);
  }
  return segs;
}

function snapToIntersection(p: Pt, a: RegExp, b: RegExp, maxDist = 200): Pt | null {
  const A = streetSegments(a);
  const B = streetSegments(b);
  let best: Pt | null = null;
  let bestD = maxDist;
  for (const [a0, a1] of A)
    for (const [b0, b1] of B) {
      const x = segIntersect(a0, a1, b0, b1);
      if (!x) continue;
      const d = Math.hypot(x[0] - p[0], x[1] - p[1]);
      if (d < bestD) {
        bestD = d;
        best = x;
      }
    }
  if (best) return best;
  // no crossing: use the midpoint of the closest approach if the streets nearly meet
  let gap = 45;
  for (const [a0, a1] of A)
    for (const [b0, b1] of B)
      for (const [q, s0, s1] of [
        [a0, b0, b1],
        [a1, b0, b1],
        [b0, a0, a1],
        [b1, a0, a1],
      ] as [Pt, Pt, Pt][]) {
        const dx = s1[0] - s0[0];
        const dz = s1[1] - s0[1];
        const t = Math.max(0, Math.min(1, ((q[0] - s0[0]) * dx + (q[1] - s0[1]) * dz) / (dx * dx + dz * dz || 1)));
        const r: Pt = [s0[0] + dx * t, s0[1] + dz * t];
        const d = Math.hypot(r[0] - q[0], r[1] - q[1]);
        const mid: Pt = [(r[0] + q[0]) / 2, (r[1] + q[1]) / 2];
        if (d < gap && Math.hypot(mid[0] - p[0], mid[1] - p[1]) < maxDist) {
          gap = d;
          best = mid;
        }
      }
  return best;
}

/** Closest point on any segment of a named street (used when only one street is given). */
function snapToStreet(p: Pt, re: RegExp, maxDist = 120): Pt | null {
  let best: Pt | null = null;
  let bestD = maxDist;
  for (const [a, b] of streetSegments(re)) {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
    const q: Pt = [a[0] + dx * t, a[1] + dz * t];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < bestD) {
      bestD = d;
      best = q;
    }
  }
  return best;
}

const waterAreas: MultiPoly = osm
  ? osm.areas
      .filter((a) => a.tags.natural === 'water' || a.tags.waterway === 'riverbank' || a.tags.water === 'river')
      .flatMap((a) => a.poly)
  : [];

const boundaryRing: Ring = boundaryCfg.vertices.map((v) => {
  let p = P.toXZ(v.lat, v.lon) as Pt;
  const orig = p;
  let how = 'fallback';
  if (osm && v.snap) {
    if (v.snap.east && waterAreas.length) {
      // Push across the river; the water gets subtracted below, so the bank becomes the edge.
      p = [Math.max(p[0], 1500), p[1]];
      how = 'pushed east across the river';
      if (v.snap.streets?.[0]) {
        // keep the vertex on the street line (e.g. Chestnut) while moving east
        const s = snapToStreet(orig, new RegExp(v.snap.streets[0]));
        if (s) p = [1500, s[1]];
      }
    } else if (v.snap.streets?.length === 2) {
      const s = snapToIntersection(p, new RegExp(v.snap.streets[0]!), new RegExp(v.snap.streets[1]!));
      if (s) {
        p = s;
        how = 'snapped to intersection';
      }
    } else if (v.snap.streets?.length === 1) {
      const s = snapToStreet(p, new RegExp(v.snap.streets[0]!));
      if (s) {
        p = s;
        how = 'snapped to street';
      }
    }
  }
  log(`boundary ${v.name}: ${how} (${p[0].toFixed(1)}, ${p[1].toFixed(1)}), moved ${Math.hypot(p[0] - orig[0], p[1] - orig[1]).toFixed(1)} m`);
  return p;
});

// Trace streets between vertices so edges follow curves instead of cutting corners
const tracedRing: Ring = [];
boundaryCfg.vertices.forEach((v, i) => {
  const a = boundaryRing[i]!;
  const b = boundaryRing[(i + 1) % boundaryRing.length]!;
  tracedRing.push(a);
  if (!osm || !v.follow) return;
  const re = new RegExp(v.follow);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.floor(len / 15);
  for (let k = 1; k < n; k++) {
    const t = k / n;
    const q: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const s = snapToStreet(q, re, 150);
    tracedRing.push(s ?? q);
  }
});
const simpleRing = cleanRing(tracedRing, 2, 0.01) ?? boundaryRing;

// The traced ring runs down the middle of the edge streets. Push it out past the far curb so the whole
// street and its far sidewalk are walkable and the edge of the world sits near the building line.
const EDGE_GROW = 13;
const grown = union(bufferPolygon([simpleRing], EDGE_GROW))[0]?.[0];
let playable: MultiPoly = [orient([grown ? cleanRing(grown, 1.5, 0.01) ?? simpleRing : simpleRing])];
if (waterAreas.length) {
  const cut = difference(playable, waterAreas);
  // keep the piece containing College Hall (the east bank becomes a separate piece)
  const main = cut.find((poly) => pointInPoly([0, -60], poly)) ?? cut.sort((a, b) => multiArea([b]) - multiArea([a]))[0];
  playable = main ? [main] : playable;
}
const playablePoly = playable[0]!;
const bufferOuter = union(bufferPolygon([playablePoly[0]!], BUFFER_M))[0]!;
const bufferBox = bboxOf([bufferOuter[0]!]);
log(`playable area: ${(multiArea(playable) / 1e6).toFixed(2)} km², buffer box ${Math.round(bufferBox.maxX - bufferBox.minX)} x ${Math.round(bufferBox.maxZ - bufferBox.minZ)} m`);

const inPlayable = (p: Pt) => pointInPoly(p, playablePoly);
const inBuffer = (p: Pt) => pointInPoly(p, [bufferOuter[0]!]);

// ---------------------------------------------------------------- buildings

interface Bldg {
  id: string;
  name?: string;
  parts: Poly[];
  height: number;
  minHeight: number;
  floorH: number;
  preset: PresetName;
  flags: number;
  hero?: string;
  centroid: Pt;
  area: number;
  bbox: BBox2;
  /** 0 flat, 1 hipped/pitched */
  roof: number;
  roofH: number;
  /** wall color override (0xRRGGBB) or -1 */
  tint: number;
  source: 'city' | 'osm';
  /** facade mix: [secondary preset idx or 255, share of walls 0..255, ground floor 0 none / 1 shops / 2 glass lobby, 0] */
  mix?: number[];
  /** photo facade spec (data/facades.json) */
  facade?: { key: string; spec: FacadeSpec };
  /** carved porches (data/porches.json), resolved onto the footprint: see the client's meshPart */
  porches?: number[][];
  /** real roofs (data/roofs.json), resolved with LiDAR heights: see src/world/roofs.ts */
  roofs?: number[][];
}

// ---------------------------------------------------------------- photo facades
interface FacadeBand {
  to: number;
  mat?: string;
  color?: string;
  floorH?: number;
  win?: { type?: string; col?: number; w?: number; h?: number; sill?: number; frame?: string; panes?: number; tint?: string; span?: number };
  recess?: boolean;
}
/** Lettering seen in the photo, placed relative to its door. */
interface SignSpec {
  text: string;
  /** metres above the ground at the door (centre of the text block) */
  up: number;
  /** metres right (+) / left (-) of the door, as you face the building */
  x?: number;
  /** cap height of the letters (m) */
  size: number;
  color: string;
  font?: 'sans' | 'serif';
  /** extra letter spacing, in letter heights */
  spacing?: number;
  /** per-line size factors */
  scales?: number[];
  /** background plate colour */
  plate?: string;
  /** wall (default): on the facade; stand: a board on posts `dist` m out; arch: a free-standing gateway */
  kind?: 'wall' | 'stand' | 'arch';
  dist?: number;
  board?: string;
}
const signs: (SignSpec & { px: number; pz: number; py: number; a: number })[] = [];

interface FacadeSpec {
  src: string;
  floors?: number;
  preset?: string;
  bands: FacadeBand[];
  pilasters?: { every: number; width: number; color?: string; mat?: string };
  lines?: { at: number; h: number; color: string }[];
  doors?: DoorSpec[];
  doorStyle?: string;
  tint?: string;
  /** bands for LiDAR height tiers above the main roof */
  upper?: FacadeBand[];
  /**
   * cladding panels: the joints between panels (h x w m, from the photo) drawn over the given bands
   * (indices into bands). Up to two panel sizes.
   */
  panels?: { h: number; w: number; bands: number[] }[];
  /** bands (and lines) for a round tower from data/roofs.json (its own photo) */
  drum?: { src?: string; bands: FacadeBand[]; lines?: { at: number; h: number; color: string }[] };
}
const FAC_W = 26;
/** bearing (deg) of each photo-facade building's front wall, from its first photo door */
const frontOf = new Map<string, number>();
const facadeRows: number[][] = [];
const facadeKeys: string[] = [];
const MAT: Record<string, PresetName> = { brick: 'collegiate', furness: 'furness', concrete: 'concrete', glass: 'glass', rowhouse: 'rowhouse', stucco: 'generic', generic: 'generic', stone: 'stone', limestone: 'stone' };
const WIN: Record<string, number> = { none: 0, punched: 1, ribbon: 2, curtain: 3, arched: 4 };
const FRAME: Record<string, number> = { light: 0, dark: 1, bronze: 2, recessed: 3, red: 4, white: 5 };
const TINT: Record<string, number> = { '': 0, green: 1, bronze: 2, clear: 3, amber: 4 };
const DOOR: Record<string, number> = { wood: 0, glass: 1, rowhouse: 2, gothic: 3, canopy: 4, 'glass-white': 5 };
interface DoorSpec {
  face: string;
  at: number;
  w?: number;
  h?: number;
  style?: string;
  count?: number;
  gap?: number;
  signs?: SignSpec[];
  /** sill height above the ground in front (m): a flight of steps up to the door */
  rise?: number;
  /** a short path from the foot of the steps to Locust Walk: brick | concrete | stone | none */
  path?: string;
  /** width of the flight of steps when it's much wider than the door (m) */
  stepW?: number;
}
/** data/doors.json: doors read off photos for buildings along Locust Walk (overrides a facade's doors) */
const doorFile = existsSync(join(ROOT, 'data/doors.json'))
  ? readJson<{ buildings: { match: string; doors: DoorSpec[]; photo?: string }[] }>('data/doors.json').buildings.map((e) => ({ re: new RegExp(e.match, 'i'), doors: e.doors, hits: 0 }))
  : [];
/** data/porches.json: covered porches / loggias / recessed entrances from photos, carved out of the ground floor */
interface PorchSpec {
  at?: 'door';
  span?: 'face';
  w?: number | 'edge';
  d: number;
  h: number;
  floor?: number;
  arch?: 'round' | 'pointed' | 'flat';
  openings?: [number, number, number][];
  every?: number;
  pierW?: number;
  minEdge?: number;
  doors?: 'recess' | 'keep';
  /** put it on the outermost stretch of wall facing the door's way (a projecting centre bay) */
  bay?: boolean;
}
const porchFile = existsSync(join(ROOT, 'data/porches.json'))
  ? readJson<{ buildings: { match: string; porches: PorchSpec[]; photo?: string }[] }>('data/porches.json').buildings.map((e) => ({ re: new RegExp(e.match, 'i'), porches: e.porches, hits: 0 }))
  : [];
/** data/roofs.json: real roofs from photos + LiDAR (replaces the LiDAR height tiers for that building) */
interface RoofWing {
  name?: string;
  piece: 'main' | 'split';
  a: Pt;
  b: Pt;
  halfWidth: number;
  bands?: number;
  endA: 'gable' | 'abut';
  endB: 'gable' | 'abut';
}
interface RoofSpec {
  match: string;
  brick?: string;
  split?: Pt[];
  /**
   * tiers: [outer r, inner r] of each stepped band, outside in (from a photo); the last inner r is
   * the crown. The roof starts inside a flat ledge at the wall (with a railing `rail` m tall), and
   * each band starts `step` m above the last one ends. Every height is read off the LiDAR.
   * bays: window bays round the tower (from a photo): the wall is built with one face per bay.
   * ground: the tower's walls go down to the ground (it's cut out of the main piece), so its own
   * facade (`drum` in facades.json) runs all the way down.
   */
  drum?: { cx: number; cz: number; r: number; bands?: number; tiers?: [number, number][]; step?: number; rail?: number; bays?: number; ground?: boolean };
  wings?: RoofWing[];
}
const roofFile = existsSync(join(ROOT, 'data/roofs.json'))
  ? readJson<{ buildings: RoofSpec[] }>('data/roofs.json').buildings.map((e) => ({ re: new RegExp(e.match, 'i'), spec: e, hits: 0 }))
  : [];
const roofSpecFor = (b: { name?: string; id: string }) => (b.name && !b.id.includes('~') ? roofFile.find((e) => e.re.test(b.name!)) : undefined);
/** a building piece that stands on the ground like the main building (a split-off wing), not a tier or ledge */
const derivedPart = (id: string) => id.includes('~') && !/~w\d/.test(id);
const doorsFor = (name?: string): DoorSpec[] | undefined => {
  const e = name ? doorFile.find((d) => d.re.test(name)) : undefined;
  if (e) e.hits++;
  return e?.doors;
};
const rgb = (h?: string): [number, number, number] | null => {
  if (!h) return null;
  const m = /^#?([0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return null;
  const v = parseInt(m[1]!, 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};
function facadeFor(...names: (string | undefined)[]): { key: string; spec: FacadeSpec } | null {
  for (const [k, v] of Object.entries(facadeCfg)) {
    const hit = k.startsWith('re:') ? names.some((n) => n && new RegExp(k.slice(3), 'i').test(n)) : names.some((n) => n === k);
    if (hit) return { key: k, spec: v };
  }
  return null;
}
/** Encode a spec as one row of the facade table (FAC_W RGBA texels). Returns the row index. */
function facadeRow(key: string, spec: FacadeSpec, height: number, front = -1): number {
  const id = `${key}@${height.toFixed(1)}@${front.toFixed(0)}`;
  const have = facadeKeys.indexOf(id);
  if (have >= 0) return have;
  const T = new Array(FAC_W * 4).fill(0);
  const put = (t: number, v: number[]) => v.forEach((x, i) => (T[t * 4 + i] = x));
  const floorH = spec.floors ? height / spec.floors : 3.8;
  const bands = spec.bands.slice(0, 4);
  const lines = (spec.lines ?? []).slice(0, 3);
  const pil = spec.pilasters;
  put(0, [bands.length, pil?.every ?? 0, pil?.width ?? 0, lines.length]);
  const pc = rgb(pil?.color);
  put(1, [pc ? pc[0] : -1, pc ? pc[1] : 0, pc ? pc[2] : 0, pil?.mat ? presetIndex(MAT[pil.mat] ?? 'concrete') : -1]);
  lines.forEach((l, i) => {
    const c = rgb(l.color) ?? [0.8, 0.78, 0.72];
    put(2 + i * 2, [l.at, l.h, 0, 0]);
    put(3 + i * 2, [c[0], c[1], c[2], 0]);
  });
  bands.forEach((b, k) => {
    const base = 8 + k * 4;
    const w = b.win ?? {};
    const c = rgb(b.color);
    put(base, [b.to, presetIndex(MAT[b.mat ?? 'brick'] ?? 'collegiate'), WIN[w.type ?? 'punched'] ?? 1, b.floorH ?? floorH]);
    put(base + 1, [w.col ?? 3, w.w ?? 0.4, w.h ?? 0.55, w.sill ?? 0.22]);
    put(base + 2, [c ? c[0] : -1, c ? c[1] : 0, c ? c[2] : 0, FRAME[w.frame ?? 'light'] ?? 0]);
    put(base + 3, [b.recess ? 1 : 0, w.panes ?? 1, TINT[w.tint ?? ''] ?? 0, w.span ?? 0]);
  });
  // panel joints: texel 25 holds two sizes, texel 24.z which size each band uses (2 bits a band)
  const pan = (spec.panels ?? []).slice(0, 2);
  let sel = 0;
  pan.forEach((pn, s) => {
    for (const k of pn.bands) if (k >= 0 && k < 4) sel += (s + 1) * 4 ** k;
  });
  put(24, [front, 45, sel, 0]);
  put(25, [pan[0]?.h ?? 0, pan[0]?.w ?? 0, pan[1]?.h ?? 0, pan[1]?.w ?? 0]);
  facadeRows.push(T);
  facadeKeys.push(id);
  return facadeRows.length - 1;
}

/**
 * Which walls get a second material, and what the ground floor is. Overrides first (they know the
 * real buildings), then OSM tags: "brick;glass" materials, recent start_date, retail buildings.
 */
function mixFor(ov: any, tags: Record<string, string> | null, preset: PresetName, seed: number): number[] {
  const m = [255, 0, 0, 0];
  const idx = (n: string) => presetIndex(n as PresetName);
  const mat = (tags?.['building:material'] ?? '') + ';' + (tags?.['building:facade:material'] ?? '');
  const year = parseInt((tags?.start_date ?? '').slice(0, 4), 10);
  const brickish = preset === 'collegiate' || preset === 'rowhouse' || preset === 'stone' || preset === 'furness';
  if (/glass/.test(mat) && preset !== 'glass') m[0] = idx('glass');
  else if (preset === 'glass' && /brick/.test(mat)) m[0] = idx('collegiate');
  else if (preset === 'glass' && /concrete|stone|metal/.test(mat)) m[0] = idx('concrete');
  if (m[0] !== 255) m[1] = 90;
  void year;
  void brickish;
  void seed;
  if (/^(retail|commercial|supermarket)$/.test(tags?.building ?? '') || tags?.shop) m[2] = 1;
  const o = ov.mix;
  if (o) {
    if (o.secondary) m[0] = o.secondary === 'none' ? 255 : idx(o.secondary);
    if (o.share !== undefined) m[1] = Math.round(Math.max(0, Math.min(1, o.share)) * 255);
    if (o.ground !== undefined) m[2] = o.ground === 'shops' ? 1 : o.ground === 'lobby' ? 2 : 0;
  }
  return m;
}

const PITCHED = /^(gabled|hipped|pyramidal|gambrel|mansard|half-hipped|saltbox|double_saltbox|quadruple_saltbox|skillion|round|dome|onion)$/;

function parseLen(v: string | undefined): number {
  if (!v) return NaN;
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return NaN;
  return /'|ft|feet/.test(v) ? n * FT : n;
}
function osmHeight(t: Record<string, string>): number {
  const h = parseLen(t.height);
  if (Number.isFinite(h) && h > 1.5 && h < 400) return h;
  const l = parseFloat(t['building:levels'] ?? '');
  if (Number.isFinite(l) && l > 0 && l < 100) return l * 3.4 + (parseFloat(t['roof:levels'] ?? '') || 0) * 2.5;
  return NaN;
}
function minDimOf(poly: Poly): number {
  const r = poly[0]!;
  let per = 0;
  for (let i = 0; i < r.length; i++) per += Math.hypot(r[(i + 1) % r.length]![0] - r[i]![0], r[(i + 1) % r.length]![1] - r[i]![1]);
  return (4 * Math.abs(signedArea(r))) / (per || 1);
}
function roofFor(tags: Record<string, string> | null, ov: any, height: number, poly: Poly): { roof: number; roofH: number } {
  const shape = ov?.roof ?? tags?.['roof:shape'];
  if (!shape || shape === 'flat' || !PITCHED.test(shape === 'hip' ? 'hipped' : shape)) return { roof: 0, roofH: 0 };
  const md = minDimOf(poly);
  const given = parseLen(tags?.['roof:height']);
  const roofH = Number.isFinite(given) ? given : Math.max(2, Math.min(8, md * 0.32, height * 0.4));
  return { roof: 1, roofH };
}
const parseTint = (c: string | undefined): number => {
  if (!c) return -1;
  const m = c.trim().match(/^#?([0-9a-f]{6})$/i);
  if (m) return parseInt(m[1]!, 16);
  const named: Record<string, number> = { white: 0xe8e4dc, gray: 0x9a9894, grey: 0x9a9894, beige: 0xcfc1a3, brown: 0x7a5038, red: 0x9c4a36, black: 0x3a3a3c, yellow: 0xd8c27a, tan: 0xc0a47c };
  return named[c.trim().toLowerCase()] ?? -1;
};

const FLOOR_H: Record<PresetName, number> = {
  collegiate: 4.0,
  furness: 4.3,
  concrete: 3.4,
  glass: 4.0,
  rowhouse: 3.2,
  generic: 3.5,
  stone: 4.6,
};

function osmBuildingTagsAt(p: Pt): Record<string, string> | null {
  if (!osm) return null;
  for (const a of osmBuildingIndex.query(p)) if (pointInMulti(p, a.poly)) return a.tags;
  return null;
}

// tiny grid index for OSM building areas
const osmBuildingIndex = (() => {
  const cell = 60;
  const grid = new Map<string, { poly: MultiPoly; tags: Record<string, string> }[]>();
  for (const a of osm?.areas ?? []) {
    if (!a.tags.building && !a.tags['building:part']) continue;
    const b = bboxOf(a.poly.flatMap((p) => p));
    for (let i = Math.floor(b.minX / cell); i <= Math.floor(b.maxX / cell); i++)
      for (let j = Math.floor(b.minZ / cell); j <= Math.floor(b.maxZ / cell); j++) {
        const k = `${i},${j}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k)!.push(a);
      }
  }
  return { query: (p: Pt) => grid.get(`${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`) ?? [] };
})();

function pickPreset(b: { id: string; name?: string; height: number; area: number }, tags: Record<string, string> | null): PresetName {
  const mat = tags?.['building:material'] ?? tags?.['building:facade:material'] ?? '';
  if (/glass/.test(mat)) return 'glass';
  if (/concrete/.test(mat)) return 'concrete';
  if (/stone|limestone|sandstone|granite|marble/.test(mat)) return 'stone';
  if (/plaster|stucco|render/.test(mat)) return 'generic';
  if (/brick/.test(mat)) return b.area < 170 && b.height < 14 ? 'rowhouse' : 'collegiate';
  const btype = tags?.building ?? '';
  const r = (hashStr(b.id) % 1000) / 1000;
  if (btype === 'house' || btype === 'terrace' || btype === 'semidetached_house') return 'rowhouse';
  if (b.area < 170 && b.height < 14) return 'rowhouse';
  if (b.name && /college house|hall|library|chapel|church/i.test(b.name) && b.height < 40) return r < 0.8 ? 'collegiate' : 'furness';
  // No material in the data: Penn and University City are overwhelmingly brick. Tall 1960s-70s
  // towers lean concrete; glass only when OSM/overrides say so.
  if (b.height > 55) return r < 0.7 ? 'concrete' : 'collegiate';
  if (b.height > 30) return r < 0.4 ? 'concrete' : 'collegiate';
  if (b.area < 400 && b.height < 16) return r < 0.8 ? 'rowhouse' : 'collegiate';
  return r < 0.78 ? 'collegiate' : r < 0.92 ? 'concrete' : 'furness';
}

/** Overrides: exact BIN / osm id, `name:<exact>`, or `re:<regex>` on either name. Later keys refine earlier ones. */
function overrideFor(id: string, ...names: (string | undefined)[]): any {
  let out: any = {};
  for (const [k, v] of Object.entries(overrides)) {
    if (k === 'comment') continue;
    let hit = false;
    if (k === id) hit = true;
    else if (k.startsWith('name:')) hit = names.some((n) => n && n === k.slice(5));
    else if (k.startsWith('re:')) {
      const re = new RegExp(k.slice(3), 'i');
      hit = names.some((n) => n && re.test(n));
    }
    if (hit) out = { ...out, ...(v as object) };
  }
  return out;
}

const buildings: Bldg[] = [];
const heroHits = new Map<string, string[]>();
let dropped = { tiny: 0, outside: 0, flat: 0, override: 0 };
let skywalks = 0;

for (const f of city.features) {
  const pr = f.properties;
  const polys: number[][][][] =
    f.geometry.type === 'Polygon' ? [f.geometry.coordinates as number[][][]] : (f.geometry.coordinates as number[][][][]);
  const parts: Poly[] = [];
  for (const poly of polys) {
    const rings: Ring[] = [];
    for (const ring of poly) {
      const r = cleanRing(ring.map(([lon, lat]) => P.toXZ(lat!, lon!) as Pt));
      if (r) rings.push(r);
      else if (rings.length === 0) break; // outer ring degenerate -> skip polygon
    }
    if (rings.length) parts.push(orient(rings));
  }
  if (!parts.length) {
    dropped.tiny++;
    continue;
  }
  const largest = parts.reduce((a, b) => (Math.abs(signedArea(b[0]!)) > Math.abs(signedArea(a[0]!)) ? b : a));
  const centroid = ringCentroid(largest[0]!);
  const area = parts.reduce((s, p) => s + multiArea([p]), 0);
  if (area < 6) {
    dropped.tiny++;
    continue;
  }
  const core = inPlayable(centroid);
  if (!core && !inBuffer(centroid)) {
    dropped.outside++;
    continue;
  }
  const id = String(pr.bin ?? `o${pr.objectid ?? f.id}`);
  let height = Number(pr.approx_hgt ?? 0) * FT;
  const maxH = Number(pr.max_hgt ?? 0) * FT;
  if (height < 1) {
    if (maxH > 2) height = maxH * 0.85;
    else if (area > 40) height = 3;
    else {
      dropped.flat++;
      continue;
    }
  }
  const tags = osmBuildingTagsAt(centroid);
  const cityName = String(pr.building_name ?? '').trim().replace(/\s+/g, ' ');
  const name: string | undefined = (tags?.name || cityName || '').trim().replace(/\s+/g, ' ') || undefined;
  const ov = overrideFor(id, name, cityName);
  if (ov.skip) {
    dropped.override++;
    continue;
  }
  if (ov.height) height = ov.height;
  let minHeight = ov.minHeight ?? 0;
  let flags = core ? 0 : BFLAG.buffer;
  if (Number(pr.fcode) === 1830) {
    // Skywalk: a floating slab, not a wall across the street.
    flags |= BFLAG.skywalk;
    minHeight = Math.max(minHeight, height - 4.2);
    skywalks++;
  }
  let preset: PresetName = ov.preset ?? pickPreset({ id, name, height, area }, tags);
  let hero: string | undefined;
  if (name || cityName) {
    for (const h of registry.buildings) {
      const re = new RegExp(h.match);
      if ((name && re.test(name)) || re.test(cityName)) {
        if (!ov.preset && h.preset) preset = h.preset;
        if (!h.procedural && core) {
          hero = h.slug;
          flags |= BFLAG.hero;
        }
        heroHits.set(h.slug, [...(heroHits.get(h.slug) ?? []), `${id}${core ? '' : ' (OUTSIDE playable area!)'}`]);
      }
    }
  }
  if (ov.noWindows) flags |= BFLAG.noWindows;
  const floorH = ov.floorHeight ?? FLOOR_H[preset];
  const { roof, roofH } = hero || flags & BFLAG.skywalk ? { roof: 0, roofH: 0 } : roofFor(tags, ov, height, largest);
  // the Quad is one city footprint; OSM's name inside it is one of its houses (McClelland)
  const bName = hero === 'quad' && cityName ? cityName : name;
  buildings.push({ id, name: bName, parts, height, minHeight, floorH, preset, flags, hero, centroid, area, bbox: bboxOf(parts.flatMap((p) => p)), roof, roofH, tint: parseTint(ov.color ?? tags?.['building:colour']), source: 'city', mix: mixFor(ov, tags ?? null, preset, (hashStr(id) % 1000) / 1000) });
}
// ---- OSM reconciliation ----
if (osm) {
  interface OB { id: string; tags: Record<string, string>; poly: Poly; area: number; c: Pt; used: boolean }
  const obs: OB[] = [];
  for (const a of osm.areas) {
    if (!a.tags.building || a.tags.building === 'no' || a.tags.building === 'roof') continue;
    for (const poly of a.poly) {
      const area = multiArea([poly]);
      if (area < 8) continue;
      obs.push({ id: a.id, tags: a.tags, poly, area, c: ringCentroid(poly[0]!), used: false });
    }
  }
  const cell = 50;
  const og = new Map<string, OB[]>();
  for (const o of obs) {
    const k = `${Math.floor(o.c[0] / cell)},${Math.floor(o.c[1] / cell)}`;
    if (!og.has(k)) og.set(k, []);
    og.get(k)!.push(o);
  }
  const osmIn = (b: Bldg): OB[] => {
    const out: OB[] = [];
    for (let i = Math.floor(b.bbox.minX / cell); i <= Math.floor(b.bbox.maxX / cell); i++)
      for (let j = Math.floor(b.bbox.minZ / cell); j <= Math.floor(b.bbox.maxZ / cell); j++)
        for (const o of og.get(`${i},${j}`) ?? []) if (b.parts.some((p) => pointInPoly(o.c, p))) out.push(o);
    return out;
  };
  const makeFromOsm = (o: OB, fallbackH: number): Bldg | null => {
    const core = inPlayable(o.c);
    if (!core && !inBuffer(o.c)) return null;
    const rings = o.poly.map((r) => cleanRing(r)).filter((r): r is Ring => !!r);
    if (!rings.length) return null;
    const poly = orient(rings);
    let height = osmHeight(o.tags);
    if (!Number.isFinite(height)) height = fallbackH;
    const minHeight = Math.max(0, parseLen(o.tags.min_height) || 0);
    const name = (o.tags.name ?? '').trim() || undefined;
    const id = `osm${o.id}`;
    const ov = overrideFor(id, name);
    if (ov.skip) return null;
    if (ov.height) height = ov.height;
    const preset: PresetName = ov.preset ?? pickPreset({ id, name, height, area: o.area }, o.tags);
    const { roof, roofH } = roofFor(o.tags, ov, height, poly);
    return {
      id, name, parts: [poly], height, minHeight, floorH: ov.floorHeight ?? FLOOR_H[preset], preset,
      flags: (core ? 0 : BFLAG.buffer) | (ov.noWindows ? BFLAG.noWindows : 0),
      centroid: o.c, area: o.area, bbox: bboxOf(poly), roof, roofH, tint: parseTint(ov.color ?? o.tags['building:colour']), source: 'osm', mix: mixFor(ov, o.tags, preset, (hashStr(id) % 1000) / 1000),
    };
  };
  let split = 0;
  let splitInto = 0;
  for (let i = buildings.length - 1; i >= 0; i--) {
    const b = buildings[i]!;
    const inside = osmIn(b);
    inside.forEach((o) => (o.used = true));
    if (b.hero || b.flags & BFLAG.skywalk || inside.length < 2) continue;
    const sum = inside.reduce((s, o) => s + o.area, 0);
    if (sum < b.area * 0.55 || sum > b.area * 1.5) continue;
    const repl = inside.map((o) => makeFromOsm(o, b.height)).filter((x): x is Bldg => !!x);
    if (repl.length < 2) continue;
    buildings.splice(i, 1, ...repl);
    split++;
    splitInto += repl.length;
  }
  // OSM buildings the city doesn't have (new construction etc.)
  const cityHit = (p: Pt) => buildings.some((b) => p[0] >= b.bbox.minX && p[0] <= b.bbox.maxX && p[1] >= b.bbox.minZ && p[1] <= b.bbox.maxZ && b.parts.some((q) => pointInPoly(p, q)));
  let added = 0;
  for (const o of obs) {
    if (o.used || o.area < 40) continue;
    // reject if a meaningful share of it overlaps an existing footprint
    const r = o.poly[0]!;
    const probes: Pt[] = [o.c, ...r.filter((_, k) => k % Math.max(1, Math.floor(r.length / 6)) === 0).map((p) => [p[0] * 0.7 + o.c[0] * 0.3, p[1] * 0.7 + o.c[1] * 0.3] as Pt)];
    if (probes.filter(cityHit).length > probes.length * 0.25) continue;
    const nb = makeFromOsm(o, Number.isFinite(osmHeight(o.tags)) ? osmHeight(o.tags) : 9);
    if (nb) {
      buildings.push(nb);
      added++;
    }
  }
  log(`OSM reconciliation: split ${split} merged city footprints into ${splitInto} OSM buildings; added ${added} buildings the city data lacks`);
}
log(`pitched roofs: ${buildings.filter((b) => b.roof).length}`);

log(
  `buildings kept: ${buildings.length} (core ${buildings.filter((b) => !(b.flags & BFLAG.buffer)).length}, buffer ${buildings.filter((b) => b.flags & BFLAG.buffer).length}); dropped tiny ${dropped.tiny}, outside ${dropped.outside}, flat ${dropped.flat}, override ${dropped.override}; skywalks floated ${skywalks}`,
);
for (const h of registry.buildings) log(`hero ${h.slug}: ${heroHits.get(h.slug)?.join(', ') ?? 'NOT FOUND'}`);
const presetCounts = PRESETS.map((p) => `${p}=${buildings.filter((b) => b.preset === p).length}`).join(', ');
log(`presets: ${presetCounts}`);

// building spatial grid (for prop placement tests)
const bGrid = (() => {
  const cell = 40;
  const grid = new Map<string, Bldg[]>();
  for (const b of buildings)
    for (let i = Math.floor(b.bbox.minX / cell); i <= Math.floor(b.bbox.maxX / cell); i++)
      for (let j = Math.floor(b.bbox.minZ / cell); j <= Math.floor(b.bbox.maxZ / cell); j++) {
        const k = `${i},${j}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k)!.push(b);
      }
  return {
    hit(p: Pt, pad = 0): boolean {
      for (let di = -1; di <= 1; di++)
        for (let dj = -1; dj <= 1; dj++) {
          if (pad === 0 && (di || dj)) continue;
          for (const b of grid.get(`${Math.floor(p[0] / cell) + di},${Math.floor(p[1] / cell) + dj}`) ?? []) {
            if (p[0] < b.bbox.minX - pad || p[0] > b.bbox.maxX + pad || p[1] < b.bbox.minZ - pad || p[1] > b.bbox.maxZ + pad) continue;
            if (pad === 0) {
              if (b.parts.some((part) => pointInPoly(p, part))) return true;
            } else {
              const probes: Pt[] = [p, [p[0] + pad, p[1]], [p[0] - pad, p[1]], [p[0], p[1] + pad], [p[0], p[1] - pad]];
              if (probes.some((q) => b.parts.some((part) => pointInPoly(q, part)))) return true;
            }
          }
        }
      return false;
    },
  };
})();

// ---------------------------------------------------------------- terrain (optional LiDAR)
const lidarPath = process.env.LIDAR_FILE ?? join(RAW, 'lidar.bin.gz');
const lidar = loadLidar(lidarPath);
let estimatedGround = false;
if (lidar && coverage(lidar.ground) < 0.05) {
  estimatedGround = true;
  // first-run files had no ground class: estimate it from the rooftop surface
  const mask = rasterize(lidar, buildings.flatMap((bd) => bd.parts.map((pp) => pp[0]!)), 1.5);
  const cov = groundFromTop(lidar, mask);
  log(`terrain: file has no ground class, estimated ground from the top surface (${(cov * 100).toFixed(0)}% of cells)`);
}
if (lidar) setRef(lidar);
// an estimated ground can bulge where trees/roofs leaked through; keep its local relief tight
const terrain = buildTerrain(lidar, { minX: bufferBox.minX - 60, minZ: bufferBox.minZ - 60, maxX: bufferBox.maxX + 60, maxZ: bufferBox.maxZ + 60 }, 2, estimatedGround ? 2.5 : 8);
if (lidar) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of terrain.data) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  log(`terrain: LiDAR ${lidar.w}x${lidar.h} @ ${lidar.cell} m, y=0 is NAVD88 ${lidar.ref.toFixed(1)} m; campus spans ${lo.toFixed(1)}..${hi.toFixed(1)} m`);
} else log('terrain: no data/raw/lidar.bin.gz, world stays flat');

// ---------------------------------------------------------------- the Quad (data/quad.json, scripts/lib/quad.ts)
let quad: QuadResult | null = null;
let quadFp: Poly | null = null;
{
  const qb = buildings.find((b) => b.hero === 'quad');
  if (qb && osm && quadCfg) {
    quadFp = qb.parts[0]!;
    quad = quadExtract({ fp: qb.parts[0]!, osm, lidar, cfg: quadCfg, log });
    // the Junior Balcony: the ground under it stays below its deck, and in front of it drops
    // straight to the Lower Quad (a 2 m grid can't hold a 4 m wall, so the drop is hidden under
    // the deck's last 2 m)
    const bal = quad.balcony;
    if (bal && lidar) {
      const t = terrain;
      let nUnder = 0;
      let nFront = 0;
      for (let j = 0; j < t.h; j++)
        for (let i = 0; i < t.w; i++) {
          const p: Pt = [t.x0 + (i + 0.5) * t.cell, t.z0 + (j + 0.5) * t.cell];
          const k = j * t.w + i;
          if (pointInRing(p, bal.ring) && t.data[k]! > bal.top - 0.15) {
            t.data[k] = bal.top - 0.15;
            nUnder++;
          }
          // the long front onto the Lower Quad (its east side): the Lower Quad's level from 2 m
          // inside the deck to 4 m out
          for (const [a, b] of bal.front) {
            const dx = b[0] - a[0];
            const dz = b[1] - a[1];
            const L = Math.hypot(dx, dz);
            if (L < 20) continue;
            const u = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L;
            const o = ((p[0] - a[0]) * dz - (p[1] - a[1]) * dx) / L; // outward
            if (u < 1 || u > L - 1 || o < -2 || o > 4) continue;
            const g = rawGround([a[0] + (dx / L) * u + (dz / L) * 7, a[1] + (dz / L) * u - (dx / L) * 7], 2);
            if (Number.isFinite(g)) {
              t.data[k] = g;
              nFront++;
            }
          }
        }
      log(`quad: balcony deck at y ${bal.top}; ground lowered under it (${nUnder} cells) and dropped to the Lower Quad in front (${nFront})`);
    }
  }
}

// ---------------------------------------------------------------- cuts (data/cuts.json)
// pieces of footprints that a hero / placement draws itself (e.g. the Penn Museum's entrance pavilion)
{
  const cuts = existsSync(join(ROOT, 'data', 'cuts.json')) ? readJson<{ cuts: { match: string; poly: Pt[] }[] }>('data/cuts.json').cuts : [];
  for (const c of cuts) {
    const re = new RegExp(c.match, 'i');
    let hits = 0;
    for (const b of buildings) {
      if (!b.name || !re.test(b.name) || b.id.includes('~')) continue;
      const parts = difference(b.parts, [[c.poly]]).filter((p) => Math.abs(signedArea(p[0]!)) > 2);
      if (!parts.length) continue;
      b.parts = parts;
      b.bbox = bboxOf(parts.flatMap((p) => p));
      b.area = parts.reduce((s2, p) => s2 + multiArea([p]), 0);
      hits++;
    }
    log(`cut: ${c.match}: ${hits ? `${hits} building(s)` : 'nothing matched'}`);
  }
}

// ---------------------------------------------------------------- roofs from LiDAR (height tiers)
if (lidar) {
  // same as the client's baseUnder(): lowest ground along the footprint edges + centre
  const baseOf = (ring: Ring) => {
    let lo = Infinity;
    let cx = 0;
    let cz = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      cx += a[0];
      cz += a[1];
      const k = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
      for (let q = 0; q < k; q++) lo = Math.min(lo, terrain.at(a[0] + ((b[0] - a[0]) * q) / k, a[1] + ((b[1] - a[1]) * q) / k));
    }
    return Math.min(lo, terrain.at(cx / ring.length, cz / ring.length));
  };
  let reheight = 0;
  let tiered = 0;
  const extra: Bldg[] = [];
  for (const b of buildings) {
    if (b.hero || b.roof === 1 || roofSpecFor(b)) continue;
    const main = b.parts.reduce((a, c) => (Math.abs(signedArea(c[0]!)) > Math.abs(signedArea(a[0]!)) ? c : a));
    const base = baseOf(main[0]!);
    const r = roofTiers(lidar, main, base, (a, c) => intersect(a, c));
    if (!r || r.base < 2.5 || r.base > 300) continue;
    if (Math.abs(r.base - b.height) > 0.8) {
      b.height = r.base;
      reheight++;
    }
    r.tiers.forEach((t, k) => {
      for (const poly of t.polys) {
        const d = baseOf(poly[0]!) - base;
        extra.push({
          ...b,
          id: `${b.id}~t${k + 1}`,
          parts: [poly],
          height: t.h - d,
          minHeight: Math.max(0, t.min - d),
          bbox: bboxOf(poly),
          area: Math.abs(signedArea(poly[0]!)),
          roof: 0,
          roofH: 0,
        });
      }
    });
    if (r.tiers.length) tiered++;
  }
  buildings.push(...extra);
  log(`roofs: LiDAR re-measured ${reheight} building heights; ${tiered} buildings split into height tiers (+${extra.length} tier parts)`);

  // ---- real roofs (data/roofs.json): heights from the LiDAR's top surface (absolute, like terrain.at)
  const topAt = (x: number, z: number) => {
    const i = Math.floor((x - lidar.x0) / lidar.cell);
    const j = Math.floor((z - lidar.z0) / lidar.cell);
    if (i < 0 || j < 0 || i >= lidar.w || j >= lidar.h) return NaN;
    return lidar.top[j * lidar.w + i]!;
  };
  const median = (v: number[]) => {
    const a = v.filter((x) => Number.isFinite(x)).sort((p, q) => p - q);
    return a.length ? a[a.length >> 1]! : NaN;
  };
  const roofExtra: Bldg[] = [];
  for (const b of buildings) {
    const e = roofSpecFor(b);
    if (!e) continue;
    e.hits++;
    const sp = e.spec;
    const main = b.parts.reduce((a, c) => (Math.abs(signedArea(c[0]!)) > Math.abs(signedArea(a[0]!)) ? c : a));
    const ground = baseOf(main[0]!);
    // anything far above the building is a bird or a crane, not the roof
    const top = (x: number, z: number) => {
      const v = topAt(x, z);
      return v > ground + 120 ? NaN : v;
    };
    const clip: Poly | null = sp.split ? [sp.split] : null;
    const mainPieces = clip ? difference([main], [clip]) : [main];
    const splitPieces = clip ? intersect([main], [clip]) : [];
    const report2: string[] = [];
    // one wing: eave = median just inside both long walls, ridge = median along the axis (away from the
    // ends), chimneys = highest point within 3 m of each gable end
    const wingRoof = (w: RoofWing, base: number) => {
      const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
      const t: Pt = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L];
      const n: Pt = [-t[1], t[0]];
      const eaves: number[] = [];
      const ridge: number[] = [];
      for (let s2 = L * 0.2; s2 <= L * 0.8; s2 += 1) {
        for (const side of [-1, 1]) eaves.push(top(w.a[0] + t[0] * s2 + n[0] * side * (w.halfWidth - 1.2), w.a[1] + t[1] * s2 + n[1] * side * (w.halfWidth - 1.2)));
        let m = -Infinity;
        for (let u = -1; u <= 1; u += 0.5) m = Math.max(m, top(w.a[0] + t[0] * s2 + n[0] * u, w.a[1] + t[1] * s2 + n[1] * u) || -Infinity);
        if (Number.isFinite(m)) ridge.push(m);
      }
      const chim = (p: Pt, inward: number) => {
        let m = -Infinity;
        for (let s2 = 0; s2 <= 3; s2 += 0.5) for (let u = -2; u <= 2; u += 0.5) m = Math.max(m, top(p[0] + t[0] * s2 * inward + n[0] * u, p[1] + t[1] * s2 * inward + n[1] * u) || -Infinity);
        return m;
      };
      const yE = median(eaves) - base;
      const yR = median(ridge) - base;
      const cA = w.endA === 'gable' ? chim(w.a, 1) - base : 0;
      const cB = w.endB === 'gable' ? chim(w.b, -1) - base : 0;
      if (!(yE > 2 && yR > yE + 0.5)) throw new Error(`roofs.json: ${b.name} ${w.name}: LiDAR eave ${yE.toFixed(1)} / ridge ${yR.toFixed(1)} make no roof`);
      const END = { abut: 0, gable: 1 } as const;
      report2.push(`${w.name}: eave ${yE.toFixed(1)} m, ridge ${yR.toFixed(1)} m${cA > yR + 1 ? `, pier at the ${w.endA} end to ${cA.toFixed(1)} m` : ''}`);
      return {
        yE,
        spec: [1, w.a[0], w.a[1], w.b[0], w.b[1], w.halfWidth, yE, yR, w.bands ?? 3, END[w.endA], END[w.endB], cA > yR + 1 ? cA : 0, cB > yR + 1 ? cB : 0].map((v) => +v.toFixed(3)).concat(parseTint(sp.brick)),
      };
    };
    const wings = sp.wings ?? [];
    // the main piece keeps the building's id (doors, signs, porches); a split-off wing is `~w1`
    const mainBase = baseOf(mainPieces[0]![0]!);
    const mainRoofs: number[][] = [];
    let mainEave = b.height;
    for (const w of wings.filter((q) => q.piece === 'main')) {
      const r2 = wingRoof(w, mainBase);
      mainRoofs.push(r2.spec);
      mainEave = r2.yE;
    }
    if (splitPieces.length) {
      const poly = splitPieces.reduce((a, c) => (Math.abs(signedArea(c[0]!)) > Math.abs(signedArea(a[0]!)) ? c : a));
      const base = baseOf(poly[0]!);
      const roofs: number[][] = [];
      let eave = b.height;
      for (const w of wings.filter((q) => q.piece === 'split')) {
        const r2 = wingRoof(w, base);
        roofs.push(r2.spec);
        eave = r2.yE;
      }
      roofExtra.push({ ...b, id: `${b.id}~w1`, parts: [poly], height: eave, minHeight: 0, flags: b.flags | BFLAG.customRoof, bbox: bboxOf(poly), area: Math.abs(signedArea(poly[0]!)), centroid: ringCentroid(poly[0]!), roofs, roof: 0, roofH: 0 });
    }
    b.parts = mainPieces;
    b.height = mainEave;
    b.flags |= BFLAG.customRoof;
    b.roofs = mainRoofs;
    b.bbox = bboxOf(mainPieces.flatMap((p) => p));
    b.area = mainPieces.reduce((s2, p) => s2 + multiArea([p]), 0);
    if (sp.drum) {
      const d = sp.drum;
      const ring: Ring = [];
      // one wall face per window bay when the photo gives the bay count (the facade shader puts a
      // whole number of window columns on each face)
      const NB = d.bays ?? 48;
      for (let k = 0; k < NB; k++) ring.push([d.cx + Math.cos((k / NB) * Math.PI * 2) * d.r, d.cz + Math.sin((k / NB) * Math.PI * 2) * d.r]);
      const base = baseOf(ring);
      // radial profile: median over every direction at each radius
      const prof: number[] = [];
      for (let r = 0; r <= Math.ceil(d.r); r++) {
        const v: number[] = [];
        for (let a = 0; a < 360; a += 5) v.push(top(d.cx + Math.cos((a * Math.PI) / 180) * r, d.cz + Math.sin((a * Math.PI) / 180) * r));
        prof.push(median(v));
      }
      const yE = median([prof[Math.floor(d.r - 1)]!, prof[Math.floor(d.r - 2)]!].filter(Number.isFinite)) - base;
      let rC = 8;
      for (let r = 8; r <= d.r - 4; r++) if ((prof[r] ?? -Infinity) > (prof[rC] ?? -Infinity)) rC = r;
      const yC = prof[rC]! - base;
      const yI = median(prof.slice(2, 7)) - base;
      // the lower centre ends where the profile climbs halfway to the crown
      let rI = 2;
      for (let r = 2; r < rC; r++) if (prof[r]! - base < yI + (yC - yI) * 0.5) rI = r;
      if (!(yE > mainEave + 2 && yC > yE + 1)) throw new Error(`roofs.json: ${b.name} drum: LiDAR eave ${yE.toFixed(1)} / crown ${yC.toFixed(1)} make no roof`);
      // the centre: flat at the height where the inner slope levels off
      let yIn = Math.min(yC, Math.max(yI, prof[rI]! - base));
      let roofs = [[2, d.cx, d.cz, d.r, yE, rC, yC, rI, yIn, d.bands ?? 3].map((v) => +v.toFixed(3))];
      if (d.tiers?.length) {
        // the profile at a fractional radius (the medians are at whole metres)
        const P = (r: number) => {
          const i = Math.floor(r);
          const f = r - i;
          return (prof[i]! * (1 - f) + (prof[i + 1] ?? prof[i]!) * f) - base;
        };
        const step = d.step ?? 0.5;
        const pts: number[] = [];
        let prev = yE;
        d.tiers.forEach(([ro, ri], k) => {
          const yo = k === 0 ? yE : Math.max(P(ro), prev + step);
          const yi = Math.max(P(ri), yo + 0.3);
          pts.push(ro, yo, ri, yi);
          prev = yi;
        });
        const rCt = d.tiers[d.tiers.length - 1]![1];
        const rIt = Math.min(rI, rCt - 2);
        yIn = Math.min(prev, Math.max(yI, P(rIt)));
        roofs = [[3, d.cx, d.cz, d.r, yE, d.rail ?? 0, rIt, yIn, pts.length / 2, ...pts].map((v) => +v.toFixed(3))];
        report2.push(`drum tiers: ${d.tiers.map((_, k) => `${pts[k * 4 + 1]!.toFixed(1)}-${pts[k * 4 + 3]!.toFixed(1)} m`).join(', ')}`);
      }
      // the tower stands on the main piece's eave and goes up to its own; or, with `ground`, it
      // stands on the ground (cut out of the main piece) so its own windows run all the way down
      let minH = mainEave + mainBase - base;
      if (d.ground) {
        minH = 0;
        const parts = difference(b.parts, [[ring]]).filter((p) => Math.abs(signedArea(p[0]!)) > 2);
        if (parts.length) {
          b.parts = parts;
          b.bbox = bboxOf(parts.flatMap((p) => p));
          b.area = parts.reduce((s2, p) => s2 + multiArea([p]), 0);
        }
      }
      roofExtra.push({ ...b, id: `${b.id}~d`, parts: [[ring]], height: yE, minHeight: minH, flags: b.flags | BFLAG.customRoof, bbox: bboxOf([ring]), area: Math.abs(signedArea(ring)), centroid: [d.cx, d.cz], roofs, roof: 0, roofH: 0 });
      report2.push(`drum: walls ${minH.toFixed(1)}-${yE.toFixed(1)} m, crown ${yC.toFixed(1)} m at r ${rC} m, centre ${yIn.toFixed(1)} m inside r ${rI} m`);
    }
    log(`roof: ${b.name}: ${report2.join('; ')}`);
  }
  buildings.push(...roofExtra);
  for (const e of roofFile) if (!e.hits) log(`  roofs.json: nothing matches ${e.re.source}`);
}

// ---------------------------------------------------------------- ground layer sources (OSM)

interface Src {
  poly: Poly;
  bbox: BBox2;
}
const sources = new Map<number, Src[]>();
const addSrc = (layer: number, poly: Poly) => {
  if (!sources.has(layer)) sources.set(layer, []);
  sources.get(layer)!.push({ poly, bbox: bboxOf(poly) });
};

const ROAD_W: Record<string, number> = {
  motorway: 20,
  trunk: 15,
  primary: 13,
  secondary: 11,
  tertiary: 10,
  unclassified: 8,
  residential: 8,
  living_street: 6,
  service: 5,
  motorway_link: 7,
  trunk_link: 7,
  primary_link: 7,
  secondary_link: 7,
  tertiary_link: 7,
  busway: 7,
};
const PATH_W: Record<string, number> = { footway: 2.8, path: 2.2, cycleway: 2.5, steps: 3, pedestrian: 7, track: 3, bridleway: 2 };
const SIDEWALK_ROADS = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street']);

interface RoadLine {
  pts: Pt[];
  half: number;
  cls: string;
  name?: string;
  /** 1 one way along pts, -1 against, 0 both */
  ow: number;
  lanes: number;
  /** parallel parking on the [left, right] side (as you go along pts) */
  park: [boolean, boolean];
  /** has sidewalks (a street with a curb, not tagged sidewalk=no) */
  sw?: boolean;
}
/** OSM footway=sidewalk centerlines and crossings (for people walking) */
const sidewalkLines: Pt[][] = [];
const crossLines: Pt[][] = [];
/** parking per side from OSM tags; undefined = not tagged */
function parkingSide(t: Record<string, string>, side: 'left' | 'right'): boolean | undefined {
  const v = t[`parking:${side}`] ?? t['parking:both'] ?? t[`parking:lane:${side}`] ?? t['parking:lane:both'];
  if (v === undefined) return undefined;
  return /^(lane|street_side|parallel|on_street|half_on_kerb|on_kerb|yes)$/.test(v);
}
const roadLines: RoadLine[] = [];
const pathLines: { pts: Pt[]; half: number; brick: boolean; name?: string; bridge: boolean; crossing?: boolean }[] = [];
/** Penn's brick walks, kept as centerlines so the client can lay path-aligned paving on them. style 1 = Locust Walk */
const walkLines: { pts: Pt[]; half: number; style: number }[] = [];
/** Locust Walk sits this far below the doors and lawns beside it (m)... */
const LOCUST_DIP = 0.3;
/** ...and its mulch beds, this wide behind each curb, slope down to it */
const BED_W = 2.6;

function widthOf(tags: Record<string, string>, def: number): number {
  const w = parseFloat(tags.width ?? '');
  if (Number.isFinite(w) && w > 0.5 && w < 60) return w;
  const lanes = parseInt(tags.lanes ?? '', 10);
  if (Number.isFinite(lanes) && lanes > 0 && def >= 6) return Math.max(def * 0.7, lanes * 3.3 + 1);
  return def;
}

if (osm) {
  for (const a of osm.areas) {
    const t = a.tags;
    if (t.building || t['building:part']) continue;
    let layer = -1;
    if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin') layer = GROUND.water;
    else if (t.leisure === 'pitch' || t.leisure === 'track') layer = GROUND.pitch;
    else if (t.amenity === 'parking' && !/underground|multi-storey|rooftop/.test(t.parking ?? '')) layer = GROUND.parking;
    else if (t['area:highway'] || t.highway === 'pedestrian' || t.place === 'square' || t.leisure === 'playground')
      layer = /Locust Walk/i.test(t.name ?? '') ? GROUND.brick : GROUND.path;
    else if (
      /^(grass|meadow|recreation_ground|village_green|cemetery|allotments|forest|greenfield)$/.test(t.landuse ?? '') ||
      /^(park|garden|common|dog_park|golf_course|nature_reserve)$/.test(t.leisure ?? '') ||
      /^(grassland|scrub|wood|heath|wetland)$/.test(t.natural ?? '')
    )
      layer = GROUND.grass;
    if (layer < 0) continue;
    for (const poly of a.poly) addSrc(layer, poly);
  }
  for (const l of osm.lines) {
    const t = l.tags;
    if (t.tunnel && t.tunnel !== 'no') continue;
    if (parseInt(t.layer ?? '0', 10) < 0) continue;
    if (t.area === 'yes') continue;
    if (t.highway && ROAD_W[t.highway] !== undefined) {
      const half = widthOf(t, ROAD_W[t.highway]!) / 2;
      const ow = /^(yes|1|true)$/.test(t.oneway ?? '') ? 1 : t.oneway === '-1' ? -1 : 0;
      const lanes = Math.max(1, parseInt(t.lanes ?? '', 10) || (ow ? 1 : 2));
      // untagged: parking both sides on side streets, none on the arterials
      const def = /^(residential|tertiary|unclassified|living_street|secondary)$/.test(t.highway);
      const tagL = parkingSide(t, 'left');
      const tagR = parkingSide(t, 'right');
      const park: [boolean, boolean] = [tagL ?? def, tagR ?? def];
      // narrow streets park one side only, and traffic gets the other; on any street, parking
      // only where it fits beside the moving lanes (2.8 m a lane, 2.3 m a parked car). The side
      // kept is the one OSM tags, else the right-hand side of the way.
      const travel = (ow ? lanes : Math.max(2, lanes)) * 2.8;
      if (park[0] && park[1] && (half * 2 <= 9 || half * 2 < travel + 4.6)) {
        if (tagL !== undefined && tagR === undefined) park[1] = false;
        else park[0] = false;
      }
      if ((park[0] || park[1]) && half * 2 < travel + 2.3) {
        park[0] = false;
        park[1] = false;
      }
      roadLines.push({ pts: l.pts, half, cls: t.highway, name: t.name, ow, lanes, park, sw: SIDEWALK_ROADS.has(t.highway) && t.sidewalk !== 'no' && t.sidewalk !== 'none' });
      for (const pc of bufferPolylinePieces(l.pts, half)) addSrc(GROUND.road, pc);
      if (SIDEWALK_ROADS.has(t.highway) && t.sidewalk !== 'no' && t.sidewalk !== 'none') {
        // a Penn street's sidewalk: ~1.7 m of setts with the trees, then ~3.5 m of concrete (photo)
        for (const pc of bufferPolylinePieces(l.pts, half + 5.2)) addSrc(GROUND.sidewalk, pc);
      }
    } else if (t.highway && PATH_W[t.highway] !== undefined) {
      if (t.footway === 'sidewalk') {
        for (const pc of bufferPolylinePieces(l.pts, widthOf(t, 2.4) / 2)) addSrc(GROUND.sidewalk, pc);
        sidewalkLines.push(l.pts);
        continue;
      }
      if (t.footway === 'crossing') crossLines.push(l.pts);
      // the sunken brick ground layer is Locust only; other walks get their paving from the ribbon on top
      const brick = /Locust Walk/i.test(t.name ?? '');
      const isBridge = !!t.bridge && t.bridge !== 'no';
      const brickWalk = /Walk$/i.test(t.name ?? '') || /^(brick|paving_stones|sett)$/.test(t.surface ?? '') || t.highway === 'pedestrian' || brickWays.has(l.id);
      if (brickWalk && !isBridge && t.highway !== 'steps' && t.highway !== 'cycleway') {
        const locust = /Locust Walk/i.test(t.name ?? '');
        const w = widthOf(t, locust ? 10 : t.highway === 'pedestrian' ? 7 : /Walk$/i.test(t.name ?? '') ? 6 : 3.2);
        // in the Quad's courtyards its walks are paved their own way (quadWalks): only the rest here
        for (const pts of outsideQuadCourts(l.pts)) walkLines.push({ pts, half: w / 2, style: locust ? 1 : 0 });
      }
      const def = /Locust Walk/i.test(t.name ?? '') ? 10 : /Walk$/i.test(t.name ?? '') ? 6 : PATH_W[t.highway]!;
      const half = widthOf(t, def) / 2;
      pathLines.push({ pts: l.pts, half, brick, name: t.name, bridge: !!t.bridge && t.bridge !== 'no', crossing: t.footway === 'crossing' });
      if (!isBridge) for (const pc of bufferPolylinePieces(l.pts, half)) addSrc(brick ? GROUND.brick : GROUND.path, pc);
    } else if (t.railway && /^(rail|light_rail|tram|narrow_gauge)$/.test(t.railway)) {
      for (const pc of bufferPolylinePieces(l.pts, widthOf(t, 3.4) / 2)) addSrc(GROUND.rail, pc);
    }
  }
  // Locust Walk's beds: one continuous mulch strip behind each curb (ferns and flowers in it).
  // Anything mapped on top (paths, plazas, streets, sidewalks) wins; it replaces the lawn.
  for (const w of walkLines) if (w.style === 1) for (const pc of bufferPolylinePieces(w.pts, w.half + BED_W)) addSrc(GROUND.mulch, pc);
  // its benches and trash cans stand in paved pockets cut into the beds, flush with the walk
  for (const pk of locustPockets()) addSrc(GROUND.brick, [pk.ring]);
  // the Quad's walks (see quadWalks): their paving, the setts strips and the beds beside them
  for (const qw of quadWalks()) {
    walkLines.push({ pts: qw.pts, half: qw.half, style: 4 });
    for (const sd of qw.sides) {
      const off = offsetPolyline(qw.pts, sd.side * (qw.half + sd.width / 2));
      for (const pc of bufferPolylinePieces(off, sd.width / 2)) addSrc(sd.kind === 'bed' ? GROUND.mulch : GROUND.setts, pc);
    }
  }
  log(`ground sources: ${[...sources].map(([k, v]) => `${Object.keys(GROUND).find((n) => (GROUND as any)[n] === k)}=${v.length}`).join(', ')}`);
}

// ---------------------------------------------------------------- Locust's bench pockets
// On Locust Walk the benches and trash cans don't stand in the beds: the curb steps back round each
// one into a little paved pocket, so it sits flush with the walk's edge and the walk keeps its
// width. One per OSM bench / waste basket within reach of Locust's edge.
interface Pocket {
  wi: number;
  side: number;
  u0: number;
  u1: number;
  depth: number;
  ring: Ring;
  /** where the bench / can goes, and the way it faces (toward the walk) */
  at: Pt;
  face: number;
}
// (var and function declarations: the ground layers ask for these before this point in the file)
// eslint-disable-next-line no-var
var pocketCache: { list: Pocket[]; byPoint: Map<string, Pocket> } | undefined;
function pointKey(p: Pt): string {
  return `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
}
function locustPocketsAll(): { list: Pocket[]; byPoint: Map<string, Pocket> } {
  if (pocketCache) return pocketCache;
  const list: Pocket[] = [];
  const byPoint = new Map<string, Pocket>();
  pocketCache = { list, byPoint };
  if (!osm) return pocketCache;
  for (const pt of osm.points) {
    const t = pt.tags;
    const bench = t.amenity === 'bench';
    if (!bench && t.amenity !== 'waste_basket' && t.amenity !== 'recycling') continue;
    let best: { wi: number; u: number; lat: number; t: Pt; c: Pt; total: number; dist: number } | null = null;
    for (const [wi, w] of walkLines.entries()) {
      if (w.style !== 1) continue;
      let u = 0;
      let total = 0;
      for (let k = 1; k < w.pts.length; k++) total += Math.hypot(w.pts[k]![0] - w.pts[k - 1]![0], w.pts[k]![1] - w.pts[k - 1]![1]);
      for (let k = 1; k < w.pts.length; k++) {
        const a = w.pts[k - 1]!;
        const b = w.pts[k]!;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-6) continue;
        const tt: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
        const d = Math.max(0, Math.min(len, (pt.p[0] - a[0]) * tt[0] + (pt.p[1] - a[1]) * tt[1]));
        const c: Pt = [a[0] + tt[0] * d, a[1] + tt[1] * d];
        const lat = (pt.p[0] - c[0]) * -tt[1] + (pt.p[1] - c[1]) * tt[0];
        const dist = Math.hypot(pt.p[0] - c[0], pt.p[1] - c[1]);
        if (!best || dist < best.dist) best = { wi, u: u + d, lat, t: tt, c, total, dist };
        u += len;
      }
    }
    if (!best) continue;
    const w = walkLines[best.wi]!;
    if (Math.abs(best.lat) > w.half + BED_W + 1) continue;
    const along = bench ? 2.3 : 1.2;
    const depth = bench ? 0.95 : 0.85;
    if (best.u - along / 2 < 2 || best.u + along / 2 > best.total - 2) continue;
    const side = best.lat >= 0 ? 1 : -1;
    const n: Pt = [-best.t[1] * side, best.t[0] * side];
    const P = (du: number, l: number): Pt => [best!.c[0] + best!.t[0] * du + n[0] * l, best!.c[1] + best!.t[1] * du + n[1] * l];
    // not where another walk meets Locust, and not on top of another pocket
    const onOther = (q: Pt) =>
      walkLines.some((o, oi) => oi !== best!.wi && o.pts.some((_, k) => k > 0 && distToSeg(q, o.pts[k - 1]!, o.pts[k]!) < o.half + 0.3)) ||
      pathLines.some((o) => !/Locust Walk/i.test(o.name ?? '') && o.pts.some((_, k) => k > 0 && distToSeg(q, o.pts[k - 1]!, o.pts[k]!) < o.half + 0.3));
    if (onOther(P(0, w.half + depth / 2)) || onOther(P(-along / 2, w.half + 0.3)) || onOther(P(along / 2, w.half + 0.3))) continue;
    const u0 = best.u - along / 2;
    const u1 = best.u + along / 2;
    if (list.some((q) => q.wi === best!.wi && q.side === side && q.u0 < u1 + 0.5 && q.u1 > u0 - 0.5)) continue;
    const pk: Pocket = {
      wi: best.wi,
      side,
      u0,
      u1,
      depth,
      ring: [P(-along / 2, w.half - 0.05), P(along / 2, w.half - 0.05), P(along / 2, w.half + depth), P(-along / 2, w.half + depth)],
      at: P(0, w.half + (bench ? 0.45 : 0.42)),
      face: Math.atan2(-n[0], -n[1]),
    };
    list.push(pk);
    byPoint.set(pointKey(pt.p), pk);
  }
  return pocketCache;
}
function locustPockets(): Pocket[] {
  return locustPocketsAll().list;
}

// ---------------------------------------------------------------- the Quad's walks
// Vedh's photo of a walk inside the Quad: dark grey pavers edged with light granite; on the lawn
// side a strip of granite setts with a row of tall trees in it and backless benches between them,
// square to the walk; on the building side a curbed bed of ground cover with small multi-stemmed
// trees. Every OSM footway in the Quad's courtyards gets the paving; the ones running along a range
// (a wall within 6.5 m on one side) get the setts, trees and bed too.
interface QuadWalk {
  pts: Pt[];
  half: number;
  /** per side (+1 left, -1 right): 'bed' (a wall that close, width to it), 'lawn', or null */
  sides: { side: number; kind: 'bed' | 'lawn'; width: number }[];
}
/** The parts of a line outside the Quad's courtyards (resampled every metre where it enters one). */
function outsideQuadCourts(pts: Pt[]): Pt[][] {
  if (!quad || !pts.some((p) => quad!.courts.some((c) => pointInRing(p, c)))) return [pts];
  const out: Pt[][] = [];
  let cur: Pt[] = [];
  for (const q of samplePolyline(pts, 1, 0)) {
    if (!quad.courts.some((c) => pointInRing(q.p, c))) cur.push(q.p);
    else if (cur.length) {
      out.push(cur);
      cur = [];
    }
  }
  if (cur.length) out.push(cur);
  return out.filter((r) => r.length >= 3).map((r) => r.filter((_, k) => k % 3 === 0 || k === r.length - 1));
}
// eslint-disable-next-line no-var
var quadWalkCache: QuadWalk[] | undefined;
function quadWalks(): QuadWalk[] {
  if (quadWalkCache) return quadWalkCache;
  quadWalkCache = [];
  if (!quad || !osm) return quadWalkCache;
  const courts = quad.courts;
  // not over the steps and landings (the paving would sit on the treads, the trees in the way)
  const segD = (p: Pt, a: Pt, b: Pt) => {
    const q = closestOnSegment(p, a, b);
    return Math.hypot(p[0] - q[0], p[1] - q[1]);
  };
  const lineD = (p: Pt, pts: Pt[]) => pts.reduce((m, _, k) => (k ? Math.min(m, segD(p, pts[k - 1]!, pts[k]!)) : m), Infinity);
  const stepLines = osm.lines.filter((l) => l.tags.highway === 'steps');
  const keepOut = (p: Pt) => stepLines.some((l) => lineD(p, l.pts) < widthOf(l.tags, 2) / 2 + 2) || (quadCfg?.landings ?? []).some((l) => lineD(p, l.pts) < l.w / 2 + 1.5);
  const inCourt = (p: Pt) => courts.some((c) => pointInRing(p, c)) && !keepOut(p);
  // how far from p along direction n to a courtyard wall (Infinity if none within 9 m)
  const wallDist = (p: Pt, n: Pt): number => {
    let best = Infinity;
    for (const c of courts)
      for (let i = 0; i < c.length; i++) {
        const a = c[i]!;
        const b = c[(i + 1) % c.length]!;
        const ex = b[0] - a[0];
        const ez = b[1] - a[1];
        const den = n[0] * ez - n[1] * ex;
        if (Math.abs(den) < 1e-9) continue;
        const s = ((a[0] - p[0]) * ez - (a[1] - p[1]) * ex) / den;
        const k = ((a[0] - p[0]) * n[1] - (a[1] - p[1]) * n[0]) / den;
        if (k >= 0 && k <= 1 && s > 0 && s < best) best = s;
      }
    return best < 9 ? best : Infinity;
  };
  for (const l of osm.lines) {
    const t = l.tags;
    if (!/^(footway|path|pedestrian)$/.test(t.highway ?? '') || t.tunnel || t.covered === 'yes' || t.area === 'yes' || t.footway === 'sidewalk') continue;
    if (!l.pts.some(inCourt)) continue;
    const half = widthOf(t, 3.2) / 2;
    // the runs of it inside the courtyards, resampled every metre
    const sp = samplePolyline(l.pts, 1, 0);
    const runs: Pt[][] = [];
    let cur: Pt[] = [];
    for (const q of sp) {
      if (inCourt(q.p)) cur.push(q.p);
      else if (cur.length) {
        runs.push(cur);
        cur = [];
      }
    }
    if (cur.length) runs.push(cur);
    for (const run0 of runs) {
      if (run0.length < 12) continue;
      // keep every 3rd point and the last (it's a straight walk mostly)
      const pts = run0.filter((_, k) => k % 3 === 0 || k === run0.length - 1);
      const sides: QuadWalk['sides'] = [];
      for (const side of [1, -1]) {
        const ds: number[] = [];
        for (let k = 0; k < run0.length; k += 3) {
          const a = run0[Math.max(0, k - 1)]!;
          const b = run0[Math.min(run0.length - 1, k + 1)]!;
          const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          const n: Pt = [(-(b[1] - a[1]) / L) * side, ((b[0] - a[0]) / L) * side];
          ds.push(wallDist(run0[k]!, n) - half);
        }
        ds.sort((x, y) => x - y);
        const med = ds[Math.floor(ds.length / 2)]!;
        if (med < 6.5) sides.push({ side, kind: 'bed', width: Math.max(0.8, Math.min(4, med - 0.3)) });
        else sides.push({ side, kind: 'lawn', width: 2.4 });
      }
      // the setts and trees only where there's a range on the other side
      const hasBed = sides.some((x) => x.kind === 'bed');
      quadWalkCache.push({ pts, half, sides: hasBed ? sides : [] });
    }
  }
  return quadWalkCache;
}

// ---------------------------------------------------------------- paving the city traced
// data/raw/paving.geojson (npm run fetch:paving): the City of Philadelphia's impervious surfaces,
// traced off its 2015 aerials. OSM maps campus walks as lines (we pave each to its width) and
// leaves the plazas, patios, courtyards and building forecourts round them unmapped, so they came
// out as lawn. The city's 'sidewalks' (every paved walking surface) and 'slabs' (patios, terraces)
// pave whatever OSM doesn't already say something about: they're laid at a build-only layer that
// loses to every mapped layer but beats lawn, then join the `path` ground. Its parking lots,
// driveways and alleys pave as parking. Where the campus changed after 2015 the buildings and
// OSM win; a new lawn on old paving would come out paved.
const PLAZA = 100;
/** where the city's 'slabs' are sports surfaces (Franklin Field's track, courts): never paved */
const noPave: Src[] = [];
{
  for (const a of osm?.areas ?? [])
    if (/^(stadium|track|sports_centre|pitch)$/.test(a.tags.leisure ?? '')) for (const poly of a.poly) noPave.push({ poly, bbox: bboxOf(poly) });
  // nor the lawn just past the setts along the Quad's walks (the city's outline of that paving is
  // ragged; the setts strip is the paving there)
  for (const qw of quadWalks())
    for (const sd of qw.sides)
      if (sd.kind === 'lawn')
        for (const poly of bufferPolylinePieces(offsetPolyline(qw.pts, sd.side * (qw.half + sd.width + 2)), 2)) noPave.push({ poly, bbox: bboxOf(poly) });
  const text = readMaybeGz(join(RAW, 'paving.geojson'));
  if (!text) log('paving: data/raw/paving.geojson missing (npm run fetch:paving); unmapped campus ground stays lawn');
  else {
    const fc = JSON.parse(text) as { features: { geometry: { type: string; coordinates: any } | null; properties: { FCODE?: number } | null }[] };
    const near = { minX: -1e9, minZ: -1e9, maxX: 1e9, maxZ: 1e9 };
    const pb = bboxOf(playable.flatMap((p) => p));
    near.minX = pb.minX - 200;
    near.minZ = pb.minZ - 200;
    near.maxX = pb.maxX + 200;
    near.maxZ = pb.maxZ + 200;
    const got = new Map<number, number>();
    for (const f of fc.features) {
      const code = Number(f.properties?.FCODE);
      const layer = code === 2210 || code === 2220 ? PLAZA : code === 2200 || code === 2230 || code === 2240 ? GROUND.parking : -1;
      if (layer < 0 || !f.geometry) continue;
      const polys: number[][][][] = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
      for (const poly of polys) {
        const rings: Ring[] = [];
        for (const ring of poly) {
          const r = cleanRing(ring.map(([lon, lat]) => P.toXZ(lat!, lon!) as Pt), 0.25);
          if (r && Math.abs(signedArea(r)) > 0.5) rings.push(r);
          else if (!rings.length) break;
        }
        if (!rings.length) continue;
        const bb = bboxOf([rings[0]!]);
        if (!bboxHit(bb, near)) continue;
        addSrc(layer, orient(rings));
        got.set(code, (got.get(code) ?? 0) + Math.abs(signedArea(rings[0]!)));
      }
    }
    log(`paving (city impervious surfaces 2015): ${[...got].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}=${(v / 1e4).toFixed(1)} ha`).join(', ')}`);
  }
}

// ---------------------------------------------------------------- chunks

const C = CHUNK_SIZE_M;
const chunkKey = (i: number, j: number) => `${i}_${j}`;
const chunkOf = (p: Pt) => [Math.floor(p[0] / C), Math.floor(p[1] / C)] as const;

interface ChunkBuild {
  i: number;
  j: number;
  buildings: Bldg[];
  ground?: { regions: Map<number, MultiPoly> };
  props: { x: number; z: number; kind: number; scale: number; rot: number }[];
  walks: { pts: Pt[]; u: number[]; half: number; style: number; curbOff?: [number, number, number][]; pockets?: [number, number, number, number][] }[];
  barriers: { pts: Pt[]; kind: number; h: number }[];
  stairs: { pts: Pt[]; y0: number; rise: number; half: number; rail: number }[];
  doors: { x: number; z: number; a: number; w: number; y: number; style: number; h: number; rise: number; sw?: number }[];
  /** parked cars: x, z, heading */
  parked?: number[];
  marks: { q: number[]; kind: number }[];
}
const chunks = new Map<string, ChunkBuild>();
const getChunk = (i: number, j: number) => {
  const k = chunkKey(i, j);
  if (!chunks.has(k)) chunks.set(k, { i, j, buildings: [], props: [], walks: [], barriers: [], stairs: [], marks: [], doors: [] });
  return chunks.get(k)!;
};

for (const b of buildings) {
  const [i, j] = chunkOf(b.centroid);
  getChunk(i, j).buildings.push(b);
}
// every chunk touching the buffer ring gets ground, even if it has no buildings
for (let i = Math.floor(bufferBox.minX / C); i <= Math.floor(bufferBox.maxX / C); i++)
  for (let j = Math.floor(bufferBox.minZ / C); j <= Math.floor(bufferBox.maxZ / C); j++) {
    const sq = squarePoly({ minX: i * C, minZ: j * C, maxX: (i + 1) * C, maxZ: (j + 1) * C });
    if (intersect([sq], [[bufferOuter[0]!]]).length) getChunk(i, j);
  }

// Locust's serpentine sett paving runs from 40th St (Gutmann) east to where Locust meets 36th St
// (the bridge deck has its own paving); east of 36th Locust is plain basketweave (style 3)
const x36 = (() => {
  if (!osm) return -100;
  const loc = walkLines.filter((w) => w.style === 1);
  for (const l of osm.lines) {
    if (!/36th Street$/.test(l.tags.name ?? '')) continue;
    for (const w of loc)
      for (let i = 1; i < w.pts.length; i++)
        for (let k = 1; k < l.pts.length; k++) {
          const hit = segIntersect(w.pts[i - 1]!, w.pts[i]!, l.pts[k - 1]!, l.pts[k]!);
          if (hit) return hit[0];
        }
  }
  return -100;
})();
const segStyle = (w: (typeof walkLines)[number], a: Pt, b: Pt) => {
  if (w.style !== 1) return w.style;
  return (a[0] + b[0]) / 2 <= x36 ? 1 : 3;
};
log(`Locust serpentine paving: from its west end (40th St) to x ${x36.toFixed(0)} (36th St)`);

// Where a walk's granite edge would run into another walk (a junction, or a walk ending on
// another) there's no curb: find those stretches per side, by running length u.
const walkCorridors: { pts: Pt[]; half: number }[] = walkLines.map((w) => ({ pts: w.pts, half: w.half }));
// bridge decks (the Locust Walk bridge over 38th) count as walks here
for (const pl of pathLines) if (pl.bridge) walkCorridors.push({ pts: pl.pts, half: Math.max(pl.half, 4) });
function distToSeg(p: Pt, a: Pt, b: Pt): number {
  const q = closestOnSegment(p, a, b);
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}
const corrGrid = new Map<string, [number, number][]>();
{
  const G = 6;
  walkCorridors.forEach((w, id) => {
    for (let k = 1; k < w.pts.length; k++) {
      const a = w.pts[k - 1]!;
      const b = w.pts[k]!;
      const pad = w.half + 1;
      for (let gx = Math.floor((Math.min(a[0], b[0]) - pad) / G); gx <= Math.floor((Math.max(a[0], b[0]) + pad) / G); gx++)
        for (let gz = Math.floor((Math.min(a[1], b[1]) - pad) / G); gz <= Math.floor((Math.max(a[1], b[1]) + pad) / G); gz++) {
          const key = `${gx},${gz}`;
          if (!corrGrid.has(key)) corrGrid.set(key, []);
          corrGrid.get(key)!.push([id, k]);
        }
    }
  });
}
function insideOtherWalk(p: Pt, self: number): boolean {
  const cell = corrGrid.get(`${Math.floor(p[0] / 6)},${Math.floor(p[1] / 6)}`);
  if (!cell) return false;
  for (const [id, k] of cell) {
    if (id === self) continue;
    const w = walkCorridors[id]!;
    if (distToSeg(p, w.pts[k - 1]!, w.pts[k]!) < w.half + 0.03) return true;
  }
  return false;
}
function curbOffFor(self: number, pts: Pt[], us: number[], half: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const side of [1, -1]) {
    let open: number | null = null;
    let lastU = us[0]!;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      const t: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      const n: Pt = [-t[1] * side, t[0] * side];
      for (let d = 0; d <= len; d += 0.25) {
        const u = us[i - 1]! + d;
        const q: Pt = [a[0] + t[0] * d + n[0] * (half + 0.07), a[1] + t[1] * d + n[1] * (half + 0.07)];
        const off = insideOtherWalk(q, self);
        if (off && open === null) open = Math.max(us[0]!, u - 0.15);
        if (!off && open !== null) {
          out.push([side, open, u + 0.15]);
          open = null;
        }
        lastU = u;
      }
    }
    if (open !== null) out.push([side, open, lastU + 1]);
  }
  return out;
}

// Car roads win over the walks' paving: wherever a walk crosses a street (not a service drive) its
// ribbon stops at the road edge, so the asphalt and its crosswalk paint show through.
const CAR_ROADS = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'primary_link', 'secondary_link', 'tertiary_link', 'trunk_link']);
const carRoadGrid = new Map<string, { a: Pt; b: Pt; half: number }[]>();
for (const r of roadLines) {
  if (!CAR_ROADS.has(r.cls)) continue;
  for (let k = 1; k < r.pts.length; k++) {
    const a = r.pts[k - 1]!;
    const b = r.pts[k]!;
    for (let gx = Math.floor((Math.min(a[0], b[0]) - r.half) / 10); gx <= Math.floor((Math.max(a[0], b[0]) + r.half) / 10); gx++)
      for (let gz = Math.floor((Math.min(a[1], b[1]) - r.half) / 10); gz <= Math.floor((Math.max(a[1], b[1]) + r.half) / 10); gz++) {
        const key = `${gx},${gz}`;
        if (!carRoadGrid.has(key)) carRoadGrid.set(key, []);
        carRoadGrid.get(key)!.push({ a, b, half: r.half });
      }
  }
}
const onCarRoad = (p: Pt) => (carRoadGrid.get(`${Math.floor(p[0] / 10)},${Math.floor(p[1] / 10)}`) ?? []).some((s) => distToSeg(p, s.a, s.b) < s.half - 0.05);
/** A walk's centerline as runs off the car roads, with its running length u at every point. */
function walkRuns(pts: Pt[]): { pts: Pt[]; u: number[] }[] {
  const runs: { pts: Pt[]; u: number[] }[] = [];
  let cur: { pts: Pt[]; u: number[] } | null = null;
  let u = 0;
  const visit = (p: Pt, uu: number, keep: boolean) => {
    if (keep) {
      if (!cur) runs.push((cur = { pts: [], u: [] }));
      const l = cur.pts[cur.pts.length - 1];
      if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 1e-4) {
        cur.pts.push(p);
        cur.u.push(uu);
      }
    } else cur = null;
  };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / 0.5));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) {
      const t = k / n;
      const p: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      // keep original vertices and the cut points; drop interior samples on straight stretches
      const inRoad = onCarRoad(p);
      const edge = k === n || k === 0;
      const wasIn = cur === null;
      if (!inRoad && (edge || wasIn)) visit(p, u + len * t, true);
      else if (inRoad && !wasIn) {
        visit(p, u + len * t, true);
        cur = null;
      }
    }
    u += len;
  }
  return runs.filter((r) => r.pts.length > 1 && r.u[r.u.length - 1]! - r.u[0]! > 0.8);
}

// walk centerlines -> per-chunk pieces (segment midpoint decides the chunk; u keeps running along the walk)
let walkCuts = 0;
for (const [wi, w] of walkLines.entries()) {
  const runs = walkRuns(w.pts);
  walkCuts += runs.length - 1;
  for (const run of runs) {
    let cur: { key: string; pts: Pt[]; u: number[]; style: number } | null = null;
    for (let i = 1; i < run.pts.length; i++) {
      const a = run.pts[i - 1]!;
      const b = run.pts[i]!;
      const [ci, cj] = chunkOf([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      const key = chunkKey(ci, cj);
      const st = segStyle(w, a, b);
      if (!cur || cur.key !== key || cur.style !== st) {
        if (cur && cur.pts.length > 1) chunks.get(cur.key)?.walks.push({ pts: cur.pts, u: cur.u, half: w.half, style: cur.style, curbOff: curbOffFor(wi, cur.pts, cur.u, w.half), pockets: pocketsOn(wi, cur.u) });
        cur = { key, pts: [a], u: [run.u[i - 1]!], style: st };
      }
      cur.pts.push(b);
      cur.u.push(run.u[i]!);
    }
    if (cur && cur.pts.length > 1) chunks.get(cur.key)?.walks.push({ pts: cur.pts, u: cur.u, half: w.half, style: cur.style, curbOff: curbOffFor(wi, cur.pts, cur.u, w.half), pockets: pocketsOn(wi, cur.u) });
  }
}
function pocketsOn(wi: number, us: number[]): [number, number, number, number][] {
  const lo = us[0]!;
  const hi = us[us.length - 1]!;
  return locustPockets()
    .filter((pk) => pk.wi === wi && pk.u1 > lo && pk.u0 < hi)
    .map((pk) => [pk.side, pk.u0, pk.u1, pk.depth]);
}
log(`Locust bench pockets: ${locustPockets().length} (${locustPockets().map((pk) => pk.at.map((v) => v.toFixed(0)).join(',')).join('; ')})`);
log(`walk paving stops at car roads: ${walkCuts} crossings`);

// ---- street edges (Vedh's photo of a Penn sidewalk): no lawn between the curb and the sidewalk.
// Along the curb a strip of grey granite setts, ~2 m, that the street trees stand in (their soil
// pits are stamped once the trees are placed); between it and the mapped sidewalk, concrete. The
// setts stop short of intersections, where the corners are concrete.
{
  const swRoads = roadLines.filter((r) => r.sw);
  // junctions: street vertices with three or more arms (a way's end is one arm, a way passing
  // through two), so a street that's just split into two ways isn't one; the corner left concrete
  // reaches past the widest street there
  const arms = new Map<string, { n: number; half: number }>();
  for (const r of swRoads)
    r.pts.forEach((p, i) => {
      const k = `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
      const e = arms.get(k) ?? { n: 0, half: 0 };
      e.n += i === 0 || i === r.pts.length - 1 ? 1 : 2;
      e.half = Math.max(e.half, r.half);
      arms.set(k, e);
    });
  const jGrid = new Map<string, [number, number, number][]>();
  for (const [k, e] of arms) {
    if (e.n < 3) continue;
    const p = k.split(',').map(Number) as Pt;
    const gk = `${Math.floor(p[0] / 25)},${Math.floor(p[1] / 25)}`;
    jGrid.set(gk, [...(jGrid.get(gk) ?? []), [p[0], p[1], e.half + 6]]);
  }
  const nearJunction = (p: Pt) => {
    const gi = Math.floor(p[0] / 25);
    const gj = Math.floor(p[1] / 25);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const [x, z, r] of jGrid.get(`${gi + a},${gj + b}`) ?? []) if (Math.hypot(x - p[0], z - p[1]) < r) return true;
    return false;
  };
  let bandM = 0;
  for (const r of swRoads) {
    for (const side of [-1, 1]) {
      const off = offsetPolyline(r.pts, side * (r.half + 1.2));
      // runs of the offset line that stay clear of junctions (corner radius: this road + a crossing one)
      let run: Pt[] = [];
      const flush = () => {
        if (run.length > 1) for (const pc of bufferPolylinePieces(run, 1.0)) addSrc(GROUND.setts, pc);
        run = [];
      };
      for (let i = 1; i < off.length; i++) {
        const a = off[i - 1]!;
        const b = off[i]!;
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const n = Math.max(1, Math.ceil(L / 2));
        for (let k = 0; k <= n; k++) {
          if (i > 1 && k === 0) continue;
          const p: Pt = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
          if (nearJunction(p)) flush();
          else {
            if (run.length) bandM += Math.hypot(p[0] - run[run.length - 1]![0], p[1] - run[run.length - 1]![1]);
            run.push(p);
          }
        }
      }
      flush();
    }
  }
  // concrete between a mapped sidewalk and its street's curb (past the 5.2 m every street gets)
  const near = (p: Pt) => {
    let best: { d: number; q: Pt; r: RoadLine } | null = null;
    for (const r of swRoads)
      for (let i = 1; i < r.pts.length; i++) {
        const a = r.pts[i - 1]!;
        const b = r.pts[i]!;
        if (Math.min(a[0], b[0]) - 15 > p[0] || Math.max(a[0], b[0]) + 15 < p[0] || Math.min(a[1], b[1]) - 15 > p[1] || Math.max(a[1], b[1]) + 15 < p[1]) continue;
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
        const q: Pt = [a[0] + dx * t, a[1] + dz * t];
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (!best || d < best.d) best = { d, q, r };
      }
    return best;
  };
  let fills = 0;
  for (const sl of sidewalkLines)
    for (let i = 1; i < sl.length; i++) {
      const a = sl[i - 1]!;
      const b = sl[i]!;
      const na = near(a);
      const nb = near(b);
      if (!na || !nb || na.r !== nb.r) continue;
      const ga = na.d - na.r.half;
      const gb = nb.d - nb.r.half;
      if (Math.max(ga, gb) < 5.8 || Math.max(ga, gb) > 11) continue;
      const toward = (p: Pt, h: { d: number; q: Pt }, g: number): Pt => [p[0] + ((h.q[0] - p[0]) / h.d) * (g - 0.05), p[1] + ((h.q[1] - p[1]) / h.d) * (g - 0.05)];
      addSrc(GROUND.sidewalk, [[a, b, toward(b, nb, gb), toward(a, na, ga)]]);
      fills++;
    }
  log(`street edges: ${(bandM / 1000).toFixed(1)} km of setts along curbs; ${fills} sidewalk pieces paved to the curb`);
}

// exclusive, coplanar ground regions per chunk
let lawnFill = 0;
let plazaFill = 0;
if (osm) {
  let n = 0;
  for (const ch of chunks.values()) {
    const box: BBox2 = { minX: ch.i * C, minZ: ch.j * C, maxX: (ch.i + 1) * C, maxZ: (ch.j + 1) * C };
    const sq: MultiPoly = [squarePoly(box)];
    let covered: MultiPoly = [];
    const regions = new Map<number, MultiPoly>();
    // the city's paving fills in under everything mapped, over lawn
    for (const layer of [...GROUND_PRIORITY.filter((l) => l !== GROUND.grass), PLAZA, GROUND.grass]) {
      const cands = (sources.get(layer) ?? []).filter((s) => bboxHit(s.bbox, box)).map((s) => s.poly);
      if (!cands.length) continue;
      // clip big areas first (cheap), then union
      const clipped = cands.flatMap((poly) => {
        const b = bboxOf(poly);
        const inside = b.minX >= box.minX && b.maxX <= box.maxX && b.minZ >= box.minZ && b.maxZ <= box.maxZ;
        return inside ? [poly] : intersect([poly], sq);
      });
      let region = union(clipped);
      if (layer === PLAZA) {
        const keep = noPave.filter((s) => bboxHit(s.bbox, box)).map((s) => s.poly);
        if (keep.length) region = difference(region, union(keep));
      }
      region = difference(region, covered);
      if (!region.length || multiArea(region) < 0.5) continue;
      regions.set(layer, region);
      covered = covered.length ? union([...covered, ...region]) : region;
    }
    const plaza = regions.get(PLAZA);
    if (plaza) {
      regions.delete(PLAZA);
      const pth = regions.get(GROUND.path);
      regions.set(GROUND.path, pth ? union([...pth, ...plaza]) : plaza);
      plazaFill += multiArea(plaza);
    }
    let base = difference(sq, covered);
    // unmapped open ground on campus is lawn (it read as bare olive dirt); off campus it stays plain
    if (base.length) {
      // (under buildings too: hidden there anyway, and some mapped footprints aren't drawn)
      const open = intersect(base, playable);
      if (open.length && multiArea(open) > 0.5) {
        const g0 = regions.get(GROUND.grass);
        regions.set(GROUND.grass, g0 ? union([...g0, ...open]) : open);
        base = difference(base, open);
        lawnFill += multiArea(open);
      }
    }
    if (base.length) regions.set(GROUND.base, base);
    ch.ground = { regions };
    if (++n % 10 === 0) process.stdout.write(`\r  ground: ${n}/${chunks.size} chunks`);
  }
  process.stdout.write('\n');
  log(`unmapped campus ground turned to lawn: ${(lawnFill / 1e4).toFixed(1)} ha; paved from the city's map: ${(plazaFill / 1e4).toFixed(1)} ha`);
}

// ---- intersections. Two kinds of junk the region clipping leaves where streets meet: slivers of
// sidewalk, lawn or plain ground a hand's width across between two bits of asphalt (the mapped
// sidewalks, road buffers and corners don't quite meet), which stood up as curbed fins and ledges
// and grew street trees in the road; and crossings that run over a raised median, where you stepped
// up a curb in the middle of the zebra. Slivers go to road; a crossing over a short raised run gets
// a cut through it at road level, as real median cut-throughs are.
if (osm) {
  // (embedded trolley track counts as asphalt, as 38th St's carriageways have it between them, but
  // a strip has to touch actual road too: lawn between the Amtrak tracks by Penn Park stays lawn;
  // and a planted strip between a road and a parking lot is real, so parking doesn't count)
  let nSliver = 0;
  let aSliver = 0;
  const slivers = () => {
    for (const ch of chunks.values()) {
      const regs = ch.ground?.regions;
      const road = regs?.get(GROUND.road);
      if (!regs || !road) continue;
      const x0 = ch.i * C;
      const z0 = ch.j * C;
      const onBorder = (p: Pt) => Math.min(p[0] - x0, x0 + C - p[0], p[1] - z0, z0 + C - p[1]) < 0.05;
      const rail = regs.get(GROUND.rail);
      const sunkAt = (p: Pt) => (pointInMulti(p, road) ? 2 : rail && pointInMulti(p, rail) ? 1 : 0);
      const moved: Poly[] = [];
      for (const [layer, region] of [...regs]) {
        if ([GROUND.road, GROUND.rail, GROUND.parking, GROUND.water, GROUND.brick].includes(layer as never)) continue;
        const keep: Poly[] = [];
        for (const poly of region) {
          const a = multiArea([poly]);
          let per = 0;
          for (const ring of poly) for (let k = 0; k < ring.length; k++) per += Math.hypot(ring[(k + 1) % ring.length]![0] - ring[k]![0], ring[(k + 1) % ring.length]![1] - ring[k]![1]);
          // tiny, or under 1.2 m across (2·area/perimeter)
          if (!(a < 1.5 || (2 * a) / (per || 1) < 1.2)) {
            keep.push(poly);
            continue;
          }
          // how much of its edge has asphalt on the far side (the chunk's own edges don't count)
          let n = 0;
          let on = 0;
          let onRoad = 0;
          for (const ring of poly)
            for (let k = 0; k < ring.length; k++) {
              const A = ring[k]!;
              const B = ring[(k + 1) % ring.length]!;
              const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
              if (L < 1e-3) continue;
              const nx = -(B[1] - A[1]) / L;
              const nz = (B[0] - A[0]) / L;
              for (let t = 0.25; t < L; t += 0.5) {
                const m: Pt = [A[0] + ((B[0] - A[0]) * t) / L, A[1] + ((B[1] - A[1]) * t) / L];
                if (onBorder(m)) continue;
                let q: Pt = [m[0] + nx * 0.2, m[1] + nz * 0.2];
                if (pointInMulti(q, [poly])) q = [m[0] - nx * 0.2, m[1] - nz * 0.2];
                n++;
                const sk = sunkAt(q);
                if (sk) on++;
                if (sk === 2) onRoad++;
              }
            }
          if (n >= 2 && on / n >= 0.7 && onRoad / n >= 0.25) {
            moved.push(poly);
            nSliver++;
            aSliver += a;
          } else keep.push(poly);
        }
        if (keep.length !== region.length) {
          if (keep.length) regs.set(layer, keep);
          else regs.delete(layer);
        }
      }
      if (moved.length) regs.set(GROUND.road, union([...road, ...moved]));
    }
  };
  slivers();
  // crossings over a short raised run between asphalt: cut it down to the road
  let nCut = 0;
  const raised = new Set<number>([GROUND.sidewalk, GROUND.path, GROUND.setts, GROUND.pit, GROUND.grass, GROUND.mulch, GROUND.base]);
  for (const l of osm.lines) {
    if (l.tags.footway !== 'crossing' && l.tags.highway !== 'crossing') continue;
    const sp = samplePolyline(l.pts, 0.2, 0.1);
    const t = sp.map((q) => layerAt(q.p));
    const tar = (k: number) => t[k] === GROUND.road || t[k] === GROUND.rail;
    for (let i = 1; i < sp.length; i++) {
      if (!tar(i - 1) || tar(i)) continue;
      let j = i;
      while (j < sp.length && !tar(j) && raised.has(t[j]!)) j++;
      if (j >= sp.length || !tar(j) || (j - i) * 0.2 > 6) continue;
      const a = sp[i - 1]!.p;
      const b = sp[j]!.p;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const ux = (b[0] - a[0]) / L;
      const uz = (b[1] - a[1]) / L;
      // 0.3 m past each side, 3.4 m wide (the zebra's bars are 3.2)
      const A: Pt = [a[0] - ux * 0.3, a[1] - uz * 0.3];
      const B: Pt = [b[0] + ux * 0.3, b[1] + uz * 0.3];
      const nx = -uz * 1.7;
      const nz = ux * 1.7;
      stampGround(GROUND.road, [[[A[0] + nx, A[1] + nz], [B[0] + nx, B[1] + nz], [B[0] - nx, B[1] - nz], [A[0] - nx, A[1] - nz]]]);
      nCut++;
      for (let k = i; k < j; k++) t[k] = GROUND.road;
      i = j;
    }
  }
  // and the scraps a cut leaves
  if (nCut) slivers();
  log(`intersections: ${nSliver} slivers between asphalt turned to road (${aSliver.toFixed(0)} m²); ${nCut} crossings cut through raised medians`);
}

function layerAt(p: Pt): number {
  const [i, j] = chunkOf(p);
  const ch = chunks.get(chunkKey(i, j));
  if (!ch?.ground) return GROUND.base;
  for (const [layer, region] of ch.ground.regions) {
    if (layer === GROUND.base) continue;
    if (pointInMulti(p, region)) return layer;
  }
  return GROUND.base;
}

const treePits: MultiPoly = [];

/** Pave `poly` as `layer` after the fact: higher layers keep their ground, lower ones give it up. */
function stampGround(layer: number, poly: Poly | MultiPoly): void {
  const multi: MultiPoly = typeof poly[0]![0]![0] === 'number' ? [poly as Poly] : (poly as MultiPoly);
  const bb = bboxOf(multi.flatMap((p) => p));
  const pri = (l: number) => (l === GROUND.base ? 1e3 : GROUND_PRIORITY.indexOf(l));
  for (const ch of chunks.values()) {
    if (!ch.ground) continue;
    const box: BBox2 = { minX: ch.i * C, minZ: ch.j * C, maxX: (ch.i + 1) * C, maxZ: (ch.j + 1) * C };
    if (!bboxHit(bb, box)) continue;
    const cand = multi.length > 1 ? multi.filter((p) => bboxHit(bboxOf(p), box)) : multi;
    if (!cand.length) continue;
    let piece: MultiPoly = intersect(cand, [squarePoly(box)]);
    for (const [l, region] of ch.ground.regions) if (pri(l) < pri(layer) && piece.length) piece = difference(piece, region);
    if (!piece.length || multiArea(piece) < 0.05) continue;
    for (const [l, region] of [...ch.ground.regions]) {
      if (pri(l) <= pri(layer)) continue;
      const r = difference(region, piece);
      if (r.length) ch.ground.regions.set(l, r);
      else ch.ground.regions.delete(l);
    }
    const cur = ch.ground.regions.get(layer);
    ch.ground.regions.set(layer, cur ? union([...cur, ...piece]) : piece);
  }
}

// ---------------------------------------------------------------- Locust's dip
// Locust Walk is about a foot below the doors and lawns along it, and its beds slope down to the
// curb. A 0.5 m raster of how far the ground drops (cm): all of the paving, then a ramp across the
// bed to nothing at its back edge. It eases back to nothing within 1 m of a building and 4 m of a
// street or the 38th St bridge, so walls never float and crossings stay level.
const dipGrid = (() => {
  const loc = walkLines.filter((w) => w.style === 1);
  if (!loc.length) return null;
  const R = 0.5;
  const pad = BED_W + 6;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const l of loc)
    for (const p of l.pts) {
      minX = Math.min(minX, p[0] - l.half - pad);
      maxX = Math.max(maxX, p[0] + l.half + pad);
      minZ = Math.min(minZ, p[1] - l.half - pad);
      maxZ = Math.max(maxZ, p[1] + l.half + pad);
    }
  const w = Math.ceil((maxX - minX) / R);
  const h = Math.ceil((maxZ - minZ) / R);
  const f = new Float32Array(w * h);
  const cellsNear = (a: Pt, b: Pt, r: number, fn: (k: number, c: Pt) => void) => {
    for (let j = Math.max(0, Math.floor((Math.min(a[1], b[1]) - r - minZ) / R)); j <= Math.min(h - 1, Math.floor((Math.max(a[1], b[1]) + r - minZ) / R)); j++)
      for (let i = Math.max(0, Math.floor((Math.min(a[0], b[0]) - r - minX) / R)); i <= Math.min(w - 1, Math.floor((Math.max(a[0], b[0]) + r - minX) / R)); i++)
        fn(j * w + i, [minX + (i + 0.5) * R, minZ + (j + 0.5) * R]);
  };
  for (const l of loc)
    for (let k = 1; k < l.pts.length; k++)
      cellsNear(l.pts[k - 1]!, l.pts[k]!, l.half + BED_W, (c, p) => {
        const e = distToSeg(p, l.pts[k - 1]!, l.pts[k]!) - l.half;
        const v = e <= 0 ? 1 : e < BED_W ? 1 - e / BED_W : 0;
        if (v > f[c]!) f[c] = v;
      });
  // the bench pockets are at the walk's level
  for (const pk of locustPockets())
    cellsNear(pk.ring[0]!, pk.ring[2]!, 2, (c, p) => {
      if (pointInRing(p, pk.ring)) f[c] = 1;
    });
  // blockers, and the distance (m) from every cell to the nearest one (two-pass chamfer)
  const distTo = (mark: (set: (c: number) => void) => void) => {
    const d = new Float32Array(w * h).fill(1e6);
    mark((c) => (d[c] = 0));
    const D = Math.SQRT2;
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const c = j * w + i;
        if (i > 0) d[c] = Math.min(d[c]!, d[c - 1]! + 1);
        if (j > 0) {
          d[c] = Math.min(d[c]!, d[c - w]! + 1);
          if (i > 0) d[c] = Math.min(d[c]!, d[c - w - 1]! + D);
          if (i < w - 1) d[c] = Math.min(d[c]!, d[c - w + 1]! + D);
        }
      }
    for (let j = h - 1; j >= 0; j--)
      for (let i = w - 1; i >= 0; i--) {
        const c = j * w + i;
        if (i < w - 1) d[c] = Math.min(d[c]!, d[c + 1]! + 1);
        if (j < h - 1) {
          d[c] = Math.min(d[c]!, d[c + w]! + 1);
          if (i < w - 1) d[c] = Math.min(d[c]!, d[c + w + 1]! + D);
          if (i > 0) d[c] = Math.min(d[c]!, d[c + w - 1]! + D);
        }
      }
    for (let c = 0; c < d.length; c++) d[c] = d[c]! * R;
    return d;
  };
  const dB = distTo((set) => {
    for (const b of buildings) {
      if (b.bbox.maxX < minX || b.bbox.minX > maxX || b.bbox.maxZ < minZ || b.bbox.minZ > maxZ) continue;
      cellsNear([b.bbox.minX, b.bbox.minZ], [b.bbox.maxX, b.bbox.maxZ], 0, (c, p) => {
        if (b.parts.some((part) => pointInPoly(p, part))) set(c);
      });
    }
  });
  const dR = distTo((set) => {
    for (const r of roadLines) for (let k = 1; k < r.pts.length; k++) cellsNear(r.pts[k - 1]!, r.pts[k]!, r.half, (c, p) => distToSeg(p, r.pts[k - 1]!, r.pts[k]!) <= r.half && set(c));
    for (const pl of pathLines)
      if (pl.bridge) for (let k = 1; k < pl.pts.length; k++) cellsNear(pl.pts[k - 1]!, pl.pts[k]!, Math.max(pl.half, 4) + 0.5, (c, p) => distToSeg(p, pl.pts[k - 1]!, pl.pts[k]!) <= Math.max(pl.half, 4) + 0.5 && set(c));
  });
  const cm = new Int16Array(w * h);
  let n = 0;
  for (let c = 0; c < cm.length; c++) {
    const v = f[c]! * Math.min(1, dB[c]! / 1.0) * Math.min(1, dR[c]! / 4);
    cm[c] = -Math.round(LOCUST_DIP * 100 * v);
    if (cm[c]! < -1) n++;
  }
  log(`Locust dip: ${(LOCUST_DIP * 100).toFixed(0)} cm below its surroundings, beds ${BED_W} m wide sloping to the curb; ${((n * R * R) / 1e4).toFixed(2)} ha lowered`);
  return { x0: minX, z0: minZ, cell: R, w, h, cm };
})();

// ---------------------------------------------------------------- placements, spawn, heroes

const placements: Placement[] = [];
for (const it of placementsCfg.items) {
  let p = P.toXZ(it.lat, it.lon) as Pt;
  let how = 'fallback estimate';
  if (osm && it.osm) {
    const re = new RegExp(it.osm, 'i');
    const cands: { p: Pt; name: string }[] = [
      ...osm.points.filter((q) => q.tags.name && re.test(q.tags.name)).map((q) => ({ p: q.p, name: q.tags.name! })),
      ...osm.areas
        .filter((a) => a.tags.name && re.test(a.tags.name) && (a.tags.tourism === 'artwork' || a.tags.historic))
        .map((a) => ({ p: ringCentroid(a.poly[0]![0]!), name: a.tags.name! })),
    ];
    let best: (typeof cands)[0] | null = null;
    let bestD = it.radius ?? 150;
    for (const c of cands) {
      const d = Math.hypot(c.p[0] - p[0], c.p[1] - p[1]);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best) {
      p = best.p;
      how = `OSM "${best.name}" (${bestD.toFixed(0)} m from estimate)`;
    }
  }
  if (osm && it.cross && how === 'fallback estimate') {
    const segsOf = (re: RegExp) => {
      const s: [Pt, Pt][] = [];
      for (const l of osm.lines) if (l.tags.highway && l.tags.name && re.test(l.tags.name)) for (let i = 1; i < l.pts.length; i++) s.push([l.pts[i - 1]!, l.pts[i]!]);
      return s;
    };
    const A = segsOf(new RegExp(it.cross[0]!));
    const B = segsOf(new RegExp(it.cross[1]!));
    let bestD = 250;
    for (const [a0, a1] of A)
      for (const [b0, b1] of B) {
        const x = segIntersect(a0, a1, b0, b1);
        if (x && Math.hypot(x[0] - p[0], x[1] - p[1]) < bestD) {
          bestD = Math.hypot(x[0] - p[0], x[1] - p[1]);
          p = x;
          how = `crossing of ${it.cross[0]} and ${it.cross[1]}`;
        }
      }
  }
  const free = it.kind === 'compass' || it.fixed ? p : freeSpot(p, 2.5);
  if (free !== p) how += `, nudged ${Math.hypot(free[0] - p[0], free[1] - p[1]).toFixed(1)} m out of a building`;
  p = free;
  log(`placement ${it.slug}: ${how}`);
  let rot = ((it.rotDeg ?? 0) * Math.PI) / 180;
  let label = it.label;
  if (it.slug === 'covenant') {
    // the stand-in straddles Locust Walk: centred on the walk, one cylinder beyond each edge
    let best: { q: Pt; d: number; dir: Pt; half: number } | null = null;
    for (const w of walkLines) {
      if (w.style !== 1) continue;
      for (let k = 1; k < w.pts.length; k++) {
        const a = w.pts[k - 1]!;
        const b = w.pts[k]!;
        const q = closestOnSegment(p, a, b);
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        if (!best || d < best.d) best = { q, d, dir: [(b[0] - a[0]) / l, (b[1] - a[1]) / l], half: w.half };
      }
    }
    if (best && best.d < 40) {
      p = best.q;
      rot = Math.atan2(best.dir[0], best.dir[1]);
      label = best.half.toFixed(2);
      log(`placement covenant: centred on Locust Walk ${best.d.toFixed(1)} m from the OSM node`);
    }
  }
  placements.push({ slug: it.slug, kind: it.kind, x: p[0], z: p[1], rot, label });
}

// 38th St bridge: the Locust Walk segment that crosses 38th Street
{
  let bridge: { a: Pt; b: Pt; half: number } | null = null;
  const osmBridge = pathLines.find((pl) => pl.bridge && /Locust Walk/i.test(pl.name ?? ''));
  if (osmBridge) bridge = { a: osmBridge.pts[0]!, b: osmBridge.pts[osmBridge.pts.length - 1]!, half: 4 };
  const st38 = streetSegments(/38th Street$/);
  for (const pl of pathLines) {
    if (!/Locust Walk/i.test(pl.name ?? '')) continue;
    for (let i = 1; i < pl.pts.length && !bridge; i++)
      for (const [s0, s1] of st38) {
        if (bridge) break;
        const x = segIntersect(pl.pts[i - 1]!, pl.pts[i]!, s0, s1);
        if (x) {
          const a = pl.pts[i - 1]!;
          const b = pl.pts[i]!;
          const dir = Math.atan2(b[1] - a[1], b[0] - a[0]);
          bridge = { a: [x[0] - Math.cos(dir) * 60, x[1] - Math.sin(dir) * 60], b: [x[0] + Math.cos(dir) * 60, x[1] + Math.sin(dir) * 60], half: pl.half };
          break;
        }
      }
  }
  // fallback: the clear east-west corridor closest to where Locust Walk should cross 38th
  let fallback = { a: [-525, -80] as Pt, b: [-405, -80] as Pt, half: 5 };
  if (!bridge) {
    let bestD = Infinity;
    for (let x = -560; x <= -380; x += 5)
      for (let z = -130; z <= -30; z += 3) {
        let ok = true;
        for (let t = -60; t <= 60 && ok; t += 4) for (const dz of [-5.5, 0, 5.5]) if (bGrid.hit([x + t, z + dz], 0.3)) ok = false;
        const d = Math.hypot(x + 465, z + 80);
        if (ok && d < bestD) {
          bestD = d;
          fallback = { a: [x - 60, z], b: [x + 60, z], half: 5 };
        }
      }
  }
  const br = bridge ?? fallback;
  const mid: Pt = [(br.a[0] + br.b[0]) / 2, (br.a[1] + br.b[1]) / 2];
  const rot = Math.atan2(br.b[1] - br.a[1], br.b[0] - br.a[0]);
  const bLen = Math.hypot(br.b[0] - br.a[0], br.b[1] - br.a[1]);
  // deck heights straight from the LiDAR bridge-deck class, every 2 m along the walk
  let profile: number[] | undefined;
  if (lidar) {
    const ux = (br.b[0] - br.a[0]) / bLen;
    const uz = (br.b[1] - br.a[1]) / bLen;
    // bridge-deck class if the file has it; otherwise the lowest top-surface hit across the
    // middle of the deck (railings sit at the edges, overhanging trees are higher)
    const sample = (grid: Float32Array, half: number, pickMax: boolean) => {
      const pr: number[] = [];
      let hits = 0;
      for (let s = 0; s <= bLen + 1e-6; s += 2) {
        let best = NaN;
        for (let a = -half; a <= half; a += 0.5) {
          const x = br.a[0] + ux * s - uz * a;
          const z = br.a[1] + uz * s + ux * a;
          const i = Math.floor((x - lidar.x0) / lidar.cell);
          const j = Math.floor((z - lidar.z0) / lidar.cell);
          if (i < 0 || j < 0 || i >= lidar.w || j >= lidar.h) continue;
          const v = grid[j * lidar.w + i]!;
          if (!Number.isNaN(v) && (Number.isNaN(best) || (pickMax ? v > best : v < best))) best = v;
        }
        if (!Number.isNaN(best)) hits++;
        pr.push(Math.round(best * 100) / 100);
      }
      return { pr, hits };
    };
    let src = 'bridge-deck class';
    let r: { pr: number[]; hits: number } = sample(lidar.bridge, 3, true);
    if (r.hits < r.pr.length * 0.3) {
      r = sample(lidar.top, 2.5, false);
      src = 'top surface';
    }
    if (src === 'top surface') {
      // trees overhang the east half: keep the lower envelope by fitting a smooth curve and
      // repeatedly dropping points that sit well above it
      const xs = r.pr.map((_, k) => k / (r.pr.length - 1));
      let keep = r.pr.map((v) => !Number.isNaN(v));
      let coef: number[] = [];
      for (let it = 0; it < 8; it++) {
        const D = 4;
        const A = Array.from({ length: D + 1 }, () => new Array(D + 2).fill(0));
        r.pr.forEach((v, k) => {
          if (!keep[k]) return;
          const t = Array.from({ length: D + 1 }, (_, e) => xs[k]! ** e);
          for (let a = 0; a <= D; a++) {
            for (let c = 0; c <= D; c++) A[a]![c] += t[a]! * t[c]!;
            A[a]![D + 1] += t[a]! * v;
          }
        });
        for (let c = 0; c <= D; c++) {
          for (let rr = 0; rr <= D; rr++) {
            if (rr === c || !A[c]![c]) continue;
            const f = A[rr]![c] / A[c]![c];
            for (let cc = c; cc <= D + 1; cc++) A[rr]![cc] -= f * A[c]![cc];
          }
        }
        coef = A.map((row, k) => row[D + 1] / row[k]!);
        const fit = (x: number) => coef.reduce((acc, c, e) => acc + c * x ** e, 0);
        keep = r.pr.map((v, k) => !Number.isNaN(v) && v < fit(xs[k]!) + (it < 3 ? 1.5 : 0.35));
      }
      const fit = (x: number) => coef.reduce((acc, c, e) => acc + c * x ** e, 0);
      r.pr = r.pr.map((v, k) => Math.round((keep[k] ? v : fit(xs[k]!)) * 100) / 100);
    }
    if (r.hits > r.pr.length * 0.6) profile = r.pr;
    log(`bridge: LiDAR deck profile from ${src}: ${profile ? `${r.hits}/${r.pr.length} samples, ${Math.min(...r.pr.filter((v) => !Number.isNaN(v))).toFixed(1)}..${Math.max(...r.pr.filter((v) => !Number.isNaN(v))).toFixed(1)} m` : 'not usable, using the modeled hump'}`);
  }
  placements.push({ slug: 'locust-bridge', kind: 'locustBridge', x: mid[0], z: mid[1], rot, label: `${bLen.toFixed(1)}|${(br.half * 2).toFixed(1)}`, ...(profile ? { profile } : {}) });
  log(`placement locust-bridge: ${osmBridge ? 'OSM bridge way (1949 Bridge)' : bridge ? 'OSM Locust Walk x 38th Street' : 'fallback estimate'}`);
}

// Stadium turf: the open area inside Franklin Field's horseshoe (convex hull minus the stands)
{
  const ff = buildings.find((b) => b.hero === 'franklin-field');
  if (ff) {
    const pts = ff.parts.flatMap((p) => p[0]!);
    const hull = convexHull(pts);
    const inside = difference([[hull]], ff.parts.map((p) => [p[0]!]));
    const best = inside.sort((a, b) => multiArea([b]) - multiArea([a]))[0];
    if (best) {
      placements.push({ slug: 'franklin-field-turf', kind: 'turf', x: ringCentroid(best[0]!)[0], z: ringCentroid(best[0]!)[1], rot: 0, poly: best[0]!.map(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10] as [number, number]) });
      log(`placement franklin-field-turf: ${Math.round(multiArea([best]))} m² inside the horseshoe`);
    }
  }
}

function convexHull(points: Pt[]): Ring {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Pt[] = [];
  for (const q of p.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function freeSpot(p: Pt, clearance: number, maxR = 45): Pt {
  if (!bGrid.hit(p, clearance)) return p;
  for (let r = 1.5; r <= maxR; r += 1.5)
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const q: Pt = [p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r];
      if (!bGrid.hit(q, clearance)) return q;
    }
  return p;
}

// keep trees off statues, the bridge and the stadium turf
const noTree: { p: Pt; r: number }[] = placements.filter((q) => q.kind !== 'turf' && q.kind !== 'locustBridge').map((q) => ({ p: [q.x, q.z] as Pt, r: 7 }));
const noTreePolys: Poly[] = placements.filter((q) => q.poly).map((q) => [q.poly as Ring]);
const bridgeP = placements.find((q) => q.kind === 'locustBridge');
const blockedForTrees = (p: Pt) => {
  if (noTree.some((n) => Math.hypot(n.p[0] - p[0], n.p[1] - p[1]) < n.r)) return true;
  if (noTreePolys.some((poly) => pointInPoly(p, poly))) return true;
  if (bridgeP) {
    const L = Number(bridgeP.label?.split('|')[0] ?? 120) / 2 + 3;
    const dx = p[0] - bridgeP.x;
    const dz = p[1] - bridgeP.z;
    const along = dx * Math.cos(bridgeP.rot) + dz * Math.sin(bridgeP.rot);
    const across = -dx * Math.sin(bridgeP.rot) + dz * Math.cos(bridgeP.rot);
    if (Math.abs(along) < L && Math.abs(across) < 9) return true;
  }
  return false;
};

// ---------------------------------------------------------------- photo facades
{
  const tallest = new Map<string, number>();
  for (const b of buildings) {
    const base = b.id.split('~')[0]!;
    tallest.set(base, Math.max(tallest.get(base) ?? 0, b.height));
  }
  let n = 0;
  const used = new Set<string>();
  for (const b of buildings) {
    if (b.hero && b.hero !== 'quad') continue;
    let f = facadeFor(b.name);
    if (!f) continue;
    // upper height tiers can have their own look (e.g. Gutmann's pale spine above red wings)
    if (b.id.includes('~t') && f.spec.upper) f = { key: f.key + '#upper', spec: { ...f.spec, bands: f.spec.upper, lines: [], pilasters: undefined, doors: [] } };
    else if (b.id.endsWith('~d') && f.spec.drum) f = { key: f.key + '#drum', spec: { ...f.spec, bands: f.spec.drum.bands, lines: f.spec.drum.lines ?? [], pilasters: undefined, doors: [] } };
    b.facade = f;
    const p0 = f.spec.preset ?? f.spec.bands[0]?.mat;
    if (p0 && MAT[p0]) b.preset = MAT[p0]!;
    if (f.spec.tint) b.tint = parseTint(f.spec.tint);
    b.mix = [255, 0, 0, 0];
    (b as any).facadeH = tallest.get(b.id.split('~')[0]!) ?? b.height;
    used.add(f.key);
    if (!b.id.includes('~')) n++;
  }
  const unused = Object.keys(facadeCfg).filter((k) => !used.has(k));
  log(`photo facades: ${n} buildings${unused.length ? `; no building matched: ${unused.join(', ')}` : ''}`);
}

// ---------------------------------------------------------------- facade depth: belt courses + cornices
// The photo facades' horizontal lines (data/facades.json) stand out from the wall as real ledges:
// belt courses a few cm, cornices near the top (negative heights) ~20 cm.
{
  const offsetRing = (r: Ring, d: number): Ring => {
    const n = r.length;
    const nrm: Pt[] = [];
    for (let i = 0; i < n; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % n]!;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      let q: Pt = [(b[1] - a[1]) / L, -(b[0] - a[0]) / L];
      if (pointInRing([(a[0] + b[0]) / 2 + q[0] * 0.05, (a[1] + b[1]) / 2 + q[1] * 0.05], r)) q = [-q[0], -q[1]];
      nrm.push(q);
    }
    const out: Ring = [];
    for (let i = 0; i < n; i++) {
      const p = r[i]!;
      const n0 = nrm[(i - 1 + n) % n]!;
      const n1 = nrm[i]!;
      const m: Pt = [n0[0] + n1[0], n0[1] + n1[1]];
      const ml = Math.hypot(m[0], m[1]);
      if (ml < 0.2) {
        out.push([p[0] + n1[0] * d, p[1] + n1[1] * d]);
        continue;
      }
      const k = Math.min(3, 1 / Math.max(0.33, (m[0] * n1[0] + m[1] * n1[1]) / ml));
      out.push([p[0] + (m[0] / ml) * d * k, p[1] + (m[1] / ml) * d * k]);
    }
    return out;
  };
  const extra: Bldg[] = [];
  for (const b of buildings) {
    const lines = b.facade?.spec.lines;
    if (!lines?.length || b.hero || derivedPart(b.id)) continue;
    lines.slice(0, 3).forEach((l, k) => {
      const at = l.at >= 0 ? l.at : b.height + l.at;
      if (at < 0.3 || at + l.h > b.height + 0.01) return;
      const out = l.at < 0 ? 0.22 : 0.06;
      const parts: Poly[] = b.parts.map((pp) => [offsetRing(pp[0]!, out), [...pp[0]!].reverse()]);
      extra.push({
        ...b,
        id: `${b.id}~l${k}`,
        parts,
        minHeight: at,
        height: at + l.h,
        flags: b.flags | BFLAG.noWindows,
        tint: parseTint(l.color),
        facade: undefined,
        mix: undefined,
        roof: 0,
        roofH: 0,
      });
    });
  }
  buildings.push(...extra);
  for (const e of extra) getChunk(...chunkOf(e.centroid)).buildings.push(e);
  log(`facade ledges: ${extra.length} belt courses / cornices from photo facades`);
}

// ---------------------------------------------------------------- shopfronts from POIs
if (osm) {
  let n = 0;
  const SHOP = /^(restaurant|cafe|fast_food|bank|pharmacy|bar|pub|ice_cream|food_court|post_office|cinema)$/;
  for (const pt of osm.points) {
    if (!pt.tags.shop && !SHOP.test(pt.tags.amenity ?? '')) continue;
    for (const b of buildings) {
      if (b.hero || pt.p[0] < b.bbox.minX || pt.p[0] > b.bbox.maxX || pt.p[1] < b.bbox.minZ || pt.p[1] > b.bbox.maxZ) continue;
      if (!b.parts.some((q) => pointInPoly(pt.p, q))) continue;
      if (!b.facade && b.mix && b.mix[2] !== 1 && !(overrideFor(b.id, b.name).mix?.ground)) {
        b.mix[2] = 1;
        n++;
      }
      break;
    }
  }
  log(`shopfronts: ${n} buildings with shops or restaurants inside get a shopfront ground floor`);
}

// ---------------------------------------------------------------- level the paths
// Walks and paths shouldn't ripple with every bump in the LiDAR: each gets a smoothed height
// profile along its length, is level across its width, and blends into the ground beside it.
function paintCorridor(pts: Pt[], half: number, margin: number, heightAtS: (s: number) => number) {
  if (pts.length < 2) return;
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  const R = half + margin;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const t = terrain;
  const i0 = Math.max(0, Math.floor((minX - R - t.x0) / t.cell));
  const i1 = Math.min(t.w - 1, Math.ceil((maxX + R - t.x0) / t.cell));
  const j0 = Math.max(0, Math.floor((minZ - R - t.z0) / t.cell));
  const j1 = Math.min(t.h - 1, Math.ceil((maxZ + R - t.z0) / t.cell));
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const cx = t.x0 + (i + 0.5) * t.cell;
      const cz = t.z0 + (j + 0.5) * t.cell;
      let best = Infinity;
      let bs = 0;
      for (let k = 1; k < pts.length; k++) {
        const a = pts[k - 1]!;
        const b = pts[k]!;
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const l2 = dx * dx + dz * dz || 1;
        const u = Math.max(0, Math.min(1, ((cx - a[0]) * dx + (cz - a[1]) * dz) / l2));
        const d = Math.hypot(cx - a[0] - dx * u, cz - a[1] - dz * u);
        if (d < best) {
          best = d;
          bs = cum[k - 1]! + Math.sqrt(l2) * u;
        }
      }
      if (best > R) continue;
      const w = best <= half ? 1 : 1 - (best - half) / margin;
      const k = j * t.w + i;
      t.data[k] = t.data[k]! + (heightAtS(bs) - t.data[k]!) * w * w * (3 - 2 * w);
    }
}
function levelAlong(pts: Pt[], half: number, sigma: number, margin: number) {
  if (pts.length < 2) return;
  // natural height every metre, then a gaussian along the length
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  const L = cum[cum.length - 1]!;
  if (L < 2) return;
  const n = Math.max(2, Math.ceil(L));
  const raw: number[] = [];
  for (let q = 0; q <= n; q++) {
    const s = (q / n) * L;
    let k = 1;
    while (k < cum.length - 1 && cum[k]! < s) k++;
    const u = (s - cum[k - 1]!) / (cum[k]! - cum[k - 1]! || 1);
    const x = pts[k - 1]![0] + (pts[k]![0] - pts[k - 1]![0]) * u;
    const z = pts[k - 1]![1] + (pts[k]![1] - pts[k - 1]![1]) * u;
    // level across the width: average the two edges and the middle
    const dx = pts[k]![0] - pts[k - 1]![0];
    const dz = pts[k]![1] - pts[k - 1]![1];
    const dl = Math.hypot(dx, dz) || 1;
    const ox = (-dz / dl) * half;
    const oz = (dx / dl) * half;
    raw.push((terrain.at(x, z) * 2 + terrain.at(x + ox, z + oz) + terrain.at(x - ox, z - oz)) / 4);
  }
  const sm: number[] = [];
  const r = Math.ceil(sigma * 2.5);
  for (let q = 0; q <= n; q++) {
    let acc = 0;
    let wt = 0;
    for (let d = -r; d <= r; d++) {
      const qq = Math.max(0, Math.min(n, q + d));
      const g = Math.exp(-(d * d) / (2 * sigma * sigma));
      acc += raw[qq]! * g;
      wt += g;
    }
    sm.push(acc / wt);
  }
  paintCorridor(pts, half, margin, (s) => {
    const f = Math.max(0, Math.min(n, (s / L) * n));
    const a = Math.floor(f);
    const b = Math.min(n, a + 1);
    return sm[a]! + (sm[b]! - sm[a]!) * (f - a);
  });
}
/** Median of the raw (unsmoothed) LiDAR ground within r m, or NaN. */
function rawGround(p: Pt, r = 1.5): number {
  if (!lidar) return NaN;
  const v: number[] = [];
  for (let dz = -r; dz <= r; dz += 0.5)
    for (let dx = -r; dx <= r; dx += 0.5) {
      const i = Math.floor((p[0] + dx - lidar.x0) / lidar.cell);
      const j = Math.floor((p[1] + dz - lidar.z0) / lidar.cell);
      if (i < 0 || j < 0 || i >= lidar.w || j >= lidar.h) continue;
      const g = lidar.ground[j * lidar.w + i]!;
      if (!Number.isNaN(g)) v.push(g);
    }
  if (!v.length) return NaN;
  v.sort((a, b) => a - b);
  return v[v.length >> 1]!;
}
if (lidar) {
  let n = 0;
  for (const r of roadLines) {
    levelAlong(r.pts, r.half + (SIDEWALK_ROADS.has(r.cls) ? 3.2 : 0.5), 9, 2.5);
    n++;
  }
  for (const pl of pathLines) {
    if (pl.bridge || pl.brick) continue;
    levelAlong(pl.pts, pl.half, 5, 2);
    n++;
  }
  for (const w of walkLines.filter((x) => x.style !== 1)) {
    levelAlong(w.pts, w.half, 8, 2.5);
    n++;
  }
  for (const w of walkLines.filter((x) => x.style === 1)) {
    levelAlong(w.pts, w.half, 12, 3);
    n++;
  }
  log(`paths: levelled ${n} roads, paths and walks (smoothed along their length, flat across)`);
}

// ---------------------------------------------------------------- props

/** Nearest point on a polyline: distance, the point, and the unit direction of that segment. */
function nearestOn(pts: Pt[], p: Pt): { d: number; q: Pt; dir: Pt } {
  let best = { d: Infinity, q: p, dir: [1, 0] as Pt };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
    const q: Pt = [a[0] + dx * t, a[1] + dz * t];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best.d) {
      const l = Math.sqrt(l2);
      best = { d, q, dir: [dx / l, dz / l] };
    }
  }
  return best;
}
const lineGrid = new Map<string, { pts: Pt[]; half: number }[]>();
{
  const add = (pts: Pt[], half: number) => {
    const seen = new Set<string>();
    for (const pt of pts) {
      for (let di = -1; di <= 1; di++)
        for (let dj = -1; dj <= 1; dj++) {
          const k = `${Math.floor(pt[0] / 40) + di},${Math.floor(pt[1] / 40) + dj}`;
          if (seen.has(k)) continue;
          seen.add(k);
          if (!lineGrid.has(k)) lineGrid.set(k, []);
          lineGrid.get(k)!.push({ pts, half });
        }
    }
  };
  const dense = (pts: Pt[]) => {
    const o: Pt[] = [pts[0]!];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 30);
      for (let k = 1; k <= n; k++) o.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    }
    return o;
  };
  for (const w of walkLines) add(dense(w.pts), w.half);
  for (const pl of pathLines) if (!pl.bridge) add(dense(pl.pts), pl.half);
  for (const r of roadLines) add(dense(r.pts), r.half + 0.3);
}
function linesNear(p: Pt) {
  return lineGrid.get(`${Math.floor(p[0] / 40)},${Math.floor(p[1] / 40)}`) ?? [];
}
/** Move a point just outside any walk / path / road it lands in; null if it can't get clear. */
function clearOfPaths(p: Pt): Pt | null {
  let q = p;
  for (let it = 0; it < 4; it++) {
    let inside: { d: number; q: Pt; half: number } | null = null;
    for (const l of linesNear(q)) {
      const n = nearestOn(l.pts, q);
      if (n.d < l.half + 0.3 && (!inside || n.d - l.half < inside.d - inside.half)) inside = { d: n.d, q: n.q, half: l.half };
    }
    if (!inside) return q;
    const vx = q[0] - inside.q[0];
    const vz = q[1] - inside.q[1];
    const vl = Math.hypot(vx, vz);
    if (vl < 1e-3) return null;
    q = [inside.q[0] + (vx / vl) * (inside.half + 0.5), inside.q[1] + (vz / vl) * (inside.half + 0.5)];
  }
  return null;
}

const R = rng(1740);
const treeGrid = new Set<string>();
const treeCellKey = (p: Pt) => `${Math.floor(p[0] / 4)},${Math.floor(p[1] / 4)}`;
let propCounts = { osmTrees: 0, rowTrees: 0, parkTrees: 0, streetTrees: 0, osmLamps: 0, pathLamps: 0, roadLamps: 0 };

/** Real tree height from the LiDAR top surface (tallest hit within 2.5 m), if we have it. */
function treeHeight(p: Pt): number | null {
  if (!lidar) return null;
  let best = -Infinity;
  for (let dz = -2.5; dz <= 2.5; dz += 1)
    for (let dx = -2.5; dx <= 2.5; dx += 1) {
      const i = Math.floor((p[0] + dx - lidar.x0) / lidar.cell);
      const j = Math.floor((p[1] + dz - lidar.z0) / lidar.cell);
      if (i < 0 || j < 0 || i >= lidar.w || j >= lidar.h) continue;
      const v = lidar.top[j * lidar.w + i]!;
      if (!Number.isNaN(v)) best = Math.max(best, v);
    }
  if (!Number.isFinite(best)) return null;
  const h = best - terrain.at(p[0], p[1]);
  return h > 2 && h < 40 ? h : null;
}
const TREE_H: Record<number, number> = {};
function addProp(p: Pt, kind: number, scale: number, rot: number) {
  if (kind === PROP.tree || kind === PROP.treeTall || kind === PROP.conifer) {
    const h = treeHeight(p);
    const base = kind === PROP.treeTall ? 10.5 : kind === PROP.conifer ? 9 : 8;
    if (h !== null) scale = Math.max(0.45, Math.min(2.6, h / base));
  }
  if (!inBuffer(p)) return false;
  const [i, j] = chunkOf(p);
  const ch = chunks.get(chunkKey(i, j));
  if (!ch) return false;
  ch.props.push({ x: p[0], z: p[1], kind, scale, rot });
  return true;
}
function tryTree(p: Pt, kindRoll = R(), scale = 0.8 + R() * 0.6, okLayers?: Set<number>): boolean {
  const k = treeCellKey(p);
  if (treeGrid.has(k)) return false;
  if (blockedForTrees(p)) return false;
  if (bGrid.hit(p, 2.5)) return false;
  const layer = layerAt(p);
  if (layer === GROUND.mulch) return false;
  if (okLayers ? !okLayers.has(layer) : ([GROUND.road, GROUND.water, GROUND.rail, GROUND.pitch, GROUND.brick, GROUND.path, GROUND.parking] as number[]).includes(layer))
    return false;
  if (!addProp(p, kindRoll < 0.12 ? PROP.conifer : kindRoll < 0.3 ? PROP.treeTall : PROP.tree, scale, R() * Math.PI * 2)) return false;
  treeGrid.add(k);
  return true;
}

// Locust Walk's avenue: the real trees, found in the LiDAR canopy either side of the walk. Walking
// each side in 1 m steps, the canopy height over the bed and the walk edge peaks once per tree;
// each peak is a trunk, set in the middle of the bed (where the roots and mulch are), as tall as
// the LiDAR says. Nothing else is planted in the beds.
let avenueTrees = 0;
if (lidar && osm) {
  const canopy = (p: Pt) => {
    const i = Math.floor((p[0] - lidar.x0) / lidar.cell);
    const j = Math.floor((p[1] - lidar.z0) / lidar.cell);
    if (i < 0 || j < 0 || i >= lidar.w || j >= lidar.h) return NaN;
    const v = lidar.top[j * lidar.w + i]!;
    return Number.isNaN(v) ? NaN : v - terrain.at(p[0], p[1]);
  };
  for (const wl of walkLines) {
    if (wl.style !== 1) continue;
    for (const side of [-1, 1]) {
      const prof: { h: number; trunk: Pt }[] = [];
      for (let k = 1; k < wl.pts.length; k++) {
        const a = wl.pts[k - 1]!;
        const b = wl.pts[k]!;
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (L < 0.01) continue;
        const dx = (b[0] - a[0]) / L;
        const dz = (b[1] - a[1]) / L;
        const n: Pt = [-dz * side, dx * side];
        for (let s0 = prof.length ? 1 : 0; s0 <= L; s0 += 1) {
          const c: Pt = [a[0] + dx * s0, a[1] + dz * s0];
          let hm = -Infinity;
          for (let off = wl.half - 2; off <= wl.half + BED_W + 3; off += 1) {
            const p: Pt = [c[0] + n[0] * off, c[1] + n[1] * off];
            if (bGrid.hit(p)) continue;
            const v = canopy(p);
            if (v > hm) hm = v;
          }
          prof.push({ h: hm, trunk: [c[0] + n[0] * (wl.half + BED_W / 2), c[1] + n[1] * (wl.half + BED_W / 2)] });
        }
      }
      let last = -1e9;
      let lastH = 0;
      for (let i = 0; i < prof.length; i++) {
        const h = prof[i]!.h;
        if (!(h >= 7)) continue;
        let peak = true;
        for (let k = Math.max(0, i - 3); k <= Math.min(prof.length - 1, i + 3) && peak; k++) if (prof[k]!.h > h || (k < i && prof[k]!.h === h)) peak = false;
        if (!peak) continue;
        const t = prof[i]!.trunk;
        if (layerAt(t) !== GROUND.mulch || bGrid.hit(t, 1.2)) continue;
        if (i - last < 5) {
          if (h <= lastH) continue;
          // a taller peak close behind the last one: it's the same tree's real top, keep this one
          const ch = chunks.get(chunkKey(...chunkOf(prof[last]!.trunk)));
          const ix = ch?.props.findIndex((q) => q.kind === PROP.avenue && q.x === prof[last]!.trunk[0] && q.z === prof[last]!.trunk[1]) ?? -1;
          if (ch && ix >= 0) {
            ch.props.splice(ix, 1);
            avenueTrees--;
          }
        }
        const H = Math.max(9, Math.min(28, h));
        if (addProp(t, PROP.avenue, H / 20, R() * Math.PI * 2)) {
          treeGrid.add(treeCellKey(t));
          avenueTrees++;
          last = i;
          lastH = h;
        }
      }
    }
  }
  log(`Locust avenue: ${avenueTrees} trees from the LiDAR canopy, trunks in the beds`);
}

if (osm) {
  for (const pt of osm.points) {
    if (pt.tags.natural === 'tree') {
      const k = treeCellKey(pt.p);
      if (!bGrid.hit(pt.p, 0.5) && addProp(pt.p, pt.tags.leaf_type === 'needleleaved' ? PROP.conifer : R() < 0.25 ? PROP.treeTall : PROP.tree, 0.85 + R() * 0.5, R() * 6.28)) {
        treeGrid.add(k);
        propCounts.osmTrees++;
      }
    } else if (pt.tags.highway === 'street_lamp') {
      const q = blockedForTrees(pt.p) ? null : clearOfPaths(pt.p);
      if (q && !bGrid.hit(q, 0.3) && addProp(q, PROP.lamp, 1, 0)) propCounts.osmLamps++;
    }
  }
  for (const l of osm.lines)
    if (l.tags.natural === 'tree_row')
      for (const s of samplePolyline(l.pts, 7)) if (tryTree(s.p, R(), 0.8 + R() * 0.5, new Set([GROUND.base, GROUND.grass, GROUND.sidewalk]))) propCounts.rowTrees++;

  // the Quad's walks: a row of tall trees in the setts with a backless bench between each pair,
  // small multi-stemmed trees down the middle of the beds
  const rowTrees: Pt[] = [];
  const nearGate = (p: Pt) => !!quad && quad.data.passages.some((ps) => Math.hypot(p[0] - ps.a[0], p[1] - ps.a[1]) < 4.5 || Math.hypot(p[0] - ps.b[0], p[1] - ps.b[1]) < 4.5);
  if (quad) {
    let nb = 0;
    let ns = 0;
    for (const qw of quadWalks())
      for (const sd of qw.sides) {
        const line = offsetPolyline(qw.pts, sd.side * (qw.half + sd.width / 2));
        if (sd.kind === 'lawn') {
          samplePolyline(line, 3, 2).forEach((q, k) => {
            if (layerAt(q.p) !== GROUND.setts || nearGate(q.p)) return;
            if (k % 2 === 0) {
              if (treeGrid.has(treeCellKey(q.p)) || bGrid.hit(q.p, 2.5)) return;
              const h = treeHeight(q.p);
              if (addProp(q.p, PROP.avenue, Math.max(0.55, Math.min(1.05, (h ?? 15) / 20)), R() * Math.PI * 2)) {
                treeGrid.add(treeCellKey(q.p));
                rowTrees.push(q.p);
              }
            } else {
              const n: Pt = [-Math.sin(q.dir), Math.cos(q.dir)];
              if (!bGrid.hit(q.p, 1.2) && addProp(q.p, PROP.benchFlat, 1, Math.atan2(-n[1], n[0]))) nb++;
            }
          });
        } else
          for (const q of samplePolyline(line, 7, 3.5))
            if (layerAt(q.p) === GROUND.mulch && !nearGate(q.p) && !bGrid.hit(q.p, 0.9) && addProp(q.p, PROP.smallTree, 0.85 + R() * 0.3, R() * Math.PI * 2)) ns++;
      }
    log(`quad walks: ${quadWalks().length} (${quadWalks().filter((w) => w.sides.length).length} along a range): ${rowTrees.length} row trees, ${nb} benches, ${ns} small trees`);
  }
  // the Quad's courtyards: their trees where the LiDAR canopy peaks, nothing random (and none
  // crowding the walks' tree rows)
  if (quad) {
    let n = 0;
    for (const p of quad.trees) {
      if (rowTrees.some((r) => Math.hypot(r[0] - p[0], r[1] - p[1]) < 4.5)) continue;
      if (tryTree(p, R(), 1, new Set([GROUND.grass, GROUND.base, GROUND.mulch]))) n++;
    }
    propCounts.parkTrees += n;
    log(`quad: ${n} of ${quad.trees.length} courtyard trees planted`);
  }
  const inQuadCourt = (p: Pt) => !!quad && quad.courts.some((c) => pointInRing(p, c));
  // scatter in green areas
  for (const a of osm.areas) {
    const t = a.tags;
    const dens =
      t.natural === 'wood' || t.landuse === 'forest'
        ? 1 / 70
        : /^(park|garden|common|nature_reserve)$/.test(t.leisure ?? '') || t.landuse === 'cemetery'
          ? 1 / 260
          : /^(grass|meadow|village_green|recreation_ground)$/.test(t.landuse ?? '') || t.natural === 'scrub'
            ? 1 / 520
            : 0;
    if (!dens) continue;
    for (const poly of a.poly) {
      const b = bboxOf(poly);
      if (!bboxHit(b, bufferBox)) continue;
      const n = Math.min(4000, Math.round(multiArea([poly]) * dens));
      for (let k = 0; k < n * 3 && k < 12000; k++) {
        const p: Pt = [b.minX + R() * (b.maxX - b.minX), b.minZ + R() * (b.maxZ - b.minZ)];
        if (!pointInPoly(p, poly) || inQuadCourt(p)) continue;
        if (tryTree(p, R(), 0.8 + R() * 0.6, new Set([GROUND.grass, GROUND.base]))) propCounts.parkTrees++;
      }
    }
  }
  // street trees + road lamps
  for (const r of roadLines) {
    if (!SIDEWALK_ROADS.has(r.cls)) continue;
    for (const side of [-1, 1]) {
      const pts = offsetPolyline(r.pts, side * (r.half + 1.6));
      for (const s of samplePolyline(pts, 11, 4 + R() * 6))
        if (R() < 0.7 && tryTree(s.p, 0.5, 0.75 + R() * 0.4, new Set([GROUND.setts, GROUND.sidewalk, GROUND.base, GROUND.grass]))) {
          propCounts.streetTrees++;
          // its pit of bare soil in the setts, 2 m along the curb by 1.1 m
          if (layerAt(s.p) === GROUND.setts) {
            const c = Math.cos(s.dir);
            const sn = Math.sin(s.dir);
            const P = (u: number, v: number): Pt => [s.p[0] + c * u - sn * v, s.p[1] + sn * u + c * v];
            treePits.push([[P(-1, -0.55), P(1, -0.55), P(1, 0.55), P(-1, 0.55)]]);
          }
        }
      const lampPts = offsetPolyline(r.pts, side * (r.half + 0.7));
      for (const s of samplePolyline(lampPts, 34, side > 0 ? 6 : 23)) {
        if (bGrid.hit(s.p, 0.6) || blockedForTrees(s.p)) continue;
        if (layerAt(s.p) === GROUND.road) continue;
        const q = clearOfPaths(s.p);
        if (q && addProp(q, PROP.lamp, 1.15, 0)) propCounts.roadLamps++;
      }
    }
  }
  if (treePits.length) {
    stampGround(GROUND.pit, treePits);
    log(`street trees: ${treePits.length} soil pits in the setts`);
  }
  for (const pl of pathLines) {
    if (pl.half > 4 || pl.brick) {
      for (const side of [-1, 1]) {
        const pts = offsetPolyline(pl.pts, side * (pl.half + 0.4));
        for (const s of samplePolyline(pts, 24, side > 0 ? 5 : 17)) {
          if (bGrid.hit(s.p, 0.6) || blockedForTrees(s.p)) continue;
          const q = clearOfPaths(s.p);
          if (q && addProp(q, PROP.lamp, 1, 0)) propCounts.pathLamps++;
        }
      }
    } else {
      const pts = offsetPolyline(pl.pts, pl.half + 0.4);
      for (const s of samplePolyline(pts, 30, 8)) {
        if (bGrid.hit(s.p, 0.6) || blockedForTrees(s.p)) continue;
        const q = clearOfPaths(s.p);
        if (q && addProp(q, PROP.lamp, 1, 0)) propCounts.pathLamps++;
      }
    }
  }

  // ---- street furniture from OSM points, turned to face the nearest walk
  const faceNearest = (p: Pt): number => {
    let best: { d: number; q: Pt } | null = null;
    for (const l of linesNear(p)) {
      const n = nearestOn(l.pts, p);
      if (!best || n.d < best.d) best = n;
    }
    return best ? Math.atan2(best.q[0] - p[0], best.q[1] - p[1]) : R() * Math.PI * 2;
  };
  const furn: Record<string, number> = {};
  for (const pt of osm.points) {
    const t = pt.tags;
    let kind = -1;
    if (t.amenity === 'bench') kind = PROP.bench;
    else if (t.leisure === 'picnic_table') kind = PROP.picnic;
    else if (t.amenity === 'waste_basket' || t.amenity === 'recycling') kind = PROP.bin;
    else if (t.amenity === 'bicycle_parking') kind = PROP.bikeRack;
    else if (t.amenity === 'bicycle_rental') kind = PROP.bikeShare;
    else if (t.barrier === 'bollard') kind = PROP.bollard;
    else if (t.man_made === 'flagpole') kind = PROP.flagpole;
    else if (t.amenity === 'drinking_water') kind = PROP.fountain;
    else if (t.emergency === 'phone') kind = PROP.bluePhone;
    const pk = kind === PROP.bench || kind === PROP.bin ? locustPocketsAll().byPoint.get(pointKey(pt.p)) : undefined;
    if (pk) {
      if (addProp(pk.at, kind, 1, pk.face)) furn[kind] = (furn[kind] ?? 0) + 1;
      continue;
    }
    if (kind < 0 || blockedForTrees(pt.p) || bGrid.hit(pt.p, 0.2)) continue;
    const q = kind === PROP.bollard ? pt.p : clearOfPaths(pt.p) ?? pt.p;
    if (addProp(q, kind, 1, kind === PROP.bollard ? 0 : faceNearest(q))) furn[kind] = (furn[kind] ?? 0) + 1;
  }
  // a hydrant near most street corners (OSM doesn't map Philly's), blue-light phones along Locust
  for (const r of roadLines) {
    if (!SIDEWALK_ROADS.has(r.cls)) continue;
    for (const end of [r.pts[0]!, r.pts[r.pts.length - 1]!]) {
      if (R() > 0.55) continue;
      const nb = r.pts.length > 1 ? (end === r.pts[0] ? r.pts[1]! : r.pts[r.pts.length - 2]!) : end;
      const dx = nb[0] - end[0];
      const dz = nb[1] - end[1];
      const l = Math.hypot(dx, dz) || 1;
      const side = R() < 0.5 ? -1 : 1;
      const p: Pt = [end[0] + (dx / l) * 9 - (dz / l) * side * (r.half + 0.6), end[1] + (dz / l) * 9 + (dx / l) * side * (r.half + 0.6)];
      if (layerAt(p) === GROUND.road || bGrid.hit(p, 0.5) || blockedForTrees(p)) continue;
      if (addProp(p, PROP.hydrant, 1, R() * 6.28)) furn[PROP.hydrant] = (furn[PROP.hydrant] ?? 0) + 1;
    }
  }
  for (const w of walkLines) {
    if (w.style !== 1) continue;
    for (const sp of samplePolyline(w.pts, 140, 60)) {
      const p = clearOfPaths(offsetPolyline([sp.p, [sp.p[0] + Math.cos(sp.dir), sp.p[1] + Math.sin(sp.dir)]], w.half + 0.7)[0]!);
      if (p && !bGrid.hit(p, 0.4) && addProp(p, PROP.bluePhone, 1, faceNearest(p))) furn[PROP.bluePhone] = (furn[PROP.bluePhone] ?? 0) + 1;
    }
  }
  log(`furniture: ${Object.entries(furn).map(([k, v]) => `${Object.keys(PROP).find((n) => (PROP as any)[n] === +k)}=${v}`).join(', ')}`);

  // ---- barriers: OSM fences/walls/hedges, plus the low green hoop railings along Locust's beds
  const BAR: Record<string, [number, number]> = { fence: [BARRIER.fence, 1.5], wall: [BARRIER.wall, 1.2], retaining_wall: [BARRIER.wall, 0.8], hedge: [BARRIER.hedge, 1.1], guard_rail: [BARRIER.guardRail, 0.8], handrail: [BARRIER.lowRail, 0.9] };
  const addBarrier = (pts: Pt[], kind: number, h: number) => {
    // split per chunk by segment midpoint
    let cur: { key: string; pts: Pt[] } | null = null;
    const flush = () => {
      if (cur && cur.pts.length > 1) chunks.get(cur.key)?.barriers.push({ pts: cur.pts, kind, h });
    };
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const key = chunkKey(...chunkOf([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]));
      if (!cur || cur.key !== key) {
        flush();
        cur = { key, pts: [a] };
      }
      cur.pts.push(b);
    }
    flush();
  };
  let nBar = 0;
  for (const l of osm.lines) {
    const b = BAR[l.tags.barrier ?? ''];
    if (!b) continue;
    const hh = parseLen(l.tags.height);
    addBarrier(l.pts, b[0], Math.min(4, Number.isFinite(hh) && hh > 0.2 ? hh : b[1]));
    nBar++;
  }
  let lowRun = 0;
  let lowLen = 0;
  let locLen = 0;
  for (const w of walkLines) {
    if (w.style !== 1) continue;
    for (let i = 1; i < w.pts.length; i++) locLen += 2 * Math.hypot(w.pts[i]![0] - w.pts[i - 1]![0], w.pts[i]![1] - w.pts[i - 1]![1]);
    for (const side of [-1, 1]) {
      const off = offsetPolyline(w.pts, side * (w.half + 0.35));
      let run: Pt[] = [];
      const flushRun = () => {
        if (run.length > 3) {
          addBarrier(run, BARRIER.lowRail, 0.5);
          lowRun++;
          lowLen += run.length - 1;
        }
        run = [];
      };
      for (const sp of samplePolyline(off, 1, 0)) {
        // along Locust's beds (mulch) or lawn; gaps where a path, plaza, street or building meets
        // the walk, and none on the bridge or its ramps (they have their own railings)
        const L = layerAt(sp.p);
        const ok = (L === GROUND.mulch || L === GROUND.grass) && !bGrid.hit(sp.p, 0.6) && clearOfPaths(sp.p) === sp.p && !blockedForTrees(sp.p);
        if (ok) run.push(sp.p);
        else flushRun();
      }
      flushRun();
    }
  }
  log(`barriers: ${nBar} from OSM, ${lowRun} green railing runs along Locust (${Math.round(lowLen)} m of its ${Math.round(locLen)} m of edges)`);

  const stairTops: { p: Pt; y: number; half: number }[] = [];
  // ---- the Quad's landings at the top of the North and South Steps: level (after the paths are,
  // since the walk along the North Steps would smooth them away; before the stairs ramp their feet)
  if (quad && quadCfg?.landings?.length) {
    for (const l of quadCfg.landings) paintCorridor(l.pts, l.w / 2, 1.5, () => l.y);
    log(`quad: ${quadCfg.landings.length} landings levelled`);
  }
  // ---- stairs from OSM steps. Rise: the levelled ground, the raw LiDAR (sharper than the
  // smoothed grid), step_count, or the building they lead into. The ground under each flight is
  // then ramped so the walks at the top and bottom meet it.
  let nSt = 0;
  let indoor = 0;
  for (const l of osm.lines) {
    if (l.tags.highway !== 'steps' || l.pts.length < 2) continue;
    const a = l.pts[0]!;
    const b = l.pts[l.pts.length - 1]!;
    const fixedY = l.tags['pennsim:y']?.split(',').map(Number);
    // steps inside the Quad are in its passages, whose floor is the ground (Foerderer's ramp)
    const inQuad = !!quadFp && pointInPoly([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], quadFp);
    if (!fixedY && ((bGrid.hit(a, 0) && bGrid.hit(b, 0)) || inQuad)) {
      indoor++;
      continue;
    }
    const len = l.pts.reduce((acc, q, i) => (i ? acc + Math.hypot(q[0] - l.pts[i - 1]![0], q[1] - l.pts[i - 1]![1]) : 0), 0);
    if (len < 0.6) continue;
    const ya = terrain.at(a[0], a[1]);
    const yb = terrain.at(b[0], b[1]);
    const ra = rawGround(a);
    const rb = rawGround(b);
    const rawRise = Number.isNaN(ra) || Number.isNaN(rb) ? 0 : Math.abs(rb - ra);
    const count = parseInt(l.tags.step_count ?? '', 10);
    let rise = Math.abs(yb - ya);
    let upAtEnd = yb > ya;
    if (rawRise > rise + 0.15) {
      rise = rawRise;
      upAtEnd = rb > ra;
    }
    if (Number.isFinite(count) && count * 0.165 > rise + 0.25) rise = count * 0.165;
    if (rise < 0.3) {
      const nearA = bGrid.hit(a, 1.5);
      const nearB = bGrid.hit(b, 1.5);
      if (l.tags.incline === 'up' || l.tags.incline === 'down') upAtEnd = l.tags.incline === 'up';
      else if (nearA !== nearB) upAtEnd = nearB;
      else upAtEnd = (Number.isNaN(rb) ? yb : rb) >= (Number.isNaN(ra) ? ya : ra);
      rise = Math.max(rise, Number.isFinite(count) ? count * 0.165 : Math.min(len * 0.5, 0.9));
    }
    rise = Math.min(rise, Math.max(0.3, len * 0.75)); // never steeper than ~37 degrees
    if (fixedY) {
      // [bottom, top] heights from data/quad.json (pts run bottom to top)
      rise = fixedY[1]! - fixedY[0]!;
      upAtEnd = true;
    }
    const pts = upAtEnd ? l.pts : [...l.pts].reverse();
    const y0 = fixedY ? fixedY[0]! : terrain.at(pts[0]![0], pts[0]![1]);
    const half = widthOf(l.tags, Math.max(1.6, PATH_W.steps!)) / 2;
    // ground under the flight: a straight ramp from bottom to top
    const total = len;
    paintCorridor(pts, half, 2, (sAlong) => y0 + (rise * sAlong) / total);
    // bit 1: handrails; bit 2: the heights are fixed (data/quad.json), not read off the ground
    const rail = (l.tags.handrail === 'yes' || l.tags['handrail:left'] === 'yes' || l.tags['handrail:right'] === 'yes' ? 1 : 0) | (fixedY ? 2 : 0);
    const mid = pts[pts.length >> 1]!;
    chunks.get(chunkKey(...chunkOf(mid)))?.stairs.push({ pts, y0, rise, half, rail });
    if (fixedY) log(`  quad flight ${l.id}: ground ${terrain.at(pts[0]![0], pts[0]![1]).toFixed(2)} -> ${terrain.at(pts[pts.length - 1]![0], pts[pts.length - 1]![1]).toFixed(2)} (wants ${fixedY.join(' -> ')})`);
    stairTops.push({ p: pts[pts.length - 1]!, y: y0 + rise, half });
    nSt++;
  }
  log(`stairs: ${nSt} of ${osm.lines.filter((l) => l.tags.highway === 'steps').length} OSM steps (${indoor} indoor skipped)`);


  // ---- doors: only where the map says people go in. A mapped entrance, or a path / walk / stair
  // that ends at a building wall, gets a door on that wall (never on hero buildings, which are
  // modelled by hand).
  {
    const cands: { p: Pt; half: number; y?: number }[] = [];
    for (const pt of osm.points) if (pt.tags.entrance || pt.tags.door) cands.push({ p: pt.p, half: 0.8 });
    // (not a crossing's ends: they meet the sidewalk, and one ending by Hamilton Court's corner stood a door on the pavement)
    for (const pl of pathLines) if (!pl.bridge && !pl.crossing) for (const e of [pl.pts[0]!, pl.pts[pl.pts.length - 1]!]) cands.push({ p: e, half: pl.half });
    for (const w of walkLines) for (const e of [w.pts[0]!, w.pts[w.pts.length - 1]!]) cands.push({ p: e, half: Math.min(w.half, 2) });
    for (const st of stairTops) cands.push({ p: st.p, half: st.half, y: st.y });
    const placed = new Map<string, Pt[]>();
    let nd = 0;
    let ns = 0;
    const FACE: Record<string, number> = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
    // compass bearing of an outward normal (x east, z = -north)
    const bearing = (n: Pt) => ((Math.atan2(n[0], -n[1]) * 180) / Math.PI + 360) % 360;
    const angDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
    const covered = new Map<string, number[]>();
    /** doors placed from photos, per building: the record, its wall and any signs on it (porches move them) */
    const photoDoors = new Map<string, { rec: { x: number; z: number; y: number; rise: number; w: number; sw: number; a: number }; q: Pt; n: Pt; a: Pt; e: Pt; L: number; right: Pt; signs: (typeof signs)[number][] }[]>();
    const doorPaths: { a: Pt; b: Pt; half: number; kind: string; name: string }[] = [];
    for (const b of buildings) {
      if (b.id.includes('~')) continue;
      const doors = (b.hero ? undefined : doorsFor(b.name)) ?? b.facade?.spec.doors;
      if (!doors?.length) continue;
      const part = b.parts.reduce((a, c) => (Math.abs(signedArea(c[0]!)) > Math.abs(signedArea(a[0]!)) ? c : a));
      const r = part[0]!;
      for (const d of doors) {
        let want = FACE[d.face.toUpperCase()];
        let target: Pt | null = null;
        if (d.face.startsWith('toward:@')) {
          // a placement we know sits in front of this entrance (e.g. the Button in front of Van Pelt)
          const pl = placements.find((q) => q.kind === d.face.slice(8) || q.slug === d.face.slice(8));
          if (pl) {
            target = [pl.x, pl.z];
            want = bearing([pl.x - b.centroid[0], pl.z - b.centroid[1]]);
          }
        } else if (d.face.startsWith('toward:')) {
          // the side facing the nearest point of a named street or walk
          const re = new RegExp(d.face.slice(7), 'i');
          let bestQ: Pt | null = null;
          let bd = Infinity;
          for (const l of osm.lines) {
            if (!l.tags.name || !re.test(l.tags.name)) continue;
            const nq = nearestOn(l.pts, b.centroid);
            if (nq.d < bd) {
              bd = nq.d;
              bestQ = nq.q;
            }
          }
          if (bestQ && bd < 250) want = bearing([bestQ[0] - b.centroid[0], bestQ[1] - b.centroid[1]]);
        }
        if (want === undefined) {
          log(`  facade door: ${b.name}: can't resolve face ${d.face}`);
          continue;
        }
        let best: { L: number; a: Pt; e: Pt; n: Pt; score: number; run: Pt[] } | null = null;
        // one run per ring edge (merging edges moved doors that were already checked against photos)
        const runs: Pt[][] = r.map((q, i) => [q, r[(i + 1) % r.length]!]);
        for (const run of runs) {
          const a = run[0]!;
          const e = run[run.length - 1]!;
          const dx = e[0] - a[0];
          const dz = e[1] - a[1];
          const L = Math.hypot(dx, dz);
          if (L < 1.5) continue;
          let n: Pt = [dz / L, -dx / L];
          const mid: Pt = [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2];
          if (pointInPoly([mid[0] + n[0] * 0.3, mid[1] + n[1] * 0.3], part)) n = [-n[0], -n[1]];
          const dev = angDiff(bearing(n), want);
          if (dev > 50) continue;
          // a wall that looks straight back at its own building is a courtyard or notch wall, not a front
          let inner = false;
          for (let s = 2; s <= 60 && !inner; s += 2) if (pointInPoly([mid[0] + n[0] * s, mid[1] + n[1] * s], part)) inner = true;
          if (inner) continue;
          // prefer walls square to the target, long, and on the building's main mass
          const ref = target ?? b.centroid;
          const dC = Math.hypot(mid[0] - ref[0], mid[1] - ref[1]);
          const score = (L * Math.cos((dev * Math.PI) / 180) ** 2) / (1 + dC / (target ? 8 : 25));
          if (!best || score > best.score) best = { L, a, e, n, score, run };
        }
        if (!best) {
          log(`  facade door: ${b.name} has no wall facing ${d.face}`);
          continue;
        }
        covered.set(b.id, [...(covered.get(b.id) ?? []), bearing(best.n)]);
        if (!frontOf.has(b.id)) frontOf.set(b.id, bearing(best.n));
        // left end as you face the wall from outside: forward f = -n, right = f x up = (-f.z, f.x)
        const right: Pt = [best.n[1], -best.n[0]];
        const dir: Pt = [(best.e[0] - best.a[0]) / best.L, (best.e[1] - best.a[1]) / best.L];
        const [L0, L1] = dir[0] * right[0] + dir[1] * right[1] > 0 ? [best.a, best.e] : [best.e, best.a];
        let at0 = d.at;
        if (target && (d.at === undefined || d.at < 0)) {
          const t = ((target[0] - L0[0]) * (L1[0] - L0[0]) + (target[1] - L0[1]) * (L1[1] - L0[1])) / (best.L * best.L);
          at0 = Math.max(0.1, Math.min(0.9, t));
        }
        const count = Math.max(1, d.count ?? 1);
        for (let k = 0; k < count; k++) {
          const at = count === 1 ? at0 : at0 + (k - (count - 1) / 2) * (d.gap ?? 4) / best.L;
          const t = Math.max(0.05, Math.min(0.95, at));
          const q: Pt = nearestOn(best.run, [L0[0] + (L1[0] - L0[0]) * t, L0[1] + (L1[1] - L0[1]) * t]).q;
          const y = terrain.at(q[0] + best.n[0] * 0.8, q[1] + best.n[1] * 0.8);
          const rise = d.rise ?? 0;
          const rec = { x: q[0], z: q[1], a: Math.atan2(best.n[0], best.n[1]), w: d.w ?? 1.8, y, style: DOOR[d.style ?? 'wood'] ?? 0, h: d.h ?? 0, rise, sw: d.stepW ?? 0 };
          chunks.get(chunkKey(...chunkOf(q)))?.doors.push(rec);
          const pd = { rec, q, n: best.n, a: best.a, e: best.e, L: best.L, right, signs: [] as (typeof signs)[number][] };
          photoDoors.set(b.id, [...(photoDoors.get(b.id) ?? []), pd]);
          if (d.path && d.path !== 'none') {
            // from the foot of the steps (landing 1 m, 0.3 m treads) to the middle of Locust Walk
            const run = rise > 0.05 ? 1.0 + Math.ceil(rise / 0.17) * 0.3 : 0;
            const foot: Pt = [q[0] + best.n[0] * (run + 0.1), q[1] + best.n[1] * (run + 0.1)];
            // to Locust Walk if it's within 45 m, else (e.g. Van Pelt, on College Green) the nearest walk
            let to: Pt | null = null;
            for (const [want, max] of [[true, 45], [false, 30]] as const) {
              let bd: number = max;
              for (const wl of walkLines) {
                if (want && wl.style !== 1) continue;
                const nq = nearestOn(wl.pts, foot);
                if (nq.d < bd) {
                  bd = nq.d;
                  to = nq.q;
                }
              }
              if (to) break;
            }
            const clear = to && [0.3, 0.5, 0.7, 0.9].every((f) => !bGrid.hit([foot[0] + (to![0] - foot[0]) * f, foot[1] + (to![1] - foot[1]) * f]));
            if (to && clear) doorPaths.push({ a: foot, b: to, half: Math.max(0.8, Math.max(d.w ?? 1.8, (d.stepW ?? 0) * 0.8) / 2 + 0.25), kind: d.path, name: b.name ?? b.id });
            else report.push(`  door path: ${b.name}: no clear line to Locust Walk`);
          }
          placed.set(b.id, [...(placed.get(b.id) ?? []), q]);
          ns++;
          if (k === 0)
            for (const sg of d.signs ?? []) {
              let off = sg.kind === 'stand' || sg.kind === 'arch' ? (sg.dist ?? 4) : 0.07;
              let sx = sg.x ?? 0;
              if (sg.kind !== 'stand' && sg.kind !== 'arch') {
                // a wall sign beside the door may sit over a jog in the footprint: stand it off the
                // furthest-out bit of wall behind it so it never ends up inside the building
                const lines = sg.text.split('\n');
                const half = 0.42 * (sg.size ?? 0.2) * Math.max(...lines.map((t) => t.length)) * (1 + (sg.spacing ?? 0) * 0.6) + 0.3;
                // keep it on the door's own stretch of wall when that stretch is wide enough
                const tq = (q[0] - L0[0]) * right[0] + (q[1] - L0[1]) * right[1];
                const want = tq + (sg.x ?? 0);
                const along = best.L > 2 * half ? Math.max(half, Math.min(best.L - half, want)) : want;
                sx = along - tq;
                const cx = q[0] + right[0] * sx;
                const cz = q[1] + right[1] * sx;
                let out = 0;
                for (let i = 0; i < r.length; i++) {
                  const a = r[i]!;
                  const e = r[(i + 1) % r.length]!;
                  for (let t = 0; t <= 1; t += 0.1) {
                    const v: Pt = [a[0] + (e[0] - a[0]) * t, a[1] + (e[1] - a[1]) * t];
                    const along = (v[0] - cx) * right[0] + (v[1] - cz) * right[1];
                    const dn = (v[0] - q[0]) * best.n[0] + (v[1] - q[1]) * best.n[1];
                    if (Math.abs(along) <= half && dn > out && dn < 4) out = dn;
                  }
                }
                off += out;
              }
              const px = q[0] + right[0] * sx + best.n[0] * off;
              const pz = q[1] + right[1] * sx + best.n[1] * off;
              const gy = sg.kind === 'stand' || sg.kind === 'arch' ? terrain.at(px, pz) : y;
              signs.push({ ...sg, px, pz, py: gy, a: Math.atan2(best.n[0], best.n[1]) });
              pd.signs.push(signs[signs.length - 1]!);
            }
          report.push(`  photo door: ${b.name} @ ${q[0].toFixed(1)},${q[1].toFixed(1)} facing ${bearing(best.n).toFixed(0)}°`);
        }
      }
    }
    for (const c of cands) {
      if (!bGrid.hit(c.p, 3)) continue;
      let best: { d: number; q: Pt; n: Pt; b: Bldg } | null = null;
      for (const b of buildings) {
        if (b.hero || derivedPart(b.id) || c.p[0] < b.bbox.minX - 3 || c.p[0] > b.bbox.maxX + 3 || c.p[1] < b.bbox.minZ - 3 || c.p[1] > b.bbox.maxZ + 3) continue;
        for (const part of b.parts) {
          const r = part[0]!;
          for (let i = 0; i < r.length; i++) {
            const a = r[i]!;
            const e = r[(i + 1) % r.length]!;
            const dx = e[0] - a[0];
            const dz = e[1] - a[1];
            const L = Math.hypot(dx, dz);
            if (L < 1.6) continue;
            const t = Math.max(0.8 / L, Math.min(1 - 0.8 / L, ((c.p[0] - a[0]) * dx + (c.p[1] - a[1]) * dz) / (L * L)));
            const q: Pt = [a[0] + dx * t, a[1] + dz * t];
            const d = Math.hypot(c.p[0] - q[0], c.p[1] - q[1]);
            if (d < 3 && (!best || d < best.d)) {
              let n: Pt = [dz / L, -dx / L];
              if (pointInPoly([q[0] + n[0] * 0.3, q[1] + n[1] * 0.3], part)) n = [-n[0], -n[1]];
              best = { d, q, n, b };
            }
          }
        }
      }
      if (!best) continue;
      // a photo already shows this side of the building: trust the photo, not the path
      const cov = covered.get(best.b.id);
      if (cov && cov.some((w) => angDiff(bearing(best!.n), w) <= 40)) continue;
      const list = placed.get(best.b.id) ?? [];
      if (list.some((o) => Math.hypot(o[0] - best!.q[0], o[1] - best!.q[1]) < 3.5)) continue;
      list.push(best.q);
      placed.set(best.b.id, list);
      const shop = best.b.mix?.[2] === 1;
      const fs = best.b.facade?.spec.doorStyle;
      const style = fs ? (DOOR[fs] ?? 0) : shop || best.b.preset === 'glass' || best.b.preset === 'concrete' || best.b.preset === 'generic' ? 1 : best.b.preset === 'rowhouse' ? 2 : 0;
      const y = c.y ?? terrain.at(best.q[0] + best.n[0] * 0.8, best.q[1] + best.n[1] * 0.8);
      const w = Math.max(1.0, Math.min(2.4, c.half * 1.3));
      chunks.get(chunkKey(...chunkOf(best.q)))?.doors.push({ x: best.q[0], z: best.q[1], a: Math.atan2(best.n[0], best.n[1]), w, y, style, h: 0, rise: 0 });
      nd++;
    }
    log(`doors: ${ns} from photos + ${nd} where a mapped entrance, path, walk or stair meets a building wall`);
    for (const e of doorFile) if (!e.hits) log(`  doors.json: nothing matches ${e.re.source}`);
    // ---- the Locust Walk bridge runs right along some fronts (1920 Commons, whose entrance is at
    // the deck's level): a photo door within a metre of the deck's edge stands on the deck, and the
    // railing and its curb open across it so you can walk off the bridge into the building
    const bridgeP = placements.find((p) => p.slug === 'locust-bridge');
    /** the deck's walking surface at (x, z), up to `slack` m past its edge; null off it */
    const deckAt = (x: number, z: number, slack = 0): number | null => {
      if (!bridgeP?.profile || bridgeP.profile.length < 5) return null;
      const [lenS, widS] = (bridgeP.label ?? '112|8').split('|');
      const L = Number(lenS) || 112;
      const hw = (Number(widS) || 8) / 2;
      const dx = x - bridgeP.x;
      const dz = z - bridgeP.z;
      const along = dx * Math.cos(bridgeP.rot) + dz * Math.sin(bridgeP.rot);
      const across = -dx * Math.sin(bridgeP.rot) + dz * Math.cos(bridgeP.rot);
      // not within 4 m of the ends (the client blends the deck into Locust's paving there)
      if (Math.abs(along) > L / 2 - 4 || Math.abs(across) > hw + slack) return null;
      const pr = bridgeP.profile;
      const k = Math.min(pr.length - 1.001, Math.max(0, (along + L / 2) / 2));
      const i = Math.floor(k);
      return pr[i]! + (pr[i + 1]! - pr[i]!) * (k - i) + 0.03;
    };
    if (bridgeP) {
      const [lenS, widS] = (bridgeP.label ?? '112|8').split('|');
      const L = Number(lenS) || 112;
      const hw = (Number(widS) || 8) / 2;
      const cr = Math.cos(bridgeP.rot);
      const sr = Math.sin(bridgeP.rot);
      const gaps: number[] = [];
      for (const [id, pds] of photoDoors)
        for (const pd of pds) {
          const dx = pd.q[0] - bridgeP.x;
          const dz = pd.q[1] - bridgeP.z;
          const along = dx * cr + dz * sr;
          const across = -dx * sr + dz * cr;
          if (Math.abs(along) > L / 2 || Math.abs(across) > hw + 1.2) continue;
          gaps.push(+(along - pd.rec.w / 2 - 0.4).toFixed(2), +(along + pd.rec.w / 2 + 0.4).toFixed(2), across < 0 ? -1 : 1);
          const dk = deckAt(pd.q[0], pd.q[1], 1.2);
          let lift = 0;
          if (dk !== null && dk > pd.rec.y) {
            lift = dk - pd.rec.y;
            pd.rec.y = dk;
            pd.rec.rise = 0;
            for (const sg of pd.signs) sg.py += lift;
          }
          report.push(`  bridge: railing opened at a door of ${buildings.find((b) => b.id === id)?.name ?? id} (${along.toFixed(1)} m along; door raised ${lift.toFixed(2)} m to the deck)`);
        }
      if (gaps.length) bridgeP.gaps = gaps;
      // placements standing on an entrance at deck level get the deck's height over the ground (label)
      for (const p of placements)
        if (p.kind === 'commons1920Bay') {
          const dk = deckAt(p.x, p.z, 1.5);
          if (dk !== null) p.label = (dk - terrain.at(p.x, p.z)).toFixed(2);
        }
    }

    // ---- porches (data/porches.json): carve the photo's porch / loggia / recess out of the wall the
    // photo door is on. Each becomes [Ax, Az, Bx, Bz, depth, ceiling, floor, arch (0 flat, 1 round,
    // 2 pointed), front thickness, then (from, to, top) per opening in metres along A->B]; A->B runs
    // the same way as the footprint edge it sits on.
    {
      let nP = 0;
      const ARCH = { flat: 0, round: 1, pointed: 2 } as const;
      for (const b of buildings) {
        if (b.hero || b.id.includes('~') || !b.name) continue;
        const entry = porchFile.find((e) => e.re.test(b.name!));
        if (!entry) continue;
        entry.hits++;
        const doorsHere = photoDoors.get(b.id) ?? [];
        if (!doorsHere.length) {
          log(`  porch: ${b.name}: no photo door to hang it on, skipped`);
          continue;
        }
        const part = b.parts.reduce((a, c) => (Math.abs(signedArea(c[0]!)) > Math.abs(signedArea(a[0]!)) ? c : a));
        const r = part[0]!;
        const out: number[][] = [];
        for (const sp of entry.porches) {
          const door = doorsHere[0]!;
          const floor = sp.floor ?? 0.05;
          const T = sp.d <= 1.2 ? sp.d : 0.5;
          // the stretches of wall (edge a->e, outward n) and the bit of each [u0, u1] to carve
          const spans: { a: Pt; e: Pt; L: number; n: Pt; u0: number; u1: number }[] = [];
          if (sp.span === 'face') {
            for (let i = 0; i < r.length; i++) {
              const a = r[i]!;
              const e = r[(i + 1) % r.length]!;
              const L = Math.hypot(e[0] - a[0], e[1] - a[1]);
              if (L < (sp.minEdge ?? 4)) continue;
              let n: Pt = [(e[1] - a[1]) / L, -(e[0] - a[0]) / L];
              const mid: Pt = [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2];
              if (pointInPoly([mid[0] + n[0] * 0.3, mid[1] + n[1] * 0.3], part)) n = [-n[0], -n[1]];
              if (n[0] * door.n[0] + n[1] * door.n[1] < Math.cos((25 * Math.PI) / 180)) continue;
              if (Math.abs((mid[0] - door.q[0]) * door.n[0] + (mid[1] - door.q[1]) * door.n[1]) > 2.5) continue;
              let inner = false;
              for (let s2 = 2; s2 <= 60 && !inner; s2 += 2) if (pointInPoly([mid[0] + n[0] * s2, mid[1] + n[1] * s2], part)) inner = true;
              if (inner) continue;
              spans.push({ a, e, L, n, u0: 0, u1: L });
            }
          } else {
            let wall = { a: door.a, e: door.e, L: door.L, n: door.n };
            if (sp.bay) {
              // the photo shows it in the bay that projects furthest on this side
              let bestOut = -Infinity;
              for (let i = 0; i < r.length; i++) {
                const a = r[i]!;
                const e = r[(i + 1) % r.length]!;
                const L = Math.hypot(e[0] - a[0], e[1] - a[1]);
                if (L < 4) continue;
                let n: Pt = [(e[1] - a[1]) / L, -(e[0] - a[0]) / L];
                const mid: Pt = [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2];
                if (pointInPoly([mid[0] + n[0] * 0.3, mid[1] + n[1] * 0.3], part)) n = [-n[0], -n[1]];
                if (n[0] * door.n[0] + n[1] * door.n[1] < Math.cos((25 * Math.PI) / 180)) continue;
                const outBy = (mid[0] - b.centroid[0]) * door.n[0] + (mid[1] - b.centroid[1]) * door.n[1];
                if (outBy > bestOut) {
                  bestOut = outBy;
                  wall = { a, e, L, n };
                }
              }
              // and the door goes in the middle of it
              const mid: Pt = [(wall.a[0] + wall.e[0]) / 2, (wall.a[1] + wall.e[1]) / 2];
              door.rec.x = mid[0];
              door.rec.z = mid[1];
              door.rec.a = Math.atan2(wall.n[0], wall.n[1]);
              door.q = mid;
              door.n = wall.n;
            }
            const t: Pt = [(wall.e[0] - wall.a[0]) / wall.L, (wall.e[1] - wall.a[1]) / wall.L];
            // centred on the door, or on the middle of the doors when the photo has several on this wall
            const onWall = doorsHere.filter((dr) => Math.abs((dr.q[0] - wall.a[0]) * wall.n[0] + (dr.q[1] - wall.a[1]) * wall.n[1]) < 0.3);
            const us = (onWall.length ? onWall : [door]).map((dr) => (dr.q[0] - wall.a[0]) * t[0] + (dr.q[1] - wall.a[1]) * t[1]);
            const uq = (Math.min(...us) + Math.max(...us)) / 2;
            const W = sp.w === 'edge' || sp.w === undefined ? wall.L : Math.min(sp.w, wall.L - 0.2);
            const u0 = sp.w === 'edge' || sp.w === undefined ? 0 : Math.max(0.1, Math.min(wall.L - W - 0.1, uq - W / 2));
            spans.push({ a: wall.a, e: wall.e, L: wall.L, n: wall.n, u0, u1: u0 + W });
          }
          for (const s0 of spans) {
            const t: Pt = [(s0.e[0] - s0.a[0]) / s0.L, (s0.e[1] - s0.a[1]) / s0.L];
            const W = s0.u1 - s0.u0;
            const A: Pt = [s0.a[0] + t[0] * s0.u0, s0.a[1] + t[1] * s0.u0];
            const B: Pt = [s0.a[0] + t[0] * s0.u1, s0.a[1] + t[1] * s0.u1];
            // an entrance at the bridge deck's level: the floor is the deck's (a negative floor tells
            // the client it's level with what's in front: no steps)
            const fm: Pt = [(A[0] + B[0]) / 2 + s0.n[0] * 1.0, (A[1] + B[1]) / 2 + s0.n[1] * 1.0];
            const dkF = deckAt(fm[0], fm[1], 0.5);
            const fl = dkF !== null ? -Math.max(0.03, dkF - terrain.at(fm[0], fm[1])) : floor;
            // does A->B run left to right as seen from outside? (photo fractions are read that way)
            const ltr = t[0] * s0.n[1] - t[1] * s0.n[0] > 0;
            let ops: [number, number, number][] = [];
            if (sp.openings) {
              for (const [f0, f1, top] of sp.openings) ops.push(ltr ? [f0 * W, f1 * W, top] : [(1 - f1) * W, (1 - f0) * W, top]);
            } else {
              const pw = sp.pierW ?? 0;
              const nb = sp.every ? Math.max(1, Math.round((W - pw) / sp.every)) : 1;
              for (let k = 0; k < nb; k++) {
                const c0 = pw / 2 + (k * (W - pw)) / nb;
                const c1 = pw / 2 + ((k + 1) * (W - pw)) / nb;
                ops.push([c0 + pw / 2, c1 - pw / 2, sp.h]);
              }
            }
            // doors on this stretch of wall
            for (const dr of doorsHere) {
              const along = (dr.q[0] - A[0]) * t[0] + (dr.q[1] - A[1]) * t[1];
              const off = (dr.q[0] - A[0]) * s0.n[0] + (dr.q[1] - A[1]) * s0.n[1];
              if (Math.abs(off) > 0.3 || along < -0.5 || along > W + 0.5) continue;
              if (sp.doors === 'keep') {
                // solid wall around the entrance (and its flight of steps)
                const half = Math.max(dr.rec.w, dr.rec.sw) / 2 + 1.0;
                const z0 = along - half;
                const z1 = along + half;
                ops = ops.flatMap(([o0, o1, tp]): [number, number, number][] => {
                  const keep: [number, number, number][] = [];
                  if (o0 < z0 - 0.8) keep.push([o0, Math.min(o1, z0), tp]);
                  if (o1 > z1 + 0.8) keep.push([Math.max(o0, z1), o1, tp]);
                  return o1 <= z0 || o0 >= z1 ? [[o0, o1, tp]] : keep;
                });
              } else if (ops.some(([o0, o1]) => along > o0 - 0.3 && along < o1 + 0.3)) {
                // the entrance sits at the back of the porch
                const dx = -s0.n[0] * sp.d;
                const dz = -s0.n[1] * sp.d;
                dr.rec.x += dx;
                dr.rec.z += dz;
                if (dkF === null) dr.rec.y += floor;
                dr.rec.rise = 0;
                for (const sg of dr.signs) {
                  if ((sg.up ?? 0) >= floor + sp.h - 0.1) continue;
                  sg.px += dx;
                  sg.pz += dz;
                  if (dkF === null) sg.py += floor;
                }
              }
            }
            ops = ops.filter(([o0, o1]) => o1 - o0 > 0.4).sort((x, y) => x[0] - y[0]);
            if (!ops.length) continue;
            out.push([A[0], A[1], B[0], B[1], sp.d, sp.h, fl, ARCH[sp.arch ?? 'flat'], T, ...ops.flat()].map((v) => +v.toFixed(3)));
            nP++;
          }
        }
        if (out.length) b.porches = out;
        report.push(`  porch: ${b.name}: ${out.length} carved, ${out.reduce((a, o) => a + (o.length - 9) / 3, 0)} openings`);
      }
      log(`porches: ${nP} carved from photos (data/porches.json)`);
      for (const e of porchFile) if (!e.hits) log(`  porches.json: nothing matches ${e.re.source}`);
    }
    // the little paths from those doors to Locust Walk: paved ground, and no curb where they meet it
    for (const dp of doorPaths) {
      for (const pc of bufferPolylinePieces([dp.a, dp.b], dp.half)) stampGround(dp.kind === 'brick' ? GROUND.brick : GROUND.path, pc);
      for (const ch of chunks.values())
        for (const w of ch.walks) {
          if (w.style !== 1 && w.style !== 3) continue;
          for (let i = 1; i < w.pts.length; i++) {
            const a = w.pts[i - 1]!;
            const b = w.pts[i]!;
            const q = closestOnSegment(dp.b, a, b);
            if (Math.hypot(q[0] - dp.b[0], q[1] - dp.b[1]) > 0.5) continue;
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
            const u = w.u[i - 1]! + Math.hypot(q[0] - a[0], q[1] - a[1]);
            const t: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
            const side = -t[1] * (dp.a[0] - q[0]) + t[0] * (dp.a[1] - q[1]) > 0 ? 1 : -1;
            (w.curbOff ??= []).push([side, u - dp.half - 0.3, u + dp.half + 0.3]);
          }
        }
    }
    log(`door paths to Locust Walk: ${doorPaths.length}`);
  }

  // ---- road markings: zebra crosswalks on crossing ways, centre lines and lane dashes
  const pushQuad = (a: Pt, b: Pt, half: number, kind: number) => {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l = Math.hypot(dx, dz) || 1;
    const nx = (-dz / l) * half;
    const nz = (dx / l) * half;
    const m: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    chunks.get(chunkKey(...chunkOf(m)))?.marks.push({ q: [a[0] + nx, a[1] + nz, b[0] + nx, b[1] + nz, b[0] - nx, b[1] - nz, a[0] - nx, a[1] - nz], kind });
  };
  let nMk = 0;
  for (const l of osm.lines) {
    if (l.tags.footway !== 'crossing' && l.tags.highway !== 'crossing') continue;
    // stripes run along the road: bars 0.45 m wide laid across the crossing way, spaced evenly over
    // each stretch of asphalt (or trolley track) so the first and last sit 0.3 m off the curbs.
    // (Sampling every 0.9 m from the way's start left up to a metre of bare asphalt at one end.)
    const st = 0.1;
    const sp = samplePolyline(l.pts, st, st / 2);
    const on = sp.map((q) => {
      const t = layerAt(q.p);
      return t === GROUND.road || t === GROUND.rail;
    });
    for (let i = 0; i < sp.length; i++) {
      if (!on[i]) continue;
      let j = i;
      while (j + 1 < sp.length && on[j + 1]) j++;
      // in sample units: the run spans [i - 0.5, j + 0.5]
      const lo = i - 0.5;
      const span = j - i + 1;
      const inset = (0.3 + 0.225) / st;
      const room = span - 2 * inset;
      const n = room < 0 ? (span * st > 0.6 ? 1 : 0) : Math.round((room * st) / 0.9) + 1;
      for (let k = 0; k < n; k++) {
        const f = n === 1 ? lo + span / 2 : lo + inset + (room * k) / (n - 1);
        const k0 = Math.max(i, Math.min(j, Math.floor(f)));
        const k1 = Math.min(j, k0 + 1);
        const w = Math.max(0, Math.min(1, f - k0));
        const p: Pt = [sp[k0]!.p[0] * (1 - w) + sp[k1]!.p[0] * w, sp[k0]!.p[1] * (1 - w) + sp[k1]!.p[1] * w];
        const dir = sp[Math.round(Math.max(i, Math.min(j, f)))]!.dir;
        const ux = Math.cos(dir);
        const uz = Math.sin(dir);
        pushQuad([p[0] - ux * 0.225, p[1] - uz * 0.225], [p[0] + ux * 0.225, p[1] + uz * 0.225], 1.6, MARK.white);
        nMk++;
      }
      i = j;
    }
  }
  for (const r of roadLines) {
    if (!SIDEWALK_ROADS.has(r.cls) || r.half < 3.2) continue;
    const tags = osm.lines.find((l) => l.pts === r.pts)?.tags ?? {};
    const oneway = tags.oneway === 'yes';
    const lanes = parseInt(tags.lanes ?? '', 10) || (oneway ? 2 : 2);
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1]!;
      const b = r.pts[i]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 6) continue;
      const ux = (b[0] - a[0]) / len;
      const uz = (b[1] - a[1]) / len;
      // stay clear of intersections
      const s0 = 9;
      const s1 = len - 9;
      if (s1 <= s0) continue;
      const P = (s: number, off: number): Pt => [a[0] + ux * s - uz * off, a[1] + uz * s + ux * off];
      if (!oneway) {
        for (const off of [-0.09, 0.09]) pushQuad(P(s0, off), P(s1, off), 0.055, MARK.yellow);
        nMk++;
      } else if (lanes >= 2) {
        const lw = (r.half * 2) / lanes;
        for (let k = 1; k < lanes; k++) {
          const off = -r.half + k * lw;
          for (let s = s0; s + 3 < s1; s += 12) pushQuad(P(s, off), P(s + 3, off), 0.06, MARK.white);
        }
        nMk++;
      }
    }
  }
  log(`road markings: ${nMk} pieces`);
} else {
  // No OSM: sparse trees on open ground so the world isn't a parking lot.
  for (let k = 0; k < 9000; k++) {
    const p: Pt = [bufferBox.minX + R() * (bufferBox.maxX - bufferBox.minX), bufferBox.minZ + R() * (bufferBox.maxZ - bufferBox.minZ)];
    if (!inPlayable(p) || bGrid.hit(p, 4)) continue;
    if (tryTree(p)) propCounts.parkTrees++;
  }
}
log(`props: ${Object.entries(propCounts).map(([k, v]) => `${k}=${v}`).join(', ')}`);

function offsetPolyline(pts: Pt[], d: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(pts.length - 1, i + 1)]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l = Math.hypot(dx, dz) || 1;
    out.push([pts[i]![0] - (dz / l) * d, pts[i]![1] + (dx / l) * d]);
  }
  return out;
}

let spawn = P.toXZ(placementsCfg.spawn.lat, placementsCfg.spawn.lon) as Pt;
for (let k = 0; k < 40 && bGrid.hit(spawn, 1); k++) spawn = [spawn[0], spawn[1] - 2];
let spawnHeading = (placementsCfg.spawn.headingDeg * Math.PI) / 180;
// Locust Walk's bearing at the compass: squares the compass's slab to the walk, and (spawn.at =
// "compass") puts you on the compass looking down Locust toward the sunset (the way nearest
// spawn.toward, degrees)
{
  const cp = placements.find((q) => q.kind === 'compass');
  if (cp) {
    let best: { d: number; brg: number } | null = null;
    for (const pl of pathLines) {
      if (!/^Locust Walk$/i.test(pl.name ?? '')) continue;
      for (let i = 1; i < pl.pts.length; i++) {
        const a2 = pl.pts[i - 1]!;
        const b2 = pl.pts[i]!;
        const d = distToSeg([cp.x, cp.z], a2, b2);
        if (!best || d < best.d) best = { d, brg: ((Math.atan2(b2[0] - a2[0], -(b2[1] - a2[1])) * 180) / Math.PI + 360) % 360 };
      }
    }
    if (best && best.d < 15) {
      cp.label = String(+best.brg.toFixed(1));
      const at = (placementsCfg.spawn as { at?: string; toward?: number }).at;
      if (at === 'compass') {
        const want = (placementsCfg.spawn as { toward?: number }).toward ?? 270;
        const diff = (a2: number) => Math.abs(((a2 - want + 540) % 360) - 180);
        const brg = diff(best.brg) <= diff(best.brg + 180) ? best.brg : (best.brg + 180) % 360;
        spawn = [cp.x, cp.z];
        spawnHeading = (brg * Math.PI) / 180;
        log(`spawn: on the compass, looking down Locust Walk at ${brg.toFixed(0)}°`);
      }
    }
  }
}
const spawnInfo = { x: spawn[0], z: spawn[1], heading: spawnHeading };

// ---------------------------------------------------------------- traffic
// The street network for cars (OSM roads, their one-ways and lane counts), where the signals and
// stop signs are (OSM), the walking network for people (OSM paths, sidewalks, crossings, plus a
// line down each street sidewalk), and parked cars along the curbs (OSM parking tags; untagged
// side streets get both sides, arterials none) and in the surface lots.
var trafficInfo: { url: string; bytes: number } | undefined;
let trafficGz: Buffer | undefined;
if (osm) {
  const keyOf = (p: Pt) => `${Math.round(p[0] * 10)},${Math.round(p[1] * 10)}`;
  const roads = roadLines.filter((r) => CAR_ROADS.has(r.cls) && r.pts.some((p) => inBuffer(p)));
  // graph nodes: polyline ends and every vertex two roads share
  const uses = new Map<string, number>();
  for (const r of roads) r.pts.forEach((p, i) => uses.set(keyOf(p), (uses.get(keyOf(p)) ?? 0) + (i === 0 || i === r.pts.length - 1 ? 2 : 1)));
  const nodeIx = new Map<string, number>();
  const nodes: { p: Pt; deg: number; sig: number; stop: number }[] = [];
  const node = (p: Pt) => {
    const k = keyOf(p);
    let i = nodeIx.get(k);
    if (i === undefined) {
      i = nodes.length;
      nodeIx.set(k, i);
      nodes.push({ p, deg: 0, sig: 0, stop: 0 });
    }
    return i;
  };
  const edges: { a: number; b: number; pts: Pt[]; cls: string; ow: number; lanes: number; half: number; park: [boolean, boolean] }[] = [];
  for (const r of roads) {
    let start = 0;
    for (let i = 1; i < r.pts.length; i++) {
      if (i < r.pts.length - 1 && (uses.get(keyOf(r.pts[i]!)) ?? 0) < 2) continue;
      const pts = r.pts.slice(start, i + 1);
      const a = node(pts[0]!);
      const b = node(pts[pts.length - 1]!);
      if (a !== b) {
        edges.push({ a, b, pts, cls: r.cls, ow: r.ow, lanes: r.lanes, half: r.half, park: r.park });
        nodes[a]!.deg++;
        nodes[b]!.deg++;
      }
      start = i;
    }
  }
  // signals: OSM signal nodes, clustered, on the nearest junction within 25 m
  const sigPts = osm.points.filter((q) => q.tags.highway === 'traffic_signals' || q.tags.crossing === 'traffic_signals').map((q) => q.p);
  const junctions = nodes.map((n, i) => ({ n, i })).filter((o) => o.n.deg >= 3);
  let nSig = 0;
  for (const sp of sigPts) {
    let best = -1;
    let bd = 25;
    for (const o of junctions) {
      const d = Math.hypot(o.n.p[0] - sp[0], o.n.p[1] - sp[1]);
      if (d < bd) {
        bd = d;
        best = o.i;
      }
    }
    if (best >= 0 && !nodes[best]!.sig) {
      nodes[best]!.sig = 1;
      nSig++;
    }
  }
  // stop signs. OSM puts most on the approach (a vertex of the street just before the junction,
  // tagged with the direction it faces): only that street stops there. One on the junction itself,
  // or tagged stop=all, is an all-way stop.
  const edgeStop = new Array<number>(edges.length).fill(0);
  let nAll = 0;
  let nApproach = 0;
  for (const q of osm.points) {
    if (q.tags.highway !== 'stop' || !inBuffer(q.p)) continue;
    let jb = -1;
    let jd = 15;
    for (const o of junctions) {
      const d = Math.hypot(o.n.p[0] - q.p[0], o.n.p[1] - q.p[1]);
      if (d < jd) {
        jd = d;
        jb = o.i;
      }
    }
    if (q.tags.stop === 'all' || (jb >= 0 && jd < 2)) {
      if (jb >= 0 && !nodes[jb]!.sig && !nodes[jb]!.stop) {
        nodes[jb]!.stop = 1;
        nAll++;
      }
      continue;
    }
    let eb = -1;
    let ed = 3;
    edges.forEach((e, i) => {
      for (const p of e.pts) {
        const d = Math.hypot(p[0] - q.p[0], p[1] - q.p[1]);
        if (d < ed) {
          ed = d;
          eb = i;
        }
      }
    });
    if (eb < 0) continue;
    const e = edges[eb]!;
    const ja = nodes[e.a]!.deg >= 3;
    const jbb = nodes[e.b]!.deg >= 3;
    const dA = Math.hypot(nodes[e.a]!.p[0] - q.p[0], nodes[e.a]!.p[1] - q.p[1]);
    const dB = Math.hypot(nodes[e.b]!.p[0] - q.p[0], nodes[e.b]!.p[1] - q.p[1]);
    if (!ja && !jbb) continue;
    const toB = jbb && (!ja || dB <= dA);
    if ((toB ? dB : dA) > 40 || nodes[toB ? e.b : e.a]!.sig) continue;
    edgeStop[eb] = edgeStop[eb]! | (toB ? 1 : 2);
    nApproach++;
  }
  log(`stop signs: ${nAll} all-way junctions, ${nApproach} single approaches`);
  // walking network: paths, walks, bridge decks, sidewalks, crossings, and a line down each street sidewalk
  const walkNet: { pts: Pt[]; half: number; locust?: boolean }[] = [];
  for (const pl of pathLines) walkNet.push({ pts: pl.pts, half: pl.half, locust: /Locust Walk/i.test(pl.name ?? '') });
  for (const l of sidewalkLines) walkNet.push({ pts: l, half: 1.2 });
  for (const l of crossLines) walkNet.push({ pts: l, half: 1.2 });
  const offsetLine = (pts: Pt[], d: number): Pt[] =>
    pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[Math.min(pts.length - 1, i + 1)]!;
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [p[0] - ((b[1] - a[1]) / l) * d, p[1] + ((b[0] - a[0]) / l) * d];
    });
  for (const r of roads) if (SIDEWALK_ROADS.has(r.cls)) for (const sd of [-1, 1]) walkNet.push({ pts: offsetLine(r.pts, sd * (r.half + 1.5)), half: 1.2 });
  // parked cars along the curbs, every 6.3 m, not near junctions, crossings or hydrants
  const crossPts = crossLines.flatMap((l) => l);
  /** points every `step` m along a polyline from `start`, with running length and unit direction */
  const curbSamples = (pts: Pt[], step: number, start: number) => {
    const out: { p: Pt; s: number; dir: Pt }[] = [];
    let s0 = 0;
    let next = start;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l < 1e-6) continue;
      const dir: Pt = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      while (next <= s0 + l) {
        const t = next - s0;
        out.push({ p: [a[0] + dir[0] * t, a[1] + dir[1] * t], s: next, dir });
        next += step;
      }
      s0 += l;
    }
    return out;
  };
  const hydrants: Pt[] = [];
  for (const ch of chunks.values()) for (const q of ch.props) if (q.kind === PROP.hydrant) hydrants.push([q.x, q.z]);
  const PR = rng(4242);
  let nPark = 0;
  const parkAt = (p: Pt, h: number) => {
    if (!inBuffer(p) || bGrid.hit(p, 1.5)) return;
    const ch = chunks.get(chunkKey(...chunkOf(p)));
    if (!ch) return;
    (ch.parked ??= []).push(+p[0].toFixed(2), +p[1].toFixed(2), +h.toFixed(3));
    nPark++;
  };
  for (const e of edges) {
    const len = e.pts.slice(1).reduce((acc, q, i) => acc + Math.hypot(q[0] - e.pts[i]![0], q[1] - e.pts[i]![1]), 0);
    if (len < 20) continue;
    for (const [si, sd] of [[0, -1], [1, 1]] as const) {
      if (!e.park[si]) continue;
      for (const sm of curbSamples(e.pts, 6.3, 12)) {
        if (sm.s > len - 12 || PR() > 0.78) continue;
        const dir = sm.dir;
        const n: Pt = [-dir[1] * sd, dir[0] * sd];
        const p: Pt = [sm.p[0] + n[0] * (e.half - 1.15), sm.p[1] + n[1] * (e.half - 1.15)];
        if (crossPts.some((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) < 6)) continue;
        if (hydrants.some((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) < 4)) continue;
        // facing the way the near lane goes (right-hand traffic); one-ways all face their way
        const along = e.ow === -1 ? -1 : e.ow === 1 ? 1 : sd;
        parkAt(p, Math.atan2(dir[0] * along, dir[1] * along));
      }
    }
  }
  // surface lots: rows of cars nose to nose with an aisle between each pair (17 m period)
  if (osm)
    for (const a of osm.areas) {
      if (a.tags.amenity !== 'parking' || /underground|multi-storey|rooftop/.test(a.tags.parking ?? '')) continue;
      for (const poly of a.poly) {
        const r = poly[0]!;
        if (Math.abs(signedArea(r)) < 300) continue;
        let bl = 0;
        let ang = 0;
        for (let i = 0; i < r.length; i++) {
          const q0 = r[i]!;
          const q1 = r[(i + 1) % r.length]!;
          const l = Math.hypot(q1[0] - q0[0], q1[1] - q0[1]);
          if (l > bl) {
            bl = l;
            ang = Math.atan2(q1[1] - q0[1], q1[0] - q0[0]);
          }
        }
        const ux: Pt = [Math.cos(ang), Math.sin(ang)];
        const vz: Pt = [-ux[1], ux[0]];
        const bb = bboxOf(poly);
        const c: Pt = [(bb.minX + bb.maxX) / 2, (bb.minZ + bb.maxZ) / 2];
        const R2 = Math.hypot(bb.maxX - bb.minX, bb.maxZ - bb.minZ) / 2;
        for (let v = -R2; v <= R2; v += 17)
          for (const [dv, face] of [[2.8, 1], [8.3, -1]] as const)
            for (let u = -R2; u <= R2; u += 2.7) {
              const p: Pt = [c[0] + ux[0] * u + vz[0] * (v + dv), c[1] + ux[1] * u + vz[1] * (v + dv)];
              const inside = (q: Pt) => pointInPoly(q, poly);
              if (!inside(p) || !inside([p[0] + vz[0] * 2.6, p[1] + vz[1] * 2.6]) || !inside([p[0] - vz[0] * 2.6, p[1] - vz[1] * 2.6]) || PR() > 0.62) continue;
              parkAt(p, Math.atan2(vz[0] * face, vz[1] * face));
            }
      }
    }
  const r1 = (v: number) => Math.round(v * 10) / 10;
  // e-scooters, parked where people leave them: at the bike racks OSM maps (filled to about half
  // their tagged capacity; one or two where it gives none). Not at the Indego docks (those hold
  // Indego's own bikes). Each rack's scooters stand side by side, 0.75 m apart, square to the
  // nearest path or street, all facing the same way.
  const BR = rng(9090);
  const bikes: number[] = [];
  const rowDir = (p: Pt): Pt => {
    let best = 15;
    let dir: Pt = [1, 0];
    const lines = [...walkNet.map((w) => w.pts), ...roads.map((r) => r.pts)];
    for (const pts of lines)
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!;
        const b = pts[i]!;
        if (Math.abs(a[0] - p[0]) > 60 && Math.abs(b[0] - p[0]) > 60) continue;
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
        const d = Math.hypot(a[0] + dx * t - p[0], a[1] + dz * t - p[1]);
        if (d < best) {
          best = d;
          const l = Math.sqrt(l2);
          dir = [dx / l, dz / l];
        }
      }
    return dir;
  };
  let nRacks = 0;
  let nDocks = 0;
  const rackPts: { p: Pt; cap: number; dock: boolean }[] = [];
  for (const q of osm.points)
    if (q.tags.amenity === 'bicycle_parking') rackPts.push({ p: q.p, cap: parseInt(q.tags.capacity ?? '', 10) || 0, dock: false });
  for (const a of osm.areas)
    if (a.tags.amenity === 'bicycle_parking') {
      const bb = bboxOf(a.poly[0]!);
      rackPts.push({ p: [(bb.minX + bb.maxX) / 2, (bb.minZ + bb.maxZ) / 2], cap: parseInt(a.tags.capacity ?? '', 10) || 0, dock: false });
    }
  for (const r of rackPts) {
    if (!inBuffer(r.p)) continue;
    const n = r.cap ? Math.min(r.dock ? 14 : 10, Math.round(r.cap * (0.3 + BR() * 0.45))) : 1 + Math.floor(BR() * 2);
    if (!n) continue;
    const d = rowDir(r.p);
    const face = BR() < 0.5 ? 1 : -1;
    const h = Math.atan2(-d[1] * face, d[0] * face);
    let placed = 0;
    for (let i = 0; i < n; i++) {
      const u = (i - (n - 1) / 2) * 0.75;
      const p: Pt = [r.p[0] + d[0] * u, r.p[1] + d[1] * u];
      if (bGrid.hit(p, 0.6)) continue;
      bikes.push(r1(p[0]), r1(p[1]), +h.toFixed(3), Math.floor(BR() * 7));
      placed++;
    }
    if (placed) r.dock ? nDocks++ : nRacks++;
  }
  log(`scooters: ${bikes.length / 4} at ${nRacks} racks`);
  const traffic = {
    bikes,
    nodes: nodes.map((n) => [r1(n.p[0]), r1(n.p[1]), n.sig, n.stop]),
    edges: edges.map((e, i) => ({ a: e.a, b: e.b, p: e.pts.flatMap((q) => [r1(q[0]), r1(q[1])]), c: e.cls, o: e.ow, l: e.lanes, h: r1(e.half), k: [e.park[0] ? 1 : 0, e.park[1] ? 1 : 0], s: edgeStop[i] })),
    walks: walkNet.filter((w) => w.pts.length > 1 && w.pts.some((q) => inBuffer(q))).map((w) => ({ p: w.pts.flatMap((q) => [r1(q[0]), r1(q[1])]), h: r1(w.half), ...(w.locust ? { L: 1 } : {}) })),
  };
  trafficGz = gzipSync(Buffer.from(JSON.stringify(traffic)), { level: 9 });
  trafficInfo = { url: 'data/traffic.json.gz', bytes: trafficGz.length };
  log(`traffic: ${nodes.length} junction/end nodes, ${edges.length} street pieces, ${nSig} signals, ${nodes.filter((n) => n.stop).length} stop signs, ${traffic.walks.length} walking lines, ${nPark} parked cars`);
}

// ---------------------------------------------------------------- cuts: clear what the map put there
// (stairs from OSM steps, generated doors) where a cut is marked `clear`: the hero draws its own
{
  const cuts = existsSync(join(ROOT, 'data', 'cuts.json')) ? readJson<{ cuts: { poly: Pt[]; clear?: boolean }[] }>('data/cuts.json').cuts.filter((c) => c.clear) : [];
  let nS = 0;
  let nD = 0;
  const inCut = (p: Pt) => cuts.some((c) => pointInRing(p, c.poly));
  for (const ch of chunks.values()) {
    const s0 = ch.stairs.length;
    ch.stairs = ch.stairs.filter((st) => !st.pts.some((p) => inCut(p as Pt)));
    nS += s0 - ch.stairs.length;
    const d0 = ch.doors.length;
    ch.doors = ch.doors.filter((d) => !inCut([d.x, d.z]));
    nD += d0 - ch.doors.length;
  }
  if (cuts.length) log(`cuts: cleared ${nS} stairs, ${nD} doors`);
}

// ---------------------------------------------------------------- encode

function encodeExtras(ch: ChunkBuild) {
  const blStart: number[] = [0];
  const blXZ: number[] = [];
  const blKind: number[] = [];
  const blH: number[] = [];
  for (const b of ch.barriers) {
    for (const [x, z] of b.pts) blXZ.push(x, z);
    blStart.push(blXZ.length / 2);
    blKind.push(b.kind);
    blH.push(b.h);
  }
  const stStart: number[] = [0];
  const stXZ: number[] = [];
  const stInfo: number[] = []; // y0, rise, half, rail
  for (const st of ch.stairs) {
    for (const [x, z] of st.pts) stXZ.push(x, z);
    stStart.push(stXZ.length / 2);
    stInfo.push(st.y0, st.rise, st.half, st.rail);
  }
  const mkQ: number[] = [];
  const mkKind: number[] = [];
  for (const m of ch.marks) {
    mkQ.push(...m.q);
    mkKind.push(m.kind);
  }
  const dr: number[] = [];
  for (const d of ch.doors) dr.push(d.x, d.z, d.a, d.w, d.y, d.style, d.h, d.rise, d.sw ?? 0);
  return {
    dr: new Float32Array(dr),
    pk: new Float32Array(ch.parked ?? []),
    bl_start: new Uint32Array(blStart),
    bl_xz: new Float32Array(blXZ),
    bl_kind: new Uint8Array(blKind),
    bl_h: new Float32Array(blH),
    st_start: new Uint32Array(stStart),
    st_xz: new Float32Array(stXZ),
    st_info: new Float32Array(stInfo),
    mk_q: new Float32Array(mkQ),
    mk_kind: new Uint8Array(mkKind),
  };
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'chunks'), { recursive: true });

const manifestChunks: ManifestChunk[] = [];
const heroes: HeroBuilding[] = [];
let totalBytes = 0;

for (const ch of chunks.values()) {
  const key = chunkKey(ch.i, ch.j);
  const meta: ChunkMeta = { key, i: ch.i, j: ch.j, buildings: [] };
  // buildings -> parts -> rings -> verts
  const partBuilding: number[] = [];
  const partRingStart: number[] = [0];
  const ringVertStart: number[] = [0];
  const verts: number[] = [];
  const pHeight: number[] = [];
  const pMin: number[] = [];
  const pFloor: number[] = [];
  const pPreset: number[] = [];
  const pFlags: number[] = [];
  const pRoof: number[] = [];
  const pRoofH: number[] = [];
  const pTint: number[] = [];
  const pMix: number[] = [];
  const pFac: number[] = [];
  let ringCount = 0;
  ch.buildings.forEach((b, bi) => {
    meta.buildings.push({ id: b.id, ...(b.name ? { name: b.name } : {}), ...(b.hero ? { hero: b.hero } : {}), ...(b.porches ? { porch: b.porches } : {}), ...(b.roofs?.length ? { roofs: b.roofs } : {}) });
    if (b.hero)
      heroes.push({ slug: b.hero, name: b.name ?? b.hero, chunk: key, index: bi, x: b.centroid[0], z: b.centroid[1], height: b.height });
    for (const part of b.parts) {
      partBuilding.push(bi);
      for (const ring of part) {
        for (const [x, z] of ring) verts.push(x, z);
        ringCount++;
        ringVertStart.push(verts.length / 2);
      }
      partRingStart.push(ringCount);
      pHeight.push(b.height);
      pMin.push(b.minHeight);
      pFloor.push(b.floorH);
      pPreset.push(presetIndex(b.preset));
      pFlags.push(b.flags);
      pRoof.push(b.roof);
      pRoofH.push(b.roofH);
      pTint.push(b.tint < 0 ? 0xffffffff : b.tint);
      pMix.push(...(b.mix ?? [255, 0, 0, 0]));
      pFac.push(b.facade ? facadeRow(b.facade.key, b.facade.spec, (b as any).facadeH ?? b.height, frontOf.get(b.id.split('~')[0]!) ?? -1) : -1);
    }
  });

  // ground: triangulate regions
  const gPos: number[] = [];
  const gType: number[] = [];
  const gIdx: number[] = [];
  if (ch.ground) {
    for (const [layer, region] of ch.ground.regions) {
      for (const poly of region) {
        const flat: number[] = [];
        const holes: number[] = [];
        poly.forEach((ring, ri) => {
          if (ri > 0) holes.push(flat.length / 2);
          for (const [x, z] of ring) flat.push(x, z);
        });
        const tris = earcut(flat, holes, 2);
        const base = gPos.length / 2;
        for (let k = 0; k < flat.length; k += 2) {
          gPos.push(flat[k]!, flat[k + 1]!);
          gType.push(layer);
        }
        // emit every triangle facing +y (three.js front face = CCW seen from above)
        for (let k = 0; k < tris.length; k += 3) {
          const a = tris[k]!, b = tris[k + 1]!, c = tris[k + 2]!;
          const ux = flat[b * 2]! - flat[a * 2]!, uz = flat[b * 2 + 1]! - flat[a * 2 + 1]!;
          const vx = flat[c * 2]! - flat[a * 2]!, vz = flat[c * 2 + 1]! - flat[a * 2 + 1]!;
          const ny = uz * vx - ux * vz; // y of (u x v)
          if (ny >= 0) gIdx.push(base + a, base + b, base + c);
          else gIdx.push(base + a, base + c, base + b);
        }
      }
    }
  }
  const prXZ: number[] = [];
  const prKind: number[] = [];
  const prScale: number[] = [];
  const prRot: number[] = [];
  for (const p of ch.props) {
    prXZ.push(p.x, p.z);
    prKind.push(p.kind);
    prScale.push(Math.min(255, Math.round(p.scale * 40)));
    prRot.push(Math.round(((((p.rot % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2)) * 255));
  }
  const wkStart: number[] = [0];
  const wkXZ: number[] = [];
  const wkU: number[] = [];
  const wkHalf: number[] = [];
  const wkStyle: number[] = [];
  const wkCoff: number[] = [];
  const wkPock: number[] = [];
  for (const [wk, w] of ch.walks.entries()) {
    for (const [sd, u0, u1] of w.curbOff ?? []) wkCoff.push(wk, sd, u0, u1);
    for (const [sd, u0, u1, dp] of w.pockets ?? []) wkPock.push(wk, sd, u0, u1, dp);
    w.pts.forEach((p, k) => {
      wkXZ.push(p[0], p[1]);
      wkU.push(w.u[k]!);
    });
    wkStart.push(wkXZ.length / 2);
    wkHalf.push(w.half);
    wkStyle.push(w.style);
  }
  if (!ch.buildings.length && !gIdx.length && !prXZ.length && !wkHalf.length) continue;

  const bytes = encodeBundle(meta, {
    bp_building: new Uint32Array(partBuilding),
    bp_ringStart: new Uint32Array(partRingStart),
    br_vertStart: new Uint32Array(ringVertStart),
    bv_xz: new Float32Array(verts),
    bp_height: new Float32Array(pHeight),
    bp_min: new Float32Array(pMin),
    bp_floor: new Float32Array(pFloor),
    bp_preset: new Uint8Array(pPreset),
    bp_flags: new Uint8Array(pFlags),
    bp_roof: new Uint8Array(pRoof),
    bp_roofH: new Float32Array(pRoofH),
    bp_tint: new Uint32Array(pTint),
    bp_mix: new Uint8Array(pMix),
    bp_fac: new Int16Array(pFac),
    g_xz: new Float32Array(gPos),
    g_type: new Uint8Array(gType),
    g_idx: new Uint32Array(gIdx),
    pr_xz: new Float32Array(prXZ),
    pr_kind: new Uint8Array(prKind),
    pr_scale: new Uint8Array(prScale),
    pr_rot: new Uint8Array(prRot),
    wk_start: new Uint32Array(wkStart),
    wk_xz: new Float32Array(wkXZ),
    wk_u: new Float32Array(wkU),
    wk_half: new Float32Array(wkHalf),
    wk_style: new Uint8Array(wkStyle),
    wk_coff: new Float32Array(wkCoff),
    ...(wkPock.length ? { wk_pock: new Float32Array(wkPock) } : {}),
    ...encodeExtras(ch),
  });
  const gz = gzipSync(bytes, { level: 9 });
  const url = `data/chunks/c_${key}.bin`;
  writeFileSync(join(ROOT, 'public', url), gz);
  totalBytes += gz.length;
  const center: Pt = [(ch.i + 0.5) * C, (ch.j + 0.5) * C];
  const nearCore =
    inPlayable(center) || ch.buildings.some((b) => !(b.flags & BFLAG.buffer)) || intersect([squarePoly({ minX: ch.i * C, minZ: ch.j * C, maxX: (ch.i + 1) * C, maxZ: (ch.j + 1) * C })], playable).length > 0;
  manifestChunks.push({ key, i: ch.i, j: ch.j, url, bytes: gz.length, buildings: ch.buildings.length, tier: nearCore ? 'core' : 'buffer' });
}

// minimap: simplified building outlines + ground regions, int16 decimeters
{
  const bRingStart: number[] = [0];
  const bXZ: number[] = [];
  const bKind: number[] = [];
  for (const b of buildings) {
    for (const part of b.parts) {
      for (const [x, z] of part[0]!) bXZ.push(Math.round(x * 10), Math.round(z * 10));
      bRingStart.push(bXZ.length / 2);
      bKind.push(b.hero ? 2 : b.flags & BFLAG.buffer ? 1 : 0);
    }
  }
  const gPolyRing: number[] = [0];
  const gRingStart: number[] = [0];
  const gXZ: number[] = [];
  const gType: number[] = [];
  let rc = 0;
  for (const ch of chunks.values()) {
    if (!ch.ground) continue;
    for (const [layer, region] of ch.ground.regions) {
      if (layer === GROUND.base) continue;
      for (const poly of region) {
        for (const ring of poly) {
          for (const [x, z] of ring) gXZ.push(Math.round(x * 10), Math.round(z * 10));
          gRingStart.push(gXZ.length / 2);
          rc++;
        }
        gPolyRing.push(rc);
        gType.push(layer);
      }
    }
  }
  const bytes = encodeBundle(
    { scale: 0.1 },
    {
      b_ringStart: new Uint32Array(bRingStart),
      b_xz: new Int16Array(bXZ),
      b_kind: new Uint8Array(bKind),
      g_polyRing: new Uint32Array(gPolyRing),
      g_ringStart: new Uint32Array(gRingStart),
      g_xz: new Int16Array(gXZ),
      g_type: new Uint8Array(gType),
    },
  );
  const gz = gzipSync(bytes, { level: 9 });
  writeFileSync(join(OUT, 'minimap.bin'), gz);
  totalBytes += gz.length;
  var minimapInfo = { url: 'data/minimap.bin', bytes: gz.length };
}

{
  const dm = new Int16Array(terrain.w * terrain.h);
  for (let i = 0; i < dm.length; i++) dm[i] = Math.max(-32000, Math.min(32000, Math.round(terrain.data[i]! * 100)));
  const gz = gzipSync(encodeBundle({ x0: terrain.x0, z0: terrain.z0, cell: terrain.cell, w: terrain.w, h: terrain.h, scale: 0.01, ref: lidar?.ref ?? 0 }, { t: dm }), { level: 9 });
  writeFileSync(join(OUT, 'terrain.bin'), gz);
  totalBytes += gz.length;
  var terrainInfo = { url: 'data/terrain.bin', bytes: gz.length, lidar: !!lidar };
}
var dipInfo: { url: string; bytes: number } | undefined;
if (dipGrid) {
  const { cm, ...meta } = dipGrid;
  const gz = gzipSync(encodeBundle({ ...meta, scale: 0.01 }, { d: cm }), { level: 9 });
  writeFileSync(join(OUT, 'dip.bin'), gz);
  totalBytes += gz.length;
  dipInfo = { url: 'data/dip.bin', bytes: gz.length };
}
if (trafficGz) {
  writeFileSync(join(OUT, 'traffic.json.gz'), trafficGz);
  totalBytes += trafficGz.length;
}

// contact shadow at the foot of every building: a 1 m map of how dark the ground is right by a
// wall (strongest at the wall, gone ~2.5 m out). The client samples it on ground, walks and grass.
{
  const pb = bboxOf([playablePoly[0]!]);
  const cell = 1;
  const x0 = Math.floor(pb.minX - 30);
  const z0 = Math.floor(pb.minZ - 30);
  const w = Math.ceil((pb.maxX + 30 - x0) / cell);
  const h = Math.ceil((pb.maxZ + 30 - z0) / cell);
  const occ = new Uint8Array(w * h);
  for (const b of buildings) {
    if (b.minHeight > 1 || derivedPart(b.id)) continue;
    for (const part of b.parts)
      for (const ring of part.slice(0, 1)) {
        let mnz = Infinity;
        let mxz = -Infinity;
        for (const p of ring) {
          mnz = Math.min(mnz, p[1]);
          mxz = Math.max(mxz, p[1]);
        }
        for (let j = Math.max(0, Math.floor((mnz - z0) / cell)); j <= Math.min(h - 1, Math.ceil((mxz - z0) / cell)); j++) {
          const z = z0 + (j + 0.5) * cell;
          const xs: number[] = [];
          for (let k = 0; k < ring.length; k++) {
            const a = ring[k]!;
            const c = ring[(k + 1) % ring.length]!;
            if (a[1] <= z !== c[1] <= z) xs.push(a[0] + ((z - a[1]) / (c[1] - a[1])) * (c[0] - a[0]));
          }
          xs.sort((a, b) => a - b);
          for (let q = 0; q + 1 < xs.length; q += 2)
            for (let i = Math.max(0, Math.ceil((xs[q]! - x0) / cell - 0.5)); i <= Math.min(w - 1, Math.floor((xs[q + 1]! - x0) / cell - 0.5)); i++) occ[j * w + i] = 1;
        }
      }
  }
  // chamfer distance (in cells) from the nearest building cell
  const INF = 1e9;
  const dist = new Float32Array(w * h).fill(INF);
  for (let i = 0; i < occ.length; i++) if (occ[i]) dist[i] = 0;
  const D1 = 1;
  const D2 = Math.SQRT2;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      let d = dist[j * w + i]!;
      if (i > 0) d = Math.min(d, dist[j * w + i - 1]! + D1);
      if (j > 0) {
        d = Math.min(d, dist[(j - 1) * w + i]! + D1);
        if (i > 0) d = Math.min(d, dist[(j - 1) * w + i - 1]! + D2);
        if (i < w - 1) d = Math.min(d, dist[(j - 1) * w + i + 1]! + D2);
      }
      dist[j * w + i] = d;
    }
  for (let j = h - 1; j >= 0; j--)
    for (let i = w - 1; i >= 0; i--) {
      let d = dist[j * w + i]!;
      if (i < w - 1) d = Math.min(d, dist[j * w + i + 1]! + D1);
      if (j < h - 1) {
        d = Math.min(d, dist[(j + 1) * w + i]! + D1);
        if (i < w - 1) d = Math.min(d, dist[(j + 1) * w + i + 1]! + D2);
        if (i > 0) d = Math.min(d, dist[(j + 1) * w + i - 1]! + D2);
      }
      dist[j * w + i] = d;
    }
  const ao = new Uint8Array(w * h);
  for (let i = 0; i < ao.length; i++) {
    const d = occ[i] ? 0 : Math.max(0, dist[i]! * cell - 0.5);
    ao[i] = Math.round(255 * (1 - 0.4 * Math.exp(-d / 0.9)));
  }
  const gz = gzipSync(encodeBundle({ x0, z0, cell, w, h }, { ao }), { level: 9 });
  writeFileSync(join(OUT, 'ao.bin'), gz);
  totalBytes += gz.length;
  var aoInfo = { url: 'data/ao.bin', bytes: gz.length };
  log(`contact shadows: ${w}x${h} @ ${cell} m, ${fmtBytes(gz.length)}`);
}

// ---------------------------------------------------------------- puddles (rain mode)
// Where water would stand on the paving: the LiDAR ground (1 m, lightly smoothed) against the
// average of the paving within 6 m of it. Only paving counts toward that average, so a walk sunk
// between lawns isn't a puddle, but a gutter below its curb, a dip in a plaza or a sag in the road
// is. Plus a pool at each foot of the Locust Walk bridge (asked for by name; where the ramps meet the
// walk). 0..255 = how low (full at 12 cm under its surroundings); the client fills the deepest first.
var pudInfo: { url: string; bytes: number } | undefined;
if (lidar) {
  const pb = bboxOf([playablePoly[0]!]);
  const cell = 1;
  const x0 = Math.floor(pb.minX - 30);
  const z0 = Math.floor(pb.minZ - 30);
  const w = Math.ceil((pb.maxX + 30 - x0) / cell);
  const h = Math.ceil((pb.maxZ + 30 - z0) / cell);
  // the paving: ground layers that are paved, and the walk ribbons
  const paved = new Uint8Array(w * h);
  const fillPoly = (poly: Poly) => {
    let mnz = Infinity;
    let mxz = -Infinity;
    for (const p of poly[0]!) {
      mnz = Math.min(mnz, p[1]);
      mxz = Math.max(mxz, p[1]);
    }
    for (let j = Math.max(0, Math.floor((mnz - z0) / cell)); j <= Math.min(h - 1, Math.ceil((mxz - z0) / cell)); j++) {
      const z = z0 + (j + 0.5) * cell;
      const xs: number[] = [];
      for (const ring of poly)
        for (let k = 0; k < ring.length; k++) {
          const a = ring[k]!;
          const c = ring[(k + 1) % ring.length]!;
          if (a[1] <= z !== c[1] <= z) xs.push(a[0] + ((z - a[1]) / (c[1] - a[1])) * (c[0] - a[0]));
        }
      xs.sort((a, b) => a - b);
      for (let q = 0; q + 1 < xs.length; q += 2)
        for (let i = Math.max(0, Math.ceil((xs[q]! - x0) / cell - 0.5)); i <= Math.min(w - 1, Math.floor((xs[q + 1]! - x0) / cell - 0.5)); i++) paved[j * w + i] = 1;
    }
  };
  const PAVED = new Set<number>([GROUND.road, GROUND.sidewalk, GROUND.path, GROUND.brick, GROUND.parking, GROUND.setts]);
  for (const ch of chunks.values()) for (const [layer, region] of ch.ground?.regions ?? []) if (PAVED.has(layer)) for (const poly of region) fillPoly(poly);
  for (const wl of walkLines) for (const pc of bufferPolylinePieces(wl.pts, wl.half)) fillPoly(pc);
  // the ground: LiDAR where it has it, else the terrain; then a 3x3 mean to take out the noise
  const g0 = new Float32Array(w * h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const x = x0 + (i + 0.5) * cell;
      const z = z0 + (j + 0.5) * cell;
      const li = Math.floor((x - lidar.x0) / lidar.cell);
      const lj = Math.floor((z - lidar.z0) / lidar.cell);
      const v = li >= 0 && lj >= 0 && li < lidar.w && lj < lidar.h ? lidar.ground[lj * lidar.w + li]! : NaN;
      g0[j * w + i] = Number.isNaN(v) ? terrain.at(x, z) : v;
    }
  const g = new Float32Array(w * h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      let s = 0;
      let n = 0;
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const a = i + di;
          const b = j + dj;
          if (a < 0 || b < 0 || a >= w || b >= h) continue;
          s += g0[b * w + a]!;
          n++;
        }
      g[j * w + i] = s / n;
    }
  // the paving's average height within R (integral images of height x paved, and of paved)
  const R = 6;
  const W1 = w + 1;
  const SG = new Float64Array(W1 * (h + 1));
  const SM = new Float64Array(W1 * (h + 1));
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const m = paved[j * w + i]!;
      const k = (j + 1) * W1 + i + 1;
      SG[k] = (m ? g[j * w + i]! : 0) + SG[k - 1]! + SG[k - W1]! - SG[k - W1 - 1]!;
      SM[k] = m + SM[k - 1]! + SM[k - W1]! - SM[k - W1 - 1]!;
    }
  const boxSum = (S: Float64Array, i0: number, j0: number, i1: number, j1: number) => S[j1 * W1 + i1]! - S[j0 * W1 + i1]! - S[j1 * W1 + i0]! + S[j0 * W1 + i0]!;
  const p = new Uint8Array(w * h);
  let wetCells = 0;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      if (!paved[j * w + i]) continue;
      const i0 = Math.max(0, i - R);
      const j0 = Math.max(0, j - R);
      const i1 = Math.min(w, i + R + 1);
      const j1 = Math.min(h, j + R + 1);
      const m = boxSum(SM, i0, j0, i1, j1);
      if (m < 8) continue;
      const low = boxSum(SG, i0, j0, i1, j1) / m - g[j * w + i]!;
      const s = Math.max(0, Math.min(1, (low - 0.025) / 0.095));
      if (s <= 0) continue;
      p[j * w + i] = Math.round(255 * s * s * (3 - 2 * s));
      if (s > 0.5) wetCells++;
    }
  // the feet of the Locust Walk bridge: a pool just off each end of the deck
  const br = placements.find((q) => q.slug === 'locust-bridge');
  if (br) {
    const L = Number((br.label ?? '112').split('|')[0]) || 112;
    const ux = Math.cos(br.rot);
    const uz = Math.sin(br.rot);
    for (const s of [-1, 1]) {
      const cx = br.x + ux * s * (L / 2 + 2.2);
      const cz = br.z + uz * s * (L / 2 + 2.2);
      for (let dj = -6; dj <= 6; dj++)
        for (let di = -6; di <= 6; di++) {
          const i = Math.floor((cx - x0) / cell) + di;
          const j = Math.floor((cz - z0) / cell) + dj;
          if (i < 0 || j < 0 || i >= w || j >= h) continue;
          const dx = x0 + (i + 0.5) * cell - cx;
          const dz = z0 + (j + 0.5) * cell - cz;
          // an oval 5 m along the walk, 3.4 m across
          const e = Math.hypot((dx * ux + dz * uz) / 2.5, (-dx * uz + dz * ux) / 1.7);
          const v = Math.round(255 * Math.max(0, Math.min(1, (1.25 - e) / 0.5)));
          if (v > p[j * w + i]!) p[j * w + i] = v;
        }
    }
  }
  const gz = gzipSync(encodeBundle({ x0, z0, cell, w, h }, { p }), { level: 9 });
  writeFileSync(join(OUT, 'puddles.bin'), gz);
  totalBytes += gz.length;
  pudInfo = { url: 'data/puddles.bin', bytes: gz.length };
  log(`puddles: ${w}x${h} @ ${cell} m, ${((wetCells * cell * cell) / 1e4).toFixed(2)} ha of low paving (+ the bridge's feet), ${fmtBytes(gz.length)}`);
}

// distant skyline: tall buildings outside the modelled area (Center City etc.), as plain prisms
// drawn far-to-near so the client can paint them as a backdrop without a depth buffer
let skylineInfo: { url: string; bytes: number; buildings: number } | undefined;
{
  const raw = readMaybeGz(join(RAW, 'skyline.geojson'));
  if (!raw) {
    log('skyline: no data/raw/skyline.geojson (run npm run fetch:skyline), no backdrop');
    if (existsSync(join(OUT, 'skyline.bin'))) rmSync(join(OUT, 'skyline.bin'));
  }
  else {
    const fc = JSON.parse(raw) as { features: { geometry: { type: string; coordinates: any } | null; properties: Record<string, any> | null }[] };
    const cb = bboxOf([[...manifestChunks.map((c) => [c.i * C, c.j * C] as Pt), ...manifestChunks.map((c) => [(c.i + 1) * C, (c.j + 1) * C] as Pt)]]);
    const ref = lidar?.ref ?? 17.7;
    const items: { d: number; tris: number[]; nrm: number[] }[] = [];
    for (const f of fc.features) {
      if (!f.geometry) continue;
      const pr = f.properties ?? {};
      const hft = Number(pr.max_hgt ?? pr.MAX_HGT ?? pr.approx_hgt ?? 0);
      if (!(hft > 100)) continue;
      const polys: any[] = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
      for (const poly of polys) {
        const ring0 = (poly[0] as [number, number][]).map(([lon, lat]) => P.toXZ(lat, lon));
        const ring = cleanRing(ring0, 2, 0.03);
        if (!ring || ring.length < 3) continue;
        const c = ringCentroid(ring);
        // already modelled (inside the chunk area)? skip
        if (c[0] > cb.minX - 40 && c[0] < cb.maxX + 40 && c[1] > cb.minZ - 40 && c[1] < cb.maxZ + 40) continue;
        const baseFt = Number(pr.base_elevation ?? pr.BASE_ELEVATION ?? NaN);
        const y0 = Number.isFinite(baseFt) ? Math.max(-20, Math.min(30, baseFt * FT - ref)) : 0;
        const y1 = y0 + hft * FT;
        const tris: number[] = [];
        const nrm: number[] = [];
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i]!;
          const b = ring[(i + 1) % ring.length]!;
          let nx = b[1] - a[1];
          let nz = -(b[0] - a[0]);
          const l = Math.hypot(nx, nz) || 1;
          nx /= l;
          nz /= l;
          if (pointInRing([(a[0] + b[0]) / 2 + nx * 0.5, (a[1] + b[1]) / 2 + nz * 0.5], ring)) {
            nx = -nx;
            nz = -nz;
          }
          // wall quad as two triangles, wound to face outward
          const e1 = [b[0] - a[0], 0, b[1] - a[1]];
          const e2 = [b[0] - a[0], y1 - y0, b[1] - a[1]];
          const cn = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
          const out = cn[0]! * nx + cn[2]! * nz > 0;
          const A = [a[0], y0, a[1]];
          const B = [b[0], y0, b[1]];
          const Bt = [b[0], y1, b[1]];
          const At = [a[0], y1, a[1]];
          const T = out ? [A, B, Bt, A, Bt, At] : [A, Bt, B, A, At, Bt];
          for (const v of T) {
            tris.push(v[0]!, v[1]!, v[2]!);
            nrm.push(nx, 0, nz);
          }
        }
        const flat = ring.flatMap((p) => [p[0], p[1]]);
        const rt = earcut(flat, undefined, 2);
        for (let k = 0; k < rt.length; k += 3) {
          const t = [rt[k]!, rt[k + 1]!, rt[k + 2]!];
          // roofs face up: in x/z with y up, a triangle faces up when it's clockwise seen from above in (x, z)
          const [p0, p1, p2] = t.map((i) => ring[i]!);
          const up = (p1![0] - p0![0]) * (p2![1] - p0![1]) - (p1![1] - p0![1]) * (p2![0] - p0![0]) < 0;
          for (const i of up ? t : [t[0]!, t[2]!, t[1]!]) {
            tris.push(ring[i]![0], y1, ring[i]![1]);
            nrm.push(0, 1, 0);
          }
        }
        items.push({ d: Math.hypot(c[0], c[1]), tris, nrm });
      }
    }
    items.sort((a, b) => b.d - a.d);
    const pos: number[] = [];
    const nr: number[] = [];
    for (const it of items) {
      pos.push(...it.tris);
      nr.push(...it.nrm);
    }
    const p16 = new Int16Array(pos.length);
    for (let i = 0; i < pos.length; i++) p16[i] = Math.max(-32767, Math.min(32767, Math.round(pos[i]! * 2)));
    const n8 = new Uint8Array(nr.length);
    for (let i = 0; i < nr.length; i++) n8[i] = Math.round(nr[i]! * 127) + 128;
    const gz = gzipSync(encodeBundle({ scale: 0.5, count: pos.length / 3 }, { p: p16, n: n8 }), { level: 9 });
    writeFileSync(join(OUT, 'skyline.bin'), gz);
    totalBytes += gz.length;
    skylineInfo = { url: 'data/skyline.bin', bytes: gz.length, buildings: items.length };
    log(`skyline: ${items.length} tall buildings outside the modelled area, ${(pos.length / 9).toFixed(0)} triangles, ${fmtBytes(gz.length)}`);
  }
}

const allPts = [...manifestChunks.map((c) => [c.i * C, c.j * C] as Pt), ...manifestChunks.map((c) => [(c.i + 1) * C, (c.j + 1) * C] as Pt)];
const bounds = bboxOf([allPts]);
const manifest: Manifest = {
  version: 1,
  builtAt: new Date().toISOString(),
  origin: { ...ORIGIN },
  chunkSize: C,
  hasOsm: !!osm,
  playable: playablePoly.map((r) => r.map(([x, z]) => [Math.round(x * 100) / 100, Math.round(z * 100) / 100] as [number, number])),
  bufferOuter: bufferOuter[0]!.map(([x, z]) => [Math.round(x * 10) / 10, Math.round(z * 10) / 10] as [number, number]),
  bounds: { minX: bounds.minX, maxX: bounds.maxX, minZ: bounds.minZ, maxZ: bounds.maxZ },
  spawn: spawnInfo,
  chunks: manifestChunks.sort((a, b) => a.i - b.i || a.j - b.j),
  heroes,
  placements,
  minimap: minimapInfo,
  terrain: terrainInfo,
  ...(dipInfo ? { dip: dipInfo } : {}),
  ...(trafficInfo ? { traffic: trafficInfo } : {}),
  ao: aoInfo,
  ...(pudInfo ? { puddles: pudInfo } : {}),
  ...(quad ? { quad: quad.data } : {}),
  ...(skylineInfo ? { skyline: skylineInfo } : {}),
  signs: signs.map((g) => ({ ...g, px: Math.round(g.px * 100) / 100, pz: Math.round(g.pz * 100) / 100, py: Math.round(g.py * 100) / 100 })),
  facades: { width: FAC_W, rows: facadeRows.length, data: facadeRows.flat().map((v) => Math.round(v * 1000) / 1000), keys: facadeKeys },
  attribution: [
    '© OpenStreetMap contributors (ODbL)',
    'Building footprints and heights: City of Philadelphia (OpenDataPhilly)',
    ...(lidar ? ['Elevation: City of Philadelphia 2022 LiDAR (PASDA)'] : []),
  ],
};
// a fingerprint of everything the game loads, so a new build gets new URLs (?v=...) and browsers /
// Cloudflare can't keep serving old chunks under the same names (see src/world/loader.ts)
{
  const h = createHash('sha1');
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  for (const f of walk(OUT).filter((f) => !/manifest\.json$|LICENSE/.test(f)).sort()) h.update(f.slice(OUT.length)).update(readFileSync(f));
  h.update(JSON.stringify({ ...manifest, builtAt: '' }));
  (manifest as Manifest & { build?: string }).build = h.digest('hex').slice(0, 12);
}
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest));
writeFileSync(
  join(OUT, 'LICENSE-DATA.md'),
  `# Data license\n\nThe files in this folder are a derived database built from:\n\n- OpenStreetMap data, © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0: https://opendatacommons.org/licenses/odbl/1-0/\n- City of Philadelphia Building Footprints (OpenDataPhilly), used under the City of Philadelphia open data license.\n\nTo the extent these files are a derivative database of OpenStreetMap, they are made available under the ODbL 1.0.\n`,
);
log(`chunks: ${manifestChunks.length} (${manifestChunks.filter((c) => c.tier === 'core').length} core), total ${fmtBytes(totalBytes)} gzipped; polygon-clipping fallbacks: ${clipFailureCount()}`);
writeFileSync(join(ROOT, 'data', 'build-report.txt'), report.join('\n') + '\n');
