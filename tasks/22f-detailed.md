# Task 22f (detailed): avatar can ride the trolleybus

Edit `web/walk.js` (main), `web/app.js` and `web/index.html` (UI wiring
only), `web/traffic.js` ONLY for the two small hooks in section 1.
Requires 22c (`traffic.vehicleAtStop`, `debugStops`) and 22e (walk
mode) — both committed (0bdd06b, 30a52a3). Verify they exist first
with `grep -n vehicleAtStop web/traffic.js`. Do not edit `scene.json`,
`scripts/`, `data/`. Read in chunks of <= 200 lines, never re-read a
chunk; anchors below were verified against the current code.

## What the code does today (verified)

- `createWalkMode(opts)` in `web/walk.js` (factory grep
  `export function createWalkMode`). Avatar state: `x, y, z, yaw`,
  `orbitYaw`, `pitch`, `dist` (camera 3 m behind shoulder, 1.7 m up),
  `root` (THREE.Group at the feet, `root.rotation.y = yaw`).
  `simulate(dt, elapsed)` runs only when `active`; WASD/arrows +
  Shift (1.4 / 3.5 m/s), joystick, ground sampling via `groundY(x,z)`,
  building collision via `resolveCircle`, camera follow with
  exponential smoothing `k = 1 - Math.exp(-9*dt)` (`snapNext` forces
  1). Input handlers guard on `active` and on typing targets.
  Public API: `setActive`, `update(dt, elapsed)` -> `simulate`,
  `getAvatarPos`, `getYaw`, `setOrbitYaw`, `facePoint`, `stepDebug`,
  `dispose`. DOM UI is created in JS (joystick) and appended to
  `opts.container` — do the same for the prompt/panel, do NOT edit
  index.html except if a static element is strictly needed (it is
  not; create them in walk.js).
  Spawn: near the 86 terminus / retail complex `w45515151`
  (grep `spawnX`), default (371, -269.5) in world (x, z) — world is
  X = scene x, Z = -scene y.
- `app.js`: `walk.update(dt, clock.elapsedTime)` in the main loop
  when `walkActive`; `setWalkMode(on)` toggles `walk.setActive(on)`,
  controls, and the `#modeBtn` icon. `traffic` is created before
  `walk` — check the creation order with grep and pass the traffic
  object into `createWalkMode` via `opts.traffic` from app.js (one
  line). Walk mode must keep working when `opts.traffic` is absent
  (headless `stepDebug` tests): guard every ride feature on it.
- `traffic.vehicleAtStop(pos, radius)` (grep it): `pos` is
  `[x, y]` SCENE coords, `radius` in scene metres. Returns null or
  `{ vehicle, doors, routeRef, stopName, stopS }` — only for a bus
  with `dwell > 0 && stopIdx != null` whose `lastPose` is within
  radius. `doors` are scene-coordinate `[x, y]` pairs (front-section
  doors at +/-3.2 m along heading). `vehicle` is the internal bus
  object `b` (fields used below: `b.lastPose {x,y,yaw}`,
  `b.doors`, `b.dwell`, `b.stopIdx`, `b.route {ref, mode, stops,
  stopInfo, path, loopS}`, `b.holdS`, `b.s`, `b.dir`).
  LIMITATION: it only works while stopped. Riding needs live data
  while moving — hence the hook below.

## 1. traffic.js hooks (small only)

- Add `vehicleInfo(vehicle)` to the public API (next to
  `vehicleAtStop`): returns null if the vehicle is not found, else
  `{ pos: [b.lastPose.x, b.lastPose.y], yaw: b.lastPose.yaw,
     doors: b.doors, routeRef: b.route.ref, mode: b.route.mode,
     holding: b.dwell > 0 && b.stopIdx != null,
     stopName: <stopInfo name of stopIdx or ''>,
     nextStopName: <first stopInfo entry with s strictly ahead of
       b.s in direction b.dir, else ''>,
     nextStopS: <its s or null>, dwell: b.dwell }`.
  Do not change `vehicleAtStop`.
- Avatar hold: in `updateBuses`, the `if (b.dwell > 0)` branch must
  not decrement dwell while `b.avatarHold` is true (boarding or
  alighting in progress). Initialise `avatarHold: false` at bus
  creation. No other traffic.js changes.

## 2. Prompt and boarding (walk.js)

