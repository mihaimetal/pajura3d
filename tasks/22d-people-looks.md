# Task 22d: better looking people and animation

Edit only `web/models.js` (person geometry/shader) and, if needed for new attributes, the people section of
`web/traffic.js`.

Improve `models.person()` (read its builder functions and the walk-cycle vertex shader only):
- Proportions: ~7.5 heads tall, narrower shoulders for some, legs ~half the height, visible neck, rounded torso
  (not boxes), simple hands and shoes; height variation 1.55-1.95 m, children ~1.2 m (~8%).
- Clothing variety by instance: jackets (open/closed), coats, jeans/dark trousers/skirts, hair (several styles and
  colours incl. grey) or hats/hoods, backpacks and shoulder bags, an umbrella for a few; muted realistic colours.
- Animation (vertex shader): natural walk cycle with knee bend (two-segment legs), arm swing opposite to legs,
  slight torso counter-rotation and vertical bob, speed-matched stride (no foot sliding: stride length × frequency =
  walking speed); idle people shift weight / turn head slowly; keep it instanced (no skeletons per person).
- Keep the API (`person()` -> body/head/bag + `fill()`), performance (600+ people at 60 fps), and night lights.
- Check: a close-up shot script: frozen camera at 6 m from a walking group (`.shots/22d-people-1.png`, and two more
  at +0.3 s and +0.6 s), plus `#pajurei24,sim=12` as `.shots/22d-pajurei24.png`. Open them.

**Never block on a background process:** start the web server as `timeout 900 python3 -m http.server -d web 8787 >/dev/null 2>&1 &`, never wait for or read its output, kill it when done. Screenshots: `BASE=http://localhost:8787 node .shots/h/shot.js <hash-without-#> <out.png>` (SwiftShader). Print console lines (errors, `[traffic] on-carriageway:` must stay total=0) with a tiny puppeteer-core script from `.shots/h/node_modules`, delete it after. Read files in chunks of <= 200 lines, never re-read a chunk, use `grep` for anchors. Do not edit `scene.json`, `scripts/`, `data/`. Leave no Chrome or server running. End with a short summary: what changed, how checked, what is left.
