# Task 22e: walk mode (third-person pedestrian avatar)

Edit `web/app.js`, `web/index.html` (and a new `web/walk.js` module). Do not edit traffic.js except to read its
public API.

1. **Mode toggle**: a round icon button at the bottom of the screen (next to the compass, not overlapping it; works
   on phones) with 2 states: camera icon (default: the current free fly camera) and pedestrian icon (walk mode).
   Inline SVG icons, tooltip/aria-label in Romanian ("Cameră liberă" / "Mod pieton"). Hash token `#walk` starts in
   walk mode.
2. **Walk mode**: a third-person avatar (use `models.person()` geometry for a single person, or a small
   dedicated mesh with the same style) spawned on the pavement by the 86 terminus at the retail complex `w45515151`
   (where trolleybuses turn). Camera follows behind/above the shoulder (~3 m back, ~1.7 m up, smoothed), orbit with
   mouse drag / one-finger drag. Move with WASD/arrows (+Shift to run) and an on-screen joystick on touch devices.
   Walk speed 1.4 m/s, run 3.5 m/s, walk animation playing while moving. Avatar stays on the ground (raycast or
   ground Y sampling) and cannot walk through buildings (footprint collision from `sceneData.buildings`, slide along
   walls). Switching back to camera mode restores the fly camera near the avatar.
3. Check: puppeteer script that loads `#walk`, presses keys for a few seconds and saves `.shots/22e-walk-1.png`
   (spawn), `.shots/22e-walk-2.png` (after walking ~20 m), and a building-collision test (walk into a wall, position
   must stop at the wall). No `pageerror`.

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server -d web 8788 >/dev/null 2>&1 &`, never wait for or read its output, kill it when done. Screenshots: `BASE=http://localhost:8788 node .shots/h/shot.js <hash-without-#> <out.png>` (SwiftShader). Print console lines (errors, `[traffic] on-carriageway:` must stay total=0) with a tiny puppeteer-core script from `.shots/h/node_modules`, delete it after. Read files in chunks of <= 200 lines, never re-read a chunk, use `grep` for anchors. Do not edit `scene.json`, `scripts/`, `data/`. Leave no Chrome or server running. End with a short summary: what changed, how checked, what is left.
