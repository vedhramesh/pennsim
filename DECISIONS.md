# Decisions made overnight (veto anything over breakfast)

Everything here was a judgment call made while you were asleep. Most are one-line changes.

## Data / world

1. **The Vet school is in, so the south edge isn't strictly Spruce.** Spruce west of 38th would have cut
   out the Vet school: its buildings (Ryan Hospital, 3800/3900 Spruce, Delancey) sit *south* of Spruce,
   and your spec explicitly includes it. So the edge dips south around the vet block.
   Change: `data/boundary.json`, vertices "38th/40th, south of the Vet school".
2. **The river edge is a guess until OSM arrives.** With no OSM data, the east edge follows the
   Schuylkill estimated from city footprint addresses on each bank. Once `data/raw/osm.json.gz` exists,
   the build pushes those vertices across the river and subtracts the real water polygon, so the bank
   becomes the edge.
3. **Statue and bridge positions are estimates without OSM.** When OSM artwork nodes named LOVE /
   Button / Compass etc. exist within 150 m, their real positions win. Without OSM, statues get nudged
   out of buildings and the 38th St bridge picks the clear east-west corridor nearest where Locust Walk
   should cross 38th. **Expect the bridge to sit in a slightly wrong spot until OSM is in.**
4. **Skywalks float.** City FCODE 1830 really is skywalks (small footprints, 25–250 ft up, between
   hospital towers). They're rendered as slabs 4.2 m thick at their recorded height instead of walls
   across the street.
5. **Origin frozen** at College Hall's footprint centroid (39.9514616, -75.1937296).
6. **The High Rises are heroes too.** Harnwell, Harrison and Rodin got a small builder (ribbon windows,
   24 floors, rooftop mechanicals) because the generic preset made them look like office blocks.
7. **City names had stray `\r` characters** (that's why Houston Hall and Rodin didn't match at first).
   The build trims them.

## Look

8. **PS2 look**: about 448 internal lines, bilinear upscale, 4x4 Bayer dither to 5 bits per channel,
   a cheap glow, and per-vertex lighting. "Crisp" in settings renders at full resolution with 4x MSAA
   and no dither.
9. **Golden hour is frozen at 7.5° elevation, azimuth 286° (WNW).** That's a summer-evening sun, so
   College Hall's north face (the one you see from spawn) still catches some light. In Live mode the
   sun goes wherever it really is.
10. **No real-time shadows.** The character gets a blob shadow, and building bases get a fake AO
    gradient. This is the main thing that keeps phones at 30+ fps.
11. **No window geometry.** Windows are a per-floor shader grid that fades to an average color at
    distance so they don't shimmer. At night about 50–75% of them light up, deterministically per
    building.

## Statues (all original designs, as agreed)

12. **LOVE's spot**: a chunky red heart reading "love" in slanted lowercase pixel letters, on a plinth
    with your placard ("parody so they don't sue me - VR"), which pops up on screen when you walk
    within 7 m.
13. **The Button's spot**: a giant half-open brass zipper on navy tape, same placard.
14. **Ben on the Bench's spot**: an empty bench, a mop leaning on it, a yellow bucket, a yellow
    puddle, and a wet-floor sign.
15. **In front of College Hall**: a seated Franklin on a pedestal. This is the 1899 Boyle statue,
    which is public domain.
16. **Compass**: an inlaid 8-point compass rose with the north point in red.

## Code

17. **Collision uses three-mesh-bvh** with one BVH per chunk, a capsule controller, camera raycasts,
    and an analytic invisible wall on the playable polygon. Trees and lamps have thin collision posts.
    You can climb the Franklin Field bleachers.
18. **Chunks are 200 m**, loaded within 560 m and dropped past 760 m. The camera's far plane tracks
    the fog distance, so anything you can't see isn't drawn.
19. **The Quad has walk-in gates.** The Memorial Tower gate (on the north side, near 37th) plus one
    gate into each other courtyard, through its thinnest wing.
20. **The repo stays local** as you asked. `.github/workflows/deploy.yml` is ready for when you push.

## Round 3 (map-data realism pass, 2026-11-30)

21. **The boundary follows real streets now**: Chestnut (north), the river, Convention Ave, Civic
    Center Blvd, University Ave, Baltimore Ave, 40th St. The traced line is pushed 13 m past each
    street's centerline, so the whole edge street plus its far sidewalk is walkable and the wall sits
    near the building line. The old invisible wall by the Quad came from a fallback vertex on a
    "38th Street" that doesn't exist south of Spruce (it's University Ave there). The "Chestnut at the
    river" vertex was 200 m too far north; it's fixed.
22. **No other invisible walls.** `?scan=1` + `tools/colscan.py` casts rays at knee and chest height
    across the whole map and flags collision with nothing visible in front of it. What's left is
    railing gaps on the bridge and tree trunks a few cm thinner than their collision posts.
23. **City heights stay, OSM fixes footprints and names.** The city's heights are LiDAR-measured,
    so they win. Where one city footprint swallows 2+ OSM buildings it's split into the OSM shapes
    (22 split into 48), OSM-only buildings get added (28), and OSM names beat the city's labels.
    `roof:shape` pitched roofs become hips (26 of them). `building:colour` and
    `building:material` tint the walls, with regex overrides in data/overrides/buildings.json.
24. **Road flicker**: every ground layer now sits at its own height (1.2 cm per priority rank), the
    polygon cutter no longer leaks overlapping pieces when it hits bad geometry, and the base plane
    dropped to −0.45 m with a polygon offset. Near plane went to 0.45 m.
