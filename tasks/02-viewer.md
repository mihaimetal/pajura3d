# Task 2: three.js viewer for the Pajura neighbourhood (Bucharest) in 3D

Build a web page that shows Pajura in 3D from `web/scene.json`.

**Only create or edit `web/index.html` and `web/app.js`** (plus `web/style.css` if you want one).
Another agent is writing `scripts/` and `web/scene.json` at the same time: do not touch those.
`web/scene.json` may not exist yet. Its format is described in `tasks/01-data.md` (section "Output").
To test before it exists, write a small sample in that format to `web/sample-scene.json` and let the page fall back to it.

What the page should do (the design is up to you):
- Buildings extruded to their height (with holes), and streets, rails, the neighbourhood outline and the green/other areas on the ground.
- Map-style navigation (pan, rotate, zoom) that works with a mouse and with touch.
- Hover or tap a building to see its name, type, floors, height (say when the height is estimated) and address. Do the same for street names.
- Search for a street or building by name and fly to it.
- A loading indicator, and the "© OpenStreetMap contributors" attribution with a link.
- UI text in Romanian. It should work in a 720px-wide pane and on a phone.
- It should run smoothly with ~1500 buildings (merge geometry where it makes sense).

Constraints (the page will be hosted under a strict content security policy):
- Plain ES modules, no build step, no npm. Load three.js only from `https://cdn.jsdelivr.net/npm/three@0.170.0/` through an import map (addons from `.../examples/jsm/`).
- Load data only with a relative `fetch('scene.json')`. No other network requests: no map tiles, no remote images, no external fonts except Google Fonts.
- No alert/confirm/prompt.

Verify: `node --check web/app.js`, then serve the folder (`python3 -m http.server -d web 8765`) and make sure
both files load with HTTP 200. Stop the server when you are done.
