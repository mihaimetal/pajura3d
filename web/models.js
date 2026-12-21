// web/models.js — detailed low-poly procedural vehicles and people.
//
// How traffic.js should use this module (summary — the real wiring comes in a
// later task):
//
//   import { createModels } from './models.js';
//   const models = createModels(THREE);
//
//   // 1. One InstancedMesh pair per model, SHARING the same instanceMatrix:
//   //    - `paint` -> geometry tinted per instance (white vertex colors; the
//   //                colour comes from setColorAt(i, col));
//   // - `trim`  -> fixed-colour parts (glass, lights, bumpers, …),
//   //                used WITHOUT setColorAt.
//   // - `wheels` -> separate geometry (tyre + rim + hub, per-vertex aWheel
//   //                pivot) rendered with `v.wheelMaterial`, SAME instance
//   //                matrices as the body, but rotated in the shader by the
//   //                per-instance `aSpin` attribute (rad; integrate
//   //                speed / wheel radius per frame). Wheels must NOT be
//   //                merged into `trim` — they cannot spin that way.
//   // Both share one material (vertexColors). Only the paint mesh gets
//   //    instanceColor. Note: instanceColor multiplies every vertex colour of
//   //    the mesh, so dark trim baked into `paint` would get tinted too —
//   //    that is why fixed-colour parts live in `trim`.
//   const v = models.car('sedan');  // 'hatchback'|'sedan'|'estate'|'suv'|'van'|'taxi'
//   const paintMesh = new THREE.InstancedMesh(v.paint, v.material, n);
//   const trimMesh  = new THREE.InstancedMesh(v.trim,  v.material, n);
//   // setMatrixAt on BOTH with the same matrix; setColorAt only on paintMesh.
//
//   // 2. LOD: v.paint/v.trim = near detail; v.lodPaint/v.lodTrim = cheap far
//   //    version. Keep two InstancedMesh pairs and move instances between them
//   //    by distance (~140 m), or just use the lod pair where things are far.
//
//   // 3. Night lights: v.head / v.tail are anchor geometries baked at the
//   //    head/tail-light positions; instance them with models.materials.lampHead
//   //    / lampTail (MeshBasicMaterial, toneMapped:false) using the SAME matrices
//   //    as the vehicle, and show them only at night (mesh.visible = night),
//   //    like traffic.js does with its car head/tail light bars.
//
//   // 4. Public transport: models.bus() / models.trolleybus() / models.tram()
//   //    — 18 m articulated bodies (2 sections + bellows), window bands, doors,
//   //    lit route display. `stripe` = per-instance coloured livery stripe
//   //    (white geometry, tint with setColorAt — trolleybus style); `display` =
//   //    { geometry, material } route-number sign for the front (canvas texture,
//   //    MeshBasicMaterial). Trolleybuses carry two poles reaching y = 5.5
//   //    (= BUS_WIRE_Y in traffic.js); trams carry a pantograph (shoe ~5.48).
//
//   // 5. People: models.person() -> { body, head, bag }, each { geometry,
//   //    material }, for three InstancedMeshes sharing the same matrices
//   //    (bag on a subset only). The walk cycle runs in the VERTEX SHADER (no
//   //    skeleton): per-instance attributes aPhase (rad), aFreq (step rad/s),
//   //    aMove (0 = stand, 1 = walk), aScale (height factor). Call
//   //    P.fill(count, fn) ONCE to create those InstancedBufferAttributes on
//   //    body+head (fn(i, rec) sets rec.phase/freq/move/scale; rec defaults
//   //    phase 0, freq 6.2, move 1, scale 1). Then per frame:
//   //    models.update(elapsedTime) syncs the shared uTime uniform.
//   //    Colours: setColorAt on body = shirt, head = skin, bag = bag colour.
//   //    Shadows: leave castShadow as-is (a static T-pose shadow at city scale
//   //    is invisible), or set mesh.customDepthMaterial = P.depthMaterial for
//   //    an animated shadow.
//
// Conventions (same as traffic.js / app.js): metres, Y up, vehicles face +Z,
// origin on the ground under the centre of the vehicle/person. Cars ~3.9-4.9 m
// long, ~1.7-1.9 m wide; transit 18 m (2.5 m wide, roof ~2.9 m, wires at 5.5 m);
// people ~1.7 m. No real brands or logos: generic shapes, blank number plates,
// route displays with numbers only. Colour mix is Bucharest-ish (lots of white,
// grey, black, silver; some blue/red) — see models.colors.

import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ------------------------------------------------------------------ palettes

// Bucharest mix: white/silver/grey dominate, black is common, a few blues and
// reds, rare beige/green. Repetition = weight (pick with the same RNG style
// as traffic.js, then setColorAt on the paint mesh).
const CAR_COLORS = [
  '#f4f6f8', '#ffffff', '#e9ebee', '#dfe2e5',      // whites
  '#d3d6d9', '#c2c6ca', '#b1b5b9', '#9ea3a8',      // silvers / light greys
  '#878c91', '#6e7378', '#585d62', '#45494e',      // mid greys
  '#33373b', '#26292d', '#1c1e21',                 // dark greys / black
  '#2e4a7a', '#3d6fb5', '#232f3e',                 // blues (a few)
  '#9e2b25', '#b8453a',                            // reds (a few)
  '#7d6f5c', '#5c6b5a',                            // beige / rare green
];

const SHIRT_COLORS = [
  '#c0392b', '#2980b9', '#27ae60', '#f39c12', '#8e44ad', '#16a085',
  '#d35400', '#2c3e50', '#e8e4da', '#7f8c8d', '#c2185b', '#5d4037',
  '#00838f', '#9e9d24', '#3949ab', '#00695c',
];

// Light / white skin tones only (Bucharest pedestrians).
const SKIN_COLORS = [
  '#f7d7bb', '#f2c9a8', '#eec39f', '#e8b48f', '#f9e2cc', '#f0c3a0', '#eecbb0',
];

const BAG_COLORS = ['#3a2f28', '#7a1f1f', '#1f3a5c', '#4a4438', '#20242a'];

// People clothing (task 22d): muted everyday colours. Every person part is
// painted white and tinted per instance (setColorAt); torso/arms pick from
// CLOTHING_COLORS (a coat re-picks from the same palette), legs from
// TROUSER_COLORS, hair from HAIR_COLORS. Skirts, hats and umbrellas also pick
// from CLOTHING_COLORS (hats may instead take the torso colour = a hood).
const CLOTHING_COLORS = [
  '#5c6b7a', // slate
  '#6f7455', // olive
  '#33415e', // navy
  '#6e2f3a', // burgundy
  '#84888d', // grey
  '#c9bda6', // beige
  '#2f5d5a', // dark teal
  '#3c3f45', // charcoal
  '#e6e1d6', // off-white
  '#9c5233', // rust
  '#5c4057', // plum
];

const TROUSER_COLORS = [
  '#232b3d', // dark navy
  '#33363b', // charcoal
  '#5c6066', // grey
  '#4a3c30', // brown
  '#1e2023', // black
  '#8d7f5c', // khaki
];

const HAIR_COLORS = [
  '#b8b4ac', '#8a8580',             // greys
  '#221d1a',                        // black
  '#3d2c20', '#5a4632',             // browns
  '#a5813e',                        // blond
  '#7a3b2e',                        // red
];

// Livery: trolleybuses are Bucharest green with a white stripe (bodyCol
// below + white stripe geometry), so TROLLEY_STRIPES is kept only as the
// generic accent palette. Trams ride on a white body with a per-instance
// yellow / red stripe (traffic.js tints the stripe mesh), which keeps them
// clearly distinct from the green trolleys.
const TROLLEY_STRIPES = ['#2e7d4f', '#1f6fb2', '#b23a2f', '#e0b23c', '#00838f'];
const TRAM_COLORS = ['#e0b23c', '#c8342b'];

// ------------------------------------------------------------------ constants

const BUS_WIRE_Y = 6.0;   // contact-wire height (traffic.js): ~6 m span wires
const ART_LEN = 18.0;     // articulated length: front section + bellows + rear

