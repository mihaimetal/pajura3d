# Task 8: wire the detailed buildings into the viewer, and polish street life

1. `web/detail.js` (task 7, see `tasks/07-building-detail.md`) exports `buildDetailedBuildings(THREE, buildings, opts)`
   -> `{ group, pick, dispose }`. Use it in `web/app.js` in place of the plain extruded buildings, keeping hover/click
   picking, the highlight of the selected building and the info card working. Its test page `web/detail-test.html` uses a
   `setInterval` render loop, which gives blank headless screenshots (same cause found in task 6): switch it to
   `renderer.setAnimationLoop`. Review the detail module visually from close up and fix what looks wrong.
   Overview performance must stay fine. If the detail is too heavy for the overview, show the detailed buildings and
   hide the windows/balconies beyond some distance, or similar.
2. Street life polish in `web/traffic.js`, from a review of `.shots/street.png`:
   - The overhead wires look like thick pipes: real contact wires are ~1.5 cm thick. Make them thin (thin dark lines
     that stay visible but don't look like pipes). They also make a sharp kink near the poles: they should run smoothly.
   - The trolleybus looks small and almost black: make it a real 12 m articulated or rigid trolleybus, light coloured
     with a coloured stripe, windows, and route number "86" lit on the front. Trams similar, in their own colours.
   - Add a day/night switch ("Noapte") in the UI: night darkens the sky and lights, lights the windows (`opts.night`
     in detail.js), and turns on the car headlights/tail lights and the street lamps on the wire poles.
3. Check visually with headless Chrome (serve `web/` on port 8769; command in `tasks/03-fix-render.md`): overview,
   `#street` at day, and a night shot (add a `#night` hash). Open the PNGs, fix and repeat until it looks right.
   Keep `.shots/overview.png`, `.shots/street.png`, `.shots/night.png`. Do not edit `web/scene.json` or `scripts/`.
