// WGS84 lat/lon -> local ENU meters around a fixed origin, then -> game coords.
// Game coords (three.js, Y-up): x = east, y = up, z = -north.
// Proper ECEF->ENU (not a flat-earth approximation); exact enough for anything this size.

const A = 6378137.0; // WGS84 semi-major axis
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const DEG = Math.PI / 180;

export interface LatLon {
  lat: number;
  lon: number;
}

function ecef(lat: number, lon: number, h = 0): [number, number, number] {
  const sl = Math.sin(lat * DEG);
  const cl = Math.cos(lat * DEG);
  const so = Math.sin(lon * DEG);
  const co = Math.cos(lon * DEG);
  const n = A / Math.sqrt(1 - E2 * sl * sl);
  return [(n + h) * cl * co, (n + h) * cl * so, (n * (1 - E2) + h) * sl];
}

export interface Projector {
  /** lat/lon -> [east, north] meters */
  toEN(lat: number, lon: number): [number, number];
  /** lat/lon -> game [x, z] (x = east, z = -north) */
  toXZ(lat: number, lon: number): [number, number];
  /** game [x, z] -> lat/lon (approximate inverse, iterated; good to mm at campus scale) */
  fromXZ(x: number, z: number): LatLon;
}

export function makeProjector(origin: LatLon): Projector {
  const [x0, y0, z0] = ecef(origin.lat, origin.lon);
  const sl = Math.sin(origin.lat * DEG);
  const cl = Math.cos(origin.lat * DEG);
  const so = Math.sin(origin.lon * DEG);
  const co = Math.cos(origin.lon * DEG);

  const toEN = (lat: number, lon: number): [number, number] => {
    const [x, y, z] = ecef(lat, lon);
    const dx = x - x0;
    const dy = y - y0;
    const dz = z - z0;
    const e = -so * dx + co * dy;
    const n = -sl * co * dx - sl * so * dy + cl * dz;
    return [e, n];
  };

  const mPerDegLat = 111132.92 - 559.82 * Math.cos(2 * origin.lat * DEG);
  const mPerDegLon = 111412.84 * Math.cos(origin.lat * DEG);

  return {
    toEN,
    toXZ(lat, lon) {
      const [e, n] = toEN(lat, lon);
      return [e, -n];
    },
    fromXZ(x, z) {
      // Newton-ish refinement from a linear guess.
      let lat = origin.lat + -z / mPerDegLat;
      let lon = origin.lon + x / mPerDegLon;
      for (let i = 0; i < 3; i++) {
        const [e, n] = toEN(lat, lon);
        lat += (-z - n) / mPerDegLat;
        lon += (x - e) / mPerDegLon;
      }
      return { lat, lon };
    },
  };
}