// Car body styles (metres). Origin on the ground under the centre, front +Z.
// hood/deck/belt/roof shape the lofted hull; cz0..cz3 anchor the greenhouse
// side profile (windscreen base, roof front, roof rear, rear-window base).
const CAR_STYLES = {
  hatchback: {
    len: 3.90, wid: 1.70, wr: 0.30, ww: 0.21, belt: 0.95, hood: 0.82, deck: 0.90,
    roof: 1.44, cz0: 0.55, cz1: 0.05, cz2: -1.05, cz3: -1.60,
    headY: 0.70, tailY: 0.78,
  },
  sedan: {
    len: 4.50, wid: 1.76, wr: 0.31, ww: 0.22, belt: 0.95, hood: 0.80, deck: 0.92,
    roof: 1.42, cz0: 0.75, cz1: 0.15, cz2: -0.85, cz3: -1.55,
    headY: 0.70, tailY: 0.78,
  },
  estate: {
    len: 4.65, wid: 1.78, wr: 0.31, ww: 0.22, belt: 0.97, hood: 0.82, deck: 0.95,
    roof: 1.46, cz0: 0.80, cz1: 0.25, cz2: -1.30, cz3: -1.85,
    headY: 0.72, tailY: 0.80,
  },
  suv: {
    len: 4.55, wid: 1.86, wr: 0.34, ww: 0.25, belt: 1.10, hood: 0.98, deck: 1.06,
    roof: 1.68, cz0: 0.85, cz1: 0.30, cz2: -1.05, cz3: -1.70, gwid: 1.62,
    headY: 0.82, tailY: 0.90,
  },
  van: {
    len: 4.90, wid: 1.82, wr: 0.33, ww: 0.23, belt: 1.15, hood: 0.95, deck: 1.15,
    roof: 1.80, cz0: 1.15, cz1: 0.75, cz2: -1.55, cz3: -1.95,
    headY: 0.80, tailY: 0.92,
  },
  taxi: {
    len: 4.50, wid: 1.76, wr: 0.31, ww: 0.22, belt: 0.95, hood: 0.80, deck: 0.92,
    roof: 1.42, cz0: 0.75, cz1: 0.15, cz2: -0.85, cz3: -1.55,
    headY: 0.70, tailY: 0.78,
    color: '#e8b53a', // generic Bucharest taxi yellow (default instance tint)
  },
};
const CAR_STYLE_NAMES = Object.keys(CAR_STYLES);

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

// Merge helper: every part must end up with the same attribute set
// (position/normal/uv/color) and the same indexed-ness. Normalise to
// non-indexed — smooth normals survive toNonIndexed, so the lofted hull stays
// smooth while ExtrudeGeometry parts (non-indexed) and boxes merge cleanly.
function normPart(g) {
  let out = g;
  if (out.index) out = out.toNonIndexed();
  if (!out.attributes.normal) out.computeVertexNormals();
  if (!out.attributes.uv) {
    const n = out.attributes.position.count;
    // no THREE here (module receives it as a parameter): reuse the
    // BufferAttribute constructor of the position attribute
    const AttrCtor = out.attributes.position.constructor;
    out.setAttribute('uv', new AttrCtor(new Float32Array(n * 2), 2));
  }
  return out;
}

function mergeParts(parts) {
  const prepped = parts.map(normPart);
  const merged = mergeGeometries(prepped, false);
  for (const p of prepped) p.dispose();
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('models.js: mergeGeometries returned null (attribute mismatch)');
  return merged;
}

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

// Rounded-rectangle ring of points in the XY plane (x lateral, y up),
// counter-clockwise, used as loft cross-sections. Four corner arcs of
// arcSeg+1 points each plus one midpoint per straight edge.
function ringPoints(w, y0, y1, r, arcSeg) {
  const hw = w / 2;
  const rc = Math.max(0.001, Math.min(r, hw * 0.98, (y1 - y0) * 0.49));
  const pts = [];
  const arc = (cx, cy, a0, a1) => {
    for (let k = 0; k <= arcSeg; k++) {
      const a = a0 + (a1 - a0) * (k / arcSeg);
      pts.push([cx + Math.cos(a) * rc, cy + Math.sin(a) * rc]);
    }
  };
  const PI = Math.PI;
  arc(hw - rc, y0 + rc, -PI / 2, 0);       // bottom-right corner
  pts.push([hw, (y0 + y1) / 2]);           // right edge midpoint
  arc(hw - rc, y1 - rc, 0, PI / 2);        // top-right corner
  pts.push([0, y1]);                       // top midpoint
  arc(-(hw - rc), y1 - rc, PI / 2, PI);    // top-left corner
  pts.push([-hw, (y0 + y1) / 2]);          // left edge midpoint
  arc(-(hw - rc), y0 + rc, PI, PI * 1.5);  // bottom-left corner
  pts.push([0, y0]);                       // bottom midpoint
  return pts;
}

// Loft a smooth hull through rounded-rect rings stacked along Z (ascending z,
// i.e. rear -> front). Bridge quads + separate capped fans (hard cap edges),
// smooth vertex normals. sections: [{ z, w, y0, y1, r }], w = full width.
function loftHull(THREE, sections, arcSeg) {
  const rings = sections.map((s) => ringPoints(s.w, s.y0, s.y1, s.r, arcSeg));
  const M = rings[0].length;
  const pos = [];
  const idx = [];
  sections.forEach((s, i) => {
    for (const p of rings[i]) pos.push(p[0], p[1], s.z);
  });
  // side bridges (CCW rings + ascending z => outward normals)
  for (let i = 0; i < sections.length - 1; i++) {
    for (let j = 0; j < M; j++) {
      const j2 = (j + 1) % M;
      const a = i * M + j, b = i * M + j2;
      const c = (i + 1) * M + j2, d = (i + 1) * M + j;
      idx.push(a, b, c, a, c, d);
    }
  }
  // caps: own vertex copies + a centroid each (crisp nose/tail edges)
  const capOf = (ringIdx, front) => {
    const base = pos.length / 3;
    const ring = rings[ringIdx];
    for (const p of ring) pos.push(p[0], p[1], sections[ringIdx].z);
    const cz = sections[ringIdx].z;
    let cx = 0, cy = 0;
    for (const p of ring) { cx += p[0]; cy += p[1]; }
    cx /= ring.length; cy /= ring.length;
    const cIdx = base + ring.length;
    pos.push(cx, cy, cz);
    for (let j = 0; j < M; j++) {
      const j2 = (j + 1) % M;
      if (front) idx.push(cIdx, base + j, base + j2);
      else idx.push(cIdx, base + j2, base + j);
    }
  };
  capOf(sections.length - 1, true);   // front (+Z)
  capOf(0, false);                    // rear (-Z)

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// Extrude a side profile (points [z, y] along the car's length axis) across
// the width, with a bevel that rounds every silhouette edge. The shape lives
// in (x=length, y=height), extruded along z, then rotated so extrusion = X.
function partExtrude(THREE, pts, width, bev, color) {
  const shape = new THREE.Shape();
  shape.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
  shape.closePath();
  const depth = Math.max(width - 2 * bev, 0.02);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: bev, bevelSize: bev,
    bevelOffset: 0, bevelSegments: 2, curveSegments: 1, steps: 1,
  });
  g.rotateY(-Math.PI / 2); // shape x -> world +z, extrusion -> world x
  // recentre on x: extrusion spanned [-(depth+bev), bev] -> shift by depth/2
  g.translate(depth / 2, 0, 0);
  paintGeom(g, THREE, color);
  return g;
}

// Straight bar from (y0, z0) to (y1, z1) in the local Y-Z plane at lateral x
// (same helper as traffic.js, for trolley poles / pantograph arms).
function barBetween(THREE, x, y0, z0, y1, z1, w, color) {
  const dy = y1 - y0, dz = z1 - z0;
  const len = Math.hypot(dy, dz);
  const g = new THREE.BoxGeometry(w, len, w);
  paintGeom(g, THREE, color);
  g.rotateX(Math.atan2(dz, dy));
  g.translate(x, (y0 + y1) / 2, (z0 + z1) / 2);
  return g;
}

// Tag a geometry with its wheel centre (per-vertex aWheel): the wheel
// material rotates vertices around the X axis through this pivot by the
// per-instance aSpin angle, so wheels spin while the body stays rigid.
function tagWheel(g, THREE, x, y, z) {
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    a[i * 3] = x; a[i * 3 + 1] = y; a[i * 3 + 2] = z;
  }
  g.setAttribute('aWheel', new THREE.BufferAttribute(a, 3));
  return g;
}

