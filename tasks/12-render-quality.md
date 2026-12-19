# Task 12: lighting, rendering and ground quality

The viewer (`web/`, `app.js`, `detail.js`, `traffic.js`) looks flat: no shadows, uniform light, plain beige ground
(see `.shots/street.png`). Make it look like a real sunny afternoon in Bucharest, and a believable night.

1. Lighting: sun with shadows (cascaded or a shadow camera that follows the view; buildings, trees, vehicles and people
   cast and receive), hemisphere/sky light, an environment map for subtle reflections on glass and car bodies,
   ACES tone mapping, sRGB output, distance fog matched to the sky colour.
2. Ambient occlusion (SSAO or similar) if the frame rate stays fine; make it switch off on phones / low-end.
3. Ground: grass texture/colour in parks and green areas, asphalt with subtle noise on roads, lane and centre markings,
   kerbs between road and pavement, parking areas with bay lines, darker paving at stops. Procedural, no external images.
4. Night (`Noapte`): street lights pooling on the road, lit windows, vehicle headlights and tail lights.
5. Keep it smooth: target 60 fps on a laptop at the default overview; measure and print the frame time before/after.

Another agent is changing `scripts/` and `web/scene.json` at the same time (it only adds keys). Do not edit those
files or `start.sh`. Check visually with headless Chrome (serve `web/` on port 8771, see `tasks/03-fix-render.md`):
overview, `#street`, a residential street, and night. Open the PNGs, compare with the old ones, iterate, and save the
final PNGs in `.shots/` with a `-v2` suffix. End with a summary of what changed and the frame times.
