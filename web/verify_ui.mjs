// Real-browser verification of the VoidLance front end (Lane D wiring).
//
// Serves ./web over HTTP with `python3 -m http.server`, drives headless
// Chromium through the cached Playwright install (same loader/server approach
// as BannerAndBlade/web/verify_ui.mjs) and checks the whole loop against the
// wasm adapter the page loads today (wasm_adapter.js → snapshot v1 / meta v1):
//   boot → title DOM (ships, meta shop, record) → audio (unlock, 18 hooks,
//   throttle, mute, persistence) → start run via UI → HUD ↔ snapshot → WASD /
//   arrows movement → Space dash + cooldown → mouse aim + auto-fire → kills /
//   credits → pause freeze (P / Esc / button) → abandon → dead summary →
//   retry → title → meta purchase + ship select/unlock through the title UI →
//   reload persistence → ?dev=levelup (cards, click, keyboard, reroll) →
//   ?dev=title|combat|boss|dead|victory → save envelope / reload restore /
//   low-hull state classes / bad envelopes → wasm failure message → mobile
//   390×844 compact → reduced motion → screenshots.
// The save payload is a real 512-byte snapshot v1 in a { b64 } envelope (the
// wasm adapter's own save format); crafted fixtures are patched real saves.
//
// Run: node verify_ui.mjs

import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const webDir = here
const SHOTS = join(here, 'screenshots')
const STORAGE_KEY = 'voidlance.save.v1'
const AUDIO_KEY = 'voidlance.audio.v1'
const ORIGIN_RE = /^http:\/\/127\.0\.0\.1:\d+\//

const HOOKS = [
  'shoot', 'enemyShot', 'hit', 'kill', 'playerHit', 'shieldBreak', 'dash',
  'pickup', 'levelUp', 'bossSpawn', 'bossDown', 'victory', 'death',
  'upgrade', 'reroll', 'buy', 'shipSelect', 'click'
]

let failures = 0
let total = 0
function check(label, cond, detail = '') {
  total += 1
  if (cond) console.log(`ok   ${label}${detail ? ' — ' + detail : ''}`)
  else {
    failures += 1
    console.error(`FAIL ${label}${detail ? ' — ' + detail : ''}`)
  }
}
function section(title) { console.log(`\n== ${title}`) }
const show = (v) => (typeof v === 'string' ? v : JSON.stringify(v))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
const near = (a, b, tol) => Math.abs(a - b) <= tol
const commas = (n) => Number(n).toLocaleString('en-US')
function clockFmt(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  const m = Math.floor(s / 60)
  const r = s % 60
  return m + ':' + (r < 10 ? '0' : '') + r
}
const pctOf = (frac) => (Math.round(clamp(Number(frac) || 0, 0, 1) * 1000) / 10) + '%'
// UI-CONTRACT §6.4 hull tiers: TIER_RANKS [2,5,9,13] over the sum of upgrade ranks.
const tierOfSum = (sum) => (sum >= 13 ? 5 : sum >= 9 ? 4 : sum >= 5 ? 3 : sum >= 2 ? 2 : 1)

// Pick a Playwright install whose pinned Chromium revision is cached locally.
function loadPlaywright() {
  const req = createRequire(import.meta.url)
  const candidates = []
  if (process.env.PLAYWRIGHT_MODULE) candidates.push(process.env.PLAYWRIGHT_MODULE)
  candidates.push('playwright')
  const npx = join(homedir(), '.npm', '_npx')
  if (existsSync(npx)) for (const entry of readdirSync(npx)) candidates.push(join(npx, entry, 'node_modules', 'playwright'))
  const cache = join(homedir(), '.cache', 'ms-playwright')
  const cached = existsSync(cache)
    ? new Set(readdirSync(cache).map((n) => /^chromium-(\d+)$/.exec(n)?.[1]).filter(Boolean))
    : new Set()
  let fallback = null
  for (const c of candidates) {
    let pw
    try { pw = req(c) } catch { continue }
    if (!pw?.chromium) continue
    let revision = null
    try {
      const browsers = JSON.parse(readFileSync(join(c, '..', 'playwright-core', 'browsers.json'), 'utf8'))
      revision = browsers.browsers.find((b) => b.name === 'chromium')?.revision ?? null
    } catch {}
    if (revision && cached.has(String(revision))) {
      console.log(`playwright: ${c} (chromium revision ${revision})`)
      return pw
    }
    fallback ??= pw
  }
  if (fallback) { console.log('playwright: using fallback install (revision match not confirmed)'); return fallback }
  throw new Error('Playwright not found; install it or set PLAYWRIGHT_MODULE')
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
  })
}

async function waitForHttp(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return res
      lastErr = new Error(`HTTP ${res.status}`)
    } catch (err) { lastErr = err }
    await sleep(100)
  }
  throw new Error(`server did not answer ${url}: ${lastErr}`)
}

const { chromium } = loadPlaywright()
mkdirSync(SHOTS, { recursive: true })

// ── snapshot fixtures (512-byte snapshot v1) ────────────────────────────────
const SNAP_BYTES = 512
function decodeSnapshot(b64) {
  const buf = Buffer.from(b64, 'base64')
  if (buf.length !== SNAP_BYTES) return null
  const u32 = (at) => buf.readUInt32LE(at)
  const i32 = (at) => buf.readInt32LE(at)
  const u64 = (at) => Number(buf.readBigUInt64LE(at))
  const rankBits = u32(72)
  return {
    bytes: buf,
    version: u32(0), mode: u32(4), sector: u32(8), shipClass: u32(12), runTimeMs: u64(16), sectorTimeMs: u64(24),
    kills: u32(32), level: u32(36), xp: u32(40), xpNext: u32(44), creditsEarned: u32(48), pendingLevels: u32(52), rerolls: u32(56), flags: u32(60),
    metaCredits: u64(64), ranks: [0, 1, 2, 3, 4, 5, 6].map((i) => (rankBits >>> (i * 4)) & 0xf), unlockMask: u32(76),
    shipSelected: u32(80), runs: u32(84), wins: u32(88), bestSector: u32(92), metaBosses: u32(96),
    bestTimeMs: u64(104), totalKills: u64(112), lifetimeCredits: u64(120),
    px: i32(128), py: i32(132), hull: i32(136), hullMax: i32(140), shield: i32(144), shieldMax: i32(148),
    upgrades: Array.from({ length: 10 }, (_, i) => u32(168 + i * 4)),
    offers: [u32(208), u32(212), u32(216)],
    bossHp: u32(220), bossMaxHp: u32(224), seed: u32(232), runShip: u32(236),
    lastKills: u32(240), lastSector: u32(244), lastCredits: u32(248), lastVictory: u32(252),
    lastTimeMs: u64(256), lastLevel: u32(264), lastBosses: u32(268)
  }
}
// Patches a real saved snapshot (so every invariant field stays valid).
function patchSnapshot(b64, patch) {
  const buf = Buffer.from(b64, 'base64')
  if (buf.length !== SNAP_BYTES) throw new Error('bad base snapshot')
  if (patch.credits !== undefined) buf.writeBigUInt64LE(BigInt(patch.credits), 64)
  if (patch.ranks) {
    let bits = 0
    patch.ranks.forEach((r, i) => { bits |= (r & 0xf) << (i * 4) })
    buf.writeUInt32LE(bits >>> 0, 72)
  }
  if (patch.mask !== undefined) buf.writeUInt32LE(patch.mask >>> 0, 76)
  if (patch.selected !== undefined) buf.writeUInt32LE(patch.selected >>> 0, 80)
  if (patch.runs !== undefined) buf.writeUInt32LE(patch.runs >>> 0, 84)
  if (patch.hull !== undefined) buf.writeInt32LE(patch.hull, 136)
  if (patch.shield !== undefined) buf.writeInt32LE(patch.shield, 144)
  return buf.toString('base64')
}

// ── page helpers ────────────────────────────────────────────────────────────
// Paths of the unlicensed kit that was removed (Mega projectile pack missiles,
// shootzy misc, Stars/StarsColored, the old shipz hulls). The page must never
// request them again; checkClean() fails if any request matches.
const LEGACY_ASSET_RE = /\/assets\/(missiles|misc)\/|stars_bg\.png|ship_small_body|ship_small_b_body|ship_medium_body|ship_large_body|ship_gun_|ship_big_gun|missile_(green|red|yellow)_|shootzy_/
const legacyRequests = (diag) => diag.requests.filter((u) => LEGACY_ASSET_RE.test(u))

function attachDiagnostics(page, bag) {
  page.setDefaultTimeout(12000)
  page.on('console', (msg) => { if (msg.type() === 'error') bag.consoleErrors.push(msg.text()) })
  page.on('pageerror', (err) => bag.pageErrors.push(String(err)))
  page.on('response', (res) => { if (res.status() >= 400) bag.badResponses.push(`${res.status()} ${res.url()}`) })
  page.on('requestfailed', (req) => bag.badResponses.push(`FAILED ${req.url()} ${req.failure()?.errorText ?? ''}`))
  page.on('request', (req) => {
    bag.requests.push(req.url())
    if (!ORIGIN_RE.test(req.url()) && !req.url().startsWith('data:')) bag.external.push(req.url())
  })
}

function checkClean(label, diag) {
  const legacy = legacyRequests(diag)
  const clean = diag.consoleErrors.length === 0 && diag.pageErrors.length === 0 && diag.badResponses.length === 0 && diag.external.length === 0 && legacy.length === 0
  const detail = clean ? '' : show({
    console: diag.consoleErrors.slice(0, 2), page: diag.pageErrors.slice(0, 2),
    badResponses: diag.badResponses.slice(0, 2), external: diag.external.slice(0, 2), legacyAssets: legacy.slice(0, 3)
  })
  check(`${label}: clean (no console/page errors, failed/4xx, external requests or removed-asset fetches)`, clean, detail)
}

let baseUrl = ''
let browser = null
let r = null

// Same-origin plain document used to seed localStorage without the game
// page's own pagehide/autosave handlers overwriting the fixture.
async function seedInto(page, raw) {
  await page.goto(`${baseUrl}/fonts/elv-pixels-LICENSE.txt`, { waitUntil: 'load' })
  if (raw === null) await page.evaluate((k) => localStorage.removeItem(k), STORAGE_KEY)
  else await page.evaluate(([k, v]) => localStorage.setItem(k, v), [STORAGE_KEY, raw])
  await page.goto(`${baseUrl}/index.html`, { waitUntil: 'load' })
  await waitReady(page)
}

async function waitAssets(page, timeout = 7000) {
  try {
    await waitFor(page, (vl) => {
      const a = vl.sceneInfo().assets
      const keys = Object.keys(a)
      return keys.length > 0 && keys.every((k) => a[k] === 'ok')
    }, timeout, 'assets loaded')
    return true
  } catch (err) { return false }
}

async function getPage(context) {
  const page = await context.newPage()
  const diag = { consoleErrors: [], pageErrors: [], badResponses: [], external: [], requests: [] }
  attachDiagnostics(page, diag)
  return { page, diag }
}

async function openPage(opts = {}) {
  const context = await browser.newContext({
    viewport: opts.viewport || { width: 1280, height: 720 },
    deviceScaleFactor: opts.dpr || 1,
    hasTouch: !!opts.touch,
    isMobile: !!opts.touch,
    reducedMotion: opts.reducedMotion || 'no-preference'
  })
  const { page, diag } = await getPage(context)
  await page.goto(`${baseUrl}/index.html${opts.query || ''}`, { waitUntil: 'load' })
  await waitReady(page)
  if (opts.settle) await sleep(opts.settle)
  return { context, page, diag }
}

async function waitReady(page) {
  await page.waitForFunction(() => window.__voidlance && (window.__voidlance.ready() || window.__voidlance.error()), null, { timeout: 20000 })
  const err = await page.evaluate(() => window.__voidlance.error())
  if (err) throw new Error('page reported error: ' + err)
}

const snapOf = (page) => page.evaluate(() => window.__voidlance.adapter.read())
const both = (page) => page.evaluate(() => ({ s: window.__voidlance.getState(), d: window.__voidlance.dom(), r: window.__voidlance.adapter.read() }))
const domOf = (page) => page.evaluate(() => window.__voidlance.dom())
const sceneOf = (page) => page.evaluate(() => window.__voidlance.sceneInfo())
const rectsOf = (page) => page.evaluate(() => window.__voidlance.rects())
const audioStateOf = (page) => page.evaluate(() => window.__voidlance.audioState())
const audioEventsOf = (page) => page.evaluate(() => window.__voidlance.audioEvents())
const envelopeOf = (page) => page.evaluate((k) => { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch { return null } }, STORAGE_KEY)

function canvasStats(page) {
  return page.evaluate(() => {
    const c = document.getElementById('game-canvas')
    const g = c.getContext('2d')
    const d = g.getImageData(0, 0, c.width, c.height).data
    let nonblank = 0, cyan = 0, ember = 0, bright = 0
    let h = 2166136261 >>> 0
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], gg = d[i + 1], b = d[i + 2]
      if (r + gg + b > 40) nonblank++
      if (gg > 120 && b > 110 && r < 0.75 * gg) cyan++
      if (r > 150 && gg < 0.72 * r && b < 0.6 * r) ember++
      if (r + gg + b > 420) bright++
    }
    for (let i = 0; i < d.length; i += 64) {
      h ^= d[i]; h = Math.imul(h, 16777619) >>> 0
      h ^= d[i + 1]; h = Math.imul(h, 16777619) >>> 0
      h ^= d[i + 2]; h = Math.imul(h, 16777619) >>> 0
    }
    return { hash: h >>> 0, nonblank, cyan, ember, bright, w: c.width, h: c.height }
  })
}

async function waitFor(page, fn, timeout = 8000, tag = '', arg = undefined) {
  const start = Date.now()
  const src = `(${fn.toString()})`
  try {
    await page.waitForFunction(({ s, a }) => {
      const vl = window.__voidlance
      // eslint-disable-next-line no-new-func
      return !!new Function('vl', 'arg', 'return (' + s + ')(vl, arg)')(vl, a)
    }, { s: src, a: arg === undefined ? null : arg }, { timeout, polling: 25 })
  } catch (err) {
    throw new Error(`waitFor timed out${tag ? ' (' + tag + ')' : ''}: ${fn.toString().slice(0, 120)}`)
  }
  return Date.now() - start
}

async function shot(page, name) {
  const file = join(SHOTS, name)
  await page.screenshot({ path: file })
  console.log(`screenshot: ${file}`)
  return file
}

// Move the mouse so the player's auto-fire points at the nearest enemy.
async function aimNearest(page) {
  const pt = await page.evaluate(() => {
    const A = window.VoidLanceAdapter
    const st = A.read()
    if (!st || st.mode !== 1) return null
    const ents = A.entities()
    let best = null, bd = Infinity
    for (const e of ents.list) {
      if (e.kind !== 3) continue
      const dx = e.x - st.player.x, dy = e.y - st.player.y
      const d = dx * dx + dy * dy
      if (d < bd) { bd = d; best = e }
    }
    const r = document.getElementById('game-canvas').getBoundingClientRect()
    if (!best) return null
    const camX = Math.min(320, Math.max(0, st.player.x - 640))
    const camY = Math.min(180, Math.max(0, st.player.y - 360))
    let sx = best.x - camX, sy = best.y - camY
    sx = Math.min(1276, Math.max(4, sx))
    sy = Math.min(716, Math.max(4, sy))
    return { x: r.left + sx * r.width / 1280, y: r.top + sy * r.height / 720, dist: Math.sqrt(bd) }
  })
  if (pt) await page.mouse.move(pt.x, pt.y)
  return pt
}

// Wait until a player bullet (kind 1) is flying with vx > 1 (sign +1) or
// vx < -1 (sign -1); settles a level-up overlay if one opens meanwhile.
async function waitBulletVx(page, sign, timeoutMs = 3000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const r = await page.evaluate((sg) => {
      const st = window.VoidLanceAdapter.read()
      if (!st) return { mode: -1 }
      if (st.mode !== 1) return { mode: st.mode }
      const es = window.VoidLanceAdapter.entities().list
      return { mode: 1, hit: es.some((e) => e.kind === 1 && (sg > 0 ? e.vx > 1 : e.vx < -1)) }
    }, sign)
    if (r.hit) return Date.now() - t0
    if (r.mode === 2) { await page.keyboard.press('1'); await sleep(90) }
    else await sleep(40)
  }
  return -1
}

// Wait until the dash is off cooldown in a live run (settles level-ups).
async function waitDashReady(page, timeoutMs = 4500) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const r = await page.evaluate(() => {
      const st = window.VoidLanceAdapter.read()
      return { mode: st ? st.mode : -1, cd: st ? st.player.dashCdMs : -1 }
    })
    if (r.mode === 2) { await page.keyboard.press('1'); await sleep(100) }
    else if (r.mode === 1 && r.cd === 0) return Date.now() - t0
    else if (r.mode !== 1) return -1
    else await sleep(40)
  }
  return -1
}

// ── §6.6 reticle helpers (UI-CONTRACT: Reticle & aim cue) ────────────────────
const reticleOf = (page) => page.evaluate(() => window.VoidLanceScene.info().reticle)

// Move the pointer to logical canvas coords (1280×720), through the canvas rect
// (so it follows the stage scale).
async function moveCanvas(page, lx, ly) {
  const pt = await page.evaluate(([x, y]) => {
    const r = document.getElementById('game-canvas').getBoundingClientRect()
    return { x: r.left + x * r.width / 1280, y: r.top + y * r.height / 720 }
  }, [lx, ly])
  await page.mouse.move(pt.x, pt.y)
  return pt
}

