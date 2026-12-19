# Task 14: trolleybus loop at Dridu, smooth turns, pavements at junctions

The user reports three bugs around the 86 terminus at Strada Dridu / Strada Pajurei, next to the retail complex
(building id `w45515151`, ring about x 363..416, y 213..261 in scene metres):

1. **Trolleybuses do not go round the complex.** In `scene.json` the route "Bus 86: Arena Națională → Dridu" ends at
   (360.0, 257.7) and "Dridu → Arena Națională" starts at (347.7, 271.5): the terminus loop is missing from OSM. The real
   loop goes round the complex on the roads: Strada Dridu `w23695025` (from 360,257.7 west/south/east round the
   building to 417.2,252.5) → `w472226192` (to 412.7,279.8) → Strada Pajurei `w451339936` (west to 357.7,273.0) →
   `w451344352` (to 347.7,271.5). Vehicles must drive this loop (right-hand side) and then start back; no jumps, no
   reversing in place. Task 14a already closed the loop in `scene.json` (data and wires): check that the vehicles
   now drive it, and fix `traffic.js` if they still jump.
2. **Cars turn at 90° instantly** (they teleport to the new heading) where streets meet at right angles, here and
   elsewhere. In `web/traffic.js`, vehicles must turn along a curve (an arc or Bézier through the junction, with a radius
   that fits the road widths), with the body's heading and the lane offset changing smoothly, and slowing down for the turn.
3. **Pavements stick out into the road** at these junctions: pavement strips run to the end of the way and cross the
   other street's carriageway. Trim pavements (and kerbs) where they meet another carriageway, with a rounded corner.
   Check that no pavement, parked car, tree or pedestrian is left on a carriageway anywhere in the scene (log the count).

Add a hash `#dridu` (street-level view of the loop, e.g. from x 330, y 300 looking towards the complex) and check
with headless Chrome (serve `web/` on port 8773, see `tasks/03-fix-render.md`): open the PNGs from several moments
(e.g. with `--virtual-time-budget` 5000, 15000 and 30000) and confirm the loop, the smooth turns and the pavements.
Save them as `.shots/dridu-*.png`. You may edit `scripts/`, `web/scene.json` (rebuilt), `web/traffic.js`, `web/app.js`.
Only add keys to `scene.json`, never change existing ones. End with a summary.

**CPU:** headless Chrome with SwiftShader (software GL) eats the user's CPU. Take screenshots with
`HWGL=1 BASE=http://localhost:<port> node .shots/h/shot.js <hash> <out.png>` (real GPU), use SwiftShader only if the GPU
path fails, take only the shots you need, and make sure no Chrome or `http.server` you started is left running at the end.
