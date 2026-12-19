# Task 4: more OSM data — trolleybus/tram routes, overhead wires, stops, trees, building details

Extend the data pipeline (`scripts/build_scene.py`, see `tasks/01-data.md`) so `web/scene.json` gains the keys below.
**Only edit files in `scripts/` and `data/`, and regenerate `web/scene.json`.** Another agent is working in `web/` at
the same time: do not touch any other file in `web/`. Keep every existing key exactly as it is now (the viewer depends on it).

1. Download extra data from Overpass (`https://overpass-api.de/api/interpreter`, use a generic User-Agent such as
   `osm-3d-viewer/1.0`, bbox `44.4740,26.0385,44.4867,26.0630`) into `data/pajura-extra.json`. Write the query in
   `scripts/fetch_extra.sh` (or .py) so it can be rerun. Get: route relations `route=trolleybus|tram|bus` that have a member
   in the bbox (with member geometry), ways with `trolley_wire=yes`, nodes `natural=tree`, nodes `highway=bus_stop`,
   `public_transport=platform|stop_position`, `railway=tram_stop`, nodes `highway=traffic_signals|crossing`, and the
   building ways/relations again with all tags (to get `roof:shape`, `roof:colour`, `building:colour`, `building:material`).
2. New output keys (same projection as now, 0.1 m rounding, omit empty optional fields):
   - `"transit": [{"id": "r1", "mode": "trolleybus"|"tram"|"bus", "ref": "86", "name": "...", "pts": [[x,y],...]}]`:
     one entry per continuous piece of a route (join member ways end to end in order, reversing as needed).
     Only the parts within ~600 m of the Pajura outline's bounding box.
   - `"wires": [{"id": "w1", "pts": [[x,y],...]}]`: street segments that carry trolleybus overhead wires, meaning
     ways tagged `trolley_wire=yes` plus the ways used by trolleybus routes, each way once.
   - `"stops": [{"mode": "trolleybus"|"tram"|"bus", "name": "...", "p": [x,y]}]` (deduplicate stops of the same name closer than 40 m).
   - `"trees": [[x,y], ...]` (individual tree nodes only).
   - `"signals": [[x,y], ...]` traffic signals, `"crossings": [[x,y], ...]` pedestrian crossings.
   - On buildings, add when known: `"roof"` (roof:shape), `"colour"` (building:colour), `"roofColour"` (roof:colour),
     `"material"` (building:material). Match by the existing building `id`.
3. Update `scripts/check_scene.py` for the new keys and run both scripts. Print counts per new key and the list of
   trolleybus/tram route refs found. If Overpass returns no trolleybus routes, say so and leave `wires` built from
   `trolley_wire=yes` only.
