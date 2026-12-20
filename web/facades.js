// web/facades.js — fațade de blocuri de locuințe (Pajura), înlocuitor procedural.
//
// buildBlockFacades(THREE, buildings, opts) -> { group, pick, dispose }
//
// ===================== CUM SE LEAGĂ ÎN APP (task-ul de integrare) =====================
// Modulul renderizează DOAR blocurile de locuințe (isBlockOfFlats: apartments,
// residential, sau yes înalt cu >= 4 etaje / >= 12 m). Celelalte intrări din
// `buildings` sunt ignorate (nu produc geometrie), deci indexurile rămân aliniate
// cu array-ul de intrare — pick() întoarce indexul din `buildings`, ca la detail.js.
//
//   // app.js, langă addBuildings():
//   import { buildBlockFacades, isBlockOfFlats } from './facades.js';
//   const list = sceneData.buildings || [];
//   detail  = buildDetailedBuildings(THREE, list.filter((b) => !isBlockOfFlats(b)), opts);
//   facades = buildBlockFacades(THREE, list, opts);           // arrayul COMPLET
//   scene.add(detail.group, facades.group);
//
// ATENȚIE: detail.js trebuie să SARĂCE blocurile (filtrul de mai sus), altfel
// cele două module se suprapun pe aceiași pereți (z-fighting). Ambele se
// reconstruiesc la comutarea zi/noapte (opts.night), ca acum.
// =================================================================================================
//
// Ce aduce față de detail.js (comparat cu foto Str. Pajurei 24, Bl. E9):
//  - ferestre mai mici, cu ramă albă/maron/cenușie și sticlă cu reflexii de cer
//    (fresnel pe unghi + benzi diagonale), desenate în SHADER pe perete —
//    zero geometrie pentru ferestre;
//  - balcoane închise (planșeu + panouri rămasite, 4 culori de ramă) și
//    balcoane deschise (planșeu + grindă metalică alphaTest sau zid parapet) —
//    geometrie reală, fuzionată pe materiale;
//  - unități de aer condiționat (cutii reale) sub unele ferestre;
//  - antene satelitare pictate în shader, langă unele ferestre;
//  - benzi de ferestre de scări (goluri înguste, pe tot înălțimea etajului);
//  - rosturi de panou (orizontal la linia de etaj, vertical la granita golurilor),
//    pete de izolație nouă în griere puțin diferite (drepunghiuri aliniați la
//    o grilă metodică), murdărie și urme de ploaie, soclu mai închis la parter;
//  - intrări cu adapost (planșeu real) pe cea mai lungă frontă;
//  - acoperiș plat cu parapet și cubic lift (ca la detail.js).
//
// Determinism: totul e seed-uit din id-ul clădirii (hashStr + h2). Aceeași
// hash integer e replicată în GLSL (h2u), ca deciziile din JS (balcoane, AC)
// să se alinieze cu ferestrele desenate în shader. Noapte: ferestre aprinse
// aleator (cald/rece, cu cortine) prin emissive în shader; panourile de balcon
// închise aprinse folosesc rândul „lit" din atlasul de panouri.
//
// Performanță: 4 mesh-uri fuzionate pe tot modelul (paredi, detalii
// virful-culorate, panouri de balcon, grindă). ~200 de blocuri => ~0,5-1 mil
// trisuri în 4 draw calls — 60 fps pe GPU real.
//
// Coordonate: datele din scene.json sunt [x est, y nord] în metri; lumea
// three.js e X = x, Z = -y (nordul spre -Z), Y = înălțime — ca în app.js/detail.js.

