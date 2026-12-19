# Task 22b2: finish 22b (spawn/despawn outside Pajura)

22b (`tasks/22b-spawn-outside.md`) is committed as "in progress". Done: all car/person spawn+despawn events happen
outside the `boundary` (1649 car / 375 person events in 300 s, 0 inside), inside density stable (cars -0.7%,
people +1.8%), on-carriageway audit 0.

Edit only `web/traffic.js`. Read in chunks of <= 200 lines, never re-read a chunk.

1. **Building entries**: since 22b's errand gate, `person-enter` is 0 (was ~9 per 300 s). Add a light periodic
   errand pass (every few sim seconds, a walker on a path with a door within ~20 m may walk to that `entrances` door
   and fade out there; balance it with people leaving doors). Target a few entries/exits per minute, density stable.
2. **Remove all TEMP 22b code**: the departure/arrival tallies (~line 193), gate diagnostics (~4164),
   `debugPaths22b()`, `debugDoors()`. `grep -n "TEMP\|22b" web/traffic.js` must print nothing. Delete
   `.shots/h/density22b.js` and `.shots/h/doors22b.js`.
3. Final 120 s check with a tiny puppeteer-core script (then delete it): per-kind spawn/despawn counts inside vs
   outside the boundary (inside must be 0 except person-enter/person-exit at doors), densities, audit total=0, no
   pageerror. Screenshot `.shots/22b-start.png` (empty hash).

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server -d web 8792 >/dev/null 2>&1 &`, never wait for or read its output, kill it when done. Leave no Chrome or server running. Short summary at the end.
