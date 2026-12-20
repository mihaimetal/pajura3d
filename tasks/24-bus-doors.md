# Task 24: transit doors slide open at stops

Goal: when a trolleybus / bus / tram holds at a stop (`dwell > 0` at a stop, see traffic.js
`vehicleInfo().holding`), its passenger doors visibly SLIDE OPEN; when it pulls away they slide
closed. NPC boarding (22c) and the walk-mode avatar (22f) must keep working.

Today the doors are baked into the merged body geometry: `buildTransit` in `web/models.js`
(~lines 507-517, `doorZ = [7.15, 0.35, -4.80]`, both sides: dark frame + glass leaf + white
divider in `trim`/`paint`). Edit `web/models.js` + `web/traffic.js`; nothing else.

Implementation (design decisions yours):
- models.js: extract the door LEAVES (glass + divider; the dark frame can stay in trim) into a
  separate returned geometry `doors` per transit kind (additive key — do not change paint/trim).
- traffic.js: the bus body is instanced front/rear sections (see `splitGeomZ` ~line 2863 and
  `mkBusMesh` ~line 2845; front doors z=7.15/0.35 ride the front matrix, rear door z=-4.80 the
  trailer matrix). Note `splitGeomZ` copies only position/normal/uv/color — extend its `names`
  list if you add per-vertex attributes to the doors. Add door InstancedMesh(es) sharing the body
  material; each frame compose the instance matrix = section matrix * local translate along the
  body axis (slide ~0.6-0.7 m * open). A leaf sliding along the body surface over the window band
  reads as a sliding door; it must not poke through the body or the wheels.
- Per-bus open state `doorOpen` (0..1) eased ~1/s toward a target: 1 while holding at a stop
  (`b.dwell > 0 && b.stopIdx != null`) or while the avatar is boarding/alighting there, else 0.
  Open only the kerb-side leaves if you can determine the stop side cheaply; both sides is
  acceptable if it stays simple.
- Expose a small read-only API for the NEXT task (boarding by click): the door meshes (or a pick
  helper) plus a per-instance mapping to {bus, doorIdx/side, open, world [x, z] of the leaf} —
  e.g. `traffic.doorStates()` or `traffic.doorPick()`. Additive only: keep every existing API and
  key intact; only ADD keys/functions to scene-data-free runtime state.

Check: probe at the 86 terminus (spawn at `#walk` or fly camera above the loop): screenshot the
bus moving (doors closed), holding (doors OPEN — the leaves must be visibly displaced), departed
(closed). Save `.shots/24-door-closed.png`, `.shots/24-door-open.png`, `.shots/24-door-gone.png`,
open them and look. Also confirm NPC boarding still works (people still board/alight at a hold;
`[traffic] on-carriageway:` total=0, no `pageerror`).

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server
-d web 8793 >/dev/null 2>&1 &`, never wait for or read its output, kill it when done. Screenshots:
`HWGL=1 BASE=http://localhost:8793 node .shots/h/shot.js <hash-without-#> <out.png>` (GPU path
first; SwiftShader fallback). Console lines via a tiny puppeteer-core script from
`.shots/h/node_modules`, delete it after. Read files in chunks of <= 200 lines, never re-read a
chunk, use `grep` for anchors. Do not edit `scene.json`, `scripts/`, `data/`. Leave no Chrome or
server running. End with a short summary: what changed, how checked, what is left.