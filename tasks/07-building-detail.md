# Task 7: detailed buildings module

The Pajura viewer (`web/app.js`) shows buildings as plain extruded blocks. OpenStreetMap has almost no detail tags here
(roof shape/colour on 2 buildings only), so the detail must be generated from what each building has:
`ring`, `holes`, `h`, `minH`, `type` (house, apartments, yes, commercial, school, church, garage, ...), `levels`, `est`.
See the format in `tasks/01-data.md` and how `app.js` builds and colours buildings now (read it, do not edit it).

Write a new ES module **`web/detail.js`** (and `web/detail-test.html` to test it). **Create only these two files**.
Another agent is editing `web/app.js` and `web/traffic.js` right now, and a later task will wire your module in.

API:
```js
export function buildDetailedBuildings(THREE, buildings, opts = {})
  -> { group: THREE.Group, pick(intersection) -> building index or -1, dispose() }
```

What to produce (believable Bucharest neighbourhood, still fast for ~1500 buildings: merge geometry per material,
procedural textures or shaders, no per-building meshes, no external images):
- Visible floors and windows on the facades: window rows per storey (use `levels`, else h / 3), sized for the
  building type. Blocks of flats (apartments, or tall `yes`): concrete/plaster panels in muted beige, cream, light grey
  and pastel tones, rows of balconies (some enclosed), a ground-floor plinth, entrances.
- Houses: pitched or hipped roofs (red/brown tiles) when the footprint is a simple shape, flat otherwise.
- Commercial/retail: larger glazed ground floor. School: regular window bands. Church: tower and roof.
- Flat roofs on blocks with a parapet and small rooftop details (lift housing).
- Windows lit at random when `opts.night` is true (emissive).
- `pick` maps a raycast hit back to the building index so the viewer's info card keeps working.

Test page: loads `scene.json`, a flat ground, the module, and a camera close to a group of blocks of flats.
Verify with `node --check web/detail.js` and by serving `web/` on port 8768 and checking that both files load
(HTTP 200) and the page has no console errors (use headless Chrome with `--enable-logging=stderr --v=0` and
`--virtual-time-budget=20000`). **Do not open or read image files** (this model runs without vision); write the
screenshot to `.shots/detail.png` and leave it for review.


Note: a previous attempt read the files and then stopped without writing anything. Write `web/detail.js` as soon as you have read `web/app.js`; do not stop before both files exist and are verified, and end with the summary.
