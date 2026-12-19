// Pajura 3D — street life: cars, pedestrians, trolleybuses/trams and overhead wires.
//
// Standalone ES module, no build step. It receives the THREE namespace as a
// parameter (so the host app can pass its own instance) and only depends on
// `three` + `three/addons/` through the import map, exactly like app.js.
//
// Conventions copied from app.js:
//   - scene.json coords are [x east, y north]; world is X = x, Z = -y (north
//     is -Z), Y is up, units are metres.
//   - road ribbons are drawn at y = 0.35 + rank * 0.0015, where rank is the
//     position of the road in `roads` sorted by (width desc, length desc),
//     stable, same comparator as app.js addRoads(). Vehicles sit on top.
//
// Usage:
//   const traffic = createTraffic(THREE, scene, data);
//   // per frame:
//   traffic.update(dt, elapsedTime);
//
// Data keys used (the new ones may be absent — handled):
//   roads:   [{id, kind, w, name, pts:[[x,y],...]}]
//   transit: [{id, mode: 'trolleybus'|'tram'|'bus', ref, name, pts}]  (optional)
//   wires:   [{id, pts}]                                               (optional)
//   stops:   [{mode, name, p:[x,y]}]                                   (optional)
// If there is no transit data, one trolleybus route + its wires are faked
// along the primary road with the most points (see tasks/05-traffic.md).

import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { createVegetation } from './vegetation.js';

// ------------------------------------------------------------------ constants

const DRIVABLE = new Set([
  'primary', 'secondary', 'tertiary', 'residential',
  'unclassified', 'living_street', 'service',
]);
const PARKABLE = new Set(['residential', 'living_street', 'service']);
const SIDEWALK = new Set(['footway', 'path', 'pedestrian']);

const ROAD_BASE_Y = 0.35;     // app.js: first road ribbon height
const ROAD_STEP_Y = 0.0015;   // app.js: per-rank ribbon step
const WIRE_SEP = 0.45;        // half distance between the two contact wires
const WIRE_COLOR = '#26292d'; // contact wires: thin dark lines (Line2, px)
const WIRE_LW = 1.7;          // wire width on screen, in pixels
const WIRE_RESAMPLE = 3;      // m, wire polyline resample step before smoothing
const POLE_R = 0.08;          // support pole half thickness
const LANE_K = 0.25;          // right-hand lane centre = LANE_K * road width

// deterministic RNG so screenshots are reproducible
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// same spirit as app.js hash01 (stable per-string variation)
function hash01(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function pathLength(pts) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) {
    l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return l;
}

const CAR_COLORS = [
  '#c9463a', '#c9463a', '#b03a2e',                       // reds
  '#3d6fb5', '#2f5d9e', '#5a8fd0',                       // blues
  '#e8e4da', '#e8e4da', '#f2f0e8', '#d8d4c8',            // whites / silvers
  '#5a5f66', '#42474d', '#6e747c',                       // greys
  '#2e7d4f', '#4c8b3a',                                  // greens
  '#d9a13b', '#c07f2d',                                  // ochre
  '#7a4fb5', '#a63d6e', '#31a3a3',                       // accents
];

const SHIRT_COLORS = [
  '#c0392b', '#2980b9', '#27ae60', '#f39c12', '#8e44ad', '#16a085',
  '#d35400', '#2c3e50', '#e8e4da', '#7f8c8d', '#c2185b', '#5d4037',
  '#00838f', '#9e9d24', '#3949ab', '#00695c',
];

const SKIN_COLORS = [
  '#f2c9a8', '#e0ac8b', '#c68863', '#a06a48', '#8d5524', '#f7d7bb', '#6e4a2f',
];

// Trolleybuses: light body + per-vehicle coloured stripe; trams: coloured body.
const TROLLEY_STRIPES = ['#2e7d4f', '#1f6fb2', '#b23a2f', '#e0b23c', '#00838f'];
const TRAM_COLORS = ['#c8342b', '#e0b23c', '#3a6ea5', '#78909c'];

// Trees: street kinds that get pavement tree rows + old species codes
// (0 = round deciduous, 1 = tall oval, 2 = conic conifer), mapped to
// vegetation.js species at render time. Crowns come from vegetation.js.
const TREE_ROAD_KINDS = new Set(['residential', 'tertiary', 'secondary']);
const TREE_CAP = 4200;          // max street-row trees (park/wood scatter on top)
const COURT_STEP = 10;          // courtyard scatter: sampling grid step (m)
const COURT_DENSITY = 200;      // courtyard: ~1 tree per 200 m² of open land
const COURT_CAP = 2500;         // courtyard: hard cap (performance)
const HEDGE_CAP = 2800;         // max total hedge length (m)
const PAVE_INNER = 0.06;        // pavement strip: gap from the kerb line (m)
const PAVE_W = 2.9;             // pavement strip: width (m)
const PAVE_H = 0.12;            // pavement strip: height above the road (m)
const WALKER_KERB = 1.6;        // edge walkers: distance outside the carriageway

// ------------------------------------------------------------------ geometry helpers

