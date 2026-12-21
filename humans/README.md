# Walking humans (BoneDry 0.2.0)

Three in-place walk loops, each with a `.bd` source, a ready-to-play `.glb`,
and an 8-frame contact-sheet preview `.png`. All validated with:

    bonedry eval --strict --deny-warnings --out walker_<name>.glb --out walker_<name>.png walker_<name>.bd

(swept CCD, foot-slide and skin-collapse lint on; exit 0, 0 warnings.)

| File | Scale | Stride / speed | Step | Lean | Bounce | Cycle | Frames |
|---|---|---|---|---|---|---|---|
| walker_casual.glb | 1.00x | 0.85 m / 1.30 m/s | 0.11 | 0.08 | 0.035 | 0.654 s | 21 |
| walker_heavy.glb | 1.02x, stiff skin | 0.62 m / 0.78 m/s | 0.07 | 0.06 | 0.060 | 0.795 s | 25 |
| walker_brisk.glb | 1.12x | 1.18 m / 1.95 m/s | 0.13 | 0.16 | 0.045 | 0.605 s | 19 |

Gait is BoneDry's Overgrowth stride-wheel (analytic 2-bone IK legs, duty
factor 0.5, zero foot slide); the root stays in place, so move the node
yourself in the scene.

Engine limits, stated plainly: in 0.2.0 `walk_cycle()` hardcodes
`arm_swing_rad=0.42` (no per-character arm-swing parameter) and `scale_rig`
is uniform only, so "broad" (heavy) and "lean" (brisk) are expressed through
gait parameters, height scale and skin stiffness, not non-uniform body
proportions. If the engine gains those knobs, the `.bd` files are the place
to add them — no re-rigging needed.

`bonedry` itself: installed natively from GitHub Releases
(`bonedry-linux-x86_64.tar.gz`) to `~/.local/bin/bonedry`; not vendored here.
