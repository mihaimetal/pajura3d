#!/usr/bin/env python3
"""Fetch extra OSM data for the Pajura 3D scene from the Overpass API into
data/pajura-extra.json: trolleybus/tram/bus route relations, trolley_wire
ways, trees/scrub/tree rows, stops, traffic signals, pedestrian crossings,
the buildings again with all their tags (roof:shape, roof:colour,
building:colour, building:material, ...), plus barriers (fences/walls/hedges),
street lamps, benches, waste baskets, entrances, playgrounds, power
lines/poles and POI nodes/ways (shop, amenity, office, tourism).

Standard library only. Usage: python3 scripts/fetch_extra.py
Rerun any time to refresh data/pajura-extra.json (build_scene.py then picks
the new data up). The Overpass main server is often busy; the script retries
with backoff on 429/5xx and empty answers.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "data", "pajura-extra.json")

API_URLS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
)
USER_AGENT = "osm-3d-viewer/1.0"
BBOX = "44.4740,26.0385,44.4867,26.0630"  # south,west,north,east (Pajura)
RETRIES = 5
RETRY_WAIT_S = 15

QUERY = f"""[out:json][timeout:180];
(
  // public transport route relations with a member in the bbox
  // (member geometry comes along with "out body geom")
  rel({BBOX})["route"~"^(trolleybus|tram|bus)$"];
  // street segments carrying trolleybus overhead wires
  way({BBOX})["trolley_wire"="yes"];
  // individual trees, scrub patches and tree rows (avenues)
  node({BBOX})["natural"~"^(tree|scrub|tree_row)$"];
  way({BBOX})["natural"~"^(tree|scrub|tree_row)$"];
  // stops and stop positions
  node({BBOX})["highway"="bus_stop"];
  node({BBOX})["public_transport"~"^(platform|stop_position)$"];
  node({BBOX})["railway"="tram_stop"];
  // traffic signals and pedestrian crossings
  node({BBOX})["highway"~"^(traffic_signals|crossing)$"];
  // buildings again, with all tags (roof:shape, roof:colour,
  // building:colour, building:material, ...)
  way({BBOX})["building"];
  rel({BBOX})["building"];
  // fences, walls, hedges and other linear barriers
  way({BBOX})["barrier"];
  // street lamps
  node({BBOX})["highway"="street_lamp"];
  // street furniture: benches and waste baskets
  node({BBOX})["amenity"~"^(bench|waste_basket)$"];
  // building entrances
  node({BBOX})["entrance"];
  // playgrounds
  node({BBOX})["leisure"="playground"];
  way({BBOX})["leisure"="playground"];
  // power lines and poles
  way({BBOX})["power"~"^(line|pole)$"];
  node({BBOX})["power"="pole"];
  // POIs: shops, amenities, offices, tourism (nodes and ways)
  node({BBOX})["shop"];
  node({BBOX})["amenity"];
  node({BBOX})["office"];
  node({BBOX})["tourism"];
  way({BBOX})["shop"];
  way({BBOX})["amenity"];
  way({BBOX})["office"];
  way({BBOX})["tourism"];
);
out body geom;
"""


def fetch():
    body = urllib.parse.urlencode({"data": QUERY}).encode("utf-8")
    last_err = None
    for attempt in range(1, RETRIES + 1):
        url = API_URLS[(attempt - 1) % len(API_URLS)]
        req = urllib.request.Request(
            url, data=body,
            headers={"User-Agent": USER_AGENT,
                     "Content-Type": "application/x-www-form-urlencoded"})
        try:
            with urllib.request.urlopen(req, timeout=200) as resp:
                text = resp.read().decode("utf-8")
            if not text.strip():
                raise ValueError("empty response")
            return json.loads(text)
        except (urllib.error.URLError, urllib.error.HTTPError,
                ValueError, OSError) as exc:
            last_err = exc
            detail = ""
            if isinstance(exc, urllib.error.HTTPError):
                try:
                    detail = exc.read().decode("utf-8", "replace")[:200]
                except Exception:
                    pass
            print("attempt %d/%d failed (%s): %s %s"
                  % (attempt, RETRIES, url.split("/")[2], exc, detail),
                  file=sys.stderr)
            if attempt < RETRIES:
                time.sleep(RETRY_WAIT_S * attempt)
    raise SystemExit("Overpass fetch failed after %d attempts: %s"
                     % (RETRIES, last_err))


def main():
    data = fetch()
    elements = data.get("elements") or []
    if not elements:
        raise SystemExit("Overpass returned no elements; not writing %s" % OUT_PATH)

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)

    # summary
    counts = {"way": 0, "node": 0, "relation": 0}
    routes = []
    tw = buildings = 0
    nat_nodes = {}          # natural=tree|scrub|tree_row node counts
    nat_ways = {}           # ... and way counts
    bus_stops = pt = tram_stops = signals = crossings = 0
    barriers = {}           # barrier value -> way count
    lamps = 0
    furniture = {}          # amenity value -> node count
    entrances = {}          # entrance value -> node count
    playgrounds = {"node": 0, "way": 0}
    power = {"line": 0, "pole_way": 0, "pole_node": 0}
    pois = {}               # "shop"/"amenity"/"office"/"tourism" + type -> count
    for e in elements:
        counts[e["type"]] = counts.get(e["type"], 0) + 1
        tags = e.get("tags") or {}
        typ = e["type"]
        if typ == "relation" and tags.get("route") in ("trolleybus", "tram", "bus"):
            routes.append((tags["route"], tags.get("ref", "?"), e["id"]))
        if typ == "way":
            if tags.get("trolley_wire") == "yes":
                tw += 1
            if tags.get("building") and tags["building"] != "no":
                buildings += 1
            if tags.get("natural") in ("tree", "scrub", "tree_row"):
                nat_ways[tags["natural"]] = nat_ways.get(tags["natural"], 0) + 1
            if tags.get("barrier"):
                barriers[tags["barrier"]] = barriers.get(tags["barrier"], 0) + 1
            if tags.get("leisure") == "playground":
                playgrounds["way"] += 1
            if tags.get("power") in ("line", "pole"):
                power["line" if tags["power"] == "line" else "pole_way"] += 1
            for k in ("shop", "amenity", "office", "tourism"):
                if tags.get(k):
                    key = "%s way" % k
                    pois[key] = pois.get(key, 0) + 1
        elif typ == "node":
            if tags.get("natural") in ("tree", "scrub", "tree_row"):
                nat_nodes[tags["natural"]] = nat_nodes.get(tags["natural"], 0) + 1
            if tags.get("highway") == "bus_stop":
                bus_stops += 1
            if tags.get("public_transport") in ("platform", "stop_position"):
                pt += 1
            if tags.get("railway") == "tram_stop":
                tram_stops += 1
            if tags.get("highway") == "traffic_signals":
                signals += 1
            if tags.get("highway") == "crossing":
                crossings += 1
            if tags.get("highway") == "street_lamp":
                lamps += 1
            if tags.get("amenity") in ("bench", "waste_basket"):
                furniture[tags["amenity"]] = furniture.get(tags["amenity"], 0) + 1
            if tags.get("entrance"):
                entrances[tags["entrance"]] = entrances.get(tags["entrance"], 0) + 1
            if tags.get("leisure") == "playground":
                playgrounds["node"] += 1
            if tags.get("power") == "pole":
                power["pole_node"] += 1
            for k in ("shop", "amenity", "office", "tourism"):
                if tags.get(k):
                    key = "%s node" % k
                    pois[key] = pois.get(key, 0) + 1

    size = os.path.getsize(OUT_PATH)
    print("wrote %s (%.1f KiB)" % (OUT_PATH, size / 1024))
    print("elements: %d ways, %d nodes, %d relations"
          % (counts["way"], counts["node"], counts["relation"]))
    print("route relations: %d" % len(routes))
    for mode, ref, rid in sorted(routes):
        print("  %-10s ref=%-6s rel %d" % (mode, ref, rid))
    print("trolley_wire ways: %d" % tw)
    print("building ways: %d" % buildings)
    print("natural nodes: %s" % (nat_nodes or "none"))
    print("natural ways:  %s" % (nat_ways or "none"))
    print("bus stops: %d  public_transport nodes: %d  tram stops: %d"
          % (bus_stops, pt, tram_stops))
    print("traffic signals: %d  pedestrian crossings: %d" % (signals, crossings))
    print("barrier ways: %d %s" % (sum(barriers.values()),
                                   dict(sorted(barriers.items())) or ""))
    print("street lamps: %d" % lamps)
    print("furniture nodes: %d %s" % (sum(furniture.values()),
                                      dict(sorted(furniture.items())) or ""))
    print("entrance nodes: %d %s" % (sum(entrances.values()),
                                     dict(sorted(entrances.items())) or ""))
    print("playgrounds: %d nodes, %d ways" % (playgrounds["node"], playgrounds["way"]))
    print("power: %d lines, %d pole ways, %d pole nodes"
          % (power["line"], power["pole_way"], power["pole_node"]))
    print("POIs: %s" % (dict(sorted(pois.items())) or "none"))


if __name__ == "__main__":
    main()
