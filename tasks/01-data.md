# Task 1: build the scene data for a 3D model of the Pajura neighbourhood (Bucharest)

Write `scripts/build_scene.py` (Python 3, standard library only, no pip installs) that reads
`data/pajura.json` and writes `web/scene.json`. Then run it and check its output.
Do not modify `data/pajura.json`.

## Input

`data/pajura.json` is an Overpass API response (`out body geom`). `elements` holds:
- `way` elements with `tags` and `geometry: [{lat, lon}, ...]` (a closed way repeats its first point at the end).
- `relation` elements (multipolygon buildings) with `tags` and `members: [{type, ref, role: "outer"|"inner", geometry: [{lat, lon}, ...]}]`.
  An outer ring can be split across several member ways: join them end to end into closed rings
  (match endpoints, reversing a way when needed). Skip a ring that cannot be closed.
- The way with id `240571605` is the Pajura boundary (tag `place=suburb`, `name=Pajura`).

## Projection

Local metres, origin at lat0 = 44.48038, lon0 = 26.05087:
`x = R * radians(lon - lon0) * cos(radians(lat0))`, `y = R * radians(lat - lat0)`, R = 6378137.
x is east, y is north. Round to 0.1 m. Drop the repeated closing point of rings, and drop consecutive duplicate points.
Make outer rings counter-clockwise and holes clockwise (in x/y with y north), using the signed area.

## Output `web/scene.json`

One JSON object, written compactly (no indentation, `separators=(",",":")`):

```
{
  "origin": {"lat": 44.48038, "lon": 26.05087},
  "attribution": "© OpenStreetMap contributors, ODbL",
  "boundary": [[x,y], ...],
  "buildings": [ {"id": "w123", "ring": [[x,y],...], "holes": [[[x,y],...]], "h": 15.0, "minH": 0, "type": "apartments",
                   "levels": 5, "est": false, "name": "Bl. 4", "addr": "Strada X 12"} ],
  "roads":     [ {"id": "w1", "kind": "primary", "w": 14, "name": "Bulevardul Ion Mihalache", "pts": [[x,y],...]} ],
  "rails":     [ {"id": "w2", "kind": "rail", "pts": [[x,y],...]} ],
  "areas":     [ {"id": "w3", "cat": "park", "name": "...", "ring": [[x,y],...]} ],
  "stats": {...counts...}
}
```
Leave out optional keys (`holes`, `name`, `addr`, `levels`) when they are empty.

### Buildings
Every way or relation whose `building` tag exists and is not `no`. Skip rings with fewer than 3 points or area < 4 m².
- `h` (metres): `height` tag if it parses as a number (strip a trailing "m"); else `building:levels` × 3 + 1
  (also add `roof:levels` × 2 when present); else an estimate with `est: true`:
  house/detached/semidetached_house → 7; apartments/residential → 15; garage/garages/shed/roof/kiosk/hut → 3;
  church → 18; school/university/kindergarten/hospital → 12; commercial/retail/office/industrial/warehouse/service → 8;
  `yes` or anything else → 12 if footprint area > 600 m², else 6.
- `minH`: `min_height` if numeric, else `building:min_level` × 3, else 0. `building=roof` gets minH = h - 0.5 when nothing else is set (a canopy).
- `levels`: integer `building:levels` when present.
- `addr`: `addr:street` + " " + `addr:housenumber` when either exists.

### Roads
Ways with a `highway` tag, except `proposed`, `platform`, `bus_stop`, `elevator`. Width `w` in metres by kind:
motorway/trunk 16, primary 14, secondary 11, tertiary 9, `*_link` 7, residential/unclassified/living_street 6,
service 4, pedestrian 4, footway/path/cycleway/steps 2, construction 6, other 4.
`kind` is the highway value. Closed pedestrian areas (`area=yes`) go to areas with cat `pedestrian` instead.

### Rails
Ways with `railway` in rail, light_rail, tram, subway, narrow_gauge, siding (also `service=siding|yard|spur` on rail).
`kind` = the railway value. Skip `abandoned`, `razed`, `proposed`. Closed ways with `railway=platform` go to areas (cat `platform`).

### Areas
Closed ways (first point == last point) with `landuse`, `leisure`, `natural` or `amenity`, and no `building` tag. Map to `cat`:
- `park`: leisure=park|garden|playground|dog_park, landuse=grass|recreation_ground|village_green|meadow|flowerbed
- `wood`: natural=wood|scrub|tree_group, landuse=forest
- `pitch`: leisure=pitch|track|sports_centre|stadium|swimming_pool (swimming_pool → `water`)
- `water`: natural=water, landuse=basin|reservoir
- `parking`: amenity=parking
- `school`: amenity=school|kindergarten|university|college
- `industrial`: landuse=industrial|railway|brownfield|construction|garages
- `commercial`: landuse=commercial|retail
- `residential`: landuse=residential
Anything else: skip. Skip non-closed ways (e.g. natural=tree_row).

Order `areas` so that big land-use areas come first: sort by area descending.
`stats`: counts of each list, how many buildings have estimated height, and the bounding box of all output points.

## Verify
Run `python3 scripts/build_scene.py` and print a summary (counts, file size, bbox, the 5 tallest buildings
with name/h). Expected roughly: ~1500 buildings, ~600 roads, ~100+ rails, ~150 areas, a boundary
of a few hundred metres to ~1.5 km across. Also write a tiny `scripts/check_scene.py` that loads the file and asserts
the structure (every ring has ≥ 3 points, outer rings CCW, all h > minH ≥ 0, all coordinates within ±3000 m), and run it.
