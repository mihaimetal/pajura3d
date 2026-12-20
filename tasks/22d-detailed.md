# Task 22d (detailed): better looking people and animation

Edit `web/models.js` (person geometry + walk shader) and the people
section of `web/traffic.js` only where noted. Also update the two
`pers.fill` call sites if the return shape changes (`web/traffic.js`
people mesh creation, `web/walk.js` avatar). Do not edit `scene.json`,
`scripts/`, `data/`. Read in chunks of <= 200 lines, never re-read a
chunk; use `grep -n` for anchors (verified against commit 0bdd06b).

## What the code does today (verified)

- `buildPersonBody(THREE)` (grep it): single merged geometry. Legs are
  single cylinders (0.075->0.055, length 0.86, centre y=0.49, hip pivot
  y=0.92, swing +/-0.42 rad) with shoe boxes on the same pivot; hips box
  at y=0.97; torso is a tapered BoxGeometry (0.34 x 0.48 x 0.22,
  translate y=1.26, top tapered 0.86x); shoulder balls at y=1.46;
  arms single cylinders (length 0.56, shoulder pivot y=1.44, swing
  +/-0.30, opposite the same-side leg). Total height ~1.73 m at scale 1.
  Colours are BAKED: shirt `#ffffff`, trousers `#2a2d38`, shoe
  `#26221e`, hair `#241a12`.
- `buildPersonHead(THREE)`: icosahedron head (r=0.105, scaled
  1,1.12,1.02, centre y=1.605) painted white, plus a hair cap
  (r=0.112, scaled 1.04,0.82,1.04, y=1.645) painted dark brown. One
  merged geometry, limbTag pivot (0,1.5,0), swing 0.
- `buildPersonBag(THREE)`: tote box + strap, limbTag pivot
  (0.235,1.44,0), swing 0.30 (swings with right arm).
- `makeWalkInjector`: injects `aPivot/aSwing` per-vertex and
  `aPhase/aFreq/aMove/aScale` per-instance into a Lambert material
  (`personMat`, cache key `paj-person-walk-v1`) and into
  `personDepth` (cache key `...-depth-walk-v1`). The shader rotates
  `transformed - aPivot` around the Y-axis (pivot rotation in the YZ
  plane), adds bob (0.030 m, weighted by `bobW = clamp(1-|aSwing|*3)`)
  and idle sway 0.010 m at 1.7 rad/s when `aMove == 0`, then applies
  `aScale`. No knee bend, no torso rotation, no head motion.
- `person()` returns `{body, head, bag, fill, depthMaterial, uniforms}`.
  `fill(count, fn)` creates InstancedBufferAttributes
  aPhase/aFreq/aMove/aScale on body+head+bag from a `rec`
  `{phase:0, freq:6.2, move:1, scale:1}`. Defaults until fill() runs
  are plain BufferAttributes.
- `web/traffic.js` people section (grep `const pers = models.person()`):
  ONE InstancedMesh per part (body/head/bag), `setColorAt` per instance
  tints the WHOLE mesh (body = `models.colors.shirts`, head =
  `models.colors.skins`, bag = `models.colors.bags`); `p.bag = rng()<0.3`.
  `pers.fill(nPeople, ...)` sets `rec.phase = p.phase`,
  `rec.freq = p.bobF` (4.5 + rng*2.5, independent of speed),
  `rec.move = p.wait ? 0 : 1`, scale left at default 1. Walker speeds
  are `1.0 + rng()*0.7` m/s. Waiters have `speed: 0`.
- `web/walk.js` avatar: `pers.fill(1, ...)` with phase 0.7, freq 6.2,
  move 1, scale 1; `addPart` creates one InstancedMesh per part with a
  single colour (shirt, skin, ...).

Consequence: per-instance clothing variety (separate shirt/trouser/
hair colours, coats, skirts, hats, backpacks) is impossible with the
current single baked geometry + whole-mesh tint. A part split is
required. The `fill()` API and the three names `body`, `head`, `bag`
must keep working; you may ADD part entries.

## 1. Part split (models.js)

Rebuild the person as separate geometries, all using the same material
and all carrying the SAME per-vertex attributes the shader needs
(`aPivot`, `aSwing`, plus the new `aKnee` and `aHead` below — every
geometry, including bag/backpack/umbrella/hat, must have them or the
shader compile fails; use zero values where a part does not bend).
Return them from `person()` as:

    { body, head, bag, fill, depthMaterial, uniforms,
      torso, arms, legs, hair, skirt, backpack, hat, umbrella }

