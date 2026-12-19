# Task 21: fix the bugs found in the code review

A stronger model reviewed the viewer (read-only) and wrote `tasks/review-helium-1.md`. Line numbers there are from a
snapshot taken before tasks 14-18, so find each spot by its code, not by line number.

Fix items **1 to 10** (bugs, leaks, performance). Items 11-15 (realism, wiring of vegetation/facades/models) belong to
task 18: check whether task 18 already did them; do only what it left out.

For each item: confirm it is still a problem in the current code (say so if not and skip it), fix it, and check the fix.
Notes:
- Item 2: each OSM transit route entry is one direction; spawn vehicles on each entry once, and show each route's own
  `ref` on the display. Keep at least one vehicle per ~300 m per direction.
- Item 3: everything that stands on the ground (trees, parked cars, people, poles) must sit on the surface under it.
- Item 5/9: keep 60 fps and the current look; measure frame time before and after.

Check with real-GPU headless screenshots (`HWGL=1 BASE=http://localhost:8780 node .shots/h/shot.js <hash> <out.png>`):
default view, `#street`, `#pajurei24`, `#night`, and a church; open them and compare with the previous shots. Save as
`.shots/fix21-*.png`. Edit only `web/`. Leave no Chrome or `http.server` running. End with a table: item, status
(fixed / already fixed / not a bug), how it was checked.

**Never block on a background process** (task 14 hung for an hour waiting on its own `http.server`): start the web
server as `timeout 900 python3 -m http.server -d web <port> >/dev/null 2>&1 &` (it dies by itself), never wait for or
read the output of a background server, and kill it when you are done.
