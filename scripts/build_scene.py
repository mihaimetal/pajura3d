#!/usr/bin/env python3
"""Build web/scene.json (3D scene data for the Pajura neighbourhood) from
data/pajura.json, an Overpass API response ("out body geom").

Optionally also reads data/pajura-extra.json (fetched by
scripts/fetch_extra.py) for transit routes, overhead wires, stops, trees,
traffic signals, pedestrian crossings, barriers, street lamps, furniture,
entrances, POIs and building detail tags; the scene still builds without it
(those keys come out empty, except the tree-row trees and the way POIs
which come from the main data).

Roads carry extra OSM detail (lanes, oneway, sidewalk, parking, surface,
cycleway, lit, bridge, tunnel, layer, maxspeed) when tagged; areas keep
sport/surface on pitches; crossings stay bare [x, y] points, with optional
markings/island/signals in the parallel "crossingInfo" key; stops may carry
shelter/bench/bin; shops,
amenities, offices and tourism become the "pois" list (with the index of
the building they lie in, when any).

Local corrections on top of the OSM data go in data/overrides.json, keyed
by building id as used in the scene (e.g. "w162219173"); they are applied
after each building is computed (see apply_overrides). The reserved key
"transitLoops" maps a route ref to the way ids ("w<id>") closing that
route's terminus loop by hand, in driving order (see apply_transit_loops).
"roadShifts" shifts the interior vertices of a misplaced OSM road by
(dx, dy) metres, keeping its end points on their junctions
(see apply_road_shifts).

Standard library only. Usage: python3 scripts/build_scene.py
"""

import json
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_PATH = os.path.join(ROOT, "data", "pajura.json")
EXTRA_PATH = os.path.join(ROOT, "data", "pajura-extra.json")
OVERRIDES_PATH = os.path.join(ROOT, "data", "overrides.json")
OUT_PATH = os.path.join(ROOT, "web", "scene.json")

# Projection origin (Pajura centre) and Earth radius.
LAT0 = 44.48038
LON0 = 26.05087
R = 6378137.0

BOUNDARY_WAY = 240571605  # place=suburb, name=Pajura

ROAD_SKIP = {"proposed", "platform", "bus_stop", "elevator"}
RAIL_KINDS = {"rail", "light_rail", "tram", "subway", "narrow_gauge", "siding"}
RAIL_SKIP = {"abandoned", "razed", "proposed"}
RAIL_SIDING_SERVICE = {"siding", "yard", "spur"}

# Estimated heights by building type (metres); unknown types fall back to
# 12 m for footprints > 600 m^2, else 6 m.
HEIGHT_ESTIMATES = {
    "house": 7, "detached": 7, "semidetached_house": 7,
    "apartments": 15, "residential": 15,
    "garage": 3, "garages": 3, "shed": 3, "roof": 3, "kiosk": 3, "hut": 3,
    "church": 18,
    "school": 12, "university": 12, "kindergarten": 12, "hospital": 12,
    "commercial": 8, "retail": 8, "office": 8, "industrial": 8,
    "warehouse": 8, "service": 8,
}

LEISURE_PARK = {"park", "garden", "dog_park"}
LANDUSE_PARK = {"recreation_ground", "village_green", "meadow", "flowerbed"}
NATURAL_WOOD = {"wood", "tree_group"}
LEISURE_PITCH = {"pitch", "track", "sports_centre", "stadium"}
LANDUSE_INDUSTRIAL = {"industrial", "railway", "garages"}
LANDUSE_COMMERCIAL = {"commercial", "retail"}
AMENITY_SCHOOL = {"school", "kindergarten", "university", "college"}

# Task 11: more OSM detail in the scene.
# natural=tree_row ways are turned into individual trees sampled every
# TREE_ROW_SPACING_M metres along the way.
TREE_ROW_SPACING_M = 8.0
# POI tags, in priority order; the first one present gives the POI "kind".
POI_TAGS = ("shop", "amenity", "office", "tourism")
# amenity values already represented elsewhere (stops, furniture, parking
# areas) - not exported as POIs.
POI_SKIP_AMENITY = {"bus_stop", "bench", "waste_basket", "parking"}

# Extra data (data/pajura-extra.json, see scripts/fetch_extra.py): transit
# routes, overhead wires, stops, trees, signals, crossings, barriers, lamps,
# furniture, entrances, POIs and building detail tags. All optional: the
# scene still builds without the file.
ROUTE_MODES = {"trolleybus", "tram", "bus"}
# fallback priority when a stop belongs to several route modes
MODE_PRIORITY = {"trolleybus": 0, "tram": 1, "bus": 2}
# route/wire parts are kept only within this distance of the Pajura
# outline's bounding box
TRANSIT_CLIP_M = 600.0
# stops with the same name closer than this are merged
STOP_DEDUP_M = 40.0
# OSM building tag -> scene building field (added when known)
BUILDING_DETAIL_KEYS = (
    ("roof:shape", "roof"),
    ("building:colour", "colour"),
    ("roof:colour", "roofColour"),
    ("building:material", "material"),
)
# data/overrides.json: local corrections keyed by building id as used in
# web/scene.json; each value maps a scene field to its corrected value.
# "levels" without "h" implies h = levels*3+1 and est=false; any other
# key (e.g. "note") is ignored.
OVERRIDE_FIELDS = ("levels", "h", "minH", "name", "type", "addr", "roof", "colour")
# reserved overrides.json keys that are not building ids: "transitLoops"
# maps a route ref to the way ids ("w<id>") closing the route's terminus
# loop by hand, in driving order (see apply_transit_loops); "roadShifts"
# shifts interior vertices of a misplaced OSM road (see apply_road_shifts).
RESERVED_OVERRIDE_KEYS = ("transitLoops", "extraRoads", "roadShifts")


# --------------------------------------------------------------------------
# projection / geometry helpers

def project(lat, lon):
    """Local metres, x east / y north, rounded to 0.1 m."""
    x = R * math.radians(lon - LON0) * math.cos(math.radians(LAT0))
    y = R * math.radians(lat - LAT0)
    return (round(x, 1), round(y, 1))


def project_points(geom):
    return [project(p["lat"], p["lon"]) for p in geom]


def dedupe(points):
    """Drop consecutive duplicate points."""
    out = []
    for p in points:
        if not out or out[-1] != p:
            out.append(p)
    return out