where `body` = torso+shoulders merged (keeps the old name for any
other caller), `head` = head only (no hair), `hair` = hair cap/hood,
`arms` = both arms, `legs` = both legs + shoes, `skirt` = skirt cone,
`backpack` = box + straps on the back, `hat` = cap/hood, `umbrella` =
pole + canopy. Paint each part with a neutral white vertex colour so
`setColorAt` per instance gives its colour (the current approach).
`fill()` must create the InstancedBufferAttributes on ALL returned
geometries, not only body/head/bag.

Proportions at scale 1 (total ~1.78 m, legs ~half the height, ~7.5
heads with head height 0.24 m):
- legs: upper segment length 0.45 (hip y=0.92 -> knee y=0.47), lower
  segment length 0.42 (knee -> ankle y=0.05), shoe box at the foot.
  Hip x = +/-0.095. Knee pivot per side: (sx*0.095, 0.47, 0).
- hips: box 0.30 x 0.14 x 0.20 at y=0.95 (part of legs).
- torso: tapered box 0.34 wide at hips -> 0.29 at shoulders (taper
  factor 0.85 on top vertices as today), height 0.55, centre y=1.22,
  plus shoulder balls at y=1.46. Pivot (0, 1.20, 0), swing 0.
- arms: single cylinders length 0.56, shoulder pivot (sx*0.235, 1.44,
  0), swing +/-0.30 opposite the same-side leg. Add a small hand
  sphere (r=0.045) at the arm end (y ~0.88) in the same part.
- neck: small cylinder r=0.045, height 0.09 at y=1.52 (part of head).
- head: icosahedron r=0.11 scaled (1, 1.12, 1.02), centre y=1.64,
  pivot (0, 1.52, 0) (neck), swing 0.
- hair: cap icosahedron r=0.115 scaled (1.04, 0.82, 1.04) at
  y=1.675, z=-0.012 (as today). Same neck pivot.
- skirt: cone (CylinderGeometry radiusTop 0.14, radiusBottom 0.26,
  height 0.42, 8 segments) centre y=0.74, pivot (0, 0.92, 0), swing 0.
- backpack: box 0.28 x 0.38 x 0.16 at (0, 1.18, -0.26) + two strap
  boxes; pivot (0, 1.20, 0), swing 0.
- hat: cap = flattened cylinder (r 0.13 top / 0.16 bottom, h 0.09)
  at y=1.74 + brim disc (r 0.17, h 0.02) at y=1.70; pivot neck,
  swing 0.
- umbrella: pole cylinder (r 0.012, h 1.1) at (0.30, 1.05, 0.02) +
  canopy cone (r 0.42, h 0.16) at (0.30, 1.62, 0.02); pivot
  (0.235, 1.44, 0), swing 0 (static, held — it must not swing with
  the arm).

Height variation: use the existing `aScale` — in traffic.js set
`p.scale` (default 1.0) per person: 0.90-1.13 for adults
(1.60-2.01 m) and 0.68 (about 1.21 m) for ~8% children. No geometry
change needed for this.

## 2. Animation (vertex shader, makeWalkInjector)

Keep `aPivot`/`aSwing` rotation as the base. Add:
- `attribute float aKnee;` (0 = upper leg / other parts, 1 = lower
  leg). For `aKnee > 0.5`, after the swing rotation, rotate the
  vertex around the knee pivot `aPivot2` (new per-vertex attribute,
  vec3, the knee position; zero for non-lower parts) by a knee
  angle `ka = 0.9 * max(0.0, sin(uTime * aFreq + aPhase + aSwingSign))`
  where the bend only happens while that leg swings FORWARD: use the
  sign of `aSwing` (positive for the right leg) — bend when
  `sin(uTime*aFreq+aPhase) * sign(aSwing) > 0`, i.e.
  `ka = 0.9 * max(0.0, sin(uTime*aFreq+aPhase) * sign(aSwing))`.
  Rotate around the Y-axis (same convention as the main swing).
  Result: lower leg trails and bends at the knee during forward
  swing, straightens when stepping back. Feet stay near the ground
  because the swing pivot is still the hip.
- Torso counter-rotation: `attribute float aTorso;` (1 for torso +
  arms, 0 elsewhere). Rotate `transformed` around the vertical axis
  through (0, 1.20, 0) by
  `ta = 0.10 * aTorso * sin(uTime * aFreq + aPhase + 1.5708) * aMove`
  (opposite phase to the legs). Apply before the YZ swing rotation.
