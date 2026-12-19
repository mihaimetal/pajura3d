Read-only review of the Pajura 3D viewer (no files were modified). Items 1–8 are real bugs, leaks, or breakage risks; items 9–10 are performance issues; items 11–15 are the 5 highest-impact realism changes (aligned with `tasks/18–20` and what is already in `web/scene.json`).

---

### Real Bugs, Leaks & Breakage Risks

1. **Swapped normals in `orientedBox()`** — [detail.js:235-238](web/detail.js#L235-L238)
   - **What is wrong:** The vertex quad order goes `(-d,-n), (+d,-n), (+d,+n), (-d,+n)`, so the `B→C` edge is the `+d` face and `C→D` is the `+n` face, yet `B→C` is given normal `[nx, 0, nz]` and `C→D` is given `[dx, 0, dz]`.
   - **Why it matters:** Every balcony slab, entrance canopy, and rooftop lift housing across the detailed buildings receives inverted/sideways Lambert shading.
   - **Fix:** Swap the normals on lines 236–237 (or reuse the corrected `orientedBox()` vertex order already written in [facades.js:246-249](web/facades.js)).

2. **Double-direction spawning on already-directional transit routes + hardcoded route sign** — [traffic.js:1165](web/traffic.js#L1165), [traffic.js:1199](web/traffic.js#L1199)
   - **What is wrong:** `scene.json` already contains two separate `transit` entries per line (one per direction for trolleybus `86` and trams `3`, `24`, `45`), yet `traffic.js` loops `for (const dir of [1, -1])` on every entry and hardcodes `'86'` on the destination display.
   - **Why it matters:** It spawns 2× as many transit vehicles as intended and drives half of them the wrong way along one-way route polylines/opposite tracks; any future trolleybus line will also display `86`.
   - **Fix:** Deduplicate routes by `mode:ref` before spawning both directions, or spawn only `dir = 1` on directional OSM entries. Pass each route's `ref` into `makeRouteTexture` instead of hardcoding `'86'`.

3. **Hardcoded Y elevations bury street trees and float parking-lot cars** — [traffic.js:1648](web/traffic.js#L1648), [traffic.js:1678](web/traffic.js#L1678), [traffic.js:1787](web/traffic.js#L1787)
   - **What is wrong:** Street trees are always placed at `y = 0.06`, park/wood trees at `y = 0.31`, and parking-lot cars at `y = 0.32`, whereas road/pavement ribbons stack up to `0.47–1.39 m` (`613` roads × `0.0015 m`) and area polygons sit at `0.05–0.294 m`.
   - **Why it matters:** Street tree trunks sink up to `1.3 m` through the raised pavement strips, while cars parked in low-index parking areas hover up to `27 cm` above the asphalt.
   - **Fix:** Place street trees at `tr.y + PAVE_H`, park/wood trees at the containing area's actual ribbon Y, and each lot-parked car at its parking area's Y (or collapse the road/area vertical offsets as noted in item 15).

4. **Detached church bell tower on two of four corner seeds** — [detail.js:749](web/detail.js#L749)
   - **What is wrong:** For `corner === 2` or `3`, `tz0` is computed as `-bbox.minY + tw` instead of `-bbox.minY - tw`.
   - **Why it matters:** Because world `+Z` is south (`-y`), adding `tw` pushes the entire tower `[tz0, tz0 + tw]` completely outside and south of the church footprint (`web/scene.json` has 2 churches).
   - **Fix:** Change `-bbox.minY + tw` to `-bbox.minY - tw` so the tower sits flush inside the southern corner of the footprint.

5. **`VSMShadowMap` mobile risk and leaked `EffectComposer` GPU targets** — [app.js:410](web/app.js#L410), [app.js:1381-1383](web/app.js#L1381-L1383)
   - **What is wrong:** `VSMShadowMap` is enabled unconditionally on all devices (even though the comment says it is for SwiftShader software GL), and when adaptive SSAO turns off (`avg > 18.5 ms`), `composer` and `ssaoPass` are nulled without calling `.dispose()`.
   - **Why it matters:** On mobile GPUs lacking full linear-filtered float/half-float shadow target support, VSM can produce broken or flickering shadows; dropping `composer` without disposal leaks multiple fullscreen render targets and depth buffers.
   - **Fix:** Call `ssaoPass.dispose()` and `composer.dispose()` before nulling them out. Detect software GL first and use `VSMShadowMap` only there, keeping `PCFSoftShadowMap` (or `PCFShadowMap`) on hardware GPUs and phones.

6. **Unbounded synchronous `sim=N` loop, implicit DOM global `infoClose`, and full rebuild on Night toggle** — [app.js:1796-1804](web/app.js#L1796-L1804), [app.js:1653-1658](web/app.js#L1653-L1658), [app.js:1667](web/app.js#L1667)
   - **What is wrong:** A hash like `#street,sim=900` runs `27,000` full `traffic.update()` ticks synchronously before the first frame; `infoClose` relies on an implicit `window.infoClose` DOM global instead of `$('infoClose')`; and clicking "Noapte" destroys and rebuilds all 1,525 buildings on the CPU.
   - **Why it matters:** High `sim=` values hang or crash tabs (especially on phones), the implicit global is fragile against shadowing/strict scoping, and toggling Night stalls the main thread unnecessarily while non-deterministically redrawing `Math.random()` canvas textures ([detail.js:101-121](web/detail.js#L101-L121)).
   - **Fix:** Advance `sim=` with a coarse step (or closed-form modulo along each road) and cap iterations; replace `infoClose` with `$('infoClose')`; and keep `bld-lit` built once and just toggle its `visible` flag and glass/emissive material properties on Night toggle.

7. **Leaked GPU textures/geometries and un-animated bags in `traffic.js` / `models.js`** — [traffic.js:1436](web/traffic.js#L1436), [models.js:707](web/models.js#L707), [models.js:715](web/models.js#L715), [models.js:785](web/models.js#L785)
   - **What is wrong:** `poolTex` in `traffic.js` is never pushed into `disposables`, `routeTextures`/`routeGeomCache` in `models.js` are never passed to `track()`, and `models.js` `person().fill()` sets `InstancedBufferAttribute` walk/scale arrays on `[bodyGeom, headGeom]` only, skipping `bagGeom`.
   - **Why it matters:** Repeated `dispose()`/rebuild cycles leak textures and geometry buffers, and once `models.js` is wired in, pedestrians' bags stay frozen at `aMove = 0, aScale = 1` while the person holding them scales, bobs, and swings their arm through the strap.
   - **Fix:** Push `poolTex` to `disposables` and wrap `tex` and `g` in `track()` inside `routeDisplay()`. Include `bagGeom` in `fill()` (and match its `aPivot`/`aSwing` to the right arm so it moves naturally with the hand).

8. **Integration index-shift footgun and crooked `axisBox` props in `facades.js`** — [facades.js:14](web/facades.js#L14), [facades.js:519](web/facades.js#L519), [facades.js:638](web/facades.js#L638)
   - **What is wrong:** The integration header instructs callers to pass `list.filter(...)` to `buildDetailedBuildings()`, which shifts every non-block building's array index; meanwhile entrance steps (`:519`) and AC units (`:638`) use `axisBox()` instead of `orientedBox()`.
   - **Why it matters:** Following the header breaks `detail.pick()` (wrong names, addresses, and highlights on click/hover), and on diagonal Pajura blocks, AC boxes inflate into oversized axis-aligned cubes detached from their front grille quad.
   - **Fix:** Pass the full unfiltered `buildings` array to both modules and add a skip flag/option inside `detail.js` for blocks so indices stay aligned. Replace both `axisBox` calls with `orientedBox`.

---

### Performance Problems

9. **Every-frame 2048² VSM shadow pass, `DoubleSide` everywhere, and wasted glass color buffers** — [app.js:435](web/app.js#L435), [app.js:596](web/app.js#L596), [app.js:892](web/app.js#L892), [detail.js:808-820](web/detail.js#L808-L820), [facades.js:686](web/facades.js#L686)
   - **What is wrong:** `renderer.shadowMap.autoUpdate` stays `true`, re-rendering and blurring a `2048×2048` VSM shadow map every frame even when the camera/sun is still; all building/facade materials use `side: THREE.DoubleSide`; `bld-glass` casts shadows; and `computeBldRanges()` clones and re-uploads vertex-color arrays for `bld-glass`/`bld-lit` even though their materials do not use `vertexColors`.
   - **Why it matters:** It wastes massive fillrate and GPU memory bandwidth on every frame, especially on phones and integrated GPUs, and makes hover highlighting slower than necessary.
   - **Fix:** Disable `shadowMap.autoUpdate` and trigger `shadowMap.needsUpdate` only when the shadow frustum snaps or traffic moves visibly (or update shadow maps at a lower cadence); set `castShadow = false` on `bld-glass`, skip meshes without `vertexColors` in `computeBldRanges()`, and switch closed wall/detail meshes to `FrontSide` once winding is checked.

10. **Full LOD rebuild & 21 buffer uploads per 2 m camera move in `vegetation.js`, plus runaway pedestrian count in `traffic.js`** — [vegetation.js:656](web/vegetation.js#L656), [vegetation.js:694](web/vegetation.js#L694), [traffic.js:830](web/traffic.js#L830)
    - **What is wrong:** Whenever the camera moves `> 2 m` in XZ (ignoring vertical `Y` zoom!), `vegetation.js` recomputes matrices for every tree—including static trunks—and flags `instanceMatrix.needsUpdate` and `instanceColor.needsUpdate` on all 7 species' near, far, and trunk `InstancedMesh`es; meanwhile `traffic.js` spawns density-based edge walkers (`537` in `scene.json`) on top of footway and stop waiters (~`760` total vs `personTarget = 340`).
    - **Why it matters:** Smooth camera panning triggers full CPU loops and GPU buffer uploads across thousands of trees every frame, while zooming straight up never swaps to far LOD; double the intended pedestrians also double dynamic shadow-caster/matrix cost.
    - **Fix:** Upload static trunk matrices once in `build()`, include `camera.position.y` in the LOD distance check with a larger move threshold (e.g. `15–20 m`) plus hysteresis, and scale/cap `edgePaths` pedestrians inside the `personTarget` budget.

---

### Top 5 Changes That Would Most Improve Realism

11. **Wire in `vegetation.js` and seed the 111 real OSM trees + mature canopies** — [traffic.js:1601-1715](web/traffic.js#L1601-L1715)
    - **What is wrong:** `traffic.js` still builds sparse single icosahedra/cones on `1.8 m` sticks and completely ignores `data.trees` (`111` real OSM trees in `scene.json`), with no clipped hedges.
    - **Why it matters:** Real Pajura streets are shaded corridors of mature `12–20 m` lime, chestnut, plane, poplar, and birch trees with clipped hedges along the pavements—the single biggest silhouette gap vs street photography.
    - **Fix:** Replace the inline tree builder with `createVegetation()`, populate it from `data.trees` plus denser pavement rows and hedges along park/green edges, and sit each trunk on the actual pavement Y.

12. **Wire in `facades.js` for the 266 blocks of flats and fix sRGB-in-linear shader literals** — [app.js:557](web/app.js#L557), [facades.js:859](web/facades.js#L859)
    - **What is wrong:** Blocks currently render with oversized flat square windows on uniform grey walls from `detail.js`, and the new `facades.js` shader writes raw sRGB-looking literals (frames, glass, reflection tint) directly into linear `diffuseColor.rgb`.
    - **Why it matters:** `facades.js` already provides framed windows, stairwell strips, enclosed glazed balconies, AC units, satellite dishes, panel joints, insulation patches, and rain streaks—fixing its color space prevents milky glass and blown-out window frames.
    - **Fix:** Wire `buildBlockFacades()` into `addBuildings()` (preserving unfiltered building indices and fixing item 8), and convert hardcoded shader colors to linear space (`pow(c, vec3(2.2))`).

13. **Wire in `models.js` articulated transit, varied Bucharest vehicles, and animated pedestrians** — [traffic.js:155](web/traffic.js#L155), [traffic.js:512](web/traffic.js#L512), [traffic.js:1747](web/traffic.js#L1747)
    - **What is wrong:** Cars are 3 stacked boxes with 6-sided wheels and overly bright rainbow colors, trolleybuses are rigid `12 m` boxes, parking areas are sparsely filled (`1` car per `60 m²`, capped at `14`), and pedestrians are blocky T-poses in loud saturated shirts.
    - **Why it matters:** At street level (`#street`, `#street86`, `#streetres`, `#pajurei24`), blocky vehicles and stiff pedestrians immediately break the illusion of a real Bucharest street.
    - **Fix:** Swap in `createModels()` for the 6 car body styles (weighted toward white/silver/grey/black with glossy env reflections), `18 m` articulated low-floor trolleybuses/trams, and vertex-animated pedestrians in muted jacket colors; raise the parking-area cap/density so lots and kerbs read naturally full.

14. **Upgrade flat Lambert surfaces and add canopy-pavilion shopfronts** — [textures.js:335-386](web/textures.js#L335-L386), [detail.js:644](web/detail.js#L644)
    - **What is wrong:** Every ground, road, paving, concrete, parking, and water surface uses flat `MeshLambertMaterial` (water is just a solid `#6fa3c7` color with no reflection), every major road gets dashed centerlines regardless of width, and 1–2 storey `retail`/`commercial` buildings get plain full-height window boxes.
    - **Why it matters:** Real asphalt shows subtle worn roughness variations and wet/glossy sheen differences against matte concrete/grass, and Pajura's iconic commercial strip (`w45515151`) is a single-storey canopy pavilion with thin columns and shop signs—not a multi-storey office block.
    - **Fix:** Switch `road*`, `areaParking`, and `areaWater` to `MeshStandardMaterial` (subtle roughness/bump maps for worn tracks and reflective `roughness: 0.1` water), omit center dashes on narrow streets, and add a 1–2 level canopy-overhang retail template in `detail.js` pulling sign colors/text from `data.pois`.

15. **Flatten road-layer steps, lower camera `near`, paint red bus bays, and add non-transit street lamps** — [app.js:399](web/app.js#L399), [app.js:643](web/app.js#L643), [app.js:747](web/app.js#L747), [traffic.js:967](web/traffic.js#L967), [traffic.js:1453](web/traffic.js#L1453)
    - **What is wrong:** `camera.near = 3` clips foreground street objects; stacking `613` roads by `0.0015 m` produces up to `0.92 m` vertical ledges between avenues and side streets (leaving pavement curbs slicing across intersections and ground-floor doors buried); stop pads are dull grey; and non-transit streets emit floating additive light pools at night with no lamp posts above them.
    - **Why it matters:** Grounding contact between road, curb, building plinth, and street furniture is what separates a convincing street-level view from layered GIS ribbons, and orphaned light pools look artificial at night.
    - **Fix:** Reduce the road step to `0.0005 m` (or use `polygonOffset` with uniform Y) and lower `camera.near` to `0.5–1.0` when close to street level; tint `stopPad` muted terracotta red with subtle wear; and place simple lamp posts at the residential pool coordinates.
