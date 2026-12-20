# Pajura 3D

Interactive 3D map of the Pajura neighbourhood, Bucharest, built with
[three.js](https://threejs.org/) from OpenStreetMap data. No build step:
`web/` is plain HTML/CSS/ES modules, and `web/scene.json` is generated from
OSM data by `scripts/build_scene.py`.

**Live demo: <https://mihaimetal.github.io/pajura3d/>**

## Run locally

```sh
./start.sh
```

Serves `web/` on a free port in 8000–8010 and opens the default browser.
(Or: `python3 -m http.server -d web 8000`.)

## What you can do

- **Fly camera** — drag to look, W/A/S/D to fly, Q/E (or Space) down/up,
  wheel to dolly, Shift to boost.
- **Walk mode** — the pedestrian-avatar button (bottom, next to the compass);
  WASD or touch joystick to walk, ride the trolleybus.
- Click buildings / streets for details; search streets and buildings in the
  top bar; toggle night (`#night`) and traffic.
- Shareable views via URL hash: `#overview`, `#street`, `#street86`,
  `#streetres`, `#dridu`, `#pajurei24`, `#walk`, `#night` (combinable, e.g.
  `#street,night`), `sim=N` for a simulation time offset.

## Data

`scripts/fetch_extra.py` (Overpass) + `data/` → `scripts/build_scene.py` →
`web/scene.json`; `scripts/check_scene.py` validates it.
Heights marked "estimată" are estimates. Data: © OpenStreetMap contributors,
licence ODbL.
