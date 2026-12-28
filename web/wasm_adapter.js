// wasm_adapter.js — live adapter over the Blood-compiled VoidLance core
// (web/voidlance.wasm, snapshot v1 / meta v1). Implements the CONTRACT.md §4
// seam: window.VoidLanceAdapter. The page (game.js) talks only to this object;
// every rule and all state live inside the wasm module.
//
//   ready                     Promise<adapter>; resolves once the wasm is
//                             instantiated, the meta blob parsed and a handle opened
//   open()                    close the old handle, open a fresh frame (title, fresh meta)
//   step(nowMs, cmd, a, b)    game_step(...) >>> 0 (bit 0 = snapshot-facing state changed)
//   read()                    -> State (CONTRACT §4 shape; BigInt u64s as Numbers)
//   entities()                -> { count, list: [{kind, subtype, flags, hpPct, x, y, vx, vy, hp, maxHp}] } (px units)
//   events()                  -> [{type, a, b, x, y, c}] (px units; drains the wasm queue)
//   constants()               -> Meta (1024-byte meta blob parsed as camelCase)
//   save()                    -> copied Uint8Array(512)
//   load(bytes)               -> boolean (game_load(h, ptr, 512, 0n) === 1)
//   devScenario(name)         -> Promise<{name, clock, mode, elapsed}|false> —
//                                drives the real wasm: title | combat | levelup |
//                                boss | dead | victory
//
// wasm ABI notes (see web/README.md, tools/verify_wasm.mjs):
//   - instantiate with {} (zero imports); call __wasm_call_ctors?.() once
//   - scratch buffers come from blood_alloc(len, 16) >>> 0
//   - every u64 argument is a BigInt; u32 returns need >>> 0
//   - views into memory are rebuilt after every wasm call (memory.grow detaches
//     old buffers); result bytes are copied out before the next call
//   - commands: 0 INPUT, 1 CHOOSE, 2 REROLL, 3 START, 4 BUY_META, 5 SELECT_SHIP,
//     6 ABANDON, 7 DISMISS
'use strict'

