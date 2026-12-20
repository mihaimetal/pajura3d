# Task 23: fix the walk-cycle leg animation

Edit `web/models.js` ONLY (the vertex-shader walk cycle: `makeWalkInjector`, ~line 588, and
`buildPersonLegs`, ~line 714). Both the walk-mode avatar (web/walk.js) and the NPC pedestrians
(traffic.js) share this shader, so the fix improves both.

Two observed bugs — look at the evidence screenshots first (`.shots/`):

1. **Idle marching.** `.shots/diag-leg-idle-1.png` / `diag-leg-idle-2.png`: standing still
   (aMove = 0) the avatar's knees keep bending, as if marching in place. Cause: the knee-bend term
   `ka` (~line 628) is NOT multiplied by `aMove` (the limb swing `waP` is). Multiply it.
2. **Shin detaches from thigh while walking.** `.shots/diag-leg-walk-1.png`: one leg shows a clear
   gap between thigh and shin. Cause: the knee rotation is applied around the STATIC `aPivot2`
   AFTER the hip-swing rotation already moved the knee, so the shin pivots about a point that is no
   longer the knee. Fix so the shin stays attached at every phase — e.g. apply the knee rotation
   FIRST (rest space, then the hip swing carries thigh+shin together), or rotate around the
   post-swing knee position `aPivot + R(waP) * (aPivot2 - aPivot)`. Your choice; verify visually.

Constraints:
- Keep the packed-vec4 attribute layout (aLimb); NO new attributes (SwiftShader attribute-slot
  budget is tight — see the comment at ~line 585).
- Bump BOTH `customProgramCacheKey` strings ('paj-person-walk-v2' / 'paj-person-depth-walk-v2') so
  the programs recompile.
- Do not change the `models.person()` / `fill()` API; do not touch traffic.js / walk.js.
- Gait sanity after the fix: legs alternate (opposite phase), arms opposite to the same-side leg,
  feet stay near the ground, no thigh/shin gap at any phase, idle = straight legs with only the
  subtle idle sway.

Check (reuse the TEMP probe `.shots/h/legprobe.js` — it orbits to a side view, shoots idle frames
then walks with W held): start the server as
`timeout 600 python3 -m http.server -d web 8792 >/dev/null 2>&1 &`; run
`HWGL=1 BASE=http://localhost:8792 node .shots/h/legprobe.js` (HWGL=1 = GPU path, much faster than
SwiftShader). Save/compare against `.shots/diag-leg-*.png`: idle frames must show STRAIGHT legs,
walk frames must show attached legs and a clean alternating gait. Keep 3-4 of them as
`.shots/23a-idle-1.png`, `.shots/23a-walk-1..3.png`, open them and look. No `pageerror`.

**Never block on a background process:** start the web server as above, never wait for or read its
output, kill it when done. Read files in chunks of <= 200 lines, never re-read a chunk, use `grep`
for anchors. Do not edit `scene.json`, `scripts/`, `data/`. Leave no Chrome or server running.
End with a short summary: what changed, how checked, what is left.