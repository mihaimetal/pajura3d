# Task 21b: review fixes in traffic.js and vegetation.js (items 2, 3, 10)

Bugs from `tasks/review-helium-1.md`. Read ONLY items 2, 3 and 10 there. Its line numbers are from an old snapshot:
find each spot by its code (`grep`). The code has changed a lot since (models.js and vegetation.js are now wired in).

**Edit only `web/traffic.js` and `web/vegetation.js`.** Read in chunks of <= 200 lines, never re-read a chunk.

For each item: confirm it is still a problem (if not, say so and skip), fix it, check it.
- 2: each OSM transit entry is one direction: spawn on each entry once (no `for dir of [1,-1]` doubling on
  directional entries), show each route's own `ref` on its display. Keep >= 1 vehicle per ~300 m per direction.
- 3: everything standing on the ground (trees, parked/lot cars, people, poles) sits on the surface under it (use the
  ribbon/area Y at that point, not constants). No floating, no sinking.
- 10: vegetation LOD update: static trunks uploaded once, LOD distance includes camera Y, move threshold ~15 m with
  hysteresis; pedestrians capped within the `personTarget` budget (edge walkers included).
- Keep `[traffic] on-carriageway:` total=0.

## Check
- `node --check` each edited file.
- Serve: `timeout 900 python3 -m http.server -d web 8783 >/dev/null 2>&1 &` (never wait on it or read its output).
- Screenshots `BASE=http://localhost:8783 node .shots/h/shot.js <hash> <out.png>` (hash without `#`):
  `.shots/fix21b-street86.png` (`street86,sim=20`), `.shots/fix21b-dridu.png` (`dridu,sim=8`),
  `.shots/fix21b-pajurei24.png` (`pajurei24,sim=12`), `.shots/fix21b-start.png` (empty hash). Open them.
- Print all console lines with a tiny puppeteer-core script (from `.shots/h/node_modules`): counts of vehicles per
  route/direction, people, trees, audit, errors. Delete the script after.
- Kill the server and any Chrome you started. End with a table: item, status, how checked.
