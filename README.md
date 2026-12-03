# pennsim

A walkable, 1:1, PS2-styled University of Pennsylvania in the browser. three.js + Vite + TypeScript,
no engine. Runs on desktop and mobile Safari/Chrome (WebGL2).

## Run it

```sh
npm install
npm run dev          # http://localhost:5173/
```

The preprocessed campus (`public/data`) is committed, so this works without fetching anything.

Controls: **WASD** move, **Shift** run, **T** get on / off an e-scooter when you're next to one (W throttle, S brakes then reverses, A/D steer, up to 12 m/s either way), **Space** jump, **Y** fly (take off to 25 m; Space / E climb, Q descend, Shift for speed, Y again to drop), **R** rain on / off (☂ on phones; just on your screen), **F** PS2 filter on / off (a switch on phones), **P** photo mode (📷 on phones: fly the camera, freeze time, hide yourself, Enter / the shutter saves a PNG), click to mouse-look (or drag), wheel zooms,
**M** map, **Esc** settings. On phones: left thumb joystick (push all the way to run), drag on the
right side to look, ⤒ to jump, and a Ride / Off button shows up next to a scooter; Fly takes off or drops you (hold ⤒ to climb).

## Rebuild the campus data

```sh
npm run fetch        # city footprints + OpenStreetMap -> data/raw/   (run locally; needs internet)
npm run fetch:lidar  # optional: city LiDAR -> data/raw/lidar.bin.gz (several GB streamed; elevation, roof heights, tree heights)
npm run fetch:skyline # optional: tall buildings around campus (Center City etc.) -> data/raw/skyline.geojson, for the distant skyline
npm run fetch:paving  # optional: the city's paved surfaces (2015) -> data/raw/paving.geojson.gz; paves campus plazas/patios OSM doesn't map
npm run build:data   # data/raw -> public/data (chunks, minimap, manifest) + data/build-report.txt
```

`build:data` works with only the city file. With `data/raw/osm.json(.gz)` present it also gets:
roads, sidewalks, Locust Walk brick, grass, water, sports fields, OSM trees, street lamps,
boundary snapping to real streets and the real river, and exact statue positions.
Read `data/build-report.txt` after each build: it lists boundary snaps, hero matches, statue placement
sources, and anything that fell outside the playable area.

If Overpass is overloaded: `OVERPASS_URL=https://overpass.private.coffee/api/interpreter npm run fetch:osm`.

Hand-editable inputs:

| File | What it controls |
| --- | --- |
| `data/boundary.json` | the playable polygon (lat/lon + street-snapping hints) |
| `data/hero/registry.json` | which footprints are landmarks (regex on building name) |
| `data/overrides/buildings.json` | per-building preset / floor height / height / skip, by BIN or `name:` |
| `data/placements.json` | statues, the spawn point |

## Your photos and models

```sh
npm run commons      # optional: auto-pull freely licensed facade photos from Wikimedia Commons
npm run assets       # turn assets/ into game textures (always run this after adding photos)
```

`npm run commons` picks up to 4 photos per landmark (CC0 / PD / CC BY / CC BY-SA only), uses each
photo's camera location to decide which wall it shows, auto-crops the sky, and records author +
license; credits show up in the in-game settings panel and `public/facades/CREDITS.md`. It writes
`commons-*.jpg` and leaves your own photos alone. Each building folder gets a `_review.jpg` with a 10%
grid: send those to Claude (or use the facade picker) to get exact corners and replace the auto-crop.

- **Facades**: `assets/facades/<slug>/north.jpg` (name the photo after the way the wall faces).
  Optional perspective correction: open `tools/facade-picker.html`, click the four corners, paste the
  JSON into `facade.json`. Photos get shrunk to 256 px and palette-crunched to fit the look.
  More in `assets/facades/README.md`.
- **Models**: `assets/hero/<slug>.glb` replaces a landmark's geometry (footprint collision stays).
  `assets/statues/<slug>.glb` replaces a statue (heart, zipper, mop-bench, compass, franklin-statue).
  Origin = the footprint centroid / statue spot, +x east, -z north, y up, meters.

