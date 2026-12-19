# Task 18a2: wire facades.js into app.js + add the #pajurei24 view

Small follow-up to 18a (which ran out of steps while reading). Already done and committed (a0d6768), do NOT redo:
`detail.js` has `opts.skip(b, i)`; `facades.js` has linear-space colours and oriented boxes; `models.js` bag fix.

**Edit only `web/app.js`.** Do not touch `traffic.js`, `models.js`, `vegetation.js` (later tasks), `scene.json`,
`scripts/`, `data/`. Do not read `traffic.js` at all. Read `facades.js` only lines 1-20 and 895-918 (its API).

## 1. Facades for blocks of flats

In `addBuildings()` (`web/app.js` ~line 557):
- `import { buildBlockFacades, isBlockOfFlats } from './facades.js';`
- `detail = buildDetailedBuildings(THREE, list, { night: nightMode, skip: isBlockOfFlats });` (full list, indices stay aligned)
- `facades = buildBlockFacades(THREE, list, { night: nightMode });` with the **full** list, add `facades.group` to the
  scene, set cast/receive shadow on its meshes, mark them `userData.isFacade = true`, push them into `pickables`.
  On rebuild (night toggle calls `addBuildings()` again) remove them from `pickables`, `scene.remove` and `dispose()`
  the old facades first, exactly like the existing detail block.
- In `pickAt()` (~line 1045) add a branch: `if (facades && o.userData.isFacade) { const idx = facades.pick(h); if (idx >= 0) return { kind: 'building', idx }; continue; }`
  so clicking/hovering a block shows its info panel. The vertex-colour hover highlight only needs to keep working on
  detail meshes; if facades meshes have no `color` attribute just skip highlight for them without errors.

## 2. `#pajurei24` view

Add `applyPajurei24View()` next to `applyDriduView()` (~line 1553) and dispatch it from the hash list (~line 1802)
like `dridu`. Pedestrian eye height on Strada Pajurei near no. 24, looking roughly east along the street:
camera at world `(330, 2.5, -272)` (scene x=330, y=272; world Z = -y), target ~60 m ahead along the street axis.
Find the actual street direction from `sceneData.roads` (the segment of Strada Pajurei nearest (330,272)) instead of
guessing, and put the camera on the carriageway centre. Reference photo `.shots/ref/real-pajurei-24.png` (compare
only, never copy it): road going straight ahead, trees + hedge + pavement on the LEFT, a low retail pavilion
(`w45515151`) with parked cars on the RIGHT, a tall ~11-storey block (Bl. F13 / E9) behind it to the right.
Use a ~60-65° vertical FOV only if the existing views don't already; keep other views unchanged.

## 3. Check

- `node --check web/app.js`.
- Serve: `timeout 900 python3 -m http.server -d web 8777 >/dev/null 2>&1 &` (never wait on it or read its output).
- Screenshots (`HWGL=1 BASE=http://localhost:8777 node .shots/h/shot.js <hash> <out.png>`):
  `.shots/18a2-pajurei24.png` (`#pajurei24,sim=12`), `.shots/18a2-street.png` (`#street,sim=12`),
  `.shots/18a2-night.png` (`#pajurei24,night,sim=12`), `.shots/18a2-start.png` (no hash).
- Open each PNG. Confirm: blocks are light-to-mid concrete grey with windows/balconies (not charcoal, no
  z-fighting double walls), night shows lit windows, no `pageerror`. Compare `18a2-pajurei24.png` with the reference
  and adjust the camera once or twice if the framing is clearly off (wrong direction, inside a building).
- Kill the server and any Chrome you started. End with a short summary (what changed, screenshots, what differs
  from the photo).
