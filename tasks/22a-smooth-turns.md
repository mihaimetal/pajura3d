# Task 22a: smooth vehicle motion at intersections + 86 loop direction

Edit only `web/traffic.js`.

1. **No 90° snaps.** Cars, buses, trolleybuses and trams must never rotate or jump instantly at a square
   intersection or a polyline corner. Task 14 added `updateCarTurn` (grep it) for cars; check where heading still
   snaps (corner of a road polyline, change of road at a junction, buses/trams in `updateBuses`, articulated rear
   section). Drive every vehicle along a smooth path: at each corner replace the sharp vertex with a circular arc /
   quadratic curve whose radius fits the vehicle (cars ~5-8 m, 18 m articulated ~10-12 m), and interpolate heading
   along the arc; speed slows in the turn (~4-6 m/s) and accelerates out. The articulated rear section follows the
   front section path (trailer-like), not rigidly.
2. **86 terminus loop direction.** Trolleybuses coming along Strada Pajurei towards the retail complex
   (`w45515151`, terminus loop in `data/overrides.json` `transitLoops["86"]`) must go round the complex only
   counter-clockwise (trigonometric sense, seen from above with north up), then leave the way they came. Make sure no
   trolleybus drives the loop clockwise, and the wires follow the same loop.
3. Check with a frame sequence: write a tiny puppeteer-core script that loads `#dridu,sim=N` for N = 4, 5, 6, 7, 8
   and saves `.shots/22a-dridu-N.png`, plus `#street,sim=N` for N=10,10.5,11 (`.shots/22a-street-N.png`); open them
   and confirm smooth turning and counter-clockwise loop. Also log heading change per frame: max |dθ| per 1/30 s step
   for every vehicle over 60 s sim must be < 0.15 rad (print the max).

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server -d web 8784 >/dev/null 2>&1 &`, never wait for or read its output, kill it when done. Screenshots: `BASE=http://localhost:8784 node .shots/h/shot.js <hash-without-#> <out.png>` (SwiftShader). Print console lines (errors, `[traffic] on-carriageway:` must stay total=0) with a tiny puppeteer-core script from `.shots/h/node_modules`, delete it after. Read files in chunks of <= 200 lines, never re-read a chunk, use `grep` for anchors. Do not edit `scene.json`, `scripts/`, `data/`. Leave no Chrome or server running. End with a short summary: what changed, how checked, what is left.