25. **Brick walks are ribbons, not flat fill.** Red running-bond brick with light gray paver
    edges. On Locust Walk the edges are wide and wavy, with rows of gray paver bars laid across
    the middle, like the real thing (matched to the public-domain Commons photo "Eastward view of
    Locust Walk.jpg").
26. **38th St bridge rebuilt on the real OSM bridge way** (112 m). Long hump, 5.2 m clear at the
    crown, open only over 38th St and its sidewalks (±22 m) and on embankment past that. It has a
    charcoal brick deck with gray paver bands, concrete pedestals with dark caps, gray mesh-panel
    railings, lamps and end bollards. You can walk it, and you can't fall off it.
27. 38th St really is a divided road in OSM (two one-way carriageways), so the median trees are real.

## Round 4 (detail pass, 2026-11-30). PS2 filter stays on; no NPCs, cars, sound or animals this round.

28. **Elevation is the city's 2022 LiDAR** (PASDA, public), via `scripts/fetch-lidar.ts`, which
    streams the tiles and writes `data/raw/lidar.bin.gz` (1 m grids: ground, highest return, and
    bridge deck). y = 0 is the ground around College Hall. The first file Vedh sent was made by a
    buggy script (it read the wrong byte for point class) and has no ground class. Until the rerun
    lands, the ground is estimated from the highest-return surface: buildings masked, then a
    morphological opening, with local relief capped at 2.5 m. The real ground class replaces it
    automatically on the next `npm run build:data`.
29. **Everything sits on the terrain**: ground layers are cut on a 4 m grid and draped, walks are
    resampled every 3 m, buildings stand on the lowest ground under their footprint, statues sit
    at their spot, and props, the player and the camera follow `surfaceAt()`.
30. **Roofs come from the LiDAR**: inside each footprint, smooth roof cells are clustered into
    height levels, and every level above the lowest becomes its own tier, traced from the cells
    and clipped to the footprint. So Gutmann gets 5-storey wings (~21 m) and its 13-storey spine
    (~50 m). Hero buildings and OSM pitched roofs keep their own shapes.
31. **Curbs**: asphalt (and parking lots, rail) sits 15 cm below everything else, with granite
    curb faces and tops along every asphalt edge, and a per-chunk road mask so you step down off
    the curb.
32. **Locust paving**: from the Button (Van Pelt) west to the bridge it's the zigzag ribbon of gray
    granite setts in basketweave red brick with a narrow granite curb, per Vedh's photo. The rest
    of Locust is plain basketweave until we have photos. Bricks have cracks, chips, the odd missing
    one, and grime. Low dark-green hoop railings run wherever Locust's edge meets a planting bed.
33. **Bridge from 2025 photos**: red brick centre, wide bands of gray engraved donor bricks with
    bronze plaques, white edge lines, a concrete plinth, and gray vertical-bar railings that sweep
    from ~1.1 m on the ramps up to ~2.4 m over the street. Bollards, drain grates, and a tall gray
    lamp near the crown. The deck follows the LiDAR profile, and it's open only where it clears
    the ground by more than 3 m.
34. **Stairs** come from OSM steps (141 of 171). The rise comes from the terrain, or from
    step_count, or from the building the steps lead into, or from the incline tag. Each has stone
    treads, cheeks, handrails where tagged, and a walkable slope for collision.
35. **Lamps** never stand inside walks, paths or roads (they get pushed to the edge), and none from
    OSM land on the bridge. Walks get black Penn lanterns, roads get gray cobra heads.
36. **Peak fall**: trees have tapered trunks, limbs and twigs, 20-24 leaf-cluster cards each,
    per-tree species palettes (red/sugar maple, ginkgo, oak, London plane with mottled bark), leaf
    litter underneath, and heights taken from the LiDAR.
37. **Furniture from OSM**: benches, BigBelly bins, bike racks, Indego docks, bollards, picnic
    tables, flagpoles, a drinking fountain. Blue-light phones along Locust and hydrants near
    corners are placed by rule, since OSM doesn't map them here. There are also fences, walls,
    retaining walls and hedges, plus road markings: zebra crosswalks, double yellow centre lines,
    and lane dashes.
38. **Windows** reflect the sky (fresnel + sun glint), have frames and muntins (thin dark frames
    on modern presets), stone sills and lintels on masonry, and random blinds. Masonry buildings
    get a stone water table along the base.

## Round 5 (2026-11-30)

39. **Paths are levelled.** Every road, path and walk gets a height profile smoothed along its
    length (Locust σ≈12 m, other walks 8 m, footpaths 5 m, roads 9 m), flat across its width, and
    blended into the ground beside it over 2-3 m. Brick walks have granite curb faces down both
    edges to whatever ground is next to them.
40. **Stairs:** 164 of 171 OSM steps get a flight (the other 6 are indoors, between two points
    inside the same building). The rise comes from the levelled ground, the raw 1 m LiDAR ground
    at each end, or step_count. Failing those it comes from the building the steps lead into,
    or the incline tag. The ground under each flight is ramped so the walks meet it.
41. **Facades from data only.** A building gets a second material on some of its walls only when
    a source says so: OSM `building:material` lists two, or an override checked against a photo
    (so far 1920 Commons, from the 2025 Commons photo: concrete, glass curtain-wall bands, glazed
    ground floor). No guessing from construction year. 43 buildings with shops or restaurants
    inside them (OSM points) get a shopfront ground floor with a sign band. Brick is real size now
    (~8 cm courses, ~21 cm bricks), each brick building gets one of a few red/brown/buff palettes,
    and window size and spacing vary per building.
42. **Windows never sink into a slope**: each wall knows how high the ground beside it is, and its
    windows start at the first full floor above that.
43. **Doors only where the map says people go in**: a mapped entrance node (the OSM fetch now asks
    for entrance/door nodes; the current pull has none), or a path, walk or stair ending at a
    building wall. That gives 151 doors, each set into that wall: stone surround with wood doors
    and a transom on masonry, glass in a dark frame on modern buildings and shops, plus a
    threshold step and a light. Hero buildings keep their hand-built entrances.

## Round 6 (2026-11-30): facades from photos, curbs, Locust lowered

44. **Photo facades** (`data/facades.json`) cover 35 buildings so far. Every entry names the photo it
    was written from (Penn Facilities building pages, or Commons/Wikipedia CC images) and gives
    bottom-to-top bands (material, colour, window type and size, frame colour, glass tint),
    pilasters, string courses, and doors. Walls without a photo keep the generic look; nothing is
    invented for them. Van Pelt is no longer a hand-built hero, because its photo facade is closer.
45. **Doors from photos** go on the side the photo shows. That side is either a compass side, the
    side facing a named street/walk (`toward:^Locust Walk$`), or the side facing a known
    landmark (`toward:@zipper` puts Van Pelt's door at the Button). On those sides, path-end
    doors are suppressed, so the photo wins. Door styles: wood with stone surround, glass, Gothic
    pointed arch, rowhouse, and glass under a canopy. The Claudia Cohen door was left out because
    the photo doesn't make its side certain.
46. **Curbs**: road curbs now stand 5-7 cm proud of the sidewalk (15 cm granite top), on top of the
    15 cm drop to the asphalt. Brick walks get raised granite curb strips along both edges.
47. **Locust sits ~4 cm below the grass.** The ground under it is a sunken brick layer, and its
    paving, the bridge ends and your feet all follow it. Only Locust is sunken; other brick walks
    keep their paving ribbon just above the path.
48. **Locust paving pattern** is a squared meander (a squared S): gray bars across the walk every
    2.6 m, joined alternately along the right and left edges, with the side runs parallel to the
    walk. It runs from Locust's west end (40th St) to where it crosses 36th St (found from the map,
    x ≈ -112); east of that, and on the bridge, the paving stays plain. Source: Vedh's photos.
49. **Bridge centre strip** is dark gray brick, not red.
50. **No zigzag hoops** between the green rail posts on Locust: they aren't there in real life.
51. **Building lettering** (11 signs) comes only from photos of the actual entrances: 1920 Commons,
    Steinberg-Dietrich, Meyerson/Weitzman, Dinan, Perry World House, DRL, Kelly Writers House
    (stand sign), the Jerome Fisher M&T arch and Huntsman's Walnut St entrance. Wall signs are kept
    on the door's own stretch of wall and stood off any jog in the footprint so they never sink in.
52. **Photo doors skip courtyard walls**: a wall whose outward side looks straight back at its own
    building within 60 m is a notch or courtyard, not a front (this moved Huntsman's Walnut door
    off its east courtyard onto Walnut). Edges are still scored one by one; merging edges into
    runs moved doors that had already been checked against photos.
53. **Covenant (Liberman, 1975)** is an empty drop-in slot at its OSM position. The sculpture is a
    copyrighted design; it isn't modelled here. A model you have rights to at
    assets/statues/covenant.glb, then `npm run assets`, loads at the slot.
54. **Lawns are uneven**: value-noise lumps of about ±10 cm on grass, fading to flat within 1-2 m
    of any paving so curbs and walk edges line up. Grass tufts (instanced blade clumps within ~28 m
    of the camera) sit on that surface; none grow on the bridge deck or its ramps.
55. **Grass** is a mown lawn: blades ~3-5 cm, lumps about ±4 cm. All unmapped open ground inside the
    campus boundary is lawn (it was bare olive); the minimap shows it green too.
56. **Curbs at junctions**: build-data works out, per walk side, the stretches where the granite
    edge would run into another walk or the bridge deck (`wk_coff`), and the client leaves the curb
    out there. Walk paving is drawn a few cm toward the camera (along the view ray, so it doesn't
    visibly move) so the plaza / brick bed it sits on can never poke through it.
57. **Covenant placeholder**: two plain upright red cylinders (6 m) in the empty slot, Vedh's call
    for his local build. A model at assets/statues/covenant.glb still replaces them.
58. **Map teleport**: M / tapping the minimap opens the big map centred on you; drag your arrow and
    let go to go there. It won't drop you inside a building, outside the boundary or nose-first
    into a wall (it finds the nearest spot with 1.5 m of room). Drag the map to pan, scroll /
    pinch to zoom, M / Esc / ✕ to close.
59. **Player**: an original procedural skinned human (~1.78 m, lofted cross-sections, 19 bones)
    with walk / run / idle / jump animation driven from speed, and per-pixel lit fabric detail.
    Outfits (menu): quarter-zip + jeans, hoodie + joggers, puffer + chinos, and Vedh's own black
    double-breasted overcoat + cream shirt + cream chinos + black Chelsea boots + black backpack
    (from his photo). Skin tone is a separate menu choice. No external models.
60. **Walk speed** is now a brisk walk (2.3 m/s) and Shift a run (7.2 m/s): the old 4.3 m/s
    "walk" is a jog, and a walking animation at that speed looks like ice skating.
61. **Looks**: PS2 (default, ~448 lines + dither), PS3 (720 lines, 2x MSAA, bloom, filmic shoulder,
    warm/cool grade, vignette), Regular (full resolution, 4x MSAA, nothing on top).
62. **Sun shadows**: a depth map from the sun around the player (PS2 1024 px / ±55 m every other
    frame; PS3 / Regular 2048 px, ±75-90 m; 1024 on phones), 4-tap PCF, texel-snapped, faded at
    its edge. Casters: buildings, hero detail, street furniture, trees (leaf alpha), placements,
    the player. Toggle in settings. Contact shadows: walls darken toward their foot; the ground,
    walks and grass darken within ~2.5 m of a wall (baked 1 m map, data/ao.bin).
63. **Golden hour**: sun at 10° (was 7.5°), shade lit by a cooler lavender sky, aerial haze that
    warms toward the sun. With a sun that low most streets are in shade and the tops of buildings
    catch the light, which is what it really looks like.
64. **Facade depth**: punched windows are set 20 cm into masonry walls (8 cm in modern ones) by a
    parallax trick in the wall shader: jambs, a shaded head, a lit sill, and the sill casts a
    shadow line. The horizontal lines on the 16 photo facades are real ledges now (belt courses
    6 cm out, cornices near the top 22 cm out). No wall lamps or drainpipes: there's no photo
    of where they are on each building, and guessing them would be making things up.
65. **Skyline**: `npm run fetch:skyline` pulls the city's footprints taller than 110 ft between
    ~52nd St and the Delaware; build-data turns the ones outside the modelled area into prisms,
    drawn as a hazy backdrop pulled in along the line of sight (so they keep their place and size
    on the horizon). No file, no skyline.

### Round 9

66. **People move like people**: the walk, run, idle and jump are real motion capture, not
    keyframes: the CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu; "The data used in
    this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF
    EIA-0196217."), free for any use. `tools/mocap.ts` retargets the BVH clips (walk 16_21, run
    16_46, idle 82_08, jump 16_01) onto our skeleton and writes `src/player/anims.json`; walk and run
    are phase-locked to distance so the feet never skate. Walk is the clip's natural 1.71 m/s, run
    ~4.5 m/s (item 60's 2.3 / 7.2 are gone).
67. **Body**: still original and procedural (no downloaded model): anatomical lofts with front/back
    depth, muscle swell, a real neck and shoulders, garments as separate layers that hang. The
    MakeHuman CC0 base mesh was the plan, but access to its repository wasn't available here.
68. **Building detail (every building, near you)**: the sills and lintels the wall shader paints
    under / over each window are now real ledges on the same grid; the painted top trim band is a
    projecting cornice; parapets get coping; pitched roofs get an eave over the wall; curtain walls
    get mullion caps and transoms. Built only for chunks within ~110 m of the player, one chunk per
    frame, freed when you walk away (it adds ~50-100k triangles near you). Nothing per-building is
    invented: it all sits on what the shader already drew.
69. **Photo-modelled landmarks** (src/hero/arch.ts kit + src/hero/photoLandmarks.ts): walls with
    real openings cut through them (pointed, round, segmental, Tudor and square heads; reveals,
    glass, mullions, transoms, sills, hood moulds), buttresses, mansards with dormers, porches over
    flights of steps, cross gables, pinnacles, battlements, domes, a spire. Bay counts follow each
    real footprint wall, so they're approximate; positions come from the footprint, OSM and LiDAR.
    Reference photos (Wikimedia Commons, used to look at, not as textures):
    College Hall: "North facade of College Hall, Penn Campus.jpg", "College Hall, University of
    Pennsylvania.jpg", "CollegeLoganHouston.jpg"; Fisher Fine Arts Library: "Fisher Fine Arts Library
    beneath scattered clouds..." and "...entrance and red sandstone tower..."; Irvine Auditorium:
    "Irvine Auditorium, Penn Campus.jpg"; Houston Hall: "Houston Hall, University of Pennsylvania,
    Philadelphia, PA.jpg"; War Memorial Tower: "War Memorial Tower of the Quadrangle, University of
    Pennsylvania, Philadelphia.jpg".
    - College Hall: green serpentine, rough basement with segmental windows, tall square-headed
      windows, two storeys of paired pointed windows with hoods and dark red frames, stepped
      buttresses, corbelled cornice, slate mansard with pointed dormers, chimneys; on the north front
      the footprint's 4 m bump (OSM steps run out from it) is the Gothic porch: pointed arch over the
      steps, steep gable, pinnacles, the door, the big tracery window, the centre gable and red
      pinnacles above.
    - Claudia Cohen (Logan) Hall is now a hero too (same architect and style, four storeys,
      mansard; door on its east front). Needed a data rebuild (registry entry `cohen-hall`).
    - Houston Hall: grey schist + limestone, mullioned and transomed windows in stone surrounds,
      steep slate roof, the centre bay with the curved parapet gable over a round-arched door and the
      terrace steps, the two steep cross gables over the wings either side, chimneys.
    - Irvine: red brick + limestone, buttresses, tall pointed windows, the big octagonal tower with
      arched windows, steep slate roof and lead spire (55 m, the city's max height). No corner
      turrets: only one is in the photo and I don't know how many there are.
    - Fisher: deep red brick / sandstone / terracotta, round-arched windows, red roof with dormers;
      the tower is where LiDAR says (the 11 m square at the footprint's west notch, ~28 m to the
      battlements) with its arcade band and big paired window; the round-arched porch and steps on
      its west face.
    - War Memorial Tower: two square towers of dark brick with limestone quoins and string courses,
      green copper ogee domes with finials, the round-arched gateway (you walk through), the
      two-storey limestone oriel, mullioned windows, the balustrade and chimney stack.

### Round 10

70. **Locust Walk is an avenue**: its trees are the real ones, found in the city's 2022 LiDAR:
    walking each side of the walk in 1 m steps, the canopy height over the bed and the walk edge
    peaks once per tree (peaks closer than 5 m are one tree). Each becomes a tall tree as high as
    the LiDAR says, trunk in the middle of the bed, a clear trunk to ~10 m and a broad crown above,
    so the crowns meet over the walk without hiding the buildings. 94 trees. OSM maps none of them.
71. **The dip and the beds**: Locust's paving sits 30 cm (a foot) below the doors and lawns along
    it. Behind each curb a continuous mulch bed, 2.6 m wide, slopes from the lawn down to the curb,
    planted with small light-green ferns and the odd clump of flowers (white, purple, pink,
    yellow). Paths and plazas that meet the walk ramp down across the bed. The drop eases out
    within 1 m of a building and 4 m of a street or the 38th St bridge, so walls never float and
    crossings stay level. Build: `public/data/dip.bin` (cm, 0.5 m raster); client: `heightAt`
    includes it, buildings stand on `rawHeightAt`.
72. **Doors up steps, from photos**: `data/doors.json` overrides a building's doors with what
    the photos show: `rise` (sill above the ground: a flight of 0.17 m steps, 0.3 m treads, a 1 m
    landing, cheek walls from four steps up, walkable), `stepW` (a flight wider than the door) and
    `path` (a short path from the foot of the steps to Locust Walk, or to the nearest walk when
    Locust isn't within 45 m, with the curb cut where it meets it). Brick unless a photo shows
    otherwise. From photos: Van Pelt (a broad flight of nine steps, 1.5 m, to the doors under the
    canopy, brick in front; Commons 'Van Pelt-Dietrich Library Center - IMG 6589.JPG'), Jerome
    Fisher M&T (five steps), Colonial Penn Center (up steps at the side, ~1 m), Steinberg-Dietrich
    (a few steps), Kelly Writers House (porch, brick path in from Locust). College Hall's porch and
    steps and Houston Hall's terrace steps are in their landmark models (round 9).
    Paths to Locust from The ARCH, 1920 Commons, Stiteler, Perry World House and Caster too
    (their doors were already placed from photos; no steps visible in those photos).
    No free photo of the entrance: the fraternity and other houses on the 3700-3900 blocks
    (ATO, 3700 / 3706 / 3916-22 Locust Walk), Saint Anthony Hall's steps, Locust House, the
    Graduate Student Center, Sweeten Alumni House, McNeil, Huntsman's Locust side, Harnwell,
    Rodin, the Schattner Center and the Shops at 40th keep the door the map gives them, at ground
    level. Lauder-Fischer's path is skipped (a building is in the way of a straight line).

### Round 11

73. **Streets win over walks**: wherever a walk's brick reaches onto a road (any road, service
    drives included) it drops under the asphalt, so the road and its crosswalk paint show. (The
    build also stops a walk's centerline at car roads, for when OSM has one crossing a street.)
74. **Traffic**: the real street network from OSM (one-ways, lane counts), 48 signalized
    junctions where OSM maps signals, stop signs where it maps them (and an all-way stop at any
    unsignalized junction of four or more streets). Cars keep right, follow the car ahead,
    stop at red (and at yellow if they can), stop at stop signs and take turns, brake for you and
    for people crossing, and you can't stand inside one. 30 moving cars near you (14 on phones).
    Signals cycle 22 s green / 3.5 s yellow / 2 s all-red per direction; each post has the car
    head facing the oncoming lane and a walk / don't-walk head (white figure / orange hand) for
    the street it guards: walk while that street's cars have the red. People wait for it.
75. **Cars**: ten generic models at real sizes (compact and midsize sedans, a fastback EV, a
    hatchback, compact and full-size SUVs, a minivan, a pickup, a cargo van, and very rarely a
    box truck), no badges. Colours weighted toward the white / black / grey / silver that
    dominate real streets, with some blue and red and the odd green, brown, beige, orange or
    yellow; vans and trucks are mostly fleet white. Parked cars: along curbs where OSM tags
    parking (untagged side streets get both sides, arterials none), never by junctions, crossings
    or hydrants; rows in the surface lots. 3651 slots, about three in four filled. Solid.
76. **People**: ten kinds of passer-by from 1.58 to 1.91 m, different builds (narrower or broader
    shoulders, hips, waist), five skin tones, six hair styles (buzz, short, curly, long, ponytail,
    bun), coats, puffers, hoodies, quarter-zips, jeans, chinos, joggers, boots, sneakers, with
    or without a backpack. Same motion-captured walk as you, at their own pace (1.15-1.6 m/s),
    on the OSM walking network (paths, walks, sidewalks, crossings) plus a line down every street
    sidewalk. 22 near you (10 on phones).
77. **Leaves**: the occasional leaf comes off a tree near you, see-saws down, lies a few seconds,
    goes.

### Round 12

78. **Traffic, redone**: a junction is the whole cluster of OSM nodes that make it up (a divided
    road splits one crossing into several nodes, and cars used to stop at each). One stop line
    all round it, where each street first enters the junction's circle. Cars commit at the line
    and don't stop again till they're out. On red they stop at the line; on yellow if they can.
    Left turns wait for oncoming traffic; nobody pulls into a box someone is still crossing;
    one car at a time into each exit lane, never into a full one, never side by side with a car
    already going in. Turning lanes: left turns from the left lane, right from the right, or
    carry straight on if they couldn't get over. Cars look out for anything in their path (any
    car, you, a person on the road), round bends too. No more made-up all-way stops: OSM stop
    signs only (2 all-way junctions, 10 single approaches, each on the street the sign faces).
    Tested headless over 200 s in four parts of the map: 0 red lights run, 0 cars stuck
    mid-road, deep overlaps down to a second or two in total (brief, inside junction mouths).
    Anything gridlocked out of sight for 40 s is cleared away.
79. **Locust crowd**: 80 people on Locust Walk within ~100 m of you (30 on mobile devices), on top of
    the 22 elsewhere. About half of them are looking at a phone (right hand up, head down,
    screen glows at night), walk a bit slower and see you later. Everyone keeps their own line
    across the walk, drifts out to pass slower people, edges right for people coming the
    other way, and steps round you if they see you coming.
80. **People are solid**: you can't walk through anyone. Bump into someone and they lurch a step
    aside, slow for a moment, twist toward the knock, and carry on.
81. **Leaves x10**: about twenty a second from the trees around you (up to 900 at once).
82. **Covenant stand-in**: two red cylinders, 15 m tall, one each side of Locust Walk, centred on
    the walk at the sculpture.
83. **Car photo scans: not yet.** The workspace can't reach Wikimedia directly; the cloud
    browser can, so the path is: pick credited CC photos per model, straighten the side / front
    / rear planes with a perspective warp, map them onto the models. Left for its own round.

### Round 13

84. **Thinner Locust crowd**: 24 on Locust (9 on mobile devices), 70% fewer; everywhere else
    unchanged (22).
85. **Nothing pops in**: people and cars only appear and disappear where the camera can't see
    them (outside the view, or past 170 m for people / 330 m for cars). When you arrive (start,
    teleport) the place fills straight away, as if they were there all along.
86. **Parking that fits**: a street gets parked cars along a curb only if they fit beside the
    moving lanes (2.8 m a lane, 2.3 m a parked car). Narrow streets (9 m or less) park on one
    side only, the side OSM tags, else the right-hand side of the way; the moving lanes fill the
    rest. That cleared the cars driving through parked cars on two-way side streets (8 m
    wide by default: two lanes and two rows of parked cars don't fit). 2500 parked slots (was
    3651). One-ways are OSM's oneway tags, which cover most of the campus grid (Walnut,
    Chestnut, Sansom, 33rd, 34th, 38th and most small side streets); streets OSM leaves
    untagged stay two-way.
87. **Bikes instead of sprinting**: Shift sprint and Shift+W+E turbo are gone. Bikes stand at
    the bike racks OSM maps (filled to about half their tagged capacity; one or two where it
    gives none) and at the Indego docks (one plain fleet colour, no branding): 458 bikes at 107
    racks and 11 docks. Walk up to one and "Press T to ride" shows (a Ride button on phones);
    T again to get off, and the bike stays where you left it. W pedals (0-7 m/s in 2 s, 12 m/s
    top), S brakes, A/D steer (tighter at walking pace, gentler at speed), you lean into turns,
    the camera swings in behind. Seated rider: two-bone IK puts the hands on the grips and the
    feet on the pedals, which go round as you pedal and stop when you freewheel. People see
    a bike coming sooner than a walker. Plain city bike: 700c wheels, diamond frame, flat bar,
    eleven frame colours.
88. **E-scooters instead of bikes**: the rides are now folding electric kick scooters (10-inch
    tyres, 0.6 m deck, bars at 1.04 m, headlight and tail light that glow at night), in black,
    graphite, white, silver, red, green or navy, standing on their kickstands at the OSM bike
    racks (where people lock them). None at the Indego docks: those hold Indego's bikes. Same
    controls (T on / off, W throttle, S brake, A/D steer, 12 m/s top). You stand on the deck,
    left foot forward, knees soft, hands on the grips, leaning a little more at speed; the stem
    steers and the wheels turn.
89. **Running is back**: Shift runs (push the stick all the way on phones), as before; only
    Shift+W+E turbo stays gone. A scooter stands just to your right where you start.


## Round 16 (2026-12-01, overnight): the bridge, car photos, porches

90. **Cars go under the Locust bridge, not over it.** Everything stood on `surfaceAt`, which took
    the highest surface at a point, so anything under the bridge was lifted onto the deck: cars
    on 38th drove over the top, and parked cars, signals and people did too. Now `groundAt` is
    the ground alone (cars, parked cars, signals, the traffic's idea of who's in the street), and
    `surfaceAt(x, z, from)` takes the height you're at: you're on the deck only if you're already
    within 0.6 m of it (the ramps meet the ground, so walking onto it from Locust works), otherwise
    you're on the street underneath. The player, the camera, walkers and parked scooters each
    keep their own level. Walkers on Locust's lines start on the deck, everyone else on the
    ground; people up on the deck don't stop cars or wait for the 38th St lights.
91. **Photo textures on three car models** (`tools/car-photos.py`, `public/cars/`): the midsize
    sedan is now a 2018-24 Toyota Camry, the compact SUV a 2017-22 Honda CR-V, the pickup a
    2018-20 Ford F-150 SuperCrew, each from a front-left and a rear-left Commons photo (credits,
    licences and changes in `public/cars/CREDITS.md`; all CC BY-SA, so the atlases are CC BY-SA
    too). Each photo is perspective-warped onto the model's side by its tyres (the one part whose
    size is certain: pinned at the model's wheelbase and wheel diameter), the front and rear
    from the near half of the nose / tail, mirrored. Badges and plates are painted out. The
    models' beltline, hood, deck and pillars were re-measured off the rectified photos so the
    windows line up. A paint mask (in the atlas's bottom half) lets every car keep its own colour:
    the photo's light and reflections, re-tinted. Roofs, hoods and tops stay flat colour. The
    other seven models are unchanged. The F-150 photo is a Sport with a black hood and side
    graphics; they stay, because that's the photo.
92. **Porches carved out of the walls** (`data/porches.json`, `src/world/porches.ts`): five
    buildings whose Commons photos show a covered entrance: Weitzman Hall's arched loggia (three
    round arches in the projecting centre bay; its door moves there, it had been on the wall
    beside it), Steinberg-Dietrich's entrance set 2 m back under the glass bay, Meyerson's glass
    ground floor 2.2 m back under the upper floors, Van Pelt's ground floor 2.4 m back behind its
    piers (the entrance with its steps stays forward), and the ARCH's doors 0.9 m deep in a
    pointed-arch portal. The wall is rebuilt with real openings (piers, arches, jambs, soffits),
    a back wall with the doors and ground-floor windows, sides, a ceiling, a floor that follows
    the ground in front, steps where it's raised, and collision to match (walk in, can't walk
    through the piers or jump through the ceiling). Surfaces under the roof are lit by the sky
    only, dimmer. The rest of the wall above is untouched. Buildings that have a porch but no
    free photo of it are listed in `needPhotos` in the same file, not built.
