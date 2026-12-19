# Task 15: night lighting (headlights and street lamps)

The user reports, in night mode (`Noapte`, hash `#night`):

1. **Cars do not cast light from their headlights.** Every moving vehicle (cars, buses, trolleybuses, trams) must throw
   a visible beam on the road ahead: a bright, soft pool of light that fades with distance (about 15-25 m), plus
   red tail lights. It must stay fast with hundreds of vehicles: e.g. additive light pools on the ground that move with
   each vehicle (instanced), with real spotlights only for the few vehicles nearest the camera, if any.
2. **Street lamps light only a small, sharp disc.** They must light a much wider area around them (overlapping pools
   along the street, soft falloff, also lighting facades and trees a little), and the whole street should have a
   warm ambient glow, not black between lamps. Lamps along every street that has `lit=yes` in `scene.json` roads,
   and along primary/secondary/tertiary streets, about every 25-30 m, on the pavement, alternating sides on wide streets.
3. The night overall: a dark blue sky with a faint orange city glow at the horizon, enough ambient light to see the
   blocks' outlines, lit windows (already there) contributing a little light to the street.

Check with headless Chrome (serve `web/` on port 8774, see `tasks/03-fix-render.md`): `#night`, `#street,night`,
`#streetres,night`, `#dridu,night` if it exists. Open the PNGs, iterate until headlight beams and the wide lamp light are
clearly visible, and save them as `.shots/night-v3-*.png`. Report the frame time at night before and after.
Edit only `web/*.js`, `web/*.html`, `web/style.css`. End with a summary.

**CPU:** headless Chrome with SwiftShader (software GL) eats the user's CPU. Take screenshots with
`HWGL=1 BASE=http://localhost:<port> node .shots/h/shot.js <hash> <out.png>` (real GPU), use SwiftShader only if the GPU
path fails, take only the shots you need, and make sure no Chrome or `http.server` you started is left running at the end.

**Never block on a background process** (task 14 hung for an hour waiting on its own `http.server`): start the web
server as `timeout 900 python3 -m http.server -d web <port> >/dev/null 2>&1 &` (it dies by itself), never wait for or
read the output of a background server, and kill it when you are done.
