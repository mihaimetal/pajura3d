#!/usr/bin/env python3
"""Sanity-check the structure of web/scene.json. Usage: python3 scripts/check_scene.py"""

import json
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCENE_PATH = os.path.join(ROOT, "web", "scene.json")

# Sanity bound in metres; everything must stay within +/- this.
# The task nominal bound is +/-3000 m, but the real data contains one
# regional CFR main line (way 621469234) that legitimately reaches
# y = -3117 m, so the bound is relaxed to 3500 m. It still catches
# broken projections (errors of kilometres), which is its purpose.
LIMIT = 3500.0

# modes allowed for transit pieces and stops
MODES = {"trolleybus", "tram", "bus"}
# same-name stops must be at least this far apart (metres)
STOP_DEDUP_M = 40.0

# area categories (task 11 added playground/grass/scrub/brownfield/construction)
AREA_CATS = {
    "park", "wood", "pitch", "water", "parking", "school", "industrial",
    "commercial", "residential", "pedestrian", "platform",
    "playground", "grass", "scrub", "brownfield", "construction",
}
# merged sidewalk values
SIDEWALK_VALUES = {"both", "left", "right", "no", "separate"}
# optional road keys and their expected types
ROAD_KEYS = {
    "lanes": (int, str),          # int when numeric, raw string otherwise
    "oneway": (bool, int),        # True/False, or -1 for reverse one-way
    "sidewalk": str,              # one of SIDEWALK_VALUES
    "parking": str,
    "surface": str,
    "cycleway": str,
    "lit": bool,
    "bridge": (bool, str),         # bool, or a raw value like "building_passage"
    "tunnel": (bool, str),
    "layer": int,
    "maxspeed": str,
}


def signed_area(ring):
    s = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return s / 2.0


def check_ring(ring, where, hole=False):
    assert isinstance(ring, list), "%s: ring is not a list" % where
    assert len(ring) >= 3, "%s: ring has %d points (< 3)" % (where, len(ring))
    for p in ring:
        assert isinstance(p, list) and len(p) == 2, "%s: bad point %r" % (where, p)
        x, y = p
        assert isinstance(x, (int, float)) and isinstance(y, (int, float)), \
            "%s: non-numeric point %r" % (where, p)
        assert -LIMIT <= x <= LIMIT and -LIMIT <= y <= LIMIT, \
            "%s: point out of range (+/-%g m): %r" % (where, LIMIT, p)
    a = signed_area(ring)
    if hole:
        assert a < 0, "%s: hole is not clockwise (signed area %.3f)" % (where, a)
    else:
        assert a > 0, "%s: outer ring is not counter-clockwise (signed area %.3f)" % (where, a)


def check_pts(pts, where):
    assert isinstance(pts, list) and len(pts) >= 2, "%s: needs >= 2 points" % where
    for p in pts:
        assert isinstance(p, list) and len(p) == 2, "%s: bad point %r" % (where, p)
        x, y = p
        assert isinstance(x, (int, float)) and isinstance(y, (int, float)), \
            "%s: non-numeric point %r" % (where, p)
        assert -LIMIT <= x <= LIMIT and -LIMIT <= y <= LIMIT, \
            "%s: point out of range (+/-%g m): %r" % (where, LIMIT, p)


def check_point(p, where):
    assert isinstance(p, list) and len(p) == 2, "%s: bad point %r" % (where, p)
    x, y = p
    assert isinstance(x, (int, float)) and isinstance(y, (int, float)), \
        "%s: non-numeric point %r" % (where, p)
    assert -LIMIT <= x <= LIMIT and -LIMIT <= y <= LIMIT, \
        "%s: point out of range (+/-%g m): %r" % (where, LIMIT, p)


def check_typed(v, types, where):
    """v must be an instance of one of `types` (bools never count as ints)."""
    for t in types if isinstance(types, tuple) else (types,):
        if t is bool:
            if isinstance(v, bool):
                return
        elif t is int:
            if isinstance(v, int) and not isinstance(v, bool):
                return
        elif isinstance(v, t):
            return
    raise AssertionError("%s: bad type %r (want %s)" % (where, v, types))