93. **Nothing on the street stands on the bridge any more.** Round 16 moved the cars' drawing down
    under the Locust bridge, but their collision stayed up top: parked cars' boxes were placed on
    the highest surface (the deck), and moving cars shoved you out of their footprint whatever
    height you were at, so on the bridge you walked into invisible cars and got stuck. Parked
    cars' collision now sits on the street, moving cars only push you when you're on their
    level, and the "what's under my feet" check the player uses when stepping down looks from
    your height (it could otherwise snap you up onto the deck from the street). Street furniture,
    rack scooters, mulch beds and grass that stand on the ground do the same: on the street
    under the bridge, never floating on the deck (except on the ramps, where the deck is the
    ground). Tested: walking the whole span over 38th with three parked cars under it, and a car
    parked right under you on the deck vs on the street.
94. **Snappier scooter**: 0-10 m/s in about 1.3 s (was about 4), braking 13 m/s², and S keeps
    going into reverse at the same pull up to the full 12 m/s backwards (it used to crawl back at
    1.2 m/s). Steering is twice as sharp: a turning circle of ~1.3 m at 3 m/s, ~2.6 m at 6, 10 m
    at full speed (was 2.5 / 5.2 / 21 m), and you can turn on the spot. Reversing steers like a
    car backing up, with the camera still behind you.
