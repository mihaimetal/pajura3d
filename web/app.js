// Pajura 3D — vizualizer three.js pentru cartierul Pajura (București).
// Date: web/scene.json (format din tasks/01-data.md). Fără build step, ES modules.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { SSAOPass } from 'three/addons/postprocessing/SSAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createTraffic } from './traffic.js';
import { createWalkMode } from './walk.js';
import { buildDetailedBuildings } from './detail.js';
import { buildBlockFacades, isBlockOfFlats } from './facades.js';
import { createSurfaces } from './textures.js';
import { createFlyCamera } from './flycam.js';
import { createAudio } from './audio.js';
import { createAnnouncer } from './tts.js';

window.__pajBooted = true;

// ------------------------------------------------------------------ dom

const $ = (id) => document.getElementById(id);
const sceneEl = $('scene');
const loadingEl = $('loading');
const loadTextEl = $('loadText');
const progressBarEl = $('progressBar');
const errorEl = $('loadError');
const errorMsgEl = $('loadErrorMsg');
const infoCard = $('infoCard');
const infoTitle = $('infoTitle');
const infoSub = $('infoSub');
const infoRows = $('infoRows');
const searchInput = $('searchInput');
const suggestEl = $('suggest');
const helpBtn = $('helpBtn');
const helpPanel = $('helpPanel');
const statsChip = $('statsChip');

// ------------------------------------------------------------------ stare

let sceneData = null;
let renderer, scene, camera, controls, canvasEl;
let railMesh = null;
let groundMesh = null;       // plane-ul de sol, pentru coordonatele de la hover
let compassRoseEl = null;    // rozeta busolei (rotită după azimutul camerei)
let coordLabelEl = null;     // eticheta cu lat/lon lângă cursor (doar mouse)
let surfaceMeshes = [];       // mesh-uri cu material zi/noapte comutabil {mesh, role}
let roadYArr = [];            // cota benzii de rulare, după indexul din scene.json
// Cota de bază a benzii de rulare și pasul vertical pe drum (drumurile se
// suprapun după rang, cele mai late dedesupt). Pasul e mic (0,5 mm) ca la
// intersecțiile dintre străzi să nu apară praguri între benzi.
const ROAD_BASE_Y = 0.35;
const ROAD_Y_STEP = 0.0005;
let detail = null;            // modulul de clădiri detaliate {group, pick, dispose}
let detailMeshes = [];        // mesh-urile din detail.group, în pickables
let facades = null;           // modulul de fațade de blocuri {group, pick, dispose}
let facadeMeshes = [];        // mesh-urile din facades.group, în pickables
let nightMode = false;        // mod zi/noapte (comutatorul „Noapte")
let hemiLight = null, sunLight = null, fillLight = null;
let surfaces = null;          // texturi/materiale procedurale (textures.js)
let composer = null, ssaoPass = null, usePost = false;
// SSAO adaptiv: după ce am randat destule cadre ca să nu păcălim shader-
// compilation/stutter-ul de load, dacă media pe fereastra de probe e sub ~54 fps,
// coborâm post-procesarea (SSAO doar când e „afordable", pe orice GPU).
let perfN = 0, perfLast = 0, perfWin = [], perfChecked = false;
let envDay = null, envNight = null;
let traffic = null;          // street life module (mașini, pietoni, troleibuze…)
let trafficOn = true;        // vizibilitatea traficul (traffic.js pornește vizibil)
let walk = null;             // mod pieton: avatar third-person (walk.js), null până la construirea scenei
let walkActive = false;      // mod pieton activ (camera fly e dezactivată între timp)
const audio = createAudio(); // sunet procedural (audio.js) — contextul pornește la primul gest
const announcer = createAnnouncer(); // anunțuri TTS la urcarea în troleibuz (tts.js)
let shadowLastAt = 0;        // performance.now() al ultimei cereri de redesenare a mapei de umbre
let boundaryMat = null;    // LineMaterial al conturului (rezoluția se ține de mărimea canvasului)
let pickables = [];
let bldRanges = [];        // index clădire -> [{mesh, start, count}] (segmente pt. highlight)
let bldBaseColors = null;  // Map mesh -> copie a culorilor de bază (pt. highlight)
let bldFootprints = [];    // m² / clădire
let areaFootprints = [];   // m² / zonă
let world = { minX: -1200, maxX: 1200, minZ: -1200, maxZ: 1200 };

let hoverPick = null;      // { kind, idx } — hover mouse
let selected = null;       // { kind, idx } — fixat (tap / căutare)
let dragging = false;
let flight = null;         // zbor spre rezultatul căutării
let hlBld = null;          // clădirea evidențiată acum

const clock = new THREE.Clock();
let pointerDirty = false;
let lastPickAt = 0;
const pointerPx = { x: 0, y: 0 };
let downInfo = null;
// vectori temporari refolosiți (vederi, zbor, umbre) — nu aloca în buclă
const _lookTmp = new THREE.Vector3();
const _flyDir = new THREE.Vector3();
const _focusPt = new THREE.Vector3();

// ------------------------------------------------------------------ palete

const BOUNDARY_COLOR = '#c6574a';
const HL_COLOR = new THREE.Color('#ffc93c');

// [culoare, lățime în m]
const RAIL_STYLE = {
  rail: ['#5f6e77', 1.8],
  tram: ['#8a97a0', 1.5],
  subway: ['#46586a', 1.2],
  light_rail: ['#6d7c85', 1.6],
  narrow_gauge: ['#6d7c85', 1.4],
  siding: ['#77858d', 1.4],
};

// ------------------------------------------------------------------ etichete RO

const BLD_TYPE_RO = {
  yes: 'Clădire',
  apartments: 'Bloc de locuințe',
  residential: 'Locuințe',
  house: 'Casă',
  detached: 'Casă individuală',
  semidetached_house: 'Casă în pereche',
  terrace: 'Bloc în linie',
  garage: 'Garaș',
  garages: 'Garaș',
  shed: 'Anexă',
  roof: 'Acoperiș',
  kiosk: 'Kiosk',
  hut: 'Colibă',
  church: 'Biserică',
  chapel: 'Capelă',
  cathedral: 'Catedrală',
  school: 'Școală',
  university: 'Facultate',
  kindergarten: 'Grădiniță',
  hospital: 'Spital',
  commercial: 'Clădire comercială',
  retail: 'Comerț',
  office: 'Birouri',
  industrial: 'Clădire industrială',
  warehouse: 'Depozit',
  service: 'Clădire de servicii',
  train_station: 'Gară',
  parking: 'Parcare',
  greenhouse: 'Sere',
  construction: 'Clădire în construcții',
};

const ROAD_KIND_RO = {
  motorway: 'Autostradă',
  trunk: 'Drum național',
  primary: 'Șosea principală',
  secondary: 'Șosea secundară',
  tertiary: 'Stradă principală',
  unclassified: 'Stradă locală',
  residential: 'Stradă rezidențială',
  living_street: 'Stradă rezidențială',
  pedestrian: 'Zonă pietonală',
  service: 'Cale de deservire',
  construction: 'Drum în construcții',
  footway: 'Trotuar',
  path: 'Cale de pietoni',
  cycleway: 'Cale pentru biciclete',
  steps: 'Scări',
};

const AREA_CAT_RO = {
  park: 'Zonă verde',
  wood: 'Pădure',
  pitch: 'Teren sportiv',
  water: 'Apă',
  parking: 'Parcare',
  school: 'Școală',
  industrial: 'Zonă industrială',
  commercial: 'Zonă comercială',
  residential: 'Cartier rezidențial',
  pedestrian: 'Zonă pietonală',
  platform: 'Peron',
};

const RAIL_KIND_RO = {
  rail: 'Cale ferată',
  tram: 'Linie de tramvai',
  subway: 'Linie de metrou',
  light_rail: 'Cale ferată rapidă',
  narrow_gauge: 'Cale ferată îngustă',
  siding: 'Caie de ramificație',
};

const SG_KIND_LABEL = { building: 'Clădire', road: 'Stradă', area: 'Zonă' };

function bldTypeLabel(t) {
  if (BLD_TYPE_RO[t]) return BLD_TYPE_RO[t];
  if (!t) return 'Clădire';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function roadKindLabel(kind) {
  if (ROAD_KIND_RO[kind]) return ROAD_KIND_RO[kind];
  if (kind && kind.endsWith('_link') && ROAD_KIND_RO[kind.slice(0, -5)]) {
    return ROAD_KIND_RO[kind.slice(0, -5)] + ' (legătură)';
  }
  return kind ? 'Drum (' + kind + ')' : 'Drum';
}

function areaCatLabel(cat) {
  return AREA_CAT_RO[cat] || (cat ? cat.charAt(0).toUpperCase() + cat.slice(1) : 'Zonă');
}

function railKindLabel(kind) {
  return RAIL_KIND_RO[kind] || 'Cale ferată';
}



// ------------------------------------------------------------------ utilitare

function normText(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function signedArea(ring) {
  let s = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s / 2;
}

function ringBBox(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of ring) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  return { minX, minY, maxX, maxY };
}

function pathLength(pts) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) {
    l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return l;
}

function footprintArea(b) {
  let a = Math.abs(signedArea(b.ring || []));
  for (const h of (b.holes || [])) a -= Math.abs(signedArea(h));
  return Math.max(a, 0);
}

function hash01(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function fmtNum(v) {
  return Number(v).toLocaleString('ro-RO');
}

function fmtM(v) {
  const r = Math.round(v * 10) / 10;
  const s = Number.isInteger(r) ? String(r) : r.toFixed(1).replace('.', ',');
  return s + ' m';
}

function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many);
}

