# Task 22b: cars and people spawn/despawn outside Pajura

Edit only `web/traffic.js`.

`scene.json` has `boundary` (the Pajura neighbourhood outline; check its format with a one-line node command). Today
cars and people appear/disappear inside the neighbourhood. Change it so moving cars and walking people enter from
and leave to roads/footways **outside the boundary** (spawn at a road end or a point at least ~40 m outside the
boundary, drive/walk in, despawn only once outside again or at the scene edge). Inside the boundary, vehicles and
people must never pop in or out (parked cars, stop waiters and people entering buildings excepted; if people enter
a building, fade/shrink them at a door entrance from `entrances`, not mid-street). Keep the same average density
inside Pajura. Keep on-carriageway audit 0.

Check: log, over 120 s sim, the count of spawn/despawn events whose position is inside the boundary (must be 0
except the allowed cases, print each kind). Screenshots `.shots/22b-start.png` (empty hash) and
`.shots/22b-street.png` (`street,sim=30`).

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server -d web 8785 >/dev/null 2>&1 &`, never wait for or read its output, kill it when done. Screenshots: `BASE=http://localhost:8785 node .shots/h/shot.js <hash-without-#> <out.png>` (SwiftShader). Print console lines (errors, `[traffic] on-carriageway:` must stay total=0) with a tiny puppeteer-core script from `.shots/h/node_modules`, delete it after. Read files in chunks of <= 200 lines, never re-read a chunk, use `grep` for anchors. Do not edit `scene.json`, `scripts/`, `data/`. Leave no Chrome or server running. End with a short summary: what changed, how checked, what is left.