95. **No black overcoat for the player**: it's gone from the outfit menu. The quarter-zip is the
    default now, and a saved overcoat (or `?outfit=overcoat`) falls back to it. People walking
    around still wear coats in their own colours.
96. **People everywhere, 2 per 100 m² of walkway.** The fixed counts (22 wandering + a 24-person
    Locust crowd) are gone. Around you, out to 95 m (60 m on phones), the walkways (paths,
    walks, sidewalks, crossings) hold 2 people per 100 m², placed by area so a wide walk gets
    proportionally more than a narrow sidewalk: about 100-125 people anywhere on campus (113 at
    the spawn, 104 on west Locust, 123 by Meyerson). Capped at 220 (70 on phones). The whole
    campus at that density would be ~6,700 people, which no laptop renders, so it's a bubble
    that moves with you, filled and emptied out of sight. People wander freely now (the Locust
    crowd used to stick to Locust); on Locust about half are on their phones.
97. **Locust stays full while you move.** People only appeared out of sight, so ahead of you down
    Locust's long straight view nobody could appear, and riding a scooter you used them up
    faster than they came back: an empty walk. Now people can also appear (a) where you can't
    see them because a building is in the way (a ray from the camera checks), and (b) in plain
    view 50 m or more away, fading in over half a second with a dither (no hard pop). The
    bubble of people also leans up to 35 m ahead of you as you move. Riding the length of
    Locust at full speed now keeps roughly 10-20 people on the walk ahead of you.
