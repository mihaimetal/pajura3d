// web/flycam.js — cameră liberă „ca în Unreal Engine" (fly camera).
//
// Înlocuiește OrbitControls: camera nu se mai învârte în jurul unui punct fix
// (lookAt), ci zboară liberă. Privirea (yaw/pitch) se rotește înlocul locului
// la drag cu butonul stâng al mouse-ului (sau un deget pe touch), ca în
// editorul UE; drag cu butonul dreapta deplasează camera lateral („agăță"
// scena), butonul mijlociu și rotița împing înainte/înapoi de-a lungul axului
// camerei. WASD (săgeți) zboară în direcția privirii, Q/E (+Space) jos/sus,
// Shift înmulțește viteza. Mișcarea și rotița au inerție (netezire
// exponențială); privirea e aproape directă (netezire fină).
//
// Convenții ca în restul vizualizerului: nordul e -Z, Y sus. yaw = 0 privește
// spre -Z (nord), yaw crescător intoarce spre stânga (anti-orar din sus);
// pitch > 0 privește în sus.
//
// API (folosit de app.js):
//   update(dt)                   integratează input-ul (bucla de desen)
//   enabled                      false în mod pieton (input ignorat)
//   lookAt(point)                orientare instantanee către un punct
//   setAngles(yaw, pitch, imm)   unghiuri; imm = fără netezire + oprește inerția
//   yaw / pitch                  unghiurile curente (citire)
//   anglesForDir(dir)            [yaw, pitch] pentru privirea de-a lungul lui dir
//   forwardDir(out)              direcția unitară a privirii curente
//   focusPoint(out)              punct în fața camerei (centrul umbrelor)
//   faceNorth()                  rotire lină a privirii spre nord (-Z)
//   setBounds(b)                 limitele spațiului de zbor {minX,maxX,minZ,maxZ}
//   addEventListener('start'|'end', fn)  drag început/sfârșit
//   dispose()

const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

