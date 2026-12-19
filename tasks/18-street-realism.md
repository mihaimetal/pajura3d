# Task 18: make everything in view look like the real photo

The user took a Street View screenshot and a Pajura 3D screenshot from the same spot: Strada Pajurei at no. 24, at the
trolleybus terminus, the retail complex (`w45515151`) on the right, looking east towards Bl. F13 and Bl. E9 (a bit to
the right). Open both and compare:
- real: `.shots/ref/real-pajurei-24.png` (reference only, never copy its pixels into the app)
- ours: `.shots/ref/3d-pajurei-24.png`

The goal is not only the street: **everything that is visible** should come closer to the photo: the road, the
trees and hedges, the trolleybus/bus, the cars, the people, the blocks and the shop pavilion, the poles, wires and the
light. Treat each of them as its own item and improve all of them; the list below is the minimum.

Add a hash `#pajurei24` with the same view: eye height (about 2.5 m), on Strada Pajurei near x 330, y 272 in scene
metres, looking east along the street. Then close the main gaps, in this order:

1. **Trees**: the real street is a tunnel of big mature trees (crowns 8-15 m wide, 12-20 m tall, overhanging the road
   and pavements), with clipped hedges along the left pavement, so the buildings are half hidden. Ours has a few small
   faceted trees. Make the trees larger, rounder and leafier (several clumps per crown, softer shading, not single
   icosahedra), much denser along this kind of street, and add hedges along pavements next to green areas.
2. **The retail complex** is a single-storey pavilion (about 4-5 m) with a flat roof that sticks out as a canopy over
   the pavement, thin columns, a long glazed shopfront and shop signs, not a 3-storey block with windows. Make
   `retail`/`commercial` buildings of 1-2 levels look like that (use the `pois` inside them for sign colours/text).
3. **Parked cars**: the strip in front of the complex is packed with cars (perpendicular parking) and cars are parked
   along the kerb. Fill parking areas and `parking` streets densely. Wire in the new car models from `web/models.js`
   (task 16, see its header comment) for all traffic and parked cars, buses, trolleybuses and people; make the tram
   clearly different from the bus, and use muted, realistic clothing colours.
4. **Street furniture and wires**: tall concrete poles with curved lamp arms; trolleybus wires hung from span wires
   between poles, about 6 m up, thin and dark (ours hang low and cross the view); a few road signs at junctions.
4b. **Trolleybus / bus**: in the photo a modern low-floor articulated vehicle, green with white, large side windows
   down to low height, rounded front, roof equipment pods; trolleybuses with long trolley poles to the wires. Make ours
   look like that (generic, no logos), with proper wheels, doors, and the route number on the front display.
4c. **Cars**: real proportions and variety (hatchbacks, small SUVs, estates, a van), glossy paint with reflections,
   dark glass, wheels with rims, lights; many white, grey, silver, black, some red and blue.
4d. **People**: real body proportions (not blocky), heads with hair, jackets, jeans, bags, an umbrella or two,
   walking in small groups on the pavements; sizes correct against the cars.
5. **Road**: narrower, worn darker asphalt with patches; at bus/trolleybus stops a red-painted bay; markings only
   where real streets have them (no centre dashes on narrow residential streets).
6. **Blocks**: smaller windows with frames, some AC units, enclosed balconies, slight weathering and vertical stains;
   E9's tall grey slab should read like the photo.
7. Optional: an overcast-sky preset (soft light, grey sky) to compare with the photo.

**Modules made in parallel:** if `web/vegetation.js` (task 19: trees, hedges) and `web/facades.js` (task 20: block
facades) exist, wire them in and build on them instead of writing your own trees and block facades; read their
header comments.

**Code review:** `tasks/review-helium-1.md` (items 11-15) lists concrete realism fixes found by a stronger model
(wiring vegetation/facades/models, sRGB literals in facades.js shader, standard materials, road layer steps, camera
near plane, red bus bays, lamp posts). Use it; bugs 1-10 are left to task 21.

Iterate: take the `#pajurei24` shot, compare it side by side with the real photo, fix the biggest difference, repeat
(at least 6 rounds, until every item above is visibly closer). Save the rounds as `.shots/pajurei24-r1.png` ... and the final one as `.shots/pajurei24-final.png`.
Keep 60 fps on the overview (report frame times). Edit only `web/` (not `web/scene.json`).

**CPU:** take screenshots with `HWGL=1 BASE=http://localhost:8777 node .shots/h/shot.js pajurei24 <out.png>` (real
GPU), only the ones you need, and leave no Chrome or `http.server` you started running at the end. End with a summary.

**Never block on a background process** (task 14 hung for an hour waiting on its own `http.server`): start the web
server as `timeout 900 python3 -m http.server -d web <port> >/dev/null 2>&1 &` (it dies by itself), never wait for or
read the output of a background server, and kill it when you are done.
