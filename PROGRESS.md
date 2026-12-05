# Overnight build progress

Resume rule: continue from the first unchecked item. Decisions made without Vedh go in DECISIONS.md.
Repo stays LOCAL (no pushing). Deliver as a zip via SendUserFile at the end.

Inputs: data/raw/city-footprints.geojson(.gz) (have it), data/raw/osm.json.gz (pending from Vedh; pipeline must work without it and pick it up when present).

## Locked decisions (from chat)
- Boundary: N Chestnut, W 40th, E Schuylkill, S Spruce (40th east to where University Ave / Civic Center take over). Flag hero buildings outside polygon.
- Origin: College Hall footprint centroid, hardcoded in shared/config.ts.
- PS2 look (not PS1 wobble). Low-res render always on, settings toggle "Crisp".
- Time: default frozen golden hour; settings: Golden Hour / Live (Philadelphia time, real sun position) / Manual slider. Windows glow at night.
- Statues: LOVE spot -> chunky heart that says "love" (lowercase script, not stacked letters). Button spot -> giant zipper.
  Ben on the Bench spot -> empty bench + mop + bucket + yellow puddle. Boyle seated Franklin (1899, public domain) in front of College Hall. Compass rose at 37th & Locust.
  Placard on heart/zipper: "parody so they don't sue me - VR" (his text). glb override slots for statues/heroes.
- No Blender required; hero buildings are parametric TS; /assets/hero/<slug>.glb overrides.
- Collision: three-mesh-bvh capsule. Deploy workflow file included but not pushed. base '/pennsim/'.

## Checklist
- [x] 0. Freeze origin from College Hall footprint
- [x] 1. M1: Vite/three scaffold, shared enu + chunk codec, build-data (buildings, boundary, chunks), debug top-down view, perf overlay, GH Pages workflow
- [x] 2. M1 verify: headless screenshot top-down
- [x] 3. M2: renderer (PS2 low-res + crisp), character, controller, follow camera, BVH collision, invisible walls, desktop + touch input
- [x] 4. M2: OSM ground layers in build-data (roads/sidewalks/paths/grass/water) — tested on fixture until real osm.json arrives
- [x] 5. M3: building uber-shader (presets, textures, shader windows, night glow), sky, fog, day/night system, trees + lamps instanced, blob shadow
- [x] 6. M3 verify: screenshots golden hour / night / street level
- [x] 7. M4: hero registry + parametric landmarks (College Hall, Fisher Fine Arts, Van Pelt, Irvine, Houston, Quad gate, High Rises, Franklin Field hollow, 38th St bridge), statues, Compass, facade pipeline (npm run facades), glb override slots
- [x] 8. M5: minimap, loading screen + WebGL2 check, settings UI, attribution, chunk streaming, mobile polish, perf pass
- [x] 9. Final verify (screenshots, typecheck, vite build), README, zip + send, morning summary

- [x] 10. Round 3: street-following boundary + no invisible walls (scanned), OSM footprint split/add + names + roofs + tints, road flicker, brick walk ribbons (Locust pattern), real 38th St bridge

- [x] 11. Round 4 (hyper-detail, PS2 kept): terrain from LiDAR (data/raw/lidar.bin.gz, optional), curbs/markings/grass, Locust zigzag (VP->bridge) + green railings + brick flaws, bridge from photos + OSM stairs + lamp fixes, trees (bark, peak fall) + furniture + barriers, building reflections/detail + LiDAR roofs. No NPCs/cars/sound/animals this round.

- [x] 12. Round 6: photo facades (35 buildings, data/facades.json) + photo doors, raised curbs, Locust 4 cm below grass
- [x] 13. Round 7: Locust meander 40th→36th, darker bridge centre, lettering on 11 buildings, no rail hoops, clean bridge-foot junction, uneven lawns + grass tufts, Covenant slot (empty, DECISIONS 53)
- [x] 14. Round 8: lawn grass + lawn fill, curbs cut at junctions, Covenant placeholder cylinders, drag-to-teleport map, procedural rigged player + outfit/skin menu, PS2/PS3/Regular looks, sun shadows + contact shadows, golden-hour light/haze, recessed windows + photo-facade ledges, skyline backdrop (needs npm run fetch:skyline)