// Cedează controlul buclei de evenimente fără să depindă de cadre de animație:
// requestAnimationFrame e oprit în taburile din fundal și în Chrome headless,
// care ar bloca construcția scenei. MessageChannel nu e limitat în fundal.
function yieldStep() {
  return new Promise((resolve) => {
    if (typeof MessageChannel !== 'undefined') {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(null);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function setProgress(p, text) {
  progressBarEl.style.width = Math.round(p * 100) + '%';
  if (text) loadTextEl.textContent = text;
}

function showError(msg) {
  loadingEl.hidden = true;
  errorMsgEl.textContent = msg;
  errorEl.hidden = false;
}

// ------------------------------------------------------------------ geometrie

// Ring de puncte [x,y] (x est, y nord) -> THREE.Shape în planul XY.
function ringShape(ring) {
  const s = new THREE.Shape();
  s.moveTo(ring[0][0], ring[0][1]);
  for (let i = 1; i < ring.length; i++) s.lineTo(ring[i][0], ring[i][1]);
  return s;
}

// Bandă plană (străzi, căi ferate, contur) de-a lungul unei polilinii.
// coords date: x est, y nord -> world: X = x, Z = -y (nordul e -Z).
// uvMode (opțional): 'width' -> u = metri de-a lungul, v = 0..1 pe lățimea
// full a benzii (marcaje relative la lățime); 'metric' -> u, v în metri;
// omis -> fără atribut uv (culori pe vârfuri, fără textură).
function buildRibbon(pts, width, y, color, attrName, attrValue, uvMode) {
  const n = pts.length;
  if (n < 2 || !(width > 0)) return null;
  const hw = width / 2;
  const wantUV = uvMode === 'width' || uvMode === 'metric';
  const dirs = new Array(n);
  for (let i = 0; i < n; i++) {
    let dx, dy;
    if (i === 0) { dx = pts[1][0] - pts[0][0]; dy = pts[1][1] - pts[0][1]; }
    else if (i === n - 1) { dx = pts[i][0] - pts[i - 1][0]; dy = pts[i][1] - pts[i - 1][1]; }
    else { dx = pts[i + 1][0] - pts[i - 1][0]; dy = pts[i + 1][1] - pts[i - 1][1]; }
    let len = Math.hypot(dx, dy);
    if (len < 1e-9) {
      const prev = dirs[i - 1] || [1, 0];
      dx = prev[0]; dy = prev[1];
    } else {
      dx /= len; dy /= len;
    }
    dirs[i] = [dx, dy];
  }
  const vc = n * 2;
  const pos = new Float32Array(vc * 3);
  const nor = new Float32Array(vc * 3);
  const col = new Float32Array(vc * 3);
  const uvs = wantUV ? new Float32Array(vc * 2) : null;
  const c = new THREE.Color(color);
  let along = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) along += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    const x = pts[i][0], yy = pts[i][1];
    const dx = dirs[i][0], dy = dirs[i][1];
    for (let s = 0; s < 2; s++) {
      const side = s === 0 ? 1 : -1;
      const vi = (i * 2 + s) * 3;
      pos[vi] = x - dy * hw * side;
      pos[vi + 1] = y;
      pos[vi + 2] = -(yy + dx * hw * side);
      nor[vi + 1] = 1;
      col[vi] = c.r; col[vi + 1] = c.g; col[vi + 2] = c.b;
      if (wantUV) {
        const ui = (i * 2 + s) * 2;
        uvs[ui] = along;
        uvs[ui + 1] = uvMode === 'width' ? (side > 0 ? 1 : 0) : (side * hw + hw);
      }
    }
  }
  const idx = new Uint32Array((n - 1) * 6);
  for (let i = 0; i < n - 1; i++) {
    const l0 = i * 2, r0 = i * 2 + 1, l1 = i * 2 + 2, r1 = i * 2 + 3;
    const o = i * 6;
    idx[o] = l0; idx[o + 1] = r0; idx[o + 2] = r1;
    idx[o + 3] = l0; idx[o + 4] = r1; idx[o + 5] = l1;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (uvs) g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  if (attrName) {
    const a = new Float32Array(vc).fill(attrValue);
    g.setAttribute(attrName, new THREE.BufferAttribute(a, 1));
  }
  g.computeBoundingSphere();
  return g;
}

function paintGeometryColor(g, color) {
  const cnt = g.attributes.position.count;
  const col = new Float32Array(cnt * 3);
  for (let v = 0; v < cnt; v++) {
    col[v * 3] = color.r; col[v * 3 + 1] = color.g; col[v * 3 + 2] = color.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

function addVertIndex(g, name, value) {
  const cnt = g.attributes.position.count;
  g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(cnt).fill(value), 1));
}

// ------------------------------------------------------------------ construcția scenei

// Direction (normalizată) spre soare: după-amiază pe un cer senin, soarele e
// sud-vest, la ~45° — umbra cade spre nord-est, cam de lungimea clădirilor.
const SUN_DIR = new THREE.Vector3(-0.55, 0.78, 0.42).normalize();
const MOON_DIR = new THREE.Vector3(0.48, 0.72, -0.5).normalize();

function setupThree() {
  scene = new THREE.Scene();
  // ceată „aerial perspective": banda din vârful ecranului e la ~2.5-3.7 km în
  // overview, deci near/far trebuie să înceapă devreme ca bruma să fie vizibilă
  scene.fog = new THREE.Fog('#d7e3ee', 600, 6000);

  // near mic (0,5 m): la vederea de stradă (~2,5 m) obiectele din prim-plan
  // (pavele, coloane, mașini) nu se mai taie; far 12000 rămâne pentru brumă.
  camera = new THREE.PerspectiveCamera(55, 1, 0.5, 12000);

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  // autoUpdate=false: mapa de umbre 2048² nu mai e redesenată în fiecare cadru
  // (chiar și cu soare nemișcat). updateSunShadow() cere needsUpdate când se
  // schimbă soarele/fracțiunea, iar cât timp traficul se mișcă la ~0,25 s.
  renderer.shadowMap.autoUpdate = false;
  canvasEl = renderer.domElement;
  sceneEl.appendChild(canvasEl);

  // suprafețe procedurale (iarbă, asfalt, paving, parcare…) + cer
  surfaces = createSurfaces(THREE, {
    anisotropy: renderer.capabilities.getMaxAnisotropy(),
  });
  scene.background = surfaces.skyDay;
  scene.backgroundIntensity = 1.0;

  // env map pentru reflexii (sticlă, caroserii): PMREM din gradientul de cer
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  envDay = pmrem.fromEquirectangular(surfaces.skyDay).texture;
  envNight = pmrem.fromEquirectangular(surfaces.skyNight).texture;
  pmrem.dispose();
  scene.environment = envDay;
  scene.environmentIntensity = 0.6;

  hemiLight = new THREE.HemisphereLight('#cfe4f7', '#8d9a72', 0.62);
  scene.add(hemiLight);
  sunLight = new THREE.DirectionalLight('#fff1d6', 3.1);
  sunLight.position.copy(SUN_DIR).multiplyScalar(1500);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.bias = -0.0002;
  sunLight.shadow.normalBias = 0.6;
  sunLight.shadow.blurSamples = 8;
  sunLight.shadow.radius = 2;
  scene.add(sunLight);
  scene.add(sunLight.target);
  fillLight = new THREE.DirectionalLight('#dfe9f4', 0.22);
  fillLight.position.set(700, 500, -900);
  scene.add(fillLight);

  // SSAO doar pe dispozitive care nu sunt telefon/low-end; #nossao forțează off.
  // GL software (SwiftShader/llvmpipe) e tratat ca low-end: lanțul de post-
  // procesare (țintă fullscreen + SSAA intern) asfixiază rasterizoarele software.
  const hashStr = location.hash || '';
  const uaMobile = /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent);
  const smallTouch = navigator.maxTouchPoints > 2 &&
    Math.min(screen.width || 1e9, screen.height || 1e9) < 820;
  let softGL = false;
  try {
    const gl2 = renderer.getContext();
    const dbg = gl2.getExtension('WEBGL_debug_renderer_info');
    const rname = String((dbg ? gl2.getParameter(dbg.UNMASKED_RENDERER_WEBGL)
      : gl2.getParameter(gl2.RENDERER)) || '');
    softGL = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(rname);
  } catch (e) { /* nedetectabil -> păstrăm SSAO conform celorlalte reguli */ }
  // Tipul mapei de umbre: VSM doar pe GL software (SwiftShader/llvmpipe), unde
  // mapele PCF eșuează pentru că mostrează depth-texture; VSM codifică adâncimea
  // într-o textură de culoare și funcționează peste tot. Pe GPU-uri reale și
  // telefoane (fără suport garantat de linear-filtering la float/half-float
  // targets) rămâne PCFSoft, ca să nu apară umbri rupte sau intermitente.
  renderer.shadowMap.type = softGL
    ? THREE.VSMShadowMap
    : THREE.PCFSoftShadowMap;
  usePost = !uaMobile && !smallTouch && !softGL && !hashStr.includes('nossao');
  console.log('[paj] SSAO', usePost ? 'on' : 'off',
    uaMobile ? '(mobile)' : smallTouch ? '(touch-small)' : softGL ? '(software GL)' : hashStr.includes('nossao') ? '(#nossao)' : '');
  if (usePost) {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    ssaoPass = new SSAOPass(scene, camera, 1, 1);
    // kernelRadius în metri; min/maxDistance normalizate pe [near, far]
    // (near=0.5, far=12000 -> 1 m ≈ 8.3e-5)
    ssaoPass.kernelRadius = 1.6;
    ssaoPass.minDistance = 0.00002;
    ssaoPass.maxDistance = 0.0004;
    // SSAOPass renders its normal/depth pre-pass with MeshNormalMaterial,
    // which defaults to FrontSide. Facades, ground and roads are DoubleSide
    // zero-thickness planes, so from inside a building (or below ground)
    // the wall was culled in the pre-pass and the depth behind it — trees,
    // fences, other buildings — leaked into SSAO as ghost outlines and
    // diagonal bands on the wall. DoubleSide makes the pre-pass write the
    // wall's own depth/normals from both faces.
    ssaoPass.normalMaterial.side = THREE.DoubleSide;
    // People are scaled/animated in the vertex shader via per-instance
    // aScale (children 0.68, adults 0.90-1.13). The SSAO pre-pass renders
    // with scene.overrideMaterial, so it bypasses personMat's walk
    // injection and saw every person at unscaled (adult) size, producing
    // an adult-sized SSAO ghost outline / black rays around children.
    // Apply the scale here (gated on aScale, which is unbound/0 on all
    // non-person geometry, so other objects are untouched). Swing/bob
    // are intentionally not reproduced: scale is what sizes the ghost.
    ssaoPass.normalMaterial.onBeforeCompile = (shader) => {
      shader.vertexShader = 'attribute float aScale;\n' +
        shader.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\nif (aScale > 0.01) transformed *= aScale;');
    };
    ssaoPass.normalMaterial.customProgramCacheKey = () => 'paj-ssao-person-scale-v1';
    composer.addPass(ssaoPass);
    composer.addPass(new OutputPass());
  }

  // cameră liberă „ca în Unreal Engine" (flycam.js): privirea se rotește în
  // loc (drag stânga), WASD + Q/E zboară în direcția privirii, rotița împinge
  // înainte/înapoi. Fără punct fix de lookAt. Limitele de zbor se setează
  // după computeWorldBounds() (setBounds).
  controls = createFlyCamera(THREE, camera, canvasEl, {
    minY: 1.2,
    maxY: 3000,
    onInput: () => { flight = null; }, // orice input oprime zborul căutare
  });

  resize();
  new ResizeObserver(resize).observe(sceneEl);
  window.addEventListener('resize', resize);
}

function resize() {
  if (!renderer) return;
  const w = sceneEl.clientWidth || window.innerWidth;
  const h = sceneEl.clientHeight || window.innerHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (composer) composer.setSize(w, h);
  if (boundaryMat) boundaryMat.resolution.set(w, h);
  if (traffic && traffic.setResolution) traffic.setResolution(w, h);
}

function computeWorldBounds() {
  const bb = sceneData.stats && sceneData.stats.bbox;
  if (bb && bb.length === 4) {
    world = { minX: bb[0], maxX: bb[2], minZ: -bb[3], maxZ: -bb[1] };
  } else if (sceneData.boundary && sceneData.boundary.length >= 3) {
    const r = ringBBox(sceneData.boundary);
    world = { minX: r.minX, maxX: r.maxX, minZ: -r.maxY, maxZ: -r.minY };
  }
}

// Înregistrează un mesh cu material zi/noapte comutabil (applyNight).
function addSurfaceMesh(mesh, role) {
  mesh.userData.surfaceRole = role;
  surfaceMeshes.push(mesh);
  const pair = surfaces.mats[role];
  mesh.material = nightMode ? pair.night : pair.day;
  scene.add(mesh);
  return mesh;
}

function addGroundAndDistrict() {
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(16000, 16000));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.05;
  ground.receiveShadow = true;
  groundMesh = ground;
  addSurfaceMesh(ground, 'ground');

  const bnd = sceneData.boundary;
  if (bnd && bnd.length >= 3) {
    const g = new THREE.ShapeGeometry(ringShape(bnd));
    g.deleteAttribute('uv');
    g.rotateX(-Math.PI / 2);
    // uv plan metric (metri) pentru textura procedurală de iarbă
    const pos = g.attributes.position;
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uv[i * 2] = pos.getX(i);
      uv[i * 2 + 1] = pos.getZ(i);
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const m = new THREE.Mesh(g);
    m.receiveShadow = true;
    addSurfaceMesh(m, 'district');
  }
}

// Eșantioane de-a lungul drumurilor (world XZ, la ~6 m) — detail.js le folosește
// ca să decidă ce fronturi de pavilion/comerț stau cu fața la stradă (canopy,
// coloane, table cu nume magazin). Calculat o singură dată.
let _roadPts = null;
function roadWorldSamples() {
  if (_roadPts) return _roadPts;
  const pts = [];
  for (const r of (sceneData.roads || [])) {
    const rp = r.pts || [];
    let carry = 0;
    for (let i = 1; i < rp.length; i++) {
      const ax = rp[i - 1][0], ay = rp[i - 1][1];
      const dx = rp[i][0] - ax, dy = rp[i][1] - ay;
      const L = Math.hypot(dx, dy);
      if (L < 1e-9) continue;
      let t = carry;
      while (t <= L) { pts.push(ax + dx * t / L, -(ay + dy * t / L)); t += 6; }
      carry = t - L;
    }
  }
  _roadPts = pts;
  return pts;
}

// Clădirile detaliate (modulul detail.js): zidărie, acoperișuri, ferestre,
// balcoane; la noapte ferestrele aprinse (opts.night). Se reconstruiesc la
// comutarea zi/noapte, ca bucket-urile să aibă materialele de ferestre aprinse.
async function addBuildings() {
  const list = sceneData.buildings || [];
  bldFootprints = new Array(list.length).fill(0);
  for (let i = 0; i < list.length; i++) bldFootprints[i] = footprintArea(list[i]);

  if (detail) {
    for (const m of detailMeshes) {
      const pi = pickables.indexOf(m);
      if (pi >= 0) pickables.splice(pi, 1);
    }
    detailMeshes = [];
    scene.remove(detail.group);
    detail.dispose();
    detail = null;
  }
  if (facades) {
    for (const m of facadeMeshes) {
      const fi = pickables.indexOf(m);
      if (fi >= 0) pickables.splice(fi, 1);
    }
    facadeMeshes = [];
    scene.remove(facades.group);
    facades.dispose();
    facades = null;
  }

  // blocurile de locuințe se desenează cu fațadele din facades.js; detail.js le
  // sară (opts.skip), ca cele două module să nu se suprapună pe aceiași pereți
  detail = buildDetailedBuildings(THREE, list, {
    night: nightMode, skip: isBlockOfFlats,
    pois: sceneData.pois || [], roadPts: roadWorldSamples(),
  });
  scene.add(detail.group);
  for (const m of detail.group.children) {
    m.userData.isDetail = true;
    // sticlă (bld-glass): ferestrele lipite de pereți nu trebuie să arunce
    // umbră pe acești pereți; skip-ul economisește și din randarea mapei
    m.castShadow = m.name !== 'bld-glass';
    m.receiveShadow = true;
    detailMeshes.push(m);
    pickables.push(m);
  }

  // fațadele primesc array-ul COMPLET (indexurile rămân aliniate cu list, ca
  // la detail.js); mesh-urile lor intră în pickables pentru click/hover
  facades = buildBlockFacades(THREE, list, { night: nightMode });
  scene.add(facades.group);
  for (const m of facades.group.children) {
    if (!m.isMesh) continue;
    m.userData.isFacade = true;
    m.castShadow = true;
    m.receiveShadow = true;
    facadeMeshes.push(m);
    pickables.push(m);
  }
  computeBldRanges();
  // mesh-urile noi nu au culorile de highlight încă apply-uiate
  hlBld = null;
  // reconstrucția (la pornire și la comutatorul Noapte) schimbă aruncătorii
  // de umbră: cere un redraw al mapei (autoUpdate=false)
  if (renderer) renderer.shadowMap.needsUpdate = true;
}

// Segmentele de vârfuri (pe mesh-urile detaliate) care aparțin fiecărei
// clădiri, + o copie a culorilor de bază, pentru highlight pe vârfuri.
function computeBldRanges() {
  bldRanges = [];
  bldBaseColors = new Map();
  if (!detail) return;
  for (const m of detailMeshes) {
    const attr = m.geometry.attributes.aBuilding;
    if (!attr || !m.geometry.attributes.color) continue;
    // materialele fără vertexColors (bld-glass, bld-lit, tablele) nu se văd
    // highlight-ul pe vârfuri: le sărim ca să nu copiescul culorilor și ca să
    // nu redesenăm buffer-e de culori pe GPU fără folos
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    if (!mat || !mat.vertexColors) continue;
    bldBaseColors.set(m, m.geometry.attributes.color.array.slice());
    const arr = attr.array;
    const n = attr.count;
    let i = 0;
    while (i < n) {
      const b = arr[i];
      let j = i + 1;
      while (j < n && arr[j] === b) j++;
      if (b >= 0) {
        (bldRanges[b] || (bldRanges[b] = [])).push({ mesh: m, start: i, count: j - i });
      }
      i = j;
    }
  }
}

// Familia de material pentru un fel de drum: major (marcaje), minor,
// paving (trotuare) sau service (deservire/construcții).
function roadFamily(kind) {
  const k = (kind || '').replace(/_link$/, '');
  if (k === 'motorway' || k === 'trunk' || k === 'primary' || k === 'secondary' || k === 'tertiary') return 'major';
  if (k === 'residential' || k === 'living_street' || k === 'unclassified' || k === 'cycleway') return 'minor';
  if (k === 'footway' || k === 'path' || k === 'pedestrian' || k === 'steps') return 'paving';
  return 'service';
}

const ROAD_FAMILY_ROLE = {
  major: 'roadMajor', minor: 'roadMinor', paving: 'roadPaving', service: 'roadService',
};
// modul uv: marcajele de pe drumurile mari/minori sunt relative la lățime
// (v 0..1 pe lățimea full), paving-ul folosește dale metric patrate
const ROAD_FAMILY_UV = { major: 'width', minor: 'width', service: 'width', paving: 'metric' };

function addRoads() {
  const roads = sceneData.roads || [];
  if (!roads.length) return;
  // Străzile mai late/mai lungi se desenează deasupra, ca la intersecții.
  const order = roads
    .map((r, i) => ({ i, r, w: r.w || 4, len: pathLength(r.pts || []) }))
    .sort((a, b) => b.w - a.w || b.len - a.len);
  const byFamily = { major: [], minor: [], paving: [], service: [] };
  order.forEach((o, rank) => {
    if (!o.r.pts || o.r.pts.length < 2) return;
    let fam = roadFamily(o.r.kind);
    // benzile înguste (sub 7 m) nu primesc marcaj central întrerupt — ca la
    // străzile rezidențiale — indiferent de felul înregistrat (tertiary)
    if (fam === 'major' && (o.w || 4) < 7) fam = 'minor';
    // variație fină de ton pe drum (culoarea o poartă textura, nu vertex-ul)
    const tone = 0.92 + 0.08 * hash01(String(o.i));
    const col = new THREE.Color().setScalar(tone);
    const y = ROAD_BASE_Y + rank * ROAD_Y_STEP;
    roadYArr[o.i] = y; // addStopPads are nevoie de cota benzii drumului
    const g = buildRibbon(o.r.pts, Math.max(o.w || 4, 0.8), y,
      col, 'aRoad', o.i, ROAD_FAMILY_UV[fam]);
    if (g) byFamily[fam].push(g);
  });
  for (const fam of Object.keys(byFamily)) {
    const geoms = byFamily[fam];
    if (!geoms.length) continue;
    const merged = mergeGeometries(geoms, false);
    for (const g of geoms) g.dispose();
    const mesh = new THREE.Mesh(merged);
    mesh.name = 'roads-' + fam;
    mesh.userData.surface = 'road';
    mesh.receiveShadow = true;
    addSurfaceMesh(mesh, ROAD_FAMILY_ROLE[fam]);
    pickables.push(mesh);
  }
}

function addRails() {
  const rails = sceneData.rails || [];
  if (!rails.length) return;
  const roadTop = ROAD_BASE_Y + (sceneData.roads || []).length * ROAD_Y_STEP;
  const geoms = [];
  rails.forEach((r, i) => {
    if (!r.pts || r.pts.length < 2) return;
    const st = RAIL_STYLE[r.kind] || ['#6b7a83', 1.4];
    const g = buildRibbon(r.pts, st[1], roadTop + 0.08 + i * 0.002, st[0], 'aRail', i);
    if (g) geoms.push(g);
  });
  if (!geoms.length) return;
  const merged = mergeGeometries(geoms, false);
  for (const g of geoms) g.dispose();
  railMesh = new THREE.Mesh(merged);
  railMesh.name = 'rails';
  railMesh.userData.surface = 'rail';
  railMesh.receiveShadow = true;
  addSurfaceMesh(railMesh, 'rail');
  pickables.push(railMesh);
}

// Familia de material pentru o categorie de zonă + nuanta pe vârfuri care
// o deosebește în familie (iarbă de pădure vs. teren sport etc.).
function areaFamily(cat) {
  if (cat === 'park' || cat === 'wood' || cat === 'pitch') return 'grass';
  if (cat === 'parking') return 'parking';
  if (cat === 'water') return 'water';
  return 'concrete';
}

const AREA_FAMILY_ROLE = {
  grass: 'areaGrass', parking: 'areaParking', concrete: 'areaConcrete', water: 'areaWater',
};

// nuanță pe vârfuri (înmulțește textura) pentru diferențe fine în familie
const AREA_TINT = {
  park: '#ffffff', wood: '#b9caa4', pitch: '#f4fbe8',
  industrial: '#ffffff', commercial: '#f6efe4', residential: '#f3ecdd',
  school: '#f1e8d0', platform: '#e9e9e9', pedestrian: '#f0e7ef',
};

function addAreas() {
  const areas = sceneData.areas || [];
  areaFootprints = new Array(areas.length).fill(0);
  const byFamily = { grass: [], parking: [], concrete: [], water: [] };
  areas.forEach((a, i) => {
    if (!a.ring || a.ring.length < 3) return;
    const g = new THREE.ShapeGeometry(ringShape(a.ring));
    g.deleteAttribute('uv');
    g.rotateX(-Math.PI / 2);
    // Whole band stays >= ~0.25 m below ROAD_BASE_Y (0.35): with the old
    // 0.002 m step the last area sat only 6 cm under the first street and
    // grass won depth ties against the asphalt. Order is preserved (biggest
    // areas first = lowest), so smaller detailed areas still sit on top.
    g.translate(0, 0.05 + i * 0.00025, 0);
    // uv plan metric (metri); tile-ul e în repeat-ul texturii pe familie
    const pos = g.attributes.position;
    const uv = new Float32Array(pos.count * 2);
    for (let v = 0; v < pos.count; v++) {
      uv[v * 2] = pos.getX(v);
      uv[v * 2 + 1] = pos.getZ(v);
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const tint = new THREE.Color(AREA_TINT[a.cat] || '#ffffff')
      .multiplyScalar(0.97 + 0.05 * hash01(String(a.id == null ? i : a.id)));
    paintGeometryColor(g, tint);
    addVertIndex(g, 'aArea', i);
    areaFootprints[i] = Math.abs(signedArea(a.ring));
    byFamily[areaFamily(a.cat)].push(g);
  });
  for (const fam of Object.keys(byFamily)) {
    const geoms = byFamily[fam];
    if (!geoms.length) continue;
    const merged = mergeGeometries(geoms, false);
    for (const g of geoms) g.dispose();
    const mesh = new THREE.Mesh(merged);
    mesh.name = 'areas-' + fam;
    mesh.userData.surface = 'area';
    mesh.receiveShadow = true;
    addSurfaceMesh(mesh, AREA_FAMILY_ROLE[fam]);
    pickables.push(mesh);
  }
}

// Pavelele (pete de asfalt închis) de la stațiile de transport: câte un
// dreptunghi lung de-a lungul drumului, lângă fiecare stop, puțin deasupra
// benzii de rulare și a trotuarului. Materiale zi/noapte din textures.js.
function addStopPads() {
  const stops = (sceneData.stops || []).filter((s) => s && s.p && s.p.length === 2);
  if (!stops.length) return;
  const roads = sceneData.roads || [];
  const geoms = [];
  for (const s of stops) {
    // direcția + cota segmentului de drum cel mai apropiat de stop
    let best = null, bestD = Infinity, bestY = 0.35;
    for (let ri = 0; ri < roads.length; ri++) {
      const pts = roads[ri].pts || [];
      for (let i = 1; i < pts.length; i++) {
        const ax = pts[i - 1][0], ay = pts[i - 1][1];
        const dx = pts[i][0] - ax, dy = pts[i][1] - ay;
        const L2 = dx * dx + dy * dy;
        let t = L2 > 1e-12 ? ((s.p[0] - ax) * dx + (s.p[1] - ay) * dy) / L2 : 0;
        t = Math.max(0, Math.min(1, t));
        const qx = ax + dx * t - s.p[0], qy = ay + dy * t - s.p[1];
        const d2 = qx * qx + qy * qy;
        if (d2 < bestD) {
          bestD = d2;
          const L = Math.sqrt(L2) || 1;
          best = [dx / L, dy / L];
          bestY = roadYArr[ri] != null ? roadYArr[ri] : 0.35;
        }
      }
    }
    if (!best || bestD > 40 * 40) continue; // stopul nu e pe o stradă cunoscută
    // dreptunghi 14 m × 3.2 m în planul XZ, orientat după drum (world: X=x, Z=-y)
    const L = 14, W = 3.2;
    const hx = best[0] * L / 2, hz = -best[1] * L / 2;   // semi-lungime pe direcția drumului
    const px = -hz * (W / L), pz = hx * (W / L);         // semi-lățime, perpendicular
    // ușor deasupra benzii de rulare (evită z-fighting fără prag vizibil)
    const cx = s.p[0], cz = -s.p[1], cy = bestY + 0.09;
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array([
      cx - hx - px, cy, cz - hz - pz,
      cx + hx - px, cy, cz + hz - pz,
      cx + hx + px, cy, cz + hz + pz,
      cx - hx + px, cy, cz - hz + pz,
    ]);
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(
      new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    // uv metric (metri), tile-ul e în repeat-ul texturii
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
      0, 0, L, 0, L, W, 0, W,
    ]), 2));
    // încununarea inversă (0,2,1 / 0,3,2) ca fața frontală să privească în sus:
    // materialul e DoubleSide, iar cu fața în jos pavelele se randau negru
    g.setIndex([0, 2, 1, 0, 3, 2]);
    geoms.push(g);
  }
  if (!geoms.length) return;
  const merged = mergeGeometries(geoms, false);
  for (const g of geoms) g.dispose();
  const mesh = new THREE.Mesh(merged);
  mesh.name = 'stop-pads';
  mesh.receiveShadow = true;
  // culoarea (teracota uzată) e în textură/material din textures.js
  addSurfaceMesh(mesh, 'stopPad');
}