def signed_area(ring):
    """Shoelace area; positive for counter-clockwise rings (x east, y north)."""
    s = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return s / 2.0


def ring_from_geometry(geom, hole=False):
    """Project a (closed) way or member into a clean ring.

    Drops the repeated closing point and consecutive duplicates, enforces
    CCW for outer rings / CW for holes. Returns None if unusable (< 3 points
    or zero area).
    """
    pts = project_points(geom)
    if len(pts) >= 2 and pts[0] == pts[-1]:
        pts = pts[:-1]
    pts = dedupe(pts)
    if len(pts) >= 2 and pts[0] == pts[-1]:
        pts = pts[:-1]
    if len(pts) < 3:
        return None
    a = signed_area(pts)
    if a == 0:
        return None
    if (hole and a > 0) or (not hole and a < 0):
        pts.reverse()
    return pts


def assemble_rings(member_geoms):
    """Join member ways end to end into closed rings (lat/lon space).

    Each already-closed member becomes its own ring; open members are joined
    with other members that share an endpoint (reversing when needed).
    Ways that cannot form a closed ring are skipped.
    """
    remaining = [list(g) for g in member_geoms if len(g) >= 2]
    rings = []
    while remaining:
        ring = remaining.pop(0)
        while ring[0] != ring[-1] and remaining:
            joined = False
            for i, w in enumerate(remaining):
                if w[0] == ring[-1]:            # append w forward
                    ring = ring + w[1:]
                elif w[-1] == ring[-1]:         # append w reversed
                    ring = ring + list(reversed(w))[1:]
                elif w[-1] == ring[0]:          # prepend w forward
                    ring = w[:-1] + ring
                elif w[0] == ring[0]:           # prepend w reversed
                    ring = list(reversed(w))[:-1] + ring
                else:
                    continue
                remaining.pop(i)
                joined = True
                break
            if not joined:
                break
        if ring[0] == ring[-1]:
            rings.append(ring)
        # else: ring cannot be closed -> skip
    return rings


def point_in_ring(pt, ring):
    """Ray casting point-in-polygon test on projected coordinates."""
    x, y = pt
    inside = False
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        if (y1 > y) != (y2 > y):
            x_int = x1 + (y - y1) * (x2 - x1) / (y2 - y1)
            if x < x_int:
                inside = not inside
    return inside


# --------------------------------------------------------------------------
# tag helpers

def parse_number(s):
    """Parse a height-like tag value; strips a trailing 'm'. None if not numeric."""
    if s is None:
        return None
    s = s.strip()
    if s[-1:] in ("m", "M"):
        s = s[:-1].strip()
    try:
        return float(s)
    except ValueError:
        return None


def road_width(kind):
    if kind in ("motorway", "trunk"):
        return 16
    if kind == "primary":
        return 14
    if kind == "secondary":
        return 11
    if kind == "tertiary":
        return 9
    if kind.endswith("_link"):
        return 7
    if kind in ("residential", "unclassified", "living_street"):
        return 6
    if kind in ("service", "pedestrian"):
        return 4
    if kind in ("footway", "path", "cycleway", "steps"):
        return 2
    if kind == "construction":
        return 6
    return 4


def bool_tag(v):
    """OSM yes/no-ish tag value -> True/False; anything else stays a string."""
    if v in ("yes", "true", "1"):
        return True
    if v in ("no", "false", "0"):
        return False
    return v


def oneway_value(v):
    """oneway tag -> True (yes), False (no) or the raw number (-1: one-way
    against the way direction)."""
    if v in ("yes", "true", "1"):
        return True
    if v in ("no", "false", "0"):
        return False
    try:
        return int(v)
    except ValueError:
        return v


def side_values(tags, base_tag):
    """Per-side values of a base tag plus its :left/:right/:both variants.

    The base tag applies to both sides unless it is "both"/"left"/"right"
    (sidewalk semantics); :both overrides both sides, :left/:right override
    their own side. Returns (left, right); a side is None when untagged.
    """
    base = tags.get(base_tag)
    if base == "both":
        left = right = "yes"
    elif base == "left":
        left, right = "yes", "no"
    elif base == "right":
        left, right = "no", "yes"
    else:
        left = right = base
    both = tags.get(base_tag + ":both")
    if both is not None:
        left = right = both
    left_ov = tags.get(base_tag + ":left")
    if left_ov is not None:
        left = left_ov
    right_ov = tags.get(base_tag + ":right")
    if right_ov is not None:
        right = right_ov
    return left, right


def sidewalk_value(left, right):
    """Merge per-side sidewalk values into both/left/right/no/separate."""
    def has(v):
        return v in ("yes", "separate")
    hl, hr = has(left), has(right)
    if hl and hr:
        return "separate" if left == right == "separate" else "both"
    if hl:
        return "left"
    if hr:
        return "right"
    return "no"


def merge_side_values(tags, base_tag):
    """Merge a tagged-per-side attribute (parking, cycleway, ...) into one
    value: the common value ("both" when both sides are "yes"), or
    "left[:val],right[:val]" when the sides differ, "no" when both are no.
    None when nothing is tagged."""
    left, right = side_values(tags, base_tag)
    if left is None and right is None:
        return None
    if left == right:
        return "both" if left == "yes" else left
    parts = []
    if left is not None and left != "no":
        parts.append("left" if left == "yes" else "left:" + left)
    if right is not None and right != "no":
        parts.append("right" if right == "yes" else "right:" + right)
    return ",".join(parts) if parts else "no"


def int_tag(v):
    """int when the tag parses as one, else the raw string."""
    try:
        return int(str(v).strip())
    except ValueError:
        return v


def road_fields(tags):
    """Extra road keys from OSM tags; keys without a tag are omitted."""
    out = {}
    if tags.get("lanes") is not None:
        out["lanes"] = int_tag(tags["lanes"])
    if tags.get("oneway") is not None:
        out["oneway"] = oneway_value(tags["oneway"])
    left, right = side_values(tags, "sidewalk")
    if left is not None or right is not None:
        out["sidewalk"] = sidewalk_value(left, right)
    parking = merge_side_values(tags, "parking")
    if parking is not None:
        out["parking"] = parking
    if tags.get("surface"):
        out["surface"] = tags["surface"]
    cycleway = merge_side_values(tags, "cycleway")
    if cycleway is not None:
        out["cycleway"] = cycleway
    for key in ("lit", "bridge", "tunnel"):
        if tags.get(key) is not None:
            out[key] = bool_tag(tags[key])
    if tags.get("layer") is not None:
        out["layer"] = int_tag(tags["layer"])
    if tags.get("maxspeed"):
        out["maxspeed"] = tags["maxspeed"]
    return out


