// Pajura 3D — procedural Web Audio: vehicles, pedestrians, player
// footsteps, birds, cats and a soft ambience bed. No audio files: every
// sound is synthesised from oscillators / filtered noise buffers.
//
// Spatialisation: each continuous vehicle voice and each one-shot gets a
// PannerNode (HRTF) whose position follows the source in world metres
// (X east, Z = -scene north, Y up); the AudioContext listener follows the
// camera every frame, so volume, direction and pitch (rough Doppler from
// the rate of change of distance) are all relative to the camera.
//
// The AudioContext is created only on the first user gesture (browser
// autoplay policy) — until then update() is a no-op. Sounds are driven
// from traffic.audioSources() (a throttled snapshot of live positions),
// walk.getMotion() (player speed) and the day/night + traffic toggles
// passed in from app.js.

const LS_ENABLED = 'pajura:sound-enabled';
const LS_VOLUME = 'pajura:sound-volume';

// Continuous-voice budgets: nearest sources only, so a 340-car scene
// never spawns hundreds of oscillators.
const MAX_CAR_VOICES = 5;
const MAX_TRANSIT_VOICES = 4;
const CAR_RANGE = 110;      // m
const TRANSIT_RANGE = 140;  // m
const PEOPLE_RANGE = 30;    // m — one-shots only, never continuous voices

function loadPref(key, fallback) {
  try {
    const v = window.localStorage.getItem(key);
    return v == null ? fallback : v;
  } catch (_) { return fallback; }
}
function savePref(key, value) {
  try { window.localStorage.setItem(key, String(value)); } catch (_) { /* private mode */ }
}
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function rand(a, b) { return a + Math.random() * (b - a); }