// Conturul cartierului ca linie „fat" (Line2), cu lățime în pixeli: rămâne
// lizibilă la orice zoom și pe orice lățime de ecran (spre deosebire de o bandă
// îngustă în metri, pe care un contur de 1.6 km o face invizibil la zoom).
function addBoundary() {
  const bnd = sceneData.boundary;
  if (!bnd || bnd.length < 3) return;
  const roadTop = ROAD_BASE_Y + (sceneData.roads || []).length * ROAD_Y_STEP;
  const y = roadTop + 0.08 + (sceneData.rails || []).length * 0.002 + 0.1;
  const pos = [];
  for (const p of bnd.concat([bnd[0]])) pos.push(p[0], y, -p[1]);
  const g = new LineGeometry();
  g.setPositions(pos);
  boundaryMat = new LineMaterial({ color: new THREE.Color(BOUNDARY_COLOR), linewidth: 3.5 });
  boundaryMat.resolution.set(sceneEl.clientWidth || window.innerWidth, sceneEl.clientHeight || window.innerHeight);
  const line = new Line2(g, boundaryMat);
  line.name = 'boundary';
  line.frustumCulled = false;
  scene.add(line);
}

// ------------------------------------------------------------------ zi / noapte

// nuanță pentru contur în moda de noapte
const NIGHT_STYLE = {
  boundary: '#8a4038',
};

