// World constants shared by the data scripts and the game.
// Anything here that changes moves the whole world, so change it deliberately.

export interface BBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/**
 * Fixed world origin (ENU frame, 1 unit = 1 m).
 * FROZEN 2026-11-30: area centroid of College Hall's city footprint (BIN 1385695).
 * Never compute this from data at build time, or every refetch shifts the world.
 */
export const ORIGIN = { lat: 39.9514616, lon: -75.1937296 } as const;

/**
 * Rough playable box from the spec. The real boundary is a polygon snapped to
 * street centerlines in the build step:
 *   N = Chestnut St, W = 40th St, E = Schuylkill River,
 *   S = Spruce St from 40th east to where University Ave / Civic Center Blvd take over.
 */
export const PLAYABLE_BBOX: BBox = {
  south: 39.946,
  west: -75.203,
  north: 39.956,
  east: -75.183,
};

/** Low-detail, non-enterable ring outside the playable edge. */
export const BUFFER_RING_M = 150;

/** Extra slack fetched beyond the buffer ring so boundary snapping never runs out of data. */
export const FETCH_EXTRA_M = 250;

export const CHUNK_SIZE_M = 200;

const M_PER_DEG_LAT = 111_320;

export function expandBBox(b: BBox, meters: number): BBox {
  const midLat = ((b.south + b.north) / 2) * (Math.PI / 180);
  const dLat = meters / M_PER_DEG_LAT;
  const dLon = meters / (M_PER_DEG_LAT * Math.cos(midLat));
  return {
    south: b.south - dLat,
    west: b.west - dLon,
    north: b.north + dLat,
    east: b.east + dLon,
  };
}

/** What the fetch scripts pull. Generous on purpose; the build step clips precisely. */
export const FETCH_BBOX: BBox = expandBBox(PLAYABLE_BBOX, BUFFER_RING_M + FETCH_EXTRA_M);
