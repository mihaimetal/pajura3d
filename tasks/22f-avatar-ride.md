# Task 22f: avatar can ride the trolleybus

Edit `web/walk.js`, `web/app.js`, `web/index.html`; `web/traffic.js` only for small hooks. Requires 22c
(`traffic.vehicleAtStop`) and 22e (walk mode); check they exist first (grep).

1. In walk mode, when the avatar is within ~6 m of a door of a trolleybus/bus/tram stopped at a stop, show a prompt
   button ("Urcă în 86" with the route ref; key E). Pressing it: the avatar walks to the door and boards (hide the
   avatar), the camera rides along (third-person view of the vehicle from behind/side, smoothed), and the vehicle
   does not leave before the avatar is inside.
2. While riding: a small panel shows route and next stop; at every stop show "Coboară" (key E) to get off: the
   avatar appears at the door on the pavement and walk mode resumes. Riding through the 86 loop must work.
3. Check: puppeteer script: `#walk` at the terminus, wait (sim) for a trolleybus to stop, press E, advance sim
   until the next stop, press E. Save `.shots/22f-board.png`, `.shots/22f-ride.png`, `.shots/22f-alight.png`, open
   them. No `pageerror`.

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server -d web 8789 >/dev/null 2>&1 &`, never wait for or read its output, kill it when done. Screenshots: `BASE=http://localhost:8789 node .shots/h/shot.js <hash-without-#> <out.png>` (SwiftShader). Print console lines (errors, `[traffic] on-carriageway:` must stay total=0) with a tiny puppeteer-core script from `.shots/h/node_modules`, delete it after. Read files in chunks of <= 200 lines, never re-read a chunk, use `grep` for anchors. Do not edit `scene.json`, `scripts/`, `data/`. Leave no Chrome or server running. End with a short summary: what changed, how checked, what is left.