98. **Intro screen, and PS2 or nothing.** When the campus has loaded, the loading screen turns
    into the controls (keyboard and mouse, or thumbs on a phone) and waits for a click, tap or
    key before you're dropped in. The PS3 look is gone: it's PS2 or Regular. F switches the
    PS2 filter on and off (a PS2 switch under the menu button on phones), the intro says so,
    and the choice is saved. Everyone starts back on PS2 once with this update, whatever they
    had saved. Screenshot runs with ?hud=0 skip the intro.
99. **Intro in Penn's colours**: the loading / intro screen is Penn Blue (#011F5B) with a white
    title shadowed in Penn Red (#990000), a red loading bar and a red "start" button; subtitle
    "a PS2-style sim of Penn".
100. **Sound** (`src/audio/Sound.ts`), all synthesized with Web Audio: no sample files to license
     or download. Your footsteps change with the ground (brick, the bridge deck, concrete,
     asphalt, grass and mulch with a dry-leaf crunch), one per stride, with a thump when you land
     a jump. The scooter has a motor whine that climbs with speed and works harder on the
     throttle, tyre rumble (rougher on brick) and a kickstand clunk. The six nearest cars each get
     a positioned voice (engine note that rises and shifts gear with speed, tyre hiss), heard
     from the camera. A crowd murmur swells with the people within 18 m; the city hum is louder
     near streets; wind gusts; birds in the daytime away from traffic. It starts on the intro
     click (browsers only allow sound after one), goes quiet in the menu, map or another tab,
     and has a volume slider in the settings.
101. **Photo mode** (P, or 📷 next to the menu button): the HUD goes, and the camera flies free
     (WASD along where you look, Q / E down / up, Shift faster, mouse or right thumb to look,
     wheel or the slider to zoom 15-90°). Space (or Freeze) stops people, cars, leaves and
     trees mid-motion; H (or Hide me) hides you; a Time slider sets the hour (put back when you
     leave); F still toggles the PS2 filter. Enter, C or the shutter saves the frame as a PNG
     (penn-simulator-date-time.png), with a flash and a shutter click, and without any of the
     on-screen buttons in it. The camera stays within 150 m of where you're standing, since
     that's where the world is loaded and alive. P or Esc leaves.
102. **Huntsman's roofs, from Vedh's aerial photo + the LiDAR** (`data/roofs.json`,
     `src/world/roofs.ts`). The round tower is a brick drum (walls to the LiDAR eave, 44.9 m)
     with a three-step grey standing-seam metal crown (54.6 m at r 13 m, then a lower centre),
     and the 38th Street wing and the Locust Walk wing get stepped metal pitched roofs (three
     bands each) with brick gable ends, a stone coping and the tall brick pier at the gable, all
     heights measured from the LiDAR at build time. Buildings with a roof spec skip the generic
     parapet / tiers (BFLAG.customRoof). New wall kind 6 = metal roof (seamed, grey).
103. **The compass at 37th & Locust, from Vedh's photo**: a dark square slab squared to Locust,
     a light outer ring with 16 joints and N / E / S / W with their tops toward the middle, a dark
     band, an 8-point dark star (long cardinal points, short in-between ones), pink blocks and
     diamonds at the in-between points and a pink centre. Built in world space, so N is true
     north (the old one had N pointing south). It's its own mesh with an "inlay" material that
     pulls it toward the camera a touch more than the walk ribbons are pulled, follows Locust's
     ribbon height across the walk, and 37th Street's walk dips under Locust within 6.2 m of
     it; before this, Locust's bricks drew over the stone from most camera angles.
104. **Spawn on the compass**, looking west down Locust Walk (279°) into the golden-hour sun
     (282°). The build finds Locust's direction at the compass (placements.json spawn
     `at: "compass", toward: 270`).
