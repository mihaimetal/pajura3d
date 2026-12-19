# Task 18a3: render trees with vegetation.js (+ courtyard trees, hedges)

Part of task 18 (split small so it fits). Edit `web/traffic.js` (tree section only) and at most 3 lines of
`web/app.js`. Do not touch `models.js`, `facades.js`, `detail.js`, `scene.json`, `scripts/`, `data/`.

Read only what you need: `web/vegetation.js` lines 1-40 (API), `web/traffic.js` lines 100-115 (tree constants) and
the tree section lines ~2239-2392 (`// ---- trees` up to `// ---- parked cars in lots`), plus `grep` for
`trunkMesh|crownMeshes|nTrees|treeXs` to find every other use. Do not read the rest of traffic.js.

## Goal

1. **Keep the existing placement** (row trees along streets, park/wood scatter, all spawn guards incl.
   `insideExtendedCarriageway`, `treeOwn`, the on-carriageway audit). Replace only the RENDERING: instead of the
   icosahedron/cone `trunkMesh` + `crownMeshes`, create `const veg = createVegetation(THREE, { night })` and call
   `veg.addTree(x, z, { species, height, seed: i })` for each placed tree, then `scene.add(veg.build())`.
   Map the old species 0/1/2 to a seeded mix: 0 -> lime/chestnut/plane/maple, 1 -> poplar/birch, 2 -> spruce.
   Heights 12-20 m for street trees (old `scale` can drive it). Trunks must sit on the pavement/ground (the old Y).
   Remove the old tree geometries/materials and their dispose entries; keep any arrays other code still reads.
2. **Real OSM trees**: if `sceneData.trees` (or `data.trees`, check scene.json keys with a one-line python/node
   command, do not read the file) holds points, add each as a tree too (scene [x, y] -> world (x, -y)).
3. **Courtyard trees between blocks of flats** (old task 17): scatter extra trees, deterministic (seeded rng),
   in open land between residential buildings: at least 4 m from any building footprint, not on a road/carriageway
   (reuse the existing guards), not in parking areas or pitches, not within 3 m of an entrance. Aim for a believable
   density (roughly one tree per 150-250 m² of open courtyard), capped (e.g. 2500) so performance stays fine.
4. **Hedges**: `veg.addHedge(polyline)` along a few pavement edges next to green/park areas, offset ~0.6 m from the
   pavement edge on the side away from the road, including the left (north) pavement of Strada Pajurei around scene
   (300-380, 270-280). Keep it modest (total hedge length a few km at most).
5. Wiring: in `traffic.js` `setNight(n)` call `veg.setNight(n)`; in `dispose()` call `veg.dispose()`; expose `veg`
   on the object `createTraffic` returns. In `web/app.js` render loop next to `traffic.update(...)` (~line 1392) add
   `if (traffic && traffic.veg) traffic.veg.update(clock.elapsedTime, camera);` and the same in the `sim=` step loop
   (~line 1819) using its sim time.

## Check

- `node --check web/traffic.js web/app.js` (one file per call).
- Serve: `timeout 900 python3 -m http.server -d web 8778 >/dev/null 2>&1 &` (never wait on it or read its output).
- Screenshots with `HWGL=1 BASE=http://localhost:8778 node .shots/h/shot.js <hash> <out.png>`:
  `.shots/18a3-pajurei24.png` (`#pajurei24,sim=12` — if that hash does not exist yet use `#streetres,sim=12`),
  `.shots/18a3-start.png` (no hash), `.shots/18a3-overview.png` (`#overview`), `.shots/18a3-night.png` (`#street,night`).
- Open every PNG. Confirm: trees look like mature leafy trees, none stand on roads or inside buildings, courtyards
  between blocks are green with trees, no `pageerror`, `[traffic] on-carriageway:` trees count still 0 (print all
  console lines with a tiny puppeteer-core script from `.shots/h/node_modules`, then delete the script).
- Kill the server and any Chrome you started. Short summary: tree counts (rows / park / OSM / courtyard), hedge
  length, screenshots, anything left.
