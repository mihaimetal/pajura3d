// web/walk.js — third-person pedestrian ("walk") mode.
//
// One avatar (models.js person, vertex-shader walk cycle) driven with WASD/
// arrows (+Shift run) or an on-screen joystick; the camera follows behind the
// shoulder (drag orbits, wheel zooms). Ground height is sampled analytically
// from scene.json — no raycasts; building footprints are solid (circle push).
// Data is (x, y) with y = north; world is X = data x, Z = -data y, Y up.
// The person faces +Z; rotation.y = atan2(dx, dz) faces direction (dx, dz).

import { createModels } from './models.js';

// ------------------------------------------------------------------ constants

const DRIVABLE = new Set(['primary', 'secondary', 'tertiary', 'residential',
  'unclassified', 'living_street', 'service']);
const TREE_KINDS = new Set(['residential', 'tertiary', 'secondary']);
const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

// pavement strip (traffic.js): kerb gap (m), strip width (m), strip height
// above the traffic ribbon (m)
const PAVE_INNER = 0.06, PAVE_W = 2.9, PAVE_H = 0.12;

// traffic.js ribbon heights: same ranking as app.js addRoads (ALL roads, w
// desc, then polyline length desc) but a 0.0015 m step. app.js renders road
// ribbons at 0.35 + rank * 0.0005 (what roadYAt returns); the visible pavement
// strips — and traffic.js pedestrians — stand at 0.35 + rank * 0.0015 + 0.12,
// so the strip candidate must NOT use roadYAt (it would sink the avatar ~8 cm).
const TRAFFIC_BASE_Y = 0.35, TRAFFIC_STEP_Y = 0.0015;

const GROUND_Y = -0.05;  // app.js ground plane (outside the district boundary)
const CELL = 24;         // building collision grid cell size (m)
const R_JOY = 40;        // joystick travel radius (px)

const hasWin = typeof window !== 'undefined';
const hasDoc = typeof document !== 'undefined';

// ------------------------------------------------------------------ helpers

function pathLength(pts) {
  let l = 0;
  for (let i = 1; i < pts.length; i++)
    l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return l;
}

// axis-aligned bbox of [[x, z], ...] points
function bboxOf(points) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of points) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1];
    if (p[1] > maxZ) maxZ = p[1];
  }
  return { minX, maxX, minZ, maxZ };
}