def area_category(tags):
    """Map landuse/leisure/natural/amenity tags to an area category, or None.

    playground, grass, scrub, brownfield and construction are their own
    categories (they used to be folded into park/wood/industrial).
    """
    le = tags.get("leisure")
    na = tags.get("natural")
    lu = tags.get("landuse")
    am = tags.get("amenity")
    if le == "playground":
        return "playground"
    if na == "scrub":
        return "scrub"
    if na in NATURAL_WOOD or lu == "forest":
        return "wood"
    if lu == "grass":
        return "grass"
    if le in LEISURE_PARK or lu in LANDUSE_PARK:
        return "park"
    if le in LEISURE_PITCH:
        return "pitch"
    if le == "swimming_pool":
        return "water"
    if na == "water" or lu in ("basin", "reservoir"):
        return "water"
    if am == "parking":
        return "parking"
    if am in AMENITY_SCHOOL:
        return "school"
    if lu == "brownfield":
        return "brownfield"
    if lu == "construction":
        return "construction"
    if lu in LANDUSE_INDUSTRIAL:
        return "industrial"
    if lu in LANDUSE_COMMERCIAL:
        return "commercial"
    if lu == "residential":
        return "residential"
    return None


def building_metrics(tags, area):
    """Return (h, minH, est, levels, addr) for a building."""
    btype = tags.get("building", "yes")

    h = parse_number(tags.get("height"))
    est = h is None
    if est:
        lv = parse_number(tags.get("building:levels"))
        if lv is not None:
            est = False
            h = lv * 3 + 1
            rl = parse_number(tags.get("roof:levels"))
            if rl is not None:
                h += rl * 2
        else:
            h = HEIGHT_ESTIMATES.get(btype)
            if h is None:
                h = 12.0 if area > 600 else 6.0

    min_h = parse_number(tags.get("min_height"))
    if min_h is None:
        ml = parse_number(tags.get("building:min_level"))
        if ml is not None:
            min_h = ml * 3
    if min_h is None:
        # building=roof with nothing else set is a canopy just below its height
        min_h = h - 0.5 if btype == "roof" else 0.0

    levels = None
    if "building:levels" in tags:
        try:
            levels = int(str(tags["building:levels"]).strip())
        except ValueError:
            levels = None

    street = tags.get("addr:street")
    number = tags.get("addr:housenumber")
    addr = " ".join(p.strip() for p in (street, number) if p and p.strip()) or None

    return h, min_h, est, levels, addr


def detail_fields(tags):
    """Roof/colour/material fields from OSM building tags (omit unknown)."""
    out = {}
    for tag, field in BUILDING_DETAIL_KEYS:
        v = tags.get(tag)
        if v:
            out[field] = v
    return out


def make_building(bid, ring, holes, tags, area):
    h, min_h, est, levels, addr = building_metrics(tags, area)
    b = {"id": bid, "ring": ring}
    if holes:
        b["holes"] = holes
    b["h"] = round(h, 2)
    b["minH"] = round(min_h, 2)
    b["type"] = tags.get("building", "yes")
    if levels is not None:
        b["levels"] = levels
    b["est"] = est
    if tags.get("name"):
        b["name"] = tags["name"]
    if addr:
        b["addr"] = addr
    b.update(detail_fields(tags))
    return b


def make_area(wid, cat, tags, ring):
    a = {"id": wid, "cat": cat}
    if tags.get("name"):
        a["name"] = tags["name"]
    a["ring"] = ring
    if cat == "pitch":
        if tags.get("sport"):
            a["sport"] = tags["sport"]
        if tags.get("surface"):
            a["surface"] = tags["surface"]
    return a


# --------------------------------------------------------------------------
# extra data: transit routes, wires, stops, trees, signals, crossings

def join_way_chain(geoms):
    """Join member way geometries end to end into continuous pieces.

    Each geom is a list of {lat, lon} points along one way, already oriented
    as it should be travelled. A way is appended (reversed when needed) if an
    endpoint matches the current chain; otherwise the chain is closed and a
    new one starts. Returns a list of pieces, each a list of (lat, lon).
    """
    pieces = []
    chain = None
    for geom in geoms:
        pts = dedupe([(p["lat"], p["lon"]) for p in geom])
        if len(pts) < 2:
            continue
        if chain is None:
            chain = pts
        elif chain[-1] == pts[0]:
            chain = chain + pts[1:]
        elif chain[-1] == pts[-1]:
            chain = chain + list(reversed(pts))[1:]
        elif chain[0] == pts[-1]:
            chain = pts[:-1] + chain
        elif chain[0] == pts[0]:
            chain = list(reversed(pts))[:-1] + chain
        else:
            pieces.append(chain)
            chain = pts
    if chain:
        pieces.append(chain)
    return pieces


def dist_to_box(x, y, box):
    """Distance in metres from a point to an (minx, miny, maxx, maxy) box."""
    minx, miny, maxx, maxy = box
    dx = max(minx - x, 0.0, x - maxx)
    dy = max(miny - y, 0.0, y - maxy)
    return math.hypot(dx, dy)


def clip_runs(points, box, limit):
    """Maximal runs of consecutive points within `limit` metres of box."""
    runs = []
    run = []
    for p in points:
        if dist_to_box(p[0], p[1], box) <= limit:
            run.append(p)
        elif run:
            if len(run) >= 2:
                runs.append(run)
            run = []
    if len(run) >= 2:
        runs.append(run)
    return runs


def route_way_geoms(rel):
    """Way-member geometries of a route relation, oriented by role."""
    geoms = []
    for m in rel.get("members", []):
        if m.get("type") != "way" or not m.get("geometry"):
            continue
        g = m["geometry"]
        if m.get("role") in ("backward", "reverse"):
            g = list(reversed(g))
        geoms.append(g)
    return geoms


