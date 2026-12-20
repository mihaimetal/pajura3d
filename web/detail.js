// web/detail.js — clădiri detaliată pentru vizualizatorul Pajura.
//
// buildDetailedBuildings(THREE, buildings, opts) -> { group, pick, dispose }
//
// Generează geometrie procedurală din datele OSM (ring, holes, h, minH, type,
// levels, est): fronturi pe benzi de etaj cu ferestre, balcoane (uneori
// închise), soclu, intrări, acoperișuri în pantă pe case, acoperiș plat cu
// parapet + cubic lift pe blocuri, vitrine la comerț, benzi de ferestre la
// școli, turn cu piramidă la biserici; ferestre luminanță când opts.night.
//
// Totul e fuzionat pe materiale (câteva mesh-uri, fără mesh pe clădire),
// texturile sunt desenate pe canvas (fără imagini externe). Fiecare vârf poartă
// atributul aBuilding (indexul clădirii), ca pick() să mapeze un hit de
// raycast înapoi la indexul din buildings.
//
// Coordonate: datele din scene.json sunt [x est, y nord] în metri; lumea
// three.js e X = x, Z = -y (nordul spre -Z), Y = înălțime — la fel ca app.js.

const FACADE_TILE = 3.2;   // metri per dale de textură pe fațadă
const ROOF_TILE = 2.4;     // metri per dale de textură pe acoperiș
const UV01 = [[0, 0], [1, 0], [1, 1], [0, 1]];
const UP = [0, 1, 0];

