// DEV ONLY: writes a fake data/raw/osm.json to exercise the OSM pipeline. Delete data/raw/osm.json afterwards!
// Synthetic Overpass response around College Hall to exercise the OSM pipeline.
import { writeFileSync } from 'node:fs';
import { makeProjector } from '../shared/enu';
import { ORIGIN } from '../shared/config';
const P = makeProjector(ORIGIN);
const g = (pts: number[][]) => pts.map(([x, z]) => { const { lat, lon } = P.fromXZ(x!, z!); return { lat, lon }; });
let id = 1;
const way = (tags: any, pts: number[][]) => ({ type: 'way', id: id++, tags, geometry: g(pts) });
const node = (tags: any, x: number, z: number) => { const { lat, lon } = P.fromXZ(x, z); return { type: 'node', id: id++, lat, lon, tags }; };
const els: any[] = [
  way({ highway: 'footway', name: 'Locust Walk', surface: 'paving_stones' }, [[-700, -80], [-465, -80], [200, -80]]),
  way({ highway: 'residential', name: 'Spruce Street' }, [[-800, 5], [300, 5]]),
  way({ highway: 'secondary', name: 'South 38th Street' }, [[-465, -400], [-465, 300]]),
  way({ highway: 'secondary', name: 'South 40th Street' }, [[-770, -500], [-770, 300]]),
  way({ highway: 'primary', name: 'Chestnut Street' }, [[-900, -395], [1300, -395]]),
  way({ highway: 'primary', name: 'Walnut Street' }, [[-900, -175], [1300, -175]]),
  way({ highway: 'footway' }, [[-60, -70], [-60, -130]]),
  way({ leisure: 'park', name: 'College Green' }, [[-80, -30], [60, -30], [60, -120], [-80, -120], [-80, -30]]),
  way({ amenity: 'parking' }, [[300, 100], [360, 100], [360, 150], [300, 150], [300, 100]]),
  way({ leisure: 'pitch', sport: 'soccer' }, [[600, 0], [700, 0], [700, 60], [600, 60], [600, 0]]),
  way({ railway: 'rail' }, [[880, -400], [800, 600]]),
  { type: 'relation', id: id++, tags: { type: 'multipolygon', natural: 'water', name: 'Schuylkill River' }, members: [
      { type: 'way', ref: 1, role: 'outer', geometry: g([[1080, -600], [1180, -600], [960, 800]]) },
      { type: 'way', ref: 2, role: 'outer', geometry: g([[960, 800], [860, 800], [1080, -600]]) },
  ] },
  node({ natural: 'tree' }, -20, -50), node({ natural: 'tree' }, 20, -50), node({ highway: 'street_lamp' }, -40, -75),
  node({ tourism: 'artwork', name: 'LOVE' }, -128, -70),
  node({ tourism: 'artwork', name: 'Split Button' }, -30, -105),
];
writeFileSync(new URL('../data/raw/osm.json', import.meta.url), JSON.stringify({ elements: els }));