;(function () {
  const SNAPSHOT_BYTES = 512
  const META_BYTES = 1024
  const MAX_ENTITIES = 256
  const MAX_EVENTS = 64
  const ENT_BYTES = 8 + MAX_ENTITIES * 16 // 4,104 — always enough
  const EV_BYTES = 4 + MAX_EVENTS * 12 // 772 — always enough

  const CMD = { INPUT: 0, CHOOSE: 1, REROLL: 2, START: 3, BUY_META: 4, SELECT_SHIP: 5, ABANDON: 6, DISMISS: 7 }

  // Buttons bitmask for CMD_INPUT (CONTRACT.md §3).
  const BTN = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, DASH: 16 }

  // World and bot constants (mirror src/state.blood / DESIGN.md). Only used by
  // the dev-scenario bot; the page reads everything else from the meta blob.
  const WORLD_W = 1600
  const WORLD_H = 900
  const DEV_SEED = 101
  const DEV_SHIP = 0
  const DEV_CHUNK_MS = 64 // ~4 ticks per fast-forward step
  const DEV_T0 = 1000 // first virtual timestamp; START anchors last_ms here

  let ex = null
  let handle = null
  let snapPtr = 0
  let loadPtr = 0
  let entPtr = 0
  let evPtr = 0
  let metaPtr = 0
  let meta = null
  let constants = null

  // Fresh view after every wasm call: memory.grow detaches older buffers.
  function view(ptr, len) {
    return new Uint8Array(ex.memory.buffer, ptr, len)
  }

  // ── meta parse (once) ────────────────────────────────────────────────────
  function readMeta() {
    if ((ex.game_meta(metaPtr, META_BYTES) >>> 0) !== META_BYTES) {
      throw new Error('game_meta did not write the 1024-byte meta record')
    }
    const copy = view(metaPtr, META_BYTES).slice()
    const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
    const u32 = (at) => dv.getUint32(at, true)
    const i32 = (at) => dv.getInt32(at, true)
    const header = {
      version: u32(0),
      upgradeCount: u32(4),
      metaUpgradeCount: u32(8),
      shipCount: u32(12),
      enemyCount: u32(16),
      sectorCount: u32(20),
      offerCount: u32(24),
      entityRecordBytes: u32(28),
      eventRecordBytes: u32(32),
      snapshotBytes: u32(36),
      maxEntities: u32(40),
      maxEvents: u32(44),
      tickMs: u32(48),
      maxCatchupTicks: u32(52),
      eventTypeCount: u32(56),
      metaBytes: u32(60)
    }
    if (header.version !== 1) throw new Error('unsupported meta version ' + header.version)
    const upgrades = []
    for (let id = 0; id < header.upgradeCount; id++) {
      const at = 64 + id * 16
      upgrades.push({ id: u32(at), maxRank: u32(at + 4) })
    }
    const metaUpgrades = []
    for (let i = 0; i < header.metaUpgradeCount; i++) {
      const at = 224 + i * 32
      metaUpgrades.push({
        id: u32(at),
        maxRank: u32(at + 4),
        // unused slots stay 0xFFFFFFFF (raw); callers only index rank < maxRank
        costs: [u32(at + 8), u32(at + 12), u32(at + 16), u32(at + 20), u32(at + 24)]
      })
    }
    const ships = []
    for (let i = 0; i < header.shipCount; i++) {
      const at = 448 + i * 32
      ships.push({
        id: u32(at),
        unlockCost: u32(at + 4),
        hull: i32(at + 8),
        shield: i32(at + 12),
        speedPct: i32(at + 16),
        dmgPct: i32(at + 20),
        firePct: i32(at + 24),
        flags: u32(at + 28)
      })
    }
    const enemies = []
    for (let i = 0; i < header.enemyCount; i++) {
      const at = 544 + i * 32
      enemies.push({
        id: u32(at),
        hp: u32(at + 4),
        xp: u32(at + 8),
        radiusPx: u32(at + 12),
        contactDamage: u32(at + 16),
        speedPxS: u32(at + 20),
        fireIntervalMs: u32(at + 24),
        bulletDamage: u32(at + 28)
      })
    }
    const sectors = []
    for (let i = 0; i < header.sectorCount; i++) {
      const at = 672 + i * 16
      sectors.push({
        sector: u32(at),
        waveMs: u32(at + 4),
        bossHp: u32(at + 8),
        creditsBonus: u32(at + 12)
      })
    }
    return { header, upgrades, metaUpgrades, ships, enemies, sectors }
  }

  // ── snapshot → State (CONTRACT.md §4) ────────────────────────────────────
  function snapshotBytes() {
    if (!ex || handle == null) throw new Error('wasm adapter is not ready')
    const n = ex.game_read(handle, snapPtr, SNAPSHOT_BYTES) >>> 0
    if (n !== SNAPSHOT_BYTES) throw new Error('game_read failed (returned ' + n + ')')
    return view(snapPtr, SNAPSHOT_BYTES).slice()
  }

  function parseSnapshot(copy) {
    const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
    const u32 = (at) => dv.getUint32(at, true)
    const i32 = (at) => dv.getInt32(at, true)
    const u64 = (at) => Number(dv.getBigUint64(at, true))
    const rankBits = u32(72)
    const ranks = []
    for (let i = 0; i < 7; i++) ranks.push((rankBits >>> (i * 4)) & 0xf)
    const unlockMask = u32(76)
    const shipsUnlocked = [0, 1, 2].map((i) => ((unlockMask >>> i) & 1) !== 0)
    const upgrades = []
    for (let i = 0; i < 10; i++) upgrades.push(u32(168 + i * 4))
    const offers = [208, 212, 216].map((off) => {
      const v = u32(off)
      return v >= 1 && v <= 10 ? v - 1 : null
    })
    return {
      version: u32(0),
      mode: u32(4),
      sector: u32(8),
      shipClass: u32(12),
      runTimeMs: u64(16),
      sectorTimeMs: u64(24),
      kills: u32(32),
      level: u32(36),
      xp: u32(40),
      xpNext: u32(44),
      creditsEarned: u32(48),
      pendingLevels: u32(52),
      rerolls: u32(56),
      flags: { bossActive: (u32(60) & 1) !== 0 },
      meta: {
        credits: u64(64),
        ranks: ranks,
        shipsUnlocked: shipsUnlocked,
        shipSelected: u32(80),
        runs: u32(84),
        wins: u32(88),
        bestSector: u32(92),
        bosses: u32(96),
        bestTimeMs: u64(104),
        totalKills: u64(112),
        lifetimeCredits: u64(120)
      },
      player: {
        x: i32(128) / 16,
        y: i32(132) / 16,
        hull: i32(136),
        hullMax: i32(140),
        shield: i32(144),
        shieldMax: i32(148),
        dashCdMs: u32(152),
        dashCdMaxMs: u32(156),
        invulnMs: u32(160),
        fireCdMs: u32(164),
        dashCharges: u32(272)
      },
      upgrades: upgrades,
      offers: offers,
      boss: { hp: u32(220), maxHp: u32(224) },
      enemiesAlive: u32(228),
      seed: u32(232),
      runShip: u32(236),
      lastRun: {
        kills: u32(240),
        sector: u32(244),
        credits: u32(248),
        victory: u32(252) !== 0,
        timeMs: u64(256),
        level: u32(264),
        bosses: u32(268)
      }
    }
  }

  // ── entities / events ────────────────────────────────────────────────────
  function entities() {
    if (!ex || handle == null) return { count: 0, list: [] }
    const n = ex.game_entities(handle, entPtr, ENT_BYTES) >>> 0
    if (n < 8) return { count: 0, list: [] }
    const copy = view(entPtr, n).slice()
    const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
    const total = dv.getUint32(0, true)
    const max = Math.min(total, Math.floor((n - 8) / 16), MAX_ENTITIES)
    const list = []
    for (let i = 0; i < max; i++) {
      const at = 8 + i * 16
      list.push({
        kind: copy[at],
        subtype: copy[at + 1],
        flags: copy[at + 2],
        hpPct: copy[at + 3],
        x: dv.getInt16(at + 4, true) / 16,
        y: dv.getInt16(at + 6, true) / 16,
        vx: dv.getInt16(at + 8, true) / 16,
        vy: dv.getInt16(at + 10, true) / 16,
        hp: dv.getInt16(at + 12, true),
        maxHp: dv.getInt16(at + 14, true)
      })
    }
    return { count: list.length, list: list }
  }

  function events() {
    if (!ex || handle == null) return []
    const n = ex.game_events(handle, evPtr, EV_BYTES) >>> 0
    if (n < 4) return []
    const copy = view(evPtr, n).slice()
    const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
    const total = dv.getUint32(0, true)
    const max = Math.min(total, Math.floor((n - 4) / 12), MAX_EVENTS)
    const out = []
    for (let i = 0; i < max; i++) {
      const at = 4 + i * 12
      out.push({
        type: copy[at],
        a: copy[at + 1],
        b: dv.getUint16(at + 2, true),
        x: dv.getInt16(at + 4, true) / 16,
        y: dv.getInt16(at + 6, true) / 16,
        c: dv.getUint32(at + 8, true)
      })
    }
    return out
  }

  // ── adapter seam ─────────────────────────────────────────────────────────
  function open() {
    if (!ex) throw new Error('wasm adapter is not ready')
    if (handle != null) {
      try { ex.game_close(handle) } catch (err) { /* drop silently; a fresh handle follows */ }
      handle = null
    }
    const h = BigInt.asUintN(64, ex.game_open())
    if (h === 0n) throw new Error('game_open returned a zero handle')
    handle = h
    return true
  }

  function step(nowMs, cmd, a, b) {
    if (!ex || handle == null) return 0
    const now = Math.max(0, Math.round(Number(nowMs) || 0))
    return ex.game_step(handle, BigInt(now), (cmd | 0) >>> 0, (a | 0) >>> 0, (b | 0) >>> 0) >>> 0
  }

  function read() {
    if (!ex || handle == null) return null
    let copy
    try { copy = snapshotBytes() } catch (err) { return null }
    return parseSnapshot(copy)
  }

  function save() {
    return snapshotBytes()
  }

  function toBytes(payload) {
    if (payload instanceof Uint8Array) return payload
    if (payload instanceof ArrayBuffer) return new Uint8Array(payload)
    if (payload && ArrayBuffer.isView(payload)) return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
    if (Array.isArray(payload)) return Uint8Array.from(payload)
    return null
  }

  function load(payload) {
    if (!ex || handle == null) return false
    const src = toBytes(payload)
    if (!src || src.length < SNAPSHOT_BYTES) return false
    try {
      view(loadPtr, SNAPSHOT_BYTES).set(src.subarray(0, SNAPSHOT_BYTES))
      return (ex.game_load(handle, loadPtr, SNAPSHOT_BYTES, 0n) >>> 0) === 1
    } catch (err) {
      return false
    }
  }

  function constants_() {
    return constants
  }

  // ── dev scenarios (?dev=title|combat|levelup|boss|dead|victory) ───────────
  // Everything is produced by driving the real wasm: START with a fixed seed,
  // then a deterministic kiter bot through CMD_INPUT / CMD_CHOOSE. No
  // synthetic snapshot bytes. Returns the virtual timestamp the scenario
  // ended on as `clock` so the page can continue the sim clock seamlessly.
  function packAim(dx, dy) {
    let x = Math.round(Number(dx) || 0)
    let y = Math.round(Number(dy) || 0)
    if (x > 32767) x = 32767
    else if (x < -32767) x = -32767
    if (y > 32767) y = 32767
    else if (y < -32767) y = -32767
    return ((x & 0xffff) | ((y & 0xffff) << 16)) >>> 0
  }

  function enemyRadius(subtype) {
    const row = constants && constants.enemies ? constants.enemies[subtype | 0] : null
    const r = row ? row.radiusPx : 12
    return r > 0 ? r : 12
  }

  // Kiter bot (the same shape as src/voidlance_tests.blood's kiter_input, in
  // px units): aim at the nearest enemy, flee nearby enemies and incoming
  // bullets, stay off the walls, pull gently to centre, dash on danger.
  function botInput(st, ents) {
    const px = st.player.x
    const py = st.player.y
    const enemies = []
    const bullets = []
    let near = null
    let nearD2 = Infinity
    for (let i = 0; i < ents.list.length; i++) {
      const e = ents.list[i]
      if (e.kind === 3) {
        enemies.push(e)
        const dx = e.x - px
        const dy = e.y - py
        const d2 = dx * dx + dy * dy
        if (d2 < nearD2) { nearD2 = d2; near = e }
      } else if (e.kind === 2) {
        bullets.push(e)
      }
    }
    let fx = 0
    let fy = 0
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i]
      const dx = px - e.x
      const dy = py - e.y
      const d2 = dx * dx + dy * dy
      const r = enemyRadius(e.subtype) + 220
      if (d2 < r * r) {
        const d = Math.sqrt(d2)
        const w = ((r - d) * 4096) / (d + 3)
        if (d > 0) { fx += (dx * w) / d; fy += (dy * w) / d }
      }
    }
    for (let i = 0; i < bullets.length; i++) {
      const b = bullets[i]
      const bx = b.x + b.vx * 10
      const by = b.y + b.vy * 10
      const dx = px - bx
      const dy = py - by
      const d2 = dx * dx + dy * dy
      const r = 150
      if (d2 < r * r) {
        const d = Math.sqrt(d2)
        const w = ((r - d) * 7000) / (d + 2)
        if (d > 0) { fx += (dx * w) / d; fy += (dy * w) / d }
      }
    }
    const edge = 220
    if (px < edge) fx += (edge - px) * 40
    if (px > WORLD_W - edge) fx -= (px - (WORLD_W - edge)) * 40
    if (py < edge) fy += (edge - py) * 40
    if (py > WORLD_H - edge) fy -= (py - (WORLD_H - edge)) * 40
    fx += (WORLD_W / 2 - px) / 8
    fy += (WORLD_H / 2 - py) / 8
    const thresh = 600
    let buttons = 0
    if (fx > thresh) buttons |= BTN.RIGHT
    if (fx < -thresh) buttons |= BTN.LEFT
    if (fy > thresh) buttons |= BTN.DOWN
    if (fy < -thresh) buttons |= BTN.UP
    let danger = nearD2 < 95 * 95
    if (!danger) {
      for (let i = 0; i < bullets.length; i++) {
        const b = bullets[i]
        const bx = b.x + b.vx * 10
        const by = b.y + b.vy * 10
        const dx = px - bx
        const dy = py - by
        if (dx * dx + dy * dy < 54 * 54) { danger = true; break }
      }
    }
    if (danger && st.player.dashCdMs === 0) {
      if (buttons === 0 && near) {
        const ax = px - near.x
        const ay = py - near.y
        if (ax > 0) buttons |= BTN.RIGHT
        else if (ax < 0) buttons |= BTN.LEFT
        if (ay > 0) buttons |= BTN.DOWN
        else if (ay < 0) buttons |= BTN.UP
      }
      buttons |= BTN.DASH
    }
    const aim = near ? packAim(near.x - px, near.y - py) : 0
    return { buttons: buttons >>> 0, aim: aim }
  }

  // Kiter upgrade priority (src/voidlance_tests.blood upgrade_weight): Twin 100,
  // Rapid 95, Pierce 80, Missile 75, Spread 70, Shield 62, Rear 55, Hull 52,
  // Thruster 46, Tractor 30. Never rerolls.
  const UPGRADE_WEIGHT = [100, 70, 80, 95, 75, 55, 62, 52, 46, 30]

  // Settle any open level-up at timestamp t: pick the best-scored valid offer
  // slot. Returns the latest snapshot.
  function settleOffers(t) {
    let st = read()
    let guard = 0
    while (st && st.mode === 2 && guard < 64) {
      let slot = -1
      let best = -1
      for (let i = 0; i < 3; i++) {
        const id = st.offers[i]
        if (id === null) continue
        const w = UPGRADE_WEIGHT[id] !== undefined ? UPGRADE_WEIGHT[id] : 0
        if (w > best) { best = w; slot = i }
      }
      if (slot < 0) break
      step(t, CMD.CHOOSE, slot, 0)
      st = read()
      guard++
    }
    return st
  }

  function drive(seed, maxMs, done) {
    open()
    let t = DEV_T0
    step(t, CMD.START, DEV_SHIP, seed) // anchors last_ms at t and starts the run
    let elapsed = 0
    let st = read()
    for (;;) {
      if (st && done(st, elapsed)) break
      if (st && st.mode === 2) {
        st = settleOffers(t)
        continue
      }
      if (elapsed >= maxMs) break
      if (!st || st.mode !== 1) break
      const ents = entities()
      const inp = botInput(st, ents)
      t += DEV_CHUNK_MS
      step(t, CMD.INPUT, inp.buttons, inp.aim)
      elapsed += DEV_CHUNK_MS
      st = read()
      // Keep the 64-slot event ring from filling up mid-run: drain the events
      // of every chunk except the last (the page plays the final chunk's
      // events: LEVEL_UP / BOSS_SPAWN / DEATH / VICTORY ...).
      if (!done(st, elapsed) && st.mode !== 2) ex.game_events(handle, evPtr, EV_BYTES)
    }
    return { st: st, t: t, elapsed: elapsed }
  }

  async function devScenario(name) {
    if (adapter.ready && typeof adapter.ready.then === 'function') {
      try { await adapter.ready } catch (err) { return false }
    }
    if (!ex) return false
    const n = String(name == null ? '' : name).toLowerCase()
    switch (n) {
      case 'title': {
        open()
        return { name: n, clock: null, mode: 0, elapsed: 0 }
      }
      case 'combat': {
        const r = drive(DEV_SEED, 25000, (st, el) => el >= 25000 && st.mode !== 2)
        return { name: n, clock: r.t, mode: r.st ? r.st.mode : -1, elapsed: r.elapsed }
      }
      case 'levelup': {
        const r = drive(DEV_SEED, 180000, (st) => st.mode === 2)
        return { name: n, clock: r.t, mode: r.st ? r.st.mode : -1, elapsed: r.elapsed }
      }
      case 'boss': {
        const r = drive(DEV_SEED, 240000, (st) => st.flags.bossActive)
        return { name: n, clock: r.t, mode: r.st ? r.st.mode : -1, elapsed: r.elapsed }
      }
      case 'dead': {
        const r = drive(DEV_SEED, 20000, (st) => st.mode === 3)
        let st = r.st
        const t = r.t
        if (st && st.mode !== 3 && (st.mode === 1 || st.mode === 2)) {
          if (st.mode === 2) st = settleOffers(t)
          step(t, CMD.ABANDON, 0, 0) // bank the run: guarantees the dead summary
          st = read()
        }
        return { name: n, clock: t, mode: st ? st.mode : -1, elapsed: r.elapsed }
      }
      case 'victory': {
        const r = drive(DEV_SEED, 900000, (st) => st.mode === 4)
        return { name: n, clock: r.t, mode: r.st ? r.st.mode : -1, elapsed: r.elapsed }
      }
      default:
        return false
    }
  }

  // ── init ─────────────────────────────────────────────────────────────────
  async function init() {
    const url = new URL('./voidlance.wasm', document.baseURI).href
    const res = await fetch(url)
    if (!res.ok) throw new Error('fetch voidlance.wasm failed: HTTP ' + res.status)
    const wasmBytes = await res.arrayBuffer()
    const { instance } = await WebAssembly.instantiate(wasmBytes, {})
    const e = instance.exports
    for (const name of ['memory', 'blood_alloc', 'game_open', 'game_close', 'game_step', 'game_read', 'game_load', 'game_meta', 'game_entities', 'game_events']) {
      if (!(name in e)) throw new Error('voidlance.wasm is missing export ' + name)
    }
    if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors()
    metaPtr = e.blood_alloc(META_BYTES, 16) >>> 0
    snapPtr = e.blood_alloc(SNAPSHOT_BYTES, 16) >>> 0
    loadPtr = e.blood_alloc(SNAPSHOT_BYTES, 16) >>> 0
    entPtr = e.blood_alloc(ENT_BYTES, 16) >>> 0
    evPtr = e.blood_alloc(EV_BYTES, 16) >>> 0
    if (!metaPtr || !snapPtr || !loadPtr || !entPtr || !evPtr) throw new Error('voidlance.wasm scratch allocation failed')
    ex = e
    meta = readMeta()
    constants = meta
    open()
    return adapter
  }

  const adapter = {
    kind: 'wasm',
    ready: null,
    open: open,
    step: step,
    read: read,
    entities: entities,
    events: events,
    constants: constants_,
    save: save,
    load: load,
    devScenario: devScenario,
    // Read-only facts for tooling (not used by the UI).
    __meta: {
      SNAPSHOT_BYTES: SNAPSHOT_BYTES,
      META_BYTES: META_BYTES,
      CMD: CMD,
      BTN: BTN
    }
  }

  adapter.ready = init()
  // If nothing awaits `ready`, don't raise an unhandled-rejection event; boot's
  // await still observes the rejection and surfaces it as a readable message.
  adapter.ready.catch(() => {})

  window.VoidLanceAdapter = adapter
})()
