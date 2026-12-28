// Node-level verification of the VoidLance wasm frame (web/voidlance.wasm).
// Zero dependencies. Run: node tools/verify_wasm.mjs
//
// Checks module shape, the game_meta record (all tables), the frame lifecycle
// through the exported ABI (open / step / read / load / meta / entities /
// events / close), dirty-bit semantics, INPUT clock latching (4-tick catch-up
// cap, remainder, dash edge), every command including bad args / handles /
// short buffers (no traps), the 512-byte snapshot layout field-by-field,
// snapshot validation rejections, determinism (same seed + input script),
// entity record sanity, event draining and types, and the meta purchase /
// credits / ship unlock flow.

import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const wasmPath = join(here, '..', 'web', 'voidlance.wasm')
const bytes = readFileSync(wasmPath)

let failures = 0
let checks = 0
function check(label, cond, detail = '') {
  checks += 1
  if (cond) {
    console.log(`ok   ${label}${detail ? ' — ' + detail : ''}`)
  } else {
    failures += 1
    console.error(`FAIL ${label}${detail ? ' — ' + detail : ''}`)
  }
}

function section(title) {
  console.log(`\n== ${title}`)
}

const SNAPSHOT_BYTES = 512
const META_BYTES = 1024
const MAX_ENTITIES = 256
const MAX_EVENTS = 64
const ENT_BYTES = 8 + MAX_ENTITIES * 16
const EV_BYTES = 4 + MAX_EVENTS * 12

const CMD_INPUT = 0
const CMD_CHOOSE = 1
const CMD_REROLL = 2
const CMD_START = 3
const CMD_BUY_META = 4
const CMD_SELECT_SHIP = 5
const CMD_ABANDON = 6
const CMD_DISMISS = 7

const BTN_UP = 1
const BTN_DOWN = 2
const BTN_LEFT = 4
const BTN_RIGHT = 8
const BTN_DASH = 16
const BTN_ANALOG = 1 << 24 // 0x01000000: analog-move flag in CMD_INPUT `a`
const MOVE_X_SHIFT = 8     // i8 move_x at bits 8..15
const MOVE_Y_SHIFT = 16    // i8 move_y at bits 16..23

const MODE_TITLE = 0
const MODE_RUN = 1
const MODE_LEVEL_UP = 2
const MODE_DEAD = 3
const MODE_VICTORY = 4

const DEFAULT_SEED = 0x564f4944

const EV = {
  SHOT: 0, HIT: 1, KILL: 2, PLAYER_HIT: 3, DASH: 4, PICKUP: 5, LEVEL_UP: 6,
  BOSS_SPAWN: 7, BOSS_DOWN: 8, SECTOR_CLEAR: 9, VICTORY: 10, DEATH: 11,
  UPGRADE: 12, REROLL: 13, BUY_META: 14, SHIP_SELECT: 15, RUN_START: 16,
  ENEMY_SHOT: 17, SHIELD_BREAK: 18,
}

// Snapshot v1 offsets (CONTRACT.md §3).
const SNAP = {
  version: 0, mode: 4, sector: 8, shipClass: 12, runTimeMs: 16, sectorTimeMs: 24,
  kills: 32, level: 36, xp: 40, xpNext: 44, creditsEarned: 48, pendingLevels: 52,
  rerolls: 56, flags: 60, metaCredits: 64, metaRanks: 72, shipsUnlocked: 76,
  shipSelected: 80, runs: 84, wins: 88, bestSector: 92, metaBosses: 96,
  reserved: 100, bestTimeMs: 104, totalKills: 112, lifetimeCredits: 120,
  px: 128, py: 132, hull: 136, hullMax: 140, shield: 144, shieldMax: 148,
  dashCdMs: 152, dashCdMaxMs: 156, invulnMs: 160, fireCdMs: 164,
  upgrades: 168, offers: 208, bossHp: 220, bossMaxHp: 224, enemiesAlive: 228,
  seed: 232, runShip: 236, lastKills: 240, lastSector: 244, lastCredits: 248,
  lastVictory: 252, lastTimeMs: 256, lastLevel: 264, lastBosses: 268,
  dashCharges: 272,
}

// Value constants mirrored from src/state.blood (via game_meta where possible).
const UPGRADE_MAX = [4, 4, 3, 5, 3, 2, 5, 5, 4, 3]
const META_MAX = [5, 5, 5, 5, 5, 3, 4]
const XP_NEXT_1 = 12
const UPGRADE_BOLT_BASE = 10

// ---- Module shape ----
section('module')
const module = new WebAssembly.Module(bytes)
const imports = WebAssembly.Module.imports(module)
const exports = WebAssembly.Module.exports(module)
const sha256 = createHash('sha256').update(bytes).digest('hex')
console.log(`wasm: ${wasmPath}`)
console.log(`size: ${bytes.length} bytes`)
console.log(`sha256: ${sha256}`)
console.log(`imports (${imports.length}): ${JSON.stringify(imports)}`)
console.log(`exports (${exports.length}): ${exports.map((e) => `${e.name}:${e.kind}`).join(', ')}`)

check('imports is empty', imports.length === 0, JSON.stringify(imports))
const exportNames = new Set(exports.map((e) => e.name))
for (const name of [
  'memory', '__wasm_call_ctors', 'blood_alloc', 'blood_free', '__blood_last_trap_ptr',
  'game_open', 'game_close', 'game_step', 'game_read', 'game_load', 'game_meta',
  'game_entities', 'game_events',
]) {
  check(`exports ${name}`, exportNames.has(name))
}
check('memory export is a memory', exports.some((e) => e.name === 'memory' && e.kind === 'memory'))
const gameExports = exports.filter((e) => e.name.startsWith('game_')).map((e) => e.name).sort()
check(
  'game_* exports are exactly the eight frame entry points',
  JSON.stringify(gameExports) === JSON.stringify([
    'game_close', 'game_entities', 'game_events', 'game_load', 'game_meta',
    'game_open', 'game_read', 'game_step',
  ]),
  JSON.stringify(gameExports),
)

// ---- Instance & scratch buffers ----
section('instance')
const { instance } = await WebAssembly.instantiate(bytes, {})
const ex = instance.exports
check('__wasm_call_ctors is callable', typeof ex.__wasm_call_ctors === 'function')
ex.__wasm_call_ctors?.()
check('memory is WebAssembly.Memory', ex.memory instanceof WebAssembly.Memory)

const metaPtr = ex.blood_alloc(META_BYTES, 16) >>> 0
const snapPtr = ex.blood_alloc(SNAPSHOT_BYTES, 16) >>> 0
const entPtr = ex.blood_alloc(ENT_BYTES, 16) >>> 0
const evPtr = ex.blood_alloc(EV_BYTES, 16) >>> 0
const tmpPtr = ex.blood_alloc(4096, 16) >>> 0
check('blood_alloc returns non-zero pointers', metaPtr !== 0 && snapPtr !== 0 && entPtr !== 0 && evPtr !== 0 && tmpPtr !== 0)

function openHandle() {
  const raw = ex.game_open()
  if (typeof raw !== 'bigint') throw new Error(`game_open returned ${typeof raw}, expected bigint`)
  const h = BigInt.asUintN(64, raw)
  if (h === 0n) throw new Error('game_open returned zero handle')
  return h
}

function step(handle, nowMs, cmd, a = 0, b = 0) {
  return ex.game_step(handle, BigInt(nowMs), cmd >>> 0, a >>> 0, b >>> 0) >>> 0
}

function input(handle, nowMs, buttons, aimDx = 0, aimDy = 0) {
  const ax = (aimDx & 0xffff) >>> 0
  const ay = (aimDy & 0xffff) >>> 0
  return step(handle, nowMs, CMD_INPUT, buttons >>> 0, (ax | (ay << 16)) >>> 0)
}

function readRaw(handle) {
  const n = ex.game_read(handle, snapPtr, SNAPSHOT_BYTES) >>> 0
  if (n !== SNAPSHOT_BYTES) return { n, bytes: null, snap: null }
  // Copy before any further wasm call: memory.grow can detach views.
  const copy = new Uint8Array(ex.memory.buffer, snapPtr, SNAPSHOT_BYTES).slice()
  const dv = new DataView(copy.buffer)
  const u32 = (at) => dv.getUint32(at, true)
  const i32 = (at) => dv.getInt32(at, true)
  const u64 = (at) => dv.getBigUint64(at, true)
  const upgrades = new Array(10).fill(0)
  for (let i = 0; i < 10; i += 1) upgrades[i] = u32(SNAP.upgrades + i * 4)
  const offersRaw = [u32(SNAP.offers), u32(SNAP.offers + 4), u32(SNAP.offers + 8)]
  const offers = offersRaw.map((v) => (v === 0 ? null : v - 1))
  return {
    n,
    bytes: copy,
    snap: {
      version: u32(SNAP.version),
      mode: u32(SNAP.mode),
      sector: u32(SNAP.sector),
      shipClass: u32(SNAP.shipClass),
      runTimeMs: u64(SNAP.runTimeMs),
      sectorTimeMs: u64(SNAP.sectorTimeMs),
      kills: u32(SNAP.kills),
      level: u32(SNAP.level),
      xp: u32(SNAP.xp),
      xpNext: u32(SNAP.xpNext),
      creditsEarned: u32(SNAP.creditsEarned),
      pendingLevels: u32(SNAP.pendingLevels),
      rerolls: u32(SNAP.rerolls),
      flags: u32(SNAP.flags),
      meta: {
        credits: u64(SNAP.metaCredits),
        ranks: u32(SNAP.metaRanks),
        shipsUnlockedRaw: u32(SNAP.shipsUnlocked),
        shipsUnlocked: [0, 1, 2].map((i) => (u32(SNAP.shipsUnlocked) & (1 << i)) !== 0),
        shipSelected: u32(SNAP.shipSelected),
        runs: u32(SNAP.runs),
        wins: u32(SNAP.wins),
        bestSector: u32(SNAP.bestSector),
        bosses: u32(SNAP.metaBosses),
        bestTimeMs: u64(SNAP.bestTimeMs),
        totalKills: u64(SNAP.totalKills),
        lifetimeCredits: u64(SNAP.lifetimeCredits),
      },
      player: {
        pxFp16: i32(SNAP.px),
        pyFp16: i32(SNAP.py),
        x: i32(SNAP.px) / 16,
        y: i32(SNAP.py) / 16,
        hull: i32(SNAP.hull),
        hullMax: i32(SNAP.hullMax),
        shield: i32(SNAP.shield),
        shieldMax: i32(SNAP.shieldMax),
        dashCdMs: u32(SNAP.dashCdMs),
        dashCdMaxMs: u32(SNAP.dashCdMaxMs),
        invulnMs: u32(SNAP.invulnMs),
        fireCdMs: u32(SNAP.fireCdMs),
        dashCharges: u32(SNAP.dashCharges),
      },
      upgrades,
      offersRaw,
      offers,
      boss: { hp: u32(SNAP.bossHp), maxHp: u32(SNAP.bossMaxHp) },
      enemiesAlive: u32(SNAP.enemiesAlive),
      seed: u32(SNAP.seed),
      runShip: u32(SNAP.runShip),
      lastRun: {
        kills: u32(SNAP.lastKills),
        sector: u32(SNAP.lastSector),
        credits: u32(SNAP.lastCredits),
        victory: u32(SNAP.lastVictory),
        timeMs: u64(SNAP.lastTimeMs),
        level: u32(SNAP.lastLevel),
        bosses: u32(SNAP.lastBosses),
      },
      reserved: u32(SNAP.reserved),
    },
  }
}

function readEntities(handle) {
  const n = ex.game_entities(handle, entPtr, ENT_BYTES) >>> 0
  if (n < 8) return { n, count: 0, cap: 0, list: [] }
  const b = new Uint8Array(ex.memory.buffer, entPtr, n).slice()
  const dv = new DataView(b.buffer)
  const count = dv.getUint32(0, true)
  const cap = dv.getUint32(4, true)
  const list = []
  for (let i = 0; i < count; i += 1) {
    const at = 8 + i * 16
    list.push({
      kind: b[at],
      subtype: b[at + 1],
      flags: b[at + 2],
      hpPct: b[at + 3],
      x16: dv.getInt16(at + 4, true),
      y16: dv.getInt16(at + 6, true),
      vx16: dv.getInt16(at + 8, true),
      vy16: dv.getInt16(at + 10, true),
      hp: dv.getInt16(at + 12, true),
      maxHp: dv.getInt16(at + 14, true),
      x: dv.getInt16(at + 4, true) / 16,
      y: dv.getInt16(at + 6, true) / 16,
    })
  }
  return { n, count, cap, list }
}