// Application of the day/night state to lights, sky/fog and surfaces.
// Buildings are rebuilt separately by addBuildings() (opts.night).
function applyNight() {
  if (nightMode) {
    hemiLight.color.set('#2c3a58');
    // warm-ish ground colour: vertical faces (facades, tree trunks) mix
    // sky+ground, so they pick up a faint street-glow tint
    hemiLight.groundColor.set('#2b2318');
    hemiLight.intensity = 0.65;
    // soarele devine lună: rece, slabă, din alta parte, fără umbre
    sunLight.color.set('#a9bcdf');
    sunLight.intensity = 0.5;
    sunLight.castShadow = false;
    // direcția luminii lunii (fără umbre, deci fără snapping de texeli)
    const f = viewFocus(_focusPt);
    sunLight.position.copy(MOON_DIR).multiplyScalar(1500).add(f);
    sunLight.target.position.copy(f);
    sunLight.target.updateMatrixWorld();
    fillLight.visible = false;
    scene.fog.color.set('#0c1119');
    scene.fog.near = 500;
    scene.fog.far = 4200;
    scene.background = surfaces.skyNight;
    scene.environment = envNight;
    scene.environmentIntensity = 0.55;
    renderer.toneMappingExposure = 1.0;
  } else {
    hemiLight.color.set('#cfe4f7');
    hemiLight.groundColor.set('#8d9a72');
    hemiLight.intensity = 0.62;
    sunLight.color.set('#fff1d6');
    sunLight.intensity = 3.1;
    sunLight.castShadow = true;
    fillLight.visible = true;
    scene.fog.color.set('#d7e3ee');
    scene.fog.near = 600;
    scene.fog.far = 6000;
    scene.background = surfaces.skyDay;
    scene.environment = envDay;
    scene.environmentIntensity = 0.6;
    renderer.toneMappingExposure = 1.0;
  }
  // suprafețele: materiale zi/noapte din textures.js
  for (const m of surfaceMeshes) {
    const pair = surfaces.mats[m.userData.surfaceRole];
    if (pair) m.material = nightMode ? pair.night : pair.day;
  }
  if (boundaryMat) boundaryMat.color.set(nightMode ? NIGHT_STYLE.boundary : BOUNDARY_COLOR);
  if (traffic && traffic.setNight) traffic.setNight(nightMode);
  const nightBtn = $('nightBtn');
  if (nightBtn) nightBtn.setAttribute('aria-pressed', String(nightMode));
}

// Umbra soarelă follow-ează privirea: camera ortografică acoperă un pătrat
// centrat pe punctul din fața camerei (viewFocus), cu lățimea adaptată la
// distanță. Punctul se snapped-ează în baza luminii (r/u perpendiculari pe
// direcția spre soare), ca mapa de umbre să alunece exact pe texeli când se
// mișcă camera — altfel umbra „alunecă" între texeli.
const _shadowF = new THREE.Vector3();
const _shadowR = new THREE.Vector3();
const _shadowU = new THREE.Vector3();
const _WORLD_UP = new THREE.Vector3(0, 1, 0);
// poziția soarelă din ultimul redesen al mapei de umbre; sentinelul (Inf)
// garantează un needsUpdate la primul cadru
const _shadowPrevPos = new THREE.Vector3(Infinity, Infinity, Infinity);

// Punctul urmărit de umbre: în mod pieton — avatarul; în camera liberă —
// punctul din fața camerei (flycam.focusPoint: solul privit sau o distanță
// fixă în față).
function viewFocus(out) {
  if (walkActive && walk) {
    const p = walk.getAvatarPos();
    return out.set(p.x, p.y + 1.2, p.z);
  }
  return controls.focusPoint(out);
}

function updateSunShadow() {
  if (!sunLight.castShadow) return;
  const t = viewFocus(_focusPt);
  const dist = camera.position.distanceTo(t);
  const span = THREE.MathUtils.clamp(dist * 1.2, 700, 5600);
  const texel = span / sunLight.shadow.mapSize.x;
  _shadowF.copy(SUN_DIR);
  _shadowR.crossVectors(_shadowF, _WORLD_UP).normalize();
  _shadowU.crossVectors(_shadowR, _shadowF);
  const a = t.dot(_shadowR), b = t.dot(_shadowU), cAx = t.dot(_shadowF);
  const sa = Math.round(a / texel) * texel;
  const sb = Math.round(b / texel) * texel;
  const tx = _shadowR.x * sa + _shadowU.x * sb + _shadowF.x * cAx;
  const ty = _shadowR.y * sa + _shadowU.y * sb + _shadowF.y * cAx;
  const tz = _shadowR.z * sa + _shadowU.z * sb + _shadowF.z * cAx;
  sunLight.position.set(tx + SUN_DIR.x * 1500, ty + SUN_DIR.y * 1500, tz + SUN_DIR.z * 1500);
  sunLight.target.position.set(tx, ty, tz);
  sunLight.target.updateMatrixWorld();
  const c = sunLight.shadow.camera;
  const half = span / 2;
  if (c.right !== half || c.left !== -half || c.near !== 1 || c.far !== 6000) {
    c.left = -half; c.right = half; c.top = half; c.bottom = -half;
    c.near = 1; c.far = 6000;
    c.updateProjectionMatrix();
    renderer.shadowMap.needsUpdate = true;
  }
  // autoUpdate=false: dacă soarele și fracțiunea nu se schimbă, mapa rămâne
  // valabilă; când se mișcă privirea, poziția nouă a soarelă (după snap-ul pe
  // texeli) cere redesenare doar dacă s-a schimbat efectiv
  if (_shadowPrevPos.distanceToSquared(sunLight.position) > 1e-8) {
    _shadowPrevPos.copy(sunLight.position);
    renderer.shadowMap.needsUpdate = true;
  }
}

// ------------------------------------------------------------------ highlight & info

function setBuildingHighlight(idx) {
  if (hlBld === idx) return;
  if (!bldRanges.length && !bldBaseColors) { hlBld = idx; return; }
  const touched = new Set();
  if (hlBld != null && bldRanges[hlBld]) {
    for (const seg of bldRanges[hlBld]) {
      const base = bldBaseColors.get(seg.mesh);
      if (!base) continue;
      const arr = seg.mesh.geometry.attributes.color.array;
      arr.set(base.subarray(seg.start * 3, (seg.start + seg.count) * 3), seg.start * 3);
      touched.add(seg.mesh);
    }
  }
  hlBld = idx;
  if (idx != null && bldRanges[idx]) {
    for (const seg of bldRanges[idx]) {
      const arr = seg.mesh.geometry.attributes.color.array;
      for (let v = seg.start * 3, end = (seg.start + seg.count) * 3; v < end; v += 3) {
        arr[v] += (HL_COLOR.r - arr[v]) * 0.78;
        arr[v + 1] += (HL_COLOR.g - arr[v + 1]) * 0.78;
        arr[v + 2] += (HL_COLOR.b - arr[v + 2]) * 0.78;
      }
      touched.add(seg.mesh);
    }
  }
  for (const m of touched) m.geometry.attributes.color.needsUpdate = true;
}

