# Task 20: Bucharest block-of-flats facades (new module)

Blocks of flats in `web/detail.js` have big dark square windows on flat grey walls. Real Pajura blocks (see
`.shots/ref/real-pajurei-24.png`, the tall grey slab on the right is Bl. E9) have: smaller windows with white or brown
frames and visible glass reflections, many enclosed balconies (glazed, mixed frames), some open balconies, AC units,
satellite dishes, vertical stairwell window strips, panel joints, patches of new insulation in slightly different
greys, rain stains and weathering, a darker ground-floor plinth, entrances with small canopies.

Write a new ES module **`web/facades.js`** (and `web/facades-test.html`). **Create only these two files**: other agents
are editing `web/app.js`, `web/traffic.js`, `web/detail.js`; a later task wires your module in. Read `web/detail.js` to
see the building data (`ring`, `h`, `levels`, `type`) and how it builds facades, and offer a drop-in replacement for
blocks of flats (`apartments`, tall `yes`, `residential`).

- Procedural only (shaders or canvas textures generated at runtime, no external images), merged geometry per
  material, real geometry only where it matters (balcony slabs, AC units, canopies), the rest in the shader.
- Deterministic per building (seeded by id). Night: random lit windows (warm/cool), as detail.js does now.
- Fast: ~400 blocks at 60 fps.
- API: `export function buildBlockFacades(THREE, buildings, opts) -> { group, pick(intersection), dispose() }`, same
  shape as `buildDetailedBuildings` in detail.js, with a header comment on how to wire it in.

Test page: a few blocks from `scene.json` (include `w162219160`, Bl. E9) at eye level and from a distance. Check with
real-GPU headless screenshots (`HWGL=1`, see `.shots/h/shot.js`, port 8779), open them, compare with the reference
photo and iterate. Save `.shots/facades.png`. Leave no Chrome or `http.server` running. End with a summary.
