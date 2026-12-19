# Task 19: realistic trees and hedges (new module)

Trees in the viewer are single faceted icosahedra on sticks. The real streets of Pajura are lined with big mature
trees (see `.shots/ref/real-pajurei-24.png`: lime, chestnut, plane, poplar, birch, a few conifers; crowns 8-15 m wide,
12-20 m tall, overhanging the road) and clipped hedges along the pavements.

Write a new ES module **`web/vegetation.js`** (and `web/vegetation-test.html`). **Create only these two files**: other
agents are editing `web/app.js`, `web/traffic.js` and `web/detail.js`; a later task wires your module in. Read how trees
are built now (grep for `tree` in `web/*.js`) and match scale, axes, instancing and shadows.

- Crowns built from several overlapping clumps (or a displaced sphere with a leafy shader: noise, darker inside,
  lighter rim, a little translucency), trunk and main branches visible from below, per-instance size, tilt and
  colour variation. 6+ species shapes (round lime, tall columnar poplar, wide plane, birch with white bark, conifer).
- Hedges: a function that builds clipped hedge strips along a polyline (height ~1 m, width ~0.8 m).
- Gentle wind sway in the vertex shader. LOD: full near, simple far, so 5000+ trees stay at 60 fps.
- API: `export function createVegetation(THREE, opts) -> { addTree(x, z, {species, height, seed}), addHedge(points),
  build() -> THREE.Group, dispose() }`; a header comment on how app.js should use it.

Test page: a street with trees on both sides and hedges, camera at eye level and one from above. Check with
`HWGL=1 BASE=http://localhost:8778 node .shots/h/shot.js` style screenshots (real GPU; adapt it to load
`vegetation-test.html`), open the PNGs and compare with the reference photo; iterate until the trees read as real,
leafy, mature trees. Save `.shots/vegetation.png`. Leave no Chrome or `http.server` running. End with a summary.