// crossing-number point-in-polygon over a world ring [[x, z], ...]
function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1];
    const xj = ring[j][0], zj = ring[j][1];
    if ((zi > z) !== (zj > z) &&
        x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

// closest point on a flat polyline [ax, az, bx, bz, ...] (stride 4 or 6);
// t is the UNCLAMPED projection parameter on the best segment (t < 0 or > 1
// means the point is beyond that segment's end — callers that test "am I on
// this ribbon/strip mesh" must reject t outside [0, 1], the meshes stop at
// the segment ends)
function closestOnSegs(s, x, z, stride) {
  let best = Infinity, qx = x, qz = z, bk = 0, bt = 0;
  for (let k = 0; k < s.length; k += stride) {
    const ax = s[k], az = s[k + 1];
    const dx = s[k + 2] - ax, dz = s[k + 3] - az;
    const L2 = dx * dx + dz * dz;
    let t = L2 > 1e-12 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const px = ax + dx * t, pz = az + dz * t;
    const ox = px - x, oz = pz - z;
    const d2 = ox * ox + oz * oz;
    if (d2 < best) {
      best = d2; qx = px; qz = pz; bk = k;
      bt = L2 > 1e-12 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0;
    }
  }
  return { d2: best, qx, qz, k: bk, t: bt };
}

// ------------------------------------------------------------------ factory

export function createWalkMode(opts) {
  const { THREE, scene, canvas, container } = opts;
  const sceneData = opts.sceneData || {};
  const roadYAt = typeof opts.roadYAt === 'function'
    ? opts.roadYAt : () => TRAFFIC_BASE_Y;
  const bounds = opts.bounds ||
    { minX: -1e9, maxX: 1e9, minZ: -1e9, maxZ: 1e9 };
  // optional: the app camera to drive. Headless stepDebug() runs without one.
  const camera = opts.camera || null;

  // ---------------------------------------------------- ground: road network
  const allRoads = sceneData.roads || [];
  // traffic.js ribbon heights (pavement strips + pedestrians stand here)
  const rankOrder = allRoads
    .map((r, i) => ({ i, w: (r && r.w) || 4, len: pathLength((r && r.pts) || []) }))
    .sort((a, b) => b.w - a.w || b.len - a.len);
  const trafficY = new Float64Array(allRoads.length);
  rankOrder.forEach((o, rank) => {
    trafficY[o.i] = TRAFFIC_BASE_Y + rank * TRAFFIC_STEP_Y;
  });

  // world polylines (x, -y) with flat segment lists + bbox prefilters
  const roads = [];
  allRoads.forEach((r, i) => {
    if (!r || !Array.isArray(r.pts) || r.pts.length < 2) return;
    const wp = r.pts.map((p) => [p[0], -p[1]]);
    const segs = []; // flat: ax, az, bx, bz, ...
    let len = 0;
    for (let k = 1; k < wp.length; k++) {
      segs.push(wp[k - 1][0], wp[k - 1][1], wp[k][0], wp[k][1]);
      len += Math.hypot(wp[k][0] - wp[k - 1][0], wp[k][1] - wp[k - 1][1]);
    }
    const kind = r.kind, w0 = r.w || 4;
    const drivable = DRIVABLE.has(kind) ||
      (!!kind && kind.endsWith('_link') && DRIVABLE.has(kind.slice(0, -5)));
    // pavement strip eligibility (mirrors traffic.js): wide + long drivable
    // streets, or the street kinds that get pavement tree rows
    const pave = (drivable && w0 >= 7 && len >= 40) ||
      (TREE_KINDS.has(kind) && len >= 50);
    roads.push({ i, segs, w0, pave, ...bboxOf(wp) });
  });
  const paveRoads = roads.filter((r) => r.pave);

  // --------------------------------------------- ground: areas + boundary
  // app.js addAreas draws area i at 0.05 + i * 0.002; invalid rings still
  // consume an index, so the index math uses the array position.
  const areas = [];
  (sceneData.areas || []).forEach((a, i) => {
    if (!a || !Array.isArray(a.ring) || a.ring.length < 3) return;
    const ring = a.ring.map((p) => [p[0], -p[1]]);
    areas.push({ ring, y: 0.05 + i * 0.002, ...bboxOf(ring) });
  });
  const boundary = Array.isArray(sceneData.boundary) && sceneData.boundary.length >= 3
    ? sceneData.boundary.map((p) => [p[0], -p[1]]) : null;

  // Surface Y under a world point: pavement strip top of the nearest paved
  // road (traffic.js height), else road ribbons, else area ribbons, else the
  // ground plane — max of all candidates that contain the point.
  function groundY(x, z) {
    let best = boundary && pointInRing(x, z, boundary) ? 0 : GROUND_Y;
    // pavement strip: nearest paved road within 14 m (bbox prefilter +16 m);
    // the strip mesh only spans its segments, so the closest point must lie
    // on one (t in [0, 1]) — beyond an end cap the surface is not rendered
    let pd = Infinity, pr = null, pt = 0;
    for (const rd of paveRoads) {
      if (x < rd.minX - 16 || x > rd.maxX + 16 ||
          z < rd.minZ - 16 || z > rd.maxZ + 16) continue;
      const c = closestOnSegs(rd.segs, x, z, 4);
      const d = Math.sqrt(c.d2);
      if (d < pd) { pd = d; pr = rd; pt = c.t; }
    }
    if (pr && pt >= 0 && pt <= 1 && pd <= 14 &&
        pd >= pr.w0 / 2 + PAVE_INNER &&
        pd <= pr.w0 / 2 + PAVE_INNER + PAVE_W) {
      // NOT roadYAt: the strip stands on the traffic.js 0.0015 ranking
      const y = trafficY[pr.i] + PAVE_H;
      if (y > best) best = y;
    }
    // carriageway ribbons (app.js roadYAt heights), same on-segment rule
    for (const rd of roads) {
      const hw = Math.max(rd.w0, 0.8) / 2;
      if (x < rd.minX - hw || x > rd.maxX + hw ||
          z < rd.minZ - hw || z > rd.maxZ + hw) continue;
      const c = closestOnSegs(rd.segs, x, z, 4);
      if (c.t < 0 || c.t > 1) continue;
      if (Math.sqrt(c.d2) <= hw) {
        const y = roadYAt(rd.i);
        if (y > best) best = y;
      }
    }
    // area ribbons
    for (const ar of areas) {
      if (x < ar.minX || x > ar.maxX || z < ar.minZ || z > ar.maxZ) continue;
      if (ar.y > best && pointInRing(x, z, ar.ring)) best = ar.y;
    }
    return best;
  }

  // ---------------------------------------------------- building collision
  // World rings + bboxes + shoelace area; per-edge outward normals stored flat
  // (ax, az, bx, bz, nx, nz); indexed in a 24 m grid (bbox expanded 1 m).
  const buildings = [];
  const bGrid = new Map();
  (sceneData.buildings || []).forEach((b) => {
    if (!b || !Array.isArray(b.ring) || b.ring.length < 3) return;
    const n = b.ring.length;
    const ring = b.ring.map((p) => [p[0], -p[1]]);
    const bb = bboxOf(ring);
    let A = 0; // shoelace signed area in world (x, z)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      A += ring[i][0] * ring[j][1] - ring[j][0] * ring[i][1];
    }
    const edges = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = ring[i][0], az = ring[i][1];
      const ex = ring[j][0] - ax, ez = ring[j][1] - az;
      const L = Math.hypot(ex, ez) || 1;
      // outward normal from the winding: A > 0 -> (ez, -ex), else (-ez, ex)
      edges.push(ax, az, ring[j][0], ring[j][1],
        A > 0 ? ez / L : -ez / L, A > 0 ? -ex / L : ex / L);
    }
    const idx = buildings.length;
    buildings.push({ ring, edges, ...bb });
    for (let gx = Math.floor((bb.minX - 1) / CELL); gx <= Math.floor((bb.maxX + 1) / CELL); gx++) {
      for (let gz = Math.floor((bb.minZ - 1) / CELL); gz <= Math.floor((bb.maxZ + 1) / CELL); gz++) {
        const key = gx + ',' + gz;
        let arr = bGrid.get(key);
        if (!arr) { arr = []; bGrid.set(key, arr); }
        arr.push(idx);
      }
    }
  });

  // closest point on the ring boundary + that edge's outward normal
  function closestOnRing(b, x, z) {
    const q = closestOnSegs(b.edges, x, z, 6);
    return { qx: q.qx, qz: q.qz, nx: b.edges[q.k + 4], nz: b.edges[q.k + 5] };
  }

  // push a circle of radius r out of every building it touches (2 iterations)
  function resolveCircle(x0, z0, r) {
    let x = x0, z = z0;
    for (let iter = 0; iter < 2; iter++) {
      const cgx = Math.floor(x / CELL), cgz = Math.floor(z / CELL);
      const seen = new Set();
      for (let gx = cgx - 1; gx <= cgx + 1; gx++) {
        for (let gz = cgz - 1; gz <= cgz + 1; gz++) {
          const arr = bGrid.get(gx + ',' + gz);
          if (!arr) continue;
          for (const bi of arr) {
            if (seen.has(bi)) continue;
            seen.add(bi);
            const b = buildings[bi];
            if (x < b.minX - r || x > b.maxX + r ||
                z < b.minZ - r || z > b.maxZ + r) continue;
            const q = closestOnRing(b, x, z);
            if (pointInRing(x, z, b.ring)) {
              // inside: escape through the closest edge, along its normal
              x = q.qx + q.nx * r;
              z = q.qz + q.nz * r;
            } else {
              const dx = x - q.qx, dz = z - q.qz;
              const d2 = dx * dx + dz * dz;
              if (d2 > 0 && d2 < r * r) {
                const d = Math.sqrt(d2);
                x = q.qx + (dx / d) * r;
                z = q.qz + (dz / d) * r;
              }
            }
          }
        }
      }
    }
    return { x, z };
  }

  // ---------------------------------------------------- avatar (person model)
  const models = createModels(THREE);
  const pers = models.person();
  // stride matched to the walk speed (1.4 m/s): freq = 4.19 * speed
  pers.fill(1, (i, rec) => { rec.phase = 0.7; rec.freq = 4.19 * 1.4; rec.move = 1; rec.scale = 1; });

  const root = new THREE.Group();
  root.name = 'walk-avatar';
  root.visible = false;
  scene.add(root);

  const identity = new THREE.Matrix4();
  const col = new THREE.Color();
  const animGeoms = [];
  // one InstancedMesh per part; position/rotation live on root, not per instance
  function addPart(part, color) {
    const m = new THREE.InstancedMesh(part.geometry, part.material, 1);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.setMatrixAt(0, identity);
    m.setColorAt(0, col.set(color));
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.frustumCulled = false;
    m.castShadow = true;
    root.add(m);
    animGeoms.push(part.geometry);
  }
  addPart(pers.torso, models.colors.shirts[3] || '#4a6fa5');
  addPart(pers.arms, models.colors.shirts[3] || '#4a6fa5');
  addPart(pers.legs, models.colors.trousers[0] || '#2a2d38');
  addPart(pers.head, models.colors.skins[1] || '#e0b090');
  addPart(pers.hair, models.colors.hairs[2] || '#3d2c20');

  // ---------------------------------------------------- spawn
  // pavement south of Strada Pajurei where trolleybus route 86 turns around
  // (retail complex w45515151): data [(cx - 18), maxY + 8.3] ≈ (371.5, 269.5)
  const SPAWN_DIR = [-0.99, 0.137]; // world XZ: face west along the road
  let spawnX = 371, spawnZ = -269.5;
  const spawnYaw = Math.atan2(SPAWN_DIR[0], SPAWN_DIR[1]); // ≈ -1.434
  const spawnB = (sceneData.buildings || []).find((b) => b && b.id === 'w45515151');
  if (spawnB && Array.isArray(spawnB.ring) && spawnB.ring.length >= 3) {
    const bb = bboxOf(spawnB.ring); // data coords: bb.maxZ is the max data y
    spawnX = (bb.minX + bb.maxX) / 2 - 18;
    spawnZ = -(bb.maxZ + 8.3);
  }

  // ---------------------------------------------------- state
  let active = false, spawned = false;
  let x = spawnX, y = 0, z = spawnZ;
  let yaw = spawnYaw;
  let orbitYaw = spawnYaw + Math.PI; // camera behind the shoulder
  let pitch = 0, dist = 3, snapNext = false;
  let animMove = 0, animFreq = 4.19 * 1.4, dbgElapsed = 0;
  const lookTarget = new THREE.Vector3();
  const camWant = new THREE.Vector3();
  const lookWant = new THREE.Vector3();

  // ---------------------------------------------------- input: keyboard
  const keys = new Set();
  const PREVENT = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);
  function typingTarget(t) {
    return !!t && !!t.tagName && (TYPING_TAGS.has(t.tagName) || !!t.isContentEditable);
  }
  function onKeyDown(e) {
    if (!active || typingTarget(e.target)) return;
    if (PREVENT.has(e.code)) e.preventDefault();
    keys.add(e.code);
  }
  function onKeyUp(e) { keys.delete(e.code); }

  // ---------------------------------------------------- input: orbit + wheel
  let dragId = null, dragX = 0, dragY = 0;
  function onPointerDown(e) {
    if (!active || dragId !== null || !e.isPrimary) return;
    dragId = e.pointerId;
    dragX = e.clientX; dragY = e.clientY;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* headless */ }
  }
  function onPointerMove(e) {
    if (dragId === null || e.pointerId !== dragId) return;
    orbitYaw -= (e.clientX - dragX) * 0.0045;
    pitch += (e.clientY - dragY) * 0.0035;
    if (pitch < -0.22) pitch = -0.22; else if (pitch > 1.05) pitch = 1.05;
    dragX = e.clientX; dragY = e.clientY;
  }
  function onPointerEnd(e) {
    if (dragId === null || e.pointerId !== dragId) return;
    try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* headless */ }
    dragId = null;
  }
  function onWheel(e) {
    dist *= Math.exp(e.deltaY * 0.001);
    if (dist < 1.6) dist = 1.6; else if (dist > 7) dist = 7;
  }

  // ---------------------------------------------------- input: joystick
  const coarsePointer =
    (hasWin && hasWin.matchMedia && hasWin.matchMedia('(pointer: coarse)').matches) ||
    (typeof navigator !== 'undefined' && (navigator.maxTouchPoints || 0) > 0) ||
    (hasWin && 'ontouchstart' in window);
  let joyX = 0, joyY = 0, joyId = null;
  let joyBase = null, joyKnob = null;
  if (hasDoc && container) {
    joyBase = document.createElement('div');
    joyBase.style.cssText = 'position:absolute; left:14px; bottom:calc(64px + env(safe-area-inset-bottom));' +
      'width:116px; height:116px; z-index:20; border-radius:50%; background:rgba(255,255,255,0.55);' +
      'border:1px solid rgba(34,48,58,0.25); touch-action:none; display:none;';
    joyKnob = document.createElement('div');
    joyKnob.style.cssText = 'position:absolute; left:32px; top:32px; width:52px; height:52px;' +
      'border-radius:50%; background:rgba(34,48,58,0.35); pointer-events:none;';
    joyBase.appendChild(joyKnob);
    container.appendChild(joyBase);
  }
  function joyApply(e) {
    const rect = joyBase.getBoundingClientRect();
    let jx = (e.clientX - (rect.left + rect.width / 2)) / R_JOY;
    let jy = (e.clientY - (rect.top + rect.height / 2)) / R_JOY;
    const l = Math.hypot(jx, jy);
    if (l > 1) { jx /= l; jy /= l; } // clamp to the unit circle
    joyKnob.style.transform = 'translate(' + (jx * R_JOY) + 'px,' + (jy * R_JOY) + 'px)';
    if (l < 0.12) { jx = 0; jy = 0; } // deadzone
    joyX = jx; joyY = jy;
  }
  function joyDown(e) {
    if (joyId !== null || !e.isPrimary) return;
    joyId = e.pointerId;
    try { joyBase.setPointerCapture(e.pointerId); } catch (err) { /* headless */ }
    joyApply(e);
  }
  function joyMove(e) { if (joyId !== null && e.pointerId === joyId) joyApply(e); }
  function joyUp(e) {
    if (joyId === null || e.pointerId !== joyId) return;
    joyId = null; joyX = 0; joyY = 0;
    joyKnob.style.transform = 'translate(0px,0px)';
  }

  // listener wiring (handlers act only while active)
  const winL = [['keydown', onKeyDown], ['keyup', onKeyUp]];
  const cvL = [['pointerdown', onPointerDown], ['pointermove', onPointerMove],
    ['pointerup', onPointerEnd], ['pointercancel', onPointerEnd], ['wheel', onWheel]];
  const joyL = [['pointerdown', joyDown], ['pointermove', joyMove],
    ['pointerup', joyUp], ['pointercancel', joyUp]];
  if (hasWin) for (const [t, f] of winL) window.addEventListener(t, f);
  for (const [t, f] of cvL)
    canvas.addEventListener(t, f, t === 'wheel' ? { passive: true } : undefined);
  if (joyBase) for (const [t, f] of joyL) joyBase.addEventListener(t, f);

  // ---------------------------------------------------- simulation
  function simulate(dt, elapsed) {
    if (!active) return;
    // input vector from keys + joystick, clamped to length 1
    let f = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
            (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    let s = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
            (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const run = keys.has('ShiftLeft') || keys.has('ShiftRight');
    f += -joyY; s += joyX; // joystick up = forward
    let il = Math.hypot(f, s);
    if (il > 1) { f /= il; s /= il; il = 1; }
    const speed = run ? 3.5 : 1.4;
    // camera-relative basis (world XZ)
    const mx = -Math.sin(orbitYaw) * f + Math.cos(orbitYaw) * s;
    const mz = -Math.cos(orbitYaw) * f - Math.sin(orbitYaw) * s;
    if (il > 0.01) {
      let nx = x + mx * speed * dt;
      let nz = z + mz * speed * dt;
      const res = resolveCircle(nx, nz, 0.35);
      nx = res.x; nz = res.z;
      // clamp to bounds (0.6 m margin)
      nx = Math.min(Math.max(nx, bounds.minX + 0.6), bounds.maxX - 0.6);
      nz = Math.min(Math.max(nz, bounds.minZ + 0.6), bounds.maxZ - 0.6);
      x = nx; z = nz;
      // turn towards the move direction: shortest arc, at most 10 rad/s
      let dY = Math.atan2(mx, mz) - yaw;
      while (dY > Math.PI) dY -= 2 * Math.PI;
      while (dY < -Math.PI) dY += 2 * Math.PI;
      const maxTurn = 10 * dt;
      dY = Math.max(-maxTurn, Math.min(maxTurn, dY));
      yaw += dY;
      animMove = 1;
      // stride matched to the current speed (walk 1.4, run 3.5 m/s)
      animFreq = run ? 4.19 * 3.5 : 4.19 * 1.4;
    } else {
      animMove = 0; // keep the last frequency
    }
    // ground: smooth towards the sampled surface Y
    const gy = groundY(x, z);
    y += (gy - y) * (1 - Math.exp(-14 * dt));
    // transform (the geometry origin is at the feet)
    root.position.set(x, y, z);
    root.rotation.y = yaw;
    // walk animation: per-instance shader attributes (instance 0)
    for (const g of animGeoms) {
      const aM = g.getAttribute('aMove');
      aM.setX(0, animMove); aM.needsUpdate = true;
      const aF = g.getAttribute('aFreq');
      aF.setX(0, animFreq); aF.needsUpdate = true;
    }
    models.update(elapsed); // drives the shared uTime uniform
    // camera follow (skipped when no camera was passed, e.g. headless tests)
    const k = snapNext ? 1 : 1 - Math.exp(-9 * dt);
    snapNext = false;
    if (camera) {
      const h = dist * Math.cos(pitch);
      const upY = 1.7 + dist * Math.sin(pitch);
      camWant.set(x + Math.sin(orbitYaw) * h, y + upY, z + Math.cos(orbitYaw) * h);
      lookWant.set(x, y + 1.35, z);
      camera.position.lerp(camWant, k);
      lookTarget.lerp(lookWant, k);
      camera.lookAt(lookTarget);
      // keep the camera above the ground under it
      const gy2 = groundY(camera.position.x, camera.position.z);
      if (camera.position.y < gy2 + 0.4) camera.position.y = gy2 + 0.4;
    }
  }

  // ---------------------------------------------------- public API
  function setActive(on) {
    on = !!on;
    active = on;
    root.visible = on;
    if (joyBase) joyBase.style.display = on && coarsePointer ? 'block' : 'none';
    if (!on) {
      keys.clear(); dragId = null; joyId = null; joyX = 0; joyY = 0;
      if (joyKnob) joyKnob.style.transform = 'translate(0px,0px)';
      return;
    }
    if (!spawned) {
      spawned = true;
      x = spawnX; z = spawnZ;
      y = groundY(x, z);
      yaw = spawnYaw;
      orbitYaw = spawnYaw + Math.PI;
    }
    snapNext = true;
  }

  function update(dt, elapsed) { simulate(dt, elapsed); }
  function getAvatarPos() { return { x, y, z }; }
  function getYaw() { return yaw; }
  function setOrbitYaw(y) { orbitYaw = y; snapNext = true; }
  function facePoint(px, pz) {
    orbitYaw = Math.atan2(px - x, pz - z) + Math.PI;
    snapNext = true;
  }
  function stepDebug(dt, n) {
    for (let i = 0; i < n; i++) {
      dbgElapsed += dt;
      simulate(dt, dbgElapsed);
    }
  }

  function dispose() {
    if (hasWin) for (const [t, f] of winL) window.removeEventListener(t, f);
    for (const [t, f] of cvL) canvas.removeEventListener(t, f);
    if (joyBase) {
      for (const [t, f] of joyL) joyBase.removeEventListener(t, f);
      if (joyBase.parentNode) joyBase.parentNode.removeChild(joyBase);
    }
    scene.remove(root);
    models.dispose();
  }

  return {
    setActive, update, getAvatarPos, getYaw, setOrbitYaw, facePoint, stepDebug, dispose,
  };
}