// One wheel: tyre + (hi only) rim disc and hub. Axle along X. Wheels live
// in their own geometry (v.wheels, v.wheelMaterial), NOT in `trim`: a
// merged trim part shares the body's instance matrix and cannot rotate
// on its own. All four wheels of a vehicle share one instance (one
// aSpin value); transit rear-axle wheels are split at the bellows joint
// like the other parts and ride the trailer matrix.
function wheelParts(THREE, x, y, z, R, WW, hi) {
  const parts = [partCylinder(THREE, R, WW, hi ? 12 : 7, x, y, z, '#141519')];
  if (hi) {
    const out = x >= 0 ? 1 : -1;
    parts.push(partCylinder(THREE, R * 0.60, WW * 0.55, 10,
      x + out * WW * 0.26, y, z, '#a9aeb4'));
    parts.push(partCylinder(THREE, R * 0.16, WW * 0.62, 6,
      x + out * WW * 0.30, y, z, '#5a5f64'));
  }
  return parts.map((p) => tagWheel(p, THREE, x, y, z));
}

// ------------------------------------------------------------------ cars

// Lofted hull cross-sections, rear -> front (ascending z).
function carHullSections(S, lod) {
  const L = S.len, W = S.wid, hz = L / 2;
  const hood = S.hood, belt = S.belt, deck = S.deck;
  const cz0 = S.cz0, cz3 = S.cz3;
  const deckZ = Math.max(cz3 - 0.28, -hz + 0.30);
  const sec = (z, w, y0, y1, r) => ({ z, w, y0, y1, r });
  const all = [
    sec(-hz + 0.03, W * 0.82, 0.38, deck - 0.16, 0.13),   // tail face
    sec(-hz + 0.24, W * 0.955, 0.32, deck - 0.03, 0.15),
    sec(deckZ, W * 0.99, 0.31, deck + 0.01, 0.15),        // rear deck
    sec(cz3 + 0.15, W * 0.995, 0.30, belt - 0.01, 0.15),  // rear quarter
    sec((cz0 + cz3) / 2, W, 0.30, belt, 0.15),            // doors
    sec(cz0 - 0.05, W, 0.30, belt - 0.02, 0.15),          // cowl
    sec(cz0 + 0.35, W, 0.30, (hood + belt) / 2 + 0.02, 0.16), // fenders
    sec(hz - 0.24, W * 0.965, 0.31, hood - 0.01, 0.16),   // bonnet
    sec(hz - 0.03, W * 0.84, 0.36, hood - 0.14, 0.13),    // nose face
  ];
  if (lod) return [all[0], all[2], all[4], all[7], all[8]];
  return all;
}

function buildCar(THREE, style, lod) {
  const S = CAR_STYLES[style];
  if (!S) throw new Error('models.js: unknown car style ' + style);
  const L = S.len, W = S.wid, hz = L / 2;
  const belt = S.belt, roof = S.roof;
  const gw = S.gwid || (W - 0.16); // greenhouse (glass) width
  const bev = lod ? 0.03 : 0.05;
  const paint = [], trim = [], wheels = [];

  // hull + greenhouse glass + roof panel (hull is white — tinted per instance)
  paint.push(paintGeom(loftHull(THREE, carHullSections(S, lod), lod ? 1 : 3),
    THREE, '#ffffff'));
  trim.push(partExtrude(THREE, [
    [S.cz0, belt - 0.10], [S.cz1, roof - 0.03], [S.cz2, roof], [S.cz3, belt - 0.10],
  ], gw, bev, '#222a33'));
  if (!lod) {
    paint.push(partExtrude(THREE, [
      [S.cz1 - 0.10, roof + 0.05], [S.cz2 + 0.10, roof + 0.05],
      [S.cz2 + 0.10, roof - 0.07], [S.cz1 - 0.10, roof - 0.07],
    ], gw + 0.06, 0.025, '#ffffff'));
  }

  // bumpers + lower intake
  trim.push(partBox(THREE, W * 0.92, 0.22, 0.26, 0, 0.47, hz - 0.09, '#33383e'));
  trim.push(partBox(THREE, W * 0.92, 0.22, 0.26, 0, 0.49, -hz + 0.09, '#33383e'));
  trim.push(partBox(THREE, W * 0.46, 0.10, 0.06, 0, 0.40, hz - 0.02, '#1b1e22'));

  // head / tail lights (day lenses; night anchors are separate geometries)
  for (const sx of [1, -1]) {
    trim.push(partBox(THREE, 0.34, 0.12, 0.10, sx * (W / 2 - 0.30), S.headY, hz - 0.03, '#e9ecdf'));
    trim.push(partBox(THREE, 0.30, 0.11, 0.08, sx * (W / 2 - 0.27), S.tailY, -hz + 0.03, '#b3271e'));
  }

  if (!lod) {
    // mirrors: arm + housing at the A-pillar line
    for (const sx of [1, -1]) {
      paint.push(partBox(THREE, 0.09, 0.03, 0.05, sx * (W / 2 + 0.02), belt + 0.13, S.cz0 - 0.10, '#ffffff'));
      paint.push(partBox(THREE, 0.06, 0.10, 0.13, sx * (W / 2 + 0.07), belt + 0.16, S.cz0 - 0.10, '#ffffff'));
    }
    // number plates (blank, with the blue EU strip on the left)
    for (const sz of [1, -1]) {
      trim.push(partBox(THREE, 0.50, 0.11, 0.025, 0, 0.47, sz * (hz + 0.045), '#eceadb'));
      trim.push(partBox(THREE, 0.055, 0.11, 0.028, -0.222, 0.47, sz * (hz + 0.047), '#24408e'));
    }
    if (style === 'suv') { // roof rails
      for (const sx of [1, -1]) {
        paint.push(partBox(THREE, 0.05, 0.05, 1.30, sx * (gw / 2 - 0.15), roof + 0.09, (S.cz1 + S.cz2) / 2, '#ffffff'));
      }
    }
    if (style === 'taxi') { // roof sign (generic, no logo; white = takes the taxi tint)
      paint.push(partBox(THREE, 0.52, 0.13, 0.22, 0, roof + 0.115, S.cz1 + 0.30, '#ffffff'));
      trim.push(partBox(THREE, 0.56, 0.03, 0.26, 0, roof + 0.055, S.cz1 + 0.30, '#2a2d31'));
    }
  }

  // wheels: separate geometry (see wheelParts) so they can spin
  const wzF = hz - 0.85, wzR = -(hz - 0.90);
  const wx = W / 2 - S.ww * 0.5 + 0.015;
  for (const sx of [1, -1]) {
    wheels.push(...wheelParts(THREE, sx * wx, S.wr, wzF, S.wr, S.ww, !lod));
    wheels.push(...wheelParts(THREE, sx * wx, S.wr, wzR, S.wr, S.ww, !lod));
  }

  // night-light anchors (share the car's instance matrices)
  const head = mergeParts([
    partBox(THREE, 0.36, 0.13, 0.06, W / 2 - 0.30, S.headY, hz + 0.01, '#ffffff'),
    partBox(THREE, 0.36, 0.13, 0.06, -(W / 2 - 0.30), S.headY, hz + 0.01, '#ffffff'),
  ]);
  const tail = mergeParts([
    partBox(THREE, 0.32, 0.12, 0.06, W / 2 - 0.27, S.tailY, -hz - 0.01, '#ffffff'),
    partBox(THREE, 0.32, 0.12, 0.06, -(W / 2 - 0.27), S.tailY, -hz - 0.01, '#ffffff'),
  ]);

  const lodV = lod ? null : buildCar(THREE, style, true);
  return {
    kind: 'car', style,
    paint: mergeParts(paint),
    trim: mergeParts(trim),
    wheels: mergeParts(wheels),
    lodPaint: lodV ? lodV.paint : null,
    lodTrim: lodV ? lodV.trim : null,
    lodWheels: lodV ? lodV.wheels : null,
    head, tail,
    dims: { len: L, wid: W, hei: roof, wr: S.wr },
    defaultColor: S.color || null,
  };
}

// ------------------------------------------------------------------ transit

