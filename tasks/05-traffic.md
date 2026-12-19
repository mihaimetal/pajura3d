# Task 5: street life module — trolleybuses with overhead wires, cars, people

Write a new ES module `web/traffic.js` that adds animated street life to the Pajura 3D viewer.
**Create only `web/traffic.js`** (and `web/traffic-test.html` for testing). Do not edit `web/app.js`, `web/index.html`,
`web/style.css` or `web/scene.json`: another agent is changing `scripts/` and `scene.json` right now, and a later task
will wire your module into `app.js`. Read `web/app.js` (read-only) to match its conventions: the import map (`three`,
`three/addons/`), how scene.json x/y map to world coordinates (x east, z = −north), road ribbon heights, units (metres).

API:
```js
export function createTraffic(THREE, scene, data, opts = {}) // data = parsed scene.json
  -> { update(dt, elapsedTime), setVisible(bool), dispose() }
```

What it must show (realistic scale, low-poly but recognisable, one InstancedMesh per kind where possible):
- **Cars**: a few hundred, in various colours, driving along `roads` (kinds primary/secondary/tertiary/residential/
  unclassified/living_street/service; none on footways). Keep to the right-hand lane, follow the polyline, turn round or
  jump to a connected road at the ends, rough spacing so they don't overlap. Some parked cars along residential streets.
- **People**: a few hundred simple walking figures (body + head, varied clothing colours, a small walking bob) on
  footways and on the sidewalk edges of other streets.
- **Trolleybuses** (and trams where present): longer vehicles with two trolley poles on the roof touching the overhead
  wires, driving along `transit` routes (mode trolleybus/tram), pausing briefly at `stops`.
- **Overhead wires**: a pair of thin wires about 5.5 m above the street along every polyline in `wires` (fall back to
  `transit` with mode trolleybus if `wires` is missing), with support poles every ~30 m at the roadside and span wires.
- Data format for the new keys (may be absent in the current scene.json, handle that):
  `transit: [{id, mode, ref, name, pts:[[x,y],...]}]`, `wires: [{id, pts}]`, `stops: [{mode, name, p:[x,y]}]`.
  For testing before they exist, fake one trolleybus route and its wires along the `primary` road with the most points.
- Performance: 60 fps on a laptop. Instancing, no per-frame allocations, reuse matrices.

Test page `web/traffic-test.html`: loads `scene.json`, draws a flat ground plus the road ribbons simply, and calls
`createTraffic`, with the camera at street level near a primary road. Verify with `node --check web/traffic.js`, then take
a headless Chrome screenshot and look at it:
```
python3 -m http.server -d web 8766 &   # stop it afterwards
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --use-angle=swiftshader \
  --enable-unsafe-swiftshader --window-size=1280,800 --virtual-time-budget=20000 \
  --user-data-dir=.shots/chrome5 --screenshot=.shots/traffic.png http://localhost:8766/traffic-test.html
```
Fix what looks wrong and repeat. Keep `.shots/traffic.png`, delete the Chrome profile folder.