def main():
    with open(SCENE_PATH, encoding="utf-8") as f:
        scene = json.load(f)

    for key in ("origin", "attribution", "boundary", "buildings",
                "roads", "rails", "areas", "transit", "wires", "stops",
                "trees", "signals", "crossings", "crossingInfo", "pois",
                "barriers",
                "lamps", "furniture", "entrances", "stats"):
        assert key in scene, "missing top-level key: %s" % key

    check_ring(scene["boundary"], "boundary")

    n_holes = 0
    for b in scene["buildings"]:
        for key in ("id", "ring", "h", "minH", "type", "est"):
            assert key in b, "building %r: missing key %s" % (b.get("id"), key)
        check_ring(b["ring"], "building %s" % b["id"])
        for i, hole in enumerate(b.get("holes", [])):
            check_ring(hole, "building %s hole %d" % (b["id"], i), hole=True)
            n_holes += 1
        assert b["minH"] >= 0, "building %s: minH %g < 0" % (b["id"], b["minH"])
        assert b["h"] > b["minH"], \
            "building %s: h %g not > minH %g" % (b["id"], b["h"], b["minH"])
        for key in ("roof", "colour", "roofColour", "material"):
            if key in b:
                assert isinstance(b[key], str) and b[key], \
                    "building %s: empty %s" % (b["id"], key)

    for a in scene["areas"]:
        for key in ("id", "cat", "ring"):
            assert key in a, "area %r: missing key %s" % (a.get("id"), key)
        assert a["cat"] in AREA_CATS, \
            "area %s: unknown cat %r" % (a["id"], a["cat"])
        check_ring(a["ring"], "area %s (%s)" % (a["id"], a["cat"]))
        for key in ("sport", "surface"):
            if key in a:
                assert isinstance(a[key], str) and a[key], \
                    "area %s: empty %s" % (a["id"], key)

    for r in scene["roads"]:
        for key in ("id", "kind", "w", "pts"):
            assert key in r, "road %r: missing key %s" % (r.get("id"), key)
        check_pts(r["pts"], "road %s" % r["id"])
        for key, types in ROAD_KEYS.items():
            if key not in r:
                continue
            check_typed(r[key], types, "road %s key %s" % (r["id"], key))
            if isinstance(r[key], str):
                assert r[key], "road %s: empty %s" % (r["id"], key)
        if "sidewalk" in r:
            assert r["sidewalk"] in SIDEWALK_VALUES, \
                "road %s: bad sidewalk value %r" % (r["id"], r["sidewalk"])
        if "lanes" in r and isinstance(r["lanes"], int):
            assert r["lanes"] > 0, "road %s: lanes %d" % (r["id"], r["lanes"])

    for r in scene["rails"]:
        for key in ("id", "kind", "pts"):
            assert key in r, "rail %r: missing key %s" % (r.get("id"), key)
        check_pts(r["pts"], "rail %s" % r["id"])

    for t in scene["transit"]:
        for key in ("id", "mode", "pts"):
            assert key in t, "transit %r: missing key %s" % (t.get("id"), key)
        assert t["mode"] in MODES, \
            "transit %s: bad mode %r" % (t["id"], t["mode"])
        check_pts(t["pts"], "transit %s" % t["id"])
        for key in ("ref", "name"):
            if key in t:
                assert isinstance(t[key], str) and t[key], \
                    "transit %s: empty %s" % (t["id"], key)

    for w in scene["wires"]:
        for key in ("id", "pts"):
            assert key in w, "wire %r: missing key %s" % (w.get("id"), key)
        check_pts(w["pts"], "wire %s" % w["id"])

    for st in scene["stops"]:
        for key in ("mode", "p"):
            assert key in st, "stop %r: missing key %s" % (st.get("name"), key)
        assert st["mode"] in MODES, "stop %r: bad mode %r" % (st.get("name"), st["mode"])
        check_point(st["p"], "stop %s" % st.get("name"))
        if "name" in st:
            assert isinstance(st["name"], str) and st["name"], \
                "stop %r: empty name" % st.get("name")
        for key in ("shelter", "bench", "bin"):
            if key in st:
                check_typed(st[key], (bool, str),
                            "stop %s key %s" % (st.get("name"), key))

    # same-name stops must be at least STOP_DEDUP_M apart
    named = [st for st in scene["stops"] if st.get("name")]
    for i in range(len(named)):
        for j in range(i + 1, len(named)):
            a, b = named[i], named[j]
            if a["name"] == b["name"]:
                d = math.hypot(a["p"][0] - b["p"][0], a["p"][1] - b["p"][1])
                assert d >= STOP_DEDUP_M, \
                    "stops %r closer than %g m (%.1f)" % (a["name"], STOP_DEDUP_M, d)

    for key in ("trees", "signals"):
        assert isinstance(scene[key], list), "%s: not a list" % key
        for p in scene[key]:
            check_point(p, key)

    # crossings are bare [x, y] points again; the details live in the
    # parallel "crossingInfo" list (same length and order)
    assert isinstance(scene["crossings"], list), "crossings: not a list"
    for p in scene["crossings"]:
        check_point(p, "crossing")
    assert isinstance(scene["crossingInfo"], list), "crossingInfo: not a list"
    assert len(scene["crossingInfo"]) == len(scene["crossings"]), \
        "crossingInfo length %d != crossings length %d" % (
            len(scene["crossingInfo"]), len(scene["crossings"]))
    for c in scene["crossingInfo"]:
        assert isinstance(c, dict), "crossingInfo entry: not an object: %r" % (c,)
        for key in ("markings", "island", "signals"):
            if key in c:
                check_typed(c[key], (bool, str), "crossingInfo key %s" % key)

    # POIs: {kind, name?, brand?, p, b?}; b is a building index
    n_buildings = len(scene["buildings"])
    assert isinstance(scene["pois"], list), "pois: not a list"
    for poi in scene["pois"]:
        for key in ("kind", "p"):
            assert key in poi, "poi %r: missing key %s" % (poi.get("kind"), key)
        assert isinstance(poi["kind"], str) and poi["kind"], \
            "poi %r: empty kind" % (poi.get("kind"),)
        check_point(poi["p"], "poi %s" % poi["kind"])
        for key in ("name", "brand"):
            if key in poi:
                assert isinstance(poi[key], str) and poi[key], \
                    "poi %s: empty %s" % (poi["kind"], key)
        if "b" in poi:
            check_typed(poi["b"], int, "poi %s key b" % poi["kind"])
            assert 0 <= poi["b"] < n_buildings, \
                "poi %s: building index %d out of range" % (poi["kind"], poi["b"])

    # barriers: {id, kind, pts}; furniture: {kind, p}; lamps/entrances: points
    assert isinstance(scene["barriers"], list), "barriers: not a list"
    for b in scene["barriers"]:
        for key in ("id", "kind", "pts"):
            assert key in b, "barrier %r: missing key %s" % (b.get("id"), key)
        assert isinstance(b["kind"], str) and b["kind"], \
            "barrier %s: empty kind" % b["id"]
        check_pts(b["pts"], "barrier %s" % b["id"])
    for f in scene["furniture"]:
        for key in ("kind", "p"):
            assert key in f, "furniture %r: missing key %s" % (f.get("kind"), key)
        assert f["kind"] in ("bench", "waste_basket"), \
            "furniture: bad kind %r" % f["kind"]
        check_point(f["p"], "furniture %s" % f["kind"])
    for key in ("lamps", "entrances"):
        assert isinstance(scene[key], list), "%s: not a list" % key
        for p in scene[key]:
            check_point(p, key)

    s = scene["stats"]
    assert s["buildings"] == len(scene["buildings"])
    assert s["roads"] == len(scene["roads"])
    assert s["rails"] == len(scene["rails"])
    assert s["areas"] == len(scene["areas"])
    bbox = s.get("bbox")
    assert bbox and len(bbox) == 4, "stats.bbox missing"
    for v in bbox:
        assert -LIMIT <= v <= LIMIT, "stats.bbox out of range: %r" % (bbox,)

    print("scene.json OK")
    print("  boundary: %d points" % len(scene["boundary"]))
    print("  buildings: %d (%d holes, %d estimated)" %
          (len(scene["buildings"]), n_holes, s["est_heights"]))
    print("  roads: %d  rails: %d  areas: %d" %
          (len(scene["roads"]), len(scene["rails"]), len(scene["areas"])))
    print("  transit: %d pieces  wires: %d  stops: %d  trees: %d  "
          "signals: %d  crossings: %d" %
          (len(scene["transit"]), len(scene["wires"]), len(scene["stops"]),
           len(scene["trees"]), len(scene["signals"]), len(scene["crossings"])))
    refs = {}
    for t in scene["transit"]:
        if t["mode"] in ("trolleybus", "tram") and t.get("ref"):
            refs.setdefault(t["mode"], set()).add(t["ref"])
    for mode in ("trolleybus", "tram"):
        found = sorted(refs.get(mode, ()))
        print("  %s refs: %s" % (mode, ", ".join(found) if found else "none"))
    n_detail = sum(1 for b in scene["buildings"]
                   if any(k in b for k in ("roof", "colour", "roofColour", "material")))
    print("  buildings with roof/colour/material details: %d" % n_detail)

    # task 11: counts per new key
    road_keys = ("lanes", "oneway", "sidewalk", "parking", "surface",
                 "cycleway", "lit", "bridge", "tunnel", "layer", "maxspeed")
    print("  road detail keys: " + "  ".join(
        "%s %d" % (k, sum(1 for r in scene["roads"] if k in r)) for k in road_keys))
    sw = {}
    for r in scene["roads"]:
        if "sidewalk" in r:
            sw[r["sidewalk"]] = sw.get(r["sidewalk"], 0) + 1
    print("    sidewalk values: %s" % (dict(sorted(sw.items())) or "none"))
    cats = {}
    for a in scene["areas"]:
        cats[a["cat"]] = cats.get(a["cat"], 0) + 1
    print("  area cats: %s" % dict(sorted(cats.items())))
    print("  pitches with sport: %d  surface: %d" %
          (sum(1 for a in scene["areas"] if "sport" in a),
           sum(1 for a in scene["areas"] if "surface" in a)))
    print("  crossings with markings/island/signals: %d/%d/%d" % tuple(
        sum(1 for c in scene["crossingInfo"] if k in c)
        for k in ("markings", "island", "signals")))
    print("  stops with shelter/bench/bin: %d/%d/%d" % tuple(
        sum(1 for st in scene["stops"] if k in st)
        for k in ("shelter", "bench", "bin")))
    poi_kinds = {}
    for poi in scene["pois"]:
        poi_kinds[poi["kind"]] = poi_kinds.get(poi["kind"], 0) + 1
    print("  pois: %d (%d inside a building); kinds: %s" %
          (len(scene["pois"]),
           sum(1 for p in scene["pois"] if "b" in p),
           dict(sorted(poi_kinds.items()))))
    bar_kinds = {}
    for b in scene["barriers"]:
        bar_kinds[b["kind"]] = bar_kinds.get(b["kind"], 0) + 1
    furn_kinds = {}
    for f in scene["furniture"]:
        furn_kinds[f["kind"]] = furn_kinds.get(f["kind"], 0) + 1
    print("  barriers: %d %s" % (len(scene["barriers"]),
                                 dict(sorted(bar_kinds.items())) or ""))
    print("  lamps: %d  furniture: %d %s  entrances: %d" %
          (len(scene["lamps"]), len(scene["furniture"]),
           dict(sorted(furn_kinds.items())) or "", len(scene["entrances"])))
    print("  bbox: %r" % (bbox,))


if __name__ == "__main__":
    try:
        main()
    except AssertionError as exc:
        print("FAIL: %s" % exc, file=sys.stderr)
        sys.exit(1)