// Pick a logical canvas point in the clear band (below the HUD row, above the
// key strip / sound button) that is well outside every enemy lock radius
// (24 / 28 / 38 / 62 px).
async function emptyCanvasPoint(page) {
  return page.evaluate(() => {
    const st = window.VoidLanceAdapter.read()
    if (!st || st.mode !== 1) return { x: 640, y: 420 }
    const camX = Math.min(320, Math.max(0, st.player.x - 640))
    const camY = Math.min(180, Math.max(0, st.player.y - 360))
    const ens = []
    for (const e of window.VoidLanceAdapter.entities().list) if (e.kind === 3) ens.push({ x: e.x - camX, y: e.y - camY })
    let best = null, bs = -1e9
    for (let y = 120; y <= 636; y += 36) {
      for (let x = 64; x <= 1216; x += 36) {
        let m = 1e9
        for (const e of ens) m = Math.min(m, Math.hypot(e.x - x, e.y - y))
        if (m < 90) continue
        const score = Math.min(m, 220) - 0.04 * Math.hypot(x - 640, y - 400)
        if (score > bs) { bs = score; best = { x, y } }
      }
    }
    return best || { x: 640, y: 420 }
  })
}

// Follow a live enemy with the pointer until the reticle lock engages on it:
// target true, lock > 0.8, lockKind = the kind of an enemy that is really
// inside its lock radius of the pointer's world position. Settles level-up
// overlays (mode 2 hides the reticle) and retries because enemies move.
async function hoverEnemy(page, timeoutMs = 6000) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < timeoutMs) {
    const probe = await page.evaluate(() => {
      const st = window.VoidLanceAdapter.read()
      if (!st) return { mode: -1 }
      if (st.mode !== 1) return { mode: st.mode }
      const camX = Math.min(320, Math.max(0, st.player.x - 640))
      const camY = Math.min(180, Math.max(0, st.player.y - 360))
      let best = null, bd = Infinity
      for (const e of window.VoidLanceAdapter.entities().list) {
        if (e.kind !== 3) continue
        const sx = e.x - camX, sy = e.y - camY
        if (sx < 30 || sx > 1250 || sy < 100 || sy > 640) continue // on-screen, clear of the HUD DOM
        const d = (sx - 640) ** 2 + (sy - 360) ** 2
        if (d < bd) { bd = d; best = { x: sx, y: sy, subtype: e.subtype } }
      }
      const r = document.getElementById('game-canvas').getBoundingClientRect()
      return { mode: 1, best, rect: { l: r.left, t: r.top, w: r.width, h: r.height } }
    })
    if (probe.mode === 2) { await page.keyboard.press('1'); await sleep(110); continue }
    if (probe.mode !== 1) return { ok: false, mode: probe.mode }
    if (!probe.best) { await sleep(60); continue }
    await page.mouse.move(probe.rect.l + probe.best.x * probe.rect.w / 1280, probe.rect.t + probe.best.y * probe.rect.h / 720)
    await sleep(35)
    const conf = await page.evaluate(([sx, sy]) => {
      const st = window.VoidLanceAdapter.read()
      if (!st || st.mode !== 1) return { mode: st ? st.mode : -1 }
      const i = window.VoidLanceScene.info().reticle
      const camX = Math.min(320, Math.max(0, st.player.x - 640))
      const camY = Math.min(180, Math.max(0, st.player.y - 360))
      const wx = sx + camX, wy = sy + camY
      const R = [24, 28, 38, 62]
      let match = -1, kind = -1
      for (const e of window.VoidLanceAdapter.entities().list) {
        if (e.kind !== 3) continue
        const k = Math.max(0, Math.min(3, e.subtype | 0))
        const dx = e.x - wx, dy = e.y - wy
        if (dx * dx + dy * dy <= R[k] * R[k]) { match = k; kind = e.subtype; break }
      }
      return { mode: 1, target: i.target, lock: i.lock, lockKind: i.lockKind, visible: i.visible, match, kind, x: i.x, y: i.y }
    }, [probe.best.x, probe.best.y])
    if (conf.mode === 2) { await page.keyboard.press('1'); await sleep(110); continue }
    if (conf.mode !== 1) return { ok: false, mode: conf.mode }
    last = { ...conf, at: probe.best }
    if (conf.visible && conf.target === true && conf.lock > 0.8 && conf.match >= 0 && conf.lockKind === conf.match) {
      return { ok: true, lock: conf.lock, lockKind: conf.lockKind, kind: conf.kind, ms: Date.now() - t0, x: conf.x, y: conf.y }
    }
  }
  return { ok: false, ...(last || {}) }
}

// Hold the pointer still on an empty canvas point: samples the fire kick
// (`fired` pulses on every SHOT event) and the idle breathing flag (`idle`
// after 1500 ms still). A level-up overlay hides the reticle and restarts the
// stillness timer, so settle it and re-point.
async function holdAndSample(page, pt, totalMs = 4200) {
  let bump = 0
  await moveCanvas(page, pt.x + 1, pt.y)
  const t0 = Date.now()
  let first = null, hits = 0, samples = 0, idleSeen = false, idleAt = -1
  while (Date.now() - t0 < totalMs) {
    const r = await page.evaluate(() => {
      const st = window.VoidLanceAdapter.read()
      const i = window.VoidLanceScene.info().reticle
      return { mode: st ? st.mode : -1, fired: i.fired, idle: i.idle, visible: i.visible, x: i.x, y: i.y }
    })
    if (r.mode === 2) {
      await page.keyboard.press('1'); await sleep(110)
      bump = bump ? 0 : 1
      await moveCanvas(page, pt.x + 1 + bump * 2, pt.y)
      await sleep(40)
      continue
    }
    if (r.mode !== 1) break
    if (!r.visible) {
      bump = bump ? 0 : 1
      await moveCanvas(page, pt.x + 1 + bump * 2, pt.y)
      await sleep(40)
      continue
    }
    if (first === null) first = r
    samples += 1
    if (r.fired) hits += 1
    if (r.idle && !idleSeen) { idleSeen = true; idleAt = Date.now() - t0 }
    if (idleSeen && hits >= 2) break
    await sleep(22)
  }
  return { first, hits, samples, idleSeen, idleAt, total: Date.now() - t0 }
}

// Put the mouse on the canvas along a world-space direction from the ship, so
// the aim vector game.js derives equals that direction.
async function pointAt(page, dx, dy, maxDist = 220) {
  const pt = await page.evaluate(([dx, dy, maxDist]) => {
    const st = window.VoidLanceAdapter.read()
    const r = document.getElementById('game-canvas').getBoundingClientRect()
    const camX = Math.min(320, Math.max(0, st.player.x - 640))
    const camY = Math.min(180, Math.max(0, st.player.y - 360))
    const sx = st.player.x - camX
    const sy = st.player.y - camY
    const len = Math.hypot(dx, dy) || 1
    const ux = dx / len, uy = dy / len
    let t = maxDist
    while (t > 8 && !(sx + ux * t >= 4 && sx + ux * t <= 1276 && sy + uy * t >= 4 && sy + uy * t <= 716)) t -= 8
    return { x: r.left + (sx + ux * t) * r.width / 1280, y: r.top + (sy + uy * t) * r.height / 720, t }
  }, [dx, dy, maxDist])
  await page.mouse.move(pt.x, pt.y)
  await sleep(80)
  return pt
}

// If a level-up overlay opened (mode 2 pauses the sim), take the first offer.
async function settleLevelup(page) {
  for (let i = 0; i < 6; i++) {
    const st = await snapOf(page)
    if (st.mode !== 2) return st.mode
    await page.keyboard.press('1')
    await sleep(140)
  }
  return (await snapOf(page)).mode
}

// Walk the ship onto the nearest xp orb (pickup + xp gain for sure). WASD is
// aim-relative thrust, so point the mouse at the orb and press W (forward).
async function collectOrb(page, timeoutMs = 6000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const info = await page.evaluate(() => {
      const A = window.VoidLanceAdapter
      const st = A.read()
      if (!st) return { done: true }
      if (st.mode === 2) return { levelup: true }
      if (st.mode !== 1) return { done: true }
      if (st.xp > 0 || st.level > 1) return { done: true }
      let best = null, bd = Infinity
      for (const e of A.entities().list) {
        if (e.kind !== 4) continue
        const dx = e.x - st.player.x, dy = e.y - st.player.y
        const d = dx * dx + dy * dy
        if (d < bd) { bd = d; best = e }
      }
      if (!best) return { none: true }
      return { dx: best.x - st.player.x, dy: best.y - st.player.y, dist: Math.sqrt(bd) }
    })
    if (info.done) return true
    if (info.levelup) { await page.keyboard.press('1'); await sleep(90); continue }
    if (info.none) { await sleep(70); continue }
    await pointAt(page, info.dx, info.dy, Math.min(200, Math.max(40, info.dist)))
    const ms = info.dist > 90 ? 220 : info.dist > 40 ? 110 : 50
    await page.keyboard.down('w')
    await sleep(ms)
    await page.keyboard.up('w')
    await sleep(30)
  }
  return false
}

// Play with the pointer on the nearest enemy until cond(state) holds or time
// runs out; settles any level-up overlay by pressing 1 (first offer slot).
async function farmUntil(page, cond, timeoutMs = 12000) {
  const t0 = Date.now()
  let levelups = 0
  while (Date.now() - t0 < timeoutMs) {
    const st = await snapOf(page)
    if (st.mode === 2) {
      levelups += 1
      await page.keyboard.press('1')
      await sleep(90)
      continue
    }
    if (cond(st)) return { ok: true, st, ms: Date.now() - t0, levelups }
    await aimNearest(page)
    await sleep(90)
  }
  return { ok: false, st: await snapOf(page), ms: Date.now() - t0, levelups }
}

const port = await freePort()
baseUrl = `http://127.0.0.1:${port}`
const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', webDir], { stdio: 'ignore' })
server.on('error', (err) => { console.error(`failed to start http.server: ${err.message}`); process.exit(1) })

let exitCode = 1

