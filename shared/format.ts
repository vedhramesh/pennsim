// "Bundle" codec: a tiny container of named typed arrays + a JSON header.
// Used for chunk files and the minimap file. One encoder (Node), one decoder (browser),
// same code, so the two sides can't drift.
//
// Layout (little-endian):
//   u32 magic 'PSB1'
//   u32 headerByteLength
//   header JSON (utf-8), zero-padded to a 4-byte boundary
//   array data, each array starting on a 4-byte boundary
//
// Files on disk are usually gzipped; decodeBundle() sniffs the gzip magic itself,
// so it doesn't matter whether the web server already decompressed them.

export type DType = 'f32' | 'u32' | 'i32' | 'u16' | 'i16' | 'u8';

export type TypedArray = Float32Array | Uint32Array | Int32Array | Uint16Array | Int16Array | Uint8Array;

const CTORS = {
  f32: Float32Array,
  u32: Uint32Array,
  i32: Int32Array,
  u16: Uint16Array,
  i16: Int16Array,
  u8: Uint8Array,
} as const;

function dtypeOf(a: TypedArray): DType {
  if (a instanceof Float32Array) return 'f32';
  if (a instanceof Uint32Array) return 'u32';
  if (a instanceof Int32Array) return 'i32';
  if (a instanceof Uint16Array) return 'u16';
  if (a instanceof Int16Array) return 'i16';
  return 'u8';
}

const MAGIC = 0x31425350; // 'PSB1'

interface Header<M> {
  v: 1;
  meta: M;
  arrays: Record<string, [DType, number, number]>; // dtype, byteOffset (from data start), length
}

export interface Bundle<M = unknown> {
  meta: M;
  arrays: Record<string, TypedArray>;
}

export function encodeBundle<M>(meta: M, arrays: Record<string, TypedArray>): Uint8Array {
  const index: Header<M>['arrays'] = {};
  let offset = 0;
  for (const [name, a] of Object.entries(arrays)) {
    index[name] = [dtypeOf(a), offset, a.length];
    offset += Math.ceil(a.byteLength / 4) * 4;
  }
  const header: Header<M> = { v: 1, meta, arrays: index };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const headerPadded = Math.ceil(headerBytes.length / 4) * 4;
  const out = new Uint8Array(8 + headerPadded + offset);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, headerBytes.length, true);
  out.set(headerBytes, 8);
  const dataStart = 8 + headerPadded;
  for (const [name, a] of Object.entries(arrays)) {
    const [, off] = index[name]!;
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), dataStart + off);
  }
  return out;
}

/** Decodes an (already decompressed) bundle. Arrays are views into `bytes` when aligned. */
export function decodeBundle<M = unknown>(bytes: Uint8Array): Bundle<M> {
  const dv = new DataView(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error('Not a PSB1 bundle');
  const hl = dv.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + hl))) as Header<M>;
  const dataStart = 8 + Math.ceil(hl / 4) * 4;
  const arrays: Record<string, TypedArray> = {};
  for (const [name, [dt, off, len]] of Object.entries(header.arrays)) {
    const Ctor = CTORS[dt];
    const byteOff = bytes.byteOffset + dataStart + off;
    if (byteOff % Ctor.BYTES_PER_ELEMENT === 0) {
      arrays[name] = new Ctor(bytes.buffer as ArrayBuffer, byteOff, len);
    } else {
      const copy = bytes.slice(dataStart + off, dataStart + off + len * Ctor.BYTES_PER_ELEMENT);
      arrays[name] = new Ctor(copy.buffer, 0, len);
    }
  }
  return { meta: header.meta, arrays };
}

export const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

// ---------- Shared enums / schema ----------

/** Building material presets. Order matters (indexes baked into data + shaders). */
export const PRESETS = ['collegiate', 'furness', 'concrete', 'glass', 'rowhouse', 'generic', 'stone'] as const;
export type PresetName = (typeof PRESETS)[number];
export const presetIndex = (p: PresetName) => PRESETS.indexOf(p);

export const ROOF = { flat: 0, none: 1, hero: 2 } as const;

export const BFLAG = {
  buffer: 1, // outside playable area, low detail
  hero: 2, // geometry replaced by a hero builder; footprint still used for collision
  skywalk: 4, // floating slab (minHeight > 0)
  noWindows: 8,
  /** has a real roof (data/roofs.json): no parapet, the roof is drawn from meta.roofs */
  customRoof: 16,
} as const;

/** Ground layer ids. Mutually exclusive after preprocessing (coplanar, no z-fighting). */
export const GROUND = {
  base: 0,
  grass: 1,
  water: 2,
  road: 3,
  sidewalk: 4,
  path: 5, // footpaths, plazas
  brick: 6, // Locust Walk & friends
  parking: 7,
  pitch: 8, // sports fields
  rail: 9,
  mulch: 10, // the planted beds either side of Locust Walk
  setts: 11, // granite setts: the strip along the curb that the street trees stand in
  pit: 12, // the bare soil round a street tree, in the setts
} as const;
export const GROUND_PRIORITY: number[] = [
  GROUND.water,
  GROUND.road,
  GROUND.rail,
  GROUND.brick,
  GROUND.path,
  GROUND.pit,
  GROUND.setts,
  GROUND.sidewalk,
  GROUND.parking,
  GROUND.pitch,
  GROUND.mulch,
  GROUND.grass,
];