def build_transit(extra_elements, box, transit_loops=None):
    """One entry per continuous piece of a trolleybus/tram/bus route,
    clipped to TRANSIT_CLIP_M metres around box (Pajura outline bbox),
    with hand-closed terminus loops appended (see apply_transit_loops)."""
    transit = []
    for e in extra_elements:
        if e.get("type") != "relation":
            continue
        tags = e.get("tags") or {}
        mode = tags.get("route")
        if mode not in ROUTE_MODES:
            continue
        runs = []
        for piece in join_way_chain(route_way_geoms(e)):
            pts = dedupe([project(a, b) for a, b in piece])
            if len(pts) < 2:
                continue
            if box:
                runs.extend(clip_runs(pts, box, TRANSIT_CLIP_M))
            else:
                runs.append(pts)
        if not runs:
            continue
        rid = e["id"]
        multi = len(runs) > 1
        for i, pts in enumerate(runs):
            t = {"id": ("r%d" % rid) if not multi else ("r%d_%d" % (rid, i)),
                 "mode": mode}
            if tags.get("ref"):
                t["ref"] = tags["ref"]
            if tags.get("name"):
                t["name"] = tags["name"]
            t["pts"] = pts
            transit.append(t)
    apply_transit_loops(transit, extra_elements, transit_loops)
    return transit


def loop_way_chain(wids, way_geom, anchor):
    """Project the ways `wids` (keys "w<id>" of `way_geom`) into one chain
    of points starting at `anchor` (a projected point); each way is oriented
    to continue from the previous point. None if a way is missing or does
    not connect to the chain."""
    chain = None
    for wid in wids:
        geom = way_geom.get(wid)
        if not geom or len(geom) < 2:
            return None
        pts = dedupe([project(p["lat"], p["lon"]) for p in geom])
        if chain is None:
            if pts[0] == anchor:
                chain = pts
            elif pts[-1] == anchor:
                chain = list(reversed(pts))
            else:
                return None
        elif pts[0] == chain[-1]:
            chain = chain + pts[1:]
        elif pts[-1] == chain[-1]:
            chain = chain + list(reversed(pts))[1:]
        else:
            return None
    return chain


def apply_transit_loops(transit, extra_elements, loops):
    """Close transit terminus loops by hand where OSM lacks the loop ways.

    `loops` maps a route ref to way ids ("w<id>") in driving order. The
    ways' points are appended to the end of the route direction that
    arrives at the loop's start (the piece whose last point is an endpoint
    of the first loop way), each way oriented to continue from the previous
    point and duplicate junction points dropped. Modifies `transit`."""
    if not loops:
        return
    way_geom = {}
    for e in extra_elements or []:
        if e.get("type") == "way" and e.get("geometry"):
            way_geom["w%d" % e["id"]] = e["geometry"]
    for ref, wids in sorted(loops.items()):
        missing = [wid for wid in wids if wid not in way_geom]
        if missing:
            print("warning: transit loop %s: no geometry for %s"
                  % (ref, ", ".join(missing)))
            continue
        first = dedupe([project(p["lat"], p["lon"]) for p in way_geom[wids[0]]])
        for t in transit:
            if t.get("ref") != ref or not t["pts"]:
                continue
            end = t["pts"][-1]
            if end != first[0] and end != first[-1]:
                continue
            chain = loop_way_chain(wids, way_geom, end)
            if chain is None:
                print("warning: transit loop %s: ways do not connect at %r"
                      % (ref, end))
                continue
            n0 = len(t["pts"])
            t["pts"] = dedupe(t["pts"] + chain[1:])
            print("transit loop %s: %s +%d points, now ends %r"
                  % (ref, t["id"], len(t["pts"]) - n0, t["pts"][-1]))


def build_wires(extra_elements, box):
    """Street segments carrying trolleybus overhead wires: ways tagged
    trolley_wire=yes plus the ways used by trolleybus routes, each way once,
    clipped to TRANSIT_CLIP_M metres around box."""
    wires = []
    seen = set()

    def add(wid, geom):
        if wid in seen or not geom:
            return
        seen.add(wid)
        pts = dedupe(project_points(geom))
        if len(pts) < 2:
            return
        runs = clip_runs(pts, box, TRANSIT_CLIP_M) if box else [pts]
        for run in runs:
            wires.append({"id": "w%d" % wid, "pts": run})

    for e in extra_elements:
        if e.get("type") == "way" and (e.get("tags") or {}).get("trolley_wire") == "yes":
            add(e["id"], e.get("geometry"))
    for e in extra_elements:
        if e.get("type") != "relation" or (e.get("tags") or {}).get("route") != "trolleybus":
            continue
        for m in e.get("members", []):
            if m.get("type") == "way":
                add(m["ref"], m.get("geometry"))
    return wires


def stop_mode(tags, route_modes):
    """Mode of a stop node from its tags, falling back to the modes of the
    route relations it is a member of. None if undetermined."""
    if tags.get("trolleybus") == "yes" or tags.get("route") == "trolleybus":
        return "trolleybus"
    if tags.get("railway") in ("tram_stop", "light_rail", "monorail"):
        return "tram"
    if tags.get("highway") == "bus_stop":
        return "bus"
    if route_modes:
        return min(route_modes, key=lambda m: MODE_PRIORITY[m])
    return None


def build_stops(extra_elements):
    """Stop nodes with a trolleybus/tram/bus mode; stops of the same name
    closer than STOP_DEDUP_M metres are merged."""
    modes_by_node = {}
    for e in extra_elements:
        if e.get("type") != "relation":
            continue
        mode = (e.get("tags") or {}).get("route")
        if mode not in ROUTE_MODES:
            continue
        for m in e.get("members", []):
            if m.get("type") == "node":
                modes_by_node.setdefault(m["ref"], set()).add(mode)

    stops = []
    for e in extra_elements:
        if e.get("type") != "node":
            continue
        tags = e.get("tags") or {}
        mode = stop_mode(tags, modes_by_node.get(e["id"]))
        if not mode:
            continue
        name = tags.get("name")
        p = project(e["lat"], e["lon"])
        if name and any(s["name"] == name
                        and math.hypot(s["p"][0] - p[0], s["p"][1] - p[1]) < STOP_DEDUP_M
                        for s in stops):
            continue
        stop = {"mode": mode}
        if name:
            stop["name"] = name
        stop["p"] = list(p)
        # stop amenities, when the stop node is tagged with them
        for key in ("shelter", "bench", "bin"):
            if tags.get(key) is not None:
                stop[key] = bool_tag(tags[key])
        stops.append(stop)
    return stops