try {
  // ═══════════════════════════════════════════════════════════════════════
  // 1. static assets
  // ═══════════════════════════════════════════════════════════════════════
  section('http server + static assets')
  await waitForHttp(`${baseUrl}/index.html`)
  console.log(`url: ${baseUrl}/index.html  (python3 -m http.server --directory web)`)
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  console.log(`chromium ${browser.version()} (${chromium.name()}, headless)`)

  // ── the kit is derived from the manifest + directory listings, so a rename
  //    or a resurrected legacy file fails loudly instead of being skipped ────
  const EXPECT_SHIPS = []
  for (let c = 0; c < 3; c++) for (let t = 1; t <= 5; t++) EXPECT_SHIPS.push(`player_${c}_t${t}`)
  EXPECT_SHIPS.push('enemy_0', 'enemy_1', 'enemy_2', 'boss_1', 'boss_2', 'boss_3')
  const EXPECT_LASERS = Array.from({ length: 66 }, (_, i) => 'laser_' + String(i + 1).padStart(2, '0'))
  const SCENE_LASERS = ['laser_02', 'laser_03', 'laser_07', 'laser_10', 'laser_14', 'laser_15', 'laser_37', 'laser_43', 'laser_64']
  const SCENE_SPRITES = EXPECT_SHIPS.concat(SCENE_LASERS).sort()
  const ASSET_URL = (n) => (n.startsWith('laser_') ? `assets/lasers/${n}.png` : `assets/ships/${n}.png`)
  const WANT_ASSET_REQS = SCENE_SPRITES.map(ASSET_URL).sort()

  const manifestRes = await fetch(`${baseUrl}/assets/manifest.json`)
  const manifest = manifestRes.ok ? await manifestRes.json() : null
  check('assets/manifest.json answers 200: 21 ships (15 craftpix tiers + 3 enemies + 3 bosses) + 66 Wenrexa lasers = 88 files', manifestRes.ok && !!manifest && manifest.counts.ships === 21 && manifest.counts.lasers === 66 && manifest.counts.files === 88, manifest ? show(manifest.counts) : 'missing')
  check('manifest ships are exactly player_{0,1,2}_t1..t5, enemy_0..2, boss_1..3 with matching <key>.png files and dims', !!manifest && Object.keys(manifest.ships).sort().join() === EXPECT_SHIPS.slice().sort().join() && Object.keys(manifest.ships).every((k) => manifest.ships[k].file === k + '.png' && manifest.ships[k].w > 0 && manifest.ships[k].h > 0), manifest ? `${Object.keys(manifest.ships).length} ships` : '')
  check('manifest lasers are laser_01..66 with dims; roles + licences (CraftPix ships, Wenrexa CC0 lasers); no missile/misc/stars keys', !!manifest && manifest.lasers.length === 66 && manifest.lasers.every((l, i) => l.name === EXPECT_LASERS[i] && l.file === EXPECT_LASERS[i] + '.png' && l.w > 0 && l.h > 0) && manifest.roles.players.length === 3 && manifest.roles.players.every((r, c) => r.join() === [1, 2, 3, 4, 5].map((t) => `player_${c}_t${t}`).join()) && manifest.roles.enemies.join() === 'enemy_0,enemy_1,enemy_2' && manifest.roles.bosses.join() === 'boss_1,boss_2,boss_3' && /CraftPix/i.test(manifest.licenses.ships.source) && /CraftPix/i.test(manifest.licenses.ships.license) && /CC0 1\.0/.test(manifest.licenses.lasers.license) && !('missiles' in manifest) && !('misc' in manifest) && !('stars' in manifest), manifest ? `${manifest.lasers.length} lasers` : '')
  const dirList = async (path) => {
    const res = await fetch(`${baseUrl}${path}`)
    if (!res.ok) return null
    const html = await res.text()
    const names = []
    const re = /<a href="([^"]+)">/g
    let m2
    while ((m2 = re.exec(html))) {
      const n = decodeURIComponent(m2[1])
      if (n.startsWith('..') || n.startsWith('/')) continue
      names.push(n.replace(/\/$/, ''))
    }
    return names.sort()
  }
  const shipsOnDisk = await dirList('/assets/ships/')
  const lasersOnDisk = await dirList('/assets/lasers/')
  const assetsOnDisk = await dirList('/assets/')
  check('assets/ships/ on disk is exactly the 21 expected PNGs (no old ship_*.png left behind)', !!shipsOnDisk && shipsOnDisk.join() === EXPECT_SHIPS.map((n) => n + '.png').sort().join(), shipsOnDisk ? `${shipsOnDisk.length} files` : 'no listing')
  check('assets/lasers/ on disk is exactly laser_01.png … laser_66.png', !!lasersOnDisk && lasersOnDisk.join() === EXPECT_LASERS.map((n) => n + '.png').sort().join(), lasersOnDisk ? `${lasersOnDisk.length} files` : 'no listing')
  check('assets/ holds only ships/, lasers/ and manifest.json (no missiles/, misc/, stars_bg.png)', !!assetsOnDisk && assetsOnDisk.join() === 'lasers,manifest.json,ships', show(assetsOnDisk))

  const files = [
    'index.html', 'style.css', 'content.js', 'scene.js', 'wasm_adapter.js', 'audio.js', 'game.js', 'voidlance.wasm',
    'favicon.svg', 'THIRD-PARTY-NOTICES.md', 'assets/manifest.json',
    'fonts/departure-mono-regular.woff2', 'fonts/departure-mono-regular.otf', 'fonts/departure-mono-LICENSE.txt',
    'fonts/elv-pixels-10.ttf', 'fonts/elv-pixels-12.ttf', 'fonts/elv-pixels-14.ttf', 'fonts/elv-pixels-LICENSE.txt'
  ].concat(EXPECT_SHIPS.map((n) => 'assets/ships/' + n + '.png')).concat(EXPECT_LASERS.map((n) => 'assets/lasers/' + n + '.png'))
  let assetsOk = true
  for (const f of files) {
    let ok = false
    try { ok = (await fetch(`${baseUrl}/${f}`)).ok } catch { ok = false }
    if (!ok) { assetsOk = false; console.error(`missing asset: ${f}`) }
  }
  check('every file of the kit answers 200 (runtime + notices + favicon + 21 ships + 66 lasers + fonts)', assetsOk, `${files.length} files`)

  const legacyPaths = [
    'assets/missiles/', 'assets/missiles/missile_green_01.png', 'assets/missiles/missile_red_01.png',
    'assets/misc/', 'assets/misc/shootzy_sprite.png', 'assets/misc/shootzy_bullet.png', 'assets/stars_bg.png',
    'assets/ships/ship_small_body.png', 'assets/ships/ship_small_b_body.png', 'assets/ships/ship_medium_body.png',
    'assets/ships/ship_large_body.png', 'assets/ships/ship_gun_green.png', 'assets/ships/ship_big_gun_dual.png'
  ]
  let goneOk = true
  const goneDetail = []
  for (const lp of legacyPaths) {
    const res = await fetch(`${baseUrl}/${lp}`)
    if (res.status !== 404) { goneOk = false; goneDetail.push(`${lp} → ${res.status}`) }
  }
  check('removed unlicensed assets are gone (13 legacy missile/misc/stars/ship_* paths answer 404)', goneOk, goneDetail.join(', ') || 'all 404')

  const wasmRes = await fetch(`${baseUrl}/voidlance.wasm`)
  const wasmBytes = new Uint8Array(await wasmRes.arrayBuffer())
  check('voidlance.wasm is a wasm module (> 20 KB)', wasmBytes[0] === 0x00 && wasmBytes[1] === 0x61 && wasmBytes[2] === 0x73 && wasmBytes[3] === 0x6d && wasmBytes.length > 20000, `${wasmBytes.length} bytes`)
  const indexHtml = readFileSync(join(webDir, 'index.html'), 'utf8')
  const order = ['content.js', 'scene.js', 'wasm_adapter.js', 'audio.js', 'game.js'].map((f) => indexHtml.indexOf(`<script src="${f}"></script>`))
  check('index.html loads content → scene → wasm_adapter → audio → game', order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), order.join(','))
  const runtimeSrc = ['index.html', 'style.css', 'content.js', 'scene.js', 'wasm_adapter.js', 'audio.js', 'game.js']
    .map((f) => readFileSync(join(webDir, f), 'utf8')).join('\n')
  check('runtime files reference no remote URLs', !/https?:\/\//i.test(runtimeSrc))
  check('runtime sources never mention the removed missile/misc/stars/old ship_* assets', !LEGACY_ASSET_RE.test(runtimeSrc) && !/missiles\/|stars_bg|shootzy|ship_small_body|ship_gun_|ship_medium_body|ship_big_gun/.test(runtimeSrc))
  const cardSprites = ['player_0_t1', 'player_1_t1', 'player_2_t1'].map((n) => `assets/ships/${n}.png`)
  check('index.html ship cards point at the craftpix player_{0,1,2}_t1.png sprites (one <img class="ship-sprite"> each)', cardSprites.every((c) => indexHtml.includes(`<img class="ship-sprite" src="${c}"`)), cardSprites.join(', '))
  const faviconRes = await fetch(`${baseUrl}/favicon.svg`)
  const faviconSvg = faviconRes.ok ? await faviconRes.text() : ''
  check('favicon.svg is linked from index.html and is an svg', /<link rel="icon"[^>]*href="favicon\.svg"/.test(indexHtml) && faviconRes.ok && /<svg[\s>]/.test(faviconSvg), `${faviconSvg.length} bytes`)
  const noticesRes = await fetch(`${baseUrl}/THIRD-PARTY-NOTICES.md`)
  const notices = noticesRes.ok ? await noticesRes.text() : ''
  check('THIRD-PARTY-NOTICES.md credits CraftPix ships, Wenrexa (CC0) lasers, Departure Mono (OFL), Elv Pixels and lists the removed packs', noticesRes.ok && /CraftPix/.test(notices) && /Wenrexa/.test(notices) && /CC0 1\.0/.test(notices) && /Departure Mono/.test(notices) && /SIL Open Font License/.test(notices) && /Elv Pixels/.test(notices) && /Mega projectile pack/.test(notices) && /shootzy/.test(notices) && /Stars\/StarsColored/.test(notices), `${notices.length} bytes`)
  const depLic = await (await fetch(`${baseUrl}/fonts/departure-mono-LICENSE.txt`)).text()
  const elvLic = await (await fetch(`${baseUrl}/fonts/elv-pixels-LICENSE.txt`)).text()
  check('font licences ship: departure-mono-LICENSE.txt (SIL OFL 1.1) + elv-pixels-LICENSE.txt (ElvGames credit terms)', /SIL Open Font License/i.test(depLic) && depLic.length > 500 && /ElvGames/i.test(elvLic) && /Credits/i.test(elvLic), `${depLic.length} + ${elvLic.length} bytes`)

  // ═══════════════════════════════════════════════════════════════════════
  // 2. fresh boot — title DOM, adapter shape, scene
  // ═══════════════════════════════════════════════════════════════════════
  section('fresh boot — adapter, constants, title DOM, scene')
  const fresh = await openPage({ settle: 350 })
  let page = fresh.page
  await waitAssets(page)
  let s = await snapOf(page)
  let b = await both(page)
  let d = b.d
  let sc = await sceneOf(page)

  const apiShape = await page.evaluate(() => {
    const a = window.VoidLanceAdapter
    const fns = ['open', 'step', 'read', 'entities', 'events', 'constants', 'save', 'load', 'devScenario']
    return { kind: a.kind, promise: !!(a.ready && typeof a.ready.then === 'function'), missing: fns.filter((f) => typeof a[f] !== 'function') }
  })
  check('adapter: ready is a Promise, kind is wasm, all seam methods exist', apiShape.kind === 'wasm' && apiShape.promise && apiShape.missing.length === 0, show(apiShape))
  check('fresh state: mode 0 title, sector 1, level 1, no upgrades, no offers, no run', s.mode === 0 && s.version === 1 && s.sector === 1 && s.level === 1 && s.xpNext === 12 && s.pendingLevels === 0 && s.rerolls === 0 && s.offers.every((o) => o === null) && s.upgrades.every((u) => u === 0) && !s.flags.bossActive && s.enemiesAlive === 0, show({ mode: s.mode, level: s.level, offers: s.offers }))
  check('fresh meta: 0 credits, all ranks 0, only Interceptor unlocked & selected, no record', s.meta.credits === 0 && s.meta.ranks.every((r) => r === 0) && s.meta.shipsUnlocked.join() === 'true,false,false' && s.meta.shipSelected === 0 && s.meta.runs === 0 && s.meta.wins === 0 && s.meta.bestSector === 0 && s.meta.bosses === 0 && s.meta.bestTimeMs === 0 && s.meta.totalKills === 0 && s.meta.lifetimeCredits === 0, show(s.meta))
  const C = await page.evaluate(() => window.__voidlance.getConstants())
  check('constants header: v1, 10 upgrades, 7 metas, 3 ships, 4 enemies, 3 sectors, 3 offers', C.header.version === 1 && C.header.upgradeCount === 10 && C.header.metaUpgradeCount === 7 && C.header.shipCount === 3 && C.header.enemyCount === 4 && C.header.sectorCount === 3 && C.header.offerCount === 3 && C.header.entityRecordBytes === 16 && C.header.eventRecordBytes === 12 && C.header.snapshotBytes === 512 && C.header.maxEntities === 256 && C.header.maxEvents === 64 && C.header.tickMs === 16 && C.header.maxCatchupTicks === 4 && C.header.eventTypeCount === 19 && C.header.metaBytes === 1024, show(C.header))
  check('constants upgrades: max ranks 4,4,3,5,3,2,5,5,4,3', C.upgrades.map((u) => u.maxRank).join() === '4,4,3,5,3,2,5,5,4,3')
  check('constants meta upgrades: max ranks + cost tables', C.metaUpgrades.map((u) => u.maxRank).join() === '5,5,5,5,5,3,4' && C.metaUpgrades[0].costs.join() === '40,70,110,160,220' && C.metaUpgrades[2].costs.join() === '60,100,150,210,280' && C.metaUpgrades[4].costs.join() === '50,90,140,200,270' && C.metaUpgrades[5].costs.slice(0, 3).join() === '50,100,170' && C.metaUpgrades[6].costs.slice(0, 4).join() === '40,80,140,200', show(C.metaUpgrades.map((u) => u.costs.join('/'))))
  check('constants ships: Interceptor 80/40 100%, Juggernaut 250c 130/60 86%/120%, Phantom 600c 65/35 124%/88%', C.ships.map((x) => x.unlockCost).join() === '0,250,600' && C.ships.map((x) => x.hull).join() === '80,130,65' && C.ships.map((x) => x.shield).join() === '40,60,35' && C.ships.map((x) => x.speedPct).join() === '100,86,124' && C.ships.map((x) => x.dmgPct).join() === '100,120,100' && C.ships.map((x) => x.firePct).join() === '100,100,88', show(C.ships.map((x) => `${x.hull}/${x.shield}`)))
  check('constants enemies: 14/32/115/1400 hp, radii 11/13/21/38, xp 3/6/16/70', C.enemies.map((x) => x.hp).join() === '14,32,115,1400' && C.enemies.map((x) => x.radiusPx).join() === '11,13,21,38' && C.enemies.map((x) => x.xp).join() === '3,6,16,70')
  check('constants sectors: waves 75/85/95 s, boss hp 1400/3000/5000, bonuses 35/70/105', C.sectors.map((x) => x.waveMs).join() === '75000,85000,95000' && C.sectors.map((x) => x.bossHp).join() === '1400,3000,5000' && C.sectors.map((x) => x.creditsBonus).join() === '35,70,105')
  const saveInfo = await page.evaluate(() => { const sv = window.VoidLanceAdapter.save(); return { isU8: sv instanceof Uint8Array, len: sv.length, version: new DataView(sv.buffer, sv.byteOffset, sv.byteLength).getUint32(0, true), mode: new DataView(sv.buffer, sv.byteOffset, sv.byteLength).getUint32(4, true), loadOk: window.VoidLanceAdapter.load(sv), badLoad: window.VoidLanceAdapter.load(new Uint8Array(10)) } })
  check('save() is a copied 512-byte Uint8Array (version 1, mode 0); load() round-trips and rejects short buffers', saveInfo.isU8 && saveInfo.len === 512 && saveInfo.version === 1 && saveInfo.mode === 0 && saveInfo.loadOk === true && saveInfo.badLoad === false, show(saveInfo))
  const ent0 = await page.evaluate(() => window.VoidLanceAdapter.entities())
  check('entities(): player drawn at the arena centre (800, 450) in px units', ent0.count === 1 && ent0.list[0].kind === 0 && ent0.list[0].subtype === 0 && Math.abs(ent0.list[0].x - 800) < 0.01 && Math.abs(ent0.list[0].y - 450) < 0.01, show(ent0.list[0]))
  check('events(): returns an array (drained)', Array.isArray(await page.evaluate(() => window.VoidLanceAdapter.events())))

  check('title: stage data-mode 0, title overlay up, other overlays hidden, HUD hidden', d.stageMode === '0' && d.overlays.title && !d.overlays.levelup && !d.overlays.pause && !d.overlays.summary && d.hudVisible === false, show(d.overlays))
  check('title record: 0 credits / 0 runs / 0 wins / — best sector / — fastest win', d.title.credits === '0' && d.title.runs === '0' && d.title.wins === '0' && d.title.bestSector === '—' && d.title.bestTime === '—', show({ c: d.title.credits, r: d.title.runs }))
  const ts = d.title.ships
  check('ship cards: Interceptor selected 80/40 100%/100%, Juggernaut + Phantom locked & poor', ts.length === 3 && ts[0].selected && !ts[0].locked && !ts[0].poor && ts[0].pressed === 'true' && ts[0].btn === 'SELECTED' && ts[0].name === 'INTERCEPTOR' && ts[0].role === 'BALANCED' && ts[0].hullNum === '80' && ts[0].shieldNum === '40' && ts[0].speedNum === '100%' && ts[0].dmgNum === '100%' && ts[1].locked && ts[1].poor && ts[1].btn === 'UNLOCK 250' && ts[1].name === 'JUGGERNAUT' && ts[1].role === 'HEAVY' && ts[1].hullNum === '130' && ts[2].locked && ts[2].poor && ts[2].btn === 'UNLOCK 600' && ts[2].name === 'PHANTOM' && ts[2].role === 'GLASS DART', show(ts.map((x) => `${x.name}:${x.btn}`)))
  check('ship card aria labels + pressed states', ts[0].aria === 'INTERCEPTOR, SELECTED' && ts[1].aria === 'JUGGERNAUT, UNLOCK 250' && ts[1].pressed === 'false' && ts[2].aria === 'PHANTOM, UNLOCK 600')
  const tm = d.title.metas
  check('meta shop: 7 rows all poor/disabled at 0 credits, BUY labels, costs 40,40,60,40,50,50,40', tm.length === 7 && tm.every((m) => m.poor && m.disabled && !m.maxed && m.label === 'BUY' && m.pipsOn === 0) && tm.map((m) => m.cost).join() === '40,40,60,40,50,50,40' && tm.map((m) => m.pipsMax).join() === '5,5,5,5,5,3,4', show(tm.map((m) => m.cost)))
  check('meta shop copy comes from content.js', tm[0].name === 'REINFORCED FRAME' && tm[0].desc === '+10 STARTING HULL' && tm[4].name === 'SCAVENGER' && tm[4].desc === '+10% CREDITS' && tm[6].name === 'HEAD START' && tm[6].desc === '+8% XP GAIN', `${tm[0].name} / ${tm[6].name}`)
  const haveAssets = Object.keys(sc.assets).sort()
  check('scene mounted: dpr 1, exactly the 30 craftpix/laser sprites loaded (21 ships + 9 lasers), all ok, camera inside the attract drift', sc.mounted === true && sc.dpr === 1 && sc.scale === 1 && haveAssets.length === 30 && haveAssets.join() === SCENE_SPRITES.join() && Object.values(sc.assets).every((v) => v === 'ok') && sc.camera.x >= 0 && sc.camera.x <= 320 && sc.camera.y >= 0 && sc.camera.y <= 180, `${haveAssets.length} assets, cam ${sc.camera.x.toFixed(0)},${sc.camera.y.toFixed(0)}`)
  check('fonts loaded: Departure Mono (UI) + ElvPx10 / ElvPx12 / ElvPx14 (display)', await page.evaluate(() => document.fonts.check('12px "Departure Mono"') && document.fonts.check('30px ElvPx10') && document.fonts.check('14px ElvPx12') && document.fonts.check('14px ElvPx14')))
  check('reskin: body copy is set in Departure Mono (var(--font-ui))', await page.evaluate(() => /Departure Mono/.test(getComputedStyle(document.body).fontFamily)))
  const cardArt = await page.evaluate(() => [0, 1, 2].map((i) => {
    const img = document.querySelector('#ship-' + i + ' img.ship-sprite')
    if (!img) return null
    const rr = img.getBoundingClientRect()
    return { src: img.getAttribute('src'), ok: img.complete && img.naturalWidth > 0, w: img.naturalWidth, h: img.naturalHeight, shown: rr.width > 10 && rr.height > 10 }
  }))
  check('title ship cards load the craftpix player_{0,1,2}_t1.png sprites (decoded and drawn)', cardArt.every((a, i) => a && a.src === `assets/ships/player_${i}_t1.png` && a.ok && a.w > 50 && a.h > 50 && a.shown), show(cardArt.map((a) => a && `${a.src} ${a.w}×${a.h}`)))
  const colo = await page.evaluate(() => {
    const el = document.getElementById('title-colophon')
    if (!el) return null
    const p = el.closest('.title-colophon') || el
    const rr = p.getBoundingClientRect()
    const bt = document.getElementById('btn-start').getBoundingClientRect()
    const snd = document.getElementById('sound-toggle').getBoundingClientRect()
    const cs = getComputedStyle(el)
    return {
      text: el.textContent, content: window.VL_CONTENT.titleScreen.creditsLine,
      visible: cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0,
      belowStart: rr.top >= bt.bottom + 4, gap: Math.round(rr.top - bt.bottom),
      clearOfSound: rr.right <= snd.left + 1, inStage: rr.left >= 0 && rr.right <= 1280 && rr.bottom <= 720,
      rect: { x: Math.round(rr.left), y: Math.round(rr.top), w: Math.round(rr.width), h: Math.round(rr.height) }
    }
  })
  check('title colophon: #title-colophon visible, text = content.creditsLine, credits CRAFTPIX / WENREXA (CC0) / ELVGAMES / DEPARTURE MONO', !!colo && colo.visible && colo.text === colo.content && /CRAFTPIX/.test(colo.text) && /WENREXA/.test(colo.text) && /ELVGAMES/.test(colo.text) && /DEPARTURE MONO/.test(colo.text), colo ? colo.text : 'missing')
  check('colophon sits below START RUN, ends before the sound toggle and stays inside the stage', !!colo && colo.belowStart && colo.clearOfSound && colo.inStage, colo ? `gap ${colo.gap}px, ${colo.rect.w}×${colo.rect.h} @ ${colo.rect.x},${colo.rect.y}` : '')
  const rects0 = await rectsOf(page)
  check('layout: stage is 1280×720 at the 1280×720 viewport, viewport not compact', near(rects0.stage.w, 1280, 1) && near(rects0.stage.h, 720, 1) && near(rects0.canvas.w, 1280, 1) && near(rects0.canvas.h, 720, 1) && d.compact === false, `${rects0.stage.w.toFixed(0)}×${rects0.stage.h.toFixed(0)}`)
  check('canvas backing store is 1280×720 at DPR 1', sc.dpr === 1 && (await page.evaluate(() => document.getElementById('game-canvas').width === 1280 && document.getElementById('game-canvas').height === 720)))
  const t0 = await canvasStats(page)
  await sleep(420)
  const t1 = await canvasStats(page)
  check('title attract scene draws on the canvas and animates', t0.nonblank > 2000 && t0.cyan > 40 && t1.hash !== t0.hash, `nonblank=${t0.nonblank} cyan=${t0.cyan} hash ${t0.hash}→${t1.hash}`)
  const a0 = await audioStateOf(page)
  check('audio layer present, locked until a gesture, 18 hooks supported', a0.available && a0.kind === 'synth' && a0.unlocked === false && a0.muted === false && a0.unlocked === false && HOOKS.every((h) => true) && (await page.evaluate((hooks) => hooks.every((h) => window.VoidLanceAudio.supports(h)) && !window.VoidLanceAudio.supports('nope'), HOOKS)) && a0.hooks === HOOKS.length, show({ hooks: a0.hooks, unlocked: a0.unlocked }))
  check('sound toggle defaults to SOUND ON', d.sound.label === 'SOUND ON' && d.sound.muted === false && d.sound.pressed === 'true' && d.sound.aria === 'Sound on. Press M to mute.', show(d.sound))
  // ── reskin: craftpix tier API (UI-CONTRACT §6.4) ─────────────────────────
  const tierInfo = await page.evaluate(() => {
    const S = window.VoidLanceScene && window.VoidLanceScene.SHIPS
    if (!S || typeof S.tierForState !== 'function' || typeof S.playerSprite !== 'function' || typeof S.enemySprite !== 'function') return null
    const mk = (sum) => { const u = new Array(10).fill(0); let left = sum; for (let i = 0; i < 10 && left > 0; i++) { const v = Math.min(left, 4); u[i] = v; left -= v } return { upgrades: u } }
    const sums = [0, 1, 2, 4, 5, 8, 9, 12, 13, 20]
    return {
      ranks: S.tierRanks,
      tiers: sums.map((n) => S.tierForState(mk(n))),
      names: [0, 1, 2].map((c) => [1, 2, 3, 4, 5].map((t) => S.playerSprite(c, t))),
      clamp: [S.playerSprite(0, 0), S.playerSprite(2, 9), S.playerSprite(-1, 99)],
      empty: S.tierForState({ upgrades: [] }),
      nil: S.tierForState(null),
      enemy: [S.enemySprite(0, 1), S.enemySprite(1, 1), S.enemySprite(2, 1), S.enemySprite(3, 1), S.enemySprite(3, 2), S.enemySprite(3, 3)],
      attract: (S.attract || []).map((a) => a.key),
      loaded: Object.keys(window.VoidLanceScene.info().assets)
    }
  })
  check('reskin: SHIPS.tierRanks [2,5,9,13] map upgrade-rank sums to hull tiers 1..5 (0/1→t1, 2/4→t2, 5/8→t3, 9/12→t4, 13/20→t5)', !!tierInfo && tierInfo.ranks.join() === '2,5,9,13' && tierInfo.tiers.join() === '1,1,2,2,3,3,4,4,5,5', tierInfo ? tierInfo.tiers.join(',') : 'SHIPS tier API missing')
  check('reskin: playerSprite(c,t) names all 15 craftpix tiers, clamps out-of-range input, all 15 are loaded', !!tierInfo && tierInfo.names.every((row, c) => row.join() === [1, 2, 3, 4, 5].map((t) => `player_${c}_t${t}`).join()) && tierInfo.clamp.join() === 'player_0_t1,player_2_t5,player_0_t5' && tierInfo.empty === 1 && tierInfo.nil === 1 && tierInfo.names.every((row) => row.every((n) => tierInfo.loaded.indexOf(n) >= 0)), tierInfo ? show(tierInfo.clamp) : '')
  check('reskin: enemySprite maps kinds 0..2 → enemy_0..2 and kind 3 → boss_{sector}; attract cast sprites are loaded', !!tierInfo && tierInfo.enemy.join() === 'enemy_0,enemy_1,enemy_2,boss_1,boss_2,boss_3' && tierInfo.attract.join() === 'player_0_t2,player_2_t1,enemy_1' && tierInfo.attract.every((n) => tierInfo.loaded.indexOf(n) >= 0), tierInfo ? tierInfo.enemy.join(',') : '')
  const freshAssetReqs = Array.from(new Set(fresh.diag.requests.map((u) => u.replace(baseUrl + '/', '')).filter((p) => p.startsWith('assets/')))).sort()
  check('fresh title requests exactly the 30 scene sprites and no other asset (no missiles/misc/stars, no stale sprite)', freshAssetReqs.join() === WANT_ASSET_REQS.join() && legacyRequests(fresh.diag).length === 0, `${freshAssetReqs.length} asset requests`)
  checkClean('fresh boot', fresh.diag)
  await fresh.context.close()

  // ═══════════════════════════════════════════════════════════════════════
  // 3. audio — unlock, all hooks, throttle, mute button, M key, persistence
  // ═══════════════════════════════════════════════════════════════════════
  section('audio — unlock, 18 hooks, throttle, mute, persistence')
  {
    const snd = await openPage({ settle: 300 })
    page = snd.page
    let sa = await audioStateOf(page)
    check('audio: fresh page is unlocked=false, unmuted, nothing played', sa.available && sa.unlocked === false && sa.muted === false && sa.ctxState === 'none' && sa.last.length === 0, show({ unlocked: sa.unlocked, ctx: sa.ctxState }))
    await page.mouse.click(20, 700) // empty corner of the title attract scene: unlocks only
    await sleep(120)
    sa = await audioStateOf(page)
    check('audio: a plain click on the page unlocks the AudioContext (running) with no SFX', sa.unlocked === true && sa.ctxState === 'running' && (await snapOf(page)).mode === 0, show({ unlocked: sa.unlocked, ctx: sa.ctxState }))
    // every hook synthesizes without throwing
    let hookOk = true
    const missing = []
    for (const h of HOOKS) {
      // long voices (victory / bossDown) can fill the voice budget: let them drain
      for (let k = 0; k < 40; k++) {
        const cur = await audioStateOf(page)
        if ((cur.voices || 0) < 14) break
        await sleep(60)
      }
      await page.evaluate((name) => window.VoidLanceAudio.event(name), h)
      await sleep(70)
      const st = await audioStateOf(page)
      if (!((st.counts[h] || 0) >= 1)) { hookOk = false; missing.push(h) }
    }
    sa = await audioStateOf(page)
    check('audio: all 18 hooks played through WebAudio (counts ≥ 1, no throw)', hookOk && HOOKS.every((h) => (sa.counts[h] || 0) >= 1), missing.join(',') || `${HOOKS.length} hooks`)
    // throttle: six instant 'shoot' events → one voice
    const beforeT = await audioStateOf(page)
    await page.evaluate(() => { for (let i = 0; i < 6; i++) window.VoidLanceAudio.event('shoot') })
    const afterT = await audioStateOf(page)
    check('audio: throttle coalesces a 6-event shoot burst into one voice', afterT.received.shoot - beforeT.received.shoot === 6 && afterT.counts.shoot - beforeT.counts.shoot === 1, `${afterT.counts.shoot - beforeT.counts.shoot} played of ${afterT.received.shoot - beforeT.received.shoot}`)
    // mute button
    let r = await rectsOf(page)
    await page.mouse.click(r.sound.cx, r.sound.cy)
    await sleep(120)
    sa = await audioStateOf(page)
    d = await domOf(page)
    check('audio: sound toggle mutes (MUTED, class muted, pressed=false, aria off)', sa.muted === true && d.sound.label === 'MUTED' && d.sound.muted === true && d.sound.pressed === 'false' && d.sound.aria === 'Sound muted. Press M to unmute.', show(d.sound))
    check('audio: mute preference stored under voidlance.audio.v1 = "off"', await page.evaluate((k) => localStorage.getItem(k) === 'off', AUDIO_KEY))
    const mBefore = await audioStateOf(page)
    await page.evaluate(() => window.VoidLanceAudio.event('click'))
    const mAfter = await audioStateOf(page)
    check('audio: while muted events register but no voice plays', mAfter.received.click === mBefore.received.click + 1 && mAfter.counts.click === mBefore.counts.click, `${mAfter.received.click}/${mAfter.counts.click}`)
    // mute survives reload; M key unmutes
    await page.reload({ waitUntil: 'load' })
    await waitReady(page)
    await sleep(200)
    sa = await audioStateOf(page)
    d = await domOf(page)
    check('audio: mute survives a reload (MUTED, still locked, stored "off")', sa.muted === true && sa.unlocked === false && d.sound.label === 'MUTED' && d.sound.pressed === 'false' && await page.evaluate((k) => localStorage.getItem(k) === 'off', AUDIO_KEY), show({ muted: sa.muted, label: d.sound.label }))
    await page.keyboard.press('m')
    await sleep(120)
    sa = await audioStateOf(page)
    d = await domOf(page)
    check('audio: M unmutes (SOUND ON, stored "on")', sa.muted === false && d.sound.label === 'SOUND ON' && d.sound.pressed === 'true' && await page.evaluate((k) => localStorage.getItem(k) === 'on', AUDIO_KEY), show(d.sound))
    await page.keyboard.press('m')
    await sleep(80)
    sa = await audioStateOf(page)
    check('audio: M mutes again (toggle)', sa.muted === true && (await domOf(page)).sound.label === 'MUTED')
    // mute state never leaks into the save envelope
    const envA = await envelopeOf(page)
    check('audio: preference is not part of the save envelope', !envA || Object.keys(envA).join() === 'b64' && !JSON.stringify(envA).includes('muted'), envA ? Object.keys(envA).join(',') : 'no envelope yet')
    checkClean('audio page', snd.diag)
    await snd.context.close()
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 4. play loop — start, HUD, movement, dash, aim/fire/kills, pause,
  //    abandon → dead, retry, title
  // ═══════════════════════════════════════════════════════════════════════
  section('play — start run via UI, HUD, movement, dash, aim + auto-fire')
  {
    const pl = await openPage({ settle: 300 })
    page = pl.page
    const r0 = await rectsOf(page)
    await page.mouse.click(r0.btnStart.cx, r0.btnStart.cy)
    await sleep(260)
    s = await snapOf(page)
    b = await both(page)
    d = b.d
    sc = await sceneOf(page)
    const seed1 = s.seed
    check('start via START RUN click: mode 1, sector 1, level 1, Interceptor, seed > 0, 1 reroll', s.mode === 1 && s.sector === 1 && s.level === 1 && s.runShip === 0 && s.shipClass === 0 && s.seed > 0 && s.rerolls === 1 && s.runTimeMs > 0 && s.runTimeMs < 1500 && s.seed !== 0, show({ mode: s.mode, seed: s.seed, runMs: s.runTimeMs }))
    check('run start stats: hull 80/80, shield 40/40, dash 2200 ms ready, kills 0, credits 0', s.player.hull === 80 && s.player.hullMax === 80 && s.player.shield === 40 && s.player.shieldMax === 40 && s.player.dashCdMaxMs === 2200 && s.player.dashCdMs === 0 && s.player.dashCharges === 1 && s.kills === 0 && s.creditsEarned === 0, show(s.player))
    check('DOM: stage data-mode 1, only HUD visible (title/levelup/pause/summary hidden)', d.stageMode === '1' && !d.overlays.title && !d.overlays.levelup && !d.overlays.pause && !d.overlays.summary && d.hudVisible === true)
    check('HUD vitals: HULL 80, SHIELD 40, both bars 100%, DASH READY + dash-ready class, no low-hull/no-shield', d.vitals.hullNum === '80' && d.vitals.hullFill === '100%' && d.vitals.shieldNum === '40' && d.vitals.shieldFill === '100%' && d.vitals.dashState === 'READY' && d.vitals.dashFill === '100%' && d.vitals.dashReady && !d.vitals.lowHull && !d.vitals.noShield, show({ h: d.vitals.hullNum, s: d.vitals.shieldNum }))
    check('HUD sector/run: SECTOR 1 / 3, WAVE, LV 1, ×1 reroll, 0 kills/credits, xp 0%', d.sector.label === 'SECTOR 1 / 3' && d.sector.phase === 'WAVE' && !d.sector.boss && d.run.levelNum === 'LV 1' && d.run.rerollCount === '×1' && !d.run.noRerolls && d.run.kills === '0' && d.run.credits === '0' && d.run.xpFill === '0%', show(d.run))
    check('HUD wave timer counts the 75 s sector-1 wave down from 1:15', /^1:1[0-5]$/.test(d.sector.timer), d.sector.timer)
    const timerA = await both(page)
    const waveRem = 75000 - timerA.s.sectorTimeMs
    const timerExpect = clockFmt(Math.floor(waveRem / 1000) * 1000)
    check('wave timer matches fmt.clock(waveMs - sectorTimeMs) from constants', timerA.d.sector.timer === timerExpect || timerA.d.sector.timer === clockFmt(waveRem + 1000), `dom=${timerA.d.sector.timer} expect≈${timerExpect}`)
    const entsA = await page.evaluate(() => window.VoidLanceAdapter.entities())
    check('player entity first: kind 0, subtype 0, px near snapshot, hull 80/80', entsA.count >= 1 && entsA.list[0].kind === 0 && entsA.list[0].subtype === 0 && Math.abs(entsA.list[0].x - s.player.x) < 30 && Math.abs(entsA.list[0].y - s.player.y) < 30 && entsA.list[0].hp === 80 && entsA.list[0].maxHp === 80, show({ x: entsA.list[0].x, y: entsA.list[0].y }))
    const camExpect = { x: clamp(s.player.x - 640, 0, 320), y: clamp(s.player.y - 360, 0, 180) }
    check('scene camera centres on the player (clamped 0..320 × 0..180)', near(sc.camera.x, camExpect.x, 2) && near(sc.camera.y, camExpect.y, 2), `cam ${sc.camera.x.toFixed(1)},${sc.camera.y.toFixed(1)} expect ${camExpect.x.toFixed(1)},${camExpect.y.toFixed(1)}`)
    const cs0 = await canvasStats(page)
    await sleep(320)
    const cs1 = await canvasStats(page)
    check('canvas draws the arena (non-blank, player cyan pixels, frames change)', cs0.nonblank > 2000 && cs0.cyan > 20 && cs0.hash !== cs1.hash, `nonblank=${cs0.nonblank} cyan=${cs0.cyan}`)

    // point the mouse right of the player: auto-fire produces bullets heading right
    await page.mouse.move(840, 360)
    await sleep(120)
    const bulletR = await waitBulletVx(page, 1, 3000)
    check('auto-fire starts without input: player bullets (kind 1) head right', bulletR >= 0, `${bulletR} ms`)

    // ── WASD / arrows are thrust in the aim frame (forward = ship → mouse) ──
    const s8 = (b) => (b > 127 ? b - 256 : b)
    const moveOf = async (keys, ms) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        await settleLevelup(page) // a level-up pauses the sim (mode 2): settle first
        const a = await snapOf(page)
        if (a.mode !== 1) return { dx: 0, dy: 0, dist: 0, mid: { word: 0, aimVec: { x: 0, y: 0 } }, mode: a.mode }
        for (const k of keys) await page.keyboard.down(k)
        await sleep(80)
        const mid = await page.evaluate(() => window.__voidlance.lastInput())
        await sleep(Math.max(0, ms - 80))
        for (const k of keys) await page.keyboard.up(k)
        await sleep(45)
        const z = await snapOf(page)
        if (z.mode === 2) { await settleLevelup(page); continue } // interrupted: settle and redo
        const dx = z.player.x - a.player.x
        const dy = z.player.y - a.player.y
        return { dx, dy, dist: Math.hypot(dx, dy), mid, mode: z.mode }
      }
      return { dx: 0, dy: 0, dist: 0, mid: { word: 0, aimVec: { x: 0, y: 0 } }, mode: 2 }
    }

    await pointAt(page, 1, 0) // mouse held to the right of the ship → aim = +x
    const liIdle = await page.evaluate(() => window.__voidlance.lastInput())
    check('aim right of the ship: CMD_INPUT a sets the analog flag (bit 24) with a zero vector while idle', (liIdle.word & 0x01000000) !== 0 && ((liIdle.word >>> 8) & 0xff) === 0 && ((liIdle.word >>> 16) & 0xff) === 0 && liIdle.aimVec.x === 1 && Math.abs(liIdle.aimVec.y) < 0.02, `word=0x${liIdle.word.toString(16)} aim=(${liIdle.aimVec.x.toFixed(2)},${liIdle.aimVec.y.toFixed(2)})`)
    const mvW = await moveOf(['w'], 500)
    check('mouse right of the ship: W moves the ship toward the aim (+x, no y)', mvW.dx > 50 && Math.abs(mvW.dy) < 10, `dx=${mvW.dx.toFixed(1)} dy=${mvW.dy.toFixed(1)}`)
    check('W with aim +x packs i8 (mx=127, my=0) in bits 8..23', s8((mvW.mid.word >>> 8) & 0xff) === 127 && s8((mvW.mid.word >>> 16) & 0xff) === 0 && (mvW.mid.word & 0x01000000) !== 0, `0x${mvW.mid.word.toString(16)}`)
    const mvS = await moveOf(['s'], 450)
    check('S moves the ship away from the aim (−x), still on the x axis', mvS.dx < -35 && Math.abs(mvS.dy) < 10, `dx=${mvS.dx.toFixed(1)} dy=${mvS.dy.toFixed(1)}`)
    check('S packs mx=-127 as a two\'s-complement i8 byte (0x81)', s8((mvS.mid.word >>> 8) & 0xff) === -127 && s8((mvS.mid.word >>> 16) & 0xff) === 0, `0x${mvS.mid.word.toString(16)}`)
    const mvD = await moveOf(['d'], 450)
    check('D strafes right of the aim: perpendicular (+y when aiming +x)', mvD.dy > 35 && Math.abs(mvD.dx) < 10, `dx=${mvD.dx.toFixed(1)} dy=${mvD.dy.toFixed(1)}`)
    const mvA = await moveOf(['a'], 450)
    check('A strafes left of the aim: perpendicular (−y when aiming +x)', mvA.dy < -35 && Math.abs(mvA.dx) < 10, `dx=${mvA.dx.toFixed(1)} dy=${mvA.dy.toFixed(1)}`)
    const mvArrowUp = await moveOf(['ArrowUp'], 350)
    check('ArrowUp is forward like W (toward the aim, +x)', mvArrowUp.dx > 30 && Math.abs(mvArrowUp.dy) < 10, `dx=${mvArrowUp.dx.toFixed(1)} dy=${mvArrowUp.dy.toFixed(1)}`)
    const mvArrowLeft = await moveOf(['ArrowLeft'], 300)
    check('ArrowLeft strafes left like A (perpendicular, −y)', mvArrowLeft.dy < -25 && Math.abs(mvArrowLeft.dx) < 10, `dx=${mvArrowLeft.dx.toFixed(1)} dy=${mvArrowLeft.dy.toFixed(1)}`)

    await pointAt(page, 0, -1) // mouse held above the ship → aim = −y
    const liUp = await page.evaluate(() => window.__voidlance.lastInput())
    const mvWu = await moveOf(['w'], 400)
    check('mouse above the ship: W moves the ship up toward the aim (−y, no x)', mvWu.dy < -35 && Math.abs(mvWu.dx) < 10 && Math.abs(liUp.aimVec.x) < 0.02 && liUp.aimVec.y < -0.98, `dx=${mvWu.dx.toFixed(1)} dy=${mvWu.dy.toFixed(1)}`)
    check('W with aim −y packs my=-127 (0x81) in bits 16..23, mx=0', s8((mvWu.mid.word >>> 16) & 0xff) === -127 && s8((mvWu.mid.word >>> 8) & 0xff) === 0, `0x${mvWu.mid.word.toString(16)}`)
    const mvSu = await moveOf(['s'], 320)
    check('S moves the ship away from an upward aim (+y)', mvSu.dy > 25 && Math.abs(mvSu.dx) < 10, `dx=${mvSu.dx.toFixed(1)} dy=${mvSu.dy.toFixed(1)}`)
    const mvDu = await moveOf(['d'], 320)
    check('D strafes right of an upward aim (+x): r = (-fy, fx) = (1, 0)', mvDu.dx > 25 && Math.abs(mvDu.dy) < 10, `dx=${mvDu.dx.toFixed(1)} dy=${mvDu.dy.toFixed(1)}`)
    const mvAu = await moveOf(['a'], 320)
    check('A strafes left of an upward aim (−x)', mvAu.dx < -25 && Math.abs(mvAu.dy) < 10, `dx=${mvAu.dx.toFixed(1)} dy=${mvAu.dy.toFixed(1)}`)

    // diagonal thrust is normalised: same displacement per ms as a cardinal press
    const mvCard = await moveOf(['w'], 500)
    await moveOf(['s'], 500)
    const mvDiag = await moveOf(['w', 'a'], 500)
    const cardLen = Math.hypot(mvCard.dx, mvCard.dy)
    const diagLen = Math.hypot(mvDiag.dx, mvDiag.dy)
    check('diagonal thrust (W+A) is normalised: displacement matches the cardinal press within 12%', near(diagLen, cardLen, cardLen * 0.12) && diagLen > 40 && cardLen > 40, `cardinal ${cardLen.toFixed(1)} px vs diagonal ${diagLen.toFixed(1)} px`)
    check('W+A travels at 45° between forward and left (≈ −x, −y equally)', mvDiag.dx < -35 && mvDiag.dy < -35 && near(Math.abs(mvDiag.dx), Math.abs(mvDiag.dy), 12), `dx=${mvDiag.dx.toFixed(1)} dy=${mvDiag.dy.toFixed(1)}`)
    const diagMx = s8((mvDiag.mid.word >>> 8) & 0xff)
    const diagMy = s8((mvDiag.mid.word >>> 16) & 0xff)
    check('diagonal packs the normalised i8 vector (≈ ±90 per axis, |v| ≈ 127)', near(Math.abs(diagMx), 90, 3) && near(Math.abs(diagMy), 90, 3) && near(Math.hypot(diagMx, diagMy), 127, 2), `(${diagMx}, ${diagMy})`)

    // mouse aim turns the fire stream: point left of the player
    await settleLevelup(page)
    const aimLeft = await page.evaluate(() => {
      const st = window.VoidLanceAdapter.read()
      const r = document.getElementById('game-canvas').getBoundingClientRect()
      const camX = Math.min(320, Math.max(0, st.player.x - 640))
      const camY = Math.min(180, Math.max(0, st.player.y - 360))
      const sx = st.player.x - camX, sy = st.player.y - camY
      const side = sx > 320 ? -1 : 1
      return { x: r.left + (sx + side * 260) * r.width / 1280, y: r.top + sy * r.height / 720, expectVx: side }
    })
    await page.mouse.move(aimLeft.x, aimLeft.y)
    await sleep(120)
    const bulletL = await waitBulletVx(page, aimLeft.expectVx, 3000)
    check('mouse aim steers auto-fire toward the cursor', bulletL >= 0, `${bulletL} ms, side=${aimLeft.expectVx}`)

    // dash: Space with no keys dashes along the aim; cooldown, i-frames, HUD.
    // Poll for the first frame with the cooldown running (a stalled frame must
    // not turn into a missed dash) and retry once if a level-up swallowed Space.
    const pressSpaceForDash = async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        await settleLevelup(page)
        const pre = await snapOf(page)
        if (pre.mode !== 1) continue
        await page.keyboard.press('Space')
        for (let i = 0; i < 18; i++) {
          await sleep(22)
          const z = await snapOf(page)
          if (z.player.dashCdMs > 0) return { pre, z }
        }
        await settleLevelup(page)
      }
      return { pre: null, z: await snapOf(page) }
    }
    const dashTry = await pressSpaceForDash()
    const preDash = dashTry.pre
    const dashS = dashTry.z
    let dashD = (await both(page)).d
    const dashAudio = await audioEventsOf(page)
    check('Space dashes: cooldown starts near 2200 ms and i-frames are up', !!preDash && preDash.mode === 1 && dashS.player.dashCdMs > 1850 && dashS.player.dashCdMs <= 2200 && dashS.player.dashCdMaxMs === 2200 && dashS.player.invulnMs > 0 && preDash.player.dashCdMs === 0, show({ cd: dashS.player.dashCdMs, inv: dashS.player.invulnMs }))
    check('HUD during dash: dash-ready class off, readout in seconds', dashD.vitals.dashReady === false && /^\d\.\dS$/.test(dashD.vitals.dashState) && parseFloat(dashD.vitals.dashFill) < 100, `${dashD.vitals.dashState} ${dashD.vitals.dashFill}`)
    check('dash hook played', dashAudio.includes('dash'))
    const dashReadyIn = await waitDashReady(page, 4500)
    const afterDash = await both(page)
    check('dash cooldown ends (~2.2 s): READY + dash-ready class back', dashReadyIn >= 0 && afterDash.s.player.dashCdMs === 0 && afterDash.r.player.dashCdMs === 0 && afterDash.d.vitals.dashReady === true && afterDash.d.vitals.dashState === 'READY' && afterDash.d.vitals.dashFill === '100%', `${dashReadyIn} ms`)

    // dash follows the thrust vector (analog move vector), not raw world axes.
    // Headless frame stalls can shorten a wall-clock window (sim time is
    // dropped past the 4-tick catch-up), so a window that comes up short is
    // re-measured after the cooldown instead of failing the check on one hitch.
    const thrustDash = async (aimDx, aimDy, key, pass) => {
      let lastTry = null
      for (let attempt = 1; attempt <= 4; attempt++) {
        await settleLevelup(page)
        if ((await waitDashReady(page, 5000)) < 0) break
        await pointAt(page, aimDx, aimDy)
        if ((await settleLevelup(page)) !== 1) continue
        const a = await snapOf(page)
        await page.keyboard.down(key)
        await sleep(40)
        await page.keyboard.press('Space')
        await sleep(220)
        await page.keyboard.up(key)
        await sleep(50)
        const z = await snapOf(page)
        if (z.mode === 2) { await settleLevelup(page); continue }
        const res = { dx: z.player.x - a.player.x, dy: z.player.y - a.player.y, cd: z.player.dashCdMs, mode: z.mode, attempt }
        lastTry = res
        if (pass(res)) return res
      }
      return lastTry || { dx: 0, dy: 0, cd: 0, mode: -1, attempt: 0 }
    }
    const td = await thrustDash(1, 0, 'w', (x) => x.dx > 85 && Math.abs(x.dy) < 14 && x.cd > 0) // aim +x, thrust forward
    check('dash travels along the thrust vector: aim +x, W + Space bursts +x (~120 px, no y) and sets the cooldown', td.dx > 85 && Math.abs(td.dy) < 14 && td.cd > 0, `dx=${td.dx.toFixed(1)} dy=${td.dy.toFixed(1)} cd=${td.cd} (attempt ${td.attempt})`)
    const te = await thrustDash(0, -1, 's', (x) => x.dy > 80 && Math.abs(x.dx) < 16) // aim −y, thrust away from the aim
    check('dash follows thrust away from the aim too: aim −y, S + Space bursts +y', te.dy > 80 && Math.abs(te.dx) < 16, `dx=${te.dx.toFixed(1)} dy=${te.dy.toFixed(1)} (attempt ${te.attempt})`)

    // aim at the nearest enemy and farm kills
    const farm = await farmUntil(page, (st) => st.kills >= 5 && st.creditsEarned >= 10, 15000)
    s = farm.st || await snapOf(page)
    b = await both(page)
    d = b.d
    check('aiming at the nearest enemy with auto-fire kills enemies', farm.ok && s.kills >= 5 && s.creditsEarned >= 10, `kills=${s.kills} credits=${s.creditsEarned} in ${farm.ms} ms, levelups=${farm.levelups}`)
    check('kills/credits HUD match the snapshot', d.run.kills === commas(s.kills) && d.run.credits === commas(s.creditsEarned), `HUD ${d.run.kills}/${d.run.credits} vs ${s.kills}/${s.creditsEarned}`)
    check('run clock HUD matches fmt.clock(runTimeMs)', d.run.time === clockFmt(s.runTimeMs) || clockFmt(s.runTimeMs) === clockFmt(b.r.runTimeMs), `HUD ${d.run.time} vs ${clockFmt(s.runTimeMs)}`)
    const csa = await canvasStats(page)
    check('combat canvas has cyan (player) and ember (enemy) pixels, enemies drawn', csa.cyan > 30 && csa.ember > 10 && s.enemiesAlive > 0, `cyan=${csa.cyan} ember=${csa.ember} alive=${s.enemiesAlive}`)
    // collect one xp drop: walk onto the nearest orb (pickup hook + xp gain)
    const gotOrb = await collectOrb(page, 7000)
    const sOrb = await snapOf(page)
    const recA = (await audioStateOf(page)).received || {}
    check('event hooks fired during combat: shoot, hit, kill, pickup', ['shoot', 'hit', 'kill', 'pickup'].every((h) => (recA[h] || 0) >= 1), Object.keys(recA).join(','))
    check('xp orbs are picked up: walking onto a drop raises xp (or level)', gotOrb && (sOrb.xp > 0 || sOrb.level > 1), show({ xp: sOrb.xp, level: sOrb.level }))

    // pause: P freezes the sim clock, HUD stays, pause overlay shows
    await settleLevelup(page) // start the pause in a plain run frame (mode 1)
    await page.keyboard.press('p')
    await sleep(160)
    const pA = await both(page)
    check('P pauses: pause overlay up, stage stays in run mode, HUD still visible', pA.d.paused === true && pA.d.overlays.pause === true && pA.d.stageMode === '1' && pA.d.hudVisible === true && !pA.d.overlays.title && !pA.d.overlays.levelup && !pA.d.overlays.summary, show(pA.d.overlays))
    const clkA = await page.evaluate(() => window.__voidlance.clock())
    await sleep(520)
    const pB = await both(page)
    const clkB = await page.evaluate(() => window.__voidlance.clock())
    check('paused: sim clock, run time, sector time and player position are frozen', pB.s.runTimeMs === pA.s.runTimeMs && pB.s.sectorTimeMs === pA.s.sectorTimeMs && pB.s.player.x === pA.s.player.x && pB.s.player.y === pA.s.player.y && clkA.now === clkB.now, `runMs ${pA.s.runTimeMs}→${pB.s.runTimeMs}`)
    check('paused: held movement keys and Space do nothing', await (async () => {
      await page.keyboard.down('w')
      await page.keyboard.press('Space')
      await sleep(320)
      await page.keyboard.up('w')
      const z = await snapOf(page)
      return z.player.x === pA.s.player.x && z.player.y === pA.s.player.y && z.player.dashCdMs === pA.s.player.dashCdMs
    })())
    await page.keyboard.press('p')
    await sleep(320)
    const pC = await both(page)
    check('P resumes: pause overlay hidden, run time advances again', pC.d.paused === false && pC.d.overlays.pause === false && pC.s.runTimeMs > pB.s.runTimeMs + 150, `runMs ${pB.s.runTimeMs}→${pC.s.runTimeMs}`)
    await page.keyboard.press('Escape')
    await sleep(140)
    const pD = await domOf(page)
    await page.keyboard.press('Escape')
    await sleep(140)
    const pE = await domOf(page)
    check('Escape pauses and resumes too', pD.paused === true && pD.overlays.pause === true && pE.paused === false && pE.overlays.pause === false)
    await page.keyboard.press('p')
    await sleep(140)
    const r1 = await rectsOf(page)
    await page.mouse.click(r1.btnResume.cx, r1.btnResume.cy)
    await sleep(160)
    const pF = await both(page)
    check('RESUME button resumes the run', pF.d.paused === false && pF.d.overlays.pause === false && pF.d.hudVisible === true, show(pF.d.overlays))

    // abandon from the pause overlay → dead summary, credits banked
    await page.keyboard.press('p')
    await sleep(160)
    const pausedRef = await snapOf(page) // frozen while paused: the exact banked values
    const r2 = await rectsOf(page)
    await page.mouse.click(r2.btnAbandon.cx, r2.btnAbandon.cy)
    await sleep(260)
    s = await snapOf(page)
    b = await both(page)
    d = b.d
    check('ABANDON RUN: mode 3, dead summary shown with class dead, pause gone, stage data-mode 3', s.mode === 3 && d.stageMode === '3' && d.overlays.summary && !d.overlays.pause && !d.overlays.title && d.summary.dead && !d.summary.victory && d.paused === false, show(d.overlays))
    check('dead summary: lastRun banked (victory=false, sector 1, kills/credits/time/level carried)', s.lastRun.victory === false && s.lastRun.sector === 1 && s.lastRun.kills === pausedRef.kills && s.lastRun.credits === pausedRef.creditsEarned && s.lastRun.credits > 0 && s.lastRun.level === pausedRef.level && s.lastRun.timeMs >= pausedRef.runTimeMs && s.meta.credits === s.lastRun.credits && s.meta.runs === 1 && s.meta.wins === 0 && s.meta.lifetimeCredits === s.lastRun.credits, show({ lr: s.lastRun, meta: s.meta.credits }))
    check('dead summary DOM: RUN ENDED · SECTOR 1 OF 3 / SIGNAL LOST / stats from lastRun', d.summary.kicker === 'RUN ENDED · SECTOR 1 OF 3' && d.summary.title === 'SIGNAL LOST' && d.summary.line === "HULL GAVE OUT. THE VOID DIDN'T NOTICE." && d.summary.sector === '1 / 3' && d.summary.time === clockFmt(s.lastRun.timeMs) && d.summary.level === String(s.lastRun.level) && d.summary.kills === commas(s.lastRun.kills) && d.summary.credits === '+' + commas(s.lastRun.credits) && d.summary.bosses === '0' && d.summary.retryLabel === 'RETRY', show({ kicker: d.summary.kicker, credits: d.summary.credits }))
    check('death hook played on abandon', (await audioEventsOf(page)).includes('death'))
    const env1 = await envelopeOf(page)
    const dec1 = env1 && typeof env1.b64 === 'string' ? decodeSnapshot(env1.b64) : null
    check('autosave envelope is { b64 } → 512-byte snapshot (mode 3, banked credits, meta.runs 1)', !!env1 && Object.keys(env1).join() === 'b64' && !!dec1 && dec1.version === 1 && dec1.mode === 3 && dec1.lastCredits === s.lastRun.credits && dec1.metaCredits === s.meta.credits && dec1.runs === 1 && dec1.lastSector === 1, dec1 ? `mode=${dec1.mode} credits=${dec1.metaCredits}` : 'bad envelope')

    // retry → fresh run with a new seed
    const banked1 = s.lastRun.credits
    const r3 = await rectsOf(page)
    await page.mouse.click(r3.btnRetry.cx, r3.btnRetry.cy)
    await sleep(260)
    s = await snapOf(page)
    b = await both(page)
    d = b.d
    check('RETRY starts a fresh run: mode 1, sector 1, level 1, 0 kills/credits, new seed', s.mode === 1 && s.sector === 1 && s.level === 1 && s.kills === 0 && s.creditsEarned === 0 && s.runTimeMs < 1200 && s.seed !== seed1 && s.meta.runs === 1 && s.meta.credits === banked1, show({ seed: s.seed, runMs: s.runTimeMs, credits: s.meta.credits }))
    check('retry DOM: HUD visible, summary hidden, HULL 80 again', d.stageMode === '1' && d.hudVisible === true && !d.overlays.summary && d.vitals.hullNum === '80' && d.run.levelNum === 'LV 1' && d.run.kills === '0', show({ o: d.overlays, hull: d.vitals.hullNum, lv: d.run.levelNum }))

    // second run: die quickly with abandon, then back to title
    await sleep(400)
    await page.keyboard.press('p')
    await sleep(140)
    const r4 = await rectsOf(page)
    await page.mouse.click(r4.btnAbandon.cx, r4.btnAbandon.cy)
    await sleep(220)
    const s2 = await snapOf(page)
    check('second abandon banks again (runs 2, lifetime credits sum)', s2.mode === 3 && s2.meta.runs === 2 && s2.meta.lifetimeCredits === s.meta.lifetimeCredits + s2.lastRun.credits && s2.meta.credits >= s2.lastRun.credits, show({ runs: s2.meta.credits }))
    const r5 = await rectsOf(page)
    await page.mouse.click(r5.btnToTitle.cx, r5.btnToTitle.cy)
    await sleep(240)
    b = await both(page)
    s = b.s
    d = b.d
    check('TITLE returns to mode 0 with HUD hidden and title overlay up', s.mode === 0 && d.stageMode === '0' && d.overlays.title && !d.overlays.summary && d.hudVisible === false)
    check('title record updated: runs 2, credits banked, best sector 1 / 3', d.title.runs === '2' && d.title.credits === commas(s.meta.credits) && d.title.wins === '0' && d.title.bestSector === '1 / 3' && d.title.bestTime === '—' && s.meta.credits >= 10, show({ runs: d.title.runs, credits: d.title.credits }))
    checkClean('play loop page', pl.diag)
    await pl.context.close()
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 5. title meta purchases + ship select/unlock + persistence
  // ═══════════════════════════════════════════════════════════════════════
  section('title shop — meta buy, ship unlock/select, launch with selected ship, reload')
  {
    const shop = await openPage({ settle: 250 })
    page = shop.page
    // craft a valid title snapshot from a real save: 1000 credits, meta 0 at rank 4
    const base64 = await page.evaluate(() => {
      const sv = window.VoidLanceAdapter.save()
      let str = ''
      for (let i = 0; i < sv.length; i++) str += String.fromCharCode(sv[i])
      return btoa(str)
    })
    const crafted = patchSnapshot(base64, { credits: 1000, ranks: [4, 0, 0, 0, 0, 0, 0], mask: 1, selected: 0, runs: 3 })
    await seedInto(page, JSON.stringify({ b64: crafted }))
    await sleep(320)
    b = await both(page)
    s = b.s
    d = b.d
    check('crafted save restores title meta: 1,000 credits, row 0 at rank 4, 3 runs', s.mode === 0 && s.meta.credits === 1000 && s.meta.ranks[0] === 4 && s.meta.runs === 3 && d.title.credits === '1,000' && d.title.runs === '3', show({ credits: s.meta.credits, runs: s.meta.runs }))
    check('row 0 at rank 4: 4 pips on, affordable 5th rank (220), not maxed, BUY enabled', d.title.metas[0].pipsOn === 4 && d.title.metas[0].pipsMax === '5' && d.title.metas[0].cost === '220' && d.title.metas[0].costShown === true && !d.title.metas[0].maxed && !d.title.metas[0].poor && !d.title.metas[0].disabled && d.title.metas[0].label === 'BUY', show(d.title.metas[0]))
    check('rows 1..6 affordable at 1,000 credits (not poor, enabled)', d.title.metas.slice(1).every((m) => !m.poor && !m.disabled && m.label === 'BUY'))
    // buy meta 0 → maxed
    let r = await rectsOf(page)
    await page.mouse.click(r.metaBtns[0].cx, r.metaBtns[0].cy)
    await sleep(220)
    b = await both(page)
    s = b.s
    d = b.d
    check('buying meta 0 (220): rank 4 → 5, credits 1,000 → 780', s.meta.ranks[0] === 5 && s.meta.credits === 780 && d.title.credits === '780', show({ rank: s.meta.ranks[0], credits: s.meta.credits }))
    check('maxed row: is-max, MAX label, disabled, 5 pips on, cost hidden by CSS', d.title.metas[0].maxed === true && d.title.metas[0].disabled === true && d.title.metas[0].label === 'MAX' && d.title.metas[0].pipsOn === 5 && d.title.metas[0].costShown === false && !d.title.metas[0].poor, show(d.title.metas[0]))
    check('buy hook played', (await audioEventsOf(page)).includes('buy'))
    // buy meta 1 → rank 1, next cost 70
    r = await rectsOf(page)
    await page.mouse.click(r.metaBtns[1].cx, r.metaBtns[1].cy)
    await sleep(220)
    b = await both(page)
    s = b.s
    d = b.d
    check('buying meta 1 (40): rank 1, credits 780 → 740, next cost 70 shown', s.meta.ranks[1] === 1 && s.meta.credits === 740 && d.title.credits === '740' && d.title.metas[1].pipsOn === 1 && d.title.metas[1].cost === '70' && !d.title.metas[1].maxed && d.title.metas[1].label === 'BUY', show({ credits: s.meta.credits, cost: d.title.metas[1].cost }))
    // unlock Juggernaut through the ship card (locked + affordable = buy-and-select)
    r = await rectsOf(page)
    await page.mouse.click(r.ships[1].cx, r.ships[1].cy)
    await sleep(220)
    b = await both(page)
    s = b.s
    d = b.d
    check('clicking the locked Juggernaut card unlocks AND selects it (250 credits)', s.meta.shipsUnlocked.join() === 'true,true,false' && s.meta.shipSelected === 1 && s.meta.credits === 490 && d.title.credits === '490', show({ unlocked: s.meta.shipsUnlocked, sel: s.meta.shipSelected, credits: s.meta.credits }))
    check('ship cards reflect it: Juggernaut selected (SELECTED, pressed), Interceptor unlocked not selected (SELECT), Phantom still locked & poor', d.title.ships[1].selected && !d.title.ships[1].locked && !d.title.ships[1].poor && d.title.ships[1].pressed === 'true' && d.title.ships[1].btn === 'SELECTED' && !d.title.ships[0].selected && !d.title.ships[0].locked && d.title.ships[0].btn === 'SELECT' && d.title.ships[0].pressed === 'false' && d.title.ships[2].locked && d.title.ships[2].poor && d.title.ships[2].btn === 'UNLOCK 600', show(d.title.ships.map((x) => x.btn)))
    check('shipSelect hook played on unlock', (await audioEventsOf(page)).includes('shipSelect'))
    // Phantom still too expensive: click does nothing but plays the click tick
    const clicksBefore = (await audioStateOf(page)).received.click || 0
    r = await rectsOf(page)
    await page.mouse.click(r.ships[2].cx, r.ships[2].cy)
    await sleep(200)
    b = await both(page)
    s = b.s
    check('clicking an unaffordable locked ship (Phantom 600 > 490) is ignored with a click tick', s.meta.shipsUnlocked[2] === false && s.meta.shipSelected === 1 && s.meta.credits === 490 && ((await audioStateOf(page)).received.click || 0) === clicksBefore + 1, show({ credits: s.meta.credits }))
    // select back Interceptor, then Juggernaut, and launch: run uses ship 1
    r = await rectsOf(page)
    await page.mouse.click(r.ships[0].cx, r.ships[0].cy)
    await sleep(160)
    let selA = (await snapOf(page)).meta.shipSelected
    r = await rectsOf(page)
    await page.mouse.click(r.ships[1].cx, r.ships[1].cy)
    await sleep(160)
    let selB = (await snapOf(page)).meta.shipSelected
    check('switching between unlocked ships is free (select 0 then 1, credits stay 490)', selA === 0 && selB === 1 && (await snapOf(page)).meta.credits === 490)
    r = await rectsOf(page)
    await page.mouse.click(r.btnStart.cx, r.btnStart.cy)
    await sleep(280)
    b = await both(page)
    s = b.s
    d = b.d
    check('START launches the selected ship: runShip/shipClass 1, Juggernaut 130/60 + meta bonuses (rank 5 hull, rank 1 shield) = 180/68', s.mode === 1 && s.runShip === 1 && s.shipClass === 1 && s.player.hull === 180 && s.player.hullMax === 180 && s.player.shield === 68 && s.player.shieldMax === 68, show(s.player))
    check('HUD shows the Juggernaut numbers + player entity subtype 1', d.vitals.hullNum === '180' && d.vitals.shieldNum === '68' && (await page.evaluate(() => window.VoidLanceAdapter.entities().list[0].subtype)) === 1, `${d.vitals.hullNum}/${d.vitals.shieldNum}`)
    // abandon -> title -> reload: meta persists
    await page.keyboard.press('p')
    await sleep(140)
    r = await rectsOf(page)
    await page.mouse.click(r.btnAbandon.cx, r.btnAbandon.cy)
    await sleep(240)
    r = await rectsOf(page)
    await page.mouse.click(r.btnToTitle.cx, r.btnToTitle.cy)
    await sleep(240)
    await page.reload({ waitUntil: 'load' })
    await waitReady(page)
    await sleep(280)
    b = await both(page)
    s = b.s
    d = b.d
    check('reload restores the title: credits 490, meta ranks 5/1, Juggernaut unlocked & selected, 4 runs', s.mode === 0 && s.meta.credits === 490 && s.meta.ranks[0] === 5 && s.meta.ranks[1] === 1 && s.meta.shipsUnlocked.join() === 'true,true,false' && s.meta.shipSelected === 1 && s.meta.runs === 4 && d.title.credits === '490' && d.title.runs === '4', show({ credits: s.meta.credits, runs: s.meta.runs }))
    check('reload restores the shop and ship-card DOM state', d.title.metas[0].maxed && d.title.metas[0].label === 'MAX' && d.title.metas[1].pipsOn === 1 && d.title.ships[1].selected && d.title.ships[1].btn === 'SELECTED' && d.title.ships[2].locked && d.title.ships[2].btn === 'UNLOCK 600', show(d.title.ships.map((x) => x.btn)))
    const env2 = await envelopeOf(page)
    const dec2 = env2 ? decodeSnapshot(env2.b64) : null
    check('restored envelope holds the same 512-byte snapshot fields', !!dec2 && dec2.version === 1 && dec2.mode === 0 && dec2.metaCredits === 490 && dec2.ranks.join() === '5,1,0,0,0,0,0' && dec2.unlockMask === 3 && dec2.shipSelected === 1 && dec2.runs === 4, dec2 ? `rank0=${dec2.ranks[0]} mask=${dec2.unlockMask}` : 'bad')
    checkClean('title shop page', shop.diag)
    await shop.context.close()
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 6. ?dev=levelup — 3 offer cards, click, keyboard, reroll
  // ═══════════════════════════════════════════════════════════════════════
  section('?dev=levelup — overlay, cards, click to choose, keyboard choose, reroll')
  {
    const lu = await openPage({ query: '?dev=levelup', settle: 420 })
    page = lu.page
    await waitAssets(page)
    b = await both(page)
    s = b.s
    d = b.d
    check('levelup seed: driven by the real wasm to mode 2 with pending level-ups', s.mode === 2 && s.level >= 2 && s.pendingLevels >= 1 && s.offers.length === 3 && s.offers.every((o) => o !== null && o >= 0 && o <= 9) && new Set(s.offers).size === 3 && s.upgrades.every((u) => u === 0), show({ level: s.level, offers: s.offers, pending: s.pendingLevels }))
    check('DOM: stage data-mode 2, level-up overlay visible, HUD visible, others hidden', d.stageMode === '2' && d.overlays.levelup && !d.overlays.title && !d.overlays.pause && !d.overlays.summary && d.hudVisible === true, show(d.overlays))
    check('level-up header: LEVEL n / CHOOSE AN UPGRADE, pending line hidden when only 1 pending', d.levelup.kicker === 'LEVEL ' + s.level && d.levelup.title === 'CHOOSE AN UPGRADE' && d.levelup.pendingHidden === (s.pendingLevels <= 1), `${d.levelup.kicker} pending=${s.pendingLevels}`)
    const copyOk = await page.evaluate(() => {
      const s = window.__voidlance.getState()
      const U = window.VL_CONTENT
      return s.offers.every((id, i) => {
        const card = document.getElementById('offer-' + i)
        return card.dataset.upg === String(id) &&
          document.getElementById('offer-' + i + '-name').textContent === U.upgradeName(id) &&
          document.getElementById('offer-' + i + '-effect').textContent === U.upgradeEffect(id) &&
          document.getElementById('offer-' + i + '-tag').textContent === U.levelup.newTag
      })
    })
    check('offer cards carry data-upg + name/effect/tag from content.js', copyOk)
    const offersOk = d.levelup.offers.every((o, i) => !o.empty && o.upg === String(s.offers[i]) && o.isNew === true && o.pipsOn === 1 && o.pipsMax === String(C.upgrades[s.offers[i]].maxRank) && o.aria === 'Upgrade ' + (i + 1) + ': ' + o.name)
    check('each offer is fresh (is-new, 1 pip of maxRank, slot aria label)', offersOk, show(d.levelup.offers.map((o) => `${o.upg}:${o.pipsOn}/${o.pipsMax}`)))
    check('reroll control: enabled, REROLL, ×1, aria describes rerolls left', d.levelup.rerollDisabled === false && d.levelup.rerollLabel === 'REROLL' && d.levelup.rerollLeft === '×1' && d.levelup.rerollAria === 'Reroll offers, 1 left', show({ l: d.levelup.rerollLeft }))
    check('levelUp hook received when the overlay opened', (await audioEventsOf(page)).includes('levelUp'))
    await shot(page, 'dev-levelup.png')
    // click the first card
    const firstId = s.offers[0]
    const pend0 = s.pendingLevels
    r = await rectsOf(page)
    await page.mouse.click(r.offers[0].cx, r.offers[0].cy)
    await sleep(200)
    b = await both(page)
    s = b.s
    d = b.d
    if (pend0 === 1) {
      check('clicking offer 0 applies it: rank 0 → 1, mode back to 1, overlay hidden', s.mode === 1 && s.upgrades[firstId] === 1 && s.pendingLevels === 0 && s.offers.every((o) => o === null) && !d.overlays.levelup && d.hudVisible === true && d.stageMode === '1', show({ mode: s.mode, up: s.upgrades[firstId] }))
    } else {
      check('clicking offer 0 applies it (pending queue continues in mode 2)', s.upgrades[firstId] === 1 && s.pendingLevels === pend0 - 1, `pending ${s.pendingLevels}`)
    }
    check('upgrade hook received on choose', (await audioEventsOf(page)).includes('upgrade'))
    if (s.mode === 2) {
      // drain remaining pending picks
      for (let i = 0; i < pend0 - 1; i++) {
        r = await rectsOf(page)
        await page.mouse.click(r.offers[0].cx, r.offers[0].cy)
        await sleep(160)
      }
      s = await snapOf(page)
    }
    const runAfter = s.runTimeMs
    await sleep(420)
    const runLater = await snapOf(page)
    check('run continues live after choosing: clock carries on from the dev scenario', runLater.mode === 1 && runLater.runTimeMs > runAfter + 200, `runMs ${runAfter}→${runLater.runTimeMs}`)

    // keyboard choose on a fresh levelup seed
    const lu2 = await openPage({ query: '?dev=levelup', settle: 380 })
    page = lu2.page
    let sK = await snapOf(page)
    const pick = sK.offers[1]
    await page.keyboard.press('2')
    await sleep(220)
    const sK2 = await snapOf(page)
    const dK2 = await domOf(page)
    check('key 2 chooses the second offer (rank +1, back to run)', sK.mode === 2 && sK2.upgrades[pick] === 1 && sK2.mode === 1 && !dK2.overlays.levelup, show({ picked: pick, ranks: sK2.upgrades.join('') }))
    checkClean('?dev=levelup (click + key)', lu.diag)
    checkClean('?dev=levelup (key 2)', lu2.diag)
    await lu.context.close()
    await lu2.context.close()

    // reroll (R key): offers avoid the current set, rerolls → 0, control greys out
    const lu3 = await openPage({ query: '?dev=levelup', settle: 380 })
    page = lu3.page
    let sR = await snapOf(page)
    const oldSet = sR.offers.slice()
    await page.keyboard.press('r')
    await sleep(220)
    b = await both(page)
    s = b.s
    d = b.d
    const newSet = s.offers.slice()
    check('R rerolls: rerolls 1 → 0, 3 new offers avoiding the old set', sR.mode === 2 && sR.rerolls === 1 && s.rerolls === 0 && newSet.every((o) => o !== null && oldSet.indexOf(o) < 0) && new Set(newSet).size === 3, `old ${oldSet} → new ${newSet}`)
    check('reroll UI: NO REROLLS, ×0, button disabled + aria, HUD chip dims (no-rerolls)', d.levelup.rerollLabel === 'NO REROLLS' && d.levelup.rerollLeft === '×0' && d.levelup.rerollDisabled === true && d.levelup.rerollAria === 'No rerolls left' && d.run.noRerolls === true && d.run.rerollCount === '×0', show({ label: d.levelup.rerollLabel, left: d.levelup.rerollLeft }))
    const cardsAfter = d.levelup.offers.map((o) => o.upg)
    const redrawOk = await page.evaluate(() => {
      const st = window.__voidlance.getState()
      const U = window.VL_CONTENT
      return st.offers.every((id, i) => document.getElementById('offer-' + i).dataset.upg === String(id) &&
        document.getElementById('offer-' + i + '-name').textContent === U.upgradeName(id) &&
        document.getElementById('offer-' + i + '-effect').textContent === U.upgradeEffect(id))
    })
    check('cards redraw for the new offers (data-upg, name, effect)', cardsAfter.join() === newSet.map(String).join() && redrawOk)
    check('reroll hook received', (await audioEventsOf(page)).includes('reroll'))
    await page.keyboard.press('r')
    await sleep(180)
    const sR2 = await snapOf(page)
    check('R with no rerolls left does nothing (offers unchanged, still mode 2)', sR2.mode === 2 && sR2.rerolls === 0 && sR2.offers.join() === newSet.join())
    r = await rectsOf(page)
    await page.mouse.click(r.offers[2].cx, r.offers[2].cy)
    await sleep(200)
    const sR3 = await snapOf(page)
    check('clicking offer 2 after a reroll applies the NEW third offer', newSet[2] !== null && sR3.upgrades[newSet[2]] === 1 && sR3.mode === 1 && sR3.rerolls === 0, show({ up: sR3.upgrades.join('') }))
    checkClean('?dev=levelup (reroll key)', lu3.diag)
    await lu3.context.close()

    // reroll via the button on one more fresh seed
    const lu4 = await openPage({ query: '?dev=levelup', settle: 380 })
    page = lu4.page
    const sB = await snapOf(page)
    r = await rectsOf(page)
    await page.mouse.click(r.btnReroll.cx, r.btnReroll.cy)
    await sleep(200)
    const sB2 = await snapOf(page)
    check('REROLL button rerolls the offers too', sB.mode === 2 && sB2.mode === 2 && sB2.rerolls === 0 && sB2.offers.some((o) => sB.offers.indexOf(o) < 0), `${sB.offers} → ${sB2.offers}`)
    checkClean('?dev=levelup (reroll button)', lu4.diag)
    await lu4.context.close()
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 7. ?dev=title|combat|boss|dead|victory (screenshots)
  // ═══════════════════════════════════════════════════════════════════════
  section('?dev=title — fresh title over the attract scene')
  {
    const pg = await openPage({ query: '?dev=title', settle: 520 })
    page = pg.page
    b = await both(page)
    s = b.s
    d = b.d
    check('?dev=title: fresh title (mode 0, zero meta), title overlay up, HUD hidden', s.mode === 0 && s.meta.credits === 0 && s.meta.runs === 0 && d.stageMode === '0' && d.overlays.title && !d.hudVisible && d.title.credits === '0')
    const c0 = await canvasStats(page)
    await sleep(360)
    const c1 = await canvasStats(page)
    check('?dev=title: attract scene animating', c0.nonblank > 2000 && c0.cyan > 40 && c1.hash !== c0.hash)
    await page.mouse.move(640, 420) // over the title overlay, which sits above the canvas
    await sleep(120)
    const titleRet = await page.evaluate(() => ({ ret: window.VoidLanceScene.info().reticle, cursor: getComputedStyle(document.getElementById('game-canvas')).cursor, mode: window.__voidlance.adapter.read().mode }))
    check('?dev=title: reticle not visible on the title (mode 0) and the canvas keeps the OS cursor (computed cursor is not none)', titleRet.mode === 0 && titleRet.ret.visible === false && titleRet.cursor !== 'none', show({ visible: titleRet.ret.visible, cursor: titleRet.cursor }))
    await shot(page, 'dev-title.png')
    checkClean('?dev=title', pg.diag)
    await pg.context.close()
  }

  section('?dev=combat — 25 s of real kiter-bot play, then live')
  {
    const pg = await openPage({ query: '?dev=combat', settle: 500 })
    page = pg.page
    await waitAssets(page)
    b = await both(page)
    s = b.s
    d = b.d
    const ents = await page.evaluate(() => window.VoidLanceAdapter.entities())
    const kinds = {}
    for (const e of ents.list) kinds[e.kind] = (kinds[e.kind] || 0) + 1
    check('?dev=combat: real run seed 101, ~25 s in, mode 1', s.mode === 1 && s.seed === 101 && s.sector === 1 && s.runTimeMs >= 25000 && s.runTimeMs < 27000, show({ seed: s.seed, runMs: s.runTimeMs }))
    check('?dev=combat: bot has kills, credits, hull intact', s.kills >= 10 && s.creditsEarned >= 20 && s.player.hull > 0 && s.meta.credits === 0, show({ kills: s.kills, credits: s.creditsEarned }))
    check('?dev=combat: entities include player, enemies, friendly bullets, enemy bullets, xp orbs', (kinds[0] || 0) === 1 && (kinds[3] || 0) >= 1 && (kinds[1] || 0) >= 1 && (kinds[2] || 0) >= 1 && (kinds[4] || 0) >= 1, show(kinds))
    check('?dev=combat: HUD matches snapshot (kills, credits, time)', d.hudVisible && d.stageMode === '1' && d.run.kills === commas(s.kills) && d.run.credits === commas(s.creditsEarned) && (d.run.time === clockFmt(s.runTimeMs) || d.run.time === clockFmt(s.runTimeMs + 1000)) && d.run.levelNum === 'LV ' + s.level, `${d.run.kills} kills, ${d.run.time}`)
    const c0 = await canvasStats(page)
    check('?dev=combat: arena drawn with the new sprites (non-blank canvas, player + enemy pixels)', c0.nonblank > 2000 && c0.cyan > 40 && c0.ember > 20, `nonblank=${c0.nonblank} cyan=${c0.cyan} ember=${c0.ember}`)
    const cReqs = Array.from(new Set(pg.diag.requests.map((u) => u.replace(baseUrl + '/', '')).filter((p) => p.startsWith('assets/')))).sort()
    check('?dev=combat: no requests for missiles/misc/stars; only the 30 craftpix + laser sprites are fetched', legacyRequests(pg.diag).length === 0 && cReqs.join() === WANT_ASSET_REQS.join(), `${cReqs.length} asset requests, legacy ${legacyRequests(pg.diag).length}`)
    const tierC = await page.evaluate(() => { const S = window.VoidLanceScene.SHIPS; const st = window.__voidlance.getState(); const t = S.tierForState(st); return { t, key: S.playerSprite(st.shipClass, t), sum: st.upgrades.reduce((a, b) => a + b, 0), loaded: !!window.VoidLanceScene.info().assets[S.playerSprite(st.shipClass, t)] } })
    check('?dev=combat: a fresh run (0 upgrade ranks) draws tier 1 — player_0_t1', tierC.sum === 0 && tierC.t === 1 && tierC.key === 'player_0_t1' && tierC.loaded, show(tierC))
    await shot(page, 'dev-combat.png')
    const run0 = s.runTimeMs
    await sleep(600)
    const sAfter = await snapOf(page)
    check('?dev=combat: sim keeps running live after the scenario (clock continues)', sAfter.mode === 1 && sAfter.runTimeMs > run0 + 350 && sAfter.runTimeMs < run0 + 1500, `runMs ${run0}→${sAfter.runTimeMs}`)

    // ── §6.6 reticle, cursor & aim-feedback diagnostics ────────────────────
    await settleLevelup(page)
    await moveCanvas(page, 640, 420) // clear canvas point: HUD clusters / key strip / sound button sit above it
    await sleep(100)
    let ret = await reticleOf(page)
    const curRun = await page.evaluate(() => getComputedStyle(document.getElementById('game-canvas')).cursor)
    check('reticle: pointer on a clear canvas point → visible, x/y = pointer logical px (640, 420) ±2, target false, lock 0, lockKind -1', ret.visible === true && Math.abs(ret.x - 640) <= 2 && Math.abs(ret.y - 420) <= 2 && ret.target === false && ret.lock === 0 && ret.lockKind === -1, show(ret))
    check('reticle: OS cursor hidden over the live canvas (computed cursor none); shield online → shieldDown false', curRun === 'none' && ret.shieldDown === false, `cursor=${curRun} shieldDown=${ret.shieldDown}`)
    await moveCanvas(page, 760, 468)
    await sleep(100)
    ret = await reticleOf(page)
    check('reticle: x/y track the pointer to a second point (760, 468) ±2 px', ret.visible === true && Math.abs(ret.x - 760) <= 2 && Math.abs(ret.y - 468) <= 2, `${ret.x},${ret.y}`)

    // hover a live enemy → target lock
    const hov = await hoverEnemy(page, 7000)
    check('reticle: hovering a live enemy locks on (target true, lock > 0.8, lockKind = the kind of the enemy under the pointer)', hov.ok === true && hov.lock > 0.8 && hov.lockKind >= 0 && hov.lockKind <= 3 && hov.lockKind === hov.kind, hov.ok ? `lock=${hov.lock} lockKind=${hov.lockKind} (${['scout', 'fighter', 'cruiser', 'boss'][hov.lockKind]}) in ${hov.ms} ms` : show(hov))

    // move off the enemies onto empty space → the lock releases (a level-up may
    // open mid-wait: settle it and re-point on the empty spot)
    let empty = { x: 640, y: 420 }
    let relOk = false, relDetail = null
    for (let i = 0; i < 12 && !relOk; i++) {
      await settleLevelup(page)
      empty = await emptyCanvasPoint(page)
      await moveCanvas(page, empty.x, empty.y)
      await sleep(340)
      const r2 = await page.evaluate(() => ({ mode: window.VoidLanceAdapter.read().mode, ret: window.VoidLanceScene.info().reticle }))
      relDetail = { at: empty, mode: r2.mode, target: r2.ret.target, lock: r2.ret.lock, lockKind: r2.ret.lockKind, visible: r2.ret.visible }
      if (r2.mode !== 1) continue
      if (r2.ret.visible === true && r2.ret.target === false && r2.ret.lock < 0.05 && r2.ret.lockKind === -1) relOk = true
    }
    check('reticle: moving onto empty space releases the lock (target false, lock → 0, lockKind -1)', relOk, show(relDetail))

    // hold still: fire kick (fired pulses on SHOT) + idle breathing (still > 1.5 s)
    const hold = await holdAndSample(page, empty, 4200)
    check('reticle: fire kick — `fired` turns true within the held window (auto-fire SHOT pulses it for 120 ms)', hold.hits >= 1 && hold.samples >= 5, `${hold.hits}/${hold.samples} samples true in ${hold.total} ms`)
    check('reticle: idle breathing — `idle` is false right after the move and true after holding still ≥ 1.5 s', !!hold.first && hold.first.idle === false && hold.idleSeen === true, `idle after ${hold.idleAt} ms`)

    // HUD cluster over the canvas hides the reticle and shows the OS cursor
    await settleLevelup(page)
    await moveCanvas(page, 640, 420)
    await sleep(110)
    const visBeforeHud = (await reticleOf(page)).visible
    await page.mouse.move(220, 38) // over #hud-vitals (DOM above the canvas)
    await sleep(120)
    ret = await reticleOf(page)
    const hudCur = await page.evaluate(() => {
      const el = document.elementFromPoint(220, 38)
      return { hud: getComputedStyle(document.getElementById('hud-vitals')).cursor, hitsHud: !!(el && el.closest('#hud')) }
    })
    check('reticle: over a HUD cluster it hides (pointer leaves the canvas) and the OS cursor is back there', visBeforeHud === true && ret.visible === false && hudCur.hud !== 'none' && hudCur.hitsHud === true, show({ before: visBeforeHud, over: ret.visible, hudCursor: hudCur.hud }))
    await moveCanvas(page, 640, 420)
    await sleep(120)
    check('reticle: pointer back on the canvas → visible again', (await reticleOf(page)).visible === true)

    // pause overlay hides the reticle; resume shows it again after the pointer moves
    const visBeforeP = (await reticleOf(page)).visible
    await page.keyboard.press('p')
    await sleep(190)
    const pRet = await reticleOf(page)
    const pDom = await domOf(page)
    await page.keyboard.press('p')
    await sleep(190)
    const rRet = await reticleOf(page)
    await moveCanvas(page, 660, 430)
    await sleep(150)
    const aRet = await reticleOf(page)
    check('reticle: pause hides it while the pause overlay is up (paused, visible false)', visBeforeP === true && pDom.paused === true && pDom.overlays.pause === true && pRet.visible === false, show({ before: visBeforeP, paused: pRet.visible }))
    check('reticle: after resume it stays hidden until the pointer moves, then visible again at (660, 430) ±2', rRet.visible === false && aRet.visible === true && Math.abs(aRet.x - 660) <= 2 && Math.abs(aRet.y - 430) <= 2, show({ resumed: rRet.visible, moved: aRet.visible }))
    checkClean('?dev=combat', pg.diag)
    await pg.context.close()
  }

  section('?dev=boss — sector-1 boss up, HUD boss layout')
  {
    const pg = await openPage({ query: '?dev=boss', settle: 500 })
    page = pg.page
    await waitAssets(page)
    b = await both(page)
    s = b.s
    d = b.d
    const ents = await page.evaluate(() => window.VoidLanceAdapter.entities())
    const bossEnt = ents.list.find((e) => e.kind === 3 && e.subtype === 3)
    check('?dev=boss: mode 1, sector 1, bossActive, boss hp from the sector table (1400)', s.mode === 1 && s.sector === 1 && s.flags.bossActive === true && s.boss.maxHp === 1400 && s.boss.hp > 0 && s.boss.hp <= 1400 && s.runTimeMs >= 75000 && s.runTimeMs < 80000, show({ runMs: s.runTimeMs, boss: `${s.boss.hp}/${s.boss.maxHp}` }))
    check('?dev=boss: boss entity (kind 3, subtype 3) present in the field', !!bossEnt && bossEnt.maxHp === 1400 && bossEnt.hp > 0, bossEnt ? `hp=${bossEnt.hp} at ${bossEnt.x.toFixed(0)},${bossEnt.y.toFixed(0)}` : 'missing')
    check('?dev=boss: HUD sector switches to boss (class boss, BOSS, ASH WARDEN, timer 0:00)', d.sector.boss === true && d.sector.phase === 'BOSS' && d.sector.bossName === 'ASH WARDEN' && d.sector.timer === '0:00' && d.sector.label === 'SECTOR 1 / 3', show(d.sector))
    const bossDomOk = await page.evaluate(() => {
      const s = window.__voidlance.getState()
      const U = window.VL_CONTENT
      const frac = s.boss.hp / s.boss.maxHp
      return document.getElementById('boss-pct').textContent === U.hud.bossPct(frac) &&
        document.getElementById('boss-fill').style.width === U.fmt.pct(frac) &&
        document.getElementById('sector-phase').textContent === U.hud.phaseBoss
    })
    check('?dev=boss: boss-pct / boss-fill match hp/maxHp (attempted round or mid-frame)', bossDomOk || (() => { const exp = Math.round((s.boss.hp / s.boss.maxHp) * 100); return Math.abs(parseInt(d.sector.bossPct, 10) - exp) <= 4 })(), `${d.sector.bossPct} vs ${d.sector.bossFill}`)
    const waveHidden = await page.evaluate(() => {
      const w = document.querySelector('#hud-sector .when-wave')
      const bw = document.querySelector('#hud-sector .when-boss')
      return { wave: getComputedStyle(w).display, bossBlock: getComputedStyle(bw).display }
    })
    check('?dev=boss: CSS swaps the wave bar for the boss block', waveHidden.wave === 'none' && waveHidden.bossBlock !== 'none', show(waveHidden))
    const c0 = await canvasStats(page)
    check('?dev=boss: boss fight drawn on the canvas with the new sprites (ember pixels, non-blank)', c0.ember > 60 && c0.nonblank > 2000 && c0.cyan > 20, `ember=${c0.ember} cyan=${c0.cyan}`)
    const bReqs = pg.diag.requests.map((u) => u.replace(baseUrl + '/', ''))
    check('?dev=boss: no requests for missiles/misc/stars; boss_1.png is fetched and every asset request is one of the 30 kit sprites', legacyRequests(pg.diag).length === 0 && bReqs.includes('assets/ships/boss_1.png') && bReqs.filter((p) => p.startsWith('assets/')).every((p) => WANT_ASSET_REQS.indexOf(p) >= 0), `legacy ${legacyRequests(pg.diag).length}, boss_1=${bReqs.includes('assets/ships/boss_1.png')}`)
    const tierB = await page.evaluate(() => { const S = window.VoidLanceScene.SHIPS; const st = window.__voidlance.getState(); const t = S.tierForState(st); const key = S.playerSprite(st.shipClass, t); return { t, key, sum: st.upgrades.reduce((a, b) => a + b, 0), loaded: !!window.VoidLanceScene.info().assets[key] } })
    check('?dev=boss: the hull tier follows the upgrade ranks picked so far (tierForState → t2 player_0_t2)', tierB.sum >= 2 && tierB.sum < 5 && tierB.t === 2 && tierB.t === tierOfSum(tierB.sum) && tierB.key === 'player_0_t2' && tierB.loaded, show(tierB))
    await shot(page, 'dev-boss.png')
    const run0 = s.runTimeMs
    await sleep(450)
    const sAfter = await snapOf(page)
    check('?dev=boss: the boss fight is live (run time advances)', sAfter.runTimeMs > run0 + 200 && sAfter.mode === 1, `runMs ${run0}→${sAfter.runTimeMs}`)
    // enemy fire in the live fight maps to the enemyShot hook
    const gotShot = await waitFor(page, (vl) => ((vl.audioState().received || {}).enemyShot || 0) >= 1, 6000, 'enemyShot hook').catch(() => -1)
    const recBoss = (await audioStateOf(page)).received || {}
    check('enemy fire arrives live: ENEMY_SHOT → enemyShot hook (and player SHOT → shoot)', gotShot >= 0 && (recBoss.enemyShot || 0) >= 1 && (recBoss.shoot || 0) >= 1, show({ enemyShot: recBoss.enemyShot, shoot: recBoss.shoot }))
    checkClean('?dev=boss', pg.diag)
    await pg.context.close()
  }

  section('?dev=dead — dead summary with banked credits, RETRY')
  {
    const pg = await openPage({ query: '?dev=dead', settle: 450 })
    page = pg.page
    await waitAssets(page)
    b = await both(page)
    s = b.s
    d = b.d
    check('?dev=dead: mode 3, lastRun banked (sector 1, victory false, credits > 0), meta.runs 1', s.mode === 3 && s.lastRun.victory === false && s.lastRun.sector === 1 && s.lastRun.credits > 0 && s.lastRun.kills > 0 && s.meta.credits === s.lastRun.credits && s.meta.runs === 1 && s.meta.wins === 0 && s.meta.lifetimeCredits === s.lastRun.credits, show(s.lastRun))
    check('?dev=dead DOM: summary visible with class dead (not victory), HUD in mode 3', d.stageMode === '3' && d.overlays.summary && !d.overlays.title && !d.overlays.levelup && !d.overlays.pause && d.summary.dead && !d.summary.victory, show(d.overlays))
    check('?dev=dead copy: RUN ENDED · SECTOR 1 OF 3 / SIGNAL LOST / RETRY', d.summary.kicker === 'RUN ENDED · SECTOR 1 OF 3' && d.summary.title === 'SIGNAL LOST' && d.summary.line === "HULL GAVE OUT. THE VOID DIDN'T NOTICE." && d.summary.retryLabel === 'RETRY')
    check('?dev=dead stats match lastRun', d.summary.sector === '1 / 3' && d.summary.time === clockFmt(s.lastRun.timeMs) && d.summary.level === String(s.lastRun.level) && d.summary.kills === commas(s.lastRun.kills) && d.summary.credits === '+' + commas(s.lastRun.credits) && d.summary.bosses === String(s.lastRun.bosses), show({ time: d.summary.time, credits: d.summary.credits }))
    check('?dev=dead: death hook received', (await audioEventsOf(page)).includes('death'))
    await shot(page, 'dev-dead.png')
    r = await rectsOf(page)
    await page.mouse.click(r.btnRetry.cx, r.btnRetry.cy)
    await sleep(320)
    b = await both(page)
    const s2 = b.s
    const d2 = b.d
    const t0 = s2.runTimeMs
    await sleep(320)
    const s3 = await snapOf(page)
    check('?dev=dead RETRY: new live run (mode 1, fresh stats, HUD up, clock advances)', s2.mode === 1 && s2.kills === 0 && s2.creditsEarned === 0 && s2.meta.runs === 1 && d2.overlays.summary === false && d2.hudVisible === true && s3.runTimeMs > t0 + 150, `runMs ${t0}→${s3.runTimeMs}`)
    checkClean('?dev=dead', pg.diag)
    await pg.context.close()
  }

  section('?dev=victory — full kiter-bot run to victory, summary, DISMISS to title')
  {
    const tOpen = Date.now()
    const pg = await openPage({ query: '?dev=victory', settle: 500 })
    const openMs = Date.now() - tOpen
    page = pg.page
    await waitAssets(page)
    b = await both(page)
    s = b.s
    d = b.d
    check('?dev=victory: the real wasm run reached mode 4 (victory) quickly', s.mode === 4 && s.lastRun.victory === true && s.lastRun.sector === 3 && s.lastRun.bosses === 3 && s.lastRun.timeMs >= 240000 && s.lastRun.timeMs <= 480000 && openMs < 12000, `victory at ${(s.lastRun.timeMs / 1000).toFixed(1)} s sim, page ready in ${openMs} ms`)
    check('?dev=victory: meta banked (wins 1, bosses 3, bestSector 3, bestTimeMs = run time, runs 1)', s.meta.wins === 1 && s.meta.bosses === 3 && s.meta.bestSector === 3 && s.meta.bestTimeMs === s.lastRun.timeMs && s.meta.runs === 1 && s.meta.credits === s.lastRun.credits && s.lastRun.credits > 1000 && s.meta.lifetimeCredits === s.lastRun.credits, show(s.meta))
    check('?dev=victory: level 10+, kills 500+, bosses 3, seed 101', s.lastRun.level >= 10 && s.lastRun.kills >= 500 && s.level >= 10 && s.kills >= 500 && s.seed === 101, `lv${s.lastRun.level} ${s.lastRun.kills} kills`)
    check('?dev=victory DOM: summary visible with class victory (dead removed), stage data-mode 4', d.stageMode === '4' && d.overlays.summary && d.summary.victory && !d.summary.dead && !d.overlays.title && !d.overlays.levelup, show(d.overlays))
    check('?dev=victory copy: ALL THREE SECTORS CLEARED / RUN COMPLETE / RUN AGAIN', d.summary.kicker === 'ALL THREE SECTORS CLEARED' && d.summary.title === 'RUN COMPLETE' && d.summary.line === 'ALL THREE SECTORS ARE QUIET. FOR NOW.' && d.summary.retryLabel === 'RUN AGAIN', show({ k: d.summary.kicker, r: d.summary.retryLabel }))
    check('?dev=victory stats match lastRun', d.summary.sector === '3 / 3' && d.summary.time === clockFmt(s.lastRun.timeMs) && d.summary.level === String(s.lastRun.level) && d.summary.kills === commas(s.lastRun.kills) && d.summary.credits === '+' + commas(s.lastRun.credits) && d.summary.bosses === '3', show({ time: d.summary.time, credits: d.summary.credits }))
    const evs = await audioEventsOf(page)
    check('?dev=victory: victory + bossDown hooks received from the drained events', evs.includes('victory') && evs.includes('bossDown'), [...new Set(evs)].join(','))
    const tierV = await page.evaluate(() => { const S = window.VoidLanceScene.SHIPS; const st = window.__voidlance.getState(); const t = S.tierForState(st); const key = S.playerSprite(st.shipClass, t); return { t, key, sum: st.upgrades.reduce((a, b) => a + b, 0), loaded: !!window.VoidLanceScene.info().assets[key] } })
    check('?dev=victory: a full run of upgrades advances the hull tier (sum ≥ 9 → tier 4+, player_0_t4 in the field)', tierV.sum >= 9 && tierV.t === tierOfSum(tierV.sum) && tierV.t >= 4 && tierV.key === 'player_0_t' + tierV.t && tierV.loaded, show(tierV))
    const vLegacy = legacyRequests(pg.diag)
    check('?dev=victory: the victory run fetched no missiles/misc/stars assets', vLegacy.length === 0, vLegacy.slice(0, 3).join(',') || 'none')
    await shot(page, 'dev-victory.png')
    r = await rectsOf(page)
    await page.mouse.click(r.btnToTitle.cx, r.btnToTitle.cy)
    await sleep(300)
    b = await both(page)
    const s2 = b.s
    const d2 = b.d
    check('TITLE from victory: mode 0, title overlay up, record shows 1 win / best sector 3 / 3 / fastest win', s2.mode === 0 && d2.stageMode === '0' && d2.overlays.title && d2.hudVisible === false && d2.title.wins === '1' && d2.title.runs === '1' && d2.title.bestSector === '3 / 3' && d2.title.bestTime === clockFmt(s.lastRun.timeMs) && d2.title.credits === commas(s.lastRun.credits), show({ wins: d2.title.wins, best: d2.title.bestSector, fast: d2.title.bestTime }))
    checkClean('?dev=victory', pg.diag)
    await pg.context.close()
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 8. save/reload persistence, low-hull classes, bad envelopes
  // ═══════════════════════════════════════════════════════════════════════
  section('autosave → reload restores a mid-run snapshot; low-hull classes; bad envelopes')
  {
    const sv = await openPage({ settle: 300 })
    page = sv.page
    r = await rectsOf(page)
    await page.mouse.click(r.btnStart.cx, r.btnStart.cy)
    await sleep(300)
    await aimNearest(page)
    await sleep(1800) // let the 2 s autosave tick over
    const live = await snapOf(page)
    const envR = await envelopeOf(page)
    const decR = envR ? decodeSnapshot(envR.b64) : null
    check('autosave writes { b64 } with a 512-byte snapshot v1 while running', !!envR && Object.keys(envR).join() === 'b64' && !!decR && decR.version === 1 && decR.mode === 1 && decR.sector === 1 && decR.runShip === 0 && Math.abs(decR.runTimeMs - live.runTimeMs) < 2600, decR ? `saved runMs=${decR.runTimeMs} live=${live.runTimeMs}` : 'bad')
    await page.reload({ waitUntil: 'load' })
    await waitReady(page)
    await sleep(320)
    b = await both(page)
    s = b.s
    d = b.d
    check('reload mid-run: mode 1 restored (HUD up, title hidden), same seed/runs', s.mode === 1 && d.stageMode === '1' && d.hudVisible === true && !d.overlays.title && s.seed === live.seed && s.runTimeMs >= live.runTimeMs && s.runTimeMs < live.runTimeMs + 4000, show({ runMs: s.runTimeMs, seed: s.seed }))
    check('reload mid-run: hull/shield/level preserved and the run clock keeps advancing', s.player.hull === live.player.hull && s.player.shield === live.player.shield && s.level === live.level && s.kills >= live.kills && s.player.hull > 0, show({ hull: s.player.hull, shield: s.player.shield }))
    const c0 = await canvasStats(page)
    check('reload mid-run: field repopulates (canvas draws the arena, entities return)', c0.nonblank > 1500 && c0.cyan > 10, `nonblank=${c0.nonblank} cyan=${c0.cyan}`)

    // low-hull / no-shield state classes from a patched real save
    const base64 = await page.evaluate(() => {
      const sv2 = window.VoidLanceAdapter.save()
      let str = ''
      for (let i = 0; i < sv2.length; i++) str += String.fromCharCode(sv2[i])
      return btoa(str)
    })
    const lowB64 = patchSnapshot(base64, { hull: 23, shield: 0 })
    await seedInto(page, JSON.stringify({ b64: lowB64 }))
    // shield is 0 only for the first ~1 s after load (regen resumes), so put the
    // pointer on the canvas at once and sample state + reticle together
    await moveCanvas(page, 640, 420)
    await sleep(90)
    const lowSnap = await page.evaluate(() => ({ s: window.__voidlance.getState(), d: window.__voidlance.dom(), r: window.__voidlance.adapter.read(), ret: window.VoidLanceScene.info().reticle }))
    b = { s: lowSnap.s, d: lowSnap.d, r: lowSnap.r }
    s = b.s
    d = b.d
    check('low-hull save loads: hull 23 / 80 (28.8 % < 30 %), shield 0', s.mode === 1 && s.player.hull === 23 && s.player.hullMax === 80 && s.player.shield === 0, show({ hull: s.player.hull, shield: s.player.shield }))
    check('HUD low-hull + no-shield classes and bar widths (28.8%, 0%)', d.vitals.lowHull === true && d.vitals.noShield === true && d.vitals.hullNum === '23' && d.vitals.hullFill === pctOf(23 / 80) && d.vitals.shieldNum === '0' && d.vitals.shieldFill === '0%' && /low-hull/.test(d.vitals.cls) && /no-shield/.test(d.vitals.cls), show({ cls: d.vitals.cls, fill: d.vitals.hullFill }))
    check('reticle: shield offline (shield 0) → shieldDown true while it stays visible under the pointer', lowSnap.s.player.shield === 0 && lowSnap.ret.shieldDown === true && lowSnap.ret.visible === true && Math.abs(lowSnap.ret.x - 640) <= 2 && Math.abs(lowSnap.ret.y - 420) <= 2, show({ shield: lowSnap.s.player.shield, ret: lowSnap.ret }))
    const regen = await waitFor(page, (vl) => {
      const st = vl.getState()
      return !!(st && st.mode === 1 && st.player.shield > 0 && !vl.dom().vitals.noShield)
    }, 6000, 'shield regen clears no-shield').catch(() => -1)
    const dReg = await domOf(page)
    const sReg = await snapOf(page)
    const regRet = await page.evaluate(() => ({ st: window.VoidLanceAdapter.read(), ret: window.VoidLanceScene.info().reticle }))
    check('shield regenerates after the 2.4 s delay and clears no-shield (reticle shieldDown follows the shield)', regen >= 0 && sReg.player.shield > 0 && dReg.vitals.noShield === false && dReg.vitals.shieldFill !== '0%' && regRet.ret.shieldDown === (regRet.st.player.shield <= 0), `after ${regen} ms, shield=${sReg.player.shield}, shieldDown=${regRet.ret.shieldDown}`)

    // bad envelopes are rejected and boot fresh without errors
    const bads = [
      ['tiny b64', JSON.stringify({ b64: 'AAAA' })],
      ['non-json', 'not json at all'],
      ['zero snapshot', JSON.stringify({ b64: Buffer.alloc(512).toString('base64') })],
      ['wrong shape', JSON.stringify({ payload: { b64: base64 } })]
    ]
    let badOk = true
    const badDetail = []
    for (const [name, raw] of bads) {
      await seedInto(page, raw)
      await sleep(220)
      const st = await snapOf(page)
      const dm = await domOf(page)
      if (!(st.mode === 0 && dm.overlays.title && dm.stageMode === '0' && dm.title.credits === '0')) { badOk = false; badDetail.push(name + ':' + st.mode) }
    }
    check('malformed save envelopes are rejected → fresh title (4 bad payloads)', badOk, badDetail.join(',') || 'all 4 rejected')
    checkClean('save/reload page', sv.diag)
    await sv.context.close()
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 9. wasm failure path — readable inline message, no uncaught errors
  // ═══════════════════════════════════════════════════════════════════════
  section('wasm failure path')
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const { page: fp, diag } = await getPage(context)
    await fp.route('**/voidlance.wasm', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing' }))
    await fp.goto(`${baseUrl}/index.html`, { waitUntil: 'load' })
    await fp.waitForFunction(() => window.__voidlance && window.__voidlance.error(), null, { timeout: 10000 })
    const info = await fp.evaluate(() => ({ err: window.__voidlance.error(), ready: window.__voidlance.ready(), box: document.getElementById('vl-fatal') ? document.getElementById('vl-fatal').textContent : null, role: document.getElementById('vl-fatal') ? document.getElementById('vl-fatal').getAttribute('role') : null, dataset: document.documentElement.dataset.vlError || null }))
    check('missing wasm: adapter failure surfaces as error(), ready() stays false', typeof info.err === 'string' && info.err.length > 0 && /wasm/i.test(info.err) && info.ready === false, show(info.err))
    check('missing wasm: readable inline message (#vl-fatal alert) is shown on the page', !!info.box && /FAILED TO START/i.test(info.box) && info.role === 'alert' && info.dataset === info.err, show(info.box))
    check('missing wasm: no uncaught page errors / unhandled rejections', diag.pageErrors.length === 0, show(diag.pageErrors.slice(0, 2)))
    await context.close()
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 10. mobile 390×844 — compact layout
  // ═══════════════════════════════════════════════════════════════════════
  section('mobile 390×844 — compact layout, DPR 2 canvas, playable start')
  {
    const mob = await openPage({ viewport: { width: 390, height: 844 }, dpr: 2, touch: true, settle: 520 })
    page = mob.page
    await waitAssets(page)
    b = await both(page)
    d = b.d
    sc = await sceneOf(page)
    r = await rectsOf(page)
    const dims = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, iw: innerWidth, ih: innerHeight, canvasW: document.getElementById('game-canvas').width, canvasH: document.getElementById('game-canvas').height }))
    check('mobile: compact layout engaged (< 760 px wide), viewport has .compact', d.compact === true && (await page.evaluate(() => document.getElementById('viewport').classList.contains('compact'))))
    check('mobile: stage scales to the 390 px width at 16:9', near(r.stage.w, 390, 1.5) && near(r.stage.h, 219.4, 2) && r.stage.x <= 0.5 && r.stage.y <= 0.5, `${r.stage.w.toFixed(1)}×${r.stage.h.toFixed(1)}`)
    check('mobile: no horizontal overflow', dims.sw <= dims.iw + 1, `scrollWidth ${dims.sw} vs ${dims.iw}`)
    check('mobile: scene sizes the canvas at DPR 2 (2560×1440 backing) with dpr clamped to 2', sc.dpr === 2 && dims.canvasW === 2560 && dims.canvasH === 1440, `${dims.canvasW}×${dims.canvasH}`)
    check('mobile: title overlay rendered in compact mode', d.overlays.title && d.stageMode === '0')
    const c0 = await canvasStats(page)
    check('mobile: attract scene drawn', c0.nonblank > 2000, `nonblank=${c0.nonblank}`)
    await shot(page, 'mobile.png')
    // start a run through the START button (element click; touch controls are out of scope)
    await page.evaluate(() => document.getElementById('btn-start').click())
    await sleep(350)
    b = await both(page)
    s = b.s
    d = b.d
    await sleep(450)
    const sNext = await snapOf(page)
    const dims2 = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
    const r2 = await rectsOf(page)
    check('mobile: START works (mode 1, HUD visible, sim running)', s.mode === 1 && d.stageMode === '1' && d.hudVisible === true && !d.overlays.title && sNext.runTimeMs > s.runTimeMs + 250, `runMs ${s.runTimeMs}→${sNext.runTimeMs}`)
    check('mobile: layout still contained after start (stage width, no overflow)', near(r2.stage.w, 390, 1.5) && dims2.sw <= dims2.iw + 1, `${r2.stage.w.toFixed(1)}px, sw ${dims2.sw}`)
    checkClean('mobile', mob.diag)
    await mob.context.close()
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 11. reduced motion
  // ═══════════════════════════════════════════════════════════════════════
  section('prefers-reduced-motion')
  {
    const red = await openPage({ reducedMotion: 'reduce', settle: 400 })
    page = red.page
    b = await both(page)
    d = b.d
    sc = await sceneOf(page)
    check('reduced motion detected by HUD and scene', d.reduced === true && sc.reduced === true && (await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)))
    await sleep(220)
    const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)
    check('reduced motion: nothing is left looping in the DOM on the title', running === 0, `running=${running}`)
    r = await rectsOf(page)
    await page.mouse.click(r.btnStart.cx, r.btnStart.cy)
    await sleep(220)
    const a = await snapOf(page)
    await pointAt(page, 1, 0, 200) // aim right, then W = toward the aim
    await page.keyboard.down('w')
    await sleep(450)
    await page.keyboard.up('w')
    await sleep(40)
    const moved = await snapOf(page)
    const dx = moved.player.x - a.player.x
    await page.keyboard.press('Space')
    await sleep(160)
    const z = await snapOf(page)
    const c0 = await canvasStats(page)
    check('reduced motion: run starts, aim-relative thrust + dash still work', a.mode === 1 && moved.mode === 1 && dx > 30 && z.mode === 1 && z.player.dashCdMs > 0 && z.runTimeMs > a.runTimeMs + 300, `dx=${dx.toFixed(0)} cd=${z.player.dashCdMs}`)
    check('reduced motion: canvas still renders the arena', c0.nonblank > 1500 && c0.cyan > 10, `nonblank=${c0.nonblank}`)
    checkClean('reduced motion', red.diag)
    await red.context.close()
  }

  // ═══════════════════════════════════════════════════════════════════════
  // 12. screenshots
  // ═══════════════════════════════════════════════════════════════════════
  section('screenshots')
  const wanted = ['dev-title.png', 'dev-combat.png', 'dev-levelup.png', 'dev-boss.png', 'dev-dead.png', 'dev-victory.png', 'mobile.png']
  for (const f of wanted) {
    const p = join(SHOTS, f)
    check(`screenshot ${f} written`, existsSync(p) && statSync(p).size > 20000, existsSync(p) ? `${statSync(p).size} bytes` : 'missing')
  }

  exitCode = failures === 0 ? 0 : 1
} catch (err) {
  console.error('\nverification aborted:', err?.stack ?? err)
  exitCode = 1
} finally {
  try { await browser?.close() } catch {}
  server.kill('SIGTERM')
}

section('result')
if (exitCode === 0) console.log(`all browser checks passed (${total} checks)`)
else console.error(`${failures} of ${total} check(s) failed or verification aborted`)
process.exit(exitCode)
