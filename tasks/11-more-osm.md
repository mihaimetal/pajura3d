# Task 11: use more of the OSM data

`scripts/build_scene.py` drops most OSM tags. Export what helps the 3D scene, and fetch what we do not have yet.
Read `tasks/01-data.md`, `tasks/04-data-transit.md`, `scripts/build_scene.py` and `scripts/fetch_extra.py` first.

1. Roads in `scene.json`: add `lanes`, `oneway`, `sidewalk` (both/left/right/no/separate, from `sidewalk`,
   `sidewalk:both`, ...), `parking` (from `parking:both/left/right`), `surface`, `cycleway`, `lit`, `bridge`, `tunnel`,
   `layer`, `maxspeed` where OSM has them (omit when absent, keep the file small).
2. Areas: keep `sport` and `surface` on pitches; add playgrounds, grass, scrub, construction/brownfield if not already
   a category.
3. Crossings: `markings`, `island`, `signals`. Stops: `shelter`, `bench`, `bin`.
4. POIs: shops, amenities, offices, tourism nodes/ways → a new `pois` list (`kind`, `name`, `brand`, position) and,
   when the POI lies inside a building, the building index, so the viewer can put a shopfront on it.
5. `natural=tree_row` ways → trees along them in `trees`.
6. `fetch_extra.py`: also fetch `barrier` (fences, walls, hedges), `highway=street_lamp`, `amenity=bench|waste_basket`,
   `entrance`, `leisure=playground`, `natural=tree|scrub|tree_row`, `power=line|pole`. Re-run it, report what Pajura
   actually has for each, and export to `scene.json` (`barriers`, `lamps`, `furniture`, `entrances`) what exists.
7. Only add keys; do not rename or remove existing ones (the viewer is being edited by another agent right now).
   Run `scripts/check_scene.py` (extend it for the new keys) and print counts per new key.

Edit only `scripts/`, `data/` and `web/scene.json`. Do not touch `web/*.js`, `web/*.html`, `start.sh`.
End with a summary: new keys, counts, and what OSM does not have here.