function drainEvents(handle) {
  const n = ex.game_events(handle, evPtr, EV_BYTES) >>> 0
  if (n < 4) return { n, count: 0, list: [] }
  const b = new Uint8Array(ex.memory.buffer, evPtr, n).slice()
  const dv = new DataView(b.buffer)
  const count = dv.getUint32(0, true)
  const list = []
  for (let i = 0; i < count; i += 1) {
    const at = 4 + i * 12
    list.push({
      type: b[at],
      a: b[at + 1],
      b: dv.getUint16(at + 2, true),
      x16: dv.getInt16(at + 4, true),
      y16: dv.getInt16(at + 6, true),
      x: dv.getInt16(at + 4, true) / 16,
      y: dv.getInt16(at + 6, true) / 16,
      c: dv.getUint32(at + 8, true),
    })
  }
  return { n, count, list }
}

function loadBytes(handle, buf, elapsedMs = 0) {
  new Uint8Array(ex.memory.buffer, tmpPtr, buf.length).set(buf)
  return ex.game_load(handle, tmpPtr, buf.length, BigInt(elapsedMs)) >>> 0
}

function expectSnap(label, handle, expected) {
  const { n, snap } = readRaw(handle)
  if (n !== SNAPSHOT_BYTES || snap === null) {
    check(label, false, `read=${n}`)
    return null
  }
  const mismatches = []
  const cmpValue = (got, want) => {
    if (want !== null && typeof want === 'object') {
      for (const [k, v] of Object.entries(want)) {
        const g = got?.[k]
        if (v !== null && typeof v === 'object') cmpValue(g, v)
        else {
          const ok = typeof g === 'number' ? g === Number(v) : g === BigInt(v)
          if (!ok) mismatches.push(`${k}=${g} (want ${v})`)
        }
      }
    } else {
      const ok = typeof got === 'number' ? got === Number(want) : got === BigInt(want)
      if (!ok) mismatches.push(`${got} (want ${want})`)
    }
  }
  for (const [k, v] of Object.entries(expected)) {
    if (v !== null && typeof v === 'object') {
      for (const [k2, v2] of Object.entries(v)) {
        const g = snap?.[k]?.[k2]
        if (v2 !== null && typeof v2 === 'object') { /* not used */ }
        const ok = typeof g === 'number' ? g === Number(v2) : g === BigInt(v2)
        if (!ok) mismatches.push(`${k}.${k2}=${g} (want ${v2})`)
      }
    } else {
      const g = snap?.[k]
      const ok = typeof g === 'number' ? g === Number(v) : g === BigInt(v)
      if (!ok) mismatches.push(`${k}=${g} (want ${v})`)
    }
  }
  check(label, mismatches.length === 0, mismatches.length ? mismatches.join(', ') : '')
  return snap
}

// ---- Snapshot builders (valid defaults; CONTRACT.md §3) ----
function buildTitle(f = {}) {
  const buf = new Uint8Array(SNAPSHOT_BYTES)
  const dv = new DataView(buf.buffer)
  const u32 = (at, v) => dv.setUint32(at, v >>> 0, true)
  const i32 = (at, v) => dv.setInt32(at, v | 0, true)
  const u64 = (at, v) => dv.setBigUint64(at, BigInt(v ?? 0), true)
  u32(SNAP.version, 1)
  u32(SNAP.mode, f.mode ?? MODE_TITLE)
  u32(SNAP.sector, f.sector ?? 1)
  u32(SNAP.shipClass, f.shipClass ?? 0)
  u64(SNAP.runTimeMs, f.runTimeMs ?? 0)
  u64(SNAP.sectorTimeMs, f.sectorTimeMs ?? 0)
  u32(SNAP.kills, f.kills ?? 0)
  u32(SNAP.level, f.level ?? 1)
  u32(SNAP.xp, f.xp ?? 0)
  u32(SNAP.xpNext, f.xpNext ?? XP_NEXT_1)
  u32(SNAP.creditsEarned, f.creditsEarned ?? 0)
  u32(SNAP.pendingLevels, f.pendingLevels ?? 0)
  u32(SNAP.rerolls, f.rerolls ?? 0)
  u32(SNAP.flags, f.flags ?? 0)
  u64(SNAP.metaCredits, f.metaCredits ?? 0)
  u32(SNAP.metaRanks, f.metaRanks ?? 0)
  u32(SNAP.shipsUnlocked, f.shipsUnlocked ?? 1)
  u32(SNAP.shipSelected, f.shipSelected ?? 0)
  u32(SNAP.runs, f.runs ?? 0)
  u32(SNAP.wins, f.wins ?? 0)
  u32(SNAP.bestSector, f.bestSector ?? 0)
  u32(SNAP.metaBosses, f.metaBosses ?? 0)
  u64(SNAP.bestTimeMs, f.bestTimeMs ?? 0)
  u64(SNAP.totalKills, f.totalKills ?? 0)
  u64(SNAP.lifetimeCredits, f.lifetimeCredits ?? 0)
  i32(SNAP.px, f.pxFp16 ?? 12800)
  i32(SNAP.py, f.pyFp16 ?? 7200)
  i32(SNAP.hull, f.hull ?? 0)
  i32(SNAP.hullMax, f.hullMax ?? 0)
  i32(SNAP.shield, f.shield ?? 0)
  i32(SNAP.shieldMax, f.shieldMax ?? 0)
  u32(SNAP.dashCdMs, f.dashCdMs ?? 0)
  u32(SNAP.dashCdMaxMs, f.dashCdMaxMs ?? 0)
  u32(SNAP.invulnMs, f.invulnMs ?? 0)
  u32(SNAP.fireCdMs, f.fireCdMs ?? 0)
  const ups = f.upgrades ?? new Array(10).fill(0)
  for (let i = 0; i < 10; i += 1) u32(SNAP.upgrades + i * 4, ups[i])
  const offers = f.offers ?? [0, 0, 0]
  for (let i = 0; i < 3; i += 1) u32(SNAP.offers + i * 4, offers[i])
  u32(SNAP.bossHp, f.bossHp ?? 0)
  u32(SNAP.bossMaxHp, f.bossMaxHp ?? 0)
  u32(SNAP.enemiesAlive, 0)
  u32(SNAP.seed, f.seed ?? DEFAULT_SEED)
  u32(SNAP.runShip, f.runShip ?? 0)
  u32(SNAP.lastKills, f.lastKills ?? 0)
  u32(SNAP.lastSector, f.lastSector ?? 0)
  u32(SNAP.lastCredits, f.lastCredits ?? 0)
  u32(SNAP.lastVictory, f.lastVictory ?? 0)
  u64(SNAP.lastTimeMs, f.lastTimeMs ?? 0)
  u32(SNAP.lastLevel, f.lastLevel ?? 0)
  u32(SNAP.lastBosses, f.lastBosses ?? 0)
  u32(SNAP.dashCharges, f.dashCharges ?? 0)
  return buf
}

function buildRun(f = {}) {
  const hullMax = f.hullMax ?? 80
  const hull = f.hull ?? hullMax
  const shieldMax = f.shieldMax ?? 40
  const shield = f.shield ?? shieldMax
  const dashMax = f.dashCdMaxMs ?? 2200
  const dashCd = f.dashCdMs ?? 0
  return buildTitle({
    mode: MODE_RUN, hull, hullMax, shield, shieldMax,
    dashCdMaxMs: dashMax, dashCdMs: dashCd,
    dashCharges: f.dashCharges ?? (dashCd === 0 ? 1 : 0),
    rerolls: f.rerolls ?? 1,
    ...f,
    mode: f.mode ?? MODE_RUN,
  })
}

function buildLevelUp(f = {}) {
  const base = buildRun({
    mode: MODE_LEVEL_UP,
    pendingLevels: 1,
    offers: [1, 2, 3],
    rerolls: 1,
    ...f,
  })
  // Re-apply mode in case `...f` overrode it.
  const dv = new DataView(base.buffer)
  dv.setUint32(SNAP.mode, f.mode ?? MODE_LEVEL_UP, true)
  return base
}

function mutate(base, fn) {
  const copy = base.slice()
  fn(copy, new DataView(copy.buffer))
  return copy
}

const dvSetU32 = (at, v) => (b, dv) => dv.setUint32(at, v >>> 0, true)
const dvSetU64 = (at, v) => (b, dv) => dv.setBigUint64(at, BigInt(v), true)
const dvSetI32 = (at, v) => (b, dv) => dv.setInt32(at, v | 0, true)

// ===========================================================================
section('game_meta record')
const metaLen = ex.game_meta(metaPtr, META_BYTES) >>> 0
check('game_meta returns 1024', metaLen === META_BYTES, `ret=${metaLen}`)
const metaBytes = new Uint8Array(ex.memory.buffer, metaPtr, META_BYTES).slice()
const mv = new DataView(metaBytes.buffer)
const mu32 = (at) => mv.getUint32(at, true)

const header = [
  ['version', 0, 1], ['upgrade_count', 4, 10], ['meta_upgrade_count', 8, 7],
  ['ship_count', 12, 3], ['enemy_count', 16, 4], ['sector_count', 20, 3],
  ['offer_count', 24, 3], ['entity_record_bytes', 28, 16], ['event_record_bytes', 32, 12],
  ['snapshot_bytes', 36, 512], ['max_entities', 40, 256], ['max_events', 44, 64],
  ['tick_ms', 48, 16], ['max_catchup_ticks', 52, 4], ['event_type_count', 56, 19],
  ['meta_bytes', 60, 1024],
]
for (const [name, at, want] of header) {
  check(`meta.header.${name} == ${want}`, mu32(at) === want, `got ${mu32(at)}`)
}

// Upgrade table 64..224.
for (let id = 0; id < 10; id += 1) {
  const at = 64 + id * 16
  check(
    `meta.upgrade[${id}] id=${id} max_rank=${UPGRADE_MAX[id]} pads 0`,
    mu32(at) === id && mu32(at + 4) === UPGRADE_MAX[id] && mu32(at + 8) === 0 && mu32(at + 12) === 0,
    `id=${mu32(at)} max=${mu32(at + 4)} pad=${mu32(at + 8)}/${mu32(at + 12)}`,
  )
}

// Meta-upgrade table 224..448.
const META_COSTS = [
  [40, 70, 110, 160, 220],
  [40, 70, 110, 160, 220],
  [60, 100, 150, 210, 280],
  [40, 70, 110, 160, 220],
  [50, 90, 140, 200, 270],
  [50, 100, 170, 0xffffffff, 0xffffffff],
  [40, 80, 140, 200, 0xffffffff],
]
for (let id = 0; id < 7; id += 1) {
  const at = 224 + id * 32
  const costs = [0, 1, 2, 3, 4].map((r) => mu32(at + 8 + r * 4))
  check(
    `meta.metaUpgrade[${id}] id=${id} max_rank=${META_MAX[id]} costs=${META_COSTS[id].join(',')}`,
    mu32(at) === id && mu32(at + 4) === META_MAX[id] &&
      JSON.stringify(costs) === JSON.stringify(META_COSTS[id]) && mu32(at + 28) === 0,
    `id=${mu32(at)} max=${mu32(at + 4)} costs=${costs.join(',')} pad=${mu32(at + 28)}`,
  )
}

// Ship table 448..544.
const SHIPS = [
  [0, 0, 80, 40, 100, 100, 100, 0],
  [1, 250, 130, 60, 86, 120, 100, 0],
  [2, 600, 65, 35, 124, 100, 88, 0],
]
for (let id = 0; id < 3; id += 1) {
  const at = 448 + id * 32
  const got = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => mu32(at + k * 4))
  check(
    `meta.ship[${id}] unlock=${SHIPS[id][1]} hull=${SHIPS[id][2]} shield=${SHIPS[id][3]} pct=${SHIPS[id][4]}/${SHIPS[id][5]}/${SHIPS[id][6]}`,
    JSON.stringify(got) === JSON.stringify(SHIPS[id]),
    `got ${got.join(',')}`,
  )
}