// 18 m articulated body: front section z in [-0.8, 9.0], bellows
// [-2.0, -0.8], rear section [-9.0, -2.0]. kind: bus|trolleybus|tram.
function buildTransit(THREE, kind, lod) {
  const W = 2.50;
  const trol = kind === 'trolleybus';
  const tram = kind === 'tram';
  // troleibuz: Bucharest green body (+ white stripe); bus/tram: white body,
  // stripe tinted per instance by traffic.js
  const bodyCol = trol ? '#2e7d4f' : '#ffffff';
  const paint = [], trim = [], glass = [], interior = [], wheels = [];
  const GLASS_COL = '#b9d6e2'; // pale tint; the glass material adds transparency

  // door openings: the window band and livery stripe are cut into segments
  // around each door so the dark door frame reads as a real opening once the
  // leaves slide apart (see the doors loop below)
  const doorZ = [7.15, 0.35, -4.80];
  const DOOR_SX = -1; // doors on the RIGHT side only: facing +Z, the
  // right hand is -X (RotationY maps local -X to world (-cos yaw, sin yaw))
  const DOOR_HALF = 0.69;
  const zSegs = (z0, z1) => {
    const cuts = doorZ.map((z) => [z - DOOR_HALF, z + DOOR_HALF])
      .filter((c) => c[0] > z0 && c[1] < z1).sort((a, b) => a[0] - b[0]);
    const out = [];
    let cur = z0;
    for (const [c0, c1] of cuts) { if (c0 > cur) out.push([cur, c0]); cur = c1; }
    if (z1 > cur) out.push([cur, z1]);
    return out;
  };
  const section = (z0, z1, withFront) => {
    const len = z1 - z0, cz = (z0 + z1) / 2;
    // Hollow cabin: thin side/end/header panels instead of a solid body
    // box, so the glass window band (below) and the open doors look into
    // a real interior (floor + seats) instead of solid paint. Exterior
    // silhouette is unchanged — the panels sit on the same outer planes.
    // Lower side panels and the skirt are cut at the door zones too: a
    // full-length panel / skirt wall across a doorway is opaque up to
    // y=1.75 / y=1.05 and hides the interior (and the step) behind it.
    // Door zones get only a low sill / threshold below the interior
    // floor (top y=0.84, floor top 0.92) so the doorway is open
    // 0.84..2.45 (header) and the floor is visible through it.
    const doorIn = doorZ.filter((dz) => dz > z0 && dz < z1);
    for (const sx of [1, -1]) {
      // Only the right side (DOOR_SX) is cut at door zones; the left side
      // keeps a continuous lower panel, header and glass (no fake doorway).
      const segs = sx === DOOR_SX ? zSegs(z0, z1) : [[z0, z1]];
      for (const [a, b] of segs)
        paint.push(partBox(THREE, 0.06, 0.70, b - a, sx * (W / 2 - 0.03), 1.40, (a + b) / 2, bodyCol)); // lower side
      paint.push(partBox(THREE, 0.06, 0.25, len, sx * (W / 2 - 0.03), 2.575, cz, bodyCol)); // header above glass
      if (sx === DOOR_SX) for (const dz of doorIn)
        paint.push(partBox(THREE, 0.06, 0.24, 1.38, sx * (W / 2 - 0.03), 0.72, dz, bodyCol)); // door sill
    }
    // outer end face only (front of the front section / rear of the rear
    // section) — the inner ends stay open so the cabins connect through
    // the bellows instead of being walled off from each other
    paint.push(partBox(THREE, W - 0.12, 0.70, 0.06, 0, 1.40,
      withFront ? z1 - 0.03 : z0 + 0.03, bodyCol));
    // skirt: side bands only (right side cut at doors, left continuous);
    // the underbelly box below covers the gap between them
    for (const sx of [1, -1]) {
      const segs = sx === DOOR_SX ? zSegs(z0, z1) : [[z0, z1]];
      for (const [a, b] of segs)
        trim.push(partBox(THREE, 0.06, 0.60, b - a, sx * (W / 2 - 0.03), 0.75, (a + b) / 2, '#31353b'));
    }
    for (const dz of doorIn)
      trim.push(partBox(THREE, W - 0.10, 0.24, 1.38, 0, 0.72, dz, '#31353b')); // door threshold
    // window band: thin side glass per side (right cut at doors, left
    // continuous) — a single full-width slab would wall off the cabin
    for (const sx of [1, -1]) {
      const segs = sx === DOOR_SX ? zSegs(z0 + 0.3, z1 - 0.3) : [[z0 + 0.3, z1 - 0.3]];
      for (const [a, b] of segs)
        glass.push(partBox(THREE, 0.06, 0.70, b - a, sx * (W / 2 - 0.03), 2.10, (a + b) / 2, GLASS_COL));
    }
    trim.push(partBox(THREE, W - 0.10, 0.14, len - 0.2, 0, 2.77, cz, '#c9ced3')); // roof
    // interior: floor, ceiling, transverse seat rows (skip door zones)
    interior.push(partBox(THREE, W - 0.24, 0.08, len - 0.10, 0, 0.88, cz, '#c8cdd2'));
    interior.push(partBox(THREE, W - 0.24, 0.06, len - 0.10, 0, 2.68, cz, '#e8eaec'));
    // Side benches, not a full-width bench: one 0.52 m block per side
    // (x 0.61..1.13, flush with the floor edge) leaves a 1.22 m clear
    // aisle between the inner faces — the avatar's shoulder span is
    // 0.57 m, so the aisle fits him with 0.65 m to spare. Backrests
    // face forward (+Z), as before, just split the same way.
    for (let z = z0 + 0.95; z <= z1 - 0.95; z += 1.35) {
      if (doorZ.some((dz) => Math.abs(z - dz) < 0.85)) continue;
      for (const sx of [1, -1]) {
        interior.push(partBox(THREE, 0.52, 0.18, 0.42, sx * 0.87, 1.15, z, '#46689a'));    // cushion
        interior.push(partBox(THREE, 0.52, 0.70, 0.12, sx * 0.87, 1.75, z - 0.30, '#3c5f8c')); // backrest
      }
    }
  };
  section(-0.8, 9.0, true);
  section(-9.0, -2.0, false);

  // front face: windscreen (glass), grille, bumper, headlights
  glass.push(partBox(THREE, W - 0.20, 1.10, 0.10, 0, 1.95, 8.98, GLASS_COL));
  trim.push(partBox(THREE, 1.10, 0.16, 0.06, 0, 1.22, 8.99, '#1b1e22'));
  trim.push(partBox(THREE, W - 0.04, 0.34, 0.30, 0, 0.62, 8.95, '#23262a'));
  for (const sx of [1, -1]) {
    trim.push(partBox(THREE, 0.42, 0.14, 0.08, sx * 0.88, 0.98, 8.99, '#e9ecdf'));
  }
  // rear face: window (glass), bumper, vertical tail-light stacks
  glass.push(partBox(THREE, W - 0.30, 0.80, 0.10, 0, 2.05, -8.98, GLASS_COL));
  trim.push(partBox(THREE, W - 0.04, 0.34, 0.30, 0, 0.62, -8.95, '#23262a'));
  for (const sx of [1, -1]) {
    trim.push(partBox(THREE, 0.30, 0.40, 0.08, sx * 0.95, 1.05, -8.99, '#b3271e'));
  }

  // bellows (accordion joint): hollow shell only — top, bottom and side
  // panels, NEVER a solid core. A solid box here is a black wall across
  // the cabin (it used to block the passage between the front and rear
  // sections, despite the open inner ends above). The ribs are perimeter
  // strips for the same reason: the accordion reads from outside, the
  // aisle stays open through it.
  trim.push(partBox(THREE, W - 0.30, 0.12, 1.20, 0, 2.70, -1.40, '#23262a')); // top
  trim.push(partBox(THREE, W - 0.30, 0.12, 1.20, 0, 0.60, -1.40, '#23262a')); // bottom
  for (const sx of [1, -1])
    trim.push(partBox(THREE, 0.06, 2.20, 1.20, sx * (W / 2 - 0.18), 1.65, -1.40, '#23262a'));
  if (!lod) {
    for (let i = 0; i < 5; i++) {
      const rz = -1.90 + i * 0.25;
      trim.push(partBox(THREE, W - 0.14, 0.06, 0.07, 0, 2.71, rz, '#2e3238')); // top rib
      trim.push(partBox(THREE, W - 0.14, 0.06, 0.07, 0, 0.59, rz, '#2e3238')); // bottom rib
      for (const sx of [1, -1])
        trim.push(partBox(THREE, 0.06, 2.34, 0.07, sx * (W / 2 - 0.18), 1.65, rz, '#2e3238'));
    }
  }
  // floor + ceiling across the joint, bridging the gap between the two
  // sections' interior floors (front ends at -0.85, rear starts at -2.05)
  interior.push(partBox(THREE, W - 0.24, 0.08, 1.30, 0, 0.88, -1.45, '#c8cdd2'));
  interior.push(partBox(THREE, W - 0.24, 0.06, 1.30, 0, 2.68, -1.45, '#e8eaec'));
  // underbelly
  trim.push(partBox(THREE, W - 0.30, 0.30, ART_LEN - 0.20, 0, 0.42, 0, '#191c20'));

  // doors: the frame is a BORDER only (two posts + a top bar) so the
  // open doorway is a real hole into the cabin, not a solid slab — it
  // lives in the `doors` geometry too (tagged aSlide 0 so it never
  // slides) so a click on the frame still hits it; each door is TWO
  // glass leaves that slide apart along the body. Every part is tagged
  // per-vertex with aSlide (+/-1 = slide direction, 0 = static frame);
  // traffic.js instances it per vehicle and drives the opening with a
  // per-instance aOpen attribute (see doorMat below). The leaves are
  // see-through glass (doorMat modulates alpha by aSlide); the frame
  // stays opaque.
  const doors = [];
  const tagSlide = (g, v) => {
    const n = g.attributes.position.count;
    const a = new Float32Array(n);
    a.fill(v);
    g.setAttribute('aSlide', new THREE.BufferAttribute(a, 1));
    return g;
  };
  for (const z of doorZ) {
    for (const sx of [DOOR_SX]) { // right side only
      // border only: posts at the opening edges + a top bar — the centre
      // stays clear so an open door shows the cabin, not a dark slab
      for (const half of [1, -1])
        doors.push(tagSlide(partBox(THREE, 0.045, 1.74, 0.10,
          sx * (W / 2 + 0.005), 1.62, z + half * 0.64, '#22262b'), 0));
      doors.push(tagSlide(partBox(THREE, 0.045, 0.12, 1.38,
        sx * (W / 2 + 0.005), 2.55, z, '#22262b'), 0));
      for (const half of [1, -1]) {
        doors.push(tagSlide(partBox(THREE, 0.050, 1.74, 0.60,
          sx * (W / 2 + 0.02), 1.62, z + half * 0.31, '#8fb0c2'), half));
        if (!lod) {
          // white edge seal on the meeting edge — the pair reads as the
          // centre divider when the doors are closed
          doors.push(tagSlide(partBox(THREE, 0.055, 1.78, 0.03,
            sx * (W / 2 + 0.02), 1.62, z + half * 0.015, '#ffffff'), half));
        }
      }
    }
  }

  // roof pods
  if (!lod) {
    trim.push(partBox(THREE, 1.30, 0.20, 2.40, 0, 2.94, 4.60, '#b9bec3'));
    trim.push(partBox(THREE, 1.10, 0.16, 1.60, 0, 2.92, -5.50, '#b9bec3'));
  }

  // wheels: front axle, drive axle, trailer axle — separate geometry
  // (see wheelParts) so they can spin; traffic.js splits it at the
  // bellows joint, so the trailer axle rides the rear matrix
  const axles = [7.30, 0.60, -5.90];
  for (const z of axles) {
    for (const sx of [1, -1]) {
      wheels.push(...wheelParts(THREE, sx * 1.06, 0.50, z, 0.50, 0.30, !lod));
    }
  }

  // roof gear: trolley poles (trolleybus) or pantograph (tram)
  if (trol) {
    const px = 0.55, y0 = 2.99, z0 = 2.60, y1 = BUS_WIRE_Y - 0.02, z1 = -0.90;
    for (const sx of [px, -px]) {
      trim.push(partBox(THREE, 0.26, 0.30, 0.70, sx, y0, z0, '#31353b'));
      trim.push(barBetween(THREE, sx, y0, z0, y1, z1, 0.07, '#8b9096'));
      trim.push(partBox(THREE, 0.10, 0.10, 0.30, sx, y1, z1, '#8b9096'));
    }
  } else if (tram) {
    // single-arm pantograph (same shapes as traffic.js, shifted onto the rear section)
    trim.push(partBox(THREE, 1.50, 0.12, 2.00, 0, 2.86, -4.90, '#31353b'));
    trim.push(barBetween(THREE, 0, 2.92, -4.00, 4.10, -5.30, 0.08, '#8b9096'));
    trim.push(barBetween(THREE, 0, 4.10, -5.30, 5.34, -4.55, 0.07, '#8b9096'));
    trim.push(partBox(THREE, 1.90, 0.06, 0.18, 0, 5.38, -4.55, '#8b9096'));
    trim.push(partBox(THREE, 0.90, 0.06, 0.14, 0, 5.45, -4.55, '#8b9096'));
  }

  // livery stripe (white; tint per instance) — side bands only (right cut
  // around the door openings, left continuous), like the window band
  const stripe = mergeParts([
    ...[[-0.75, 8.95], [-8.95, -2.05]].flatMap(([z0, z1]) =>
      [1, -1].flatMap((sx) =>
        (sx === DOOR_SX ? zSegs(z0, z1) : [[z0, z1]]).map(([a, b]) =>
          partBox(THREE, 0.06, 0.34, b - a, sx * (W / 2 + 0.01), 1.30, (a + b) / 2, '#ffffff')))),
  ]);

  // night-light anchors
  const head = mergeParts([
    partBox(THREE, 0.44, 0.15, 0.06, 0.88, 0.98, 9.02, '#ffffff'),
    partBox(THREE, 0.44, 0.15, 0.06, -0.88, 0.98, 9.02, '#ffffff'),
  ]);
  const tail = mergeParts([
    partBox(THREE, 0.32, 0.42, 0.06, 0.95, 1.05, -9.02, '#ffffff'),
    partBox(THREE, 0.32, 0.42, 0.06, -0.95, 1.05, -9.02, '#ffffff'),
  ]);

  const lodV = lod ? null : buildTransit(THREE, kind, true);
  return {
    kind,
    paint: mergeParts(paint),
    trim: mergeParts(trim),
    wheels: mergeParts(wheels),
    glass: mergeParts(glass),
    interior: mergeParts(interior),
    lodPaint: lodV ? lodV.paint : null,
    lodTrim: lodV ? lodV.trim : null,
    lodWheels: lodV ? lodV.wheels : null,
    lodGlass: lodV ? lodV.glass : null,
    lodInterior: lodV ? lodV.interior : null,
    stripe,
    head, tail,
    doors: mergeParts(doors),
    dims: { len: ART_LEN, wid: W, hei: 2.9, wr: 0.50 },
  };
}