// ------------------------------------------------------------------ hashrand

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// hash determinist din două integers -> [0,1)
function h2(a, b) {
  let x = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  x = (x ^ (x >>> 13)) | 0;
  x = Math.imul(x, 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function signedArea2(ring) {
  let s = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s / 2;
}

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

// ------------------------------------------------------------------ module

export function buildDetailedBuildings(THREE, buildings, opts = {}) {
  const night = !!opts.night;
  const list = Array.isArray(buildings) ? buildings : [];

  // ------------------------------------------------------------------ palete
  // Blocurile de locuințe sunt gri (tonuri de beton, de la deschis la mediu,
  // cu variație mică) — follow-up la taskul 10. Casele și celelalte tipuri
  // își păstrează paletele lor.
  const BLOCK_COLORS = [
    '#b7babd', '#c1c4c6', '#acb0b3', '#c8cbcd', '#b1b5b8',
    '#bec1c4', '#a6abad', '#caced1', '#b5b8bb', '#c4c7c9', '#aeb2b5',
  ];
  const HOUSE_COLORS = [
    '#efe4c8', '#e8d9b8', '#f0ead8', '#e4d4b4', '#eadfc6', '#dfe4da', '#e8d8c0',
  ];
  const TILE_COLORS = ['#b0563c', '#a34f38', '#c06a48', '#9c4a34', '#b86246', '#8f4632'];
  const COMM_COLORS = ['#d9dee4', '#cfd6dc', '#e2e0d8', '#c8ccd2', '#dce2e6'];
  const SCHOOL_COLORS = ['#e8d9b8', '#e3d2ae', '#ead9ae'];
  const CHURCH_COLORS = ['#efe7d7', '#e8e0d0', '#f0e8da'];
  const SLATE_COLORS = ['#7e93a8', '#8aa0b4', '#74879c'];
  const GARAGE_COLORS = ['#cfc9be', '#c8c2b6', '#d2ccc0'];

  const HOUSE_TYPES = new Set(['house', 'detached', 'semidetached_house', 'terrace']);
  const BLOCK_TYPES = new Set(['apartments', 'residential']);
  const COMM_TYPES = new Set(['commercial', 'retail', 'office', 'service', 'industrial', 'warehouse']);

  // ------------------------------------------------------------------ texturi

  function canvasTexture(w, h, draw, clampWrap) {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    draw(cv.getContext('2d'), w, h);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    if (!clampWrap) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    return tex;
  }

  // Fațadă: tencuială/concrete aproape albă, cu rosturi de panou + zgrunțos.
  // Rosturile cad la ~3,2 m (FACADE_TILE); linia orizontală = linia de etaj.
  const facadeTex = canvasTexture(128, 128, (g, w, h) => {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) {
      const v = 246 + ((Math.random() * 10) | 0);
      g.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
      g.fillRect(Math.random() * w, Math.random() * h, 1.5, 1.5);
    }
    g.fillStyle = 'rgba(70,64,56,0.10)';   // rost vertical (la marginea daltei)
    g.fillRect(0, 0, 2, h);
    g.fillStyle = 'rgba(70,64,56,0.12)';   // linia de etaj (sus)
    g.fillRect(0, h - 2, w, 2);
    g.fillStyle = 'rgba(255,255,255,0.35)';
    g.fillRect(2, 0, 1, h);
    g.fillRect(0, h - 3, w, 1);
  });

  // Acoperiș: rânduri de țiglă la ~0,3 m, rosturi verticale decalate.
  const roofTex = canvasTexture(128, 128, (g, w, h) => {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 700; i++) {
      const v = 244 + ((Math.random() * 12) | 0);
      g.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
      g.fillRect(Math.random() * w, Math.random() * h, 1.5, 1.5);
    }
    const rows = 8; // 16 px per rând = 0,3 m la ROOF_TILE 2,4 m
    for (let r = 0; r < rows; r++) {
      const y = r * (h / rows);
      g.fillStyle = 'rgba(60,40,32,0.16)';
      g.fillRect(0, y + h / rows - 2, w, 2);
      g.fillStyle = 'rgba(255,255,255,0.25)';
      g.fillRect(0, y + h / rows - 3, w, 1);
      const off = (r % 2) * (w / 8);
      g.fillStyle = 'rgba(60,40,32,0.10)';
      for (let c = 0; c < 4; c++) g.fillRect((off + c * (w / 4)) % w, y, 1.5, h / rows);
    }
  });

  // Fereastră: ramă + sticlă cu reflexie de cer.
  const glassTex = canvasTexture(64, 80, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#b7cfe0');
    grad.addColorStop(0.55, '#8fa9bc');
    grad.addColorStop(1, '#5f7484');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.18)';
    g.beginPath();
    g.moveTo(w * 0.15, h); g.lineTo(w * 0.55, 0); g.lineTo(w * 0.75, 0); g.lineTo(w * 0.35, h);
    g.closePath(); g.fill();
    g.strokeStyle = '#39424b';
    g.lineWidth = 6;
    g.strokeRect(3, 3, w - 6, h - 6);
    g.fillStyle = '#4a545e';
    g.fillRect(0, h - 5, w, 5);
  }, true);

  // Fereastră luminanță (noapte): interior cald, cu siluete vagi.
  const litTex = canvasTexture(64, 80, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#ffe3ae');
    grad.addColorStop(0.6, '#f7c078');
    grad.addColorStop(1, '#e09a52');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(120,70,30,0.30)';
    g.fillRect(6, h - 22, 18, 16);
    g.fillRect(w - 26, h - 16, 20, 10);
    g.strokeStyle = '#39424b';
    g.lineWidth = 6;
    g.strokeRect(3, 3, w - 6, h - 6);
    g.fillStyle = '#4a545e';
    g.fillRect(0, h - 5, w, 5);
  }, true);

  // ------------------------------------------------------------------ găleți
  // Fiecare găleată devine un BufferGeometry nelindexat; vârfurile poartă
  // normală, culoare (din THREE.Color => spațiu de lucru liniar), uv opțional
  // și indexul clădirii (aBuilding).

  function makeBucket(useUV) {
    return { pos: [], nor: [], col: [], uv: [], bi: [], useUV };
  }

  function vert(bk, x, y, z, n, c, uv, bi) {
    bk.pos.push(x, y, z);
    bk.nor.push(n[0], n[1], n[2]);
    bk.col.push(c.r, c.g, c.b);
    if (bk.useUV) bk.uv.push(uv ? uv[0] : 0, uv ? uv[1] : 0);
    bk.bi.push(bi);
  }

  // Cvadri-ulateral a,b,c,d (în jurul conturului). uvs: null sau 4 perechi
  // [u,v] pentru colțurile a,b,c,d; triunghiurile sunt (a,b,c) și (a,c,d).
  function quad(bk, a, b, c, d, n, col, bi, uvs) {
    const P = [a, b, c, a, c, d];
    const U = uvs ? [uvs[0], uvs[1], uvs[2], uvs[0], uvs[2], uvs[3]] : null;
    for (let k = 0; k < 6; k++) {
      const p = P[k];
      vert(bk, p[0], p[1], p[2], n, col, U ? U[k] : null, bi);
    }
  }

  function tri(bk, a, b, c, n, col, bi, uvs) {
    const P = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const p = P[k];
      vert(bk, p[0], p[1], p[2], n, col, uvs ? uvs[k] : null, bi);
    }
  }

  // Triunghi orizontal cu normala în sus (+Y), indiferent de ordinea colțurilor.
  function triUp(bk, a, b, c, col, bi) {
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (ny >= 0) tri(bk, a, b, c, UP, col, bi);
    else tri(bk, a, c, b, UP, col, bi);
  }

  // Cutie ax-aliniată [x0,x1]×[y0,y1]×[z0,z1] (turnuri, coșuri, tabole).
  function axisBox(bk, x0, y0, z0, x1, y1, z1, col, bi) {
    quad(bk, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], col, bi);
    quad(bk, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], col, bi);
    quad(bk, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], col, bi);
    quad(bk, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], col, bi);
    quad(bk, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], UP, col, bi);
    quad(bk, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], col, bi);
  }

  // Cutie orientată: centrul (cx,cz), semilățimi hw pe direcția (dx,dz) și
  // hd pe normala (nx,nz), de la y0 la y1. Funcționează pe pereți oblici.
  function orientedBox(bk, cx, cz, dx, dz, nx, nz, hw, hd, y0, y1, col, bi) {
    // colțurile la baza feței +n, în sens: (-d-n), (+d-n), (+d+n), (-d+n)
    const ax = cx - dx * hw - nx * hd, az = cz - dz * hw - nz * hd;
    const bx = cx + dx * hw - nx * hd, bz = cz + dz * hw - nz * hd;
    const cxx = cx + dx * hw + nx * hd, czz = cz + dz * hw + nz * hd;
    const dxx = cx - dx * hw + nx * hd, dzz = cz - dz * hw + nz * hd;
    // laterale — ordinea vârfurilor înfășoară spre exterior (ca în facades.js):
    // cu material DoubleSide, fața privită din exterior trebuie să fie frontală,
    // altfel shaderul inversează normala și fața iese întunecată. Normalele corespund
    // feței: muchia B→C e lateralul +d, muchia C→D e fața +n.
    quad(bk, [bx, y0, bz], [ax, y0, az], [ax, y1, az], [bx, y1, bz], [-nx, 0, -nz], col, bi); // -n
    quad(bk, [dxx, y0, dzz], [cxx, y0, czz], [cxx, y1, czz], [dxx, y1, dzz], [nx, 0, nz], col, bi); // +n
    quad(bk, [cxx, y0, czz], [bx, y0, bz], [bx, y1, bz], [cxx, y1, czz], [dx, 0, dz], col, bi); // +d
    quad(bk, [ax, y0, az], [dxx, y0, dzz], [dxx, y1, dzz], [ax, y1, az], [-dx, 0, -dz], col, bi); // -d
    // capete
    triUp(bk, [ax, y1, az], [bx, y1, bz], [cxx, y1, czz], col, bi);
    triUp(bk, [ax, y1, az], [cxx, y1, czz], [dxx, y1, dzz], col, bi);
    triUp(bk, [ax, y0, az], [dxx, y0, dzz], [cxx, y0, czz], col, bi);
    triUp(bk, [ax, y0, az], [cxx, y0, czz], [bx, y0, bz], col, bi);
  }

  // normală din produsul vectorial (a,b,c)
  function faceN(a, b, c) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) return [0, 1, 0];
    return [nx / l, ny / l, nz / l];
  }

  function uvXZ(p) { return [p[0] / ROOF_TILE, p[2] / ROOF_TILE]; }

  // Test punct-în-policigon (ray casting), în coordonatele de date [x, y].
  function pointInRing(pt, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > pt[1]) !== (yj > pt[1]) &&
          pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  // Coloană rotundă low-poly (8 fețe) de la y0 la y1 — coloane sub console.
  function column(bk, cx, cz, r, y0, y1, col, bi) {
    const segs = 8;
    for (let s = 0; s < segs; s++) {
      const a0 = (s / segs) * Math.PI * 2, a1 = ((s + 1) / segs) * Math.PI * 2;
      const x0 = cx + Math.cos(a0) * r, z0 = cz + Math.sin(a0) * r;
      const x1 = cx + Math.cos(a1) * r, z1 = cz + Math.sin(a1) * r;
      const mx = (Math.cos(a0) + Math.cos(a1)) / 2, mz = (Math.sin(a0) + Math.sin(a1)) / 2;
      quad(bk, [x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0], [mx, 0, mz], col, bi);
    }
  }

  // Triunghi orizontal cu normala în jos (-Y), indiferent de ordinea colțurilor.
  function triDown(bk, a, b, c, col, bi) {
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (ny >= 0) tri(bk, a, c, b, [0, -1, 0], col, bi);
    else tri(bk, a, b, c, [0, -1, 0], col, bi);
  }

  function bucketGeometry(bk, name) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bk.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(bk.nor), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(bk.col), 3));
    if (bk.useUV) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(bk.uv), 2));
    g.setAttribute('aBuilding', new THREE.BufferAttribute(new Float32Array(bk.bi), 1));
    g.computeBoundingSphere();
    g.name = name;
    return g;
  }

  const bWall = makeBucket(true);    // fațade (textură tencuială + culori pe vârf)
  const bRoof = makeBucket(true);    // acoperișuri în pantă (textură țiglă)
  const bDet = makeBucket(false);    // detalii virful-colorate: balcoane, uși,
                                     // parapete, cube lift, tabole acoperișuri
  const bGlass = makeBucket(false);  // ferestre / vitrine (zi)
  const bLit = makeBucket(false);    // ferestre luminanțe (noapte)

  // ------------------------------------------------------------------ culori
  const _c = new THREE.Color();
  const _c2 = new THREE.Color();
  const WHITE = new THREE.Color(1, 1, 1);
  const GREY60 = new THREE.Color('#6d675c');

  function colorOf(hex, mul) {
    _c.set(hex);
    if (mul != null && mul !== 1) _c.multiplyScalar(mul);
    return _c;
  }

  // ------------------------------------------------------------------ elemente

  // Fereastră pe planul peretelui, cu offset mic pe normală, uv 0..1.
  function windowQuad(bk, cx, cz, dx, dz, nx, nz, w, y0, y1, bi, off, col) {
    const hw = w / 2;
    const ox = nx * off, oz = nz * off;
    quad(bk,
      [cx - dx * hw + ox, y0, cz - dz * hw + oz],
      [cx + dx * hw + ox, y0, cz + dz * hw + oz],
      [cx + dx * hw + ox, y1, cz + dz * hw + oz],
      [cx - dx * hw + ox, y1, cz - dz * hw + oz],
      [nx, 0, nz], col || WHITE, bi, UV01);
  }

  // Balcon: planșeu + parapet (sau sticlă dacă e închis), orientat pe perete.
  function balcony(wx, wz, dx, dz, nx, nz, yb, storeyH, width, enclosed, litPick, bi, wallColRaw) {
    const depth = 1.05;
    const hw = width / 2;
    _c2.copy(wallColRaw).multiplyScalar(0.92);
    orientedBox(bDet, wx + nx * depth / 2, wz + nz * depth / 2, dx, dz, nx, nz,
      hw, depth / 2, yb - 0.02, yb + 0.16, _c2, bi);
    if (enclosed) {
      const gy0 = yb + 0.16, gy1 = yb + storeyH - 0.1;
      const fo = depth - 0.05;
      // față de sticlă
      windowQuad(bGlass, wx + nx * fo, wz + nz * fo, dx, dz, nx, nz,
        width, gy0, gy1, bi, 0);
      // două laturi
      for (const s of [-1, 1]) {
        const px = wx + dx * hw * s, pz = wz + dz * hw * s;
        quad(bGlass,
          [px, gy0, pz],
          [px + nx * fo, gy0, pz + nz * fo],
          [px + nx * fo, gy1, pz + nz * fo],
          [px, gy1, pz],
          [dx * s, 0, dz * s], WHITE, bi, null);
      }
      if (litPick) {
        windowQuad(bLit, wx + nx * (fo + 0.012), wz + nz * (fo + 0.012), dx, dz, nx, nz,
          width * 0.96, gy0, gy1, bi, 0);
      }
    } else {
      // parapet: un cvadri-ulateral pe față + două pe laturi (beton)
      _c2.copy(wallColRaw).multiplyScalar(0.78);
      const rh = 0.95, ry0 = yb + 0.16, ry1 = ry0 + rh;
      const fo = depth - 0.05;
      quad(bDet,
        [wx - dx * hw + nx * fo, ry0, wz - dz * hw + nz * fo],
        [wx + dx * hw + nx * fo, ry0, wz + dz * hw + nz * fo],
        [wx + dx * hw + nx * fo, ry1, wz + dz * hw + nz * fo],
        [wx - dx * hw + nx * fo, ry1, wz - dz * hw + nz * fo],
        [nx, 0, nz], _c2, bi, null);
      for (const s of [-1, 1]) {
        const px = wx + dx * (hw - 0.05) * s, pz = wz + dz * (hw - 0.05) * s;
        quad(bDet,
          [px, ry0, pz],
          [px + nx * fo, ry0, pz + nz * fo],
          [px + nx * fo, ry1, pz + nz * fo],
          [px, ry1, pz],
          [dx * s, 0, dz * s], _c2, bi, null);
      }
    }
  }

  // Ușă cu rama + adapost, pe linia peretelui (wx,wz), direcția (dx,dz).
  function entrance(wx, wz, dx, dz, nx, nz, bi) {
    // rama întunecată (cvadri-ulateral mai mare, lipit de perete)
    _c.set('#4a4238');
    quad(bDet,
      [wx - dx * 1.05 + nx * 0.03, 0.02, wz - dz * 1.05 + nz * 0.03],
      [wx + dx * 1.05 + nx * 0.03, 0.02, wz + dz * 1.05 + nz * 0.03],
      [wx + dx * 1.05 + nx * 0.03, 2.62, wz + dz * 1.05 + nz * 0.03],
      [wx - dx * 1.05 + nx * 0.03, 2.62, wz - dz * 1.05 + nz * 0.03],
      [nx, 0, nz], _c, bi, null);
    // usa vitrata
    _c.set('#33404c');
    windowQuad(bGlass, wx + nx * 0.06, wz + nz * 0.06, dx, dz, nx, nz, 1.6, 0.05, 2.35, bi, 0, _c);
    // adapost
    _c.set('#9aa4ac');
    orientedBox(bDet, wx + nx * 0.55, wz + nz * 0.55, dx, dz, nx, nz, 1.25, 0.6, 2.68, 2.84, _c, bi);
  }

  // Acoperiș plan: tabolă (cu goluri), parapet pe inelul exterior, cubic lift.
  function flatRoof(ring, holes, y, bi, colTop, colPar, withLift, seed) {
    // --- tabola
    try {
      const contour = ring.map((p) => new THREE.Vector2(p[0], p[1]));
      const holeVecs = holes.map((h) => h.map((p) => new THREE.Vector2(p[0], p[1])));
      const faces = THREE.ShapeUtils.triangulateShape(contour, holeVecs);
      // ShapeUtils a tăiat repetițiile de capăt în-place; punctele sunt
      // contour-ul urmat de goluri, iar fețele indexează acea listă.
      const pts = contour.concat(...holeVecs);
      for (const f of faces) {
        const A = pts[f[0]], B = pts[f[1]], C = pts[f[2]];
        if (!A || !B || !C) continue;
        triUp(bDet, [A.x, y, -A.y], [B.x, y, -B.y], [C.x, y, -C.y], colTop, bi);
      }
    } catch (e) {
      // fallback: ventil din primul vârf (doar inele convexe, fără goluri)
      for (let k = 1; k + 1 < ring.length; k++) {
        const a = ring[0], b = ring[k], c = ring[k + 1];
        triUp(bDet, [a[0], y, -a[1]], [b[0], y, -b[1]], [c[0], y, -c[1]], colTop, bi);
      }
    }
    // --- parapet pe exteriorul inelului: un perete cu grosime 0,28 m.
    // Fața exterioară și cea interioară NU mai stau pe același plan (ca
    // înainte, când se duceau în z-fighting); interiorul e trasat spre
    // interior cu 0,28 m, exact unde se termină banda superioară, iar baza
    // e la nivelul tabolei, fără suprapunere pe vârful zidului.
    const ph = 0.65;
    const ringCCW = signedArea2(ring) >= 0;
    // normalele spre exterior pe fiecare muchie (lume: X=x, Z=-y)
    const nrm = [];
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k], q = ring[(k + 1) % ring.length];
      const L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1e-6;
      let nx = (q[1] - p[1]) / L, nz = (q[0] - p[0]) / L; // (dy,-dx) in date -> (dy, dx) in lume
      if (!ringCCW) { nx = -nx; nz = -nz; }
      nrm.push([nx, nz]);
    }
    // colțuri inset miter: intersecția planurilor muchiilor trasate spre
    // interior cu 0,28 m, ca fața interioară și banda superioară să se
    // întâlnească exact la colțuri (ca la consola pavilionului)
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
      const a = [p[0], y, -p[1]], b = [q[0], y, -q[1]];
      const aIn = [insetPt[k][0], y, insetPt[k][1]];
      const bIn = [insetPt[(k + 1) % ring.length][0], y, insetPt[(k + 1) % ring.length][1]];
      // față exterioară
      quad(bDet, a, b, [b[0], y + ph, b[2]], [a[0], y + ph, a[2]], [nx, 0, nz], colPar, bi);
      // zona superioară, între muchie și colțurile inset
      triUp(bDet, [a[0], y + ph, a[2]], [b[0], y + ph, b[2]], [bIn[0], y + ph, bIn[2]], colPar, bi);
      triUp(bDet, [a[0], y + ph, a[2]], [bIn[0], y + ph, bIn[2]], [aIn[0], y + ph, aIn[2]], colPar, bi);
      // față interioară (vedere din acoperiș), pe planul colțului inset
      quad(bDet, aIn, bIn, [bIn[0], y + ph, bIn[2]], [aIn[0], y + ph, aIn[2]], [-nx, 0, -nz], colPar, bi);
    }
    // --- cubic lift, la ~3 m înăuntru de cea mai lungă latură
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
      const t = 0.3 + 0.4 * h2(seed, 77);
      const px = p[0] + (q[0] - p[0]) * t, py = p[1] + (q[1] - p[1]) * t;
      // spre interiorul clădirii (centroid), în spațiul datelor
      let inx = cx - px, iny = cz - py;
      const il = Math.hypot(inx, iny) || 1;
      inx /= il; iny /= il;
      // trecem totul în lumea three.js: X = x, Z = -y
      const wdx = dx, wdz = -dy;             // direcția laturii
      const winx = inx, winz = -iny;         // normala spre interior
      const lwx = px + inx * 3.4, lwz = -(py + iny * 3.4);
      const hw = 1.7, hd = 1.35, hh = 2.5;
      _c2.copy(colPar).multiplyScalar(0.96);
      orientedBox(bDet, lwx, lwz, wdx, wdz, winx, winz, hw, hd, y, y + hh, _c2, bi);
      // usa liftului, pe fata spre clădire
      _c.set('#5a5148');
      quad(bDet,
        [lwx - wdx * 0.45 + winx * (hd + 0.02), y + 0.05, lwz - wdz * 0.45 + winz * (hd + 0.02)],
        [lwx + wdx * 0.45 + winx * (hd + 0.02), y + 0.05, lwz + wdz * 0.45 + winz * (hd + 0.02)],
        [lwx + wdx * 0.45 + winx * (hd + 0.02), y + 2.0, lwz + wdz * 0.45 + winz * (hd + 0.02)],
        [lwx - wdx * 0.45 + winx * (hd + 0.02), y + 2.0, lwz - wdz * 0.45 + winz * (hd + 0.02)],
        [winx, 0, winz], _c, bi, null);
    }
  }

  // Acoperiș în pantă (creastă sau în four-hips) pe bbox, pentru case/biserici.
  function pitchedRoof(x0, z0, x1, z1, yBase, bi, tileCol, gableCol, seed, hip) {
    const e = 0.35; // consola (proeminență)
    const X0 = x0 - e, X1 = x1 + e, Z0 = z0 - e, Z1 = z1 + e;
    const sx = X1 - X0, sz = Z1 - Z0;
    const alongX = sx >= sz;
    const span = alongX ? sz : sx;
    const rise = clamp(span * 0.5 * 0.66, 1.2, 4.4);
    const yR = yBase + rise;
    const cx = (X0 + X1) / 2, cz = (Z0 + Z1) / 2;

    const roofFace = (a, b, c, d) => {
      quad(bRoof, a, b, c, d, faceN(a, b, c), tileCol, bi,
        [uvXZ(a), uvXZ(b), uvXZ(c), uvXZ(d)]);
    };
    const roofTri = (a, b, c) => {
      tri(bRoof, a, b, c, faceN(a, b, c), tileCol, bi, [uvXZ(a), uvXZ(b), uvXZ(c)]);
    };
    const gableTri = (a, b, c, n) => {
      tri(bWall, a, b, c, n, gableCol, bi, [uvXZ(a), uvXZ(b), uvXZ(c)]);
    };

    if (hip) {
      const halfR = Math.max((alongX ? sx : sz) - span, 0) / 2;
      const r0 = alongX ? [cx - halfR, yR, cz] : [cx, yR, cz - halfR];
      const r1 = alongX ? [cx + halfR, yR, cz] : [cx, yR, cz + halfR];
      if (alongX) {
        roofFace([X0, yBase, Z1], [X1, yBase, Z1], r1, r0); // panta sud
        roofFace([X1, yBase, Z0], [X0, yBase, Z0], r0, r1); // panta nord
        roofTri([X0, yBase, Z0], [X0, yBase, Z1], r0);      // capăt vest
        roofTri([X1, yBase, Z1], [X1, yBase, Z0], r1);      // capăt est
      } else {
        roofFace([X1, yBase, Z1], [X1, yBase, Z0], r0, r1);
        roofFace([X0, yBase, Z0], [X0, yBase, Z1], r1, r0);
        roofTri([X0, yBase, Z1], [X1, yBase, Z1], r1);
        roofTri([X1, yBase, Z0], [X0, yBase, Z0], r0);
      }
    } else {
      const r0 = alongX ? [X0, yR, cz] : [cx, yR, Z0];
      const r1 = alongX ? [X1, yR, cz] : [cx, yR, Z1];
      if (alongX) {
        roofFace([X0, yBase, Z1], [X1, yBase, Z1], r1, r0);
        roofFace([X1, yBase, Z0], [X0, yBase, Z0], r0, r1);
        gableTri([X0, yBase, Z0], [X0, yBase, Z1], [X0, yR, cz], [-1, 0, 0]);
        gableTri([X1, yBase, Z1], [X1, yBase, Z0], [X1, yR, cz], [1, 0, 0]);
      } else {
        roofFace([X1, yBase, Z1], [X1, yBase, Z0], r0, r1);
        roofFace([X0, yBase, Z0], [X0, yBase, Z1], r1, r0);
        gableTri([X0, yBase, Z1], [X1, yBase, Z1], [cx, yR, Z1], [0, 0, 1]);
        gableTri([X1, yBase, Z0], [X0, yBase, Z0], [cx, yR, Z0], [0, 0, -1]);
      }
    }

    // fascia: bandă albă sub consolă
    _c.set('#f2efe6');
    axisBox(bDet, X0 - 0.03, yBase - 0.24, Z0 - 0.03, X1 + 0.03, yBase + 0.02, Z1 + 0.03, _c, bi);

    // coș de fum (uneori)
    if (h2(seed, 91) < 0.35) {
      const t = 0.25 + 0.5 * h2(seed, 92);
      const chx = alongX ? X0 + sx * t : cx + (h2(seed, 93) - 0.5) * span * 0.3;
      const chz = alongX ? cz + (h2(seed, 93) - 0.5) * span * 0.3 : Z0 + sz * t;
      _c.set('#a86a52');
      axisBox(bDet, chx - 0.35, yBase, chz - 0.35, chx + 0.35, yR + 0.9, chz + 0.35, _c, bi);
      _c.set('#7c7468');
      axisBox(bDet, chx - 0.45, yR + 0.9, chz - 0.45, chx + 0.45, yR + 1.1, chz + 0.45, _c, bi);
    }
  }

  // ------------------------------------------------------------------ pavilion

  // Pavilion comercial (retail/commercial joase). Geometria intră în gălețile
  // existente (aBuilding = indexul clădirii); tablele de magazin devin mesh-uri
  // proprii (textură cu numele), colectate în signMeshes și adăugate în group
  // după buclă, ca pick() și dispose() să le acopere.
  const signMeshes = [];
  const signTextures = [];
  const PAV_WALL_COLORS = ['#e5e0d5', '#dcd7cc', '#e8e4db', '#d6d2c9', '#e0dbd2'];
  const SIGN_COLORS = ['#a3271e', '#1f5c8c', '#2e6b34', '#b07918', '#6d3a70', '#8c2f3f', '#20646a'];

  function buildPavilion(ring, edges, seed, bi, y0, wallH) {
    const pavH = clamp(wallH, 3.4, 4.5);
    const CANOPY = 2.5;          // consola peste trotuar
    const slabT = 0.75;          // grosimea tablei acoperiș/consolei (banda fasciei)
    const fasciaY0 = pavH - slabT;

    // tencuială off-white/gri vecheluită pe fascie și pereți
    const wallCol = colorOf(PAV_WALL_COLORS[seed % PAV_WALL_COLORS.length],
      0.95 + 0.09 * h2(seed, 2)).clone();
    const soffitCol = wallCol.clone().multiplyScalar(0.86);
    const roofTopCol = colorOf('#b6b1a5', 0.95 + 0.1 * h2(seed, 4)).clone();
    const colCol = colorOf('#c9c5bc', 0.95 + 0.1 * h2(seed, 5)).clone();

    // fronturile cu fața la stradă: cel mai apropiat eșantion de drum (centrul
    // benzii) la < 20 m — inclusiv frontul de la colț, care privește peste
    // trotuar+bandă de verde la axul străzii (ex. pavilionul de pe Pajurei)
    const roadPts = Array.isArray(opts.roadPts) ? opts.roadPts : [];
    const streetFacing = edges.map((e) => {
      const mx = (e.x0 + e.x1) / 2, mz = (e.z0 + e.z1) / 2;
      for (let k = 0; k < roadPts.length; k += 2) {
        const dx = roadPts[k] - mx, dz = roadPts[k + 1] - mz;
        if (dx * dx + dz * dz < 400) return true;
      }
      return false;
    });

    // ---- inel exterior al consolei: offset miter al amprentei cu CANOPY
    const n = ring.length;
    const wp = ring.map((p) => [p[0], -p[1]]);
    const ccw = signedArea2(wp) >= 0;
    const nrm = [];
    for (let k = 0; k < n; k++) {
      const p = wp[k], q = wp[(k + 1) % n];
      const dx = q[0] - p[0], dz = q[1] - p[1];
      const L = Math.hypot(dx, dz) || 1e-6;
      let nx = dz / L, nz = -dx / L;
      if (!ccw) { nx = -nx; nz = -nz; }
      nrm.push([nx, nz]);
    }
    const off = [];
    for (let k = 0; k < n; k++) {
      const n1 = nrm[(k - 1 + n) % n], n2 = nrm[k];
      const dot = n1[0] * n2[0] + n1[1] * n2[1];
      const t = Math.min(CANOPY / Math.max(0.3, 1 + dot), CANOPY * 2.2);
      off.push([wp[k][0] + (n1[0] + n2[0]) * t, wp[k][1] + (n1[1] + n2[1]) * t]);
    }

    // ---- tabla consolei: față (marginea acoperișului) sus, dedesupt (sofit)
    let cxSum = 0, czSum = 0;
    for (const p of off) { cxSum += p[0]; czSum += p[1]; }
    const ccx = cxSum / n, ccz = czSum / n;
    let faces = null;
    try {
      faces = THREE.ShapeUtils.triangulateShape(
        off.map((p) => new THREE.Vector2(p[0], p[1])), []);
    } catch (e) { faces = null; }
    if (faces) {
      for (const f of faces) {
        const A = off[f[0]], B = off[f[1]], C = off[f[2]];
        if (!A || !B || !C) continue;
        triUp(bDet, [A[0], pavH, A[1]], [B[0], pavH, B[1]], [C[0], pavH, C[1]], roofTopCol, bi);
        triDown(bDet, [A[0], fasciaY0, A[1]], [B[0], fasciaY0, B[1]], [C[0], fasciaY0, C[1]], soffitCol, bi);
      }
    } else {
      // fallback: ventil din centru
      for (let k = 0; k < n; k++) {
        const A = off[k], B = off[(k + 1) % n];
        triUp(bDet, [ccx, pavH, ccz], [A[0], pavH, A[1]], [B[0], pavH, B[1]], roofTopCol, bi);
        triDown(bDet, [ccx, fasciaY0, ccz], [A[0], fasciaY0, A[1]], [B[0], fasciaY0, B[1]], soffitCol, bi);
      }
    }

    // ---- fațada consolei (banda verticală exterioară), tencuială vecheluită
    for (let k = 0; k < n; k++) {
      const a = off[k], b = off[(k + 1) % n];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 0.05) continue;
      const nn = nrm[k];
      const fc = colorOf('#d9d4c9', 0.86 + 0.16 * h2(seed + bi * 7, k * 13 + 1));
      const t = FACADE_TILE;
      quad(bWall,
        [a[0], fasciaY0, a[1]], [b[0], fasciaY0, b[1]], [b[0], pavH, b[1]], [a[0], pavH, a[1]],
        [nn[0], 0, nn[1]], fc, bi,
        [[0, fasciaY0 / t], [L / t, fasciaY0 / t], [L / t, pavH / t], [0, pavH / t]]);
    }

    // ---- pereți + vitrină lungă întunecată, anvelope la ~2,5 m
    function band(e, ya, yb2, col, uOff) {
      if (yb2 - ya < 0.02) return;
      const t = FACADE_TILE;
      quad(bWall,
        [e.x0, ya, e.z0], [e.x1, ya, e.z1], [e.x1, yb2, e.z1], [e.x0, yb2, e.z0],
        [e.nx, 0, e.nz], col, bi,
        [[uOff / t, ya / t], [(uOff + e.L) / t, ya / t],
         [(uOff + e.L) / t, yb2 / t], [uOff / t, yb2 / t]]);
    }
    let uAcc = 0;
    const gY0 = y0 + 0.12, gY1 = fasciaY0 - 0.18;
    const mcx = (e2) => e2.x0 + e2.dx * e2.L / 2;
    for (let k = 0; k < edges.length; k++) {
      const e = edges[k];
      band(e, y0, fasciaY0, wallCol, uAcc);
      const nPan = Math.max(1, Math.round(e.L / 2.5));
      const margin = Math.min(0.9, e.L / (2 * nPan));
      const usable = e.L - 2 * margin;
      for (let k2 = 0; k2 < nPan; k2++) {
        const t = nPan === 1 ? e.L / 2 : margin + (usable * (k2 + 0.5)) / nPan;
        const px = e.x0 + e.dx * t, pz = e.z0 + e.dz * t;
        const pw = usable / nPan - 0.12;
        _c.set('#3c4854');
        _c.multiplyScalar(0.82 + 0.36 * h2(seed + bi * 131, k2 * 11));
        windowQuad(bDet, px, pz, e.dx, e.dz, e.nx, e.nz, pw, gY0, gY1, bi, 0.04, _c);
        if (night && h2(seed + bi * 131, k2 * 57 + 13) < 0.5) {
          _c.set('#ffffff');
          windowQuad(bLit, px, pz, e.dx, e.dz, e.nx, e.nz, pw * 0.94,
            gY0 + 0.12, gY1 - 0.1, bi, 0.07, _c);
        }
      }
      // anvelope verticale + șine sus/jos
      _c.set('#1d2329');
      for (let k2 = 0; k2 <= nPan; k2++) {
        const t = margin + (usable * k2) / nPan;
        orientedBox(bDet, e.x0 + e.dx * t, e.z0 + e.dz * t, e.dx, e.dz, e.nx, e.nz,
          0.06, 0.09, gY0 - 0.05, gY1 + 0.05, _c, bi);
      }
      _c.set('#242a31');
      orientedBox(bDet, mcx(e), e.z0 + e.dz * e.L / 2, e.dx, e.dz, e.nx, e.nz,
        Math.max(e.L / 2 - 0.1, 0.3), 0.08, gY0 - 0.14, gY0 + 0.02, _c, bi);
      orientedBox(bDet, mcx(e), e.z0 + e.dz * e.L / 2, e.dx, e.dz, e.nx, e.nz,
        Math.max(e.L / 2 - 0.1, 0.3), 0.08, gY1 - 0.02, gY1 + 0.14, _c, bi);
      // coloane rotunjiri sub muchia consolei, la ~5 m, pe fronturile la stradă
      if (streetFacing[k]) {
        const nCol = Math.max(2, Math.round(e.L / 5));
        for (let c2 = 0; c2 < nCol; c2++) {
          const t = (e.L * (c2 + 0.5)) / nCol;
          column(bDet,
            e.x0 + e.dx * t + e.nx * (CANOPY - 0.45),
            e.z0 + e.dz * t + e.nz * (CANOPY - 0.45),
            0.13, y0, fasciaY0, colCol, bi);
        }
      }
      uAcc += e.L;
    }

    // ---- table de magazin pe fațada consolei, pe fronturile la stradă
    const pois = Array.isArray(opts.pois) ? opts.pois : [];
    const inside = pois.filter((p) => p && Array.isArray(p.p) && pointInRing(p.p, ring));
    const streetEdges = [];
    for (let k = 0; k < edges.length; k++) {
      if (streetFacing[k] && edges[k].L > 6) streetEdges.push(edges[k]);
    }
    streetEdges.sort((a, b) => b.L - a.L);
    const nSigns = Math.min(streetEdges.length, 2);
    for (let s2 = 0; s2 < nSigns; s2++) {
      const e = streetEdges[s2];
      // cu un singur POI în amprentă, numele se repetă pe ambele fronturi la
      // stradă, în aceeași culoare (lanțuri comerciale își repeta tabla pe
      // toate fețele); cu mai multe POI, fiecare front își are tabla lui
      const poi = inside.length ? inside[s2 % inside.length] : null;
      const hex = SIGN_COLORS[(seed + (inside.length > 1 ? s2 * 3 : 0)) % SIGN_COLORS.length];
      const name = poi && poi.name ? String(poi.name) : '';
      const len = Math.min(e.L * 0.55, 7);
      const cxx = e.x0 + e.dx * e.L / 2, czz = e.z0 + e.dz * e.L / 2;
      // corpul tablei, ieșind puțin din fața consolei
      _c.set(hex);
      orientedBox(bDet, cxx + e.nx * CANOPY, czz + e.nz * CANOPY, e.dx, e.dz,
        e.nx, e.nz, len / 2, 0.06, fasciaY0 + 0.08, pavH - 0.08, _c, bi);
      // fața cu text (canvas), ca mesh propriu cu aBuilding pt. pick();
      // canvasul păstrează aspectul tablei ca textul să nu se întindă
      const pw = len * 0.96, ph = 0.46;
      const cw = 512, ch = Math.max(28, Math.round((512 * ph) / pw));
      const tex = canvasTexture(cw, ch, (g, w, h) => {
        g.fillStyle = hex;
        g.fillRect(0, 0, w, h);
        g.fillStyle = 'rgba(255,255,255,0.16)';
        g.fillRect(0, 0, w, Math.max(2, h * 0.07));
        g.fillStyle = 'rgba(0,0,0,0.20)';
        g.fillRect(0, h - Math.max(2, h * 0.07), w, Math.max(2, h * 0.07));
        if (name) {
          g.fillStyle = '#f5f2ea';
          g.font = '700 ' + Math.round(h * 0.52) + 'px system-ui, sans-serif';
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          let txt = name;
          while (txt.length > 2 && g.measureText(txt).width > w - 30) txt = txt.slice(0, -2) + '…';
          g.fillText(txt, w / 2, h / 2 + h * 0.04);
        }
      }, true);
      signTextures.push(tex);
      const pg = new THREE.PlaneGeometry(pw, ph);
      pg.setAttribute('aBuilding',
        new THREE.BufferAttribute(new Float32Array(pg.attributes.position.count).fill(bi), 1));
      const pm = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide });
      const pmesh = new THREE.Mesh(pg, pm);
      pmesh.name = 'pavilion-sign';
      pmesh.userData.isDetail = true;
      pmesh.position.set(cxx + e.nx * (CANOPY + 0.08), fasciaY0 + slabT / 2, czz + e.nz * (CANOPY + 0.08));
      pmesh.rotation.y = Math.atan2(e.nx, e.nz);
      signMeshes.push(pmesh);
    }
  }

  // ------------------------------------------------------------------ clădiri

  // Optional `opts.skip(b, i)` predicate: buildings it returns true for emit no
  // geometry at all, but keep their slot in the list so aBuilding indices,
  // pick() and per-building ranges stay aligned with the full `buildings` array.
  // Used by app.js so facades.js can own blocks-of-flats without double walls.
  const skipFn = typeof opts.skip === 'function' ? opts.skip : null;

  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (skipFn && b && skipFn(b, i)) continue;
    if (!b || !Array.isArray(b.ring) || b.ring.length < 3) continue;
    const ring = b.ring;
    const holes = Array.isArray(b.holes)
      ? b.holes.filter((h) => Array.isArray(h) && h.length >= 3) : [];
    // seed must stay UNSIGNED: `hashStr | 0` could go negative and make
    // `PALETTE[seed % n]` undefined (index -k), silently breaking colors
    const seed = hashStr(String(b.id == null ? i : b.id));
    const y0 = Math.max(b.minH || 0, 0);
    const y1 = typeof b.h === 'number' ? b.h : y0 + 3;
    const wallH = y1 - y0;
    if (wallH < 0.3) continue;

    const type = b.type || 'yes';
    const area = Math.abs(signedArea2(ring));
    const isHouse = HOUSE_TYPES.has(type);
    const isBlock = BLOCK_TYPES.has(type) ||
      (type === 'yes' && ((b.levels || 0) >= 4 || wallH >= 12));
    const isComm = COMM_TYPES.has(type);
    const isSchool = type === 'school' || type === 'university' || type === 'kindergarten';
    const isChurch = type === 'church' || type === 'cathedral' || type === 'chapel';
    const isGarage = type === 'garage' || type === 'garages' || type === 'shed';
    const isTiny = type === 'kiosk' || type === 'hut' || type === 'roof';

    // ---- paleta clădirii
    let wallHex;
    if (isBlock) wallHex = BLOCK_COLORS[seed % BLOCK_COLORS.length];
    else if (isHouse) wallHex = HOUSE_COLORS[seed % HOUSE_COLORS.length];
    else if (isComm) wallHex = COMM_COLORS[seed % COMM_COLORS.length];
    else if (isSchool) wallHex = SCHOOL_COLORS[seed % SCHOOL_COLORS.length];
    else if (isChurch) wallHex = CHURCH_COLORS[seed % CHURCH_COLORS.length];
    else if (isGarage) wallHex = GARAGE_COLORS[seed % GARAGE_COLORS.length];
    else wallHex = BLOCK_COLORS[(seed >> 3) % BLOCK_COLORS.length];
    // NOTE: colorOf returns a SHARED scratch Color — always clone what we keep
    const wallCol = colorOf(wallHex, 0.93 + 0.13 * h2(seed, 1)).clone();
    const wallColRaw = wallCol.clone();
    const plinthCol = wallCol.clone().multiplyScalar(0.66).lerp(GREY60, 0.25);
    const detCol = wallCol.clone().multiplyScalar(0.85);
    const roofCol = colorOf(
      isChurch
        ? (h2(seed, 5) < 0.6 ? SLATE_COLORS[seed % SLATE_COLORS.length]
          : TILE_COLORS[seed % TILE_COLORS.length])
        : TILE_COLORS[(seed >> 2) % TILE_COLORS.length],
      0.92 + 0.16 * h2(seed, 6));
    const roofColRaw = roofCol.clone();

    // ---- etaje
    let levels = b.levels && b.levels > 0 ? Math.round(b.levels) : 0;
    if (!levels) levels = clamp(Math.round(wallH / 3), 1, 30);
    const storeyH = wallH / levels;

    // ---- muchii pereți (exterior + guri), normală spre afară / spre curte
    function wallEdges(r, isOuter) {
      const edges = [];
      const n = r.length;
      const ccw = signedArea2(r) >= 0;
      const flip = ccw !== isOuter; // exterior: CCW; guri: CW
      for (let k = 0; k < n; k++) {
        const p = r[k], q = r[(k + 1) % n];
        const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (L < 0.08) continue;
        const dx = (q[0] - p[0]) / L, dy = (q[1] - p[1]) / L;
        // normală în planul datelor: (dy,-dx) pentru CCW; se inversă pentru CW
        let nx = dy, ny = -dx;
        if (flip) { nx = -nx; ny = -ny; }
        edges.push({
          x0: p[0], z0: -p[1], x1: q[0], z1: -q[1], L,
          dx, dz: -dy,           // direcția în lume (X=x, Z=-y)
          nx, nz: -ny,           // normala în lume
        });
      }
      return edges;
    }

    const edges = wallEdges(ring, true);
    const holeEdges = holes.length ? holes.reduce((acc, h) => acc.concat(wallEdges(h, false)), []) : [];

    // ---- pavilion comercial (retail/commercial joase): ~4,5 m înălțime,
    // acoperiș plat a cărui margine ieșe ~2,5 m ca consola (canopy) peste
    // trotuarul fronturilor cu fața la stradă, coloane rotunjiri sub muchia
    // consolei, vitrină lungă întunecată cu anvelope la ~2,5 m și table de
    // magazin colorate pe fațada consolei. Înlocuiește integral traseul clădirii
    // standard (pereți pe etaje + ferestre + acoperiș), păstrând indexul aBuilding.
    const isPavilion = (type === 'retail' || type === 'commercial') && wallH <= 9.5;
    if (isPavilion) {
      buildPavilion(ring, edges, seed, i, y0, wallH);
      continue;
    }

    // ---- o bandă de zid (un etaj, un perete), cu uv în metri / FACADE_TILE
    function wallBand(e, ya, yb2, col, uOff) {
      if (yb2 - ya < 0.02) return;
      const t = FACADE_TILE;
      quad(bWall,
        [e.x0, ya, e.z0], [e.x1, ya, e.z1], [e.x1, yb2, e.z1], [e.x0, yb2, e.z0],
        [e.nx, 0, e.nz], col, i,
        [[uOff / t, ya / t], [(uOff + e.L) / t, ya / t],
         [(uOff + e.L) / t, yb2 / t], [uOff / t, yb2 / t]]);
    }

    // ---- rând de ferestre pe un etaj, de-a lungul unui perete
    function facadeWindows(e, ya, yb2, opt) {
      if (e.L < opt.spacing * 0.9 || yb2 - ya < opt.sill + opt.winH + 0.25) return;
      const nBays = Math.max(1, Math.round(e.L / opt.spacing));
      const margin = Math.min(1.4, e.L / (2 * nBays));
      const usable = e.L - 2 * margin;
      const yw0 = ya + opt.sill;
      const yw1 = Math.min(ya + opt.sill + opt.winH, yb2 - 0.15);
      if (yw1 - yw0 < 0.5) return;
      for (let k = 0; k < nBays; k++) {
        const t = nBays === 1 ? e.L / 2 : margin + (usable * k) / (nBays - 1);
        const cx = e.x0 + e.dx * t, cz = e.z0 + e.dz * t;
        const rr = h2(seed + i * 131, k * 31 + Math.round(ya * 7) + (opt.tag || 0) * 977);
        const bk = (night && rr < opt.litFrac) ? bLit : bGlass;
        windowQuad(bk, cx, cz, e.dx, e.dz, e.nx, e.nz, opt.winW, yw0, yw1, i, 0.05);
      }
    }

    // ---- pereți pe benzi + ferestre
    let uAcc = 0;
    const litFrac = 0.32 + 0.2 * h2(seed, 11);
    for (const e of edges.concat(holeEdges)) {
      for (let f = 0; f < levels; f++) {
        const ya = y0 + f * storeyH;
        const yb2 = f === levels - 1 ? y1 : ya + storeyH;
        const isGround = f === 0;
        wallBand(e, ya, yb2, isGround ? plinthCol : wallCol, uAcc);
        if (wallH >= 2.2 && !isTiny) {
          if (isComm && isGround && e.L > 2.2) {
            // vitrină: sticlă mare la parter, cu goluri între panele (anvelope)
            const gh = Math.min(4.0, storeyH * 0.92);
            const nPan = Math.max(1, Math.round(e.L / 2.6));
            const pw = Math.max((e.L - 0.8) / nPan - 0.18, 0.6);
            for (let k = 0; k < nPan; k++) {
              const t = 0.4 + (e.L - 0.8) * (k + 0.5) / nPan;
              const cx = e.x0 + e.dx * t, cz = e.z0 + e.dz * t;
              const bk = (night && h2(seed + i * 131, k * 57) < 0.55) ? bLit : bGlass;
              windowQuad(bk, cx, cz, e.dx, e.dz, e.nx, e.nz, pw,
                ya + 0.25, Math.min(ya + gh, yb2 - 0.2), i, 0.05);
            }
          } else if (isSchool) {
            // benzi regulate de ferestre, una pe etaj
            facadeWindows(e, ya, yb2,
              { spacing: 2.3, winW: 1.9, winH: 1.5, sill: 0.95, tag: f, litFrac });
          } else if (isChurch && !isGround) {
            facadeWindows(e, ya, yb2, {
              spacing: 3.4, winW: 0.95,
              winH: Math.min(2.3, storeyH - 1.1), sill: 0.7, tag: f, litFrac,
            });
          } else {
            // blocuri / yes / case / rest: ferestre dimensionate pe tip
            facadeWindows(e, ya, yb2, isBlock || type === 'yes'
              ? { spacing: 3.1, winW: 1.35, winH: 1.55, sill: 0.9, tag: f, litFrac }
              : { spacing: 2.9, winW: 1.15, winH: 1.35, sill: 0.85, tag: f, litFrac });
          }
        }
      }
      uAcc += e.L;
    }

    // ---- balcoane la blocuri: coloane pe goluri, pe toate etajele de Sus
    if (isBlock && levels >= 2) {
      for (const e of edges) {
        if (e.L < 8 || h2(seed + i * 131, 3) < 0.35) continue; // nu toate fronturile
        const nBays = Math.max(1, Math.round(e.L / 3.1));
        const margin = Math.min(1.4, e.L / (2 * nBays));
        for (let k = 0; k < nBays; k++) {
          if (h2(seed + i * 131, k * 17 + 5) < 0.4) continue; // unele goluri lipsesc
          const t = nBays === 1 ? e.L / 2 : margin + (e.L - 2 * margin) * k / (nBays - 1);
          const cx = e.x0 + e.dx * t, cz = e.z0 + e.dz * t;
          const enclosed = h2(seed + i * 131, k * 19 + 9) < 0.3;
          for (let f = 1; f < levels; f++) {
            const ya = y0 + f * storeyH;
            const litPick = night && h2(seed + i * 131, f * 23 + k * 29) < 0.3;
            balcony(cx, cz, e.dx, e.dz, e.nx, e.nz, ya, storeyH,
              Math.min(2.5, (e.L / nBays) * 0.82), enclosed, litPick, i, wallColRaw);
          }
        }
      }
    }

    // ---- intrări la blocuri / școli / comercial / biserici
    if ((isBlock || isSchool || isComm || isChurch) && edges.length) {
      let bi2 = 0;
      for (let k = 1; k < edges.length; k++) if (edges[k].L > edges[bi2].L) bi2 = k;
      const e = edges[bi2];
      if (e.L > 4) {
        const t = 0.3 + 0.4 * h2(seed, 21);
        entrance(e.x0 + e.dx * e.L * t, e.z0 + e.dz * e.L * t, e.dx, e.dz, e.nx, e.nz, i);
        if (e.L > 18) {
          const t2 = t > 0.5 ? 0.2 : 0.8;
          entrance(e.x0 + e.dx * e.L * t2, e.z0 + e.dz * e.L * t2, e.dx, e.dz, e.nx, e.nz, i);
        }
      }
    }

    // ---- acoperiș
    const bbox = (() => {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of ring) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
      return { minX, maxX, minY, maxY };
    })();

    // Formă simplă: 4-6 vârfuri, convexă, acoperă ~bbox (pentru acoperiș în pantă)
    function isSimpleFootprint() {
      const n = ring.length;
      if (n < 4 || n > 6 || holes.length) return false;
      let sign = 0;
      for (let k = 0; k < n; k++) {
        const a = ring[k], b2 = ring[(k + 1) % n], c = ring[(k + 2) % n];
        const cr = (b2[0] - a[0]) * (c[1] - b2[1]) - (b2[1] - a[1]) * (c[0] - b2[0]);
        if (Math.abs(cr) > 1e-9) {
          const s = cr > 0 ? 1 : -1;
          if (sign === 0) sign = s;
          else if (s !== sign) return false;
        }
      }
      const bboxArea = (bbox.maxX - bbox.minX) * (bbox.maxY - bbox.minY);
      return bboxArea > 0 && area / bboxArea > 0.8;
    }

    if (isChurch) {
      // corp cu acoperiș în pantă + turn cu piramidă și cruce
      pitchedRoof(bbox.minX, -bbox.maxY, bbox.maxX, -bbox.minY, y1, i,
        roofColRaw, wallColRaw, seed, false);
      const corner = seed % 4;
      const tw = 5.2;
      const tx0 = (corner === 0 || corner === 3) ? bbox.minX : bbox.maxX - tw;
      // colțurile 2/3 sunt la Sud: în lume Z = -y, deci marginea de sud a
      // conturului e la Z = -bbox.minY; turnul [tz0, tz0+tw] trebuie să înceapă
      // cu tw mai devreme ca să stea în interiorul conturului (nu complet în
      // afara lui, la sud)
      const tz0 = (corner === 0 || corner === 1) ? -bbox.maxY : -bbox.minY - tw;
      const towerH = y1 + 7 + 7 * h2(seed, 31);
      _c2.copy(wallColRaw).multiplyScalar(0.98);
      axisBox(bWall, tx0, y0, tz0, tx0 + tw, towerH, tz0 + tw, _c2, i);
      // ferestre turn
      for (let f = 0; f < 2; f++) {
        const wy = y1 + 1.5 + f * 3.2;
        if (wy + 1.6 > towerH - 0.5) break;
        const cxx = tx0 + tw / 2, czz = tz0 + tw / 2;
        windowQuad(bGlass, cxx, tz0 + tw + 0.05, 1, 0, 0, 1, 0.8, wy, wy + 1.6, i, 0.05);
        windowQuad(bGlass, cxx, tz0 - 0.05, 1, 0, 0, -1, 0.8, wy, wy + 1.6, i, 0.05);
        windowQuad(bGlass, tx0 - 0.05, czz, 0, 1, -1, 0, 0.8, wy, wy + 1.6, i, 0.05);
        windowQuad(bGlass, tx0 + tw + 0.05, czz, 0, 1, 1, 0, 0.8, wy, wy + 1.6, i, 0.05);
      }
      // piramidă + cruce
      const apexY = towerH + 3.6;
      const cx2 = tx0 + tw / 2, cz2 = tz0 + tw / 2;
      _c2.copy(roofColRaw).multiplyScalar(0.8);
      const cA = [tx0 - 0.25, towerH, tz0 - 0.25], cB = [tx0 + tw + 0.25, towerH, tz0 - 0.25];
      const cC = [tx0 + tw + 0.25, towerH, tz0 + tw + 0.25], cD = [tx0 - 0.25, towerH, tz0 + tw + 0.25];
      const ap = [cx2, apexY, cz2];
      tri(bRoof, cA, cB, ap, faceN(cA, cB, ap), _c2, i, null);
      tri(bRoof, cB, cC, ap, faceN(cB, cC, ap), _c2, i, null);
      tri(bRoof, cC, cD, ap, faceN(cC, cD, ap), _c2, i, null);
      tri(bRoof, cD, cA, ap, faceN(cD, cA, ap), _c2, i, null);
      _c.set('#d8cfa8');
      axisBox(bDet, cx2 - 0.06, apexY, cz2 - 0.06, cx2 + 0.06, apexY + 1.3, cz2 + 0.06, _c, i);
      axisBox(bDet, cx2 - 0.45, apexY + 0.85, cz2 - 0.05, cx2 + 0.45, apexY + 0.97, cz2 + 0.05, _c, i);
    } else if (isHouse && isSimpleFootprint() && wallH >= 2.4) {
      // creastă dacă forma e alungită, altfel în four-hips
      const bx = bbox.maxX - bbox.minX, bz = bbox.maxY - bbox.minY;
      const hip = Math.max(bx, bz) / Math.max(Math.min(bx, bz), 0.01) < 1.55;
      pitchedRoof(bbox.minX, -bbox.maxY, bbox.maxX, -bbox.minY, y1, i,
        roofColRaw, wallColRaw, seed, hip);
    } else {
      // acoperiș plat + parapet (+ cubic lift la blocuri înalte)
      flatRoof(ring, holes, y1, i,
        colorOf('#b9b4a8', 0.95 + 0.1 * h2(seed, 41)),
        detCol, isBlock && levels >= 3, seed);
    }
  }

  // ------------------------------------------------------------------ mesh-uri
  const group = new THREE.Group();
  group.name = 'detailed-buildings';
  const geometries = [];
  const materials = [];

  function addMesh(bk, name, mat) {
    if (!bk.bi.length) return null;
    const g = bucketGeometry(bk, name);
    const m = new THREE.Mesh(g, mat);
    m.name = name;
    group.add(m);
    geometries.push(g);
    return m;
  }

  const wallMat = new THREE.MeshLambertMaterial({
    vertexColors: true, map: facadeTex, side: THREE.DoubleSide,
  });
  const roofMat = new THREE.MeshLambertMaterial({
    vertexColors: true, map: roofTex, side: THREE.DoubleSide,
  });
  const detMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const glassMat = new THREE.MeshLambertMaterial({
    map: glassTex, side: THREE.DoubleSide,
    color: night ? new THREE.Color('#8b98a6') : WHITE.clone(),
  });
  const litMat = new THREE.MeshLambertMaterial({
    map: litTex, side: THREE.DoubleSide,
    emissive: new THREE.Color('#ffb45e'), emissiveIntensity: night ? 1.15 : 0.0,
    // ferit ferestrele de tone mapping: ACES le stinge la distanță de overview;
    // fără el, geamurile aprinse rămân vizibil cald ca în referința veche
    toneMapped: false,
  });
  materials.push(wallMat, roofMat, detMat, glassMat, litMat);

  addMesh(bWall, 'bld-walls', wallMat);
  addMesh(bRoof, 'bld-roofs', roofMat);
  addMesh(bDet, 'bld-detail', detMat);
  addMesh(bGlass, 'bld-glass', glassMat);
  if (night) addMesh(bLit, 'bld-lit', litMat);

  // tablele de pavilion: mesh-uri proprii în group (pick + highlight prin
  // aBuilding; culorile de highlight le sar peste pentru că nu au vertex-color)
  for (const m of signMeshes) {
    group.add(m);
    geometries.push(m.geometry);
    materials.push(m.material);
  }

  // ------------------------------------------------------------------ pick
  // intersection = obiect de la Raycaster (are .object și .face); întoarce
  // indexul clădirii sau -1.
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
    for (const t of signTextures) t.dispose();
    facadeTex.dispose();
    roofTex.dispose();
    glassTex.dispose();
    litTex.dispose();
    group.clear();
  }

  return { group, pick, dispose };
}