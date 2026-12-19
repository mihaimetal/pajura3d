# Task 14a (retry): close the 86 terminus loop at Dridu (data only)

In `web/scene.json` the trolleybus 86 route "Arena Națională → Dridu" ends at (360.0, 257.7) and "Dridu → Arena Națională"
starts at (347.7, 271.5): OSM lacks the terminus loop round the retail complex (building `w45515151`).
The previous attempt found that the wires already cover the loop, and that a shortest-path search takes a 25 m shortcut
(`w451344351`) instead of the loop, so do NOT use shortest path.

Do it explicitly: add to `data/overrides.json` a key `"transitLoops"`, e.g.
`{"86": ["w23695025", "w472226192", "w451339936", "w451344352"]}` (ways in driving order; Strada Dridu `w23695025`
from 360,257.7 round the building to 417.2,252.5 → `w472226192` to 412.7,279.8 → `w451339936` west to 357.7,273.0 →
`w451344352` to 347.7,271.5). In `scripts/build_scene.py`, append those ways' points (each way oriented to continue
from the previous point, no duplicate points) to the end of the route direction that arrives at the terminus, for each
route with that `ref`. Keep the existing keys of `overrides.json` working.

Rebuild, run `scripts/check_scene.py`, and print the last 30 points of the 86 "→ Dridu" route and its gap to the start
of the return route (must be < 1 m). Keep the work small: do not explore the whole data, do not re-fetch.
Edit only `scripts/`, `data/overrides.json` and `web/scene.json`. Do not open images. End with a short summary.
