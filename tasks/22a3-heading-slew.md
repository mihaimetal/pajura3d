# Task 22a3: close 22a with a heading rate limit (simple, robust)

22a / 22a2 already: fixed car position jumps (0 now), built arc+straight / two-arc turn paths in `startCarTurn`
(`turnBuildAS`, `turnBuildTwoArc`), confirmed the 86 loop is counter-clockwise and buses are smooth. Their remaining
plan (Bézier ladders, rendered-dθ acceptance, end-dense resampling) is **dropped**: too complex. Do NOT port it.

Edit only `web/traffic.js`. Do not read the `.shots/*.js` scratch files.

## Steps
1. Remove the `// TEMP 22a2 instrumentation` block in `startCarTurn` (~line 1211, `window.__allTurnDbg`) and any other
   `window.__*Dbg` hooks: `grep -n "__.*Dbg\|TEMP 22a" web/traffic.js` must print nothing.
2. **Heading slew limit for drawn cars** in `writeCarMatrix` (~line 851): keep a per-car `c.drawYaw`. Each update,
   move it towards the path yaw by the shortest angle, at most `maxRate·dt` (maxRate ≈ 2.2 rad/s ≈ 0.073 rad per
   1/30 s; when stopped allow the same rate). Initialise `drawYaw` to the path yaw on spawn/respawn so new cars do not
   spin. Use `drawYaw` for the car body and its head/tail lights/beams. Position stays on the path. If the gap between
   drawYaw and path yaw exceeds ~1.2 rad for more than 1 s (rare: path flips), snap only while the car is outside the
   camera frustum, else keep slewing.
3. Same slew for the articulated rear sections and buses/trams only if they don't already have it (check
   `updateBusSwing`; do not break the 86 loop).
4. Probe: a tiny puppeteer-core script (`.shots/h/node_modules`) that steps 120 s sim at 1/30 s and prints the max
   |Δ drawn yaw| per step for cars and buses (must be <= 0.08 and <= 0.15) and max position step (no teleports:
   <= speed·dt + 0.05 m). Expose a read-only `traffic.debugHeadings()` if needed (keep it, it is small).
5. Screenshots `BASE=http://localhost:8791 node .shots/h/shot.js <hash> <out.png>`: `dridu,sim=6` ->
   `.shots/22a-dridu.png`, `street,sim=10.5` -> `.shots/22a-street.png`. Open them.
6. Delete every scratch file 22a/22a2 left: `cd .shots && rm -f check22a*.js dbg*.js probe22a*.js arc22a*.js
   feas22a*.js turnval22a*.js turngeo.json over22a*.json snaps22a*.json`, plus your own probe script.
   `git status --short` must show only `web/traffic.js` modified and the two new PNGs.

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server -d web 8791 >/dev/null 2>&1 &`, never wait for or read its output, kill it when done. Read in chunks of <= 200 lines, never re-read a chunk. `[traffic] on-carriageway:` must stay total=0. Leave no Chrome or server running. End with a short summary with the max numbers.