export const PROP = {
  tree: 0,
  treeTall: 1,
  lamp: 2,
  bench: 3,
  conifer: 4,
  bin: 5,
  bikeRack: 6,
  bollard: 7,
  hydrant: 8,
  bluePhone: 9,
  picnic: 10,
  bikeShare: 11,
  flagpole: 12,
  fountain: 13,
  avenue: 14, // Locust Walk's tall trees (from LiDAR): clear trunk, high crown; scale = height / 20 m
  benchFlat: 15, // backless slatted bench (the Quad's walks)
  smallTree: 16, // a small multi-stemmed tree (the Quad's beds); scale = height / 6 m
} as const;
export const BARRIER = { fence: 0, wall: 1, hedge: 2, guardRail: 3, lowRail: 4 } as const;
export const MARK = { white: 0, yellow: 1 } as const;

export interface ChunkMeta {
  key: string;
  i: number;
  j: number;
  /** One entry per building (parts index into this) */
  buildings: {
    id: string;
    name?: string;
    hero?: string;
    /** carved porches: [Ax, Az, Bx, Bz, depth, ceiling, floor, arch, front thickness, (from, to, top)...] */
    porch?: number[][];
    /** real roofs: [1 wing, ax, az, bx, bz, halfWidth, eave, ridge, bands, endA, endB, pierA, pierB, brick 0xRRGGBB or -1] or [2 drum, cx, cz, r, eave, rCrown, crown, rCentre, centre, bands] or [3 drum, cx, cz, r, eave, rail, rCentre, centre, n, r0, y0, ...] (src/world/roofs.ts) */
    roofs?: number[][];
  }[];
}

export interface ManifestChunk {
  key: string;
  i: number;
  j: number;
  url: string;
  bytes: number;
  buildings: number;
  tier: 'core' | 'buffer';
}

export interface Placement {
  slug: string;
  kind: string;
  x: number;
  z: number;
  /** radians, rotation about Y (0 = facing +z) */
  rot: number;
  label?: string;
  /** optional polygon (game x,z), e.g. a stadium's field */
  poly?: [number, number][];
  /** optional height profile (m, every 2 m along the length), e.g. a LiDAR bridge deck */
  profile?: number[];
  /** optional openings along it, as [from, to, side] (m along its length from the middle; side -1 / 1), e.g. a bridge's railing at a door */
  gaps?: number[];
}

export interface HeroBuilding {
  slug: string;
  name: string;
  chunk: string;
  /** building index within chunk */
  index: number;
  x: number;
  z: number;
  height: number;
}

export interface Manifest {
  version: number;
  builtAt: string;
  /** fingerprint of the built data: the game asks for every file with ?v=<build> */
  build?: string;
  origin: { lat: number; lon: number };
  chunkSize: number;
  hasOsm: boolean;
  /** playable area: list of rings (outer first) in game x,z */
  playable: [number, number][][];
  /** outer edge of the buffer ring */
  bufferOuter: [number, number][];
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  spawn: { x: number; z: number; heading: number };
  chunks: ManifestChunk[];
  heroes: HeroBuilding[];
  placements: Placement[];
  minimap: { url: string; bytes: number };
  /** smooth ground height grid (bundle: meta {x0,z0,cell,w,h,scale}, array t Int16) */
  terrain?: { url: string; bytes: number; lidar: boolean };
  /** how far Locust Walk and its sloping beds sit below the surrounding ground (cm, 0.5 m raster) */
  dip?: { url: string; bytes: number };
  /** streets, signals, walking lines (gzipped JSON) */
  traffic?: { url: string; bytes: number };
  /** contact-shadow map round building feet */
  ao?: { url: string; bytes: number };
  /** where water stands in the rain: low spots on paving, 0..255 on a 1 m raster (puddles.bin) */
  puddles?: { url: string; bytes: number };
  /** the Quadrangle's houses, passages and terrace (hero 'quad'; build-data + data/quad.json) */
  quad?: QuadData;
  /** distant tall buildings (Center City etc.) drawn as a backdrop */
  skyline?: { url: string; bytes: number; buildings: number };
  /** lettering from photos: position (px, pz, ground py), facing angle a, and how it looks */
  signs?: { px: number; pz: number; py: number; a: number; text: string; up: number; size: number; color: string; font?: string; spacing?: number; scales?: number[]; plate?: string; kind?: string; board?: string }[];
  /** photo facade table: rows of `width` RGBA texels (see scripts/build-data.ts facadeRow) */
  facades?: { width: number; rows: number; data: number[]; keys: string[] };
  attribution: string[];
}

/**
 * The Quadrangle, read off OSM (its named houses, the passages through them) and the LiDAR
 * (each house's eave and ridge, the Junior Balcony). Heights are world y; xz is the game's.
 */
export interface QuadData {
  houses: QuadHouse[];
  passages: QuadPassage[];
  /** the Junior Balcony: McClelland Hall's flat roof, a terrace over the Lower Quad (index into houses, balustrade gaps) */
  balcony?: { house: number; gaps: [number, number][] };
}
export interface QuadHouse {
  name: string;
  /** its share of the Quad's footprint: outer rings (x->z positive area), one per piece */
  rings: [number, number][][];
  /** per ring, per edge: -1 on the Quad's outside (street or courtyard), else the neighbouring house's index */
  nb: number[][];
  /** world y (LiDAR): eave line on the outside walls, ridge (or flat roof) */
  eave: number;
  ridge: number;
  /** 0 flat, 1 pitched to a ridge, 2 sloped all round up to a flat top */
  roof: number;
  /** 'memorial' | 'provost' for the two gate towers; top = the LiDAR's top there */
  tower?: string;
  top?: number;
}
export interface QuadPassage {
  name: string;
  /** where it crosses the outside walls (a = first along the OSM way) */
  a: [number, number];
  b: [number, number];
  w: number;
  h: number;
  tower?: string;
}

