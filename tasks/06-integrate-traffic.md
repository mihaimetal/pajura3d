# Task 6: fix and integrate the street life module into the viewer

`web/traffic.js` (written in task 5, see `tasks/05-traffic.md`) exports `createTraffic(THREE, scene, data, opts)`.
Its test page `web/traffic-test.html` runs without errors (435 cars, 340 people, 2 trolleybuses/trams), but the
screenshot `.shots/traffic.png` shows only the fog colour: nothing is visible. Find out why and fix it.

`web/scene.json` now also has `transit` (trolleybus 86, trams 3/24/45, buses), `wires` (trolleybus overhead wires),
`stops`, `signals` and `crossings` (format in `tasks/04-data-transit.md`).

1. Fix `traffic.js` so the cars, people, trolleybuses, trams, overhead wires and poles are visible at a realistic scale.
   Trams also need an overhead wire: one contact wire over each tram track (`transit` with mode tram) with poles,
   and a single pantograph on the tram. Trolleybuses keep two poles touching the two wires.
2. Wire it into `web/app.js`: create it after the scene loads, call `update` in the render loop, and add a small toggle
   in the UI ("Trafic" on/off). Draw stops as small shelters with a sign, and the zebra crossings at `crossings`.
   Keep the viewer fast (check that frame time stays reasonable with everything on).
3. Do not edit `web/scene.json`, `scripts/`, or `web/detail.js` (another agent is writing `web/detail.js` right now).
4. Check visually with headless Chrome screenshots (serve `web/` on port 8767; command in `tasks/03-fix-render.md`):
   the default overview, plus a street-level view near Bulevardul Bucureștii Noi or the trolleybus 86 route (add a
   `#street` hash that sets such a camera, useful for testing). Open the PNGs and look at them; fix and repeat until the
   vehicles, wires and people are clearly visible and look right. Keep `.shots/overview.png` and `.shots/street.png`.
