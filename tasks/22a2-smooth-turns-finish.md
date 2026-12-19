# Task 22a2: finish 22a (smooth car turns) and confirm the 86 loop direction

Task 22a (`tasks/22a-smooth-turns.md`, read it) ran out of steps mid-way. Its work is uncommitted in `web/traffic.js`
plus scratch files in `.shots/`. Its own hand-over notes:

- Root cause of car heading snaps: sharp junction turns (~100-180°) use a cubic Bézier whose control polygon folds
  back (exit tangent ≈ -entry tangent), giving 140-180° kinks. Turns <= ~90° are fine.
- Fix designed and validated offline in `.shots/dbg-bez3.js`: **arc + straight**, solve `d = R·A(θ) + L·v` exactly,
  side from cross(u,v)/d; per-step dθ = v·dt/R, so R >= 0.85 m is enough at TURN_V_SHARP = 3.8 m/s. Some synthetic
  101-165° cases have no R >= 1 solution; needs a fallback (e.g. a short 3-point turn / two arcs, or slow to 2 m/s).
- 1531 real turn geometries are in `.shots/turngeo.json` (from `startCarTurn`).
- Buses are already fine (`startBusSwing` is a circular arc, max 0.038 rad/step).
- Temporary debug hooks are still in `web/traffic.js`: the `__turnDbg` logger in `startCarTurn` and the
  `__py` / `__snapDbg` detector in `writeCarMatrix`. A probe exists: `.shots/probe22a.js`.

Edit only `web/traffic.js` (scratch scripts in `.shots/` are fine, delete them at the end).

## Steps
1. Offline: run arc+straight over every geometry in `.shots/turngeo.json` (reuse `build()`/`worstDth()` from
   `.shots/dbg-bez3.js`); pick the fallback for the no-solution cases; every real geometry must reach max dθ < 0.15
   rad per 1/30 s step.
2. Implement it in `startCarTurn` for turns > ~95° (keep Bézier for gentler ones).
3. Remove both debug hooks; `grep -n "__turnDbg\|__snapDbg\|__py" web/traffic.js` must print nothing.
4. 86 loop: confirm (log) that trolleybuses go round the retail complex loop only counter-clockwise (seen from above,
   north up), and the loop exit / U-turn does not drive any part of the loop clockwise. Fix if not.
5. Re-run the probe: max |dθ| per step for cars AND buses over 120 s sim < 0.15 rad (print both).
6. Screenshots `BASE=http://localhost:8790 node .shots/h/shot.js <hash> <out.png>`: `dridu,sim=4/5/6/7/8` ->
   `.shots/22a-dridu-N.png`, `street,sim=10/10.5/11` -> `.shots/22a-street-N.png`. Open a few.
7. Delete `.shots/check22a.js`, `.shots/dbg*.js`, `.shots/probe22a*.js`, `.shots/turngeo.json`.

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server -d web 8790 >/dev/null 2>&1 &`, never wait for or read its output, kill it when done (if it expired, `curl` before reuse and restart). Read files in chunks of <= 200 lines, never re-read a chunk. Do not edit `scene.json`, `scripts/`, `data/`. Leave no Chrome or server running. `[traffic] on-carriageway:` must stay total=0. End with a short summary: what changed, the max dθ numbers, loop direction result, what is left.
