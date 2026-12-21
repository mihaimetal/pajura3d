// Pajura 3D — text-to-speech announcements (web Speech API).
//
// In-cabin next-stop announcements while riding: "Următoarea stație: …".
// Voice choice: a Romanian voice (ro-RO first, then any ro-*) when the
// browser/OS offers one; otherwise an English voice speaking the
// Romanian text as-is (the requested fallback — no transliteration, the
// announcement stays in Romanian). With no usable voice at all the
// utterance still goes out with lang 'ro-RO' and the browser picks
// whatever default it has. speechSynthesis is feature-detected
// everywhere: on a browser without it speakStop() is a silent no-op
// returning false, never a throw.
//
// Chrome loads voices asynchronously (getVoices() can be empty until
// 'voiceschanged'), so the voice list is refreshed on every speak and
// on 'voiceschanged', and bindGestures() warms it on the first
// pointer/key gesture — by departure the player has already boarded,
// so a gesture has happened.

export function normalizeLang(lang) {
  return String(lang || '').toLowerCase().replace(/_/g, '-');
}

// Pick the best announcement voice from a getVoices() list:
// ro-RO > any ro-* > en-US > en-GB > any en-* > none.
export function pickVoice(voices) {
  if (!Array.isArray(voices) || !voices.length) return null;
  const langOf = (v) => normalizeLang(v && v.lang);
  const first = (pred) => voices.find((v) => v && pred(langOf(v))) || null;
  return first((l) => l === 'ro-ro') ||
    first((l) => l.startsWith('ro')) ||
    first((l) => l === 'en-us') ||
    first((l) => l === 'en-gb') ||
    first((l) => l.startsWith('en')) ||
    null;
}

// The announcement for a stop name, in Romanian. Empty/blank names
// announce nothing ('').
export function nextStopAnnouncement(stopName) {
  const name = String(stopName || '').trim();
  if (!name) return '';
  return 'Urm\u0103toarea sta\u021bie: ' + name + '.';
}

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

export function createAnnouncer(opts = {}) {
  let enabled = opts.enabled !== false;
  let volume = clamp(Number(opts.volume) || 0.9, 0, 1);
  let voiceCache = [];
  let last = null; // { text, lang, voice, voiceLang, fallback }
  let voicesBound = false;
  let gesturesBound = false;

  function synth() {
    if (opts.synth) return opts.synth;
    return typeof window !== 'undefined' ? (window.speechSynthesis || null) : null;
  }
  function utteranceCtor() {
    if (opts.Utterance) return opts.Utterance;
    return typeof window !== 'undefined' ? (window.SpeechSynthesisUtterance || null) : null;
  }

  function refreshVoices() {
    const s = synth();
    if (!s || typeof s.getVoices !== 'function') return voiceCache;
    try {
      const v = s.getVoices();
      if (Array.isArray(v)) voiceCache = v.slice();
    } catch (_) { /* voices unavailable right now */ }
    return voiceCache;
  }

  function onVoicesChanged() { refreshVoices(); }

  function bindVoices() {
    if (voicesBound) return;
    const s = synth();
    if (!s || typeof s.addEventListener !== 'function') return;
    voicesBound = true;
    try { s.addEventListener('voiceschanged', onVoicesChanged); } catch (_) { /* old API */ }
  }

  // Warm the (async) voice list on the first user gesture.
  function bindGestures() {
    bindVoices();
    refreshVoices();
    if (gesturesBound || typeof window === 'undefined') return;
    gesturesBound = true;
    const once = () => refreshVoices();
    window.addEventListener('pointerdown', once, { once: true });
    window.addEventListener('keydown', once, { once: true });
  }

  function cancel() {
    const s = synth();
    if (!s || typeof s.cancel !== 'function') return;
    try { s.cancel(); } catch (_) { /* already idle */ }
  }

  function setEnabled(on) {
    enabled = !!on;
    if (!enabled) cancel();
  }
  function setVolume(v) { volume = clamp(Number(v) || 0, 0, 1); }

  function speakStop(stopName) {
    const text = nextStopAnnouncement(stopName);
    if (!text || !enabled) return false;
    const s = synth();
    const Ctor = utteranceCtor();
    if (!s || typeof s.speak !== 'function' || !Ctor) return false;
    bindVoices();
    const voice = pickVoice(refreshVoices());
    let utter;
    try { utter = new Ctor(text); } catch (_) { return false; }
    if (voice) {
      utter.voice = voice;
      utter.lang = voice.lang || normalizeLang(voice.lang) || 'ro-RO';
    } else {
      // No Romanian or English voice loaded yet (or at all): keep the
      // Romanian text and let the browser's default voice try it.
      utter.lang = 'ro-RO';
    }
    utter.rate = 0.95;
    utter.pitch = 1;
    utter.volume = volume;
    try {
      // Drop a still-speaking previous announcement rather than queue
      // behind it — departures are seconds apart, not a playlist.
      if (s.speaking || s.pending) s.cancel();
      s.speak(utter);
    } catch (_) { return false; }
    last = {
      text,
      lang: utter.lang,
      voice: voice ? (voice.name || null) : null,
      voiceLang: voice ? (voice.lang || null) : null,
      // true when no Romanian voice was used (English voice, or none)
      fallback: !voice || !normalizeLang(voice.lang).startsWith('ro'),
      at: Date.now(),
    };
    return true;
  }

  function debugState() {
    const chosen = pickVoice(voiceCache);
    return {
      available: !!synth(),
      enabled, volume,
      voices: voiceCache.length,
      chosen: chosen ? { name: chosen.name || null, lang: chosen.lang || null } : null,
      last,
    };
  }

  function dispose() {
    const s = synth();
    if (s && typeof s.removeEventListener === 'function') {
      try { s.removeEventListener('voiceschanged', onVoicesChanged); } catch (_) { /* gone */ }
    }
    voicesBound = false;
    cancel();
  }

  return {
    speakStop, bindGestures, setEnabled, setVolume, cancel,
    debugState, dispose,
    get enabled() { return enabled; },
    get volume() { return volume; },
  };
}
