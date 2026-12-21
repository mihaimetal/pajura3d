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
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { createVegetation } from './vegetation.js';
import { createModels } from './models.js';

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

// Colours (cars / shirts / skins / bags / trolley stripes / tram liveries)
// live in models.js and are read from `models.colors.*` below.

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

function mergeParts(parts) {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

// Vehicle and person models come from models.js (buildCar / buildTransit /
// buildPerson there); this module only places them. BUS_WIRE_Y is the
// trolleybus contact-wire height (models.js trolley poles reach it); trams
// keep their pantograph wire a bit lower.
const BUS_WIRE_Y = 6.0;
const TRAM_WIRE_H = 5.5;

// Night headlight beams (task 15): every moving vehicle throws a soft
// additive light pool on the road ahead, fading over ~15-25 m. The pool is
// an instanced ground quad stretched along the vehicle's heading; the
// width only sets the quad size, the texture fades the edges softly.
const BEAM_LEN_CAR = 19;   // m ahead of the car's front bumper
const BEAM_LEN_BUS = 25;   // m for trolleybuses/trams (longer vehicles)
const BEAM_W_CAR = 5.2;
const BEAM_W_BUS = 7.0;

// ------------------------------------------------------------------ main factory

export function createTraffic(THREE, scene, data, opts = {}) {
  const rng = mulberry32((opts.seed != null ? opts.seed : 20261218) >>> 0);
  const carTarget = opts.carCount != null ? opts.carCount : 340;
  const personTarget = opts.personCount != null ? opts.personCount : 600;

  // Pajura outline (scene.json `boundary`: [[x,y],...]) — moving cars and
  // walking people spawn/despawn OUTSIDE it.
  const BND = Array.isArray(data.boundary) && data.boundary.length >= 3
    ? data.boundary : null;
  const insideBnd = (x, y) => !BND || pointInRing(x, y, BND);
  const outsideBnd = (x, y) => !!BND && !pointInRing(x, y, BND);

  // Spawn/despawn event ledger. Every moving car / walker that (re)appears
  // or vanishes is logged here with its kind and scene position; the check is
  // that NO event lands inside the boundary except the allowed kinds (a person
  // fading into / out of a building door). Kinds: car-spawn, car-despawn,
  // person-spawn, person-despawn, person-enter, person-exit. Counts only (the
  // sim can run for a long time).
  const SIM_EVENT_KINDS = [
    'car-spawn', 'car-despawn', 'person-spawn', 'person-despawn',
    'person-enter', 'person-exit',
  ];
  const simEvents = new Map(); // kind -> { inside, outside }
  for (const k of SIM_EVENT_KINDS) simEvents.set(k, { inside: 0, outside: 0 });
  function logSpawnEvent(kind, x, y) {
    const e = simEvents.get(kind);
    if (!e) return;
    if (insideBnd(x, y)) e.inside++; else e.outside++;
  }

  // Building entrances (scene.json `entrances`: [[x,y],...]). A light
  // periodic errand pass sends a few walkers per minute to a door: they step
  // off the footway, shrink AT the door (the allowed "disappear inside the
  // boundary" case — at a door, never mid-street), dwell inside, then grow
  // back at the same door and walk on — entries and exits balance, density
  // stays put.
  const ENTRANCES = (Array.isArray(data.entrances) ? data.entrances : [])
    .filter((e) => e && e.length === 2);
  const ENTER_PERIOD = 5.0;    // s: cadence of the periodic errand pass
  const ENTER_CHANCE = 0.3;    // pass chance: ~3-4 errands assigned per minute
  const ENTER_ASSIGN_R = 20.0; // m: door within this of the footway gets an errand
  const ENTER_WALK_V = 1.6;    // m/s: step-off approach speed towards the door
  const ENTER_FADE_T = 0.9;    // s: shrink/grow duration at the door
  const ENTER_DWELL_T = 24.0;  // s: mean stay inside a building before leaving
  // 22c: stop holds — the vehicle brakes into a hold point STOP_HOLD_OFF past
  // each stop, doors open there, and waiters board / riders alight.
  const STOP_HOLD_OFF = 6.0;    // m: hold point past the stop's arc position
  const STOP_BRAKE_A = 3.0;     // m/s^2: braking profile vT = sqrt(2*a*d)
  const STOP_BRAKE_D = 30.0;    // m: braking-profile window ahead of the hold
  const MAX_STOP_DWELL = 10.0;  // s: hard ceiling for every stop hold
  const SERVED_GUARD_T = 95;    // s: a just-served stop is not re-targeted;
                                // > max dwell so a clamped hold can never
                                // re-trigger while the bus is still on it
  const BOARD_WALK_V = 1.3;     // m/s: step to / from a bus door
  const BOARD_FADE_T = 0.4;     // s: shrink / grow at a bus door
  const WAITER_REFILL_T = 10;   // s: cadence of the stop-waiter refill pass
  // Collision give-way: vehicles brake into a stopping profile ahead of the
  // nearest obstacle (leader, crossing vehicle, pedestrian, parked car)
  // instead of overlapping it. Half-extents are the worst-case model sizes:
  // cars up to 4.9 m long, articulated transit 18 m long, people ~0.35 m.
  const CAR_HALF = 2.5, BUS_HALF = 9.0, PERSON_R = 0.35;
  const CAR_BRAKE_A = 5.5, BUS_BRAKE_A = 4.5; // m/s^2, match the controllers
  // Give-way profiles brake more gently than the controllers can, so a
  // vehicle that enters the profile slightly fast still converges into the
  // clearance instead of overshooting (the profile is the boundary only
  // when profile a < actual braking a).
  const CAR_PROF_A = 4.0, BUS_PROF_A = 3.2;
  const FOLLOW_MARGIN = 1.2; // m of clearance kept behind a leader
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

  // Heading at a path position with the neighbouring segment directions
  // blended by t: the rendered yaw stays continuous across segment
  // boundaries even where a fillet arc is sampled coarsely — taking the
  // current segment's direction alone would snap the heading by up to
  // 0.5/R rad at every boundary of a tight arc.
  function pathYaw(path, seg, t, dir) {
    const s1 = seg + 1 < path.n - 1 ? seg + 1 : seg;
    const dx = path.segDX[seg] + (path.segDX[s1] - path.segDX[seg]) * t;
    const dy = path.segDY[seg] + (path.segDY[s1] - path.segDY[seg]) * t;
    return Math.atan2(dx * dir, -dy * dir);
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

  // Corner filleting: replace every sharp interior vertex of a scene polyline
  // with a circular arc of radius R (clamped so the tangent points stay on
  // the neighbouring segments), then resample at ~`step` m. Endpoints are
  // kept exactly (junction hand-offs read them); vertices that are already
  // straight (< MIN_ANG) or U-turns are left alone. The result is a smooth
  // polyline: vehicles interpolated along it never snap their heading.
  const FILLET_MIN_ANG = 0.10; // rad (~6 deg): don't touch near-straight vertices
  function filletPoly(pts, R, step) {
    if (!pts || pts.length < 3) return pts ? pts.map((p) => [p[0], p[1]]) : [];
    const n = pts.length;
    const out = [[pts[0][0], pts[0][1]]];
    for (let i = 1; i < n - 1; i++) {
      const p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
      const ax = p1[0] - p0[0], ay = p1[1] - p0[1];
      const bx = p2[0] - p1[0], by = p2[1] - p1[1];
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      if (la < 1e-6 || lb < 1e-6) continue;
      const ux = ax / la, uy = ay / la, vx = bx / lb, vy = by / lb;
      const dot = Math.max(-1, Math.min(1, ux * vx + uy * vy));
      const ang = Math.acos(dot); // turn angle at the vertex
      if (ang < FILLET_MIN_ANG || ang > Math.PI - 0.08) {
        // near-straight (or U-turn): keep the raw vertex as-is, so the
        // polyline keeps its shape instead of cutting a chord across it
        const last = out[out.length - 1];
        if (Math.hypot(p1[0] - last[0], p1[1] - last[1]) > 1e-6) {
          out.push([p1[0], p1[1]]);
        }
        continue;
      }
      // tangent distance, clamped by the neighbouring segment lengths
      const d = Math.min(R * Math.tan(ang / 2), la * 0.49, lb * 0.49);
      const re = d / Math.tan(ang / 2); // effective radius
      const t1x = p1[0] - ux * d, t1y = p1[1] - uy * d;
      const t2x = p1[0] + vx * d, t2y = p1[1] + vy * d;
      // arc centre: left of u when turning left (cross > 0), right otherwise
      const cross = ux * vy - uy * vx;
      const nx = cross > 0 ? -uy : uy, ny = cross > 0 ? ux : -ux;
      const cx = t1x + nx * re, cy = t1y + ny * re;
      const a0 = Math.atan2(t1y - cy, t1x - cx);
      let a1 = Math.atan2(t2y - cy, t2x - cx);
      // sweep = ang, in the turn direction (shortest way from a0)
      let da = a1 - a0;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      a1 = a0 + da;
      const last = out[out.length - 1];
      if (Math.hypot(t1x - last[0], t1y - last[1]) > 1e-6) out.push([t1x, t1y]);
      const ns = Math.max(2, Math.ceil(Math.abs(da) * re / step));
      for (let k = 1; k <= ns; k++) {
        const a = a0 + da * (k / ns);
        out.push([cx + Math.cos(a) * re, cy + Math.sin(a) * re]);
      }
    }
    const lp = pts[n - 1], last = out[out.length - 1];
    if (Math.hypot(lp[0] - last[0], lp[1] - last[1]) > 1e-6) {
      out.push([lp[0], lp[1]]);
    }
    return resamplePoly(out, step);
  }

  // Per-vertex speed-limit factor from path curvature: 1 on straights,
  // ~sqrt(R/35) through arcs, so vehicles brake into a corner and
  // accelerate out instead of taking it at full speed. The sqrt profile
  // keeps the per-step heading change inside the 0.15 rad budget on ANY
  // radius (dtheta/step = v*dt/R <= V*dt/sqrt(35*R)); the linear term
  // 0.275*R caps the rate at V*0.275/30 ~ 0.096 rad/step for tiny arcs
  // (R < 0.38 m, where the sqrt term would exceed it). The curvature
  // estimate uses a +/-1 SEGMENT window (not metres): a fillet arc can be
  // shorter than any metre-scale window, and averaging across the
  // adjoining straights would read the radius far too large. Two passes
  // then cap each vertex by what is reachable downstream AND upstream
  // with one step of braking at the weakest brake (4.5 m/s^2 buses), so
  // the accel-limited speed controller never overshoots into an arc
  // faster than the limit — in either travel direction.
  function curvatureLimits(path, step) {
    const n = path.n;
    const lim = new Float64Array(n);
    const j = 1; // +/- one resampled segment (~0.5 m): local curvature
    const head = new Float64Array(n);
    for (let i = 0; i < n - 1; i++) {
      head[i] = Math.atan2(path.segDX[i], -path.segDY[i]);
    }
    head[n - 1] = head[n - 2] || 0;
    for (let i = 0; i < n; i++) {
      const ia = Math.max(0, i - j), ib = Math.min(n - 1, i + j);
      let dth = head[ib] - head[ia];
      while (dth > Math.PI) dth -= 2 * Math.PI;
      while (dth < -Math.PI) dth += 2 * Math.PI;
      const ds = path.cum[ib] - path.cum[ia];
      const k = ds > 1e-6 ? Math.abs(dth) / ds : 0;
      const rad = k > 1e-6 ? 1 / k : 1e9;
      lim[i] = Math.min(1, Math.sqrt(rad / 35), 0.275 * rad);
    }
  // Discrete braking feasibility: the speed controllers shed at most
  // brake*dt m/s per 1/30 s step, so consecutive limits may differ by at
  // most brake*dt/V in factor space (weakest brake 4.5 m/s^2, top speed
  // 10.5 m/s). A vehicle tracking lim[i+1] can then always reach lim[i]
  // in time — no overshoot into an arc, in either travel direction.
  const drop = 4.5 / 30 / 10.5;
  for (let i = n - 2; i >= 0; i--) {
    if (lim[i] > lim[i + 1] + drop) lim[i] = lim[i + 1] + drop;
  }
  for (let i = 1; i < n - 1; i++) {
    if (lim[i] > lim[i - 1] + drop) lim[i] = lim[i - 1] + drop;
  }
  return lim;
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
    // cars round every bend on a fillet arc (R 5-8 m) + 0.5 m resample, so
    // the heading interpolates smoothly; `lim` = curvature speed limits
    const path = makePath(filletPoly(r.pts, 6.5, 0.5));
    if (path.len < 30) return;
    driv.push({
      roadIdx: ri, kind: r.kind, id: String(r.id != null ? r.id : ri),
      w: Math.max(r.w || 4, 3), path, y: ribbonY[ri],
      noPark: !!r.noPark, // hand-surveyed access roads: driving only
      lim: curvatureLimits(path, 0.5),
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

  // Car spawn portals — drivable-road ends OUTSIDE the Pajura boundary.
  // A moving car that reaches an outside end despawns and reappears at one of
  // these road-end portals (outside the boundary), driving onto the road;
  // ends inside the boundary keep the normal turn/hairpin (no pop in/out).
  const carPortalAll = [];
  driv.forEach((d, di) => {
    const pn = d.path.n;
    for (const flag of [0, 1]) {
      const x = flag === 0 ? d.path.px[0] : d.path.px[pn - 1];
      const y = flag === 0 ? d.path.py[0] : d.path.py[pn - 1];
      if (!outsideBnd(x, y)) continue;
      const p = { di, flag, x, y };
      carPortalAll.push(p);
    }
  });
  const carSpawnPortals = carPortalAll;
  // Which ends of which roads have a portal in the selection pool —
  // a car at an end WITHOUT one (inside the boundary) keeps the normal
  // turn/hairpin; every outside end is a portal, so nothing can vanish at
  // an outside end and never come back (that would drain road counts).
  const carPortalFlags = new Map(); // di -> Set of portal flags
  for (const p of carSpawnPortals) {
    let s = carPortalFlags.get(p.di);
    if (!s) carPortalFlags.set(p.di, (s = new Set()));
    s.add(p.flag);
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
  // separate scratch for the articulated rear-section matrix (updateBuses
  // needs _m for the front body at the same time)
  const _m2 = new THREE.Matrix4();
  const _v = new THREE.Vector3();
  const _col = new THREE.Color();
  // separate scratch for the vehicle light beams (writeCarMatrix/updateBuses
  // still need _m for the vehicle body matrices)
  const _bm = new THREE.Matrix4();
  const _bv = new THREE.Vector3();
  // created after the bus meshes exist (they need nLightCars + nBuses);
  // see the "night vehicle lights" section below
  let beamMesh = null;
  let busHeadMesh = null;
  let busTailMesh = null;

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

  // Vehicle models + their materials (PBR for cars and transit) come from
  // models.js; it owns every geometry/material it creates, disposed via
  // models.dispose(). People are BoneDry GLB walkers (see WALKER_VARIANTS).
  const models = createModels(THREE);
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

  // Spawn-portal weights. Each road's share of portal spawns is made
  // proportional to its baseline car allocation (want), split evenly over
  // that road's portals — so the per-road car counts relax back to the
  // baseline distribution and the average density inside Pajura stays at the
  // baseline level.
  const perRoadPortals = new Map();
  for (const p of carSpawnPortals) {
    perRoadPortals.set(p.di, (perRoadPortals.get(p.di) || 0) + 1);
  }
  const portalW = carSpawnPortals.map(
    (p) => Math.max(want[p.di], 1) / perRoadPortals.get(p.di));
  let portalWSum = 0;
  for (const w of portalW) portalWSum += w;

  // parked cars along residential streets (kept sparse: streets are for
  // driving, not for parking)
  const nParkTarget = Math.min(50, Math.round(carTarget * 0.12));
  let nParked = 0;
  for (let di = 0; di < nDriv && nParked < nParkTarget; di++) {
    const d = driv[di];
    if (!PARKABLE.has(d.kind) || d.noPark) continue;
    if (d.path.len < 60) continue;
    // A parked car must clear BOTH driving lanes by the 1.2 m lateral
    // threshold carFollowLimit uses: on narrow roads the kerb-side spot
    // (w/2 - 1.15) sits only ~0.35 m off the same-direction lane, so the
    // follower brakes to a stop behind a static car forever. Only park
    // where the kerb spot clears the moving lane by >= 1.2 m.
    if (d.w / 2 - 1.15 - Math.min(d.w * LANE_K, 3.4) < 1.2) continue;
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
      const dir = rng() < 0.5 ? 1 : -1;
      // spawn clear of neighbours on this road: same direction needs a car
      // length + margin, opposite direction a bumper gap, and a parked car
      // in the same lane needs room to brake into the follow gap from spawn
      // speed (stopping distance + minGap), not just a bumper gap
      const clear = (sTry) => {
        for (const o of roadCars[di]) {
          if (Math.abs(o.s - sTry) < (o.dir === dir ? 7 : 5.5)) return false;
        }
        for (const o of cars) {
          if (!o.parked || o.di !== di) continue;
          if (Math.abs(o.lane * o.dir - lane * dir) >= 1.2) continue;
          if (Math.abs(o.s - sTry) < 13) return false;
        }
        return true;
      };
      let s = (k + 0.5) * spacing + (rng() - 0.5) * spacing * 0.4;
      s = Math.min(Math.max(s, 4), d.path.len - 4);
      if (!clear(s)) {
        for (let attempt = 0; attempt < 8 && !clear(s); attempt++) {
          s = Math.min(Math.max(s + (attempt % 2 ? 1 : -1) * (2 + attempt * 2.5), 4),
            d.path.len - 4);
        }
      }
      const c = {
        parked: false, di, s,
        dir,
        lane, speed,
        // spawn at the curvature-limit speed for the spawn point, so a car
        // never starts faster than the accel-limited controller can hold
        v: speed * Math.min(1, d.lim[segAt(d.path, s, 0)] || 1),
        seg: 0,
      };
      cars.push(c);
      roadCars[di].push(c);
    }
  }

  // Static cars scattered through the `parking` areas (spots computed here,
  // in the cars section, so the lot cars share the per-style mesh pairs
  // below; they are placed in the "parked cars in lots" section further
  // down). Cars parked on the street itself are handled above.
  const lotSpots = [];
  {
    // keep the original data.areas index so the cars can stand on the area's
    // actual ribbon Y (0.05 + idx * 0.00025)
    const lotAreas = (data.areas || [])
      .map((a, i) => ({ a, i }))
      .filter((e) => e.a && e.a.cat === 'parking' &&
        Array.isArray(e.a.ring) && e.a.ring.length >= 3);
    for (const la of lotAreas) {
      const a = la.a;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of a.ring) {
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
      const areaM2 = (maxX - minX) * (maxY - minY);
      // sparse: lots stay mostly empty, never wall-to-wall cars
      const want = Math.min(8, Math.max(1, Math.floor(areaM2 / 120)));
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
          x, y, areaIdx: la.i,
          yaw: ((rng() * 4) | 0) * Math.PI / 2 + (rng() - 0.5) * 0.3,
        });
        placed++;
      }
    }
    // The strip in front of the retail pavilion on Strada Pajurei is a
    // driving road, not a parking lot: it is the hand-surveyed service
    // road "local-pajurei-pavilion-access" (data/overrides.json
    // extraRoads), so cars drive along it and nothing is parked there.
  }

  const nCars = cars.length;

  // --- body styles: one paint/trim mesh pair per style --------------------
  // Seeded mix for the moving cars: ~8% taxis (model default livery), ~6%
  // vans, the rest hatchback/sedan/estate/suv. Parked + lot cars: base
  // styles only. Every car / lot spot keeps {style, slot} so the matrix
  // writes target the right pair; moving cars additionally get lightSlot
  // (that style's night-light meshes) and beamSlot (headlight-beam
  // instance: cars first, then the buses).
  const CAR_BASE_STYLES = ['hatchback', 'sedan', 'estate', 'suv'];
  const styleNext = {};
  for (const s of models.carStyles) styleNext[s] = 0;
  for (let i = 0; i < nCars; i++) {
    const c = cars[i];
    let style;
    if (c.parked) {
      style = CAR_BASE_STYLES[(rng() * CAR_BASE_STYLES.length) | 0];
    } else {
      const r = rng();
      style = r < 0.08 ? 'taxi'
        : r < 0.14 ? 'van'
          : CAR_BASE_STYLES[(rng() * CAR_BASE_STYLES.length) | 0];
    }
    c.style = style;
    c.slot = styleNext[style]++;
    c.wr = models.car(style).dims.wr; // wheel radius, for aSpin integration
  }
  for (const o of lotSpots) {
    o.style = CAR_BASE_STYLES[(rng() * CAR_BASE_STYLES.length) | 0];
    o.slot = styleNext[o.style]++;
  }

  let nLightCars = 0;
  const carLightNext = {};
  for (const s of models.carStyles) carLightNext[s] = 0;
  for (let i = 0; i < nCars; i++) {
    const c = cars[i];
    if (c.parked) {
      c.lightSlot = -1;
      c.beamSlot = -1;
    } else {
      c.lightSlot = carLightNext[c.style]++;
      c.beamSlot = nLightCars++;
    }
    // headlight beams start at the model's front face (length/2 ahead)
    c.front = models.car(c.style).dims.len / 2;
  }

  // One paint/trim pair per style, plus head/tail light meshes for the
  // moving cars of that style. Geometries/materials belong to models.js
  // (models.dispose() frees them) — never push them through makeInstanced().
  const carModels = {};
  {
    const mkMesh = (geom, mat, count, name, shadow) => {
      const mesh = new THREE.InstancedMesh(geom, mat, Math.max(count, 1));
      mesh.name = name;
      mesh.count = count;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      if (shadow) { mesh.castShadow = true; mesh.receiveShadow = true; }
      group.add(mesh);
      return mesh;
    };
    for (const s of models.carStyles) {
      const n = styleNext[s];
      if (!n) continue;
      const mod = models.car(s);
      const paintMesh = mkMesh(mod.paint, mod.material, n, 'traffic-cars-' + s, true);
      const trimMesh = mkMesh(mod.trim, mod.material, n, 'traffic-car-trims-' + s, true);
      // wheels: separate geometry + spinning material, same instance
      // matrices as the body; per-instance aSpin (rad) is written by
      // writeCarMatrix from the integrated ground-speed angle
      const wheelMesh = mkMesh(mod.wheels, mod.wheelMaterial, n, 'traffic-car-wheels-' + s, true);
      const aSpin = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(n, 1)), 1);
      aSpin.setUsage(THREE.DynamicDrawUsage);
      wheelMesh.geometry.setAttribute('aSpin', aSpin);
      // instance colour on the paint mesh only: taxis take the model's
      // default livery, everything else the Bucharest-ish models.colors mix
      for (let i = 0; i < nCars; i++) {
        const c = cars[i];
        if (c.style !== s) continue;
        _col.set(c.style === 'taxi' && mod.defaultColor ? mod.defaultColor
          : models.colors.cars[(rng() * models.colors.cars.length) | 0]);
        paintMesh.setColorAt(c.slot, _col);
      }
      if (paintMesh.instanceColor) paintMesh.instanceColor.needsUpdate = true;
      // Night lights: the head/tail anchors are baked at the car's front/
      // rear end, so a light instance shares the car's matrix. Moving cars
      // only, visible at night only (setNight). Parked cars keep lights off.
      const nLight = carLightNext[s];
      const headMesh = mkMesh(mod.head, models.materials.lampHead, nLight,
        'traffic-car-headlights-' + s, false);
      const tailMesh = mkMesh(mod.tail, models.materials.lampTail, nLight,
        'traffic-car-taillights-' + s, false);
      headMesh.visible = night;
      tailMesh.visible = night;
      carModels[s] = { mod, paintMesh, trimMesh, wheelMesh, headMesh, tailMesh };
    }
  }

  // 22a3 heading slew: the DRAWN yaw may only chase the path yaw at a
  // bounded rate, so a sharp path flip (or a coarse step) can never snap the
  // car body / lights / beam in one frame. The position stays on the path;
  // only the orientation lags, and it always converges.
  const YAW_SLEW_RATE = 2.2;    // rad/s (~0.073 rad per 1/30 s step)
  const YAW_GAP_SNAP = 1.2;     // rad: a gap this wide means a path flip
  const YAW_GAP_SNAP_T = 1.0;   // s the gap must persist before a snap is allowed
  const _fv = new THREE.Vector3();
  const _frustum = new THREE.Frustum();
  const _projView = new THREE.Matrix4();

  // True when the world point is outside the camera frustum. traffic.js gets
  // no camera of its own; the app publishes one through its debug hook. With
  // no camera to test against we must assume the car is visible and never
  // snap (plain slewing still converges at YAW_SLEW_RATE).
  function carOffscreen(wx, wy, wz) {
    const dbg = typeof window !== 'undefined' && window.__pajDebug;
    const cam = dbg && dbg.camera;
    if (!cam) return false;
    _projView.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projView);
    return !_frustum.containsPoint(_fv.set(wx, wy, wz));
  }

  // place a car instance (also used once for the parked ones). dt bounds how
  // fast the drawn yaw may chase the path yaw; omitted (the parked setup
  // pass) it only initialises drawYaw.
  function writeCarMatrix(i, c, dt) {
    let yaw, wx, wy, wz;
    if (c.turn) {
      // mid-turn: position + heading from the turn path, height lerped
      const t = c.turn;
      const seg = posAt(t.path, t.s, t.seg, _P);
      t.seg = seg;
      yaw = pathYaw(t.path, seg, _P.t, 1);
      const f = t.path.len > 1e-9 ? t.s / t.path.len : 1;
      wx = _P.x; wz = -_P.y; wy = t.y0 + (t.y1 - t.y0) * f;
    } else {
      const d = driv[c.di];
      const seg = posAt(d.path, c.s, c.seg, _P);
      c.seg = seg;
      // Blend the neighbouring segment directions exactly like pathYaw does
      // (22a3): the lane offset below must stay continuous across vertices,
      // else the car's lateral position snaps by 2*lane*sin(dtheta/2) -- up
      // to ~0.5 m along the heading at every sampled bend of the polyline.
      const s1 = seg + 1 < d.path.n - 1 ? seg + 1 : seg;
      let dx = d.path.segDX[seg] + (d.path.segDX[s1] - d.path.segDX[seg]) * _P.t;
      let dy = d.path.segDY[seg] + (d.path.segDY[s1] - d.path.segDY[seg]) * _P.t;
      const il = 1 / (Math.hypot(dx, dy) || 1);
      dx *= il; dy *= il;
      yaw = pathYaw(d.path, seg, _P.t, c.dir);
      // right of heading (scene) = dir * (dy, -dx); world Z = -sceneY
      const rx = dy * c.lane * c.dir, ry = -dx * c.lane * c.dir;
      wx = _P.x + rx; wy = d.y + 0.02; wz = -(_P.y + ry);
    }
    // Slew the drawn yaw towards the path yaw along the shortest angle, at
    // most YAW_SLEW_RATE*dt per step (same rate when stopped). Initialised
    // to the path yaw on the first write (spawn), so new cars never spin. A
    // gap stuck above YAW_GAP_SNAP for more than YAW_GAP_SNAP_T seconds
    // (rare: a path flip) snaps only while the car is outside the camera
    // frustum, else it keeps slewing.
    c.pathYaw = yaw; // recorded for debugHeadings() diagnostics
    // scene heading unit, for heading-aware give-way checks by other vehicles
    c._hx = Math.sin(yaw); c._hy = -Math.cos(yaw);
    if (c.drawYaw === undefined) {
      c.drawYaw = yaw;
      c.yawGapT = 0;
    } else {
      let dd = yaw - c.drawYaw;
      while (dd > Math.PI) dd -= 2 * Math.PI;
      while (dd < -Math.PI) dd += 2 * Math.PI;
      const maxStep = YAW_SLEW_RATE * (dt || 0);
      // the snap timer only runs while the gap is genuinely wide (> 1.2 rad)
      c.yawGapT = Math.abs(dd) > YAW_GAP_SNAP
        ? (c.yawGapT || 0) + (dt || 0) : 0;
      if (Math.abs(dd) <= maxStep) {
        c.drawYaw = yaw;
        c.yawGapT = 0;
      } else {
        c.drawYaw += dd > 0 ? maxStep : -maxStep;
        if (c.yawGapT > YAW_GAP_SNAP_T && carOffscreen(wx, wy, wz)) {
          c.drawYaw = yaw;
          c.yawGapT = 0;
        }
      }
      if (c.drawYaw > Math.PI) c.drawYaw -= 2 * Math.PI;
      else if (c.drawYaw < -Math.PI) c.drawYaw += 2 * Math.PI;
    }
    const dyaw = c.drawYaw;
    // last rendered scene position, for give-way checks by other vehicles
    // (previous frame's pose is close enough at 30 Hz step sizes)
    c._x = wx; c._y = -wz;
    _m.makeRotationY(dyaw);
    _m.setPosition(wx, wy, wz);
    const cm = carModels[c.style];
    cm.paintMesh.setMatrixAt(c.slot, _m);
    cm.trimMesh.setMatrixAt(c.slot, _m);
    if (cm.wheelMesh) {
      cm.wheelMesh.setMatrixAt(c.slot, _m);
      cm.wheelMesh.geometry.getAttribute('aSpin').setX(c.slot, c.spin || 0);
    }
    if (c.lightSlot >= 0) {
      cm.headMesh.setMatrixAt(c.lightSlot, _m);
      cm.tailMesh.setMatrixAt(c.lightSlot, _m);
      // headlight beam: quad starts at the front bumper, stretches ahead
      if (beamMesh) {
        _bm.makeRotationY(dyaw);
        _bm.scale(_bv.set(BEAM_W_CAR, 1, BEAM_LEN_CAR));
        _bm.setPosition(
          wx + Math.sin(dyaw) * c.front, wy + 0.03, wz + Math.cos(dyaw) * c.front);
        beamMesh.setMatrixAt(c.beamSlot, _bm);
      }
    }
  }
  for (let i = 0; i < nCars; i++) {
    if (cars[i].parked) writeCarMatrix(i, cars[i]);
  }
  for (const s of models.carStyles) {
    const cm = carModels[s];
    if (!cm) continue;
    cm.paintMesh.instanceMatrix.needsUpdate = true;
    cm.trimMesh.instanceMatrix.needsUpdate = true;
    cm.wheelMesh.instanceMatrix.needsUpdate = true;
  }

  // car reaches a road endpoint: leave a smooth turn onto a connected road
  // (or a hairpin when the only option is to turn round). No teleporting.
  const TURN_SLOW_R = 10;    // m before an endpoint where cars slow down
  const TURN_V = 5.5;        // m/s through a normal turn
  const TURN_V_SHARP = 3.8;  // m/s through a sharp (>95 deg) turn

  // ---- junction turn path solver (task 22a) --------------------------------
  // A turn path runs from p0 (travel heading u) to p1 (travel heading v). The
  // vehicle walks it at speed V and the rendered yaw (pathYaw) blends the two
  // neighbouring segment directions over one step of V*dt of travel, so the
  // worst per-step heading change is ~ V*dt/R for local curvature radius R.
  // Budget: 0.15 rad per 1/30 s step. A plain cubic Bézier with long handles
  // folds its control polygon on sharp angles (exit tangent ~ -entry
  // tangent) and snaps the heading by up to pi; the cascade below instead
  // builds exact arc-based paths and only falls back to a short-handle Bézier
  // when no arc fits. Validated offline over all 1531 real junction
  // geometries: worst 0.145 rad/step, every geometry under budget.
  const TURN_RMIN = 0.9;      // m, minimum arc radius
  const TURN_ENDERR = 0.05;   // m, allowed endpoint error of an exact solve
  const TURN_SLOW_K = 4.0;    // dtheta = V*dt/R <= 0.15 needs V <= 4.5*R; margin
  const TURN_DTH_OK = 0.145;  // accept a candidate path below this dtheta
  // 22a3: the drawn heading chases the path yaw at YAW_SLEW_RATE rad/s. A
  // path walked faster than that out-runs the slew: the gap grows past
  // YAW_GAP_SNAP, persists beyond YAW_GAP_SNAP_T and an off-screen snap
  // fires. The final speed is therefore capped so the walked path's
  // per-step yaw change stays inside what the slew can track (shape
  // selection keeps the 0.145 validation budget; only V tightens).
  const TURN_DTH_MAX = YAW_SLEW_RATE / 30;

  function turnRot(a, x, y) {
    const c = Math.cos(a), s = Math.sin(a);
    return [x * c - y * s, x * s + y * c];
  }

  // Worst |dheading| of a vehicle walking `path` at V in dt steps — the same
  // sampling as updateCarTurn + pathYaw. Used to rank candidate turn paths.
  function turnPathDth(path, V, dt) {
    let worst = 0, prev = null, seg = 0;
    for (let s = 0; s <= path.len + 1e-9; s += V * dt) {
      const i = segAt(path, s, seg);
      seg = i;
      const L = path.segLen[i] || 1e-9;
      const t = Math.min(Math.max((s - path.cum[i]) / L, 0), 1);
      const yaw = pathYaw(path, i, t, 1);
      if (prev !== null) {
        let dd = yaw - prev;
        while (dd > Math.PI) dd -= 2 * Math.PI;
        while (dd < -Math.PI) dd += 2 * Math.PI;
        if (Math.abs(dd) > worst) worst = Math.abs(dd);
      }
      prev = yaw;
    }
    return worst;
  }

  // Exact arc+straight solve: d = A + L*v, where A is the chord of an arc
  // sweeping sgn*ath from u. Linear in (R, L); U-turns (v ~ -u) have an
  // undefined side, so both sweep signs are tried. Returns the feasible
  // solution with the largest R, or null.
  function turnSolveAS(ux, uy, vx, vy, dx, dy) {
    const dot = Math.max(-1, Math.min(1, ux * vx + uy * vy));
    const ath = Math.acos(dot);
    const cross = ux * vy - uy * vx;
    const ambig = Math.abs(cross) < 1e-6 || Math.abs(ath - Math.PI) < 1e-3;
    const cands = ambig ? [1, -1] : [cross >= 0 ? 1 : -1];
    let best = null;
    for (const sgn of cands) {
      const th = sgn * ath;
      const [rx, ry] = turnRot(th / 2, ux, uy);
      const ax = 2 * Math.sin(ath / 2) * rx, ay = 2 * Math.sin(ath / 2) * ry;
      const det = ax * vy - ay * vx;
      if (Math.abs(det) < 1e-9) continue;
      const R = (dx * vy - dy * vx) / det;
      const L = (ax * dy - ay * dx) / det;
      if (R < TURN_RMIN || L < -1e-9) continue;
      const ex = ax + L * vx - dx, ey = ay + L * vy - dy;
      if (Math.hypot(ex, ey) > TURN_ENDERR) continue;
      if (!best || R > best.R) best = { sgn, ath, R, L };
    }
    return best;
  }

  // Arc (radius R, sweep sgn*ath, ~0.25 m samples) + straight (L, ~0.5 m),
  // anchored at (p0x, p0y).
  function turnBuildAS(p0x, p0y, ux, uy, vx, vy, sol) {
    const { sgn, ath, R, L } = sol;
    const raw = [];
    const n1x = -uy * sgn, n1y = ux * sgn;  // turn-side normal of u
    const cx = p0x + R * n1x, cy = p0y + R * n1y;  // arc centre
    const a0 = Math.atan2(-cy + p0y, -cx + p0x);
    const nA = Math.max(2, Math.ceil(R * ath / 0.25));
    for (let i = 0; i <= nA; i++) {
      const a = a0 + sgn * ath * (i / nA);
      raw.push([cx + R * Math.cos(a), cy + R * Math.sin(a)]);
    }
    const end = raw[raw.length - 1];
    const nL = Math.max(1, Math.ceil(Math.max(L, 0) / 0.5));
    for (let i = 1; i <= nL; i++) {
      const t = i / nL;
      raw.push([end[0] + L * vx * t, end[1] + L * vy * t]);
    }
    return raw;
  }

  // Two-arc solve (3-point-turn style): arc1 sweeps sgn*t1, arc2 sweeps
  // sgn*t2 ('same', net heading t1+t2 = ath) or -sgn*t2 ('rev', net
  // t1-t2 = ath). The chord equation R1*A(t1) + R2*B(t2) = d is linear in
  // (R1, R2); scan the split angle and keep the feasible solution with the
  // largest min(R1, R2). t2max bounds the second arc's sweep.
  function turnSolveTwoArc(ux, uy, dx, dy, ath, sgn, family, t2max) {
    let best = null;
    const N = 2000;
    for (let i = 1; i <= N; i++) {
      let t1, t2;
      if (family === 'same') { t1 = (i / (N + 1)) * ath; t2 = ath - t1; }
      else { t2 = (i / N) * t2max; t1 = ath + t2; }
      if (t1 < 0.05 || t2 < 0.05) continue;
      const [a1x, a1y] = turnRot(sgn * t1 / 2, ux, uy);
      const Ax = 2 * Math.sin(t1 / 2) * a1x, Ay = 2 * Math.sin(t1 / 2) * a1y;
      const mid = family === 'same' ? sgn * (t1 + t2 / 2) : sgn * (t1 - t2 / 2);
      const [b1x, b1y] = turnRot(mid, ux, uy);
      const Bx = 2 * Math.sin(t2 / 2) * b1x, By = 2 * Math.sin(t2 / 2) * b1y;
      const det = Ax * By - Ay * Bx;
      if (Math.abs(det) < 1e-9) continue;
      const R1 = (dx * By - dy * Bx) / det;
      const R2 = (Ax * dy - Ay * dx) / det;
      if (R1 < TURN_RMIN || R2 < TURN_RMIN || R1 > 500 || R2 > 500) continue;
      const ex = R1 * Ax + R2 * Bx - dx, ey = R1 * Ay + R2 * By - dy;
      if (Math.hypot(ex, ey) > TURN_ENDERR) continue;
      const m = Math.min(R1, R2);
      if (!best || m > best.m || (m === best.m && t2 < best.t2)) {
        best = { t1, t2, R1, R2, m };
      }
    }
    return best;
  }

  function turnBuildTwoArc(p0x, p0y, ux, uy, sgn, sol, family) {
    const { t1, t2, R1, R2 } = sol;
    const raw = [];
    const n1x = -uy * sgn, n1y = ux * sgn;
    const c1x = p0x + R1 * n1x, c1y = p0y + R1 * n1y;
    const a0 = Math.atan2(p0y - c1y, p0x - c1x);
    const nA = Math.max(2, Math.ceil(R1 * t1 / 0.25));
    for (let i = 0; i <= nA; i++) {
      const a = a0 + sgn * t1 * (i / nA);
      raw.push([c1x + R1 * Math.cos(a), c1y + R1 * Math.sin(a)]);
    }
    const p = raw[raw.length - 1];
    // tangent after arc1 (u-frame angle sgn*t1), rotated into world frame
    const sgn2 = family === 'same' ? sgn : -sgn;
    const tEnd = sgn * t1;
    const phi = Math.atan2(uy, ux);
    const c = Math.cos(phi), s = Math.sin(phi);
    const tx = Math.cos(tEnd), ty = Math.sin(tEnd);
    const wx = tx * c - ty * s, wy = tx * s + ty * c;
    const n2x = -wy * sgn2, n2y = wx * sgn2;
    const c2x = p[0] + R2 * n2x, c2y = p[1] + R2 * n2y;
    const a20 = Math.atan2(p[1] - c2y, p[0] - c2x);
    const nB = Math.max(2, Math.ceil(R2 * t2 / 0.25));
    for (let i = 1; i <= nB; i++) {
      const a = a20 + sgn2 * t2 * (i / nB);
      raw.push([c2x + R2 * Math.cos(a), c2y + R2 * Math.sin(a)]);
    }
    return raw;
  }

  // Last resort: cubic Bézier with SHORT handles (the fold-free regime) at a
  // reduced speed. Rungs [handle k, speed V], fastest first; the first rung
  // whose sampled dtheta is under budget wins. Validated: every remaining
  // geometry lands on one of these rungs below 0.145 rad/step.
  function turnSolveBezier(p0x, p0y, ux, uy, vx, vy, dx, dy) {
    const dist = Math.hypot(dx, dy);
    let kOld = dist < 12 ? Math.max(5, dist * 0.6)
                         : Math.min(Math.max(dist * 0.4, 2), 8);
    // Handles longer than the chord fold the control polygon: on the tiny
    // chords of degenerate junctions (dist < 5) a 5 m handle loops the
    // curve (sweep ~ 2pi) instead of turning by ath. Keep them near the
    // chord; dist >= 5 geometry is the 22a2-validated regime, untouched.
    if (dist < 5) kOld = Math.min(kOld, Math.max(dist, 0.2));
    const rungs = [
      [Math.min(kOld, 0.4 * dist), TURN_V],
      [kOld, 4.5],
      [Math.min(kOld, 0.4 * dist), 4.0],
      [Math.min(kOld, 0.25 * dist), 3.0],
      [Math.min(kOld, 0.4 * dist), 2.5],
      [Math.min(kOld, 0.25 * dist), 2.0],
      [Math.min(kOld, 0.4 * dist), 1.5],
      [Math.min(kOld, 0.15 * dist), 1.0],
    ];
    let best = null;
    for (const [k, V] of rungs) {
      const c1x = p0x + ux * k, c1y = p0y + uy * k;
      const c2x = p0x + dx - vx * k, c2y = p0y + dy - vy * k;
      const raw = [[p0x, p0y]];
      const NST = 16;
      for (let i = 1; i < NST; i++) {
        const t = i / NST, mt = 1 - t;
        const a = mt * mt * mt, b = 3 * mt * mt * t, cc = 3 * mt * t * t, e = t * t * t;
        raw.push([a * p0x + b * c1x + cc * c2x + e * (p0x + dx),
                  a * p0y + b * c1y + cc * c2y + e * (p0y + dy)]);
      }
      raw.push([p0x + dx, p0y + dy]);
      const d = turnPathDth(makePath(resamplePoly(raw, 0.5)), V, 1 / 30);
      if (d < TURN_DTH_OK) return { raw, V, d, kOld, dist };
      if (!best || d < best.d) best = { raw, V, d, kOld, dist };
    }
    // No rung made the budget: return the best anyway. The caller re-verifies
    // the final path and degrades the speed until the sampled dtheta fits.
    return best;
  }

  // Does a turn path (or its endpoints' chord) clip a building footprint?
  // Samples the centre line plus +/-1.0 m lateral offsets (car half width).
  function turnPathHitsBuilding(tp) {
    const nSamp = Math.max(3, Math.ceil(tp.len / 1.2));
    for (let k = 0; k <= nSamp; k++) {
      const seg = posAt(tp, (k / nSamp) * tp.len, 0, _P);
      const dx = tp.segDX[seg], dy = tp.segDY[seg];
      for (const off of [0, 1.0, -1.0]) {
        if (insideAnyBuilding(_P.x + dy * off, _P.y - dx * off)) return true;
      }
    }
    return false;
  }

  function startCarTurn(c, flag, forceHairpin) {
    const d = driv[c.di];
    const pn = d.path.n;
    const ex = flag === 1 ? d.path.px[pn - 1] : d.path.px[0];
    const ey = flag === 1 ? d.path.py[pn - 1] : d.path.py[0];
    // travel direction at the endpoint (unit vector, scene coords): the
    // segment direction at that end; multiplied by dir below, this gives
    // the actual travel heading (a dir=-1 car/bus at the s=0 end travels
    // along -segDir[0], a dir=+1 one at the s=len end along +segDir[n-2])
    let tdx, tdy;
    if (flag === 1) { tdx = d.path.segDX[pn - 2]; tdy = d.path.segDY[pn - 2]; }
    else { tdx = d.path.segDX[0]; tdy = d.path.segDY[0]; }
    const ux = tdx * c.dir, uy = tdy * c.dir;
    // entry point: endpoint + lane offset to the right of the heading
    const lane = c.lane;
    const p0x = ex + uy * lane, p0y = ey - ux * lane;
    c.s = flag === 1 ? d.path.len : 0;

    // candidate continuations: connected roads, scored by heading change
    const links = forceHairpin ? [] : d.links[flag];
    const cands = [];
    for (const L of links) {
      const d2 = driv[L.di];
      const dir2 = L.flag === 0 ? 1 : -1;
      const sEntry = L.flag === 0 ? 0.6 : d2.path.len - 0.6;
      // Give way on entry: don't enter behind a car going our way, and
      // don't enter into oncoming traffic or a bus near the entry point.
      let blocked = false;
      const list = roadCars[L.di];
      for (let j = 0; j < list.length; j++) {
        const o = list[j];
        if (o !== c && !o.turn && Math.abs(o.s - sEntry) < 12) {
          blocked = true; break;
        }
      }
      if (!blocked) {
        posAt(d2.path, sEntry, 0, _P);
        const ex2 = _P.x, ey2 = _P.y;
        for (const b of buses) {
          if (b.lastPose && Math.hypot(b.lastPose.x - ex2, b.lastPose.y - ey2) < 11) {
            blocked = true; break;
          }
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
      // exit point: resume position on the link + lane offset right of v,
      // using the NEW road's lane offset (c.lane is refreshed on completion)
      const lane2 = Math.min(pick.d2.w * LANE_K, 3.4);
      posAt(pick.d2.path, pick.sEntry, 0, _P);
      p1x = _P.x + pick.v2y * lane2; p1y = _P.y - pick.v2x * lane2;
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

    // Turn path cascade: exact arc builders first, short-handle Bézier as
    // the fallback; the planned speed follows from the tightest radius
    // (dtheta = V*dt/R must stay under 0.15 rad per 1/30 s step).
    const dx = p1x - p0x, dy = p1y - p0y;
    const angDeg = pick ? pick.ang * 180 / Math.PI : 180;
    const dotUV = Math.max(-1, Math.min(1, ux * vx + uy * vy));
    const ath = Math.acos(dotUV);
    const crossUV = ux * vy - uy * vx;
    // U-turn (v ~ -u): the turn side is undefined, the solvers try both.
    const sgn = Math.abs(crossUV) < 1e-6 || Math.abs(ath - Math.PI) < 1e-3
      ? 1 : (crossUV >= 0 ? 1 : -1);
    const vPlan = angDeg > 95 ? TURN_V_SHARP : TURN_V;
    let tp = null, vTurn = vPlan, ta = null, fam = null, fanFired = false, bzi = null;
    const as = turnSolveAS(ux, uy, vx, vy, dx, dy);
    if (as) {
      vTurn = Math.min(vPlan, TURN_SLOW_K * as.R);
      tp = makePath(resamplePoly(turnBuildAS(p0x, p0y, ux, uy, vx, vy, as), 0.5));
    } else if (ath > 0.05) {
      ta = turnSolveTwoArc(ux, uy, dx, dy, ath, sgn, 'same', 0);
      fam = ta ? 'same' : null;
      if (!ta) {
        // 22a3: the reverse detour stays capped at t2 = pi (arc2 at most a
        // half circle back). The old 3*pi extension only ever produced
        // degenerate loops on real geometry: every winner it found had arc1
        // sweeping 6.0-6.9 rad (a full circle and more; up to 12.6 rad total,
        // 1.8 km of path for a 10 m chord) at radii near TURN_RMIN, so the
        // path yaw outrun the 2.2 rad/s heading slew and the off-screen
        // gap-snap fired. Such geometries now fall through to the Bézier
        // ladder, which self-checks dtheta and degrades the speed instead.
        ta = turnSolveTwoArc(ux, uy, dx, dy, ath, sgn, 'rev', Math.PI);
        if (ta) fam = 'rev';
      }
      if (ta) {
        vTurn = Math.min(vPlan, TURN_SLOW_K * ta.m);
        tp = makePath(resamplePoly(turnBuildTwoArc(p0x, p0y, ux, uy, sgn, ta, fam), 0.5));
      }
    }
    if (!tp) {
      // Fan check: the cubic leaves p0 along u and arrives at p1 along v.
      // When the chord p0->p1 points more than ~83 deg off u or v (the lane
      // offsets at right-angle junctions can put the exit point "behind" the
      // entry heading), the short-handle control polygon folds back on itself
      // and the curve cusps at the ends: the resampled first/last segment
      // then points in a garbage direction, path yaw jumps far from the road
      // yaw at the join, and the off-screen gap-snap can fire. Such turns get
      // a straight entry/exit run (>= the 0.5 m resample window) so the end
      // segments follow u / v exactly; the middle cubic keeps the dtheta gate.
      // The chord test runs at ANY chord length: a lane-offset swing can flip
      // a ~1 m chord through >150 deg (the resampled ends then point backwards
      // and the gap-snap fires), so the old "<= 1 m is noise" skip re-created
      // exactly that failure. The sVec > 0.3 check keeps the composite sane
      // (near-opposite u+v on tiny chords falls through to the plain ladder).
      let raw = null;
      const wrapPi = (a) => {
        while (a > Math.PI) a -= 2 * Math.PI;
        while (a < -Math.PI) a += 2 * Math.PI;
        return a;
      };
      const chA = Math.atan2(dy, dx);
      const fanU = Math.abs(wrapPi(chA - Math.atan2(uy, ux)));
      const fanV = Math.abs(wrapPi(chA - Math.atan2(vy, vx)));
      if (fanU > 1.45 || fanV > 1.45) {
        const A = 0.55, B = 0.55;
        const q0x = p0x + ux * A, q0y = p0y + uy * A;
        const q1x = p1x - vx * B, q1y = p1y - vy * B;
        const sdx = q1x - q0x, sdy = q1y - q0y;
        if (Math.hypot(sdx, sdy) > 0.3) {
          const bz2 = turnSolveBezier(q0x, q0y, ux, uy, vx, vy, sdx, sdy);
          raw = [[p0x, p0y]].concat(bz2.raw, [[p1x, p1y]]);
          vTurn = bz2.V;
          fanFired = true;
          bzi = bz2;
        }
      }
      if (!raw) {
        const bz = turnSolveBezier(p0x, p0y, ux, uy, vx, vy, dx, dy);
        raw = bz.raw;
        vTurn = bz.V;
        bzi = bz;
      }
      // A sub-metre path collapses to a single chord under the 0.5 m
      // resample, throwing away the endpoint tangents: the chord direction
      // is then noise (d0/d1 up to pi at junctions where the lane offsets
      // swing p1 around). Keep the dense raw sampling instead - pathYaw
      // blends neighbouring directions, so the walk stays continuous.
      let rawLen = 0;
      for (let i = 1; i < raw.length; i++) {
        rawLen += Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]);
      }
      tp = makePath(rawLen < 1 ? raw : resamplePoly(raw, 0.5));
      // ... but a dense Bezier on a tiny chord can still wind almost a full
      // turn (folded handles; the 0.5 m gate chords hid that). Winding is
      // topological - no speed budget can track it. Detect the oversweep
      // and fall back to the resampled chord: the min-duration cap below
      // keeps the traversal >= 0.3 s and the slew smooths the direction jump.
      if (rawLen < 1) {
        let sw = 0;
        for (let i = 1; i < tp.n - 1; i++) {
          let dA = Math.atan2(tp.segDX[i], -tp.segDY[i])
                 - Math.atan2(tp.segDX[i - 1], -tp.segDY[i - 1]);
          while (dA > Math.PI) dA -= 2 * Math.PI;
          while (dA < -Math.PI) dA += 2 * Math.PI;
          sw += Math.abs(dA);
        }
        if (Math.abs(sw - ath) > 1.2) tp = makePath(resamplePoly(raw, 0.5));
      }
    }
    // The dtheta budget must hold for the path as actually walked: the
    // Bezier ladder checks each rung in isolation, the arc builders bound V
    // only by radius, and a fan run-in/out composite resamples into
    // different chords than its parts. Re-verify the final path at the
    // final speed and walk slower until the sampled worst case fits the
    // heading slew (TURN_DTH_MAX = YAW_SLEW_RATE/30; dtheta is ~linear in
    // V, so each pass scales V by the overshoot).
    let dth = turnPathDth(tp, vTurn, 1 / 30);
    for (let it = 0; dth > TURN_DTH_MAX && vTurn > 0.35 && it < 8; it++) {
      vTurn = Math.max(0.35, vTurn * TURN_DTH_MAX / dth);
      dth = turnPathDth(tp, vTurn, 1 / 30);
    }
    // Minimum turn duration 0.3 s: an ultra-short (degenerate) path must not
    // complete in a single step, which would snap the elevation y0->y1 and
    // push the position step past v*dt + 0.05.
    vTurn = Math.min(vTurn, tp.len / 0.3);
    // A turn that clips a building footprint gives way to the hairpin on
    // the current road instead; the hairpin itself is taken as-is (it stays
    // next to the endpoint, the least-bad option if both clip).
    if (pick && turnPathHitsBuilding(tp)) {
      startCarTurn(c, flag, true);
      return;
    }
    c.turn = {
      path: tp, seg: 0, s: 0,
      v: vTurn,
      toDi, toDir, toS, y0, y1,
    };
  }

  function updateCarTurn(c, dt) {
    const t = c.turn;
    // give way for people in the turn corridor: crawl instead of sweeping
    // through a walker caught in the junction
    let vStep = t.v;
    for (const ahead of [1.5, 3.0]) {
      if (t.s + ahead >= t.path.len) continue;
      posAt(t.path, t.s + ahead, t.seg, _P);
      const tx = _P.x, ty = _P.y; // personScenePos reuses _P
      for (const p of people) {
        if (p.riding || p.board || p.alight) continue;
        personScenePos(p, _PP);
        if (Math.hypot(_PP.x - tx, _PP.y - ty) < 1.8) { vStep = Math.min(vStep, 0.6); break; }
      }
      if (vStep <= 0.6) break;
    }
    // crawling for a pedestrian in the turn corridor is a collision brake
    if (vStep < t.v - 0.2) flagHornBrake(c, vStep, t.v, t.v);
    t.s += vStep * dt;
    if (t.s >= t.path.len) {
      // done: join the new road (or the same road, opposite direction)
      const old = roadCars[c.di];
      const oi = old.indexOf(c);
      if (oi >= 0) old.splice(oi, 1);
      c.di = t.toDi; c.dir = t.toDir; c.s = t.toS;
      c.lane = Math.min(driv[t.toDi].w * LANE_K, 3.4); // new road's lane
      c.seg = 0; c.turn = null;
      c.v = t.v; // resume from the turn speed, accel-limit takes over
      roadCars[c.di].push(c);
    }
  }

  // Move a moving car onto a spawn portal (a road end outside the
  // boundary) so it drives back in; returns the portal, or null if none exist.
  // Weighted by the road's baseline car share (see portalW).
  function pickCarPortal() {
    if (!carSpawnPortals.length) return null;
    let r = rng() * portalWSum;
    for (let i = 0; i < carSpawnPortals.length; i++) {
      r -= portalW[i];
      if (r <= 0) return carSpawnPortals[i];
    }
    return carSpawnPortals[carSpawnPortals.length - 1];
  }
  function applyCarPortal(c, portal) {
    const d = driv[portal.di];
    const old = roadCars[c.di];
    const oi = old.indexOf(c);
    if (oi >= 0) old.splice(oi, 1);
    c.di = portal.di;
    c.dir = portal.flag === 0 ? 1 : -1; // drive onto the road from the end
    c.s = portal.flag === 0 ? 0.5 : d.path.len - 0.5;
    c.seg = 0;
    c.turn = null;
    c.lane = Math.min(d.w * LANE_K, 3.4); // new road's lane offset
    const limSeg = portal.flag === 0 ? 0 : d.path.n - 2;
    c.v = c.speed * Math.min(1, d.lim[limSeg] || 1);
    c.drawYaw = undefined; // re-init drawn yaw at the new spot (no spin/snap)
    c.yawGapT = 0;
    roadCars[c.di].push(c);
    return portal;
  }

  // Emergency horn: the follow / obstacle stopping profiles below are the
  // only caps that mean "about to collide" (leader, crossing vehicle, bus
  // or pedestrian) — curvature, endpoint and stop-hold caps are routine.
  // When such a cap forces the target speed below the current speed, latch
  // veh.hornUntil for a short window so audioSources() (polled at ~8 Hz)
  // cannot miss a single braking step. audio.js owns the actual honk and
  // its per-vehicle cooldown.
  // Only a material drop counts: a gentle follow cap a few cm/s below the
  // current speed is routine queueing, not "about to collide". Require the
  // obstacle cap to cut at least 0.5 m/s off the current speed and to
  // below 75% of it.
  function flagHornBrake(veh, cappedV, freeV, curV) {
    if (curV > 2 && cappedV < freeV - 0.15 &&
        cappedV < curV - 0.5 && cappedV < 0.75 * curV) {
      veh.hornUntil = simTime + 0.6;
    }
  }

  // ------------------------------------------------ collision give-way -----
  // Positions are last frame's rendered poses (30 Hz steps move a car at
  // most ~0.35 m, a bus ~0.32 m, a person ~0.06 m), so braking decisions
  // use them as-is. All limits are stopping profiles: vT is capped to
  // sqrt(2*a*clearance) (+ leader speed for following), so a vehicle that
  // is already braking for an obstacle never overshoots into it.

  // Scene position of a person (handles the straight-line board/alight/
  // enter walks; the fades happen at doors where vehicles are stopped).
  function personScenePos(p, out) {
    if (p.board) {
      const bd = p.board;
      if (bd.phase === 0) {
        const step = Math.min(bd.D, bd.ta * BOARD_WALK_V);
        out.x = bd.wx0 + bd.ux * step; out.y = -(bd.wz0 + bd.uz * step);
      } else {
        out.x = bd.x; out.y = bd.y;
      }
      return out;
    }
    if (p.alight) {
      const al = p.alight;
      if (al.phase === 1) {
        const step = Math.min(al.D, al.ta * BOARD_WALK_V);
        out.x = al.x + al.ux * step; out.y = -( -al.y + al.uz * step);
      } else {
        out.x = al.x; out.y = al.y;
      }
      return out;
    }
    if (p.enter) {
      const en = p.enter;
      if (en.phase === 0 || en.phase === 4) {
        const step = Math.min(en.D, en.ta * ENTER_WALK_V);
        const px = en.phase === 0 ? en.wx0 + en.ux * step : en.x - en.ux * step;
        const pz = en.phase === 0 ? en.wz0 + en.uz * step : -en.y - en.uz * step;
        out.x = px; out.y = -pz;
      } else {
        // phases 1-3: fading / dwelling AT the door, not on the footway
        out.x = en.x; out.y = en.y;
      }
      return out;
    }
    const seg = posAt(p.path, p.s, p.seg, _P);
    const effOff = p.off + (p.dodge || 0);
    out.x = _P.x + p.path.segDY[seg] * effOff;
    out.y = _P.y - p.path.segDX[seg] * effOff;
    return out;
  }

  // Follow cap: stopping profile (never overshoot minGap) plus, inside a
  // 5 m recovery band below minGap + 3, a lag fraction of the leader's
  // speed that grows with the gap — so a follower that is too close lags
  // behind and the gap recovers instead of freezing, while a follower
  // approaching a stopped leader still brakes into minGap.
  function followCap(vObs, along, minGap, vT, a) {
    const brake = vObs + Math.sqrt(2 * a * Math.max(0, along - minGap));
    if (along >= minGap + 3) return Math.min(vT, brake);
    // Too close (below minGap): match the leader's speed instead of forcing
    // a hard stop — the gap is preserved, the queue keeps moving, and only
    // a stopped leader (vObs ~ 0) brings the follower to a halt.
    if (along < minGap) return Math.min(vT, vObs);
    const f = Math.max(0, Math.min(1, (along - minGap) / 3));
    return Math.min(vT, brake, vObs * f + Math.sqrt(2 * a * Math.max(0, along - minGap)) * (1 - f));
  }

  // Cap vT so the car keeps FOLLOW_MARGIN behind the nearest vehicle ahead
  // on the same road and direction, and stops for parked cars sitting in
  // its lane (a parked car's lateral offset is lane*dir, like a moving one).
  // relaxed (stuck escape): creep at 0.4 m/s toward a stopped leader /
  // parked car, stopping at contact + 0.3 m — never through it.
  function carFollowLimit(c, vT, relaxed) {
    const minGap = 2 * CAR_HALF + FOLLOW_MARGIN;
    const contact = 2 * CAR_HALF + 0.3;
    for (const o of roadCars[c.di]) {
      if (o === c || o.parked) continue;
      if (o.dir !== c.dir) continue;
      const gap = (o.s - c.s) * c.dir;
      if (gap > 0.5 && gap < 45) {
        vT = followCap(o.turn ? o.turn.v : o.v, gap, minGap, vT, CAR_PROF_A);
        if (relaxed && gap > contact) vT = Math.max(vT, 0.4);
      }
    }
    for (const o of cars) {
      if (!o.parked || o.di !== c.di) continue;
      if (Math.abs(o.lane * o.dir - c.lane * c.dir) >= 1.2) continue;
      const gap = (o.s - c.s) * c.dir;
      if (gap > 0.5 && gap < 40) {
        vT = Math.min(vT,
          Math.sqrt(2 * CAR_PROF_A * Math.max(0, gap - minGap)));
        if (relaxed && gap > contact) vT = Math.max(vT, 0.4);
      }
    }
    return vT;
  }

  // Cap vT for obstacles ahead in the car's travel frame (hx, hy): other
  // cars on crossing roads, buses, and pedestrians. Only obstacles whose
  // lateral offset from the car's line is within the vehicle's width
  // count, so traffic in the opposite lane does not brake the car.
  // relaxed: the vehicle has been held at ~0 by obstacle caps for a while
  // (mutual deadlock — e.g. a walker waiting for the car, the car waiting
  // for the walker). Drop to contact-only clearance and ignore pedestrians,
  // so the deadlock breaks; same-direction follow caps still apply.
  function carObstacleLimit(c, hx, hy, vT, ci, relaxed) {
    const clear = relaxed ? 0.3 : FOLLOW_MARGIN;
    for (let i = 0; i < nCars; i++) {
      const o = cars[i];
      if (o === c || o.parked || o._x == null) continue;
      if (o.di === c.di && o.dir === c.dir) continue; // follow limit handles it
      // priority by index breaks the mutual-brake deadlock: only the
      // higher-index car yields to a crossing / opposite car
      if (i < ci && !relaxed) continue;
      const rx = o._x - c._x, ry = o._y - c._y;
      const along = rx * hx + ry * hy;
      if (along < -3.5 || along > 35) continue;
      // lateral window grows as the headings diverge: parallel traffic
      // only matters within a car's width, crossing traffic extends by
      // its length laterally
      const dot = o._hx != null ? o._hx * hx + o._hy * hy : 0;
      if (Math.abs(rx * hy - ry * hx) < 1.9 + (1 - Math.abs(dot)) * 3.6) {
        // relative-speed profile: an approaching obstacle eats into the
        // clearance at its own speed along the car's heading
        const vObs = (o.turn ? o.turn.v : o.v) * dot;
        vT = Math.min(vT, Math.max(0, vObs + Math.sqrt(2 * CAR_PROF_A *
          Math.max(0, along - 2 * CAR_HALF - clear))));
      }
    }
    for (const b of buses) {
      if (!b.lastPose || (!b.lastPose.x && !b.lastPose.y)) continue;
      const rx = b.lastPose.x - c._x, ry = b.lastPose.y - c._y;
      const along = rx * hx + ry * hy;
      if (along < -3 || along > 35) continue;
      const bhx = Math.sin(b.lastPose.yaw), bhy = -Math.cos(b.lastPose.yaw);
      const par = Math.abs(bhx * hx + bhy * hy) > 0.6;
      if (Math.abs(rx * hy - ry * hx) < (par ? 2.2 : BUS_HALF + 0.9)) {
        const vObs = (b.swing ? BUS_TURN_V : b.v) * (bhx * hx + bhy * hy);
        vT = Math.min(vT, Math.max(0, vObs + Math.sqrt(2 * CAR_PROF_A *
          Math.max(0, along - BUS_HALF - CAR_HALF - clear))));
      }
    }
    if (relaxed) return vT; // pedestrians dodge / retreat; do not hold for them
    for (const p of people) {
      // alighters are still flagged riding but are visible walking door->home;
      // only purely hidden riders (scale 0 aboard) are skipped
      if (p.riding && !p.alight) continue;
      // waiting passengers stand still at stops (off the carriageway by
      // placement); braking for them would hold the car forever while the
      // bus approaches — the bus handles them, cars pass
      if (p.wait) continue;
      personScenePos(p, _PP);
      const rx = _PP.x - c._x, ry = _PP.y - c._y;
      const along = rx * hx + ry * hy;
      if (along < -3 || along > 35) continue;
      // wide lateral band: braking must start before the person is inside
      // the stopping distance, not when they reach the body
      if (Math.abs(rx * hy - ry * hx) < 2.6) {
        vT = Math.min(vT, Math.sqrt(2 * CAR_PROF_A *
          Math.max(0, along - CAR_HALF - PERSON_R - FOLLOW_MARGIN)));
      }
    }
    return vT;
  }
  const _PP = { x: 0, y: 0 };

  // Is a scene point inside a vehicle footprint (half-length + person
  // radius + margin), or inside the approach zone of a moving vehicle
  // (stopping distance + half-length + margin, so the walker waits before
  // the vehicle reaches them, not after)? A stopped vehicle only blocks
  // its footprint, so a walker resumes once the vehicle has halted.
  // Used by walkers and door errands to give way.
  function personBlockedByVehicle(x, y) {
    for (let ci = 0; ci < nCars; ci++) {
      const cv = cars[ci];
      if (cv.parked || cv._x == null || cv._hx == null) continue;
      const dx = x - cv._x, dy = y - cv._y;
      const along = dx * cv._hx + dy * cv._hy;
      const lat = dx * cv._hy - dy * cv._hx;
      if (Math.abs(along) < CAR_HALF + PERSON_R + 0.7 &&
          Math.abs(lat) < 1.25 + PERSON_R + 0.5) return true;
      const v = cv.turn ? cv.turn.v : cv.v;
      if (v > 0.5 && along > -CAR_HALF - 1.5 &&
          along < v * v / 8 + CAR_HALF + 2.0 && Math.abs(lat) < 1.9) return true;
    }
    for (const bv of buses) {
      if (!bv.lastPose || (!bv.lastPose.x && !bv.lastPose.y)) continue;
      const bhx = Math.sin(bv.lastPose.yaw), bhy = -Math.cos(bv.lastPose.yaw);
      const dx = x - bv.lastPose.x, dy = y - bv.lastPose.y;
      const along = dx * bhx + dy * bhy;
      const lat = dx * bhy - dy * bhx;
      if (Math.abs(along) < BUS_HALF + PERSON_R + 0.7 &&
          Math.abs(lat) < 1.25 + PERSON_R + 0.5) return true;
      const v = bv.swing ? BUS_TURN_V : bv.v;
      if (v > 0.5 && along > -BUS_HALF - 1.5 &&
          along < v * v / 8 + BUS_HALF + 2.0 && Math.abs(lat) < 2.1) return true;
    }
    return false;
  }

  // Junction give-way: wait at the endpoint until no other vehicle is near
  // the entry point, so a turning car never sweeps through crossing traffic.
  // A stopped car inside the radius is yielding (carObstacleLimit brakes it
  // for us, or it is queued behind us) — holding for it too would deadlock:
  // it waits for us to leave, we wait for it to leave. Only moving cars and
  // turning cars block; startCarTurn re-checks the entry before committing,
  // and falls back to a hairpin when every continuation is occupied.
  function junctionClear(c, flag, ci) {
    const d = driv[c.di];
    const pn = d.path.n;
    const ex = flag === 1 ? d.path.px[pn - 1] : d.path.px[0];
    const ey = flag === 1 ? d.path.py[pn - 1] : d.path.py[0];
    let tdx, tdy;
    if (flag === 1) { tdx = d.path.segDX[pn - 2]; tdy = d.path.segDY[pn - 2]; }
    else { tdx = d.path.segDX[0]; tdy = d.path.segDY[0]; }
    const ux = tdx * c.dir, uy = tdy * c.dir;
    const px = ex + uy * c.lane, py = ey - ux * c.lane;
    for (let i = 0; i < nCars; i++) {
      const o = cars[i];
      if (o === c || o.parked || o._x == null) continue;
      if (!o.turn && (o.turn ? o.turn.v : o.v) < 0.5) continue; // stopped: yielding
      if (Math.hypot(o._x - px, o._y - py) < 7.5) return false;
    }
    for (const b of buses) {
      // a stopped bus that is not dwelling at a stop or swinging at a
      // terminus is itself waiting (usually on us) — holding for it too
      // would deadlock nose-to-nose: we wait for it to leave, it waits
      // for us to leave. Turn away and it proceeds.
      if (b.v < 0.1 && b.dwell <= 0 && !b.swing && !b.loopRun) continue;
      if (b.lastPose && Math.hypot(b.lastPose.x - px, b.lastPose.y - py) < 10) return false;
    }
    return true;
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
        // curvature limit: brake into the fillet arcs, accelerate out
        const li = segAt(d.path, c.s, c.seg);
        let vT = c.speed * Math.min(slow, d.lim[li] || 1);
        // give way: follow the leader, brake for crossing traffic,
        // buses and pedestrians ahead in the car's lane
        if (c._x != null) {
          const hx = d.path.segDX[li] * c.dir, hy = d.path.segDY[li] * c.dir;
          const vFree = vT;
          // Stuck escape: held at ~0 by the obstacle caps for >4 s while
          // free speed wants >1 m/s (mutual deadlock). Relax obstacle
          // clearance on the next pass so the car moves again.
          if (c.v < 0.2 && vFree > 1) c._holdT = (c._holdT || 0) + dt;
          else c._holdT = 0;
          const relaxed = (c._holdT || 0) > 4;
          vT = carFollowLimit(c, vT, relaxed);
          vT = carObstacleLimit(c, hx, hy, vT, i, relaxed);
          // follow / obstacle caps only: curvature & endpoint caps above are routine
          flagHornBrake(c, vT, vFree, c.v);
        }
        const dv = vT - c.v;
        const acc = dv < 0 ? 5.5 : 1.8; // m/s^2 brake / accel
        c.v += Math.max(-acc * dt, Math.min(acc * dt, dv));
        c.s += c.dir * c.v * dt;
        if (c.s >= d.path.len || c.s <= 0) {
          // At an end that has a spawn portal (an outside end) the car
          // despawns and reappears at a portal (outside, driving in); any
          // other end keeps the smooth turn/hairpin. Never in/out inside.
          const flag = c.s >= d.path.len ? 1 : 0;
          const ex = flag === 1 ? d.path.px[d.path.n - 1] : d.path.px[0];
          const ey = flag === 1 ? d.path.py[d.path.n - 1] : d.path.py[0];
          const fs = carPortalFlags.get(c.di);
          const portal = (fs && fs.has(flag)) ? pickCarPortal() : null;
          if (portal) {
            logSpawnEvent('car-despawn', ex, ey);
            applyCarPortal(c, portal);
            logSpawnEvent('car-spawn', portal.x, portal.y);
          } else if (junctionClear(c, flag, i) || (c._endT || 0) > 4) {
            // stuck escape: held at the endpoint >4 s (entry point kept
            // "occupied" by turning / creeping traffic) — turn anyway
            c._endT = 0;
            startCarTurn(c, flag);
          } else {
            // give way at the junction: hold at the endpoint until the
            // entry point is clear, then turn (retry next frame)
            c._endT = (c._endT || 0) + dt;
            c.s = flag === 1 ? d.path.len : 0;
            c.v = 0;
          }
        }
      }
      // wheels roll with the ground: integrate ground speed / radius.
      // Mid-turn the turn path advances at t.v (c.v is still the old
      // road speed); a finished turn leaves c.turn null, c.v = t.v.
      c.spin = (c.spin || 0) + (c.turn ? c.turn.v : c.v) * dt / c.wr;
      writeCarMatrix(i, c, dt);
    }
    for (const s of models.carStyles) {
      const cm = carModels[s];
      if (!cm) continue;
      cm.paintMesh.instanceMatrix.needsUpdate = true;
      cm.trimMesh.instanceMatrix.needsUpdate = true;
      if (cm.wheelMesh) {
        cm.wheelMesh.instanceMatrix.needsUpdate = true;
        cm.wheelMesh.geometry.getAttribute('aSpin').needsUpdate = true;
      }
      cm.headMesh.instanceMatrix.needsUpdate = true;
      cm.tailMesh.instanceMatrix.needsUpdate = true;
    }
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
  // Walker spawn portals — footway / pavement ends OUTSIDE the Pajura
  // boundary. A walker that reaches an outside end despawns and reappears at
  // one of these road-end portals (outside the boundary), walking onto the
  // path; ends inside the boundary keep the normal turn-around (no pop in/out).
  const personPortalAll = [];
  function addPersonPortals(items, kind, standYOf) {
    for (const item of items) {
      const pn = item.path.n;
      for (const flag of [0, 1]) {
        const x = flag === 0 ? item.path.px[0] : item.path.px[pn - 1];
        const y = flag === 0 ? item.path.py[0] : item.path.py[pn - 1];
        if (!outsideBnd(x, y)) continue;
        const p = { item, kind, flag, x, y, standY: standYOf(item) };
        personPortalAll.push(p);
      }
    }
  }
  addPersonPortals(walkPaths, 'walk', (wp) => wp.y + 0.02);
  addPersonPortals(edgePaths, 'edge', (ep) => ep.top + 0.01);
  const personSpawnPortals = personPortalAll;
  // Which path ends have a portal in the selection pool — a walker at
  // an end WITHOUT one (inside the boundary) turns around instead; every
  // outside end is a portal, so no walker can vanish and never come back.
  const personPortalFlags = new Map(); // path -> Set of portal flags
  for (const p of personSpawnPortals) {
    let s = personPortalFlags.get(p.item.path);
    if (!s) personPortalFlags.set(p.item.path, (s = new Set()));
    s.add(p.flag);
  }
  // Portal weights — each path's share of walker spawns is proportional
  // to its length (the baseline `distribute` rule), split evenly over that
  // path's portals, so the average density inside Pajura stays put.
  // Weights are finalised after the baseline walker distribution
  // (baseCount, see below). A walker leaves its path only at ends that have
  // a pool portal (k of them; inside ends just turn around), so the outflow
  // rate is count * k * v / (2 L); giving every portal of path i the weight
  // base_i / L_i makes its inflow share k * base_i / L, and the per-path
  // counts relax back to the baseline distribution — same average density
  // inside Pajura.
  const baseCount = new Map(); // path item -> baseline walker count
  const personPortalW = personSpawnPortals.map(() => 0);
  let personPortalWSum = 0;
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

  // Surface Y under a scene point (x, y) for anything standing on the ground:
  // the pavement strip top of a paved road (strips sit above every area
  // ring), else the containing area's ribbon Y (app.js addAreas draws area i
  // at 0.05 + i * 0.00025; skipped/invalid rings still consume an index), else
  // the ground plane. No more constant elevations.
  const GROUND_Y = -0.05; // app.js ground plane
  const areaYOf = (idx) => 0.05 + idx * 0.00025;
  const paveWOf = new Map(); // roadIdx -> pavement strip width (ep.w)
  for (const ep of pavementRoads) paveWOf.set(ep.roadIdx, ep.w);
  function surfaceYAt(x, y) {
    const nr = nearestRoad(x, y, 14);
    if (nr && paveWOf.has(nr.road)) {
      // perpendicular distance to the matched segment's centre line
      const pw = paveWOf.get(nr.road);
      let bestD2 = Infinity;
      for (let i = 0; i < nSegs; i++) {
        if (segR[i] !== nr.road) continue;
        const ax = segAX[i], ay = segAY[i];
        const dx = segBX[i] - ax, dy = segBY[i] - ay;
        const L2 = dx * dx + dy * dy;
        let t = L2 > 1e-12 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        const qx = ax + dx * t - x, qy = ay + dy * t - y;
        const d2 = qx * qx + qy * qy;
        if (d2 < bestD2) bestD2 = d2;
      }
      const dist = Math.sqrt(bestD2);
      // strip spans PAVE_INNER .. PAVE_INNER + PAVE_W outside the kerb line
      if (dist >= nr.w / 2 + PAVE_INNER &&
          dist <= nr.w / 2 + PAVE_INNER + PAVE_W) {
        return nr.y + PAVE_H;
      }
    }
    const areas = data.areas || [];
    for (let i = 0; i < areas.length; i++) {
      const a = areas[i];
      if (!a || !Array.isArray(a.ring) || a.ring.length < 3) continue;
      if (pointInRing(x, y, a.ring)) return areaYOf(i);
    }
    return GROUND_Y;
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
      baseCount.set(wp, n);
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
    // (about one every 22 m of kerb, so streets never look empty), capped
    // by the person budget, spread over BOTH sides of the street and across
    // the pavement width.
    const edgeCounts = distribute(
      Math.round(personTarget * 0.32), edgePaths,
      (ep) => Math.max(3, Math.min(30, Math.round(ep.path.len / 22))));
    for (let ei = 0; ei < edgePaths.length; ei++) {
      const ep = edgePaths[ei];
      const n = edgeCounts[ei];
      baseCount.set(ep, n);
      if (!n) continue;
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
  // Finalise person portal weights from the baseline counts (see the
  // note at personPortalW above). A walker leaves its path only at ends that
  // have a pool portal (k of them — inside ends just turn around), so
  // the outflow rate is count * k * v / (2 L); giving every portal of path i
  // the weight base_i / L_i makes path i's inflow share k * base_i / L, and
  // the per-path counts relax back to the baseline distribution — same
  // average density inside Pajura.
  for (let i = 0; i < personSpawnPortals.length; i++) {
    const p = personSpawnPortals[i];
    const pth = p.item.path;
    const base = baseCount.get(p.item) || 0;
    personPortalW[i] = base / Math.max(pth.len, 1);
    personPortalWSum += personPortalW[i];
  }

  // 22c: wait slots — one per stop-waiter position created below. The
  // periodic refill pass (updatePeople) converts a nearby ordinary walker
  // into a waiter on a free slot: no person is created or destroyed, only
  // converted, so the density stays stable.
  const waitSlotGroups = [];
  let refillT = 0; // accumulator for the waiter refill pass (~10 s cadence)

  {
    // People waiting at/near the stops: they stand on the pavement between
    // the kerb and the shelter, shifting in place. Without them the stops
    // (and any street-level view of them) feel empty.
    // budget from the ACTUAL walker count (spawn drops included): the total
    // stays within personTarget
    let left = Math.max(0, personTarget - people.length);
    const seen = new Set();
    const allPaths = walkPaths.concat(edgePaths);
    const rawStops = (data.stops || []).filter((s) => s && s.p && s.p.length === 2);
    for (const s of rawStops) {
      if (left <= 0) break;
      const key = Math.round(s.p[0] / 6) + ':' + Math.round(s.p[1] / 6);
      if (seen.has(key)) continue;
      seen.add(key);
      // nearest path within 50 m, plus the stop's projection onto it
      let best = null, bestD = 2500;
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
      const group = { stopP: s.p, slots: [] };
      waitSlotGroups.push(group);
      for (let k = 0; k < n; k++) {
        const sBase = Math.min(Math.max(best.s + (k - (n - 1) / 2) * 2.2, 0.5), pth.len - 0.5);
        const off = sgn * ((best.item.w || 2) / 2 + 1.9); // pavement, in front of the shelter
        // keep spawns off other carriageways: nudge along the path; if
        // every nudge fails, keep the slot anyway — a waiter standing on
        // the carriageway edge beats an empty stop (the audit counts it)
        let s0 = sBase;
        for (let tries = 0; tries < 6; tries++) {
          if (tries > 0) s0 = Math.min(Math.max(sBase + (rng() - 0.5) * 6, 0.5), pth.len - 0.5);
          const seg = posAt(pth, s0, 0, _P);
          const dx = pth.segDX[seg], dy = pth.segDY[seg];
          const own = best.item.roadIdx != null ? best.item.roadIdx : -1;
          if (!insideExtendedCarriageway(_P.x + dy * off, _P.y - dx * off, own)) break;
        }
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
        // 22c: record the wait slot + bind it to this waiter
        const wp = people[people.length - 1];
        const slot = {
          path: pth, s: s0, off, y: best.item.top + 0.02,
          roadIdx: wp.roadIdx, group, occupant: wp,
        };
        wp.wslot = slot;
        group.slots.push(slot);
      }
    }
  }

  // Door errands. The periodic errand pass (updatePeople) lets one eligible
  // walker per few sim seconds pick a nearby building door as its
  // destination; when the walk brings it within ENTER_ASSIGN_R of the door it
  // steps off the footway and shrinks at the door (updatePeople). Only doors
  // that a walker's actual line (path + lateral offset) passes close to are
  // picked, so a fade always happens at a door, never mid-street. Doors on a
  // carriageway are never used.
  const doorIdx = [];
  for (let ei = 0; ei < ENTRANCES.length; ei++) {
    const e = ENTRANCES[ei];
    if (!insideCarriageway(e[0], e[1], 0.5)) doorIdx.push(ei);
  }
  // Paths with at least one door within ENTER_ASSIGN_R + 3 of their
  // centreline — the periodic errand pass only considers walkers on these
  // (assignErrand does the exact line-distance check).
  const pathHasDoor = new Set();
  for (const it of walkPaths.concat(edgePaths)) {
    for (const ei of doorIdx) {
      const e = ENTRANCES[ei];
      let best = Infinity;
      for (let i = 0; i < it.path.n - 1; i++) {
        const ax = it.path.px[i], ay = it.path.py[i];
        const bx = it.path.px[i + 1], by = it.path.py[i + 1];
        const dx = bx - ax, dy = by - ay;
        const L2 = dx * dx + dy * dy;
        let t = L2 > 1e-12 ? ((e[0] - ax) * dx + (e[1] - ay) * dy) / L2 : 0;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        const d = Math.hypot(ax + dx * t - e[0], ay + dy * t - e[1]);
        if (d < best) best = d;
      }
      if (best <= ENTER_ASSIGN_R + 3) { pathHasDoor.add(it.path); break; }
    }
  }
  // Arc length of the point on `path` closest to (x, y) (scene coords).
  function projectOnPath(path, x, y) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < path.n - 1; i++) {
      const ax = path.px[i], ay = path.py[i];
      const dx = path.px[i + 1] - ax, dy = path.py[i + 1] - ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 > 1e-12 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const qx = ax + dx * t - x, qy = ay + dy * t - y;
      const d = qx * qx + qy * qy;
      if (d < bestD) { bestD = d; best = path.cum[i] + Math.sqrt(L2) * t; }
    }
    return best;
  }

  // Pick the nearest reachable door for a walker's current line (path +
  // lateral offset); returns false when no door is within ENTER_ASSIGN_R or
  // the approach would cross a carriageway (door on the other side). The
  // walker keeps its footway for good: after the door fade it dwells inside
  // and leaves again at the same door (updatePeople), so no portal is needed.
  function assignErrand(p) {
    if (!doorIdx.length || p.wait) return false;
    const pth = p.path;
    // The walker's current footway position (path + lateral offset): the
    // door must be NEAR it (within ENTER_ASSIGN_R) when the errand is
    // taken, so the walk to the frontage stays short and errands
    // complete within minutes instead of crossing the whole path.
    const s0 = posAt(pth, p.s, p.seg, _P);
    const w0x = _P.x + pth.segDY[s0] * p.off, w0y = _P.y - pth.segDX[s0] * p.off;
    const n = Math.max(2, Math.ceil(pth.len / 2));
    let bestEi = -1, bestD = ENTER_ASSIGN_R, bx = 0, by = 0;
    for (const ei of doorIdx) {
      const e = ENTRANCES[ei];
      if (Math.hypot(e[0] - w0x, e[1] - w0y) > ENTER_ASSIGN_R) continue;
      for (let k = 0; k <= n; k++) {
        const seg = posAt(pth, k / n * pth.len, 0, _P);
        const dx = pth.segDX[seg], dy = pth.segDY[seg];
        const wx = _P.x + dy * p.off, wy = _P.y - dx * p.off;
        const d = Math.hypot(e[0] - wx, e[1] - wy);
        if (d < bestD) { bestD = d; bestEi = ei; bx = wx; by = wy; }
      }
    }
    if (bestEi < 0) return false;
    // the step-off approach must not cross a carriageway
    const e = ENTRANCES[bestEi];
    for (let k = 1; k < 6; k++) {
      const t = k / 6;
      if (insideExtendedCarriageway(
        bx + (e[0] - bx) * t, by + (e[1] - by) * t, -1)) return false;
    }
    p.errand = bestEi;
    return true;
  }

  // Give a walker a door errand (if one is in reach on its line): caches
  // the door's frontage projection and turns the walker towards it (a
  // natural U-turn — keeps the trip short so errands complete in minutes).
  // Returns true when an errand was taken.
  function takeErrand(q) {
    if (!assignErrand(q)) return false;
    const de = ENTRANCES[q.errand];
    if (de) {
      q.errPath = q.path;
      q.errS = projectOnPath(q.path, de[0], de[1]);
      if ((q.errS - q.s) * q.dir < 0) q.dir = -q.dir;
    }
    return true;
  }

  const nPeople = people.length;
  // Street people are BoneDry-generated walkers (web/humans/*.glb, copies of
  // humans/*.glb — the docroot is web/). Each person gets a cloned skinned
  // mesh + AnimationMixer of one of the three variants; updatePeople only
  // records pose/speed per person, renderPeople() (below) drives the
  // clones. The clips are in-place loops baked at 1.30 / 0.78 / 1.95 m/s;
  // playback rate = actual speed / baked speed, frozen while waiting or
  // hidden (riding / inside). GLBs face +X; the traffic yaw convention
  // faces +Z, so each model gets a fixed -PI/2 yaw offset (as walk.js).
  const WALKER_VARIANTS = [
    { url: 'humans/walker_casual.glb', baked: 1.30, weight: 0.5 },
    { url: 'humans/walker_heavy.glb', baked: 0.78, weight: 0.25 },
    { url: 'humans/walker_brisk.glb', baked: 1.95, weight: 0.25 },
  ];
  for (let i = 0; i < nPeople; i++) {
    const p = people[i];
    // Age / sex / size: ~12% children, ~10% teens, ~68% adults, ~10%
    // seniors; heights (GLB ~1.78 m at scale 1) differ by sex and age.
    p.sex = rng() < 0.5 ? 'f' : 'm';
    const ageR = rng();
    p.age = ageR < 0.12 ? 'child' : ageR < 0.22 ? 'teen' : ageR < 0.90 ? 'adult' : 'senior';
    let h;
    if (p.age === 'child') h = 1.10 + rng() * 0.25;
    else if (p.age === 'teen') h = 1.45 + rng() * 0.20;
    else if (p.age === 'senior') h = p.sex === 'f' ? 1.48 + rng() * 0.18 : 1.62 + rng() * 0.20;
    else h = p.sex === 'f' ? 1.52 + rng() * 0.26 : 1.65 + rng() * 0.27;
    p.scale = h / 1.78;
    if (!p.wait) {
      p.speed = p.age === 'child' ? 1.1 + rng() * 0.4
        : p.age === 'teen' ? 1.2 + rng() * 0.6
        : p.age === 'senior' ? 0.8 + rng() * 0.3
        : 1.0 + rng() * 0.7;
    }
    // Children/teens always casual; seniors mostly heavy (slow build);
    // adults spread across the three gait variants.
    if (p.age === 'child' || p.age === 'teen') p.variant = 0;
    else if (p.age === 'senior') p.variant = rng() < 0.55 ? 1 : 0;
    else {
      const r = rng();
      p.variant = r < 0.5 ? 0 : r < 0.75 ? 1 : 2;
    }
    p._px = 0; p._py = 0; p._pz = 0; p._yaw = 0; p._fade = 1;
    p._moving = false; p._speed = 0; p._eff = 0;
  }
  // Per-person outfits: the GLBs ship one outfit each (all blue-grey), so
  // recolor each clone's vertex colours by dominant joint — head/neck skin,
  // chest+arms shirt, pelvis+legs trousers, feet shoes. Skin tone and
  // outfit are drawn per person, so neighbours no longer match.
  const SKIN_TONES = [
    [0.93, 0.78, 0.63], [0.87, 0.68, 0.51], [0.73, 0.53, 0.39],
    [0.57, 0.41, 0.30], [0.43, 0.31, 0.23], [0.31, 0.22, 0.17],
  ];
  // [shirt, trousers, shoes]
  const OUTFITS = [
    [[0.75, 0.28, 0.24], [0.22, 0.25, 0.32], [0.15, 0.14, 0.13]],
    [[0.18, 0.42, 0.55], [0.85, 0.83, 0.78], [0.20, 0.18, 0.16]],
    [[0.25, 0.52, 0.28], [0.20, 0.20, 0.22], [0.35, 0.25, 0.18]],
    [[0.85, 0.72, 0.25], [0.30, 0.28, 0.24], [0.18, 0.17, 0.16]],
    [[0.55, 0.30, 0.65], [0.25, 0.25, 0.30], [0.12, 0.12, 0.12]],
    [[0.90, 0.88, 0.84], [0.35, 0.33, 0.30], [0.25, 0.20, 0.15]],
    [[0.12, 0.12, 0.14], [0.12, 0.12, 0.14], [0.10, 0.10, 0.10]],
    [[0.85, 0.45, 0.20], [0.45, 0.42, 0.35], [0.20, 0.16, 0.12]],
    [[0.20, 0.55, 0.52], [0.30, 0.30, 0.34], [0.16, 0.15, 0.14]],
    [[0.70, 0.70, 0.72], [0.25, 0.28, 0.38], [0.30, 0.24, 0.18]],
    [[0.35, 0.35, 0.40], [0.55, 0.52, 0.45], [0.22, 0.18, 0.14]],
    [[0.92, 0.55, 0.55], [0.20, 0.22, 0.30], [0.15, 0.14, 0.13]],
    [[0.15, 0.30, 0.65], [0.60, 0.58, 0.52], [0.18, 0.17, 0.16]],
    [[0.80, 0.80, 0.78], [0.15, 0.15, 0.16], [0.35, 0.28, 0.20]],
    [[0.45, 0.60, 0.30], [0.28, 0.24, 0.20], [0.14, 0.13, 0.12]],
    [[0.65, 0.25, 0.40], [0.22, 0.22, 0.26], [0.16, 0.15, 0.14]],
  ];
  function recolorPerson(mesh) {
    const geo = mesh.geometry;
    const col = geo.attributes.color;
    const ji = geo.attributes.skinIndex, w = geo.attributes.skinWeight;
    if (!col || !ji || !w) return;
    const bones = mesh.skeleton.bones;
    const skin = SKIN_TONES[(rng() * SKIN_TONES.length) | 0];
    const out = OUTFITS[(rng() * OUTFITS.length) | 0];
    const partColor = (name) => {
      if (name === 'head' || name === 'neck') return skin;
      if (name === 'foot') return out[2];
      if (name === 'pelvis' || name === 'thigh' || name === 'shin') return out[1];
      return out[0]; // chest, upper_arm, forearm, hand
    };
    const jiA = ji.array, wA = w.array;
    const n = col.count;
    for (let v = 0; v < n; v++) {
      let k = 0;
      for (let j = 1; j < 4; j++) if (wA[v * 4 + j] > wA[v * 4 + k]) k = j;
      const c = partColor(bones[jiA[v * 4 + k]].name);
      const jit = 0.92 + rng() * 0.16;
      col.setXYZ(v, Math.min(1, c[0] * jit), Math.min(1, c[1] * jit), Math.min(1, c[2] * jit));
    }
    col.needsUpdate = true;
  }
  const peopleAvatars = new Array(nPeople).fill(null);
  let peopleAvatarsReady = false;
  Promise.all(WALKER_VARIANTS.map((v) => new Promise((resolve) => {
    new GLTFLoader().load(v.url, (gltf) => resolve(gltf), undefined,
      (err) => { console.warn('[traffic] failed to load ' + v.url, err); resolve(null); });
  }))).then((loaded) => {
    if (!loaded.some(Boolean)) return;
    for (let i = 0; i < nPeople; i++) {
      const gltf = loaded[people[i].variant];
      if (!gltf || !gltf.animations || !gltf.animations.length) continue;
      const root = new THREE.Group();
      // SkeletonUtils.clone, NOT gltf.scene.clone(true): SkinnedMesh.clone()
      // builds a detached skeleton (new Bone objects not in the cloned
      // hierarchy), so the skin never deforms and the people render
      // invisible. SkeletonUtils rebinds the clone's skeleton to the
      // cloned bone nodes in the hierarchy.
      const model = cloneSkinned(gltf.scene);
      model.rotation.y = -Math.PI / 2; // GLB faces +X, traffic yaw faces +Z
      model.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = true;
          // Own material per person (clones share the source material);
          // white so the per-person vertex recolor below is what you see.
          o.material = o.material.clone();
          o.material.color.setRGB(1, 1, 1);
          if (o.isSkinnedMesh) {
            o.geometry = o.geometry.clone(); // private copy to recolor
            recolorPerson(o);
          }
        }
      });
      root.add(model);
      root.visible = false;
      group.add(root);
      const mixer = new THREE.AnimationMixer(model);
      const action = mixer.clipAction(gltf.animations[0]);
      action.setLoop(THREE.LoopRepeat);
      action.play();
      peopleAvatars[i] = { root, mixer, baked: WALKER_VARIANTS[people[i].variant].baked,
        seeded: false };
    }
    peopleAvatarsReady = true;
    // Place everyone immediately from the pose recorded by the initial
    // updatePeople(0): GLB loads finish asynchronously, after the first
    // ticks, so without this the crowd stays at the origin until the next
    // tick — and in environments where the animation loop only fires once
    // (headless captures) people never appear at all.
    renderPeople(0);
  });

  // Apply the pose recorded by updatePeople to every loaded avatar.
  function renderPeople(dt) {
    if (!peopleAvatarsReady) return;
    for (let i = 0; i < nPeople; i++) {
      const a = peopleAvatars[i];
      if (!a) continue;
      const p = people[i];
      const s = (p.scale || 1) * p._fade;
      a.root.visible = s > 0.001;
      if (!a.root.visible) continue;
      a.root.position.set(p._px, p._py, p._pz);
      a.root.rotation.y = p._yaw;
      a.root.scale.set(s, s, s);
      if (!a.seeded) { // randomise the walk phase so neighbours don't march in step
        a.seeded = true;
        a.mixer.update(rng() * 1.0);
      }
      // Waiters sway in place (p.s oscillates) but are not walking: play
      // the clip very slowly so the legs shift weight instead of freezing
      // mid-stride while the root translates.
      a.mixer.timeScale = p._moving
        ? Math.min(1.7, Math.max(0.08, p._speed / a.baked))
        : (p.wait ? 0.18 : 0);
      a.mixer.update(dt);
    }
  }

  let simTime = 0;
  let errandT = 0; // accumulator for the periodic door-errand pass
  // Move a walker onto a spawn portal (a footway end outside the boundary)
  // so it walks back in; returns the portal, or null if none exist.
  // Weighted to preserve the baseline per-path counts (see personPortalW).
  function pickPersonPortal() {
    if (!personSpawnPortals.length) return null;
    let r = rng() * personPortalWSum;
    for (let i = 0; i < personSpawnPortals.length; i++) {
      r -= personPortalW[i];
      if (r <= 0) return personSpawnPortals[i];
    }
    return personSpawnPortals[personSpawnPortals.length - 1];
  }
  function applyPersonPortal(p, portal) {
    p.roadIdx = portal.item.roadIdx != null ? portal.item.roadIdx : -1;
    p.path = portal.item.path;
    p.y = portal.standY;
    p.dir = portal.flag === 0 ? 1 : -1; // walk onto the path from the end
    p.s = portal.flag === 0 ? 1 : portal.item.path.len - 1;
    p.seg = 0;
    p.dodge = 0; p.retreatT = 0; // fresh path: no sidestep carried over
    p.enter = null; // done entering: back to walking
    if (portal.kind === 'edge') {
      const side = rng() < 0.5 ? 1 : -1;
      p.off = side * (portal.item.w / 2 + WALKER_KERB - 0.1 + rng() * 1.3);
    } else {
      p.off = (rng() - 0.5) * 2 * Math.max(portal.item.w / 2 - 0.7, 0.2);
    }
    return portal;
  }

  function updatePeople(dt) {
    // Light periodic errand pass: every few sim seconds, one eligible walker
    // may pick a door errand — building entries/exits stay at a few per
    // minute instead of a bulk assignment at startup.
    errandT += dt;
    if (errandT >= ENTER_PERIOD) {
      errandT -= ENTER_PERIOD;
      if (rng() < ENTER_CHANCE) {
        // eligible walkers: on a door-adjacent path, not busy — rebuild the
        // pool each pass (picking random people mostly misses it: only a
        // few paths pass close enough to a door for an errand to work)
        const pool = [];
        for (const q of people) {
          if (!q.wait && !q.enter && q.errand == null && !q.riding &&
              !q.board && !q.alight && pathHasDoor.has(q.path))
            pool.push(q);
        }
        // try up to 10 random pool members until one takes a door errand
        // (a member may still fail — no door within reach nearby — next)
        for (let tries = 0; tries < 10 && pool.length > 0; tries++) {
          if (takeErrand(pool[(rng() * pool.length) | 0])) break;
        }
      }
    }
    // 22c: waiter refill — every ~10 s, each stop group with fewer than two
    // waiters adopts the nearest eligible ordinary walker within 30 m
    // (conversion only: nobody is created or destroyed).
    refillT += dt;
    if (refillT >= WAITER_REFILL_T) {
      refillT -= WAITER_REFILL_T;
      for (const g of waitSlotGroups) {
        let live = 0, free = null;
        for (const sl of g.slots) {
          if (sl.occupant) live++; else if (!free) free = sl;
        }
        if (live >= 2 || !free) continue;
        // nearest eligible walker within 50 m of the stop
        let best = null, bestD = 2500;
        for (const q of people) {
          if (q.wait || q.enter || q.riding || q.board || q.alight) continue;
          if (q.errand != null || q.wslot) continue;
          const sg = posAt(q.path, q.s, q.seg, _P);
          const qdx = q.path.segDX[sg], qdy = q.path.segDY[sg];
          const wx = _P.x + qdy * q.off, wy = _P.y - qdx * q.off;
          const d2 = (wx - g.stopP[0]) * (wx - g.stopP[0]) +
                     (wy - g.stopP[1]) * (wy - g.stopP[1]);
          if (d2 < bestD) { bestD = d2; best = q; }
        }
        if (!best) continue;
        // convert: the walker stands in on the free slot of this stop
        best.wait = true;
        best.speed = 0;
        best.roadIdx = free.roadIdx;
        best.path = free.path;
        best.s = free.s; best.s0 = free.s;
        best.off = free.off; best.y = free.y; best.dodge = 0; best.retreatT = 0;
        best.seg = 0;
        best.dir = rng() < 0.5 ? 1 : -1;
        best.bobF = 1.0 + rng() * 0.8;
        best.wslot = free;
        free.occupant = best;
      }
    }
    for (let i = 0; i < nPeople; i++) {
      const p = people[i];
      p._eff = 0; // effective speed this tick; renderPeople paces the clip to it
      if (p.board) {
        // 22c boarding, mirroring p.enter: phase 0 walks straight from the
        // current world position to the door at BOARD_WALK_V, phase 1
        // shrinks AT the door, then the person rides hidden (p.riding).
        const bd = p.board;
        if (bd.phase === 0) {
          bd.ta += dt;
          if (bd.ta * BOARD_WALK_V >= bd.D) { bd.phase = 1; bd.tf = 0; }
        } else {
          bd.tf += dt / BOARD_FADE_T;
          if (bd.tf >= 1) {
            p.board = null;
            p.riding = bd.b;
            p.wait = false;
            bd.b.passengers++;
          }
        }
      } else if (p.alight) {
        // 22c alighting: phase 0 grows AT the door, phase 1 walks to the
        // stored home pavement point; on arrival the walk state is
        // restored and the person walks on (p.riding stays until then).
        const al = p.alight;
        if (al.phase === 0) {
          al.tf += dt / BOARD_FADE_T;
          if (al.tf >= 1) { al.phase = 1; al.ta = 0; }
        } else {
          al.ta += dt;
          if (al.ta * BOARD_WALK_V >= al.D) {
            const h = al.home;
            p.path = h.path; p.s = h.s; p.off = h.off; p.y = h.y;
            p.seg = 0;
            p.riding = null;
            p.wait = false;
            p.speed = 1.0 + rng() * 0.7; // normal walk speed
            al.b.passengers--;
            p.alight = null;
          }
        }
      } else if (p.riding) {
        // hidden aboard: no state motion; the render below scales to 0
      } else if (p.wait) {
        // stand roughly in place, swaying a little
        p.s = p.s0 + Math.sin(simTime * p.bobF + p.phase) * 0.4;
      } else if (p.enter) {
        // Building entry/exit, five phases — (0) step off the footway
        // towards the door at walking pace, (1) shrink AT the door, (2) dwell
        // inside, (3) grow back at the door, (4) step back onto the footway.
        // The walker never leaves its path: entries and exits balance at the
        // same door and the inside density stays put.
        const en = p.enter;
        if (en.phase === 0) {
          // give way: wait outside a vehicle footprint instead of stepping
          // into a stopped car or bus on the way to the door
          personScenePos(p, _PP);
          if (!personBlockedByVehicle(_PP.x, _PP.y)) {
            en.ta += dt;
            if (en.ta * ENTER_WALK_V >= en.D) { en.phase = 1; en.tf = 0; }
          }
        } else if (en.phase === 1) {
          en.tf += dt / ENTER_FADE_T;
          if (en.tf >= 1) {
            logSpawnEvent('person-enter', en.x, en.y);
            en.phase = 2; // inside the building
            en.tw = ENTER_DWELL_T * (0.5 + rng());
          }
        } else if (en.phase === 2) {
          en.tw -= dt;
          if (en.tw <= 0) {
            en.phase = 3; en.tf = 0;
            logSpawnEvent('person-exit', en.x, en.y);
          }
        } else if (en.phase === 3) {
          en.tf += dt / ENTER_FADE_T;
          if (en.tf >= 1) { en.phase = 4; en.ta = 0; }
        } else {
          personScenePos(p, _PP);
          if (!personBlockedByVehicle(_PP.x, _PP.y)) {
            en.ta += dt;
            if (en.ta * ENTER_WALK_V >= en.D) {
              // back on the footway where the step-off started: p.s is
              // unchanged, so the walk simply resumes (seamless)
              p.enter = null;
              p.errand = null;
              p.errPath = null;
            }
          }
        }
      } else if (p.retreatT > 0) {
        // Retreat lock: keep walking back after a no-escape reversal so a
        // second vehicle behind cannot flip the walker straight back.
        p.retreatT -= dt;
        p.s += p.dir * p.speed * dt;
        p._eff = p.speed;
      } else {
        // Give way: keep separation from neighbours on the same footway
        // (follow the walker ahead, ease off head-on), pause when a vehicle
        // is alongside, and never step into a building footprint.
        let eff = p.speed;
        p._hold = null;
        for (const o of people) {
          if (o === p || o.riding || o.board || o.alight || o.enter) continue;
          if (o.path !== p.path) continue;
          const gap = (o.s - p.s) * p.dir;
          if (o.dir === p.dir) {
            if (gap > 0.3 && gap < 2.2 && Math.abs(o.off - p.off) < 1.0) {
              if (gap < 1.0) p._hold = 'neigh';
              eff = Math.min(eff, gap < 1.0 ? 0 : 0.6);
            }
          } else if (Math.abs(gap) < 1.5 && Math.abs(o.off - p.off) < 0.8) {
            eff = Math.min(eff, 0.4);
          }
        }
        if (eff > 0 && dt > 0) {
          // Pause at the *next* position inside a vehicle footprint or its
          // approach zone, so a walker never steps into a stopped car's or
          // bus's body — and can walk out if a vehicle overshot into it.
          // A stopped vehicle only blocks its footprint (3.55 m for a car),
          // while a car brakes for a walker at 4.05 m: a walker that steps
          // into the 0.5 m dead band between them freezes the car, which
          // freezes the walker. Sidestep instead: try a lateral dodge
          // (p.dodge, relative to p.off) that clears the vehicle, then
          // drift back to the pavement once the way is clear.
          const sNew = p.s + p.dir * eff * dt;
          const segN = posAt(p.path, sNew, p.seg, _P);
          const dxN = p.path.segDX[segN], dyN = p.path.segDY[segN];
          const tryOff = (dodge) => {
            const cx = _P.x + dyN * (p.off + dodge);
            const cy = _P.y - dxN * (p.off + dodge);
            return !insideAnyBuilding(cx, cy) && !personBlockedByVehicle(cx, cy);
          };
          const cur = p.dodge || 0;
          const decayed = cur - Math.sign(cur) * Math.min(Math.abs(cur), 3 * dt);
          let chosen = null;
          if (tryOff(decayed)) chosen = decayed;
          else for (const d of [1.6, -1.6, 2.4, -2.4, 3.2, -3.2]) {
            if (tryOff(d)) { chosen = d; break; }
          }
          if (chosen == null) {
            // No lateral escape: the walker is sandwiched between a vehicle
            // and a building, or between two vehicles. Freezing here holds
            // the car (and everyone queued behind the walker) forever, so
            // walk back the way we came instead — the path behind is by
            // construction walkable, and retreating leaves the car's
            // braking band. The end-of-path turn then sends us out again.
            p._hold = 'retreat';
            p.dir = -p.dir;
            p.dodge = 0;
            p.retreatT = 1.2;
            eff = p.speed;
          } else p.dodge = chosen;
        }
        p.s += p.dir * eff * dt;
        p._eff = eff;
        if (p.s >= p.path.len - 0.3 || p.s <= 0.3) {
          // At a path end that has a spawn portal (an outside end) the
          // walker despawns and reappears at a portal (outside, walking in);
          // any other end it turns around (a turn, not a pop in/out).
          const flag = p.s >= p.path.len - 0.3 ? 1 : 0;
          const pn = p.path.n;
          const ex = flag === 1 ? p.path.px[pn - 1] : p.path.px[0];
          const ey = flag === 1 ? p.path.py[pn - 1] : p.path.py[0];
          const fs = personPortalFlags.get(p.path);
          let portal = (fs && fs.has(flag)) ? pickPersonPortal() : null;
          if (portal) {
            // Spawn deconfliction: never respawn a walker into a vehicle's
            // approach zone — a car braking from 10 m/s needs ~14 m, so a
            // spawn 11 m ahead is inside its stopping distance. Test the
            // actual spawn position (portal endpoint + random lateral
            // offset), not the portal centreline: an edge-path walker can
            // spawn ~9 m off the centreline, straight into a car's lane.
            // Turn around at this end instead and retry on the next walk.
            const save = { roadIdx: p.roadIdx, path: p.path, y: p.y,
              dir: p.dir, s: p.s, seg: p.seg, off: p.off, enter: p.enter };
            applyPersonPortal(p, portal);
            personScenePos(p, _PP);
            if (personBlockedByVehicle(_PP.x, _PP.y)) {
              Object.assign(p, save);
              portal = null;
            } else {
              logSpawnEvent('person-despawn', ex, ey);
              logSpawnEvent('person-spawn', _PP.x, _PP.y);
              // the old door errand belonged to the old path; try a fresh
              // one on the new walk (the periodic pass picks the rest)
              p.errand = null;
              takeErrand(p);
            }
          }
          if (!portal) {
            if (flag === 1) { p.s = p.path.len - 0.3; p.dir = -1; }
            else { p.s = 0.3; p.dir = 1; }
          }
        } else if (p.errand != null) {
          // Heading for a building door — walk to the door's frontage
          // (its projection on the current path), then step off the footway
          // and enter; the shrink itself happens AT the door, never
          // mid-street. The projection is cached per path (walkers change
          // path when they respawn outside).
          const e = ENTRANCES[p.errand];
          if (e) {
            if (p.errPath !== p.path) {
              p.errPath = p.path;
              p.errS = projectOnPath(p.path, e[0], e[1]);
            }
            const gap = (p.errS - p.s) * p.dir; // > 0 while walking towards it
            if (gap >= 0 && gap <= 1.5) {
              const seg = posAt(p.path, p.s, p.seg, _P);
              const dx = p.path.segDX[seg], dy = p.path.segDY[seg];
              const wx = _P.x + dy * (p.off + (p.dodge || 0)),
                    wy = _P.y - dx * (p.off + (p.dodge || 0));
              const tdx = e[0] - wx, tdy = e[1] - wy; // scene-coords vector
              const dist = Math.hypot(tdx, tdy);
              if (dist > 1e-6 && dist <= ENTER_ASSIGN_R + 1.5) {
                p.enter = {
                  phase: 0, ta: 0, tf: 0, D: dist,
                  ux: tdx / dist, uz: -tdy / dist, // world unit vector
                  wx0: wx, wz0: -wy, x: e[0], y: e[1],
                };
              } else if (dist > ENTER_ASSIGN_R + 3) {
                p.errand = null; // door out of reach on this path: give up
                p.errPath = null;
              }
            }
          }
        }
      }
      const seg = posAt(p.path, p.s, p.seg, _P);
      p.seg = seg;
      const dx = p.path.segDX[seg], dy = p.path.segDY[seg];
      // fixed side of the street: the offset uses the segment direction only
      // (plus p.dodge, the temporary sidestep around a stopped vehicle)
      const rx = dy * (p.off + (p.dodge || 0)), ry = -dx * (p.off + (p.dodge || 0));
      const yaw = Math.atan2(dx * p.dir, -dy * p.dir);
      let px = _P.x + rx, py = p.y, pz = -(_P.y + ry);
      let scale = 1, yawD = yaw;
      if (p.board) {
        // 22c: phase 0 steps to the door (facing it); phase 1 shrinks AT
        // the door — the fade never happens mid-street.
        const bd = p.board;
        if (bd.phase === 0) {
          const step = Math.min(bd.D, bd.ta * BOARD_WALK_V);
          px = bd.wx0 + bd.ux * step;
          pz = bd.wz0 + bd.uz * step;
          yawD = Math.atan2(bd.ux, -bd.uz);
        } else {
          px = bd.x; pz = -bd.y;
          scale = Math.max(0, 1 - bd.tf);
        }
      } else if (p.alight) {
        // 22c: phase 0 grows AT the door; phase 1 walks door -> home.
        const al = p.alight;
        if (al.phase === 0) {
          px = al.x; pz = -al.y;
          scale = Math.min(1, al.tf);
        } else {
          const step = Math.min(al.D, al.ta * BOARD_WALK_V);
          px = al.x + al.ux * step;
          pz = -al.y + al.uz * step;
          yawD = Math.atan2(al.ux, -al.uz);
        }
      } else if (p.riding) {
        scale = 0; // hidden aboard the bus
      }
      if (p.enter) {
        // Phase 0 steps off the footway towards the door (facing it); phase
        // 1 shrinks AT the door; phase 2 stays hidden inside; phase 3 grows
        // back at the door (facing away); phase 4 steps back onto the
        // footway — the fade never happens mid-street.
        const en = p.enter;
        const away = en.phase === 3 || en.phase === 4;
        yawD = away ? Math.atan2(-en.ux, en.uz) : Math.atan2(en.ux, -en.uz);
        if (en.phase === 0) {
          const step = Math.min(en.D, en.ta * ENTER_WALK_V);
          px = en.wx0 + en.ux * step;
          pz = en.wz0 + en.uz * step;
        } else if (en.phase === 4) {
          const step = Math.min(en.D, en.ta * ENTER_WALK_V);
          px = en.x - en.ux * step;
          pz = -en.y - en.uz * step;
        } else {
          px = en.x; pz = -en.y;
          scale = en.phase === 1 ? Math.max(0, 1 - en.tf)
            : en.phase === 2 ? 0 : Math.max(0, en.tf);
        }
      }
      // Record the pose for renderPeople (GLB avatars); _fade shrinks the
      // person at doors / aboard vehicles instead of the old zero matrix.
      p._px = px; p._py = py; p._pz = pz; p._yaw = yawD; p._fade = scale;
      // Door phases walk at 1.2 m/s; plain walkers use the effective speed
      // actually achieved this tick (neighbour/vehicle caps included), so
      // the clip's stride rate matches ground speed instead of sliding.
      const doorWalk = (p.board && p.board.phase === 0) ||
        (p.alight && p.alight.phase === 1) ||
        (p.enter && (p.enter.phase === 0 || p.enter.phase === 4));
      p._moving = !p.wait && !p.riding && (doorWalk || (p._eff || 0) > 0.02);
      p._speed = doorWalk ? 1.2 : (p._eff || 0);
    }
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

  // Box-car average over w vertices (edge-replicated). Spreads single-vertex
  // steps in a per-vertex array into ramps ~w/2 vertices wide, so a vehicle
  // crossing one never has to cover the whole step in a single ~0.5 m
  // segment (22a3: lane-width quantisation and elevation seams otherwise
  // put up to ~1.1 m of sideways/vertical motion into one step, past the
  // no-teleport bound). Constant and linear stretches are untouched.
  function boxcar(a, w) {
    const n = a.length;
    if (n < 3) return a;
    const half = w >> 1, out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, m = 0;
      for (let j = i - half; j <= i + half; j++) {
        s += a[j < 0 ? 0 : (j > n - 1 ? n - 1 : j)];
        m++;
      }
      out[i] = s / m;
    }
    return out;
  }

  // OSM transit entries are single-direction: the same mode+ref listed more
  // than once is a directional pair (reversed polylines), so each entry
  // spawns vehicles for its own direction only — no [1, -1] doubling.
  const entryCount = new Map();
  for (const t of transit) {
    const key = t.mode + ':' + (t.ref != null ? t.ref : '');
    entryCount.set(key, (entryCount.get(key) || 0) + 1);
  }
  // routes with vehicles
  const routes = [];
  for (const t of transit) {
    // 18 m articulated: every bend becomes a wide fillet arc (R 10-12 m),
    // resampled ~0.5 m so the heading interpolates smoothly along it.
    const fPts = filletPoly(t.pts, 11, 0.5);
    const path = makePath(fPts);
    if (path.len < 100) continue;
    const ref = t.ref != null ? String(t.ref) : '';
    const route = {
      mode: t.mode, ref,
      directional: (entryCount.get(t.mode + ':' + ref) || 0) >= 2,
      // baseYs/laneOffs smoothed over ~9 vertices (22a3): nearestRoad width
      // quantisation and elevation switches land as single-vertex steps on
      // the ~0.5 m resample; unsmoothed they force up to ~1.1 m of lateral /
      // vertical motion into one step (the no-teleport bound). The box-car
      // ramps the step out over ~4.5 m instead.
      path, baseYs: boxcar(vertexYs(fPts), 8),
      lim: curvatureLimits(path, 0.5),
      speed: t.mode === 'tram' ? 8 : 9.5,
      stops: [],
      stopInfo: [], // 22c: parallel { s, name, mode, p } per stops entry
      loopS: -1, // arc length of a terminal loop's start, -1 = none
      loopPt: null, // raw vertex the loop ring starts/ends at (scene coords)
      headPt: [t.pts[0][0], t.pts[0][1]], // raw first / last vertices
      tailPt: [t.pts[t.pts.length - 1][0], t.pts[t.pts.length - 1][1]],
      headLoop: null, // donor route whose tail ring starts at this route's head
      tailLoop: null, // donor route whose tail ring starts at this route's tail
    };
    // right-hand lane offset per vertex: trolleybuses drive on their own side
    // of the road, one lane right of the centre line (w/4, clamped); trams
    // stay on the centre (track) line.
    route.laneOffs = new Float64Array(fPts.length);
    if (t.mode !== 'tram') {
      for (let i = 0; i < fPts.length; i++) {
        const nr = nearestRoad(fPts[i][0], fPts[i][1], 40);
        route.laneOffs[i] = Math.min(Math.max((nr ? nr.w : 8) / 4, 1.8), 4.0);
      }
      route.laneOffs = boxcar(route.laneOffs, 8);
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
      // strict <: a stop exactly 30 m from every segment is NOT served (the
      // old <= let phantom s=0 stops in from routes that merely pass near)
      if (bestD < 30 * 30) {
        route.stops.push(bestS);
        route.stopInfo.push({ s: bestS, name: s.name, mode: s.mode, p: s.p });
      }
    }
    // Terminal-loop detection (trolleybus 86 around the retail complex): if
    // the LAST vertex repeats an earlier one and the tail ring is long
    // enough, remember the arc length of that earlier vertex (projected onto
    // the filleted path). Vehicles flip direction THERE and retrace the
    // approach ("leave the way they came") instead of U-turning into a
    // reverse = clockwise re-drive of the ring.
    {
      const raw = t.pts, rn = raw.length;
      let k = -1;
      for (let i = 0; i < rn - 1; i++) {
        if (Math.hypot(raw[i][0] - raw[rn - 1][0],
                       raw[i][1] - raw[rn - 1][1]) < 0.5) { k = i; break; }
      }
      if (k > 0 && rn - 1 - k >= 8) {
        let bestS = -1, bestD = Infinity;
        for (let i = 0; i < path.n - 2; i++) { // skip the last segment (the end itself)
          const ax = path.px[i], ay = path.py[i];
          const ex = path.px[i + 1] - ax, ey = path.py[i + 1] - ay;
          const L2 = ex * ex + ey * ey;
          let u = L2 > 1e-12
            ? ((raw[k][0] - ax) * ex + (raw[k][1] - ay) * ey) / L2 : 0;
          if (u < 0) u = 0; else if (u > 1) u = 1;
          const qx = ax + ex * u - raw[k][0], qy = ay + ey * u - raw[k][1];
          const d2 = qx * qx + qy * qy;
          if (d2 < bestD) { bestD = d2; bestS = path.cum[i] + Math.sqrt(L2) * u; }
        }
        if (bestS >= 0 && bestS < path.len - 10) {
          route.loopS = bestS;
          route.loopPt = [raw[k][0], raw[k][1]];
        }
      }
    }
    routes.push(route);
  }
  // Borrowed terminal loops (trolleybus 86 Dridu -> Arena): the ring around
  // the retail complex is listed in the data only in the Arena -> Dridu
  // polyline, so the return direction's route has no loopS of its own and
  // its buses took the U-turn swing at the junction instead of driving
  // the ring counter-clockwise. A route whose head (or tail) coincides
  // with a same-line donor's loop start borrows the donor's ring as a
  // detour at that end: arriving at the junction it drives the ring
  // forward (same direction as the donor), then leaves on its own route.
  // Heading continuity is required so a borrowed ring can never force a
  // sharp entry flip.
  for (const r of routes) {
    if (r.loopS >= 0) continue;
    for (const d of routes) {
      if (d === r || d.loopS < 0 || !d.loopPt ||
          d.mode !== r.mode || d.ref !== r.ref) continue;
      const seg = segAt(d.path, d.loopS, 0);
      const ddx = d.path.segDX[seg], ddy = d.path.segDY[seg];
      const near = (p) => Math.hypot(p[0] - d.loopPt[0], p[1] - d.loopPt[1]) < 2;
      // head: arriving bus travels -segDX[0] (dir = -1) into the junction
      if (!r.headLoop && near(r.headPt) &&
          (-r.path.segDX[0]) * ddx + (-r.path.segDY[0]) * ddy > 0.5) {
        r.headLoop = d;
      }
      // tail: arriving bus travels +segDX[n-2] (dir = +1) into the junction
      const n = r.path.n;
      if (!r.tailLoop && near(r.tailPt) &&
          r.path.segDX[n - 2] * ddx + r.path.segDY[n - 2] * ddy > 0.5) {
        r.tailLoop = d;
      }
    }
  }
  const buses = [];
  const spawnedBusPts = []; // centre points of already spawned buses
  for (const r of routes) {
    // ~one vehicle per 300 m of route in EACH direction, each on its own side
    // of the road (right-hand traffic). A directional entry (same mode+ref
    // listed twice in the data) covers one direction: spawn once.
    const perDir = Math.max(1, Math.round(r.path.len / 300));
    for (const dir of r.directional ? [1] : [1, -1]) {
      for (let k = 0; k < perDir; k++) {
        const spd = r.speed * (0.9 + rng() * 0.2);
        let s0 = (k + 0.5) / perDir * r.path.len;
        // routes sharing a corridor spawn independently: shift along the
        // route until the centre point is clear of other spawned buses
        for (let attempt = 0; attempt < 8; attempt++) {
          posAt(r.path, s0, 0, _P);
          let ok = true;
          for (const o of spawnedBusPts) {
            if (Math.hypot(o.x - _P.x, o.y - _P.y) < (o.dir === dir ? 22 : 12)) {
              ok = false; break;
            }
          }
          if (ok) break;
          s0 = Math.min(Math.max(s0 + (attempt % 2 ? 1 : -1) * (20 + attempt * 10), 10),
            r.path.len - 10);
        }
        posAt(r.path, s0, 0, _P);
        spawnedBusPts.push({ x: _P.x, y: _P.y, dir });
        buses.push({
          route: r,
          s: s0,
          dir,
          speed: spd,
          // spawn at the curvature-limit speed for the spawn point
          v: spd * Math.min(1, r.lim[segAt(r.path, s0, 0)] || 1),
          seg: 0, dwell: 0,
          loopRun: null, // borrowed terminal-loop detour {donor, s, seg, atHead}
          avatarHold: false, // 22f: walk-mode avatar boarding/alighting — freeze the dwell
          served: new Float64Array(r.stops.length).fill(-99),
          // 22c: stop holds + boarding/alighting state
          passengers: 0,
          holdS: null,   // arc position of the current hold point
          stopIdx: null, // index into r.stops of the stop being served
          dwellCap: 0,   // hard cap for the current dwell (extension bound)
          holdT0: 0,     // simTime of the current hold entry
          holds: new Int32Array(r.stops.length),
          holdT: new Float64Array(r.stops.length).fill(-99),
          doors: [[0, 0], [0, 0], [0, 0]], // scene-coord door positions, per frame: [middle, rear, front]
          doorOpen: 0,   // 24: 0..1 slide-open amount (eased toward the hold state)
          lastPose: { x: 0, y: 0, yaw: 0 },
          color: r.mode === 'tram'
            ? models.colors.tram[(rng() * models.colors.tram.length) | 0]
            : models.colors.trolleyStripes[(rng() * models.colors.trolleyStripes.length) | 0],
          // articulated rear section: trailer state (heading + axle position)
          tr: { init: false, th: 0, ax: 0, ay: 0 },
          spinF: 0, spinR: 0, prevRc: null, // wheel spin angles (rad), aSpin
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
  // per-route per-direction vehicle counts (one direction per directional entry)
  {
    const perRoute = new Map();
    for (const b of buses) {
      const key = b.route.mode + ':' + b.route.ref +
        (b.route.directional ? ' dir=' + (b.dir > 0 ? '+' : '-') : ' both');
      perRoute.set(key, (perRoute.get(key) || 0) + 1);
    }
    const parts = [];
    for (const kv of perRoute) parts.push(kv[0] + '=' + kv[1]);
    console.log('[traffic] vehicles per route/dir: ' + parts.join(', '));
  }
  // 18 m articulated trolleybuses and trams from models.js: trolleybus
  // poles reach BUS_WIRE_Y, the tram pantograph its contact wire. Different
  // roof gear, so separate instanced meshes sharing the models.js material.
  // Livery: trolleybuses are Bucharest green with a white stripe; trams are
  // white with a per-instance yellow / red stripe (yellow-white / red-white).
  // Both carry a lit route display showing the route's OWN ref (per-ref
  // instanced planes below, via models.routeDisplay).
  // Geometries/materials belong to models.js — never push through makeInstanced().
  const trolMod = models.trolleybus();
  const tramMod = models.tram();
  const busFront = trolMod.dims.len / 2; // 9 m: headlight beams start here
  const mkBusMesh = (geom, mat, count, name, shadow) => {
    const mesh = new THREE.InstancedMesh(geom, mat, Math.max(count, 1));
    mesh.name = name;
    mesh.count = count;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    if (shadow) { mesh.castShadow = true; mesh.receiveShadow = true; }
    group.add(mesh);
    return mesh;
  };
  // Articulated rear section: models.js returns ONE rigid 18 m geometry per
  // livery part. Split every part at the bellows joint (z = -2.0) so the
  // rear half (z < -2.0, incl. the trailer axle at z = -5.9) can be
  // instanced separately and driven with trailer kinematics — its axle
  // chases the hitch point behind the front section — instead of tracking
  // the path rigidly. Triangles wholly on one side move over; triangles
  // crossing the plane are clipped (Sutherland-Hodgman) and re-fanned.
  const BUS_SPLIT_Z = -2.0;
  function splitGeomZ(geom, zCut) {
    const names = ['position', 'normal', 'uv', 'color', 'aSlide', 'aWheel']
      .filter((nm) => geom.attributes[nm]);
    const acc = [names.map(() => []), names.map(() => [])]; // [front, rear]
    const pa = geom.attributes.position.array;
    const nTri = Math.floor(geom.attributes.position.count / 3);
    // vertex descriptor: flat index (number) or an edge lerp {a, b, t}
    const vertVals = (d) => names.map((nm) => {
      const at = geom.attributes[nm], sz = at.itemSize;
      const row = [];
      if (typeof d === 'number') {
        const base = d * sz;
        for (let k = 0; k < sz; k++) row.push(at.array[base + k]);
      } else {
        const ba = d.a * sz, bb = d.b * sz;
        for (let k = 0; k < sz; k++) {
          row.push(at.array[ba + k] + (at.array[bb + k] - at.array[ba + k]) * d.t);
        }
      }
      return row;
    });
    const emit = (side, poly) => {
      for (let i = 1; i + 1 < poly.length; i++) {
        const vals = [vertVals(poly[0]), vertVals(poly[i]), vertVals(poly[i + 1])];
        for (let v = 0; v < 3; v++) {
          for (let ai = 0; ai < names.length; ai++) {
            const row = vals[v][ai];
            for (let k = 0; k < row.length; k++) acc[side][ai].push(row[k]);
          }
        }
      }
    };
    for (let t = 0; t < nTri; t++) {
      const i0 = t * 3;
      const tris = [i0, i0 + 1, i0 + 2];
      const zs = [pa[i0 * 3 + 2], pa[(i0 + 1) * 3 + 2], pa[(i0 + 2) * 3 + 2]];
      const minZ = Math.min(zs[0], zs[1], zs[2]);
      const maxZ = Math.max(zs[0], zs[1], zs[2]);
      if (minZ >= zCut) { emit(0, tris); continue; }
      if (maxZ <= zCut) { emit(1, tris); continue; }
      // crosses the plane: clip once per side
      for (const side of [0, 1]) {
        const above = side === 0;
        const poly = [];
        for (let i = 0; i < 3; i++) {
          const a = tris[i], b = tris[(i + 1) % 3];
          const za = pa[a * 3 + 2], zb = pa[b * 3 + 2];
          const aIn = above ? za >= zCut : za <= zCut;
          const bIn = above ? zb >= zCut : zb <= zCut;
          if (aIn) poly.push(a);
          if (aIn !== bIn && Math.abs(zb - za) > 1e-12) {
            poly.push({ a, b, t: (zCut - za) / (zb - za) });
          }
        }
        if (poly.length >= 3) emit(side, poly);
      }
    }
    const mk = (side) => {
      const g = new THREE.BufferGeometry();
      for (let ai = 0; ai < names.length; ai++) {
        const src = geom.attributes[names[ai]];
        g.setAttribute(names[ai],
          new THREE.BufferAttribute(new Float32Array(acc[side][ai]), src.itemSize));
      }
      disposables.push(g);
      return g;
    };
    return { front: mk(0), rear: mk(1) };
  }
  const trolSplit = {
    paint: splitGeomZ(trolMod.paint, BUS_SPLIT_Z),
    trim: splitGeomZ(trolMod.trim, BUS_SPLIT_Z),
    wheels: splitGeomZ(trolMod.wheels, BUS_SPLIT_Z),
    stripe: splitGeomZ(trolMod.stripe, BUS_SPLIT_Z),
    doors: splitGeomZ(trolMod.doors, BUS_SPLIT_Z),
    glass: splitGeomZ(trolMod.glass, BUS_SPLIT_Z),
    interior: splitGeomZ(trolMod.interior, BUS_SPLIT_Z),
  };
  const tramSplit = {
    paint: splitGeomZ(tramMod.paint, BUS_SPLIT_Z),
    trim: splitGeomZ(tramMod.trim, BUS_SPLIT_Z),
    wheels: splitGeomZ(tramMod.wheels, BUS_SPLIT_Z),
    stripe: splitGeomZ(tramMod.stripe, BUS_SPLIT_Z),
    doors: splitGeomZ(tramMod.doors, BUS_SPLIT_Z),
    glass: splitGeomZ(tramMod.glass, BUS_SPLIT_Z),
    interior: splitGeomZ(tramMod.interior, BUS_SPLIT_Z),
  };
  // Front meshes use the split FRONT halves only; the rear halves are drawn
  // separately (below) with trailer kinematics. Using the unsplit geometry
  // here drew the rear section twice — once rigid with the front and once
  // trailing behind it.
  const trolPaint = mkBusMesh(trolSplit.paint.front, trolMod.material, nTrol,
    'traffic-trolleybuses', true);
  const trolTrim = mkBusMesh(trolSplit.trim.front, trolMod.material, nTrol,
    'traffic-trolleybus-trims', true);
  const trolStripe = mkBusMesh(trolSplit.stripe.front, trolMod.material, nTrol,
    'traffic-trolleybus-stripes', true);
  const tramPaint = mkBusMesh(tramSplit.paint.front, tramMod.material, nTram,
    'traffic-trams', true);
  const tramTrim = mkBusMesh(tramSplit.trim.front, tramMod.material, nTram,
    'traffic-trams-trims', true);
  const tramStripe = mkBusMesh(tramSplit.stripe.front, tramMod.material, nTram,
    'traffic-trams-stripes', true);
  // rear (trailer) sections: same counts, driven by their own kinematics
  const trolPaintR = mkBusMesh(trolSplit.paint.rear, trolMod.material, nTrol,
    'traffic-trolleybuses-rear', true);
  const trolTrimR = mkBusMesh(trolSplit.trim.rear, trolMod.material, nTrol,
    'traffic-trolleybus-trims-rear', true);
  const trolStripeR = mkBusMesh(trolSplit.stripe.rear, trolMod.material, nTrol,
    'traffic-trolleybus-stripes-rear', true);
  const tramPaintR = mkBusMesh(tramSplit.paint.rear, tramMod.material, nTram,
    'traffic-trams-rear', true);
  const tramTrimR = mkBusMesh(tramSplit.trim.rear, tramMod.material, nTram,
    'traffic-trams-trims-rear', true);
  const tramStripeR = mkBusMesh(tramSplit.stripe.rear, tramMod.material, nTram,
    'traffic-trams-stripes-rear', true);
  // glazing + interior: glass is transparent (renderOrder above opaque so
  // the interior behind it blends in; depthWrite off in the material)
  const trolGlass = mkBusMesh(trolSplit.glass.front, trolMod.glassMaterial, nTrol,
    'traffic-trolleybus-glass', false);
  const trolGlassR = mkBusMesh(trolSplit.glass.rear, trolMod.glassMaterial, nTrol,
    'traffic-trolleybus-glass-rear', false);
  const trolInt = mkBusMesh(trolSplit.interior.front, trolMod.interiorMaterial, nTrol,
    'traffic-trolleybus-interior', true);
  const trolIntR = mkBusMesh(trolSplit.interior.rear, trolMod.interiorMaterial, nTrol,
    'traffic-trolleybus-interior-rear', true);
  const tramGlass = mkBusMesh(tramSplit.glass.front, tramMod.glassMaterial, nTram,
    'traffic-tram-glass', false);
  const tramGlassR = mkBusMesh(tramSplit.glass.rear, tramMod.glassMaterial, nTram,
    'traffic-tram-glass-rear', false);
  const tramInt = mkBusMesh(tramSplit.interior.front, tramMod.interiorMaterial, nTram,
    'traffic-tram-interior', true);
  const tramIntR = mkBusMesh(tramSplit.interior.rear, tramMod.interiorMaterial, nTram,
    'traffic-tram-interior-rear', true);
  for (const g of [trolGlass, trolGlassR, tramGlass, tramGlassR]) g.renderOrder = 3;
  // 24: doors — ONE instance per vehicle (all of its leaves live in the
  // geometry, tagged aSlide; the shader slides them apart by the per-
  // instance aOpen, 0..1). Front-section leaves ride the front matrix,
  // rear-section leaves the trailer matrix. models.js bakes the leaves at
  // their CLOSED positions; aOpen = 0 reproduces the old static look.
  const mkDoorMesh = (geom, mat, count, name) => {
    if (!geom) return null;
    const mesh = mkBusMesh(geom, mat, count, name, true);
    const aOpen = new THREE.InstancedBufferAttribute(
      new Float32Array(Math.max(count, 1)), 1);
    aOpen.setUsage(THREE.DynamicDrawUsage);
    geom.setAttribute('aOpen', aOpen);
    return mesh;
  };
  const trolDoorF = mkDoorMesh(trolSplit.doors.front, trolMod.doorMaterial,
    nTrol, 'traffic-trolleybus-doors');
  const trolDoorR = mkDoorMesh(trolSplit.doors.rear, trolMod.doorMaterial,
    nTrol, 'traffic-trolleybus-doors-rear');
  const tramDoorF = mkDoorMesh(tramSplit.doors.front, tramMod.doorMaterial,
    nTram, 'traffic-trams-doors');
  const tramDoorR = mkDoorMesh(tramSplit.doors.rear, tramMod.doorMaterial,
    nTram, 'traffic-trams-doors-rear');
  // wheels: front axles ride the front matrix, trailer axle the rear
  // matrix; per-instance aSpin written by updateBuses (like aOpen above)
  const mkWheelMesh = (geom, mat, count, name) => {
    const mesh = mkBusMesh(geom, mat, count, name, true);
    const aSpin = new THREE.InstancedBufferAttribute(
      new Float32Array(Math.max(count, 1)), 1);
    aSpin.setUsage(THREE.DynamicDrawUsage);
    geom.setAttribute('aSpin', aSpin);
    return mesh;
  };
  const trolWheelF = mkWheelMesh(trolSplit.wheels.front, trolMod.wheelMaterial,
    nTrol, 'traffic-trolleybus-wheels');
  const trolWheelR = mkWheelMesh(trolSplit.wheels.rear, trolMod.wheelMaterial,
    nTrol, 'traffic-trolleybus-wheels-rear');
  const tramWheelF = mkWheelMesh(tramSplit.wheels.front, tramMod.wheelMaterial,
    nTram, 'traffic-tram-wheels');
  const tramWheelR = mkWheelMesh(tramSplit.wheels.rear, tramMod.wheelMaterial,
    nTram, 'traffic-tram-wheels-rear');
  const wheelMeshes = [trolWheelF, trolWheelR, tramWheelF, tramWheelR];
  const doorMeshes = [trolDoorF, trolDoorR, tramDoorF, tramDoorR]
    .filter(Boolean);
  // doorMat is transparent (see-through leaves): draw after the opaque
  // interior like the glass, and don't let a leaf cast a solid shadow
  for (const m of doorMeshes) { m.renderOrder = 3; m.castShadow = false; }
  // Route displays: one instanced plane per (mode, ref) showing that route's
  // OWN number (models.routeDisplay caches geometry + material per text).
  // Trams get one too: the display plane (y 2.60, z 9.06) fits the 18 m body.
  const displayMeshes = new Map(); // mode:ref -> { mesh, next }
  const dispTotal = new Map();
  for (const b of buses) {
    const key = b.route.mode + ':' + b.route.ref;
    dispTotal.set(key, (dispTotal.get(key) || 0) + 1);
  }
  {
    let ti = 0, mi = 0;
    for (const b of buses) {
      if (b.route.mode === 'tram') {
        // white body + per-instance yellow / red stripe
        b.mesh = tramPaint; b.trimMesh = tramTrim;
        b.stripeMesh = tramStripe; b.mi = mi++;
        b.wheelMesh = tramWheelF; b.wheelMeshR = tramWheelR;
        b.rearMesh = tramPaintR; b.rearTrimMesh = tramTrimR;
        b.rearStripeMesh = tramStripeR;
        b.doorMesh = tramDoorF; b.doorMeshR = tramDoorR;
        b.glassMesh = tramGlass; b.glassMeshR = tramGlassR;
        b.intMesh = tramInt; b.intMeshR = tramIntR;
        _col.set(b.color);
        tramStripe.setColorAt(b.mi, _col);
        tramStripeR.setColorAt(b.mi, _col);
      } else {
        // Bucharest green body + white stripe: the stripe geometry is
        // already white, so no per-instance tint here
        b.mesh = trolPaint; b.trimMesh = trolTrim;
        b.stripeMesh = trolStripe; b.mi = ti++;
        b.wheelMesh = trolWheelF; b.wheelMeshR = trolWheelR;
        b.rearMesh = trolPaintR; b.rearTrimMesh = trolTrimR;
        b.rearStripeMesh = trolStripeR;
        b.doorMesh = trolDoorF; b.doorMeshR = trolDoorR;
        b.glassMesh = trolGlass; b.glassMeshR = trolGlassR;
        b.intMesh = trolInt; b.intMeshR = trolIntR;
      }
      const key = b.route.mode + ':' + b.route.ref;
      let d = displayMeshes.get(key);
      if (!d) {
        const rd = models.routeDisplay(b.route.ref || '86');
        d = {
          mesh: mkBusMesh(rd.geometry, rd.material, dispTotal.get(key),
            'traffic-displays-' + key.replace(':', '-'), false),
          next: 0,
        };
        displayMeshes.set(key, d);
      }
      b.displayMesh = d.mesh; b.displayI = d.next++;
    }
  }
  if (tramStripe.instanceColor) tramStripe.instanceColor.needsUpdate = true;
  if (tramStripeR.instanceColor) tramStripeR.instanceColor.needsUpdate = true;

  // ------------------------------------------------- night vehicle lights
  // (1) headlight beam pools: one instanced additive quad per moving
  //     vehicle — cars first (instance = c.beamSlot), then buses
  //     (instance = nLightCars + bus index). Rewritten every frame by
  //     writeCarMatrix / updateBuses with the vehicle's yaw.
  // (2) head/tail light anchors for the transit vehicles (cars have their
  //     own per-style head/tail meshes): the models.js anchors baked at
  //     z = ±9 m share the vehicle matrix, instanced with the lampHead /
  //     lampTail materials. Visible at night only (setNight).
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
      // pull the ground quad's depth toward the camera: tie-break against
      // the 1.5 mm ribbon steps at grazing angles
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    beamMesh = makeInstanced(beamGeom, beamMat, nLightCars + nBuses,
      'traffic-headlight-beams', true);
    beamMesh.renderOrder = 2;
    beamMesh.visible = night;

    // trolleybus and tram share the same head/tail anchor geometry
    busHeadMesh = mkBusMesh(trolMod.head, models.materials.lampHead, nBuses,
      'traffic-bus-headlights', false);
    busTailMesh = mkBusMesh(trolMod.tail, models.materials.lampTail, nBuses,
      'traffic-bus-taillights', false);
    busHeadMesh.visible = night;
    busTailMesh.visible = night;

    // start collapsed: instances are written on the first update() frame
    _bm.makeScale(1e-4, 1e-4, 1e-4);
    for (let i = 0; i < beamMesh.count; i++) beamMesh.setMatrixAt(i, _bm);
    beamMesh.instanceMatrix.needsUpdate = true;
    _m.makeScale(1e-4, 1e-4, 1e-4);
    for (let i = 0; i < nBuses; i++) {
      busHeadMesh.setMatrixAt(i, _m);
      busTailMesh.setMatrixAt(i, _m);
    }
    busHeadMesh.instanceMatrix.needsUpdate = true;
    busTailMesh.instanceMatrix.needsUpdate = true;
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

  // Articulated rear section (trailer kinematics): the rear heading
  // relaxes toward the front heading at v / 3.9 rad/s, so the tail cuts
  // corners instead of tracking the path rigidly. The rear axle is NOT
  // free-integrated: it is derived from the hitch point every frame, so
  // |axle - hitch| stays TR_HITCH_TO_AXLE by construction and the bellows
  // joint can never detach, whatever the turn radius, dt spikes, or
  // settle/swing blending do to the front pose. (Free-integrating the
  // axle at the front speed along the rear heading let the hitch
  // distance collapse on turns — 3.9 m -> ~1.4 m after one fillet —
  // permanently displacing the rear section.)
  const TR_HITCH = 2.0;          // m behind the front centre (joint z = -2.0)
  const TR_AXLE = 5.9;           // m: rear body centre to trailer axle (z=-5.9)
  const TR_HITCH_TO_AXLE = 3.9;  // m: hitch to trailer axle
  const TR_MAX_DTH = 0.06;       // rad per step: keeps the rear inside budget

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
      // segment direction at the s=0 end; times dir (=-1 for the only
      // buses that reach it) this is the travel heading into the swing
      tdx = r.path.segDX[0]; tdy = r.path.segDY[0];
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
      for (let si = 1; si <= 10 && !blocked; si++) {
        const phi = si / 10 * Math.PI;
        const ax = p0x + R * swx * (1 - Math.cos(phi)) + R * ux * Math.sin(phi);
        const ay = p0y + R * swy * (1 - Math.cos(phi)) + R * uy * Math.sin(phi);
        // test the bus's full width: centre plus +/-1.3 m along both the
        // swing and heading axes (the heading rotates along the arc)
        if (arcBlocked(ax, ay) ||
            arcBlocked(ax + 1.3 * swx, ay + 1.3 * swy) ||
            arcBlocked(ax - 1.3 * swx, ay - 1.3 * swy) ||
            arcBlocked(ax + 1.3 * ux, ay + 1.3 * uy) ||
            arcBlocked(ax - 1.3 * ux, ay - 1.3 * uy)) blocked = true;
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

  // Borrowed terminal loop: drive the donor route's ring forward from its
  // loop start to its end, then resume this bus's own route through the
  // settle blend (the ring end heading is antiparallel to the approach
  // leg, i.e. back along this bus's route). `atHead` = the junction is
  // this route's s=0 end, else its s=len end.
  function startLoopRun(b, donor, atHead) {
    b.loopRun = { donor, s: 0, seg: 0, atHead };
    b.s = atHead ? 0 : b.route.path.len;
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
      // no trailer re-seat here: the rear heading relaxes toward the new
      // one naturally — a rigid re-seat would snap the tail visually
      return;
    }
  }

  // ---- 22c: stop-hold helpers ------------------------------------------
  // Terminus stop: loop route, stop within 40 m of the loop start or of a
  // path end. Slightly longer dwell (8-10 s, still <= MAX_STOP_DWELL).
  function stopIsTerminus(r, j) {
    // a borrowed-loop route's end stops are termini too (loopS stays -1)
    if (r.loopS < 0 && !r.headLoop && !r.tailLoop) return false;
    const s = r.stops[j];
    return Math.abs(s - r.loopS) < 40 || s < 40 || s > r.path.len - 40;
  }

  // Waiters standing within 15 m of the stop point (world positions on
  // their paths) — decides the base dwell at hold entry.
  function countWaitersAt(sp) {
    let n = 0;
    for (const p of people) {
      if (!p.wait || p.board || p.alight || p.riding) continue;
      const seg = posAt(p.path, p.s, p.seg, _P);
      const dx = p.path.segDX[seg], dy = p.path.segDY[seg];
      const wx = _P.x + dy * p.off, wy = _P.y - dx * p.off;
      if (Math.hypot(wx - sp[0], wy - sp[1]) <= 15) n++;
    }
    return n;
  }

  // Base dwell at hold entry: every stop is at most MAX_STOP_DWELL (10 s) —
  // termini 8-10 s, otherwise 6 s + 2 s per nearby waiter, capped at 10 s.
  // (Avatar boarding/alighting freezes the dwell via avatarHold, so a
  // player on the step can still board/alight even though the base is short.)
  function stopDwell(r, j) {
    if (stopIsTerminus(r, j)) return 8 + rng() * 2;
    const n = countWaitersAt(r.stopInfo[j].p);
    return Math.min(MAX_STOP_DWELL, 6 + 2 * n);
  }

  // Any boarder/alighter of bus b still in motion? The dwell is extended
  // (0.5 s steps, never past the hard cap) while this is true, so a bus
  // never leaves with a person half-way to a door.
  function stopBusy(b) {
    for (const p of people) {
      if (p.board && p.board.b === b) return true;
      if (p.alight && p.alight.b === b) return true;
    }
    return false;
  }

  // Hold entry: assign up to 2 nearby waiters (within 15 m of the stop) to
  // board and up to 4 riders of this bus to alight. b.doors was updated
  // earlier this frame (the pose is known by then).
  function assignBoard(b, j) {
    const r = b.route;
    const sp = r.stopInfo[j].p;
    const d0 = b.doors[0], d1 = b.doors[1];
    // boarders: the nearest waiters within 15 m of the stop first
    const cands = [];
    for (const p of people) {
      if (!p.wait || p.board || p.alight || p.riding || p.enter) continue;
      const seg = posAt(p.path, p.s, p.seg, _P);
      const dx = p.path.segDX[seg], dy = p.path.segDY[seg];
      const wx = _P.x + dy * p.off, wy = _P.y - dx * p.off;
      const d = Math.hypot(wx - sp[0], wy - sp[1]);
      if (d <= 15) cands.push({ p, wx, wy, d });
    }
    cands.sort((a, c) => a.d - c.d);
    let boarded = 0;
    for (const c of cands) {
      if (boarded >= 2) break;
      const p = c.p;
      // the door nearer to the waiter
      const dd0 = Math.hypot(d0[0] - c.wx, d0[1] - c.wy);
      const dd1 = Math.hypot(d1[0] - c.wx, d1[1] - c.wy);
      const door = dd0 <= dd1 ? 0 : 1;
      const dp = b.doors[door];
      const tdx = dp[0] - c.wx, tdy = dp[1] - c.wy; // scene vector
      const dist = Math.hypot(tdx, tdy);
      if (dist < 1e-6) continue;
      p.home = { path: p.path, s: p.s, off: p.off, y: p.y };
      p.board = {
        phase: 0, ta: 0, tf: 0, D: dist,
        ux: tdx / dist, uz: -tdy / dist, // world unit vector
        wx0: c.wx, wz0: -c.wy,
        x: dp[0], y: dp[1], b, door,
      };
      if (p.wslot) { p.wslot.occupant = null; p.wslot = null; }
      boarded++;
    }
    // alighters: up to 4 riders of this bus (none already in motion)
    let alighting = 0;
    for (const p of people) {
      if (alighting >= 4) break;
      if (p.riding !== b || p.board || p.alight) continue;
      const h = p.home || { path: p.path, s: p.s, off: p.off, y: p.y };
      const seg = posAt(h.path, h.s, 0, _P);
      const dx = h.path.segDX[seg], dy = h.path.segDY[seg];
      const hx = _P.x + dy * h.off, hy = _P.y - dx * h.off; // scene
      // the door nearer to the home pavement point
      const dd0 = Math.hypot(d0[0] - hx, d0[1] - hy);
      const dd1 = Math.hypot(d1[0] - hx, d1[1] - hy);
      const door = dd0 <= dd1 ? 0 : 1;
      const dp = b.doors[door];
      const tdx = hx - dp[0], tdy = hy - dp[1]; // door -> home (scene)
      const dist = Math.hypot(tdx, tdy);
      if (dist < 1e-6) continue;
      p.alight = {
        phase: 0, ta: 0, tf: 0, D: dist,
        ux: tdx / dist, uz: -tdy / dist, // world unit vector, door -> home
        x: dp[0], y: dp[1], from: [dp[0], dp[1]], b, home: h,
      };
      alighting++;
    }
  }

  // Bus give-way: follow the leader on the same route/direction, brake
  // for cars and pedestrians ahead in the bus's lane, and for other buses.
  function busFollowLimit(b, vT, relaxed) {
    const minGap = 2 * BUS_HALF + FOLLOW_MARGIN;
    const contact = 2 * BUS_HALF + 0.3;
    for (const o of buses) {
      if (o === b || o.route !== b.route || o.dir !== b.dir) continue;
      const gap = (o.s - b.s) * b.dir;
      if (gap > 0.5 && gap < 55) {
        vT = followCap(o.dwell > 0 || o.swing ? 0 : o.v, gap, minGap, vT, BUS_PROF_A);
        if (relaxed && gap > contact) vT = Math.max(vT, 0.4);
      }
    }
    return vT;
  }

  // relaxed: held at ~0 by obstacle caps for a while (mutual deadlock);
  // ignore pedestrians and use contact-only clearance for crossing buses
  function busObstacleLimit(b, hx, hy, vT, bi, relaxed) {
    for (let i = 0; i < nCars; i++) {
      const o = cars[i];
      if (o._x == null || o.parked) continue;
      const rx = o._x - b.lastPose.x, ry = o._y - b.lastPose.y;
      const along = rx * hx + ry * hy;
      if (along < -3 || along > 32) continue;
      if (o._hx == null) continue;
      const dot = o._hx * hx + o._hy * hy;
      // buses have priority over crossing and opposite-direction cars:
      // the car yields (carObstacleLimit), the bus keeps going
      if (Math.abs(dot) <= 0.6 || dot < -0.6) continue;
      if (Math.abs(rx * hy - ry * hx) < 2.2) {
        vT = followCap(o.turn ? o.turn.v : o.v, along,
          BUS_HALF + CAR_HALF + FOLLOW_MARGIN, vT, BUS_PROF_A);
      }
    }
    for (let j = 0; j < buses.length; j++) {
      const o = buses[j];
      if (o === b || !o.lastPose || (!o.lastPose.x && !o.lastPose.y)) continue;
      const rx = o.lastPose.x - b.lastPose.x, ry = o.lastPose.y - b.lastPose.y;
      const along = rx * hx + ry * hy;
      if (along < -3 || along > 32) continue;
      const ohx = Math.sin(o.lastPose.yaw), ohy = -Math.cos(o.lastPose.yaw);
      const dot = ohx * hx + ohy * hy;
      if (dot < -0.6) continue; // opposite direction: lanes are separate
      if (Math.abs(dot) <= 0.6 && j < bi) continue; // crossing: index priority
      if (Math.abs(rx * hy - ry * hx) < 2.6 + (1 - Math.abs(dot)) * 2.6) {
        if (Math.abs(dot) > 0.6) {
          vT = followCap(o.dwell > 0 || o.swing ? 0 : o.v, along,
            2 * BUS_HALF + FOLLOW_MARGIN, vT, BUS_PROF_A);
        } else {
          const vObs = (o.swing ? BUS_TURN_V : o.v) * dot;
          vT = Math.min(vT, Math.max(0, vObs + Math.sqrt(2 * BUS_PROF_A *
            Math.max(0, along - 2 * BUS_HALF - (relaxed ? 0.3 : FOLLOW_MARGIN)))));
        }
      }
    }
    if (relaxed) return vT; // pedestrians dodge / retreat; do not hold for them
    for (const p of people) {
      if (p.riding && !p.alight) continue; // alighters walk door->home visibly
      personScenePos(p, _PP);
      const rx = _PP.x - b.lastPose.x, ry = _PP.y - b.lastPose.y;
      const along = rx * hx + ry * hy;
      if (along < -3 || along > 35) continue;
      // wide lateral band: braking must start before the person is inside
      // the stopping distance, not when they reach the body
      if (Math.abs(rx * hy - ry * hx) < 2.4) {
        vT = Math.min(vT, Math.sqrt(2 * BUS_PROF_A *
          Math.max(0, along - BUS_HALF - PERSON_R - FOLLOW_MARGIN)));
      }
    }
    return vT;
  }

  function updateBuses(dt) {
    for (let i = 0; i < nBuses; i++) {
      const b = buses[i];
      const r = b.route;
      let heldNow = false; // 22c: hold entered this frame -> assign people
      if (b.dwell > 0) {
        // 22f: while the walk-mode avatar boards/alights this bus the hold
        // is frozen — the dwell only counts down once avatarHold is cleared
        if (!b.avatarHold) {
          b.dwell -= dt;
          if (b.dwell <= 0) {
            // 22c: extend the dwell in 0.5 s steps while a boarder/alighter
            // of this bus is still in motion, never past the hard cap
            // (leave room for the 0.5 s step itself, so the total hold
            // can never exceed MAX_STOP_DWELL)
            if (b.stopIdx != null && simTime - b.holdT0 < b.dwellCap - 0.5 &&
                stopBusy(b)) {
              b.dwell = 0.5;
            } else {
              b.dwell = 0;
              b.stopIdx = null; // dwell over: clear, re-accelerate at 1.4
              b.holdS = null;
            }
          }
        }
      } else if (b.swing) {
        updateBusSwing(b, dt);
      } else if (b.loopRun) {
        // borrowed terminal loop: drive the donor ring forward, curvature-
        // limited, braking into its end; then resume own route via settle
        const lr = b.loopRun, d = lr.donor;
        const li = segAt(d.path, d.loopS + lr.s, lr.seg);
        lr.seg = li;
        const distEnd = d.path.len - (d.loopS + lr.s);
        const slow = distEnd < 12 ? 0.4 + 0.6 * Math.max(distEnd, 0) / 12 : 1;
        let vT = b.speed * Math.min(slow, d.lim[li] || 1);
        if (b.lastPose && (b.lastPose.x || b.lastPose.y)) {
          const vFree = vT;
          vT = busObstacleLimit(b, d.path.segDX[li], d.path.segDY[li], vT, i);
          flagHornBrake(b, vT, vFree, b.v);
        }
        const dv = vT - b.v;
        const acc = dv < 0 ? 4.5 : 1.4;
        b.v += Math.max(-acc * dt, Math.min(acc * dt, dv));
        lr.s += b.v * dt;
        if (lr.s >= d.path.len - d.loopS) {
          const dn = d.path.n, seg = posAt(d.path, d.path.len, 0, _P);
          const lat = d.laneOffs[dn - 1];
          b.dir = lr.atHead ? 1 : -1;
          b.s = lr.atHead ? 0.5 : r.path.len - 0.5;
          b.seg = 0;
          b.settle = {
            traveled: 0,
            px: _P.x + d.path.segDY[seg] * lat,
            py: _P.y - d.path.segDX[seg] * lat,
            y: d.baseYs[dn - 1],
            hx: d.path.segDX[seg], hy: d.path.segDY[seg],
          };
          b.loopRun = null;
        }
      } else if (b.settle) {
        // settle: blend from the arc end onto the polyline lane
        const st = b.settle;
        const liS = segAt(r.path, b.s, b.seg);
        let vS = b.v;
        if (b.lastPose && (b.lastPose.x || b.lastPose.y)) {
          const vFree = vS;
          vS = Math.min(b.v, busFollowLimit(b, b.v));
          vS = busObstacleLimit(b, r.path.segDX[liS] * b.dir,
            r.path.segDY[liS] * b.dir, vS, i);
          flagHornBrake(b, vS, vFree, b.v);
        }
        b.v = vS;
        st.traveled += b.v * dt;
        b.s += b.dir * b.v * dt;
        if (st.traveled >= BUS_SETTLE_D) {
          b.settle = null;
          b.s = Math.min(Math.max(b.s, 0.5), r.path.len - 0.5);
        }
      } else {
        // curvature + endpoint speed limit, accel-limited: brake into the
        // fillet arcs and the route ends, accelerate out
        const li = segAt(r.path, b.s, b.seg);
        const distEnd = b.dir === 1 ? r.path.len - b.s : b.s;
        const slow = distEnd < 12 ? 0.4 + 0.6 * Math.max(distEnd, 0) / 12 : 1;
        let vT = b.speed * Math.min(slow, r.lim[li] || 1);
        // 22c: target the NEAREST stop ahead — the candidate whose hold
        // point is closest in the direction of travel (smallest dj).
        // Picking the smallest r.stops[j] instead worked for dir=+1 but
        // for dir=-1 selected the FARTHEST stop ahead, skipping every
        // intermediate stop on the return leg. r.stops is in
        // scene.json order (NOT ascending), so every entry is scanned;
        // served[] only guards re-triggering. A stop stays a candidate
        // until its hold point (STOP_HOLD_OFF past the stop) is overshot
        // by at most 1 m, so a bus that creeps past it still gets vT = 0,
        // brakes to v < 0.05 and snaps instead of cruising on; brake
        // into it with the profile vT <= sqrt(2 * a * dist) inside the
        // STOP_BRAKE_D window, vT = 0 once the hold point is
        // reached/overshot.
        let holdJ = -1, holdS = 0, holdD = Infinity;
        for (let j = 0; j < r.stops.length; j++) {
          if (simTime - b.served[j] <= SERVED_GUARD_T) continue;
          const hj = Math.min(Math.max(r.stops[j] + b.dir * STOP_HOLD_OFF,
                                       0.5), r.path.len - 0.5);
          const dj = (hj - b.s) * b.dir;
          if (dj <= -1) continue; // hold point >1 m behind: not a candidate
          if (holdJ < 0 || dj < holdD) {
            holdJ = j; holdS = hj; holdD = dj;
          }
        }
        b._lim = 'profile'; b._holdD = holdD; b._holdJ = holdJ;
        if (holdJ >= 0 && holdD <= STOP_BRAKE_D) {
          const before = vT;
          vT = Math.min(vT, holdD > 0
            ? Math.sqrt(2 * STOP_BRAKE_A * holdD) : 0);
          if (vT < before - 1e-9) b._lim = 'hold';
        }
        // give way: follow the leader, brake for cars / pedestrians /
        // other buses ahead in the lane (never into a stop hold)
        if (b.lastPose && (b.lastPose.x || b.lastPose.y)) {
          const before = vT;
          // Stuck escape, as for cars: >4 s held at ~0 by caps while free
          // speed wants >1 m/s -> relax obstacle clearance next pass.
          if (b.v < 0.2 && before > 1) b._holdT = (b._holdT || 0) + dt;
          else b._holdT = 0;
          vT = busFollowLimit(b, vT, (b._holdT || 0) > 4);
          if (vT < before - 1e-9) b._lim = 'follow';
          const before2 = vT;
          vT = busObstacleLimit(b, r.path.segDX[li] * b.dir,
            r.path.segDY[li] * b.dir, vT, i, (b._holdT || 0) > 4);
          if (vT < before2 - 1e-9) b._lim = 'obstacle';
          // follow / obstacle caps only: hold profile above is routine
          flagHornBrake(b, vT, before, b.v);
        }
        const dv = vT - b.v;
        const acc = dv < 0 ? 4.5 : 1.4; // m/s^2 brake / accel
        b.v += Math.max(-acc * dt, Math.min(acc * dt, dv));
        b.s += b.dir * b.v * dt;
        // 22c: hold entry — snap to the hold point once v < 0.05 m/s
        if (holdJ >= 0 && b.v < 0.05 && (holdS - b.s) * b.dir <= 0.05) {
          b.s = holdS;
          b.v = 0;
          b.stopIdx = holdJ;
          b.holdS = holdS;
          b.holdT0 = simTime;
          b.dwellCap = MAX_STOP_DWELL;
          b.dwell = Math.min(stopDwell(r, holdJ), b.dwellCap);
          b.served[holdJ] = simTime;
          b.holds[holdJ]++;
          b.holdT[holdJ] = simTime;
          // cluster-mates: stops sharing this arc position are served too
          // (86-B "Cartier Pajura" urcare/coborâre both project to s=0)
          for (let j2 = 0; j2 < r.stops.length; j2++) {
            if (j2 !== holdJ &&
                Math.abs(r.stops[j2] - r.stops[holdJ]) < 0.01) {
              b.served[j2] = simTime;
              b.holds[j2]++;
              b.holdT[j2] = simTime;
            }
          }
          heldNow = true;
        }
        if (b.s >= r.path.len) {
          if (r.loopS >= 0) {
            // Terminal loop (trolleybus 86 around the retail complex): the
            // ring is driven ONCE per cycle, counter-clockwise. At its end
            // flip direction AT THE LOOP START — heading stays continuous
            // (the exit leg and the reversed approach leg are antiparallel)
            // and the bus leaves the way it came. Re-driving the ring
            // backwards would be a clockwise loop, so no U-turn here.
            b.dir = -1;
            b.s = r.loopS;
            b.seg = 0;
          } else if (r.tailLoop) {
            startLoopRun(b, r.tailLoop, false);
          } else {
            startBusSwing(b, 1);
          }
        } else if (b.s <= 0) {
          if (r.headLoop) {
            startLoopRun(b, r.headLoop, true);
          } else {
            startBusSwing(b, 0);
          }
        }
      }

      // ---- front-section state: position, heading, speed along heading
      let fpx, fpy, fY, fyaw, vF;
      if (b.loopRun) {
        // render from the donor ring, forward along the donor path
        const d = b.loopRun.donor;
        const seg = posAt(d.path, d.loopS + b.loopRun.s, b.loopRun.seg, _P);
        b.loopRun.seg = seg;
        const s1 = seg + 1 < d.path.n - 1 ? seg + 1 : seg;
        let dx = d.path.segDX[seg] + (d.path.segDX[s1] - d.path.segDX[seg]) * _P.t;
        let dy = d.path.segDY[seg] + (d.path.segDY[s1] - d.path.segDY[seg]) * _P.t;
        const il = 1 / (Math.hypot(dx, dy) || 1);
        dx *= il; dy *= il;
        fyaw = pathYaw(d.path, seg, _P.t, 1);
        const yA = d.baseYs[seg], yB = d.baseYs[seg + 1];
        const wy = yA + (yB - yA) * _P.t;
        const latA = d.laneOffs[seg], latB = d.laneOffs[seg + 1];
        const lat = latA + (latB - latA) * _P.t;
        fpx = _P.x + dy * lat; fpy = _P.y - dx * lat; fY = wy + 0.02;
        vF = b.v;
      } else if (b.swing) {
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
        fyaw = Math.atan2(hx, -hy);
        fpx = wx; fpy = wy; fY = sw.wy + 0.02;
        vF = BUS_TURN_V; // the arc advances at the fixed swing speed
      } else {
        const seg = posAt(r.path, b.s, b.seg, _P);
        b.seg = seg;
        // blended direction for the lane offset, same as pathYaw (22a3):
        // keeps the lateral position continuous across vertices (a raw
        // single-segment normal snaps the bus ~lat*2*sin(dtheta/2) sideways
        // at every fillet-arc vertex).
        const s1 = seg + 1 < r.path.n - 1 ? seg + 1 : seg;
        let dx = r.path.segDX[seg] + (r.path.segDX[s1] - r.path.segDX[seg]) * _P.t;
        let dy = r.path.segDY[seg] + (r.path.segDY[s1] - r.path.segDY[seg]) * _P.t;
        const il = 1 / (Math.hypot(dx, dy) || 1);
        dx *= il; dy *= il;
        let yaw = pathYaw(r.path, seg, _P.t, b.dir);
        const yA = r.baseYs[seg], yB = r.baseYs[seg + 1];
        const wy = yA + (yB - yA) * _P.t;
        // right-hand lane: each direction rides on its own side of the centre
        const latA = r.laneOffs[seg], latB = r.laneOffs[seg + 1];
        const lat = (latA + (latB - latA) * _P.t) * b.dir;
        const rx = dy * lat, ry = -dx * lat;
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
        fpx = px; fpy = py; fY = pY; fyaw = yaw; vF = b.v;
      }

      // 22a3: record the drawn front heading. Its sources are already
      // rate-limited (filleted route + curvature-limited speed, clamped
      // swing arc, smoothstep settle blend, continuous 86-loop flip), so no
      // extra slew is applied here; the heading probe reads this.
      b.drawYaw = fyaw;
      b.lastPose.x = fpx; b.lastPose.y = fpy; b.lastPose.yaw = fyaw;
      if (heldNow) assignBoard(b, b.stopIdx);

      // ---- articulated rear section: trailer kinematics. The rear
      // heading relaxes toward the front heading at vF/3.9 rad/s (clamped),
      // so the tail cuts corners instead of tracking the path rigidly.
      // The axle is then derived from the hitch (TR_HITCH behind the front
      // centre) along the rear heading, so the bellows joint — the rear
      // mesh's z=-2.0 face — lands exactly on the front mesh's joint for
      // any heading difference. Frozen at a standstill (dwell): the
      // heading only relaxes while moving, but the axle still follows the
      // hitch, so a hold-point snap cannot leave the tail behind.
      const tr = b.tr;
      if (!tr.init) {
        tr.th = fyaw;
        tr.init = true;
      } else if (vF > 1e-6 && dt > 0) {
        let dth = (vF * dt / TR_HITCH_TO_AXLE) * Math.sin(fyaw - tr.th);
        if (dth > TR_MAX_DTH) dth = TR_MAX_DTH;
        else if (dth < -TR_MAX_DTH) dth = -TR_MAX_DTH;
        tr.th += dth;
      }
      const hpx = fpx - TR_HITCH * Math.sin(fyaw);
      const hpy = fpy + TR_HITCH * Math.cos(fyaw);
      tr.ax = hpx - TR_HITCH_TO_AXLE * Math.sin(tr.th);
      tr.ay = hpy + TR_HITCH_TO_AXLE * Math.cos(tr.th);
      const rcx = tr.ax + TR_AXLE * Math.sin(tr.th);
      const rcy = tr.ay - TR_AXLE * Math.cos(tr.th);

      // wheels roll with the ground (r = 0.50 m): front axles from the
      // front speed along the heading (vF; BUS_TURN_V on the swing arc),
      // trailer axle from the rear centre's actual forward displacement
      // projected onto the rear heading (the tail cuts corners, so its
      // ground speed differs from vF on turns). Frozen at a standstill.
      if (dt > 0) {
        b.spinF = (b.spinF || 0) + vF * dt / 0.50;
        if (b.prevRc) {
          const vR = ((rcx - b.prevRc.x) * Math.sin(tr.th) +
                      (rcy - b.prevRc.y) * (-Math.cos(tr.th))) / dt;
          b.spinR = (b.spinR || 0) + Math.max(0, vR) * dt / 0.50;
        }
        b.prevRc = { x: rcx, y: rcy };
      }

      // 22c: door world positions — RIGHT side only (local x = -1.25,
      // facing +Z the right hand is -X). All three openings from
      // models.js doorZ: middle (local z 0.35) and front (7.15) on the
      // front pose, rear (-4.80) on the rear pose — on the wall plane, so
      // boarding walks to the doorway instead of through the centreline.
      // Scene forward = (sin yaw, -cos yaw); scene right = (-cos yaw,
      // -sin yaw). Index order is [middle, rear, front] (front appended
      // last so existing 0/1 consumers keep their meaning).
      {
        const doorAt = (cx, cy, yaw, lz) => {
          const sY = Math.sin(yaw), cY = Math.cos(yaw);
          return [cx + sY * lz - cY * 1.25, cy - cY * lz - sY * 1.25];
        };
        b.doors[0] = doorAt(fpx, fpy, fyaw, 0.35);
        b.doors[1] = doorAt(rcx, rcy, tr.th, -4.80);
        b.doors[2] = doorAt(fpx, fpy, fyaw, 7.15);
      }

      // 24: doors slide open while the vehicle holds at a stop (avatarHold
      // freezes dwell > 0, so boarding/alighting keeps them open too) and
      // closed once it pulls away. ~0.7 s full travel.
      const dTarget = (b.dwell > 0 && b.stopIdx != null) ? 1 : 0;
      if (b.doorOpen !== dTarget) {
        const rstep = dt * 1.4;
        b.doorOpen = dTarget > b.doorOpen
          ? Math.min(dTarget, b.doorOpen + rstep)
          : Math.max(dTarget, b.doorOpen - rstep);
      }

      // ---- matrices: front body + display + headlight/beam, then the rear
      // (trailer) body + taillight on its own heading
      _m.makeRotationY(fyaw);
      _m.setPosition(fpx, fY, -fpy);
      b.mesh.setMatrixAt(b.mi, _m);
      b.trimMesh.setMatrixAt(b.mi, _m);
      if (b.wheelMesh) {
        b.wheelMesh.setMatrixAt(b.mi, _m);
        b.wheelMesh.geometry.getAttribute('aSpin').setX(b.mi, b.spinF || 0);
      }
      if (b.glassMesh) b.glassMesh.setMatrixAt(b.mi, _m);
      if (b.intMesh) b.intMesh.setMatrixAt(b.mi, _m);
      // 24: front doors ride the front-section matrix; the slide itself is
      // the shader's aOpen term (per-instance attribute, written below)
      if (b.doorMesh) {
        b.doorMesh.setMatrixAt(b.mi, _m);
        b.doorMesh.geometry.getAttribute('aOpen').setX(b.mi, b.doorOpen);
      }
      // stripe + display follow the body (display shows the route's own ref)
      if (b.stripeMesh) b.stripeMesh.setMatrixAt(b.mi, _m);
      if (b.displayMesh) b.displayMesh.setMatrixAt(b.displayI, _m);
      if (busHeadMesh) busHeadMesh.setMatrixAt(i, _m);
      _m2.makeRotationY(tr.th);
      _m2.setPosition(rcx, fY, -rcy);
      if (b.rearMesh) b.rearMesh.setMatrixAt(b.mi, _m2);
      if (b.rearTrimMesh) b.rearTrimMesh.setMatrixAt(b.mi, _m2);
      if (b.wheelMeshR) {
        b.wheelMeshR.setMatrixAt(b.mi, _m2);
        b.wheelMeshR.geometry.getAttribute('aSpin').setX(b.mi, b.spinR || 0);
      }
      if (b.glassMeshR) b.glassMeshR.setMatrixAt(b.mi, _m2);
      if (b.intMeshR) b.intMeshR.setMatrixAt(b.mi, _m2);
      if (b.rearStripeMesh) b.rearStripeMesh.setMatrixAt(b.mi, _m2);
      if (b.doorMeshR) {
        b.doorMeshR.setMatrixAt(b.mi, _m2);
        b.doorMeshR.geometry.getAttribute('aOpen').setX(b.mi, b.doorOpen);
      }
      if (busTailMesh) busTailMesh.setMatrixAt(i, _m2);
      if (beamMesh) {
        _bm.makeRotationY(fyaw);
        _bm.scale(_bv.set(BEAM_W_BUS, 1, BEAM_LEN_BUS));
        _bm.setPosition(
          fpx + Math.sin(fyaw) * busFront, fY + 0.03, -fpy + Math.cos(fyaw) * busFront);
        beamMesh.setMatrixAt(nLightCars + i, _bm);
      }
    }
    trolPaint.instanceMatrix.needsUpdate = true;
    trolTrim.instanceMatrix.needsUpdate = true;
    trolStripe.instanceMatrix.needsUpdate = true;
    trolPaintR.instanceMatrix.needsUpdate = true;
    trolTrimR.instanceMatrix.needsUpdate = true;
    trolStripeR.instanceMatrix.needsUpdate = true;
    for (const d of displayMeshes.values()) {
      d.mesh.instanceMatrix.needsUpdate = true;
    }
    tramPaint.instanceMatrix.needsUpdate = true;
    tramTrim.instanceMatrix.needsUpdate = true;
    tramStripe.instanceMatrix.needsUpdate = true;
    tramPaintR.instanceMatrix.needsUpdate = true;
    tramTrimR.instanceMatrix.needsUpdate = true;
    tramStripeR.instanceMatrix.needsUpdate = true;
    for (const g of [trolGlass, trolGlassR, trolInt, trolIntR,
                     tramGlass, tramGlassR, tramInt, tramIntR]) {
      g.instanceMatrix.needsUpdate = true;
    }
    if (busHeadMesh) busHeadMesh.instanceMatrix.needsUpdate = true;
    if (busTailMesh) busTailMesh.instanceMatrix.needsUpdate = true;
    for (const wm of wheelMeshes) {
      wm.instanceMatrix.needsUpdate = true;
      wm.geometry.getAttribute('aSpin').needsUpdate = true;
    }
    if (beamMesh) beamMesh.instanceMatrix.needsUpdate = true;
    for (const dm of doorMeshes) {
      dm.instanceMatrix.needsUpdate = true;
      dm.geometry.getAttribute('aOpen').needsUpdate = true;
      // 25: the instances move every frame, so the bounding sphere that
      // InstancedMesh.raycast caches for its early-out goes stale and starts
      // rejecting rays toward vehicles that drifted outside it (doors then
      // look unclickable). Drop it; three.js recomputes it lazily on the
      // next raycast (a handful of instances — cheap).
      dm.boundingSphere = null;
    }
  }

  // --- overhead wires: thin smooth lines + support poles + span arms
  // Real contact wires are ~1.5 cm; at scene scale a swept tube reads as a
  // pipe. Wires are drawn as Line2 strands (screen-space px width) along a
  // resampled + Chaikin-smoothed polyline, so there are no sharp kinks where
  // the route turns near the poles.
  const wireLines = [];
  const poleXs = [], poleYs = [], poleZs = [], poleHs = [];
  const lampXs = [], lampYs = [], lampZs = [], lampGYs = [], lampYaws = [];
  // transverse span wires + hangers, flat segment list for LineSegments2
  const spanPos = [];
  for (const src of wireSources) {
    const pts = chaikin(resamplePoly(src.pts, WIRE_RESAMPLE), 2);
    const n = pts.length;
    const baseYs = vertexYs(pts);
    // trolleybus pairs hang ~6 m off the span wires; tram pantographs reach
    // their (lower) single centre wire
    const wireTop = src.pair ? wireH : TRAM_WIRE_H;
    const wireYs = new Float64Array(n);
    for (let i = 0; i < n; i++) wireYs[i] = baseYs[i] + wireTop;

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

    // Tall concrete poles on BOTH sides every ~poleSpacing m. A transverse
    // span wire crosses between the pole tops; the contact wires hang from
    // it on short hangers (no solid cantilever arms: a box arm right next to
    // the camera used to read as a thick bar across the top of the frame).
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
      const offD = roadW / 2 + 0.9;
      const wireY = wireYs[seg] + (wireYs[seg + 1] - wireYs[seg]) * _P.t;
      const topY = wireY + 0.45;
      // scene point at lateral offset `off` right of the direction (dy, -dx)
      const sidePt = (off) => [cx + dy * off, -(cy - dx * off)];
      const poleL = sidePt(-offD), poleR = sidePt(offD);
      for (const [pp, ss] of [[poleL, -1], [poleR, 1]]) {
        // pole base on the surface under it: pavement strip top when the
        // road is paved (poles stand at w/2 + 0.9, inside the strip), else
        // the area ribbon / ground
        const baseY = nr && paveWOf.has(nr.road) ? roadY + PAVE_H
          : surfaceYAt(pp[0], pp[1]);
        poleXs.push(pp[0]);
        poleYs.push(baseY);
        poleZs.push(pp[1]);
        poleHs.push(topY - baseY);
        // curved lamp arm over the carriageway, head towards the centre
        lampXs.push(pp[0]);
        lampYs.push(topY - 0.35);
        lampZs.push(pp[1]);
        lampYaws.push(Math.atan2(dx * ss, -dy * ss));
        // ground quad hugs the road ribbon (+0.03); only where a pavement
        // strip stands on this road does it need to clear the strip top
        lampGYs.push(roadY + (nr && paveWOf.has(nr.road) ? PAVE_H : 0) + 0.03);
      }
      // span wire: left pole top -> right pole top
      spanPos.push(poleL[0], topY, poleL[1], poleR[0], topY, poleR[1]);
      // hangers down to every contact wire at this station
      const loA = laneOffs[seg], loB = laneOffs[Math.min(seg + 1, n - 1)];
      const lo = loA + (loB - loA) * _P.t;
      const hangerSides = src.pair ? [lo, -lo] : [0];
      for (const hs of hangerSides) {
        const wireOffs = src.pair ? [hs + WIRE_SEP, hs - WIRE_SEP] : [0];
        for (const off of wireOffs) {
          const f = (off + offD) / (2 * offD); // position along the span
          const sx = poleL[0] + (poleR[0] - poleL[0]) * f;
          const sz = poleL[1] + (poleR[1] - poleL[1]) * f;
          const wp = sidePt(off);
          spanPos.push(sx, topY - 0.03, sz, wp[0], wireY, wp[1]);
        }
      }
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

  // span wires + hangers: one thin dark LineSegments2 through all stations
  // (replaces the old solid cantilever arms, which read as a thick bar when
  // the camera stood under one)
  if (spanPos.length) {
    const sg = new LineSegmentsGeometry();
    sg.setPositions(spanPos);
    const spanMesh = new LineSegments2(sg, wireLineMat);
    spanMesh.name = 'traffic-span-wires';
    spanMesh.frustumCulled = false;
    group.add(spanMesh);
    wireLines.push(spanMesh);
    disposables.push(sg);
  }

  // street lamps on the wire poles: a curved dark arm reaching over the
  // carriageway with a small warm glowing head at its tip, only visible at
  // night (setNight); the instance yaw points the arm at the road centre
  const lampGeom = mergeParts([
    partBox(THREE, 0.05, 0.26, 0.05, 0.05, 0.13, 0, '#3a4147'),  // riser
    partBox(THREE, 0.34, 0.05, 0.05, 0.22, 0.26, 0, '#3a4147'),  // elbow
    partBox(THREE, 0.34, 0.12, 0.22, 0.50, 0.24, 0, '#ffd98a'),  // glowing head
  ]);
  const lampMesh = makeInstanced(lampGeom,
    new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
    lampXs.length, 'traffic-street-lamps', false);
  for (let i = 0; i < lampXs.length; i++) {
    _m.makeRotationY(lampYaws[i]);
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
        // post base on the surface under it: pavement strip top when the
        // road has a strip (the post stands at w/2 + 1.3, inside it), else
        // the area ribbon / ground
        const postY = paveWOf.has(ri) ? ribbonY[ri] + PAVE_H
          : surfaceYAt(lx, ly);
        spX.push(lx); spY.push(postY); spZ.push(-ly);
        // arm (+Z local) points from the post towards the road centre
        spYaw.push(Math.atan2(-dy * off, -dx * off));
        // light pool centred over the carriageway (small bias towards the
        // post's side) so both halves of the road get light
        const pOff = (off > 0 ? 1.5 : -1.5) - off;
        lampPoolX.push(lx + dy * pOff);
        lampPoolZ.push(-ly + dx * pOff);
        lampPoolY.push(ribbonY[ri] + (paveWOf.has(ri) ? PAVE_H : 0) + 0.03);
        lampPoolS.push(32 + rng() * 4);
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
    const mkPoolMat = (color = '#ffffff') => new THREE.MeshBasicMaterial({
      map: poolTex, transparent: true, depthWrite: false, color,
      blending: THREE.AdditiveBlending, toneMapped: false,
      // pull the ground quad's depth toward the camera: tie-break against
      // the 1.5 mm ribbon steps at grazing angles
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });

    const px = [], py = [], pz = [], ps = [];
    // under the wire-corridor lamps
    for (let i = 0; i < lampXs.length; i++) {
      px.push(lampXs[i]); py.push(lampGYs[i]); pz.push(lampZs[i]);
      ps.push(28 + rng() * 4);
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
        fx.push(_P.x); fy.push(ribbonY[ri] + (paveWOf.has(ri) ? PAVE_H : 0) + 0.03); fz.push(-_P.y);
        fs.push(32 + rng() * 4);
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
  // along residential / tertiary / secondary streets (on the grass verge
  // OUTSIDE the pavement strip, never in the sidewalk, every ~9-13 m,
  // skipped near crossings, stops and buildings), scatter in `park` and
  // `wood` areas (denser in wood), the individual OSM trees from the
  // extract, and a seeded scatter in the open courtyards between blocks
  // of flats. Every source keeps trunks off carriageways and clear of
  // building footprints. Hedges line a few pavement edges next to the
  // greens.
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

  const crossPts = (data.crossings || []).filter((c) => c && c.length === 2);
  const stopPts = stopsData.map((s) => s.p);
  function nearPoint(pts, x, y, r2) {
    for (let i = 0; i < pts.length; i++) {
      const dx = pts[i][0] - x, dy = pts[i][1] - y;
      if (dx * dx + dy * dy < r2) return true;
    }
    return false;
  }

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

  // Is (x, y) inside a rendered pavement strip (traffic-pavements)? Same
  // band test surfaceYAt uses: nearest paved road within 14 m, perpendicular
  // distance from its centre line between PAVE_INNER and PAVE_INNER+PAVE_W
  // outside the kerb line. Trees never plant in the sidewalk, whatever
  // source placed them.
  function inPavementStrip(x, y) {
    const nr = nearestRoad(x, y, 14);
    if (!nr || !paveWOf.has(nr.road)) return false;
    let bestD2 = Infinity;
    for (let i = 0; i < nSegs; i++) {
      if (segR[i] !== nr.road) continue;
      const ax = segAX[i], ay = segAY[i];
      const dx = segBX[i] - ax, dy = segBY[i] - ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 > 1e-12 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const qx = ax + dx * t - x, qy = ay + dy * t - y;
      const d2 = qx * qx + qy * qy;
      if (d2 < bestD2) bestD2 = d2;
    }
    const dist = Math.sqrt(bestD2);
    return dist >= nr.w / 2 + PAVE_INNER &&
      dist <= nr.w / 2 + PAVE_INNER + PAVE_W;
  }

  // Parking areas (OSM polygons): no trees inside a lot, and street-row
  // trees keep a margin clear of the lot edge so crowns don't hang over
  // the bays. `margin` is a distance to the ring (0 = inside only).
  const parkBB = [];
  for (const a of (data.areas || [])) {
    if (!a || a.cat !== 'parking' || !Array.isArray(a.ring) || a.ring.length < 3) continue;
    parkBB.push(areaBB(a.ring));
  }
  function nearParking(x, y, margin) {
    for (const g of parkBB) {
      if (x < g.minX - margin || x > g.maxX + margin ||
          y < g.minY - margin || y > g.maxY + margin) continue;
      if (pointInRing(x, y, g.ring)) return true;
      if (margin > 0) {
        for (let i = 0; i < g.ring.length; i++) {
          const a = g.ring[i], b = g.ring[(i + 1) % g.ring.length];
          const dx = b[0] - a[0], dy = b[1] - a[1];
          const L2 = dx * dx + dy * dy;
          let t = L2 > 1e-12 ? ((x - a[0]) * dx + (y - a[1]) * dy) / L2 : 0;
          t = Math.max(0, Math.min(1, t));
          const px = a[0] + dx * t - x, py = a[1] + dy * t - y;
          if (px * px + py * py < margin * margin) return true;
        }
      }
    }
    return false;
  }

  // The hand-surveyed access road in front of the retail pavilion on
  // Strada Pajurei is a driving road, not a parking lot: keep trees clear
  // of its corridor (carriageway + margin) the same way parking lots are
  // kept clear. `margin` is a distance beyond the kerb line.
  const accessSegs = [];
  {
    const acc = (data.roads || []).find((r) => r && r.id === 'local-pajurei-pavilion-access');
    if (acc && Array.isArray(acc.pts) && acc.pts.length >= 2) {
      const hw = Math.max(acc.w || 4, 3) / 2;
      for (let i = 1; i < acc.pts.length; i++) {
        accessSegs.push({ ax: acc.pts[i - 1][0], ay: acc.pts[i - 1][1],
          bx: acc.pts[i][0], by: acc.pts[i][1], hw });
      }
    }
  }
  function nearAccess(x, y, margin) {
    for (const s of accessSegs) {
      const dx = s.bx - s.ax, dy = s.by - s.ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 > 1e-12 ? ((x - s.ax) * dx + (y - s.ay) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = s.ax + dx * t - x, py = s.ay + dy * t - y;
      const lim = s.hw + margin;
      if (px * px + py * py < lim * lim) return true;
    }
    return false;
  }

  // rows on the verge of residential / tertiary / secondary streets:
  // OUTSIDE the pavement strip (never planted in the sidewalk), >= 1.2 m
  // clear of any building footprint, clear of parking lots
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
        // beyond the pavement strip (outer edge + 0.9 m into the verge) —
        // trees stand on grass beside the sidewalk, not in it
        const off = tr.w / 2 + PAVE_INNER + PAVE_W + 0.9;
        const tx = cx + dy * sideSign * off;
        const ty = cy - dx * sideSign * off;
        // never leave a row tree on another road's carriageway (junctions)
        if (insideExtendedCarriageway(tx, ty, tr.roadIdx)) continue;
        // nor inside / hard against a building fronting the street
        if (!clearOfBuildings(tx, ty, 1.2)) continue;
        if (inPavementStrip(tx, ty)) continue; // defensive: offset is already beyond the strip
        if (nearParking(tx, ty, 2.0)) continue; // no trees on / beside parking lots
        if (nearAccess(tx, ty, 2.0)) continue; // no trees on / beside the pavilion access road
        if (nearPoint(crossPts, tx, ty, 7 * 7)) continue; // keep crossings clear
        if (nearPoint(stopPts, tx, ty, 9 * 9)) continue;  // keep stops clear
        const species = rng() < 0.12 ? 2 : (rng() < 0.45 ? 1 : 0);
        // Y: the surface actually under the spot (area ribbon / ground
        // plane) — the spot is beyond the pavement strip
        addTree(tx, surfaceYAt(tx, ty), -ty, species, 0.8 + rng() * 0.5, tr.roadIdx);
        placedSide++;
        nStreet++;
      }
    }
  }

  // scatter in parks and woods (denser in wood); keep the original
  // data.areas index so the trees stand on the area's actual ribbon Y
  const greenAreas = (data.areas || [])
    .map((a, i) => ({ a, i }))
    .filter((e) => e.a && (e.a.cat === 'park' || e.a.cat === 'wood') &&
      Array.isArray(e.a.ring) && e.a.ring.length >= 3);
  const greenBB = greenAreas.map((e) => areaBB(e.a.ring));
  for (const ga of greenAreas) {
    const a = ga.a;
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
      // park/wood rings may overlap roads and buildings — keep scatter
      // trees off carriageways and clear of building footprints
      if (insideExtendedCarriageway(x, y, -1)) continue;
      if (!clearOfBuildings(x, y, 1.2)) continue;
      if (inPavementStrip(x, y)) continue; // never plant in the sidewalk
      if (nearParking(x, y, 0)) continue; // never plant on a parking lot
      if (nearAccess(x, y, 0)) continue; // never plant on the pavilion access road
      const species = a.cat === 'wood'
        ? (rng() < 0.5 ? 2 : (rng() < 0.5 ? 1 : 0))
        : (rng() < 0.15 ? 2 : (rng() < 0.5 ? 1 : 0));
      addTree(x, areaYOf(ga.i), -y, species, 0.75 + rng() * 0.65);
      placed++;
      nPark++;
    }
  }

  // ---- extra tree content: helpers, OSM trees, courtyards, hedges ----
  // Separate rng stream, so the existing `rng` sequence (shared with the car /
  // pedestrian placement above and below) is not disturbed.
  const rngVeg = mulberry32(917333);

  // Real OSM trees: the extract carries individual trees as [x, y] scene
  // points -> world (x, -y). Same idea as the generated ones: none on a
  // carriageway, none inside (or hard against) a building.
  let nOsm = 0;
  {
    for (const t of (data.trees || [])) {
      if (!t || t.length !== 2) continue;
      const x = t[0], y = t[1];
      if (insideExtendedCarriageway(x, y, -1)) continue;
      if (!clearOfBuildings(x, y, 1.2)) continue;
      if (inPavementStrip(x, y)) continue; // never plant in the sidewalk
      if (nearParking(x, y, 1.0)) continue; // never plant on / beside a parking lot
      if (nearAccess(x, y, 1.0)) continue; // never plant on / beside the pavilion access road
      // stand on the surface actually under the point: pavement strip of a
      // paved road, the containing area's ribbon, or the ground plane
      const ty = surfaceYAt(x, y);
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
      if (inPavementStrip(x, y)) return false; // never plant in the sidewalk
      if (nearParking(x, y, 1.0)) return false; // never plant on / beside a parking lot
      if (nearAccess(x, y, 1.0)) return false; // never plant on / beside the pavilion access road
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
        addTree(jx, surfaceYAt(jx, jy), -jy, species, 0.85 + rngVeg() * 0.55, -1);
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
            nearParking(cx + dy * sgn * off, cy - dx * sgn * off, 0.5) ||
            nearAccess(cx + dy * sgn * off, cy - dx * sgn * off, 0.5) ||
            !clearOfBuildings(
              cx + dy * sgn * off, cy - dx * sgn * off, 0.4) ||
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

  // The lot spots (and their {style, slot} assignments) were computed in the
  // cars section so they share the per-style mesh pairs; place them here.
  for (let i = 0; i < lotSpots.length; i++) {
    const o = lotSpots[i];
    const cm = carModels[o.style];
    // stand on the surface under the spot: its parking area's ribbon (or the
    // resolved surface for the road-side bays), same +0.02 bias as the
    // street-parked cars
    const oy = (o.areaIdx >= 0 ? areaYOf(o.areaIdx) : surfaceYAt(o.x, o.y)) + 0.02;
    _m.makeRotationY(o.yaw);
    _m.setPosition(o.x, oy, -o.y);
    cm.paintMesh.setMatrixAt(o.slot, _m);
    cm.trimMesh.setMatrixAt(o.slot, _m);
    if (cm.wheelMesh) cm.wheelMesh.setMatrixAt(o.slot, _m); // parked: aSpin stays 0
    _col.set(models.colors.cars[(rng() * models.colors.cars.length) | 0]);
    cm.paintMesh.setColorAt(o.slot, _col);
  }
  for (const s of models.carStyles) {
    const cm = carModels[s];
    if (!cm) continue;
    cm.paintMesh.instanceMatrix.needsUpdate = true;
    cm.trimMesh.instanceMatrix.needsUpdate = true;
    if (cm.wheelMesh) cm.wheelMesh.instanceMatrix.needsUpdate = true;
    if (cm.paintMesh.instanceColor) cm.paintMesh.instanceColor.needsUpdate = true;
  }

  // ---------------------------------------------------- on-carriageway audit
  // Final pass: count everything still placed on a carriageway belonging to
  // ANOTHER road. Pavement strips use the same angle-gated rule as the trim
  // (parallel/median overlaps left alone on purpose); parked cars, lot cars,
  // trees and pedestrians are tested against ANY other carriageway segment.
  let auditParked = 0, auditLots = 0, auditTrees = 0, auditWalkers = 0;
  let auditTreesInBuildings = 0;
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
      if (insideAnyBuilding(treeXs[i], -treeZs[i])) auditTreesInBuildings++;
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
  console.log('[traffic] trees in buildings: ' + auditTreesInBuildings);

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
      onCarriageway: onCarriageway, treesInBuildings: auditTreesInBuildings,
      lampPosts: lampPostMesh ? lampPostMesh.count : 0,
      lampedRoads: lampedRoads.size,
    },
    update(dt, elapsedTime) {
      if (!visible) return;
      const step = Math.min(Math.max(dt || 0, 0), 0.1);
      simTime = typeof elapsedTime === 'number' ? elapsedTime : simTime + step;
      models.update(simTime); // shared uTime uniform for vehicle materials
      updateCars(step);
      updatePeople(step);
      renderPeople(step);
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
          dir: b.dir, s: b.s, mode: b.route.mode, route: b.route.ref,
          v: +(b.swing ? BUS_TURN_V : b.v).toFixed(2),
          dwell: +b.dwell.toFixed(2), holding: b.dwell > 0 && b.stopIdx != null,
          stopIdx: b.stopIdx,
          loopS: b.route.loopS >= 0 ? +b.route.loopS.toFixed(1) : null,
          headLoop: !!b.route.headLoop, tailLoop: !!b.route.tailLoop,
          loopRun: b.loopRun ? +b.loopRun.s.toFixed(1) : null,
          swing: b.swing ? b.swing.phi : null,
          settle: b.settle ? b.settle.traveled : null,
          lim: b._lim || null, holdD: b._holdD != null ? +b._holdD.toFixed(2) : null,
          holdJ: b._holdJ != null ? b._holdJ : null,
        });
        // articulated rear section: its own rendered heading (trailer yaw)
        if (b.rearMesh) {
          grab(b.rearMesh, b.mi, 'bus-rear', i, {
            dir: b.dir, s: b.s, mode: b.route.mode, route: b.route.ref,
          });
        }
      }
      for (let i = 0; i < nCars; i++) {
        const c = cars[i];
        grab(carModels[c.style].paintMesh, c.slot, 'car', i, {
          dir: c.dir, s: c.s, turn: !!c.turn, di: c.di,
          parked: !!c.parked, w: driv[c.di] ? driv[c.di].w : 0,
          lane: c.lane,
          v: c.turn ? c.turn.v : c.v,
        });
      }
      return out;
    },
    // Test hook: state + rendered scene position of every person (used by
    // the collision probes; no gameplay meaning).
    debugPeople() {
      const out = [];
      for (let i = 0; i < nPeople; i++) {
        const p = people[i];
        personScenePos(p, _PP);
        out.push({
          i, x: _PP.x, z: -_PP.y,
          s: +p.s.toFixed(2), off: +p.off.toFixed(2),
          dodge: +(p.dodge || 0).toFixed(2), errand: p.errand != null,
          hold: p._hold || null,
          wait: !!p.wait, riding: !!p.riding,
          moving: !!p._moving, eff: +(p._eff || 0).toFixed(3),
          board: p.board ? p.board.phase : null,
          alight: p.alight ? p.alight.phase : null,
          enter: p.enter ? p.enter.phase : null,
          speed: +p.speed.toFixed(2),
        });
      }
      return out;
    },
    // Read-only heading/speed snapshot for the 22a3 smooth-turn probe: the
    // drawn yaw of every moving car and bus section (what the instance
    // matrices receive) + the speed its position step is bounded by.
    debugHeadings() {
      const out = [];
      for (let i = 0; i < nCars; i++) {
        const c = cars[i];
        if (c.parked) continue;
        out.push({
          kind: 'car', i, yaw: c.drawYaw, tyaw: c.pathYaw,
          v: c.turn ? c.turn.v : c.v,
        });
      }
      for (let i = 0; i < nBuses; i++) {
        const b = buses[i];
        out.push({ kind: 'bus', i, yaw: b.drawYaw, v: b.swing ? BUS_TURN_V : b.v });
        if (b.rearMesh) out.push({ kind: 'bus-rear', i, yaw: b.tr.th, v: b.v });
      }
      return out;
    },
    // Live world positions + speeds for the procedural audio synth
    // (audio.js). `horn` is true while the vehicle is braking for a
    // pedestrian / other vehicle (latched 0.6 s by flagHornBrake).
    // World: x = scene x, z = -scene y, y = height. Only
    // moving cars / transit + visible people; parked cars and riders
    // hidden aboard buses are silent. `i` is the stable vehicle index
    // used as a voice-pool key.
    audioSources() {
      const vehicles = [], outPeople = [];
      for (let i = 0; i < nBuses; i++) {
        const b = buses[i];
        if (!b) continue;
        if (!b.lastPose.x && !b.lastPose.y) continue; // not yet placed
        vehicles.push({
          kind: b.route.mode === 'tram' ? 'tram'
            : b.route.mode === 'bus' ? 'bus' : 'trolleybus',
          i, x: b.lastPose.x, y: 1.2, z: -b.lastPose.y,
          v: b.swing ? BUS_TURN_V : (b.v || 0),
          horn: simTime < (b.hornUntil || 0),
        });
      }
      for (let i = 0; i < nCars; i++) {
        const c = cars[i];
        if (!c || c.parked) continue;
        if (c.turn) {
          posAt(c.turn.path, c.turn.s, c.turn.seg, _P);
          vehicles.push({ kind: 'car', i, x: _P.x, y: 0.6, z: -_P.y,
            v: c.turn.v || 0, horn: simTime < (c.hornUntil || 0) });
        } else {
          const d = driv[c.di];
          const seg = posAt(d.path, c.s, c.seg, _P);
          const s1 = seg + 1 < d.path.n - 1 ? seg + 1 : seg;
          let dx = d.path.segDX[seg] + (d.path.segDX[s1] - d.path.segDX[seg]) * _P.t;
          let dy = d.path.segDY[seg] + (d.path.segDY[s1] - d.path.segDY[seg]) * _P.t;
          const il = 1 / (Math.hypot(dx, dy) || 1);
          dx *= il; dy *= il;
          const rx = dy * c.lane * c.dir, ry = -dx * c.lane * c.dir;
          vehicles.push({ kind: 'car', i, x: _P.x + rx, y: 0.6, z: -(_P.y + ry),
            v: c.v || 0, horn: simTime < (c.hornUntil || 0) });
        }
      }
      for (let i = 0; i < nPeople; i++) {
        const p = people[i];
        if (!p) continue; // defensive: never let one bad entry kill the synth
        if (p.riding || (p.enter && p.enter.phase === 2)) continue;
        const seg = posAt(p.path, p.s, p.seg, _P);
        const dx = p.path.segDX[seg], dy = p.path.segDY[seg];
        outPeople.push({
          x: _P.x + dy * p.off, y: p.y + 0.9, z: -(_P.y - dx * p.off),
          v: p.wait ? 0 : (p.board || p.alight ? 1.2 : (p.speed || 0)),
        });
      }
      return { vehicles, people: outPeople };
    },
    // Live counts split by the Pajura boundary (moving cars / walkers /
    // stop waiters / parked cars), for the spawn-outside density check.
    debugDensity() {
      let carIn = 0, carOut = 0, perIn = 0, perOut = 0, wait = 0, parked = 0;
      for (const c of cars) {
        if (c.parked) { parked++; continue; }
        let x, y;
        if (c.turn) {
          posAt(c.turn.path, c.turn.s, 0, _P);
          x = _P.x; y = _P.y;
        } else {
          const d = driv[c.di];
          posAt(d.path, c.s, c.seg, _P);
          x = _P.x; y = _P.y;
        }
        if (insideBnd(x, y)) carIn++; else carOut++;
      }
      for (const p of people) {
        if (p.wait) { wait++; continue; }
        const seg = posAt(p.path, p.s, p.seg, _P);
        const dx = p.path.segDX[seg], dy = p.path.segDY[seg];
        const x = _P.x + dy * p.off, y = _P.y - dx * p.off;
        if (insideBnd(x, y)) perIn++; else perOut++;
      }
      return {
        carIn, carOut, perIn, perOut, wait, parked,
        cars: nCars, people: nPeople, boundary: !!BND,
      };
    },
    // Spawn/despawn event ledger (kind -> { inside, outside }). The check is
    // that no event lands inside the boundary except `person-enter` /
    // `person-exit` (a walker fading into / out of a building door).
    debugEvents() {
      const out = {};
      for (const [k, e] of simEvents) out[k] = { inside: e.inside, outside: e.outside };
      return out;
    },
    // Door-errand coverage (how many walkers target a door, how many
    // doors are usable at all) — diagnostic for the building-entry fade.
    debugErrands() {
      let assigned = 0, entering = 0;
      for (const p of people) {
        if (p.errand != null) assigned++;
        if (p.enter) entering++;
      }
      return { assigned, entering, doors: doorIdx.length,
        entrances: ENTRANCES.length };
    },
    // 22c: a bus currently holding at a stop (dwell > 0 with a target stop)
    // whose front-section centre (b.lastPose) is within radius (scene m) of
    // pos [x, y]. Returns null or { vehicle, doors, routeRef, stopName,
    // stopS }.
    vehicleAtStop(pos, radius) {
      if (!pos || pos.length < 2) return null;
      const rad = radius != null ? radius : 0;
      const r2 = rad * rad;
      for (let i = 0; i < nBuses; i++) {
        const b = buses[i];
        if (!(b.dwell > 0) || b.stopIdx == null) continue;
        const dx = b.lastPose.x - pos[0], dy = b.lastPose.y - pos[1];
        if (dx * dx + dy * dy > r2) continue;
        const si = b.route.stopInfo[b.stopIdx];
        return {
          vehicle: b, doors: b.doors, routeRef: b.route.ref,
          stopName: si && si.name ? si.name : '', stopS: b.holdS,
        };
      }
      return null;
    },
    // 22f: live info about one vehicle (the internal bus object, e.g. from
    // vehicleAtStop). Returns null if the vehicle is not found, else the
    // pose/doors/route details walk.js needs while riding — including data
    // that only exists while MOVING (vehicleAtStop works only at a stop).
    vehicleInfo(vehicle) {
      if (!vehicle) return null;
      let b = null;
      for (let i = 0; i < nBuses; i++) {
        if (buses[i] === vehicle) { b = buses[i]; break; }
      }
      if (!b) return null;
      const r = b.route;
      let stopName = '';
      if (b.stopIdx != null && r.stopInfo[b.stopIdx]) {
        stopName = r.stopInfo[b.stopIdx].name || '';
      }
      // first stopInfo entry strictly ahead of b.s in direction b.dir
      // (never assume b.dir stays +1 — loop routes flip it). The 1 m
      // margin is load-bearing: a hold point clamps 0.5 m short of an
      // end-of-route stop (STOP_HOLD_OFF past the stop, clamped into
      // the path), so the bus sits 0..0.5 m behind the stop it is
      // serving at departure — with ahead > 0 that stop would still
      // count as "next" (and be announced as such).
      let next = null, nextAhead = Infinity;
      for (let j = 0; j < r.stops.length; j++) {
        const ahead = (r.stops[j] - b.s) * b.dir;
        if (ahead <= 1) continue;
        if (ahead < nextAhead) { nextAhead = ahead; next = r.stopInfo[j] || null; }
      }
      return {
        pos: [b.lastPose.x, b.lastPose.y],
        yaw: b.lastPose.yaw,
        doors: b.doors,
        routeRef: r.ref,
        mode: r.mode,
        holding: b.dwell > 0 && b.stopIdx != null,
        stopName,
        nextStopName: next && next.name ? next.name : '',
        nextStopS: next ? next.s : null,
        dwell: b.dwell,
        doorOpen: b.doorOpen, // 24: 0..1 slide-open amount
      };
    },
    // 24: door pick helper for click-to-board (walk.js). The door meshes are
    // InstancedMeshes (one instance per vehicle), so a raycast hit gives
    // { object, instanceId }; vehicleOf maps that back to the internal bus
    // object (feed it to vehicleInfo), or null when the hit is not a door.
    // vehicleMeshes / vehicleOfMesh cover the second click path: through
    // an open doorway the ray hits the far wall / floor / glass, not a
    // door leaf (raycast ignores the shader slide, and the doorway
    // centre is empty space). walk.js raycasts these too and gates the
    // hit on vehicle-local position near a door opening.
    doorPick() {
      return {
        meshes: doorMeshes,
        vehicleOf(object, instanceId) {
          for (let i = 0; i < nBuses; i++) {
            const b = buses[i];
            if ((b.doorMesh === object || b.doorMeshR === object) &&
                b.mi === instanceId) return b;
          }
          return null;
        },
        vehicleMeshes: [trolPaint, trolTrim, trolStripe, trolPaintR,
          trolTrimR, trolStripeR, trolGlass, trolGlassR, trolInt, trolIntR,
          tramPaint, tramTrim, tramStripe, tramPaintR, tramTrimR,
          tramStripeR, tramGlass, tramGlassR, tramInt, tramIntR]
          .filter(Boolean),
        vehicleOfMesh(object, instanceId) {
          for (let i = 0; i < nBuses; i++) {
            const b = buses[i];
            if ((b.mesh === object || b.trimMesh === object ||
                 b.stripeMesh === object || b.rearMesh === object ||
                 b.rearTrimMesh === object || b.rearStripeMesh === object ||
                 b.glassMesh === object || b.glassMeshR === object ||
                 b.intMesh === object || b.intMeshR === object) &&
                b.mi === instanceId) return b;
          }
          return null;
        },
      };
    },
    // 22c: holds per stop index per route since init (the 300 s check runs
    // from init, so the counters cover the check window) — proves every
    // stop of every route is served.
    debugStops() {
      const out = [];
      for (const r of routes) {
        const stops = [];
        for (let j = 0; j < r.stops.length; j++) {
          let holds = 0, last = -99;
          for (let i = 0; i < nBuses; i++) {
            const b = buses[i];
            if (b.route !== r) continue;
            holds += b.holds[j];
            if (b.holdT[j] > last) last = b.holdT[j];
          }
          stops.push({
            s: +r.stops[j].toFixed(1),
            name: r.stopInfo[j] ? (r.stopInfo[j].name || '') : '',
            holds,
            lastHold: last > -90 ? +last.toFixed(1) : null,
          });
        }
        out.push({
          ref: r.ref, mode: r.mode, len: +r.path.len.toFixed(1),
          loopS: r.loopS >= 0 ? +r.loopS.toFixed(1) : null, stops,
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
      for (const s of models.carStyles) {
        const cm = carModels[s];
        if (!cm) continue;
        cm.headMesh.visible = night;
        cm.tailMesh.visible = night;
      }
      lampMesh.visible = night;
      if (beamMesh) beamMesh.visible = night;
      if (busHeadMesh) busHeadMesh.visible = night;
      if (busTailMesh) busTailMesh.visible = night;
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
      models.dispose(); // frees every geometry/material models.js created
    },
  };
}