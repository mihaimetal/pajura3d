// web/textures.js — texturi procedurale pentru suprafețele vizualizatorului
// Pajura (iarbă, asfalt cu marcaje, paving, parcare, beton, cer zi/noapte).
//
// Totul e desenat pe canvas (fără imagini externe), cu zgomot pe canvas-uri
// mici care se tilează. createSurfaces(THREE, {anisotropy}) întoarce:
//
//   mats:  rol -> { day: Material, night: Material }
//          roluri: ground, district, roadMajor, roadMinor, roadService,
//                  roadPaving, rail, areaGrass, areaParking, areaConcrete,
//                  areaWater, stopPad
//   skyDay / skyNight: CanvasTexture cu gradient vertical (scene.background)
//   dispose()
//
// Convenții UV (partecea le setează):
//   ground: uv 0..1 pe planul de 16 km, repeat = 16000/24
//   district / areas / paving: uv metric (metri), repeat = 1/til
//   roads modul „width": u = metri de-a lungul, v = 0..1 pe lățimea full
//     (marcaje relative la lățime); repeat.x = 1/til
//   roads modul „metric": u, v în metri; repeat = 1/til
//
// Coordonate: datele din scene.json sunt [x est, y nord] în metri; lumea
// three.js e X = x, Z = -y (nordul spre -Z), Y = înălțime — la fel ca app.js.