// Enemy table 544..672.
const ENEMIES = [
  [0, 14, 3, 11, 7, 135, 0, 0],
  [1, 32, 6, 13, 9, 95, 1500, 8],
  [2, 115, 16, 21, 11, 52, 2400, 9],
  [3, 1400, 70, 38, 18, 46, 1100, 10],
]
for (let id = 0; id < 4; id += 1) {
  const at = 544 + id * 32
  const got = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => mu32(at + k * 4))
  check(
    `meta.enemy[${id}] hp=${ENEMIES[id][1]} xp=${ENEMIES[id][2]} r=${ENEMIES[id][3]} contact=${ENEMIES[id][4]} speed=${ENEMIES[id][5]} fire=${ENEMIES[id][6]} dmg=${ENEMIES[id][7]}`,
    JSON.stringify(got) === JSON.stringify(ENEMIES[id]),
    `got ${got.join(',')}`,
  )
}

// Sector table 672..720.
const SECTORS = [
  [1, 75000, 1400, 35],
  [2, 85000, 3000, 70],
  [3, 95000, 5000, 105],
]
for (let id = 0; id < 3; id += 1) {
  const at = 672 + id * 16
  const got = [0, 1, 2, 3].map((k) => mu32(at + k * 4))
  check(
    `meta.sector[${id}] wave=${SECTORS[id][1]} boss_hp=${SECTORS[id][2]} bonus=${SECTORS[id][3]}`,
    JSON.stringify(got) === JSON.stringify(SECTORS[id]),
    `got ${got.join(',')}`,
  )
}
let tailZero = true
for (let off = 720; off < 1024; off += 1) if (metaBytes[off] !== 0) tailZero = false
check('meta tail 720..1024 is zero', tailZero)
check('game_meta with a 1023-byte buffer returns 0', (ex.game_meta(metaPtr, 1023) >>> 0) === 0)
check('game_meta with (null, 0) returns 0 (no trap)', (ex.game_meta(0, 0) >>> 0) === 0)

// ===========================================================================
section('lifecycle: open / fresh snapshot / anchor / START')
const h = openHandle()
check('handle is non-zero u64', h !== 0n, `handle=${h}`)
const fresh = readRaw(h)
check('game_read returns 512', fresh.n === SNAPSHOT_BYTES, `ret=${fresh.n}`)
const fs = fresh.snap
check(
  'fresh snapshot: version 1, title mode, sector 1, level 1, xp_next 12, Interceptor unlocked+selected',
  fs.version === 1 && fs.mode === MODE_TITLE && fs.sector === 1 && fs.shipClass === 0 &&
    fs.level === 1 && fs.xp === 0 && fs.xpNext === XP_NEXT_1 && fs.runTimeMs === 0n &&
    fs.sectorTimeMs === 0n && fs.kills === 0 && fs.creditsEarned === 0 && fs.pendingLevels === 0 &&
    fs.rerolls === 0 && fs.flags === 0 && fs.meta.credits === 0n && fs.meta.ranks === 0 &&
    fs.meta.shipsUnlockedRaw === 1 && fs.meta.shipSelected === 0 && fs.meta.runs === 0 &&
    fs.meta.wins === 0 && fs.meta.bestSector === 0 && fs.meta.bosses === 0 &&
    fs.meta.bestTimeMs === 0n && fs.meta.totalKills === 0n && fs.meta.lifetimeCredits === 0n &&
    fs.player.x === 800 && fs.player.y === 450 && fs.player.hull === 0 && fs.player.hullMax === 0 &&
    fs.player.shield === 0 && fs.player.shieldMax === 0 && fs.player.dashCharges === 0 &&
    fs.enemiesAlive === 0 && fs.boss.hp === 0 && fs.boss.maxHp === 0 &&
    fs.seed === DEFAULT_SEED && fs.runShip === 0 && fs.lastRun.kills === 0 &&
    fs.upgrades.every((v) => v === 0) && fs.offersRaw.every((v) => v === 0),
)
let tailSnapZero = true
for (let off = 276; off < 512; off += 1) if (fresh.bytes[off] !== 0) tailSnapZero = false
check('fresh snapshot bytes 276..511 are zero', tailSnapZero)
check('game_read with a short 511-byte buffer returns 0', (ex.game_read(h, snapPtr, 511) >>> 0) === 0)
check('game_read with (null, 0) returns 0 (no trap)', (ex.game_read(h, 0, 0) >>> 0) === 0)

// First step anchors without ticking.
check('first step (INPUT) at t=1000 anchors: clean', input(h, 1000, 0) === 0)
check('same clock INPUT: clean', input(h, 1000, 0) === 0)
check('backwards clock INPUT: clean, no trap', input(h, 500, 0) === 0)
check('unknown cmd 98 at same clock: clean', step(h, 1000, 98, 0, 777) === 0)
// Commands that are invalid in title are clean.
check('CHOOSE in title is clean', step(h, 1000, CMD_CHOOSE, 0) === 0)
check('REROLL in title is clean', step(h, 1000, CMD_REROLL, 0) === 0)
check('ABANDON in title is clean', step(h, 1000, CMD_ABANDON, 0) === 0)
check('DISMISS in title is clean', step(h, 1000, CMD_DISMISS, 0) === 0)
check('BUY_META with no credits is clean', step(h, 1000, CMD_BUY_META, 0) === 0)
check('BUY_META id 7 is clean', step(h, 1000, CMD_BUY_META, 7) === 0)
check('BUY_META id 99 is clean', step(h, 1000, CMD_BUY_META, 99) === 0)
check('SELECT_SHIP 0 (already selected) is clean', step(h, 1000, CMD_SELECT_SHIP, 0) === 0)
check('SELECT_SHIP 1 locked without credits is clean', step(h, 1000, CMD_SELECT_SHIP, 1) === 0)
check('SELECT_SHIP 2 locked without credits is clean', step(h, 1000, CMD_SELECT_SHIP, 2) === 0)
check('SELECT_SHIP 3 is clean', step(h, 1000, CMD_SELECT_SHIP, 3) === 0)
check('SELECT_SHIP 99 is clean', step(h, 1000, CMD_SELECT_SHIP, 99) === 0)
check('START with locked ship 1 is ignored', step(h, 1000, CMD_START, 1, 0) === 0)
check('START with locked ship 2 is ignored', step(h, 1000, CMD_START, 2, 0) === 0)
check('START with ship 3 is ignored', step(h, 1000, CMD_START, 3, 0) === 0)
check('cmd 8 is a no-op', step(h, 1000, 8, 0, 0) === 0)
check('cmd 999 is a no-op', step(h, 1000, 999, 0, 0) === 0)
expectSnap('title state untouched by ignored commands', h, { mode: MODE_TITLE, meta: { credits: 0n, runs: 0, wins: 0 } })
check('events queue is empty in fresh title', JSON.stringify(drainEvents(h).list) === '[]')

// START (ship 0, seed 0 -> default seed).
check('START ship 0 seed 0 returns dirty', step(h, 1000, CMD_START, 0, 0) === 1)
expectSnap('run started: mode 1, sector 1, Interceptor, default seed, base stats', h, {
  mode: MODE_RUN, sector: 1, shipClass: 0, runShip: 0, seed: DEFAULT_SEED,
  level: 1, xp: 0, xpNext: 12, kills: 0, creditsEarned: 0, pendingLevels: 0,
  rerolls: 1, flags: 0, runTimeMs: 0n, sectorTimeMs: 0n,
  player: {
    x: 800, y: 450, hull: 80, hullMax: 80, shield: 40, shieldMax: 40,
    dashCdMs: 0, dashCdMaxMs: 2200, invulnMs: 0, fireCdMs: 0, dashCharges: 1,
  },
})
let evs = drainEvents(h)
check('RUN_START event: type 16, a=0, c=seed, x/y = player at 1/16 px', evs.count === 1 &&
  evs.list[0].type === EV.RUN_START && evs.list[0].a === 0 && evs.list[0].c === DEFAULT_SEED &&
  evs.list[0].x16 === 12800 && evs.list[0].y16 === 7200)
check('event queue drained: second read returns count 0', (() => {
  const r = drainEvents(h)
  return r.n === 4 && r.count === 0
})())
check('START during a run is ignored and clean', step(h, 1000, CMD_START, 0, 7) === 0)
expectSnap('run state unchanged by ignored START', h, { mode: MODE_RUN, seed: DEFAULT_SEED, xpNext: 12 })
check('CHOOSE in run is clean', step(h, 1000, CMD_CHOOSE, 0) === 0)
check('REROLL in run is clean', step(h, 1000, CMD_REROLL, 0) === 0)
check('DISMISS in run is clean', step(h, 1000, CMD_DISMISS, 0) === 0)
check('BUY_META in run without credits is clean', step(h, 1000, CMD_BUY_META, 0) === 0)

// ===========================================================================
section('INPUT clock: ticks, 4-tick catch-up cap, remainder, non-INPUT reset')
{
  const hc = openHandle()
  check('anchor via INPUT at 1000', input(hc, 1000, 0) === 0)
  check('START at 1000 (non-INPUT sets last_ms=1000)', step(hc, 1000, CMD_START, 0, 11) === 1)
  check('INPUT same ms: clean', input(hc, 1000, 0) === 0)
  check('INPUT +15 ms: no tick yet', input(hc, 1015, 0) === 0)
  check('INPUT +16 ms: one tick (dirty)', input(hc, 1016, 0) === 1)
  expectSnap('after one tick: run_time_ms 16', hc, { runTimeMs: 16n })
  check('backwards INPUT ignored', input(hc, 900, 0) === 0)
  // +85 ms from 1016 = 5 ticks wanted; 4 run, remainder 21 -> clamps to 5.
  check('INPUT +85 ms runs 4 ticks (cap)', input(hc, 1101, 0) === 1)
  expectSnap('catch-up cap: run_time_ms 16 + 64 = 80', hc, { runTimeMs: 80n })
  check('INPUT +10 ms: remainder 5 + 10 = 15 -> no tick', input(hc, 1111, 0) === 0)
  expectSnap('still 80 ms', hc, { runTimeMs: 80n })
  check('INPUT +1 ms -> 16 -> one tick', input(hc, 1112, 0) === 1)
  expectSnap('81+? -> 96 ms', hc, { runTimeMs: 96n })
  // Non-INPUT command clears the accumulator and advances last_ms.
  check('non-INPUT no-op at 1113 clears acc', step(hc, 1113, CMD_DISMISS, 0) === 0)
  check('INPUT +15 ms after non-INPUT: no tick', input(hc, 1128, 0) === 0)
  check('INPUT +1 ms: tick', input(hc, 1129, 0) === 1)
  expectSnap('run_time_ms 112', hc, { runTimeMs: 112n })
  // Huge jump: still at most 4 ticks per INPUT.
  check('INPUT +100000 ms: 4 ticks only', input(hc, 101129, 0) === 1)
  expectSnap('run_time_ms 176', hc, { runTimeMs: 176n })
  // A non-INPUT command never ticks even with a large clock jump.
  check('DISMISS (no-op) at +5000 ms: clean, no ticks', step(hc, 106129, CMD_DISMISS, 0) === 0)
  expectSnap('run_time_ms still 176 after non-INPUT jump', hc, { runTimeMs: 176n })
  ex.game_close(hc)
}

// ===========================================================================
section('dash edge (consumed on first tick) + DASH event')
{
  const hd = openHandle()
  check('anchor at 1000', input(hd, 1000, 0) === 0)
  check('START seed 7', step(hd, 1000, CMD_START, 0, 7) === 1)
  drainEvents(hd)
  // +64 ms -> 4 ticks, dash on the first only.
  check('INPUT dash with +64 ms: dirty', input(hd, 1064, BTN_DASH) === 1)
  expectSnap('after 4 ticks: run_time 64, dash_cd 2200-3*16, invuln 260-3*16, dash_charges 0', hd, {
    runTimeMs: 64n, player: { dashCdMs: 2152, invulnMs: 212, dashCharges: 0, x: 841.25 },
  })
  evs = drainEvents(hd)
  check('exactly one DASH event in the 4-tick call', evs.list.filter((e) => e.type === EV.DASH).length === 1)
  check('SHOT events were emitted by auto-fire', evs.list.filter((e) => e.type === EV.SHOT).length >= 1)
  // Hold dash while the cooldown runs: no extra dash.
  let t = 1064
  for (let i = 0; i < 40; i += 1) {
    t += 16
    input(hd, t, BTN_DASH)
  }
  evs = drainEvents(hd)
  check('dash held during cooldown: no DASH event', evs.list.filter((e) => e.type === EV.DASH).length === 0)
  // Wait out the cooldown with no buttons, then a fresh edge dashes again.
  for (let i = 0; i < 130; i += 1) {
    t += 16
    input(hd, t, 0)
  }
  expectSnap('dash cooldown elapsed: ready, charge 1', hd, { player: { dashCdMs: 0, dashCharges: 1 } })
  drainEvents(hd)
  input(hd, t + 16, BTN_DASH)
  evs = drainEvents(hd)
  check('fresh dash edge after cooldown -> one DASH event', evs.list.filter((e) => e.type === EV.DASH).length === 1)
  ex.game_close(hd)
}