function addInfoRow(k, v, badge) {
  const row = document.createElement('div');
  row.className = 'row';
  const ks = document.createElement('span');
  ks.className = 'k';
  ks.textContent = k;
  const vs = document.createElement('span');
  vs.className = 'v';
  vs.textContent = v;
  row.append(ks, vs);
  if (badge) {
    const bEl = document.createElement('span');
    bEl.className = 'badge';
    bEl.textContent = badge;
    vs.appendChild(bEl);
  }
  infoRows.appendChild(row);
}

function renderInfo(pick) {
  if (!pick || !sceneData) { infoCard.hidden = true; return; }
  infoRows.textContent = '';
  let title = '';
  let sub = '';
  if (pick.kind === 'building') {
    const b = (sceneData.buildings || [])[pick.idx];
    if (!b) { infoCard.hidden = true; return; }
    title = b.name || 'Clădire';
    sub = bldTypeLabel(b.type);
    if (b.levels) addInfoRow('Etaje', plural(b.levels, 'etaj', 'etaje'));
    addInfoRow('Înălțime', fmtM(b.h), b.est ? 'estimată' : null);
    const fp = bldFootprints[pick.idx];
    if (fp > 0) addInfoRow('Suprafață', fmtNum(Math.round(fp)) + ' m²');
    if ((b.minH || 0) > 0.05) addInfoRow('Începe la', fmtM(b.minH) + ' deasupra solului');
    if (b.addr) addInfoRow('Adresă', b.addr);
  } else if (pick.kind === 'road') {
    const r = (sceneData.roads || [])[pick.idx];
    if (!r) { infoCard.hidden = true; return; }
    title = r.name || 'Drum fără nume';
    sub = roadKindLabel(r.kind);
    if (r.w) addInfoRow('Lățime', fmtM(r.w));
  } else if (pick.kind === 'rail') {
    const r = (sceneData.rails || [])[pick.idx];
    if (!r) { infoCard.hidden = true; return; }
    title = railKindLabel(r.kind);
    sub = r.name || '';
  } else if (pick.kind === 'area') {
    const a = (sceneData.areas || [])[pick.idx];
    if (!a) { infoCard.hidden = true; return; }
    title = a.name || areaCatLabel(a.cat);
    sub = a.name ? areaCatLabel(a.cat) : '';
    const fp = areaFootprints[pick.idx];
    if (fp > 0) addInfoRow('Suprafață', fmtNum(Math.round(fp)) + ' m²');
  } else {
    infoCard.hidden = true;
    return;
  }
  infoTitle.textContent = title;
  infoSub.textContent = sub;
  infoSub.hidden = !sub;
  infoCard.hidden = false;
}

function currentPick() {
  return hoverPick || selected;
}

function updateCursor() {
  if (!canvasEl) return;
  canvasEl.style.cursor = dragging ? 'grabbing' : (currentPick() ? 'pointer' : 'grab');
}

function applyPick() {
  const cur = currentPick();
  setBuildingHighlight(cur && cur.kind === 'building' ? cur.idx : null);
  renderInfo(cur);
  updateCursor();
}

// ------------------------------------------------------------------ picking

const raycaster = new THREE.Raycaster();
const ndcVec = new THREE.Vector2();

function pickAt(cx, cy) {
  if (!pickables.length || !canvasEl) return null;
  const rect = canvasEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  ndcVec.x = ((cx - rect.left) / rect.width) * 2 - 1;
  ndcVec.y = -((cy - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndcVec, camera);
  const hits = raycaster.intersectObjects(pickables, false);
  for (const h of hits) {
    const o = h.object;
    if (!h.face) continue;
    if (detail && o.userData && o.userData.isDetail) {
      const idx = detail.pick(h);
      if (idx >= 0) return { kind: 'building', idx };
      continue;
    }
    if (facades && o.userData && o.userData.isFacade) {
      const idx = facades.pick(h);
      if (idx >= 0) return { kind: 'building', idx };
      continue;
    }
    let attrName = null, kind = null;
    const surf = o.userData && o.userData.surface;
    if (surf === 'road') { attrName = 'aRoad'; kind = 'road'; }
    else if (surf === 'rail') { attrName = 'aRail'; kind = 'rail'; }
    else if (surf === 'area') { attrName = 'aArea'; kind = 'area'; }
    if (!attrName) continue;
    const attr = o.geometry.attributes[attrName];
    if (!attr) continue;
    return { kind, idx: attr.getX(h.face.a) };
  }
  return null;
}

function samePick(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind && a.idx === b.idx;
}

// ------------------------------------------------------------------ coordonate (lat/lon)

// Metri de scenă (x est, y nord) -> grade lat/lon: inversa proiectării
// echidistant din scripts/build_scene.py, cu origine din scene.json.
// R = 6378137.0, exact ca în build_scene.py.
function sceneToLatLng(x, y) {
  const o = sceneData && sceneData.origin;
  if (!o || typeof o.lat !== 'number' || typeof o.lon !== 'number') return null;
  const R = 6378137.0;
  const D2R = Math.PI / 180;
  const lat = o.lat + y / R / D2R;
  const lon = o.lon + x / (R * Math.cos(o.lat * D2R)) / D2R;
  return [lat, lon];
}

// Primul punct de sub cursor — solul sau orice suprafață pickabilă (drum,
// zonă, clădire, șină) — în coordonate world. null pe cer / în afara canvasului.
function groundPointAt(cx, cy) {
  if (!canvasEl) return null;
  const rect = canvasEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  ndcVec.x = ((cx - rect.left) / rect.width) * 2 - 1;
  ndcVec.y = -((cy - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndcVec, camera);
  const list = groundMesh ? [groundMesh].concat(pickables) : pickables;
  if (!list.length) return null;
  const hits = raycaster.intersectObjects(list, false);
  for (const h of hits) {
    if (h.face && h.point) return h.point;
  }
  return null;
}

function positionCoordLabel(cx, cy) {
  const el = coordLabelEl;
  if (!el) return;
  const w = el.offsetWidth || 130, h = el.offsetHeight || 20;
  let x = cx + 14, y = cy + 20;
  if (x + w > window.innerWidth - 6) x = cx - w - 10;
  if (y + h > window.innerHeight - 6) y = cy - h - 12;
  el.style.left = Math.max(6, x) + 'px';
  el.style.top = Math.max(6, y) + 'px';
}

// Lat/lon punctului de sub cursor, în eticheta din apropierea mouse-ul.
// Rulat din bucla de hover (același throttling de ~40 ms). Pe dispozitive
// fără pointer fin (touch) eticheta nu e pornită deloc (setupCoordLabel).
function updateCoordLabel() {
  if (!coordLabelEl) return;
  const pt = groundPointAt(pointerPx.x, pointerPx.y);
  const ll = pt ? sceneToLatLng(pt.x, -pt.z) : null; // world -> scenă: y = -Z
  if (!ll) {
    coordLabelEl.hidden = true;
    return;
  }
  coordLabelEl.textContent = ll[0].toFixed(5) + ', ' + ll[1].toFixed(5);
  coordLabelEl.hidden = false;
  positionCoordLabel(pointerPx.x, pointerPx.y);
}

function setupCoordLabel() {
  coordLabelEl = $('coordLabel');
  if (!coordLabelEl) return;
  // fără etichetă pe dispozitive touch (pointer gros / fără hover)
  if (window.matchMedia && !window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    coordLabelEl.remove();
    coordLabelEl = null;
  }
}

// ------------------------------------------------------------------ busolă

const _compassDir = new THREE.Vector3();

// Busola din marginea de jos: rozeta se învârte în timp real cu azimutul
// camerei (N = nordul world, -Z). Click pe busolă: privirea spre nord.
function setupCompass() {
  const btn = $('compassBtn');
  compassRoseEl = $('compassRose');
  if (!btn) return;
  btn.addEventListener('click', () => {
    if (!camera || !controls) return;
    flight = null;
    // se păstrează poziția și înclinația; privirea se rotește lin spre
    // nord (-Z), pe drumul cel mai scurt
    controls.faceNorth();
  });
}

function updateCompass() {
  if (!compassRoseEl || !camera) return;
  camera.getWorldDirection(_compassDir);
  // azimut: 0 când camera privește spre nord (-Z), crescând spre est (+X)
  const heading = Math.atan2(_compassDir.x, -_compassDir.z) * 180 / Math.PI;
  compassRoseEl.style.transform = 'rotate(' + (-heading).toFixed(1) + 'deg)';
}


// ------------------------------------------------------------------ căutare

let searchIndex = [];
let currentResults = [];
let activeSg = -1;

function buildSearchIndex() {
  searchIndex = [];
  (sceneData.buildings || []).forEach((b, i) => {
    if (!b.name && !b.addr) return;
    searchIndex.push({
      kind: 'building', idx: i,
      label: b.name || b.addr,
      sub: bldTypeLabel(b.type),
      hay: normText((b.name || '') + ' ' + (b.addr || '')),
    });
  });
  (sceneData.roads || []).forEach((r, i) => {
    if (!r.name) return;
    searchIndex.push({ kind: 'road', idx: i, label: r.name, sub: roadKindLabel(r.kind), hay: normText(r.name) });
  });
  (sceneData.areas || []).forEach((a, i) => {
    if (!a.name) return;
    searchIndex.push({ kind: 'area', idx: i, label: a.name, sub: areaCatLabel(a.cat), hay: normText(a.name) });
  });
}

function runSearch(q) {
  const nq = normText(q);
  if (!nq) return [];
  const pre = [], mid = [];
  for (const e of searchIndex) {
    const p = e.hay.indexOf(nq);
    if (p === 0) pre.push([e, e.label.length]);
    else if (p > 0) mid.push([e, p, e.label.length]);
  }
  pre.sort((a, b) => a[1] - b[1]);
  mid.sort((a, b) => a[1] - b[1] || a[2] - b[2]);
  const out = [];
  for (const x of pre) out.push(x[0]);
  for (const x of mid) {
    if (out.length >= 8) break;
    out.push(x[0]);
  }
  return out.slice(0, 8);
}

function renderSuggestions(results) {
  suggestEl.textContent = '';
  if (!results.length) {
    const d = document.createElement('div');
    d.className = 'sg-empty';
    d.textContent = 'Niciun rezultat';
    suggestEl.appendChild(d);
  } else {
    results.forEach((e, i) => {
      const item = document.createElement('div');
      item.className = 'sg-item';
      item.dataset.i = String(i);
      const kind = document.createElement('span');
      kind.className = 'sg-kind ' + e.kind;
      kind.textContent = SG_KIND_LABEL[e.kind] || '';
      const txt = document.createElement('div');
      txt.className = 'sg-txt';
      const lab = document.createElement('div');
      lab.className = 'sg-label';
      lab.textContent = e.label;
      txt.appendChild(lab);
      if (e.sub) {
        const sb = document.createElement('div');
        sb.className = 'sg-sub';
        sb.textContent = e.sub;
        txt.appendChild(sb);
      }
      item.append(kind, txt);
      suggestEl.appendChild(item);
    });
  }
  activeSg = -1;
  suggestEl.hidden = false;
}

function hideSuggestions() {
  suggestEl.hidden = true;
  currentResults = [];
  activeSg = -1;
}

function markActiveSuggestion() {
  const items = suggestEl.querySelectorAll('.sg-item');
  items.forEach((el, i) => el.classList.toggle('active', i === activeSg));
  if (activeSg >= 0 && items[activeSg]) items[activeSg].scrollIntoView({ block: 'nearest' });
}

function entryTarget(e) {
  if (e.kind === 'building') {
    const b = (sceneData.buildings || [])[e.idx];
    if (!b) return null;
    const bb = ringBBox(b.ring);
    return {
      pos: new THREE.Vector3((bb.minX + bb.maxX) / 2, Math.min(b.h || 10, 40) * 0.45, -(bb.minY + bb.maxY) / 2),
      radius: Math.max(Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) / 2, 22),
    };
  }
  if (e.kind === 'road') {
    const r = (sceneData.roads || [])[e.idx];
    if (!r || !r.pts || !r.pts.length) return null;
    const bb = ringBBox(r.pts);
    return {
      pos: new THREE.Vector3((bb.minX + bb.maxX) / 2, 0, -(bb.minY + bb.maxY) / 2),
      radius: THREE.MathUtils.clamp(Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) / 2, 40, 420),
    };
  }
  const a = (sceneData.areas || [])[e.idx];
  if (!a) return null;
  const bb = ringBBox(a.ring);
  return {
    pos: new THREE.Vector3((bb.minX + bb.maxX) / 2, 0, -(bb.minY + bb.maxY) / 2),
    radius: Math.max(Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) / 2, 30),
  };
}