105. **The Franklin statue**: John J. Boyle's 1899 seated Franklin (public domain), matched to
     Commons photos used as reference only ("Benjamin Franklin statue in front of College
     Hall.JPG", "Statue of Benjamin Franklin (College Hall).jpg", "Statue of Benjamin Franklin
     (UPenn).JPG"; nothing from them is in the game). The figure is the game's own person model
     posed seated with the ride IK and frozen (`Human.bake`), about 1.5x life: knee-length coat,
     long hair, stout, right hand on the right knee holding a tricorn hat upright against it,
     left hand on a cane by the chair arm, left foot forward, coat falling over the seat to the
     base. Bronze armchair; dark bronze plate. Granite pedestal: base slab, plinth, a die with
     corner piers ending in stepped consoles, a recessed panel on each face, a moulded cap. The
     panel is blank: we don't have the inscription's exact wording.
106. **Placards only show words**: placement labels that are just numbers (the bridge length, the
     compass's bearing, the Covenant stand-in's walk width) no longer pop up as a placard.
107. **Link previews and favicon**: description, Open Graph and Twitter card tags in
     `index.html`, with `public/og.png` (a render of the spawn) as the card image; an original
     compass favicon in Penn blue and red (not Penn's logo).
108. **Locust's low green railings are back, the whole length**: they'd silently stopped being
     built (0 runs) when the planting beds became their own mulch ground, since the railing only
     went where the ground was lawn. Now they run along both edges of Locust wherever a bed or
     lawn meets the walk, 40th to 36th (1,041 m of its 1,238 m of edges), with gaps where a
     path, plaza, street or building meets it and none on the bridge or its ramps (which have
     their own). 0.5 m, dark green posts every 1.4 m and a top rail, no hoops (item 50); solid,
     so on foot you hop them, and on the scooter you leave Locust at a gap.
109. **Served from https://upennsim.com** (Vedh's Cloudflare domain on GitHub Pages): `base` is
     `/`, and the link-preview tags point at upennsim.com. All runtime asset URLs go through
     `assetUrl()`, which follows `base`, so nothing else has a path baked in.
110. **Fixes from Vedh**: the heart turned 90° to face College Hall; the mop bench faces the 37th Street walk beside it; College Hall's porch raised per his photo (floor 2 m up 12 steps, a 4.9 m pointed arch, walls to 8.2 m with the gable peak at 11.8 m, 2.6 m deep).
111. **Flying (Y)**: a toggle, not a vehicle. You take off to 25 m above the ground (Vedh suggested
     ~10 m, but Locust's LiDAR trees run past 20 m and 10 m parks you inside the canopy), Space/E
     climb and Q descends (1.5 to 150 m), 12 m/s or 30 m/s with Shift. The held height follows the
     terrain, not roofs, and the capsule still collides, so walls and roofs stop you. The body tips
     forward with speed (to ~75°, pivoting at the hips) into a right-arm-up flying pose; Y again
     drops you in the jump clip's air pose. The follow camera hangs 70% further back while flying.
     Touch: a Fly button; holding ⤒ climbs. Not done: Vedh's Huntsman and Penn Museum photos as
     textures (facades are shader specs, and the photos are angled, sunset-lit and tree-blocked).
112. **Huntsman's tower, from Vedh's sunset photo**: the drum roof is now a flat ledge at the wall
     (with a railing) and three steep bands of standing-seam metal with short rust-brown risers
     between them, to a broad crown. The band radii are read off the photo (they match where the
     LiDAR's slope changes); every height still comes from the LiDAR (`drum.tiers` in
     data/roofs.json, roof kind 3 in src/world/roofs.ts). The old mesh blended this into one cone
     with an overhang, which read as a dome. Real metal roofs are darker (they read light grey in
     the shader). The tower's walls get their own facade (`drum` in data/facades.json): a plain
     3.9 m parapet, a 7.1 m top floor of deep-set openings (frame "recessed" now sits 0.6 m back)
     between brick piers, and floors of 4.3 m below on the same 4.5 m bays. The tower is built
     with one wall face per bay (`drum.bays`: 33), since the shader puts a whole number of window
     columns on each face.
113. **The Penn Museum's Warden Garden, from Vedh's photo** (src/hero/museumGarden.ts, a placement
     laid out from the OSM path along the terrace, `fixed` so it isn't nudged off the museum):
     the entrance pavilion's brick gable (eaves and apex from the LiDAR) with ornamental diamond
     bands, a round window with a six-pointed star, a white marble arch and cartouche over a tall
     wooden door, and a vestibule with an arched door and lanterns below; a terrace 0.85 m up
     (LiDAR) with an urn-topped brick wall and short flights where the paths meet it; a long pool
     with a fountain and dry grasses at its far end; clipped hedges, cafe tables, a mulch strip
     with a granite bench; and the flights down to South Street either side of the gatehouse (OSM;
     the garden is ~2.8 m above the sidewalk, Vedh's "10 ft"). Left out: the bronze statue at the
     lower door (an artwork) and the lettering above it (not legible).
     To make room, two small general features: data/cuts.json cuts a piece out of a footprint
     before the LiDAR height tiers (`clear` also drops OSM stairs and generated doors in it), here
     the city footprint's full-height box in front of the pavilion; data/paths.json marks footways
     as brick whatever OSM says (the garden's paths are tagged cobblestone, brick in the photo).
     The museum's "hip roof" override is gone: it skipped the LiDAR height tiers, so every part
     stood at one height and the two-storey wings round the garden were as tall as the pavilion.
     They now stand at their LiDAR heights, with the hospital behind, as in the photo.
114. **Street sidewalks, from Vedh's photo**: no lawn between a curb and its sidewalk. Every street
     with sidewalks is paved 5.2 m past the curb (was 3 m), and its first ~2 m is a band of grey
     granite setts (new ground type 11) that the street trees stand in, each in a 2 x 1.1 m pit
     of bare soil (type 12, stamped once the trees are placed). The band stops short of
     intersections (junctions = street vertices with 3+ arms; the gap reaches the widest street
     there + 6 m) so the corners stay concrete. Where OSM maps a sidewalk further back than that,
     the gap to the curb is paved too (up to 11 m from the curb; anything wider is a real lawn).
115. **Multiplayer, on Cloudflare's free plan** (server/, src/net/, src/ui/Chat.ts, shared/mp.ts).
     A Worker with SQLite-backed Durable Objects: one per room of 50 (a full room points to the
     next), using the WebSocket hibernation API so an idle room sleeps; keep-alive pings are
     answered by Cloudflare without waking it. The free plan counts what players send (20
     incoming messages = 1 request, 100k requests a day) and not what the server sends, so a
     player only sends when the others would otherwise see them wrong: they're carried along at
     their last speed and direction, and a message goes out when they drift 25 cm off that,
     turn, change speed or stop, or start or stop flying / riding / falling (at most every
     250 ms). Standing still sends nothing; walking straight about one every two seconds. The
     room sends everyone's changes back in batches 5 times a second. Names are generated
     ("Quaker 1234"), looks are the outfit and skin each player picked, NPCs and cars stay local.
     Open chat (Vedh): every line goes through shared/chatFilter.ts, in the game and again on the
     server; a line it catches isn't sent and locks chat in that browser (localStorage; the
     server also locks that connection and honours the lock on reconnect). The filter undoes
     leetspeak, look-alike letters, accents/zalgo, zero-width characters, spacing and stretched
     letters; long slurs match anywhere, short ones as whole words, with an allowlist of
     innocent words (tested against ~40 dodges and ~60 innocent phrases). Lists live ROT13 in
     tools/chatFilterGen.py. The visit counter is the same server: once per tab session, shown
     on the intro; it's saved on every visit (a once-a-minute save would lose counts whenever
     the object went to sleep). No accounts; nothing about players is stored but the count.
116. **Multiplayer or solo, on the intro** (Vedh): two buttons instead of "click anywhere".
     Solo never opens a connection (nothing sent, nothing counted against the free plan but the
     visit). The last pick is remembered (localStorage) and highlighted; arrows / A / D switch,
     Enter or Space starts. With ?mp=off there's only a Start button. Switching means reloading.
117. **Body, hair and hair colour for the player** (settings, next to Outfit and Skin tone). The
     NPCs already had two builds (the default, and narrower shoulders and waist, wider hips, a
     bust) and six hairstyles; the player was stuck with the default build and short black hair,
     so every player read as a man. Now any build, any hairstyle (short, buzz, curly, long,
     ponytail, bun) and any of six hair colours go with any outfit, and they're synced in
     multiplayer (the look is [outfit, skin, body, hair, hair colour]; an older game's two-number
     look still works, the rest default). Labelled Masculine / Feminine, which is how players
     will look for it.
118. **Your own name tag and chat bubble** (Vedh): in multiplayer you now see over your own head
     what the others see (your generated name; what you last said, for 5 s plus a bit per
     character, same as theirs). Also fixed while testing: opening chat focused the box a tick
     late, and the map key still worked behind it, so a fast "m" opened the map; the box now
     takes focus at once and the game ignores every key while it's open.
119. **Other players on the map** (Vedh): a blue dot per player in your room on the minimap and
     the big map, with names on the big map when there are 15 or fewer or you're zoomed in under
     ~450 m across; the big map redraws 4 times a second while open so the dots move. It draws
     what the game already has for their bodies, so it adds no messages and nothing to the free
     plan's limits. Only your room shows (rooms don't talk to each other).
120. **Huntsman and Steinberg-Dietrich, from Vedh's photos** (src/hero/wharton.ts).
     Huntsman's tower now stands on the ground (`drum.ground`: cut out of the main piece) so its
     own bays run all the way down: a two-storey orange sandstone base, six floors of 2x2
     windows with light frames, the top floor's openings with a grey metal sunshade across their
     upper third (placement huntsman-hoods). The brick-pier timber pergola beside the tower
     (huntsman-pergola): where and how tall from the LiDAR, a 12 m strip just east of the tower,
     outside the footprint (the old note putting it on 38th St was wrong: that's street trees).
     The Locust Walk entrance (huntsman-locust): glass wall between orange sandstone piers, two
     pairs of steel doors with the name on the frame, topiaries; placed where the footpath from
     Locust Walk meets the south wall (OSM has no entrance tag, so that's the best evidence).
     Steinberg-Dietrich's front (sdh-front): the LiDAR has the terrace 0.8 m over the walk and the
     pergolas ~5 m tall, ~15 m long, ~4.5 m deep in front of each wing; built with white columns,
     planter walls, steps up the middle and the glass bay over the recessed entrance (the porch's
     floor now sits at terrace level). Its windows are wider and shorter, per the photo.
121. Round 36 — stale buildings and the Huntsman walkway. The "multiplayer has the old museum"
     thing wasn't multiplayer: the world files (chunks/*.bin etc.) keep the same names every build,
     so a tab that had cached them kept serving old geometry. build:data now fingerprints its output
     (sha1 of every file, first 12 hex) into manifest.build; the manifest is fetched with
     cache:'no-store' and every other data URL gets ?v=<build>, so a new build means new URLs.
     Identical data gives the same fingerprint, so unchanged builds stay cached. data/paths.json
     gained "add" for footways OSM doesn't have; the first is a 6 m grey walk from Huntsman's Locust
     doors north to Locust Walk (endpoints from the huntsman-locust placement and the Walk's line).
122. Round 37 — "2 here" but nobody on the map. Someone could be in the room with no position:
     a tab in the background doesn't run frames, so if its connection dropped and came back while
     hidden it said hello and never said where it was (counted, no dot, no avatar). And a dead
     client (laptop shut, wifi gone) stayed "here" until Cloudflare noticed, which can take ages.
     Fixes: hello now carries where you are (velocity zeroed) and the server passes it on in the
     join, so everyone's placed from the start; a tab in the background for 60 s (AWAY_MS) leaves
     the room and rejoins when you come back to it (with a fresh Quaker name, same as a reload);
     the server drops any socket that's sent nothing, not even a keep-alive ping, for 2 min
     (IDLE_MS), checked when someone joins and every 30 s while anyone's moving, so it costs no
     extra requests. Needs a server redeploy.
123. Round 38 — 1920 Commons from Vedh's photo (Locust Walk front). It was a white box with a
     single dark door under a dark glass wall. Now: light concrete base (4.45 m) with panel joints,
     a glass band round the curve to 7.2 m, silver metal panels to the roof (joints 0.62 x 1.5 m);
     CLASS OF 1920 COMMONS big (0.5 m letters) on the concrete over two pairs of light-framed glass
     doors set back 1.5 m under it (porches.json; the depth is a guess); and the glass centre bay
     over the entrance glazed up to a wood soffit (src/hero/commons1920.ts). The real bay is set
     back into the wall; ours has its jambs and head standing out instead, which reads the same
     from the walk. New facade option "panels" (joint sizes per band, texel 25 of the facade
     table, FAC_W 26) and door style glass-white. The porch now centres on the middle of a
     building's photo doors when there are several on that wall.
     Found on the way: the Locust Walk bridge deck (straight OSM line, 8 m wide) runs right along
     the front, its south railing inside the wall. Carving the entrance exposed it across the
     doors, so build-data now opens the railing and curb wherever a photo door is within ~1 m of
     the deck's edge (placement gaps). LiDAR has that front's roof ~1.3 m lower than the game
     (19.9 vs 21.6 m: the build's roof tiers can't split levels under 3 m apart), so the panel band
     is that much taller than the photo's; the other walls of the building are a guess (same
     cladding).
124. Round 38b — 1920 Commons' heights, fixed (Vedh: doors stunted, lettering too low). Two
     mistakes. (1) Everything was measured from the ground under the Locust Walk bridge, but the
     entrance is at the deck's level, ~1.1 m higher (build: door sills 10.65 m, deck 11.70 m), so the
     bottom metre of the doors and the whole front was buried under the deck. Photo doors within a
     metre of the deck's edge now stand on the deck (build-data deckAt, from the bridge's LiDAR
     profile), and their porch's floor is the deck's with no steps (a negative porch floor = level
     with what's in front). (2) The photo's scale: the door pairs are standard 6 ft doors, not 2.2 m,
     i.e. ~60 px/m, which is also the only scale where the panels running off the top of the photo
     fit under the LiDAR roof. Re-measured from the entrance floor: doors 2.25 m, the lettered beam
     2.4-3.75 m (letters ~0.45 m, ~9.7 m long), glass band to ~6 m. And the centre bay isn't glazed
     higher: it's set back, the wood strip being the overhang's underside seen from below. Now one
     recess (porches.json, 5.2 m wide, 6 m tall, 1.3 m deep — the depth is a guess) with the doors at
     the back, and src/hero/commons1920.ts draws the beam across it (back to the glass, as the floor
     above), the glazing behind, the soffit and the lettering. Facade bands are counted from the
     ground, so they're the photo's heights + 1.05 m. Dropped the photo 'lines' here: the build
     turns them into real ledges measured from the building's lowest corner (6.5 m, by Spruce), not
     the ground at the wall like the painted bands, so on this sloped site they came out as a slab
     across the front. That mismatch is a general bug for facades with lines on sloping sites; not
     fixed here.
125. Round 39 — rain (R, or ☂ on phones). Vedh's picks: just on your own screen (no server change),
     steady rain, puddles in low spots campus-wide, an umbrella for you automatically.
     - Weather.ts ramps four levels: rain falling (2.5 s), overcast (5 s), wet (8 s on, 40 s to dry),
       puddles (15 s to fill, ~70 s to drain), read by the shaders as uRain / uWet / uPuddle. ?rain=1
       starts in it, already soaked.
     - Sky: TimeOfDay.overcast greys the palette, cuts the sun ~90% (shadows fade with it), lifts
       the sky light, pulls the fog in (never under 45 m: the haze term ramps from 40 m), and at
       night adds the orange-grey glow of a city under low cloud. The sky shader closes the clouds
       into a grey lid and hides the sun, moon and stars.
     - Drops: 9000 thin quads (4000 on phones) in a 44 x 26 m box round the camera, fixed in the
       world, moved entirely in the vertex shader, slanting with a gusting wind. Double-sided (each
       quad's winding depends on the view; one-sided they were all culled). Splashes: a pool of rings
       re-placed round you on paving and the bridge deck.
     - Ground: paving darkens and picks up the sky at low angles; lawns, beds a little. Puddles:
       build-data writes puddles.bin (1 m) from the LiDAR ground against the average paving within
       6 m (paving only, so Locust sitting below its lawns isn't a puddle, but gutters, plaza dips
       and road sags are), plus an oval at each foot of the Locust bridge (asked for by name). The
       shader fills the deepest spots first as the level rises, with ragged edges and rain rings.
       No reflection pass: the reflected ray is walked across the contact-shadow map, and where it
       meets a building (taken as ~14 m tall) the puddle shows a dim wall, with lit windows after
       dark; else the sky. Not on the bridge deck (it drains) or the curbs. Walls a shade darker,
       more near the ground; trees too.
     - People: 58% have an umbrella (black most, then navy, grey, Penn red/blue, red, green,
       yellow, plum) and walk on with it; the rest put phones away and run (3-4.2 m/s). Each
       reacts a moment after the last. The umbrella hangs off the right hand bone and is turned
       upright every frame (the inverse of the rotations down the arm), with the arm posed so the
       shaft runs up past the chin over the middle of the head. You get a Penn one (not on a
       scooter or flying); other players get one on your screen when it's raining on your screen.
     - Sound: a hiss, a crackle of nearby drops, drumming when you've an umbrella up, louder tyre
       hiss, splashier steps, no birds.
     - Not done: rain falls through the bridge deck and overhangs (there's no roof map).
126. Round 40 — patios. Unmapped ground on campus became lawn, and OSM maps campus walks as lines
     (paved to their width) but almost none of the plazas, patios, courtyards and forecourts round
     them (a census of OSM areas found a handful). Source: the City of Philadelphia's impervious
     surfaces (2015, traced off 3" leaf-off aerials; PASDA pasda/CityPhilly/MapServer/11), which
     has every paved walking surface ('sidewalks' 2210, the whole campus walk network as a few
     big polygons with the lawns as holes), 'slabs' 2220 (patios, terraces, courts, turf), parking
     2200, driveways 2230, alleys 2240. scripts/fetch-paving.ts pulls them into data/raw (gitignored,
     like the other raw data). build-data lays 2210/2220 at a build-only layer under every mapped
     layer but over lawn, then merges it into `path`; parking, driveways and alleys go in as parking.
     OSM sports areas (stadium, track, pitch, sports centre) are kept clear, or Franklin Field's
     track came out as concrete pavers. Tested here on a 0.5 m rendering of the same layer
     (the sandbox can't reach PASDA; the vectors come from the fetch): 14.9 ha of lawn became
     paving, lawns on College Green etc. stay lawn. Caveats: 2015 data; buildings and OSM win
     where things changed since, but a lawn planted on old paving would come out paved. All of it
     uses the `path` paving look; the map doesn't say concrete vs brick vs bluestone.
127. Round 41 — the Quad. The city has the Quadrangle as one footprint (it was one box all round
     with guessed gates, and its building took the name "McClelland" from OSM); OSM has its 39
     houses one by one, and the passages through them as tunnel / building_passage footways.
     scripts/lib/quad.ts shares the footprint out between the houses (each takes what lies within
     1.8 m of its OSM outline, first come first served; leftovers go to the nearest), labels every
     edge outside wall or party wall (with whom), and reads each house's height off the LiDAR's top
     surface: ridge = 95th percentile, eave = 40th percentile of a strip 0.3-1.5 m inside its
     outside walls. Flat if the edges are as high as the top; sloped all round up to a flat top
     where the top 40% sits within 60 cm (Ashhurst, Magee, Warwick, McIlhenney, Butcher, Class of
     '28); otherwise pitched. The result goes in manifest.quad; src/hero/quad.ts draws it:
     - Walls on every outside edge from below the ground to the house's own eave, with the photo
       facade 're:^The Quadrangle$' (red brick, light mullioned windows: spacing a guess). A party
       wall with a neighbour 2.5 m+ lower is a facade above it (Bodine and Morris over the Junior
       Balcony, Provost Tower over its wings).
     - Roofs: a weighted inset of the house's outline simplified to 1 m (outside edges move in,
       party edges stay, as deep as it stays valid, capped at 7.5 m), slate slopes up to the
       ridge, a lid at the eave under it. Short square wing ends get a shaped Jacobean gable
       (three curved tiers, coping, finial, attic window: shape generic, not from a photo).
       Wall dormers every ~5.4 m on long slopes, a chimney stack on most party walls, a stone
       cornice. Hero geometry is now told its base (HeroContext.base) so it can stand on the
       real ground; the old heuristic builder is kept for a build without OSM.
     - The seven passages OSM maps (Fisher Hassenfeld Gate, Morgan, Speakman/Morris, Ward, Provost
       Tower, Thomas Penn) plus Foerderer to the Little Quad (data/quad.json: OSM has its steps but
       no passage): Tudor-arched where the opening fits on its wall, a framed cut where it sits on
       a jog; stone-lined, flagged, lit, the floor is the ground (so it ramps). All walked through.
     - The War Memorial Tower (photoLandmarks.ts) scaled to the LiDAR (its parapet ~25.5 m over
       the gate) and set square to Spruce (on the frontage simplified past the jog the gate sits
       at). Provost Tower: its share at its LiDAR height, crenellated.
     - The Junior Balcony is McClelland Hall's flat roof (LiDAR 4.2 m, the Lower Quad 0.25,
       the Upper Quad ~3.8): a deck you can walk on with a balustrade round its open sides. The
       terrain under it is held below the deck and dropped to the Lower Quad in front of it
       (hidden under the deck's last 2 m). The North and South Steps are two flights each
       (data/quad.json, heights from the LiDAR; their heights are now fixed in the stairs data,
       flag 2, instead of read off the 2 m ground); the landings at their tops are levelled after
       the paths (the walk along the North Steps smoothed them away). Where you step up onto the
       deck from the landings is a guess (gaps in the balustrade, two treads).
     - Courtyard trees from the LiDAR canopy (peaks 6 m+ over the ground, 5.5 m apart, 2.5 m off
       the walls), no random ones; the Little Quad's iron fence along Hamilton Walk with a gate.
     Guesses flagged: window spacing, the gable shape and which ends get one, the balcony gaps,
     the landing outlines, McClelland's face (generic windows).
128. Round 42 — Quad gates, the Quad's walks, Locust's bench pockets, Houston Hall's Spruce front.
     - Gates: you could slip past the edge of a passage's opening into the hollow building, and
       snag on corners. Probed with 87 approaches (every passage end, seven angles each way, starts
       clear of the buildings): the fixes are (1) each passage cuts every outside wall in its
       strip within 1.6 m of either end, not just the edge its OSM point is on (they sit on jogs
       and where two houses meet); (2) the passage's sides are solid 0.5 m slabs run out to where
       each side line crosses the outermost wall; (3) ColBuilder.quad drops walls of no length (a
       zero-length wall is a pole you stop dead on; one stood in the Memorial Gate's inner mouth).
       Also OSM steps inside the Quad's footprint are skipped (Foerderer's sat in its passage).
       All 87 pass, plus the balcony route and both flights of steps.
     - The Quad's walks (Vedh's photo): every OSM footway in its courtyards is paved with dark grey
       pavers edged with light granite (walk style 4; OSM tags the Lower Quad's as brick: overridden,
       on Vedh's "every main walk"). Where a range is within 6.5 m on one side, that side gets a
       ground-cover bed up to the wall with small multi-stemmed trees (new prop), the other a 2.4 m
       strip of granite setts with tall trees every 6 m and a backless slatted bench (new prop)
       square to the walk between each pair; the city's ragged paving outline is kept off the lawn
       beyond. Not over the steps and landings, no trees or benches within 4.5 m of a passage. Each
       house got a round-headed oak door in a stone surround with lanterns, on its longest
       courtyard wall (which wall is a guess). LiDAR courtyard trees within 4.5 m of a row tree go.
     - Locust's bench pockets: each OSM bench / waste basket within reach of Locust's edge stands in
       a pocket cut into the bed (2.3 x 0.95 m for a bench, 1.2 x 0.85 for a can), paved like the
       walk (the ribbon carried out), sunk to the walk's level, the curb run round it, the thing
       flush with the walk and facing it. OSM has only 3 benches and 10 cans along Locust; 7
       pockets came out (the rest overlap, sit at a walk's end or on a crossing path).
     - Houston Hall (Vedh's photo of the Spruce front): the entrance was on the wrong wall (the
       longest south wall, the west wing); now the footprint's little canted bay. Tudor-arched oak
       double door, lanterns, four-light window over it, curved parapet gable with a window, ball
       finials and a red-and-blue flag (no arms on it); quoins up the front's corners; two-storey
       canted bays on the wings' inner faces; a terrace on a rubble wall between the wings with a
       balustrade of turned balusters and ball-finialed piers, seven steps (the lowest splaying
       out) split by an iron handrail, set 1.25 m over the pavement (HeroContext.base, so it sits on
       the real ground); dormers over the recessed bays. Guesses: the terrace's depth and height,
       the bays' size, the flag's design.

129. Round 43 — intersections (Vedh: "a lot of them r glitchy"). Surveyed the 50 core junctions
     from above and 44 corners at eye level; what was wrong and what changed:
     - Slits and ledges between paving: sidewalk, path, setts and tree pits each sat at their own
       height (1.2 cm apart by priority), so every seam between two kinds of paving was a slit you
       could see the dirt through, or a lip. All paving is now one level (6 cm), with mulch, sports
       fields and lawn a little lower; where a raised region ends against lower ground it gets a
       little vertical face (buildSkirts) so there's no gap under its edge.
     - Feet at curbs: where you are on the ground was looked up on a 1 m grid, so the curb's step
       could come up to 70 cm before or after the drawn curb (floating over the asphalt or sunk in
       the kerb at corners). Cells where the ground steps are now looked up exactly, against the
       ground triangles that touch them.
     - Slivers: where mapped sidewalks, road buffers and corners don't quite meet, the region
       clipping left strips of sidewalk, lawn or plain ground under 1.2 m across (or under 1.5 m²)
       between bits of asphalt, curbed both sides; some grew a street tree in the road. A strip
       with asphalt on 70% of its edge, and real road on at least 25%, is now road (189 of them,
       720 m²). Embedded trolley track counts as asphalt; parking doesn't (a planted strip between
       a road and a lot is real), and lawn between the Amtrak tracks by Penn Park stays lawn.
     - Medians: 38th St / University Ave are mapped as two one-way carriageways, which leaves a
       narrow raised strip between them, and you stepped up a curb in the middle of the zebra.
       Kept the strip (OSM maps a dual carriageway where there's a physical divider; its width
       here is a guess from the buffers), but a crossing over a raised run under 6 m between
       asphalt now gets a 3.4 m cut through it at road level, like a real median cut-through
       (12 crossings). Whether each of those medians has a cut in real life is a guess.
     - Zebras: bars were laid every 0.9 m from the crossing way's start, so one end could leave up
       to a metre of bare asphalt before the curb. Now spaced evenly over each stretch of asphalt
       with the first and last 0.3 m off the curbs, and across trolley track.
     - A door stood on the pavement at 39th & Chestnut (Hamilton Court's corner): crossings'
       ends counted as "a path meets a wall here" for doors. They don't any more (21 doors fewer,
       all at crossing ends).
     - Checked and left alone: the "boxes in the road" over some crosswalks are signal heads on
       their mast arms seen from above; the tan planks in the air are falling leaves close to the
       camera. Quad gates re-probed (87/87); walks across the median cuts both ways.

130. Round 44 — grime on the sidewalks (Vedh asked for "some grime/dirt"). Done in the ground
     shader, in world space so nothing repeats, on sidewalks and (at 60%) the concrete paths:
     each slab weathers its own shade, about 1 in 14 is a pale newer pour; dirt packed into the
     joints with a dirty margin along them; brown-grey blotches at two sizes, heavier on some
     stretches than others; a rust or oil stain on about 1 slab in 12; a wandering hairline crack
     on about 1 in 5; flattened chewing gum, a couple of cm across, about 0.6 per m² (more on the
     grubbier stretches); and the concrete's grain up close. Gum, cracks and grain fade out with
     distance so they don't shimmer. The rates are my guesses, not counted off a real street.
