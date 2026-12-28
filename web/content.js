// content.js — every player-facing string for VoidLance.
//
// House voice: terse, confident, a little dry. HUD labels are one or two words.
// Effect lines are one thought, broken over at most two lines with "\n" (the
// offer card sets white-space: pre-line). Numbers that depend on a retune are
// passed in by the caller; the builders here only format them.
'use strict'

;(function () {
  function commas(n) {
    var s = String(Math.round(Number(n) || 0))
    return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  }
  // "M:SS" — run timer, wave timer, fastest win.
  function clock(ms) {
    var s = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
    var m = Math.floor(s / 60)
    var r = s % 60
    return m + ':' + (r < 10 ? '0' : '') + r
  }
  // "1.4S" — dash cooldown readout.
  function secs(ms) { return (Math.max(0, Number(ms) || 0) / 1000).toFixed(1) + 'S' }
  function signed(n) { return (Number(n) >= 0 ? '+' : '') + commas(n) }
  function pct(frac) { return Math.round(Math.max(0, Math.min(1, Number(frac) || 0)) * 100) + '%' }

  var VC = {
    title: 'VOIDLANCE',
    fmt: { commas: commas, clock: clock, secs: secs, signed: signed, pct: pct },

    // ── ships (id 0..2) ────────────────────────────────────────────────────
    ships: [
      { name: 'INTERCEPTOR', role: 'BALANCED' },
      { name: 'JUGGERNAUT', role: 'HEAVY' },
      { name: 'PHANTOM', role: 'GLASS DART' }
    ],
    shipName: function (id, fallback) { return (this.ships[id] && this.ships[id].name) || fallback || 'SHIP' },
    shipRole: function (id, fallback) { return (this.ships[id] && this.ships[id].role) || fallback || '' },
    shipStats: { hull: 'HULL', shield: 'SHLD', speed: 'SPEED', dmg: 'GUNS' },

    // ── in-run upgrades (id 0..9) ──────────────────────────────────────────
    upgrades: [
      { name: 'TWIN CANNON', effect: '+1 FORWARD BOLT LANE' },
      { name: 'SPREAD SHOT', effect: '+1 SIDE PELLET\n70% DAMAGE EACH' },
      { name: 'PIERCING LANCE', effect: '+1 PIERCE\n+12% BOLT DAMAGE' },
      { name: 'RAPID FIRE', effect: 'FIRE INTERVAL ×0.88' },
      { name: 'MISSILE RACK', effect: '+1 HOMING MISSILE\nEVERY 2.4 S' },
      { name: 'REAR TURRET', effect: '+1 REAR STREAM\n70% DAMAGE' },
      { name: 'SHIELD CAPACITOR', effect: '+12 MAX SHIELD\n+2/S REGEN' },
      { name: 'HULL PLATING', effect: '+20 MAX HULL\nHEALS 20 ON PICK' },
      { name: 'THRUSTER', effect: '+10% MOVE SPEED\nDASH CD ×0.88' },
      { name: 'TRACTOR BEAM', effect: '+28% MAGNET RADIUS\n+10% XP GAIN' }
    ],
    upgradeName: function (id, fallback) { return (this.upgrades[id] && this.upgrades[id].name) || fallback || 'UPGRADE' },
    upgradeEffect: function (id, fallback) { return (this.upgrades[id] && this.upgrades[id].effect) || fallback || '' },

    // ── meta upgrades (id 0..6) ────────────────────────────────────────────
    metas: [
      { name: 'REINFORCED FRAME', desc: '+10 STARTING HULL' },
      { name: 'SHIELD MATRIX', desc: '+8 STARTING SHIELD' },
      { name: 'OVERCHARGED GUNS', desc: '+5% ALL DAMAGE' },
      { name: 'AFTERBURNER', desc: '+4% MOVE SPEED' },
      { name: 'SCAVENGER', desc: '+10% CREDITS' },
      { name: 'REROLL MODULE', desc: '+1 STARTING REROLL' },
      { name: 'HEAD START', desc: '+8% XP GAIN' }
    ],
    metaName: function (id, fallback) { return (this.metas[id] && this.metas[id].name) || fallback || 'UPGRADE' },
    metaDesc: function (id, fallback) { return (this.metas[id] && this.metas[id].desc) || fallback || '' },
    metaIndex: function (id) { var n = Number(id) + 1; return (n < 10 ? '0' : '') + n },

    // ── enemies and bosses ─────────────────────────────────────────────────
    enemies: ['SCOUT', 'FIGHTER', 'CRUISER', 'BOSS'],
    bossNames: ['ASH WARDEN', 'THE HOLLOW CHOIR', 'THE VOID TYRANT'],
    enemyName: function (kind, fallback) { return this.enemies[kind] || fallback || 'CONTACT' },
    bossName: function (sector) {
      var i = Math.max(0, Math.min(this.bossNames.length - 1, (Number(sector) || 1) - 1))
      return this.bossNames[i]
    },

    // ── HUD ────────────────────────────────────────────────────────────────
    hud: {
      hull: 'HULL',
      shield: 'SHIELD',
      dash: 'DASH',
      dashReady: 'READY',
      dashCooling: function (ms) { return secs(ms) },
      sector: function (sector, total) { return 'SECTOR ' + sector + ' / ' + (total || 3) },
      phaseWave: 'WAVE',
      phaseBoss: 'BOSS',
      kills: 'KILLS',
      credits: 'CREDITS',
      time: 'TIME',
      level: function (lv) { return 'LV ' + (lv || 1) },
      reroll: function (n) { return '×' + Math.max(0, Number(n) || 0) },
      bossPct: function (frac) { return pct(frac) }
    },

    // ── key hints (bottom-left strip + aria) ───────────────────────────────
    keys: [
      { k: 'WASD', t: 'MOVE' },
      { k: 'MOUSE', t: 'AIM' },
      { k: 'SPACE', t: 'DASH' },
      { k: 'P', t: 'PAUSE' },
      { k: 'M', t: 'MUTE' }
    ],
    keyHints: function () {
      var out = []
      for (var i = 0; i < this.keys.length; i++) out.push(this.keys[i].t)
      return out.join(' · ')
    },

    // ── sound toggle ───────────────────────────────────────────────────────
    sound: {
      on: 'SOUND ON',
      off: 'MUTED',
      ariaOn: 'Sound on. Press M to mute.',
      ariaOff: 'Sound muted. Press M to unmute.'
    },

    // ── title overlay ──────────────────────────────────────────────────────
    titleScreen: {
      kicker: 'TWIN-STICK SURVIVOR',
      alpha: 'ALPHA',
      alphaNote: 'EARLY ALPHA BUILD — EXPECT ROUGH EDGES',
      // one-line attribution footer on the title screen (see THIRD-PARTY-NOTICES.md)
      creditsLine: 'ART CRAFTPIX · LASERS WENREXA (CC0) · FONTS DEPARTURE MONO (OFL) / ELV PIXELS BY ELVGAMES',
      logoTop: 'VOID',
      logoBottom: 'LANCE',
      tagline: 'ONE SHIP. THREE SECTORS.\nNO BACKUP.',
      note: 'AUTO-FIRE IS ON. YOU STEER, AIM, AND DASH.',
      start: 'START RUN',
      startSub: 'ENTER',
      credits: 'CREDITS',
      creditNote: 'BANKED AT RUN END',
      shipTitle: 'SELECT SHIP',
      refitTitle: 'REFIT BAY',
      refitSub: 'PERMANENT UPGRADES',
      record: {
        runs: 'RUNS',
        wins: 'WINS',
        best: 'BEST SECTOR',
        fastest: 'FASTEST WIN'
      },
      fastestNone: '—',
      fastest: function (ms) { return ms > 0 ? clock(ms) : '—' },
      bestSector: function (sector, total) { return sector > 0 ? sector + ' / ' + (total || 3) : '—' }
    },

    // ── buttons shared by title and overlays ───────────────────────────────
    buttons: {
      select: 'SELECT',
      selected: 'SELECTED',
      unlock: function (cost) { return 'UNLOCK ' + commas(cost) },
      buy: 'BUY',
      maxed: 'MAX',
      start: 'START RUN',
      resume: 'RESUME',
      abandon: 'ABANDON RUN',
      retry: 'RETRY',
      runAgain: 'RUN AGAIN',
      toTitle: 'TITLE'
    },
    shipCardAria: function (name, state) { return name + ', ' + state },

    // ── level-up overlay ───────────────────────────────────────────────────
    levelup: {
      kicker: function (level) { return 'LEVEL ' + (level || 1) },
      title: 'CHOOSE AN UPGRADE',
      pending: function (n) { return '+' + Math.max(0, Number(n) || 0) + ' MORE WAITING' },
      reroll: 'REROLL',
      rerollOut: 'NO REROLLS',
      rerollLeft: function (n) { return '×' + Math.max(0, Number(n) || 0) },
      hotkey: function (slot) { return String(Number(slot) + 1) },
      newTag: 'NEW',
      take: 'TAKE IT',
      rankAria: function (name, nextRank, maxRank) { return name + ', rank ' + nextRank + ' of ' + maxRank }
    },

    // ── pause overlay ──────────────────────────────────────────────────────
    pause: {
      kicker: 'RUN SUSPENDED',
      title: 'PAUSED',
      resume: 'RESUME',
      abandon: 'ABANDON RUN',
      note: 'ABANDON BANKS CREDITS AND ENDS THE RUN.'
    },

    // ── death / victory summary ────────────────────────────────────────────
    summary: {
      dead: {
        kicker: function (sector) { return 'RUN ENDED · SECTOR ' + (sector || 1) + ' OF 3' },
        title: 'SIGNAL LOST',
        line: "HULL GAVE OUT. THE VOID DIDN'T NOTICE.",
        retry: 'RETRY'
      },
      victory: {
        kicker: 'ALL THREE SECTORS CLEARED',
        title: 'RUN COMPLETE',
        line: 'ALL THREE SECTORS ARE QUIET. FOR NOW.',
        retry: 'RUN AGAIN'
      },
      stats: {
        sector: 'SECTOR REACHED',
        time: 'TIME',
        level: 'LEVEL',
        kills: 'KILLS',
        credits: 'CREDITS BANKED',
        bosses: 'BOSSES DOWN'
      },
      sectorOf: function (sector, total) { return (sector || 1) + ' / ' + (total || 3) },
      creditsBanked: function (n) { return '+' + commas(n) },
      killsOf: function (n) { return commas(n) },
      toTitle: 'TITLE'
    },

    // ── accessibility labels for live regions and hotkey buttons ───────────
    aria: {
      canvas: 'VoidLance arena: your ship at the centre, hostiles in red, pickups in gold',
      bossBar: function (name, frac) { return name + ' hull ' + pct(frac) },
      levelupOffer: function (slot, name) { return 'Upgrade ' + (slot + 1) + ': ' + name },
      reroll: function (n) { return n > 0 ? 'Reroll offers, ' + n + ' left' : 'No rerolls left' },
      vitals: function (hull, hullMax, shield, shieldMax) { return 'Hull ' + Math.round(hull) + ' of ' + Math.round(hullMax) + ', shield ' + Math.round(shield) + ' of ' + Math.round(shieldMax) }
    }
  }

  window.VL_CONTENT = VC
})()