- Head: `attribute float aHead;` (1 for head + hair + hat). When
  `aMove < 0.5` (idle), rotate around the neck pivot by
  `ha = 0.15 * (1.0 - aMove) * sin(uTime * 0.7 + aPhase * 2.0)`
  around the Y-axis; while walking keep the head steady (no term).
  This replaces the current head bob for the head parts only — keep
  the existing `bob`/`bobW` term as is for torso/head (it already
  weights limbs out via bobW).
- Speed-matched stride (no foot sliding): in traffic.js `fill`,
  compute `rec.freq` from the person's speed and scale, using step
  length 0.75 m at scale 1 (hip height 0.92, swing 0.42 rad gives
  about 0.75 m foot travel per half cycle): one full cycle = two
  steps, so `rec.freq = 2 * PI * p.speed / (2 * 0.75 * p.scale)`
  = `4.19 * p.speed / p.scale` (rad/s). For waiters (speed 0) keep
  `rec.freq = p.bobF` (idle sway only, aMove = 0). Set
  `rec.scale = p.scale || 1`. Delete the old `rec.freq = p.bobF` for
  walkers. Update `walk.js` fill to `rec.freq = 4.19 * 1.4` (walk
  speed 1.4 m/s) instead of 6.2.
- Bump `customProgramCacheKey` for both materials to `v2`
  (`paj-person-walk-v2`, `paj-person-depth-walk-v2`).

## 3. Variety in traffic.js (people mesh creation)

Replace the three InstancedMeshes with one per returned part, using
the same `mkPersonMesh` helper pattern. Set per-instance colours and
visibility:
- `torso`/`body`: muted clothing palette — ADD a `CLOTHING_COLORS`
  array in models.js (muted: slate, olive, navy, burgundy, grey,
  beige, dark teal, charcoal, off-white, rust, plum) and export it
  via `colors.clothing`. Coats: 20% of people get `p.coat = true` —
  paint torso AND arms in the coat colour (arms use torso colour
  when coat, shirt colour otherwise).
- `arms`: shirt colour (or coat colour).
- `legs`: trouser palette (dark navy, charcoal, grey, brown, black,
  khaki) — ADD `TROUSER_COLORS`, export via `colors.trousers`.
  Skirt: 15% get `p.skirt = true` — legs mesh gets the zero-scale
  matrix, skirt mesh gets a muted skirt colour.
- `head`: skin colour. `hair`: hair palette incl. grey
  (`#b8b4ac`, `#8a8580`), black, brown, blond, red — ADD
  `HAIR_COLORS`, export via `colors.hairs`. Hats: 12% get
  `p.hat = true` — hair mesh zero-scale, hat mesh gets a muted
  colour. Hoods: count as hat with the torso colour.
- `bag`: keep 30% tote. `backpack`: 18% (independent). `umbrella`:
  5% only, and only when not carrying a backpack.
- All hidden parts use the existing `_mZero` zero-scale matrix,
  exactly like bags do today. Riding/boarded people keep scale 0 via
  the existing render path — do not break `p.board`/`p.alight`/
  `p.riding` rendering.
- Do not change `nPeople`, `personTarget`, spawn/despawn, boarding
  or errand logic. Only the mesh creation, colouring, `p.look`
  flags, `p.scale`, and the `fill` callback change.

`walk.js`: update `addPart` calls to the new part set (torso, arms,
legs, head, hair) with sensible colours; keep `pers.fill(1, ...)`.

## 4. Check

Server: `timeout 900 python3 -m http.server -d web 8787 >/dev/null 2>&1 &`
- never wait on it, never read its output, kill it when done. Leave
  no Chrome or server running.
- Close-up shot script (puppeteer-core from `.shots/h/node_modules`,
  delete it after): frozen camera 6 m from a walking group,
  `.shots/22d-people-1.png`, then the same camera at +0.3 s and
  +0.6 s (`.shots/22d-people-2.png`, `.shots/22d-people-3.png`) so
  the walk cycle (knee bend, arm swing) is visible across frames.
  Pick a group from `debugVehicles`-style people state or by driving
  `tr.update` and projecting a walker's screen position — a fixed
  `#street,sim=20` camera that happens to have people in frame is
  acceptable only if all three shots clearly show people walking.
  Open all three yourself and confirm: knee bend, opposite arm
  swing, no foot sliding, variety of colours/heights.
- Plus `#pajurei24,sim=12` as `.shots/22d-pajurei24.png`.
- Console probe: no `pageerror`, audit total=0 (same tiny probe
  pattern as before).
- Performance sanity: load the default view once and confirm the
  page renders without errors at 600+ people; do not add any
  per-person CPU work in `updatePeople` (all animation is in the
  shader).

Finish with a short summary in English: files changed, how verified
(with what the screenshots actually show), assumptions, anything
left undone. Do not commit.
