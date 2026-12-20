# Task 22c (detailed): trolleybuses stop at every station, people board and alight

Edit only `web/traffic.js` (and `web/models.js` only if a door hook is needed).
Do not edit `scene.json`, `scripts/`, `data/`. Read files in chunks of <= 200
lines, never re-read a chunk; use `grep -n` for anchors. The anchors below
were checked against the committed code before dispatch; if a line moved by a
few lines, grep the symbol name, do not guess.

## What the code does today (verified, 21410c8 + 22b2)

- Routes are built in `web/traffic.js` near `route.laneOffs` (grep
  `route.stops.push(bestS)`). `route.stops` is an array of arc-length numbers
  `s` only; the stop name/mode/`p` from `stopsData` (grep `let stopsData`) are
  discarded. Stop data in `scene.json`: `{mode, name, p:[x,y], shelter?, ...}`,
  31 stops. `transit` is filtered to `trolleybus`/`tram` only (grep
  `let transit`), so `route.stops` only contains stops whose `mode` matches
  the route mode.
- Vehicles: `buses[]` objects have `route, s, dir, speed, v, seg, dwell,
  served` (a `Float64Array` per stop, last-served `simTime`). `updateBuses(dt)`
  (grep `function updateBuses`) handles `dwell > 0` first, then `swing`
  (U-turn arc), then `settle`, else the normal drive branch. The normal
  branch caps `vT` by curvature `r.lim[li]` and endpoint slowdown, limits
  acceleration to brake 4.5 / accel 1.4 m/s^2, advances `b.s`, and pauses at
  stops with this crude block (grep `pause briefly at stops`):
  `if (Math.abs(b.s - r.stops[j]) < 1.2 && simTime - b.served[j] > 25) {
  b.dwell = 2.5 + (j % 3); b.served[j] = simTime; b.v = 0; break; }`
  i.e. instant stop, 2.5-4.5 s dwell, no door alignment, no boarding.
- The front-section pose is computed later in the same function from
  `posAt(r.path, b.s, ...)` plus lane offset, giving `fpx, fpy, fY, fyaw`
  (grep `front-section state`). The articulated rear chases a hitch point;
  at standstill (`vF` ~ 0) it freezes. Vehicle is 18 m articulated
  (`ART_LEN = 18.0` in `models.js`); front section centre is what `posAt`
  returns. `busFront = trolMod.dims.len / 2` (= 9) is the headlight offset.
- People: `people[]` is a fixed-size instanced array (`nPeople`,
  `personTarget` default 340). Stop waiters are created at init (grep
  `People waiting at/near the stops`): `wait: true`, `speed: 0`, placed on
  the nearest walk path (`best.item.path`, `best.s`, `off`, `y`), up to 2 per
  distinct stop (deduped on a 6 m grid). In `updatePeople(dt)` (grep
  `function updatePeople`) waiters only sway in place. Other walkers move
  along `p.path` by `p.s`, `p.dir`, `p.speed`, lateral `p.off`.
- Shrink/fade at a point already exists for building doors: the `p.enter`
  state machine in `updatePeople` (phases 0 walk off footway, 1 shrink at
  door, 2 hidden dwell, 3 grow back, 4 step back on; rendering uses
  `px/pz` overrides and a per-frame `scale`). Reuse this pattern for doors;
  do NOT change `fill()`/shader attributes for boarding.
- Public API: the factory returns an object near the bottom (grep
  `public API`): `counts`, `update`, `debugVehicles()`, `debugHeadings()`,
  `debugDensity()`, `debugEvents()`, `setVisible`, `setNight`. `simTime` is
  a module-level `let` updated in `update(dt, elapsedTime)`. There is no
  `vehicleAtStop` yet.

## 1. Keep stop identity, stop at every stop

- Add a parallel array `route.stopInfo` built in the same loop that pushes
  `route.stops[j]`: `{ s: bestS, name: s.name, mode: s.mode, p: s.p }`.
  Keep `route.stops` as numbers (the `served` array is indexed by it) and
  keep the 30 m proximity rule and the mode filter unchanged.