export function createFlyCamera(THREE, camera, dom, opts = {}) {
  const clamp = THREE.MathUtils.clamp;
  const TWO_PI = Math.PI * 2;
  const PITCH_MAX = Math.PI / 2 - 0.01; // quasi-vertical, fără gimbal lock

  // ------------------------------------------------------------------ stare
  let enabled = true;
  let yaw = 0, pitch = 0;           // curente (neterminate către ținte)
  let tYaw = 0, tPitch = 0;         // țintele din input
  const vel = new THREE.Vector3();       // viteza de zbor (m/s), netezită
  const wheelVel = new THREE.Vector3();  // impulsul rotiței, se stinge
  const fwd = new THREE.Vector3();
  const rightV = new THREE.Vector3();
  const wish = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');

  let bounds = { minX: -Infinity, maxX: Infinity, minZ: -Infinity, maxZ: Infinity };
  const minY = opts.minY != null ? opts.minY : 1.2;
  const maxY = opts.maxY != null ? opts.maxY : 3000;
  const onInput = typeof opts.onInput === 'function' ? opts.onInput : null;

  const dispatcher = new THREE.EventDispatcher();
  const fire = (type) => dispatcher.dispatchEvent({ type });

  // pornim din orientarea curentă a camerei (plăceri externe posibile)
  euler.setFromQuaternion(camera.quaternion, 'YXZ');
  yaw = tYaw = euler.y;
  pitch = tPitch = euler.x;

  function apply() {
    euler.set(pitch, yaw, 0);
    camera.quaternion.setFromEuler(euler);
  }

  function forwardDir(out) {
    const cp = Math.cos(pitch);
    return out.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
  }

  // [yaw, pitch] pentru care forwardDir e dir (dir unitar)
  function anglesForDir(d) {
    return [Math.atan2(-d.x, -d.z), Math.asin(clamp(d.y, -1, 1))];
  }

  function setAngles(y, p, immediate) {
    yaw = y;
    pitch = clamp(p, -PITCH_MAX, PITCH_MAX);
    tYaw = y;
    tPitch = pitch;
    if (immediate) {
      // repornire externă (vederi, zbor căutare): anulează inerția
      vel.set(0, 0, 0);
      wheelVel.set(0, 0, 0);
      apply();
    }
  }

  function lookAt(pt) {
    tmp.copy(pt).sub(camera.position);
    if (tmp.lengthSq() < 1e-12) return;
    tmp.normalize();
    const a = anglesForDir(tmp);
    setAngles(a[0], a[1], true);
  }

  // rotire lină a privirii spre nord: cel mai apropiat multiplu de 2π al
  // yaw-ului curent (poziția și înclinația se păstrează)
  function faceNorth() {
    tYaw = Math.round(yaw / TWO_PI) * TWO_PI;
    tPitch = pitch;
  }

  // Punct în fața camerei, pentru centrul mapei de umbre: intersecția privirii
  // cu planul solului (y = 0) dacă o atinge în 4 km, altfel un punct la
  // distanța proportionată cu altitudinea. y se limitează la [0, 250], ca
  // vechea țintă de OrbitControls.
  function focusPoint(out) {
    forwardDir(fwd);
    const p = camera.position;
    if (fwd.y < -1e-4) {
      const t = -p.y / fwd.y;
      if (t > 0 && t < 4000) {
        out.copy(p).addScaledVector(fwd, t);
        out.y = 0;
        return out;
      }
    }
    const d = clamp(p.y * 1.7 + 70, 90, 1800);
    out.copy(p).addScaledVector(fwd, d);
    out.y = clamp(out.y, 0, 250);
    return out;
  }

  // ------------------------------------------------------------------ pointer
  let dragId = null, dragBtn = -1, lastX = 0, lastY = 0;
  const touches = new Map();   // pointerId -> {x, y} (doar touch)
  let pinch = null;            // {cx, cy, dist} din gestul anterior cu 2 degete

  const lookRadPerPx = () =>
    TWO_PI * 0.85 / Math.max(dom.clientHeight || 600, 300);

  // stil FPS/UE: trage dreapta -> privirea spre dreapta; sus -> în sus
  function lookBy(dx, dy) {
    const k = lookRadPerPx();
    tYaw -= dx * k;
    tPitch = clamp(tPitch - dy * k, -PITCH_MAX, PITCH_MAX);
  }

  // rata de deplasare (m/px) pentru pan/dolly, în funcție de altitudine
  const mPerPx = () => clamp(0.02 + camera.position.y * 0.0022, 0.03, 2);

  // camera se mută opus drag-ului în spațiul ecranului („agăță" scena)
  function panBy(dx, dy) {
    const s = mPerPx();
    rightV.set(Math.cos(yaw), 0, -Math.sin(yaw));
    camera.position.addScaledVector(rightV, -dx * s);
    camera.position.addScaledVector(tmp.set(-Math.sin(yaw), 0, -Math.cos(yaw)), dy * s);
    vel.set(0, 0, 0);
  }

  function dollyBy(dy) {
    forwardDir(fwd);
    camera.position.addScaledVector(fwd, -dy * mPerPx()); // drag sus = înainte
    vel.set(0, 0, 0);
  }

  function onWheel(e) {
    if (!enabled) return;
    e.preventDefault();
    if (onInput) onInput();
    let d = e.deltaY;
    if (e.deltaMode === 1) d *= 16;         // linii -> px
    else if (e.deltaMode === 2) d *= 100;   // pagini -> px (aproximativ)
    const notches = clamp(-d / 100, -4, 4); // ~100 px („scrituri") pe notch;
    // scroll sus (d < 0) = înainte, convention UE/OrbitControls
    if (!notches) return;
    const step = clamp(camera.position.y * 0.22, 5, 260); // m pe notch
    forwardDir(fwd);
    // impuls care se stinge la 5/s: parcurge total notches * step metri
    wheelVel.addScaledVector(fwd, notches * step * 5);
  }

  function onPointerDown(e) {
    if (!enabled) return;
    if (e.pointerType === 'mouse') {
      if (dragId !== null) return;
      if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
      dragId = e.pointerId;
      dragBtn = e.button;
      lastX = e.clientX; lastY = e.clientY;
      try { dom.setPointerCapture(e.pointerId); } catch (err) { /* headless */ }
    } else {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      pinch = null;
    }
    fire('start');
  }

  function onPointerMove(e) {
    if (e.pointerType === 'mouse') {
      if (e.pointerId !== dragId || !enabled) return;
      const dx = e.clientX - lastX, dy = e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      if (onInput) onInput();
      if (dragBtn === 0) lookBy(dx, dy);
      else if (dragBtn === 2) panBy(dx, dy);
      else if (dragBtn === 1) dollyBy(dy);
      return;
    }
    const t = touches.get(e.pointerId);
    if (!t || !enabled) return;
    const dx = e.clientX - t.x, dy = e.clientY - t.y;
    t.x = e.clientX; t.y = e.clientY;
    if (onInput) onInput();
    if (touches.size === 1) {
      lookBy(dx, dy);
    } else if (touches.size === 2) {
      // două degete: mișcarea centrului = pan, pinch = înainte/înapoi
      let cx = 0, cy = 0;
      const pts = [];
      for (const p of touches.values()) { cx += p.x; cy += p.y; pts.push(p); }
      cx /= 2; cy /= 2;
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (pinch) {
        panBy(cx - pinch.cx, cy - pinch.cy);
        const dDist = dist - pinch.dist;
        if (dDist) {
          forwardDir(fwd);
          camera.position.addScaledVector(fwd, dDist * mPerPx() * 2.2);
          vel.set(0, 0, 0);
        }
      }
      pinch = { cx, cy, dist };
    }
  }

  function onPointerEnd(e) {
    if (e.pointerType === 'mouse') {
      if (e.pointerId !== dragId) return;
      dragId = null; dragBtn = -1;
      try { dom.releasePointerCapture(e.pointerId); } catch (err) { /* headless */ }
      fire('end');
      return;
    }
    touches.delete(e.pointerId);
    if (touches.size < 2) pinch = null;
    if (touches.size === 0) fire('end');
  }

  // ------------------------------------------------------------------ tastatură
  const keys = new Set();
  const MOVE_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

  function typingTarget(t) {
    return !!t && !!t.tagName && (TYPING_TAGS.has(t.tagName) || !!t.isContentEditable);
  }

  function onKeyDown(e) {
    if (!enabled || typingTarget(e.target)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return; // nu atinge scurtăturile
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') { keys.add('Shift'); return; }
    if (!MOVE_CODES.has(e.code)) return;
    e.preventDefault(); // Space/săgețile: fără derulare de pagină
    keys.add(e.code);
    if (onInput) onInput();
  }

  function onKeyUp(e) {
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keys.delete('Shift');
    else keys.delete(e.code);
  }

  function onBlur() { keys.clear(); }

  // ------------------------------------------------------------------ update
  function update(dt) {
    if (!enabled) {
      vel.set(0, 0, 0);
      wheelVel.set(0, 0, 0);
      return;
    }
    // privirea: netezire fină către țintele din input
    const lk = 1 - Math.exp(-16 * dt);
    yaw += (tYaw - yaw) * lk;
    pitch += (tPitch - pitch) * lk;
    apply();

    // zbor: W/S de-a lungul privirii, A/D lateral, Q/E (+Space) vertical
    forwardDir(fwd);
    rightV.set(Math.cos(yaw), 0, -Math.sin(yaw));
    wish.set(0, 0, 0);
    if (keys.has('KeyW') || keys.has('ArrowUp')) wish.add(fwd);
    if (keys.has('KeyS') || keys.has('ArrowDown')) wish.sub(fwd);
    if (keys.has('KeyD') || keys.has('ArrowRight')) wish.add(rightV);
    if (keys.has('KeyA') || keys.has('ArrowLeft')) wish.sub(rightV);
    if (keys.has('KeyE') || keys.has('Space')) wish.y += 1;
    if (keys.has('KeyQ')) wish.y -= 1;
    if (wish.lengthSq() > 1e-9) {
      wish.normalize();
      // viteza de bază crește cu altitudinea: lentă la stradă, rapidă la
      // câteva sute de metri; Shift = ×2,6
      let speed = clamp(4 + camera.position.y * 0.5, 8, 420);
      if (keys.has('Shift')) speed *= 2.6;
      wish.multiplyScalar(speed);
    }
    const mk = 1 - Math.exp(-8 * dt);
    vel.lerp(wish, mk);
    camera.position.addScaledVector(vel, dt);

    // impulsul rotiței (se stinge la 5/s)
    camera.position.addScaledVector(wheelVel, dt);
    wheelVel.multiplyScalar(Math.exp(-5 * dt));
    if (wheelVel.lengthSq() < 1e-6) wheelVel.set(0, 0, 0);

    // limitele spațiului de zbor
    const p = camera.position;
    if (p.x < bounds.minX) { p.x = bounds.minX; vel.x = 0; }
    else if (p.x > bounds.maxX) { p.x = bounds.maxX; vel.x = 0; }
    if (p.z < bounds.minZ) { p.z = bounds.minZ; vel.z = 0; }
    else if (p.z > bounds.maxZ) { p.z = bounds.maxZ; vel.z = 0; }
    if (p.y < minY) { p.y = minY; vel.y = 0; }
    else if (p.y > maxY) { p.y = maxY; vel.y = 0; }
  }

  // ------------------------------------------------------------------ wiring
  const ctxMenu = (e) => e.preventDefault(); // buton dreapta = pan, nu meniu
  dom.addEventListener('contextmenu', ctxMenu);
  dom.addEventListener('pointerdown', onPointerDown);
  dom.addEventListener('pointermove', onPointerMove);
  dom.addEventListener('pointerup', onPointerEnd);
  dom.addEventListener('pointercancel', onPointerEnd);
  dom.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  function dispose() {
    dom.removeEventListener('contextmenu', ctxMenu);
    dom.removeEventListener('pointerdown', onPointerDown);
    dom.removeEventListener('pointermove', onPointerMove);
    dom.removeEventListener('pointerup', onPointerEnd);
    dom.removeEventListener('pointercancel', onPointerEnd);
    dom.removeEventListener('wheel', onWheel);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
  }

  return {
    get enabled() { return enabled; },
    set enabled(v) {
      enabled = !!v;
      if (!enabled) {
        keys.clear();
        vel.set(0, 0, 0);
        wheelVel.set(0, 0, 0);
        if (dragId !== null) {
          try { dom.releasePointerCapture(dragId); } catch (err) { /* headless */ }
          dragId = null; dragBtn = -1;
          fire('end');
        }
        touches.clear();
        pinch = null;
      }
    },
    get yaw() { return yaw; },
    get pitch() { return pitch; },
    update,
    lookAt,
    setAngles,
    anglesForDir,
    forwardDir,
    focusPoint,
    faceNorth,
    setBounds(b) {
      bounds = { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ };
    },
    addEventListener: (t, f) => dispatcher.addEventListener(t, f),
    removeEventListener: (t, f) => dispatcher.removeEventListener(t, f),
    dispose,
  };
}