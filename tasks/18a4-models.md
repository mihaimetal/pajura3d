# Task 18a4: render vehicles and people with models.js

Part of task 18 (split small). Edit only `web/traffic.js`. Do not touch `vegetation.js`, `facades.js`, `detail.js`,
`app.js`, `scene.json`, `scripts/`, `data/`. `models.js` is ready (bag fix already in); change it only if a real bug
blocks you.

Read only what you need: `web/models.js` lines 1-80 (API notes) and 661-828 (`createModels`), and in `traffic.js`
the builders at lines ~150-310 plus whatever `grep` shows for `carMesh|busMesh|personMesh|writeCarMatrix|lampHead|
headBar|tailBar|beam` (exact names may differ: grep for `InstancedMesh(` first). Read in chunks of <= 200 lines,
do not re-read a chunk you have already read.

## Goal

1. **Cars** (moving + parked + lot cars): replace the stacked-box car with `models.car(style)` paint/trim
   InstancedMesh pairs, one pair per style (`hatchback/sedan/estate/suv/van/taxi`), seeded mix (taxi only for a few
   moving cars, ~8%; vans ~6%). Colour mix like Bucharest: mostly white/silver/grey/black, some dark blue, red,
   few others (`models.colors` / `CAR_COLORS`). Keep each car's existing position/heading logic; only the matrix
   target changes (keep a per-car `{style, slot}` so `writeCarMatrix` writes into the right mesh pair).
2. **Buses / trolleybuses / trams**: use `models.trolleybus()`, `models.bus()`, `models.tram()` (18 m articulated;
   trolleybus poles reach `BUS_WIRE_Y`). Keep the articulation/swing logic if it exists; otherwise one rigid matrix
   per vehicle is acceptable. Route display sign from `display`.
3. **People**: `models.person()` body/head/bag InstancedMeshes sharing matrices; bag on ~30% (zero-scale matrix for
   the rest); walking ones `aMove=1`, standing (bus stops) `aMove=0`, via `fill()`. Muted clothing colours.
4. **Night lights (task 15) must keep working**: head/tail anchors with `models.materials.lampHead/lampTail`,
   visible only at night; headlight beams and bus light bars repositioned to the new model's front (bus front at
   ±9 m, car front at the model's length/2). Parked cars keep lights off.
5. Remove the old builders/geometries that are no longer used; keep `dispose()` complete (call `models.dispose()`).
6. Keep `[traffic] on-carriageway:` counts at 0 and no `pageerror`.

## Check

- `node --check web/traffic.js`.
- Serve: `timeout 900 python3 -m http.server -d web 8779 >/dev/null 2>&1 &` (never wait on it or read its output).
- Screenshots (`HWGL=1 BASE=http://localhost:8779 node .shots/h/shot.js <hash> <out.png>`):
  `.shots/18a4-street.png` (`#street,sim=12`), `.shots/18a4-street86.png` (`#street86,sim=20`),
  `.shots/18a4-dridu.png` (`#dridu,sim=8`), `.shots/18a4-night.png` (`#street,night,sim=12`),
  `.shots/18a4-pajurei24.png` (`#pajurei24,sim=12`).
- Open every PNG: cars look like cars with wheels and glass, buses are long articulated with poles on the wires,
  people walk with legs/arms, night shows headlights/tail lights. Print all console lines with a tiny puppeteer-core
  script (from `.shots/h/node_modules`) for errors and audit counts, then delete the script.
- Kill the server and any Chrome you started. Short summary: what changed, counts, screenshots, anything left.