// ===========================================================================
section('analog move (CMD_INPUT bit24)')
// Pack an analog move into CMD_INPUT `a`: bit24 flag, i8 x at bits 8..15, i8 y at bits 16..23.
const analogA = (mx, my, extra = 0) => (BTN_ANALOG | (((mx & 0xff) << 8) >>> 0) | (((my & 0xff) << 16) >>> 0) | (extra >>> 0)) >>> 0
function freshRun(seed = 1) {
  const hh = openHandle()
  input(hh, 1000, 0)
  step(hh, 1000, CMD_START, 0, seed)
  drainEvents(hh)
  return hh
}
check('BTN_ANALOG is bit 24 (0x01000000)', BTN_ANALOG === 0x01000000)
{
  const hA = freshRun(101)
  // Analog (127, 0): one tick moves at full move speed = 880 sub = 55 in 1/16 px.
  check('INPUT analog (127,0): dirty', input(hA, 1016, analogA(127, 0)) === 1)
  expectSnap('analog +x: x 12800 -> 12855, y unchanged', hA, { runTimeMs: 16n, player: { pxFp16: 12855, pyFp16: 7200 } })
  check('second analog tick moves again', input(hA, 1032, analogA(127, 0)) === 1)
  expectSnap('analog +x x2: x 12910', hA, { player: { pxFp16: 12910, pyFp16: 7200 } })
  // Negative i8 bytes: 156 = -100 in x and y; Q10 (-726,-726) -> (-624,-624) sub.
  check('negative analog bytes (156,156) dirty', input(hA, 1048, analogA(156, 156)) === 1)
  expectSnap('analog (-100,-100): x 12871, y 7161', hA, { player: { pxFp16: 12871, pyFp16: 7161 } })
  // Dir bits 0..3 are ignored while the analog flag is set.
  check('analog (127,0) with RIGHT|DOWN pressed: dirty', input(hA, 1064, analogA(127, 0, BTN_RIGHT | BTN_DOWN)) === 1)
  expectSnap('analog ignores dir bits: moves only +x', hA, { player: { pxFp16: 12926, pyFp16: 7161 } })
  // Zero analog vector with the flag set: dir bits ignored, no movement.
  check('zero analog vector with dir bits: dirty (clock ticked)', input(hA, 1080, analogA(0, 0, BTN_RIGHT | BTN_UP)) === 1)
  expectSnap('zero analog vector: player does not move', hA, { player: { pxFp16: 12926, pyFp16: 7161 } })
  // Bit24 clear: bytes 8..23 are ignored; the 4-bit dir behaviour is unchanged.
  check('bit24 clear with bytes 8..23 set: dirty (clock ticked)', input(hA, 1096, ((127 << 8) | (127 << 16)) >>> 0) === 1)
  expectSnap('bit24 clear: analog bytes ignored, no movement', hA, { player: { pxFp16: 12926, pyFp16: 7161 } })
  check('BTN_LEFT (digital) dirty', input(hA, 1112, BTN_LEFT) === 1)
  expectSnap('digital LEFT after analog: -55 x', hA, { player: { pxFp16: 12871, pyFp16: 7161 } })
  ex.game_close(hA)
}
{
  const hB = freshRun(102)
  // Byte 128 = i8 -128 sign-extends; the axis vector normalises to full speed -x.
  input(hB, 1016, analogA(128, 0))
  expectSnap('analog byte 128 = i8 -128: moves -x at full speed (12745)', hB, { player: { pxFp16: 12745 } })
  ex.game_close(hB)
}
{
  const hC = freshRun(103)
  input(hC, 1016, analogA(127, 127))
  expectSnap('diagonal analog (127,127): +39/+39 (624 sub per axis)', hC, { player: { pxFp16: 12839, pyFp16: 7239 } })
  ex.game_close(hC)
}
{
  const hD = freshRun(104)
  input(hD, 1016, analogA(100, 100))
  expectSnap('diagonal analog (100,100) normalises to the same +39/+39', hD, { player: { pxFp16: 12839, pyFp16: 7239 } })
  ex.game_close(hD)
}
{
  // Analog bits are latched with the input across the 4 ticks of one call (+64 ms).
  const hE = openHandle()
  input(hE, 1000, 0)
  step(hE, 1000, CMD_START, 0, 7)
  drainEvents(hE)
  check('INPUT +64 ms with analog (0,-127) dirty', input(hE, 1064, analogA(0, -127)) === 1)
  expectSnap('4-tick analog up: run_time 64, x 12800, y 6980', hE, { runTimeMs: 64n, player: { pxFp16: 12800, pyFp16: 6980 } })
  ex.game_close(hE)
}
{
  // Dash follows the analog vector even when the aim points elsewhere.
  const hF = freshRun(105)
  check('analog (0,-127) + BTN_DASH with aim +x: dirty', input(hF, 1064, analogA(0, -127, BTN_DASH), 100, 0) === 1)
  expectSnap('dash along analog up: x 12800, y 6540, cd 2152, invuln 212', hF, {
    runTimeMs: 64n, player: { pxFp16: 12800, pyFp16: 6540, dashCdMs: 2152, invulnMs: 212, dashCharges: 0 },
  })
  const ev = drainEvents(hF)
  const dashes = ev.list.filter((e) => e.type === EV.DASH)
  check('one DASH event at the dash origin (12800, 7200)', dashes.length === 1 && dashes[0].x16 === 12800 && dashes[0].y16 === 7200)
  ex.game_close(hF)
}
{
  // Aim-relative thrust: rotate local "W" (forward, toward aim) into the aim frame.
  const rel = (aimDx, aimDy, lx, ly) => {
    const len = Math.hypot(aimDx, aimDy)
    const fx = Math.round((aimDx * 1024) / len)
    const fy = Math.round((aimDy * 1024) / len)
    const rx = -fy
    const ry = fx
    const fwd = -ly
    const wx = Math.round((fx * fwd + rx * lx) / 1024)
    const wy = Math.round((fy * fwd + ry * lx) / 1024)
    return [wx, wy]
  }
  const [wy0, wy1] = rel(0, 100, 0, -127)
  check('aim +y, local W -> world vector (0, +127)', wy0 === 0 && wy1 === 127)
  const hG = freshRun(106)
  check('aim-relative W with aim +y: dirty', input(hG, 1016, analogA(wy0, wy1), 0, 100) === 1)
  expectSnap('W with aim +y moves the player toward +y (+55)', hG, { player: { pxFp16: 12800, pyFp16: 7255 } })
  check('W held (same a, aim kept via b=0): dirty', input(hG, 1032, analogA(wy0, wy1), 0, 0) === 1)
  expectSnap('W held: keeps moving toward +y (+110)', hG, { player: { pxFp16: 12800, pyFp16: 7310 } })
  ex.game_close(hG)
  const [wx0, wx1] = rel(100, 0, 0, -127)
  check('aim +x, local W -> world vector (+127, 0)', wx0 === 127 && wx1 === 0)
  const hH = freshRun(107)
  input(hH, 1016, analogA(wx0, wx1), 100, 0)
  expectSnap('W with aim +x moves the player toward +x (+55)', hH, { player: { pxFp16: 12855, pyFp16: 7200 } })
  ex.game_close(hH)
}

section('mode transitions via ABI: run -> dead -> title -> run, abandon, dismiss')
{
  const hm = openHandle()
  input(hm, 1000, 0)
  check('START run seed 4242', step(hm, 1000, CMD_START, 0, 4242) === 1)
  expectSnap('seed 4242', hm, { mode: MODE_RUN, seed: 4242 })
  drainEvents(hm)
  check('ABANDON returns dirty', step(hm, 1000, CMD_ABANDON, 0, 0) === 1)
  expectSnap('abandon: dead mode, banked run counters', hm, {
    mode: MODE_DEAD, meta: { runs: 1, wins: 0 }, lastRun: { victory: 0, sector: 1, credits: 0 },
  })
  evs = drainEvents(hm)
  check('abandon emits DEATH (type 11, a=sector, c=banked)', evs.list.length === 1 &&
    evs.list[0].type === EV.DEATH && evs.list[0].a === 1 && evs.list[0].c === 0)
  check('second ABANDON in dead is clean', step(hm, 1000, CMD_ABANDON, 0, 0) === 0)
  check('CHOOSE in dead is clean', step(hm, 1000, CMD_CHOOSE, 0, 0) === 0)
  check('DISMISS -> title dirty', step(hm, 1000, CMD_DISMISS, 0, 0) === 1)
  expectSnap('dismissed to title; meta kept', hm, { mode: MODE_TITLE, meta: { runs: 1 } })
  check('second DISMISS is clean', step(hm, 1000, CMD_DISMISS, 0, 0) === 0)
  // Victory snapshot loads, dismisses, ignores abandon/input ticks.
  const vbytes = buildTitle({
    mode: MODE_VICTORY, sector: 3, level: 5, xpNext: 102, runTimeMs: 250000,
    hull: 60, hullMax: 80, shield: 20, shieldMax: 40, dashCdMaxMs: 2200, dashCharges: 1,
    rerolls: 0, runs: 1, wins: 1, bestSector: 3, bestTimeMs: 250000, metaCredits: 500,
    shipsUnlocked: 1, shipSelected: 0,
  })
  const hv = openHandle()
  check('victory snapshot loads', loadBytes(hv, vbytes, 0) === 1)
  expectSnap('victory mode loaded', hv, { mode: MODE_VICTORY, sector: 3, meta: { wins: 1, credits: 500n } })
  check('INPUT in victory is clean (no ticks)', input(hv, 1000, 0) === 0)
  check('ABANDON in victory is clean (no double bank)', step(hv, 1000, CMD_ABANDON, 0, 0) === 0)
  expectSnap('meta credits unchanged after ignored ABANDON', hv, { meta: { credits: 500n } })
  check('DISMISS from victory -> title', step(hv, 1000, CMD_DISMISS, 0, 0) === 1)
  expectSnap('title after victory dismiss', hv, { mode: MODE_TITLE })
  ex.game_close(hv)
  ex.game_close(hm)
}

