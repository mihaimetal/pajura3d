# Task 10: fix street life bugs reported by the user, then more detail

The user opened the viewer (`web/`, see tasks 6 and 8) and reports:
- **People walk on the road** (on the carriageway), not on the pavement.
- **There are no trolleybuses and no trolleybus wires** to be seen.

Find the causes and fix them in `web/traffic.js` / `web/app.js`:
1. People: they must walk only on pavements beside the carriageway (offset at least road width / 2 + 1.5 m from the
   centre line, on both sides), on footways that are not inside a carriageway, and cross only at zebra `crossings`.
   Draw a visible pavement strip (light grey, slightly raised kerb) along streets that have people, so it is clear where
   they walk.
2. Trolleybuses and wires: check in the default overview AND when zooming in anywhere along the trolleybus 86 route
   (`transit` mode trolleybus) and the tram routes. There should be enough vehicles to notice them (e.g. one every
   ~300 m of route in each direction), and the wires and poles must be clearly visible when zoomed in to street level
   anywhere on the route, not only at `#street`. Check that `wires` and `transit` actually reach the module (log counts
   to the console), and that the vehicles really move along their route over time.
3. More detail:
   - Block colours: Bucharest blocks of flats are mostly beige, cream, off-white and light grey, with some pastel
     (pale yellow, pale green, pale blue) renovated facades. Keep brick red/dark brown rare (only a few older buildings).
   - Trees: OSM has no individual trees here. Generate them: rows of trees along residential, tertiary and secondary
     streets (on the pavement, every ~8-12 m, skip near crossings and stops), and scattered trees in `park` and `wood`
     areas (denser in wood). Low-poly, instanced, a few species/sizes and greens; bare of nothing (it is a green city).
   - Parked cars along residential streets and in `parking` areas.
4. Check visually with headless Chrome (serve `web/` on port 8770; see `tasks/03-fix-render.md`): overview, `#street`,
   and two more street-level views on the 86 route and on a residential street with blocks (add hashes for them if
   useful). Open the PNGs and confirm: people on pavements only, trolleybuses and wires visible, trees, block colours.
   Keep the final PNGs in `.shots/`. Do not edit `web/scene.json`, `scripts/` or `start.sh`.

Follow-up from the user (arrived during the run): trolleybuses do appear, but only drive in ONE direction. Each route
must have vehicles in both directions, each on its own side of the road (right-hand traffic), with the two-wire pair
over each direction's lane where the street has wires both ways.

Second follow-up from the user: ALL blocks of flats should be grey (concrete grey tones, light to mid grey, small
variation only), not beige/cream/pastel/brick. Houses and other building types can keep their own colours.
