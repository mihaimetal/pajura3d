# Task 11b: keep `crossings` backward compatible

Task 11 changed `scene.json` `crossings` from bare points `[x, y]` to objects `{p, markings, island, signals}`.
`web/traffic.js` still reads them as points (`c.length === 2`), so pedestrians lost their crossings. The rule was
"only add keys".

Fix in `scripts/build_scene.py`: `crossings` goes back to bare `[x, y]` points (same order as before), and the details
go into a new parallel key `crossingInfo` (same length and order; `{}` or `{markings, island, signals}` per crossing).
Update `scripts/check_scene.py`, rebuild, run the checker. Edit only `scripts/` and `web/scene.json`; do not touch
`web/*.js` (another agent is editing them). Do not re-fetch data. End with a short summary.