def build_crossings(extra_elements):
    """Pedestrian crossings as bare [x, y] points, plus a parallel list of
    per-crossing details ({}, or {markings, island, signals} with booleans
    when tagged yes/no). The details go in "crossingInfo" so the "crossings"
    key stays a plain point list for existing consumers."""
    pts = []
    info = []
    for e in extra_elements:
        if e.get("type") != "node":
            continue
        tags = e.get("tags") or {}
        if tags.get("highway") != "crossing":
            continue
        pts.append(list(project(e["lat"], e["lon"])))
        c = {}
        for tag, key in (("crossing:markings", "markings"),
                         ("crossing:island", "island"),
                         ("crossing:signals", "signals")):
            if tags.get(tag) is not None:
                c[key] = bool_tag(tags[tag])
        info.append(c)
    return pts, info


def node_points(extra_elements, keep):
    """Projected positions of nodes for which keep(tags) is true."""
    out = []
    for e in extra_elements:
        if e.get("type") == "node" and keep(e.get("tags") or {}):
            out.append(list(project(e["lat"], e["lon"])))
    return out


def sample_along(geom, spacing):
    """Projected points every `spacing` metres along a polyline.

    Starts at the first vertex and interpolates evenly along the segments;
    the last vertex is kept when it is at least half a spacing from the
    previous sample.
    """
    pts = dedupe(project_points(geom))
    if len(pts) < 2:
        return []
    out = [pts[0]]
    acc = 0.0                      # metres travelled since last sample
    prev = pts[0]
    for p in pts[1:]:
        seg = math.hypot(p[0] - prev[0], p[1] - prev[1])
        t = 0.0                    # distance along this segment
        while acc + (seg - t) >= spacing:
            t += spacing - acc
            acc = 0.0
            out.append((round(prev[0] + (p[0] - prev[0]) * t / seg, 1),
                        round(prev[1] + (p[1] - prev[1]) * t / seg, 1)))
        acc += seg - t
        prev = p
    last = out[-1]
    if math.hypot(pts[-1][0] - last[0], pts[-1][1] - last[1]) >= spacing * 0.5:
        out.append(pts[-1])
    return out


def tree_row_trees(elements, extra_elements):
    """Trees sampled along natural=tree_row ways (avenues), from the main
    data and the extra fetch (each way only once)."""
    trees = []
    seen = set()

    def add(wid, geom):
        if wid in seen or not geom:
            return
        seen.add(wid)
        trees.extend(sample_along(geom, TREE_ROW_SPACING_M))

    for e in elements:
        if e.get("type") == "way" and (e.get("tags") or {}).get("natural") == "tree_row":
            add(e["id"], e.get("geometry"))
    for e in extra_elements or []:
        if e.get("type") == "way" and (e.get("tags") or {}).get("natural") == "tree_row":
            add(e["id"], e.get("geometry"))
    return trees


def build_barriers(extra_elements):
    """Linear barriers (fences, walls, hedges, ...) from the extra fetch."""
    out = []
    for e in extra_elements or []:
        if e.get("type") != "way":
            continue
        kind = (e.get("tags") or {}).get("barrier")
        if not kind:
            continue
        pts = dedupe(project_points(e.get("geometry") or []))
        if len(pts) < 2:
            continue
        out.append({"id": "w%d" % e["id"], "kind": kind, "pts": pts})
    return out


def build_furniture(extra_elements):
    """Benches and waste baskets as {kind, p} objects."""
    out = []
    for e in extra_elements or []:
        if e.get("type") != "node":
            continue
        kind = (e.get("tags") or {}).get("amenity")
        if kind not in ("bench", "waste_basket"):
            continue
        out.append({"kind": kind, "p": list(project(e["lat"], e["lon"]))})
    return out


def build_entrances(extra_elements):
    """Building entrance nodes (entrance=main, ...) as positions; identical
    positions are kept only once."""
    out = []
    seen = set()
    for e in extra_elements or []:
        if e.get("type") != "node":
            continue
        if not (e.get("tags") or {}).get("entrance"):
            continue
        p = project(e["lat"], e["lon"])
        if p in seen:
            continue
        seen.add(p)
        out.append(list(p))
    return out


def way_centroid(geom):
    """Centroid-ish position of a way: the mean of its projected vertices
    (good enough for building footprints and small POI areas)."""
    pts = project_points(geom or [])
    if not pts:
        return None
    n = len(pts)
    return (round(sum(p[0] for p in pts) / n, 1),
            round(sum(p[1] for p in pts) / n, 1))


def build_pois(elements, extra_elements, buildings):
    """Shops, amenities, offices and tourism as {kind, name?, brand?, p, b?}.

    Nodes come from the extra fetch, ways from both files (deduplicated by
    OSM id). "b" is the index into buildings whose footprint contains the
    POI position, so the viewer can put a shopfront on that building.
    """
    boxes = []
    for i, b in enumerate(buildings):
        ring = b["ring"]
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        boxes.append((min(xs), min(ys), max(xs), max(ys),
                      ring, b.get("holes") or [], i))

    pois = []
    seen = set()

    def add(e):
        if e.get("type") not in ("node", "way"):
            return
        key = (e["type"], e["id"])
        if key in seen:
            return
        seen.add(key)
        tags = e.get("tags") or {}
        kind = None
        for tk in POI_TAGS:
            if tags.get(tk):
                kind = tags[tk]
                break
        if kind is None:
            return
        if tags.get("amenity") == kind and kind in POI_SKIP_AMENITY:
            return
        if e["type"] == "node":
            p = project(e["lat"], e["lon"])
        else:
            c = way_centroid(e.get("geometry"))
            if c is None:
                return
            p = c
        poi = {"kind": kind}
        if tags.get("name"):
            poi["name"] = tags["name"]
        if tags.get("brand"):
            poi["brand"] = tags["brand"]
        poi["p"] = list(p)
        x, y = p
        for minx, miny, maxx, maxy, ring, holes, i in boxes:
            if not (minx <= x <= maxx and miny <= y <= maxy):
                continue
            if not point_in_ring((x, y), ring):
                continue
            if any(point_in_ring((x, y), h) for h in holes):
                continue
            poi["b"] = i
            break
        pois.append(poi)

    for e in elements:
        add(e)
    for e in extra_elements or []:
        add(e)
    return pois


