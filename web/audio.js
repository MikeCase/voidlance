// audio.js — VoidLance sound: synthesized WebAudio SFX only (no music, no
// sample files, no network). Every voice is wrapped so the game never breaks
// when audio is unavailable (headless browsers, blocked autoplay, no device).
//
// game.js calls `VoidLanceAudio.event(name)` from the wasm events it drains:
//   shoot       player weapon volley (throttled ~50 ms)
//   enemyShot   enemy laser / plasma / missile / boss orb fired
//   hit         a player bolt connected with an enemy
//   kill        enemy destroyed
//   playerHit   hull took damage
//   shieldBreak shield absorbed the last point
//   dash        dash burst
//   pickup      xp orb collected (throttled)
//   levelUp     level-up overlay opened
//   bossSpawn   sector boss arrives
//   bossDown    sector boss destroyed
//   victory     run complete
//   death       run ended (hull lost / abandoned)
//   upgrade     in-run upgrade chosen
//   reroll      offers rerolled
//   buy         meta upgrade purchased
//   shipSelect  ship selected / unlocked
//   click       plain UI press (and denied presses)
//
// Mute lives under its own localStorage key (voidlance.audio.v1), separate
// from the save envelope, so the preference survives a new run. The HUD
// button and the M key in game.js call `setMuted()` / read `muted`.
//
// Test surface: `events` is every name game.js sent (last 64, pre-throttle);
// `state()` adds `unlocked`, `muted`, `ctxState`, `last` (names whose sound
// really started), `counts`, `received`, `throttled`, `dropped`, `voices`.
'use strict'