- Each `simulate` frame when `active` and not riding: call
  `traffic.vehicleAtStop([x, -z], 6)` (scene y = -world z). If it
  returns a hit and the avatar is within 6 m of one of `hit.doors`
  (scene distance to the nearest door <= 6 m), show a prompt button
  (created once in JS, appended to `container`, styled like the
  joystick: absolute, z-index 20, rounded, visible only then):
  label `Urcă în <routeRef>` (e.g. "Urcă în 86"). Pressing it, or
  pressing `KeyE`, starts boarding. If no hit / no door in range,
  hide the prompt. KeyE must be handled in `onKeyDown` (guard on
  `active`, not riding, prompt visible).
- Boarding: pick the nearest door. Set `vehicle.avatarHold = true`
  FIRST (so the bus cannot leave). Then move the avatar in a
  straight line from its current world position to the door world
  position (door scene [dx, dy] -> world (dx, -dy)) at 1.4 m/s,
  facing the direction of travel, playing the walk animation
  (`animMove = 1`, freq `4.19 * 1.4`). Ignore WASD during boarding.
  On arrival: `root.visible = false`, clear `avatarHold`, enter
  riding state with the vehicle reference and the door used.
  Boarding must never teleport the avatar.
- While boarding or riding, if the vehicle becomes invalid
  (`vehicleInfo` returns null), cancel safely: boarding -> back to
  normal walk; riding -> place the avatar at the last known door
  position and resume walking. Do not crash.

## 3. Riding

- While riding: `root.visible = false`. Camera: use
  `traffic.vehicleInfo(vehicle)` each frame; camera target follows
  the vehicle from behind/side: world position of `pos`, camera at
  `pos + heading * -14 m` (heading from `yaw`: forward in world is
  `(sin(yaw), -cos(yaw))` — verify against walk.js convention
  "rotation.y = atan2(dx, dz)"), height +5 m, look at the vehicle
  centre at +1.5 m. Smooth with the same exponential `k`
  (`1 - Math.exp(-9*dt)`). Dragging still orbits `orbitYaw` around
  the vehicle if convenient; at minimum the camera must track the
  vehicle without jumping.
- Panel: a small DOM panel (created in JS, appended to `container`,
  hidden unless riding) showing `Traseu: <routeRef> · Următoarea
  stație: <nextStopName>` (use `vehicleInfo`). Update its text each
  frame (cheap: only when the values change).
- At every stop (`vehicleInfo.holding` becomes true), show a
  "Coboară" button (same prompt element, relabelled). Pressing it or
  `KeyE`: set `vehicle.avatarHold = true`, then walk the avatar
  (straight line, 1.4 m/s, visible again from the door) from the
  door world position to a pavement point 3 m away from the door,
  perpendicular to the vehicle heading on the kerb side (the side
  away from the road centreline: use the door's offset relative to
  `pos` — place the avatar at door + outward normal * 3, where the
  outward normal is the side of the heading vector pointing away
  from `pos`; if that lands inside a building footprint, fall back
  to door + heading * 2). On arrival: `root.visible = true` is set
  at walk start, clear `avatarHold`, exit riding, resume normal
  walk mode (orbitYaw behind the avatar).
- Riding through the 86 loop (`route.loopS >= 0`, direction flips)
  must work: rely only on `vehicleInfo`/`lastPose`, never assume
  `dir` stays +1.
- Switching walk mode off (`setActive(false)`) while riding must
  clear riding state, hide prompt/panel, and leave the vehicle
  unheld (`avatarHold = false`).

## 4. Check

Server: `timeout 900 python3 -m http.server -d web 8789 >/dev/null 2>&1 &`
- never wait on it, never read its output, kill it when done. Leave
  no Chrome or server running. Screenshots:
  `cd ~/paj/.shots/h && HWGL=1 BASE=http://localhost:8789 node shot.js <hash-without-#> <out.png> [secs]`.
- Puppeteer script (`.shots/h/node_modules`, delete it after):
  load `#walk` at the terminus, drive `walk`/`traffic` updates
  manually if needed (headless rAF barely advances — same pattern
  as the 22b2/22c probes), wait until `vehicleAtStop` reports a
  trolleybus stopped near the spawn, press `E` (dispatch a real
  keydown), advance sim until the next stop, press `E` again.
  Save `.shots/22f-board.png` (mid-boarding or prompt visible),
  `.shots/22f-ride.png` (riding, vehicle in frame, panel visible),
  `.shots/22f-alight.png` (after alighting, avatar walking).
  Open them yourself and confirm each state. No `pageerror`.
  If the spawn has no stop within reach, walk the avatar toward the
  nearest stop using the script (set keys / stepDebug) — do not
  change the spawn to make the test pass.
- Console probe: no `pageerror`, audit total=0.

Finish with a short summary in English: files changed, how verified
(with what the screenshots show), assumptions, anything left undone.
Do not commit.