// ------------------------------------------------------------------ people

// Vertex-shader walk cycle (no skeleton). Injected into a Lambert material;
// per-vertex aPivot/aPivot2 (vec3) + aLimb (vec4: x=swing, y=knee, z=head,
// w=torso), per-instance aPhase/aFreq/aMove/aScale. Every person geometry
// must carry ALL of them (zeros where a part does not move) or the compile
// fails. NOTE: the scalars are packed into ONE vec4 because the attribute
// budget is tight — instanceMatrix (mat4) alone eats 4 locations, and
// SwiftShader rejects programs above ~16 attribute slots.
function makeWalkInjector(personUniforms) {
  return function injectWalk(shader) {
    shader.uniforms.uTime = personUniforms.uTime;
    let vs = shader.vertexShader;
    vs = 'attribute vec3 aPivot;\nattribute vec3 aPivot2;\nattribute vec4 aLimb;\n' +
      'attribute float aPhase;\nattribute float aFreq;\nattribute float aMove;\nattribute float aScale;\n' +
      'uniform float uTime;\n' + vs;
    // rotate object normals with the limb swing (only lit materials have this chunk)
    if (vs.includes('#include <beginnormal_vertex>')) {
      vs = vs.replace('#include <beginnormal_vertex>',
        'vec3 objectNormal = vec3( normal );\n' +
        'float waN = aLimb.x * sin(uTime * aFreq + aPhase) * aMove;\n' +
        'float wcN = cos(waN), wsN = sin(waN);\n' +
        'objectNormal = vec3(objectNormal.x, wcN * objectNormal.y - wsN * objectNormal.z, wsN * objectNormal.y + wcN * objectNormal.z);\n' +
        '#ifdef USE_TANGENT\nvec3 objectTangent = vec3( tangent.xyz );\n#endif');
    }
    vs = vs.replace('#include <begin_vertex>',
      'vec3 transformed = vec3( position );\n' +
      // torso counter-yaw around the vertical axis through (0, 1.20, 0),
      // opposite phase to the legs; applied BEFORE the limb swing
      'float ta = 0.10 * aLimb.w * sin(uTime * aFreq + aPhase + 1.5708) * aMove;\n' +
      'float tc = cos(ta), ts = sin(ta);\n' +
      'vec3 tp = transformed - vec3(0.0, 1.20, 0.0);\n' +
      'transformed = vec3(tc * tp.x + ts * tp.z, tp.y, -ts * tp.x + tc * tp.z) + vec3(0.0, 1.20, 0.0);\n' +
      // idle head turn around the neck pivot (aPivot); zero while walking
      'float ha = 0.15 * aLimb.z * (1.0 - aMove) * sin(uTime * 0.7 + aPhase * 2.0);\n' +
      'float hc = cos(ha), hs = sin(ha);\n' +
      'vec3 hp = transformed - aPivot;\n' +
      'transformed = vec3(hc * hp.x + hs * hp.z, hp.y, -hs * hp.x + hc * hp.z) + aPivot;\n' +
      // knee bend (aLimb.y = 1, lower leg only): rotate around aPivot2 in
      // the same YZ-plane convention, in REST space BEFORE the hip swing, so
      // the swing carries thigh+shin together and the shin stays attached at
      // the knee even after the swing has moved it (rotating around the
      // static aPivot2 after the swing detached the shin). * aMove: the knees
      // stay straight while standing (no idle marching). The person faces
      // +Z, so a positive swing angle moves the foot towards -Z (backwards):
      // the shin bends (trails) while the leg swings FORWARD, i.e. when
      // sin(phase) * sign(swing) < 0, and straightens through the stance
      // phase. Feet stay near the ground because the swing pivot is the hip.
      'float ka = 0.9 * aLimb.y * aMove * max(0.0, -sin(uTime * aFreq + aPhase) * sign(aLimb.x));\n' +
      'float kc = cos(ka), ks = sin(ka);\n' +
      'vec3 kp = transformed - aPivot2;\n' +
      'transformed = vec3(kp.x, kc * kp.y - ks * kp.z, ks * kp.y + kc * kp.z) + aPivot2;\n' +
      // limb swing around aPivot in the YZ plane (the main gait motion)
      'float waP = aLimb.x * sin(uTime * aFreq + aPhase) * aMove;\n' +
      'float wcP = cos(waP), wsP = sin(waP);\n' +
      'vec3 pv = transformed - aPivot;\n' +
      'transformed = vec3(pv.x, wcP * pv.y - wsP * pv.z, wsP * pv.y + wcP * pv.z) + aPivot;\n' +
      // vertical bob for torso/head (limbs keep their feet near the ground),
      // plus a subtle idle sway while standing (aMove = 0)
      'float bobW = clamp(1.0 - abs(aLimb.x) * 3.0, 0.0, 1.0);\n' +
      'float bob = abs(sin(uTime * aFreq + aPhase)) * bobW * aMove;\n' +
      'transformed.y += (0.030 * bob + 0.010 * (1.0 - aMove) * (0.5 + 0.5 * sin(uTime * 1.7 + aPhase * 2.0))) * aScale;\n' +
      'transformed *= aScale;');
    shader.vertexShader = vs;
  };
}

