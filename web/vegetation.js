// Pajura 3D — vegetation module: mature street trees and clipped hedges.
//
// How app.js should use it:
//
//   import { createVegetation } from './vegetation.js';
//
//   const veg = createVegetation(THREE, {
//     sunDirection: SUN_DIR,   // Vector3 pointing TOWARDS the sun (drives the
//                              // backlit-leaf glow); optional, defaults to (-0.45, 0.8, 0.35)
//     lodDistance: 170,        // metres: beyond this, trees swap to the simple far LOD
//     wind: 1,                 // wind-sway strength, 0..2 (default 1)
//     night: false,            // dim + cool the foliage for night mode
//   });
//
//   // rows along the pavements (world axes: X = east, Z = -north, Y = up, metres)
//   for (const [x, z] of treeSpots)
//     veg.addTree(x, z, { species: 'lime', height: 15, seed: i });
//   // species: 'lime' | 'chestnut' | 'plane' | 'poplar' | 'birch' | 'spruce' | 'maple'
//   // height: total tree height in m (per-species default ±15% if omitted),
//   // seed: optional int; the same seed always grows the same tree
//
//   veg.addHedge([[x0, z0], [x1, z1], …]);  // clipped strip ~1 m high, ~0.8 m wide
//
//   const group = veg.build();              // THREE.Group — add it to the scene
//   scene.add(group);
//
//   // in the render loop (drives the wind shader + near/far LOD switching):
//   veg.update(clock.elapsedTime, camera);
//
//   veg.setNight(true);                     // optional: night foliage tinting
//   veg.dispose();                           // free geometries / materials
//
// Crowns are built from several overlapping displaced clumps (plus a trunk and
// main branches that stay visible from below) and shaded with a leafy tweak of
// MeshLambertMaterial: per-fragment dapple noise, darker undersides, lighter
// rim and a little sun translucency. Sway is a gusty vertex-shader offset keyed
// off each tree's world position, so a whole avenue moves together. Every tree
// lives in one of two InstancedMeshes per species (full / simple LOD), swapped
// by distance in update(), so 5000+ trees stay cheap.

const SPECIES = [
  {
    key: 'lime', h: 15, crownR: 4.8, crownH: 9.0, base: 0.4,
    bark: '#6d4f33', trunkR: 0.3, branches: 5, branchTilt: 0.75, tilt: 0.05,
    leaf: ['#6ea04a', '#78aa54', '#659644', '#7fb258'],
    clumps: { n: 9, spread: 0.85, size: [0.45, 0.62], profile: 'round' },
  },
  {
    key: 'chestnut', h: 16, crownR: 5.0, crownH: 9.9, base: 0.38,
    bark: '#5f4530', trunkR: 0.34, branches: 5, branchTilt: 0.72, tilt: 0.05,
    leaf: ['#588a3e', '#507e39', '#619243', '#4a7838'],
    clumps: { n: 9, spread: 0.85, size: [0.45, 0.6], profile: 'dome' },
  },
  {
    key: 'plane', h: 17, crownR: 5.8, crownH: 9.9, base: 0.42,
    bark: '#a3a68f', trunkR: 0.4, branches: 6, branchTilt: 0.85, tilt: 0.04,
    leaf: ['#71a350', '#7aac58', '#679749', '#82b060'],
    clumps: { n: 9, spread: 0.9, size: [0.42, 0.58], profile: 'flat' },
  },
  {
    key: 'poplar', h: 17, crownR: 2.1, crownH: 13.3, base: 0.22,
    bark: '#77664c', trunkR: 0.2, branches: 4, branchTilt: 0.55, tilt: 0.03,
    leaf: ['#7dab54', '#89b65e', '#73a24f', '#90ba64'],
    clumps: { n: 16, spread: 0.3, size: [0.38, 0.5], profile: 'column' },
  },
  {
    key: 'birch', h: 13, crownR: 3.0, crownH: 7.6, base: 0.3,
    bark: '#e6e2d8', trunkR: 0.12, branches: 5, branchTilt: 0.7, tilt: 0.06,
    leaf: ['#8db662', '#98bf6c', '#82ae57', '#a0c474'],
    clumps: { n: 7, spread: 0.7, size: [0.36, 0.52], profile: 'oval' },
  },
  {
    key: 'spruce', h: 14, crownR: 2.4, crownH: 11.8, base: 0.14,
    bark: '#5a4632', trunkR: 0.16, branches: 0, branchTilt: 0, tilt: 0.03,
    // lifted a step brighter than the old ['#4a6e42'…] set: under sun +
    // self-shadow the old values read almost black; these stay dark green
    leaf: ['#5c8751', '#669359', '#517d48', '#5b8a52'],
    conifer: true,
  },
  {
    key: 'maple', h: 14, crownR: 4.6, crownH: 8.7, base: 0.38,
    bark: '#6a4d33', trunkR: 0.28, branches: 5, branchTilt: 0.78, tilt: 0.05,
    leaf: ['#689848', '#72a253', '#5f8c44', '#7aa85a'],
    clumps: { n: 8, spread: 0.85, size: [0.46, 0.62], profile: 'round' },
  },
];
const SPECIES_KEYS = SPECIES.map((s) => s.key);
const NIGHT_TINT = { r: 0.11, g: 0.16, b: 0.2 }; // dark blue-grey for night foliage
// Night has almost no light, so the tinted instance colours alone render the
// crowns as 0,0,0. A faint dark blue-green emissive floor on the leafy
// material keeps foliage (trees + hedges) dimly visible after dark.
const NIGHT_EMISSIVE = '#24423a';