// ===========================================================================
section('level-up: CHOOSE / REROLL / ABANDON via ABI')
{
  const lbytes = buildLevelUp({ rerolls: 1 })
  const hl = openHandle()
  check('level-up snapshot loads', loadBytes(hl, lbytes, 0) === 1)
  expectSnap('level-up loaded: mode 2, pending 1, 3 offers', hl, {
    mode: MODE_LEVEL_UP, pendingLevels: 1, rerolls: 1, offersRaw: [1, 2, 3],
  })
  expectSnap('offers decode as upgrade ids 0, 1, 2', hl, {})
  check('INPUT in level-up is clean (paused)', input(hl, 1000, 0) === 0)
  check('CHOOSE slot 3 rejected', step(hl, 1000, CMD_CHOOSE, 3, 0) === 0)
  check('CHOOSE slot 99 rejected', step(hl, 1000, CMD_CHOOSE, 99, 0) === 0)
  check('CHOOSE valid slot 1 returns dirty', step(hl, 1000, CMD_CHOOSE, 1, 0) === 1)
  expectSnap('offer 1 (Spread Shot id 1) applied, run resumed, offers cleared', hl, {
    mode: MODE_RUN, pendingLevels: 0, offersRaw: [0, 0, 0],
  })
  let snap = readRaw(hl).snap
  check('upgrade rank 1 == 1', snap.upgrades[1] === 1 && snap.upgrades[0] === 0 && snap.upgrades[2] === 0)
  evs = drainEvents(hl)
  check('UPGRADE event: type 12, a=id 1, b=new rank 1', evs.list.length === 1 &&
    evs.list[0].type === EV.UPGRADE && evs.list[0].a === 1 && evs.list[0].b === 1)
  check('CHOOSE in run afterwards is clean', step(hl, 1000, CMD_CHOOSE, 0, 0) === 0)

  // Reroll.
  check('reload level-up with 1 reroll', loadBytes(hl, lbytes, 0) === 1)
  check('REROLL returns dirty', step(hl, 2000, CMD_REROLL, 0, 0) === 1)
  expectSnap('reroll: rerolls 0, still mode 2 pending 1', hl, {
    mode: MODE_LEVEL_UP, pendingLevels: 1, rerolls: 0,
  })
  snap = readRaw(hl).snap
  const off = snap.offers
  check('rerolled offers are 3 distinct valid upgrade ids', off.every((id) => id !== null && id >= 0 && id < 10) &&
    new Set(off).size === 3 && off.every((id) => snap.upgrades[id] < UPGRADE_MAX[id]), JSON.stringify(off))
  check('rerolled offers avoid the previous set {0,1,2}', off.every((id) => ![0, 1, 2].includes(id)), JSON.stringify(off))
  evs = drainEvents(hl)
  check('REROLL event: type 13, a=rerolls left 0', evs.list.length === 1 &&
    evs.list[0].type === EV.REROLL && evs.list[0].a === 0)
  check('REROLL with 0 rerolls left is clean', step(hl, 2000, CMD_REROLL, 0, 0) === 0)
  // Abandon from level-up banks and goes dead.
  const abBytes = buildLevelUp({ creditsEarned: 40, kills: 9, sector: 2, pendingLevels: 2, offers: [3, 4, 5] })
  check('level-up abandon snapshot loads', loadBytes(hl, abBytes, 0) === 1)
  check('ABANDON from level-up returns dirty', step(hl, 3000, CMD_ABANDON, 0, 0) === 1)
  expectSnap('abandon from level-up: dead, banked 40, pending cleared, offers cleared', hl, {
    mode: MODE_DEAD, pendingLevels: 0, offersRaw: [0, 0, 0], creditsEarned: 40,
    meta: { credits: 40n, lifetimeCredits: 40n, runs: 1 },
    lastRun: { victory: 0, sector: 2, credits: 40, kills: 9 },
  })
  evs = drainEvents(hl)
  check('abandon DEATH event c == banked 40', evs.list.some((e) => e.type === EV.DEATH && e.c === 40))
  ex.game_close(hl)
}

// ===========================================================================
section('snapshot layout and save/load round-trip')
{
  // A valid, rich snapshot built in JS: every field distinct.
  const metaRanks = 1 | (2 << 4) | (1 << 8) | (2 << 16) | (1 << 20) | (1 << 24)
  const rich = buildRun({
    sector: 2, sectorTimeMs: 45000, runTimeMs: 123456, kills: 77, level: 6, xp: 20, xpNext: 102,
    creditsEarned: 333, rerolls: 2, metaCredits: 5000, metaRanks,
    shipsUnlocked: 3, shipSelected: 1, runs: 4, wins: 1, bestSector: 3, metaBosses: 5,
    bestTimeMs: 280000, totalKills: 1234, lifetimeCredits: 9000,
    pxFp16: 500 * 16 + 8, pyFp16: 300 * 16 + 4,
    hull: 70, hullMax: 100, shield: 30, shieldMax: 52,
    dashCdMs: 800, dashCdMaxMs: 2200, dashCharges: 0, invulnMs: 100, fireCdMs: 50,
    upgrades: [1, 0, 2, 1, 0, 1, 1, 2, 0, 1],
    lastKills: 40, lastSector: 3, lastCredits: 555, lastVictory: 1, lastTimeMs: 280000,
    lastLevel: 12, lastBosses: 3, seed: 4242, runShip: 0,
  })
  const hr = openHandle()
  check('rich run snapshot loads', loadBytes(hr, rich, 0) === 1)
  const rr = readRaw(hr)
  check('rich run snapshot round-trips byte-for-byte (no live enemies)', Buffer.compare(Buffer.from(rr.bytes), Buffer.from(rich)) === 0)
  const rs = rr.snap
  check('field decode: run/meta/player/upgrades/lastRun', rs.mode === MODE_RUN && rs.sector === 2 &&
    rs.shipClass === 0 && rs.runTimeMs === 123456n && rs.sectorTimeMs === 45000n && rs.kills === 77 &&
    rs.level === 6 && rs.xp === 20 && rs.xpNext === 102 && rs.creditsEarned === 333 &&
    rs.rerolls === 2 && rs.flags === 0 && rs.meta.credits === 5000n && rs.meta.ranks === metaRanks &&
    rs.meta.shipsUnlockedRaw === 3 && rs.meta.shipSelected === 1 && rs.meta.runs === 4 &&
    rs.meta.wins === 1 && rs.meta.bestSector === 3 && rs.meta.bosses === 5 &&
    rs.meta.bestTimeMs === 280000n && rs.meta.totalKills === 1234n && rs.meta.lifetimeCredits === 9000n &&
    rs.player.x === 500.5 && rs.player.y === 300.25 && rs.player.hull === 70 && rs.player.hullMax === 100 &&
    rs.player.shield === 30 && rs.player.shieldMax === 52 && rs.player.dashCdMs === 800 &&
    rs.player.dashCdMaxMs === 2200 && rs.player.invulnMs === 100 && rs.player.fireCdMs === 50 &&
    rs.player.dashCharges === 0 && JSON.stringify(rs.upgrades) === JSON.stringify([1, 0, 2, 1, 0, 1, 1, 2, 0, 1]) &&
    rs.seed === 4242 && rs.runShip === 0 && rs.lastRun.kills === 40 && rs.lastRun.sector === 3 &&
    rs.lastRun.credits === 555 && rs.lastRun.victory === 1 && rs.lastRun.timeMs === 280000n &&
    rs.lastRun.level === 12 && rs.lastRun.bosses === 3)
  // Direct offset checks on the raw bytes.
  const rdv = new DataView(rr.bytes.buffer)
  check('raw offsets: version/mode/sector/ship_class', rdv.getUint32(0, true) === 1 && rdv.getUint32(4, true) === 1 &&
    rdv.getUint32(8, true) === 2 && rdv.getUint32(12, true) === 0)
  check('raw offsets: run_time_ms u64 at 16, sector_time_ms at 24', rdv.getBigUint64(16, true) === 123456n &&
    rdv.getBigUint64(24, true) === 45000n)
  check('raw offsets: reserved 100 is 0', rdv.getUint32(100, true) === 0)
  check('raw offsets: player x/y/hull/hull_max i32', rdv.getInt32(128, true) === 500 * 16 + 8 &&
    rdv.getInt32(132, true) === 300 * 16 + 4 && rdv.getInt32(136, true) === 70 && rdv.getInt32(140, true) === 100)
  check('raw offsets: upgrades at 168 + id*4', rdv.getUint32(168, true) === 1 && rdv.getUint32(168 + 2 * 4, true) === 2 &&
    rdv.getUint32(168 + 7 * 4, true) === 2 && rdv.getUint32(168 + 9 * 4, true) === 1)
  check('raw offsets: offers 208/212/216 zero, boss 220/224 zero, enemies_alive 228 zero', rdv.getUint32(208, true) === 0 &&
    rdv.getUint32(212, true) === 0 && rdv.getUint32(216, true) === 0 && rdv.getUint32(220, true) === 0 &&
    rdv.getUint32(224, true) === 0 && rdv.getUint32(228, true) === 0)
  check('raw offsets: seed 232, run_ship 236, dash_charges 272', rdv.getUint32(232, true) === 4242 &&
    rdv.getUint32(236, true) === 0 && rdv.getUint32(272, true) === 0)
  let zeroTail = true
  for (let off = 276; off < 512; off += 1) if (rr.bytes[off] !== 0) zeroTail = false
  check('raw offsets: 276..511 zero', zeroTail)
  // Load re-anchors: no ticks until the following step. elapsed_ms is ignored.
  const h2 = openHandle()
  check('load with elapsed_ms 999999 still exact', loadBytes(h2, rich, 999999) === 1)
  check('first step after load anchors (clean)', input(h2, 5000, 0) === 0)
  expectSnap('run_time unchanged after anchor', h2, { runTimeMs: 123456n })
  check('next step ticks (+16)', input(h2, 5016, 0) === 1)
  expectSnap('run_time +16 after tick', h2, { runTimeMs: 123472n })
  ex.game_close(h2)

  // Boss-active snapshot round-trips and restores the boss entity.
  const bossBytes = buildRun({
    sector: 2, sectorTimeMs: 85000, flags: 1, bossHp: 1234, bossMaxHp: 3000,
  })
  const hb = openHandle()
  check('boss-active snapshot loads', loadBytes(hb, bossBytes, 0) === 1)
  const br = readRaw(hb)
  check('boss snapshot: flags bit0, boss hp/max preserved', br.snap.flags === 1 && br.snap.boss.hp === 1234 &&
    br.snap.boss.maxHp === 3000 && br.snap.sectorTimeMs === 85000n)
  let diffOffsets = []
  for (let off = 0; off < 512; off += 1) if (br.bytes[off] !== bossBytes[off]) diffOffsets.push(off)
  check('boss snapshot differs only at the enemies_alive byte (228)', JSON.stringify(diffOffsets) === JSON.stringify([228]),
    JSON.stringify(diffOffsets))
  check('restored boss alive count == 1', br.snap.enemiesAlive === 1)
  const bent = readEntities(hb)
  check('restored boss entity: kind 3 subtype 3 hp 1234 max 3000', bent.count === 2 &&
    bent.list[1].kind === 3 && bent.list[1].subtype === 3 && bent.list[1].hp === 1234 && bent.list[1].maxHp === 3000)
  ex.game_close(hb)

  // Title round-trip.
  const titleBytes = buildTitle({})
  const ht = openHandle()
  check('title snapshot loads', loadBytes(ht, titleBytes, 0) === 1)
  check('title round-trip byte-identical', Buffer.compare(Buffer.from(readRaw(ht).bytes), Buffer.from(titleBytes)) === 0)
  ex.game_close(ht)
  ex.game_close(hr)
}