// Tag a geometry with every per-vertex attribute the walk shader reads.
// pivot/swing: main limb swing (YZ-plane rotation around pivot, amplitude in
// rad -> aLimb.x). knee: 1 marks lower-leg vertices, which bend around
// pivot2 (aLimb.y). head: 1 marks head/hair/hat (idle yaw around aPivot =
// neck; aLimb.z). torso: 1 marks torso/arms (counter-yaw around (0, 1.20,
// 0); aLimb.w). Parts that do not bend use zero values; every geometry MUST
// end up with all the attributes.
function limbTag(g, THREE, pivot, swing, knee, head, torso, pivot2) {
  const n = g.attributes.position.count;
  const piv = new Float32Array(n * 3);
  const piv2 = new Float32Array(n * 3);
  const limb = new Float32Array(n * 4);
  const p2 = pivot2 || [0, 0, 0];
  for (let i = 0; i < n; i++) {
    piv[i * 3] = pivot[0]; piv[i * 3 + 1] = pivot[1]; piv[i * 3 + 2] = pivot[2];
    piv2[i * 3] = p2[0]; piv2[i * 3 + 1] = p2[1]; piv2[i * 3 + 2] = p2[2];
    limb[i * 4] = swing;
    limb[i * 4 + 1] = knee || 0;
    limb[i * 4 + 2] = head || 0;
    limb[i * 4 + 3] = torso || 0;
  }
  g.setAttribute('aPivot', new THREE.BufferAttribute(piv, 3));
  g.setAttribute('aPivot2', new THREE.BufferAttribute(piv2, 3));
  g.setAttribute('aLimb', new THREE.BufferAttribute(limb, 4));
  return g;
}

// Part builders (task 22d). Every part is painted neutral white so
// setColorAt can tint it per instance; baked non-white details (shoes,
// straps) act as dark multipliers under any tint. Proportions at scale 1:
// ~1.78 m tall, head 0.24 m (~7.5 heads), legs ~half the height.

function buildPersonTorso(THREE) {
  // rounded torso: 8-sided cylinder, wider at the hips (0.34) than at the
  // shoulders (0.29), squashed in Z + shoulder balls. Tint = clothing colour
  // (or coat colour). Pivot (0, 1.20, 0), no swing, aTorso = 1 (counter-yaw).
  const torso = new THREE.CylinderGeometry(0.145, 0.17, 0.55, 8);
  torso.scale(1, 1, 0.68);
  torso.translate(0, 1.22, 0);
  paintGeom(torso, THREE, '#ffffff');
  limbTag(torso, THREE, [0, 1.20, 0], 0, 0, 0, 1);
  const parts = [torso];
  for (const sx of [1, -1]) {
    const ball = new THREE.SphereGeometry(0.055, 6, 4);
    ball.translate(sx * 0.19, 1.46, 0);
    paintGeom(ball, THREE, '#ffffff');
    limbTag(ball, THREE, [0, 1.20, 0], 0, 0, 0, 1);
    parts.push(ball);
  }
  return mergeParts(parts);
}

function buildPersonArms(THREE) {
  // both arms + hands. Swing is OPPOSITE to the same-side leg (the old code
  // had them ipsilateral despite the comment); the bag/umbrella hang from
  // the right hand and share its amplitude. Tint = shirt (or coat) colour.
  const parts = [];
  for (const sx of [1, -1]) {
    const swing = sx > 0 ? -0.30 : 0.30;
    const arm = new THREE.CylinderGeometry(0.048, 0.040, 0.56, 6);
    arm.translate(sx * 0.235, 1.16, 0);
    paintGeom(arm, THREE, '#ffffff');
    limbTag(arm, THREE, [sx * 0.235, 1.44, 0], swing, 0, 0, 1);
    const hand = new THREE.SphereGeometry(0.045, 6, 4);
    hand.translate(sx * 0.235, 0.87, 0);
    paintGeom(hand, THREE, '#ffffff');
    limbTag(hand, THREE, [sx * 0.235, 1.44, 0], swing, 0, 0, 1);
    parts.push(arm, hand);
  }
  return mergeParts(parts);
}

function buildPersonLegs(THREE) {
  // hips + two-segment legs + shoes. Upper leg: hip (0.92) -> knee (0.47);
  // lower leg + shoe carry aKnee = 1 and bend around the knee pivot. Tint =
  // trouser colour; the shoes stay baked dark (dark multiplier under any
  // tint). Hip x = +/-0.095.
  const parts = [];
  for (const sx of [1, -1]) {
    const swing = sx > 0 ? 0.42 : -0.42;
    const knee = [sx * 0.095, 0.47, 0];
    const upper = new THREE.CylinderGeometry(0.075, 0.060, 0.45, 7);
    upper.translate(sx * 0.095, 0.695, 0);
    paintGeom(upper, THREE, '#ffffff');
    limbTag(upper, THREE, [sx * 0.095, 0.92, 0], swing, 0, 0, 0, knee);
    const lower = new THREE.CylinderGeometry(0.060, 0.045, 0.42, 7);
    lower.translate(sx * 0.095, 0.26, 0);
    paintGeom(lower, THREE, '#ffffff');
    limbTag(lower, THREE, [sx * 0.095, 0.92, 0], swing, 1, 0, 0, knee);
    const shoe = partBox(THREE, 0.09, 0.06, 0.24, sx * 0.095, 0.05, 0.045, '#26221e');
    limbTag(shoe, THREE, [sx * 0.095, 0.92, 0], swing, 1, 0, 0, knee);
    parts.push(upper, lower, shoe);
  }
  // squashed cylinder, like the torso, not a box: a sharp-cornered box
  // overlapping the torso's elliptical bottom pokes its corners out through
  // the torso sides as two dark tabs at the waist
  const hips = new THREE.CylinderGeometry(0.15, 0.165, 0.18, 8);
  hips.scale(1, 1, 0.68);
  hips.translate(0, 0.94, 0);
  paintGeom(hips, THREE, '#ffffff');
  limbTag(hips, THREE, [0, 0.92, 0], 0);
  parts.push(hips);
  return mergeParts(parts);
}

