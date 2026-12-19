# Task 13: start camera above Bl. E9, looking towards Bl. F4

The user wants the viewer (`web/app.js`) to open with the camera just above the roof of **Bl. E9** (building index 125,
id `w162219160`, 10 storeys, h 31 m, centre about x 484, y 223 in scene coordinates), looking out into the distance
towards **Bl. F4** (index 89, id `w162214513`, 5 storeys, centre about x -20, y 307), about 510 m to the west.

- Find both buildings by `id` at load (not by index), compute their centres from the rings, and place the camera
  a few metres above E9's roof (standing on the roof's F4 side), aimed at F4 so that F4 and the
  streets in between are in view, with the horizon visible (looking slightly down, not straight down).
- This becomes the default view with no hash. Keep the old default overview as hash `#overview`, and keep
  all other hashes working. The orbit controls must still work from there (target = F4 or a point towards it).
- Check with headless Chrome (serve `web/` on port 8772, see `tasks/03-fix-render.md`): open the PNG and confirm that
  F4 is in the middle of the frame and the camera is above E9. Save it as `.shots/start-e9.png`.
  Edit only `web/app.js`. End with a short summary.

## Also (same run)

- **Compass**, bottom centre of the screen: a small round compass (N, E, S, V in Romanian, N highlighted in red) that
  turns with the camera heading in real time. Clicking it turns the view to face north. It must not cover the
  bottom-right stats and attribution, and must fit on a phone screen.
- **Coordinates on hover**: when the mouse is over the ground (or a road, area or building), show the point's
  latitude/longitude (5 decimals) in a small label next to the cursor, or in a fixed box at the bottom left. Convert from scene
  metres back to lat/lon with the inverse of the projection in `scripts/build_scene.py` (origin from `scene.json`
  `origin`). Update on mouse move (throttled), hide when the mouse is over the sky or leaves the canvas; no label on
  touch devices. Check against one known point: Bl. E9's centre should read about 44.4824, 26.0570.
- For these two, you may also edit `web/index.html` and `web/style.css`. Add a second screenshot with the compass
  visible, plus a log line with the hover coordinates computed for the centre of E9.