// ===========================================================================
section('snapshot validation rejects (state untouched)')
{
  const base = buildRun({
    sector: 2, sectorTimeMs: 45000, runTimeMs: 123456, kills: 77, level: 6, xp: 20, xpNext: 102,
    metaCredits: 5000, metaRanks: 1 | (2 << 4) | (1 << 8) | (2 << 16) | (1 << 20) | (1 << 24),
    shipsUnlocked: 3, shipSelected: 1, hull: 70, hullMax: 100, shield: 30, shieldMax: 52,
    dashCdMs: 800, dashCdMaxMs: 2200, dashCharges: 0, upgrades: [1, 0, 2, 1, 0, 1, 1, 2, 0, 1],
  })
  const hb = openHandle()
  check('valid base snapshot loads', loadBytes(hb, base, 0) === 1)
  const before = readRaw(hb).bytes

  const rejects = [
    ['version 0', mutate(base, (b, dv) => dv.setUint32(SNAP.version, 0, true))],
    ['version 2', mutate(base, (b, dv) => dv.setUint32(SNAP.version, 2, true))],
    ['mode 5', mutate(base, (b, dv) => dv.setUint32(SNAP.mode, 5, true))],
    ['mode 0xFFFFFFFF', mutate(base, (b, dv) => dv.setUint32(SNAP.mode, 0xffffffff, true))],
    ['sector 0', mutate(base, (b, dv) => dv.setUint32(SNAP.sector, 0, true))],
    ['sector 4', mutate(base, (b, dv) => dv.setUint32(SNAP.sector, 4, true))],
    ['ship_class 3', mutate(base, (b, dv) => dv.setUint32(SNAP.shipClass, 3, true))],
    ['run_ship 3', mutate(base, (b, dv) => dv.setUint32(SNAP.runShip, 3, true))],
    ['ship_selected 3', mutate(base, (b, dv) => dv.setUint32(SNAP.shipSelected, 3, true))],
    ['ship mask bit 3', mutate(base, (b, dv) => dv.setUint32(SNAP.shipsUnlocked, 0xf, true))],
    ['ship mask bit0 clear', mutate(base, (b, dv) => dv.setUint32(SNAP.shipsUnlocked, 2, true))],
    ['ship selected not unlocked', mutate(base, (b, dv) => { dv.setUint32(SNAP.shipsUnlocked, 1, true); dv.setUint32(SNAP.shipSelected, 1, true) })],
    ['upgrade 0 rank 5 (> max 4)', mutate(base, (b, dv) => dv.setUint32(SNAP.upgrades, 5, true))],
    ['upgrade 2 rank 4 (> max 3)', mutate(base, (b, dv) => dv.setUint32(SNAP.upgrades + 8, 4, true))],
    ['upgrade 3 rank 6 (> max 5)', mutate(base, (b, dv) => dv.setUint32(SNAP.upgrades + 12, 6, true))],
    ['upgrade 5 rank 3 (> max 2)', mutate(base, (b, dv) => dv.setUint32(SNAP.upgrades + 20, 3, true))],
    ['upgrade 9 rank 4 (> max 3)', mutate(base, (b, dv) => dv.setUint32(SNAP.upgrades + 36, 4, true))],
    ['meta nibble 0 rank 6', mutate(base, (b, dv) => dv.setUint32(SNAP.metaRanks, 0x0c9db721, true))],
    ['meta nibble 5 rank 4', mutate(base, (b, dv) => dv.setUint32(SNAP.metaRanks, (1 << 24) | (4 << 20) | (2 << 16) | (2 << 4) | 1, true))],
    ['meta nibble 6 rank 5', mutate(base, (b, dv) => dv.setUint32(SNAP.metaRanks, (5 << 24) | (1 << 20) | (2 << 16) | (2 << 4) | 1, true))],
    ['meta top nibble set', mutate(base, (b, dv) => dv.setUint32(SNAP.metaRanks, (1 << 28) | (1 << 24) | (1 << 20) | (2 << 16) | (2 << 4) | 1, true))],
    ['flags bit 1', mutate(base, (b, dv) => dv.setUint32(SNAP.flags, 2, true))],
    ['sector_time past wave (sector 2: 85001)', mutate(base, (b, dv) => dv.setBigUint64(SNAP.sectorTimeMs, 85001n, true))],
    ['hull_max 0 in run', mutate(base, (b, dv) => dv.setInt32(SNAP.hullMax, 0, true))],
    ['hull 0 in run', mutate(base, (b, dv) => dv.setInt32(SNAP.hull, 0, true))],
    ['hull > hull_max', mutate(base, (b, dv) => dv.setInt32(SNAP.hull, 101, true))],
    ['hull negative', mutate(base, (b, dv) => dv.setInt32(SNAP.hull, -1, true))],
    ['shield > shield_max', mutate(base, (b, dv) => dv.setInt32(SNAP.shield, 53, true))],
    ['shield_max negative', mutate(base, (b, dv) => dv.setInt32(SNAP.shieldMax, -1, true))],
    ['level 0', mutate(base, (b, dv) => dv.setUint32(SNAP.level, 0, true))],
    ['xp == xp_next', mutate(base, (b, dv) => dv.setUint32(SNAP.xp, 102, true))],
    ['xp_next 0', mutate(base, (b, dv) => dv.setUint32(SNAP.xpNext, 0, true))],
    ['pending > 0 in run', mutate(base, (b, dv) => dv.setUint32(SNAP.pendingLevels, 1, true))],
    ['offers nonzero in run', mutate(base, (b, dv) => dv.setUint32(SNAP.offers, 1, true))],
    ['boss active with hp 0', mutate(base, (b, dv) => { dv.setUint32(SNAP.flags, 1, true); dv.setUint32(SNAP.bossMaxHp, 1400, true); dv.setUint32(SNAP.bossHp, 0, true) })],
    ['boss active with wrong sector max (1400 in sector 2)', mutate(base, (b, dv) => { dv.setUint32(SNAP.flags, 1, true); dv.setUint32(SNAP.bossMaxHp, 1400, true); dv.setUint32(SNAP.bossHp, 100, true) })],
    ['boss active hp > max', mutate(base, (b, dv) => { dv.setUint32(SNAP.flags, 1, true); dv.setUint32(SNAP.bossMaxHp, 3000, true); dv.setUint32(SNAP.bossHp, 3001, true) })],
    ['boss_hp nonzero without flag', mutate(base, (b, dv) => dv.setUint32(SNAP.bossHp, 5, true))],
    ['boss_max_hp nonzero without flag', mutate(base, (b, dv) => dv.setUint32(SNAP.bossMaxHp, 5, true))],
    ['dash_cd > dash_cd_max', mutate(base, (b, dv) => dv.setUint32(SNAP.dashCdMs, 5000, true))],
    ['dash_cd_max 0 in run', mutate(base, (b, dv) => { dv.setUint32(SNAP.dashCdMaxMs, 0, true); dv.setUint32(SNAP.dashCdMs, 0, true); dv.setUint32(SNAP.dashCharges, 1, true) })],
    ['dash_charges 2', mutate(base, (b, dv) => dv.setUint32(SNAP.dashCharges, 2, true))],
    ['dash_charges inconsistent with dash_cd (1 while 800 ms)', mutate(base, (b, dv) => dv.setUint32(SNAP.dashCharges, 1, true))],
    ['dash_charges inconsistent with dash_cd (0 while ready)', mutate(base, (b, dv) => { dv.setUint32(SNAP.dashCdMs, 0, true); dv.setUint32(SNAP.dashCharges, 0, true) })],
  ]
  for (const [label, bad] of rejects) {
    check(`load ${label} returns 0`, loadBytes(hb, bad, 0) === 0)
  }
  // Level-up specific rejects.
  const lu = buildLevelUp({})
  check('valid level-up loads', loadBytes(hb, lu, 0) === 1)
  const luBefore = readRaw(hb).bytes
  const luRejects = [
    ['mode 2 offers all zero', mutate(lu, (b, dv) => { dv.setUint32(SNAP.offers, 0, true); dv.setUint32(SNAP.offers + 4, 0, true); dv.setUint32(SNAP.offers + 8, 0, true) })],
    ['mode 2 duplicate offers', mutate(lu, (b, dv) => dv.setUint32(SNAP.offers + 4, 1, true))],
    ['mode 2 offer id 11', mutate(lu, (b, dv) => dv.setUint32(SNAP.offers + 8, 11, true))],
    ['mode 2 offer at max rank', mutate(lu, (b, dv) => { dv.setUint32(SNAP.upgrades + 8, 3, true); dv.setUint32(SNAP.offers, 3, true) })],
    ['mode 2 pending 0', mutate(lu, (b, dv) => dv.setUint32(SNAP.pendingLevels, 0, true))],
    ['mode 2 hull 0', mutate(lu, (b, dv) => dv.setInt32(SNAP.hull, 0, true))],
  ]
  for (const [label, bad] of luRejects) {
    check(`load ${label} returns 0`, loadBytes(hb, bad, 0) === 0)
  }
  check('level-up rejects left the frame untouched', Buffer.compare(Buffer.from(readRaw(hb).bytes), Buffer.from(luBefore)) === 0)
  // A single-offer pool is valid.
  const lu1 = buildLevelUp({ offers: [10, 0, 0] })
  check('mode 2 single-offer pool loads', loadBytes(hb, lu1, 0) === 1)
  // All rejected run loads left base untouched (reload base, then re-run rejects on a fresh handle check).
  check('reload base', loadBytes(hb, base, 0) === 1)
  for (const [label, bad] of rejects.slice(0, 12)) {
    loadBytes(hb, bad, 0)
    if (Buffer.compare(Buffer.from(readRaw(hb).bytes), Buffer.from(base)) !== 0) {
      check(`rejected load (${label}) left state untouched`, false)
      break
    }
  }
  check('rejected loads on the base snapshot left it untouched', Buffer.compare(Buffer.from(readRaw(hb).bytes), Buffer.from(base)) === 0)
  // Short / empty / zero buffers.
  for (const len of [0, 1, 40, 96, 127, 200, 511]) {
    new Uint8Array(ex.memory.buffer, tmpPtr, len).fill(0x5a)
    check(`load ${len}-byte buffer returns 0`, (ex.game_load(hb, tmpPtr, len, 0n) >>> 0) === 0)
  }
  const zeros = new Uint8Array(512)
  check('load 512 zero bytes returns 0', loadBytes(hb, zeros, 0) === 0)
  check('load with (null, 0) returns 0 (no trap)', (ex.game_load(hb, 0, 0, 0n) >>> 0) === 0)
  check('base state still untouched after all bad loads', Buffer.compare(Buffer.from(readRaw(hb).bytes), Buffer.from(base)) === 0)
  ex.game_close(hb)
}