// ------------------------------------------------------------------ hashrand

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// hash determinist din două integers -> [0,1). EXACT același algoritm ca h2u
// din shader-ul GLSL (wrap pe 32 de biți), ca JS și shader-ul să agreeze.
function h2(a, b) {
  let x = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  x = (x ^ (x >>> 13)) | 0;
  x = Math.imul(x, 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function frac(v) { return v - Math.floor(v); }

function signedArea2(ring) {
  let s = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s / 2;
}

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

// Un „bloc de locuințe" pentru acest modul: același criteriu ca isBlock din
// detail.js, ca cele două module să împartă exact aceluiași set de clădiri.
export function isBlockOfFlats(b) {
  if (!b || !Array.isArray(b.ring) || b.ring.length < 3) return false;
  const t = b.type || 'yes';
  if (t === 'apartments' || t === 'residential') return true;
  const wallH = Math.max(
    (typeof b.h === 'number' ? b.h : 0) - Math.max(b.minH || 0, 0), 0);
  return t === 'yes' && ((b.levels || 0) >= 4 || wallH >= 12);
}

const BAY = 2.75;       // lățime țintă a unui gol (metri) pe fațadă
const PLINTH_H = 3.05;  // înălțimea soclului (parter mai închis)

// ------------------------------------------------------------------ module

export function buildBlockFacades(THREE, buildings, opts = {}) {
  const night = !!opts.night;
  const list = Array.isArray(buildings) ? buildings : [];

  // ------------------------------------------------------------------ texturi canvas

  function canvasTexture(w, h, draw) {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    draw(cv.getContext('2d'), w, h);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  // Atlas de panouri de balcon închis: 4 coloane (culoare ramă: alb, maro,
  // gri, negru) × 3 rânduri de 128×128:
  //   rând 0 (sus)    = față de zi, sticlă reflectivă;
  //   rând 1 (mijloc) = față de noapte aprinsă;
  //   rând 2 (jos)    = lateral de sticlă (pentru pereții laterali ai
  //                     balconului închis, ca să nu probească între coloane).
  // Conținutul are 6-10 px margină în culoarea ramii, ca mip-urile să nu
  // amestece vecinii.
  const FRAME_COLS = ['#e9e7e1', '#6d4a2e', '#8d9296', '#33383c'];
  const panelTex = canvasTexture(512, 384, (g) => {
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 3; r++) {
        const x0 = c * 128, y0 = r * 128;
        const frame = FRAME_COLS[c];
        g.fillStyle = frame;
        g.fillRect(x0, y0, 128, 128);
        const gx = x0 + 14, gy = y0 + 10, gw = 100, gh = 108;
        const grad = g.createLinearGradient(0, gy, 0, gy + gh);
        if (r === 0 || r === 2) {
          grad.addColorStop(0, '#c6d4de');
          grad.addColorStop(0.55, '#9aabba');
          grad.addColorStop(1, '#71869a');
        } else if (c === 1 || c === 3) {
          grad.addColorStop(0, '#cfe0ff');
          grad.addColorStop(0.6, '#9db4dd');
          grad.addColorStop(1, '#6f88b4');
        } else {
          grad.addColorStop(0, '#ffe2ac');
          grad.addColorStop(0.6, '#f6c078');
          grad.addColorStop(1, '#dd9a52');
        }
        g.fillStyle = grad;
        g.fillRect(gx, gy, gw, gh);
        if (r === 0 || r === 2) {
          // reflexie diagonală de cer, discretă
          g.fillStyle = 'rgba(255,255,255,0.15)';
          g.beginPath();
          g.moveTo(gx + gw * 0.12, gy + gh); g.lineTo(gx + gw * 0.5, gy);
          g.lineTo(gx + gw * 0.68, gy); g.lineTo(gx + gw * 0.3, gy + gh);
          g.closePath(); g.fill();
          g.fillStyle = 'rgba(255,255,255,0.08)';
          g.beginPath();
          g.moveTo(gx + gw * 0.55, gy + gh); g.lineTo(gx + gw * 0.93, gy);
          g.lineTo(gx + gw * 0.99, gy); g.lineTo(gx + gw * 0.61, gy + gh);
          g.closePath(); g.fill();
        } else {
          // siluete vagi de mobilă / rufe la fereastra aprinsă
          g.fillStyle = 'rgba(90,55,25,0.30)';
          g.fillRect(gx + 8, gy + gh - 34, 30, 26);
          g.fillRect(gx + gw - 42, gy + gh - 26, 34, 18);
          g.fillStyle = 'rgba(255,240,210,0.35)';
          g.fillRect(gx, gy, gw, 10);
        }
        g.fillStyle = frame;
        if (r === 2) {
          // lateral: o bară orizontală la mijloc
          g.fillRect(x0 + 10, y0 + 58, 108, 5);
        } else {
          // față: doi montanți (trei lumini) + transom sus
          g.fillRect(x0 + 44, y0 + 6, 5, 116);
          g.fillRect(x0 + 84, y0 + 6, 5, 116);
          g.fillRect(x0 + 10, y0 + 30, 108, 5);
        }
        // umbra interioară a sticlei
        g.fillStyle = 'rgba(20,26,32,0.25)';
        g.fillRect(gx, gy + gh - 6, gw, 6);
        g.fillRect(gx + gw - 5, gy, 5, gh);
      }
    }
  });

  // Grindă metalică pentru balcoanele deschise: bare verticale subțiri,
  // fundal transparent; la distanță mip-urile o lasă gri deschis, nu neagră.
  const railTex = canvasTexture(64, 64, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#5d6468';
    for (let x = 3; x < w; x += 10) g.fillRect(x, 0, 2, h);
    g.fillStyle = '#6a7175';
    g.fillRect(0, 0, w, 4);
    g.fillRect(0, h - 5, w, 5);
    g.fillRect(0, (h >> 1) - 2, w, 3);
  });
  railTex.wrapS = railTex.wrapT = THREE.RepeatWrapping;

  // ------------------------------------------------------------------ găleți
  // Fiecare găleată devine un BufferGeometry nelindexat; vârfurile poartă
  // normală, culoare (THREE.Color => spațiu liniar), uv opțional și indexul
  // clădirii (aBuilding), pentru pick().

  function makeBucket(withUV) {
    return { pos: [], nor: [], col: [], uv: [], bi: [], withUV };
  }

  function vert(bk, x, y, z, n, c, uv, bi) {
    bk.pos.push(x, y, z);
    bk.nor.push(n[0], n[1], n[2]);
    bk.col.push(c.r, c.g, c.b);
    if (bk.withUV) bk.uv.push(uv ? uv[0] : 0, uv ? uv[1] : 0);
    bk.bi.push(bi);
  }

  // Cvadri-ulateral a,b,c,d (triunghiurile a,b,c și a,c,d). uvs: 4 perechi
  // [u,v] în ordinea vârfurilor a,b,c,d, sau null.
  function quad(bk, a, b, c, d, n, col, bi, uvs) {
    const P = [a, b, c, a, c, d];
    const U = uvs ? [uvs[0], uvs[1], uvs[2], uvs[0], uvs[2], uvs[3]] : null;
    for (let k = 0; k < 6; k++) {
      const p = P[k];
      vert(bk, p[0], p[1], p[2], n, col, U ? U[k] : null, bi);
    }
  }

  // Triunghi orizontal cu normala în sus (+Y), indiferent de ordinea colțurilor.
  function triUp(bk, a, b, c, col, bi) {
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    const P = ny >= 0 ? [a, b, c] : [a, c, b];
    for (let k = 0; k < 3; k++) vert(bk, P[k][0], P[k][1], P[k][2], [0, 1, 0], col, null, bi);
  }

  // Triunghi orizontal cu normala în jos (−Y).
  function triDown(bk, a, b, c, col, bi) {
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    const P = ny <= 0 ? [a, b, c] : [a, c, b];
    for (let k = 0; k < 3; k++) vert(bk, P[k][0], P[k][1], P[k][2], [0, -1, 0], col, null, bi);
  }

  // Cutie orientată pe un perete: centrul la (cx,cz) la nivelul bazei, hw
  // semilățime pe direcția (dx,dz), hd pe normala (nx,nz), de la y0 la y1.
  // Fetele laterale au normala și înfășurarea corecte (fronta spre exterior);
  // skipBack sare fața din spate (pentru obiecte lipite de perete).
  function orientedBox(bk, cx, cz, dx, dz, nx, nz, hw, hd, y0, y1, col, bi, skipBack) {
    const A = [cx - dx * hw - nx * hd, y0, cz - dz * hw - nz * hd]; // (-d,-n)
    const B = [cx + dx * hw - nx * hd, y0, cz + dz * hw - nz * hd]; // (+d,-n)
    const C = [cx + dx * hw + nx * hd, y0, cz + dz * hw + nz * hd]; // (+d,+n)
    const D = [cx - dx * hw + nx * hd, y0, cz - dz * hw + nz * hd]; // (-d,+n)
    const At = [A[0], y1, A[2]], Bt = [B[0], y1, B[2]];
    const Ct = [C[0], y1, C[2]], Dt = [D[0], y1, D[2]];
    if (!skipBack) quad(bk, B, A, At, Bt, [-nx, 0, -nz], col, bi); // -n
    quad(bk, D, C, Ct, Dt, [nx, 0, nz], col, bi);                  // +n
    quad(bk, C, B, Bt, Ct, [dx, 0, dz], col, bi);                  // +d
    quad(bk, A, D, Dt, At, [-dx, 0, -dz], col, bi);                // -d
    triUp(bk, A, B, C, col, bi);
    triUp(bk, A, C, D, col, bi);
    triDown(bk, A, B, C, col, bi);
    triDown(bk, A, C, D, col, bi);
  }

  function bucketGeometry(bk, name, extra) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bk.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(bk.nor), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(bk.col), 3));
    if (bk.withUV) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(bk.uv), 2));
    g.setAttribute('aBuilding', new THREE.BufferAttribute(new Float32Array(bk.bi), 1));
    if (extra) for (const [n, arr, size] of extra) {
      g.setAttribute(n, new THREE.BufferAttribute(new Float32Array(arr), size));
    }
    g.computeBoundingSphere();
    g.name = name;
    return g;
  }

  const bWall = makeBucket(false);   // pereți: aUvM metric + aF1/aF2 pentru shader
  const wallUv = [], wallF1 = [], wallF2 = [];
  const bDet = makeBucket(false);    // planșee, parapete, AC, adaposturi, acoperiș
  const bPanel = makeBucket(true);   // panouri de balcon închis (atlas, iluminare)
  const bPanelLit = makeBucket(true); // panouri aprinse la noapte (material Basic)
  const bRail = makeBucket(true);    // grindă metalică (alphaTest)

  // ------------------------------------------------------------------ culori
  const _c = new THREE.Color();
  const _c2 = new THREE.Color();

  function colorOf(hex, mul) {
    _c.set(hex);
    if (mul != null && mul !== 1) _c.multiplyScalar(mul);
    return _c;
  }

  const BLOCK_COLORS = [
    '#b7babd', '#c1c4c6', '#acb0b3', '#c8cbcd', '#b1b5b8',
    '#bec1c4', '#a6abad', '#caced1', '#b5b8bb', '#c4c7c9', '#aeb2b5',
  ];

  // ------------------------------------------------------------------ ferestre (JS)
  // Replica în JS a calculului din shader-ul de perete (aceleași hash-uri h2),
  // ca unitățile de AC și balcoanele să alinieze cu golurile desenate.

  function winGeom(sd, k, fi, margin, step, nBays, L) {
    const rW = h2(sd, k * 31 + fi * 7 + 11);
    const stair = h2(sd, k * 97 + 5) < 0.13 ? 1 : 0;
    let wWin = 1.12 + 0.38 * frac(rW * 7.31);
    let hWin = 1.3 + 0.3 * frac(rW * 13.7);
    let sill = 0.88;
    wWin += (0.7 - wWin) * stair;
    hWin += (1.8 - hWin) * stair;
    sill += (0.7 - sill) * stair;
    if (fi === 0) { sill = 0.62; hWin += 0.25; }
    let exist = rW >= 0.05 ? 1 : 0;
    const cu = margin + k * step;
    if (Math.min(cu, L - cu) < 0.35) exist = 0;
    if (cu - wWin * 0.5 < 0.1 || cu + wWin * 0.5 > L - 0.1) exist = 0;
    return { exist, stair, wWin, hWin, sill, cu };
  }

  // ------------------------------------------------------------------ clădiri

  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (!isBlockOfFlats(b)) continue;
    const ring = b.ring;
    const holes = Array.isArray(b.holes)
      ? b.holes.filter((h) => Array.isArray(h) && h.length >= 3) : [];
    const seed = hashStr(String(b.id == null ? i : b.id));
    const sd = seed % 99991;              // seed pentru shader (exact în float32)
    const y0 = Math.max(b.minH || 0, 0);
    const y1 = typeof b.h === 'number' ? b.h : y0 + 3;
    const wallH = y1 - y0;
    if (wallH < 0.6) continue;

    let levels = b.levels && b.levels > 0 ? Math.round(b.levels) : 0;
    if (!levels) levels = clamp(Math.round(wallH / 3), 1, 30);
    const storeyH = wallH / levels;
    const litFrac = 0.3 + 0.22 * h2(seed, 11);

    const wallCol = colorOf(BLOCK_COLORS[seed % BLOCK_COLORS.length],
      0.93 + 0.13 * h2(seed, 1)).clone();

    // ---- muchii (exterior + guri), normala spre afară / spre curte
    function wallEdges(r, isOuter) {
      const edges = [];
      const n = r.length;
      const ccw = signedArea2(r) >= 0;
      const flip = ccw !== isOuter;
      for (let k = 0; k < n; k++) {
        const p = r[k], q = r[(k + 1) % n];
        const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (L < 0.08) continue;
        const dx = (q[0] - p[0]) / L, dy = (q[1] - p[1]) / L;
        let nx = dy, ny = -dx;
        if (flip) { nx = -nx; ny = -ny; }
        edges.push({
          x0: p[0], z0: -p[1], x1: q[0], z1: -q[1], L,
          dx, dz: -dy, nx, nz: -ny,
        });
      }
      return edges;
    }

    const edges = wallEdges(ring, true);
    const holeEdges = holes.length
      ? holes.reduce((acc, h) => acc.concat(wallEdges(h, false)), []) : [];

    // ---- un perete (dale verticală pe toată înălțimea), cu aUvM/aF1/aF2
    function wallPanel(e) {
      const nBays = Math.max(1, Math.round(e.L / BAY));
      const margin = nBays === 1 ? e.L / 2 : Math.min(1.3, e.L / (2 * nBays));
      const step = nBays === 1 ? 0.001 : (e.L - 2 * margin) / (nBays - 1);
      const P = [
        [e.x0, y0, e.z0], [e.x1, y0, e.z1], [e.x1, y1, e.z1], [e.x0, y1, e.z0],
      ];
      const UV = [[0, 0], [e.L, 0], [e.L, wallH], [0, wallH]];
      for (const oi of [0, 1, 2, 0, 2, 3]) {
        const p = P[oi];
        vert(bWall, p[0], p[1], p[2], [e.nx, 0, e.nz], wallCol, null, i);
        wallUv.push(UV[oi][0], UV[oi][1]);
        wallF1.push(margin, step, nBays, storeyH);
        wallF2.push(e.L, wallH, sd, litFrac);
      }
      return { nBays, margin, step };
    }

    // ---- panou de balcon (atlas): coloană = culoarea ramii, rând = zi/noapte
    function panelQuad(bk, wx, wz, dx, dz, nx, nz, hw, fo, y0p, y1p, col, row, bi,
      uMin, uMax) {
      const q0 = [wx - dx * hw + nx * fo, y0p, wz - dz * hw + nz * fo];
      const q1 = [wx + dx * hw + nx * fo, y0p, wz + dz * hw + nz * fo];
      const q2 = [wx + dx * hw + nx * fo, y1p, wz + dz * hw + nz * fo];
      const q3 = [wx - dx * hw + nx * fo, y1p, wz - dz * hw + nz * fo];
      const u0 = (col + 0.04) / 4, u1 = (col + 0.96) / 4;
      // 3 rânduri în atlas: față de zi = v 0.69..0.98, față aprinsă = 0.35..0.65
      const v0 = row === 0 ? 0.69 : 0.35, v1 = row === 0 ? 0.98 : 0.65;
      const uu0 = uMin != null ? u0 + (u1 - u0) * uMin : u0;
      const uu1 = uMax != null ? u0 + (u1 - u0) * uMax : u1;
      quad(bk, q0, q1, q2, q3, [nx, 0, nz], _c2, bi,
        [[uu0, v0], [uu1, v0], [uu1, v1], [uu0, v1]]);
    }

    // ---- lateral de balcon (sticlă sau zid), normala spre ±direcția peretelui
    function sideQuad(bk, px, pz, dx, dz, nx, nz, s, y0p, y1p, fo, col, bi, uvs) {
      const Pi0 = [px, y0p, pz];
      const Po0 = [px + nx * fo, y0p, pz + nz * fo];
      const Po1 = [px + nx * fo, y1p, pz + nz * fo];
      const Pi1 = [px, y1p, pz];
      const nrm = [dx * s, 0, dz * s];
      if (s > 0) quad(bk, Po0, Pi0, Pi1, Po1, nrm, col, bi,
        uvs ? [uvs[1], uvs[0], uvs[3], uvs[2]] : null);
      else quad(bk, Pi0, Po0, Po1, Pi1, nrm, col, bi, uvs);
    }

    // ---- balcon: planșeu + panouri (închis) sau grindă/parapet (deschis)
    function balcony(wx, wz, dx, dz, nx, nz, ya, width, enclosed, bi, hk) {
      const depth = 1.12;
      const hw = width / 2;
      _c2.copy(wallCol).multiplyScalar(0.88);
      orientedBox(bDet, wx + nx * depth / 2, wz + nz * depth / 2, dx, dz, nx, nz,
        hw, depth / 2, ya - 0.05, ya + 0.15, _c2, bi);
      const fo = depth - 0.06;
      if (enclosed) {
        const col = Math.floor(h2(sd + bi * 7, hk * 3 + 1) * 4) % 4;
        const lit = night && h2(sd + bi * 13, hk * 5 + 7) < litFrac;
        const row = lit ? 1 : 0;
        const fbk = lit ? bPanelLit : bPanel;
        panelQuad(fbk, wx, wz, dx, dz, nx, nz, hw, fo,
          ya + 0.1, ya + storeyH + 0.02, col, row, bi, null, null);
        // laturi: rândul 2 din atlas (sticlă laterală), aceeași coloană de ramă
        const su0 = (col + 0.09) / 4, su1 = (col + 0.91) / 4;
        for (const s of [-1, 1]) {
          const px = wx + dx * hw * s, pz = wz + dz * hw * s;
          sideQuad(fbk, px, pz, dx, dz, nx, nz, s,
            ya + 0.1, ya + storeyH + 0.02, fo, _c2, bi,
            [[su0, 0.03], [su1, 0.03], [su1, 0.31], [su0, 0.31]]);
        }
      } else {
        const concrete = h2(sd + bi * 17, hk * 11 + 3) < 0.45;
        const rh = concrete ? 0.95 : 1.05;
        const ry0 = ya + 0.15, ry1 = ry0 + rh;
        if (concrete) {
          _c2.copy(wallCol).multiplyScalar(0.8);
          quad(bDet,
            [wx - dx * hw + nx * fo, ry0, wz - dz * hw + nz * fo],
            [wx + dx * hw + nx * fo, ry0, wz + dz * hw + nz * fo],
            [wx + dx * hw + nx * fo, ry1, wz + dz * hw + nz * fo],
            [wx - dx * hw + nx * fo, ry1, wz - dz * hw + nz * fo],
            [nx, 0, nz], _c2, bi, null);
          for (const s of [-1, 1]) {
            const px = wx + dx * (hw - 0.04) * s, pz = wz + dz * (hw - 0.04) * s;
            sideQuad(bDet, px, pz, dx, dz, nx, nz, s, ry0, ry1, fo, _c2, bi, null);
          }
        } else {
          // grindă metalică: față + laturi, uv repetat pe latime
          const rep = Math.max(1, Math.round(width / 0.5));
          _c2.set('#4a5054');
          quad(bRail,
            [wx - dx * hw + nx * fo, ry0, wz - dz * hw + nz * fo],
            [wx + dx * hw + nx * fo, ry0, wz + dz * hw + nz * fo],
            [wx + dx * hw + nx * fo, ry1, wz + dz * hw + nz * fo],
            [wx - dx * hw + nx * fo, ry1, wz - dz * hw + nz * fo],
            [nx, 0, nz], _c2, bi,
            [[0, 0], [rep, 0], [rep, rh / 0.5], [0, rh / 0.5]]);
          for (const s of [-1, 1]) {
            const px = wx + dx * (hw - 0.03) * s, pz = wz + dz * (hw - 0.03) * s;
            sideQuad(bRail, px, pz, dx, dz, nx, nz, s, ry0, ry1, fo, _c2, bi,
              [[0, 0], [2, 0], [2, rh / 0.5], [0, rh / 0.5]]);
          }
          // bară superioară
          _c2.set('#3d4246');
          orientedBox(bDet, wx + nx * fo, wz + nz * fo, dx, dz, nx, nz,
            hw, 0.035, ry1, ry1 + 0.06, _c2, bi);
        }
      }
    }

    // ---- intrare cu adapost, pe linia peretelui (wx,wz), direcția (dx,dz)
    function entrance(wx, wz, dx, dz, nx, nz, bi) {
      // rama întunecată
      _c.set('#403a31');
      quad(bDet,
        [wx - dx * 1.0 + nx * 0.03, y0 + 0.02, wz - dz * 1.0 + nz * 0.03],
        [wx + dx * 1.0 + nx * 0.03, y0 + 0.02, wz + dz * 1.0 + nz * 0.03],
        [wx + dx * 1.0 + nx * 0.03, y0 + 2.5, wz + dz * 1.0 + nz * 0.03],
        [wx - dx * 1.0 + nx * 0.03, y0 + 2.5, wz - dz * 1.0 + nz * 0.03],
        [nx, 0, nz], _c, bi, null);
      // ușa vitrată
      _c.set('#2d3a46');
      quad(bDet,
        [wx - dx * 0.72 + nx * 0.06, y0 + 0.05, wz - dz * 0.72 + nz * 0.06],
        [wx + dx * 0.72 + nx * 0.06, y0 + 0.05, wz + dz * 0.72 + nz * 0.06],
        [wx + dx * 0.72 + nx * 0.06, y0 + 2.25, wz + dz * 0.72 + nz * 0.06],
        [wx - dx * 0.72 + nx * 0.06, y0 + 2.25, wz - dz * 0.72 + nz * 0.06],
        [nx, 0, nz], _c, bi, null);
      // adapost
      _c.set('#98a1a8');
      orientedBox(bDet, wx + nx * 0.55, wz + nz * 0.55, dx, dz, nx, nz,
        1.2, 0.62, y0 + 2.55, y0 + 2.68, _c, bi);
      // treptă joasă la baza ușii (cutie orientată pe perete: normale corecte)
      _c2.copy(wallCol).multiplyScalar(0.7);
      const sx = wx + nx * 0.35, sz = wz + nz * 0.35;
      orientedBox(bDet, sx, sz, dx, dz, nx, nz,
        1.1, 0.35, y0, y0 + 0.12, _c2, bi, true);
    }

    // ---- acoperiș plat: tabolă (cu goluri) + parapet + cubic lift
    function flatRoof(bi, colTop, colPar, withLift) {
      try {
        const contour = ring.map((p) => new THREE.Vector2(p[0], p[1]));
        const holeVecs = holes.map((h) => h.map((p) => new THREE.Vector2(p[0], p[1])));
        const faces = THREE.ShapeUtils.triangulateShape(contour, holeVecs);
        const pts = contour.concat(...holeVecs);
        for (const f of faces) {
          const A = pts[f[0]], B = pts[f[1]], C = pts[f[2]];
          if (!A || !B || !C) continue;
          triUp(bDet, [A.x, y1, -A.y], [B.x, y1, -B.y], [C.x, y1, -C.y], colTop, bi);
        }
      } catch (e) {
        for (let k = 1; k + 1 < ring.length; k++) {
          const a = ring[0], b2 = ring[k], c = ring[k + 1];
          triUp(bDet, [a[0], y1, -a[1]], [b2[0], y1, -b2[1]], [c[0], y1, -c[1]], colTop, bi);
        }
      }
      const ph = 0.7;
      const ringCCW = signedArea2(ring) >= 0;
      // outward normals per edge (world: X=x, Z=-y)
      const nrm = [];
      for (let k = 0; k < ring.length; k++) {
        const p = ring[k], q = ring[(k + 1) % ring.length];
        const L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1e-6;
        let nx = (q[1] - p[1]) / L, nz = (q[0] - p[0]) / L;
        if (!ringCCW) { nx = -nx; nz = -nz; }
        nrm.push([nx, nz]);
      }
      // mitered inset corners: intersection of the edge planes pushed
      // 0.28 m inward, so the inner face and top strip meet at corners
      const TH = 0.28;
      const insetPt = ring.map((p, k) => {
        const n1 = nrm[(k - 1 + ring.length) % ring.length], n2 = nrm[k];
        const dot = n1[0] * n2[0] + n1[1] * n2[1];
        const t = Math.min(TH / Math.max(0.3, 1 + dot), TH * 2.2);
        return [p[0] - (n1[0] + n2[0]) * t, -p[1] - (n1[1] + n2[1]) * t];
      });
      for (let k = 0; k < ring.length; k++) {
        const p = ring[k], q = ring[(k + 1) % ring.length];
        const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (L < 0.1) continue;
        const [nx, nz] = nrm[k];
        const a = [p[0], y1, -p[1]], b = [q[0], y1, -q[1]];
        const aIn = [insetPt[k][0], y1, insetPt[k][1]];
        const bIn = [insetPt[(k + 1) % ring.length][0], y1, insetPt[(k + 1) % ring.length][1]];
        quad(bDet, a, b, [b[0], y1 + ph, b[2]], [a[0], y1 + ph, a[2]], [nx, 0, nz], colPar, bi, null);
        triUp(bDet, [a[0], y1 + ph, a[2]], [b[0], y1 + ph, b[2]], [bIn[0], y1 + ph, bIn[2]], colPar, bi);
        triUp(bDet, [a[0], y1 + ph, a[2]], [bIn[0], y1 + ph, bIn[2]], [aIn[0], y1 + ph, aIn[2]], colPar, bi);
        // inner face on the inset plane, so outer and inner faces no
        // longer share a plane (they z-fought over the full ph)
        quad(bDet, aIn, bIn, [bIn[0], y1 + ph, bIn[2]], [aIn[0], y1 + ph, aIn[2]], [-nx, 0, -nz], colPar, bi, null);
      }
      if (withLift) {
        let cx = 0, cz = 0;
        for (const p of ring) { cx += p[0]; cz += p[1]; }
        cx /= ring.length; cz /= ring.length;
        let best = 0, bestL = -1;
        for (let k = 0; k < ring.length; k++) {
          const p = ring[k], q = ring[(k + 1) % ring.length];
          const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (L > bestL) { bestL = L; best = k; }
        }
        const p = ring[best], q = ring[(best + 1) % ring.length];
        const L = Math.max(bestL, 1e-6);
        const dx = (q[0] - p[0]) / L, dy = (q[1] - p[1]) / L;
        const t = 0.3 + 0.4 * h2(sd, 77);
        const px = p[0] + (q[0] - p[0]) * t, py = p[1] + (q[1] - p[1]) * t;
        let inx = cx - px, iny = cz - py;
        const il = Math.hypot(inx, iny) || 1;
        inx /= il; iny /= il;
        const wdx = dx, wdz = -dy;
        const winx = inx, winz = -iny;
        const lwx = px + inx * 3.4, lwz = -(py + iny * 3.4);
        _c2.copy(colPar).multiplyScalar(0.96);
        orientedBox(bDet, lwx, lwz, wdx, wdz, winx, winz, 1.7, 1.35, y1, y1 + 2.5, _c2, bi);
        _c.set('#5a5148');
        quad(bDet,
          [lwx - wdx * 0.45 + winx * 1.37, y1 + 0.05, lwz - wdz * 0.45 + winz * 1.37],
          [lwx + wdx * 0.45 + winx * 1.37, y1 + 0.05, lwz + wdz * 0.45 + winz * 1.37],
          [lwx + wdx * 0.45 + winx * 1.37, y1 + 2.0, lwz + wdz * 0.45 + winz * 1.37],
          [lwx - wdx * 0.45 + winx * 1.37, y1 + 2.0, lwz - wdz * 0.45 + winz * 1.37],
          [winx, 0, winz], _c, bi, null);
      }
    }

    // ------------------------------------------------------------------ fronturi
    const allEdges = edges.concat(holeEdges);
    let edgeIdx = 0;
    for (const e of allEdges) {
      const { nBays, margin, step } = wallPanel(e);

      // balcoane: coloane grupate (câte 3 goluri pe treaptă); frontele lungi
      // de bloc-șerpentin au aproape întotdeauna balcoane, ca în pozele reale
      const pBal = e.L >= 30 ? 0.93 : 0.7;
      const hasBalconies = e.L >= 9 && h2(sd, edgeIdx * 7 + 1) < pBal;
      const balBay = [];
      if (hasBalconies) {
        for (let k = 0; k < nBays; k++) {
          const on = h2(sd, Math.floor(k / 3) * 41 + 3) < 0.36;
          balBay[k] = on;
          if (!on) continue;
          const enclosed = h2(sd, k * 19 + 9) < 0.45;
          const w = Math.min(2.5, step * 0.92);
          for (let f = 1; f < levels; f++) {
            const ya = y0 + f * storeyH;
            if (ya + 0.4 > y1) break;
            const hk = k * 97 + f * 31 + 5;
            balcony(e.x0 + e.dx * (margin + k * step), e.z0 + e.dz * (margin + k * step),
              e.dx, e.dz, e.nx, e.nz, ya, w, enclosed, i, hk);
          }
        }
      }

      // unități de AC sub ferestrele fără balcon
      for (let f = 0; f < levels; f++) {
        const ya = y0 + f * storeyH;
        for (let k = 0; k < nBays; k++) {
          if (balBay[k]) continue;
          const g = winGeom(sd, k, f, margin, step, nBays, e.L);
          if (!g.exist || g.stair) continue;
          if (h2(sd, k * 37 + f * 13 + 101) > 0.14) continue;
          const yTop = ya + g.sill - 0.14;
          const yBot = yTop - 0.5;
          if (yBot < y0 + 0.3) continue;
          const off = (h2(sd, k * 43 + f * 3 + 211) - 0.5) * 0.4;
          const cx = g.cu + off;
          const px = e.x0 + e.dx * cx + e.nx * 0.17;
          const pz = e.z0 + e.dz * cx + e.nz * 0.17;
          _c.set('#c6cbcf').multiplyScalar(0.92 + 0.12 * h2(sd, k + f * 97));
          // cutie orientată pe perete (hw pe direcția peretelui, hd pe normală)
          orientedBox(bDet, px, pz, e.dx, e.dz, e.nx, e.nz,
            0.36, 0.15, yBot, yTop, _c, i, true);
          // grila mai închisă pe față
          _c2.set('#8f979c');
          const fx = px + e.nx * 0.155, fz = pz + e.nz * 0.155;
          quad(bDet,
            [fx - e.dx * 0.26, yBot + 0.08, fz - e.dz * 0.26],
            [fx + e.dx * 0.26, yBot + 0.08, fz + e.dz * 0.26],
            [fx + e.dx * 0.26, yTop - 0.08, fz + e.dz * 0.26],
            [fx - e.dx * 0.26, yTop - 0.08, fz - e.dz * 0.26],
            [e.nx, 0, e.nz], _c2, i, null);
        }
      }
      edgeIdx++;
    }

    // ---- intrări: pe cea mai lungă frontă (și a doua, dacă e lungă)
    if (edges.length) {
      let bi2 = 0;
      for (let k = 1; k < edges.length; k++) if (edges[k].L > edges[bi2].L) bi2 = k;
      const e = edges[bi2];
      if (e.L > 5) {
        const nBays = Math.max(1, Math.round(e.L / BAY));
        const margin = nBays === 1 ? e.L / 2 : Math.min(1.3, e.L / (2 * nBays));
        const step = nBays === 1 ? 0.001 : (e.L - 2 * margin) / (nBays - 1);
        const t = 0.3 + 0.4 * h2(sd, 21);
        const k = clamp(Math.round((t * e.L - margin) / step), 0, nBays - 1);
        const cx = margin + k * step;
        entrance(e.x0 + e.dx * cx, e.z0 + e.dz * cx, e.dx, e.dz, e.nx, e.nz, i);
        if (e.L > 20) {
          const t2 = t > 0.5 ? 0.18 : 0.82;
          const k2 = clamp(Math.round((t2 * e.L - margin) / step), 0, nBays - 1);
          const cx2 = margin + k2 * step;
          entrance(e.x0 + e.dx * cx2, e.z0 + e.dz * cx2, e.dx, e.dz, e.nx, e.nz, i);
        }
      }
    }

    // ---- acoperiș
    const colTop = colorOf('#b3aea2', 0.95 + 0.1 * h2(sd, 41)).clone();
    const colPar = wallCol.clone().multiplyScalar(0.9);
    flatRoof(i, colTop, colPar, levels >= 3);
  }

  // ------------------------------------------------------------------ shader-ul de perete
  // MeshLambertMaterial + injecții: ferestre, rosturi, izolație, murdărie,
  // soclu, reflexii, emissive la noapte — totul procedural din aUvM/aF1/aF2.

  const wallMat = new THREE.MeshLambertMaterial({
    vertexColors: true, side: THREE.DoubleSide,
  });
  wallMat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = { value: night ? 1 : 0 };
    // Reflection tint is authored in sRGB but mixed into linear-space glass
    // colours below; uReflect is a plain Vector3 uniform, so convert JS-side
    // (the GLSL literals use pow(c, vec3(2.2)) for the same reason).
    const s2l = (v) => Math.pow(v, 2.2);
    shader.uniforms.uReflect = {
      value: new THREE.Vector3(...(night
        ? [0.1, 0.13, 0.22].map(s2l)
        : [0.78, 0.87, 0.96].map(s2l))),
    };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec2 aUvM;
        attribute vec4 aF1;
        attribute vec4 aF2;
        varying vec2 vUvM;
        varying vec4 vF1;
        varying vec4 vF2;
        varying vec3 vWP;
        varying vec3 vWN;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vUvM = aUvM; vF1 = aF1; vF2 = aF2;
        vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vWN = normalize(mat3(modelMatrix) * normal);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vUvM;
        varying vec4 vF1;
        varying vec4 vF2;
        varying vec3 vWP;
        varying vec3 vWN;
        uniform float uNight;
        uniform vec3 uReflect;
        // hash uint identic cu h2() din JS
        float h2u(uint a, uint b) {
          uint x = a * 374761393u + b * 668265263u;
          x ^= x >> 13u;
          x *= 1274126177u;
          return float(x ^ (x >> 16u)) * 2.3283064365386963e-10;
        }
        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = h2u(uint(int(i.x)), uint(int(i.y)));
          float b = h2u(uint(int(i.x) + 1), uint(int(i.y)));
          float c = h2u(uint(int(i.x)), uint(int(i.y) + 1));
          float d = h2u(uint(int(i.x) + 1), uint(int(i.y) + 1));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float fU = vUvM.x, fV = vUvM.y;
          float margin = vF1.x, bStep = vF1.y, nBays = vF1.z, floorH = vF1.w;
          float fL = vF2.x, fWallH = vF2.y, fSeed = vF2.z, fLitFrac = vF2.w;
          uint sd = uint(int(fSeed + 0.5));
          vec3 fcol = diffuseColor.rgb;

          // --- pete de izolație nouă: drepunghiuri ~7,3 m x 3 etaje
          float po = fract(fSeed * 0.0173) * 9.0;
          vec2 pc = vec2((fU + po) / 7.3, fV / (floorH * 3.0));
          vec2 pci = floor(pc);
          float ph = h2u(uint(int(pci.x)) * 131u + uint(int(pci.y)) * 57u + 9001u, sd);
          float pMask = step(ph, 0.3);
          float patchTint = 1.0 + (fract(ph * 7.71) - 0.42) * 0.16;
          fcol *= mix(1.0, patchTint, pMask);
          float dBx = (0.5 - abs(fract(pc.x) - 0.5)) * 7.3;
          float dBy = (0.5 - abs(fract(pc.y) - 0.5)) * (floorH * 3.0);
          float pSeam = (1.0 - smoothstep(0.02, 0.07, min(dBx, dBy))) * pMask;
          fcol *= 1.0 - 0.14 * pSeam;

          // --- rosturi de panou: orizontal la fiecare linie de etaj
          float fy = abs(fract(fV / floorH + 0.5) - 0.5) * floorH;
          float jh = 1.0 - smoothstep(0.012, 0.04, fy);
          fcol *= 1.0 - 0.2 * jh;
          fcol *= 1.0 + 0.045 * (1.0 - smoothstep(0.04, 0.11, fy)) * step(0.04, fy);
          // vertical, la granita dintre goluri
          float jvd = bStep > 0.5 ? abs(fract((fU - margin) / bStep) - 0.5) * bStep : 1.0;
          float jv = 1.0 - smoothstep(0.012, 0.04, jvd);
          fcol *= 1.0 - 0.16 * jv;

          // --- murdărie și urme de ploaie
          float blot = vnoise(vec2(fU * 0.13, fV * 0.11));
          float grime = smoothstep(0.45, 0.85, blot);
          float streak = vnoise(vec2(fU * 1.9, fV * 0.23));
          float sm = smoothstep(0.58, 0.92, streak);
          float topDirt = smoothstep(fWallH - 3.0, fWallH - 0.4, fV) * 0.5;
          float botDirt = (1.0 - smoothstep(0.4, 4.5, fV)) * 0.3;
          float stain = clamp(sm * 0.55 + topDirt + botDirt, 0.0, 1.0) * (1.0 - pMask * 0.6);
          fcol = mix(fcol, fcol * vec3(0.78, 0.76, 0.72), stain * 0.5);
          fcol *= 1.0 - grime * 0.09;
          float gr = h2u(uint(int(fU * 61.0)), uint(int(fV * 67.0)));
          fcol *= 0.97 + 0.06 * gr;

          // --- soclu mai închis la parter
          float plinthH = min(${PLINTH_H.toFixed(2)}, floorH * 0.98);
          float pl = 1.0 - smoothstep(plinthH - 0.06, plinthH + 0.06, fV);
          fcol = mix(fcol, fcol * vec3(0.6, 0.6, 0.62) + vec3(0.015, 0.016, 0.018), pl * 0.9);
          fcol *= 1.0 - 0.22 * (1.0 - smoothstep(0.0, 0.09, abs(fV - plinthH)));

          // --- ferestre (desenate, fără geometrie)
          float fi = floor(fV / floorH);
          float fv = fV - fi * floorH;
          float k = clamp(floor((fU - margin) / max(bStep, 0.001) + 0.5), 0.0, nBays - 1.0);
          float cu = margin + k * bStep;
          float du = fU - cu;
          uint uk = uint(int(k));
          uint uf = uint(int(fi));
          float rW = h2u(sd, uk * 31u + uf * 7u + 11u);
          float rF = h2u(sd, uk * 17u + uf * 53u + 29u);
          float rL = h2u(sd, uk * 23u + uf * 61u + 47u);
          float rC = h2u(sd, uk * 13u + uf * 71u + 83u);
          float stair = step(h2u(sd, uk * 97u + 5u), 0.13);
          float wWin = mix(1.12, 1.5, fract(rW * 7.31));
          float hWin = mix(1.3, 1.6, fract(rW * 13.7));
          float sill = 0.88;
          wWin = mix(wWin, 0.7, stair);
          hWin = mix(hWin, 1.8, stair);
          sill = mix(sill, 0.7, stair);
          float ground = step(fi, 0.5);
          sill = mix(sill, 0.62, ground);
          hWin += 0.25 * ground;
          float exist = step(0.05, rW);
          exist *= step(0.35, min(fU, fL - fU));
          exist *= step(0.1, cu - wWin * 0.5) * step(cu + wWin * 0.5, fL - 0.1);
          vec2 dd = vec2(abs(du) / (wWin * 0.5), abs(fv - (sill + hWin * 0.5)) / (hWin * 0.5));
          float m = max(dd.x, dd.y);
          float inWin = step(m, 1.0) * exist;
          float isFrame = step(0.86, m) * inWin;
          float isGlass = inWin - isFrame;
          float mull = step(abs(du), 0.03) * isGlass * step(1.3, wWin) * step(0.5, fract(rF * 3.3));
          isFrame += mull;
          isGlass -= mull;
          // AO langă goluri + brîu de sub ferestre
          float ringAO = step(m, 1.3) * (1.0 - inWin);
          fcol *= 1.0 - 0.15 * ringAO;
          float ledge = step(abs(du), wWin * 0.5 + 0.09) * step(fv, sill) * step(sill - 0.08, fv) * exist;
          // sRGB-authored literals -> linear (see uReflect note above)
          fcol = mix(fcol, pow(vec3(0.74, 0.73, 0.69), vec3(2.2)), ledge * 0.75);
          // rama: albă murdarie / maro / gri, mai subțire și mai discretă
          vec3 fc = rF < 0.5 ? pow(vec3(0.76, 0.75, 0.72), vec3(2.2))
                  : (rF < 0.78 ? pow(vec3(0.33, 0.24, 0.16), vec3(2.2))
                               : pow(vec3(0.44, 0.47, 0.49), vec3(2.2)));
          // sticlă: întunecată la bază (interior), benzi de reflexie discrete
          float gt = clamp((fv - sill) / hWin, 0.0, 1.0);
          vec3 gc = mix(pow(vec3(0.13, 0.16, 0.2), vec3(2.2)),
                        pow(vec3(0.34, 0.42, 0.5), vec3(2.2)), gt);
          float q = fract((du * 0.8 + gt * 1.1) * 0.62 + rC * 5.0);
          float band = step(q, 0.14) * 0.35 + step(abs(q - 0.55), 0.06) * 0.25;
          vec3 N = normalize(vWN) * (float(gl_FrontFacing) * 2.0 - 1.0);
          vec3 V = normalize(cameraPosition - vWP);
          float fr = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 3.0);
          float refl = clamp(band * 0.3 + fr * 0.45, 0.0, 0.65) * (1.0 - uNight * 0.75);
          gc = mix(gc, uReflect, refl);
          gc *= mix(1.0, 0.55, uNight);
          fcol = mix(fcol, fc * isFrame + gc * isGlass, inWin);

          // --- antene satelitare pictate, langă unele ferestre
          float dish = step(h2u(sd, uk * 89u + 17u), 0.1) * exist * (1.0 - stair);
          vec2 dc = vec2(du - (wWin * 0.5 + 0.52), fv - (sill + hWin + 0.35));
          float dr = length(dc * vec2(1.0, 1.15));
          float dishM = (1.0 - smoothstep(0.36, 0.42, dr)) * dish;
          float dishRim = smoothstep(0.3, 0.36, dr) * (1.0 - smoothstep(0.4, 0.44, dr)) * dish;
          fcol = mix(fcol, pow(vec3(0.42, 0.44, 0.46), vec3(2.2)), dishM * 0.9);
          fcol = mix(fcol, pow(vec3(0.62, 0.64, 0.66), vec3(2.2)), dishRim * 0.8);
          float arm = step(abs(dc.y + 0.05), 0.03) * step(0.0, dc.x) * step(dc.x, 0.55) * dish;
          fcol = mix(fcol, pow(vec3(0.35, 0.37, 0.39), vec3(2.2)), arm * 0.9);

          // --- noapte: ferestre aprinse (cald/rece, cu cortine)
          float lit = step(rL, fLitFrac) * uNight * inWin;
          float curtain = step(0.6, fract(rC * 5.7));
          float side = step(0.5, fract(rC * 9.3));
          float cm = mix(1.0,
            side * (1.0 - smoothstep(-0.04, 0.04, du)) + (1.0 - side) * smoothstep(-0.04, 0.04, du),
            curtain);
          vec3 ec = mix(vec3(0.62, 0.74, 1.0), vec3(1.0, 0.68, 0.36), step(fract(rC * 11.7), 0.8));
          float ei = (0.55 + 0.6 * fract(rL * 17.3)) * cm;
          totalEmissiveRadiance += ec * ei * lit * (isGlass + isFrame * 0.2);

          diffuseColor.rgb = fcol;
        }`);
  };

  const detMat = new THREE.MeshLambertMaterial({
    vertexColors: true, side: THREE.DoubleSide,
  });
  const panelMat = new THREE.MeshLambertMaterial({
    map: panelTex, side: THREE.DoubleSide,
  });
  // panourile aprinse la noapte: material neluminat (Basic), ca să strălucească
  const panelLitMat = new THREE.MeshBasicMaterial({
    map: panelTex, side: THREE.DoubleSide,
  });
  const railMat = new THREE.MeshLambertMaterial({
    map: railTex, alphaTest: 0.5, side: THREE.DoubleSide,
  });

  // ------------------------------------------------------------------ mesh-uri

  const group = new THREE.Group();
  group.name = 'block-facades';
  const geometries = [];
  const materials = [wallMat, detMat, panelMat, panelLitMat, railMat];

  function addMesh(bk, name, mat, extra) {
    if (!bk.bi.length) return null;
    const g = bucketGeometry(bk, name, extra);
    const m = new THREE.Mesh(g, mat);
    m.name = name;
    group.add(m);
    geometries.push(g);
    return m;
  }

  addMesh(bWall, 'fac-walls', wallMat, [
    ['aUvM', wallUv, 2], ['aF1', wallF1, 4], ['aF2', wallF2, 4],
  ]);
  addMesh(bDet, 'fac-detail', detMat);
  addMesh(bPanel, 'fac-panels', panelMat);
  addMesh(bPanelLit, 'fac-panels-lit', panelLitMat);
  addMesh(bRail, 'fac-rails', railMat);

  // ------------------------------------------------------------------ pick / dispose

  function pick(intersection) {
    if (!intersection) return -1;
    const obj = intersection.object;
    const geo = obj && obj.geometry;
    const attr = geo && geo.attributes && geo.attributes.aBuilding;
    if (!attr || !intersection.face) return -1;
    const v = attr.getX(intersection.face.a);
    return Number.isFinite(v) && v >= 0 ? v : -1;
  }

  function dispose() {
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    panelTex.dispose();
    railTex.dispose();
    group.clear();
  }

  return { group, pick, dispose };
}