// deterministic RNG so a (x, z, seed) always grows the same tree
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashXY(x, z) {
  let h = 2166136261;
  h = Math.imul(h ^ ((x * 13.7) | 0), 16777619);
  h = Math.imul(h ^ ((z * 7.3) | 0), 16777619);
  return h >>> 0;
}

// smooth-ish pseudo noise in about [-1, 1], cheap and band-limited (no shimmer)
function noise3(x, y, z) {
  return (
    Math.sin(x * 1.7 + y * 0.9) * 0.45 +
    Math.sin(y * 2.3 + z * 1.2 + 2.1) * 0.33 +
    Math.sin(z * 1.9 + x * 1.4 + 4.7) * 0.22
  );
}

function mergeGeos(THREE, parts) {
  // merge geometries that all carry position + normal + color (indexed or not)
  let vCount = 0, iCount = 0;
  for (const g of parts) {
    vCount += g.attributes.position.count;
    iCount += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(vCount * 3);
  const nor = new Float32Array(vCount * 3);
  const col = new Float32Array(vCount * 3);
  const idx = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
  let vo = 0, io = 0;
  for (const g of parts) {
    const p = g.attributes.position, n = g.attributes.normal, c = g.attributes.color;
    pos.set(p.array, vo * 3);
    nor.set(n.array, vo * 3);
    col.set(c.array, vo * 3);
    if (g.index) {
      const gi = g.index.array;
      for (let i = 0; i < gi.length; i++) idx[io + i] = gi[i] + vo;
      io += gi.length;
    } else {
      for (let i = 0; i < p.count; i++) idx[io + i] = i + vo;
      io += p.count;
    }
    vo += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

function paintGeom(THREE, g, fn) {
  // fn(x, y, z, out[3]) fills per-vertex colors
  const p = g.attributes.position;
  const arr = new Float32Array(p.count * 3);
  const c = [0, 0, 0];
  for (let i = 0; i < p.count; i++) {
    fn(p.getX(i), p.getY(i), p.getZ(i), c);
    arr[i * 3] = c[0]; arr[i * 3 + 1] = c[1]; arr[i * 3 + 2] = c[2];
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export function createVegetation(THREE, opts = {}) {
  const paint = (g, fn) => paintGeom(THREE, g, fn);
  const lodDistance = opts.lodDistance != null ? opts.lodDistance : 170;
  const lodDist2 = lodDistance * lodDistance;
  const sunDir = (opts.sunDirection || new THREE.Vector3(-0.45, 0.8, 0.35)).clone().normalize();
  let windStrength = opts.wind != null ? opts.wind : 1;
  let night = !!opts.night;

  const treeRecords = [];   // { x, z, y, sp, spec, height, rotY, tiltX, tiltZ, seed, color }
  const hedgePolys = [];    // arrays of [x, z]
  let group = null;
  let leafMat = null;       // shared leafy material of the current build()
  let speciesState = [];    // per species: { near, far, trunk, trees }
  let buildRes = [];        // geometries + materials owned by the current build()

  // shared shader uniforms (one object, referenced by every leaf material)
  const U = {
    uTime: { value: 0 },
    uWind: { value: windStrength },
    uWindDir: { value: new THREE.Vector2(0.86, 0.5).normalize() },
    uRefH: { value: 14 },               // metres: height at which sway is strongest
    uSunDir: { value: sunDir },
    uBack: { value: night ? 0.12 : 0.5 }, // translucency strength
  };

  // Leafy material: Lambert + dapple noise, lighter rim, sun translucency and
  // a gusty wind sway in the vertex stage. Shadow-map rendering uses the
  // stock depth material, so shadows stay still while crowns sway — fine at
  // these amplitudes.
  function makeLeafMaterial() {
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, U);
      shader.vertexShader = `
        uniform float uTime; uniform float uWind; uniform vec2 uWindDir;
        uniform float uRefH;
        varying vec3 vWPos; varying vec3 vWN; varying vec3 vLeaf;
      ` + shader.vertexShader.replace('#include <project_vertex>', `
        vec3 vOrigin = vec3(0.0);
        vec4 mvPosition = vec4( transformed, 1.0 );
        #ifdef USE_BATCHING
          mvPosition = batchingMatrix * mvPosition;
        #endif
        #ifdef USE_INSTANCING
          vOrigin = instanceMatrix[3].xyz;
          mvPosition = instanceMatrix * mvPosition;
        #endif
        {
          // gusty wind sway, stronger towards the top of the tree, phase keyed
          // off the tree's world position so a whole avenue moves together
          float hf = pow(clamp(transformed.y / uRefH, 0.0, 1.5), 1.6);
          float ph = vOrigin.x * 0.31 + vOrigin.z * 0.23;
          float gust = sin(uTime * 1.15 + ph) * 0.55 +
                       sin(uTime * 2.31 + ph * 1.6 + 1.7) * 0.28 +
                       sin(uTime * 0.37 + ph * 0.5) * 0.45;
          float amt = uWind * 0.06 * hf * (0.55 + 0.45 * gust);
          mvPosition.x += uWindDir.x * amt;
          mvPosition.z += uWindDir.y * amt;
          mvPosition.y += amt * 0.25 * sin(uTime * 1.9 + ph);
        }
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;
        // world position / normal / foliage coords for the leafy fragment stage
        vec4 vWP = vec4(transformed, 1.0);
        vec3 vNW = objectNormal;
        #ifdef USE_INSTANCING
          vWP = instanceMatrix * vWP;
          vNW = mat3(instanceMatrix) * vNW;
        #endif
        vWP = modelMatrix * vWP;
        vWPos = vWP.xyz;
        vWN = normalize(mat3(modelMatrix) * vNW);
        vLeaf = transformed;
      `);
      shader.fragmentShader = `
        uniform vec3 uSunDir; uniform float uBack;
        varying vec3 vWPos; varying vec3 vWN; varying vec3 vLeaf;
      ` + shader.fragmentShader.replace('#include <opaque_fragment>', `
        {
          vec3 vd = normalize(cameraPosition - vWPos);
          // leafy dapple: smooth ~1 m noise blobs, fixed to the foliage
          float dap = 0.5 + 0.5 * sin(vLeaf.x * 2.1 + sin(vLeaf.y * 1.7) * 1.3)
                              * sin(vLeaf.z * 2.3 + sin(vLeaf.x * 1.9) * 1.1);
          float dap2 = 0.5 + 0.5 * sin(vLeaf.x * 5.3 + 1.7) * sin(vLeaf.y * 4.7 - 2.3)
                                       * sin(vLeaf.z * 5.9 + 0.6);
          outgoingLight *= 0.86 + 0.24 * dap + 0.1 * dap2;
          // lighter rim (thin leaf edges catch the sky) …
          float rim = pow(1.0 - abs(dot(vWN, vd)), 2.0);
          // … and a little translucency when looking towards the sun
          float back = pow(clamp(dot(vd, -uSunDir), 0.0, 1.0), 3.0);
          outgoingLight += diffuseColor.rgb * (rim * 0.22 + back * uBack * 0.55);
        }
        #include <opaque_fragment>
      `);
    };
    return mat;
  }

  // ------------------------------------------------------------- geometry

  function clumpProfile(t, kind) {
    switch (kind) {
      case 'column': return 0.06 + 0.86 * t;
      case 'dome': return 0.14 + 0.62 * (4 * t * (1 - t)) * 0.5 + 0.1 * t;
      case 'flat': return 0.3 + 0.28 * Math.sin(Math.PI * t);
      case 'oval': return 0.1 + 0.46 * Math.sin(Math.PI * t);
      default: return 0.18 + 0.4 * Math.sin(Math.PI * t); // round
    }
  }

  function displaceClump(g, cx, cy, cz, seedOff, amp) {
    const p = g.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      // two octaves: big lobes + smaller leaf-cluster lumps break the ball look
      const n = noise3(v.x * 0.55 + seedOff, v.y * 0.55 + seedOff * 0.7, v.z * 0.55 - seedOff) * 0.6
        + noise3(v.x * 1.7 - seedOff, v.y * 1.7 + seedOff, v.z * 1.7 + seedOff * 0.5) * 0.4;
      v.multiplyScalar(1 + amp * n);
      p.setXYZ(i, v.x + cx, v.y + cy, v.z + cz);
    }
  }

  // full-detail crown: several overlapping displaced clumps
  function buildCrownNear(sp, rnd) {
    const parts = [];
    const bot = sp.h * sp.base;
    const top = bot + sp.crownH;
    const leafCols = sp.leaf.map((c) => new THREE.Color(c));
    const n = sp.clumps.n;
    // ring of clumps + fillers through the middle so the crown reads solid
    const fillers = Math.round(n * 0.6);
    for (let i = 0; i < n + fillers; i++) {
      let cx, cy, cz, r;
      if (i < n) {
        // ring of clumps around the crown axis (golden-angle spread)
        const a = i * 2.39996 + rnd() * 1.5;
        const rr = sp.clumps.spread * sp.crownR * (0.2 + 0.8 * Math.sqrt(rnd()));
        const t = n > 1 ? i / (n - 1) : 0.5;
        cx = Math.cos(a) * rr;
        cz = Math.sin(a) * rr;
        cy = bot + clumpProfile(t, sp.clumps.profile) * sp.crownH;
        r = (sp.clumps.size[0] + rnd() * (sp.clumps.size[1] - sp.clumps.size[0]))
          * sp.crownR * (0.85 + rnd() * 0.3);
      } else {
        // fillers fill the middle of the crown
        const a = rnd() * Math.PI * 2;
        const rr = sp.crownR * (0.12 + rnd() * 0.5);
        const t = 0.1 + rnd() * 0.7;
        cx = Math.cos(a) * rr;
        cz = Math.sin(a) * rr;
        cy = bot + clumpProfile(t, sp.clumps.profile) * sp.crownH;
        r = (sp.clumps.size[0] + rnd() * (sp.clumps.size[1] - sp.clumps.size[0]))
          * sp.crownR * (0.62 + rnd() * 0.3);
      }
      const g = new THREE.IcosahedronGeometry(r, 1);
      displaceClump(g, cx, cy, cz, rnd() * 40, 0.42);
      const pick = leafCols[(rnd() * leafCols.length) | 0];
      const clumpTint = 0.96 + rnd() * 0.1;
      paint(g, (x, y, z, out) => {
        const t = Math.min(1, Math.max(0, (y - bot) / (top - bot)));
        const grad = 0.88 + 0.38 * Math.pow(t, 1.15);     // dark inside/below
        const nz = 0.9 + 0.25 * (noise3(x * 0.9, y * 0.9, z * 0.9) * 0.5 + 0.5);
        out[0] = pick.r * grad * nz * clumpTint;
        out[1] = pick.g * grad * nz * clumpTint;
        out[2] = pick.b * grad * nz * clumpTint;
      });
      parts.push(g);
    }
    return mergeGeos(THREE, parts);
  }

  // conifer crown: stacked displaced cones
  function buildConiferNear(sp, rnd) {
    const parts = [];
    const leafCols = sp.leaf.map((c) => new THREE.Color(c));
    const bot = sp.h * sp.base;
    const layers = 4;
    for (let i = 0; i < layers; i++) {
      const t = i / (layers - 1);
      const r = sp.crownR * (1 - t * 0.72) * (0.9 + rnd() * 0.2);
      const hgt = sp.crownH * (0.42 - t * 0.06);
      const cy = bot + sp.crownH * (0.18 + t * 0.72);
      const g = new THREE.CylinderGeometry(r * 0.08, r, hgt, 7, 2);
      const p = g.attributes.position;
      const v = new THREE.Vector3();
      const so = rnd() * 40;
      for (let k = 0; k < p.count; k++) {
        v.fromBufferAttribute(p, k);
        const n = noise3(v.x * 0.9 + so, v.y * 0.5, v.z * 0.9 - so);
        const s = 1 + 0.3 * n;
        p.setXYZ(k, v.x * s, v.y, v.z * s);
      }
      g.computeVertexNormals();
      g.translate(0, cy, 0);
      const pick = leafCols[(rnd() * leafCols.length) | 0];
      paint(g, (x, y, z, out) => {
        const t2 = Math.min(1, Math.max(0, (y - bot) / sp.crownH));
        // higher floor than before: the lower cone layers used to go so dark
        // the whole crown read as a black blob in sun
        const grad = 0.86 + 0.3 * t2;
        out[0] = pick.r * grad; out[1] = pick.g * grad; out[2] = pick.b * grad;
      });
      parts.push(g);
    }
    return mergeGeos(THREE, parts);
  }

  // simple far LOD crown: one displaced ellipsoid (or cone for conifers)
  function buildCrownFar(sp, rnd) {
    const leafCols = sp.leaf.map((c) => new THREE.Color(c));
    const pick = leafCols[(rnd() * leafCols.length) | 0];
    const bot = sp.h * sp.base;
    const cy = bot + sp.crownH / 2;
    const top = bot + sp.crownH;
    let g;
    if (sp.conifer) {
      g = new THREE.CylinderGeometry(0.05, sp.crownR, sp.crownH, 7, 2);
      g.translate(0, cy, 0);
    } else {
      g = new THREE.IcosahedronGeometry(1, 1);
      const p = g.attributes.position;
      const v = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        const n = noise3(v.x * 1.3 + 7, v.y * 1.3, v.z * 1.3 - 3);
        v.multiplyScalar(1 + 0.16 * n);
        p.setXYZ(i, v.x, v.y, v.z);
      }
      g.scale(sp.crownR, sp.crownH / 2, sp.crownR);
      g.translate(0, cy, 0);
    }
    paint(g, (x, y, z, out) => {
      const t = Math.min(1, Math.max(0, (y - bot) / (top - bot)));
      // conifers keep a brighter floor too (see buildConiferNear)
      const grad = sp.conifer
        ? 0.84 + 0.36 * Math.pow(t, 1.2)
        : 0.66 + 0.5 * Math.pow(t, 1.3);
      out[0] = pick.r * grad; out[1] = pick.g * grad; out[2] = pick.b * grad;
    });
    return g;
  }

  // trunk + main branches (visible from below), per species
  function buildTrunk(sp, rnd) {
    const parts = [];
    const bark = new THREE.Color(sp.bark);
    const birch = sp.key === 'birch';
    const planeBark = sp.key === 'plane';
    const trunkTop = sp.h * sp.base + sp.crownH * 0.4;
    const trunkH = trunkTop + 0.3;
    const rb = sp.trunkR;

    const trunk = new THREE.CylinderGeometry(rb * 0.5, rb, trunkH, 6, 3, true);
    trunk.translate(0, trunkH / 2, 0);
    // slight lean of the whole trunk
    trunk.applyMatrix4(new THREE.Matrix4().makeShear(
      (rnd() - 0.5) * 0.06, 0, (rnd() - 0.5) * 0.06, 0, 0, 0));
    paint(trunk, (x, y, z, out) => {
      const t = y / trunkH;
      const grad = 0.55 + 0.45 * Math.min(1, t * 2.5);
      let cr = bark.r * grad, cg = bark.g * grad, cb = bark.b * grad;
      if (birch) {
        // white bark with dark horizontal dashes
        const dash = noise3(x * 9 + z * 3, y * 5.5, z * 9 - x * 2);
        if (dash > 0.45) {
          const k = 0.25 + 0.3 * Math.min(1, (dash - 0.45) * 4);
          cr *= k; cg *= k; cb *= k;
        }
      } else if (planeBark) {
        // plane: mottled pale patches
        const m = noise3(x * 3.2, y * 2.1, z * 3.2);
        const k = 0.82 + 0.35 * (m * 0.5 + 0.5);
        cr *= k; cg *= k * 1.02; cb *= k * 0.95;
      } else {
        const nz = 0.88 + 0.24 * (noise3(x * 4, y * 3, z * 4) * 0.5 + 0.5);
        cr *= nz; cg *= nz; cb *= nz;
      }
      out[0] = cr; out[1] = cg; out[2] = cb;
    });
    parts.push(trunk);

    if (sp.branches > 0) {
      const up = new THREE.Vector3(0, 1, 0);
      const q = new THREE.Quaternion();
      const m = new THREE.Matrix4();
      const one = new THREE.Vector3(1, 1, 1);
      const dir = new THREE.Vector3();
      const mid = new THREE.Vector3();
      // branches start high up (inside the lower crown) so the tree reads as
      // a full canopy from below, not a bare stick with spider legs
      const y0 = sp.h * sp.base * (0.85 + rnd() * 0.15);
      for (let i = 0; i < sp.branches; i++) {
        const az = i * 2.39996 + rnd() * 1.2;
        const tilt = sp.branchTilt * (0.75 + rnd() * 0.5); // from vertical
        const len = sp.crownR * (0.4 + rnd() * 0.3);
        dir.set(Math.cos(az) * Math.sin(tilt), Math.cos(tilt),
          Math.sin(az) * Math.sin(tilt)).normalize();
        const g = new THREE.CylinderGeometry(rb * 0.2, rb * 0.5, len, 5, 1, true);
        q.setFromUnitVectors(up, dir);
        mid.copy(dir).multiplyScalar(len / 2);
        mid.y += y0;
        m.compose(mid, q, one);
        g.applyMatrix4(m);
        const tint = 0.75 + rnd() * 0.3;
        paint(g, (x, y, z, out) => {
          out[0] = bark.r * tint; out[1] = bark.g * tint; out[2] = bark.b * tint;
        });
        parts.push(g);
      }
    }
    return mergeGeos(THREE, parts);
  }

  // ------------------------------------------------------------- hedges

  function buildHedgeGeometry() {
    // clipped strip: rounded-rectangle cross-section swept along each polyline
    const W = 0.4;              // half width (0.8 m total)
    const H = 1.0;
    // cross-section in (side, up), bottom-left -> up the left -> over the top
    // -> down the right (bottom stays open, it never shows)
    const profile = [
      [-W, 0], [-W, H * 0.72], [-W * 0.82, H * 0.94], [-W * 0.4, H],
      [W * 0.4, H], [W * 0.82, H * 0.94], [W, H * 0.72], [W, 0],
    ];
    const positions = [], colors = [], indices = [];
    const topC = new THREE.Color('#57873d');
    const sideC = new THREE.Color('#38622b');
    const bottomC = new THREE.Color('#26411f');
    const c = new THREE.Color();

    for (const poly of hedgePolys) {
      if (!poly || poly.length < 2) continue;
      // resample at ~0.55 m so hedges follow the polyline smoothly
      const pts = [[poly[0][0], poly[0][1]]];
      for (let i = 1; i < poly.length; i++) {
        const ax = poly[i - 1][0], az = poly[i - 1][1];
        const bx = poly[i][0], bz = poly[i][1];
        const dx = bx - ax, dz = bz - az;
        const L = Math.hypot(dx, dz);
        const steps = Math.max(1, Math.round(L / 0.55));
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          pts.push([ax + dx * t, az + dz * t]);
        }
      }
      const n = pts.length;
      const rings = [];
      for (let i = 0; i < n; i++) {
        const x = pts[i][0], z = pts[i][1];
        const px = pts[Math.max(0, i - 1)][0], pz = pts[Math.max(0, i - 1)][1];
        const qx = pts[Math.min(n - 1, i + 1)][0], qz = pts[Math.min(n - 1, i + 1)][1];
        let tx = qx - px, tz = qz - pz;
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl; tz /= tl;
        const sx = -tz, sz = tx;             // cross (side) direction
        const jr = mulberry32(hashXY((x * 3) | 0, (z * 3) | 0));
        const wj = 0.86 + jr() * 0.28;       // slightly irregular clip
        const hj = 0.9 + jr() * 0.2;
        const ring = [];
        for (const pr of profile) {
          ring.push(positions.length / 3);
          // lumpy clipped surface: noise pushes each vertex in/out a few cm
          const bump = noise3(x * 2.3, pr[1] * 3.1, z * 2.3) * 0.05
            + noise3(x * 5.1 + 9, pr[1] * 6.3, z * 5.1) * 0.03;
          const sw = pr[0] * wj + Math.sign(pr[0]) * bump;
          positions.push(x + sx * sw, pr[1] * hj + (pr[1] > 0.5 ? bump * 0.6 : 0), z + sz * sw);
          // color: bright clipped top, mid sides, dark base + noise
          const t = pr[1] / H;
          const nz = 0.8 + 0.4 * (noise3(x * 2.6, pr[1] * 3.4, z * 2.6) * 0.5 + 0.5);
          if (t >= 0.99) c.copy(topC);
          else if (t > 0.5) c.copy(sideC).lerp(topC, (t - 0.5) * 1.4);
          else c.copy(bottomC).lerp(sideC, t * 2);
          colors.push(c.r * nz, c.g * nz, c.b * nz);
        }
        rings.push(ring);
      }
      for (let i = 0; i < n - 1; i++) {
        const a = rings[i], b = rings[i + 1];
        for (let k = 0; k < profile.length - 1; k++) {
          indices.push(a[k], b[k + 1], b[k], a[k], a[k + 1], b[k + 1]);
        }
      }
      // end caps (fan to a centre vertex)
      for (let e = 0; e < 2; e++) {
        const ring = e === 0 ? rings[0] : rings[rings.length - 1];
        const cx = positions.length / 3;
        let mx = 0, mz = 0;
        for (const vi of ring) { mx += positions[vi * 3]; mz += positions[vi * 3 + 2]; }
        positions.push(mx / ring.length, H * 0.55, mz / ring.length);
        colors.push(bottomC.r, bottomC.g, bottomC.b);
        for (let k = 0; k < ring.length - 1; k++) {
          if (e === 0) indices.push(cx, ring[k + 1], ring[k]);
          else indices.push(cx, ring[k], ring[k + 1]);
        }
      }
    }

    if (!positions.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    return g;
  }

  // ------------------------------------------------------------- build

  function build() {
    disposeBuilt();
    group = new THREE.Group();
    group.name = 'vegetation';

    const bySpecies = SPECIES.map(() => []);
    for (const rec of treeRecords) bySpecies[rec.sp].push(rec);

    leafMat = makeLeafMaterial();
    const barkMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    buildRes.push(leafMat, barkMat);
    applyNightTint();

    SPECIES.forEach((sp, si) => {
      const rnd = mulberry32(0x9e37 + si * 7919);
      const crownNear = sp.conifer ? buildConiferNear(sp, rnd) : buildCrownNear(sp, rnd);
      const crownFar = buildCrownFar(sp, rnd);
      const trunkGeom = buildTrunk(sp, rnd);
      buildRes.push(crownNear, crownFar, trunkGeom);

      const n = bySpecies[si].length;
      const mk = (geom, mat, name) => {
        const mesh = new THREE.InstancedMesh(geom, mat, Math.max(n, 1));
        mesh.name = name;
        mesh.count = 0;
        mesh.frustumCulled = false; // LOD swaps instances around; bounds stale
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
        return mesh;
      };
      speciesState[si] = {
        near: mk(crownNear, leafMat, 'veg-crowns-' + sp.key),
        far: mk(crownFar, leafMat, 'veg-crowns-far-' + sp.key),
        trunk: mk(trunkGeom, barkMat, 'veg-trunks-' + sp.key),
        trees: bySpecies[si],
      };
      // trunks are static: upload their instance matrices ONCE here;
      // refresh() only swaps crown LOD and never touches the trunk buffer
      {
        const tm = new THREE.Matrix4(), tq = new THREE.Quaternion(),
          te = new THREE.Euler(), tp = new THREE.Vector3(),
          ts = new THREE.Vector3();
        const trees = bySpecies[si];
        for (let i = 0; i < trees.length; i++) {
          const rec = trees[i];
          te.set(rec.tiltX, rec.rotY, rec.tiltZ);
          tq.setFromEuler(te);
          const sc = rec.height / rec.spec.h;
          ts.set(sc, sc, sc);
          tp.set(rec.x, rec.y, rec.z);
          tm.compose(tp, tq, ts);
          speciesState[si].trunk.setMatrixAt(i, tm);
        }
        speciesState[si].trunk.count = trees.length;
        speciesState[si].trunk.instanceMatrix.needsUpdate = true;
      }
    });

    // hedges: one merged mesh (leafy material: the dapple noise reads as
    // clipped foliage; the sway term is negligible at 1 m height)
    if (hedgePolys.length) {
      const hg = buildHedgeGeometry();
      if (hg) {
        buildRes.push(hg);
        const hedgeMesh = new THREE.Mesh(hg, leafMat);
        hedgeMesh.name = 'veg-hedges';
        hedgeMesh.castShadow = true;
        hedgeMesh.receiveShadow = true;
        group.add(hedgeMesh);
      }
    }

    refresh();
    return group;
  }

  function disposeBuilt() {
    if (group) {
      group.traverse((o) => {
        if (o.isInstancedMesh) o.dispose(); // instance buffers (geometries/materials go via buildRes)
      });
      group = null;
    }
    for (const d of buildRes) if (d && d.dispose) d.dispose();
    buildRes = [];
    speciesState = [];
  }

  // ------------------------------------------------------------- LOD + wind

  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _e = new THREE.Euler();
  const _p = new THREE.Vector3();
  const _s = new THREE.Vector3();
  let lastCamX = NaN, lastCamY = NaN, lastCamZ = NaN;
  // LOD refresh threshold (m², 3D): the crown LOD is rebuilt only after the
  // camera has moved this far from the last anchor; the anchor snaps to the
  // current position on every refresh, so sub-threshold drift never touches
  // the GPU buffers (anchor-reset hysteresis). Camera Y is included, so
  // zooming up/down alone no longer goes unnoticed.
  const LOD_MOVE2 = 15 * 15;

  function refresh() {
    if (!group) return;
    for (const st of speciesState) {
      let nNear = 0, nFar = 0;
      const trees = st.trees;
      for (let i = 0; i < trees.length; i++) {
        const rec = trees[i];
        _e.set(rec.tiltX, rec.rotY, rec.tiltZ);
        _q.setFromEuler(_e);
        const sc = rec.height / rec.spec.h;
        _s.set(sc, sc, sc);
        _p.set(rec.x, rec.y, rec.z);
        _m.compose(_p, _q, _s);

        const col = night ? rec.colorNight : rec.color;
        if (lastCamX !== lastCamX) {
          // no camera yet: everything is "near"
          st.near.setMatrixAt(nNear, _m);
          st.near.setColorAt(nNear, col);
          nNear++;
        } else {
          // LOD distance from the camera, 3D: includes camera Y
          const dx = rec.x - lastCamX, dy = rec.y - lastCamY,
            dz = rec.z - lastCamZ;
          if (dx * dx + dy * dy + dz * dz < lodDist2) {
            st.near.setMatrixAt(nNear, _m);
            st.near.setColorAt(nNear, col);
            nNear++;
          } else {
            st.far.setMatrixAt(nFar, _m);
            st.far.setColorAt(nFar, col);
            nFar++;
          }
        }
      }
      st.near.count = nNear;
      st.far.count = nFar;
      st.near.instanceMatrix.needsUpdate = true;
      st.far.instanceMatrix.needsUpdate = true;
      if (st.near.instanceColor) st.near.instanceColor.needsUpdate = true;
      if (st.far.instanceColor) st.far.instanceColor.needsUpdate = true;
    }
  }

  function update(elapsed, camera) {
    U.uTime.value = elapsed || 0;
    U.uWind.value = windStrength;
    if (camera && group) {
      const cx = camera.position.x, cy = camera.position.y,
        cz = camera.position.z;
      const dx = cx - lastCamX, dy = cy - lastCamY, dz = cz - lastCamZ;
      // ~15 m 3D move threshold with anchor-reset hysteresis: the anchor
      // snaps to the current camera position, so the next refresh needs
      // another full threshold of movement
      if (lastCamX !== lastCamX || dx * dx + dy * dy + dz * dz > LOD_MOVE2) {
        lastCamX = cx; lastCamY = cy; lastCamZ = cz;
        refresh();
      }
    }
  }

  function applyNightTint() {
    if (!leafMat) return;
    leafMat.emissive.set(night ? NIGHT_EMISSIVE : '#000000');
  }

  function setNight(n) {
    night = !!n;
    U.uBack.value = night ? 0.12 : 0.5;
    applyNightTint();
    refresh();
  }

  // ------------------------------------------------------------- api

  function addTree(x, z, o = {}) {
    let sp = o.species != null ? o.species : 'lime';
    if (typeof sp === 'number') sp = SPECIES_KEYS[sp % SPECIES_KEYS.length];
    const spec = SPECIES.find((s) => s.key === sp) || SPECIES[0];
    const seed = o.seed != null ? (o.seed | 0) : hashXY(x, z);
    const r = mulberry32(seed ^ 0x51ab);
    const leaf = new THREE.Color(spec.leaf[(r() * spec.leaf.length) | 0]);
    leaf.offsetHSL((r() - 0.5) * 0.04, (r() - 0.5) * 0.12, (r() - 0.5) * 0.07);
    leaf.multiplyScalar(0.88 + r() * 0.24);
    const colorNight = leaf.clone()
      .lerp(new THREE.Color(NIGHT_TINT.r, NIGHT_TINT.g, NIGHT_TINT.b), 0.6)
      .multiplyScalar(0.6);
    treeRecords.push({
      x, z,
      y: o.y || 0,
      sp: SPECIES.indexOf(spec),
      spec,
      height: o.height || spec.h * (0.85 + ((seed >>> 3) % 100) / 100 * 0.3),
      rotY: ((seed >>> 5) % 1000) / 1000 * Math.PI * 2,
      tiltX: (r() - 0.5) * 2 * spec.tilt,
      tiltZ: (r() - 0.5) * 2 * spec.tilt,
      seed,
      color: leaf,
      colorNight,
    });
  }

  function addHedge(points) {
    if (Array.isArray(points) && points.length >= 2) {
      hedgePolys.push(points.map((p) => [p[0], p[1]]));
    }
  }

  function dispose() {
    disposeBuilt();
    treeRecords.length = 0;
    hedgePolys.length = 0;
  }

  return {
    addTree, addHedge, build, update, dispose, setNight,
    get species() { return SPECIES_KEYS.slice(); },
    get counts() {
      const bySp = {};
      for (const rec of treeRecords) {
        bySp[rec.spec.key] = (bySp[rec.spec.key] || 0) + 1;
      }
      return { trees: treeRecords.length, hedges: hedgePolys.length, bySpecies: bySp };
    },
  };
}