function buildPersonHead(THREE) {
  // neck + head only (hair is a separate part now). Tint = skin colour.
  // Pivot = neck (0, 1.52, 0), aHead = 1 (idle yaw).
  const neck = new THREE.CylinderGeometry(0.045, 0.05, 0.09, 6);
  neck.translate(0, 1.52, 0);
  paintGeom(neck, THREE, '#ffffff');
  limbTag(neck, THREE, [0, 1.52, 0], 0, 0, 1);
  const head = new THREE.IcosahedronGeometry(0.11, 1);
  head.scale(1, 1.12, 1.02);
  head.translate(0, 1.64, 0);
  paintGeom(head, THREE, '#ffffff');
  limbTag(head, THREE, [0, 1.52, 0], 0, 0, 1);
  return mergeParts([neck, head]);
}

function buildPersonHair(THREE) {
  // hair cap; tint = hair colour. Zeroed per instance when a hat is worn.
  const hair = new THREE.IcosahedronGeometry(0.115, 1);
  hair.scale(1.04, 0.82, 1.04);
  hair.translate(0, 1.675, -0.012);
  paintGeom(hair, THREE, '#ffffff');
  return limbTag(hair, THREE, [0, 1.52, 0], 0, 0, 1);
}

function buildPersonSkirt(THREE) {
  // cone from the waist down over the thighs; tint = muted clothing colour.
  // The legs part stays visible underneath (calves + shoes below the hem).
  const skirt = new THREE.CylinderGeometry(0.14, 0.26, 0.42, 8);
  skirt.translate(0, 0.74, 0);
  paintGeom(skirt, THREE, '#ffffff');
  return limbTag(skirt, THREE, [0, 0.92, 0], 0);
}

function buildPersonBackpack(THREE) {
  // box on the back + two strap boxes; tint = bag colour.
  const parts = [
    partBox(THREE, 0.28, 0.38, 0.16, 0, 1.18, -0.26, '#ffffff'),
    partBox(THREE, 0.05, 0.34, 0.05, 0.10, 1.30, -0.14, '#3a2f28'),
    partBox(THREE, 0.05, 0.34, 0.05, -0.10, 1.30, -0.14, '#3a2f28'),
  ];
  const g = mergeParts(parts);
  return limbTag(g, THREE, [0, 1.20, 0], 0);
}

function buildPersonHat(THREE) {
  // flat cap + brim; tint = muted colour (or the torso colour = a hood).
  // Zeroed per instance when no hat is worn; hair stays visible otherwise.
  const cap = new THREE.CylinderGeometry(0.13, 0.16, 0.09, 8);
  cap.translate(0, 1.74, 0);
  paintGeom(cap, THREE, '#ffffff');
  limbTag(cap, THREE, [0, 1.52, 0], 0, 0, 1);
  const brim = new THREE.CylinderGeometry(0.17, 0.17, 0.02, 10);
  brim.translate(0, 1.70, 0);
  paintGeom(brim, THREE, '#ffffff');
  limbTag(brim, THREE, [0, 1.52, 0], 0, 0, 1);
  return mergeParts([cap, brim]);
}

function buildPersonUmbrella(THREE) {
  // pole + canopy held in the RIGHT hand: pivot = right shoulder, swing 0
  // (static — it must not swing with the arm). Tint = muted colour.
  const pole = new THREE.CylinderGeometry(0.012, 0.012, 1.1, 5);
  pole.translate(0.30, 1.05, 0.02);
  paintGeom(pole, THREE, '#3a2f28');
  limbTag(pole, THREE, [0.235, 1.44, 0], 0);
  const canopy = new THREE.ConeGeometry(0.42, 0.16, 8);
  canopy.translate(0.30, 1.62, 0.02);
  paintGeom(canopy, THREE, '#ffffff');
  limbTag(canopy, THREE, [0.235, 1.44, 0], 0);
  return mergeParts([pole, canopy]);
}

function buildPersonBag(THREE) {
  // tote at the right hand: white body (tint per instance) + dark strap
  return mergeParts([
    partBox(THREE, 0.10, 0.26, 0.22, 0.30, 0.70, 0.02, '#ffffff'),
    partBox(THREE, 0.03, 0.60, 0.03, 0.26, 1.02, 0.02, '#3a2f28'),
    partBox(THREE, 0.025, 0.03, 0.20, 0.30, 0.845, 0.02, '#3a2f28'),
  ]);
}

// ------------------------------------------------------------------ factory

