// scene.js — VoidLance canvas renderer.
//
// Public surface (see UI-CONTRACT.md):
//   window.VoidLanceScene.mount(canvas, constants)  once, after DOM is ready
//   window.VoidLanceScene.draw(frame, dtMs)         every animation frame
//     frame = { nowMs, state, entities:{count,list:[...]}, events:[...] }
//
// World is 1600×900 px, the canvas is 1280×720 logical px at SCALE 1.0, so one
// world pixel is one canvas pixel and the camera (clamped to 0..320 × 0..180)
// slides a 1280×720 window across the arena. Everything drawn here is derived
// from `frame`; particles, ghosts, rings, floating numbers and screen shake are
// page-local visual state fed by `events` (contract §3, types 0..18).
//
// Assets are loaded lazily from web/assets/ (Lane B kit: craftpix ships + the
// CC0 laser pack; missiles are composed from laser sprites, and the unlicensed
// missile / misc / stars packs are not loaded). Missing or broken images never
// throw: ships fall back to a labelled striped placeholder, projectiles fall
// back to glowing dots. The starfield is procedural.
'use strict'

;(function () {
  const W = 1280, H = 720, WORLD_W = 1600, WORLD_H = 900, SCALE = 1.0
  const PI = Math.PI, TAU = PI * 2
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
  const lerp = (a, b, t) => a + (b - a) * t
  const easeOut = (t) => 1 - (1 - t) * (1 - t)

  const COL = {
    space: '#030a0e',
    player: '#3ef0e0',
    playerHi: '#c9fff9',
    ember: '#ff5a33',
    emberHi: '#ffb066',
    gold: '#ffcf5c',
    goldHi: '#fff0b8',
    white: '#ffffff'
  }
  const RGB = {
    player: '62,240,224',
    ember: '255,90,51',
    gold: '255,207,92',
    warm: '255,214,150',
    smoke: '60,74,84'
  }

  // Recipes baked into offscreen canvases once per ship sprite.
  //   flash : flat white silhouette (hit flash, drawn over the hull)
  //   rim   : flat ember silhouette (hostile outline drawn behind the hull)
  //   char  : scorched dark hull (the brief wreck that drifts away from a kill)
  const TINT = {
    flash: { kind: 'flat', rgb: [255, 255, 255] },
    rim: { kind: 'flat', rgb: [255, 92, 54] },
    char: { kind: 'char' }
  }

  // ── ships (craftpix space kit, Lane B v2) ─────────────────────────────────
  // One sprite per ship, drawn **nose up**, centred on the sim position and
  // rotated to the heading (rotation 0 = facing up, same convention as before).
  //   players : player_{0 Interceptor | 1 Juggernaut | 2 Phantom}_t1..t5, tier
  //             picked from the total in-run upgrade ranks (TIER_RANKS).
  //   enemies : enemy_0 scout, enemy_1 fighter, enemy_2 cruiser.
  //   bosses  : boss_{state.sector} — boss_1 pirate mech (sector 1),
  //             boss_2 crystal formation (sector 2), boss_3 organic UFO (3).
  // Draw sizes: `len` = on-screen length along the facing axis (height),
  // `max` = long-axis length for the wide boss hulls, `wmax` = width cap so a
  // wide flyer tier does not spill across the lane.
  const PLAYER_LEN = [60, 66, 57]       // Interceptor / Juggernaut / Phantom at t1
  const PLAYER_WMAX = 74
  const TIER_STEP = 0.035               // +3.5 % length per tier (about +14 % at t5)
  const TIER_RANKS = [2, 5, 9, 13]      // upgrade-rank sums where t2 / t3 / t4 / t5 begin
  const ENEMY_SPECS = [
    { len: 44, label: 'SCOUT' },
    { len: 58, label: 'FIGHTER' },
    { len: 86, label: 'CRUISER' },
    { max: 148, label: 'BOSS' }
  ]
  // Attract cast on the title screen: sprite, drawn length, hostile?
  const ATTRACT = [
    { key: 'player_0_t2', len: 64, enemy: false, label: 'SHIP' },
    { key: 'player_2_t1', len: 58, enemy: false, label: 'SHIP' },
    { key: 'enemy_1', len: 56, enemy: true, label: 'FIGHTER' }
  ]

  function playerSprite(cls, tier) { return 'player_' + clamp(cls | 0, 0, 2) + '_t' + clamp(tier | 0, 1, 5) }
  function enemySprite(kind, sector) {
    return kind === 3 ? 'boss_' + clamp(sector | 0, 1, 3) : 'enemy_' + clamp(kind | 0, 0, 2)
  }
  // Total in-run upgrade ranks → hull tier 1..5.
  function tierForState(state) {
    const u = state && state.upgrades ? state.upgrades : null
    if (!u) return 1
    let sum = 0
    for (let i = 0; i < u.length; i++) sum += u[i] | 0
    let tier = 1
    for (let k = 0; k < TIER_RANKS.length; k++) if (sum >= TIER_RANKS[k]) tier = k + 2
    return tier
  }
  // Drawn size of a sprite from its natural aspect. Falls back to a plain box
  // while the image is still loading or if it failed.
  function shipBox(key, spec) {
    const rec = IMG[key]
    const ok = !!(rec && rec.ok)
    if (!ok) {
      if (spec.max) return { w: spec.max, h: spec.max * 0.62 }
      const len = spec.len || 48
      return { w: Math.min(len * 0.9, spec.wmax || 999), h: len }
    }
    const w0 = rec.img.naturalWidth, h0 = rec.img.naturalHeight
    let sc
    if (spec.max) sc = spec.max / Math.max(w0, h0)
    else {
      sc = spec.len / h0
      if (spec.wmax && w0 * sc > spec.wmax) sc = spec.wmax / w0
    }
    return { w: w0 * sc, h: h0 * sc }
  }
  // Sprite + drawn box for the player's current ship class and upgrade tier.
  function playerLook(cls, state) {
    const c = clamp(cls | 0, 0, 2)
    const tier = tierForState(state)
    const key = playerSprite(c, tier)
    const len = PLAYER_LEN[c] * (1 + TIER_STEP * (tier - 1))
    const box = shipBox(key, { len: len, wmax: PLAYER_WMAX })
    return { key: key, tier: tier, w: box.w, h: box.h }
  }

  // ── projectile sprites: target width in world px + rotation rule ───────────
  const BOLTS = {
    p0: { key: 'laser_15', w: 76, rot: true },       // player pulse bolt (cyan comet)
    p1: { key: 'laser_10', w: 30, rot: false },      // spread pellet (yellow orb)
    p2: { key: 'laser_07', w: 28, rot: false },      // rear bolt (cyan orb)
    e0: { key: 'laser_14', w: 74, rot: true },       // enemy laser (red comet)
    e1: { key: 'laser_02', w: 40, rot: false },      // enemy radial plasma (red orb)
    e3: { key: 'laser_03', w: 58, rot: false },      // boss radial orb (magenta orb)
    // Missiles are built from the CC0 laser pack too (no missile art files):
    // a body comet + an exhaust streak + a pulsing glow head, see drawMissile.
    pm: { body: 'laser_43', bw: 50, trail: 'laser_37', tw: 62, trailA: 0.55, head: 'player', headR: 8.5 },  // player homing missile
    em: { body: 'laser_64', bw: 56, trail: 'laser_37', tw: 72, trailA: 0.85, head: 'ember', headR: 9.5 }    // enemy / boss missile
  }

  // ── assets ────────────────────────────────────────────────────────────────
  const SHIP_FILES = []
  for (let c = 0; c < 3; c++) for (let t = 1; t <= 5; t++) SHIP_FILES.push(playerSprite(c, t))
  SHIP_FILES.push('enemy_0', 'enemy_1', 'enemy_2', 'boss_1', 'boss_2', 'boss_3')
  const LASER_FILES = ['laser_02', 'laser_03', 'laser_07', 'laser_10', 'laser_14', 'laser_15', 'laser_37', 'laser_43', 'laser_64']

  const IMG = {}              // name -> { img, ok, failed, variants:{} }
  let assetsRequested = false

  function requestImage(name, src) {
    if (IMG[name]) return
    const rec = { img: new Image(), ok: false, failed: false, variants: {} }
    rec.img.onload = () => { rec.ok = rec.img.naturalWidth > 0; if (!rec.ok) rec.failed = true }
    rec.img.onerror = () => {
      rec.failed = true
      if (typeof console !== 'undefined' && console.warn) console.warn('[VoidLanceScene] asset missing: ' + src)
    }
    rec.img.src = src
    IMG[name] = rec
  }

  function loadAssets() {
    if (assetsRequested) return
    assetsRequested = true
    for (const n of SHIP_FILES) requestImage(n, 'assets/ships/' + n + '.png')
    for (const n of LASER_FILES) requestImage(n, 'assets/lasers/' + n + '.png')
  }

  // Tinted / silhouetted copy of a loaded sprite, cached per variant.
  function variant(name, tint) {
    const rec = IMG[name]
    if (!rec || !rec.ok) return null
    if (!tint) return rec.img
    if (rec.variants[tint]) return rec.variants[tint]
    const img = rec.img
    let c = null
    try {
      c = document.createElement('canvas')
      c.width = img.naturalWidth; c.height = img.naturalHeight
      const g = c.getContext('2d')
      const t = TINT[tint]
      if (t.kind === 'flat') {
        g.drawImage(img, 0, 0)
        g.globalCompositeOperation = 'source-in'
        g.fillStyle = 'rgb(' + t.rgb.join(',') + ')'
        g.fillRect(0, 0, c.width, c.height)
      } else {
        // char: scorched, desaturated, dark hull
        g.drawImage(img, 0, 0)
        const id = g.getImageData(0, 0, c.width, c.height)
        const d = id.data
        for (let i = 0; i < d.length; i += 4) {
          if (!d[i + 3]) continue
          const v = (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11) * 0.34 + 10
          d[i] = clamp(v * 0.80, 0, 255)
          d[i + 1] = clamp(v * 0.94, 0, 255)
          d[i + 2] = clamp(v * 1.06, 0, 255)
        }
        g.putImageData(id, 0, 0)
      }
    } catch (err) {
      c = null
    }
    rec.variants[tint] = c || img
    return rec.variants[tint]
  }

  function assetState(name) {
    const rec = IMG[name]
    if (!rec) return 'missing'
    if (rec.ok) return 'ok'
    if (rec.failed) return 'failed'
    return 'pending'
  }

  // ── view state ────────────────────────────────────────────────────────────
  const V = {
    canvas: null, ctx: null, dpr: 1, mounted: false, cw: W, ch: H,
    constants: null, reduced: false, now: 0, lastNow: 0,
    lastMode: -1, lastPaused: false,
    cam: { x: (WORLD_W - W) / 2, y: (WORLD_H - H) / 2 }, camInit: false,
    playerAngle: 0, aimAngle: 0, aimAt: -1e9, dashUntil: -1e9, thrAcc: 0, ghostAcc: 0, bossAcc: 0,
    angles: new Map(),
    parts: [], floats: [], rings: [], warns: [],
    shake: { at: -1e9, amp: 0, dur: 0 },
    flash: { at: -1e9, dur: 0, rgb: '255,255,255', a: 0 },
    dmgVig: -1e9, shieldFlashAt: -1e9, levelFlashAt: -1e9,
    attractNext: 0, attractAcc: 0,
    stars: null, shootSeed: 0,
    glow: {}, nebula: null, vig: null,
    // pointer tracker (logical canvas px) + reticle / aim-cue state
    pointer: { in: false, x: 0, y: 0, movedAt: -1e9 },
    reticle: {
      visible: false, mode: -1, x: 0, y: 0, target: false, fired: false, idle: false, shieldDown: false,
      firedAt: -1e9, lock: 0, lockKind: -1,
      aim: { dx: 1, dy: 0, ang: 0, dist: 0, has: false }
    }
  }

  // ── small utils ───────────────────────────────────────────────────────────
  function hash2(x, y) {
    let h = (x * 374761393 + y * 668265263) | 0
    h = (h ^ (h >>> 13)) * 1274126177 | 0
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296
  }
  function mulberry(seed) {
    let a = seed >>> 0
    return function () {
      a = a + 0x6D2B79F5 | 0
      let t = Math.imul(a ^ a >>> 15, 1 | a)
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
      return ((t ^ t >>> 14) >>> 0) / 4294967296
    }
  }
  const wrap = (v, m) => ((v % m) + m) % m

  // ── baked per-mount textures (glows, nebula, vignette, star list) ──────────
  function makeGlow(rgb) {
    const c = document.createElement('canvas')
    c.width = 64; c.height = 64
    const g = c.getContext('2d')
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32)
    gr.addColorStop(0, 'rgba(' + rgb + ',1)')
    gr.addColorStop(0.28, 'rgba(' + rgb + ',0.55)')
    gr.addColorStop(0.6, 'rgba(' + rgb + ',0.16)')
    gr.addColorStop(1, 'rgba(' + rgb + ',0)')
    g.fillStyle = gr
    g.fillRect(0, 0, 64, 64)
    return c
  }

  function buildTextures() {
    V.glow = {}
    for (const k in RGB) V.glow[k] = makeGlow(RGB[k])

    // nebula: cold teal clouds with one faint ember pocket, baked once
    const n = document.createElement('canvas')
    n.width = WORLD_W; n.height = WORLD_H
    const ng = n.getContext('2d')
    const blobs = [
      [330, 250, 560, 'rgba(16,78,92,0.34)', 'rgba(16,78,92,0)'],
      [930, 640, 620, 'rgba(12,62,78,0.30)', 'rgba(12,62,78,0)'],
      [1330, 190, 500, 'rgba(26,58,88,0.24)', 'rgba(26,58,88,0)'],
      [640, 840, 460, 'rgba(96,44,22,0.16)', 'rgba(96,44,22,0)'],
      [180, 760, 520, 'rgba(10,44,56,0.36)', 'rgba(10,44,56,0)']
    ]
    for (const b of blobs) {
      const gr = ng.createRadialGradient(b[0], b[1], 0, b[0], b[1], b[2])
      gr.addColorStop(0, b[3]); gr.addColorStop(1, b[4])
      ng.fillStyle = gr
      ng.fillRect(b[0] - b[2], b[1] - b[2], b[2] * 2, b[2] * 2)
    }
    V.nebula = n

    // screen-space damage vignette
    const vc = document.createElement('canvas')
    vc.width = W; vc.height = H
    const vg = vc.getContext('2d')
    const vgr = vg.createRadialGradient(W / 2, H / 2, 240, W / 2, H / 2, 780)
    vgr.addColorStop(0, 'rgba(255,56,26,0)')
    vgr.addColorStop(0.62, 'rgba(255,56,26,0.20)')
    vgr.addColorStop(1, 'rgba(255,40,16,0.58)')
    vg.fillStyle = vgr
    vg.fillRect(0, 0, W, H)
    V.vig = vc

    // star list: three parallax layers, deterministic
    const rnd = mulberry(0x51A7C0DE)
    const layers = [
      { par: 0.10, drift: 0.0016, n: 150, r: [0.6, 1.2], a: [0.22, 0.5], layer: 0 },
      { par: 0.26, drift: 0.0034, n: 78, r: [1.0, 1.9], a: [0.4, 0.8], layer: 1 },
      { par: 0.52, drift: 0.0062, n: 26, r: [1.6, 2.6], a: [0.6, 0.95], layer: 2 }
    ]
    const stars = []
    for (const L of layers) {
      for (let i = 0; i < L.n; i++) {
        const warm = rnd() < 0.16
        stars.push({
          x: rnd() * (W + 60), y: rnd() * (H + 60),
          r: lerp(L.r[0], L.r[1], rnd()),
          a: lerp(L.a[0], L.a[1], rnd()),
          par: L.par, drift: L.drift, layer: L.layer,
          tw: 0.6 + rnd() * 2.2, ph: rnd() * TAU,
          col: warm ? '255,214,170' : (rnd() < 0.3 ? '150,236,245' : '232,246,255')
        })
      }
    }
    V.stars = stars
  }

  // ── mount / resize ────────────────────────────────────────────────────────
  function setupCanvas() {
    const cv = V.canvas
    if (!cv) return
    const ctx = V.ctx
    const dpr = clamp(window.devicePixelRatio || 1, 1, 2)
    V.dpr = dpr
    const pw = Math.round(W * dpr), ph = Math.round(H * dpr)
    if (cv.width !== pw) cv.width = pw
    if (cv.height !== ph) cv.height = ph
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
  }

  function readReduced() {
    V.reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  }

  function mount(canvas, constants) {
    if (!canvas || typeof canvas.getContext !== 'function') return false
    V.canvas = canvas
    V.ctx = canvas.getContext('2d')
    if (!V.ctx) return false
    V.constants = constants || null
    V.mounted = true
    V.cw = W; V.ch = H
    readReduced()
    setupCanvas()
    if (!V.stars) buildTextures()
    loadAssets()
    if (!V._onResize) {
      V._onResize = () => { if (V.mounted) { setupCanvas(); readReduced() } }
      window.addEventListener('resize', V._onResize)
    }
    if (window.matchMedia && !V._mq) {
      try {
        V._mq = window.matchMedia('(prefers-reduced-motion: reduce)')
        if (V._mq.addEventListener) V._mq.addEventListener('change', readReduced)
      } catch (err) { V._mq = null }
    }
    // Pointer tracking for the reticle and the aim cue. Listeners live on the
    // canvas, so anything layered above it (overlays, HUD clusters, the sound
    // button) fires pointerleave and hides the reticle with no help from game.js.
    if (!V._onPointerMove && canvas.addEventListener) {
      V._onPointerMove = (e) => {
        const cv = V.canvas
        if (!cv) return
        const r = cv.getBoundingClientRect()
        if (!(r.width > 0 && r.height > 0)) return
        const lx = (e.clientX - r.left) * (W / r.width)
        const ly = (e.clientY - r.top) * (H / r.height)
        const p = V.pointer
        if (lx < 0 || ly < 0 || lx > W || ly > H) { p.in = false; return }
        const moved = !p.in || Math.abs(lx - p.x) > 0.5 || Math.abs(ly - p.y) > 0.5
        p.x = lx; p.y = ly; p.in = true
        if (moved) p.movedAt = V.now
      }
      V._onPointerLeave = () => { V.pointer.in = false }
      canvas.addEventListener('pointermove', V._onPointerMove, { passive: true })
      canvas.addEventListener('pointerleave', V._onPointerLeave, { passive: true })
      canvas.addEventListener('pointercancel', V._onPointerLeave, { passive: true })
    }
    V.lastMode = -1
    return true
  }

  // ── spawning helpers ──────────────────────────────────────────────────────
  function spawnPart(p) {
    if (V.parts.length >= 460) V.parts.splice(0, 24)
    V.parts.push(p)
  }
  function addFloat(text, x, y, rgb, size, dur) {
    if (V.floats.length >= 26) V.floats.shift()
    V.floats.push({ text: text, x: x, y: y, at: V.now, dur: dur || 720, rgb: rgb || RGB.warm, size: size || 10 })
  }
  function addRing(x, y, r0, r1, rgb, dur, width, fill) {
    if (V.rings.length >= 44) V.rings.shift()
    V.rings.push({ x: x, y: y, r0: r0, r1: r1, rgb: rgb, at: V.now, dur: dur, w: width || 2, fill: fill || 0 })
  }
  function addSparks(x, y, n, rgb, speed, life, size) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU
      const s = speed * (0.35 + Math.random() * 0.75)
      spawnPart({
        shape: 'spark', x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        age: 0, dur: life * (0.6 + Math.random() * 0.6), size: size * (0.7 + Math.random() * 0.6),
        rgb: rgb, drag: 0.0028
      })
    }
  }
  function addDots(x, y, n, rgb, speed, life, size, spread) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU
      const s = speed * Math.random()
      const ox = (Math.random() - 0.5) * (spread || 0), oy = (Math.random() - 0.5) * (spread || 0)
      spawnPart({
        shape: 'dot', x: x + ox, y: y + oy, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        age: 0, dur: life * (0.6 + Math.random() * 0.7), size: size * (0.7 + Math.random() * 0.7),
        rgb: rgb, drag: 0.004, grow: 0.6
      })
    }
  }
  function addShards(x, y, n, rgb, speed, life) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU
      const s = speed * (0.3 + Math.random() * 0.8)
      spawnPart({
        shape: 'shard', x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        age: 0, dur: life * (0.6 + Math.random() * 0.6), size: 3 + Math.random() * 4,
        rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 0.02, rgb: rgb, drag: 0.002
      })
    }
  }
  function addSmoke(x, y, n, speed, size, rgb) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU
      const s = speed * Math.random()
      spawnPart({
        shape: 'smoke', x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        age: 0, dur: 420 + Math.random() * 300, size: size * (0.7 + Math.random() * 0.6),
        rgb: rgb || RGB.smoke, drag: 0.003, grow: 1.6
      })
    }
  }
  function shake(amp, dur) {
    if (V.reduced) { V.shake.amp = Math.min(V.shake.amp, 1.5); V.shake.dur = Math.max(V.shake.dur, 80); V.shake.at = V.now; return }
    V.shake.at = V.now; V.shake.amp = amp; V.shake.dur = dur
  }
  function flash(rgb, a, dur) {
    V.flash.at = V.now; V.flash.rgb = rgb; V.flash.a = V.reduced ? a * 0.35 : a; V.flash.dur = dur
  }

  // Explosion: sparks + dots + smoke (+ shards for big things)
  function explode(x, y, kind) {
    if (kind >= 3) {
      addDots(x, y, 26, RGB.ember, 340, 720, 7, 22)
      addDots(x, y, 14, RGB.warm, 260, 560, 5, 14)
      addSparks(x, y, 26, RGB.emberHi, 520, 620, 2.4)
      addShards(x, y, 12, RGB.ember, 300, 900)
      addSmoke(x, y, 14, 90, 26)
      addRing(x, y, 20, 190, RGB.emberHi, 620, 3)
      addRing(x, y, 10, 120, RGB.warm, 420, 2)
    } else if (kind === 2) {
      addDots(x, y, 12, RGB.ember, 250, 520, 5, 10)
      addSparks(x, y, 14, RGB.emberHi, 380, 480, 2)
      addShards(x, y, 5, RGB.ember, 200, 700)
      addSmoke(x, y, 6, 60, 16)
      addRing(x, y, 8, 74, RGB.ember, 380, 2)
    } else if (kind === 1) {
      addDots(x, y, 7, RGB.ember, 200, 400, 4, 6)
      addSparks(x, y, 8, RGB.emberHi, 300, 380, 1.8)
      addSmoke(x, y, 3, 40, 10)
      addRing(x, y, 6, 46, RGB.ember, 300, 1.6)
    } else {
      addDots(x, y, 5, RGB.ember, 170, 340, 3.2, 4)
      addSparks(x, y, 5, RGB.emberHi, 240, 320, 1.6)
      addRing(x, y, 4, 28, RGB.ember, 240, 1.4)
    }
  }

  // A brief charred hull that drifts and fades after a kill (no destroyed sprites).
  function addWreck(key, w, h, x, y, dur) {
    spawnPart({
      shape: 'wreck', x: x, y: y, vx: (Math.random() - 0.5) * 22, vy: (Math.random() - 0.5) * 22,
      age: 0, dur: dur || 950, key: key, w: w, h: h,
      rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 0.5, drag: 0.004
    })
  }

  // ── events → local visual state ───────────────────────────────────────────
  function findPlayer(ents) {
    for (let i = 0; i < ents.length; i++) if (ents[i] && (ents[i].kind | 0) === 0) return ents[i]
    return null
  }

  function handleEvents(events, state, ents, now) {
    if (!events.length) return
    const player = findPlayer(ents)
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]
      if (!ev) continue
      const t = ev.type | 0
      const a = ev.a | 0, b = ev.b | 0, c = ev.c | 0
      const x = +ev.x || 0, y = +ev.y || 0
      const hasXY = x !== 0 || y !== 0
      switch (t) {
        case 0: { // SHOT — muzzle flash; remember aim from the muzzle offset
          V.reticle.firedAt = now
          if (player && (a === 0 || a === 1 || a === 2)) {
            const dx = x - player.x, dy = y - player.y
            if (dx * dx + dy * dy > 4) {
              V.aimAngle = Math.atan2(dy, dx) + PI / 2
              V.aimAt = now
            }
          }
          if (a === 3) { addSmoke(x, y, 2, 40, 8); break }
          addSparks(x, y, 3, RGB.player, 170, 170, 1.4)
          addDots(x, y, 1, RGB.playerHi, 30, 130, 3.4, 0)
          break
        }
        case 1: { // HIT — sparks + small damage number on enemy targets
          if (a === 0) { addSparks(x, y, 2, RGB.emberHi, 130, 150, 1.2); break }
          addSparks(x, y, 4, RGB.gold, 200, 200, 1.5)
          addDots(x, y, 1, RGB.goldHi, 30, 140, 3, 0)
          if (b > 0 && b < 20000) {
            addFloat(String(b), x + (Math.random() - 0.5) * 14, y - 10 - Math.random() * 6, RGB.warm, 10, 560)
          }
          break
        }
        case 2: { // KILL — explosion sized by enemy kind, credit float, charred hull
          const kind = clamp(a, 0, 3)
          explode(x, y, kind)
          if (c > 0) addFloat('+' + c, x, y - 22, RGB.gold, 20, 820)
          if (kind >= 2) {
            const key = enemySprite(kind, state ? state.sector : 1)
            const spec = ENEMY_SPECS[kind]
            const box = shipBox(key, { len: spec.len || 0, max: spec.max || 0 })
            addWreck(key, box.w, box.h, x, y, kind === 3 ? 1500 : 950)
          }
          break
        }
        case 3: { // PLAYER_HIT — a: 0 hull, 1 shield
          if (a === 1) {
            addRing(x, y, 14, 64, RGB.playerHi, 320, 2.4)
            addSparks(x, y, 8, RGB.playerHi, 220, 260, 1.6)
            V.shieldFlashAt = now
          } else {
            addSparks(x, y, 12, RGB.emberHi, 300, 330, 2)
            addDots(x, y, 5, RGB.ember, 160, 320, 4, 6)
            V.dmgVig = now
            shake(6, 260)
          }
          V.shieldFlashAt = now
          break
        }
        case 4: { // DASH
          V.dashUntil = now + 165
          V.ghostAcc = 99
          addSparks(x, y, 6, RGB.player, 260, 240, 1.6)
          addRing(x, y, 8, 40, RGB.player, 260, 1.6)
          break
        }
        case 5: { // PICKUP — a: 0 xp, b amount, c new xp
          addDots(x, y, 3, RGB.gold, 70, 320, 3, 6)
          addSparks(x, y, 2, RGB.goldHi, 120, 220, 1.3)
          if (a !== 0 && b > 0) addFloat('+' + b, x, y - 12, RGB.gold, 20, 700)
          break
        }
        case 6: { // LEVEL_UP
          const px = player ? player.x : x, py = player ? player.y : y
          addRing(px, py, 12, 150, RGB.playerHi, 560, 3)
          addRing(px, py, 6, 90, RGB.player, 420, 2)
          addDots(px, py, 14, RGB.player, 190, 620, 4, 10)
          addSparks(px, py, 14, RGB.playerHi, 320, 520, 1.8)
          flash('120,246,236', 0.20, 480)
          V.levelFlashAt = now
          break
        }
        case 7: { // BOSS_SPAWN — telegraph ring where the boss arrives
          if (V.warns.length > 6) V.warns.shift()
          V.warns.push({ x: x, y: y, at: now, dur: 1400 })
          addRing(x, y, 30, 120, RGB.ember, 700, 2)
          flash('255,110,60', 0.10, 420)
          shake(4, 320)
          break
        }
        case 8: { // BOSS_DOWN
          if (hasXY) {
            explode(x, y, 3)
            explode(x + 26, y - 18, 2)
            explode(x - 28, y + 14, 2)
            addRing(x, y, 30, 300, RGB.warm, 800, 3)
          }
          if (c > 0 && hasXY) addFloat('+' + c, x, y - 40, RGB.gold, 20, 1100)
          flash('255,150,90', 0.24, 620)
          shake(14, 820)
          break
        }
        case 9: { // SECTOR_CLEAR
          const px = player ? player.x : x, py = player ? player.y : y
          addRing(px, py, 16, 170, RGB.playerHi, 620, 2.4)
          if (c > 0) addFloat('+' + c, px, py - 46, RGB.gold, 20, 1100)
          flash('120,246,236', 0.12, 420)
          break
        }
        case 10: { // VICTORY
          flash('150,250,240', 0.26, 900)
          break
        }
        case 11: { // DEATH
          if (hasXY) {
            explode(x, y, 3)
            explode(x, y, 2)
            addRing(x, y, 20, 220, RGB.emberHi, 700, 3)
            if (player) {
              const look = playerLook(clamp(player.subtype | 0, 0, 2), state)
              addWreck(look.key, look.w, look.h, x, y, 1200)
            }
          }
          flash('255,96,56', 0.22, 700)
          shake(12, 700)
          break
        }
        case 12: { // UPGRADE
          const px = player ? player.x : x, py = player ? player.y : y
          addRing(px, py, 12, 84, RGB.player, 480, 2)
          addSparks(px, py, 8, RGB.playerHi, 240, 420, 1.6)
          break
        }
        case 16: { // RUN_START — fresh run: clear transient visuals
          V.parts.length = 0; V.floats.length = 0; V.rings.length = 0; V.warns.length = 0
          V.angles.clear()
          V.shake.at = -1e9; V.flash.at = -1e9; V.dmgVig = -1e9
          V.camInit = false; V.lastMode = -1
          break
        }
        case 17: { // ENEMY_SHOT
          if (a === 2) { addSmoke(x, y, 2, 34, 6); addSparks(x, y, 3, RGB.emberHi, 150, 180, 1.4); break }
          if (a === 3) { addDots(x, y, 2, RGB.emberHi, 40, 200, 5, 2); addSparks(x, y, 4, RGB.emberHi, 200, 220, 1.6); break }
          addSparks(x, y, 3, RGB.emberHi, 160, 170, 1.4)
          addDots(x, y, 1, RGB.ember, 30, 140, 3.4, 0)
          break
        }
        case 18: { // SHIELD_BREAK
          addRing(x, y, 14, 88, RGB.playerHi, 420, 2.6)
          addShards(x, y, 8, RGB.playerHi, 240, 480)
          addSparks(x, y, 12, RGB.player, 280, 360, 1.8)
          flash('120,246,236', 0.12, 320)
          shake(4, 220)
          V.shieldFlashAt = now
          break
        }
        default: break // 13 REROLL, 14 BUY_META, 15 SHIP_SELECT and unknown types draw nothing
      }
    }
  }

  // ── update: particles, floats, rings, warns + ambient emitters ─────────────
  function stepList(list, dt, fn) {
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i]
      p.age += dt
      if (p.age >= p.dur) { list[i] = list[list.length - 1]; list.pop(); continue }
      fn(p)
    }
  }

  function update(dt, now, state, ents, player) {
    if (dt > 0) {
      stepList(V.parts, dt, (p) => {
        const k = p.drag ? Math.max(0, 1 - p.drag * dt) : 1
        p.x += p.vx * dt / 1000
        p.y += p.vy * dt / 1000
        p.vx *= k; p.vy *= k
        if (p.vr) p.rot += p.vr * dt
      })
      stepList(V.floats, dt, (f) => { f.y -= 30 * dt / 1000 })
      stepList(V.rings, dt, () => {})
      stepList(V.warns, dt, () => {})
    }

    const mode = state ? (state.mode | 0) : 0

    // ambient emitters (player thrust, dash ghosts, boss thruster) — need dt > 0
    if (dt > 0 && player && mode === 1) {
      const sp = Math.hypot(player.vx || 0, player.vy || 0)
      const look = playerLook(clamp(player.subtype | 0, 0, 2), state)
      V.thrAcc += dt
      if (V.thrAcc >= 42) {
        V.thrAcc = 0
        const ang = playerAngle(player, now, state)
        const fx = Math.sin(ang), fy = -Math.cos(ang)
        const back = look.h * 0.46
        const tx = player.x - fx * back, ty = player.y - fy * back
        const j = 0.22
        spawnPart({
          shape: 'dot', x: tx + (Math.random() - 0.5) * 4, y: ty + (Math.random() - 0.5) * 4,
          vx: -fx * (40 + sp * 14 + Math.random() * 30) + (Math.random() - 0.5) * 26,
          vy: -fy * (40 + sp * 14 + Math.random() * 30) + (Math.random() - 0.5) * 26,
          age: 0, dur: 190 + Math.random() * 130, size: 2.6 + Math.min(2.4, sp * 0.5), rgb: RGB.player, drag: 0.004, grow: j
        })
      }
      if (now < V.dashUntil) {
        V.ghostAcc += dt
        if (V.ghostAcc >= 16) {
          V.ghostAcc = 0
          spawnPart({
            shape: 'ghost', x: player.x, y: player.y, vx: 0, vy: 0,
            age: 0, dur: 210, size: 0, key: look.key, w: look.w, h: look.h, ang: playerAngle(player, now, state)
          })
        }
      }
    }

    if (dt > 0 && mode === 0) {
      // attract scene: two friendlies and one hostile trading lazy fire
      V.attractAcc += dt
      if (now >= V.attractNext) {
        V.attractNext = now + 1250
        const A = attractActor(now, 0), B = attractActor(now, 1), C = attractActor(now, 2)
        attractBolt(A, 0)
        if (V.attractAcc > 2600) { attractBolt(C, 1); V.attractAcc = 0 }
        if (Math.random() < 0.5) attractBolt(B, 0)
      }
    }
  }

  // ── camera, angles, shake ─────────────────────────────────────────────────
  function computeCamera(now, state, player, mode) {
    let tx, ty
    if (mode === 0) {
      tx = (WORLD_W - W) / 2 + Math.sin(now * 0.00006) * 70
      ty = (WORLD_H - H) / 2 + Math.cos(now * 0.00004) * 36
      V.cam.x = tx; V.cam.y = ty; V.camInit = true
    } else if (player && (mode === 1 || mode === 2)) {
      tx = clamp(player.x - W / 2, 0, WORLD_W - W)
      ty = clamp(player.y - H / 2, 0, WORLD_H - H)
      if (!V.camInit) { V.cam.x = tx; V.cam.y = ty; V.camInit = true }
      V.cam.x = tx; V.cam.y = ty
    }
    return V.cam
  }

  function enemyAngle(e, dt) {
    const vx = +e.vx || 0, vy = +e.vy || 0
    const sp = Math.hypot(vx, vy)
    if (sp > 0.22) {
      // remember by coarse position so a slowing ship keeps its heading
      const key = (e.subtype | 0) + ':' + Math.round(e.x / 20) + ':' + Math.round(e.y / 20)
      const ang = Math.atan2(vy, vx) + PI / 2
      if (V.angles.size > 260) V.angles.clear()
      const prev = V.angles.get(key)
      V.angles.set(key, prev == null ? ang : prev + angleDiff(prev, ang) * 0.5)
      return V.angles.get(key)
    }
    return e._pa != null ? e._pa : 0
  }
  function angleDiff(from, to) {
    let d = (to - from) % TAU
    if (d > PI) d -= TAU
    if (d < -PI) d += TAU
    return d
  }

  // Pointer → world aim vector (visual only; game.js still drives the sim's
  // aim). Falls back to (1, 0) — the default aim game.js sends before any
  // pointer input — when the pointer has not been seen.
  function aimVector(p) {
    const px = +p.x || 0, py = +p.y || 0
    if (V.pointer.in) {
      const dx = V.pointer.x + V.cam.x - px, dy = V.pointer.y + V.cam.y - py
      const d = Math.hypot(dx, dy)
      if (d > 4) return { dx: dx / d, dy: dy / d, ang: Math.atan2(dy, dx), dist: d, has: true }
    }
    return { dx: 1, dy: 0, ang: 0, dist: 0, has: false }
  }

  function playerAngle(p, now, state) {
    // the ship faces the pointer whenever the scene knows where it is
    if (V.pointer.in) {
      const dx = V.pointer.x + V.cam.x - (+p.x || 0), dy = V.pointer.y + V.cam.y - (+p.y || 0)
      if (dx * dx + dy * dy > 36) {
        V.playerAngle = Math.atan2(dy, dx) + PI / 2
        return V.playerAngle
      }
    }
    if (now - V.aimAt < 420) return V.aimAngle
    const sp = Math.hypot(+p.vx || 0, +p.vy || 0)
    if (sp > 0.5) V.playerAngle = Math.atan2(p.vy, p.vx) + PI / 2
    return V.playerAngle
  }

  function shakeOffset(now) {
    const s = V.shake
    const t = (now - s.at) / s.dur
    if (!(t >= 0 && t < 1) || V.reduced) return { x: 0, y: 0 }
    const a = s.amp * (1 - t) * (1 - t)
    return {
      x: Math.round(Math.sin(now * 0.091 + 1.3) * a + Math.sin(now * 0.157) * a * 0.5),
      y: Math.round(Math.cos(now * 0.083 + 0.7) * a + Math.sin(now * 0.173 + 2) * a * 0.5)
    }
  }

  // ── reticle & aim cue ─────────────────────────────────────────────────────
  // Geometry, timings and states for the in-canvas targeting reticle. All
  // numbers are logical canvas px / ms. See UI-CONTRACT.md "Reticle & aim cue".
  const RETICLE = {
    ring: 11,                  // idle ring radius
    ringLock: 8.6,             // ring radius when a target is locked
    tickA: 14,                 // cardinal tick start radius (idle)
    tickB: 19,                 // cardinal tick end radius (idle)
    kickMs: 120,               // fire-kick duration after a SHOT event
    kickPx: 2.2,               // how far the cardinal ticks kick outward
    kickRing: 5.5,             // extra ring travel of the fading kick ring
    idleMs: 1500,              // pointer stillness before the breathing pulse begins
    bracket: 14,               // lock corner-bracket half-size
    bracketLeg: 5.5,           // bracket leg length
    lockR: [24, 28, 38, 62],   // generous "on target" radius per enemy kind (scout..boss)
    cue: [14, 24, 34],         // aim chevrons: px ahead of the player's nose (clears the shield bubble)
    cueAlpha: [0.7, 0.46, 0.28],
    cueSize: [5.2, 4.4, 3.6]
  }

  function mixRgb3(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
  }

  // Per-frame reticle state, resolved once the camera for this frame is known.
  function updateReticle(now, dt, state, mode, buckets, cam, sh, player) {
    const R = V.reticle
    const p = V.pointer
    R.mode = mode
    R.x = p.x; R.y = p.y
    R.visible = mode === 1 && p.in
    // pointer → world (the reticle is drawn in screen space under the pointer;
    // world coords are only needed for the target-lock test)
    const wx = p.x + cam.x - sh.x, wy = p.y + cam.y - sh.y
    let target = false, kind = -1
    if (R.visible) {
      const en = buckets[3]
      let best = 1e18
      for (let i = 0; i < en.length; i++) {
        const e = en[i]
        if (!e) continue
        const k = clamp(e.subtype | 0, 0, 3)
        const rr = RETICLE.lockR[k]
        const dx = (+e.x || 0) - wx, dy = (+e.y || 0) - wy
        const d2 = dx * dx + dy * dy
        if (d2 <= rr * rr && d2 < best) { best = d2; target = true; kind = k }
      }
    }
    R.target = target
    R.lockKind = kind
    if (!R.visible) { R.lock = 0; R.idle = false; R.fired = false }
    else {
      const step = dt > 0 ? Math.min(1, dt / 55) : 0
      R.lock += ((target ? 1 : 0) - R.lock) * step
      if (!target && R.lock < 0.01) R.lock = 0
      const since = now - R.firedAt
      R.fired = since >= 0 && since < RETICLE.kickMs
      R.idle = (now - p.movedAt) > RETICLE.idleMs
    }
    R.shieldDown = !!(state && state.player && (+state.player.shield || 0) <= 0)
    const aim = player ? aimVector(player) : { dx: 1, dy: 0, ang: 0, dist: 0, has: false }
    R.aim.dx = aim.dx; R.aim.dy = aim.dy; R.aim.ang = aim.ang; R.aim.dist = aim.dist; R.aim.has = aim.has
  }

  // Screen-space reticle drawn under the pointer while a run is live (mode 1).
  //   free aim        cyan ring + 4 cardinal ticks + cyan-white centre dot
  //   target lock     ring tightens, turns ember and 4 corner brackets close in
  //   shield offline  everything dims and desaturates (never hidden)
  //   fire kick       ring / ticks snap outward and fade over 120 ms after SHOT
  //   idle            gentle breathing pulse after 1.5 s without pointer motion
  // Every stroke is drawn three times: dark halo, soft additive glow, crisp core.
  function drawReticle(g, now) {
    const R = V.reticle
    if (!R.visible) return
    const lk = R.lock
    const shieldDown = R.shieldDown
    const on = shieldDown ? 0.55 : 1
    let col = mixRgb3([62, 240, 224], [255, 176, 102], lk)
    let dot = mixRgb3([222, 255, 251], [255, 255, 255], lk)
    if (shieldDown) { col = mixRgb3(col, [128, 152, 154], 0.62); dot = mixRgb3(dot, [150, 170, 172], 0.5) }
    // fire kick: the base ring stays put and keeps its weight (sustained fire
    // must never dim the reticle); instead the ticks nudge out 2 px and a thin
    // outer ring expands and fades over 120 ms after every SHOT event.
    let kick = 0, kickK = -1
    const since = now - R.firedAt
    if (!V.reduced && since >= 0 && since < RETICLE.kickMs) {
      kickK = since / RETICLE.kickMs
      kick = RETICLE.kickPx * easeOut(kickK)
    }
    let brR = 0, brA = 1, brB = 0
    if (R.idle && !V.reduced) {
      brB = 0.5 + 0.5 * Math.sin(now * 0.0034)
      brR = 0.9 * brB * (1 - lk * 0.5)
      brA = 1 + 0.14 * brB
    }
    const ringR = lerp(RETICLE.ring, RETICLE.ringLock, lk) + brR
    const tickA = lerp(RETICLE.tickA, 12.6, lk) + kick + brR * 0.6
    const tickB = lerp(RETICLE.tickB, 15.8, lk) + kick + brR * 0.6
    const alpha = clamp((0.86 + 0.14 * lk) * brA * on, 0, 1)
    const rgb = Math.round(col[0]) + ',' + Math.round(col[1]) + ',' + Math.round(col[2])
    const drgb = Math.round(dot[0]) + ',' + Math.round(dot[1]) + ',' + Math.round(dot[2])

    g.save()
    g.translate(R.x, R.y)
    g.lineCap = 'round'
    g.lineJoin = 'round'
    const stroke = (pathFn, width, a, glow) => {
      if (a <= 0.015) return
      g.globalCompositeOperation = 'source-over'
      g.strokeStyle = 'rgba(2,6,9,' + (0.66 * Math.min(1, a * 1.25)).toFixed(3) + ')'
      g.lineWidth = width + 2.8
      g.beginPath(); pathFn(); g.stroke()
      if (glow > 0.01) {
        g.globalCompositeOperation = 'lighter'
        g.strokeStyle = 'rgb(' + rgb + ')'
        g.globalAlpha = a * 0.24 * glow
        g.lineWidth = width + 3.4
        g.beginPath(); pathFn(); g.stroke()
        g.globalAlpha = 1
      }
      g.globalCompositeOperation = 'source-over'
      g.strokeStyle = 'rgb(' + rgb + ')'
      g.globalAlpha = a
      g.lineWidth = width
      g.beginPath(); pathFn(); g.stroke()
      g.globalAlpha = 1
    }

    // faint field glow behind the reticle (ember when locked, cyan otherwise)
    g.globalCompositeOperation = 'lighter'
    if (lk > 0.02) {
      g.globalAlpha = 0.22 * lk * on
      g.drawImage(V.glow.ember, -25, -25, 50, 50)
    } else if (!shieldDown) {
      g.globalAlpha = 0.10
      g.drawImage(V.glow.player, -22, -22, 44, 44)
    }
    g.globalAlpha = 1

    // ring
    stroke(() => { g.arc(0, 0, ringR, 0, TAU) }, 1.5, alpha, 1)
    // fire kick: fading outer ring
    if (kickK >= 0) {
      const kr = ringR + 1.6 + RETICLE.kickRing * easeOut(kickK)
      stroke(() => { g.arc(0, 0, kr, 0, TAU) }, 1.3, alpha * (1 - kickK) * 0.85, 0.6)
    }
    // 4 cardinal ticks (fade as the lock brackets take over)
    const tickAl = alpha * (1 - 0.55 * lk)
    for (let k = 0; k < 4; k++) {
      const a = k * PI / 2
      const cx = Math.cos(a), sy = Math.sin(a)
      stroke(() => { g.moveTo(cx * tickA, sy * tickA); g.lineTo(cx * tickB, sy * tickB) }, 2, tickAl, 0.8)
    }
    // lock: four corner brackets (L shapes) fade in with the lock blend
    if (lk > 0.02) {
      const b = RETICLE.bracket + kick * 0.5 + brR * 0.5
      const leg = RETICLE.bracketLeg
      const la = alpha * lk
      for (let sx = -1; sx <= 1; sx += 2) {
        for (let sy = -1; sy <= 1; sy += 2) {
          stroke(() => {
            g.moveTo(sx * (b - leg), sy * b)
            g.lineTo(sx * b, sy * b)
            g.lineTo(sx * b, sy * (b - leg))
          }, 2.1, la, 1)
        }
      }
    }
    // centre dot with its own dark ring so it survives bright pixels
    g.globalCompositeOperation = 'source-over'
    const dr = 1.7 + 0.35 * lk + (R.idle && !V.reduced ? 0.25 * brB : 0)
    g.globalAlpha = Math.min(1, alpha + 0.12)
    g.fillStyle = 'rgba(2,6,9,0.7)'
    g.beginPath(); g.arc(0, 0, dr + 2.1, 0, TAU); g.fill()
    g.fillStyle = 'rgb(' + drgb + ')'
    g.beginPath(); g.arc(0, 0, dr, 0, TAU); g.fill()
    g.restore()
  }

  // Ship aim cue: three small chevrons ahead of the nose along the aim vector
  // (world space, same pass as the ship). Cyan and low-alpha so it reads as an
  // instrument, not a shot. They tighten and brighten on a lock, fade when the
  // pointer is almost on top of the ship, and dim with the shield.
  function drawAimCue(g, p, look, now) {
    const R = V.reticle
    if (R.mode !== 1) return
    const aim = R.aim
    const x = +p.x || 0, y = +p.y || 0
    const half = look.h * 0.5
    const lk = R.lock
    let near = 1
    if (aim.has) near = clamp((aim.dist - 16) / 30, 0, 1)
    if (near <= 0.02) return
    const dim = R.shieldDown ? 0.7 : 1
    const tight = 1 - 0.2 * lk
    const core = lk > 0.5 ? '168,255,244' : '62,240,224'
    g.save()
    g.translate(x, y)
    g.rotate(aim.ang)
    g.lineCap = 'round'
    g.lineJoin = 'round'
    for (let i = 0; i < RETICLE.cue.length; i++) {
      const d = half + RETICLE.cue[i] * tight
      const size = RETICLE.cueSize[i]
      const a = clamp(RETICLE.cueAlpha[i] * near * dim * (1 + 0.18 * lk), 0, 1)
      if (a <= 0.02) continue
      g.strokeStyle = 'rgba(2,6,9,' + Math.min(1, a * 0.95).toFixed(3) + ')'
      g.lineWidth = 3.6
      g.beginPath()
      g.moveTo(d - 2.8, -size); g.lineTo(d, 0); g.lineTo(d - 2.8, size)
      g.stroke()
      g.strokeStyle = 'rgb(' + core + ')'
      g.lineWidth = 1.6
      g.globalAlpha = a
      g.beginPath()
      g.moveTo(d - 2.8, -size); g.lineTo(d, 0); g.lineTo(d - 2.8, size)
      g.stroke()
      g.globalAlpha = 1
    }
    g.restore()
  }

  // ── background ────────────────────────────────────────────────────────────
  function drawBackground(g, cam, sh, now) {
    g.fillStyle = COL.space
    g.fillRect(0, 0, W, H)

    // nebula (very slow parallax)
    if (V.nebula) {
      const nx = -cam.x * 0.08 - 30 + sh.x * 0.25
      const ny = -cam.y * 0.08 - 24 + sh.y * 0.25
      g.drawImage(V.nebula, nx, ny, WORLD_W, WORLD_H)
    }

    // stars
    const stars = V.stars
    if (stars) {
      const t = V.reduced ? 0 : now
      const twk = V.reduced ? 0 : 1
      g.save()
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i]
        const x = wrap(s.x - cam.x * s.par - t * s.drift * 60 + sh.x * s.par * 0.6, W + 40) - 20
        const y = wrap(s.y - cam.y * s.par + sh.y * s.par * 0.6, H + 40) - 20
        let a = s.a
        if (twk) a *= 0.78 + 0.22 * Math.sin(t * 0.0021 * s.tw + s.ph)
        if (s.layer === 2) {
          // near stars: bright core + cross glint
          g.fillStyle = 'rgba(' + s.col + ',' + (a * 0.22).toFixed(3) + ')'
          g.fillRect(Math.round(x) - 4, Math.round(y), 9, 1)
          g.fillRect(Math.round(x), Math.round(y) - 4, 1, 9)
          g.fillStyle = 'rgba(' + s.col + ',' + a.toFixed(3) + ')'
          g.fillRect(Math.round(x - s.r / 2), Math.round(y - s.r / 2), Math.ceil(s.r), Math.ceil(s.r))
        } else {
          g.fillStyle = 'rgba(' + s.col + ',' + a.toFixed(3) + ')'
          const r = s.layer === 1 ? Math.ceil(s.r) : 1
          g.fillRect(Math.round(x), Math.round(y), r, r)
        }
      }
      // one slow shooting star every 7 s (not in reduced motion)
      if (!V.reduced) {
        const period = 7000
        const k = Math.floor(now / period)
        const pr = (now - k * period) / period
        if (pr < 0.09) {
          const h1 = hash2(k, 11), h2 = hash2(k, 29)
          const sx = 120 + h1 * 900, sy = 40 + h2 * 240
          const dir = h1 > 0.5 ? 1 : -1
          const p = pr / 0.09
          const x = sx + dir * p * 260, y = sy + p * 150
          const grd = g.createLinearGradient(x - dir * 90, y - 52, x, y)
          grd.addColorStop(0, 'rgba(180,240,250,0)')
          grd.addColorStop(1, 'rgba(210,250,255,' + (0.75 * (1 - p)).toFixed(3) + ')')
          g.strokeStyle = grd
          g.lineWidth = 1.6
          g.beginPath(); g.moveTo(x - dir * 90, y - 52); g.lineTo(x, y); g.stroke()
        }
      }
      g.restore()
    }
  }

  // ── attract scene (title) ─────────────────────────────────────────────────
  function attractActor(now, which) {
    // Actors cruise the band between the tagline and the service record on the
    // left of the title overlay. The title camera sits at ~(160, 90) in world
    // space, so every coordinate below is that screen band + (160, 90).
    const t = now / 1000
    const cast = ATTRACT[which]
    if (which === 0) { // Interceptor t2
      const x = 452 + 152 * Math.sin(t * 0.24 + 0.4)
      const y = 536 + 62 * Math.sin(t * 0.37 + 1.3)
      const vx = 152 * 0.24 * Math.cos(t * 0.24 + 0.4)
      const vy = 62 * 0.37 * Math.cos(t * 0.37 + 1.3)
      return { x: x, y: y, ang: Math.atan2(vy, vx) + PI / 2, key: cast.key, len: cast.len, enemy: cast.enemy, label: cast.label }
    }
    if (which === 1) { // Phantom t1
      const x = 374 + 104 * Math.cos(t * 0.31 + 1.9)
      const y = 568 + 44 * Math.sin(t * 0.46 + 0.4)
      const vx = -104 * 0.31 * Math.sin(t * 0.31 + 1.9)
      const vy = 44 * 0.46 * Math.cos(t * 0.46 + 0.4)
      return { x: x, y: y, ang: Math.atan2(vy, vx) + PI / 2, key: cast.key, len: cast.len, enemy: cast.enemy, label: cast.label }
    }
    const x = 478 + 148 * Math.sin(t * 0.19 + 3.6)
    const y = 576 + 56 * Math.cos(t * 0.27 + 0.2)
    const vx = 148 * 0.19 * Math.cos(t * 0.19 + 3.6)
    const vy = -56 * 0.27 * Math.sin(t * 0.27 + 0.2)
    return { x: x, y: y, ang: Math.atan2(vy, vx) + PI / 2, key: cast.key, len: cast.len, enemy: cast.enemy, label: cast.label }
  }

  function attractBolt(actor, hostile) {
    const ang = actor.ang
    const fx = Math.sin(ang), fy = -Math.cos(ang)
    spawnPart({
      shape: 'bolt', x: actor.x + fx * 34, y: actor.y + fy * 34,
      vx: fx * 330, vy: fy * 330, age: 0, dur: 780, size: 0,
      rgb: hostile ? RGB.ember : RGB.player, hostile: !!hostile, drag: 0
    })
  }

  function drawAttract(g, now) {
    // keep actors drawn in front of the background but behind particles
    for (let i = 0; i < ATTRACT.length; i++) {
      const a = attractActor(now, i)
      const box = shipBox(a.key, { len: a.len, wmax: 78 })
      g.save()
      g.globalCompositeOperation = 'lighter'
      const gr = a.enemy ? Math.max(box.w, box.h) * 0.95 : 40 + box.h * 0.25
      g.globalAlpha = a.enemy ? 0.14 : 0.17
      g.drawImage(V.glow[a.enemy ? 'ember' : 'player'], a.x - gr, a.y - gr, gr * 2, gr * 2)
      g.restore()
      drawEngineGlow(g, a.x, a.y, a.ang, box.h * 0.44, a.enemy ? 0.28 : 0.34, a.enemy ? 0.42 : 0.62, a.enemy, now)
      drawShip(g, a.key, a.x, a.y, a.ang, box.w, box.h, { enemy: a.enemy, rim: a.enemy ? 0.42 : 0, label: a.label })
    }
  }

  // ── ships ─────────────────────────────────────────────────────────────────
  // Forward unit vector for a rotation `ang` (0 = facing up).
  const fwdX = (ang) => Math.sin(ang)
  const fwdY = (ang) => -Math.cos(ang)

  // Engine bloom behind the hull. `back` = distance from the ship centre to the
  // tail along the ship's own forward axis; `sizeK` scales the glow radius.
  function drawEngineGlow(g, x, y, ang, back, sizeK, alpha, enemy, now) {
    const fx = fwdX(ang), fy = fwdY(ang)
    const tx = x - fx * back, ty = y - fy * back
    const flick = V.reduced ? 0.8 : 0.7 + 0.3 * Math.sin(now * 0.03 + x * 0.13)
    g.save()
    g.globalCompositeOperation = 'lighter'
    g.globalAlpha = alpha * (enemy ? 0.8 : 1)
    const r = sizeK * (enemy ? 56 : 64) * flick
    g.drawImage(V.glow[enemy ? 'ember' : 'player'], tx - r, ty - r, r * 2, r * 2)
    g.restore()
  }

  function drawShieldBubble(g, x, y, r, now, state) {
    const p = state && state.player
    const hitDt = now - V.shieldFlashAt
    const flashK = hitDt >= 0 && hitDt < 320 ? 1 - hitDt / 320 : 0
    const shimmer = V.reduced ? 0 : now * 0.0016
    g.save()
    g.globalCompositeOperation = 'lighter'
    g.globalAlpha = 0.34 + flashK * 0.5
    g.strokeStyle = 'rgba(150,244,255,' + (0.55 + flashK * 0.45).toFixed(3) + ')'
    g.lineWidth = 1.6 + flashK * 1.6
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.stroke()
    // two rotating arc highlights
    g.strokeStyle = 'rgba(200,252,255,' + (0.55 + flashK * 0.4).toFixed(3) + ')'
    g.lineWidth = 2.4
    for (let k = 0; k < 2; k++) {
      const a0 = shimmer + k * PI + 0.4
      g.beginPath(); g.arc(x, y, r - 1.5, a0, a0 + 0.85); g.stroke()
      const b0 = -shimmer * 1.3 + k * PI + 2.2
      g.beginPath(); g.arc(x, y, r + 1.5, b0, b0 + 0.5); g.stroke()
    }
    // soft interior fill
    g.globalAlpha = 0.10 + flashK * 0.22
    g.fillStyle = '#8ef4ff'
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill()
    g.restore()
  }

  // Draw one ship sprite centred at (x, y), rotated by `ang` (0 = nose up).
  // opts: { enemy, label, alpha, flash, rim }
  //   rim   = 0..1 ember silhouette behind the hull (hostile outline)
  //   flash = hit flash: white silhouette composited over the hull
  function drawShip(g, key, x, y, ang, w, h, opts) {
    const o = opts || {}
    const img = variant(key, null)
    const color = o.enemy ? COL.ember : COL.player
    const alpha = o.alpha != null ? o.alpha : 1
    if (!img) {
      if (assetState(key) === 'failed') placeholder(g, x, y, Math.max(22, w), Math.max(26, h), o.label || 'SHIP', color, ang, alpha)
      else pendingMark(g, x, y, 10, color, alpha)
      return
    }
    g.save()
    g.translate(x, y)
    g.rotate(ang)
    g.globalAlpha *= alpha
    if (o.rim) {
      const rim = variant(key, 'rim')
      if (rim) {
        g.save()
        g.globalCompositeOperation = 'lighter'
        g.globalAlpha *= o.rim
        const k = 1.075
        g.drawImage(rim, -w * k / 2, -h * k / 2, w * k, h * k)
        g.restore()
      }
    }
    g.drawImage(img, -w / 2, -h / 2, w, h)
    if (o.flash) {
      const fl = variant(key, 'flash')
      if (fl) {
        g.globalAlpha *= 0.8
        g.drawImage(fl, -w / 2, -h / 2, w, h)
      }
    }
    g.restore()
  }

  // labelled striped placeholder for a sprite that failed to load
  function placeholder(g, x, y, w, h, label, color, ang, alpha) {
    g.save()
    g.globalAlpha *= alpha == null ? 1 : alpha
    g.translate(x, y)
    g.rotate(ang || 0)
    g.fillStyle = 'rgba(14,26,34,0.92)'
    g.fillRect(-w / 2, -h / 2, w, h)
    g.save()
    g.beginPath(); g.rect(-w / 2, -h / 2, w, h); g.clip()
    g.strokeStyle = 'rgba(200,235,245,0.16)'
    g.lineWidth = 1
    for (let k = -h; k < w + h; k += 6) {
      g.beginPath(); g.moveTo(-w / 2 + k, -h / 2); g.lineTo(-w / 2 + k - h, h / 2); g.stroke()
    }
    g.restore()
    g.strokeStyle = color
    g.lineWidth = 1.2
    g.strokeRect(-w / 2 + 0.5, -h / 2 + 0.5, w - 1, h - 1)
    g.restore()
    g.save()
    g.fillStyle = color
    g.font = '10px ElvPx10, monospace'
    g.textAlign = 'center'; g.textBaseline = 'middle'
    g.fillText(label, x, y + 1)
    g.restore()
  }
  function pendingMark(g, x, y, r, color, alpha) {
    g.save()
    g.globalAlpha *= alpha == null ? 1 : alpha
    g.translate(x, y)
    g.rotate(PI / 4)
    g.fillStyle = color
    g.globalAlpha *= 0.75
    g.fillRect(-r, -r, r * 2, r * 2)
    g.restore()
  }

  function drawEnemy(g, e, now, state) {
    const kind = clamp(e.subtype | 0, 0, 3)
    const spec = ENEMY_SPECS[kind]
    const flags = e.flags | 0
    const flash = (flags & 1) !== 0
    const elite = (flags & 2) !== 0
    const phase2 = (flags & 4) !== 0
    const ang = enemyAngle(e, 0)
    e._pa = ang
    const x = +e.x || 0, y = +e.y || 0
    const key = enemySprite(kind, state ? state.sector : 1)
    const box = shipBox(key, kind === 3
      ? { max: spec.max * (elite ? 1.08 : 1) }
      : { len: spec.len * (elite ? 1.12 : 1) })

    // hostile ground glow
    g.save()
    g.globalCompositeOperation = 'lighter'
    const pulse = V.reduced ? 0 : 0.5 + 0.5 * Math.sin(now * 0.004 + x * 0.01)
    const gr = Math.max(34, Math.max(box.w, box.h) * 0.95)
    g.globalAlpha = (kind === 3 ? 0.24 : 0.14) + (phase2 ? 0.08 * pulse : 0)
    g.drawImage(V.glow.ember, x - gr, y - gr, gr * 2, gr * 2)
    g.restore()

    // elite / boss phase marks under the hull
    if (elite) {
      g.save()
      g.translate(x, y)
      g.rotate(V.reduced ? 0 : now * 0.0006)
      g.strokeStyle = 'rgba(255,190,110,0.75)'
      g.lineWidth = 1.6
      const rr = Math.max(box.w, box.h) * 0.62 + 4
      for (let k = 0; k < 4; k++) {
        g.beginPath(); g.arc(0, 0, rr, k * PI / 2 + 0.2, k * PI / 2 + 0.95); g.stroke()
      }
      g.restore()
    }
    if (kind === 3) {
      // boss: rotating targeting brackets around the hull
      const rr = Math.max(box.w, box.h) * 0.5 + 34 + (phase2 ? 6 * pulse : 0)
      g.save()
      g.translate(x, y)
      g.rotate(V.reduced ? 0 : now * 0.0005)
      g.strokeStyle = phase2 ? 'rgba(255,170,100,0.8)' : 'rgba(255,120,70,0.55)'
      g.lineWidth = 2
      for (let k = 0; k < 4; k++) {
        const a0 = k * PI / 2 + 0.25
        g.beginPath(); g.arc(0, 0, rr, a0, a0 + 0.6); g.stroke()
      }
      g.restore()
    }

    drawEngineGlow(g, x, y, ang, box.h * 0.42, kind === 3 ? 0.52 : kind === 2 ? 0.34 : 0.27, kind === 3 ? 0.32 : 0.24, true, now)

    // ember rim keeps every fleet (even the blue crystal scout) reading hostile
    drawShip(g, key, x, y, ang, box.w, box.h, { enemy: true, flash: flash, rim: kind === 3 ? 0.5 : 0.4, label: spec.label })
  }

  function drawPlayer(g, p, now, state) {
    const cls = clamp(p.subtype | 0, 0, 2)
    const look = playerLook(cls, state)
    const ang = playerAngle(p, now, state)
    const x = +p.x || 0, y = +p.y || 0
    const invuln = state && state.player ? +state.player.invulnMs || 0 : 0
    let alpha = 1
    if (invuln > 0 && !V.reduced) alpha = (Math.floor(now / 55) % 2 === 0) ? 1 : 0.42
    else if (invuln > 0) alpha = 0.8
    const dashing = now < V.dashUntil

    g.save()
    g.globalCompositeOperation = 'lighter'
    const gr = 40 + look.h * 0.25
    g.globalAlpha = 0.20
    g.drawImage(V.glow.player, x - gr, y - gr, gr * 2, gr * 2)
    g.restore()

    drawEngineGlow(g, x, y, ang, look.h * 0.44, cls === 1 ? 0.34 : 0.28, dashing ? 0.8 : 0.55, false, now)

    drawShip(g, look.key, x, y, ang, look.w, look.h, { alpha: alpha, label: 'SHIP' })

    // shield bubble: only while the shield holds (i-frames use the blink above)
    const shield = state && state.player ? +state.player.shield || 0 : 0
    if (shield > 0) drawShieldBubble(g, x, y, Math.max(32, look.h * 0.5 + 5), now, state)

    // directional aim cue from the nose (mode 1 only, behind overlays)
    drawAimCue(g, p, look, now)
  }

  // ── projectiles ───────────────────────────────────────────────────────────
  function travelAngle(vx, vy, fallback) {
    const sp = Math.hypot(vx, vy)
    if (sp < 0.02) return fallback || 0
    return Math.atan2(vy, vx)
  }

  function drawBoltSprite(g, key, x, y, wpx, rotAngle, alpha, fallbackRgb, fallbackR) {
    const rec = IMG[key]
    if (rec && rec.ok) {
      const img = rec.img
      const s = wpx / img.width
      const w = img.width * s, h = img.height * s
      g.save()
      g.globalCompositeOperation = 'lighter'
      g.globalAlpha *= alpha == null ? 1 : alpha
      g.translate(x, y)
      if (rotAngle) g.rotate(rotAngle)
      g.drawImage(img, -w / 2, -h / 2, w, h)
      g.restore()
      return
    }
    // fallback: soft glowing dot
    g.save()
    g.globalCompositeOperation = 'lighter'
    g.globalAlpha *= alpha == null ? 1 : alpha
    const r = (fallbackR || 9) * 2.2
    g.drawImage(V.glow[fallbackRgb || 'player'], x - r, y - r, r * 2, r * 2)
    g.globalCompositeOperation = 'source-over'
    g.fillStyle = fallbackRgb === 'ember' ? COL.emberHi : COL.playerHi
    g.beginPath(); g.arc(x, y, (fallbackR || 9) * 0.42, 0, TAU); g.fill()
    g.restore()
  }

  // Missile from laser sprites: exhaust streak pushed back behind the body, a
  // heavy body comet, and a pulsing warhead glow at the nose. Streak sprites
  // point right (head at +X), so everything rotates by the travel angle.
  function drawMissile(g, spec, x, y, ang, now) {
    const pulse = V.reduced ? 1 : 0.93 + 0.07 * Math.sin(now * 0.022 + x * 0.05 + y * 0.03)
    const flick = V.reduced ? 0.8 : 0.72 + 0.28 * Math.sin(now * 0.045 + x * 0.11)
    const fx = Math.cos(ang), fy = Math.sin(ang)
    g.save()
    g.globalCompositeOperation = 'lighter'
    const trec = IMG[spec.trail]
    if (trec && trec.ok) {
      const tw = spec.tw, th = tw * trec.img.height / trec.img.width
      g.save()
      g.globalAlpha *= spec.trailA * flick
      g.translate(x - fx * tw * 0.2, y - fy * tw * 0.2)
      g.rotate(ang)
      g.drawImage(trec.img, -tw / 2, -th / 2, tw, th)
      g.restore()
    }
    const brec = IMG[spec.body]
    const bw = spec.bw * pulse
    if (brec && brec.ok) {
      const bh = bw * brec.img.height / brec.img.width
      g.save()
      g.translate(x, y)
      g.rotate(ang)
      g.drawImage(brec.img, -bw / 2, -bh / 2, bw, bh)
      g.restore()
    }
    // pulsing warhead glow at the nose
    const hr = spec.headR * (1 + (pulse - 1) * 1.6)
    g.globalAlpha *= 0.9
    g.drawImage(V.glow[spec.head], x + fx * spec.bw * 0.22 - hr, y + fy * spec.bw * 0.22 - hr, hr * 2, hr * 2)
    g.restore()
  }

  function drawXpOrb(g, o, now) {
    const big = (o.subtype | 0) === 1
    const x = +o.x || 0, y = +o.y || 0
    const base = big ? 5.6 : 3.3
    const ph = x * 0.05 + y * 0.07
    const pulse = V.reduced ? 0.85 : 0.78 + 0.22 * Math.sin(now * 0.007 + ph)
    const gr = base * 4.4 * pulse
    g.save()
    g.globalCompositeOperation = 'lighter'
    g.globalAlpha = big ? 0.62 : 0.5
    g.drawImage(V.glow.gold, x - gr, y - gr, gr * 2, gr * 2)
    g.restore()

    g.save()
    g.translate(x, y)
    g.rotate(PI / 4 + (V.reduced ? 0 : now * 0.0012 + ph))
    const r = base * (0.78 + 0.2 * pulse)
    g.fillStyle = '#ffd76a'
    g.fillRect(-r, -r, r * 2, r * 2)
    g.fillStyle = '#fff6d2'
    const r2 = r * 0.48
    g.fillRect(-r2, -r2, r2 * 2, r2 * 2)
    g.restore()
  }

  function drawBullets(g, ents, buckets, state, now) {
    // player bullets (kind 1)
    const pb = buckets[1]
    for (let i = 0; i < pb.length; i++) {
      const b = pb[i]
      if (!b) continue
      const sub = b.subtype | 0
      const x = +b.x || 0, y = +b.y || 0
      const ang = travelAngle(+b.vx || 0, +b.vy || 0, V.aimAngle - PI / 2)
      if (sub === 1) drawBoltSprite(g, BOLTS.p1.key, x, y, BOLTS.p1.w, 0, 1, 'gold', 8)
      else if (sub === 2) drawBoltSprite(g, BOLTS.p2.key, x, y, BOLTS.p2.w, 0, 1, 'player', 8)
      else drawBoltSprite(g, BOLTS.p0.key, x, y, BOLTS.p0.w, ang, 1, 'player', 10)
    }
    // player missiles (kind 5)
    const ms = buckets[5]
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i]
      if (!m) continue
      const x = +m.x || 0, y = +m.y || 0
      const ang = travelAngle(+m.vx || 0, +m.vy || 0, V.playerAngle - PI / 2)
      drawMissile(g, BOLTS.pm, x, y, ang, now)
    }
    // enemy bullets (kind 2)
    const eb = buckets[2]
    for (let i = 0; i < eb.length; i++) {
      const b = eb[i]
      if (!b) continue
      const sub = b.subtype | 0
      const x = +b.x || 0, y = +b.y || 0
      const ang = travelAngle(+b.vx || 0, +b.vy || 0, 0)
      if (sub === 1) {
        drawBoltSprite(g, BOLTS.e1.key, x, y, BOLTS.e1.w, 0, 1, 'ember', 10)
      } else if (sub === 2) {
        drawMissile(g, BOLTS.em, x, y, ang, now)
      } else if (sub === 3) {
        // boss orb: pulsing core + magenta orb sprite
        const pr = V.reduced ? 0.85 : 0.8 + 0.2 * Math.sin(now * 0.012 + x * 0.03 + y * 0.02)
        g.save()
        g.globalCompositeOperation = 'lighter'
        g.globalAlpha = 0.45 * pr
        g.drawImage(V.glow.ember, x - 30, y - 30, 60, 60)
        g.restore()
        drawBoltSprite(g, BOLTS.e3.key, x, y, BOLTS.e3.w * (0.94 + 0.1 * pr), 0, 1, 'ember', 14)
      } else {
        drawBoltSprite(g, BOLTS.e0.key, x, y, BOLTS.e0.w, ang, 1, 'ember', 10)
      }
    }
  }

  // ── particles, floats, rings, warns ───────────────────────────────────────
  function drawParticles(g, now) {
    const parts = V.parts
    // pass 1: additive things
    g.save()
    g.globalCompositeOperation = 'lighter'
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]
      const t = p.age / p.dur
      const fade = 1 - t
      if (p.shape === 'spark') {
        const k = 0.035
        g.globalAlpha = fade * 0.95
        g.strokeStyle = 'rgb(' + p.rgb + ')'
        g.lineWidth = Math.max(0.8, p.size * fade)
        g.beginPath()
        g.moveTo(p.x, p.y)
        g.lineTo(p.x - p.vx * k, p.y - p.vy * k)
        g.stroke()
      } else if (p.shape === 'dot') {
        const r = Math.max(1, p.size * (1 + (p.grow || 0) * t) * 3.2)
        g.globalAlpha = fade * fade * 0.85
        g.drawImage(V.glow[p.rgbKey || rgbKeyOf(p.rgb)], p.x - r, p.y - r, r * 2, r * 2)
      } else if (p.shape === 'bolt') {
        const key = p.hostile ? BOLTS.e0.key : BOLTS.p0.key
        const rec = IMG[key]
        const wpx = p.hostile ? 62 : 68
        if (rec && rec.ok) {
          const s = wpx / rec.img.width, w = rec.img.width * s, h = rec.img.height * s
          g.globalAlpha = fade * 0.95
          g.save(); g.translate(p.x, p.y); g.rotate(Math.atan2(p.vy, p.vx))
          g.drawImage(rec.img, -w / 2, -h / 2, w, h)
          g.restore()
        } else {
          g.globalAlpha = fade * 0.8
          g.drawImage(V.glow[p.hostile ? 'ember' : 'player'], p.x - 14, p.y - 14, 28, 28)
        }
      }
    }
    g.restore()

    // pass 2: source-over (smoke, shards, bolts, ghosts, wrecks, rings)
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]
      const t = p.age / p.dur
      const fade = 1 - t
      if (p.shape === 'smoke') {
        const r = p.size * (1 + (p.grow || 0) * t) * 1.7
        g.save()
        g.globalAlpha = Math.min(0.42, fade * 0.5)
        g.drawImage(V.glow.smoke, p.x - r, p.y - r, r * 2, r * 2)
        g.restore()
      } else if (p.shape === 'shard') {
        g.save()
        g.globalAlpha = Math.min(1, fade * 1.4)
        g.translate(p.x, p.y)
        g.rotate(p.rot)
        g.fillStyle = 'rgb(' + p.rgb + ')'
        g.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2)
        g.restore()
      } else if (p.shape === 'ghost') {
        // dash after-image: the hull itself, added on top as a cyan-white flash
        const img = variant(p.key, null)
        if (img) {
          g.save()
          g.globalCompositeOperation = 'lighter'
          g.globalAlpha = fade * 0.4
          g.translate(p.x, p.y); g.rotate(p.ang)
          g.drawImage(img, -p.w / 2, -p.h / 2, p.w, p.h)
          g.restore()
        }
      } else if (p.shape === 'wreck') {
        // charred hull drifting away from a kill (no destroyed-ship sprites)
        const img = variant(p.key, 'char')
        if (img) {
          const k = 1 + 0.16 * t
          const w = p.w * k, h = p.h * k
          g.save()
          g.globalAlpha = Math.min(1, fade * 1.6) * 0.92
          g.translate(p.x, p.y); g.rotate(p.rot)
          g.drawImage(img, -w / 2, -h / 2, w, h)
          g.restore()
        }
      }
    }

    // rings
    g.save()
    g.globalCompositeOperation = 'lighter'
    const rings = V.rings
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i]
      const t = r.age / r.dur
      const e = easeOut(t)
      const rad = lerp(r.r0, r.r1, e)
      g.globalAlpha = (1 - t) * (1 - t) * 0.95
      g.strokeStyle = 'rgb(' + r.rgb + ')'
      g.lineWidth = Math.max(0.8, r.w * (1 - t * 0.6))
      g.beginPath(); g.arc(r.x, r.y, rad, 0, TAU); g.stroke()
    }
    g.restore()

    // boss warnings (telegraph ring)
    const warns = V.warns
    for (let i = 0; i < warns.length; i++) {
      const w = warns[i]
      const t = w.age / w.dur
      g.save()
      g.globalCompositeOperation = 'lighter'
      g.globalAlpha = (1 - t * 0.35) * 0.85
      g.strokeStyle = COL.emberHi
      g.lineWidth = 2.5
      g.setLineDash([12, 8])
      g.lineDashOffset = V.reduced ? 0 : -now * 0.04
      g.beginPath(); g.arc(w.x, w.y, 34 + 150 * easeOut(t), 0, TAU); g.stroke()
      g.setLineDash([])
      g.globalAlpha = (1 - t) * 0.7
      g.lineWidth = 1.5
      g.beginPath(); g.arc(w.x, w.y, 30 + 150 * (1 - t), 0, TAU); g.stroke()
      // crosshair ticks
      g.globalAlpha = 0.65
      for (let k = 0; k < 4; k++) {
        const a = k * PI / 2 + PI / 4
        const c = Math.cos(a), s = Math.sin(a)
        g.beginPath(); g.moveTo(w.x + c * 44, w.y + s * 44); g.lineTo(w.x + c * 72, w.y + s * 72); g.stroke()
      }
      g.restore()
    }
  }

  function rgbKeyOf(rgb) {
    for (const k in RGB) if (RGB[k] === rgb) return k
    return 'warm'
  }

  function drawFloats(g, now) {
    const fl = V.floats
    if (!fl.length) return
    g.save()
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    for (let i = 0; i < fl.length; i++) {
      const f = fl[i]
      const t = f.age / f.dur
      const fade = t < 0.65 ? 1 : Math.max(0, 1 - (t - 0.65) / 0.35)
      const pop = t < 0.12 ? 1 + (0.12 - t) * 4 : 1
      const size = f.size * pop
      g.font = size + 'px ElvPx10, monospace'
      g.globalAlpha = fade * 0.85
      g.fillStyle = 'rgba(2,6,9,0.9)'
      g.fillText(f.text, f.x + 1, f.y + 1)
      g.globalAlpha = fade
      g.fillStyle = 'rgb(' + f.rgb + ')'
      g.fillText(f.text, f.x, f.y)
    }
    g.restore()
  }

  // ── screen-space fx ───────────────────────────────────────────────────────
  function drawScreenFx(g, now, state, mode) {
    // level-up / events flash
    const f = V.flash
    const ft = (now - f.at) / f.dur
    if (ft >= 0 && ft < 1) {
      g.save()
      g.globalCompositeOperation = 'lighter'
      g.globalAlpha = f.a * (1 - ft) * (1 - ft)
      g.fillStyle = 'rgb(' + f.rgb + ')'
      g.fillRect(0, 0, W, H)
      g.restore()
    }
    // player hit vignette
    const dt = (now - V.dmgVig) / 380
    if (dt >= 0 && dt < 1 && V.vig) {
      g.save()
      g.globalAlpha = (1 - dt) * (V.reduced ? 0.45 : 0.85)
      g.drawImage(V.vig, 0, 0)
      g.restore()
    }
    // persistent low-hull vignette during a run
    if (state && mode === 1 && state.player) {
      const hm = +state.player.hullMax || 0
      const h = +state.player.hull || 0
      if (hm > 0 && h / hm < 0.32) {
        const k = 0.34 + (V.reduced ? 0 : 0.14 * Math.sin(now * 0.006))
        g.save()
        g.globalAlpha = k
        g.drawImage(V.vig, 0, 0)
        g.restore()
      }
    }
  }

  // ── frame ─────────────────────────────────────────────────────────────────
  function draw(frame, dtMs) {
    if (!V.mounted || !V.ctx) return
    const g = V.ctx
    let now = frame && typeof frame.nowMs === 'number' && isFinite(frame.nowMs) ? frame.nowMs : V.now
    let dt = Number(dtMs)
    if (!isFinite(dt) || dt < 0) dt = 0
    if (dt > 50) dt = 50
    V.now = now

    const state = frame && frame.state ? frame.state : null
    const mode = state ? (state.mode | 0) : 0
    const ents = frame && frame.entities && Array.isArray(frame.entities.list) ? frame.entities.list : []
    const events = frame && Array.isArray(frame.events) ? frame.events : []

    // bucket entities once
    const buckets = [[], [], [], [], [], []]
    for (let i = 0; i < ents.length; i++) {
      const e = ents[i]
      if (!e) continue
      const k = e.kind | 0
      if (k >= 0 && k < 6) buckets[k].push(e)
    }
    const player = buckets[0][0] || null

    // mode transitions reset transient visuals
    if (mode !== V.lastMode) {
      if (mode === 0 || V.lastMode === -1) {
        V.parts.length = 0; V.floats.length = 0; V.rings.length = 0; V.warns.length = 0
        V.shake.at = -1e9; V.flash.at = -1e9; V.dmgVig = -1e9
        V.attractNext = now + 300
      }
      if (mode === 0) V.camInit = true
      V.lastMode = mode
    }

    handleEvents(events, state, ents, now)
    update(dt, now, state, ents, player)
    const cam = computeCamera(now, state, player, mode)
    const sh = shakeOffset(now)
    updateReticle(now, dt, state, mode, buckets, cam, sh, player)

    // ── render ──
    g.setTransform(V.dpr, 0, 0, V.dpr, 0, 0)
    g.globalAlpha = 1
    g.globalCompositeOperation = 'source-over'
    g.lineCap = 'round'

    drawBackground(g, cam, sh, now)

    g.save()
    g.translate(Math.round(-cam.x + sh.x), Math.round(-cam.y + sh.y))

    if (mode === 0) {
      drawAttract(g, now)
    } else {
      // xp orbs under ships
      const orbs = buckets[4]
      for (let i = 0; i < orbs.length; i++) if (orbs[i]) drawXpOrb(g, orbs[i], now)
      // enemies
      const en = buckets[3]
      for (let i = 0; i < en.length; i++) if (en[i]) drawEnemy(g, en[i], now, state)
      // player
      if (player && mode !== 3 && mode !== 4) drawPlayer(g, player, now, state)
    }

    // particles, bullets, floats are world-space in both modes
    const worldBoltsReady = mode !== 0
    // particles first (under bullets), but ghost/wreck source-over pass needs ordering:
    drawParticles(g, now)
    if (worldBoltsReady) drawBullets(g, ents, buckets, state, now)
    drawFloats(g, now)

    g.restore()

    drawReticle(g, now)
    drawScreenFx(g, now, state, mode)
    V.lastNow = now
  }

  // ── public API ────────────────────────────────────────────────────────────
  window.VoidLanceScene = {
    W: W, H: H, WORLD_W: WORLD_W, WORLD_H: WORLD_H, SCALE: SCALE,
    SHIPS: { playerLen: PLAYER_LEN, wmax: PLAYER_WMAX, tierStep: TIER_STEP, tierRanks: TIER_RANKS, enemies: ENEMY_SPECS, attract: ATTRACT, playerSprite: playerSprite, enemySprite: enemySprite, tierForState: tierForState },
    BOLTS: BOLTS,
    mount: mount,
    draw: draw,
    // read-only diagnostics for the wiring lane's verify harness
    info: function () {
      const assets = {}
      for (const k in IMG) assets[k] = assetState(k)
      return {
        mounted: V.mounted, dpr: V.dpr, scale: SCALE, world: [WORLD_W, WORLD_H], view: [W, H],
        camera: { x: V.cam.x, y: V.cam.y }, reduced: V.reduced,
        particles: V.parts.length, floats: V.floats.length, rings: V.rings.length,
        assets: assets,
        // reticle / aim-cue state (logical canvas px + booleans)
        reticle: {
          visible: V.reticle.visible,
          x: Math.round(V.reticle.x * 10) / 10,
          y: Math.round(V.reticle.y * 10) / 10,
          target: V.reticle.target,
          fired: V.reticle.fired,
          idle: V.reticle.idle,
          shieldDown: V.reticle.shieldDown,
          lock: Math.round(V.reticle.lock * 1000) / 1000,
          lockKind: V.reticle.lockKind
        }
      }
    }
  }
})()