- [x] 15. Round 9: motion-captured walk/run/idle/jump (CMU), anatomical procedural body, real 3D ledges/cornices/eaves on every building near you, photo-modelled College Hall, Cohen Hall, Houston Hall, Irvine, Fisher, War Memorial Tower (DECISIONS 66-69)
- [x] 16. Round 10: Locust avenue trees from LiDAR, Locust 30 cm below its surroundings with sloping mulch beds (ferns, flowers), doors up flights of steps from photos (data/doors.json) with paths to Locust and curb cuts (DECISIONS 70-72)
- [x] 17. Round 11: streets drawn over walks, traffic on the OSM network with signals and stop signs, parked cars, ten car models, ten kinds of people walking, falling leaves (DECISIONS 73-77)
- [x] 18. Round 12: traffic that behaves (junction clusters, stop lines, turn lanes, left-turn yielding, exit-lane claims), 80-person Locust crowd with phones, solid people you bump aside, 10x leaves, 15 m Covenant cylinders (DECISIONS 78-83)
- [x] 19. Round 13: Locust crowd cut to 24, no pop-in for people or cars, one-side parking on narrow streets with lanes in the free space, bikes at OSM racks and Indego docks (T to ride, 12 m/s) replacing sprint/turbo (DECISIONS 84-87)
- [x] 20. Round 14: e-scooters replace the bikes, at the OSM bike racks (DECISIONS 88)
- [x] 21. Shift run restored, a scooter at the spawn (DECISIONS 89)
- [x] 22. Round 16: cars under the Locust bridge (level-aware surfaces), photo-textured Camry / CR-V / F-150, porches carved into five buildings from photos (DECISIONS 90-92). To do: porches for the buildings in data/porches.json needPhotos once Vedh has photos.
- [x] 23. Round 17: no invisible cars on the Locust bridge, snappier scooter with full-speed reverse, black overcoat out of the outfit menu (DECISIONS 93-95)
- [x] 24. Round 18: people on every walkway at 2 per 100 m² around you (DECISIONS 96)
- [x] 25. Round 19: people keep coming on Locust as you ride (appear behind buildings or fade in 50 m+ off; crowd leans ahead) (DECISIONS 97)
- [x] 26. Round 20: intro screen with the controls (waits for a click / tap), PS3 look removed, F / phone switch toggles the PS2 filter (DECISIONS 98)
- [x] 27. Round 23: synthesized sound (footsteps by surface, scooter, positioned cars, crowd, city, wind, birds) and photo mode (DECISIONS 100-101)
- [x] 28. Round 24: Huntsman's stepped metal roofs and brick drum from the aerial photo, the compass redone from the photo (true north, visible from every angle), spawn on the compass facing the sunset, a posed bronze Franklin on a proper pedestal, number-only placards gone, link-preview card + favicon (DECISIONS 102-107)
- [x] 29. Round 25: Locust's low green railings restored along the whole walk, beds and lawn, both sides (DECISIONS 108)
- [x] 30. Custom domain: served from the root of upennsim.com, link-preview tags updated (DECISIONS 109)

## Notes
- Screenshot harness: `npx vite build && npx vite preview --port 4173` then `python3 tools/shot.py "?query" out.png`. Params: debug=top, hour=H, pos=x,z,deg[,y], cam=yawDeg,pitchDeg,dist, hud=0, fps=1, crisp=1.
- City names contain \r; build-data trims them.
- Fallback river edge estimated from bank addresses.
- View a building's wall: `npx tsx tools/viewpos.ts "<name regex>" N|E|S|W [dist] [pitch]` prints a URL query.
- Invisible-wall scan: preview running, then `python3 tools/colscan.py 4` (writes /tmp/colscan.json).
- Car photo atlases: `python3 tools/car-photos.py [--debug]` (needs opencv-python, numpy, pillow) rewrites public/cars/*.webp from data/carphotos/.

## Status: DONE (pending real OSM data from Vedh; drop data/raw/osm.json.gz in and run npm run build:data)

- Round 4: fixed LiDAR received (ground in 63% of cells). public/data rebuilt with it. The Locust bridge isn't in the bridge-deck class, so its profile comes from the top surface (lower envelope).
- Round 27: flying (Y). Round 28: Huntsman's tower roof and top floor, and the Penn Museum's Warden Garden, both from Vedh's photos (DECISIONS 112-113).
- Round 29: street sidewalks paved to the curb with a setts band and tree pits (DECISIONS 114).
- Round 30: multiplayer (rooms of 50, open chat with a slur filter and browser lock, visit counter) on Cloudflare's free plan (DECISIONS 115).
- Rounds 31-38: solo / multiplayer pick, bodies and hair, name tags, players on the map, Huntsman / SDH / 1920 Commons from Vedh's photos, cache-busting data URLs, no ghost players (DECISIONS 116-124).
- Round 39: rain (R): overcast sky, rain streaks and splashes, wet paving and walls, puddles in the low spots (data/puddles.bin from the LiDAR) and at the bridge's feet, umbrellas or running, rain sounds (DECISIONS 125).
- Round 40: campus plazas, patios and courtyards paved from the City's impervious-surface map (npm run fetch:paving) instead of lawn (DECISIONS 126).
- Round 41: the Quad from OSM + LiDAR: every house at its own height with its own roof, shaped gables, dormers, chimneys; the seven passages open to walk through; the Memorial Tower square to Spruce at its real height; Provost Tower; the Junior Balcony as a walkable terrace with the North and South Steps; courtyard trees from the LiDAR; the Little Quad's fence (DECISIONS 127).
- Round 42: no invisible walls at the Quad's gates (87 approaches tested); the Quad's walks from Vedh's photo (dark pavers, setts with tree rows and benches, planted beds, house doors); Locust's benches and cans in curbed pockets; Houston Hall's Spruce front from Vedh's photo (DECISIONS 128).
- Round 43: intersections: paving at one level (no slits or lips between kinds of paving), exact feet height at curbs, slivers between asphalt made road, crossings cut through the 38th St medians, zebras reaching both curbs, no doors at crossing ends (DECISIONS 129).
- Round 44: grime on the sidewalks: weathered slabs, dirty joints, blotches, stains, cracks, gum (DECISIONS 130).
