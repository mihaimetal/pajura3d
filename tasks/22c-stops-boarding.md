# Task 22c: trolleybuses stop at every station, people get on and off

Edit only `web/traffic.js` (and `web/models.js` only if a door/animation hook is needed).

1. Every trolleybus/bus/tram stops at **every** stop of its route (`route.stops`, grep `dwell`), aligned so its
   doors are at the stop (front of vehicle just past the stop sign), braking smoothly to 0 and accelerating away. Dwell
   ~15-25 s at a stop with waiting people, ~8 s otherwise, longer (~60-90 s) at the 86 terminus by the retail complex.
2. **Boarding / alighting**: while stopped, a few waiting people at that stop walk to the nearest door and disappear
   into it (shrink/fade inside the door, not in the street), and 0-4 passengers come out of the doors and walk away
   along the pavement (they join the normal walkers). Keep a per-vehicle passenger count; waiting people at stops
   refill over time. Vehicle only leaves when boarding is finished (cap dwell at 40 s).
3. Expose `traffic.vehicleAtStop(pos, radius)` returning `{vehicle, doors:[world positions], routeRef, stopName}`
   for a stopped vehicle near pos (used later by the walk mode).
4. Check: screenshots of one stop at several moments `#street86,sim=N` (pick N so a trolleybus is at a stop; find
   it from a log of stop arrival times you print) saved as `.shots/22c-stop-1..4.png`; open them and confirm people
   walking to/from doors. Log arrivals per stop for 300 s sim: every route stop must be served.

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server -d web 8786 >/dev/null 2>&1 &`, never wait for or read its output, kill it when done. Screenshots: `BASE=http://localhost:8786 node .shots/h/shot.js <hash-without-#> <out.png>` (SwiftShader). Print console lines (errors, `[traffic] on-carriageway:` must stay total=0) with a tiny puppeteer-core script from `.shots/h/node_modules`, delete it after. Read files in chunks of <= 200 lines, never re-read a chunk, use `grep` for anchors. Do not edit `scene.json`, `scripts/`, `data/`. Leave no Chrome or server running. End with a short summary: what changed, how checked, what is left.