export function createAudio(opts = {}) {
  let ctx = null;
  let master = null;   // master gain -> compressor -> destination
  let noiseBuf = null; // shared 2 s white-noise buffer
  let bedNodes = null; // ambience bed {src, filter, gain}

  let enabled = loadPref(LS_ENABLED, 'true') !== 'false';
  let volume = clamp(parseFloat(loadPref(LS_VOLUME, '0.7')) || 0.7, 0, 1);

  const voices = new Map(); // `${kind}:${i}` -> voice
  let snapshot = null;      // last traffic.audioSources() result
  let snapT = 0;
  let seenVoice = new Map(); // key -> last snapshot index it was selected in
  let snapIdx = 0;
  let lastSnapDt = 0.12; // interval between snapshots, for Doppler
  let prevPlayer = null;    // {x, z}
  let playerStride = 0;     // distance accumulated since the last footstep
  let nextPeopleSfx = 0;    // elapsed time of the next pedestrian one-shot
  let nextBird = 2;         // elapsed time of the next bird
  let nextCat = 15;         // elapsed time of the next cat
  let lastHornAt = new Map(); // vehicle key -> elapsed of last emergency honk
  let prevDist = new Map(); // voice key -> distance at previous snapshot

  // ------------------------------------------------------------ context

  function makeNoiseBuffer() {
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  function ensureContext() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 18;
    comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.18;
    comp.connect(ctx.destination);
    master = ctx.createGain();
    master.gain.value = enabled ? volume : 0;
    master.connect(comp);
    noiseBuf = makeNoiseBuffer();
    startBed();
    return ctx;
  }

  function startBed() {
    if (bedNodes || !ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf; src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass'; filter.frequency.value = 320; filter.Q.value = 0.4;
    const gain = ctx.createGain(); gain.gain.value = 0.018;
    src.connect(filter); filter.connect(gain); gain.connect(master);
    // slow wind gusts: 0.07 Hz LFO swelling the bed gain
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.008;
    lfo.connect(lfoGain); lfoGain.connect(gain.gain);
    src.start(); lfo.start();
    bedNodes = { src, filter, gain, lfo };
  }

  function unlock() {
    const c = ensureContext();
    if (c && c.state === 'suspended') c.resume().catch(() => {});
  }

  // one-time gesture listeners (first click / keypress starts the context)
  let gesturesBound = false;
  function bindGestures() {
    if (gesturesBound) return;
    gesturesBound = true;
    const once = () => unlock();
    window.addEventListener('pointerdown', once, { once: true });
    window.addEventListener('keydown', once, { once: true });
  }

  function setEnabled(on) {
    enabled = !!on;
    savePref(LS_ENABLED, enabled);
    if (master && ctx) master.gain.setTargetAtTime(enabled ? volume : 0, ctx.currentTime, 0.08);
  }
  function setVolume(v) {
    volume = clamp(Number(v) || 0, 0, 1);
    savePref(LS_VOLUME, volume);
    if (master && ctx) master.gain.setTargetAtTime(enabled ? volume : 0, ctx.currentTime, 0.05);
  }

  // ------------------------------------------------------------ spatial

  function makePanner(x, y, z, refDistance) {
    const p = ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = refDistance || 6;
    p.maxDistance = 260;
    p.rolloffFactor = 1;
    if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; }
    else if (p.setPosition) p.setPosition(x, y, z);
    return p;
  }
  function setPanner(p, x, y, z) {
    if (p.positionX) { p.positionX.setTargetAtTime(x, ctx.currentTime, 0.03); p.positionY.setTargetAtTime(y, ctx.currentTime, 0.03); p.positionZ.setTargetAtTime(z, ctx.currentTime, 0.03); }
    else if (p.setPosition) p.setPosition(x, y, z);
  }
  function updateListener(camera) {
    if (!ctx || !camera) return;
    const p = camera.position;
    if (ctx.listener.positionX) {
      ctx.listener.positionX.setTargetAtTime(p.x, ctx.currentTime, 0.01);
      ctx.listener.positionY.setTargetAtTime(p.y, ctx.currentTime, 0.01);
      ctx.listener.positionZ.setTargetAtTime(p.z, ctx.currentTime, 0.01);
    } else if (ctx.listener.setPosition) ctx.listener.setPosition(p.x, p.y, p.z);
    // face the way the camera looks; up stays world-up
    const fwd = new (camera.position.constructor)();
    camera.getWorldDirection(fwd);
    if (ctx.listener.forwardX) {
      ctx.listener.forwardX.setTargetAtTime(fwd.x, ctx.currentTime, 0.01);
      ctx.listener.forwardY.setTargetAtTime(fwd.y, ctx.currentTime, 0.01);
      ctx.listener.forwardZ.setTargetAtTime(fwd.z, ctx.currentTime, 0.01);
      ctx.listener.upX.value = 0; ctx.listener.upY.value = 1; ctx.listener.upZ.value = 0;
    } else if (ctx.listener.setOrientation) {
      ctx.listener.setOrientation(fwd.x, fwd.y, fwd.z, 0, 1, 0);
    }
  }
  function distTo(src, camera) {
    const p = camera.position;
    return Math.hypot(src.x - p.x, (src.y || 1) - p.y, src.z - p.z);
  }

  // ------------------------------------------------------------ one-shots

  function burst({ x, y, z, freq = 400, q = 1, type = 'lowpass', dur = 0.08, gain = 0.4, rate = 1, ref = 6 }) {
    if (!ctx || !enabled) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf; src.playbackRate.value = rate;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    const pan = makePanner(x, y ?? 1.2, z, ref);
    src.connect(f); f.connect(g); g.connect(pan); pan.connect(master);
    src.start(t, Math.random() * 1.5); src.stop(t + dur + 0.05);
  }
  function tone({ x, y, z, type = 'sine', dur = 0.15, gain = 0.2, ref = 6, freqFn }) {
    if (!ctx || !enabled) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator(); osc.type = type;
    freqFn(osc.frequency, t);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.02, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    const pan = makePanner(x, y ?? 1.2, z, ref);
    osc.connect(g); g.connect(pan); pan.connect(master);
    osc.start(t); osc.stop(t + dur + 0.05);
  }

  function playFootstep(x, y, z, loud = 0.35) {
    burst({ x, y, z, freq: rand(240, 520), type: 'lowpass', dur: 0.075, gain: loud, rate: rand(0.7, 1.3), ref: 3 });
  }
  function playMurmur(x, y, z) {
    // two or three short formant-ish blips
    const base = rand(110, 165);
    const n = 2 + (Math.random() < 0.5 ? 1 : 0);
    for (let k = 0; k < n; k++) {
      const t0 = k * rand(0.14, 0.2);
      tone({ x, y, z, type: 'sawtooth', dur: 0.12, gain: 0.035, ref: 5,
        freqFn: (f, t) => { f.setValueAtTime(base * rand(0.9, 1.1), t + t0); f.setValueAtTime(base * rand(1.05, 1.3), t + t0 + 0.06); } });
    }
  }
  function playBird(x, y, z) {
    const base = rand(2400, 3800);
    const n = 2 + ((Math.random() * 3) | 0);
    for (let k = 0; k < n; k++) {
      const t0 = k * rand(0.13, 0.2);
      tone({ x, y, z, type: 'sine', dur: 0.09, gain: 0.05, ref: 8,
        freqFn: (f, t) => {
          f.setValueAtTime(base, t + t0);
          f.exponentialRampToValueAtTime(base * rand(1.15, 1.35), t + t0 + 0.04);
          f.exponentialRampToValueAtTime(base * rand(0.85, 1.0), t + t0 + 0.09);
        } });
    }
  }
  function playCat(x, y, z) {
    tone({ x, y, z, type: 'sawtooth', dur: 0.42, gain: 0.06, ref: 6,
      freqFn: (f, t) => {
        f.setValueAtTime(rand(430, 520), t);
        f.exponentialRampToValueAtTime(rand(680, 780), t + 0.16);
        f.exponentialRampToValueAtTime(rand(300, 380), t + 0.42);
      } });
  }
  function playHorn(x, y, z) {
    for (const fq of [370, 440]) {
      tone({ x, y, z, type: 'square', dur: 0.28, gain: 0.09, ref: 7,
        freqFn: (f, t) => f.setValueAtTime(fq, t) });
    }
  }

  // ------------------------------------------------------- continuous voices

  function makeVoice(kind) {
    const gain = ctx.createGain(); gain.gain.value = 0;
    // Trolleybuses share the car refDistance: at 8 m the inverse-distance
    // panner made them ~60% louder than cars at the same distance.
    const pan = makePanner(0, 1, 0, kind === 'trolleybus' || kind === 'car' ? 5 : 8);
    gain.connect(pan); pan.connect(master);
    const v = { kind, gain, pan, oscs: [], noiseGain: null, noiseFilter: null, lastClackTravel: 0, prevTravel: 0 };
    const addOsc = (type, freq, g) => {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
      const og = ctx.createGain(); og.gain.value = g;
      o.connect(og); og.connect(gain); o.start();
      v.oscs.push({ o, g: og });
    };
    const addNoise = (freq, g, type = 'lowpass') => {
      const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = 0.6;
      const ng = ctx.createGain(); ng.gain.value = g;
      src.connect(f); f.connect(ng); ng.connect(gain); src.start();
      v.noiseFilter = f; v.noiseGain = ng; v.noiseSrc = src;
    };
    if (kind === 'car') {
      addOsc('sawtooth', 85, 0.5); addOsc('triangle', 170, 0.35); addNoise(700, 0.5);
    } else if (kind === 'trolleybus') {
      // electric hum: harmonics, plus a hiss of the overhead wire. Quieter
      // than the other voices: the three harmonics peak together, so their
      // gains must sum well below the car/tram voices.
      addOsc('sawtooth', 42, 0.35); addOsc('sine', 84, 0.3); addOsc('sine', 126, 0.15);
      addNoise(2000, 0.06, 'bandpass');
    } else if (kind === 'tram') {
      addOsc('sawtooth', 48, 0.5); addOsc('sine', 96, 0.45); addNoise(900, 0.4);
    } else { // bus
      addOsc('sawtooth', 62, 0.6); addOsc('square', 124, 0.25); addNoise(480, 0.6);
    }
    return v;
  }

  function updateVoice(key, src, camera, elapsed) {
    let v = voices.get(key);
    if (!v) { v = makeVoice(src.kind); voices.set(key, v); }
    const d = distTo(src, camera);
    const prev = prevDist.get(key);
    prevDist.set(key, d);
    // crude Doppler: approaching (distance shrinking) raises the pitch
    let doppler = 1;
    if (prev != null && lastSnapDt > 0) {
      const radial = (d - prev) / lastSnapDt; // m/s, + = receding
      doppler = clamp(1 - radial / 343, 0.85, 1.18);
    }
    setPanner(v.pan, src.x, src.y || 1, src.z);
    const speedF = clamp((src.v || 0) / 10, 0, 1);
    let level;
    if (src.kind === 'car') {
      level = 0.06 + speedF * 0.34;
      const base = 55 + (src.v || 0) * 5.5;
      v.oscs[0].o.frequency.setTargetAtTime(base * doppler, ctx.currentTime, 0.08);
      v.oscs[1].o.frequency.setTargetAtTime(base * 2 * doppler, ctx.currentTime, 0.08);
      if (v.noiseFilter) v.noiseFilter.frequency.setTargetAtTime(500 + (src.v || 0) * 60, ctx.currentTime, 0.1);
    } else if (src.kind === 'trolleybus') {
      // Electric motor: near-silent at a stop, pitch and level rise with
      // speed (was a fixed 50 Hz hum at full level even standing still).
      level = 0.015 + Math.pow(speedF, 1.2) * 0.2;
      const base = 42 + (src.v || 0) * 4;
      v.oscs[0].o.frequency.setTargetAtTime(base * doppler, ctx.currentTime, 0.08);
      v.oscs[1].o.frequency.setTargetAtTime(base * 2 * doppler, ctx.currentTime, 0.08);
      v.oscs[2].o.frequency.setTargetAtTime(base * 3 * doppler, ctx.currentTime, 0.08);
      if (v.noiseFilter) v.noiseFilter.frequency.setTargetAtTime(2000 + (src.v || 0) * 30, ctx.currentTime, 0.1);
      if (v.noiseGain) v.noiseGain.gain.setTargetAtTime(0.02 + speedF * 0.05, ctx.currentTime, 0.1);
    } else if (src.kind === 'tram') {
      level = 0.05 + speedF * 0.3;
      v.oscs[0].o.frequency.setTargetAtTime(48 * doppler, ctx.currentTime, 0.08);
      v.oscs[1].o.frequency.setTargetAtTime(96 * doppler, ctx.currentTime, 0.08);
      if (v.noiseFilter) v.noiseFilter.frequency.setTargetAtTime(700 + (src.v || 0) * 50, ctx.currentTime, 0.1);
      // rail clack every ~2.2 m of travel
      const travel = (src.v || 0) * 0.12;
      v.prevTravel += travel;
      if (v.prevTravel - v.lastClackTravel > 2.2) {
        v.lastClackTravel = v.prevTravel;
        burst({ x: src.x, y: 0.4, z: src.z, freq: 900, type: 'bandpass', q: 2, dur: 0.05, gain: 0.25, rate: rand(0.8, 1.2), ref: 5 });
      }
    } else { // bus
      level = 0.06 + speedF * 0.3;
      const base = 60 + (src.v || 0) * 4;
      v.oscs[0].o.frequency.setTargetAtTime(base * doppler, ctx.currentTime, 0.08);
      v.oscs[1].o.frequency.setTargetAtTime(base * 2 * doppler, ctx.currentTime, 0.08);
      if (v.noiseFilter) v.noiseFilter.frequency.setTargetAtTime(420 + (src.v || 0) * 35, ctx.currentTime, 0.1);
    }
    v.gain.gain.setTargetAtTime(enabled ? level : 0, ctx.currentTime, 0.09);
    seenVoice.set(key, snapIdx);
    return d;
  }

  function releaseStaleVoices() {
    for (const [key, v] of voices) {
      if ((seenVoice.get(key) ?? -99) < snapIdx - 1) {
        v.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.15);
        const t = ctx.currentTime + 0.4;
        for (const { o } of v.oscs) { try { o.stop(t); } catch (_) { /* already stopped */ } }
        if (v.noiseSrc) { try { v.noiseSrc.stop(t); } catch (_) { /* already stopped */ } }
        setTimeout(() => { try { v.pan.disconnect(); } catch (_) { /* gone */ } }, 500);
        voices.delete(key); seenVoice.delete(key); prevDist.delete(key);
      }
    }
  }

  // ------------------------------------------------------------ main update

  function update(dt, elapsed, env = {}) {
    if (!ctx || ctx.state !== 'running' || !enabled) return;
    const camera = env.camera;
    if (camera) updateListener(camera);

    // --- player footsteps (walk mode): stride-accumulated, not timed
    const motion = env.walk && env.walk.getMotion ? env.walk.getMotion() : null;
    if (env.walkActive && motion && motion.moving && prevPlayer) {
      playerStride += Math.hypot(motion.x - prevPlayer.x, motion.z - prevPlayer.z);
      const stride = motion.speed > 2 ? 1.1 : 0.75;
      if (playerStride >= stride) {
        playerStride = 0;
        playFootstep(motion.x, motion.y, motion.z, motion.speed > 2 ? 0.5 : 0.35);
      }
    }
    prevPlayer = motion ? { x: motion.x, z: motion.z } : null;
    if (!env.walkActive) playerStride = 0;

    // --- throttled traffic snapshot + continuous vehicle voices
    snapT += dt;
    if (snapT >= 0.12) {
      lastSnapDt = snapT;
      snapT = 0; snapIdx++;
      if (env.traffic && typeof env.traffic.audioSources === 'function' && env.trafficOn !== false) {
        try { snapshot = env.traffic.audioSources(); } catch (_) { snapshot = null; }
      } else {
        snapshot = null;
      }
      if (snapshot && camera) {
        const cars = [], transit = [];
        for (const s of snapshot.vehicles) {
          const d = distTo(s, camera);
          (s.kind === 'car' ? cars : transit).push({ s, d });
        }
        cars.sort((a, b) => a.d - b.d); transit.sort((a, b) => a.d - b.d);
        let n = 0;
        for (const { s, d } of cars) { if (n >= MAX_CAR_VOICES || d > CAR_RANGE) break; updateVoice('car:' + s.i, s, camera, elapsed); n++; }
        n = 0;
        for (const { s, d } of transit) { if (n >= MAX_TRANSIT_VOICES || d > TRANSIT_RANGE) break; updateVoice(s.kind + ':' + s.i, s, camera, elapsed); n++; }
        // Emergency honk: traffic sets s.horn while a vehicle brakes for a
        // pedestrian or another vehicle. Per-vehicle cooldown so a queued
        // vehicle honks once per approach, not every snapshot.
        for (const { s, d } of [...cars, ...transit]) {
          if (!s.horn || s.v <= 2 || d > 80) continue;
          const key = s.kind + ':' + s.i;
          if (elapsed - (lastHornAt.get(key) || -1e9) < 5) continue;
          lastHornAt.set(key, elapsed);
          playHorn(s.x, 1.1, s.z);
        }
      }
      releaseStaleVoices();
    }

    // --- pedestrian one-shots: nearest people, footstep or murmur
    if (snapshot && camera && elapsed > nextPeopleSfx) {
      const near = snapshot.people
        .map((p) => ({ p, d: distTo(p, camera) }))
        .filter(({ d }) => d <= PEOPLE_RANGE)
        .sort((a, b) => a.d - b.d);
      if (near.length) {
        const { p } = near[(Math.random() * Math.min(near.length, 5)) | 0];
        if (Math.random() < 0.6) playFootstep(p.x, p.y, p.z, 0.3);
        else playMurmur(p.x, p.y, p.z);
      }
      nextPeopleSfx = elapsed + rand(0.8, 2.4);
    }

    // --- ambient wildlife, positioned around the camera
    const anchor = camera ? camera.position : null;
    if (anchor && !env.night && elapsed > nextBird) {
      const a = rand(0, Math.PI * 2), r = rand(25, 90);
      playBird(anchor.x + Math.cos(a) * r, rand(6, 14), anchor.z + Math.sin(a) * r);
      nextBird = elapsed + rand(3, 8);
    }
    if (anchor && elapsed > nextCat) {
      const a = rand(0, Math.PI * 2), r = rand(12, 45);
      playCat(anchor.x + Math.cos(a) * r, 0.5, anchor.z + Math.sin(a) * r);
      nextCat = elapsed + rand(env.night ? 18 : 30, env.night ? 40 : 70);
    }
  }

  function debugState() {
    return {
      context: !!ctx, state: ctx ? ctx.state : null,
      enabled, volume, voices: [...voices.keys()],
      snapshot: snapshot ? { vehicles: snapshot.vehicles.length,
        people: snapshot.people.length,
        horns: snapshot.vehicles.filter((v) => v.horn).length } : null,
    };
  }

  function dispose() {
    if (ctx) { try { ctx.close(); } catch (_) { /* already closed */ } }
    ctx = null; master = null; voices.clear();
  }

  return {
    unlock, bindGestures, setEnabled, setVolume,
    get enabled() { return enabled; },
    get volume() { return volume; },
    update, debugState, dispose,
  };
}
