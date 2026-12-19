# Task 3: make the viewer finish loading without animation frames, and check it visually

The viewer in `web/` (built in task 2, see `tasks/02-viewer.md`) never finishes loading in headless Chrome:
it stays on "Se construiesc clădirile…" with the bar part-way, because the chunked build yields with
`requestAnimationFrame` (web/app.js around line 306). A real visitor who switches tabs while it loads hits the same stall,
since browsers pause animation frames in background tabs.

1. Make the loading/build steps yield without depending on animation frames (e.g. `setTimeout(0)` or a MessageChannel),
   so the build completes in a background tab and in headless Chrome. Keep the render loop as it is.
2. Check it visually. Serve `web/` and take screenshots with headless Chrome:
   ```
   python3 -m http.server -d web 8765 &   # stop it afterwards
   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --use-angle=swiftshader \
     --enable-unsafe-swiftshader --window-size=1280,800 --virtual-time-budget=60000 \
     --user-data-dir=.shots/chrome --screenshot=.shots/desktop.png http://localhost:8765/
   ```
   Also take one at `--window-size=390,844` (phone). Open the PNGs and look at them. The scene must show the
   neighbourhood: buildings, streets and the outline, framed on the Pajura outline, with the UI readable.
   Fix whatever looks wrong (camera framing, colours, overlapping UI, errors). Repeat until it looks right.
   If needed, add `--enable-logging=stderr` to see console errors.
3. Only edit files in `web/` (not `web/scene.json`). Delete `.shots/` when you are done, except keep
   `.shots/desktop.png` and `.shots/phone.png` as the final screenshots.