def apply_building_details(buildings, extra_elements):
    """Add roof/colour/material fields to buildings, matched by id against
    the extra fetch (which carries the full building tags)."""
    details = {}
    for e in extra_elements:
        if e.get("type") not in ("way", "relation"):
            continue
        tags = e.get("tags") or {}
        if not tags.get("building") or tags["building"] == "no":
            continue
        d = detail_fields(tags)
        if d:
            details[str(e["id"])] = d
    for b in buildings:
        base = b["id"]
        if base[:1] == "w":
            base = base[1:]
        elif base[:1] == "r":
            base = base[1:].split("_", 1)[0]
        d = details.get(base)
        if d:
            b.update(d)


def apply_overrides(buildings, overrides):
    """Apply local corrections (data/overrides.json) to computed buildings.

    Each entry is keyed by building id as used in the scene (e.g.
    "w162219173"); its value maps scene fields to corrected values. Given
    "levels" without "h" sets h = levels*3+1 and est=false; unknown keys
    such as "note" are ignored. Returns (n_applied, missing_ids).
    """
    by_id = {b["id"]: b for b in buildings}
    n_applied = 0
    missing = []
    for key in sorted(overrides):
        if key in RESERVED_OVERRIDE_KEYS:
            continue
        b = by_id.get(key)
        if b is None:
            missing.append(key)
            continue
        ov = overrides[key] or {}
        for field in OVERRIDE_FIELDS:
            if field not in ov:
                continue
            v = ov[field]
            if field in ("h", "minH"):
                v = round(float(v), 2)
            elif field == "levels":
                v = int(v)
            b[field] = v
        if "levels" in ov and "h" not in ov:
            b["h"] = round(b["levels"] * 3 + 1, 2)
            b["est"] = False
        n_applied += 1
    return n_applied, missing


def apply_road_shifts(roads, overrides):
    """Shift interior vertices of misplaced OSM roads (data/overrides.json
    "roadShifts", keyed by road id as used in the scene).

    Each entry is {"dx": metres east, "dy": metres north}; only interior
    vertices move, so the first/last points stay on the junctions they
    share with neighbouring roads. Roads with fewer than 3 points have
    no interior to shift and are left alone. Returns
    (n_applied, missing_ids).
    """
    by_id = {r["id"]: r for r in roads}
    n_applied = 0
    missing = []
    for rid in sorted((overrides or {}).get("roadShifts") or {}):
        shift = (overrides or {}).get("roadShifts", {}).get(rid) or {}
        r = by_id.get(rid)
        if r is None:
            missing.append(rid)
            continue
        try:
            dx, dy = float(shift["dx"]), float(shift["dy"])
        except (KeyError, TypeError, ValueError):
            continue
        if len(r["pts"]) < 3:
            continue
        r["pts"][1:-1] = [
            [round(p[0] + dx, 1), round(p[1] + dy, 1)] for p in r["pts"][1:-1]
        ]
        n_applied += 1
    return n_applied, missing


# --------------------------------------------------------------------------
# main build

