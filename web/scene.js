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
// Assets are loaded lazily from web/assets/ (Lane B kit). Missing or broken
// images never throw: ships fall back to a labelled striped placeholder,
// projectiles fall back to glowing dots. The starfield is procedural — the
// Stars/ source pack is a sheet of cartoon star stickers, not a sky.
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

  // Tint recipes baked into offscreen canvases once per sprite.
  //   player : mix 30 % toward cyan + a small lift (keeps hull shading, reads teal)
  //   enemy  : mix 46 % toward ember (reads crimson-orange, keeps hull detail)
  //   flash  : flat white silhouette (hit flash on hulls)
  const TINT = {
    player: { kind: 'mix', rgb: [62, 240, 224], a: 0.34, lift: 1.10 },
    enemy: { kind: 'mix', rgb: [255, 86, 50], a: 0.46, lift: 1.03 },
    flash: { kind: 'flash' }
  }

  // ── ship compositions (Lane B picks; hulls bow-up, guns barrel-down → 180°) ─
  //    fx/fy = gun centre as a fraction of hull width/height. `scale` multiplies
  //    the native sprite pixels.
  const SHIPS = {
    player: [
      { hull: 'ship_small_body', scale: 0.60, guns: [{ n: 'ship_gun_green', fx: 0.50, fy: 0.36 }], len: 63, bubble: 33 },
      { hull: 'ship_medium_body', scale: 0.54, guns: [{ n: 'ship_gun_huge', fx: 0.50, fy: 0.30 }, { n: 'ship_gun_dual_gray', fx: 0.50, fy: 0.52 }], len: 97, bubble: 45 },
      { hull: 'ship_small_b_body', scale: 0.60, guns: [{ n: 'ship_gun_gray', fx: 0.50, fy: 0.35 }], len: 63, bubble: 31 }
    ],
    enemy: [
      { hull: 'ship_small_body', scale: 0.41, guns: [], label: 'SCOUT' },
      { hull: 'ship_medium_body_b', scale: 0.42, guns: [{ n: 'ship_gun_red', fx: 0.50, fy: 0.34 }], label: 'FIGHTER' },
      { hull: 'ship_medium_body', scale: 0.68, guns: [{ n: 'ship_gun_dual_green', fx: 0.50, fy: 0.32 }, { n: 'ship_gun_red', fx: 0.50, fy: 0.56 }], label: 'CRUISER' },
      { hull: 'ship_large_body', scale: 0.62, guns: [{ n: 'ship_gun_huge', fx: 0.50, fy: 0.28 }, { n: 'ship_big_gun_dual', fx: 0.50, fy: 0.50 }, { n: 'ship_gun_dual_gray', fx: 0.50, fy: 0.76 }], label: 'BOSS' }
    ]
  }
  const WRECKS = { 2: { name: 'ship_medium_body_destroyed', scale: 0.68 }, 3: { name: 'ship_large_body_destroyed', scale: 0.62 } }

  // ── projectile sprites: target width in world px + rotation rule ───────────
  const BOLTS = {
    p0: { key: 'laser_15', w: 76, rot: true },       // player pulse bolt (cyan comet)
    p1: { key: 'laser_10', w: 30, rot: false },      // spread pellet (yellow orb)
    p2: { key: 'laser_07', w: 28, rot: false },      // rear bolt (cyan orb)
    e0: { key: 'laser_14', w: 74, rot: true },       // enemy laser (red comet)
    e1: { key: 'laser_02', w: 40, rot: false },      // enemy radial plasma (red orb)
    e3: { key: 'laser_03', w: 58, rot: false },      // boss radial orb (magenta orb)
    trail: { key: 'laser_37', w: 34, rot: true }     // enemy missile trail (orange wisp)
  }

  // ── assets ────────────────────────────────────────────────────────────────
  const SHIP_FILES = [
    'ship_small_body', 'ship_small_b_body', 'ship_medium_body', 'ship_medium_body_b', 'ship_large_body',
    'ship_gun_green', 'ship_gun_gray', 'ship_gun_huge', 'ship_gun_dual_gray', 'ship_gun_dual_green',
    'ship_gun_red', 'ship_big_gun_dual', 'ship_gun_base_dark',
    'ship_gun_green_hit', 'ship_gun_gray_hit', 'ship_gun_huge_hit', 'ship_gun_dual_gray_hit',
    'ship_gun_dual_green_hit', 'ship_gun_red_hit', 'ship_big_gun_dual_hit',
    'ship_gun_huge_destroyed', 'ship_big_gun_dual_destroyed',
    'ship_small_body_destroyed', 'ship_small_body_b_destroyed', 'ship_medium_body_destroyed',
    'ship_medium_body_b_destroyed', 'ship_large_body_destroyed'
  ]
  const LASER_FILES = ['laser_02', 'laser_03', 'laser_07', 'laser_10', 'laser_14', 'laser_15', 'laser_37']
  const MISSILE_FILES = ['missile_green_01', 'missile_green_02', 'missile_green_03', 'missile_red_01', 'missile_red_02', 'missile_red_03']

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
    for (const n of MISSILE_FILES) requestImage(n, 'assets/missiles/' + n + '.png')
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
      if (t.kind === 'flash') {
        g.drawImage(img, 0, 0)
        g.globalCompositeOperation = 'source-in'
        g.fillStyle = '#ffffff'
        g.fillRect(0, 0, c.width, c.height)
      } else {
        g.drawImage(img, 0, 0)
        const id = g.getImageData(0, 0, c.width, c.height)
        const d = id.data
        if (t.kind === 'mix') {
          const k = 1 - t.a, L = t.lift || 1
          for (let i = 0; i < d.length; i += 4) {
            if (!d[i + 3]) continue
            d[i] = clamp((d[i] * k + t.rgb[0] * t.a) * L, 0, 255)
            d[i + 1] = clamp((d[i + 1] * k + t.rgb[1] * t.a) * L, 0, 255)
            d[i + 2] = clamp((d[i + 2] * k + t.rgb[2] * t.a) * L, 0, 255)
          }
        } else {
          const m = t.rgb
          for (let i = 0; i < d.length; i += 4) {
            if (!d[i + 3]) continue
            d[i] = clamp(d[i] * m[0], 0, 255)
            d[i + 1] = clamp(d[i + 1] * m[1], 0, 255)
            d[i + 2] = clamp(d[i + 2] * m[2], 0, 255)
          }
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
    glow: {}, nebula: null, vig: null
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

  function addWreck(name, scale, tint, x, y, dur) {
    spawnPart({
      shape: 'wreck', x: x, y: y, vx: (Math.random() - 0.5) * 26, vy: (Math.random() - 0.5) * 26,
      age: 0, dur: dur || 950, size: 0, name: name, scale: scale, tint: tint,
      rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 0.7, rgb: RGB.ember, drag: 0.004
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
        case 2: { // KILL — explosion sized by enemy kind, credit float, optional wreck
          explode(x, y, clamp(a, 0, 3))
          if (c > 0) addFloat('+' + c, x, y - 22, RGB.gold, 20, 820)
          if (WRECKS[a]) {
            const w = WRECKS[a]
            addWreck(w.name, w.scale, 'enemy', x, y, a === 3 ? 1300 : 900)
          }
          if (a === 3) {
            addWreck('ship_gun_huge_destroyed', 0.62, 'enemy', x - 12, y + 8, 1400)
            addWreck('ship_big_gun_dual_destroyed', 0.62, 'enemy', x + 14, y - 10, 1400)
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
      V.thrAcc += dt
      if (V.thrAcc >= 42) {
        V.thrAcc = 0
        const ang = playerAngle(player, now, state)
        const fx = Math.sin(ang), fy = -Math.cos(ang)
        const spec = SHIPS.player[clamp(player.subtype | 0, 0, 2)]
        const back = spec.len * 0.46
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
            age: 0, dur: 210, size: 0, cls: clamp(player.subtype | 0, 0, 2), ang: playerAngle(player, now, state),
            rgb: RGB.player, scale: SHIPS.player[clamp(player.subtype | 0, 0, 2)].scale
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

  function playerAngle(p, now, state) {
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
    if (which === 0) { // Interceptor
      const x = 452 + 152 * Math.sin(t * 0.24 + 0.4)
      const y = 536 + 62 * Math.sin(t * 0.37 + 1.3)
      const vx = 152 * 0.24 * Math.cos(t * 0.24 + 0.4)
      const vy = 62 * 0.37 * Math.cos(t * 0.37 + 1.3)
      return { x: x, y: y, ang: Math.atan2(vy, vx) + PI / 2, cls: 0, enemy: false, k: 0.64, back: 28 }
    }
    if (which === 1) { // Phantom
      const x = 374 + 104 * Math.cos(t * 0.31 + 1.9)
      const y = 568 + 44 * Math.sin(t * 0.46 + 0.4)
      const vx = -104 * 0.31 * Math.sin(t * 0.31 + 1.9)
      const vy = 44 * 0.46 * Math.cos(t * 0.46 + 0.4)
      return { x: x, y: y, ang: Math.atan2(vy, vx) + PI / 2, cls: 2, enemy: false, k: 0.62, back: 28 }
    }
    const x = 478 + 148 * Math.sin(t * 0.19 + 3.6)
    const y = 576 + 56 * Math.cos(t * 0.27 + 0.2)
    const vx = 148 * 0.19 * Math.cos(t * 0.19 + 3.6)
    const vy = -56 * 0.27 * Math.sin(t * 0.27 + 0.2)
    return { x: x, y: y, ang: Math.atan2(vy, vx) + PI / 2, cls: 1, enemy: true, k: 0.5, back: 21 }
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
    for (let i = 0; i < 3; i++) {
      const a = attractActor(now, i)
      const spec = a.enemy ? SHIPS.enemy[a.cls] : SHIPS.player[a.cls]
      const tint = a.enemy ? 'enemy' : 'player'
      drawEngineGlow(g, a.x, a.y, a.ang, a.back, a.enemy ? 0.26 : 0.32, a.enemy ? 0.4 : 0.62, a.enemy, now)
      drawShipComposite(g, spec, tint, a.x, a.y, a.ang, a.k, false, {})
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

  function playerGuns(spec, cls, upg) {
    const guns = spec.guns.slice()
    const twin = upg && upg[0] ? upg[0] | 0 : 0
    const rear = upg && upg[5] ? upg[5] | 0 : 0
    if (twin >= 1) guns.push({ n: 'ship_gun_green', fx: cls === 1 ? 0.30 : 0.24, fy: cls === 1 ? 0.44 : 0.44, back: false })
    if (twin >= 3) guns.push({ n: 'ship_gun_green', fx: cls === 1 ? 0.70 : 0.76, fy: cls === 1 ? 0.44 : 0.44, back: false })
    if (rear >= 1) {
      if (rear >= 2) {
        guns.push({ n: 'ship_gun_gray', fx: 0.30, fy: 0.74, back: true })
        guns.push({ n: 'ship_gun_gray', fx: 0.70, fy: 0.74, back: true })
      } else {
        guns.push({ n: 'ship_gun_gray', fx: 0.50, fy: 0.76, back: true })
      }
    }
    return guns
  }

  function drawShipComposite(g, spec, tint, x, y, ang, scale, flash, opts) {
    const o = opts || {}
    const variantName = tint || 'player'
    const hull = variant(spec.hull, variantName)
    const hullState = hull ? 'ok' : assetState(spec.hull)
    const W0 = hull ? hull.width : 54, H0 = hull ? hull.height : 105
    const hw = W0 * scale, hh = H0 * scale
    const alpha = o.alpha != null ? o.alpha : 1
    if (!hull) {
      if (hullState === 'failed') placeholder(g, x, y, Math.max(22, hw), Math.max(34, hh), spec.label || 'SHIP', tint === 'enemy' ? COL.ember : COL.player, ang, alpha)
      else pendingMark(g, x, y, 10, tint === 'enemy' ? COL.ember : COL.player, alpha)
      return
    }
    g.save()
    g.translate(x, y)
    g.rotate(ang)
    g.globalAlpha *= alpha
    g.drawImage(hull, -hw / 2, -hh / 2, hw, hh)
    if (flash) {
      const fl = variant(spec.hull, 'flash')
      if (fl) {
        g.globalAlpha *= 0.88
        g.drawImage(fl, -hw / 2, -hh / 2, hw, hh)
      }
    }
    const guns = o.guns || spec.guns
    for (let i = 0; i < guns.length; i++) {
      const gun = guns[i]
      const gname = flash ? gun.n + '_hit' : gun.n
      let gi = variant(gname, flash ? null : variantName)
      if (!gi && flash) gi = variant(gun.n, variantName)
      if (!gi) continue
      const gw = gi.width * scale, gh = gi.height * scale
      g.save()
      g.translate((gun.fx - 0.5) * hw, (gun.fy - 0.5) * hh)
      if (!gun.back) g.rotate(PI)
      g.drawImage(gi, -gw / 2, -gh / 2, gw, gh)
      g.restore()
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

  function drawEnemy(g, e, now) {
    const kind = clamp(e.subtype | 0, 0, 3)
    const spec = SHIPS.enemy[kind]
    const flags = e.flags | 0
    const flash = (flags & 1) !== 0
    const elite = (flags & 2) !== 0
    const phase2 = (flags & 4) !== 0
    const sc = spec.scale * (elite ? 1.12 : 1)
    const ang = enemyAngle(e, 0)
    e._pa = ang
    const x = +e.x || 0, y = +e.y || 0

    // hostile ground glow
    g.save()
    g.globalCompositeOperation = 'lighter'
    const pulse = V.reduced ? 0 : 0.5 + 0.5 * Math.sin(now * 0.004 + x * 0.01)
    const gr = kind === 3 ? 120 : kind === 2 ? 62 : kind === 1 ? 40 : 30
    g.globalAlpha = (kind === 3 ? 0.22 : 0.12) + (phase2 ? 0.08 * pulse : 0)
    g.drawImage(V.glow.ember, x - gr, y - gr, gr * 2, gr * 2)
    g.restore()

    // elite / boss phase marks under the hull
    if (elite) {
      g.save()
      g.translate(x, y)
      g.rotate(V.reduced ? 0 : now * 0.0006)
      g.strokeStyle = 'rgba(255,190,110,0.75)'
      g.lineWidth = 1.6
      for (let k = 0; k < 4; k++) {
        g.beginPath(); g.arc(0, 0, (kind === 2 ? 34 : 22), k * PI / 2 + 0.2, k * PI / 2 + 0.95); g.stroke()
      }
      g.restore()
    }
    if (kind === 3) {
      // boss: rotating targeting brackets
      const rr = 96 + (phase2 ? 6 * pulse : 0)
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

    drawEngineGlow(g, x, y, ang, kind === 3 ? 56 : kind === 2 ? 29 : 14, kind === 3 ? 0.5 : 0.3, kind === 3 ? 0.3 : 0.24, true, now)

    // elite / boss-phase: strong white hot edge when flashing handled by `flash`
    drawShipComposite(g, spec, 'enemy', x, y, ang, sc, flash, { enemy: true })
  }

  function drawPlayer(g, p, now, state) {
    const cls = clamp(p.subtype | 0, 0, 2)
    const spec = SHIPS.player[cls]
    const upg = state && state.upgrades ? state.upgrades : null
    const ang = playerAngle(p, now, state)
    const x = +p.x || 0, y = +p.y || 0
    const invuln = state && state.player ? +state.player.invulnMs || 0 : 0
    let alpha = 1
    if (invuln > 0 && !V.reduced) alpha = (Math.floor(now / 55) % 2 === 0) ? 1 : 0.42
    else if (invuln > 0) alpha = 0.8
    const dashing = now < V.dashUntil

    g.save()
    g.globalCompositeOperation = 'lighter'
    const gr = cls === 1 ? 62 : 50
    g.globalAlpha = 0.20
    g.drawImage(V.glow.player, x - gr, y - gr, gr * 2, gr * 2)
    g.restore()

    drawEngineGlow(g, x, y, ang, spec.len * 0.42, cls === 1 ? 0.32 : 0.26, dashing ? 0.75 : 0.5, false, now)

    drawShipComposite(g, spec, 'player', x, y, ang, spec.scale, false, { alpha: alpha, guns: playerGuns(spec, cls, upg) })

    // shield bubble: only while the shield holds (i-frames use the blink above)
    const shield = state && state.player ? +state.player.shield || 0 : 0
    if (shield > 0) drawShieldBubble(g, x, y, spec.bubble + (cls === 1 ? 4 : 0), now, state)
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

  function drawMissile(g, frames, x, y, ang, wpx, now, alpha, rgb) {
    const rec = IMG[frames + '_0' + (Math.floor(now / 100) % 3 + 1)]
    const rot = ang + PI // source nose points left (-X)
    if (rec && rec.ok) {
      const img = rec.img
      const s = wpx / img.width
      const w = img.width * s, h = img.height * s
      g.save()
      g.globalAlpha *= alpha == null ? 1 : alpha
      g.translate(x, y)
      g.rotate(rot)
      g.drawImage(img, -w / 2, -h / 2, w, h)
      g.restore()
      return
    }
    g.save()
    g.globalCompositeOperation = 'lighter'
    g.globalAlpha *= alpha == null ? 1 : alpha
    const r = wpx * 0.8
    g.drawImage(V.glow[rgb || 'ember'], x - r, y - r, r * 2, r * 2)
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
      // exhaust trail behind the missile
      const fx = Math.cos(ang), fy = Math.sin(ang)
      const tr = 0.55 + (V.reduced ? 0 : 0.2 * Math.sin(now * 0.04 + x))
      const tkey = BOLTS.trail.key
      const trec = IMG[tkey]
      if (trec && trec.ok) {
        const tw = 26, th = tw * trec.img.height / trec.img.width
        g.save()
        g.globalCompositeOperation = 'lighter'
        g.globalAlpha = tr
        g.translate(x - fx * 15, y - fy * 15)
        g.rotate(ang)
        g.drawImage(trec.img, -tw / 2, -th / 2, tw, th)
        g.restore()
      }
      drawMissile(g, 'missile_green', x, y, ang, 34, now, 1, 'player')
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
        const fx = Math.cos(ang), fy = Math.sin(ang)
        const trec = IMG[BOLTS.trail.key]
        if (trec && trec.ok) {
          const tw = 34, th = tw * trec.img.height / trec.img.width
          g.save()
          g.globalCompositeOperation = 'lighter'
          g.globalAlpha = 0.55 + (V.reduced ? 0 : 0.2 * Math.sin(now * 0.04 + x))
          g.translate(x - fx * 15, y - fy * 15)
          g.rotate(ang)
          g.drawImage(trec.img, -tw / 2, -th / 2, tw, th)
          g.restore()
        }
        drawMissile(g, 'missile_red', x, y, ang, 34, now, 1, 'ember')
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
        // hull ghost drawn source-over so it reads as a cyan after-image
        const hull = variant(SHIPS.player[p.cls].hull, 'player')
        if (hull) {
          const hw = hull.width * p.scale, hh = hull.height * p.scale
          g.save()
          g.globalCompositeOperation = 'lighter'
          g.globalAlpha = fade * 0.5
          g.translate(p.x, p.y); g.rotate(p.ang)
          g.drawImage(hull, -hw / 2, -hh / 2, hw, hh)
          g.restore()
        }
      } else if (p.shape === 'wreck') {
        const img = variant(p.name, p.tint)
        if (img) {
          const hw = img.width * p.scale, hh = img.height * p.scale
          g.save()
          g.globalAlpha = Math.min(1, fade * 1.6) * 0.95
          g.translate(p.x, p.y); g.rotate(p.rot)
          g.drawImage(img, -hw / 2, -hh / 2, hw, hh)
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
      for (let i = 0; i < en.length; i++) if (en[i]) drawEnemy(g, en[i], now)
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

    drawScreenFx(g, now, state, mode)
    V.lastNow = now
  }

  // ── public API ────────────────────────────────────────────────────────────
  window.VoidLanceScene = {
    W: W, H: H, WORLD_W: WORLD_W, WORLD_H: WORLD_H, SCALE: SCALE,
    SHIPS: SHIPS, BOLTS: BOLTS,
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
        assets: assets
      }
    }
  }
})()