Slugs: college-hall, fisher-fine-arts, van-pelt, irvine, houston-hall, quad, harnwell, harrison,
rodin, franklin-field.

## Deploy

Push to `main` on GitHub with Pages set to "GitHub Actions" (Settings → Pages). The workflow in
`.github/workflows/deploy.yml` builds and publishes it. It's served from the root of the custom
domain https://upennsim.com (set under Settings → Pages → Custom domain; `public/CNAME` is kept for
reference), so `base` in `vite.config.ts` is `/`. Every asset URL goes through `assetUrl()`
(`src/world/loader.ts`), so moving it means changing `base` and the absolute `og:` / `twitter:`
URLs in `index.html`, nothing else.

## Multiplayer server

`server/` is a Cloudflare Worker (free plan) with Durable Objects: one per room of up to 50
players, and one that counts visits. It answers on `mp.upennsim.com`. One-time setup and every
redeploy (from `server/`):

```
npm install
npx wrangler login      # once, in the browser, with the Cloudflare account that has upennsim.com
npx wrangler deploy     # also creates mp.upennsim.com (DNS + certificate) the first time
```

Run it locally with `npm run dev` in `server/` (it listens on 127.0.0.1:8787) and open the game
with `?mp=ws://127.0.0.1:8787`. `?mp=off` plays without it. If the server can't be reached (or
the free plan's 100k requests a day are used up) the game carries on solo. The chat filter is
`shared/chatFilter.ts`, generated by `tools/chatFilterGen.py`: edit the lists there, run it,
redeploy the server and push the game.

## Testing aids

URL parameters: `?debug=top` (whole map from above; add `&view=x0,z0,x1,z1` to zoom), `?hour=21.5`
(manual time), `?pos=x,z,headingDeg`, `?cam=yawDeg,pitchDeg,dist`, `?crisp=1`, `?fps=1`, `?hud=0`.
Coordinates are meters from College Hall: x = east, z = south.

Headless screenshots: `npx vite build && npx vite preview --port 4173`, then
`python3 tools/shots.py /tmp name "?query" ...` (needs Python Playwright + Chrome).
`tools/osm-fixture.ts` writes a fake OSM file to exercise the ground pipeline. Delete
`data/raw/osm.json` afterwards.

## Layout

```
shared/     config (origin, chunk size), ENU projection, chunk bundle codec,
            multiplayer protocol, chat filter                                <- used by scripts, game AND server
scripts/    fetch-city, fetch-osm, build-data (+ lib: geometry, OSM parsing)
tools/      assets pipeline, facade picker, screenshot + fixture helpers
data/       raw (gitignored), boundary, registry, overrides, placements, build-report.txt
public/data generated chunks (gzipped PSB1 bundles), minimap, manifest, LICENSE-DATA.md
src/
  core/     Game loop, settings
  render/   PS2 pipeline, shaders/materials, procedural textures
  world/    chunk streaming, building/ground/prop meshing, time of day, loaders
  physics/  BVH collision world
  player/   input (keyboard/mouse/touch), controller, follow camera, character
  hero/     landmark builders, statues, facade application, glb overrides
  net/      multiplayer: connection, other players
  ui/       minimap, chat
server/     multiplayer server (Cloudflare Worker + Durable Objects)
```

## Credits

Map data © OpenStreetMap contributors (ODbL; see `public/data/LICENSE-DATA.md`).
Building footprints and heights: City of Philadelphia, via OpenDataPhilly.
Fan project, not affiliated with the University of Pennsylvania.

## Motion capture

The player's walk, run, idle and jump come from the CMU Graphics Lab Motion Capture Database
(mocap.cs.cmu.edu; created with funding from NSF EIA-0196217). `src/player/anims.json` is already
built; to regenerate it, get the BVH conversion of the database (e.g. a clone of
una-dinosauria/cmu-mocap) and run `npx tsx tools/mocap.ts <path>/data`.
