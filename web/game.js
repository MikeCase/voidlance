// game.js — VoidLance front end: boot, adapter seam, input, HUD/overlays,
// save envelope and the frame loop. The canvas renderer lives in scene.js;
// every player-facing string lives in content.js; every rule lives behind
// window.VoidLanceAdapter (wasm_adapter.js over web/voidlance.wasm).
//
// Adapter seam (CONTRACT.md §4, web/README.md):
//   adapter.ready              Promise
//   adapter.open()             fresh frame (title, fresh meta)
//   adapter.step(nowMs, cmd, a, b) -> u32; bit 0 = snapshot-facing state changed
//       0 INPUT (a = buttons, b = packed aim) · 1 CHOOSE (slot) · 2 REROLL
//       3 START (ship, seed) · 4 BUY_META · 5 SELECT_SHIP (unlock path)
//       6 ABANDON · 7 DISMISS
//   adapter.read()             State (CONTRACT §4)
//   adapter.entities()         { count, list } px units
//   adapter.events()           [{type, a, b, x, y, c}] px units (drains)
//   adapter.constants()        Meta (1024-byte meta blob, camelCase)
//   adapter.save() / load()    512-byte snapshot v1
//   adapter.devScenario(name)  ?dev=title|combat|levelup|boss|dead|victory
//
// Pause is page-owned: while paused the sim clock stops (clockBase is shifted
// on resume), step() is not called, scene.draw gets dt 0 and #pause-screen is
// shown. The wasm core only ever sees a monotonic clock.
//
// Controls: WASD / arrows are thrust in the aim frame (W = toward the mouse
// aim, S = away, A/D = strafe), sent to CMD_INPUT as an analog i8 world vector
// (bit24 flag); the dash follows the same thrust vector.
'use strict'