export function createModels(THREE) {
  const personUniforms = { uTime: { value: 0 } };
  const disposables = [];
  const track = (x) => { disposables.push(x); return x; };

  // ------------------------------------------------------------- materials
  const carMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.42, metalness:0.22, envMapIntensity: 0.9,
  }));
  const busMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.5, metalness: 0.15, envMapIntensity: 0.7,
  }));
  // wheel material: clone of the body material + spin injection. Per-vertex
  // aWheel (wheel centre, baked by wheelParts) + per-INSTANCE aSpin (rad,
  // driven by traffic.js from ground speed / wheel radius): rotate around
  // the X (axle) axis through the centre. Positive aSpin = rolling forward
  // along +Z. Same pattern as the door slide / person walk injection.
  const makeWheelMaterial = (base) => {
    const m = track(base.clone());
    m.onBeforeCompile = (shader) => {
      shader.vertexShader = 'attribute vec3 aWheel;\nattribute float aSpin;\n' +
        shader.vertexShader
          .replace('#include <beginnormal_vertex>',
            'vec3 objectNormal = vec3( normal );\n' +
            'float wcN = cos(aSpin), wsN = sin(aSpin);\n' +
            'objectNormal = vec3(objectNormal.x, wcN * objectNormal.y - wsN * objectNormal.z, wsN * objectNormal.y + wcN * objectNormal.z);\n' +
            '#ifdef USE_TANGENT\nvec3 objectTangent = vec3( tangent.xyz );\n#endif')
          .replace('#include <begin_vertex>',
            '#include <begin_vertex>\n' +
            'vec3 wp = transformed - aWheel;\n' +
            'float wcP = cos(aSpin), wsP = sin(aSpin);\n' +
            'transformed = vec3(wp.x, wcP * wp.y - wsP * wp.z, wsP * wp.y + wcP * wp.z) + aWheel;');
    };
    m.customProgramCacheKey = () => 'paj-wheels-v1';
    return m;
  };
  const carWheelMat = makeWheelMaterial(carMat);
  const busWheelMat = makeWheelMaterial(busMat);
  // bus doors: busMat look + slide-open injection. Per-vertex aSlide (leaf
  // direction, baked by buildTransit) + per-INSTANCE aOpen (0..1, driven by
  // traffic.js): each leaf slides along the body z by aSlide * aOpen * 0.68.
  // The leaves (aSlide != 0) are see-through glass: alpha is modulated by
  // aSlide in the shader so the cabin shows through closed doors and the
  // parked-open leaves alike, while the frame (aSlide == 0) stays opaque.
  // depthWrite off so a leaf never culls the interior behind it.
  const doorMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true, transparent: true, depthWrite: false,
    roughness: 0.15, metalness: 0.10, envMapIntensity: 1.3,
  }));
  doorMat.onBeforeCompile = (shader) => {
    shader.vertexShader = 'attribute float aSlide;\nattribute float aOpen;\n' +
      'varying float vSlide;\n' +
      shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n' +
        'vSlide = aSlide;\n' +
        'transformed.z += aSlide * aOpen * 0.68;\n');
    shader.fragmentShader = 'varying float vSlide;\n' +
      shader.fragmentShader.replace('#include <color_fragment>',
        '#include <color_fragment>\n' +
        'if (vSlide != 0.0) diffuseColor.a *= 0.38;\n');
  };
  doorMat.customProgramCacheKey = () => 'paj-bus-doors-v2';
  // transit glazing: transparent, glassy, see-through to the interior.
  // DoubleSide so it reads from inside the cabin too; depthWrite off so
  // the interior behind the far pane is not culled by the near pane.
  const glassMat = track(new THREE.MeshPhysicalMaterial({
    vertexColors: true, transparent: true, opacity: 0.28, roughness: 0.06,
    metalness: 0.0, envMapIntensity: 1.6, side: THREE.DoubleSide,
    depthWrite: false,
  }));
  // transit interior: self-lit lift so seats/floor read from inside the
  // cabin (the body panels block the sun, leaving busMat interiors black)
  const interiorMat = track(new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.9, metalness: 0.0,
    emissive: '#ffffff', emissiveIntensity: 0.35,
  }));
  const lampHead = track(new THREE.MeshBasicMaterial({ color: '#ffe9b8', toneMapped: false }));
  const lampTail = track(new THREE.MeshBasicMaterial({ color: '#ff5030', toneMapped: false }));

  // person material: Lambert + walk-cycle injection; all person parts share
  // it (every geometry carries the full set of per-vertex attributes).
  const injectWalk = makeWalkInjector(personUniforms);
  const personMat = track(new THREE.MeshLambertMaterial({ vertexColors: true }));
  personMat.onBeforeCompile = injectWalk;
  personMat.customProgramCacheKey = () => 'paj-person-walk-v3';
  const personDepth = track(new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
  }));
  personDepth.onBeforeCompile = injectWalk;
  personDepth.customProgramCacheKey = () => 'paj-person-depth-walk-v3';

  // route-number display textures/materials, cached per text
  const routeTextures = new Map();
  const routeMats = new Map();
  const routeGeomCache = new Map();
  function routeDisplay(text) {
    const t = String(text == null ? '86' : text);
    if (!routeTextures.has(t)) {
      const c = document.createElement('canvas');
      c.width = 128; c.height = 48;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#14171b';
      ctx.fillRect(0, 0, 128, 48);
      ctx.fillStyle = '#ffb03a';
      ctx.font = '700 34px "Courier New", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(t, 64, 26);
      const tex = track(new THREE.CanvasTexture(c));
      tex.colorSpace = THREE.SRGBColorSpace;
      routeTextures.set(t, tex);
      routeMats.set(t, track(new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })));
    }
    if (!routeGeomCache.has(t)) {
      // slightly in front of the body face (z=9.0) and clear of the
      // windscreen (top at y=2.50) so nothing z-fights
      const g = track(new THREE.PlaneGeometry(1.50, 0.40));
      g.translate(0, 2.60, 9.06);
      routeGeomCache.set(t, g);
    }
    return { geometry: routeGeomCache.get(t), material: routeMats.get(t) };
  }

  // ------------------------------------------------------------- caches
  const carCache = new Map();
  const transitCache = new Map();

  function car(style) {
    const key = CAR_STYLES[style] ? style : 'sedan';
    if (!carCache.has(key)) {
      const v = buildCar(THREE, key, false);
      v.material = carMat;
      v.wheelMaterial = carWheelMat;
      carCache.set(key, v);
    }
    return carCache.get(key);
  }

  function transit(kind) {
    if (!transitCache.has(kind)) {
      const v = buildTransit(THREE, kind, false);
      v.material = busMat;
      v.wheelMaterial = busWheelMat;
      v.doorMaterial = doorMat;
      v.glassMaterial = glassMat;
      v.interiorMaterial = interiorMat;
      v.display = routeDisplay('86');
      transitCache.set(kind, v);
    }
    return transitCache.get(kind);
  }

  // ------------------------------------------------------------- person
  function person() {
    const torsoGeom = track(buildPersonTorso(THREE));
    const armsGeom = track(buildPersonArms(THREE));
    const legsGeom = track(buildPersonLegs(THREE));
    const headGeom = track(buildPersonHead(THREE));
    const hairGeom = track(buildPersonHair(THREE));
    const skirtGeom = track(buildPersonSkirt(THREE));
    const backpackGeom = track(buildPersonBackpack(THREE));
    const hatGeom = track(buildPersonHat(THREE));
    const umbrellaGeom = track(buildPersonUmbrella(THREE));
    const bagGeom = track(buildPersonBag(THREE));
    // the tote hangs from the RIGHT hand, so it swings with the right arm:
    // same shoulder pivot + amplitude (see buildPersonArms, sx > 0 arm)
    limbTag(bagGeom, THREE, [0.235, 1.44, 0], -0.30);

    // safe defaults until fill() runs: standing, full height. Plain
    // per-vertex attributes (constant) so they work for any instance count;
    // fill() replaces them on ALL geometries with InstancedBufferAttributes.
    const allGeoms = [torsoGeom, armsGeom, legsGeom, headGeom, hairGeom,
      skirtGeom, backpackGeom, hatGeom, umbrellaGeom, bagGeom];
    const defaults = (geom) => {
      const n = geom.attributes.position.count;
      const mk = (v) => new THREE.BufferAttribute(new Float32Array(n).fill(v), 1);
      geom.setAttribute('aPhase', mk(0));
      geom.setAttribute('aFreq', mk(6.2));
      geom.setAttribute('aMove', mk(0));
      geom.setAttribute('aScale', mk(1));
    };
    for (const g of allGeoms) defaults(g);

    const part = (geometry) => ({ geometry, material: personMat });
    const torso = part(torsoGeom);
    // `body` keeps the old name for any other caller: torso + shoulders,
    // the same geometry as `torso`.
    const body = torso;

    // fill(count, fn): create the per-instance walk attributes on ALL
    // geometries. fn(i, rec) may set rec.phase / rec.freq / rec.move /
    // rec.scale.
    function fill(count, fn) {
      const n = Math.max(1, count | 0);
      const ph = new Float32Array(n);
      const fq = new Float32Array(n);
      const mv = new Float32Array(n);
      const sc = new Float32Array(n);
      const rec = { phase: 0, freq: 6.2, move: 1, scale: 1 };
      for (let i = 0; i < n; i++) {
        rec.phase = 0; rec.freq = 6.2; rec.move = 1; rec.scale = 1;
        if (fn) fn(i, rec);
        ph[i] = rec.phase; fq[i] = rec.freq; mv[i] = rec.move; sc[i] = rec.scale;
      }
      for (const geom of allGeoms) {
        geom.setAttribute('aPhase', new THREE.InstancedBufferAttribute(ph, 1));
        geom.setAttribute('aFreq', new THREE.InstancedBufferAttribute(fq, 1));
        geom.setAttribute('aMove', new THREE.InstancedBufferAttribute(mv, 1));
        geom.setAttribute('aScale', new THREE.InstancedBufferAttribute(sc, 1));
      }
    }

    return {
      body, head: part(headGeom), bag: part(bagGeom), fill,
      depthMaterial: personDepth, uniforms: personUniforms,
      torso, arms: part(armsGeom), legs: part(legsGeom), hair: part(hairGeom),
      skirt: part(skirtGeom), backpack: part(backpackGeom), hat: part(hatGeom),
      umbrella: part(umbrellaGeom),
    };
  }

  // ------------------------------------------------------------- api
  return {
    car,
    bus: () => transit('bus'),
    trolleybus: () => transit('trolleybus'),
    tram: () => transit('tram'),
    person,
    routeDisplay,
    // call once per frame with elapsedTime; syncs the walk-cycle uTime uniform
    update(elapsed) {
      personUniforms.uTime.value = elapsed || 0;
    },
    materials: { car: carMat, bus: busMat, person: personMat, lampHead, lampTail },
    colors: {
      cars: CAR_COLORS, shirts: SHIRT_COLORS, skins: SKIN_COLORS, bags: BAG_COLORS,
      clothing: CLOTHING_COLORS, trousers: TROUSER_COLORS, hairs: HAIR_COLORS,
      trolleyStripes: TROLLEY_STRIPES, tram: TRAM_COLORS,
    },
    carStyles: CAR_STYLE_NAMES.slice(),
    dispose() {
      for (const d of disposables) {
        if (d && typeof d.dispose === 'function') d.dispose();
      }
      disposables.length = 0;
      carCache.clear();
      transitCache.clear();
      routeTextures.clear();
      routeMats.clear();
      routeGeomCache.clear();
    },
  };
}

export { CAR_COLORS, SHIRT_COLORS, SKIN_COLORS, CAR_STYLES, CAR_STYLE_NAMES, BUS_WIRE_Y, ART_LEN };