- Replace the crude pause block with a target-stop hold:
  - Pick the next stop ahead: smallest `r.stops[j]` with
    `(r.stops[j] - b.s) * b.dir > 0` (skip stops already passed this pass,
    using `b.served[j]` only as a guard against re-triggering while held).
  - Brake smoothly: when the stop is within 30 m ahead, cap the target
    speed by a braking profile `vT = min(vT, sqrt(2 * 3.0 * distToHold))`
    (dist in metres, in the travel direction), still under the existing
    4.5 m/s^2 brake limit. No instant `b.v = 0` except at the hold point.
  - Hold point: stop when `b.s` reaches `stopS + b.dir * 6` (front-section
    centre 6 m past the stop's arc position in the travel direction), so
    the vehicle's front is just past the stop sign. Clamp the hold inside
    `[0.5, r.path.len - 0.5]`. Set `b.dwell`, `b.holdS`, `b.stopIdx = j`,
    `b.served[j] = simTime`, and snap `b.s` to the hold point only once
    `v` is below 0.05 m/s (then set `v = 0`). While `b.dwell > 0` the
    existing first branch already freezes `s`; add the guard that dwell
    is only entered via the hold, not by crossing `|b.s - stop| < 1.2`.
  - After dwell ends, clear `b.stopIdx`, re-accelerate with the existing
    1.4 m/s^2 limit. A vehicle must not skip a stop because of `swing` or
    `settle`: if `swing`/`settle` is active, do not set a target stop.
- Dwell duration, decided at hold entry from waiters near the stop
  (count `p.wait` people within 15 m of `stopInfo[j].p`):
  - terminus stop (route has `r.loopS >= 0` and the stop is within 40 m
    of `r.loopS` or within 40 m of a path end): 60-90 s;
  - waiters present: 15-25 s (scale with waiter count, e.g. 15 + 3 per
    waiter, capped at 25);
  - no waiters: 8 s.
  - Hard cap: 40 s for normal stops, 90 s for terminus stops. Boarding
    (below) may extend a dwell up to that cap only, never beyond it.
- `served` cooldown: keep a guard so the same stop is not re-triggered
  immediately after departure (the "ahead of b.s" test already handles
  this; keep `served` updated and do not rely on the old 25 s value).

## 2. Boarding and alighting

Doors: front section only, two doors at +/-3.2 m from the front-section
centre along the heading (`fyaw`). Compute their world positions
`[x, y]` (scene coords, same convention as `posAt`: `x = fpx`, `y = fpy`)
every frame in `updateBuses` after the pose is known and store them on the
bus as `b.doors = [[x1, y1], [x2, y2]]` plus `b.lastPose = {x: fpx, y: fpy,
yaw: fyaw}`. (If door placement looks wrong in screenshots, adjust the
+/-3.2 m offsets only, not the geometry.)

- On hold entry, in `updateBuses` (or a helper called from it): choose
  up to 2 nearest waiting people within 15 m of the stop for boarding,
  and up to 4 riders (`p.riding === b`) for alighting. A bus carries a
  `passengers` count (init 0 at bus creation).
- Boarding state on the person: `p.board = { phase: 0|1, x, y, b, door }`
  where `x, y` is the chosen door world position. In `updatePeople`, handle
  `p.board` before the normal walk branch, mirroring `p.enter`:
  phase 0 walks straight from the person's current world position to the
  door at 1.3 m/s (render with `px/pz` overrides like `p.enter` phase 0,
  facing the door); phase 1 shrinks at the door over 0.4 s (scale 1 -> 0),
  then `p.board = null`, `p.riding = b`, `p.wait = false`, `b.passengers++`,
  hidden (scale 0 in the render section). Boarders must disappear only at
  the door, never mid-street.
- Alighting state: `p.alight = { phase: 0|1, x, y, from: [doorX, doorY],
  path, s, off, y }` - walk from the door to a pavement point on the
  person's stored home path (save `p.home = {path, s, off, y}` when the
  person boards), then on arrival restore `p.path/p.s/p.off/p.y`, set
  `p.riding = null`, `p.wait = false`, `p.speed` to a normal walk speed,
  `b.passengers--`. Walking straight from door to the home pavement point
  is acceptable (short, kerb-side).
- While any `p.board`/`p.alight` for this bus is unfinished, do not let
  dwell run out: extend `b.dwell` in small increments (0.5 s) up to the
  cap above. A bus never leaves with a person half-way to a door.
- Waiter refill: keep a list of wait slots built during waiter creation
  (`{path, s, off, y, stopP}`). Every ~10 sim s (a module timer like
  `errandT`), for each stop with fewer than 2 waiters, convert one nearby
  ordinary walker (within 30 m, not `wait`, not `enter`, not `riding`,
  not `errand`) into a waiter on a free slot of that stop. Density must
  stay stable: no person is created or destroyed, only converted.

## 3. Public API

Add to the returned object:

    vehicleAtStop(pos, radius) {
      // pos: [x, y] scene coords. Returns null or
      // { vehicle: b, doors: b.doors, routeRef: b.route.ref,
      //   stopName: <current stop name or ''>, stopS: b.holdS }
      // Only buses currently holding at a stop (b.dwell > 0 && b.stopIdx != null)
      // whose front-section centre (b.lastPose) is within radius of pos.
    }

Also add `debugStops()` returning, per route, the stops served in the
last 300 s sim (e.g. count of holds per stop index, using `b.served` or a
new `b.holds` counter per bus) so the check can prove every stop is
served. Keep all existing API entries unchanged.

## 4. Check (all of it, report numbers)

Server: `timeout 900 python3 -m http.server -d web 8786 >/dev/null 2>&1 &`
- never wait on it, never read its output, kill it when done. Leave no
  Chrome or server running. Screenshots:
  `cd ~/paj/.shots/h && HWGL=1 BASE=http://localhost:8786 node shot.js <hash-without-#> <out.png> [secs]`.
- Tiny puppeteer-core probe from `.shots/h/node_modules` (delete it
  after): drive `tr.update` manually if needed (the headless animation
  loop barely advances, as in the 22b2 probe), collect `debugStops()`,
  `debugEvents()`, `debugDensity()`, audit log lines and `pageerror`s.
- 300 s sim log: every stop of every route must have been served at
  least once (print the list, mark any unserved). Audit total must stay
  0; no `pageerror`.
- Screenshots: use the arrival/hold times printed by the probe to pick
  sim times where a trolleybus is held at a stop; save
  `.shots/22c-stop-1..4.png` (`street86,sim=N`). Open them yourself and
  confirm people walking to/from doors (not just standing). At least one
  shot must show a boarded/alighted person in motion.
- If a stop is never reached because of the hold point or braking, fix
  the hold logic, do not weaken the check.

Finish with a short summary in English: files changed, how verified
(with the actual counts), assumptions, anything left undone. Do not commit.
