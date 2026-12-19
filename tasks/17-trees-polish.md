# Task 17: trees between the blocks, parking and block colour

1. **Trees between the blocks.** Today trees only line the streets and fill parks. In Bucharest the spaces between
   blocks of flats are full of mature trees (lime, chestnut, poplar, walnut, birch, some conifers), often as tall as
   a 4-storey block (10-20 m), plus bushes and small lawns. Generate them in the open ground between buildings
   (inside residential areas and around `apartments` buildings): not on roads, pavements, parking, pitches or inside
   buildings; keep 3-4 m from facades, leave the entrances (`entrances` in `scene.json`) and the paths clear.
   Denser in courtyards enclosed by blocks, sparser near houses. Mix species, sizes and greens, some taller than the
   street trees; instanced, with the LOD and shadows already used for trees. Deterministic (seeded) so the view does not
   change between reloads. Log how many trees were added.
2. **Parking areas** look like one large beige slab with sparse lines: use dark asphalt, bay lines at real car scale
   (about 2.5 x 5 m), and parked cars in most bays.
3. **Blocks of flats** came out too dark (almost charcoal). Light-to-mid concrete grey (as asked in task 10), with
   facades that still show shadow, under the new lighting.

Check with headless Chrome (serve `web/` on port 8776, see `tasks/03-fix-render.md`): the default view, `#streetres`,
`#street`, and a view from above over a group of blocks. Open the PNGs and compare with `.shots/street-v2.png`;
save the final ones as `.shots/trees-*.png`. Keep 60 fps (report the frame time). Edit only `web/*.js`.
End with a summary.

**CPU:** headless Chrome with SwiftShader (software GL) eats the user's CPU. Take screenshots with
`HWGL=1 BASE=http://localhost:<port> node .shots/h/shot.js <hash> <out.png>` (real GPU), use SwiftShader only if the GPU
path fails, take only the shots you need, and make sure no Chrome or `http.server` you started is left running at the end.

**Never block on a background process** (task 14 hung for an hour waiting on its own `http.server`): start the web
server as `timeout 900 python3 -m http.server -d web <port> >/dev/null 2>&1 &` (it dies by itself), never wait for or
read the output of a background server, and kill it when you are done.
