# Task 18b: retail pavilion, road surface, red bus bay, near plane

Part of task 18 (make `#pajurei24` look like the photo). Trees, facades and models are already wired in (18a2-18a4).
Reference: `.shots/ref/real-pajurei-24.png` (compare only, never copy its pixels). Review notes: `tasks/review-helium-1.md`
items 14 and 15 (read only those two items).

**Edit only `web/detail.js`, `web/app.js`, `web/textures.js`.** Do not touch `traffic.js`, `vegetation.js`,
`models.js`, `facades.js`, `scene.json`, `scripts/`, `data/`. Use `grep` to find anchors; read files in chunks of
<= 200 lines and never re-read a chunk you already have.

## Goals

1. **Retail pavilion** (`w45515151`, the building on the right of the photo): 1-2 level `retail`/`commercial`
   buildings in `detail.js` become a pavilion: ~4.5 m high, flat roof whose edge sticks out ~2.5 m as a canopy over
   the pavement on the street-facing sides, thin round columns under the canopy edge every ~5 m, a long dark glazed
   shopfront (mullions every ~2.5 m) instead of storey window rows, a few coloured shop sign boards on the canopy
   fascia (colours/text from `sceneData.pois` inside the footprint when present, else seeded colours), weathered
   off-white/grey render on the fascia. Keep `aBuilding` indices / `pick()` working.
2. **Road surface** (`textures.js` / `app.js` road materials): roads, parking and pavements to `MeshStandardMaterial`
   (roughness ~0.85-0.95, asphalt slightly darker and worn with subtle patches; keep day/night working). No centre
   dashes on narrow residential streets (width < 7 m or `residential`/`service`); keep them on wider roads.
3. **Red bus bay**: the stop pads (`stopPad` material) become muted terracotta red (like the photo's painted bay)
   with a little wear; keep them only slightly above the road (no z-fighting).
4. **Near plane / road steps**: lower `camera.near` to ~0.5 (check the far plane / depth precision still fine on
   `#overview`) and reduce the per-road Y step so there are no visible ledges between crossing streets.

## Check

- `node --check` on each edited file.
- Serve: `timeout 900 python3 -m http.server -d web 8780 >/dev/null 2>&1 &` (never wait on it or read its output).
- Screenshots with `BASE=http://localhost:8780 node .shots/h/shot.js <hash> <out.png>` (add `HWGL=1` only if it
  works; SwiftShader is the fallback): `.shots/18b-pajurei24.png` (`#pajurei24,sim=12`), `.shots/18b-dridu.png`
  (`#dridu,sim=8`), `.shots/18b-overview.png` (`#overview`), `.shots/18b-night.png` (`#pajurei24,night,sim=12`).
- Open every PNG and compare `18b-pajurei24.png` with the reference. Iterate up to 3 rounds on the pavilion look.
  Confirm no `pageerror`, no z-fighting/flicker on roads or the bay, no clipped foreground.
- Kill the server and any Chrome you started. End with a short summary (what changed, screenshots, what still
  differs from the photo).