// Zbor lin (1,2 s) către un loc: camera păstrează azimutul privirii curente,
// înclinația se limitează la 31°…64° (ca la vechea OrbitControls) și se
// oprește la `dist` metri de țintă, privind-o. Se animează poziția + unghiurile
// camerei (yaw pe drumul scurt), fără punct de lookAt.
function flyTo(pos, radius) {
  const dist = THREE.MathUtils.clamp(radius * 2.6 + 90, 150, 1100);
  const f = controls.forwardDir(_flyDir); // direcția privirii curente
  // camera stă de partea opusă privirii (-f), pe axul orizontal al acesteia
  const el = Math.asin(THREE.MathUtils.clamp(-f.y, -1, 1));
  const el2 = THREE.MathUtils.clamp(el, 0.55, 1.12);
  const hz = Math.hypot(f.x, f.z) || 1;
  const nd = new THREE.Vector3(
    (-f.x / hz) * Math.cos(el2),
    Math.sin(el2),
    (-f.z / hz) * Math.cos(el2)
  );
  const a = controls.anglesForDir(_lookTmp.copy(nd).negate());
  flight = {
    t: 0,
    dur: 1.2,
    p0: camera.position.clone(),
    p1: pos.clone().addScaledVector(nd, dist),
    yaw0: controls.yaw,
    pitch0: controls.pitch,
    yaw1: a[0],
    pitch1: a[1],
  };
}

// interpolare unghi pe drumul scurt (yaw wrap)
function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function activateSuggestion(i) {
  const e = currentResults[i];
  if (!e) return;
  hideSuggestions();
  searchInput.blur();
  selected = { kind: e.kind, idx: e.idx };
  const t = entryTarget(e);
  if (t) flyTo(t.pos, t.radius);
  applyPick();
}

// ------------------------------------------------------------------ bucla de desen

function tick() {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (walkActive && walk) {
    // mod pieton: avatarul și camera sunt conduse de walk.js; flycam e oprit,
    // iar ținta umbrelor rămâne lipită de avatar (viewFocus)
    walk.update(dt, clock.elapsedTime);
  } else if (flight) {
    // zbor căutare: poziția + unghiurile camerei se interpolează; flycam e
    // oprit ca să nu se suprapună peste animație
    flight.t += dt / flight.dur;
    const k = easeInOutCubic(Math.min(flight.t, 1));
    camera.position.lerpVectors(flight.p0, flight.p1, k);
    controls.setAngles(lerpAngle(flight.yaw0, flight.yaw1, k),
      THREE.MathUtils.lerp(flight.pitch0, flight.pitch1, k), true);
    if (flight.t >= 1) flight = null;
  } else {
    controls.update(dt);
  }
  updateCompass();

  if (pointerDirty && !dragging && !walkActive) {
    pointerDirty = false;
    const now = performance.now();
    if (now - lastPickAt > 40) {
      lastPickAt = now;
      const p = pickAt(pointerPx.x, pointerPx.y);
      if (!samePick(p, hoverPick)) {
        hoverPick = p;
        applyPick();
      }
      updateCoordLabel();
    }
  }

  perfN++;
  if (usePost && !perfChecked && perfN > 60) {
    const t = performance.now();
    if (perfLast) {
      const d = t - perfLast;
      if (d < 500) perfWin.push(d); // sărituri >500 ms = tab stall, nu CAD
      perfLast = t;
    } else perfLast = t;
    if (perfWin.length >= 120) {
      perfChecked = true;
      const avg = perfWin.reduce((a, b) => a + b, 0) / perfWin.length;
      if (avg > 18.5) {
        usePost = false;
        // eliberăm țintele GPU ale post-procesării înainte de a le dezlege:
        // altfel rămân în memorie render targets + depth buffers fullscreen
        if (ssaoPass) { ssaoPass.dispose(); ssaoPass = null; }
        if (composer) { composer.dispose(); composer = null; }
        console.log('[paj] SSAO off (adaptive: avg ' + avg.toFixed(1) +
          ' ms/frame cu post-procesare)');
      }
    }
  }

  if (traffic) traffic.update(dt, clock.elapsedTime);
  audio.update(dt, clock.elapsedTime, {
    camera, traffic, walk, walkActive, trafficOn, night: nightMode,
  });
  if (traffic && traffic.veg) traffic.veg.update(clock.elapsedTime, camera);
  updateSunShadow();
  // umbra mașinilor care se mișcă: cât timp traficul e vizibil, redraw-ul
  // mapei de umbre se cere la ~0,25 s (autoUpdate=false; schimbările de
  // soare/fracțiune sunt acoperite de updateSunShadow)
  if (trafficOn && traffic) {
    const nowMs = performance.now();
    if (nowMs - shadowLastAt > 250) {
      renderer.shadowMap.needsUpdate = true;
      shadowLastAt = nowMs;
    }
  }
  if (composer) composer.render();
  else renderer.render(scene, camera);
}

// Încadrează privirea pe conturul cartierului: proiectează vârfurile conturului,
// corectează centrarea și distanța ca ele să umple ~86% din ecran (orice aspect).
function frameInitialView() {
  const bnd = sceneData.boundary;
  let cx = 0, cy = 0, r = 600;
  if (bnd && bnd.length >= 3) {
    const bb = ringBBox(bnd);
    cx = (bb.minX + bb.maxX) / 2;
    cy = (bb.minY + bb.maxY) / 2;
    r = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) / 2;
  }
  const pts = (bnd && bnd.length >= 3)
    ? bnd.map((p) => new THREE.Vector3(p[0], 0, -p[1]))
    : [new THREE.Vector3(-r, 0, -r), new THREE.Vector3(r, 0, -r),
       new THREE.Vector3(r, 0, r), new THREE.Vector3(-r, 0, r)];
  const target = new THREE.Vector3(cx, 0, -cy);
  const dir = new THREE.Vector3(0.28, 0.66, 0.85).normalize();
  let dist = THREE.MathUtils.clamp(r * 2.3 + 260, 700, 2600);

  const v = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const FIT = 0.86;
  for (let it = 0; it < 5; it++) {
    camera.position.copy(target).addScaledVector(dir, dist);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      v.copy(p).project(camera);
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    }
    const ndcCx = (minX + maxX) / 2;
    const ndcCy = (minY + maxY) / 2;
    const halfH = dist * Math.tan((camera.fov / 2) * Math.PI / 180);
    const halfW = halfH * camera.aspect;
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    up.setFromMatrixColumn(camera.matrixWorld, 1);
    target.addScaledVector(right, ndcCx * halfW);
    target.addScaledVector(up, ndcCy * halfH);
    const k = Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY)) / FIT;
    dist = THREE.MathUtils.clamp(dist * k, 300, 6000);
    if (Math.abs(k - 1) < 0.005 && Math.abs(ndcCx) < 0.005 && Math.abs(ndcCy) < 0.005) break;
  }
  camera.position.copy(target).addScaledVector(dir, dist);
  controls.lookAt(target);
}

// Vederea de pornire (fără hash): camera stă câțiva metri deasupra acoperișului
// lui Bl. E9, pe marginea spre Bl. F4, privind spre F4 (~510 m la apus), ca
// străzile din mijloc și orizontul să intre în cadru. Clădirile se caută
// după id (nu după index); dacă lipsesc, se cad în overview-ul existent.
function applyStartView() {
  const byId = (id) => (sceneData.buildings || []).find((b) => b && b.id === id);
  const e9 = byId('w162219160');   // Bl. E9, 10 etaje
  const f4 = byId('w162214513');   // Bl. F4, 5 etaje
  if (!e9 || !f4 || !Array.isArray(e9.ring) || e9.ring.length < 3 ||
      !Array.isArray(f4.ring) || f4.ring.length < 3) {
    frameInitialView();
    return;
  }
  // centrele din inele (coordenate de scenă: x est, y nord)
  const eb = ringBBox(e9.ring), fb = ringBBox(f4.ring);
  const ex = (eb.minX + eb.maxX) / 2, ey = (eb.minY + eb.maxY) / 2;
  const fx = (fb.minX + fb.maxX) / 2, fy = (fb.minY + fb.maxY) / 2;
  // direcția orizontală E9 -> F4 (în coordonate de scenă)
  let dx = fx - ex, dy = fy - ey;
  const L = Math.hypot(dx, dy) || 1;
  dx /= L; dy /= L;
  // cât se întinde inelul lui E9 în direcția F4: ca camera să stea pe
  // acoperiș, de partea spre F4 (8 m înăuntru de marginea dinspre F4)
  let maxAlong = 0;
  for (const p of e9.ring) {
    const t = (p[0] - ex) * dx + (p[1] - ey) * dy;
    if (t > maxAlong) maxAlong = t;
  }
  const off = Math.max(maxAlong - 8, 0);
  const roofH = Math.max(e9.h || 0, 5);
  // world: X = x, Z = -y (nordul e -Z); privirea către F4, la jumătatea înălțimii
  camera.position.set(ex + dx * off, roofH + 3.5, -(ey + dy * off));
  controls.lookAt(_lookTmp.set(fx, Math.max(f4.h || 10, 4) * 0.5, -fy));
  console.log('[paj] start view: above ' + (e9.name || 'E9') + ' (roof ' + roofH +
    ' m, camera y ' + (roofH + 3.5).toFixed(1) + ') towards ' + (f4.name || 'F4') +
    ', ' + L.toFixed(0) + ' m');
}

// street-level camera at (px, pz) world coords, looking along (wx, wz).
// `lat` slides the camera sideways (metres, right of the view direction):
// 0 keeps it on the carriageway centre line, the default 5 puts it by the
// right kerb (pavement tree rows live there).
function placeStreetCam(px, pz, wx, wz, lat = 5) {
  const L = Math.hypot(wx, wz) || 1;
  wx /= L; wz /= L;
  const rx = -wz, rz = wx; // right of the view direction
  camera.position.set(px - wx * 45 + rx * lat, 3.8, pz - wz * 45 + rz * lat);
  controls.lookAt(_lookTmp.set(px + wx * 60 + rx * 1, 1.8, pz + wz * 60 + rz * 1));
}

