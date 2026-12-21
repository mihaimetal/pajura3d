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
  // optional: the traffic module (walk.js 22f rides trolleybuses). Every
  // ride feature is guarded on it — headless stepDebug() runs without one.
  const traffic = opts.traffic || null;
  // optional: the TTS announcer (tts.js) — next-stop announcements on
  // departure while riding. Guarded the same way as traffic.
  const announcer = opts.announcer || null;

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
  // app.js addAreas draws area i at 0.05 + i * 0.00025 (compressed band,
  // >= ~0.25 m below the first street); invalid rings still consume an
  // index, so the index math uses the array position.
  const areas = [];
  (sceneData.areas || []).forEach((a, i) => {
    if (!a || !Array.isArray(a.ring) || a.ring.length < 3) return;
    const ring = a.ring.map((p) => [p[0], -p[1]]);
    areas.push({ ring, y: 0.05 + i * 0.00025, ...bboxOf(ring) });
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
    // Same walk-cycle depth material as traffic people: the default depth
    // material would cast a static, unscaled shadow.
    m.customDepthMaterial = pers.depthMaterial;
    root.add(m);
    animGeoms.push(part.geometry);
  }
  addPart(pers.torso, models.colors.shirts[3] || '#4a6fa5');
  addPart(pers.arms, models.colors.shirts[3] || '#4a6fa5');
  addPart(pers.legs, models.colors.trousers[0] || '#2a2d38');
  addPart(pers.head, models.colors.skins[1] || '#f2c9a8');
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

  // 22f: trolleybus ride state.
  // ride: null, or { phase: 'board'|'ride'|'alight', vehicle, doorIdx,
  //   tx, tz (alight target, world), lastDoor: [wx, wz] (last known door
  //   world position — the safe place to drop the avatar if the bus dies) }
  // boardHit: { vehicle, doorIdx } while a held bus with an open door is
  // within reach (25: drives the E shortcut + hover cursor, not a button).
  let ride = null;
  let boardHit = null;
  let promptMode = null;   // null | 'alight' — what the prompt does
  let promptVisible = false;

  // ---------------------------------------------------- input: keyboard
  const keys = new Set();
  const PREVENT = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);
  function typingTarget(t) {
    return !!t && !!t.tagName && (TYPING_TAGS.has(t.tagName) || !!t.isContentEditable);
  }
  function onKeyDown(e) {
    if (!active || typingTarget(e.target)) return;
    // 22f: E alights while the "Coboară" prompt is visible; 25: E also boards
    // within reach of an open door (the board button is gone — clicking the
    // doors boards); never a move key; e.repeat keeps a held E from
    // re-triggering the instant the alight ends
    if (e.code === 'KeyE') {
      if (e.repeat) return;
      if (promptVisible) { e.preventDefault(); onPromptClick(); }
      else if (!ride && boardHit) { e.preventDefault(); startBoarding(); }
      return;
    }
    if (PREVENT.has(e.code)) e.preventDefault();
    keys.add(e.code);
  }
  function onKeyUp(e) { keys.delete(e.code); }

  // ---------------------------------------------------- input: orbit + wheel
  let dragId = null, dragX = 0, dragY = 0;
  let downX = 0, downY = 0, downT = 0;
  function onPointerDown(e) {
    if (!active || dragId !== null || !e.isPrimary) return;
    dragId = e.pointerId;
    dragX = downX = e.clientX; dragY = downY = e.clientY;
    downT = performance.now();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* headless */ }
  }
  function onPointerMove(e) {
    if (dragId !== null && e.pointerId === dragId) {
      orbitYaw -= (e.clientX - dragX) * 0.0045;
      pitch += (e.clientY - dragY) * 0.0035;
      if (pitch < -0.22) pitch = -0.22; else if (pitch > 1.05) pitch = 1.05;
      dragX = e.clientX; dragY = e.clientY;
      return;
    }
    if (dragId === null) updateHoverCursor(e);
  }
  function onPointerEnd(e) {
    if (dragId === null || e.pointerId !== dragId) return;
    try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* headless */ }
    dragId = null;
    // 25: a press+release that barely moved and stayed short is a click —
    // board by clicking the open doors under the pointer (a canceled
    // pointer is the browser taking the gesture back, not a click)
    if (e.type === 'pointerup' &&
        Math.hypot(e.clientX - downX, e.clientY - downY) < 6 &&
        performance.now() - downT < 700) {
      if (ride && ride.phase === 'ride') tryAlightClick(e.clientX, e.clientY);
      else tryBoardClick(e.clientX, e.clientY);
    }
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

  // ---------------------------------------------------- 22f: prompt + panel
  // Boarding prompt button and ride info panel — same container and styling
  // rules as the joystick, created only when there is a DOM.
  let promptBtn = null, ridePanel = null, ridePanelText = null;
  let panelText = '';
  if (hasDoc && container) {
    promptBtn = document.createElement('button');
    promptBtn.type = 'button';
    promptBtn.style.cssText = 'position:absolute; right:14px;' +
      'bottom:calc(64px + env(safe-area-inset-bottom));' +
      'z-index:20; border:1px solid rgba(34,48,58,0.25); border-radius:12px;' +
      'padding:10px 16px; background:rgba(255,255,255,0.85); color:#22303a;' +
      'font:600 14px Inter,system-ui,sans-serif;' +
      'box-shadow:0 2px 10px rgba(34,48,58,0.14); cursor:pointer;' +
      'display:none;';
    promptBtn.addEventListener('click', onPromptClick);
    container.appendChild(promptBtn);
    ridePanel = document.createElement('div');
    ridePanel.style.cssText = 'position:absolute; left:50%; transform:translateX(-50%);' +
      'top:calc(64px + env(safe-area-inset-top));' +
      'z-index:20; border:1px solid rgba(34,48,58,0.25); border-radius:12px;' +
      'padding:8px 14px; background:rgba(255,255,255,0.85); color:#22303a;' +
      'font:600 13px Inter,system-ui,sans-serif; white-space:nowrap;' +
      'box-shadow:0 2px 10px rgba(34,48,58,0.14); display:none;';
    ridePanelText = document.createElement('span');
    ridePanel.appendChild(ridePanelText);
    container.appendChild(ridePanel);
  }
  function showPrompt(label) {
    promptVisible = true;
    if (!promptBtn) return;
    promptBtn.textContent = label;
    promptBtn.style.display = 'block';
  }
  function hidePrompt() {
    promptVisible = false;
    if (promptBtn) promptBtn.style.display = 'none';
  }
  function setPanelText(t) {
    if (t === panelText) return; // cheap: only touch the DOM when it changes
    panelText = t;
    if (ridePanelText) ridePanelText.textContent = t;
  }
  function showPanel() {
    if (ridePanel) ridePanel.style.display = 'block';
  }
  function hidePanel() {
    if (ridePanel) ridePanel.style.display = 'none';
  }
  function onPromptClick() {
    if (!active) return;
    // 25: the button only exists for alighting now — boarding is a click on
    // the open doors (or E within reach)
    if (promptMode === 'alight') startAlighting();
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

  // ---------------------------------------------------- 22f: the ride itself
  // All of it is guarded on `traffic` — headless stepDebug() runs without it.

  // door scene [dx, dy] -> world (dx, -dy)
  function doorWorld(info, doorIdx) {
    const d = info.doors[doorIdx] || info.doors[0];
    return [d[0], -d[1]];
  }

  // Avatar lateral position in the vehicle's local frame: lx = ox*cos - oz*sin
  // (inverse RotationY). Doors are on the right (lx = -1.25), so the avatar
  // must be on the right half (lx < -1.0) to board — never via the left wall.
  function avatarLocalLx(info) {
    const ox = x - info.pos[0], oz = z + info.pos[1];
    return ox * Math.cos(info.yaw) - oz * Math.sin(info.yaw);
  }

  // Vehicle-local <-> world for the ride cabin. Local +Z is travel
  // forward, local -X is the door (right) side (see models.js).
  // world offset = lx*(cos yaw, -sin yaw) + lz*(sin yaw, cos yaw) in (x, z)
  function localFromWorld(info, wx, wz) {
    const ox = wx - info.pos[0], oz = wz + info.pos[1];
    const cy = Math.cos(info.yaw), sy = Math.sin(info.yaw);
    return { lx: ox * cy - oz * sy, lz: ox * sy + oz * cy };
  }
  function worldFromLocal(info, lx, lz) {
    const cy = Math.cos(info.yaw), sy = Math.sin(info.yaw);
    return [info.pos[0] + lx * cy + lz * sy,
      -info.pos[1] + (-lx * sy + lz * cy)];
  }
  // local z of each door opening in this vehicle's frame
  function doorLocalZs(info) {
    return (info.doors || []).map((d) => localFromWorld(info, d[0], -d[1]).lz);
  }
  function nearestDoorIdx(info, lx, lz) {
    const zs = doorLocalZs(info);
    let bi = 0, bd = Infinity;
    zs.forEach((dz, i) => {
      const d = Math.abs(dz - lz);
      if (d < bd) { bd = d; bi = i; }
    });
    return bi;
  }
  // cabin interior bounds for the avatar: ends +/-9.0; the bellows
  // (solid trim box, local z -2.0..-0.8) is a wall. Laterally the avatar
  // walks the central aisle only: side benches start at |lx| = 0.61 and
  // the avatar's half shoulder-span is 0.28 m, so CAB_LX = 0.35 keeps
  // him in the 1.22 m aisle instead of through the seat blocks.
  const CAB_LX = 0.35, CAB_LZ = 8.55;
  const BELLOWS = [-2.35, -0.55];
  function inBellows(lz) { return lz > BELLOWS[0] && lz < BELLOWS[1]; }
  // keep a camera point inside the cabin (and off the bellows, staying
  // on the avatar's side of it)
  function clampCamLocal(info, lx, lz, avatarLz) {
    lx = Math.max(-1.15, Math.min(1.15, lx));
    lz = Math.max(-8.65, Math.min(8.65, lz));
    if (inBellows(lz)) lz = avatarLz < -1.45 ? BELLOWS[0] : BELLOWS[1];
    return { lx, lz };
  }

  function insideAnyBuilding(px, pz) {
    const cgx = Math.floor(px / CELL), cgz = Math.floor(pz / CELL);
    for (let gx = cgx - 1; gx <= cgx + 1; gx++) {
      for (let gz = cgz - 1; gz <= cgz + 1; gz++) {
        const arr = bGrid.get(gx + ',' + gz);
        if (!arr) continue;
        for (const bi of arr) {
          if (pointInRing(px, pz, buildings[bi].ring)) return true;
        }
      }
    }
    return false;
  }

  // ---------------------------------------------------- 25: click-to-board
  const BOARD_REACH = 4; // m from the avatar to a door it may board through
  // vehicleAtStop measures from the front-section centre, not a door: the
  // front door sits 7.15 m forward (+1.25 lateral), so an avatar within
  // BOARD_REACH of it can be ~11.3 m from the centre. 12 finds all three
  // doors; BOARD_REACH still gates which door is boardable.
  const STOP_SEARCH_R = 12;
  const boardRay = new THREE.Raycaster();
  const boardNdc = new THREE.Vector2();
  let hoverT = 0;

  // each frame while walking (not riding): remember a boardable hold — a bus
  // held at a stop near the avatar whose nearest door is within reach and
  // OPEN — for the E shortcut and the hover cursor. 25: no prompt button for
  // boarding; the doors themselves are the affordance.
  function updateBoardHit() {
    if (!traffic || !traffic.vehicleAtStop || !traffic.vehicleInfo) {
      boardHit = null; return;
    }
    const hit = traffic.vehicleAtStop([x, -z], STOP_SEARCH_R); // scene y = -world z
    let bestDoor = -1, bestD = Infinity;
    if (hit) {
      for (let di = 0; di < hit.doors.length; di++) {
        const d = Math.hypot(hit.doors[di][0] - x, hit.doors[di][1] + z);
        if (d < bestD) { bestD = d; bestDoor = di; }
      }
    }
    const info = hit ? traffic.vehicleInfo(hit.vehicle) : null;
    boardHit = info && bestDoor >= 0 && bestD <= BOARD_REACH &&
      info.doorOpen > 0.5 && avatarLocalLx(info) < -1.0 ?
      { vehicle: hit.vehicle, doorIdx: bestDoor } : null;
  }

  // raycast a canvas point against the door meshes (traffic.doorPick);
  // returns { vehicle, doorIdx } for an open, held, in-reach door or null
  function boardableAt(cx, cy) {
    if (!active || ride || !camera || !traffic || !traffic.doorPick) return null;
    const rect = canvas.getBoundingClientRect();
    boardNdc.set(((cx - rect.left) / rect.width) * 2 - 1,
      -((cy - rect.top) / rect.height) * 2 + 1);
    boardRay.setFromCamera(boardNdc, camera);
    const pick = traffic.doorPick();
    const hits = boardRay.intersectObjects(pick.meshes, false);
    for (const h of hits) {
      const v = pick.vehicleOf(h.object, h.instanceId);
      if (!v) continue;
      const info = traffic.vehicleInfo(v);
      if (!info || !info.holding || info.doorOpen <= 0.5) continue;
      if (avatarLocalLx(info) >= -1.0) continue; // right side only
      // door index = the centreline door point nearest the hit point
      let bi = -1, bd = Infinity;
      for (let di = 0; di < info.doors.length; di++) {
        const d = Math.hypot(info.doors[di][0] - h.point.x,
          -info.doors[di][1] - h.point.z);
        if (d < bd) { bd = d; bi = di; }
      }
      const dw = info.doors[bi];
      if (Math.hypot(dw[0] - x, -dw[1] - z) > BOARD_REACH) continue;
      return { vehicle: v, doorIdx: bi };
    }
    // second pass: a click through an OPEN doorway hits the far wall,
    // front face, floor or glass, not a door leaf — the doorway centre
    // is empty space, and raycast ignores the shader slide. Test
    // analytically whether the ray crosses the right side plane (model lx
    // = -1.25) inside a door opening (lz within 0.75 of a doorZ,
    // y 0.84..2.45), then require a hit on the held bus near the avatar
    // behind that plane. A window / panel crossing fails the door-zone
    // test, so clicking mid-cabin does not board.
    if (traffic.vehicleAtStop) {
      const near = traffic.vehicleAtStop([x, -z], STOP_SEARCH_R);
      if (near) {
        const info = traffic.vehicleInfo(near.vehicle);
        if (info && info.holding && info.doorOpen > 0.5 &&
            avatarLocalLx(info) < -1.0) {
          const o = boardRay.ray.origin, d = boardRay.ray.direction;
          const ox = o.x - info.pos[0], oz = o.z + info.pos[1];
          const sy = Math.sin(info.yaw), cy = Math.cos(info.yaw);
          const lx0 = ox * cy - oz * sy, lz0 = ox * sy + oz * cy;
          const ldx = d.x * cy - d.z * sy, ldz = d.x * sy + d.z * cy;
          let crossT = Infinity;
          if (Math.abs(ldx) > 1e-9) {
            // right side plane only (local x = -1.25): a ray through the
            // left wall / left window must never board
            for (const side of [-1.25]) {
              const t = (side - lx0) / ldx;
              if (t <= 0 || t >= crossT) continue;
              const y = o.y + d.y * t, lz = lz0 + ldz * t;
              if (y < 0.84 || y > 2.45) continue;
              if (![7.15, 0.35, -4.8].some((dzv) => Math.abs(lz - dzv) <= 0.75)) continue;
              crossT = t;
            }
          }
          if (crossT !== Infinity && pick.vehicleMeshes && pick.vehicleOfMesh) {
            const hits = boardRay.intersectObjects(pick.vehicleMeshes, false);
            const inside = hits.find((h) =>
              pick.vehicleOfMesh(h.object, h.instanceId) === near.vehicle &&
              h.distance > crossT - 0.05);
            if (inside) {
              let bi = -1, bd = Infinity;
              for (let di = 0; di < info.doors.length; di++) {
                const dd = Math.hypot(info.doors[di][0] - inside.point.x,
                  -info.doors[di][1] - inside.point.z);
                if (dd < bd) { bd = dd; bi = di; }
              }
              const dw = info.doors[bi];
              if (Math.hypot(dw[0] - x, -dw[1] - z) <= BOARD_REACH)
                return { vehicle: near.vehicle, doorIdx: bi };
            }
          }
        }
      }
    }
    return null;
  }
  function tryBoardClick(cx, cy) {
    const b = boardableAt(cx, cy);
    if (!b) return;
    boardHit = b;
    startBoarding();
  }
  function updateHoverCursor(e) {
    if (!camera) return;
    const now = performance.now();
    if (now - hoverT < 90) return;
    hoverT = now;
    if (ride && ride.phase === 'ride') {
      canvas.style.cursor = alightableAt(e.clientX, e.clientY) ? 'pointer' : '';
      return;
    }
    if (ride) { canvas.style.cursor = ''; return; }
    canvas.style.cursor = boardableAt(e.clientX, e.clientY) ? 'pointer' : '';
  }

  // ---------------------------------------------------- click-to-alight
  // While riding and the bus holds with open doors, a click through an
  // open doorway (right side plane, door zone, y band, and no vehicle
  // geometry beyond it — i.e. looking out, not at a seat/wall/window)
  // gets the avatar out at that door. A mid-cabin window click fails
  // the door-zone test; a click at a closed door fails the hold/open
  // gate. Avatar must be within 4 m (local z) of that door.
  function alightableAt(cx, cy) {
    if (!active || !ride || ride.phase !== 'ride' || !camera ||
        !traffic || !traffic.doorPick || !traffic.vehicleInfo) return null;
    const info = traffic.vehicleInfo(ride.vehicle);
    if (!info || !info.holding || info.doorOpen <= 0.5) return null;
    if (ride.lx == null) return null;
    const rect = canvas.getBoundingClientRect();
    boardNdc.set(((cx - rect.left) / rect.width) * 2 - 1,
      -((cy - rect.top) / rect.height) * 2 + 1);
    boardRay.setFromCamera(boardNdc, camera);
    const o = boardRay.ray.origin, d = boardRay.ray.direction;
    const ox = o.x - info.pos[0], oz = o.z + info.pos[1];
    const sy = Math.sin(info.yaw), cY = Math.cos(info.yaw);
    const lx0 = ox * cY - oz * sy, lz0 = ox * sy + oz * cY;
    const ldx = d.x * cY - d.z * sy, ldz = d.x * sy + d.z * cY;
    const doorZs = doorLocalZs(info);
    let crossT = Infinity, doorIdx = -1;
    if (Math.abs(ldx) > 1e-9) {
      const t = (-1.25 - lx0) / ldx; // right side plane only
      if (t > 0) {
        const y = o.y + d.y * t, lz = lz0 + ldz * t;
        if (y >= 0.84 && y <= 2.45) {
          doorZs.forEach((dzv, i) => {
            if (Math.abs(lz - dzv) <= 0.75 && t < crossT) {
              crossT = t; doorIdx = i;
            }
          });
        }
      }
    }
    if (doorIdx < 0) return null;
    if (Math.abs(ride.lz - doorZs[doorIdx]) > 4) return null;
    // no vehicle mesh of this bus beyond the doorway plane: the ray
    // really leaves the cabin (not hitting the far wall/seat behind)
    const pick = traffic.doorPick();
    if (pick.vehicleMeshes && pick.vehicleOfMesh) {
      const hits = boardRay.intersectObjects(pick.vehicleMeshes, false);
      if (hits.some((h) =>
          pick.vehicleOfMesh(h.object, h.instanceId) === ride.vehicle &&
          h.distance > crossT - 0.05)) return null;
    }
    return { doorIdx };
  }
  function tryAlightClick(cx, cy) {
    const a = alightableAt(cx, cy);
    if (!a) return;
    ride.doorIdx = a.doorIdx;
    startAlighting();
  }

  function stopAnnouncement() {
    if (announcer && typeof announcer.cancel === 'function') announcer.cancel();
  }

  function startBoarding() {
    if (ride || !boardHit || !traffic || !traffic.vehicleInfo) return;
    const v = boardHit.vehicle;
    if (!traffic.vehicleInfo(v)) { // gone already: drop the offer
      boardHit = null; promptMode = null; hidePrompt(); return;
    }
    // hold the bus FIRST so it cannot leave while the avatar walks to it
    v.avatarHold = true;
    ride = { phase: 'board', vehicle: v, doorIdx: boardHit.doorIdx,
      tx: 0, tz: 0, lastDoor: null, lx: 0, lz: 0 };
    boardHit = null;
    promptMode = null;
    hidePrompt();
  }

  function startAlighting() {
    if (!ride || ride.phase !== 'ride' ||
        !traffic || !traffic.vehicleInfo) return;
    const v = ride.vehicle;
    const info = traffic.vehicleInfo(v);
    if (!info) return; // rideStep cancels the ride if the bus is invalid
    // hold the bus FIRST, then step off at the door
    v.avatarHold = true;
    const dw = doorWorld(info, ride.doorIdx);
    const dx = dw[0], dz = dw[1];
    // outward normal: right side of the heading (local x = -1.25), in
    // world (x, z): (-cos yaw, sin yaw) — step OFF the side, not forward
    const nx = -Math.cos(info.yaw), nz = Math.sin(info.yaw);
    // pavement point 3 m from the door along the outward normal; inside a
    // building footprint -> fall back to door + outward * 2
    let tx = dx + nx * 3, tz = dz + nz * 3;
    if (insideAnyBuilding(tx, tz)) { tx = dx + nx * 2; tz = dz + nz * 2; }
    // the avatar becomes visible at the door and walks to the target
    x = dx; z = dz;
    stopAnnouncement();
    y = groundY(x, z);
    root.visible = true;
    yaw = Math.atan2(tx - x, tz - z);
    // orbitYaw left untouched: the chase camera keeps following the held
    // vehicle through the step-off (see the camera section below)
    ride = { phase: 'alight', vehicle: v, doorIdx: ride.doorIdx,
      tx, tz, lastDoor: [dx, dz], yawRef: ride.yawRef };
    hidePrompt();
    promptMode = null;
    hidePanel();
  }

  // the vehicle died under us: board -> resume walking in place, ride ->
  // drop the avatar at the last known door position, alight -> keep walking
  function cancelRide() {
    stopAnnouncement();
    const r = ride;
    ride = null;
    promptMode = null;
    hidePrompt();
    hidePanel();
    if (!r) return;
    if (r.vehicle) r.vehicle.avatarHold = false;
    if (r.phase === 'ride' && r.lastDoor) {
      x = r.lastDoor[0];
      z = r.lastDoor[1];
      y = groundY(x, z);
      orbitYaw = yaw + Math.PI;
    }
    root.visible = true;
    animMove = 0;
  }

  function rideStep(dt) {
    const v = ride.vehicle;
    const info = traffic && traffic.vehicleInfo
      ? traffic.vehicleInfo(v) : null;
    if (!info) { cancelRide(); return; }
    if (ride.phase === 'board') {
      // the hold was lost (dwell expired before avatarHold landed): the bus
      // is pulling away — never chase it, drop back to normal walking
      if (!info.holding) { cancelRide(); return; }
      // straight line to the (held, therefore static) door at 1.4 m/s
      const dw = doorWorld(info, ride.doorIdx);
      ride.tx = dw[0]; ride.tz = dw[1];
      ride.lastDoor = [dw[0], dw[1]];
      const dx = ride.tx - x, dz = ride.tz - z;
      const d = Math.hypot(dx, dz);
      const step = 1.4 * dt;
      if (d <= step || d < 1e-6) {
        // arrived: step just inside the door, into the aisle (lx -0.30,
        // door's local z) — door zones have no benches, but the aisle
        // clamp applies from the first ride frame
        // release the hold, start riding — lx/lz is the ride position
        // from here on, re-anchored to the moving vehicle every frame
        x = ride.tx; z = ride.tz;
        v.avatarHold = false;
        root.visible = false;
        const dl = localFromWorld(info, ride.tx, ride.tz);
        ride = { phase: 'ride', vehicle: v, doorIdx: ride.doorIdx,
          tx: 0, tz: 0, lastDoor: [x, z], yawRef: info.yaw,
          lx: -0.30,
          // departure detection: announce the next stop on the
          // holding -> moving transition (see the ride phase below)
          wasHolding: !!info.holding,
          pendingAnnouncement: false,
          lz: Math.max(-CAB_LZ, Math.min(CAB_LZ, dl.lz)) };
        yaw = info.yaw; // face travel until the player turns
        orbitYaw = info.yaw + Math.PI; // camera behind him, orbiting
        showPanel();
      } else {
        x += (dx / d) * step;
        z += (dz / d) * step;
        yaw = Math.atan2(dx, dz); // face the direction of travel
        animMove = 1;
        animFreq = 4.19 * 1.4;
      }
      return;
    }
    if (ride.phase === 'ride') {
      if (ride.lx == null) { // safety: re-derive cabin pos from world
        const loc = localFromWorld(info, x, z);
        ride.lx = Math.max(-CAB_LX, Math.min(CAB_LX, loc.lx));
        ride.lz = Math.max(-CAB_LZ, Math.min(CAB_LZ, loc.lz));
      }
      // camera keeps its cabin-relative angle as the vehicle turns
      let dY = info.yaw - (ride.yawRef || info.yaw);
      while (dY > Math.PI) dY -= 2 * Math.PI;
      while (dY < -Math.PI) dY += 2 * Math.PI;
      orbitYaw += dY;
      ride.yawRef = info.yaw;
      // alight at the nearest door — walking to a door changes it
      ride.doorIdx = nearestDoorIdx(info, ride.lx, ride.lz);
      ride.lastDoor = doorWorld(info, ride.doorIdx);
      // panel: route + next stop (updated only when the text changes)
      setPanelText('Traseu: ' + info.routeRef +
        ' · Următoarea stație: ' + info.nextStopName);
      // departure: the bus just left a stop — announce the next one
      // (tts.js picks a Romanian voice, falling back to English
      // speaking the Romanian text). Fires once per departure: the
      // holding flag only goes true->false at dwell end, and the
      // panel text above keeps tracking nextStopName meanwhile.
      // At a terminus the next stop is not known yet (the bus flips
      // direction / drives the loop first), so defer via
      // pendingAnnouncement until a next stop exists while moving.
      const wasHolding = ride.wasHolding;
      ride.wasHolding = !!info.holding;
      if (info.holding) ride.pendingAnnouncement = false;
      if (wasHolding && !info.holding && !info.nextStopName) {
        ride.pendingAnnouncement = true;
      }
      if (!info.holding && info.nextStopName &&
          announcer && typeof announcer.speakStop === 'function' &&
          (wasHolding || ride.pendingAnnouncement)) {
        ride.pendingAnnouncement = false;
        announcer.speakStop(info.nextStopName);
      }
      // "Coboară" at every stop where the bus holds (plus click-through
      // an open door, see alightableAt)
      if (info.holding) {
        if (promptMode !== 'alight') {
          promptMode = 'alight';
          showPrompt('Coboară');
        }
      } else {
        promptMode = null;
        hidePrompt();
      }
      // interior movement: WASD/arrows + joystick, camera-relative
      // (same basis as ground walking, orbitYaw tracks the cabin).
      // Idle => animMove 0: no walking in place while riding.
      let f = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
              (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
      let s = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
              (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
      const run = keys.has('ShiftLeft') || keys.has('ShiftRight');
      f += -joyY; s += joyX;
      let il = Math.hypot(f, s);
      if (il > 1) { f /= il; s /= il; il = 1; }
      const speed = run ? 3.5 : 1.4;
      const mx = -Math.sin(orbitYaw) * f + Math.cos(orbitYaw) * s;
      const mz = -Math.cos(orbitYaw) * f - Math.sin(orbitYaw) * s;
      if (il > 0.01) {
        avatarSpeed = speed; avatarMoving = true;
        const cy = Math.cos(info.yaw), sy = Math.sin(info.yaw);
        const dlx = mx * cy - mz * sy, dlz = mx * sy + mz * cy;
        ride.lx = Math.max(-CAB_LX, Math.min(CAB_LX, ride.lx + dlx * speed * dt));
        const nlz = ride.lz + dlz * speed * dt;
        // bellows is a wall: block the longitudinal move into it
        if (!inBellows(nlz)) ride.lz = Math.max(-CAB_LZ, Math.min(CAB_LZ, nlz));
        let dYaw = Math.atan2(mx, mz) - yaw;
        while (dYaw > Math.PI) dYaw -= 2 * Math.PI;
        while (dYaw < -Math.PI) dYaw += 2 * Math.PI;
        const maxTurn = 10 * dt;
        yaw += Math.max(-maxTurn, Math.min(maxTurn, dYaw));
        animMove = 1;
        animFreq = run ? 4.19 * 3.5 : 4.19 * 1.4;
      } else {
        avatarSpeed = 0; avatarMoving = false;
        animMove = 0;
      }
      return;
    }
    // phase === 'alight': straight line to the pavement target at 1.4 m/s
    const dx = ride.tx - x, dz = ride.tz - z;
    const d = Math.hypot(dx, dz);
    const step = 1.4 * dt;
    if (d <= step || d < 1e-6) {
      x = ride.tx; z = ride.tz;
      v.avatarHold = false;
      ride = null; // back to normal walk mode
      // camera stays on the pavement side, facing the avatar with the bus
      // behind (yaw+PI would put it INSIDE the held vehicle)
      orbitYaw = yaw;
      hidePrompt();
      promptMode = null;
    } else {
      x += (dx / d) * step;
      z += (dz / d) * step;
      yaw = Math.atan2(dx, dz);
      animMove = 1;
      animFreq = 4.19 * 1.4;
    }
  }

  // ---------------------------------------------------- simulation
  // live avatar motion for the audio synth (audio.js footsteps)
  let avatarSpeed = 0, avatarMoving = false;
  function simulate(dt, elapsed) {
    if (!active) return;
    if (ride) {
      avatarSpeed = 0; avatarMoving = false; // aboard: no footsteps
      // 22f: boarding / riding / alighting — WASD + joystick ignored
      rideStep(dt);
    } else {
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
        avatarSpeed = speed; avatarMoving = true;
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
        avatarSpeed = 0; avatarMoving = false;
        animMove = 0; // keep the last frequency
      }
      // 22f/25: track a boardable hold (open door within reach) for E + cursor
      updateBoardHit();
    }
    const phase = ride ? ride.phase : null;
    if (phase === 'ride') {
      // aboard: anchor the cabin-local position (set by rideStep's
      // interior movement) to the moving vehicle, facing his own yaw
      const info = traffic && traffic.vehicleInfo
        ? traffic.vehicleInfo(ride.vehicle) : null;
      if (info && ride.lx != null) {
        const w = worldFromLocal(info, ride.lx, ride.lz);
        x = w[0]; z = w[1];
        // cabin floor is ~0.92 m above the road surface the avatar
        // would otherwise stand on
        y += (groundY(x, z) + 0.92 - y) * (1 - Math.exp(-14 * dt));
        root.visible = true;
        root.position.set(x, y, z);
        root.rotation.y = yaw;
        // write the walk-cycle attributes here too — leaving the last
        // boarding value (aMove=1) in place made him stride in place
        // for the whole ride; animMove is 0 when idle, 1 when moving
        for (const g of animGeoms) {
          const aM = g.getAttribute('aMove');
          aM.setX(0, animMove); aM.needsUpdate = true;
          const aF = g.getAttribute('aFreq');
          aF.setX(0, animFreq); aF.needsUpdate = true;
        }
      }
    } else if (phase !== 'ride') {
      // ground: smooth towards the sampled surface Y (avatar visible while
      // walking / boarding / alighting; hidden while riding)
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
    }
    models.update(elapsed); // drives the shared uTime uniform
    // camera follow (skipped when no camera was passed, e.g. headless tests)
    const k = snapNext ? 1 : 1 - Math.exp(-9 * dt);
    snapNext = false;
    if (camera) {
      if (phase === 'ride' || phase === 'alight') {
        const info = traffic && traffic.vehicleInfo
          ? traffic.vehicleInfo(ride.vehicle) : null;
        if (info) {
          const vx = info.pos[0], vz = -info.pos[1];
          const vy = groundY(vx, vz);
          if (phase === 'ride') {
            // orbit around the avatar (drag = orbitYaw/pitch, wheel =
            // dist, as on the ground), anchored at him and clamped into
            // the cabin so orbiting never leaves the vehicle through a
            // wall; orbitYaw tracks the vehicle yaw (see rideStep)
            const h = dist * Math.cos(pitch);
            const upY = 1.7 + dist * Math.sin(pitch);
            camWant.set(x + Math.sin(orbitYaw) * h, y + upY,
              z + Math.cos(orbitYaw) * h);
            const cl = clampCamLocal(info, localFromWorld(info, camWant.x, camWant.z).lx,
              localFromWorld(info, camWant.x, camWant.z).lz, ride.lx != null ? ride.lz : 0);
            const cw = worldFromLocal(info, cl.lx, cl.lz);
            camWant.x = cw[0]; camWant.z = cw[1];
            const gy = groundY(vx, vz);
            camWant.y = Math.max(gy + 0.6, Math.min(gy + 2.6, camWant.y));
            lookWant.set(x, y + 1.35, z);
            camera.position.lerp(camWant, k);
            // hard-clamp after the lerp too, or the transient overshoots
            const cl2 = clampCamLocal(info,
              localFromWorld(info, camera.position.x, camera.position.z).lx,
              localFromWorld(info, camera.position.x, camera.position.z).lz,
              ride.lx != null ? ride.lz : 0);
            const cw2 = worldFromLocal(info, cl2.lx, cl2.lz);
            if (cl2.lx !== localFromWorld(info, camera.position.x, camera.position.z).lx ||
                cl2.lz !== localFromWorld(info, camera.position.x, camera.position.z).lz) {
              camera.position.x = cw2[0]; camera.position.z = cw2[1];
            }
            lookTarget.copy(lookWant);
          } else {
            let dY = info.yaw - ride.yawRef;
            while (dY > Math.PI) dY -= 2 * Math.PI;
            while (dY < -Math.PI) dY += 2 * Math.PI;
            orbitYaw += dY;
            ride.yawRef = info.yaw;
            camWant.set(vx + Math.sin(orbitYaw) * 14, vy + 5,
              vz + Math.cos(orbitYaw) * 14);
            lookWant.set(vx, vy + 1.5, vz);
            camera.position.lerp(camWant, k);
            lookTarget.lerp(lookWant, k);
          }
          camera.lookAt(lookTarget);
        }
      } else {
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
  }

  // ---------------------------------------------------- public API
  function setActive(on) {
    on = !!on;
    active = on;
    // 22f: switching walk mode off mid-ride clears the ride state, hides the
    // prompt/panel and leaves the vehicle unheld
    if (!on && ride) {
      if (ride.vehicle) ride.vehicle.avatarHold = false;
      ride = null;
      stopAnnouncement();
    }
    if (!on) { boardHit = null; promptMode = null; }
    if (canvas) canvas.style.cursor = '';
    hidePrompt();
    hidePanel();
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
  function getMotion() { return { x, y, z, speed: avatarSpeed, moving: avatarMoving }; }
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

  // 22f: read-only ride diagnostics for the headless probes (no gameplay
  // meaning) — phase, live vehicle info and the avatar hold state.
  // 25: probe hook — what would a click at (cx, cy) board? null or summary;
  // verbose adds the raw raycast hits for diagnostics
  function debugBoardable(cx, cy, verbose) {
    if (verbose && active && camera && traffic && traffic.doorPick) {
      const rect = canvas.getBoundingClientRect();
      boardNdc.set(((cx - rect.left) / rect.width) * 2 - 1,
        -((cy - rect.top) / rect.height) * 2 + 1);
      boardRay.setFromCamera(boardNdc, camera);
      const pick = traffic.doorPick();
      const hits = boardRay.intersectObjects(pick.meshes, false);
      const out = {
        ap: [Math.round(x), Math.round(z)],
        cam: [Math.round(camera.position.x * 10) / 10,
          Math.round(camera.position.z * 10) / 10],
        hits: hits.slice(0, 3).map((h) => {
          const v = pick.vehicleOf(h.object, h.instanceId);
          const info = v && traffic.vehicleInfo(v);
          let bi = -1, bd = Infinity;
          if (info) for (let di = 0; di < info.doors.length; di++) {
            const d = Math.hypot(info.doors[di][0] - h.point.x,
              -info.doors[di][1] - h.point.z);
            if (d < bd) { bd = d; bi = di; }
          }
          const dw = info && bi >= 0 ? info.doors[bi] : null;
          return {
            mesh: h.object.name || '?', inst: h.instanceId,
            pt: [Math.round(h.point.x), Math.round(h.point.z)],
            v: !!v, holding: info ? info.holding : null,
            open: info ? info.doorOpen : null,
            bi, reach: dw ? +Math.hypot(dw[0] - x, -dw[1] - z).toFixed(1) : null,
            mid: info ? [(info.doors[0][0] + info.doors[1][0]) / 2,
              -(info.doors[0][1] + info.doors[1][1]) / 2] : null,
          };
        }),
      };
      return out;
    }
    const b = boardableAt(cx, cy);
    if (!b || !traffic || !traffic.vehicleInfo) return b ? 'no-info' : null;
    const info = traffic.vehicleInfo(b.vehicle);
    return { doorIdx: b.doorIdx, open: info.doorOpen, holding: info.holding };
  }

  function debugAlightable(cx, cy) {
    const a = alightableAt(cx, cy);
    if (!a || !traffic || !traffic.vehicleInfo) return a ? 'no-info' : null;
    const info = traffic.vehicleInfo(ride.vehicle);
    return { doorIdx: a.doorIdx, holding: info.holding, doorOpen: info.doorOpen };
  }

  function debugRide() {
    if (!ride) return null;
    const info = traffic && traffic.vehicleInfo
      ? traffic.vehicleInfo(ride.vehicle) : null;
    return {
      phase: ride.phase,
      lx: ride.lx != null ? +ride.lx.toFixed(3) : null,
      lz: ride.lz != null ? +ride.lz.toFixed(3) : null,
      animMove, avatarSpeed, avatarMoving,
      doorIdx: ride.doorIdx,
      routeRef: info ? info.routeRef : null,
      stopName: info ? info.stopName : null,
      nextStopName: info ? info.nextStopName : null,
      busPos: info ? info.pos : null,
      holding: info ? info.holding : null,
      doorOpen: info ? info.doorOpen : null, // 24: for probes/tests
      avatarHold: !!(ride.vehicle && ride.vehicle.avatarHold),
      avatarVisible: root.visible,
      lastAnnouncement: (announcer && typeof announcer.debugState === 'function')
        ? announcer.debugState().last : null,
      pos: { x, y, z },
    };
  }

  function dispose() {
    if (hasWin) for (const [t, f] of winL) window.removeEventListener(t, f);
    for (const [t, f] of cvL) canvas.removeEventListener(t, f);
    if (joyBase) {
      for (const [t, f] of joyL) joyBase.removeEventListener(t, f);
      if (joyBase.parentNode) joyBase.parentNode.removeChild(joyBase);
    }
    if (promptBtn) {
      promptBtn.removeEventListener('click', onPromptClick);
      if (promptBtn.parentNode) promptBtn.parentNode.removeChild(promptBtn);
    }
    if (ridePanel && ridePanel.parentNode) ridePanel.parentNode.removeChild(ridePanel);
    scene.remove(root);
    models.dispose();
  }

  return {
    setActive, update, getAvatarPos, getMotion, getYaw, setOrbitYaw, facePoint, stepDebug,
    debugRide, debugBoardable, debugAlightable, dispose,
  };
}