def build_scene(elements, extra_elements=None, overrides=None):
    boundary = None
    buildings = []
    roads = []
    rails = []
    areas = []

    way_by_id = {e["id"]: e for e in elements if e.get("type") == "way"}

    # Standalone ways that are outer members of a building relation are
    # covered by the relation (which may also carry holes).
    covered = set()
    for e in elements:
        if e.get("type") != "relation":
            continue
        tags = e.get("tags") or {}
        if not tags.get("building") or tags.get("building") == "no":
            continue
        for m in e.get("members", []):
            if m.get("type") == "way" and m.get("role") in ("outer", "outline"):
                covered.add(m["ref"])

    for e in elements:
        if e.get("type") != "way":
            continue
        wid = e["id"]
        tags = e.get("tags") or {}
        geom = e.get("geometry") or []
        closed = len(geom) >= 2 and geom[0] == geom[-1]

        # boundary of the neighbourhood
        if wid == BOUNDARY_WAY:
            ring = ring_from_geometry(geom)
            if ring:
                boundary = ring
            continue

        # buildings
        b = tags.get("building")
        if b and b != "no" and wid not in covered:
            ring = ring_from_geometry(geom)
            if ring:
                area = abs(signed_area(ring))
                if area >= 4:
                    buildings.append(make_building("w%d" % wid, ring, [], tags, area))

        # roads (and closed pedestrian areas)
        hw = tags.get("highway")
        if hw and hw not in ROAD_SKIP:
            if closed and tags.get("area") == "yes":
                ring = ring_from_geometry(geom)
                if ring:
                    areas.append(make_area("w%d" % wid, "pedestrian", tags, ring))
            else:
                pts = dedupe(project_points(geom))
                if len(pts) >= 2:
                    road = {"id": "w%d" % wid, "kind": hw, "w": road_width(hw)}
                    if tags.get("name"):
                        road["name"] = tags["name"]
                    road["pts"] = pts
                    road.update(road_fields(tags))
                    roads.append(road)

        # rails (and closed platforms as areas)
        rw = tags.get("railway")
        if rw:
            if rw == "platform":
                if closed:
                    ring = ring_from_geometry(geom)
                    if ring:
                        areas.append(make_area("w%d" % wid, "platform", tags, ring))
            elif rw in RAIL_KINDS and rw not in RAIL_SKIP:
                pts = dedupe(project_points(geom))
                if len(pts) >= 2:
                    rails.append({"id": "w%d" % wid, "kind": rw, "pts": pts})

        # land-use / leisure areas (closed ways only)
        if not b and closed:
            cat = area_category(tags)
            if cat:
                ring = ring_from_geometry(geom)
                if ring:
                    areas.append(make_area("w%d" % wid, cat, tags, ring))

    # multipolygon buildings from relations
    for e in elements:
        if e.get("type") != "relation":
            continue
        tags = e.get("tags") or {}
        b = tags.get("building")
        if not b or b == "no":
            continue
        members = e.get("members") or []
        out_geoms = [m["geometry"] for m in members
                     if m.get("type") == "way" and m.get("role") in ("outer", "outline")
                     and m.get("geometry")]
        in_geoms = [m["geometry"] for m in members
                    if m.get("type") == "way" and m.get("role") == "inner"
                    and m.get("geometry")]

        rings = []
        for g in assemble_rings(out_geoms):
            ring = ring_from_geometry(g)
            if ring:
                rings.append(ring)
        if not rings:
            continue

        holes = []
        for g in assemble_rings(in_geoms):
            hole = ring_from_geometry(g, hole=True)
            if hole:
                holes.append(hole)

        # assign each hole to the outer ring that contains it (fallback: the
        # largest ring), then emit one building per outer ring
        per_ring = [[] for _ in rings]
        for hole in holes:
            best, best_hits = None, -1
            for i, ring in enumerate(rings):
                hits = sum(1 for p in hole if point_in_ring(p, ring))
                if hits > best_hits:
                    best, best_hits = i, hits
            if best is None or best_hits <= 0:
                best = max(range(len(rings)),
                           key=lambda i: abs(signed_area(rings[i])))
            per_ring[best].append(hole)

        # fall back to member-way tags (e.g. "Bloc A") when the relation
        # itself carries no name/address
        fallback_tags = tags
        if not tags.get("name"):
            for m in members:
                if m.get("type") != "way" or m.get("ref") not in covered:
                    continue
                way = way_by_id.get(m["ref"])
                if way is None:
                    continue
                wt = way.get("tags") or {}
                merged = dict(tags)
                for k, v in wt.items():
                    if k not in merged:
                        merged[k] = v
                fallback_tags = merged
                break

        rid = e["id"]
        multi = len(rings) > 1
        for i, ring in enumerate(rings):
            area = abs(signed_area(ring))
            if area < 4:
                continue
            bid = ("r%d" % rid) if not multi else ("r%d_%d" % (rid, i))
            buildings.append(make_building(bid, ring, per_ring[i], fallback_tags, area))

    # hand-surveyed roads with no OSM way (data/overrides.json
    # "extraRoads"), e.g. the access road in front of the retail pavilion
    # on Strada Pajurei. "noPark" keeps parked cars off such roads.
    for er in (overrides or {}).get("extraRoads") or []:
        pts = [[float(p[0]), float(p[1])] for p in er.get("pts") or []]
        if len(pts) >= 2 and er.get("id") and er.get("kind"):
            road = {"id": er["id"], "kind": er["kind"],
                    "w": er.get("w", 4), "pts": pts}
            if er.get("name"):
                road["name"] = er["name"]
            if er.get("noPark"):
                road["noPark"] = True
            roads.append(road)

    # misplaced OSM roads: shift interior vertices only, keeping the end
    # points on their junctions (data/overrides.json "roadShifts")
    apply_road_shifts(roads, overrides)

    # big land-use areas first
    areas.sort(key=lambda a: -abs(signed_area(a["ring"])))

    # extra data: transit routes, wires, stops, trees, signals, crossings,
    # building detail tags (all empty when data/pajura-extra.json is absent)
    transit, wires, stops = [], [], []
    trees, signals, crossings, crossing_info = [], [], [], []
    barriers, furniture, entrances = [], [], []
    if extra_elements:
        box = None
        if boundary:
            bx = [p[0] for p in boundary]
            by = [p[1] for p in boundary]
            box = (min(bx), min(by), max(bx), max(by))
        transit = build_transit(
            extra_elements, box, (overrides or {}).get("transitLoops"))
        wires = build_wires(extra_elements, box)
        stops = build_stops(extra_elements)
        trees = node_points(extra_elements, lambda t: t.get("natural") == "tree")
        signals = node_points(
            extra_elements, lambda t: t.get("highway") == "traffic_signals")
        crossings, crossing_info = build_crossings(extra_elements)
        barriers = build_barriers(extra_elements)
        furniture = build_furniture(extra_elements)
        entrances = build_entrances(extra_elements)
        apply_building_details(buildings, extra_elements)
    # trees along natural=tree_row ways (main data and extra fetch)
    trees.extend(tree_row_trees(elements, extra_elements))
    # street lamps (points, like trees/signals)
    lamps = node_points(extra_elements or [],
                        lambda t: t.get("highway") == "street_lamp")
    # POIs: nodes from the extra fetch, ways from both files; "b" is the
    # index of the building the POI lies in, so it needs the final list
    pois = build_pois(elements, extra_elements, buildings)

    # local corrections (data/overrides.json), applied last so they win
    # over both the OSM-derived values and the extra detail tags
    if overrides:
        apply_overrides(buildings, overrides)

    # stats
    pts = []
    if boundary:
        pts.extend(boundary)
    for b in buildings:
        pts.extend(b["ring"])
        for hole in b.get("holes", []):
            pts.extend(hole)
    for r in roads:
        pts.extend(r["pts"])
    for r in rails:
        pts.extend(r["pts"])
    for a in areas:
        pts.extend(a["ring"])

    stats = {
        "boundary": len(boundary or []),
        "buildings": len(buildings),
        "roads": len(roads),
        "rails": len(rails),
        "areas": len(areas),
        "est_heights": sum(1 for b in buildings if b["est"]),
        "bbox": None,
    }
    if pts:
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        stats["bbox"] = [min(xs), min(ys), max(xs), max(ys)]

    return {
        "origin": {"lat": LAT0, "lon": LON0},
        "attribution": "© OpenStreetMap contributors, ODbL",
        "boundary": boundary or [],
        "buildings": buildings,
        "roads": roads,
        "rails": rails,
        "areas": areas,
        "transit": transit,
        "wires": wires,
        "stops": stops,
        "trees": trees,
        "signals": signals,
        "crossings": crossings,
        "crossingInfo": crossing_info,
        "pois": pois,
        "barriers": barriers,
        "lamps": lamps,
        "furniture": furniture,
        "entrances": entrances,
        "stats": stats,
    }