// vedere la nivelul străzii, lângă stopul de troleibuz „Piața Pajura”,
// de-a lungul traseului 86 (hash-ul #street, util la testat traficul)
function applyStreetView() {
  const stops = (sceneData.stops || []).filter((s) => s && s.p && s.p.length === 2);
  const trol = stops.filter((s) => s.mode === 'trolleybus');
  const named = trol.filter((s) => /pajur/i.test(s.name || ''));
  const pool = named.length ? named : (trol.length ? trol : stops);
  if (!pool.length) return;
  // dintre stopurile găsite, cel mai aproape de origine
  const stop = pool.reduce((a, b) =>
    (Math.hypot(a.p[0], a.p[1]) <= Math.hypot(b.p[0], b.p[1]) ? a : b));

  // direcția segmentului de drum cel mai apropiat de stop
  let best = null, bestD = Infinity;
  for (const r of (sceneData.roads || [])) {
    const pts = r.pts || [];
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1][0], ay = pts[i - 1][1];
      const dx = pts[i][0] - ax, dy = pts[i][1] - ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 > 1e-12 ? ((stop.p[0] - ax) * dx + (stop.p[1] - ay) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const qx = ax + dx * t - stop.p[0], qy = ay + dy * t - stop.p[1];
      const d2 = qx * qx + qy * qy;
      if (d2 < bestD) {
        bestD = d2;
        const L = Math.sqrt(L2) || 1;
        // keep the projected point on the segment too: the camera stands on
        // the road centre line, not by the stop (which sits at the kerb,
        // inside the pavement tree row)
        best = [dx / L, dy / L, ax + dx * t, ay + dy * t];
      }
    }
  }
  const dir = best || [1, 0, stop.p[0], stop.p[1]];
  // world coords: X = x, Z = -y; lat 0 = carriageway centre
  placeStreetCam(dir[2], -dir[3], dir[0], -dir[1], 0);
}

// vedere la stradă de-a lungul unui traseu de transport (hash #street86):
// la jumătatea traseului, camera privind de-a lungul lui, la nivelul ochilor
function applyRouteView(ref) {
  const tr = (sceneData.transit || []).find((t) => t && t.pts && t.pts.length >= 4 &&
    String(t.ref || '') === String(ref));
  if (!tr) return;
  const pts = tr.pts;
  const i = Math.floor(pts.length * 0.5);
  const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
  let dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  dx /= L; dy /= L;
  placeStreetCam(pts[i][0], -pts[i][1], dx, -dy);
}

// vedere spre intersecția Dridu/Pajurei și complexul comercial (hash #dridu):
// de la nord-est, puţin deasul benzii de rulare, privind spre pavilion şi
// intersecția cu Strada Dridu (scena ~384, 254). Poziția veche (424, 296) era
// în coronamentul unui copac; după coborârea lui near la 0,5 m (vederile de
// stradă nu mai taie frunze apropiate) cadrul se afunda complet în verde,
// așa că pozícia a fost mutată la (414, 286), liberă de coroane.
function applyDriduView() {
  // world coords: X = x, Z = -y
  camera.position.set(414, 8, -286);
  controls.lookAt(_lookTmp.set(384, 2, -254));
  console.log('[paj] dridu view: de la nord-est spre intersecția Dridu/Pajurei și pavilion');
}

// vedere la nivelul străzii pe Strada Pajurei, lângă nr. 24 (hash #pajurei24):
// camera pe axul benzii de rulare, la înălțimea ochilor unui pieton, privind
// spre est de-a lungul străzii (comparație cu fotografia Street View din
// .shots/ref/real-pajurei-24.png: drumul drept în față, copaci + gard viu +
// trotuar în stânga, pavilion comercial cu mașini parcate și un bloc înalt
// în dreapta). Direcția străzii se citește din sceneData.roads (segmentul lui
// Strada Pajurei cel mai apropiat de punctul de referință), nu se ghicește.
function applyPajurei24View() {
  // x 339 în loc de 330: la x 330 un troleibuz de 18 m pe banda dreaptă trecea
  // chiar lângă cameră la sim=12 (corpul acoperea -12..+5 m de-a lungul axului
  // privirii) și ascundea pavilionul; nicio glisare laterală nu rezolvă un
  // vehicul adiacent. Cu punctul ~9 m mai la est pe același Strada Pajurei,
  // troleibuzul rămâne complet în spate, iar pavilionul + banda de parcare
  // devin vizibile în dreapta cadrului (troleibuzul care vine spre noi stă
  // în perspectiva mijlocie, ca în fotografia de referință).
  const P = [339, 272]; // coordonate de scenă: x est, y nord
  // segmentul de drum cu numele de Pajurei cel mai apropiat de punct
  let best = null, bestD = Infinity;
  for (const r of (sceneData.roads || [])) {
    if (!/pajurei/i.test(r.name || '')) continue;
    const pts = r.pts || [];
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1][0], ay = pts[i - 1][1];
      const dx = pts[i][0] - ax, dy = pts[i][1] - ay;
      const L2 = dx * dx + dy * dy;
      let t = L2 > 1e-12 ? ((P[0] - ax) * dx + (P[1] - ay) * dy) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const qx = ax + dx * t - P[0], qy = ay + dy * t - P[1];
      const d2 = qx * qx + qy * qy;
      if (d2 < bestD) {
        bestD = d2;
        best = [ax + dx * t, ay + dy * t, dx, dy];
      }
    }
  }
  if (!best) return;
  const [qx, qy, sdx, sdy] = best;
  let dx = sdx, dy = sdy;
  const L = Math.hypot(dx, dy) || 1;
  dx /= L; dy /= L;
  if (dx < 0) { dx = -dx; dy = -dy; } // privirea spre est (x crește)
  // world: X = x, Z = -y; camera la înălțimea ochilor, glisată ~1.5 m spre
  // bordura stângă (stânga privirii = nord = perpendiculara (-dy, dx)): pe
  // axul benzii trecea troleibuzul liniei 86 (benza dreapta ±1.8 m), care
  // umplea jumătatea din dreapta cadrul și ascundea pavilionul. Ținta rămâne
  // paralelă axului străzii, la ~60 m. FOV vertical mai larg decât restul
  // vedelor (62°), ca cadrul să semene cu panorama Street View.
  const lx = -dy, lz = dx; // stânga privirii, în coordonate de scenă
  const camX = qx + lx * 1.5, camY = qy + lz * 1.5;
  camera.fov = 62;
  camera.updateProjectionMatrix();
  camera.position.set(camX, 2.5, -camY);
  // ținta la y 0.4, nu 2: privirea se înclină ~2° în jos, ca la vechea
  // OrbitControls (cadrul de comparație cu fotografia rămâne același); flycam
  // nu mai taie unghiul polar, unghiul iese exact din geometry
  controls.lookAt(_lookTmp.set(camX + dx * 60, 0.4, -(camY + dy * 60)));
  console.log('[paj] pajurei24 view: pe Strada Pajurei la (' + camX.toFixed(1) + ', ' +
    camY.toFixed(1) + '), privire spre est (' + dx.toFixed(2) + ', ' + dy.toFixed(2) + ')');
}

// vedere la stradă pe o stradă rezidențială cu blocuri (hash #streetres):
// alegem strada rezidențială cu cele mai multe blocuri aproape, apropiată
// de centrul cartierului
function applyResidentialView() {
  let best = null, bestScore = Infinity;
  for (const r of (sceneData.roads || [])) {
    const pts = r.pts || [];
    if (r.kind !== 'residential' || pts.length < 5) continue;
    const mid = pts[(pts.length / 2) | 0];
    const d0 = Math.hypot(mid[0], mid[1]);
    let near = 0;
    for (const b of (sceneData.buildings || [])) {
      if (!b || !Array.isArray(b.ring) || b.ring.length < 3) continue;
      if (b.type !== 'apartments' && b.type !== 'residential' && b.type !== 'yes') continue;
      let cx = 0, cy = 0;
      for (const p of b.ring) { cx += p[0]; cy += p[1]; }
      cx /= b.ring.length; cy /= b.ring.length;
      if (Math.hypot(cx - mid[0], cy - mid[1]) < 110) near++;
    }
    const score = d0 - Math.min(near, 24) * 9;
    if (score < bestScore) { bestScore = score; best = r; }
  }
  if (!best) return;
  const pts = best.pts;
  const i = (pts.length / 2) | 0;
  const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
  let dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  dx /= L; dy /= L;
  placeStreetCam(pts[i][0], -pts[i][1], dx, -dy);
}

// ------------------------------------------------------------------ evenimente UI

function setupPointerHandlers() {
  controls.addEventListener('start', () => {
    dragging = true;
    flight = null;
    updateCursor();
  });
  controls.addEventListener('end', () => {
    dragging = false;
    updateCursor();
  });

  canvasEl.addEventListener('pointerdown', (e) => {
    downInfo = { x: e.clientX, y: e.clientY, t: performance.now(), type: e.pointerType };
  });

  canvasEl.addEventListener('pointerup', (e) => {
    if (!downInfo) return;
    if (walkActive) { downInfo = null; return; } // în mod pieton, atingerile pe canvas rotesc camera
    const moved = Math.hypot(e.clientX - downInfo.x, e.clientY - downInfo.y);
    const held = performance.now() - downInfo.t;
    const type = downInfo.type;
    downInfo = null;
    if (moved > 8 || held > 600 || type === 'mouse') return; // hover-ul acoperă mouse-ul
    selected = pickAt(e.clientX, e.clientY);
    applyPick();
  });

  canvasEl.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    pointerPx.x = e.clientX;
    pointerPx.y = e.clientY;
    pointerDirty = true;
    // eticheta cu coordonate urmărește cursorul; calculul lat/lon rămâne
    // throttled în bucla de hover (updateCoordLabel)
    if (coordLabelEl && !coordLabelEl.hidden) positionCoordLabel(e.clientX, e.clientY);
  });

  canvasEl.addEventListener('pointerleave', () => {
    if (hoverPick) {
      hoverPick = null;
      applyPick();
    }
    if (coordLabelEl) coordLabelEl.hidden = true;
  });

  canvasEl.addEventListener('wheel', () => { flight = null; }, { passive: true });
}

// ------------------------------------------------------------------ mod pieton

// Comută între camera liberă (flycam.js) și mod pieton (avatar third-person
// din walk.js). La întoarcerea în camera liberă, privirea zboară lângă avatar,
// pe direcția dinspre care se uite camera din mod pieton.
function setWalkMode(on) {
  if (!walk || walkActive === !!on) return;
  walkActive = !!on;

  const btn = $('modeBtn');
  if (btn) {
    // Iconița și eticheta arată destinația (modul după apăsare), nu modul
    // curent; aria-pressed rămâne starea curentă.
    const label = walkActive ? 'Cameră liberă' : 'Mod pieton';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', String(walkActive));
    const cam = $('modeIconCam');
    const ped = $('modeIconWalk');
    if (cam) cam.style.display = walkActive ? '' : 'none';
    if (ped) ped.style.display = walkActive ? 'none' : '';
  }

  walk.setActive(walkActive);
  controls.enabled = !walkActive;
  flight = null;
  dragging = false;

  if (walkActive) {
    // selecția de la camera liberă nu mai are locul ei aici (și pe telefon
    // cardul acoperă joystick-ul)
    selected = null;
    hoverPick = null;
    infoCard.hidden = true;
  } else {
    // camera fly revine lângă avatar: privirea = avatarul, camera la ~55 m
    // orizontal și ~40 m deasupra, pe direcția dinspre care se uite acum
    const p = walk.getAvatarPos();
    const focus = _lookTmp.set(p.x, p.y + 1.2, p.z);
    const d = camera.position.clone().sub(focus);
    d.y = 0;
    if (d.lengthSq() < 1e-4) d.set(0, 0, 1);
    d.normalize();
    camera.position.copy(focus).addScaledVector(d, 55);
    camera.position.y = focus.y + 40;
    controls.lookAt(focus);
  }
  updateCursor();
  renderer.shadowMap.needsUpdate = true;
}

