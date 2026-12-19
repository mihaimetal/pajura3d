# Task 18c: street polish (parking, wires, tree colours, livery, view fixes)

Part of task 18 (make `#pajurei24` look like the photo `.shots/ref/real-pajurei-24.png`, compare only, never copy
its pixels). Previous steps wired in facades, vegetation, models, the pavilion and road surface.

**Edit only `web/traffic.js`, `web/vegetation.js`, `web/models.js`, `web/app.js`.** Do not touch `scene.json`,
`scripts/`, `data/`, `detail.js`, `facades.js`, `textures.js`. Use `grep` to find anchors; read in chunks of
<= 200 lines and never re-read a chunk you already have.

## Goals (in this order; stop and summarise if steps run low)

1. **`#street` view is blocked**: in `.shots/18a4-street.png` the camera stands right behind a pavement tree, so half
   the frame is one crown. Move the `#street` camera (`applyStreetView` in `app.js`) onto the carriageway centre, or
   skip row trees within ~3 m of the camera spot; prefer moving the camera.
1b. **`#pajurei24` camera is in the trolleybus path**: in `.shots/18b-pajurei24.png` an 18 m trolleybus fills the
   right half at `sim=12`, hiding the pavilion. Shift the camera ~1.5 m towards the left kerb (still on the road, as in
   the photo, eye 2.5 m) and/or keep vehicles in the terminus loop from passing within 3 m of that spot, so the
   pavilion with its parked cars is visible on the right like in the photo.
2. **Dark trees**: spruces render almost black by day, and at night all foliage is pure black. In `vegetation.js`
   lift the spruce leaf colours / shading so they read as dark green in sun, and at night keep foliage dimly visible
   (lit by street lamps: dark blue-green, not 0,0,0).
3. **Trolleybus livery**: Bucharest trolleybuses at Pajura are green + white (photo). Make the trolleybus stripe /
   paint green-white (generic, no logos); keep buses and trams visually distinct (bus e.g. white/blue or yellow-
   white, tram yellow-white or red-white).
4. **Dense parking at the pavilion**: the strip in front of retail complex `w45515151` (scene ~350-420, 250-280,
   right side of the `#pajurei24` view) is packed with perpendicular parked cars, and cars are parked along the kerb
   of Strada Pajurei on that side. Fill `parking` areas near it densely with perpendicular cars (2.5 m bays, ~5 m
   deep, a few gaps), keep them off carriageways (on-carriageway audit must stay 0).
5. **Wires and poles**: trolleybus wires should hang ~6 m up from span wires between tall concrete poles on both
   sides of the street, thin and dark; the near-camera thick horizontal bar visible at the top of `#pajurei24`
   (`.shots/18a2-pajurei24.png`) should become a thin span wire. Lamp arms curved over the road.

## Check

- `node --check` each edited file.
- Serve: `timeout 900 python3 -m http.server -d web 8781 >/dev/null 2>&1 &` (never wait on it or read its output).
- Screenshots `BASE=http://localhost:8781 node .shots/h/shot.js <hash> <out.png>` (hash without `#`; SwiftShader):
  `.shots/18c-pajurei24.png` (`pajurei24,sim=12`), `.shots/18c-street.png` (`street,sim=12`),
  `.shots/18c-night.png` (`pajurei24,night,sim=12`), `.shots/18c-dridu.png` (`dridu,sim=8`).
- Open every PNG; compare `18c-pajurei24.png` with the reference. Print console lines with a tiny puppeteer-core
  script (from `.shots/h/node_modules`) for errors and `[traffic] on-carriageway:` (must be total=0), then delete it.
- Kill the server and any Chrome you started. Short summary: what changed, screenshots, what still differs.