;(function () {
  var STORAGE_KEY = 'voidlance.audio.v1'
  var MASTER_GAIN = 0.5
  var MAX_VOICES = 40
  var MAX_LOG = 64
  // Coalesce bursts: auto-fire, hits and orb pickups share one voice per
  // window so the mix does not pile up and clip.
  var THROTTLE = {
    shoot: 50, enemyShot: 60, hit: 30, kill: 35, pickup: 45, playerHit: 60,
    dash: 40, click: 25, upgrade: 60, shipSelect: 50, buy: 50, reroll: 50
  }

  var HOOKS = [
    'shoot', 'enemyShot', 'hit', 'kill', 'playerHit', 'shieldBreak', 'dash',
    'pickup', 'levelUp', 'bossSpawn', 'bossDown', 'victory', 'death',
    'upgrade', 'reroll', 'buy', 'shipSelect', 'click'
  ]

  var noop = function () {}
  function clock() {
    try { if (window.performance && performance.now) return performance.now() } catch (e) {}
    return Date.now()
  }
  function copy(obj) {
    var out = {}
    for (var k in obj) if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k]
    return out
  }

  // ── persisted mute preference ─────────────────────────────────────────────
  var muted = false
  try { muted = localStorage.getItem(STORAGE_KEY) === 'off' } catch (e) {}
  function saveMuted() {
    try { localStorage.setItem(STORAGE_KEY, muted ? 'off' : 'on') } catch (e) {}
  }

  // ── event log + counters ──────────────────────────────────────────────────
  var log = []          // every name game.js sent (last 64), before throttling
  var played = []       // names whose sound really started (last 64)
  var received = {}     // raw count per name
  var counts = {}       // played count per name
  var lastAt = {}       // throttle clock per name
  var throttled = 0
  var dropped = 0

  // ── WebAudio graph (created on the first user gesture) ────────────────────
  var ctx = null, bus = null, waves = {}, noiseBuf = null
  var unlocked = false
  var live = 0

  function getCtx() {
    if (ctx) return ctx
    var AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return null
    var c = null
    try { c = new AC() } catch (e) { return null }
    try {
      var g = c.createGain()
      g.gain.value = MASTER_GAIN
      g.connect(c.destination)
      bus = g
      ctx = c
    } catch (e) {
      try { c.close() } catch (e2) {}
      return null
    }
    return ctx
  }

  // NES-style pulse waves (25 % / 12.5 % duty) as band-limited PeriodicWaves.
  function wave(kind) {
    if (waves[kind] !== undefined) return waves[kind]
    var duty = kind === 'p25' ? 0.25 : 0.125
    var n = 36, real = new Float32Array(n), imag = new Float32Array(n)
    for (var i = 1; i < n; i++) imag[i] = 2 * (1 - Math.cos(2 * Math.PI * i * duty)) / (Math.PI * i)
    try { waves[kind] = ctx.createPeriodicWave(real, imag) } catch (e) { waves[kind] = null }
    return waves[kind]
  }

  // One oscillator voice (same envelope helper as Banner & Blade's synth).
  //   wave  'p25' | 'p12' | 'sine' | 'triangle' | 'sawtooth' | 'square'
  //   f/to/slideDur   start pitch, end pitch, glide time
  //   delay/dur       start offset from now, total length (s)
  //   gain/att        peak gain, attack time
  //   hold/sus        hold peak until `hold`, then decay to peak×sus and release
  //   lp/lpTo/lpDur/q lowpass cutoff (start → end) and resonance
  //   vib             { rate, depth } detune vibrato in cents
  function tone(o) {
    if (!ctx || !bus) return
    var t0 = ctx.currentTime + (o.delay || 0)
    var dur = o.dur
    var osc = ctx.createOscillator()
    var pw = wave(o.wave || 'p25')
    if (pw) osc.setPeriodicWave(pw)
    else osc.type = (o.wave === 'sine' || o.wave === 'triangle' || o.wave === 'sawtooth') ? o.wave : 'square'
    var f = Math.max(20, o.f)
    osc.frequency.setValueAtTime(f, t0)
    if (o.to && o.to !== f) {
      var glide = t0 + (o.slideDur || dur)
      if (o.slide === 'lin') osc.frequency.linearRampToValueAtTime(Math.max(20, o.to), glide)
      else osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), glide)
    }
    var g = ctx.createGain()
    var peak = Math.max(0.0003, o.gain == null ? 0.15 : o.gain)
    var att = o.att == null ? 0.004 : Math.min(o.att, dur * 0.5)
    g.gain.setValueAtTime(0.0001, t0)
    g.gain.linearRampToValueAtTime(peak, t0 + att)
    if (o.hold != null && o.hold < dur) {
      g.gain.setValueAtTime(peak, t0 + Math.max(att, o.hold))
      g.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak * (o.sus == null ? 0.55 : o.sus)), t0 + o.hold + (dur - o.hold) * 0.35)
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
    } else {
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(att + 0.015, dur))
    }
    var head = osc
    if (o.lp) {
      var flt = ctx.createBiquadFilter()
      flt.type = 'lowpass'
      flt.Q.value = o.q == null ? 0.7 : o.q
      flt.frequency.setValueAtTime(Math.max(40, o.lp), t0)
      if (o.lpTo) flt.frequency.exponentialRampToValueAtTime(Math.max(40, o.lpTo), t0 + (o.lpDur || dur * 0.6))
      head.connect(flt)
      head = flt
    }
    head.connect(g)
    g.connect(bus)
    var extra = 0
    if (o.vib) {
      try {
        var lfo = ctx.createOscillator(), lg = ctx.createGain()
        lfo.frequency.value = o.vib.rate || 5.5
        lg.gain.value = o.vib.depth || 7
        lfo.connect(lg)
        lg.connect(osc.detune)
        lfo.start(t0)
        lfo.stop(t0 + dur + 0.03)
        extra = 1
      } catch (e) { extra = 0 }
    }
    live += 1 + extra
    osc.onended = function () {
      live -= 1 + extra
      if (live < 0) live = 0
      try { g.disconnect() } catch (e) {}
    }
    osc.start(t0)
    osc.stop(t0 + dur + 0.03)
  }

  // One filtered white-noise voice (xorshift buffer, 1.2 s, looped with a
  // random start offset so repeated hits do not sound stamped out).
  function getNoise() {
    if (noiseBuf) return noiseBuf
    var len = Math.floor(ctx.sampleRate * 1.2)
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate)
    var d = noiseBuf.getChannelData(0)
    var s = 0x9e3779b9 | 0
    for (var i = 0; i < len; i++) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5
      d[i] = (s >>> 0) / 2147483648 - 1
    }
    return noiseBuf
  }

  function noise(o) {
    if (!ctx || !bus) return
    var t0 = ctx.currentTime + (o.delay || 0)
    var dur = o.dur
    var src = ctx.createBufferSource()
    src.buffer = getNoise()
    src.loop = true
    var flt = ctx.createBiquadFilter()
    flt.type = o.type || 'lowpass'
    flt.Q.value = o.q == null ? 0.7 : o.q
    flt.frequency.setValueAtTime(Math.max(30, o.f), t0)
    if (o.to) flt.frequency.exponentialRampToValueAtTime(Math.max(30, o.to), t0 + (o.slideDur || dur))
    var g = ctx.createGain()
    var peak = Math.max(0.0003, o.gain)
    var att = o.att == null ? 0.002 : o.att
    g.gain.setValueAtTime(0.0001, t0)
    g.gain.linearRampToValueAtTime(peak, t0 + att)
    if (o.hold != null && o.hold < dur) {
      g.gain.setValueAtTime(peak, t0 + Math.max(att, o.hold))
      g.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak * (o.sus == null ? 0.4 : o.sus)), t0 + o.hold + (dur - o.hold) * 0.35)
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
    } else {
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(att + 0.02, dur))
    }
    src.connect(flt)
    flt.connect(g)
    g.connect(bus)
    live++
    src.onended = function () {
      live--
      if (live < 0) live = 0
      try { g.disconnect() } catch (e) {}
    }
    src.start(t0, Math.random() * 0.6)
    src.stop(t0 + dur + 0.03)
  }

  // ── notes (A4 = 440) ──────────────────────────────────────────────────────
  var N = {
    C2: 65.41, G2: 98.0, C3: 130.81, G3: 196.0, A3: 220.0, C4: 261.63, E4: 329.63,
    G4: 392.0, A4: 440.0, C5: 523.25, E5: 659.25, G5: 783.99, A5: 880.0,
    C6: 1046.5, E6: 1318.51, G6: 1567.98, C7: 2093.0, E7: 2637.02, G7: 3135.96
  }

  // ── the sounds ────────────────────────────────────────────────────────────
  // Short, bright, low-budget under the action; the most-heard voices (shoot,
  // hit, pickup) are re-pitched a few percent per call.

  // shoot: fast downward pulse blip with a triangle body
  function sfxShoot() {
    var r = 0.94 + Math.random() * 0.12
    tone({ wave: 'p25', f: 920 * r, to: 360 * r, slideDur: 0.055, dur: 0.07, gain: 0.085, att: 0.002, lp: 5200, q: 0.8 })
    tone({ wave: 'triangle', f: 460 * r, to: 180 * r, slideDur: 0.05, dur: 0.06, gain: 0.075, att: 0.002 })
  }

  // enemyShot: lower, dirtier blip so incoming fire reads under the player's
  function sfxEnemyShot() {
    var r = 0.92 + Math.random() * 0.16
    tone({ wave: 'p12', f: 330 * r, to: 150 * r, slideDur: 0.08, dur: 0.09, gain: 0.05, att: 0.003, lp: 2200 })
  }

  // hit: short metallic tick when a bolt connects
  function sfxHit() {
    var r = 0.92 + Math.random() * 0.16
    noise({ type: 'bandpass', f: 3200 * r, q: 1.2, dur: 0.03, gain: 0.06, att: 0.001 })
    tone({ wave: 'triangle', f: 640 * r, to: 320 * r, slideDur: 0.03, dur: 0.04, gain: 0.075, att: 0.001 })
  }

  // kill: small pop + sweeping noise burst
  function sfxKill() {
    var r = 0.9 + Math.random() * 0.2
    noise({ type: 'lowpass', f: 2200 * r, to: 260, q: 0.9, dur: 0.2, gain: 0.16, att: 0.002, slideDur: 0.16, hold: 0.03, sus: 0.3 })
    tone({ wave: 'sine', f: 170 * r, to: 52, slideDur: 0.14, dur: 0.18, gain: 0.19, att: 0.003, hold: 0.03, sus: 0.4 })
  }

  // playerHit: hull crunch — low noise slam + falling saw
  function sfxPlayerHit() {
    noise({ type: 'lowpass', f: 900, to: 140, dur: 0.2, gain: 0.26, att: 0.002, slideDur: 0.16 })
    tone({ wave: 'sawtooth', f: 190, to: 62, slideDur: 0.16, dur: 0.22, gain: 0.2, att: 0.002, lp: 700, hold: 0.04, sus: 0.5 })
    tone({ wave: 'p25', f: 120, to: 48, slideDur: 0.1, dur: 0.16, gain: 0.11, att: 0.002 })
  }

  // shieldBreak: glassy shatter — descending partials over a hiss
  function sfxShieldBreak() {
    noise({ type: 'highpass', f: 2600, to: 900, dur: 0.24, gain: 0.13, att: 0.002 })
    var parts = [[1760, 0, 0.16], [1318.51, 0.03, 0.16], [987.77, 0.06, 0.2], [659.25, 0.09, 0.24]]
    for (var i = 0; i < parts.length; i++) {
      tone({ wave: 'sine', f: parts[i][0], to: parts[i][0] * 0.55, slideDur: 0.14, dur: parts[i][2], gain: 0.1, att: 0.002, delay: parts[i][1] })
    }
    tone({ wave: 'p25', f: 523.25, to: 196, slideDur: 0.16, dur: 0.2, gain: 0.09, att: 0.002, lp: 3000 })
  }

  // dash: quick filtered whoosh with a rising chirp
  function sfxDash() {
    noise({ type: 'bandpass', f: 420, to: 2800, q: 1.1, dur: 0.16, gain: 0.15, att: 0.01, slideDur: 0.12 })
    tone({ wave: 'sine', f: 210, to: 620, slideDur: 0.12, dur: 0.14, gain: 0.11, att: 0.004 })
    tone({ wave: 'p25', f: 640, to: 1320, slideDur: 0.1, dur: 0.1, gain: 0.045, att: 0.004, lp: 3200 })
  }

  // pickup: tiny bright ping
  function sfxPickup() {
    var r = 0.95 + Math.random() * 0.1
    tone({ wave: 'p25', f: 1568 * r, dur: 0.055, gain: 0.045, att: 0.002, lp: 6000 })
    tone({ wave: 'sine', f: 2093 * r, dur: 0.05, gain: 0.032, att: 0.002, delay: 0.02 })
  }

  // levelUp: bright rising arpeggio landing on a held fifth
  function sfxLevelUp() {
    var seq = [[N.C5, 0.0], [N.E5, 0.07], [N.G5, 0.14], [N.C6, 0.21]]
    for (var i = 0; i < seq.length; i++) {
      tone({ wave: 'p25', f: seq[i][0], dur: i === 3 ? 0.34 : 0.09, gain: 0.11, att: 0.003, delay: seq[i][1], hold: i === 3 ? 0.16 : 0.04, sus: 0.6, lp: 6200 })
    }
    tone({ wave: 'p25', f: N.E6, dur: 0.34, gain: 0.055, att: 0.003, delay: 0.21, hold: 0.16, sus: 0.6 })
    tone({ wave: 'triangle', f: N.C4, dur: 0.34, gain: 0.13, att: 0.004, delay: 0.21, hold: 0.14 })
    tone({ wave: 'sine', f: N.C7, dur: 0.2, gain: 0.032, att: 0.004, delay: 0.27 })
  }

  // bossSpawn: low two-voice warning swell with opening low-pass
  function sfxBossSpawn() {
    tone({ wave: 'sawtooth', f: 82.41, dur: 0.85, gain: 0.24, att: 0.06, hold: 0.45, sus: 0.7, lp: 220, lpTo: 980, lpDur: 0.5, vib: { rate: 5, depth: 9 } })
    tone({ wave: 'sawtooth', f: 123.47, dur: 0.85, gain: 0.15, att: 0.08, hold: 0.45, sus: 0.7, lp: 260, lpTo: 1100, lpDur: 0.5, vib: { rate: 5.2, depth: 8 } })
    noise({ type: 'lowpass', f: 300, to: 140, dur: 0.7, gain: 0.11, att: 0.12, hold: 0.4, sus: 0.5 })
    tone({ wave: 'triangle', f: 55, dur: 0.85, gain: 0.22, att: 0.05, hold: 0.5 })
  }

  // bossDown: big explosion, then a short rising relief tag
  function sfxBossDown() {
    noise({ type: 'highpass', f: 2200, to: 400, dur: 0.1, gain: 0.2, att: 0.001 })
    noise({ type: 'lowpass', f: 2800, to: 90, q: 0.9, dur: 0.95, gain: 0.34, att: 0.002, slideDur: 0.7, hold: 0.08, sus: 0.22 })
    noise({ type: 'lowpass', f: 110, dur: 1.1, gain: 0.15, att: 0.08, hold: 0.3, sus: 0.4 })
    tone({ wave: 'sine', f: 136, to: 34, slideDur: 0.45, dur: 0.6, gain: 0.4, att: 0.004, hold: 0.08, sus: 0.35 })
    tone({ wave: 'p25', f: 96, to: 30, slideDur: 0.32, dur: 0.36, gain: 0.11, att: 0.004, lp: 500 })
    var tag = [[N.G5, 0.78], [N.C6, 0.87], [N.E6, 0.96]]
    for (var i = 0; i < tag.length; i++) {
      tone({ wave: 'p25', f: tag[i][0], dur: 0.11, gain: 0.085, att: 0.004, delay: tag[i][1], hold: 0.05, lp: 6000 })
    }
  }

  // victory: rising run, answer, held chord (~1.25 s)
  function sfxVictory() {
    var lead = [
      [N.C5, 0.0, 0.1, 0.12], [N.E5, 0.09, 0.1, 0.12], [N.G5, 0.18, 0.1, 0.13], [N.C6, 0.27, 0.13, 0.15],
      [N.G5, 0.42, 0.1, 0.13], [N.C6, 0.51, 0.1, 0.14], [N.E6, 0.6, 0.11, 0.15]
    ]
    var fin = [[N.C6, 0.14], [N.E6, 0.12], [N.G6, 0.1], [N.C7, 0.05]]
    var i
    for (i = 0; i < lead.length; i++) {
      tone({ wave: 'p25', f: lead[i][0], dur: lead[i][2], gain: lead[i][3], att: 0.004, delay: lead[i][1], hold: lead[i][2] * 0.55, lp: 6000 })
    }
    for (i = 0; i < fin.length; i++) {
      tone({ wave: 'p25', f: fin[i][0], dur: 0.52, gain: fin[i][1], att: 0.005, delay: 0.74, hold: 0.22, sus: 0.5, lp: 6200 })
    }
    tone({ wave: 'triangle', f: N.C3, dur: 0.26, gain: 0.16, att: 0.004, hold: 0.14 })
    tone({ wave: 'triangle', f: N.G3, dur: 0.22, gain: 0.12, att: 0.004, delay: 0.27, hold: 0.1 })
    tone({ wave: 'triangle', f: N.C3, dur: 0.52, gain: 0.2, att: 0.005, delay: 0.74, hold: 0.24 })
    tone({ wave: 'sine', f: 104, to: 44, slideDur: 0.26, dur: 0.36, gain: 0.26, att: 0.004, delay: 0.74 })
    noise({ type: 'lowpass', f: 380, to: 130, dur: 0.18, gain: 0.09, att: 0.004, delay: 0.74 })
    var sp = [[N.C7, 0.86], [N.E7, 0.92], [N.G7, 0.98]]
    for (i = 0; i < sp.length; i++) tone({ wave: 'sine', f: sp[i][0], dur: 0.22, gain: 0.032, att: 0.004, delay: sp[i][1] })
  }

  // death: hull rupture thud + falling three notes
  function sfxDeath() {
    noise({ type: 'lowpass', f: 1600, to: 80, dur: 0.8, gain: 0.28, att: 0.004, slideDur: 0.6, hold: 0.06, sus: 0.25 })
    tone({ wave: 'sine', f: 120, to: 32, slideDur: 0.5, dur: 0.7, gain: 0.34, att: 0.004, hold: 0.1, sus: 0.4 })
    var fall = [[N.G4, 0.06, 0.22, 0.11], [N.E4, 0.22, 0.24, 0.11], [N.C4, 0.4, 0.5, 0.12]]
    for (var i = 0; i < fall.length; i++) {
      tone({ wave: 'p25', f: fall[i][0] * 0.94, to: fall[i][0] * 0.78, slideDur: fall[i][2] * 0.8, dur: fall[i][2], gain: fall[i][3], att: 0.008, delay: fall[i][1], hold: fall[i][2] * 0.5, lp: 1600 })
    }
  }

  // upgrade: two-note confirm with a sparkle
  function sfxUpgrade() {
    tone({ wave: 'p25', f: N.E5, dur: 0.1, gain: 0.1, att: 0.003, lp: 5600 })
    tone({ wave: 'p25', f: N.A5, dur: 0.22, gain: 0.11, att: 0.003, delay: 0.07, hold: 0.09, sus: 0.6, lp: 6000 })
    tone({ wave: 'triangle', f: N.A3, dur: 0.22, gain: 0.11, att: 0.004, delay: 0.07, hold: 0.09 })
    tone({ wave: 'sine', f: N.E7, dur: 0.16, gain: 0.032, att: 0.004, delay: 0.13 })
  }

  // reroll: two dice-rattle ticks and a quick pitch blip
  function sfxReroll() {
    noise({ type: 'bandpass', f: 1900, q: 1.4, dur: 0.03, gain: 0.1, att: 0.001 })
    noise({ type: 'bandpass', f: 1500, q: 1.4, dur: 0.03, gain: 0.09, att: 0.001, delay: 0.07 })
    tone({ wave: 'p25', f: 620, to: 880, slideDur: 0.06, dur: 0.08, gain: 0.065, att: 0.003, delay: 0.07, lp: 4200 })
  }

  // buy: coin thunk + upward arpeggio with a sparkle
  function sfxBuy() {
    var arp = [[N.E5, 0.0, 0.08, 0.1], [N.G5, 0.045, 0.08, 0.1], [N.C6, 0.09, 0.09, 0.11], [N.E6, 0.135, 0.28, 0.12]]
    for (var i = 0; i < arp.length; i++) {
      tone({ wave: 'p25', f: arp[i][0], dur: arp[i][2], gain: arp[i][3], att: 0.003, delay: arp[i][1], hold: arp[i][2] * 0.3, lp: 5600 })
    }
    tone({ wave: 'triangle', f: N.C4, to: N.G3, slideDur: 0.09, dur: 0.1, gain: 0.19, att: 0.003 })
    tone({ wave: 'triangle', f: N.C5, dur: 0.3, gain: 0.1, att: 0.004, delay: 0.135, hold: 0.08 })
    tone({ wave: 'sine', f: N.E7, dur: 0.2, gain: 0.04, att: 0.004, delay: 0.17 })
  }

  // shipSelect: servo clunk + two-note confirm
  function sfxShipSelect() {
    noise({ type: 'bandpass', f: 720, q: 0.9, dur: 0.05, gain: 0.11, att: 0.002 })
    tone({ wave: 'triangle', f: 150, to: 92, slideDur: 0.07, dur: 0.09, gain: 0.19, att: 0.003 })
    tone({ wave: 'p25', f: N.G5, dur: 0.09, gain: 0.075, att: 0.004, delay: 0.09, lp: 5600 })
    tone({ wave: 'p25', f: N.C6, dur: 0.14, gain: 0.085, att: 0.004, delay: 0.15, hold: 0.06, sus: 0.6, lp: 6000 })
  }

  // click: tiny UI tick
  function sfxClick() {
    noise({ type: 'bandpass', f: 3000, q: 1.5, dur: 0.02, gain: 0.06, att: 0.001 })
    tone({ wave: 'triangle', f: 760, to: 520, slideDur: 0.025, dur: 0.035, gain: 0.075, att: 0.001 })
  }

  var BANK = {
    shoot: sfxShoot, enemyShot: sfxEnemyShot, hit: sfxHit, kill: sfxKill,
    playerHit: sfxPlayerHit, shieldBreak: sfxShieldBreak, dash: sfxDash,
    pickup: sfxPickup, levelUp: sfxLevelUp, bossSpawn: sfxBossSpawn,
    bossDown: sfxBossDown, victory: sfxVictory, death: sfxDeath,
    upgrade: sfxUpgrade, reroll: sfxReroll, buy: sfxBuy,
    shipSelect: sfxShipSelect, click: sfxClick
  }

  // ── unlock / mute ─────────────────────────────────────────────────────────
  function resumeCtx() {
    if (!ctx || ctx.state !== 'suspended') return
    try {
      var p = ctx.resume()
      if (p && typeof p.catch === 'function') p.catch(noop)
    } catch (e) {}
  }

  // First gesture (or any later one): create/resume the context. Idempotent.
  function unlock() {
    unlocked = true
    getCtx()
    resumeCtx()
  }

  function setMuted(m) {
    muted = !!m
    saveMuted()
    if (!muted) resumeCtx()
    return muted
  }

  // ── event entry ───────────────────────────────────────────────────────────
  function event(name) {
    var key = typeof name === 'string' ? name : String(name == null ? '' : name)
    log.push(key)
    if (log.length > MAX_LOG) log.shift()
    received[key] = (received[key] || 0) + 1
    if (!Object.prototype.hasOwnProperty.call(BANK, key)) return
    if (muted || !unlocked || !ctx || !bus) return
    var t = clock()
    var prev = lastAt[key]
    var win = THROTTLE[key] !== undefined ? THROTTLE[key] : 40
    if (prev !== undefined && t - prev < win) { throttled++; return }
    if (live >= MAX_VOICES) { dropped++; return }
    lastAt[key] = t
    try { BANK[key]() } catch (e) { return }
    counts[key] = (counts[key] || 0) + 1
    played.push(key)
    if (played.length > MAX_LOG) played.shift()
  }

  function state() {
    return {
      kind: 'synth',
      unlocked: unlocked,
      muted: muted,
      ctxState: ctx ? ctx.state : 'none',
      voices: live,
      throttled: throttled,
      dropped: dropped,
      last: played.slice(),
      counts: copy(counts),
      received: copy(received),
      hooks: HOOKS.length,
      storageKey: STORAGE_KEY
    }
  }

  // ── wiring ────────────────────────────────────────────────────────────────
  var gestures = ['pointerdown', 'touchstart', 'mousedown', 'keydown']
  for (var gi = 0; gi < gestures.length; gi++) {
    try { window.addEventListener(gestures[gi], unlock, { capture: true, passive: true }) } catch (e) {
      try { window.addEventListener(gestures[gi], unlock, true) } catch (e2) {}
    }
  }

  var API = {
    kind: 'synth',
    events: log,
    storageKey: STORAGE_KEY,
    hooks: HOOKS.slice(),
    event: event,
    unlock: unlock,
    setMuted: function (m) { return setMuted(m) },
    toggle: function () { return setMuted(!muted) },
    supports: function (name) { return Object.prototype.hasOwnProperty.call(BANK, name) },
    state: state,
    ready: null
  }
  // `muted` is a live property: reading gives the current state, assigning
  // goes through setMuted (persists the preference).
  try {
    Object.defineProperty(API, 'muted', {
      enumerable: true,
      get: function () { return muted },
      set: function (v) { setMuted(v) }
    })
  } catch (e) { API.muted = muted }
  window.VoidLanceAudio = API
})()