;(function () {
  const U = window.VL_CONTENT
  const Scene = window.VoidLanceScene
  const SAVE_KEY = 'voidlance.save.v1'
  const CMD = { INPUT: 0, CHOOSE: 1, REROLL: 2, START: 3, BUY_META: 4, SELECT_SHIP: 5, ABANDON: 6, DISMISS: 7 }
  const STATUS_DIRTY = 1
  const AUTOSAVE_MS = 2000
  const DIRTY_SAVE_DELAY_MS = 150
  const BTN = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, DASH: 16 }
  const W = 1280
  const H = 720
  const WORLD_W = 1600
  const WORLD_H = 900
  const DEV_NAMES = ['title', 'combat', 'levelup', 'boss', 'dead', 'victory']

  const $ = (id) => document.getElementById(id)
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
  const pct = (frac) => {
    let f = Number(frac)
    if (!isFinite(f)) f = 0
    f = clamp(f, 0, 1)
    return (Math.round(f * 1000) / 10) + '%'
  }

  const S = {
    adapter: null, constants: null, state: null, booted: false, fatal: false, error: null,
    dev: null, reduced: false, compact: false,
    paused: false, pausedAt: 0, clockBase: 0,
    mode: -1,
    keys: { up: false, down: false, left: false, right: false },
    dashLatch: false,
    mouse: { has: false, x: 0, y: 0 },
    aimVec: { x: 1, y: 0 },          // unit vector of the aim sent to the core (default facing: right)
    aimLast: 0, buttons: 0, aimPacked: 0,
    lastFrame: 0, lastSave: 0, saveDirty: false, dirtyAt: 0,
    titleSig: '', offerSig: '', summarySig: ''
  }
  const D = {}

  // ── tiny cached DOM writers ───────────────────────────────────────────────
  function setText(el, s) { if (el && el._vlText !== s) { el._vlText = s; el.textContent = s } }
  function setWidth(el, s) { if (el && el._vlW !== s) { el._vlW = s; el.style.width = s } }
  function setClass(el, cls, on) {
    on = !!on
    if (el && el['_vlC_' + cls] !== on) { el['_vlC_' + cls] = on; el.classList.toggle(cls, on) }
  }
  function setHidden(el, on) { on = !!on; if (el && el.hidden !== on) el.hidden = on }
  function setAttr(el, name, v) {
    if (el && el['_vlA_' + name] !== v) { el['_vlA_' + name] = v; el.setAttribute(name, v) }
  }
  function setDisabled(el, on) { on = !!on; if (el && el.disabled !== on) el.disabled = on }
  function setPips(pips, max, onCount) {
    if (!pips) return
    const ms = String(max)
    if (pips.dataset.max !== ms) pips.dataset.max = ms
    const kids = pips.children
    for (let k = 0; k < kids.length; k++) setClass(kids[k], 'on', k < onCount)
  }

  // ── audio hooks ───────────────────────────────────────────────────────────
  function audioLayer() { return window.VoidLanceAudio || null }
  function sound(name) {
    const a = audioLayer()
    if (a && typeof a.event === 'function') { try { a.event(name) } catch (err) { /* audio is optional */ } }
  }
  function soundMuted() { const a = audioLayer(); return !!(a && a.muted) }
  function syncSoundUi() {
    if (!D.sound) return
    const muted = soundMuted()
    setText(D.soundLabel, muted ? U.sound.off : U.sound.on)
    setClass(D.sound, 'muted', muted)
    setAttr(D.sound, 'aria-pressed', muted ? 'false' : 'true')
    setAttr(D.sound, 'aria-label', muted ? U.sound.ariaOff : U.sound.ariaOn)
  }
  function toggleSound() {
    const a = audioLayer()
    if (a && typeof a.toggle === 'function') { try { a.toggle() } catch (err) { /* optional */ } }
    else if (a && typeof a.setMuted === 'function') { try { a.setMuted(!a.muted) } catch (err) { /* optional */ } }
    syncSoundUi()
  }

  // ── DOM cache + listeners ─────────────────────────────────────────────────
  function buildDom() {
    D.viewport = $('viewport')
    D.stage = $('stage')
    D.canvas = $('game-canvas')
    D.title = $('title-screen')
    D.levelup = $('levelup-screen')
    D.pause = $('pause-screen')
    D.summary = $('summary-screen')

    D.hud = $('hud')
    D.vitals = $('hud-vitals')
    D.hudSector = $('hud-sector')
    D.hudRun = $('hud-run')
    D.hullFill = $('hull-fill'); D.hullNum = $('hull-num')
    D.shieldFill = $('shield-fill'); D.shieldNum = $('shield-num')
    D.dashFill = $('dash-fill'); D.dashState = $('dash-state')
    D.sectorLabel = $('sector-label'); D.sectorPhase = $('sector-phase'); D.sectorTimer = $('sector-timer'); D.waveFill = $('wave-fill')
    D.bossName = $('boss-name'); D.bossPct = $('boss-pct'); D.bossFill = $('boss-fill')
    D.statKills = $('stat-kills'); D.statCredits = $('stat-credits'); D.statTime = $('stat-time')
    D.levelNum = $('level-num'); D.xpFill = $('xp-fill'); D.rerollCount = $('reroll-count')

    D.sound = $('sound-toggle'); D.soundLabel = $('snd-label')

    D.titleCredits = $('title-credits')
    D.metaRuns = $('meta-runs'); D.metaWins = $('meta-wins')
    D.metaBestSector = $('meta-best-sector'); D.metaBestTime = $('meta-best-time')
    D.btnStart = $('btn-start'); D.startLabel = $('btn-start-label')

    D.ships = []
    for (let i = 0; i < 3; i++) {
      D.ships.push({
        card: $('ship-' + i),
        name: $('ship-' + i + '-name'),
        role: $('ship-' + i + '-role'),
        hull: $('ship-' + i + '-hull'),
        hullNum: $('ship-' + i + '-hull-num'),
        shield: $('ship-' + i + '-shield'),
        shieldNum: $('ship-' + i + '-shield-num'),
        speed: $('ship-' + i + '-speed'),
        speedNum: $('ship-' + i + '-speed-num'),
        dmg: $('ship-' + i + '-dmg'),
        dmgNum: $('ship-' + i + '-dmg-num'),
        btn: $('ship-' + i + '-btn')
      })
    }
    D.metas = []
    for (let i = 0; i < 7; i++) {
      const btn = $('btn-meta-' + i)
      D.metas.push({
        row: $('meta-row-' + i),
        name: $('meta-' + i + '-name'),
        desc: $('meta-' + i + '-desc'),
        pips: $('meta-' + i + '-pips'),
        btn: btn,
        btnLabel: btn ? btn.querySelector('.meta-buy-label') : null,
        cost: $('meta-' + i + '-cost')
      })
    }

    D.luKicker = $('lu-kicker'); D.luTitle = $('lu-title'); D.luPending = $('lu-pending')
    D.offers = []
    for (let i = 0; i < 3; i++) {
      D.offers.push({
        card: $('offer-' + i),
        tag: $('offer-' + i + '-tag'),
        name: $('offer-' + i + '-name'),
        pips: $('offer-' + i + '-pips'),
        effect: $('offer-' + i + '-effect')
      })
    }
    D.btnReroll = $('btn-reroll'); D.rerollLabel = $('reroll-label'); D.rerollLeft = $('reroll-left')

    D.btnResume = $('btn-resume'); D.btnAbandon = $('btn-abandon')
    D.btnRetry = $('btn-retry'); D.btnRetryLabel = $('btn-retry-label'); D.btnToTitle = $('btn-to-title')

    D.sum = {
      kicker: $('sum-kicker'), title: $('sum-title'), line: $('sum-line'),
      sector: $('sum-sector'), time: $('sum-time'), level: $('sum-level'),
      kills: $('sum-kills'), credits: $('sum-credits'), bosses: $('sum-bosses')
    }

    // ── buttons → commands ──
    wireClick(D.btnStart, () => doStart())
    for (let i = 0; i < 3; i++) wireClick(D.ships[i].card, () => doSelectShip(i))
    for (let i = 0; i < 7; i++) wireClick(D.metas[i].btn, () => doBuyMeta(i))
    for (let i = 0; i < 3; i++) wireClick(D.offers[i].card, () => doChoose(i))
    wireClick(D.btnReroll, () => doReroll())
    wireClick(D.btnRetry, () => doStart())
    wireClick(D.btnToTitle, () => doDismiss())
    wireClick(D.btnResume, () => resume())
    wireClick(D.btnAbandon, () => doAbandon())
    wireClick(D.sound, () => toggleSound())
  }

  function wireClick(el, fn) {
    if (!el) return
    el.addEventListener('click', (e) => {
      try { el.blur() } catch (err) { /* ignore */ }
      fn(e)
    })
  }

  // Copy that never changes during play, pulled from content.js so index.html
  // isn't the second source of truth.
  function applyStaticCopy() {
    setText($('title-kicker'), U.titleScreen.kicker)
    setText($('title-tagline'), U.titleScreen.tagline)
    setText($('title-note'), U.titleScreen.note)
    setAttr($('title-logo'), 'aria-label', U.title)
    setText($('ship-picker-title'), U.titleScreen.shipTitle)
    setText($('meta-shop-title'), U.titleScreen.refitTitle)
    const sub = document.querySelector('#meta-shop .panel-sub')
    if (sub) setText(sub, U.titleScreen.refitSub)
    setText(D.startLabel, U.titleScreen.start)
    const startSub = document.querySelector('#btn-start .btn-sub')
    if (startSub) setText(startSub, U.titleScreen.startSub)
    const rec = document.querySelectorAll('.title-record span i')
    const recLabels = [U.titleScreen.record.runs, U.titleScreen.record.wins, U.titleScreen.record.best, U.titleScreen.record.fastest]
    for (let i = 0; i < rec.length; i++) if (recLabels[i]) setText(rec[i], recLabels[i])
    setText($('pause-kicker'), U.pause.kicker)
    setText($('pause-title'), U.pause.title)
    setText($('pause-note'), U.pause.note)
    const resumeSpan = D.btnResume ? D.btnResume.querySelector('span') : null
    if (resumeSpan) setText(resumeSpan, U.pause.resume)
    const abandonSpan = D.btnAbandon ? D.btnAbandon.querySelector('span') : null
    if (abandonSpan) setText(abandonSpan, U.pause.abandon)
    setText(D.luTitle, U.levelup.title)
    setText(D.rerollLabel, U.levelup.reroll)
    const toTitleSpan = D.btnToTitle ? D.btnToTitle.querySelector('span') : null
    if (toTitleSpan) setText(toTitleSpan, U.summary.toTitle)
    const dts = document.querySelectorAll('#summary-screen .sum-stats div')
    const statLabels = [U.summary.stats.sector, U.summary.stats.time, U.summary.stats.level, U.summary.stats.kills, U.summary.stats.credits, U.summary.stats.bosses]
    for (let i = 0; i < dts.length; i++) {
      const dt = dts[i].querySelector('dt')
      if (dt && statLabels[i]) setText(dt, statLabels[i])
    }
    for (let i = 0; i < 3; i++) if (D.offers[i].tag) setText(D.offers[i].tag, U.levelup.newTag)
    setAttr(D.canvas, 'aria-label', U.aria.canvas)
  }

  // ── adapter commands / state pull ─────────────────────────────────────────
  // The sim clock ticks with performance.now() while running and freezes at
  // pausedAt while paused (resume() shifts clockBase by the paused duration).
  function simNow() {
    const pnow = S.paused ? S.pausedAt : performance.now()
    return Math.max(1, Math.round(pnow + S.clockBase))
  }

  function send(cmd, a, b) {
    if (!S.adapter || S.fatal) return 0
    let r = 0
    try { r = S.adapter.step(simNow(), cmd, a | 0, (b || 0) >>> 0) >>> 0 } catch (err) { fatal(err); return 0 }
    if (r & STATUS_DIRTY) {
      markDirty()
      pullAndSync()
    }
    return r
  }

  function pullAndSync() {
    let st = null
    try { st = S.adapter.read() } catch (err) { fatal(err); return }
    if (!st) return
    applyState(st)
  }

  function markDirty() {
    S.saveDirty = true
    S.dirtyAt = performance.now()
  }

  // ── DOM sync: everything derived from State + constants ───────────────────
  function syncHud(st) {
    const p = st.player
    const hf = p.hullMax > 0 ? clamp(p.hull / p.hullMax, 0, 1) : 0
    setWidth(D.hullFill, pct(hf))
    setText(D.hullNum, String(Math.round(p.hull)))
    const sf = p.shieldMax > 0 ? clamp(p.shield / p.shieldMax, 0, 1) : 0
    setWidth(D.shieldFill, pct(sf))
    setText(D.shieldNum, String(Math.round(p.shield)))
    const dashReady = p.dashCdMs <= 0
    const df = dashReady ? 1 : clamp(1 - p.dashCdMs / Math.max(1, p.dashCdMaxMs), 0, 1)
    setWidth(D.dashFill, pct(df))
    setText(D.dashState, dashReady ? U.hud.dashReady : U.hud.dashCooling(p.dashCdMs))
    setClass(D.vitals, 'low-hull', p.hullMax > 0 && hf < 0.3)
    setClass(D.vitals, 'no-shield', p.shield <= 0)
    setClass(D.vitals, 'dash-ready', dashReady)
    setAttr(D.vitals, 'aria-label', U.aria.vitals(p.hull, p.hullMax, p.shield, p.shieldMax))

    const sectors = S.constants.sectors || []
    const total = S.constants.header.sectorCount || sectors.length || 3
    const secRow = sectors[clamp((st.sector | 0) - 1, 0, Math.max(0, sectors.length - 1))] || null
    const waveMs = secRow ? secRow.waveMs : 0
    const boss = !!st.flags.bossActive
    setText(D.sectorLabel, U.hud.sector(st.sector, total))
    setText(D.sectorPhase, boss ? U.hud.phaseBoss : U.hud.phaseWave)
    setText(D.sectorTimer, boss ? U.fmt.clock(0) : U.fmt.clock(Math.max(0, waveMs - st.sectorTimeMs)))
    setWidth(D.waveFill, pct(waveMs > 0 ? clamp(st.sectorTimeMs / waveMs, 0, 1) : 0))
    const bname = U.bossName(st.sector)
    setText(D.bossName, bname)
    const bfrac = st.boss.maxHp > 0 ? clamp(st.boss.hp / st.boss.maxHp, 0, 1) : 0
    setText(D.bossPct, U.hud.bossPct(bfrac))
    setWidth(D.bossFill, pct(bfrac))
    setClass(D.hudSector, 'boss', boss)
    setAttr(D.hudSector, 'aria-label', boss ? U.aria.bossBar(bname, bfrac) : U.hud.sector(st.sector, total))

    setText(D.statKills, U.fmt.commas(st.kills))
    setText(D.statCredits, U.fmt.commas(st.creditsEarned))
    setText(D.statTime, U.fmt.clock(st.runTimeMs))
    setText(D.levelNum, U.hud.level(st.level))
    setWidth(D.xpFill, pct(st.xpNext > 0 ? clamp(st.xp / st.xpNext, 0, 1) : 0))
    setText(D.rerollCount, U.hud.reroll(st.rerolls))
    setClass(D.hudRun, 'no-rerolls', st.rerolls <= 0)
  }

  function titleSig(st) {
    const m = st.meta
    return [m.credits, m.ranks.join('.'), m.shipsUnlocked.map((b) => (b ? 1 : 0)).join(''), m.shipSelected,
      m.runs, m.wins, m.bestSector, m.bestTimeMs].join('|')
  }

  function syncTitle(st) {
    const sig = titleSig(st)
    if (sig === S.titleSig) return
    S.titleSig = sig
    const m = st.meta
    const C = S.constants
    setText($('title-credits'), U.fmt.commas(m.credits))
    setText(D.metaRuns, U.fmt.commas(m.runs))
    setText(D.metaWins, U.fmt.commas(m.wins))
    setText(D.metaBestSector, U.titleScreen.bestSector(m.bestSector, C.header.sectorCount || 3))
    setText(D.metaBestTime, U.titleScreen.fastest(m.bestTimeMs))

    const ships = C.ships || []
    let maxHull = 1, maxShield = 1, maxSpeed = 1, maxDmg = 1
    for (const s of ships) {
      if (s.hull > maxHull) maxHull = s.hull
      if (s.shield > maxShield) maxShield = s.shield
      if (s.speedPct > maxSpeed) maxSpeed = s.speedPct
      if (s.dmgPct > maxDmg) maxDmg = s.dmgPct
    }
    for (let i = 0; i < 3; i++) {
      const el = D.ships[i]
      const row = ships[i] || ships[0] || { unlockCost: 0, hull: 80, shield: 40, speedPct: 100, dmgPct: 100 }
      const selected = m.shipSelected === i
      const unlocked = !!m.shipsUnlocked[i]
      const cost = row.unlockCost
      const poor = !unlocked && m.credits < cost
      setClass(el.card, 'is-selected', selected)
      setClass(el.card, 'is-locked', !unlocked)
      setClass(el.card, 'is-poor', poor)
      setAttr(el.card, 'aria-pressed', selected ? 'true' : 'false')
      setText(el.name, U.shipName(i))
      setText(el.role, U.shipRole(i))
      setWidth(el.hull, pct(row.hull / maxHull)); setText(el.hullNum, String(row.hull))
      setWidth(el.shield, pct(row.shield / maxShield)); setText(el.shieldNum, String(row.shield))
      setWidth(el.speed, pct(row.speedPct / maxSpeed)); setText(el.speedNum, row.speedPct + '%')
      setWidth(el.dmg, pct(row.dmgPct / maxDmg)); setText(el.dmgNum, row.dmgPct + '%')
      const label = selected ? U.buttons.selected : unlocked ? U.buttons.select : U.buttons.unlock(cost)
      setText(el.btn, label)
      setAttr(el.card, 'aria-label', U.shipCardAria(U.shipName(i), label))
    }

    const metas = C.metaUpgrades || []
    for (let i = 0; i < 7; i++) {
      const el = D.metas[i]
      const row = metas[i]
      if (!row) continue
      const rank = m.ranks[i] | 0
      const maxed = rank >= row.maxRank
      const nextCost = maxed ? 0 : row.costs[rank]
      const poor = !maxed && m.credits < nextCost
      setClass(el.row, 'is-max', maxed)
      setClass(el.row, 'is-poor', poor)
      setText(el.name, U.metaName(i))
      setText(el.desc, U.metaDesc(i))
      setPips(el.pips, row.maxRank, rank)
      setDisabled(el.btn, maxed || poor)
      setText(el.btnLabel, maxed ? U.buttons.maxed : U.buttons.buy)
      setText(el.cost, U.fmt.commas(maxed ? 0 : nextCost))
    }
  }

  function offerSig(st) {
    return [st.mode, st.level, st.pendingLevels, st.rerolls, st.offers.join('.'), st.upgrades.join('.')].join('|')
  }

  function syncOffers(st) {
    const sig = offerSig(st)
    if (sig === S.offerSig) return
    S.offerSig = sig
    const C = S.constants
    setText(D.luKicker, U.levelup.kicker(st.level))
    setText(D.luTitle, U.levelup.title)
    setHidden(D.luPending, !(st.pendingLevels > 1))
    setText(D.luPending, U.levelup.pending(st.pendingLevels))
    for (let slot = 0; slot < 3; slot++) {
      const el = D.offers[slot]
      const id = st.offers[slot]
      if (id === null || id === undefined) {
        el.card.dataset.upg = '99'
        setClass(el.card, 'is-empty', true)
        setClass(el.card, 'is-new', false)
        setText(el.name, '—')
        setText(el.effect, '')
        setAttr(el.card, 'aria-label', U.aria.levelupOffer(slot, '—'))
        continue
      }
      const up = (C.upgrades && C.upgrades[id]) || { maxRank: 1 }
      const rank = st.upgrades[id] | 0
      const nextRank = rank + 1
      el.card.dataset.upg = String(id)
      setClass(el.card, 'is-empty', false)
      setClass(el.card, 'is-new', rank === 0)
      setText(el.tag, U.levelup.newTag)
      setText(el.name, U.upgradeName(id))
      setText(el.effect, U.upgradeEffect(id))
      setPips(el.pips, up.maxRank, nextRank)
      setAttr(el.card, 'aria-label', U.aria.levelupOffer(slot, U.upgradeName(id)))
    }
    setDisabled(D.btnReroll, st.rerolls <= 0)
    setText(D.rerollLabel, st.rerolls > 0 ? U.levelup.reroll : U.levelup.rerollOut)
    setText(D.rerollLeft, U.levelup.rerollLeft(st.rerolls))
    setAttr(D.btnReroll, 'aria-label', U.aria.reroll(st.rerolls))
  }

  function summarySig(st) {
    const l = st.lastRun
    return [st.mode, l.kills, l.sector, l.credits, l.victory ? 1 : 0, l.timeMs, l.level, l.bosses].join('|')
  }

  function syncSummary(st) {
    const sig = summarySig(st)
    if (sig === S.summarySig) return
    S.summarySig = sig
    const victory = st.mode === 4
    const lr = st.lastRun
    const V = victory ? U.summary.victory : U.summary.dead
    setClass(D.summary, 'dead', !victory)
    setClass(D.summary, 'victory', victory)
    setText(D.sum.kicker, victory ? V.kicker : V.kicker(lr.sector))
    setText(D.sum.title, V.title)
    setText(D.sum.line, V.line)
    setText(D.sum.sector, U.summary.sectorOf(lr.sector, S.constants.header.sectorCount || 3))
    setText(D.sum.time, U.fmt.clock(lr.timeMs))
    setText(D.sum.level, String(lr.level))
    setText(D.sum.kills, U.summary.killsOf(lr.kills))
    setText(D.sum.credits, U.summary.creditsBanked(lr.credits))
    setText(D.sum.bosses, String(lr.bosses))
    setText(D.btnRetryLabel, V.retry)
  }

  function applyVisibility(mode) {
    const ds = String(mode)
    if (D.stage.dataset.mode !== ds) D.stage.dataset.mode = ds
    const pauseOn = S.paused && (mode === 1 || mode === 2)
    setHidden(D.title, mode !== 0)
    setHidden(D.levelup, !(mode === 2 && !S.paused))
    setHidden(D.pause, !pauseOn)
    setHidden(D.summary, !(mode === 3 || mode === 4))
  }

  function applyState(st) {
    S.state = st
    const mode = st.mode | 0
    if (mode !== S.mode) {
      if (S.mode !== -1) markDirty()
      S.mode = mode
    }
    if (mode === 0) syncTitle(st)
    if (mode === 2) syncOffers(st)
    if (mode === 3 || mode === 4) syncSummary(st)
    syncHud(st)
    applyVisibility(mode)
  }

  // ── events → audio / nothing else (scene gets them via draw) ──────────────
  function onEvent(e) {
    switch (e.type) {
      case 0: sound('shoot'); break
      case 1: if (e.a === 3) sound('hit'); break
      case 2: sound('kill'); break
      case 3: sound('playerHit'); break
      case 4: sound('dash'); break
      case 5: sound('pickup'); break
      case 6: sound('levelUp'); break
      case 7: sound('bossSpawn'); break
      case 8: sound('bossDown'); break
      case 9: sound('upgrade'); break
      case 10: sound('victory'); break
      case 11: sound('death'); break
      case 12: sound('upgrade'); break
      case 13: sound('reroll'); break
      case 14: sound('buy'); break
      case 15: sound('shipSelect'); break
      case 17: sound('enemyShot'); break
      case 18: sound('shieldBreak'); break
      default: break
    }
  }

  // ── player actions ────────────────────────────────────────────────────────
  function freshSeed() {
    try {
      const a = new Uint32Array(1)
      window.crypto.getRandomValues(a)
      if (a[0] !== 0) return a[0] >>> 0
    } catch (err) { /* fall through */ }
    const s = (Math.random() * 0xffffffff) >>> 0
    return s || 0x564f4944
  }

  function doStart() {
    const st = S.state
    if (!st) return
    const mode = st.mode | 0
    if (mode !== 0 && mode !== 3 && mode !== 4) return
    sound('click')
    S.dashLatch = false
    S.keys.up = S.keys.down = S.keys.left = S.keys.right = false
    send(CMD.START, st.meta.shipSelected | 0, freshSeed())
    if (S.state && S.state.mode === 1) persist()
  }

  function doSelectShip(i) {
    const st = S.state
    if (!st || st.mode !== 0) return
    const r = send(CMD.SELECT_SHIP, i)
    if (!r) sound('click')
    else persist()
  }

  function doBuyMeta(i) {
    const st = S.state
    if (!st || st.mode !== 0) return
    const r = send(CMD.BUY_META, i)
    if (!r) sound('click')
    else persist()
  }

  function doChoose(slot) {
    const st = S.state
    if (!st || st.mode !== 2 || S.paused) return
    if (slot < 0 || slot > 2) return
    send(CMD.CHOOSE, slot)
  }

  function doReroll() {
    const st = S.state
    if (!st || st.mode !== 2 || S.paused) return
    const r = send(CMD.REROLL, 0)
    if (!r) sound('click')
  }

  function doDismiss() {
    const st = S.state
    if (!st) return
    const mode = st.mode | 0
    if (mode !== 3 && mode !== 4) return
    send(CMD.DISMISS, 0)
    persist()
  }

  function doAbandon() {
    const st = S.state
    if (!st) return
    const mode = st.mode | 0
    if (mode !== 1 && mode !== 2) return
    if (S.paused) resume()
    send(CMD.ABANDON, 0)
    persist()
  }

  // ── pause (page-owned) ────────────────────────────────────────────────────
  function canPause() {
    return !!(S.state && (S.state.mode === 1 || S.state.mode === 2))
  }
  function pause() {
    if (S.paused || !canPause()) return
    S.paused = true
    S.pausedAt = performance.now()
    S.dashLatch = false
    if (S.state) applyVisibility(S.state.mode)
    persist()
  }
  function resume() {
    if (!S.paused) return
    S.paused = false
    S.clockBase -= (performance.now() - S.pausedAt)
    if (S.state) applyVisibility(S.state.mode)
  }
  function togglePause() { if (S.paused) resume(); else pause() }

  // ── input ─────────────────────────────────────────────────────────────────
  // CMD_INPUT `a` word (web/README.md, CONTRACT §3 amendment):
  //   bits 8..15  i8 move_x (world space, two's complement)
  //   bits 16..23 i8 move_y
  //   bit 24      0x01000000 analog-move-present (zero vector = no movement)
  //   bit 4       dash edge (consumed on the first tick of the call)
  // WASD / arrows are thrust in the aim frame: with forward f = aim unit and
  // right r = (-f.y, f.x), the local stick (lx = D - A, ly = W - S) gives
  // world thrust v = f * ly + r * lx, normalised and quantised to i8.
  const ANALOG_FLAG = 0x01000000
  function packAnalogI8(ax, ay) {
    let x = Math.round(ax * 127)
    let y = Math.round(ay * 127)
    if (x > 127) x = 127
    else if (x < -127) x = -127
    if (y > 127) y = 127
    else if (y < -127) y = -127
    return (((x & 0xff) << 8) | ((y & 0xff) << 16)) >>> 0
  }
  function inputWord() {
    let word = ANALOG_FLAG
    const lx = (S.keys.right ? 1 : 0) - (S.keys.left ? 1 : 0)
    const ly = (S.keys.up ? 1 : 0) - (S.keys.down ? 1 : 0)
    if (lx !== 0 || ly !== 0) {
      const fx = S.aimVec.x
      const fy = S.aimVec.y
      let vx = fx * ly - fy * lx // f * ly + r * lx  (r = (-fy, fx))
      let vy = fy * ly + fx * lx
      const len = Math.sqrt(vx * vx + vy * vy)
      if (len > 0) {
        vx /= len
        vy /= len
        word |= packAnalogI8(vx, vy)
      }
    }
    if (S.dashLatch) word |= BTN.DASH
    return word >>> 0
  }

  function packAim(dx, dy) {
    let x = Math.round(Number(dx) || 0)
    let y = Math.round(Number(dy) || 0)
    if (x > 32767) x = 32767
    else if (x < -32767) x = -32767
    if (y > 32767) y = 32767
    else if (y < -32767) y = -32767
    return ((x & 0xffff) | ((y & 0xffff) << 16)) >>> 0
  }

  function aimForFrame(st) {
    if (!st || st.mode !== 1) return 0 // (0,0) keeps the core's previous aim
    if (!S.mouse.has || !D.canvas) return S.aimLast
    const r = D.canvas.getBoundingClientRect()
    if (!r.width || !r.height) return S.aimLast
    const lx = (S.mouse.x - r.left) * (W / r.width)
    const ly = (S.mouse.y - r.top) * (H / r.height)
    const p = st.player
    const camX = clamp(p.x - W / 2, 0, WORLD_W - W)
    const camY = clamp(p.y - H / 2, 0, WORLD_H - H)
    const dx = camX + lx - p.x
    const dy = camY + ly - p.y
    if (dx === 0 && dy === 0) return 0 // core keeps its previous aim
    const len = Math.sqrt(dx * dx + dy * dy)
    if (len > 0) { S.aimVec.x = dx / len; S.aimVec.y = dy / len }
    const packed = packAim(dx, dy)
    S.aimLast = packed
    return packed
  }

  function clearKeys() { S.keys.up = S.keys.down = S.keys.left = S.keys.right = false }

  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const k = e.key
    const lower = k.length === 1 ? k.toLowerCase() : k

    if (lower === 'm') { e.preventDefault(); if (!e.repeat) toggleSound(); return }

    if (lower === 'w' || k === 'ArrowUp') { S.keys.up = true; e.preventDefault(); return }
    if (lower === 's' || k === 'ArrowDown') { S.keys.down = true; e.preventDefault(); return }
    if (lower === 'a' || k === 'ArrowLeft') { S.keys.left = true; e.preventDefault(); return }
    if (lower === 'd' || k === 'ArrowRight') { S.keys.right = true; e.preventDefault(); return }

    if (k === ' ' || e.code === 'Space') {
      e.preventDefault()
      if (!e.repeat && !S.paused && S.state && S.state.mode === 1) S.dashLatch = true
      return
    }

    if (lower === 'p' || k === 'Escape') {
      if (e.repeat) return
      if (S.paused) { e.preventDefault(); resume(); return }
      if (canPause()) { e.preventDefault(); pause(); return }
      if (k === 'Escape' && S.state && (S.state.mode === 3 || S.state.mode === 4)) { e.preventDefault(); doDismiss() }
      return
    }

    if (k === 'Enter') {
      if (e.repeat) return
      if (S.state && (S.state.mode === 0 || S.state.mode === 3 || S.state.mode === 4)) { e.preventDefault(); doStart() }
      return
    }

    if (S.state && S.state.mode === 2 && !S.paused) {
      if (lower === '1' || lower === '2' || lower === '3') { e.preventDefault(); if (!e.repeat) doChoose(Number(lower) - 1); return }
      if (lower === 'r') { e.preventDefault(); if (!e.repeat) doReroll(); return }
    }
  }

  function onKeyUp(e) {
    const k = e.key
    const lower = k.length === 1 ? k.toLowerCase() : k
    if (lower === 'w' || k === 'ArrowUp') S.keys.up = false
    else if (lower === 's' || k === 'ArrowDown') S.keys.down = false
    else if (lower === 'a' || k === 'ArrowLeft') S.keys.left = false
    else if (lower === 'd' || k === 'ArrowRight') S.keys.right = false
  }

  function onMouseMove(e) {
    S.mouse.has = true
    S.mouse.x = e.clientX
    S.mouse.y = e.clientY
  }

  // ── fit ───────────────────────────────────────────────────────────────────
  function fit() {
    const vw = window.innerWidth, vh = window.innerHeight
    const compact = vw < 760
    S.compact = compact
    if (D.viewport) D.viewport.classList.toggle('compact', compact)
    const s = Math.min(vw / W, vh / H)
    if (D.stage) D.stage.style.transform = 'scale(' + s.toFixed(5) + ')'
  }

  // ── save envelope ({ b64 } → 512-byte snapshot) ───────────────────────────
  function bytesToB64(u8) {
    let s = ''
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i])
    return btoa(s)
  }
  function b64ToBytes(b64) {
    const bin = atob(b64)
    const u = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i)
    return u
  }
  function persist() {
    if (!S.adapter || !S.booted || S.fatal || S.dev) return
    try {
      const bytes = S.adapter.save()
      if (!bytes || bytes.length !== 512) return
      localStorage.setItem(SAVE_KEY, JSON.stringify({ b64: bytesToB64(bytes) }))
      S.saveDirty = false
      S.lastSave = performance.now()
    } catch (err) { /* storage unavailable: play on without saving */ }
  }
  function restoreSave() {
    let raw = null
    try { raw = localStorage.getItem(SAVE_KEY) } catch (err) { return false }
    if (!raw) return false
    try {
      const env = JSON.parse(raw)
      if (!env || typeof env.b64 !== 'string') return false
      const bytes = b64ToBytes(env.b64)
      if (bytes.length !== 512) return false
      return S.adapter.load(bytes) === true
    } catch (err) { return false }
  }

  // ── frame loop ────────────────────────────────────────────────────────────
  function frame() {
    if (S.fatal) return
    const pnow = performance.now()
    const dt = S.lastFrame ? clamp(pnow - S.lastFrame, 0, 100) : 16
    S.lastFrame = pnow
    if (!S.paused) {
      const aim = aimForFrame(S.state) // refreshes S.aimVec for this frame
      const word = inputWord()
      S.dashLatch = false
      S.buttons = word
      S.aimPacked = aim
      try { S.adapter.step(simNow(), CMD.INPUT, word, aim) } catch (err) { fatal(err); return }
    }
    let st = null
    try { st = S.adapter.read() } catch (err) { fatal(err); return }
    if (st) applyState(st)
    let ents = null
    let events = []
    try {
      ents = S.adapter.entities()
      events = S.adapter.events()
    } catch (err) { fatal(err); return }

    for (let i = 0; i < events.length; i++) onEvent(events[i])

    // autosave: shortly after a meaningful change, and periodically during play
    if (!S.dev) {
      if (S.saveDirty && pnow - S.dirtyAt >= DIRTY_SAVE_DELAY_MS) persist()
      else if (pnow - S.lastSave >= AUTOSAVE_MS) persist()
    }

    try {
      Scene.draw({ nowMs: pnow, state: st || S.state, entities: ents, events: events }, S.paused ? 0 : dt)
    } catch (err) { fatal(err); return }
    window.requestAnimationFrame(frame)
  }

  // ── fatal error: inline readable message, never an uncaught throw ─────────
  function fatal(err) {
    if (S.fatal) return
    S.fatal = true
    S.error = String(err && err.message ? err.message : err)
    try { document.documentElement.dataset.vlError = S.error } catch (e2) { /* ignore */ }
    try {
      let box = document.getElementById('vl-fatal')
      if (!box) {
        box = document.createElement('div')
        box.id = 'vl-fatal'
        box.setAttribute('role', 'alert')
        box.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:99999;' +
          'max-width:520px;padding:18px 22px;background:#061016;color:#b9fff8;text-align:center;' +
          'border:1px solid rgba(126,222,232,.4);box-shadow:0 18px 50px rgba(0,0,0,.6);' +
          'font:14px/1.5 "ElvPx12",ui-monospace,monospace;letter-spacing:.06em;'
        document.body.appendChild(box)
      }
      box.textContent = 'VOIDLANCE FAILED TO START · ' + S.error + ' · SERVE THIS FOLDER OVER HTTP (./PLAY.SH) AND RELOAD.'
    } catch (e3) { /* nothing else we can do */ }
  }

  // ── boot ──────────────────────────────────────────────────────────────────
  async function boot() {
    S.reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    const params = new URLSearchParams(location.search)
    const devParam = params.get('dev')
    S.dev = devParam && DEV_NAMES.indexOf(devParam.toLowerCase()) >= 0 ? devParam.toLowerCase() : null

    S.adapter = window.VoidLanceAdapter
    if (!S.adapter) throw new Error('window.VoidLanceAdapter is missing')
    if (S.adapter.ready && typeof S.adapter.ready.then === 'function') await S.adapter.ready
    S.adapter.open()
    S.constants = S.adapter.constants()

    buildDom()
    applyStaticCopy()
    syncSoundUi()
    if (!Scene || typeof Scene.mount !== 'function') throw new Error('window.VoidLanceScene is missing')
    if (!Scene.mount(D.canvas, S.constants)) throw new Error('scene mount failed')
    fit()
    window.addEventListener('resize', fit)
    window.addEventListener('orientationchange', fit)

    // fonts are local; wait briefly so the first painted frame has them
    try {
      if (document.fonts && document.fonts.load) {
        await Promise.all(['12px "Departure Mono"', '30px ElvPx10', '14px ElvPx12', '14px ElvPx14'].map((f) => document.fonts.load(f).catch(() => null)))
      }
    } catch (err) { /* system fallback is fine */ }

    if (S.dev) {
      const res = await S.adapter.devScenario(S.dev)
      if (res && typeof res === 'object' && typeof res.clock === 'number') {
        // Continue the live sim clock from the scenario's virtual timestamp.
        S.clockBase = res.clock - performance.now()
      }
    } else {
      if (!restoreSave()) S.adapter.open()
    }

    S.lastFrame = 0
    S.lastSave = performance.now()
    const st = S.adapter.read()
    if (st) {
      applyVisibility(st.mode | 0)
      applyState(st)
    }
    S.booted = true

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('pointermove', onMouseMove, { passive: true })
    window.addEventListener('blur', clearKeys)
    window.addEventListener('pagehide', () => { if (!S.dev) persist() })
    window.addEventListener('beforeunload', () => { if (!S.dev) persist() })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (!S.paused && canPause()) pause()
        if (!S.dev) persist()
      }
    })

    window.requestAnimationFrame(frame)
  }

  // ── verification surface (verify_ui.mjs) ──────────────────────────────────
  function domState() {
    const overlays = {
      title: !!(D.title && !D.title.hidden),
      levelup: !!(D.levelup && !D.levelup.hidden),
      pause: !!(D.pause && !D.pause.hidden),
      summary: !!(D.summary && !D.summary.hidden)
    }
    let hudVisible = false
    try {
      const cs = getComputedStyle(D.hud)
      hudVisible = cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0
    } catch (err) { /* ignore */ }
    return {
      stageMode: D.stage ? D.stage.dataset.mode : null,
      overlays: overlays,
      hudVisible: hudVisible,
      paused: S.paused,
      compact: S.compact,
      reduced: S.reduced,
      vitals: {
        hullFill: D.hullFill ? D.hullFill.style.width : '',
        hullNum: D.hullNum ? D.hullNum.textContent : '',
        shieldFill: D.shieldFill ? D.shieldFill.style.width : '',
        shieldNum: D.shieldNum ? D.shieldNum.textContent : '',
        dashFill: D.dashFill ? D.dashFill.style.width : '',
        dashState: D.dashState ? D.dashState.textContent : '',
        cls: D.vitals ? D.vitals.className : '',
        lowHull: !!(D.vitals && D.vitals.classList.contains('low-hull')),
        noShield: !!(D.vitals && D.vitals.classList.contains('no-shield')),
        dashReady: !!(D.vitals && D.vitals.classList.contains('dash-ready')),
        aria: D.vitals ? D.vitals.getAttribute('aria-label') : null
      },
      sector: {
        label: D.sectorLabel ? D.sectorLabel.textContent : '',
        phase: D.sectorPhase ? D.sectorPhase.textContent : '',
        timer: D.sectorTimer ? D.sectorTimer.textContent : '',
        waveFill: D.waveFill ? D.waveFill.style.width : '',
        bossName: D.bossName ? D.bossName.textContent : '',
        bossPct: D.bossPct ? D.bossPct.textContent : '',
        bossFill: D.bossFill ? D.bossFill.style.width : '',
        boss: !!(D.hudSector && D.hudSector.classList.contains('boss')),
        aria: D.hudSector ? D.hudSector.getAttribute('aria-label') : null
      },
      run: {
        kills: D.statKills ? D.statKills.textContent : '',
        credits: D.statCredits ? D.statCredits.textContent : '',
        time: D.statTime ? D.statTime.textContent : '',
        levelNum: D.levelNum ? D.levelNum.textContent : '',
        xpFill: D.xpFill ? D.xpFill.style.width : '',
        rerollCount: D.rerollCount ? D.rerollCount.textContent : '',
        noRerolls: !!(D.hudRun && D.hudRun.classList.contains('no-rerolls'))
      },
      title: {
        credits: D.titleCredits ? D.titleCredits.textContent : '',
        runs: D.metaRuns ? D.metaRuns.textContent : '',
        wins: D.metaWins ? D.metaWins.textContent : '',
        bestSector: D.metaBestSector ? D.metaBestSector.textContent : '',
        bestTime: D.metaBestTime ? D.metaBestTime.textContent : '',
        ships: D.ships.map((s) => ({
          cls: s.card ? s.card.className : '',
          selected: !!(s.card && s.card.classList.contains('is-selected')),
          locked: !!(s.card && s.card.classList.contains('is-locked')),
          poor: !!(s.card && s.card.classList.contains('is-poor')),
          pressed: s.card ? s.card.getAttribute('aria-pressed') : null,
          aria: s.card ? s.card.getAttribute('aria-label') : null,
          name: s.name ? s.name.textContent : '',
          role: s.role ? s.role.textContent : '',
          hullNum: s.hullNum ? s.hullNum.textContent : '',
          shieldNum: s.shieldNum ? s.shieldNum.textContent : '',
          speedNum: s.speedNum ? s.speedNum.textContent : '',
          dmgNum: s.dmgNum ? s.dmgNum.textContent : '',
          btn: s.btn ? s.btn.textContent : ''
        })),
        metas: D.metas.map((m) => ({
          cls: m.row ? m.row.className : '',
          maxed: !!(m.row && m.row.classList.contains('is-max')),
          poor: !!(m.row && m.row.classList.contains('is-poor')),
          disabled: !!(m.btn && m.btn.disabled),
          label: m.btnLabel ? m.btnLabel.textContent : '',
          cost: m.cost ? m.cost.textContent : '',
          costShown: !!(m.cost && getComputedStyle(m.cost).display !== 'none'),
          name: m.name ? m.name.textContent : '',
          desc: m.desc ? m.desc.textContent : '',
          pipsOn: m.pips ? Array.prototype.filter.call(m.pips.children, (k) => k.classList.contains('on')).length : 0,
          pipsMax: m.pips ? m.pips.dataset.max : ''
        }))
      },
      levelup: {
        kicker: D.luKicker ? D.luKicker.textContent : '',
        title: D.luTitle ? D.luTitle.textContent : '',
        pendingHidden: !!(D.luPending && D.luPending.hidden),
        pending: D.luPending ? D.luPending.textContent : '',
        offers: D.offers.map((o) => ({
          upg: o.card ? o.card.dataset.upg : '',
          cls: o.card ? o.card.className : '',
          name: o.name ? o.name.textContent : '',
          effect: o.effect ? o.effect.textContent : '',
          empty: !!(o.card && o.card.classList.contains('is-empty')),
          isNew: !!(o.card && o.card.classList.contains('is-new')),
          pipsOn: o.pips ? Array.prototype.filter.call(o.pips.children, (k) => k.classList.contains('on')).length : 0,
          pipsMax: o.pips ? o.pips.dataset.max : '',
          aria: o.card ? o.card.getAttribute('aria-label') : null
        })),
        rerollDisabled: !!(D.btnReroll && D.btnReroll.disabled),
        rerollLabel: D.rerollLabel ? D.rerollLabel.textContent : '',
        rerollLeft: D.rerollLeft ? D.rerollLeft.textContent : '',
        rerollAria: D.btnReroll ? D.btnReroll.getAttribute('aria-label') : null
      },
      summary: {
        cls: D.summary ? D.summary.className : '',
        dead: !!(D.summary && D.summary.classList.contains('dead')),
        victory: !!(D.summary && D.summary.classList.contains('victory')),
        kicker: D.sum.kicker ? D.sum.kicker.textContent : '',
        title: D.sum.title ? D.sum.title.textContent : '',
        line: D.sum.line ? D.sum.line.textContent : '',
        sector: D.sum.sector ? D.sum.sector.textContent : '',
        time: D.sum.time ? D.sum.time.textContent : '',
        level: D.sum.level ? D.sum.level.textContent : '',
        kills: D.sum.kills ? D.sum.kills.textContent : '',
        credits: D.sum.credits ? D.sum.credits.textContent : '',
        bosses: D.sum.bosses ? D.sum.bosses.textContent : '',
        retryLabel: D.btnRetryLabel ? D.btnRetryLabel.textContent : ''
      },
      sound: {
        label: D.soundLabel ? D.soundLabel.textContent : '',
        muted: !!(D.sound && D.sound.classList.contains('muted')),
        pressed: D.sound ? D.sound.getAttribute('aria-pressed') : null,
        aria: D.sound ? D.sound.getAttribute('aria-label') : null,
        isMuted: soundMuted()
      }
    }
  }

  function rectOf(el) {
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }
  }
  function rects() {
    return {
      stage: rectOf(D.stage), canvas: rectOf(D.canvas), viewport: rectOf(D.viewport),
      btnStart: rectOf(D.btnStart), sound: rectOf(D.sound),
      ships: D.ships.map((s) => rectOf(s.card)),
      metaBtns: D.metas.map((m) => rectOf(m.btn)),
      metaRows: D.metas.map((m) => rectOf(m.row)),
      offers: D.offers.map((o) => rectOf(o.card)),
      btnReroll: rectOf(D.btnReroll), btnRetry: rectOf(D.btnRetry), btnToTitle: rectOf(D.btnToTitle),
      btnResume: rectOf(D.btnResume), btnAbandon: rectOf(D.btnAbandon)
    }
  }
  function audioState() {
    const a = audioLayer()
    const st = a && typeof a.state === 'function' ? a.state() : {}
    const out = { available: !!a, unlocked: !!st.unlocked, muted: !!(a && a.muted) }
    for (const k of Object.keys(st)) if (!(k in out)) out[k] = st[k]
    return out
  }

  window.__voidlance = {
    storageKey: SAVE_KEY,
    get adapter() { return S.adapter || window.VoidLanceAdapter || null },
    scene: Scene,
    get audio() { return audioLayer() },
    ready: () => S.booted && !S.fatal,
    error: () => S.error,
    dev: () => S.dev,
    getState: () => S.state,
    getConstants: () => S.constants,
    refresh: () => { pullAndSync(); return S.state },
    dom: () => domState(),
    rects: () => rects(),
    sceneInfo: () => (Scene && typeof Scene.info === 'function' ? Scene.info() : null),
    audioEvents: () => (window.VoidLanceAudio && window.VoidLanceAudio.events ? window.VoidLanceAudio.events.slice() : []),
    audioState: () => audioState(),
    envelope: () => { try { return JSON.parse(localStorage.getItem(SAVE_KEY) || 'null') } catch (err) { return null } },
    persist: () => { persist(); return true },
    paused: () => S.paused,
    setPaused: (v) => { if (v) pause(); else resume(); return S.paused },
    clock: () => ({ now: simNow(), clockBase: S.clockBase, paused: S.paused }),
    packAim: (dx, dy) => packAim(dx, dy),
    lastInput: () => ({ word: S.buttons >>> 0, aim: S.aimPacked >>> 0, aimVec: { x: S.aimVec.x, y: S.aimVec.y } }),
    selectors: () => ({
      title: D.title ? D.title.hidden : null,
      levelup: D.levelup ? D.levelup.hidden : null,
      pause: D.pause ? D.pause.hidden : null,
      summary: D.summary ? D.summary.hidden : null
    })
  }

  boot().catch((err) => { fatal(err) })
})()