// ===========================================================================
section('entities: record sanity, ordering, buffer sizing')
{
  const he = openHandle()
  const t0 = readEntities(he)
  check('title entities: count 1, cap 256, 24 bytes', t0.n === 24 && t0.count === 1 && t0.cap === 256)
  check('title player record: kind 0 subtype 0 flags 0 hp_pct 0 at world centre', t0.list[0].kind === 0 &&
    t0.list[0].subtype === 0 && t0.list[0].flags === 0 && t0.list[0].hpPct === 0 &&
    t0.list[0].x16 === 12800 && t0.list[0].y16 === 7200 && t0.list[0].hp === 0 && t0.list[0].maxHp === 0)
  // Buffer sizing.
  const v = new Uint8Array(64)
  new Uint8Array(ex.memory.buffer, tmpPtr, 64).set(v)
  check('game_entities 7-byte buffer returns 0', (ex.game_entities(he, tmpPtr, 7) >>> 0) === 0)
  check('game_entities 8-byte buffer returns 0 (needs 24)', (ex.game_entities(he, tmpPtr, 8) >>> 0) === 0)
  check('game_entities 23-byte buffer returns 0', (ex.game_entities(he, tmpPtr, 23) >>> 0) === 0)
  check('game_entities 24-byte buffer returns 24', (ex.game_entities(he, tmpPtr, 24) >>> 0) === 24)
  check('game_entities (null, 0) returns 0 (no trap)', (ex.game_entities(he, 0, 0) >>> 0) === 0)

  input(he, 1000, 0)
  step(he, 1000, CMD_START, 0, 101)
  const e1 = readEntities(he)
  check('run start entities: player kind 0 subtype 0, hp_pct 255 (shield full), hp 80/80', e1.count === 1 &&
    e1.list[0].kind === 0 && e1.list[0].subtype === 0 && e1.list[0].hpPct === 255 &&
    e1.list[0].hp === 80 && e1.list[0].maxHp === 80)

  // Drive 1400 steps (22.4 s) with a JS kiting policy reading snapshot + entities.
  let t = 1000
  const seenKinds = new Set()
  const seenSubtypes = new Set()
  for (let s = 0; s < 1400; s += 1) {
    const st = readRaw(he).snap
    if (st.mode !== MODE_RUN) {
      if (st.mode === MODE_LEVEL_UP) {
        step(he, t, CMD_CHOOSE, 0, 0)
        continue
      }
      break
    }
    const en = readEntities(he)
    let aimDx = 0
    let aimDy = 0
    let nearD = Infinity
    let fx = 0
    let fy = 0
    let danger = false
    let px = st.player.x
    let py = st.player.y
    let seenAny = false
    for (const e of en.list) {
      if (e.kind !== 3) continue
      const dx = e.x - px
      const dy = e.y - py
      const d = Math.hypot(dx, dy)
      if (!seenAny || d < nearD) {
        seenAny = true
        nearD = d
        aimDx = Math.round(dx)
        aimDy = Math.round(dy)
      }
      if (d < 230) {
        const w = (230 - d) * 6 / (d + 6)
        fx -= (dx / Math.max(d, 1)) * w * 40
        fy -= (dy / Math.max(d, 1)) * w * 40
      }
      if (d < 95) danger = true
    }
    if (px < 200) fx += (200 - px) * 8
    if (px > 1400) fx -= (px - 1400) * 8
    if (py < 180) fy += (180 - py) * 8
    if (py > 720) fy -= (py - 720) * 8
    let buttons = 0
    if (fx > 10) buttons |= BTN_RIGHT
    if (fx < -10) buttons |= BTN_LEFT
    if (fy > 10) buttons |= BTN_DOWN
    if (fy < -10) buttons |= BTN_UP
    if (danger && st.player.dashCdMs === 0) buttons |= BTN_DASH
    if (buttons === 0 && seenAny) buttons = BTN_LEFT
    t += 16
    input(he, t, buttons, aimDx, aimDy)
  }
  const en = readEntities(he)
  check('entities return value is 8 + count*16', en.n === 8 + en.count * 16 && en.cap === 256)
  check('entity count <= 256', en.count >= 1 && en.count <= MAX_ENTITIES)
  let groups = []
  const groupOf = [0, 2, 3, 1, 4, 5] // kind -> packing group index
  let orderOk = true
  let lastGroup = -1
  let playerRecords = 0
  let boundsOk = true
  let kindsOk = true
  let subtypesOk = true
  let flagsOk = true
  let hpOk = true
  for (let i = 0; i < en.list.length; i += 1) {
    const e = en.list[i]
    if (e.kind > 5) kindsOk = false
    seenKinds.add(e.kind)
    seenSubtypes.add(`${e.kind}:${e.subtype}`)
    const g = groupOf[e.kind] ?? 99
    if (g < lastGroup) orderOk = false
    lastGroup = g
    if (e.x < -80 || e.x > 1680 || e.y < -80 || e.y > 980) boundsOk = false
    if (Math.abs(e.vx16) > 4096 || Math.abs(e.vy16) > 4096) boundsOk = false
    if (e.hpPct < 0 || e.hpPct > 255) flagsOk = false
    if (e.kind === 0) {
      playerRecords += 1
      if (i !== 0 || e.subtype > 2 || (e.flags & 0xfe) !== 0) subtypesOk = false
      if (!(e.hp > 0 && e.hp <= e.maxHp && e.maxHp > 0)) hpOk = false
    } else if (e.kind === 1) {
      if (e.subtype > 2 || e.flags !== 0 || e.hpPct !== 255 || e.hp <= 0) subtypesOk = false
    } else if (e.kind === 2) {
      if (e.subtype > 3 || e.flags !== 0 || e.hpPct !== 255 || e.hp <= 0) subtypesOk = false
    } else if (e.kind === 3) {
      if (e.subtype > 3 || (e.flags & 0xf8) !== 0) subtypesOk = false
      if (!(e.hp > 0 && e.maxHp > 0 && e.hp <= e.maxHp)) hpOk = false
    } else if (e.kind === 4) {
      if (e.subtype > 1 || e.flags !== 0 || e.maxHp <= 0) subtypesOk = false
    } else if (e.kind === 5) {
      if (e.subtype !== 0 || e.flags !== 0) subtypesOk = false
    }
  }
  check('exactly one player record, first in the buffer', playerRecords === 1 && en.list[0].kind === 0)
  check('entity kinds are within 0..5', kindsOk)
  check('packing order player, enemies, player bullets, enemy bullets, orbs, missiles', orderOk)
  check('entity x/y within arena slack and |v| sane', boundsOk)
  check('subtypes/flags within range per kind', subtypesOk)
  check('hp <= maxHp and > 0 for player/enemies', hpOk)
  check('observed player + enemy + player bullet entities', seenKinds.has(0) && seenKinds.has(3) && seenKinds.has(1),
    JSON.stringify([...seenKinds]))
  // Short buffer for the live count returns 0.
  const need = 8 + en.count * 16
  check('game_entities (need-1) returns 0', (ex.game_entities(he, entPtr, need - 1) >>> 0) === 0)
  check('game_entities (need) returns need', (ex.game_entities(he, entPtr, need) >>> 0) === need)
  ex.game_close(he)
}

// ===========================================================================
section('events: drain, sizing, types across a run')
{
  const hev = openHandle()
  check('events (null, 0) returns 0', (ex.game_events(hev, 0, 0) >>> 0) === 0)
  check('events 3-byte buffer returns 0', (ex.game_events(hev, evPtr, 3) >>> 0) === 0)
  let r = drainEvents(hev)
  check('empty queue: 4 bytes, count 0', r.n === 4 && r.count === 0)
  input(hev, 1000, 0)
  check('START seed 101', step(hev, 1000, CMD_START, 0, 101) === 1)
  // 15-byte buffer is too small for 1 event (needs 16) and must not drain.
  check('events 15-byte buffer returns 0 (needs 16)', (ex.game_events(hev, evPtr, 15) >>> 0) === 0)
  r = drainEvents(hev)
  check('RUN_START: type 16, a 0, c seed 101, x16 12800, y16 7200', r.count === 1 && r.list[0].type === EV.RUN_START &&
    r.list[0].a === 0 && r.list[0].c === 101 && r.list[0].x16 === 12800 && r.list[0].y16 === 7200)
  check('reading drained the queue', (() => { const q = drainEvents(hev); return q.n === 4 && q.count === 0 })())

  // Drive up to 6000 steps with a JS kiter until every expected type shows up.
  let t = 1000
  const counts = {}
  const samples = {}
  const bump = (e) => {
    counts[e.type] = (counts[e.type] ?? 0) + 1
    if (!(e.type in samples)) samples[e.type] = e
  }
  for (let s = 0; s < 6000; s += 1) {
    const st = readRaw(hev).snap
    if (st.mode === MODE_DEAD || st.mode === MODE_VICTORY) break
    if (st.mode === MODE_LEVEL_UP) {
      // pick first valid offer
      let slot = 0
      for (let k = 0; k < 3; k += 1) if (st.offers[k] !== null) { slot = k; break }
      step(hev, t, CMD_CHOOSE, slot, 0)
    } else {
      const en = readEntities(hev)
      let aimDx = 0
      let aimDy = 0
      let nearD = Infinity
      let fx = 0
      let fy = 0
      let danger = false
      const px = st.player.x
      const py = st.player.y
      let seenAny = false
      for (const e of en.list) {
        if (e.kind === 3) {
          const dx = e.x - px
          const dy = e.y - py
          const d = Math.hypot(dx, dy)
          if (!seenAny || d < nearD) {
            seenAny = true
            nearD = d
            aimDx = Math.round(dx)
            aimDy = Math.round(dy)
          }
          if (d < 230) {
            const w = (230 - d) * 6 / (d + 6)
            fx -= (dx / Math.max(d, 1)) * w * 40
            fy -= (dy / Math.max(d, 1)) * w * 40
          }
          if (d < 95) danger = true
        }
        if (e.kind === 2) {
          const bx = e.x + (e.vx16 / 16) * 6
          const by = e.y + (e.vy16 / 16) * 6
          const dx = px - bx
          const dy = py - by
          const d = Math.hypot(dx, dy)
          if (d < 130) {
            const w = (130 - d) * 8 / (d + 4)
            fx += (dx / Math.max(d, 1)) * w * 40
            fy += (dy / Math.max(d, 1)) * w * 40
          }
        }
      }
      if (px < 200) fx += (200 - px) * 8
      if (px > 1400) fx -= (px - 1400) * 8
      if (py < 180) fy += (180 - py) * 8
      if (py > 720) fy -= (py - 720) * 8
      let buttons = 0
      if (fx > 10) buttons |= BTN_RIGHT
      if (fx < -10) buttons |= BTN_LEFT
      if (fy > 10) buttons |= BTN_DOWN
      if (fy < -10) buttons |= BTN_UP
      if (danger && st.player.dashCdMs === 0 && st.player.dashCharges === 1) {
        if (buttons === 0 && seenAny) buttons = BTN_LEFT
        buttons |= BTN_DASH
      }
      t += 16
      input(hev, t, buttons, aimDx, aimDy)
    }
    const ev = drainEvents(hev)
    if (ev.count !== r.count + 0 && ev.n !== 4 + ev.count * 12) check('event buffer size matches count', false)
    for (const e of ev.list) bump(e)
    if ((counts[EV.SHOT] ?? 0) > 20 && (counts[EV.KILL] ?? 0) >= 6 && (counts[EV.PICKUP] ?? 0) >= 5 &&
        (counts[EV.LEVEL_UP] ?? 0) >= 1 && (counts[EV.UPGRADE] ?? 0) >= 1 && (counts[EV.DASH] ?? 0) >= 1 &&
        (counts[EV.HIT] ?? 0) >= 5 && (counts[EV.ENEMY_SHOT] ?? 0) >= 1) break
  }
  check('SHOT events appear (type 0, a = weapon 0..3)', (counts[EV.SHOT] ?? 0) > 0 && samples[EV.SHOT].a <= 3)
  check('HIT events appear (type 1, a = 3 enemy, b dmg, c target kind)', (counts[EV.HIT] ?? 0) > 0 &&
    samples[EV.HIT].a === 3 && samples[EV.HIT].b > 0 && samples[EV.HIT].c <= 3)
  check('KILL events appear (type 2, a kind 0..3, b xp, c raw credit)', (counts[EV.KILL] ?? 0) > 0 &&
    samples[EV.KILL].a <= 3 && [3, 6, 16, 70].includes(samples[EV.KILL].b) && [2, 4, 8, 80].includes(samples[EV.KILL].c))
  check('DASH events appear (type 4)', (counts[EV.DASH] ?? 0) >= 1)
  check('PICKUP events appear (type 5, a 0 xp, b amount, c new xp)', (counts[EV.PICKUP] ?? 0) > 0 &&
    samples[EV.PICKUP].a === 0 && samples[EV.PICKUP].b > 0)
  check('LEVEL_UP events appear (type 6, a level >= 2, b pending >= 1)', (counts[EV.LEVEL_UP] ?? 0) >= 1 &&
    samples[EV.LEVEL_UP].a >= 2 && samples[EV.LEVEL_UP].b >= 1)
  check('UPGRADE events appear (type 12, a id, b new rank)', (counts[EV.UPGRADE] ?? 0) >= 1 &&
    samples[EV.UPGRADE].a < 10 && samples[EV.UPGRADE].b >= 1)
  check('ENEMY_SHOT events appear (type 17, a bullet subtype 0..3)', (counts[EV.ENEMY_SHOT] ?? 0) >= 1 &&
    samples[EV.ENEMY_SHOT].a <= 3)
  check('event queue is empty right after a drain', (() => { const q = drainEvents(hev); return q.n === 4 && q.count === 0 })())
  ex.game_close(hev)
}