def main():
    with open(DATA_PATH, encoding="utf-8") as f:
        data = json.load(f)

    extra_elements = None
    if os.path.exists(EXTRA_PATH):
        with open(EXTRA_PATH, encoding="utf-8") as f:
            extra_elements = json.load(f).get("elements") or []
    else:
        print("note: %s missing - run scripts/fetch_extra.py for transit data"
              % os.path.relpath(EXTRA_PATH, ROOT))

    overrides = None
    if os.path.exists(OVERRIDES_PATH):
        with open(OVERRIDES_PATH, encoding="utf-8") as f:
            overrides = json.load(f)

    scene = build_scene(data.get("elements") or [], extra_elements, overrides)

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(scene, f, separators=(",", ":"), ensure_ascii=False)

    # summary
    s = scene["stats"]
    size = os.path.getsize(OUT_PATH)
    print("wrote %s (%.1f KiB)" % (OUT_PATH, size / 1024))
    print("boundary points: %d" % s["boundary"])
    print("buildings: %d (estimated heights: %d)" % (s["buildings"], s["est_heights"]))
    if overrides:
        ids = {b["id"] for b in scene["buildings"]}
        bkeys = [k for k in overrides if k not in RESERVED_OVERRIDE_KEYS]
        n_applied = sum(1 for k in bkeys if k in ids)
        print("overrides applied: %d/%d" % (n_applied, len(bkeys)))
        for k in sorted(k for k in bkeys if k not in ids):
            print("warning: override id %s not found in scene" % k)
        rids = {r["id"] for r in scene["roads"]}
        for k in sorted((overrides or {}).get("roadShifts") or {}):
            if k not in rids:
                print("warning: roadShift id %s not found in scene" % k)
    print("roads: %d  rails: %d  areas: %d" % (s["roads"], s["rails"], s["areas"]))
    if s["bbox"]:
        minx, miny, maxx, maxy = s["bbox"]
        print("bbox: x [%.1f, %.1f]  y [%.1f, %.1f]  (%.0f m x %.0f m)"
              % (minx, maxx, miny, maxy, maxx - minx, maxy - miny))
    tallest = sorted(scene["buildings"], key=lambda b: -b["h"])[:5]
    print("5 tallest buildings:")
    for b in tallest:
        print("  %-14s h=%-6g minH=%-5g %s%s"
              % (b["id"], b["h"], b["minH"], b.get("name", ""),
                 (" (%s)" % b["type"]) if b.get("name") else ""))

    # extra-data summary
    n_pieces = {}
    for t in scene["transit"]:
        n_pieces[t["mode"]] = n_pieces.get(t["mode"], 0) + 1
    print("transit: %d pieces (%s)"
          % (len(scene["transit"]),
             ", ".join("%s %d" % (m, n_pieces[m])
                       for m in ("trolleybus", "tram", "bus") if m in n_pieces)
             or "none"))
    print("wires: %d segments  stops: %d  trees: %d  signals: %d  crossings: %d"
          % (len(scene["wires"]), len(scene["stops"]), len(scene["trees"]),
             len(scene["signals"]), len(scene["crossings"])))
    n_detail = sum(1 for b in scene["buildings"]
                   if any(k in b for k in ("roof", "colour", "roofColour", "material")))
    print("buildings with roof/colour/material details: %d" % n_detail)

    # task 11: counts per new key
    road_keys = ("lanes", "oneway", "sidewalk", "parking", "surface",
                 "cycleway", "lit", "bridge", "tunnel", "layer", "maxspeed")
    n = {k: sum(1 for r in scene["roads"] if k in r) for k in road_keys}
    print("road detail keys: " + "  ".join("%s %d" % (k, n[k]) for k in road_keys))
    sw = {}
    for r in scene["roads"]:
        if "sidewalk" in r:
            sw[r["sidewalk"]] = sw.get(r["sidewalk"], 0) + 1
    print("  sidewalk values: %s" % (dict(sorted(sw.items())) or "none"))
    n_pitch_sport = sum(1 for a in scene["areas"] if "sport" in a)
    n_pitch_surf = sum(1 for a in scene["areas"] if "surface" in a)
    cats = {}
    for a in scene["areas"]:
        cats[a["cat"]] = cats.get(a["cat"], 0) + 1
    print("area cats: %s" % (dict(sorted(cats.items()))))
    print("pitches with sport: %d  surface: %d" % (n_pitch_sport, n_pitch_surf))
    ck = {k: sum(1 for c in scene["crossingInfo"] if k in c)
          for k in ("markings", "island", "signals")}
    sk = {k: sum(1 for s in scene["stops"] if k in s)
          for k in ("shelter", "bench", "bin")}
    print("crossings with markings/island/signals: %d/%d/%d"
          % (ck["markings"], ck["island"], ck["signals"]))
    print("stops with shelter/bench/bin: %d/%d/%d"
          % (sk["shelter"], sk["bench"], sk["bin"]))
    n_poi_b = sum(1 for p in scene["pois"] if "b" in p)
    kinds = {}
    for p in scene["pois"]:
        kinds[p["kind"]] = kinds.get(p["kind"], 0) + 1
    print("pois: %d (%d inside a building); kinds: %s"
          % (len(scene["pois"]), n_poi_b, dict(sorted(kinds.items()))))
    n_tree_row = len(tree_row_trees(data.get("elements") or [], extra_elements))
    print("trees from tree_row ways: %d (of %d total)"
          % (n_tree_row, len(scene["trees"])))
    bk = {}
    for b in scene["barriers"]:
        bk[b["kind"]] = bk.get(b["kind"], 0) + 1
    fk = {}
    for f in scene["furniture"]:
        fk[f["kind"]] = fk.get(f["kind"], 0) + 1
    print("barriers: %d %s" % (len(scene["barriers"]), dict(sorted(bk.items())) or ""))
    print("lamps: %d  furniture: %d %s  entrances: %d"
          % (len(scene["lamps"]), len(scene["furniture"]),
             dict(sorted(fk.items())) or "", len(scene["entrances"])))
    if extra_elements is not None:
        refs = {}
        for e in extra_elements:
            if e.get("type") != "relation":
                continue
            tags = e.get("tags") or {}
            mode = tags.get("route")
            if mode in ("trolleybus", "tram"):
                refs.setdefault(mode, set()).add(tags.get("ref") or "?")
        for mode in ("trolleybus", "tram"):
            found = sorted(refs.get(mode, ()))
            if found:
                print("%s routes found: %s" % (mode, ", ".join(found)))
            else:
                print("note: Overpass returned no %s routes" % mode)
                if mode == "trolleybus":
                    print("      wires built from trolley_wire=yes ways only")


if __name__ == "__main__":
    main()
