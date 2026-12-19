# Task 16: detailed vehicles and people (new module)

Vehicles and people in `web/traffic.js` are boxes. Write a new ES module **`web/models.js`** (plus
`web/models-test.html`) that builds detailed low-poly procedural geometry with three.js. **Create only these two
files**: other agents are editing `web/app.js`, `web/traffic.js` and `web/detail.js` right now; a later task wires it in.
Read `web/traffic.js` first to see how vehicles/people are made and instanced now, and match its scale and axes.

- Cars: 5-6 generic body styles (small hatchback, sedan, estate, SUV, van, taxi in yellow), with rounded bodies
  (bevelled/lofted, not boxes), tinted windows, wheels with rims, headlights, tail lights, mirrors, plates.
  No real brands or logos. Realistic colour mix for Bucharest (lots of white, grey, black, silver, some blue/red).
- Bus, trolleybus (with poles), tram: long articulated bodies with window bands, doors, the route number display.
- People: simple stylised figures (head, torso, arms, legs, a few clothing colours, heights, some with bags), with a
  walking cycle done in the vertex shader (no skeleton) so hundreds can be instanced.
- Each model has a headlight / tail light anchor (for night lighting) and an LOD: a cheap version far away.
- API: `export function createModels(THREE) -> { car(style), bus(), trolleybus(), tram(), person(), ... }` returning
  geometries/materials ready for `InstancedMesh`, and a short comment at the top on how traffic.js should use them.

Test page: a row of every model on a plane, orbit camera, people walking. Verify `node --check web/models.js`, serve
`web/` on port 8775 and check with headless Chrome that both load (HTTP 200) with no console errors. This model has no
vision: **do not open or read image files**; write the screenshot to `.shots/models.png` for review. End with a summary.