// ===========================================================================
section('determinism: same seed + script -> identical snapshot and entities')
{
  const script = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
  const h1 = openHandle()
  const h2 = openHandle()
  input(h1, 1000, 0)
  input(h2, 1000, 0)
  step(h1, 1000, CMD_START, 0, 4242)
  step(h2, 1000, CMD_START, 0, 4242)
  drainEvents(h1)
  drainEvents(h2)
  let t = 1000
  let offMid1 = null
  let offMid2 = null
  let sameFlags = true
  for (let i = 0; i < 2500; i += 1) {
    const btn = script[i % script.length] & 15
    const dx = ((i * 37) % 201) - 100
    const dy = ((i * 53) % 201) - 100
    t += 16
    const f1 = input(h1, t, btn, dx, dy)
    const f2 = input(h2, t, btn, dx, dy)
    if (f1 !== f2) sameFlags = false
    // Keep both in sync through level-ups.
    const s1 = readRaw(h1).snap
    if (s1.mode === MODE_LEVEL_UP) {
      const c1 = step(h1, t, CMD_CHOOSE, i % 3, 0)
      const c2 = step(h2, t, CMD_CHOOSE, i % 3, 0)
      if (c1 !== c2) sameFlags = false
    }
    if (i === 1200) {
      offMid1 = readRaw(h1).bytes
      offMid2 = readRaw(h2).bytes
    }
  }
  const r1 = readRaw(h1).bytes
  const r2 = readRaw(h2).bytes
  check('dirty flags identical for every step', sameFlags)
  check('mid-run snapshots identical', offMid1 !== null && Buffer.compare(Buffer.from(offMid1), Buffer.from(offMid2)) === 0)
  check('end snapshots identical (2500-step script)', Buffer.compare(Buffer.from(r1), Buffer.from(r2)) === 0)
  const n1 = ex.game_entities(h1, entPtr, ENT_BYTES) >>> 0
  const ent1 = new Uint8Array(ex.memory.buffer, entPtr, n1).slice()
  const n2 = ex.game_entities(h2, entPtr, ENT_BYTES) >>> 0
  const ent2 = new Uint8Array(ex.memory.buffer, entPtr, n2).slice()
  check('entity buffers identical', n1 === n2 && Buffer.compare(Buffer.from(ent1), Buffer.from(ent2)) === 0)
  check('same-seed state actually progressed (ticks ran)', readRaw(h1).snap.runTimeMs > 0n)
  // Replay on a fresh handle reproduces the same bytes.
  const h3 = openHandle()
  input(h3, 1000, 0)
  step(h3, 1000, CMD_START, 0, 4242)
  let t3 = 1000
  for (let i = 0; i < 2500; i += 1) {
    const btn = script[i % script.length] & 15
    const dx = ((i * 37) % 201) - 100
    const dy = ((i * 53) % 201) - 100
    t3 += 16
    input(h3, t3, btn, dx, dy)
    const s3 = readRaw(h3).snap
    if (s3.mode === MODE_LEVEL_UP) step(h3, t3, CMD_CHOOSE, i % 3, 0)
  }
  check('fresh handle replay reproduces the exact snapshot bytes', Buffer.compare(Buffer.from(readRaw(h3).bytes), Buffer.from(r1)) === 0)
  // Different seed produces a different snapshot (seed field + divergence).
  const h4 = openHandle()
  input(h4, 1000, 0)
  step(h4, 1000, CMD_START, 0, 4243)
  let t4 = 1000
  for (let i = 0; i < 600; i += 1) {
    const btn = script[i % script.length] & 15
    const dx = ((i * 37) % 201) - 100
    const dy = ((i * 53) % 201) - 100
    t4 += 16
    input(h4, t4, btn, dx, dy)
    if (readRaw(h4).snap.mode === MODE_LEVEL_UP) step(h4, t4, CMD_CHOOSE, 0, 0)
  }
  const r4 = readRaw(h4).bytes
  check('different seed: seed field differs (4243)', readRaw(h4).snap.seed === 4243)
  let sameAsOther = true
  for (let off = 0; off < 512; off += 1) if (off !== SNAP.seed && off !== SNAP.seed + 1 && r4[off] !== r1[off]) sameAsOther = false
  check('different seed diverges in simulation state', !sameAsOther)
  ex.game_close(h1)
  ex.game_close(h2)
  ex.game_close(h3)
  ex.game_close(h4)
}

// ===========================================================================
section('meta purchase / credits / ship unlock flow')
{
  const m0 = buildTitle({ metaCredits: 1000 })
  const hm = openHandle()
  check('title snapshot with 1000 credits loads', loadBytes(hm, m0, 0) === 1)
  drainEvents(hm)
  check('BUY_META 0 returns dirty', step(hm, 1000, CMD_BUY_META, 0, 0) === 1)
  expectSnap('Reinforced Frame rank 1: 1000-40 = 960', hm, { meta: { credits: 960n, ranks: 1 } })
  evs = drainEvents(hm)
  check('BUY_META event: type 14, a=0, b=new rank 1, c=cost 40', evs.count === 1 &&
    evs.list[0].type === EV.BUY_META && evs.list[0].a === 0 && evs.list[0].b === 1 && evs.list[0].c === 40)
  for (let r = 1; r < 5; r += 1) {
    check(`BUY_META 0 rank ${r + 1} dirty`, step(hm, 1000, CMD_BUY_META, 0, 0) === 1)
  }
  expectSnap('Reinforced Frame rank 5: 400 credits left, nibble 0 = 5', hm, { meta: { credits: 400n, ranks: 5 } })
  check('BUY_META 0 at max rank is clean', step(hm, 1000, CMD_BUY_META, 0, 0) === 0)
  expectSnap('credits unchanged at max rank', hm, { meta: { credits: 400n } })
  check('BUY_META 7 / 99 clean', step(hm, 1000, CMD_BUY_META, 7, 0) === 0 && step(hm, 1000, CMD_BUY_META, 99, 0) === 0)
  // Reroll Module (id 5): 50, 100, 170 (max 3).
  check('BUY_META 5 rank 1 (50)', step(hm, 1000, CMD_BUY_META, 5, 0) === 1)
  check('BUY_META 5 rank 2 (100)', step(hm, 1000, CMD_BUY_META, 5, 0) === 1)
  check('BUY_META 5 rank 3 (170)', step(hm, 1000, CMD_BUY_META, 5, 0) === 1)
  expectSnap('Reroll Module rank 3: 400-320 = 80 credits', hm, { meta: { credits: 80n, ranks: 5 | (3 << 20) } })
  check('BUY_META 5 at max rank is clean', step(hm, 1000, CMD_BUY_META, 5, 0) === 0)
  // Head Start (id 6): 40, 80, 140, 200 -> only 80 credits: rank 1 (40) then rank 2 (80) unaffordable at 40.
  check('BUY_META 6 rank 1 (40)', step(hm, 1000, CMD_BUY_META, 6, 0) === 1)
  expectSnap('Head Start rank 1: 40 credits left', hm, { meta: { credits: 40n } })
  check('BUY_META 6 rank 2 costs 80 -> unaffordable, clean', step(hm, 1000, CMD_BUY_META, 6, 0) === 0)
  expectSnap('credits unchanged 40', hm, { meta: { credits: 40n } })
  // Ship unlock via SELECT_SHIP: Juggernaut costs 250 (only 40 credits left -> refused).
  check('SELECT_SHIP 1 unaffordable (250 > 40) is clean', step(hm, 1000, CMD_SELECT_SHIP, 1, 0) === 0)
  expectSnap('mask/selection unchanged', hm, { meta: { shipsUnlockedRaw: 1, shipSelected: 0, credits: 40n } })
  // Top up to 400 credits in the snapshot, load, unlock Juggernaut.
  const m1 = buildTitle({
    metaCredits: 400, metaRanks: 5 | (3 << 20) | (1 << 24),
  })
  check('snapshot with 400 credits loads', loadBytes(hm, m1, 0) === 1)
  check('SELECT_SHIP 1 unlocks + selects (250)', step(hm, 1000, CMD_SELECT_SHIP, 1, 0) === 1)
  expectSnap('Juggernaut unlocked: 150 credits, mask 3, selected 1', hm, {
    meta: { credits: 150n, shipsUnlockedRaw: 3, shipSelected: 1 },
  })
  evs = drainEvents(hm)
  check('SHIP_SELECT event: type 15, a=1', evs.list.some((e) => e.type === EV.SHIP_SELECT && e.a === 1))
  check('SELECT_SHIP 1 again is clean', step(hm, 1000, CMD_SELECT_SHIP, 1, 0) === 0)
  check('SELECT_SHIP 2 unaffordable (600 > 150) is clean', step(hm, 1000, CMD_SELECT_SHIP, 2, 0) === 0)
  expectSnap('Phantom stays locked', hm, { meta: { credits: 150n, shipsUnlockedRaw: 3, shipSelected: 1 } })
  check('SELECT_SHIP 0 selects Interceptor', step(hm, 1000, CMD_SELECT_SHIP, 0, 0) === 1)
  check('SELECT_SHIP 0 again is clean', step(hm, 1000, CMD_SELECT_SHIP, 0, 0) === 0)
  // Give 600 credits, unlock Phantom, START with it: meta frame rank 5 -> +50 hull.
  const m2 = mutate(m1, (b, dv) => {
    dv.setUint32(SNAP.metaCredits, 600, true)
    dv.setUint32(SNAP.metaCredits + 4, 0, true)
    dv.setUint32(SNAP.shipsUnlocked, 3, true)
    dv.setUint32(SNAP.shipSelected, 0, true)
  })
  check('snapshot with 600 credits loads', loadBytes(hm, m2, 0) === 1)
  check('SELECT_SHIP 2 unlocks + selects Phantom (600)', step(hm, 1000, CMD_SELECT_SHIP, 2, 0) === 1)
  expectSnap('Phantom unlocked: 0 credits, mask 7, selected 2', hm, {
    meta: { credits: 0n, shipsUnlockedRaw: 7, shipSelected: 2 },
  })
  check('START Phantom seed 0', step(hm, 1000, CMD_START, 2, 0) === 1)
  expectSnap('Phantom run: hull 65+50=115, shield 35, dash cd 1430, default seed', hm, {
    mode: MODE_RUN, shipClass: 2, runShip: 2, seed: DEFAULT_SEED,
    player: { hull: 115, hullMax: 115, shield: 35, shieldMax: 35, dashCdMaxMs: 1430, dashCharges: 1 },
    rerolls: 4, meta: { shipsUnlockedRaw: 7, shipSelected: 2 },
  })
  check('START with locked/unknown ship during run is clean', step(hm, 1000, CMD_START, 3, 0) === 0)
  check('ABANDON', step(hm, 1000, CMD_ABANDON, 0, 0) === 1)
  check('DISMISS', step(hm, 1000, CMD_DISMISS, 0, 0) === 1)
  check('START Juggernaut seed 9', step(hm, 1000, CMD_START, 1, 9) === 1)
  expectSnap('Juggernaut run: hull 130+50=180, shield 60, seed 9', hm, {
    mode: MODE_RUN, shipClass: 1, runShip: 1, seed: 9,
    player: { hull: 180, hullMax: 180, shield: 60, shieldMax: 60, dashCdMaxMs: 2200 },
  })
  // Reroll Module rank 3 grants 4 starting rerolls on the next run.
  check('ABANDON 2', step(hm, 1000, CMD_ABANDON, 0, 0) === 1)
  check('DISMISS 2', step(hm, 1000, CMD_DISMISS, 0, 0) === 1)
  check('START Interceptor seed 0 (rerolls from Reroll Module rank 3)', step(hm, 1000, CMD_START, 0, 0) === 1)
  expectSnap('Interceptor run: base hull + meta frame 5 (+50), 4 rerolls', hm, {
    mode: MODE_RUN, shipClass: 0, runShip: 0, rerolls: 4,
    player: { hull: 130, hullMax: 130, shield: 40, shieldMax: 40, dashCdMaxMs: 2200 },
  })
  ex.game_close(hm)
}

// ===========================================================================
section('invalid handles and closed handles (non-trapping)')
for (const bad of [0n, 1n, 0xdeadbeefn, (1n << 63n) + 7n]) {
  const tag = `bad handle ${bad}`
  check(`${tag}: step returns 0`, step(bad, 1000, CMD_START, 0, 0) === 0)
  check(`${tag}: read returns 0`, (ex.game_read(bad, snapPtr, SNAPSHOT_BYTES) >>> 0) === 0)
  const v = buildTitle({})
  check(`${tag}: load returns 0`, loadBytes(bad, v, 0) === 0)
  check(`${tag}: entities returns 0`, (ex.game_entities(bad, entPtr, ENT_BYTES) >>> 0) === 0)
  check(`${tag}: events returns 0`, (ex.game_events(bad, evPtr, EV_BYTES) >>> 0) === 0)
  check(`${tag}: close returns 0`, (ex.game_close(bad) >>> 0) === 0)
}

section('close / double close')
check('game_close(valid) returns 1', (ex.game_close(h) >>> 0) === 1)
check('closed handle: step returns 0', step(h, 9000, CMD_INPUT, 0, 0) === 0)
check('closed handle: read returns 0', (ex.game_read(h, snapPtr, SNAPSHOT_BYTES) >>> 0) === 0)
check('closed handle: load returns 0', loadBytes(h, buildTitle({}), 0) === 0)
check('closed handle: entities returns 0', (ex.game_entities(h, entPtr, ENT_BYTES) >>> 0) === 0)
check('closed handle: events returns 0', (ex.game_events(h, evPtr, EV_BYTES) >>> 0) === 0)
check('closed handle: double close returns 0', (ex.game_close(h) >>> 0) === 0)

ex.blood_free(metaPtr, META_BYTES)
ex.blood_free(snapPtr, SNAPSHOT_BYTES)
ex.blood_free(entPtr, ENT_BYTES)
ex.blood_free(evPtr, EV_BYTES)
ex.blood_free(tmpPtr, 4096)

section('result')
console.log(`wasm: ${bytes.length} bytes, sha256 ${sha256}`)
if (failures > 0) {
  console.error(`${failures} of ${checks} check(s) failed`)
  process.exit(1)
}
console.log(`all ${checks} wasm checks passed`)