function paintGeom(g, THREE, color) {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(color);
  for (let i = 0; i < n; i++) {
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

// Box part with a fixed vertex colour (white parts get tinted by the
// per-instance colour; dark parts stay dark).
function partBox(THREE, w, h, d, x, y, z, color) {
  const g = new THREE.BoxGeometry(w, h, d);
  paintGeom(g, THREE, color);
  g.translate(x, y, z);
  return g;
}

function partCylinder(THREE, r, len, seg, x, y, z, color) {
  const g = new THREE.CylinderGeometry(r, r, len, seg);
  g.rotateZ(Math.PI / 2); // axle along X
  paintGeom(g, THREE, color);
  g.translate(x, y, z);
  return g;
}

function mergeParts(parts) {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

// Low-poly car facing +Z, origin on the road surface under its centre.
// ~4.3 m long, 1.75 m wide, 1.33 m tall.
function buildCarGeometry(THREE) {
  const white = '#ffffff';
  const glass = '#232a33';
  const tyre = '#15161a';
  const parts = [
    partBox(THREE, 1.75, 0.52, 4.30, 0, 0.51, 0.00, white),    // body
    partBox(THREE, 1.56, 0.50, 2.15, 0, 0.99, -0.10, glass),   // cabin glass
    partBox(THREE, 1.50, 0.10, 1.95, 0, 1.28, -0.10, white),   // roof
    partBox(THREE, 1.70, 0.16, 0.30, 0, 0.42, 2.05, '#3a3f45'), // bumpers
    partBox(THREE, 1.70, 0.16, 0.30, 0, 0.42, -2.05, '#3a3f45'),
    partCylinder(THREE, 0.30, 0.24, 6, 0.80, 0.30, 1.32, tyre),
    partCylinder(THREE, 0.30, 0.24, 6, -0.80, 0.30, 1.32, tyre),
    partCylinder(THREE, 0.30, 0.24, 6, 0.80, 0.30, -1.32, tyre),
    partCylinder(THREE, 0.30, 0.24, 6, -0.80, 0.30, -1.32, tyre),
  ];
  return mergeParts(parts);
}

// Low-poly pedestrian torso facing +Z, origin at the feet. The head is a
// separate instanced mesh so it can carry its own (skin) instance colour.
function buildPersonBodyGeometry(THREE) {
  const trousers = '#2a2d38';
  const shirt = '#ffffff'; // tinted per instance
  const parts = [
    partBox(THREE, 0.34, 0.78, 0.22, 0, 0.39, 0, trousers),   // legs
    partBox(THREE, 0.42, 0.62, 0.26, 0, 1.09, 0, shirt),      // torso
    partBox(THREE, 0.10, 0.56, 0.14, 0.26, 1.06, 0, shirt),   // arms
    partBox(THREE, 0.10, 0.56, 0.14, -0.26, 1.06, 0, shirt),
  ];
  return mergeParts(parts);
}

function buildPersonHeadGeometry(THREE) {
  const parts = [
    partBox(THREE, 0.20, 0.23, 0.20, 0, 1.53, 0, '#ffffff'), // tinted with skin
    partBox(THREE, 0.21, 0.07, 0.21, 0, 1.63, 0, '#241a12'), // hair
  ];
  return mergeParts(parts);
}

// Trolleybus/tram facing +Z, origin on the road under its centre.
// 12 m long, 2.5 m wide, roof ~2.9 m. Trolleybuses carry two poles that
// reach up to BUS_WIRE_Y (the two contact wires) and lean backwards; trams
// carry a single-arm pantograph whose shoe touches the single contact wire
// (BUS_WIRE_Y above the track, minus the 0.02 ride offset).
// Livery: trolleybuses get a light body (the coloured stripe is a separate
// instanced mesh, tinted per vehicle) plus a lit route display on the front;
// trams get a white body tinted per instance with their own colour.
const BUS_WIRE_Y = 5.5;
const BUS_LEN = 12.0;

// Night headlight beams (task 15): every moving vehicle throws a soft
// additive light pool on the road ahead, fading over ~15-25 m. The pool is
// an instanced ground quad stretched along the vehicle's heading; the
// width only sets the quad size, the texture fades the edges softly.
const BEAM_LEN_CAR = 19;   // m ahead of the car's front bumper
const BEAM_LEN_BUS = 25;   // m for trolleybuses/trams (longer vehicles)
const BEAM_W_CAR = 5.2;
const BEAM_W_BUS = 7.0;

// straight bar from (y0, z0) to (y1, z1) in the local Y-Z plane, at lateral x
function barBetween(THREE, x, y0, z0, y1, z1, w, color) {
  const dy = y1 - y0, dz = z1 - z0;
  const len = Math.hypot(dy, dz);
  const g = new THREE.BoxGeometry(w, len, w);
  paintGeom(g, THREE, color);
  g.rotateX(Math.atan2(dz, dy));
  g.translate(x, (y0 + y1) / 2, (z0 + z1) / 2);
  return g;
}

function buildBusGeometry(THREE, tram) {
  const glass = '#232a33';
  const skirt = '#31353b';
  const metal = '#8b9096';
  const tyre = '#15161a';
  const body = tram ? '#ffffff' : '#ece8dd';   // troleibuz: crem deschis
  const roof = tram ? '#c9ced3' : '#d9d5c9';

  const parts = [
    partBox(THREE, 2.50, 2.30, BUS_LEN, 0, 1.55, 0.00, body),        // body
    partBox(THREE, 2.54, 0.95, 11.30, 0, 2.18, 0.00, glass),         // window band
    partBox(THREE, 2.44, 0.42, 0.12, 0, 2.16, 5.98, glass),          // parbriz
    partBox(THREE, 2.44, 0.42, 0.12, 0, 2.16, -5.98, glass),         // geam spate
    partBox(THREE, 2.53, 0.55, BUS_LEN + 0.04, 0, 0.66, 0.00, skirt), // lower band
    partBox(THREE, 2.36, 0.16, 11.40, 0, 2.78, 0.00, roof),          // roof
    partCylinder(THREE, 0.50, 0.32, 8, 1.08, 0.50, 3.90, tyre),
    partCylinder(THREE, 0.50, 0.32, 8, -1.08, 0.50, 3.90, tyre),
    partCylinder(THREE, 0.50, 0.32, 8, 1.08, 0.50, -3.50, tyre),
    partCylinder(THREE, 0.50, 0.32, 8, -1.08, 0.50, -3.50, tyre),
  ];
  if (tram) {
    // bandă deschisă la tramvai (nuanță mai light a culorii per-instance)
    parts.push(partBox(THREE, 2.52, 0.30, BUS_LEN - 0.10, 0, 1.30, 0.00, '#e9e5da'));
  }

  if (tram) {
    // single-arm pantograph: base frame on the roof, lower arm up-forward,
    // upper arm up-back to the contact bar; shoe top at local y ~5.48, so it
    // touches the contact wire (BUS_WIRE_Y - 0.02 ride offset).
    parts.push(partBox(THREE, 1.50, 0.12, 2.00, 0, 2.86, 0.10, skirt));   // base frame
    parts.push(barBetween(THREE, 0, 2.92, 1.00, 4.10, -0.30, 0.08, metal)); // lower arm
    parts.push(barBetween(THREE, 0, 4.10, -0.30, 5.34, 0.45, 0.07, metal)); // upper arm
    parts.push(partBox(THREE, 1.90, 0.06, 0.18, 0, 5.38, 0.45, metal));    // contact bar
    parts.push(partBox(THREE, 0.90, 0.06, 0.14, 0, 5.45, 0.45, metal));    // shoe
  } else {
    // trolley pole: base on the roof, tip at BUS_WIRE_Y, leaning towards -Z
    const px = 0.55, pz0 = 1.6, y0 = 2.86, y1 = BUS_WIRE_Y, z1 = -1.5;
    parts.push(partBox(THREE, 0.26, 0.30, 0.70, px, 2.97, pz0, skirt));   // pole bases
    parts.push(partBox(THREE, 0.26, 0.30, 0.70, -px, 2.97, pz0, skirt));
    for (const sx of [px, -px]) {
      parts.push(barBetween(THREE, sx, y0, pz0, y1, z1, 0.07, metal));
      // pole shoe touching the wire
      parts.push(partBox(THREE, 0.10, 0.10, 0.30, sx, y1, z1, metal));
    }
  }
  return mergeParts(parts);
}

// Trolleybus stripe: white box around the body at mid height; only the sides
// stick out (3 cm) past the body, the rest hides inside. Tinted per instance
// with the vehicle's stripe colour.
function buildBusStripeGeometry(THREE) {
  return partBox(THREE, 2.56, 0.34, BUS_LEN - 0.06, 0, 1.30, 0.00, '#ffffff');
}

// Lit route display ("86"): small canvas texture on a plane at the vehicle
// front. MeshBasicMaterial => always bright, like a real lit destination sign.
function makeRouteTexture(THREE, text) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 48;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#14171b';
  ctx.fillRect(0, 0, 128, 48);
  ctx.fillStyle = '#ffb03a';
  ctx.font = '700 34px "Courier New", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 64, 26);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildRouteDisplayGeometry(THREE) {
  const g = new THREE.PlaneGeometry(0.92, 0.34);
  g.translate(0, 2.52, 6.05);
  return g;
}

// ------------------------------------------------------------------ main factory

export function createTraffic(THREE, scene, data, opts = {}) {
  const rng = mulberry32((opts.seed != null ? opts.seed : 20261218) >>> 0);
  const carTarget = opts.carCount != null ? opts.carCount : 340;
  const personTarget = opts.personCount != null ? opts.personCount : 340;
  const wireH = opts.wireHeight != null ? opts.wireHeight : BUS_WIRE_Y;
  const poleSpacing = opts.poleSpacing != null ? opts.poleSpacing : 30;
  const fakeTransit = opts.fakeTransit !== false;
  let night = !!opts.night;   // day/night: car lights + street lamps on the poles

  const group = new THREE.Group();
  group.name = 'traffic';
  scene.add(group);

  const disposables = []; // geometries + materials to free in dispose()

  // -------------------------------------------------------------- roads

  const allRoads = data.roads || [];
  // Replicate app.js addRoads() ranking so vehicles sit exactly on ribbons.
  const rankOrder = allRoads
    .map((r, i) => ({ i, w: r.w || 4, len: pathLength(r.pts || []) }))
    .sort((a, b) => b.w - a.w || b.len - a.len);
  const ribbonY = new Float64Array(allRoads.length);
  rankOrder.forEach((o, rank) => { ribbonY[o.i] = ROAD_BASE_Y + rank * ROAD_STEP_Y; });

  function isDrivable(kind) {
    if (DRIVABLE.has(kind)) return true;
    return !!kind && kind.endsWith('_link') && DRIVABLE.has(kind.slice(0, -5));
  }

  // Path helper over a polyline: cumulative lengths + segment directions.
  function makePath(pts) {
    const n = pts.length;
    const px = new Float64Array(n), py = new Float64Array(n);
    const cum = new Float64Array(n);
    const segLen = new Float64Array(n - 1);
    const segDX = new Float64Array(n - 1), segDY = new Float64Array(n - 1);
    for (let i = 0; i < n; i++) { px[i] = pts[i][0]; py[i] = pts[i][1]; }
    for (let i = 0; i < n - 1; i++) {
      const dx = px[i + 1] - px[i], dy = py[i + 1] - py[i];
      const L = Math.hypot(dx, dy);
      segLen[i] = L;
      cum[i + 1] = cum[i] + L;
      if (L > 1e-9) { segDX[i] = dx / L; segDY[i] = dy / L; }
      else { segDX[i] = i > 0 ? segDX[i - 1] : 1; segDY[i] = i > 0 ? segDY[i - 1] : 0; }
    }
    return { px, py, cum, segLen, segDX, segDY, n, len: cum[n - 1] };
  }

  // segment index for arc length s (hint makes it amortised O(1))
  function segAt(path, s, hint) {
    if (s < 0) s = 0; else if (s > path.len) s = path.len;
    let i = hint | 0;
    if (i < 0) i = 0;
    if (i > path.n - 2) i = path.n - 2;
    while (i > 0 && path.cum[i] > s) i--;
    while (i < path.n - 2 && path.cum[i + 1] < s) i++;
    return i;
  }

  // scene position + interpolation factor at arc length s (no allocations)
  const _P = { x: 0, y: 0, t: 0 };
  function posAt(path, s, hint, out) {
    const i = segAt(path, s, hint);
    const L = path.segLen[i] || 1e-9;
    const t = Math.min(Math.max((s - path.cum[i]) / L, 0), 1);
    out.x = path.px[i] + (path.px[i + 1] - path.px[i]) * t;
    out.y = path.py[i] + (path.py[i + 1] - path.py[i]) * t;
    out.t = t;
    return i;
  }

  // Resample a scene polyline [[x,y],...] at ~`step` m intervals (endpoints kept).
  function resamplePoly(pts, step) {
    const path = makePath(pts);
    const out = [[path.px[0], path.py[0]]];
    for (let s = step; s < path.len; s += step) {
      posAt(path, s, 0, _P);
      const last = out[out.length - 1];
      if (Math.hypot(_P.x - last[0], _P.y - last[1]) > step * 0.5) out.push([_P.x, _P.y]);
    }
    const ex = path.px[path.n - 1], ey = path.py[path.n - 1];
    const last = out[out.length - 1];
    if (Math.hypot(ex - last[0], ey - last[1]) > 1e-6) out.push([ex, ey]);
    return out;
  }

  // Same, for an existing makePath polyline.
  function resamplePath(path, step) {
    const out = [[path.px[0], path.py[0]]];
    for (let s = step; s < path.len; s += step) {
      posAt(path, s, 0, _P);
      const last = out[out.length - 1];
      if (Math.hypot(_P.x - last[0], _P.y - last[1]) > step * 0.5) out.push([_P.x, _P.y]);
    }
    const ex = path.px[path.n - 1], ey = path.py[path.n - 1];
    const last = out[out.length - 1];
    if (Math.hypot(ex - last[0], ey - last[1]) > 1e-6) out.push([ex, ey]);
    return out;
  }

  // Chaikin corner cutting: rounds sharp kinks of a polyline, endpoints fixed.
  function chaikin(pts, iterations) {
    let cur = pts;
    for (let it = 0; it < iterations; it++) {
      if (cur.length < 3) break;
      const out = [cur[0]];
      for (let i = 0; i < cur.length - 1; i++) {
        const a = cur[i], b = cur[i + 1];
        out.push([a[0] + (b[0] - a[0]) * 0.25, a[1] + (b[1] - a[1]) * 0.25]);
        out.push([a[0] + (b[0] - a[0]) * 0.75, a[1] + (b[1] - a[1]) * 0.75]);
      }
      out.push(cur[cur.length - 1]);
      cur = out;
    }
    return cur;
  }

  // nearest-road queries (wire heights, pole offsets, route elevations)
  const segAX = [], segAY = [], segBX = [], segBY = [], segR = [];
  allRoads.forEach((r, ri) => {
    const pts = r.pts || [];
    for (let i = 1; i < pts.length; i++) {
      segAX.push(pts[i - 1][0]); segAY.push(pts[i - 1][1]);
      segBX.push(pts[i][0]); segBY.push(pts[i][1]);
      segR.push(ri);
    }
  });
  const nSegs = segR.length;
  function nearestRoad(x, y, maxDist) {
    const md = maxDist || 40;
    let best = -1, bestD = md * md;
    for (let i = 0; i < nSegs; i++) {
      const ax = segAX[i], ay = segAY[i];
      const dx = segBX[i] - ax, dy = segBY[i] - ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 > 1e-12 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const qx = ax + dx * t - x, qy = ay + dy * t - y;
      const d2 = qx * qx + qy * qy;
      if (d2 < bestD) { bestD = d2; best = i; }
    }
    if (best < 0) return null;
    const ri = segR[best];
    const r = allRoads[ri];
    // direction of the matched segment (scene coords), for placements that
    // need the road orientation (shelters, zebra stripes)
    const sdx = segBX[best] - segAX[best], sdy = segBY[best] - segAY[best];
    const sL = Math.hypot(sdx, sdy);
    return {
      y: ribbonY[ri], w: r.w || 4, road: ri,
      dx: sL > 1e-9 ? sdx / sL : 1, dy: sL > 1e-9 ? sdy / sL : 0,
    };
  }

  // drivable roads (cars)
  const driv = [];
  allRoads.forEach((r, ri) => {
    if (!r.pts || r.pts.length < 2) return;
    if (!isDrivable(r.kind)) return;
    const path = makePath(r.pts);
    if (path.len < 30) return;
    driv.push({
      roadIdx: ri, kind: r.kind, id: String(r.id != null ? r.id : ri),
      w: Math.max(r.w || 4, 3), path, y: ribbonY[ri],
      links: [[], []], // per endpoint: connected roads
    });
  });

  // endpoint adjacency grid (cars jump between roads that share an endpoint)
  {
    const cell = 16;
    const grid = new Map();
    const eps = [];
    driv.forEach((d, di) => {
      for (const flag of [0, 1]) {
        const x = flag === 0 ? d.path.px[0] : d.path.px[d.path.n - 1];
        const y = flag === 0 ? d.path.py[0] : d.path.py[d.path.n - 1];
        const key = Math.floor(x / cell) + ':' + Math.floor(y / cell);
        let b = grid.get(key);
        if (!b) { b = []; grid.set(key, b); }
        b.push(di);
        eps.push({ di, flag, x, y });
      }
    });
    const R2 = 14 * 14;
    for (const e of eps) {
      const cx = Math.floor(e.x / cell), cy = Math.floor(e.y / cell);
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gy = cy - 1; gy <= cy + 1; gy++) {
          const b = grid.get(gx + ':' + gy);
          if (!b) continue;
          for (const di2 of b) {
            if (di2 === e.di) continue;
            const d2 = driv[di2];
            for (const flag2 of [0, 1]) {
              const x2 = flag2 === 0 ? d2.path.px[0] : d2.path.px[d2.path.n - 1];
              const y2 = flag2 === 0 ? d2.path.py[0] : d2.path.py[d2.path.n - 1];
              const ddx = x2 - e.x, ddy = y2 - e.y;
              if (ddx * ddx + ddy * ddy <= R2) {
                driv[e.di].links[e.flag].push({ di: di2, flag: flag2 });
              }
            }
          }
        }
      }
    }
  }

  // Extended carriageway set: EVERY drivable road (regardless of length) plus
  // the trolleybus/tram corridors (hw 4.5 m). Used by the pavement trim and
  // the on-carriageway audit; `driv` (len >= 30) stays as-is for walkers.
  // Transit pieces have no `road` key -> their segments get owner -2, never
  // excluded; drivable-road segments get owner = road index.
  // Built here (before car/tree/pavement placement) so spawn guards can use it.
  const cSegAX = [], cSegAY = [], cSegBX = [], cSegBY = [], cSegHW = [], cSegOWN = [];
  const CCELL = 8; // grid cell (m) for fast queries
  const cGrid = new Map();
  let pavParallel = 0; // pavement samples left on a parallel/overlapping ribbon
  {
    const push = (ax, ay, bx, by, hw, own) => {
      const i = cSegAX.length;
      cSegAX.push(ax); cSegAY.push(ay); cSegBX.push(bx); cSegBY.push(by);
      cSegHW.push(hw); cSegOWN.push(own);
      const pad = hw + 0.5;
      const gx0 = Math.floor((Math.min(ax, bx) - pad) / CCELL);
      const gx1 = Math.floor((Math.max(ax, bx) + pad) / CCELL);
      const gy0 = Math.floor((Math.min(ay, by) - pad) / CCELL);
      const gy1 = Math.floor((Math.max(ay, by) + pad) / CCELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          const key = gx + ':' + gy;
          let b = cGrid.get(key);
          if (!b) { b = []; cGrid.set(key, b); }
          b.push(i);
        }
      }
    };
    allRoads.forEach((r, ri) => {
      if (!r.pts || r.pts.length < 2 || !isDrivable(r.kind)) return;
      const pts = r.pts;
      const hw = Math.max(r.w || 4, 3) / 2;
      for (let i = 1; i < pts.length; i++) {
        push(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], hw, ri);
      }
    });
    const TRANSIT_HW = 4.5;
    for (const t of (data.transit || [])) {
      if (!t || (t.mode !== 'trolleybus' && t.mode !== 'tram') ||
          !t.pts || t.pts.length < 2) continue;
      const pts = t.pts;
      for (let i = 1; i < pts.length; i++) {
        push(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], TRANSIT_HW, -2);
      }
    }
  }
  // Is (x,y) inside a carriageway belonging to another road? Optional parallel
  // gate: with (tx,ty) = travel direction, segments nearly parallel to it
  // (|dot| > 0.94) are medians/divided roads, not crossings -> not reported.
  function insideExtendedCarriageway(x, y, ownerIdx, tx, ty) {
    const b = cGrid.get(Math.floor(x / CCELL) + ':' + Math.floor(y / CCELL));
    if (!b) return false;
    const gate = tx != null;
    for (let k = 0; k < b.length; k++) {
      const i = b[k];
      if (cSegOWN[i] === ownerIdx) continue;
      const ax = cSegAX[i], ay = cSegAY[i];
      const dx = cSegBX[i] - ax, dy = cSegBY[i] - ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 > 1e-12 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const qx = ax + dx * t - x, qy = ay + dy * t - y;
      if (qx * qx + qy * qy < cSegHW[i] * cSegHW[i]) {
        if (!gate) return true;
        const L = Math.sqrt(L2) || 1;
        if (Math.abs((dx / L) * tx + (dy / L) * ty) <= 0.94) return true;
      }
    }
    return false;
  }

  // -------------------------------------------------------------- shared scratch

  const _m = new THREE.Matrix4();
  const _v = new THREE.Vector3();
  const _col = new THREE.Color();
  // separate scratch for the vehicle light beams (writeCarMatrix/updateBuses
  // still need _m for the vehicle body matrices)
  const _bm = new THREE.Matrix4();
  const _bv = new THREE.Vector3();
  // created after the bus meshes exist (they need nLightCars + nBuses);
  // see the "night vehicle lights" section below
  let beamMesh = null;
  let busLightMesh = null;

  function makeInstanced(geom, mat, count, name, dynamic) {
    const mesh = new THREE.InstancedMesh(geom, mat, Math.max(count, 1));
    mesh.name = name;
    mesh.count = count;
    if (dynamic) mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; // instances move; bounds would be stale
    group.add(mesh);
    disposables.push(geom, mat);
    return mesh;
  }

  // mașinile și troleibuze/tramvaiile sunt PBR: primesc reflexii din
  // scene.environment (env map din cer, generat în app.js)
  const carMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.42, metalness: 0.22, envMapIntensity: 0.9,
  });
  const personMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const busMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.5, metalness: 0.15, envMapIntensity: 0.7,
  });
  const poleMat = new THREE.MeshLambertMaterial({ color: '#4a555c' });
  // contact wires: screen-space px lines (thin dark strands, not pipes)
  const wireLineMat = new LineMaterial({ color: WIRE_COLOR, linewidth: WIRE_LW });
  wireLineMat.resolution.set(window.innerWidth || 1, window.innerHeight || 1);
  disposables.push(wireLineMat);

  // -------------------------------------------------------------- cars

  // cars[0..nParked) are parked (static matrices), the rest drive.
  const cars = [];
  const roadCars = driv.map(() => []); // moving cars per road, for spacing checks

  // how many cars go on each road (proportional to length, capped)
  const nDriv = driv.length;
  const cap = new Int32Array(nDriv);
  const want = new Int32Array(nDriv);
  let totalLen = 0;
  for (let i = 0; i < nDriv; i++) {
    totalLen += driv[i].path.len;
    cap[i] = Math.max(1, Math.floor(driv[i].path.len / 22));
  }
  let assigned = 0;
  for (let i = 0; i < nDriv; i++) {
    want[i] = Math.min(cap[i], Math.floor(carTarget * driv[i].path.len / Math.max(totalLen, 1)));
    assigned += want[i];
  }
  // hand out the remainder to roads with spare capacity (longest first)
  const byLen = Array.from({ length: nDriv }, (_, i) => i)
    .sort((a, b) => driv[b].path.len - driv[a].path.len);
  let bi = 0;
  while (assigned < carTarget && bi < nDriv * 64) {
    const i = byLen[bi % nDriv];
    if (want[i] < cap[i]) { want[i]++; assigned++; }
    bi++;
  }

  // parked cars along residential streets
  const nParkTarget = Math.min(110, Math.round(carTarget * 0.28));
  let nParked = 0;
  for (let di = 0; di < nDriv && nParked < nParkTarget; di++) {
    const d = driv[di];
    if (!PARKABLE.has(d.kind)) continue;
    if (d.path.len < 60) continue;
    let s = 12 + rng() * 10;
    let perRoad = 0;
    while (s < d.path.len - 12 && nParked < nParkTarget && perRoad < 10) {
      s += 14 + rng() * 12;
      if (rng() < 0.3) continue; // not every spot is taken
      const dir = rng() < 0.5 ? 1 : -1;
      const side = rng() < 0.5 ? 1 : -1;
      const lane = side * (d.w / 2 - 1.15);
      // skip spots that fall inside ANOTHER carriageway (junction mouths,
      // side-road merge areas, ...); same lane*dir offset formula as the
      // on-carriageway audit at the bottom of this file
      const pseg = posAt(d.path, s, 0, _P);
      const pdx = d.path.segDX[pseg], pdy = d.path.segDY[pseg];
      const ppx = _P.x + pdy * lane * dir;
      const ppy = _P.y - pdx * lane * dir;
      if (insideExtendedCarriageway(ppx, ppy, d.roadIdx)) continue;
      cars.push({
        parked: true, di, s, dir,
        lane, speed: 0, seg: 0,
      });
      nParked++;
      perRoad++;
    }
  }

  // moving cars
  for (let di = 0; di < nDriv; di++) {
    const d = driv[di];
    const n = want[di];
    if (n <= 0) continue;
    const spacing = d.path.len / n;
    const speed = 6.5 + hash01(d.id) * 4; // m/s, shared per road -> spacing stays
    const lane = Math.min(d.w * LANE_K, 3.4);
    for (let k = 0; k < n; k++) {
      let s = (k + 0.5) * spacing + (rng() - 0.5) * spacing * 0.4;
      s = Math.min(Math.max(s, 4), d.path.len - 4);
      const c = {
        parked: false, di, s,
        dir: rng() < 0.5 ? 1 : -1,
        lane, speed, seg: 0,
      };
      cars.push(c);
      roadCars[di].push(c);
    }
  }

  const nCars = cars.length;
  const carsMesh = makeInstanced(buildCarGeometry(THREE), carMat, nCars, 'traffic-cars', true);
  carsMesh.castShadow = true;
  carsMesh.receiveShadow = true;
  for (let i = 0; i < nCars; i++) {
    _col.set(CAR_COLORS[(rng() * CAR_COLORS.length) | 0]);
    carsMesh.setColorAt(i, _col);
  }
  if (carsMesh.instanceColor) carsMesh.instanceColor.needsUpdate = true;

  // Night lights: head/tail bars per moving car. The geometry is baked at the
  // car's front/rear end, so a light instance shares the car's matrix. Only
  // visible at night (setNight). Parked cars keep their lights off.
  const carLightIdx = new Int32Array(nCars).fill(-1);
  let nLightCars = 0;
  for (let i = 0; i < nCars; i++) if (!cars[i].parked) carLightIdx[i] = nLightCars++;
  const hlGeom = new THREE.BoxGeometry(1.50, 0.13, 0.10);
  hlGeom.translate(0, 0.55, 2.16);
  const tlGeom = new THREE.BoxGeometry(1.50, 0.11, 0.10);
  tlGeom.translate(0, 0.58, -2.16);
  const carHeadMesh = makeInstanced(hlGeom,
    new THREE.MeshBasicMaterial({ color: '#ffe9b8', toneMapped: false }), nLightCars, 'traffic-car-headlights', true);
  const carTailMesh = makeInstanced(tlGeom,
    new THREE.MeshBasicMaterial({ color: '#ff5030', toneMapped: false }), nLightCars, 'traffic-car-taillights', true);
  carHeadMesh.visible = night;
  carTailMesh.visible = night;

  // place a car instance (also used once for the parked ones)
  function writeCarMatrix(i, c) {
    let yaw, wx, wy, wz;
    if (c.turn) {
      // mid-turn: position + heading from the Bézier path, height lerped
      const t = c.turn;
      const seg = posAt(t.path, t.s, t.seg, _P);
      t.seg = seg;
      const dx = t.path.segDX[seg], dy = t.path.segDY[seg];
      yaw = Math.atan2(dx, -dy);
      const f = t.path.len > 1e-9 ? t.s / t.path.len : 1;
      wx = _P.x; wz = -_P.y; wy = t.y0 + (t.y1 - t.y0) * f;
    } else {
      const d = driv[c.di];
      const seg = posAt(d.path, c.s, c.seg, _P);
      c.seg = seg;
      const dx = d.path.segDX[seg], dy = d.path.segDY[seg];
      yaw = Math.atan2(dx * c.dir, -dy * c.dir);
      // right of heading (scene) = dir * (dy, -dx); world Z = -sceneY
      const rx = dy * c.lane * c.dir, ry = -dx * c.lane * c.dir;
      wx = _P.x + rx; wy = d.y + 0.02; wz = -(_P.y + ry);
    }
    _m.makeRotationY(yaw);
    _m.setPosition(wx, wy, wz);
    carsMesh.setMatrixAt(i, _m);
    const li = carLightIdx[i];
    if (li >= 0) {
      carHeadMesh.setMatrixAt(li, _m);
      carTailMesh.setMatrixAt(li, _m);
      // headlight beam: quad starts at the front bumper, stretches ahead
      if (beamMesh) {
        _bm.makeRotationY(yaw);
        _bm.scale(_bv.set(BEAM_W_CAR, 1, BEAM_LEN_CAR));
        _bm.setPosition(
          wx + Math.sin(yaw) * 2.3, wy + 0.14, wz + Math.cos(yaw) * 2.3);
        beamMesh.setMatrixAt(li, _bm);
      }
    }
  }
  for (let i = 0; i < nCars; i++) {
    if (cars[i].parked) writeCarMatrix(i, cars[i]);
  }
  carsMesh.instanceMatrix.needsUpdate = true;

  // car reaches a road endpoint: leave a smooth Bézier turn onto a connected
  // road (or a hairpin when the only option is to turn round). No teleporting.
  const TURN_SLOW_R = 10;    // m before an endpoint where cars slow down
  const TURN_V = 5.5;        // m/s through a normal turn
  const TURN_V_SHARP = 3.8;  // m/s through a sharp (>100 deg) turn

  function startCarTurn(c, flag) {
    const d = driv[c.di];
    const pn = d.path.n;
    const ex = flag === 1 ? d.path.px[pn - 1] : d.path.px[0];
    const ey = flag === 1 ? d.path.py[pn - 1] : d.path.py[0];
    // travel direction at the endpoint (unit vector, scene coords)
    let tdx, tdy;
    if (flag === 1) { tdx = d.path.segDX[pn - 2]; tdy = d.path.segDY[pn - 2]; }
    else { tdx = -d.path.segDX[0]; tdy = -d.path.segDY[0]; }
    const ux = tdx * c.dir, uy = tdy * c.dir;
    // entry point: endpoint + lane offset to the right of the heading
    const lane = c.lane;
    const p0x = ex + uy * lane, p0y = ey - ux * lane;
    c.s = flag === 1 ? d.path.len : 0;

    // candidate continuations: connected roads, scored by heading change
    const links = d.links[flag];
    const cands = [];
    for (const L of links) {
      const d2 = driv[L.di];
      const dir2 = L.flag === 0 ? 1 : -1;
      const sEntry = L.flag === 0 ? 0.6 : d2.path.len - 0.6;
      // rough spacing: don't enter right behind another car going our way
      let blocked = false;
      const list = roadCars[L.di];
      for (let j = 0; j < list.length; j++) {
        const o = list[j];
        if (o !== c && !o.turn && o.dir === dir2 && Math.abs(o.s - sEntry) < 9) {
          blocked = true; break;
        }
      }
      if (blocked) continue;
      const m2 = d2.path.n;
      let t2x, t2y;
      if (L.flag === 0) { t2x = d2.path.segDX[0]; t2y = d2.path.segDY[0]; }
      else { t2x = d2.path.segDX[m2 - 2]; t2y = d2.path.segDY[m2 - 2]; }
      const v2x = t2x * dir2, v2y = t2y * dir2;
      const dot = Math.max(-1, Math.min(1, ux * v2x + uy * v2y));
      cands.push({ L, d2, dir2, sEntry, v2x, v2y, ang: Math.acos(dot) });
    }
    // prefer the straightest continuation; keep some randomness
    let pick = null;
    if (cands.length) {
      cands.sort((a, b) => a.ang - b.ang);
      pick = rng() < 0.75 ? cands[0] : cands[(rng() * cands.length) | 0];
      if (pick.ang > Math.PI * 0.92) pick = null; // ~180 deg: hairpin instead
    }

    let toDi, toDir, toS, p1x, p1y, vx, vy;
    const y0 = d.y + 0.02;
    let y1;
    if (pick) {
      // exit point: resume position on the link + lane offset right of v
      posAt(pick.d2.path, pick.sEntry, 0, _P);
      p1x = _P.x + pick.v2y * lane; p1y = _P.y - pick.v2x * lane;
      toDi = pick.L.di; toDir = pick.dir2; toS = pick.sEntry;
      vx = pick.v2x; vy = pick.v2y;
      y1 = pick.d2.y + 0.02;
    } else {
      // hairpin on the same road: exit right of the NEW heading (= -u side)
      toDi = c.di; toDir = -c.dir;
      toS = flag === 1 ? d.path.len - 0.6 : 0.6;
      posAt(d.path, toS, 0, _P);
      p1x = _P.x - uy * lane; p1y = _P.y + ux * lane;
      vx = -ux; vy = -uy;
      y1 = y0;
    }

    // cubic Bézier P0 -> P1 with tangents u (in) / v (out); sample to a path
    const dist = Math.hypot(p1x - p0x, p1y - p0y);
    let k;
    if (dist < 12) k = Math.max(5, dist * 0.6); // hairpin-like: wide loop
    else k = Math.min(Math.max(dist * 0.4, 2), 8);
    const c1x = p0x + ux * k, c1y = p0y + uy * k;
    const c2x = p1x - vx * k, c2y = p1y - vy * k;
    const raw = [[p0x, p0y]];
    const NST = 16;
    for (let i = 1; i < NST; i++) {
      const t = i / NST, mt = 1 - t;
      const a = mt * mt * mt, b = 3 * mt * mt * t, cc = 3 * mt * t * t, e = t * t * t;
      raw.push([a * p0x + b * c1x + cc * c2x + e * p1x,
                a * p0y + b * c1y + cc * c2y + e * p1y]);
    }
    raw.push([p1x, p1y]);
    const tp = makePath(resamplePoly(raw, 0.5));
    const angDeg = pick ? pick.ang * 180 / Math.PI : 180;
    c.turn = {
      path: tp, seg: 0, s: 0,
      v: angDeg > 100 ? TURN_V_SHARP : TURN_V,
      toDi, toDir, toS, y0, y1,
    };
  }

  function updateCarTurn(c, dt) {
    const t = c.turn;
    t.s += t.v * dt;
    if (t.s >= t.path.len) {
      // done: join the new road (or the same road, opposite direction)
      const old = roadCars[c.di];
      const oi = old.indexOf(c);
      if (oi >= 0) old.splice(oi, 1);
      c.di = t.toDi; c.dir = t.toDir; c.s = t.toS;
      c.seg = 0; c.turn = null;
      roadCars[c.di].push(c);
    }
  }

  function updateCars(dt) {
    for (let i = 0; i < nCars; i++) {
      const c = cars[i];
      if (c.parked) continue;
      if (c.turn) {
        updateCarTurn(c, dt);
      } else {
        const d = driv[c.di];
        // slow down approaching an endpoint (every endpoint = a turn)
        const distEnd = c.dir === 1 ? d.path.len - c.s : c.s;
        const slow = distEnd < TURN_SLOW_R
          ? 0.45 + 0.55 * Math.max(distEnd, 0) / TURN_SLOW_R : 1;
        c.s += c.dir * c.speed * slow * dt;
        if (c.s >= d.path.len) startCarTurn(c, 1);
        else if (c.s <= 0) startCarTurn(c, 0);
      }
      writeCarMatrix(i, c);
    }
    carsMesh.instanceMatrix.needsUpdate = true;
    carHeadMesh.instanceMatrix.needsUpdate = true;
    carTailMesh.instanceMatrix.needsUpdate = true;
    if (beamMesh) beamMesh.instanceMatrix.needsUpdate = true;
  }

  // -------------------------------------------------------------- people

  // drivable-only segments, for "is this footway inside a carriageway?" checks
  const dSegAX = [], dSegAY = [], dSegBX = [], dSegBY = [], dSegHW = [];
  for (const d of driv) {
    const r = allRoads[d.roadIdx];
    const pts = r.pts || [];
    const hw = Math.max(r.w || 4, 3) / 2;
    for (let i = 1; i < pts.length; i++) {
      dSegAX.push(pts[i - 1][0]); dSegAY.push(pts[i - 1][1]);
      dSegBX.push(pts[i][0]); dSegBY.push(pts[i][1]);
      dSegHW.push(hw);
    }
  }
  function insideCarriageway(x, y, margin) {
    for (let i = 0; i < dSegAX.length; i++) {
      const ax = dSegAX[i], ay = dSegAY[i];
      const dx = dSegBX[i] - ax, dy = dSegBY[i] - ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 > 1e-12 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const qx = ax + dx * t - x, qy = ay + dy * t - y;
      const lim = dSegHW[i] + margin;
      if (qx * qx + qy * qy < lim * lim) return true;
    }
    return false;
  }

  const people = [];
  // sidewalk polylines — only footways that are NOT inside a carriageway
  // (people must stay on pavements, never on the road)
  const walkPaths = [];
  allRoads.forEach((r, ri) => {
    if (!r.pts || r.pts.length < 2) return;
    if (!SIDEWALK.has(r.kind)) return;
    const path = makePath(r.pts);
    if (path.len < 12) return;
    // sample the polyline; if most of it lies inside a drivable carriageway,
    // it is a footway painted over the road, not a pavement
    let inside = 0;
    const nS = 7;
    for (let k = 0; k < nS; k++) {
      const s = (k + 0.5) / nS * path.len;
      posAt(path, s, 0, _P);
      if (insideCarriageway(_P.x, _P.y, 0.4)) inside++;
    }
    if (inside >= 2) return;
    walkPaths.push({ roadIdx: ri, path, w: Math.max(r.w || 2, 1.6), y: ribbonY[ri], top: ribbonY[ri] });
  });
  // edges of wider streets: people walk here, on a pavement strip
  const edgePaths = [];
  allRoads.forEach((r, ri) => {
    if (!r.pts || r.pts.length < 2) return;
    if (!isDrivable(r.kind)) return;
    const w = r.w || 4;
    if (w < 7) return;
    const path = makePath(r.pts);
    if (path.len < 40) return;
    edgePaths.push({
      roadIdx: ri, path, w, y: ribbonY[ri],
      top: ribbonY[ri] + PAVE_H, // pavement strip surface
      id: String(r.id != null ? r.id : ri),
    });
  });
  // streets with pavement tree rows (also get a pavement strip, so the rows
  // of trees stand on the pavement like in a green city)
  const treeRoads = [];
  allRoads.forEach((r, ri) => {
    if (!r.pts || r.pts.length < 2) return;
    if (!TREE_ROAD_KINDS.has(r.kind)) return;
    const path = makePath(r.pts);
    if (path.len < 50) return;
    treeRoads.push({ roadIdx: ri, path, w: Math.max(r.w || 4, 4), y: ribbonY[ri], id: String(r.id != null ? r.id : ri) });
  });
  // every street that has people or a tree row gets a visible pavement strip
  const pavementRoads = [];
  {
    const seen = new Set();
    for (const ep of edgePaths.concat(treeRoads)) {
      if (seen.has(ep.roadIdx)) continue;
      seen.add(ep.roadIdx);
      pavementRoads.push(ep);
    }
  }

  // spread `target` walkers over `items`, proportional to length, capped
  function distribute(target, items, capOf) {
    const n = items.length;
    const out = new Int32Array(n);
    if (!n) return out;
    let total = 0;
    for (const it of items) total += it.path.len;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      out[i] = Math.min(capOf(items[i]), Math.floor(target * items[i].path.len / Math.max(total, 1)));
      sum += out[i];
    }
    let i = 0, guard = 0;
    while (sum < target && guard < n * 512) {
      const j = i % n;
      if (out[j] < capOf(items[j])) { out[j]++; sum++; }
      i++; guard++;
    }
    return out;
  }

  {
    const counts = distribute(
      Math.round(personTarget * 0.48), walkPaths,
      (p) => Math.max(1, Math.floor(p.path.len / 12)));
    for (let i = 0; i < walkPaths.length; i++) {
      const wp = walkPaths[i];
      const n = counts[i];
      if (!n) continue;
      const spacing = wp.path.len / n;
      for (let k = 0; k < n; k++) {
        let s = (k + 0.5) * spacing + (rng() - 0.5) * spacing * 0.5;
        s = Math.min(Math.max(s, 1), wp.path.len - 1);
        let off = (rng() - 0.5) * 2 * Math.max(wp.w / 2 - 0.7, 0.2);
        // keep spawns off other carriageways: nudge along the path, else drop
        let ok = false;
        for (let tries = 0; tries < 8 && !ok; tries++) {
          if (tries > 0) {
            s = 1 + rng() * (wp.path.len - 2);
            off = (rng() - 0.5) * 2 * Math.max(wp.w / 2 - 0.7, 0.2);
          }
          const seg = posAt(wp.path, s, 0, _P);
          const dx = wp.path.segDX[seg], dy = wp.path.segDY[seg];
          if (!insideExtendedCarriageway(_P.x + dy * off, _P.y - dx * off, wp.roadIdx)) ok = true;
        }
        if (!ok) continue;
        people.push({
          roadIdx: wp.roadIdx,
          path: wp.path, y: wp.y + 0.02, s, seg: 0,
          dir: rng() < 0.5 ? 1 : -1,
          speed: 1.0 + rng() * 0.7,
          off,
          phase: rng() * Math.PI * 2,
          bobF: 4.5 + rng() * 2.5,
        });
      }
    }
  }
  {
    // Walkers on the pavement strips of the wider streets: density-based
    // (about one every 22 m of kerb, so streets never look empty), spread
    // over BOTH sides of the street and across the pavement width.
    for (const ep of edgePaths) {
      const n = Math.max(3, Math.min(30, Math.round(ep.path.len / 22)));
      const spacing = ep.path.len / n;
      for (let k = 0; k < n; k++) {
        let s = (k + 0.5) * spacing + (rng() - 0.5) * spacing * 0.6;
        s = Math.min(Math.max(s, 1), ep.path.len - 1);
        const side = k % 2 === 0 ? 1 : -1;
        // on the pavement, fully outside the carriageway: >= w/2 + 1.5 m
        // from the centre line, anywhere within the 2.9 m pavement strip
        let off = side * (ep.w / 2 + WALKER_KERB - 0.1 + rng() * 1.3);
        // keep spawns off other carriageways: nudge along the path, else drop
        let ok = false;
        for (let tries = 0; tries < 8 && !ok; tries++) {
          if (tries > 0) {
            s = 1 + rng() * (ep.path.len - 2);
            off = side * (ep.w / 2 + WALKER_KERB - 0.1 + rng() * 1.3);
          }
          const seg = posAt(ep.path, s, 0, _P);
          const dx = ep.path.segDX[seg], dy = ep.path.segDY[seg];
          if (!insideExtendedCarriageway(_P.x + dy * off, _P.y - dx * off, ep.roadIdx)) ok = true;
        }
        if (!ok) continue;
        people.push({
          roadIdx: ep.roadIdx,
          path: ep.path, y: ep.y + PAVE_H + 0.01, s, seg: 0,
          dir: rng() < 0.5 ? 1 : -1,
          speed: 1.0 + rng() * 0.7,
          off,
          phase: rng() * Math.PI * 2,
          bobF: 4.5 + rng() * 2.5,
        });
      }
    }
  }
  {
    // People waiting at/near the stops: they stand on the pavement between
    // the kerb and the shelter, shifting in place. Without them the stops
    // (and any street-level view of them) feel empty.
    let left = Math.max(0, personTarget
      - Math.round(personTarget * 0.48)
      - Math.round(personTarget * 0.32));
    const seen = new Set();
    const allPaths = walkPaths.concat(edgePaths);
    const rawStops = (data.stops || []).filter((s) => s && s.p && s.p.length === 2);
    for (const s of rawStops) {
      if (left <= 0) break;
      const key = Math.round(s.p[0] / 6) + ':' + Math.round(s.p[1] / 6);
      if (seen.has(key)) continue;
      seen.add(key);
      // nearest path within 30 m, plus the stop's projection onto it
      let best = null, bestD = 900;
      for (const item of allPaths) {
      const pth = item.path;
        for (let i = 0; i < pth.n - 1; i++) {
          const ax = pth.px[i], ay = pth.py[i];
          const dx = pth.px[i + 1] - ax, dy = pth.py[i + 1] - ay;
          const L2 = dx * dx + dy * dy;
          let t = L2 > 1e-12 ? ((s.p[0] - ax) * dx + (s.p[1] - ay) * dy) / L2 : 0;
          t = Math.max(0, Math.min(1, t));
          const qx = ax + dx * t - s.p[0], qy = ay + dy * t - s.p[1];
          const d2 = qx * qx + qy * qy;
          if (d2 < bestD) {
            bestD = d2;
            best = { item, s: pth.cum[i] + Math.sqrt(L2) * t };
          }
        }
      }
      if (!best) continue;
      const pth = best.item.path;
      // side of the street where the shelter goes (scene right of the road
      // direction, same convention as the shelter placement)
      const nr = nearestRoad(s.p[0], s.p[1], 40);
      const seg = nr ? segAt(pth, best.s, 0) : 0;
      const sgn = nr ? Math.sign(nr.dx * pth.segDX[seg] + nr.dy * pth.segDY[seg]) || 1 : 1;
      const n = Math.min(2, left);
      left -= n;
      for (let k = 0; k < n; k++) {
        const sBase = Math.min(Math.max(best.s + (k - (n - 1) / 2) * 2.2, 0.5), pth.len - 0.5);
        const off = sgn * ((best.item.w || 2) / 2 + 1.9); // pavement, in front of the shelter
        // keep spawns off other carriageways: nudge along the path, else drop
        let s0 = sBase, ok = false;
        for (let tries = 0; tries < 6 && !ok; tries++) {
          if (tries > 0) s0 = Math.min(Math.max(sBase + (rng() - 0.5) * 6, 0.5), pth.len - 0.5);
          const seg = posAt(pth, s0, 0, _P);
          const dx = pth.segDX[seg], dy = pth.segDY[seg];
          const own = best.item.roadIdx != null ? best.item.roadIdx : -1;
          if (!insideExtendedCarriageway(_P.x + dy * off, _P.y - dx * off, own)) ok = true;
        }
        if (!ok) continue;
        people.push({
          roadIdx: best.item.roadIdx != null ? best.item.roadIdx : -1,
          path: pth, y: best.item.top + 0.02, s: s0, s0, seg: 0,
          dir: rng() < 0.5 ? 1 : -1,
          speed: 0,
          off,
          wait: true,
          phase: rng() * Math.PI * 2,
          bobF: 1.0 + rng() * 0.8,
        });
      }
    }
  }

  const nPeople = people.length;
  const bodyMesh = makeInstanced(buildPersonBodyGeometry(THREE), personMat, nPeople, 'traffic-people-body', true);
  const headMesh = makeInstanced(buildPersonHeadGeometry(THREE), personMat, nPeople, 'traffic-people-head', true);
  bodyMesh.castShadow = true;
  headMesh.castShadow = true;
  for (let i = 0; i < nPeople; i++) {
    _col.set(SHIRT_COLORS[(rng() * SHIRT_COLORS.length) | 0]);
    bodyMesh.setColorAt(i, _col);
    _col.set(SKIN_COLORS[(rng() * SKIN_COLORS.length) | 0]);
    headMesh.setColorAt(i, _col);
  }
  if (bodyMesh.instanceColor) bodyMesh.instanceColor.needsUpdate = true;
  if (headMesh.instanceColor) headMesh.instanceColor.needsUpdate = true;

  let simTime = 0;
  function updatePeople(dt) {
    for (let i = 0; i < nPeople; i++) {
      const p = people[i];
      if (p.wait) {
        // stand roughly in place, swaying a little
        p.s = p.s0 + Math.sin(simTime * p.bobF + p.phase) * 0.4;
      } else {
        p.s += p.dir * p.speed * dt;
        if (p.s >= p.path.len - 0.3) { p.s = p.path.len - 0.3; p.dir = -1; }
        else if (p.s <= 0.3) { p.s = 0.3; p.dir = 1; }
      }
      const seg = posAt(p.path, p.s, p.seg, _P);
      p.seg = seg;
      const dx = p.path.segDX[seg], dy = p.path.segDY[seg];
      // fixed side of the street: the offset uses the segment direction only
      const rx = dy * p.off, ry = -dx * p.off;
      const yaw = Math.atan2(dx * p.dir, -dy * p.dir);
      const bob = 0.045 * Math.abs(Math.sin(simTime * p.bobF + p.phase));
      _m.makeRotationY(yaw);
      _m.setPosition(_P.x + rx, p.y + bob, -(_P.y + ry));
      bodyMesh.setMatrixAt(i, _m);
      headMesh.setMatrixAt(i, _m);
    }
    bodyMesh.instanceMatrix.needsUpdate = true;
    headMesh.instanceMatrix.needsUpdate = true;
  }

  // -------------------------------------------------------------- pavements

  // Visible pavement strips along the streets that have people (or a tree
  // row): light-grey ribbons, slightly raised above the carriageway with a
  // kerb on both edges, so it is obvious where pedestrians walk.
  {
    const pos = [];
    const col = [];
    function pushTri(a, b, c, color) {
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      col.push(color.r, color.g, color.b, color.r, color.g, color.b,
        color.r, color.g, color.b);
    }
    function pushQuad(a, b, c, d, color) {
      pushTri(a, b, c, color);
      pushTri(a, c, d, color);
    }

    const PAVE_STEP = 1.2; // m, resample step (trim resolution)
    const PAVE_RC = 1.2;   // m, chamfer pull-back for rounded corners
    for (const ep of pavementRoads) {
      const path = ep.path;
      // resample the centre line so the trim zones get a fine resolution
      const pts = resamplePath(path, PAVE_STEP);
      const n = pts.length;
      if (n < 2) continue;
      // per-sample directions (central difference, smoothed across kinks)
      const dirs = new Array(n);
      for (let i = 0; i < n; i++) {
        let dx, dy;
        if (i === 0) { dx = pts[1][0] - pts[0][0]; dy = pts[1][1] - pts[0][1]; }
        else if (i === n - 1) { dx = pts[n - 1][0] - pts[n - 2][0]; dy = pts[n - 1][1] - pts[n - 2][1]; }
        else { dx = pts[i + 1][0] - pts[i - 1][0]; dy = pts[i + 1][1] - pts[i - 1][1]; }
        const L = Math.hypot(dx, dy);
        if (L < 1e-9) { const pv = dirs[i - 1] || [1, 0]; dx = pv[0]; dy = pv[1]; }
        else { dx /= L; dy /= L; }
        dirs[i] = [dx, dy];
      }
      const base = new THREE.Color('#c7c8c3')
        .multiplyScalar(0.96 + 0.08 * hash01(ep.id));
      const kerb = base.clone().multiplyScalar(0.88);
      const topY = ep.y + PAVE_H;
      const lowY = ep.y + 0.004;
      const o0 = ep.w / 2 + PAVE_INNER;
      const o1 = o0 + PAVE_W;
      for (const sideSign of [1, -1]) {
        // trim decision per sample: any strip point (inner edge, mid, outer
        // edge) inside ANOTHER carriageway (a crossing, not a parallel/median
        // road) removes the sample
        const trimmed = new Array(n);
        for (let i = 0; i < n; i++) {
          const dx = dirs[i][0], dy = dirs[i][1];
          const px = pts[i][0], py = pts[i][1];
          const nx = dy * sideSign, ny = -dx * sideSign; // normal towards this side
          let tr = false;
          for (const o of [o0, (o0 + o1) / 2, o1]) {
            if (insideExtendedCarriageway(px + nx * o, py + ny * o, ep.roadIdx, dx, dy)) {
              tr = true; break;
            }
          }
          trimmed[i] = tr;
        }
        const inner = [], outer = [];
        for (let i = 0; i < n; i++) {
          const dx = dirs[i][0], dy = dirs[i][1];
          const px = pts[i][0], py = pts[i][1];
          // scene right of the heading = (dy, -dx); world Z = -sceneY
          inner.push([px + dy * sideSign * o0, topY, -(py - dx * sideSign * o0)]);
          outer.push([px + dy * sideSign * o1, topY, -(py - dx * sideSign * o1)]);
        }
        // rounded corners: at each end of a trimmed run the outer corner is
        // pulled back along the travel direction, chamfering the opening
        for (let p = 0; p < n;) {
          if (!trimmed[p]) { p++; continue; }
          let q = p;
          while (q + 1 < n && trimmed[q + 1]) q++;
          if (p >= 1) {
            outer[p - 1][0] += dirs[p - 1][0] * PAVE_RC;
            outer[p - 1][2] -= dirs[p - 1][1] * PAVE_RC;
          }
          if (q + 1 < n) {
            outer[q + 1][0] -= dirs[q + 1][0] * PAVE_RC;
            outer[q + 1][2] += dirs[q + 1][1] * PAVE_RC;
          }
          p = q + 1;
        }
        // audit: kept strips that still sit on ANOTHER road's carriageway as
        // a CROSSING (same angle-gated rule as the trim above: parallel/median
        // overlaps are left alone on purpose and not reported)
        for (let i = 0; i < n; i++) {
          if (trimmed[i]) continue;
          const dx = dirs[i][0], dy = dirs[i][1];
          const px = pts[i][0], py = pts[i][1];
          const nx = dy * sideSign, ny = -dx * sideSign;
          for (const o of [o0, (o0 + o1) / 2, o1]) {
            if (insideExtendedCarriageway(px + nx * o, py + ny * o, ep.roadIdx, dx, dy)) {
              pavParallel++; break;
            }
          }
        }
        // quads only between consecutive untrimmed samples; kerb skirts
        // follow the same (chamfered) vertices
        for (let i = 0; i < n - 1; i++) {
          if (trimmed[i] || trimmed[i + 1]) continue;
          pushQuad(inner[i], outer[i], outer[i + 1], inner[i + 1], base);
          // outer kerb skirt (towards the garden/buildings)
          pushQuad(outer[i], outer[i + 1],
            [outer[i + 1][0], lowY, outer[i + 1][2]],
            [outer[i][0], lowY, outer[i][2]], kerb);
          // inner kerb skirt (facing the carriageway)
          pushQuad(inner[i], inner[i + 1],
            [inner[i + 1][0], lowY, inner[i + 1][2]],
            [inner[i][0], lowY, inner[i][2]], kerb);
        }
      }
    }

    if (pos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.computeVertexNormals();
      const mat = new THREE.MeshLambertMaterial({
        vertexColors: true, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = 'traffic-pavements';
      mesh.receiveShadow = true;
      group.add(mesh);
      disposables.push(g, mat);
    }
  }

  // -------------------------------------------------------------- transit + wires

  let transit = (data.transit || []).filter(
    (t) => t && (t.mode === 'trolleybus' || t.mode === 'tram') && t.pts && t.pts.length >= 2);
  let wiresData = (data.wires || []).filter((w) => w && w.pts && w.pts.length >= 2);
  let stopsData = (data.stops || []).filter((s) => s && s.p && s.p.length === 2);

  if (!transit.length && fakeTransit) {
    // Fake one trolleybus route (+ wires) along the primary road with the
    // most points, so the scene has street life before real transit data.
    let best = null, bestN = 0;
    allRoads.forEach((r) => {
      if (!r.pts || r.pts.length < 2) return;
      const n = r.kind === 'primary' ? r.pts.length + 1000
        : (isDrivable(r.kind) ? r.pts.length : 0);
      if (n > bestN) { bestN = n; best = r; }
    });
    if (best) {
      transit = [{ id: 'fake-trolleybus', mode: 'trolleybus', ref: '', name: best.name || '', pts: best.pts }];
      wiresData = [];
      // a couple of fake stops so "pause at stops" is visible too
      const pts = best.pts;
      const len = pathLength(pts);
      stopsData = stopsData.concat([0.3, 0.7].map((f) => {
        const target = len * f;
        let acc = 0;
        for (let i = 1; i < pts.length; i++) {
          const L = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
          if (acc + L >= target) {
            const t = L > 1e-9 ? (target - acc) / L : 0;
            return {
              mode: 'trolleybus', name: 'Stop',
              p: [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t,
                  pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t],
            };
          }
          acc += L;
        }
        return { mode: 'trolleybus', name: 'Stop', p: pts[pts.length - 1] };
      }));
    }
  }
  // Wire sources: the route of every trolleybus/tram line (deduped by
  // mode:ref, since each line appears once per direction) plus the raw
  // `wires` fragments that do not already sit on a route corridor (those
  // would z-fight with the route wires). Trolleybus routes get a pair of
  // contact wires; tram tracks get a single contact wire on the centre line.
  const wireSources = [];
  {
    const seen = new Set();
    const routePolys = [];
    for (const t of transit) {
      const key = t.mode + ':' + (t.ref || '');
      if (seen.has(key)) continue;
      seen.add(key);
      routePolys.push(t.pts);
      wireSources.push({ pts: t.pts, pair: t.mode === 'trolleybus' });
    }
    const onRoute = (pts) => {
      const mid = pts[(pts.length / 2) | 0];
      for (const poly of routePolys) {
        for (let i = 1; i < poly.length; i++) {
          const ax = poly[i - 1][0], ay = poly[i - 1][1];
          const dx = poly[i][0] - ax, dy = poly[i][1] - ay;
          const L2 = dx * dx + dy * dy;
          let u = L2 > 1e-12 ? ((mid[0] - ax) * dx + (mid[1] - ay) * dy) / L2 : 0;
          u = Math.max(0, Math.min(1, u));
          const qx = ax + dx * u - mid[0], qy = ay + dy * u - mid[1];
          if (qx * qx + qy * qy < 16) return true; // within 4 m of the route
        }
      }
      return false;
    };
    for (const w of wiresData) {
      if (!onRoute(w.pts)) wireSources.push({ pts: w.pts, pair: true });
    }
  }

  // per-vertex base elevation of a polyline: ribbon Y of the nearest road
  function vertexYs(pts) {
    const ys = new Float64Array(pts.length);
    let last = ROAD_BASE_Y;
    for (let i = 0; i < pts.length; i++) {
      const nr = nearestRoad(pts[i][0], pts[i][1], 40);
      if (nr) last = nr.y;
      ys[i] = last;
    }
    return ys;
  }

  // routes with vehicles
  const routes = [];
  for (const t of transit) {
    const path = makePath(t.pts);
    if (path.len < 100) continue;
    const route = {
      mode: t.mode, path, baseYs: vertexYs(t.pts),
      speed: t.mode === 'tram' ? 8 : 9.5,
      stops: [],
    };
    // right-hand lane offset per vertex: trolleybuses drive on their own side
    // of the road, one lane right of the centre line (w/4, clamped); trams
    // stay on the centre (track) line.
    route.laneOffs = new Float64Array(t.pts.length);
    if (t.mode !== 'tram') {
      for (let i = 0; i < t.pts.length; i++) {
        const nr = nearestRoad(t.pts[i][0], t.pts[i][1], 40);
        route.laneOffs[i] = Math.min(Math.max((nr ? nr.w : 8) / 4, 1.8), 4.0);
      }
    }
    // stops belonging to this route (same mode, close to the polyline)
    for (const s of stopsData) {
      if (s.mode && s.mode !== t.mode) continue;
      let bestS = 0, bestD = 30 * 30;
      for (let i = 0; i < path.n - 1; i++) {
        const ax = path.px[i], ay = path.py[i];
        const dx = path.px[i + 1] - ax, dy = path.py[i + 1] - ay;
        const L2 = dx * dx + dy * dy;
        let u = L2 > 1e-12 ? ((s.p[0] - ax) * dx + (s.p[1] - ay) * dy) / L2 : 0;
        if (u < 0) u = 0; else if (u > 1) u = 1;
        const qx = ax + dx * u - s.p[0], qy = ay + dy * u - s.p[1];
        const d2 = qx * qx + qy * qy;
        if (d2 < bestD) { bestD = d2; bestS = path.cum[i] + Math.sqrt(L2) * u; }
      }
      if (bestD <= 30 * 30) route.stops.push(bestS);
    }
    routes.push(route);
  }

  const buses = [];
  for (const r of routes) {
    // ~one vehicle per 300 m of route in EACH direction, each on its own side
    // of the road (right-hand traffic)
    const perDir = Math.max(1, Math.round(r.path.len / 300));
    for (const dir of [1, -1]) {
      for (let k = 0; k < perDir; k++) {
        buses.push({
          route: r,
          s: (k + 0.5) / perDir * r.path.len,
          dir,
          speed: r.speed * (0.9 + rng() * 0.2),
          seg: 0, dwell: 0,
          served: new Float64Array(r.stops.length).fill(-99),
          color: r.mode === 'tram'
            ? TRAM_COLORS[(rng() * TRAM_COLORS.length) | 0]
            : TROLLEY_STRIPES[(rng() * TROLLEY_STRIPES.length) | 0],
        });
      }
    }
  }
  const nBuses = buses.length;
  const nTrol = buses.filter((b) => b.route.mode === 'trolleybus').length;
  const nTram = nBuses - nTrol;
  // confirm the transit/wire data actually reached this module
  console.log('[traffic] transit entries: ' + (data.transit || []).length +
    ' -> routes: ' + routes.length +
    ' | wire fragments: ' + (data.wires || []).length +
    ' -> wire sources: ' + wireSources.length +
    ' | vehicles: ' + nBuses + ' (trolleybus ' + nTrol + ', tram ' + nTram + ')' +
    ' | people: ' + nPeople + ', cars: ' + nCars);
  // trolleybuses and trams need different roof gear (2 poles vs pantograph),
  // so they live in separate instanced meshes sharing the same material.
  // Trolleybuses additionally get a per-vehicle coloured stripe and a lit
  // route display ("86") on the front.
  const trolMesh = makeInstanced(buildBusGeometry(THREE, false), busMat,
    nTrol, 'traffic-trolleybuses', true);
  const stripeMesh = makeInstanced(buildBusStripeGeometry(THREE), busMat,
    nTrol, 'traffic-trolleybus-stripes', true);
  const routeTex = makeRouteTexture(THREE, '86');
  const displayMat = new THREE.MeshBasicMaterial({ map: routeTex, toneMapped: false });
  const displayMesh = makeInstanced(buildRouteDisplayGeometry(THREE), displayMat,
    nTrol, 'traffic-trolleybus-displays', true);
  disposables.push(routeTex);
  const tramMesh = makeInstanced(buildBusGeometry(THREE, true), busMat,
    nTram, 'traffic-trams', true);
  trolMesh.castShadow = true;
  trolMesh.receiveShadow = true;
  stripeMesh.castShadow = true;
  tramMesh.castShadow = true;
  tramMesh.receiveShadow = true;
  {
    let ti = 0, mi = 0;
    for (const b of buses) {
      if (b.route.mode === 'tram') { b.mesh = tramMesh; b.mi = mi++; }
      else { b.mesh = trolMesh; b.mi = ti++; }
      _col.set(b.color);
      if (b.route.mode === 'tram') b.mesh.setColorAt(b.mi, _col); // colourful body
      else stripeMesh.setColorAt(b.mi, _col);                     // light body + colour stripe
    }
  }
  if (stripeMesh.instanceColor) stripeMesh.instanceColor.needsUpdate = true;
  if (tramMesh.instanceColor) tramMesh.instanceColor.needsUpdate = true;

  // ------------------------------------------------- night vehicle lights
  // (1) headlight beam pools: one instanced additive quad per moving
  //     vehicle — cars first (instance li = carLightIdx), then buses
  //     (li = nLightCars + bus index). Rewritten every frame by
  //     writeCarMatrix / updateBuses with the vehicle's yaw.
  // (2) head/tail light bars for trolleybuses/trams (cars already have
  //     carHeadMesh/carTailMesh): white front + red rear, one merged
  //     geometry sharing the vehicle matrix.
  {
    const beamGeom = new THREE.PlaneGeometry(1, 1);
    beamGeom.rotateX(-Math.PI / 2);
    beamGeom.translate(0, 0, 0.5); // origin at the vehicle, extends +Z
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const c2 = cv.getContext('2d');
    // brightest at the vehicle end (canvas top = uv v=1 = quad z=0),
    // fading forward and to the sides
    const grad = c2.createRadialGradient(64, 12, 4, 64, 12, 112);
    grad.addColorStop(0.00, 'rgba(255, 243, 208, 0.55)');
    grad.addColorStop(0.30, 'rgba(255, 228, 172, 0.24)');
    grad.addColorStop(0.62, 'rgba(255, 214, 154, 0.07)');
    grad.addColorStop(1.00, 'rgba(255, 204, 142, 0)');
    c2.fillStyle = grad;
    c2.fillRect(0, 0, 128, 128);
    const beamTex = new THREE.CanvasTexture(cv);
    beamTex.colorSpace = THREE.SRGBColorSpace;
    const beamMat = new THREE.MeshBasicMaterial({
      map: beamTex, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false,
    });
    beamMesh = makeInstanced(beamGeom, beamMat, nLightCars + nBuses,
      'traffic-headlight-beams', true);
    beamMesh.renderOrder = 2;
    beamMesh.visible = night;

    const vlGeom = mergeParts([
      partBox(THREE, 1.90, 0.14, 0.10, 0, 0.62, BUS_LEN / 2 + 0.06, '#fff3d2'),
      partBox(THREE, 2.00, 0.13, 0.10, 0, 0.66, -BUS_LEN / 2 - 0.06, '#ff4828'),
    ]);
    busLightMesh = makeInstanced(vlGeom,
      new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
      nBuses, 'traffic-bus-lights', true);
    busLightMesh.visible = night;

    // start collapsed: instances are written on the first update() frame
    _bm.makeScale(1e-4, 1e-4, 1e-4);
    for (let i = 0; i < beamMesh.count; i++) beamMesh.setMatrixAt(i, _bm);
    beamMesh.instanceMatrix.needsUpdate = true;
    _m.makeScale(1e-4, 1e-4, 1e-4);
    for (let i = 0; i < nBuses; i++) busLightMesh.setMatrixAt(i, _m);
    busLightMesh.instanceMatrix.needsUpdate = true;
  }

  // building bbox cache + point test, for the U-turn arc obstacle check
  let bldBoxes = null;
  function getBldBoxes() {
    if (bldBoxes) return bldBoxes;
    bldBoxes = [];
    for (const b of (data.buildings || [])) {
      if (!b || !Array.isArray(b.ring) || b.ring.length < 3) continue;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of b.ring) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
      bldBoxes.push({ ring: b.ring, minX, minY, maxX, maxY });
    }
    return bldBoxes;
  }
  function arcBlocked(x, y) {
    for (const b of getBldBoxes()) {
      if (x < b.minX - 1 || x > b.maxX + 1 ||
          y < b.minY - 1 || y > b.maxY + 1) continue;
      if (pointInRing(x, y, b.ring)) return true;
    }
    return false;
  }

  // route end reached: start a smooth semicircular U-turn (no instant flip,
  // no reversing in place). The bus swings to the LEFT of its heading (-n),
  // which is its right after the reversal -> correct lane for right-hand
  // traffic. After the swing a short "settle" phase blends the arc end back
  // onto the polyline lane.
  const BUS_TURN_V = 3.5;    // m/s along the U-turn arc
  const BUS_SETTLE_D = 10;   // m over which the settle blend converges

  function startBusSwing(b, flag) {
    const r = b.route;
    const n = r.path.n;
    const ex = flag === 1 ? r.path.px[n - 1] : r.path.px[0];
    const ey = flag === 1 ? r.path.py[n - 1] : r.path.py[0];
    let tdx, tdy, lat0, wy;
    if (flag === 1) {
      tdx = r.path.segDX[n - 2]; tdy = r.path.segDY[n - 2];
      lat0 = r.laneOffs[n - 1]; wy = r.baseYs[n - 1];
    } else {
      tdx = -r.path.segDX[0]; tdy = -r.path.segDY[0];
      lat0 = r.laneOffs[0]; wy = r.baseYs[0];
    }
    const ux = tdx * b.dir, uy = tdy * b.dir; // travel direction at the end
    // swing side: LEFT of the heading (-right-of-u), so after the 180 deg
    // flip the bus sits on its right-hand lane
    const swx = -uy, swy = ux;
    // start = current rendered position (centre line + lane offset right)
    const p0x = ex + uy * lat0, p0y = ey - ux * lat0;
    let R = Math.min(Math.max(lat0 + 3.2, 4.5), 8.5);
    for (let shrink = 0; shrink < 3; shrink++) {
      let blocked = false;
      for (let si = 1; si <= 10; si++) {
        const phi = si / 10 * Math.PI;
        const ax = p0x + R * swx * (1 - Math.cos(phi)) + R * ux * Math.sin(phi);
        const ay = p0y + R * swy * (1 - Math.cos(phi)) + R * uy * Math.sin(phi);
        if (arcBlocked(ax, ay)) { blocked = true; break; }
      }
      if (!blocked) break;
      R = Math.max(3.5, R * 0.7);
    }
    b.s = flag === 1 ? r.path.len : 0;
    b.swing = {
      phi: 0, R, p0x, p0y, ux, uy, swx, swy, lat0, wy,
      sResume: flag === 1 ? r.path.len - 0.5 : 0.5,
      newDir: -b.dir,
    };
  }

  function updateBusSwing(b, dt) {
    const sw = b.swing;
    sw.phi += (BUS_TURN_V / sw.R) * dt;
    if (sw.phi >= Math.PI) {
      // arc done: flip direction, resume the polyline, start the settle blend
      const p1x = sw.p0x + 2 * sw.R * sw.swx;
      const p1y = sw.p0y + 2 * sw.R * sw.swy;
      b.dir = sw.newDir;
      b.s = sw.sResume;
      b.seg = 0;
      b.settle = {
        traveled: 0, px: p1x, py: p1y, y: sw.wy,
        hx: -sw.ux, hy: -sw.uy, // heading at the arc end = -u
      };
      b.swing = null;
      return;
    }
  }

  function updateBuses(dt) {
    for (let i = 0; i < nBuses; i++) {
      const b = buses[i];
      const r = b.route;
      if (b.dwell > 0) {
        b.dwell -= dt;
      } else if (b.swing) {
        updateBusSwing(b, dt);
      } else if (b.settle) {
        // settle: blend from the arc end onto the polyline lane
        const st = b.settle;
        st.traveled += b.speed * dt;
        b.s += b.dir * b.speed * dt;
        if (st.traveled >= BUS_SETTLE_D) {
          b.settle = null;
          b.s = Math.min(Math.max(b.s, 0.5), r.path.len - 0.5);
        }
      } else {
        b.s += b.dir * b.speed * dt;
        // pause briefly at stops
        for (let j = 0; j < r.stops.length; j++) {
          if (Math.abs(b.s - r.stops[j]) < 1.2 && simTime - b.served[j] > 25) {
            b.dwell = 2.5 + (j % 3);
            b.served[j] = simTime;
            break;
          }
        }
        if (b.s >= r.path.len) startBusSwing(b, 1);
        else if (b.s <= 0) startBusSwing(b, 0);
      }

      if (b.swing) {
        // render from the U-turn arc
        const sw = b.swing;
        const phi = Math.min(sw.phi, Math.PI);
        const cp = Math.cos(phi), sp = Math.sin(phi);
        const wx = sw.p0x + sw.R * sw.swx * (1 - cp) + sw.R * sw.ux * sp;
        const wy = sw.p0y + sw.R * sw.swy * (1 - cp) + sw.R * sw.uy * sp;
        let hx = sw.swx * sp + sw.ux * cp;
        let hy = sw.swy * sp + sw.uy * cp;
        const hl = Math.hypot(hx, hy) || 1;
        hx /= hl; hy /= hl;
        const syaw = Math.atan2(hx, -hy);
        _m.makeRotationY(syaw);
        _m.setPosition(wx, sw.wy + 0.02, -wy);
        b.mesh.setMatrixAt(b.mi, _m);
        if (r.mode !== 'tram') {
          stripeMesh.setMatrixAt(b.mi, _m);
          displayMesh.setMatrixAt(b.mi, _m);
        }
        if (busLightMesh) busLightMesh.setMatrixAt(i, _m);
        if (beamMesh) {
          _bm.makeRotationY(syaw);
          _bm.scale(_bv.set(BEAM_W_BUS, 1, BEAM_LEN_BUS));
          _bm.setPosition(
            wx + Math.sin(syaw) * 6.3, sw.wy + 0.16, -wy + Math.cos(syaw) * 6.3);
          beamMesh.setMatrixAt(nLightCars + i, _bm);
        }
        continue;
      }

      const seg = posAt(r.path, b.s, b.seg, _P);
      b.seg = seg;
      const dx = r.path.segDX[seg], dy = r.path.segDY[seg];
      let yaw = Math.atan2(dx * b.dir, -dy * b.dir);
      const yA = r.baseYs[seg], yB = r.baseYs[seg + 1];
      const wy = yA + (yB - yA) * _P.t;
      // right-hand lane: each direction rides on its own side of the centre
      const latA = r.laneOffs[seg], latB = r.laneOffs[seg + 1];
      const lat = (latA + (latB - latA) * _P.t) * b.dir;
      let rx = dy * lat, ry = -dx * lat;
      let px = _P.x + rx, py = _P.y + ry, pY = wy + 0.02;
      if (b.settle) {
        // blend arc end -> polyline state (position, heading, height)
        const st = b.settle;
        const f = Math.min(st.traveled / BUS_SETTLE_D, 1);
        const w = f * f * (3 - 2 * f); // smoothstep
        px = st.px + (px - st.px) * w;
        py = st.py + (py - st.py) * w;
        pY = st.y + 0.02 + (pY - (st.y + 0.02)) * w;
        let hx = st.hx + (dx * b.dir - st.hx) * w;
        let hy = st.hy + (dy * b.dir - st.hy) * w;
        const hl = Math.hypot(hx, hy) || 1;
        yaw = Math.atan2(hx / hl, -hy / hl);
      }
      _m.makeRotationY(yaw);
      _m.setPosition(px, pY, -py);
      b.mesh.setMatrixAt(b.mi, _m);
      if (r.mode !== 'tram') {
        // stripe + display follow the body
        stripeMesh.setMatrixAt(b.mi, _m);
        displayMesh.setMatrixAt(b.mi, _m);
      }
      if (busLightMesh) busLightMesh.setMatrixAt(i, _m);
      if (beamMesh) {
        _bm.makeRotationY(yaw);
        _bm.scale(_bv.set(BEAM_W_BUS, 1, BEAM_LEN_BUS));
        _bm.setPosition(
          px + Math.sin(yaw) * 6.3, pY + 0.14, -py + Math.cos(yaw) * 6.3);
        beamMesh.setMatrixAt(nLightCars + i, _bm);
      }
    }
    trolMesh.instanceMatrix.needsUpdate = true;
    tramMesh.instanceMatrix.needsUpdate = true;
    stripeMesh.instanceMatrix.needsUpdate = true;
    displayMesh.instanceMatrix.needsUpdate = true;
    if (busLightMesh) busLightMesh.instanceMatrix.needsUpdate = true;
    if (beamMesh) beamMesh.instanceMatrix.needsUpdate = true;
  }

  // --- overhead wires: thin smooth lines + support poles + span arms
  // Real contact wires are ~1.5 cm; at scene scale a swept tube reads as a
  // pipe. Wires are drawn as Line2 strands (screen-space px width) along a
  // resampled + Chaikin-smoothed polyline, so there are no sharp kinks where
  // the route turns near the poles.
  const wireLines = [];
  const poleXs = [], poleYs = [], poleZs = [], poleHs = [];
  const lampXs = [], lampYs = [], lampZs = [], lampGYs = [];
  const armX1 = [], armY1 = [], armZ1 = [], armX2 = [], armY2 = [], armZ2 = [];
  for (const src of wireSources) {
    const pts = chaikin(resamplePoly(src.pts, WIRE_RESAMPLE), 2);
    const n = pts.length;
    const baseYs = vertexYs(pts);
    const wireYs = new Float64Array(n);
    for (let i = 0; i < n; i++) wireYs[i] = baseYs[i] + wireH;

    // contact wires: for trolleybuses a two-wire pair over each direction's
    // lane, for trams a single wire on the centre line. `dirs` holds the
    // averaged directions (same as app.js buildRibbon) for the perpendicular
    const dirs = new Array(n);
    for (let i = 0; i < n; i++) {
      let dx, dy;
      if (i === 0) { dx = pts[1][0] - pts[0][0]; dy = pts[1][1] - pts[0][1]; }
      else if (i === n - 1) { dx = pts[i][0] - pts[i - 1][0]; dy = pts[i][1] - pts[i - 1][1]; }
      else { dx = pts[i + 1][0] - pts[i - 1][0]; dy = pts[i + 1][1] - pts[i - 1][1]; }
      const L = Math.hypot(dx, dy);
      if (L < 1e-9) { const pv = dirs[i - 1] || [1, 0]; dx = pv[0]; dy = pv[1]; }
      else { dx /= L; dy /= L; }
      dirs[i] = [dx, dy];
    }
    // trolleybus streets carry a two-wire pair over EACH direction's lane
    // (right-hand traffic): the pair centre sits one lane right/left of the
    // centre line (w/4 of the nearest road, clamped), the two wires of the
    // pair are +-WIRE_SEP apart around it. Trams get a single centre wire.
    const laneOffs = new Float64Array(n);
    if (src.pair) {
      for (let i = 0; i < n; i++) {
        const nr = nearestRoad(pts[i][0], pts[i][1], 40);
        laneOffs[i] = Math.min(Math.max((nr ? nr.w : 8) / 4, 1.8), 4.0);
      }
    }
    for (const sideSign of src.pair ? [1, -1] : [0]) {
      for (const pairSign of src.pair ? [1, -1] : [0]) {
        const flat = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
          const s = src.pair
            ? sideSign * laneOffs[i] + pairSign * WIRE_SEP
            : 0;
          flat[i * 3] = pts[i][0] + dirs[i][1] * s;
          flat[i * 3 + 1] = wireYs[i];
          flat[i * 3 + 2] = -(pts[i][1] - dirs[i][0] * s);
        }
        const lg = new LineGeometry();
        lg.setPositions(flat);
        const line = new Line2(lg, wireLineMat);
        line.name = 'traffic-wire';
        line.frustumCulled = false;
        group.add(line);
        wireLines.push(line);
        disposables.push(lg);
      }
    }

    // support poles + cantilever arms every ~poleSpacing m, at the roadside
    const path = makePath(pts);
    const nrCache = new Map(); // segment idx -> nearest road
    let s = 12 + rng() * 8;
    while (s < path.len - 8) {
      const seg = posAt(path, s, 0, _P);
      const cx = _P.x, cy = _P.y;
      let nr = nrCache.get(seg);
      if (nr === undefined) { nr = nearestRoad(cx, cy, 40); nrCache.set(seg, nr); }
      const roadW = nr ? nr.w : 8;
      const roadY = nr ? nr.y : ROAD_BASE_Y;
      const dx = path.segDX[seg], dy = path.segDY[seg];
      // roadside = right of the polyline direction
      const offD = roadW / 2 + 0.9;
      const poleX = cx + dy * offD, poleZ = -(cy - dx * offD);
      const wireY = wireYs[seg] + (wireYs[seg + 1] - wireYs[seg]) * _P.t;
      poleXs.push(poleX);
      poleYs.push(roadY - 0.15);
      poleZs.push(poleZ);
      poleHs.push(wireY + 0.35 - (roadY - 0.15));
      // span arms from the pole top towards the wires: one per direction
      // lane (trolleybuses), one towards the centre line (trams)
      const loA = laneOffs[seg], loB = laneOffs[Math.min(seg + 1, n - 1)];
      const lo = loA + (loB - loA) * _P.t;
      const armSides = src.pair ? [lo, -lo] : [0];
      for (const as of armSides) {
        armX1.push(poleX); armY1.push(wireY - 0.12); armZ1.push(poleZ);
        armX2.push(cx + dy * as); armY2.push(wireY - 0.12); armZ2.push(-(cy - dx * as));
      }
      // street lamp head under the arm tip, towards the carriageway (lit at night)
      lampXs.push(poleX - dy * 0.55);
      lampYs.push(wireY - 0.42);
      lampZs.push(poleZ - dx * 0.55);
      // ground level under the lamp head (for the night light pool quad)
      lampGYs.push(roadY + 0.16);
      s += poleSpacing + (rng() - 0.5) * 6;
    }
  }

  // poles: unit box with the base at the origin, scaled per instance
  const poleGeom = new THREE.BoxGeometry(POLE_R * 2, 1, POLE_R * 2);
  poleGeom.translate(0, 0.5, 0);
  const poleMesh = makeInstanced(poleGeom, poleMat, poleXs.length, 'traffic-wire-poles', false);
  poleMesh.castShadow = true;
  for (let i = 0; i < poleXs.length; i++) {
    _m.makeRotationY(0);
    _m.scale(_v.set(1, poleHs[i], 1));
    _m.setPosition(poleXs[i], poleYs[i], poleZs[i]);
    poleMesh.setMatrixAt(i, _m);
  }
  poleMesh.instanceMatrix.needsUpdate = true;

  // arms: unit box along Z, oriented per instance
  const armGeom = new THREE.BoxGeometry(0.07, 0.07, 1);
  const armMesh = makeInstanced(armGeom, poleMat, armX1.length, 'traffic-wire-arms', false);
  for (let i = 0; i < armX1.length; i++) {
    const dx = armX2[i] - armX1[i], dz = armZ2[i] - armZ1[i];
    const L = Math.hypot(dx, dz);
    if (L < 1e-6) {
      _m.makeRotationY(0);
      _m.setPosition(armX1[i], armY1[i], armZ1[i]);
    } else {
      _m.makeRotationY(Math.atan2(dx, dz));
      _m.scale(_v.set(1, 1, L));
      _m.setPosition((armX1[i] + armX2[i]) / 2, armY1[i], (armZ1[i] + armZ2[i]) / 2);
    }
    armMesh.setMatrixAt(i, _m);
  }
  armMesh.instanceMatrix.needsUpdate = true;

  // street lamps on the wire poles: small warm glowing heads, only visible
  // at night (setNight); a tiny dark bracket keeps them attached by day
  const lampGeom = mergeParts([
    partBox(THREE, 0.06, 0.30, 0.06, 0, 0.18, 0, '#3a4147'),   // bracket
    partBox(THREE, 0.34, 0.12, 0.22, 0, 0, 0, '#ffd98a'),      // glowing head
  ]);
  const lampMesh = makeInstanced(lampGeom,
    new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
    lampXs.length, 'traffic-street-lamps', false);
  for (let i = 0; i < lampXs.length; i++) {
    _m.identity();
    _m.setPosition(lampXs[i], lampYs[i], lampZs[i]);
    lampMesh.setMatrixAt(i, _m);
  }
  lampMesh.instanceMatrix.needsUpdate = true;
  lampMesh.visible = night;

  // ------------------------------------------------- street lamp posts
  // Lamp posts along every street tagged lit=yes in the road data plus all
  // primary/secondary/tertiary roads: ~27 m spacing, standing on the
  // pavement, alternating sides on wide carriageways (w >= 11 m). Spots
  // that would fall inside another carriageway (junction mouths) or within
  // 7 m of a wire-corridor lamp are skipped. The glowing head is baked into
  // the geometry (vertex colours, unlit material); the arm points at the
  // road centre through the instance yaw.
  let lampPostMesh = null;
  const lampPoolX = [], lampPoolZ = [], lampPoolY = [], lampPoolS = [];
  const lampedRoads = new Set();
  {
    // coarse grid of the corridor-lamp positions (avoid double lighting)
    const CG = 12;
    const cGridL = new Map();
    for (let i = 0; i < lampXs.length; i++) {
      const k = Math.floor(lampXs[i] / CG) + ':' + Math.floor(lampZs[i] / CG);
      let a = cGridL.get(k);
      if (!a) { a = []; cGridL.set(k, a); }
      a.push(i);
    }
    const nearCorridorLamp = (x, z) => {
      const gx = Math.floor(x / CG), gz = Math.floor(z / CG);
      for (let ax = -1; ax <= 1; ax++) {
        for (let az = -1; az <= 1; az++) {
          const a = cGridL.get((gx + ax) + ':' + (gz + az));
          if (!a) continue;
          for (const i of a) {
            const ddx = lampXs[i] - x, ddz = lampZs[i] - z;
            if (ddx * ddx + ddz * ddz < 49) return true; // < 7 m
          }
        }
      }
      return false;
    };

    const spX = [], spY = [], spZ = [], spYaw = [];
    // scene.json stores `lit` as a boolean (older data used 'yes')
    const isLamped = (r) => r.lit === true || r.lit === 'yes' ||
      r.kind === 'primary' || r.kind === 'secondary' || r.kind === 'tertiary';
    allRoads.forEach((r, ri) => {
      const pts = r.pts || [];
      if (pts.length < 2 || !isLamped(r)) return;
      const path = makePath(pts);
      const SPACING = 27;
      if (path.len < SPACING) return;
      const w = Math.max(r.w || 4, 3);
      const wide = w >= 11;
      let side = rng() < 0.5 ? 1 : -1;
      let placed = 0;
      for (let s = 8 + rng() * 8; s < path.len - 5;
           s += SPACING + (rng() - 0.5) * 6) {
        const seg = posAt(path, s, 0, _P);
        const dx = path.segDX[seg], dy = path.segDY[seg];
        // pavement side (same offset convention as the wire-corridor lamps:
        // world X += dy·off, world Z += dx·off); wide streets alternate
        const off = side * (w / 2 + 1.3);
        if (wide) side = -side;
        const lx = _P.x + dy * off;
        const ly = _P.y - dx * off; // scene coords (world Z = -ly)
        // keep junction mouths clear: no post inside another carriageway
        if (insideExtendedCarriageway(lx, ly, ri, dx, dy)) continue;
        if (nearCorridorLamp(lx, -ly)) continue;
        spX.push(lx); spY.push(ribbonY[ri] - 0.1); spZ.push(-ly);
        // arm (+Z local) points from the post towards the road centre
        spYaw.push(Math.atan2(-dy * off, -dx * off));
        // light pool centred over the carriageway (small bias towards the
        // post's side) so both halves of the road get light
        const pOff = (off > 0 ? 1.5 : -1.5) - off;
        lampPoolX.push(lx + dy * pOff);
        lampPoolZ.push(-ly + dx * pOff);
        lampPoolY.push(ribbonY[ri] + 0.18);
        lampPoolS.push(40 + rng() * 8);
        placed++;
      }
      if (placed) lampedRoads.add(ri);
    });

    if (spX.length) {
      const postGeom = mergeParts([
        partBox(THREE, 0.14, 7.20, 0.14, 0, 3.60, 0, '#3a4149'),       // pole
        partBox(THREE, 0.09, 0.09, 1.70, 0, 7.05, 0.85, '#3a4149'),    // arm
        partBox(THREE, 0.44, 0.15, 0.28, 0, 6.93, 1.62, '#ffd98a'),    // head
      ]);
      lampPostMesh = makeInstanced(postGeom,
        new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
        spX.length, 'traffic-lamp-posts', false);
      for (let i = 0; i < spX.length; i++) {
        _m.makeRotationY(spYaw[i]);
        _m.setPosition(spX[i], spY[i], spZ[i]);
        lampPostMesh.setMatrixAt(i, _m);
      }
      lampPostMesh.instanceMatrix.needsUpdate = true;
      lampPostMesh.visible = night;
    }
  }

  // ------------------------------------------------- night light pools
  // Warm pools of light on the ground. Wide, soft, overlapping pools sit
  // under every lamp (wire-corridor lamps + the street lamp posts above),
  // so lit streets read as continuously lit with ~25-30 m spacing. The
  // ground quads don't illuminate facades/trees themselves — the warm
  // hemisphere ground colour in app.js supplies that ambient glow. A
  // second, dimmer pool set fills the drivable roads that got no lamp
  // posts, so unlit residential streets never read as pitch black.
  // Additive radial-gradient quads, visible only at night (setNight).
  let poolMesh = null;
  let fillMesh = null;
  {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const c2 = cv.getContext('2d');
    // softer than the old tight pools: gentle falloff so neighbours overlap
    // into a continuous glow without blowing the road out to white
    const grad = c2.createRadialGradient(64, 64, 2, 64, 64, 63);
    // NOTE: additive in LINEAR space over a ~0.06-linear night road. Grazing
    // street-level views minify the texture, which averages the gradient
    // down, so the centre alpha has to carry a healthy margin (~0.20).
    grad.addColorStop(0.00, 'rgba(255, 214, 150, 0.20)');
    grad.addColorStop(0.35, 'rgba(255, 200, 130, 0.100)');
    grad.addColorStop(0.65, 'rgba(255, 186, 112, 0.040)');
    grad.addColorStop(0.85, 'rgba(255, 176, 100, 0.012)');
    grad.addColorStop(1.00, 'rgba(255, 170, 90, 0)');
    c2.fillStyle = grad;
    c2.fillRect(0, 0, 128, 128);
    const poolTex = new THREE.CanvasTexture(cv);
    poolTex.colorSpace = THREE.SRGBColorSpace;

    const poolGeom = new THREE.PlaneGeometry(1, 1);
    poolGeom.rotateX(-Math.PI / 2);
    const mkPoolMat = (color) => new THREE.MeshBasicMaterial({
      map: poolTex, transparent: true, depthWrite: false, color,
      blending: THREE.AdditiveBlending, toneMapped: false,
    });

    const px = [], py = [], pz = [], ps = [];
    // under the wire-corridor lamps
    for (let i = 0; i < lampXs.length; i++) {
      px.push(lampXs[i]); py.push(lampGYs[i]); pz.push(lampZs[i]);
      ps.push(34 + rng() * 6);
    }
    // under the street lamp posts (shifted towards the road centre)
    for (let i = 0; i < lampPoolX.length; i++) {
      px.push(lampPoolX[i]); py.push(lampPoolY[i]); pz.push(lampPoolZ[i]);
      ps.push(lampPoolS[i]);
    }

    poolMesh = makeInstanced(poolGeom, mkPoolMat(), px.length,
      'traffic-night-pools', false);
    for (let i = 0; i < px.length; i++) {
      _m.identity();
      _m.scale(_v.set(ps[i], 1, ps[i]));
      _m.setPosition(px[i], py[i], pz[i]);
      poolMesh.setMatrixAt(i, _m);
    }
    poolMesh.instanceMatrix.needsUpdate = true;
    poolMesh.renderOrder = 2; // after the opaque ground/roads
    poolMesh.visible = night;

    // dim ambient fill along the unlit drivable roads
    const fx = [], fy = [], fz = [], fs = [];
    allRoads.forEach((r, ri) => {
      const pts = r.pts || [];
      if (pts.length < 2 || !isDrivable(r.kind)) return;
      if (lampedRoads.has(ri)) return;
      const path = makePath(pts);
      if (path.len < 40) return;
      for (let s = 12 + rng() * 14; s < path.len - 8;
           s += 30 + (rng() - 0.5) * 8) {
        const seg = posAt(path, s, 0, _P);
        fx.push(_P.x); fy.push(ribbonY[ri] + 0.17); fz.push(-_P.y);
        fs.push(44 + rng() * 8);
      }
    });
    if (fx.length) {
      fillMesh = makeInstanced(poolGeom, mkPoolMat('#c9b795'), fx.length,
        'traffic-night-fill', false);
      for (let i = 0; i < fx.length; i++) {
        _m.identity();
        _m.scale(_v.set(fs[i], 1, fs[i]));
        _m.setPosition(fx[i], fy[i], fz[i]);
        fillMesh.setMatrixAt(i, _m);
      }
      fillMesh.instanceMatrix.needsUpdate = true;
      fillMesh.renderOrder = 2;
      fillMesh.visible = night;
    }
  }

  // -------------------------------------------------------------- stops

  // Small shelters on the right-hand side of the road nearest each stop,
  // with a mode-coloured sign facing the road. Stops closer than 6 m to an
  // already-placed one share its shelter. Local frame: +x along the road,
  // +z away from the road (back panel), sign on the -z (road) side.
  const STOP_SIGN_COLORS = { trolleybus: '#2e7d4f', tram: '#c8342b', bus: '#1f6fb2' };

  function buildShelterGeometry(THREE) {
    const post = '#5a6168';
    const parts = [
      partBox(THREE, 0.09, 2.30, 0.09, 1.25, 1.15, 0.50, post),    // posts
      partBox(THREE, 0.09, 2.30, 0.09, -1.25, 1.15, 0.50, post),
      partBox(THREE, 2.70, 1.75, 0.05, 0, 1.30, 0.58, '#b9cad7'),  // back panel
      partBox(THREE, 3.00, 0.09, 1.45, 0, 2.40, 0.05, '#e9e5da'),  // roof
      partBox(THREE, 2.20, 0.07, 0.34, 0, 0.56, 0.30, '#8a6a4a'),  // bench
      partBox(THREE, 0.07, 0.50, 0.30, -0.95, 0.28, 0.30, post),   // bench legs
      partBox(THREE, 0.07, 0.50, 0.30, 0.95, 0.28, 0.30, post),
      partBox(THREE, 0.06, 2.10, 0.06, -1.20, 1.05, -0.50, post),  // sign pole
    ];
    return mergeParts(parts);
  }

  // sign board only: white vertices so the per-instance mode colour tints it
  function buildSignGeometry(THREE) {
    return mergeParts([
      partBox(THREE, 0.62, 0.44, 0.05, -1.20, 2.15, -0.50, '#ffffff'),
    ]);
  }

  const stopSpots = [];
  {
    const used = new Set();
    for (const s of stopsData) {
      const nr = nearestRoad(s.p[0], s.p[1], 40);
      if (!nr) continue;
      const key = Math.round(s.p[0] / 6) + ':' + Math.round(s.p[1] / 6);
      if (used.has(key)) continue;
      used.add(key);
      const off = nr.w / 2 + 3.0; // right of the road, past the kerb
      stopSpots.push({
        x: s.p[0] + nr.dy * off,
        y: nr.y + 0.02,
        z: -(s.p[1] - nr.dx * off),
        yaw: Math.atan2(nr.dy, nr.dx),
        mode: s.mode,
      });
    }
  }

  const shelterMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const shelterMesh = makeInstanced(buildShelterGeometry(THREE), shelterMat,
    stopSpots.length, 'traffic-stops', false);
  const signMesh = makeInstanced(buildSignGeometry(THREE), shelterMat,
    stopSpots.length, 'traffic-stop-signs', false);
  shelterMesh.castShadow = true;
  shelterMesh.receiveShadow = true;
  signMesh.castShadow = true;
  for (let i = 0; i < stopSpots.length; i++) {
    const sp = stopSpots[i];
    _m.makeRotationY(sp.yaw);
    _m.setPosition(sp.x, sp.y, sp.z);
    shelterMesh.setMatrixAt(i, _m);
    signMesh.setMatrixAt(i, _m);
    _col.set(STOP_SIGN_COLORS[sp.mode] || '#607d8b');
    signMesh.setColorAt(i, _col);
  }
  shelterMesh.instanceMatrix.needsUpdate = true;
  signMesh.instanceMatrix.needsUpdate = true;
  if (signMesh.instanceColor) signMesh.instanceColor.needsUpdate = true;

  // -------------------------------------------------------------- crossings

  // Zebra crossings: white stripes parallel to the road direction, spread
  // across the carriageway at each `crossings` point.
  let nCrossStripes = 0;
  {
    const crossData = (data.crossings || []).filter((c) => c && c.length === 2);
    const stX = [], stY = [], stZ = [], stYaw = [];
    for (const c of crossData) {
      const nr = nearestRoad(c[0], c[1], 25);
      if (!nr) continue;
      const road = allRoads[nr.road];
      if (!isDrivable(road.kind)) continue;
      const nStripes = Math.max(2, Math.min(12, Math.floor(nr.w)));
      for (let k = 0; k < nStripes; k++) {
        const lat = (k - (nStripes - 1) / 2); // across the road, 1 m pitch
        stX.push(c[0] + nr.dy * lat);
        stZ.push(-(c[1] - nr.dx * lat));
        stY.push(nr.y + 0.045);
        stYaw.push(Math.atan2(nr.dy, nr.dx));
      }
    }
    nCrossStripes = stX.length;
    // long side along the road once rotated by yaw
    const stripeGeom = new THREE.BoxGeometry(3.2, 0.05, 0.45);
    const stripeMat = new THREE.MeshLambertMaterial({ color: '#f5f3eb' });
    const stripeMesh = makeInstanced(stripeGeom, stripeMat, nCrossStripes, 'traffic-crossings', false);
    stripeMesh.receiveShadow = true;
    for (let i = 0; i < nCrossStripes; i++) {
      _m.makeRotationY(stYaw[i]);
      _m.setPosition(stX[i], stY[i], stZ[i]);
      stripeMesh.setMatrixAt(i, _m);
    }
    stripeMesh.instanceMatrix.needsUpdate = true;
  }

  // -------------------------------------------------------------- trees

  // Trees are placed here and rendered through vegetation.js (below): rows
  // along residential / tertiary / secondary streets (on the pavement, every
  // ~9-13 m, skipped near crossings and stops), scatter in `park` and `wood`
  // areas (denser in wood), the individual OSM trees from the extract, and a
  // seeded scatter in the open courtyards between blocks of flats. Hedges
  // line a few pavement edges next to the greens.
  const treeXs = [], treeYs = [], treeZs = [], treeRot = [], treeScale = [], treeSp = [];
  const treeOwn = []; // road index each tree belongs to (-1: park/wood scatter)
  let nTrees = 0;
  let nStreet = 0, nPark = 0; // per-kind counts (diagnostics only)
  function addTree(x, y, z, species, scale, own) {
    treeXs.push(x); treeYs.push(y); treeZs.push(z);
    treeRot.push(rng() * Math.PI * 2);
    treeScale.push(scale);
    treeSp.push(species);
    treeOwn.push(own != null ? own : -1);
    nTrees++;
  }

  function pointInRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      if ((yi > y) !== (yj > y) &&
          x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  const crossPts = (data.crossings || []).filter((c) => c && c.length === 2);
  const stopPts = stopsData.map((s) => s.p);
  function nearPoint(pts, x, y, r2) {
    for (let i = 0; i < pts.length; i++) {
      const dx = pts[i][0] - x, dy = pts[i][1] - y;
      if (dx * dx + dy * dy < r2) return true;
    }
    return false;
  }

  // rows on the pavement of residential / tertiary / secondary streets
  for (const tr of treeRoads) {
    if (nTrees >= TREE_CAP) break;
    for (const sideSign of [1, -1]) {
      let s = 6 + rng() * 6;
      let placedSide = 0;
      while (s < tr.path.len - 6 && placedSide < 50 && nTrees < TREE_CAP) {
        s += 9 + rng() * 4; // 9-13 m pitch
        if (rng() < 0.18) continue; // occasional gap in the row
        const seg = posAt(tr.path, s, 0, _P);
        const cx = _P.x, cy = _P.y;
        const dx = tr.path.segDX[seg], dy = tr.path.segDY[seg];
        const off = tr.w / 2 + 1.9; // on the pavement strip
        const tx = cx + dy * sideSign * off;
        const ty = cy - dx * sideSign * off;
        // never leave a row tree on another road's carriageway (junctions)
        if (insideExtendedCarriageway(tx, ty, tr.roadIdx)) continue;
        if (nearPoint(crossPts, tx, ty, 7 * 7)) continue; // keep crossings clear
        if (nearPoint(stopPts, tx, ty, 9 * 9)) continue;  // keep stops clear
        const species = rng() < 0.12 ? 2 : (rng() < 0.45 ? 1 : 0);
        addTree(tx, 0.06, -ty, species, 0.8 + rng() * 0.5, tr.roadIdx);
        placedSide++;
        nStreet++;
      }
    }
  }

  // scatter in parks and woods (denser in wood)
  const greenAreas = (data.areas || []).filter(
    (a) => a && (a.cat === 'park' || a.cat === 'wood') &&
      Array.isArray(a.ring) && a.ring.length >= 3);
  for (const a of greenAreas) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of a.ring) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    const areaM2 = (maxX - minX) * (maxY - minY);
    const dens = a.cat === 'wood' ? 34 : 110; // m² per tree
    const want = Math.min(420, Math.max(4, Math.floor(areaM2 / dens)));
    let placed = 0, tries = 0;
    while (placed < want && tries < want * 14) {
      tries++;
      const x = minX + rng() * (maxX - minX);
      const y = minY + rng() * (maxY - minY);
      if (!pointInRing(x, y, a.ring)) continue;
      // park/wood rings may overlap roads - keep scatter trees off carriageways
      if (insideExtendedCarriageway(x, y, -1)) continue;
      const species = a.cat === 'wood'
        ? (rng() < 0.5 ? 2 : (rng() < 0.5 ? 1 : 0))
        : (rng() < 0.15 ? 2 : (rng() < 0.5 ? 1 : 0));
      addTree(x, 0.31, -y, species, 0.75 + rng() * 0.65);
      placed++;
      nPark++;
    }
  }

  // ---- extra tree content: helpers, OSM trees, courtyards, hedges ----
  // Separate rng stream, so the existing `rng` sequence (shared with the car /
  // pedestrian placement above and below) is not disturbed.
  const rngVeg = mulberry32(917333);

  function areaBB(ring) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of ring) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    return { ring, minX, minY, maxX, maxY };
  }
  const greenBB = greenAreas.map((a) => areaBB(a.ring));

  // Building spatial hash: cell -> building indices whose padded bbox touches
  // the cell. The pad (>= the 4 m clearance used below) guarantees that a
  // query at (x, y) sees every nearby building by scanning its own cell only.
  const BC_CELL = 20, BC_PAD = 6;
  const bAll = []; // { ring, minX, minY, maxX, maxY, res }
  const bGrid = new Map();
  for (const b of (data.buildings || [])) {
    if (!b || !Array.isArray(b.ring) || b.ring.length < 3) continue;
    const bb = areaBB(b.ring);
    bb.res = b.type === 'apartments' || b.type === 'residential' ||
      b.type === 'house';
    const i = bAll.length;
    bAll.push(bb);
    const gx0 = Math.floor((bb.minX - BC_PAD) / BC_CELL);
    const gx1 = Math.floor((bb.maxX + BC_PAD) / BC_CELL);
    const gy0 = Math.floor((bb.minY - BC_PAD) / BC_CELL);
    const gy1 = Math.floor((bb.maxY + BC_PAD) / BC_CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const k = gx + ':' + gy;
        let a = bGrid.get(k);
        if (!a) { a = []; bGrid.set(k, a); }
        a.push(i);
      }
    }
  }
  function bldAtCell(x, y, fn) {
    const a = bGrid.get(Math.floor(x / BC_CELL) + ':' + Math.floor(y / BC_CELL));
    if (!a) return;
    for (let k = 0; k < a.length; k++) fn(bAll[a[k]]);
  }
  function insideAnyBuilding(x, y) {
    let hit = false;
    bldAtCell(x, y, (b) => {
      if (!hit && pointInRing(x, y, b.ring)) hit = true;
    });
    return hit;
  }
  // >= minD from any building footprint: bbox distance is a safe lower bound
  // (bbox contains the ring), inside-the-ring always rejects
  function clearOfBuildings(x, y, minD) {
    let ok = true;
    bldAtCell(x, y, (b) => {
      if (!ok) return;
      if (pointInRing(x, y, b.ring)) { ok = false; return; }
      const dx = Math.max(b.minX - x, 0, x - b.maxX);
      const dy = Math.max(b.minY - y, 0, y - b.maxY);
      if (dx * dx + dy * dy < minD * minD) ok = false;
    });
    return ok;
  }
  // >= minCount residential buildings whose bbox is within maxD of (x, y)
  const bStamp = new Int32Array(bAll.length);
  let bGen = 0;
  function resNearby(x, y, maxD, minCount) {
    bGen++;
    const gx = Math.floor(x / BC_CELL), gy = Math.floor(y / BC_CELL);
    const span = Math.ceil(maxD / BC_CELL);
    const md2 = maxD * maxD;
    let count = 0;
    for (let ax = -span; ax <= span; ax++) {
      for (let ay = -span; ay <= span; ay++) {
        const a = bGrid.get((gx + ax) + ':' + (gy + ay));
        if (!a) continue;
        for (let k = 0; k < a.length; k++) {
          const i = a[k];
          if (bStamp[i] === bGen) continue;
          bStamp[i] = bGen;
          const b = bAll[i];
          if (!b.res) continue;
          const dx = Math.max(b.minX - x, 0, x - b.maxX);
          const dy = Math.max(b.minY - y, 0, y - b.maxY);
          if (dx * dx + dy * dy > md2) continue;
          if (++count >= minCount) return true;
        }
      }
    }
    return count >= minCount;
  }

  // Real OSM trees: the extract carries individual trees as [x, y] scene
  // points -> world (x, -y). Same idea as the generated ones: none on a
  // carriageway, none inside a building.
  let nOsm = 0;
  {
    for (const t of (data.trees || [])) {
      if (!t || t.length !== 2) continue;
      const x = t[0], y = t[1];
      if (insideExtendedCarriageway(x, y, -1)) continue;
      if (insideAnyBuilding(x, y)) continue;
      let ty = 0.06; // ground / pavement level, like the street rows...
      for (const g of greenBB) {
        if (x >= g.minX && x <= g.maxX && y >= g.minY && y <= g.maxY &&
            pointInRing(x, y, g.ring)) { ty = 0.31; break; } // ...in greens
      }
      const species = rngVeg() < 0.15 ? 2 : (rngVeg() < 0.45 ? 1 : 0);
      addTree(x, ty, -y, species, 0.8 + rngVeg() * 0.6, -1);
      nOsm++;
    }
  }

  // Courtyard trees: open land between blocks of flats. Deterministic scatter
  // on a 10 m grid over the residential buildings' extent; a spot qualifies
  // when it is >= 4 m from any building footprint, off every carriageway, out
  // of parking/pitch areas, >= 3 m from entrances, and in residential context
  // (>= 2 residential buildings within 70 m). Density ~1 tree per
  // COURT_DENSITY m² of qualifying land, capped at COURT_CAP.
  let nCourt = 0;
  {
    const entPts = (data.entrances || []).filter((e) => e && e.length === 2);
    const paBB = [];
    for (const a of (data.areas || [])) {
      if (!a || (a.cat !== 'parking' && a.cat !== 'pitch')) continue;
      if (Array.isArray(a.ring) && a.ring.length >= 3) paBB.push(areaBB(a.ring));
    }
    function spotOk(x, y) {
      if (insideExtendedCarriageway(x, y, -1)) return false;
      if (!clearOfBuildings(x, y, 4)) return false;
      for (const e of entPts) {
        const dx = e[0] - x, dy = e[1] - y;
        if (dx * dx + dy * dy < 9) return false;
      }
      for (const g of paBB) {
        if (x >= g.minX && x <= g.maxX && y >= g.minY && y <= g.maxY &&
            pointInRing(x, y, g.ring)) return false;
      }
      return true;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of bAll) {
      if (!b.res) continue;
      if (b.minX < minX) minX = b.minX;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    if (minX < maxX) {
      minX -= 60; minY -= 60; maxX += 60; maxY += 60;
      const cands = [];
      for (let x = minX; x <= maxX; x += COURT_STEP) {
        for (let y = minY; y <= maxY; y += COURT_STEP) {
          if (!spotOk(x, y)) continue;
          if (!resNearby(x, y, 70, 2)) continue;
          cands.push(x, y);
        }
      }
      const nC = cands.length >> 1;
      const want = Math.min(COURT_CAP,
        Math.round(nC * COURT_STEP * COURT_STEP / COURT_DENSITY));
      const p = nC ? Math.min(1, want / nC) : 0;
      for (let i = 0; i < cands.length; i += 2) {
        if (rngVeg() >= p) continue;
        const jx = cands[i] + (rngVeg() - 0.5) * 5;
        const jy = cands[i + 1] + (rngVeg() - 0.5) * 5;
        if (!spotOk(jx, jy)) continue; // jitter may clip a guard
        const species = rngVeg() < 0.12 ? 2 : (rngVeg() < 0.4 ? 1 : 0);
        addTree(jx, 0.31, -jy, species, 0.85 + rngVeg() * 0.55, -1);
        nCourt++;
      }
    }
  }

  // Hedges: clipped strips along a few pavement edges next to green/park
  // areas - 0.6 m outside the pavement edge, on the side away from the road -
  // plus the north (left) pavement of Strada Pajurei around scene
  // (300-380, 270-280). Modest total length (HEDGE_CAP).
  const hedgeRuns = [];
  {
    let hedgeLen = 0;
    const H_STEP = 3, H_MIN = 12, H_PROBE = 2.2;
    function takeRun(run) {
      let L = 0;
      for (let i = 1; i < run.length; i++) {
        L += Math.hypot(run[i][0] - run[i - 1][0], run[i][1] - run[i - 1][1]);
      }
      if (run.length >= 2 && L >= H_MIN && hedgeLen + L <= HEDGE_CAP) {
        hedgeRuns.push(run);
        hedgeLen += L;
      }
    }
    // Walk one side of one road: offset onto the verge just outside the
    // pavement strip. `side(dx)` picks the side (null = skip the sample),
    // `want(ox, oy, px, py, cx, cy)` decides per sample (false breaks the
    // run); (px, py) probes H_PROBE m further out along the same normal.
    function hedgeAlong(tr, side, want) {
      const path = tr.path;
      const off = tr.w / 2 + PAVE_INNER + PAVE_W + 0.6;
      const pr = off + H_PROBE;
      let run = [];
      let hint = 0;
      for (let s = 2; s <= path.len - 2; s += H_STEP) {
        const seg = posAt(path, s, hint, _P);
        hint = seg;
        const cx = _P.x, cy = _P.y;
        const dx = path.segDX[seg], dy = path.segDY[seg];
        const sgn = side(dx);
        if (sgn == null ||
            insideExtendedCarriageway(
              cx + dy * sgn * off, cy - dx * sgn * off, tr.roadIdx, dx, dy) ||
            insideAnyBuilding(
              cx + dy * sgn * off, cy - dx * sgn * off) ||
            !want(cx + dy * sgn * off, cy - dx * sgn * off,
              cx + dy * sgn * pr, cy - dx * sgn * pr, cx, cy)) {
          if (run.length) { takeRun(run); run = []; }
          continue;
        }
        run.push([cx + dy * sgn * off, -(cy - dx * sgn * off)]); // world [x, z]
      }
      if (run.length) takeRun(run);
    }
    const pajureiRe = /^strada pajurei$/i;
    for (const tr of treeRoads) {
      const r = data.roads[tr.roadIdx];
      if (r && pajureiRe.test(String(r.name || ''))) {
        // forced: north pavement of Strada Pajurei in the (300-380, 270-280)
        // window. North = larger scene y; pick per sample the side whose
        // normal points to +y (the street runs ~E-W there).
        hedgeAlong(tr,
          (dx) => (dx < 0 ? 1 : (dx > 0 ? -1 : 1)),
          (ox, oy, px, py, cx, cy) =>
            cx >= 296 && cx <= 384 && cy >= 258 && cy <= 288);
      } else {
        // only the edges next to a green/park area
        const inGreen = (px, py) => {
          for (const g of greenBB) {
            if (px >= g.minX && px <= g.maxX && py >= g.minY && py <= g.maxY &&
                pointInRing(px, py, g.ring)) return true;
          }
          return false;
        };
        for (const sgn of [1, -1]) {
          hedgeAlong(tr, () => sgn, (ox, oy, px, py) => inGreen(px, py));
        }
      }
    }
  }

  // ---- rendering: vegetation.js ----
  // Mature leafy trees (instanced, LOD, wind sway) instead of the old
  // icosahedron/cone crowns. The old species codes map to a seeded mix:
  // 0 -> lime/chestnut/plane/maple, 1 -> poplar/birch, 2 -> spruce. Heights
  // 12-20 m, driven by the old per-tree scale; trunks keep their old base Y
  // (pavement strip / ground).
  const VEG_MIX = [
    ['lime', 'chestnut', 'plane', 'maple'],
    ['poplar', 'birch'],
    ['spruce'],
  ];
  const veg = createVegetation(THREE, { night });
  for (let i = 0; i < nTrees; i++) {
    const mix = VEG_MIX[treeSp[i]];
    veg.addTree(treeXs[i], treeZs[i], {
      species: mix[(rngVeg() * mix.length) | 0],
      height: 12 + (treeScale[i] - 0.7) * 11,
      seed: i,
      y: treeYs[i],
    });
  }
  let hedgeM = 0;
  for (const run of hedgeRuns) {
    veg.addHedge(run);
    for (let i = 1; i < run.length; i++) {
      hedgeM += Math.hypot(run[i][0] - run[i - 1][0],
        run[i][1] - run[i - 1][1]);
    }
  }
  const vegGroup = veg.build();
  scene.add(vegGroup);
  console.log('[traffic] vegetation: rows=' + nStreet + ', park=' + nPark +
    ', osm=' + nOsm + ', courtyard=' + nCourt + ', hedges=' +
    hedgeRuns.length + ' runs / ' + Math.round(hedgeM) + ' m');

  // ----------------------------------------------------- parked cars in lots

  // Static cars scattered through the `parking` areas (cars parked on the
  // street itself are handled in the cars section above).
  const lotSpots = [];
  {
    const lotAreas = (data.areas || []).filter(
      (a) => a && a.cat === 'parking' &&
        Array.isArray(a.ring) && a.ring.length >= 3);
    for (const a of lotAreas) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of a.ring) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
      const areaM2 = (maxX - minX) * (maxY - minY);
      const want = Math.min(14, Math.max(2, Math.floor(areaM2 / 60)));
      let placed = 0, tries = 0;
      while (placed < want && tries < want * 12) {
        tries++;
        const x = minX + rng() * (maxX - minX);
        const y = minY + rng() * (maxY - minY);
        if (!pointInRing(x, y, a.ring)) continue;
        // parking rings may touch roads - keep lot cars off carriageways
        if (insideExtendedCarriageway(x, y, -1)) continue;
        let clash = false;
        for (const o of lotSpots) {
          const dx = o.x - x, dy = o.y - y;
          if (dx * dx + dy * dy < 5.5 * 5.5) { clash = true; break; }
        }
        if (clash) continue;
        lotSpots.push({
          x, y,
          yaw: ((rng() * 4) | 0) * Math.PI / 2 + (rng() - 0.5) * 0.3,
        });
        placed++;
      }
    }
  }
  if (lotSpots.length) {
    const lotMesh = makeInstanced(buildCarGeometry(THREE), carMat,
      lotSpots.length, 'traffic-parked-lots', false);
    lotMesh.castShadow = true;
    lotMesh.receiveShadow = true;
    for (let i = 0; i < lotSpots.length; i++) {
      _m.makeRotationY(lotSpots[i].yaw);
      _m.setPosition(lotSpots[i].x, 0.32, -lotSpots[i].y);
      lotMesh.setMatrixAt(i, _m);
      _col.set(CAR_COLORS[(rng() * CAR_COLORS.length) | 0]);
      lotMesh.setColorAt(i, _col);
    }
    lotMesh.instanceMatrix.needsUpdate = true;
    if (lotMesh.instanceColor) lotMesh.instanceColor.needsUpdate = true;
  }

  // ---------------------------------------------------- on-carriageway audit
  // Final pass: count everything still placed on a carriageway belonging to
  // ANOTHER road. Pavement strips use the same angle-gated rule as the trim
  // (parallel/median overlaps left alone on purpose); parked cars, lot cars,
  // trees and pedestrians are tested against ANY other carriageway segment.
  let auditParked = 0, auditLots = 0, auditTrees = 0, auditWalkers = 0;
  {
    for (const c of cars) {
      if (!c.parked) continue;
      const d = driv[c.di];
      const seg = posAt(d.path, c.s, 0, _P);
      const dx = d.path.segDX[seg], dy = d.path.segDY[seg];
      const x = _P.x + dy * c.lane * c.dir;
      const y = _P.y - dx * c.lane * c.dir;
      // owner = the road's allRoads index (same numbering as cSegOWN)
      if (insideExtendedCarriageway(x, y, d.roadIdx)) auditParked++;
    }
    for (const o of lotSpots) {
      if (insideExtendedCarriageway(o.x, o.y, -1)) auditLots++;
    }
    for (let i = 0; i < nTrees; i++) {
      // world z = -scene y
      if (insideExtendedCarriageway(treeXs[i], -treeZs[i], treeOwn[i])) auditTrees++;
    }
    for (const p of people) {
      const seg = posAt(p.path, p.s, 0, _P);
      const dx = p.path.segDX[seg], dy = p.path.segDY[seg];
      const x = _P.x + dy * p.off, y = _P.y - dx * p.off;
      if (insideExtendedCarriageway(x, y, p.roadIdx != null ? p.roadIdx : -1)) {
        auditWalkers++;
      }
    }
  }
  const onCarriageway =
    pavParallel + auditParked + auditLots + auditTrees + auditWalkers;
  console.log('[traffic] on-carriageway: pavement=' + pavParallel +
    ', parked=' + auditParked + ', lots=' + auditLots +
    ', trees=' + auditTrees + ', walkers=' + auditWalkers +
    ' (total=' + onCarriageway + ')');

  // place every instance once, so the very first frame (before any update)
  // already shows vehicles at their start positions instead of at the origin
  updateCars(0);
  updatePeople(0);
  updateBuses(0);

  // -------------------------------------------------------------- public API

  let visible = true;
  return {
    // diagnostic info (not part of the required API, handy for the test page)
    counts: {
      cars: nCars, people: nPeople, buses: nBuses,
      wires: wireSources.length, stops: stopSpots.length, crossings: nCrossStripes,
      trees: nTrees, parkedLots: lotSpots.length,
      onCarriageway: onCarriageway,
      lampPosts: lampPostMesh ? lampPostMesh.count : 0,
      lampedRoads: lampedRoads.size,
    },
    update(dt, elapsedTime) {
      if (!visible) return;
      const step = Math.min(Math.max(dt || 0, 0), 0.1);
      simTime = typeof elapsedTime === 'number' ? elapsedTime : simTime + step;
      updateCars(step);
      updatePeople(step);
      updateBuses(step);
    },
    // Test hook: rendered pose (x, y, z, yaw) + state of every bus and car,
    // used by the smooth-turn probes in .shots/h/ (no gameplay meaning).
    debugVehicles() {
      const out = [];
      const grab = (mesh, i, kind, ref, extra) => {
        mesh.getMatrixAt(i, _m);
        const e = _m.elements;
        out.push(Object.assign({
          kind, ref,
          x: e[12], y: e[13], z: e[14],
          yaw: Math.atan2(e[8], e[10]),
        }, extra));
      };
      for (let i = 0; i < nBuses; i++) {
        const b = buses[i];
        grab(b.mesh, b.mi, 'bus', i, {
          dir: b.dir, s: b.s, mode: b.route.mode,
          swing: b.swing ? b.swing.phi : null,
          settle: b.settle ? b.settle.traveled : null,
        });
      }
      for (let i = 0; i < nCars; i++) {
        const c = cars[i];
        grab(carsMesh, i, 'car', i, {
          dir: c.dir, s: c.s, turn: !!c.turn, di: c.di,
        });
      }
      return out;
    },
    setVisible(v) {
      visible = !!v;
      group.visible = visible;
    },
    // day/night: car + bus lights, headlight beams, street lamps, light pools
    setNight(v) {
      night = !!v;
      carHeadMesh.visible = night;
      carTailMesh.visible = night;
      lampMesh.visible = night;
      if (beamMesh) beamMesh.visible = night;
      if (busLightMesh) busLightMesh.visible = night;
      if (lampPostMesh) lampPostMesh.visible = night;
      if (poolMesh) poolMesh.visible = night;
      if (fillMesh) fillMesh.visible = night;
      veg.setNight(night);
    },
    // vegetation (trees + hedges) lives in its own group added to the scene;
    // app.js drives veg.update(elapsedTime, camera) per frame
    veg,
    // LineMaterial needs the drawing-buffer size for its px linewidth
    setResolution(w, h) {
      wireLineMat.resolution.set(Math.max(w, 1), Math.max(h, 1));
    },
    dispose() {
      scene.remove(group);
      scene.remove(vegGroup);
      veg.dispose();
      group.traverse((o) => {
        if (o.isInstancedMesh) o.dispose();
      });
      for (const d of disposables) {
        if (d && typeof d.dispose === 'function') d.dispose();
      }
      disposables.length = 0;
    },
  };
}