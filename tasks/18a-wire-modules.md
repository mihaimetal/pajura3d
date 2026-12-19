# Task 18a: wire in vegetation.js, facades.js, models.js + #pajurei24 view

Split of task 18 (keeps context small). Reference photo (compare only, never copy pixels into the app):
`.shots/ref/real-pajurei-24.png` and old 3D shot `.shots/ref/3d-pajurei-24.png`.

Read the header comments of `web/vegetation.js`, `web/facades.js`, and `web/models.js`, plus `tasks/review-helium-1.md` items 8, 11, 12, 13.

## Goals

1. **Add hash `#pajurei24`** in `web/app.js`: eye height (~2.5 m) on Strada Pajurei near scene `(330, 272)` looking east along the street towards Bl. F13 and Bl. E9 (with retail complex `w45515151` on the right), matching `.shots/ref/real-pajurei-24.png`. Keep all existing hashes working.
2. **Wire in `web/facades.js`** for blocks of flats (review item 12 + fix item 8):
   - In `web/app.js`, call BOTH `buildDetailedBuildings` and `buildBlockFacades` with the **full unfiltered** `sceneData.buildings` array so indices stay aligned for `pick()` (do NOT follow the `list.filter(...)` snippet in `facades.js`'s header comment — that shifts indices).
   - Add a `skip` predicate option (e.g. `opts.skip = isBlockOfFlats`) inside `web/detail.js` so `detail.js` emits no geometry for blocks of flats while keeping its array indexing intact.
   - In `web/facades.js`: fix the sRGB-in-linear shader literals (review item 12: convert hardcoded window frame/glass/reflection colors to linear space with `pow(c, vec3(2.2))` so frames and glass do not wash out) and replace the two `axisBox()` calls (entrance steps and AC units, review item 8) with `orientedBox()`.
   - Make sure blocks read as realistic light-to-mid concrete grey (not charcoal) with night lit windows toggled cleanly.
   - Also keep `bld-pick` / hover highlight / building info panel working on both detailed buildings and blocks.
3. **Wire in `web/vegetation.js`** (review item 11 + trees between blocks from task 17):
   - Replace the inline icosahedron/cone tree builder in `web/traffic.js` (or move tree building to `app.js`/`traffic.js` cleanly) with `createVegetation(THREE, ...)`.
   - Seed the 111 real OSM trees from `data.trees` in `scene.json`.
   - Place dense, mature street trees (12-20 m tall, lime/chestnut/plane/poplar/birch/maple/spruce mix, overhanging the road) along residential/tertiary/secondary streets (including Strada Pajurei near no. 24), in parks/woods, AND **in the open courtyards between blocks of flats** (task 17: not on roads, pavements, parking, pitches, or buildings; 3-4 m clear of facades; keep `entrances` clear; deterministic/seeded).
   - Add clipped hedges along pavements next to green areas (and along the left pavement of Strada Pajurei 24 where it matches the photo).
   - Drive `veg.update(t, camera)` in the render loop and `veg.setNight(nightMode)` on night toggle, and expose/dispose cleanly.
   - Keep trees off carriageways (preserve the `insideExtendedCarriageway` spawn guard) and keep trunks seated on the ground/pavement.
4. **Wire in `web/models.js`** (review item 13):
   - Replace the stacked-box cars, rigid buses/trolleybuses/trams, and blocky T-pose people in `web/traffic.js` with `createModels(THREE)` (`hatchback`/`sedan`/`estate`/`suv`/`van`/`taxi`, realistic Bucharest colour mix heavy on white/silver/grey/black + some blue/red; 18 m articulated bus/trolleybus with poles and tram clearly distinct; animated pedestrians in muted clothing colours with bags).
   - Keep the Task 15 night lighting working: headlight beams, red tail lights, bus light bars, `lampHead`/`lampTail` anchors visible only at night.
   - Fix `bagGeom` missing per-instance walk attributes in `models.js` if still missing (review item 7 note).
   - Check that trolleybus poles sit nicely and moving/parked vehicles use the new models cleanly.
   - Keep the `on-carriageway` audit at `0`.

## Checks & outputs

- Edit only `web/` (do NOT edit `web/scene.json`, `scripts/`, `data/`).
- Syntax check all edited JS files (`node --check`).
- Take verification screenshots (use `HWGL=1 BASE=http://localhost:8777 node .shots/h/shot.js ...`; fall back to SwiftShader if headless GPU is disabled as in previous runs):
  - `.shots/pajurei24-r1.png` (`#pajurei24,sim=12`)
  - `.shots/pajurei24-r1-dridu.png` (`#dridu,sim=7.5`)
  - `.shots/pajurei24-r1-street.png` (`#street,sim=12`)
  - `.shots/pajurei24-r1-night.png` (`#pajurei24,night,sim=12`)
  - `.shots/pajurei24-r1-overview.png` (`#overview,sim=12`)
- Open EVERY screenshot and compare `.shots/pajurei24-r1.png` side-by-side with `.shots/ref/real-pajurei-24.png`. Verify zero `pageerror` / runtime errors, `[traffic] on-carriageway:` counts, tree/hedge/car counts, and that `pick()` works on a block.
- Note what remains for task 18b (retail pavilion `w45515151`, dense perpendicular parking + bay lines, poles/span wires/signs, red bus bays, road materials, overcast preset).
- Leave no Chrome or `http.server` running. End with a short summary.

**Never block on a background process:** start the web server as `timeout 1800 python3 -m http.server -d web 8777 >/dev/null 2>&1 &`, never wait for or read the output of a background server, and kill it when done.