// ------------------------------------------------------------------ zgomot

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// zgomot valori periodic size×size, eșantionat biliniar în [0,1)²
function valueNoise(seed, size) {
  const r = rng(seed);
  const g = new Float32Array(size * size);
  for (let i = 0; i < g.length; i++) g[i] = r();
  const wrap = (v) => ((v % size) + size) % size;
  return (u, v) => {
    const x = u * size, y = v * size;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = x - x0, fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = g[wrap(y0) * size + wrap(x0)];
    const b = g[wrap(y0) * size + wrap(x0 + 1)];
    const c = g[wrap(y0 + 1) * size + wrap(x0)];
    const d = g[wrap(y0 + 1) * size + wrap(x0 + 1)];
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
}

// fbm din 3-4 octave; fn(u, v) -> [0,1]
function fbm3(seed, size) {
  const n1 = valueNoise(seed, size);
  const n2 = valueNoise(seed + 101, size * 2);
  const n3 = valueNoise(seed + 202, size * 4);
  return (u, v) => n1(u, v) * 0.55 + n2(u, v) * 0.3 + n3(u, v) * 0.15;
}

// ------------------------------------------------------------------ factory

export function createSurfaces(THREE, opts = {}) {
  const aniso = Math.max(1, Math.min(opts.anisotropy || 4, 8));
  const textures = [];
  const materials = [];

  function makeTex(w, h, draw, seed) {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    draw(ctx, w, h);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = aniso;
    if (seed) t.name = 'tex-' + seed;
    textures.push(t);
    return t;
  }

  // pixel loop comun: fn(x, y, u, v) -> [r, g, b] (0..255)
  function pixels(ctx, w, h, fn) {
    const img = ctx.createImageData(w, h);
    const d = img.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = fn(x, y, x / w, y / h);
        const i = (y * w + x) * 4;
        d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp255 = (v) => v < 0 ? 0 : v > 255 ? 255 : v;
  const clamp01 = (v) => v < 0 ? 0 : v > 1 ? 1 : v;

  // ------------------------------------------------------------- iarbă
  // tile 24 m; verde cu pete mai galbene/mai închise + speckle fin
  const grassNoise = fbm3(11, 8);
  const grassPatch = fbm3(37, 4);
  function drawGrass(ctx, w, h) {
    const r = rng(7);
    const speck = new Float32Array(w * h);
    for (let i = 0; i < speck.length; i++) speck[i] = (r() - 0.5) * 22;
    pixels(ctx, w, h, (x, y, u, v) => {
      const n = grassNoise(u, v) - 0.5;          // -0.5..0.5-ish
      const p = grassPatch(u, v);                 // pete la scară mare
      let rr = 104 + n * 34, gg = 132 + n * 40, bb = 76 + n * 26;
      if (p > 0.62) { const t = (p - 0.62) / 0.38; rr = lerp(rr, 132, t); gg = lerp(gg, 138, t); bb = lerp(bb, 72, t); }
      else if (p < 0.34) { const t = (0.34 - p) / 0.34; rr = lerp(rr, 84, t); gg = lerp(gg, 110, t); bb = lerp(bb, 64, t); }
      const s = speck[y * w + x];
      return [clamp255(rr + s), clamp255(gg + s * 0.8), clamp255(bb + s * 0.6)];
    });
  }

  // ------------------------------------------------------------- asfalt
  // bază gri cărnos cu agregat, pete de reparație și fisuri subțiri
  function asphaltPixels(ctx, w, h, base, seed, tileU, tileV) {
    const n = fbm3(seed, 8);
    const patch = fbm3(seed + 55, 3);
    const r = rng(seed + 900);
    const speck = new Float32Array(w * h);
    for (let i = 0; i < speck.length; i++) speck[i] = (r() - 0.5) * 26;
    pixels(ctx, w, h, (x, y, u, v) => {
      const nn = n(u * (tileU / 12), v * (tileV / 12)) - 0.5;
      const p = patch(u, v);
      let rr = base[0] + nn * 18, gg = base[1] + nn * 18, bb = base[2] + nn * 19;
      if (p > 0.66) { const t = Math.min(1, (p - 0.66) / 0.34) * 0.5; rr = lerp(rr, base[0] + 16, t); gg = lerp(gg, base[1] + 15, t); bb = lerp(bb, base[2] + 14, t); }
      // pete de uzură mai închise (asfalt reformare/zone rulate), discrete
      if (p < 0.30) { const t = ((0.30 - p) / 0.30) * 0.4; rr = lerp(rr, base[0] - 9, t); gg = lerp(gg, base[1] - 9, t); bb = lerp(bb, base[2] - 9, t); }
      const s = speck[y * w + x];
      return [clamp255(rr + s), clamp255(gg + s), clamp255(bb + s * 1.1)];
    });
    // fisuri fine
    ctx.save();
    ctx.strokeStyle = 'rgba(30, 32, 36, 0.20)';
    ctx.lineWidth = 1;
    const rf = rng(seed + 31);
    for (let k = 0; k < 5; k++) {
      ctx.beginPath();
      let cx = rf() * w, cy = rf() * h;
      ctx.moveTo(cx, cy);
      for (let sgm = 0; sgm < 5; sgm++) {
        cx += (rf() - 0.5) * w * 0.3; cy += (rf() - 0.5) * h * 0.3;
        ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // asfalt major: + marcaje (bandă centrală întreruptă + linii de bord),
  // desenat în spațiul normalized-v (v = 0..1 pe lățimea străzii)
  function drawAsphaltMajor(ctx, w, h) {
    asphaltPixels(ctx, w, h, [62, 65, 70], 21, 9, 1);
    const wear = fbm3(77, 16);
    // bandă centrală: dash 3 m din 9 m (tilul orizontal = 9 m)
    const dashW = Math.round(w * (3 / 9));
    const dashA = 0.72 + 0.28 * wear(0.5, 0.5);
    ctx.fillStyle = `rgba(228, 223, 200, ${dashA.toFixed(3)})`;
    ctx.fillRect(0, Math.round(h * 0.4875), dashW, Math.max(1, Math.round(h * 0.025)));
    // linii de bord continue
    for (const [v0, v1] of [[0.030, 0.052], [0.948, 0.970]]) {
      for (let x = 0; x < w; x++) {
        const a = 0.66 + 0.30 * wear(x / w, 0.5);
        ctx.fillStyle = `rgba(224, 222, 208, ${a.toFixed(3)})`;
        ctx.fillRect(x, Math.round(h * v0), 1, Math.max(1, Math.round(h * (v1 - v0))));
      }
    }
  }

  // asfalt minor (rezidențial/local): doar uzură + pete, fără marcaje
  function drawAsphaltMinor(ctx, w, h) {
    asphaltPixels(ctx, w, h, [69, 71, 76], 43, 12, 1);
  }

  // asfalt service/construcții: mai pământos, gropițe
  function drawAsphaltService(ctx, w, h) {
    asphaltPixels(ctx, w, h, [88, 84, 76], 67, 8, 1);
    const r = rng(68);
    ctx.fillStyle = 'rgba(58, 54, 48, 0.35)';
    for (let k = 0; k < 14; k++) {
      const x = r() * w, y = r() * h, rad = 1 + r() * 2.5;
      ctx.beginPath(); ctx.ellipse(x, y, rad, rad * (0.6 + r() * 0.8), r() * 3, 0, 7); ctx.fill();
    }
  }

  // paving (trotuare): dale de beton 1.2 m cu borduri
  function drawPaving(ctx, w, h) {
    const n = fbm3(83, 8);
    const cell = fbm3(91, 4);
    const r = rng(84);
    const speck = new Float32Array(w * h);
    for (let i = 0; i < speck.length; i++) speck[i] = (r() - 0.5) * 16;
    pixels(ctx, w, h, (x, y, u, v) => {
      const nn = n(u, v) - 0.5;
      // variație pe daleă (2×2 dale per tile de 2.4 m)
      const ci = Math.floor(u * 2) * 2 + Math.floor(v * 2);
      const cv = cell(u * 2 + ci * 0.31, v * 2) - 0.5;
      const s = speck[y * w + x];
      let rr = 170 + nn * 14 + cv * 12 + s;
      let gg = 170 + nn * 14 + cv * 12 + s;
      let bb = 163 + nn * 13 + cv * 11 + s;
      return [clamp255(rr), clamp255(gg), clamp255(bb)];
    });
    // borduri de dale: linie la x=0 și y=0 (se Continuă la seam) + mijloc
    ctx.strokeStyle = 'rgba(112, 112, 106, 0.75)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(1, 0); ctx.lineTo(1, h);
    ctx.moveTo(0, 1); ctx.lineTo(w, 1);
    ctx.moveTo(Math.round(w / 2), 0); ctx.lineTo(Math.round(w / 2), h);
    ctx.moveTo(0, Math.round(h / 2)); ctx.lineTo(w, Math.round(h / 2));
    ctx.stroke();
  }

  // parcare: asfalt + linii albe de locuri (tile 5 m: 2 locuri × 5 m adâncime)
  function drawParking(ctx, w, h) {
    asphaltPixels(ctx, w, h, [59, 61, 66], 101, 5, 5);
    ctx.fillStyle = 'rgba(222, 222, 212, 0.88)';
    const lw = Math.max(2, Math.round(w * 0.022)); // ~0.11 m
    ctx.fillRect(0, 0, lw, h);                       // divizor la seamă
    ctx.fillRect(Math.round(w / 2) - lw / 2, 0, lw, h); // divizor mijloc (2.5 m)
    ctx.fillRect(0, 0, w, lw);                       // linia rândului
  }

  // pavajul de la stații (baia roșie de autobus din fotografii): asfalt închis
  // cu vopsea teracota atenuată, uzată — pete de asfalt prin vopsea, urme de
  // cauciuc și margini șterse
  function drawStopPad(ctx, w, h) {
    asphaltPixels(ctx, w, h, [60, 62, 66], 171, 6, 6);
    const wear = fbm3(173, 8);
    const wear2 = fbm3(177, 5);
    // strat de vopsea pe un canvas separat, cu alfa de uzură, compus peste
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const oc = off.getContext('2d');
    const img = oc.createImageData(w, h);
    const d = img.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = x / w, v = y / h;
        // vopsea teracota atenuată; uzura lasă asfaltul prin
        const n1 = wear(u, v), n2 = wear2(u * 2 % 1, v * 2 % 1);
        let a = 0.82 * clamp01((n1 - 0.34) / 0.3) * (0.55 + 0.45 * n2);
        // benzile de rulare (urme de cauciuc) mai șterse
        const track = Math.exp(-Math.pow((v - 0.32) / 0.13, 2)) +
          Math.exp(-Math.pow((v - 0.68) / 0.13, 2));
        a *= 1 - 0.45 * Math.min(1, track);
        // marginile de-a lungul benzii (v) mai șterse
        a *= 0.55 + 0.45 * Math.sin(Math.PI * clamp01(v * 1.15 - 0.07));
        const i = (y * w + x) * 4;
        // teracota atenuată, cu variație fină
        const tint = 0.9 + 0.2 * n2;
        d[i] = clamp255(152 * tint); d[i + 1] = clamp255(74 * tint);
        d[i + 2] = clamp255(58 * tint); d[i + 3] = clamp255(a * 255);
      }
    }
    oc.putImageData(img, 0, 0);
    ctx.drawImage(off, 0, 0);
    // reflexii/albii șterse rare (vopsea veche care se cojește)
    const r = rng(179);
    ctx.fillStyle = 'rgba(196, 190, 178, 0.16)';
    for (let k = 0; k < 26; k++) {
      const x = r() * w, y = r() * h, rad = 1 + r() * 3;
      ctx.beginPath(); ctx.ellipse(x, y, rad, rad * (0.5 + r()), r() * 3, 0, 7); ctx.fill();
    }
  }

  // beton (curți industriale/comerciale/shcoli): plăci cu dilatații + pete
  function drawConcrete(ctx, w, h) {
    const n = fbm3(121, 8);
    const stain = fbm3(133, 3);
    const r = rng(122);
    const speck = new Float32Array(w * h);
    for (let i = 0; i < speck.length; i++) speck[i] = (r() - 0.5) * 14;
    pixels(ctx, w, h, (x, y, u, v) => {
      const nn = n(u, v) - 0.5;
      const st = stain(u, v);
      let rr = 152 + nn * 16 + speck[y * w + x];
      let gg = 150 + nn * 16 + speck[y * w + x];
      let bb = 144 + nn * 15 + speck[y * w + x];
      if (st > 0.68) { const t = Math.min(1, (st - 0.68) / 0.32) * 0.35; rr = lerp(rr, 96, t); gg = lerp(gg, 94, t); bb = lerp(bb, 90, t); }
      return [clamp255(rr), clamp255(gg), clamp255(bb)];
    });
    ctx.strokeStyle = 'rgba(108, 106, 100, 0.7)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(1, 0); ctx.lineTo(1, h);
    ctx.moveTo(0, 1); ctx.lineTo(w, 1);
    ctx.stroke();
  }

  // ------------------------------------------------------------- texturi
  const T = 24; // tile iarbă (m)

  const grassTex = makeTex(256, 256, drawGrass, 'grass');
  // solul: plan de 16 km cu uv 0..1 -> tile la 24 m
  const groundTex = grassTex.clone();
  groundTex.repeat.set(16000 / T, 16000 / T);
  groundTex.needsUpdate = true;
  textures.push(groundTex);
  // câmpul de iarbă (cartier + zone verzi): uv metric în metri, tile la 24 m
  const grassFieldTex = grassTex.clone();
  grassFieldTex.repeat.set(1 / T, 1 / T);
  grassFieldTex.needsUpdate = true;
  textures.push(grassFieldTex);

  const majorTex = makeTex(128, 256, drawAsphaltMajor, 'major');
  majorTex.repeat.set(1 / 9, 1); // u: 9 m (un period de dash), v: normalized

  const minorTex = makeTex(128, 128, drawAsphaltMinor, 'minor');
  minorTex.repeat.set(1 / 12, 1);

  const serviceTex = makeTex(128, 128, drawAsphaltService, 'service');
  serviceTex.repeat.set(1 / 8, 1);

  const pavingTex = makeTex(128, 128, drawPaving, 'paving');
  pavingTex.repeat.set(1 / 2.4, 1 / 2.4); // uv metric

  const parkingTex = makeTex(128, 128, drawParking, 'parking');
  parkingTex.repeat.set(1 / 5, 1 / 5); // uv metric

  const concreteTex = makeTex(128, 128, drawConcrete, 'concrete');
  concreteTex.repeat.set(1 / 6, 1 / 6); // uv metric

  const padAsphalt = makeTex(128, 128, (c, w, h) => asphaltPixels(c, w, h, [60, 63, 68], 151, 6, 6), 'pad');
  padAsphalt.repeat.set(1 / 6, 1 / 6);

  const stopPadTex = makeTex(128, 128, drawStopPad, 'stoppad');
  stopPadTex.repeat.set(1 / 6, 1 / 6);

  // ------------------------------------------------------------- cer
  // 2:1 ca equirectangular (PMREM pentru env map); pe background e întins
  // pe tot ecranul — gradientul e vertical, deci aspectul orizontal nu contează
  function skyTexture(night) {
    return makeTex(1024, 512, (ctx, w, h) => {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      if (!night) {
        g.addColorStop(0.00, '#4f8ad0');
        g.addColorStop(0.45, '#9cc2e4');
        g.addColorStop(0.78, '#d8e5ee');
        g.addColorStop(1.00, '#e9eef0');
      } else {
        // dark blue overhead, cooling to the horizon, then a thin warm
        // orange city-glow band at the very bottom (screen bottom)
        g.addColorStop(0.00, '#04070d');
        g.addColorStop(0.52, '#0c1422');
        g.addColorStop(0.80, '#1a2438');
        g.addColorStop(0.92, '#2e3450');
        g.addColorStop(0.975, '#5f4630');
        g.addColorStop(1.00, '#77522f');
      }
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      if (night) {
        // stele: puncte slabe în 70% de sus
        const r = rng(555);
        for (let i = 0; i < 900; i++) {
          const x = r() * w, y = r() * h * 0.7;
          const a = 0.25 + r() * 0.6;
          ctx.fillStyle = `rgba(220, 228, 255, ${a.toFixed(2)})`;
          ctx.fillRect(x, y, 1.5, 1.5);
        }
      }
    }, night ? 'sky-night' : 'sky-day');
  }
  const skyDay = skyTexture(false);
  const skyNight = skyTexture(true);
  skyDay.wrapS = skyDay.wrapT = THREE.ClampToEdgeWrapping;
  skyNight.wrapS = skyNight.wrapT = THREE.ClampToEdgeWrapping;

  // ------------------------------------------------------------- materiale
  // night tints: streets/concrete/pads lean slightly warm (street-light
  // ambience), grass/water/rail stay cool under the moon
  const NIGHT_TINT = {
    road: '#62605a',
    grass: '#49544b',
    concrete: '#5e5b54',
    water: '#152438',
    rail: '#4e565f',
    pad: '#5a4438',
  };

  function lam(map, extra) {
    const m = new THREE.MeshLambertMaterial(Object.assign(map ? { map } : {}, extra || {}));
    materials.push(m);
    return m;
  }

  // MeshStandardMaterial pentru suprafețele de drum/parcare/pavaj: rugozitate
  // mare (asfalt mat, uzat), fără metalism; primește și ea vertexColors/night.
  function std(map, rough, extra) {
    const m = new THREE.MeshStandardMaterial(Object.assign({
      map: map || null, roughness: rough, metalness: 0,
    }, extra || {}));
    materials.push(m);
    return m;
  }

  const mats = {
    ground: {
      day: lam(groundTex),
      night: lam(groundTex, { color: NIGHT_TINT.grass }),
    },
    district: {
      day: lam(grassFieldTex),
      night: lam(grassFieldTex, { color: NIGHT_TINT.grass }),
    },
    roadMajor: {
      day: std(majorTex, 0.92, { vertexColors: true, side: THREE.DoubleSide }),
      night: std(majorTex, 0.92, { vertexColors: true, side: THREE.DoubleSide, color: NIGHT_TINT.road }),
    },
    roadMinor: {
      day: std(minorTex, 0.93, { vertexColors: true, side: THREE.DoubleSide }),
      night: std(minorTex, 0.93, { vertexColors: true, side: THREE.DoubleSide, color: NIGHT_TINT.road }),
    },
    roadService: {
      day: std(serviceTex, 0.9, { vertexColors: true, side: THREE.DoubleSide }),
      night: std(serviceTex, 0.9, { vertexColors: true, side: THREE.DoubleSide, color: NIGHT_TINT.road }),
    },
    roadPaving: {
      day: std(pavingTex, 0.95, { vertexColors: true, side: THREE.DoubleSide }),
      night: std(pavingTex, 0.95, { vertexColors: true, side: THREE.DoubleSide, color: NIGHT_TINT.road }),
    },
    rail: {
      day: lam(null, { vertexColors: true, side: THREE.DoubleSide }),
      night: lam(null, { vertexColors: true, side: THREE.DoubleSide, color: NIGHT_TINT.rail }),
    },
    areaGrass: {
      // polygonOffset (tie-breaker only; areas also sit >= 0.25 m below
      // streets): flat area ribbons never win a depth tie against a road
      day: lam(grassFieldTex, { vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      night: lam(grassFieldTex, { color: NIGHT_TINT.grass, vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    },
    areaParking: {
      day: std(parkingTex, 0.9, { vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      night: std(parkingTex, 0.9, { color: NIGHT_TINT.road, vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    },
    areaConcrete: {
      day: lam(concreteTex, { vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      night: lam(concreteTex, { color: NIGHT_TINT.concrete, vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    },
    areaWater: {
      day: lam(null, { color: '#6fa3c7', side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      night: lam(null, { color: NIGHT_TINT.water, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    },
    stopPad: {
      day: std(stopPadTex, 0.88, { side: THREE.DoubleSide }),
      night: std(stopPadTex, 0.88, { color: NIGHT_TINT.pad, side: THREE.DoubleSide }),
    },
  };

  function dispose() {
    for (const t of textures) t.dispose();
    for (const m of materials) m.dispose();
    textures.length = 0;
    materials.length = 0;
  }

  return { mats, skyDay, skyNight, dispose };
}