function wireStaticUi() {
  $('retryBtn').addEventListener('click', () => location.reload());

  // busola de jos (click -> privirea spre nord) și eticheta cu coordonate
  setupCompass();
  setupCoordLabel();

  // comutator mod vizualizare: cameră liberă <-> mod pieton (walk.js)
  const modeBtn = $('modeBtn');
  if (modeBtn) {
    modeBtn.addEventListener('click', () => setWalkMode(!walkActive));
  }

  // sunet procedural (audio.js): buton on/off + volumul; primul gest
  // pornește AudioContext-ul (politica de autoplay a browserului)
  audio.bindGestures();
  announcer.bindGestures();
  announcer.setEnabled(audio.enabled);
  announcer.setVolume(audio.volume);
  const soundBtn = $('soundBtn');
  const soundVol = $('soundVol');
  if (soundBtn) {
    soundBtn.setAttribute('aria-pressed', String(audio.enabled));
    soundBtn.textContent = audio.enabled ? '🔊 Sunet' : '🔇 Sunet';
    soundBtn.addEventListener('click', () => {
      audio.unlock();
      audio.setEnabled(!audio.enabled);
      announcer.setEnabled(audio.enabled); // anunțurile urmează butonul de sunet
      soundBtn.setAttribute('aria-pressed', String(audio.enabled));
      soundBtn.textContent = audio.enabled ? '🔊 Sunet' : '🔇 Sunet';
      if (soundVol) soundVol.disabled = !audio.enabled;
    });
  }
  if (soundVol) {
    soundVol.value = String(Math.round(audio.volume * 100));
    soundVol.disabled = !audio.enabled;
    soundVol.addEventListener('input', () => { audio.setVolume(soundVol.value / 100); announcer.setVolume(soundVol.value / 100); });
  }

  // comutator „Trafic” (mașini, pietoni, troleibuze/tramvai, fire, opreliște, zebra)
  const trafficBtn = $('trafficBtn');
  if (trafficBtn) {
    trafficBtn.addEventListener('click', () => {
      if (!traffic) return;
      const on = trafficBtn.getAttribute('aria-pressed') !== 'true';
      traffic.setVisible(on);
      trafficOn = on;
      trafficBtn.setAttribute('aria-pressed', String(on));
      // comutarea traficului schimbă aruncătorii de umbră: cere un redraw
      // al mapei (autoUpdate=false)
      renderer.shadowMap.needsUpdate = true;
    });
  }

  // comutator „Noapte": cer/lumini pe seară, ferestre aprinse, faruri și lampadari
  const nightBtn = $('nightBtn');
  if (nightBtn) {
    nightBtn.addEventListener('click', async () => {
      nightMode = !nightMode;
      applyNight();
      await addBuildings(); // reconstruiește cu/sau fără ferestre luminanță
      applyPick();
    });
  }

  helpBtn.addEventListener('click', () => {
    const opening = helpPanel.hidden;
    helpPanel.hidden = !opening;
    helpBtn.setAttribute('aria-expanded', String(opening));
  });

  // nu ne bazăm pe globalul implicit window.infoClose (fragil la shadowing)
  const infoCloseBtn = $('infoClose');
  if (infoCloseBtn) {
    infoCloseBtn.addEventListener('click', () => {
      selected = null;
      hoverPick = null;
      applyPick();
    });
  }

  searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim();
    if (!q) { hideSuggestions(); return; }
    currentResults = runSearch(q);
    renderSuggestions(currentResults);
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (suggestEl.hidden || !currentResults.length) return;
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      activeSg = activeSg < 0
        ? (d > 0 ? 0 : currentResults.length - 1)
        : (activeSg + d + currentResults.length) % currentResults.length;
      markActiveSuggestion();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (currentResults.length) activateSuggestion(activeSg >= 0 ? activeSg : 0);
    } else if (e.key === 'Escape') {
      hideSuggestions();
      searchInput.blur();
    }
  });

  searchInput.addEventListener('blur', () => setTimeout(hideSuggestions, 150));

  suggestEl.addEventListener('pointerdown', (e) => {
    const item = e.target.closest('.sg-item');
    if (!item) return;
    e.preventDefault();
    activateSuggestion(parseInt(item.dataset.i, 10));
  });
}

function finishUi() {
  const st = sceneData.stats || {};
  const nb = (sceneData.buildings || []).length;
  const nr = (sceneData.roads || []).length;
  const na = (sceneData.areas || []).length;
  const nEst = typeof st.est_heights === 'number'
    ? st.est_heights
    : (sceneData.buildings || []).filter((b) => b.est).length;
  const chip = fmtNum(nb) + ' clădiri · ' + fmtNum(nr) + ' străzi · ' + fmtNum(na) + ' zone';
  statsChip.textContent = chip;
  statsChip.hidden = false;
  $('helpStats').textContent = chip + ' · ' + fmtNum(nEst) + ' înălțimi estimate.';
}

// ------------------------------------------------------------------ date & pornire

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
  return res.json();
}

async function loadScene() {
  try {
    return await fetchJson('scene.json');
  } catch (e1) {
    try {
      // scenă de exemplu, pentru test înainte ca scene.json să existe
      return await fetchJson('sample-scene.json');
    } catch (e2) {
      throw e1;
    }
  }
}

async function buildWorld() {
  // hash-uri ca tokeni: #night (mod noapte), #overview (vechea vedere de
  // ansamblu; fără hash, privirea de pornire e de pe acoperișul lui E9),
  // #street (vedere la stradă pe traseul 86), #street86 (vedere la stradă
  // undeva pe traseul 86), #streetres (vedere la stradă pe o stradă
  // rezidențială cu blocuri), #dridu (vedere la stradă spre terminusul
  // Dridu/Pajurei), #pajurei24 (vedere de-a lungul Strada Pajurei, lângă
  // nr. 24, pentru comparația cu fotografia Street View), #walk (mod pieton:
  // avatar third-person pe trotuarul de la terminusul 86), combinații gen
  // #street,night pentru testat noaptea la nivelul străzii
  const hashes = (location.hash || '').replace(/^#/, '').split(',');
  nightMode = hashes.includes('night');

  setupThree();
  computeWorldBounds();
  // spațiu de zbor: conturul cartierului + o marjă lată (vederile de ansamblu
  // pot sta la ~2,5 km de el); sus până la 3000 m, jos dect sub stradă
  controls.setBounds({
    minX: world.minX - 3000, maxX: world.maxX + 3000,
    minZ: world.minZ - 3000, maxZ: world.maxZ + 3000,
  });
  addGroundAndDistrict();

  setProgress(0.06, 'Se construiesc clădirile…');
  await yieldStep();
  await addBuildings();

  setProgress(0.7, 'Se aștern străzile…');
  await yieldStep();
  addRoads();
  addRails();

  setProgress(0.78, 'Se adaugă traficul…');
  await yieldStep();
  traffic = createTraffic(THREE, scene, sceneData, { night: nightMode });

  // mod pieton (walk.js): avatar third-person pe trotuarul de la terminusul 86.
  // roadYArr e deja completat de addRoads(); limits = world bounds pentru clamp.
  // traffic: troleibuzele pe care le poate urca avatarul (22f) — traffic e
  // creat mai sus decât walk, deci obiectul există deja aici.
  walk = createWalkMode({
    THREE,
    scene,
    camera,
    canvas: canvasEl,
    container: sceneEl.parentElement || document.body,
    sceneData,
    roadYAt: (i) => roadYArr[i] || ROAD_BASE_Y,
    bounds: { minX: world.minX, maxX: world.maxX, minZ: world.minZ, maxZ: world.maxZ },
    traffic,
    announcer,
  });

  setProgress(0.85, 'Se adaugă spațiile verzi…');
  await yieldStep();
  addAreas();
  addStopPads();
  addBoundary();
  applyNight(); // după ce există toate materialele (sol, cartier, contur, trafic)

  buildSearchIndex();
  finishUi();
  // fără hash: privirea de pornire de pe acoperișul lui E9 spre F4;
  // #overview păstrează vechea vedere de ansamblu a cartierului
  if (hashes.includes('overview')) frameInitialView();
  else applyStartView();
  if (hashes.includes('street')) applyStreetView();
  if (hashes.includes('street86')) applyRouteView('86');
  if (hashes.includes('streetres')) applyResidentialView();
  if (hashes.includes('dridu')) applyDriduView();
  if (hashes.includes('pajurei24')) applyPajurei24View();
  // #walk:_mod pieton de la început (după vederile de mai sus, ca să aibă ultimul cuvânt)
  if (hashes.includes('walk')) setWalkMode(true);
  setupPointerHandlers();

  setProgress(1, 'Aproape gata…');
  clock.getDelta(); // resetează ceasul după construcție

  // Pas determinist pentru capturi headless: Chrome headless declanșează
  // requestAnimationFrame o singură dată, deci animația nu avansează cu
  // --virtual-time-budget. Tokenul `sim=N` din hash (ex. #street86,sim=30)
  // avansează simularea de trafic cu N secunde înainte de primul cadru.
  // Într-un browser normal tokenul lipsește și codul nu rulează.
  const simTok = hashes.find((h) => h.indexOf('sim=') === 0);
  if (simTok && traffic) {
    const simSec = Math.min(900, parseFloat(simTok.slice(4)) || 0);
    // sim <= 60 s: pași exacți de 30 Hz, rezultat identic cu varianta veche.
    // Peste 60 s folosim pași grosieri de 10 Hz (traffic.update limitează oricum
    // dt la 0,1 s, deci mișcarea rămâne coerentă) cu un prag de iterații: fără
    // el, un hash cu sim mare rulează mii de update-uri complete înainte de
    // primul cadru și îngheață fila.
    const FINE = 1 / 30, COARSE = 0.1, COARSE_MAX = 600;
    let tSim = 0;
    const fineUntil = Math.min(simSec, 60);
    while (tSim < fineUntil) {
      traffic.update(FINE, tSim);
      if (traffic && traffic.veg) traffic.veg.update(tSim, camera);
      tSim += FINE;
    }
    let coarse = 0;
    while (tSim < simSec && coarse < COARSE_MAX) {
      traffic.update(COARSE, tSim);
      if (traffic && traffic.veg) traffic.veg.update(tSim, camera);
      tSim += COARSE;
      coarse++;
    }
  }

  renderer.setAnimationLoop(tick);

  // hook de diagnostic pentru testele headless (doar citire)
  window.__pajDebug = {
    get scene() { return scene; },
    get camera() { return camera; },
    get renderer() { return renderer; },
    get sunLight() { return sunLight; },
    get hemiLight() { return hemiLight; },
    get fillLight() { return fillLight; },
    get controls() { return controls; },
    get nightMode() { return nightMode; },
    get usePost() { return usePost; },
    get sceneData() { return sceneData; },
    get traffic() { return traffic; },
    get walk() { return walk; },
    get walkActive() { return walkActive; },
    get audio() { return audio; },
    get announcer() { return announcer; },
    project(x, y, z) {
      const v = new THREE.Vector3(x, y, z).project(camera);
      return [+v.x.toFixed(3), +v.y.toFixed(3)];
    },
    latLonOf(x, y) { return sceneToLatLng(x, y); },
  };
}

async function main() {
  wireStaticUi();
  try {
    setProgress(0.02, 'Se încarcă datele…');
    sceneData = await loadScene();
  } catch (err) {
    showError('Nu am putut încărca datele scenei (scene.json). ' + (err && err.message ? err.message : ''));
    return;
  }
  try {
    await buildWorld();
  } catch (err) {
    showError('Eroare la construirea scenei 3D: ' + (err && err.message ? err.message : String(err)));
    return;
  }
  loadingEl.classList.add('fade');
  setTimeout(() => { loadingEl.hidden = true; }, 500);
}

main();
