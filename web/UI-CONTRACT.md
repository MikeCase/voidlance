# VoidLance — UI contract (Lane C → Lane D wiring)

Everything in this file is what `web/game.js` (Lane D) needs to drive the shell
built by Lane C: `index.html`, `style.css`, `content.js`, `scene.js`, `fonts/`.
Nothing here touches the wasm ABI — see `web/README.md` for that.

---

## 1. Aesthetic statement

**Cold vacuum, hot contact.** The arena is near-black space (`#020609`–`#051016`,
procedural stars + a teal nebula wash). Every piece of UI is a steel instrument
panel: dark translucent plate, hairline cyan line (`rgba(126,222,232,.2)`),
clipped corners, tabular pixel numerals.

- **One friendly accent:** cyan/teal `#3ef0e0` (hi `#b9fff8`, lo `#12949a`).
  Player ship, friendly bars, highlights, level-up cards.
- **One hostile accent:** ember `#ff5a33` (hi `#ffb066`). Enemy tint, boss bar,
  damage vignette, death summary, low-hull warnings.
- **One resource accent:** gold `#ffcf5c`. Credits, XP, reroll count.
- **Type — two pixel-grid faces, one job each:**
  - **Departure Mono** (`--font-ui`; OFL 1.1, © 2022–2024 Helena Zhang) is the
    instrument face: every HUD label and number, ship card, meta row, button,
    chip, the key strip, level-up cards, pause and summary copy, and the
    compact dock notice. It is a pixel-grid mono built for dense UI — advance
    0.636 em, caps 0.727 em, optically centred in any line box, crisp from
    11 px up. Sizes in use: 11 / 12 / 14 / 16 / 20 / 24 / 28 px. **11 px is
    the floor for UI copy; do not go smaller.** Upper-case throughout.
  - **Elv Pixels** (`--font-display`, ElvPx10 only) is the display face, 30 px
    and up: the VOID / LANCE logo (70 px), START RUN (30 px), and the overlay
    headers CHOOSE AN UPGRADE / SIGNAL LOST / RUN COMPLETE (40 px) and PAUSED
    (60 px). ElvPx12 / ElvPx14 stay registered though no CSS rule uses them:
    `game.js` force-loads all three Elv faces at boot, draws its inline
    start-failure box in ElvPx12, and `verify_ui.mjs` checks all three
    families resolve.
  - Line heights are set per rule (Departure Mono: 1.15–1.3 for single lines,
    1.65–1.7 for the tagline and offer effects). Caps centre themselves in
    the line box, so there are no optical `top` nudges any more — don't add
    any for Departure Mono text.
  - Glyphs: Departure Mono covers Latin, `· × — – − … • ° ≈ →`; ElvPx10
    (display) has no `→ ▶ ◈` and should stay on ASCII. Keep mono-width in
    mind: 11 px ≈ 7 px/char, 12 px ≈ 7.6, 14 px ≈ 8.9, 16 px ≈ 10.2,
    24 px ≈ 15.3, 28 px ≈ 17.8. Helper classes for any node you add:
    `.t-xs` (11 px), `.t-sm` (12 px), `.t-md` (14 px), `.t-lg` (16 px) — all
    Departure Mono — and `.t-display` for ElvPx10.
- **Motion:** restrained. One staggered reveal on the title, card lift on
  hover, a blinking low-hull label, canvas flashes/shake in the arena, and the
  in-run reticle's fire kick / idle breathing on the canvas (§6.6).
  No looping decorative animation in the DOM.
- **Not present, on purpose:** no emoji, no gradient-purple, no rounded cards
  with a coloured left stripe, no external fonts/images/requests.

Design review stills (synthetic data, rendered from a throwaway stub — not the
live game): `web/screenshots/ui-title-progress.png`, `ui-combat.png`,
`ui-boss.png`, `ui-levelup.png`, `ui-pause.png`, `ui-dead.png`, `ui-victory.png`.

---

## 2. Files and load order

```
web/
  index.html        shell + all overlays (static defaults = a fresh save)
  style.css         all layout, states, marks
  favicon.svg       cyan diamond mark (linked from <head>, served as image/svg+xml)
  content.js        window.VL_CONTENT  — every player-facing string + builders
  scene.js          window.VoidLanceScene — canvas renderer
  fonts/            departure-mono-regular.woff2/.otf + departure-mono-LICENSE.txt (SIL OFL 1.1) — UI face
                    elv-pixels-10/12/14.ttf + elv-pixels-LICENSE.txt — display face (12/14 stay
                    registered only because game.js force-loads them and verify_ui checks them)
  UI-CONTRACT.md    this file
  assets/           Lane B kit: ships/ (craftpix space ships) + lasers/ (CC0 laser pack);
                    no missiles/, misc/ or stars_bg.png any more (see §6.4)
  wasm_adapter.js   Lane D
  audio.js          Lane D
  game.js           Lane D
```

`index.html` already loads, in this order: `content.js`, `scene.js`,
`wasm_adapter.js`, `audio.js`, `game.js` (all at the end of `<body>`). The last
three 404 until Lane D lands; that is expected.

`?dev=title|combat|levelup|boss|dead|victory` is parsed by `game.js` and mapped
to `adapter.devScenario(name)` — nothing in Lane C reads the query string.

---

## 3. Mode model, and how overlays are shown/hidden

Two independent switches, both driven by `game.js`:

| Switch | Where | Effect |
|---|---|---|
| `data-mode` attribute | `#stage` (`"0"`..`"4"`) | CSS hides `#hud` when `data-mode="0"` (title). Set it every time `state.mode` changes (and once at boot: `stage.dataset.mode = String(state.mode)`). |
| `hidden` attribute on each overlay | `#title-screen`, `#levelup-screen`, `#pause-screen`, `#summary-screen` | Shows/hides that overlay. **Use `el.hidden = true/false`.** The static HTML marks the closed overlays with the `hidden` attribute only. CSS also defines `.hidden { display:none !important }` as an alternative for nodes you create, but never put both on the same element: clearing the attribute does not clear a class. |

Overlay visibility by state (what `game.js` should apply):

| Situation | `data-mode` | `#title-screen` | `#levelup-screen` | `#pause-screen` | `#summary-screen` |
|---|---|---|---|---|---|
| mode 0 (title) | `0` | shown | hidden | hidden | hidden |
| mode 1 (run) | `1` | hidden | hidden | hidden (shown only if paused) | hidden |
| mode 2 (level up) | `2` | hidden | shown | hidden | hidden |
| mode 3 (dead) | `3` | hidden | hidden | hidden | shown, class `dead` |
| mode 4 (victory) | `4` | hidden | hidden | hidden | shown, class `victory` |
| paused during mode 1 | keep `1` | hidden | hidden | **shown** | hidden |
| paused during mode 2 (optional) | keep `2` | hidden | keep shown, or hide while paused | **shown** if you pause in level-up | hidden |

Notes:
- Pause is **page-owned**: `state.mode` stays `1` (or `2`) while paused. While
  paused, keep calling `scene.draw(frame, 0)` (dt 0 freezes particles and
  shake decay; ambient shimmer still moves) and stop advancing the sim clock.
  `P` (or `Esc`) toggles pause in mode 1/2; `Esc` while paused resumes.
- `#sound-toggle` is always visible (z-index above overlays), so mute works in
  every mode.
- The title overlay's left column is transparent on purpose: the canvas draws
  the ambient attract scene (two friendly ships and a hostile fighter trading
  lazy fire) behind it. In mode 0 pass whatever you have for `entities` (empty
  list is fine) and `events` (empty).

---

## 4. DOM reference

Every id below exists in `index.html` with that exact spelling (173 ids).
"Set" = what `game.js` writes; classes toggled are marked `«class»`.

### 4.1 Stage

| Id | Element | Notes |
|---|---|---|
| `viewport` | `div` | Fixed full-window flex box, dark radial letterbox background. `game.js` adds `compact` when `innerWidth < 760`. |
| `stage` | `div` | 1280×720, scaled by `game.js` `fit()` (§10). Carries `data-mode`. |
| `game-canvas` | `canvas` | `<canvas id="game-canvas" width="1280" height="720">`. `scene.mount()` owns the backing-store size (DPR ≤ 2) — **never assign `canvas.width/height` in `game.js`**. |
| `lens` | `div` | Decorative scanlines + vignette, above canvas, below UI. No JS. |
| `mobile-note` | `aside` | Compact-only dock plate shown **below** the stage (the "docked viewport" rail + desktop notice). Hidden by CSS everywhere except `#viewport.compact`; no JS ever touches it. See §8. |

### 4.2 HUD (`#hud`, hidden by CSS while `data-mode="0"`)

**`#hud-vitals`** `section.hud-cluster` `«low-hull»` `«no-shield»` `«dash-ready»`

| Id | Text / value | When |
|---|---|---|
| `hull-fill` | `style.width = pct(player.hull / player.hullMax)` | every frame |
| `hull-num` | `Math.round(player.hull)` | every frame |
| `shield-fill` | `style.width = pct(player.shield / player.shieldMax)` | every frame |
| `shield-num` | `Math.round(player.shield)` | every frame |
| `dash-fill` | `style.width = pct(1 - player.dashCdMs / player.dashCdMaxMs)` (100 % when `dashCdMs <= 0`) | every frame |
| `dash-state` | `VL_CONTENT.hud.dashReady` (`READY`) when `dashCdMs <= 0`, else `VL_CONTENT.hud.dashCooling(ms)` (`"1.4S"`) | every frame |

Class toggles on `#hud-vitals`: `low-hull` when `hull / hullMax < 0.3` (ember
bar + blinking label + ember frame), `no-shield` when `shield <= 0`,
`dash-ready` when `dashCdMs <= 0`.
Percent helper: `pct(frac)` = `Math.max(0, Math.min(100, frac*100)) + '%'`.

**`#hud-sector`** `section.hud-cluster` `«boss»`

| Id | Wave phase (`flags.bossActive == false`) | Boss phase (`flags.bossActive == true`) |
|---|---|---|
| `sector-label` | `VL_CONTENT.hud.sector(state.sector, 3)` → `SECTOR 1 / 3` | same |
| `sector-phase` | `VL_CONTENT.hud.phaseWave` (`WAVE`) | `VL_CONTENT.hud.phaseBoss` (`BOSS`) |
| `sector-timer` | `VL_CONTENT.fmt.clock(waveMs - state.sectorTimeMs)` — remaining wave time (`waveMs = constants.sectors[sector-1].waveMs`; the tuned build is 75000/85000/95000 ms — always read it from `constants`, the old contract defaults 60000/70000/80000 are now stale) | write `0:00` (the timer stays visible in the top row next to the `BOSS` chip) |
| `wave-fill` | `style.width = pct(state.sectorTimeMs / waveMs)` (`.when-wave` bar) | hidden by CSS |
| `boss-name` | (hidden) | `VL_CONTENT.bossName(state.sector)` → `ASH WARDEN`, `THE HOLLOW CHOIR`, `THE VOID TYRANT` |
| `boss-pct` | (hidden) | `VL_CONTENT.hud.bossPct(state.boss.hp / state.boss.maxHp)` → `61%` |
| `boss-fill` | (hidden) | `pct(state.boss.hp / state.boss.maxHp)` |

Toggle **`#hud-sector.classList.toggle('boss', !!state.flags.bossActive)`** — CSS
swaps the wave row (`.when-wave`) for the boss block (`.when-boss`) and turns
the frame ember. Do not set `hidden` on the boss spans; the CSS handles both
layouts.

**`#hud-run`** `section.hud-cluster` `«no-rerolls»`

| Id | Text | When |
|---|---|---|
| `stat-kills` | `VL_CONTENT.fmt.commas(state.kills)` | every frame |
| `stat-credits` | `VL_CONTENT.fmt.commas(state.creditsEarned)` (gold) | every frame |
| `stat-time` | `VL_CONTENT.fmt.clock(state.runTimeMs)` | every frame |
| `level-num` | `VL_CONTENT.hud.level(state.level)` → `LV 4` | every frame / on change |
| `xp-fill` | `style.width = pct(state.xp / state.xpNext)` | every frame |
| `reroll-count` | `VL_CONTENT.hud.reroll(state.rerolls)` → `×1` | on change |

Class toggle: `no-rerolls` on `#hud-run` when `state.rerolls <= 0` (dims the chip).

**`#hud-keys`** `div.keys-strip` — static hint strip, no JS:
`WASD MOVE · MOUSE AIM · SPACE DASH · P PAUSE · M MUTE`.

### 4.3 Sound toggle (outside `#hud`, always visible)

| Id / class | Notes |
|---|---|
| `sound-toggle` `button.sound-btn` `«muted»` | `aria-pressed` `"true"` when sound is on, `"false"` when muted; `aria-label` = `VL_CONTENT.sound.ariaOn` / `ariaOff`; toggle class `muted` on the button (collapses the equaliser bars and dims it). |
| `snd-label` | `VL_CONTENT.sound.on` (`SOUND ON`) or `VL_CONTENT.sound.off` (`MUTED`). |
| `.snd-bars`, `.kbd` | decorative, no JS. |

Default in the HTML is sound **on**. Clicking calls your audio mute toggle; `M`
does the same from anywhere.

### 4.4 Title overlay — `#title-screen` `section.overlay`

Left column (over the attract scene):

| Id | Set |
|---|---|
| `title-kicker` | `VL_CONTENT.titleScreen.kicker` (default in HTML) |
| `title-alpha` | `span.alpha-tag` — the gold **ALPHA** stamp beside the kicker. Static: text = `VL_CONTENT.titleScreen.alpha` (`ALPHA`), `title` attribute = `titleScreen.alphaNote`. `game.js` does not need to touch it (it is a sibling of `#title-kicker`, not a child, so `setText` on the kicker cannot wipe it). |
| `title-colophon` | one-line attribution footer at the bottom of the title overlay (`p.title-colophon`, 11 px ink-faint, spans left of the sound toggle): `ART CRAFTPIX · LASERS WENREXA (CC0) · FONTS DEPARTURE MONO (OFL) / ELV PIXELS BY ELVGAMES`. Static: text = `VL_CONTENT.titleScreen.creditsLine`; `game.js` does not need to touch it. Sits 16 px below the START button and ends before the sound toggle (reserved `right: 168px`). |
| `title-logo` | `h1` wrapper (`aria-label="VoidLance"`) holding the two logo spans; static |
| `title-logo-top`, `title-logo-bottom` | `VOID` / `LANCE` (static) |
| `title-tagline` | `VL_CONTENT.titleScreen.tagline` (contains `\n`; element is `white-space: pre-line`) |
| `title-note` | `VL_CONTENT.titleScreen.note` (static) |
| `meta-runs` | `VL_CONTENT.fmt.commas(state.meta.runs)` |
| `meta-wins` | `VL_CONTENT.fmt.commas(state.meta.wins)` |
| `meta-best-sector` | `VL_CONTENT.titleScreen.bestSector(state.meta.bestSector, 3)` → `2 / 3` or `—` |
| `meta-best-time` | `VL_CONTENT.titleScreen.fastest(state.meta.bestTimeMs)` → `7:01` or `—` |
| `btn-start` `button.btn.btn-primary.btn-xl` | click → `CMD_START` (3), `a` = ship to launch, `b` = fresh random u32 seed. Use `state.meta.shipSelected` (or your local pending selection, whichever you pass to `SELECT_SHIP`). `#btn-start-label` stays `START RUN`; the `.btn-sub` chip reads `ENTER`. |

Right column:

| Id | Set |
|---|---|
| `title-credits` | `VL_CONTENT.fmt.commas(state.meta.credits)` (gold chip, top-right) |

Static containers (no JS): `#ship-picker`, `#ship-picker-title`, `#ship-cards`,
`#meta-shop`, `#meta-shop-title`, `#meta-rows`.

**Ship cards** — three `button.ship-card` elements inside `#ship-cards`:

- `#ship-0` `[data-ship="0"]` Interceptor (default classes `ship-card is-selected`)
- `#ship-1` `[data-ship="1"]` Juggernaut (default `ship-card is-locked`)
- `#ship-2` `[data-ship="2"]` Phantom (default `ship-card is-locked`)

Per card `N` (0..2):

| Id | Set |
|---|---|
| `ship-N` classes | `is-selected` when `meta.shipSelected === N`; `is-locked` when `!meta.shipsUnlocked[N]`; `is-poor` when locked **and** `meta.credits < unlockCost` (ember state). `aria-pressed` `"true"` only when selected. |
| `ship-N-name` | `VL_CONTENT.shipName(N)` |
| `ship-N-role` | `VL_CONTENT.shipRole(N)` → `BALANCED` / `HEAVY` / `GLASS DART` |
| `ship-N-hull` | `style.width = pct(ship.hull / 130)` (max hull across the three) |
| `ship-N-hull-num` | `ship.hull` |
| `ship-N-shield` | `style.width = pct(ship.shield / 60)` |
| `ship-N-shield-num` | `ship.shield` |
| `ship-N-speed` | `style.width = pct(ship.speedPct / 124)` |
| `ship-N-speed-num` | `ship.speedPct + '%'` |
| `ship-N-dmg` | `style.width = pct(ship.dmgPct / 120)` |
| `ship-N-dmg-num` | `ship.dmgPct + '%'` |
| `ship-N-btn` | label: selected → `VL_CONTENT.buttons.selected` (`SELECTED`); unlocked, not selected → `buttons.select` (`SELECT`); locked → `buttons.unlock(unlockCost)` (`UNLOCK 250`). |

Ship table source: `constants.ships[i]` (`hull, shield, speedPct, dmgPct, firePct`)
and `unlockCost ∈ {0, 250, 600}` (fallback if `constants` is not ready yet:
`[{hull:80,shield:40,speedPct:100,dmgPct:100},{hull:130,shield:60,speedPct:86,dmgPct:120},{hull:65,shield:35,speedPct:124,dmgPct:100}]`).
Card art is static HTML: one sprite per card — `assets/ships/player_0_t1.png` (Interceptor), `player_1_t1.png` (Juggernaut), `player_2_t1.png` (Phantom). No JS needed.

Card click → `CMD_SELECT_SHIP` (5), `a = N`. Per `web/README.md` that is also
the unlock path: unlocked → selects; locked and `credits >= unlockCost` →
deducts the cost, unlocks and selects; locked and too expensive → ignored. So
send the command on every card click (the `is-poor` styling already tells the
player why nothing happens), then re-read state. After clicking,
`document.activeElement.blur()` so Space doesn't re-press the card.

**Meta shop** — `#meta-shop` wraps a static title row (`#meta-shop-title`, `.panel-sub`,
`.panel-rule` — no JS) and `#meta-rows`, which holds seven rows `#meta-row-0` …
`#meta-row-6` (`[data-meta="N"]`), one per meta upgrade id 0..6. In the tables
below `N` stands for 0..6 (cards and offers: 0..2) — every templated id
(`ship-N-*`, `meta-N-*`, `btn-meta-N`, `meta-row-N`, `offer-N-*`) exists in
`index.html` for each index:

| Id | Set |
|---|---|
| `meta-row-N` classes | `is-max` when `rank >= maxRank`; `is-poor` when not maxed **and** `meta.credits < nextCost`. |
| `meta-N-name` | `VL_CONTENT.metaName(N)` |
| `meta-N-desc` | `VL_CONTENT.metaDesc(N)` |
| `meta-N-pips` | children are `<i>` (HTML defaults: 5,5,5,5,5,3,4 pips). Set `pips.dataset.max = String(maxRank)` and toggle class `on` on child `k` for `k < rank`. CSS hides pips beyond `data-max`. |
| `btn-meta-N` `button.meta-buy` | `disabled = maxed \|\| poor`. Click → `CMD_BUY_META` (4), `a = N`. |
| `.meta-buy-label` (inside `btn-meta-N`) | `VL_CONTENT.buttons.buy` (`BUY`) or `buttons.maxed` (`MAX`) when maxed. |
| `meta-N-cost` | `VL_CONTENT.fmt.commas(nextCost)`; CSS hides it when the row has `is-max`. |

Cost table fallback (if `constants.metaUpgrades` is missing): id 0/1/3 `[40,70,110,160,220]`,
id 2 `[60,100,150,210,280]`, id 4 `[50,90,140,200,270]`, id 5 `[50,100,170]`,
id 6 `[40,80,140,200]`; max ranks `5,5,5,5,5,3,4`.
`meta-N-name/desc` and the pip counts are already correct in the static HTML —
re-writing them on every sync is harmless.

### 4.5 Level-up overlay — `#levelup-screen` `section.overlay`

| Id | Set |
|---|---|
| `lu-kicker` | `VL_CONTENT.levelup.kicker(state.level)` → `LEVEL 5` |
| `lu-title` | `VL_CONTENT.levelup.title` (static) |
| `lu-pending` | `hidden = !(state.pendingLevels > 1)`; text `VL_CONTENT.levelup.pending(state.pendingLevels)` → `+2 MORE WAITING` |
| `offer-cards` | static grid wrapper (3 columns) |
| `offer-0`, `offer-1`, `offer-2` | `button.offer-card` `[data-slot="0|1|2"]` `[data-upg="<id>"]` `«is-new»` `«is-empty»` |
| `offer-N-tag` | text `VL_CONTENT.levelup.newTag` (`NEW`); visibility comes from `is-new` on the card — toggle `is-new` when the offered upgrade is currently rank 0 (so the pick would be rank 1) |
| `offer-N-name` | `VL_CONTENT.upgradeName(id)` — wraps to two lines inside the card; no `<br>` needed |
| `offer-N-pips` | set `pips.dataset.max = String(maxRank)` and toggle `on` on children `k < nextRank` (`nextRank = rank + 1`). Children are 5 `<i>`; CSS trims to `data-max` |
| `offer-N-effect` | `VL_CONTENT.upgradeEffect(id)` (contains `\n`; element is `white-space: pre-line`) |
| `btn-reroll` `button.btn.btn-ghost.reroll-btn` | `disabled = state.rerolls <= 0`; click → `CMD_REROLL` (2) |
| `reroll-label` | `VL_CONTENT.levelup.reroll` (`REROLL`) or `levelup.rerollOut` (`NO REROLLS`) |
| `reroll-left` | `VL_CONTENT.levelup.rerollLeft(state.rerolls)` → `×2` |

- `data-upg` selects the CSS sigil (ten hand-built marks, 0..9). Set it before
  the card becomes visible or it will show mark 0 for a frame.
- If an offer slot is `null` (should not happen in mode 2), add `is-empty` to
  the card and set `data-upg="99"`; the card dims and ignores pointer events.
- Card click → `CMD_CHOOSE` (1), `a = slot` (0..2). Keys `1`/`2`/`3` do the same;
  `R` sends `CMD_REROLL`. The `.offer-hot` badges (`1`, `2`, `3`) are static.
- When the overlay opens, call `fillOffers` **and** give focus to nobody in
  particular (keys are handled on `window`); after choosing, blur
  `document.activeElement`.
- `#lu-pending` must be hidden before the overlay is shown when
  `pendingLevels <= 1`.

### 4.6 Pause overlay — `#pause-screen` `section.overlay.overlay-center`

| Id | Note |
|---|---|
| `pause-kicker`, `pause-title`, `pause-note` | static text (`RUN SUSPENDED`, `PAUSED`, `ABANDON BANKS CREDITS AND ENDS THE RUN.`) |
| `btn-resume` | click → unpause (page-owned) |
| `btn-abandon` | click → `CMD_ABANDON` (6) → mode 3; game.js then shows the summary with `lastRun` |

Show only while the game is paused. No other DOM inside needs updating.

### 4.7 Summary overlay — `#summary-screen` `section.overlay.overlay-center.summary`

Set the variant class on **`#summary-screen`**: `dead` (mode 3) or `victory`
(mode 4, remove `dead`) — CSS switches the ember/cyan accent and the button
colour. Then fill from `state.lastRun`:

| Id | Dead | Victory |
|---|---|---|
| `sum-kicker` | `VL_CONTENT.summary.dead.kicker(lastRun.sector)` → `RUN ENDED · SECTOR 2 OF 3` | `VL_CONTENT.summary.victory.kicker` → `ALL THREE SECTORS CLEARED` |
| `sum-title` | `summary.dead.title` → `SIGNAL LOST` | `summary.victory.title` → `RUN COMPLETE` |
| `sum-line` | `summary.dead.line` | `summary.victory.line` |
| `sum-sector` | `VL_CONTENT.summary.sectorOf(lastRun.sector, 3)` | same |
| `sum-time` | `VL_CONTENT.fmt.clock(lastRun.timeMs)` | same |
| `sum-level` | `String(lastRun.level)` | same |
| `sum-kills` | `VL_CONTENT.summary.killsOf(lastRun.kills)` | same |
| `sum-credits` | `VL_CONTENT.summary.creditsBanked(lastRun.credits)` → `+312` (gold) | same |
| `sum-bosses` | `String(lastRun.bosses)` | same |
| `btn-retry-label` | `summary.dead.retry` (`RETRY`) | `summary.victory.retry` (`RUN AGAIN`) |

Buttons: `#btn-retry` → `CMD_START` (3) with the selected ship and a fresh
seed (works from modes 3/4); `#btn-to-title` → `CMD_DISMISS` (7) → mode 0.
Labels for the static `dt`s (`SECTOR REACHED`, `TIME`, `LEVEL`, `KILLS`,
`CREDITS BANKED`, `BOSSES DOWN`) are already in the HTML.

---

## 5. `content.js` — `window.VL_CONTENT`

All strings live here; `index.html` ships the same defaults, so a field is
only strictly required if you retune copy. Builders:

| Path | Returns |
|---|---|
| `fmt.commas(n)` / `fmt.clock(ms)` → `M:SS` / `fmt.secs(ms)` → `1.4S` / `fmt.signed(n)` | formatters |
| `shipName(id)` / `shipRole(id)` | `INTERCEPTOR` / `BALANCED`, … |
| `upgradeName(id)` / `upgradeEffect(id)` | name and two-line effect (`\n`) for upgrades 0..9 |
| `metaName(id)` / `metaDesc(id)` / `metaIndex(id)` | meta upgrade copy, `01`..`07` |
| `enemyName(kind)` / `bossName(sector)` | `SCOUT`…, `ASH WARDEN`, `THE HOLLOW CHOIR`, `THE VOID TYRANT` |
| `hud.*` | `hull`, `shield`, `dash`, `dashReady`, `dashCooling(ms)`, `sector(s,total)`, `phaseWave`, `phaseBoss`, `kills`, `credits`, `time`, `level(lv)`, `reroll(n)`, `bossPct(frac)` |
| `keys[]`, `keyHints()` | `[{k:'WASD',t:'MOVE'},…]`; `keyHints()` joins the actions with ` · ` |
| `sound.*` | `on`, `off`, `ariaOn`, `ariaOff` |
| `titleScreen.*` | `kicker`, `alpha`, `alphaNote`, `creditsLine`, `tagline` (`\n`), `note`, `start`, `startSub`, `shipTitle`, `refitTitle`, `refitSub`, `fastest(ms)`, `bestSector(sector,total)`, `record{…}` |
| `buttons.*` | `select`, `selected`, `unlock(cost)`, `buy`, `maxed`, `start`, `resume`, `abandon`, `retry`, `runAgain`, `toTitle` |
| `levelup.*` | `kicker(level)`, `title`, `pending(n)`, `reroll`, `rerollOut`, `rerollLeft(n)`, `hotkey(slot)`, `newTag`, `take` |
| `pause.*` | `kicker`, `title`, `resume`, `abandon`, `note` |
| `summary.*` | `dead{kicker(sector),title,line,retry}`, `victory{kicker,title,line,retry}`, `stats{…}`, `sectorOf(s,total)`, `creditsBanked(n)`, `killsOf(n)`, `toTitle` |
| `aria.*` | `canvas`, `bossBar(name,frac)`, `levelupOffer(slot,name)`, `reroll(n)`, `vitals(hull,hullMax,shield,shieldMax)` |

Voice: terse, confident, dry. HUD labels are one or two words. If you add copy,
keep it to one line (Departure Mono is ~7.6 px per character at 12 px and
~8.9 px at 14 px, so a 700 px card subtitle holds ~65 characters at 14 px).
Offer names are single-line at 24 px and hold up to 16 characters, so the
ten upgrade names all fit; anything longer needs a shorter label.

---

## 6. `scene.js` — `window.VoidLanceScene`

### 6.1 API

```js
VoidLanceScene.W, .H            // 1280, 720 logical canvas px
VoidLanceScene.WORLD_W, .WORLD_H // 1600, 900 world px
VoidLanceScene.SCALE            // 1.0
VoidLanceScene.mount(canvas, constants)  // once; returns true on success
VoidLanceScene.draw(frame, dtMs)         // every rAF
VoidLanceScene.info()                    // diagnostics for verify_ui.mjs (see below)
```

- **`mount(canvas, constants)`** — call once after the DOM is parsed. Pass
  `adapter.constants()` if it is already available, otherwise `null` (the
  renderer does not depend on it). It caches the 2D context, reads
  `devicePixelRatio` (clamped 1..2) and sizes the backing store
  (`canvas.width = 1280*dpr`, `canvas.height = 1440` at dpr 2), listens for
  resize / DPR changes and `prefers-reduced-motion` changes, bakes its
  textures (star list, nebula, glows), and kicks off the image loads. It also
  attaches the canvas pointer listeners for the reticle and aim cue (§6.6).
  Loading is async and non-blocking; `draw()` works before any image has
  arrived.
- **`draw(frame, dtMs)`** — idempotent and defensive. `frame`:

```js
{
  nowMs: performance.now(),      // any monotonic ms clock
  state: State,                  // CONTRACT §4 shape (mode, sector, upgrades, offers, boss, player, flags, lastRun, meta …)
  entities: { count, list: [ { kind, subtype, flags, hpPct, x, y, vx, vy, hp, maxHp } ] }, // px units
  events: [ { type, a, b, x, y, c } ]  // px units; pass the events drained this frame
}
```

  `draw` handles `null`/`{}` frames, missing `entities`/`events`, empty lists,
  `dtMs <= 0`, `NaN`, and `dtMs > 50` (clamped to 50). Unknown event types are
  ignored. `frame.events` is consumed once per call — pass each event exactly
  once (the adapter's `events()` drains, so just forward what it returns).
- **`info()`** — `{ mounted, dpr, scale, world, view, camera:{x,y}, reduced,
  particles, floats, rings, assets:{name:'ok'|'pending'|'failed'},
  reticle:{visible,x,y,target,fired,idle,shieldDown,lock,lockKind} }`. Handy for
  `verify_ui.mjs`: assert `mounted === true`, every asset `'ok'`, `dpr` as
  expected, camera within `0..320 × 0..180`; `reticle` is documented in §6.6.

### 6.2 Scale, camera, coordinates

- **World → canvas scale: `SCALE = 1.0`** — 1 world px = 1 logical canvas px.
  The camera centres on the player and clamps to the world, so the 1280×720
  window slides inside the 1600×900 arena:
  `cam.x = clamp(player.x - 640, 0, 320)`, `cam.y = clamp(player.y - 360, 0, 180)`.
  While the player is absent (dead/victory) the camera holds its last position.
- **Mode 0 (title):** camera idles around `(160, 90)` on a slow drift, and the
  renderer draws the attract scene in world space (three actors in the band
  left of the title panels, trading bolts).
- Shake is applied to the world transform only (background gets ~25 % of it);
  the HUD is DOM and never shakes.
- Screen position of a world point: `sx = x - cam.x`, `sy = y - cam.y`. This
  matters only if you want click-to-aim hit tests; aim in `CMD_INPUT` is
  player-relative, so you don't need it.

### 6.3 What `draw` reads

- `state.mode` (`0` title → attract scene; `1`/`2` run → player drawn; `3`/`4` →
  no player ship, world keeps rendering behind the summary; `state` can be
  absent → treated as mode 0).
- `state.upgrades` → **player hull tier**: the sum of all ten upgrade ranks picks
  the sprite `player_{state.shipClass}_t1..t5` (thresholds below) and nudges
  the drawn length up 3.5 % per tier. No individual upgrade paints gun pods any
  more — the tier art carries the growth.
- `state.sector` → **boss sprite**: `boss_1` in sector 1, `boss_2` in sector 2,
  `boss_3` in sector 3 (`enemySprite(3, sector)`; the HUD boss names in
  `content.js` are unchanged).
- `state.player.invulnMs` (blink), `state.player.shield` (bubble when > 0;
  also dims the reticle and aim cue when `<= 0`, §6.6).
- **Pointer (scene-owned, not in `frame`)** — `mount()` listens for
  `pointermove` / `pointerleave` on the canvas; the pointer drives the reticle
  and the ship's aim cue, and (while known) the player hull's facing. The aim
  the simulation receives is still `game.js`'s `CMD_INPUT`; nothing here
  changes gameplay. See §6.6.
- `entities.list[]`: `kind` 0 player (`subtype` = ship 0..2, `flags` bit0 =
  invuln/dash), 1 player bullet (`subtype` 0 pulse / 1 spread / 2 rear),
  2 enemy bullet (`subtype` 0 laser / 1 radial plasma / 2 missile / 3 boss
  orb), 3 enemy (`subtype` 0 scout / 1 fighter / 2 cruiser / 3 boss, `flags`
  bit0 hit flash (white silhouette over the hull), bit1 elite — reserved,
  currently unused by Lane A per README.md, the renderer still draws a bracket
  + 12 % scale if set — bit2 boss phase 2), 4 xp orb (`subtype` 0 small /
  1 large), 5 player missile (subtype 0). `vx/vy` (px per tick) give heading
  and thruster orientation; `hpPct/hp/maxHp` are not used for drawing.
- `events[]` — see the table below.

### 6.4 Assets (all under `web/assets/`, loaded lazily by `scene.js`)

The kit is now **craftpix space ships + the CC0 laser pack only**. `scene.js`
requests **30 files**: 21 in `assets/ships/` + 9 in `assets/lasers/`
(`laser_02, 03, 07, 10, 14, 15, 37, 43, 64`). Nothing under `assets/missiles/`,
`assets/misc/` or `assets/stars_bg.png` exists or is requested any more (licence
audit); missiles are drawn from laser sprites.

**Ships** — one sprite per ship, drawn **nose up**, centred on the sim position
and rotated to the heading (rotation 0 = facing up; player faces its aim,
enemies face travel/aim exactly as the old hulls did). Sizes are targets in
world px for the sprite's **length along the facing axis** (`len`, height),
except the wide bosses which use their **long axis** (`max`). Width follows the
sprite's aspect; players are width-capped at 74 px so wide flyer tiers don't
spill across the lane.

| Role | Sprite(s) | Draw size | Notes |
|---|---|---|---|
| Player Interceptor (class 0) | `ships/player_0_t1..t5` | len 60 px at t1 (+3.5 %/tier → 68 at t5), width ≤ 74 | blue flyer; wide at t1–t3, needle at t5 |
| Player Juggernaut (class 1) | `ships/player_1_t1..t5` | len 66 px at t1 → 75 at t5, width ≤ 74 | red, heaviest read |
| Player Phantom (class 2) | `ships/player_2_t1..t5` | len 57 px at t1 → 65 at t5 | gold, slim dart |
| Enemy Scout (0) | `ships/enemy_0` | len 44 px | crystal arrowhead |
| Enemy Fighter (1) | `ships/enemy_1` | len 58 px | slim UFO fuselage |
| Enemy Cruiser (2) | `ships/enemy_2` | len 86 px | pirate gunboat; +12 % and a rotating bracket when `flags` bit1 (elite) |
| Boss (3) | `ships/boss_1` (sector 1), `boss_2` (sector 2), `boss_3` (sector 3) | long axis 148 px (boss_1 ≈ 148×88, boss_2 ≈ 148×75, boss_3 ≈ 137×148) | rotating target brackets sized to the hull; brighter + wider when `flags` bit2 (phase 2) |
| Attract cast (mode 0) | `player_0_t2` (64 px), `player_2_t1` (58 px), `enemy_1` (56 px) | as listed | same drift paths as before |

**Player tier thresholds** — `tier = 1`, then `+1` for each threshold the **sum
of `state.upgrades[0..9]`** reaches: `TIER_RANKS = [2, 5, 9, 13]`, i.e.
ranks 0–1 → `t1`, 2–4 → `t2`, 5–8 → `t3`, 9–12 → `t4`, 13+ → `t5`
(`VoidLanceScene.SHIPS.tierRanks`, `tierForState(state)`, `playerSprite(cls,tier)`).

**No guns, no WRECKS, no `_hit` / `_destroyed` sprites.** The old hull+gun
composite (`SHIPS.player[].guns`, `playerGuns()`, `WRECKS`, `*_hit` gun swaps)
is gone. What replaces the feedback:

- *Hostile read:* every enemy gets a soft ember ground glow **and an ember rim**
  — the sprite's silhouette baked flat `#ff5a33` and drawn additively at 107.5 %
  behind the hull (this is what makes the blue crystal scout read hostile next
  to the blue Interceptor). The player instead has a cyan ground glow and the
  shield bubble. Sprites keep their own colours (no faction tint).
- *Hit flash:* `flags` bit0 draws a flat-white silhouette composited over the
  hull at 80 % (`TINT.flash`).
- *Kills / death:* explosion particles (dots, sparks, shards, smoke, rings) as
  before **plus a charred hull** — the ship's own sprite baked dark/desaturated
  (`TINT.char`) and spawned as a drifting, slowly spinning, shrinking wreck
  particle for cruisers (950 ms), bosses (1500 ms) and the player on DEATH
  (1200 ms). No wreck lookup table, no destroyed-ship art.
- *Dash:* after-image ghosts are the player's current tier sprite drawn
  additively at 40 % fading over 210 ms.
- *Engine bloom* sits behind the hull at 42–46 % of its drawn length
  (cyan for the player, ember for enemies).

**Projectiles** (all laser sprites, additive, head at +X, rotated to the
travel angle):

| Role | Sprite(s) | Draw notes |
|---|---|---|
| Player bullet 0 pulse | `lasers/laser_15` | 76 px wide, rotated |
| Player bullet 1 spread pellet | `lasers/laser_10` | 30 px orb |
| Player bullet 2 rear bolt | `lasers/laser_07` | 28 px orb |
| Enemy bullet 0 laser (fighter, and boss 5-way) | `lasers/laser_14` | 74 px, rotated |
| Enemy bullet 1 radial plasma (cruiser) | `lasers/laser_02` | 40 px orb |
| Enemy bullet 3 boss radial orb | `lasers/laser_03` | 58 px pulsing orb |
| **Player missile** (kind 5) | body `lasers/laser_43` (50 px) + exhaust `lasers/laser_37` (62 px, α .55, flicker) + pulsing cyan-white warhead glow (r 8.5) | 4–7 % length pulse; no image files of its own |
| **Enemy / boss missile** (kind 2 subtype 2) | body `lasers/laser_64` (56 px) + exhaust `lasers/laser_37` (72 px, α .85, flicker) + pulsing ember warhead glow (r 9.5) | reads heavier than the 74 px laser bolts |
| XP orbs, stars, nebula, particles, shield bubble, rings, placeholder text | procedural | no assets |

`VoidLanceScene.SHIPS` exposes `{ playerLen: [60,66,57], wmax: 74, tierStep: 0.035,
tierRanks: [2,5,9,13], enemies: [{len|max, label}…], attract: [{key,len,enemy,label}…],
playerSprite(c,t), enemySprite(kind,sector), tierForState(state) }`.

Deliberate omissions / substitutions:
- **No `assets/missiles/`, `assets/misc/`, `assets/stars_bg.png`.** Those packs
  had no verifiable licence (licence audit) and were removed from the kit; the
  canvas never requests them. `Stars/StarsColored` was a sticker sheet of
  cartoon star badges, not a sky — the starfield is procedural (150 far + 78
  mid + 26 near stars, camera parallax, soft twinkle, occasional shooting star,
  baked teal nebula wash).
- **Boss 5-way spread** bullets are `subtype 0` like fighter bolts, so they use
  `laser_14`; `laser_42` / `laser_41` stay unused.
- Ship-card art in `index.html` loads `assets/ships/player_0_t1.png`,
  `player_1_t1.png`, `player_2_t1.png` as a single `<img class="ship-sprite">`
  per card (width 62 / 62 / 52 px in a 62 px art bay; locked cards are
  desaturated + darkened, the selected card gets a cyan glow, hover scales 7 %).

**Baked variants** (`variant(name, tint)` — one offscreen canvas per sprite and
tint, created on first use): `flash` = flat white silhouette; `rim` = flat ember
silhouette; `char` = scorched dark hull (luma × 0.34 + 10, slightly blue-grey).
The raw sprite is always drawn untinted for the body.

**Failures:** a sprite that fails to load logs one
`[VoidLanceScene] asset missing: …` warning and falls back — ships draw as a
labelled striped placeholder (`SHIP`, `SCOUT`, `FIGHTER`, `CRUISER`, `BOSS`),
projectiles as glowing dots, orbs/rings/particles procedurally. Nothing throws.
While an image is still `pending` ships draw a small diamond instead.

### 6.5 Event → visual (contract §3 types)

`scene.js` turns drained events into page-local effects; no event changes
simulation state or DOM. Coordinates are world px.

| Type | Event | Visual |
|---|---|---|
| 0 | SHOT (a weapon, x/y muzzle) | cyan muzzle sparks (+smoke for `a=3`); also sets the player's facing to the muzzle direction for 420 ms |
| 1 | HIT (a target kind, b dmg, x/y, c target subtype) | gold hit sparks; when `a !== 0` a small floating damage number (`b`). README.md says `a` is `3` (enemy) for HIT; `a === 0` (player) is treated as a light spark and left to PLAYER_HIT |
| 2 | KILL (a enemy kind, b xp, x/y, c credit) | explosion scaled by kind (big + ring + smoke for boss), `+c` gold float, charred drifting hull of the killed ship for cruiser / boss (built from its own live sprite at that moment, so the wreck always matches the fleet / boss on screen) |
| 3 | PLAYER_HIT (a 0 hull / 1 shield, b dmg, x/y) | shield: cyan ripple ring + bright bubble flash; hull: ember sparks + red screen-edge vignette + shake(6, 260 ms) |
| 4 | DASH (x/y) | dash after-image ghosts for 165 ms + ring + sparks |
| 5 | PICKUP (a 0 xp, b amount, x/y) | gold dot sparkle; `+b` float when `a !== 0` |
| 6 | LEVEL_UP (a level, b pending, x/y) | cyan ring burst at the player, cyan screen flash |
| 7 | BOSS_SPAWN (a sector, x/y, c hp) | ember dashed telegraph ring expanding at (x,y) for 1.4 s, small flash + shake |
| 8 | BOSS_DOWN (a sector, x/y, c credit) | triple explosion, shockwave ring, `+c` float, ember flash, shake(14, 820 ms) |
| 9 | SECTOR_CLEAR (a sector, x/y player, c bonus) | cyan ring at player, `+c` gold float, soft flash |
| 10 | VICTORY | cyan-white screen flash |
| 11 | DEATH (a sector, x/y, c banked) | big explosion + shockwave, charred hull of the player's current class/tier, ember flash, shake(12, 700 ms) |
| 12 | UPGRADE (a id, b rank, x/y) | small cyan ring + sparks at player |
| 13–15 | REROLL / BUY_META / SHIP_SELECT | no canvas effect |
| 16 | RUN_START | clears particles/floats/rings/warnings, resets shake/flash, re-anchors the camera |
| 17 | ENEMY_SHOT (a bullet subtype, x/y) | ember muzzle sparks; bigger for boss orbs (`a=3`), smoke for missiles (`a=2`) |
| 18 | SHIELD_BREAK (x/y) | cyan ring + shards + flash + shake(4, 220 ms) |
| other | unknown | ignored |

The title attract scene has its own internal emitter (no events needed).

### 6.6 Reticle & aim cue (pointer feedback, no game.js changes)

The canvas tracks the pointer itself so the reticle needs nothing from
`game.js`:

- **Tracking** — `mount()` attaches `pointermove`, `pointerleave` and
  `pointercancel` listeners **on `#game-canvas`**. Each move is mapped through
  `canvas.getBoundingClientRect()` into 1280×720 logical px (so it follows the
  `#stage` scale, compact included) and ignored when outside 0..1280 × 0..720.
  Pointer world position = logical pointer + camera (minus shake), used only for
  the lock test. Because the listeners sit on the canvas, anything layered above
  it — title / level-up / pause / summary overlays, the HUD clusters, the sound
  button — fires `pointerleave` and hides the reticle (those DOM elements keep
  the OS cursor).
- **Aim vector** (visual only): `pointerWorld − player`, or `(1, 0)` — the same
  default aim game.js sends before any pointer input — when the pointer is
  unknown (outside the canvas / never moved). While the pointer is known the
  player hull faces the aim vector (`playerAngle` prefers it); with no pointer
  the old muzzle-aim / velocity facing still applies.
- **Visibility** — drawn only when `state.mode === 1` **and** the pointer is
  inside the canvas. Title (0), level-up (2), dead (3), victory (4), and any
  moment the pointer leaves the canvas draw nothing; the OS cursor is the
  pointer there.

**Geometry** (logical canvas px, screen space under the pointer; constants in
`RETICLE` in `scene.js`):

| Part | Idle (free aim) | Target lock (blended by `lock` 0→1) |
|---|---|---|
| Ring | r **11**, stroke 1.5 px, `#3ef0e0` | r **8.6**, stroke 1.5 px, `#ffb066` (ember-hi) |
| Cardinal ticks | 4 segments r **14→19**, stroke 2 px, cyan | r **12.6→15.8**, fade to 45 % |
| Corner brackets | — | 4 L-brackets, half-size **14 px**, leg 5.5 px, stroke 2.1 px, ember, fade in with `lock` |
| Centre dot | r 1.7 px, `#defffb` over a dark disc r + 2.1 px | r 2.05 px, pure white over the dark disc |
| Soft glow | cyan radial 44 px @ 10 % | ember radial 50 px @ 22 % × lock |

Every stroke is drawn three times: dark halo `rgba(2,6,9,.66)` (+2.8 px width),
additive glow (`lighter`, +3.4 px, 24 % alpha) and the crisp core. That keeps
it readable over bright bolts and explosions and stops it reading as an enemy
bullet (cyan/white, geometric, never a glowing blob).

**Lock test** — pointer world position within a generous radius of any enemy
entity (kind 3, entity `x/y`): scout **24**, fighter **28**, cruiser **38**,
boss **62** px; nearest wins → `lockKind`. `lock` blends toward 1 in ~55 ms
(`dt / 55` per frame) and back to 0 when off target.

**States & timings**

| State | Trigger | Visual |
|---|---|---|
| fire kick | every `SHOT` event (type 0, any weapon) | base ring stays steady; the ticks nudge out **2.2 px** and a thin outer ring starts at ring + 1.6 px, expands **+5.5 px** and fades over **120 ms** (`fired` true for those 120 ms). Sustained fire pulses the reticle instead of dimming it. Reduced motion: no kick. |
| target lock | pointer over a hostile hit circle | ring tightens + turns ember, corner brackets close in, ticks fade, centre dot goes pure white (`target` true, `lock` → 1) |
| shield offline | `state.player.shield <= 0` | reticle and aim cue dim to **55 %** alpha and desaturate toward grey-teal (colour mixed 62 % with `128,152,154`), glow dropped — still visible (`shieldDown` true) |
| idle findability | pointer still for **1500 ms** | ring radius ±0.9 px and alpha ±14 % on a 1.85 s sine, dot ±0.25 px (`idle` true). No pulse in reduced motion. |
| hidden | mode ≠ 1 or pointer outside the canvas | nothing drawn, OS cursor shows |

**Ship aim cue** — three small ">" chevrons ahead of the player's nose along
the aim vector, drawn in the world pass right after the hull (so they rotate
with aim): centres at nose + **14 / 24 / 34 px** (clear of the shield bubble),
half-height 5.2 / 4.4 / 3.6 px, cyan `#3ef0e0` core (1.6 px) over a dark 3.6 px
under-stroke, alpha **0.70 / 0.46 / 0.28**. They tighten 20 % and brighten 18 %
while a target is locked, fade out as the pointer gets within 16–46 px of the
ship, dim to 70 % when the shield is offline, and are skipped outside mode 1
(level-up, dead, victory, title). Purely visual — the sim's aim is untouched.

**OS cursor rule** (`style.css`):

```css
#stage[data-mode="1"] #game-canvas { cursor: none; }
```

Hides the OS pointer only over the live canvas. Overlays (title mode 0,
level-up 2, dead 3, victory 4, and the pause overlay which sits on top of the
canvas while `data-mode` stays `1`), the HUD clusters and the sound button are
separate elements above the canvas, so they keep the normal cursor (`pointer`
on buttons). Over a HUD cluster in mode 1 the reticle hides and the OS cursor
shows.

**`info().reticle`** — diagnostics for `verify_ui.mjs`:

| Field | Type | Meaning |
|---|---|---|
| `visible` | bool | reticle drawn this frame (mode 1 and pointer inside the canvas) |
| `x`, `y` | number | pointer position in logical canvas px (0..1280, 0..720); last known value even when hidden |
| `target` | bool | pointer is over a hostile hit circle (lock) |
| `fired` | bool | fire kick running (a SHOT event arrived within the last 120 ms) |
| `idle` | bool | pointer still for more than 1500 ms (breathing pulse active) |
| `shieldDown` | bool | `state.player.shield <= 0` (dimmed reticle) |
| `lock` | number 0..1 | blended lock amount (extra field, handy for smooth assertions) |
| `lockKind` | int | enemy kind under the pointer (0..3) or `-1` |

Suggested assertions: move the mouse to a clear canvas point in `?dev=combat`
(stay away from the HUD clusters, key strip and sound button — they are DOM
above the canvas) → `visible === true`, `x/y` ≈ pointer, `target === false`,
computed cursor of `#game-canvas` is `none`; park the pointer on an enemy's
world→screen position → `target === true`, `lock > 0.8`, `lockKind` = its
subtype; sample within ~100 ms of a shot → `fired === true`; hold still for
1.6 s → `idle === true`; with shield at 0 → `shieldDown === true`; pause or
leave the canvas → `visible === false`. Note that a `?dev=combat` bot levels up
within a few seconds: mode 2 pauses the run and hides the reticle until an
offer is chosen.

Review stills: `web/screenshots/ui-reticle.png` (locked + fire-kick frame at
1280×720) and `ui-reticle-states.png` (zoomed free aim / lock / kick / shield
offline / idle / ship cue).

---

## 7. Wiring recipes

```js
// boot (DOMContentLoaded or end of body; scripts already sit at the end)
const S = window.VoidLanceScene, C = window.VL_CONTENT
await window.VoidLanceAdapter.ready
S.mount(document.getElementById('game-canvas'), window.VoidLanceAdapter.constants())
fit()
// first read + command anchor
window.VoidLanceAdapter.step(performance.now(), CMD.INPUT?, 0, 0) // see README.md for the anchor rule
requestAnimationFrame(frame)
```

Per animation frame:

```js
function frame(pnow) {
  const dt = clamp(pnow - last, 0, 100); last = pnow
  if (!paused) { adapter.step(nowMs(), CMD.INPUT, buttons, aimPacked) }   // CMD 0
  const state = adapter.read()
  const entities = adapter.entities()
  const events = state.mode === 0 ? [] : adapter.events()                 // drained here, once
  applyUiState(state)          // data-mode + overlay visibility + sounds (see §3)
  syncHud(state)               // every frame is fine (pure DOM writes)
  if (modeChanged && state.mode === 0) syncTitle(state)
  if (titleVisible && dirtyTitle) syncTitle(state)
  if (state.mode === 2) syncOffers(state)
  if (state.mode === 3 || state.mode === 4) syncSummary(state)
  S.draw({ nowMs: pnow, state, entities, events }, paused ? 0 : dt)
  requestAnimationFrame(frame)
}
```

- Sync the title (credits, ship cards, meta rows, record) whenever mode becomes
  `0`, after any `SELECT_SHIP` / `BUY_META` command, and after a run ends;
  syncing it every frame also works (it is ~120 text/style writes).
- Sync the offers when mode becomes `2` **and** after each `REROLL` (they
  change on reroll).
- Any command that returns `changed = 1` should be followed by `read()` and a
  sync before the next paint.
- Pause: `P` / `Esc` in mode 1 (and `Esc` to resume). While paused, stop
  stepping the sim, keep drawing with `dtMs = 0`, show `#pause-screen`
  (`btn-resume` → unpause; `btn-abandon` → `CMD_ABANDON`).
- `M` toggles mute everywhere (also flips `#sound-toggle` classes/labels via
  your audio state).

### 7.1 Buttons → commands

| Control | Command (`game.step(now, cmd, a, b)`) |
|---|---|
| `#btn-start` | `CMD_START` 3, `a` = ship id to launch, `b` = fresh random seed u32 |
| `#ship-0/1/2` | `CMD_SELECT_SHIP` 5, `a` = 0/1/2 |
| `#btn-meta-0..6` | `CMD_BUY_META` 4, `a` = 0..6 |
| `#offer-0/1/2` | `CMD_CHOOSE` 1, `a` = 0/1/2 (only in mode 2) |
| `#btn-reroll` | `CMD_REROLL` 2 (only in mode 2) |
| `#btn-retry` | `CMD_START` 3, `a` = selected ship, `b` = fresh seed (valid from modes 3/4) |
| `#btn-to-title` | `CMD_DISMISS` 7 (from modes 3/4) |
| `#btn-resume` | page-owned unpause |
| `#btn-abandon` | `CMD_ABANDON` 6 |
| `#sound-toggle` | page-owned mute toggle |

### 7.2 Keyboard (owned by `game.js`; the DOM only labels it)

| Key | Where | Action |
|---|---|---|
| `W A S D` / arrows | mode 1 | move (buttons bitmask bits 0..3) |
| mouse move | mode 1 | aim (`b` packed i16 dx,dy); auto-fire needs no input |
| `Space` | mode 1 | dash (bit 4, edge) — also `preventDefault()` so the page doesn't scroll |
| `P`, `Esc` | mode 1 / paused | pause / resume (`Esc` while paused resumes; `Esc` elsewhere is yours) |
| `M` | everywhere | mute toggle (do this **before** overlay early-returns so it works on title/pause) |
| `1` `2` `3` | mode 2 | choose offer slot 0..2 |
| `R` | mode 2 | reroll |
| `Enter` | mode 0 | start run (the START button shows `ENTER`) |
| `Enter` / `Esc` | modes 3/4 | optional: retry / back to title |

Ignore key repeat for dash and for `M`/`P`; ignore keys with ctrl/meta/alt.
Blur focused buttons after click (`e.currentTarget.blur()`) so `Space` during
play cannot re-activate them.

---

## 8. Responsive / mobile intent

- The stage is a fixed **1280×720** box, scaled with `transform: scale(s)` and
  centred in `#viewport` (letterboxed on a dark radial background).
  `game.js fit()`:

```js
function fit() {
  const vw = window.innerWidth, vh = window.innerHeight
  const compact = vw < 760
  document.getElementById('viewport').classList.toggle('compact', compact)
  const s = Math.min(vw / 1280, vh / 720)
  document.getElementById('stage').style.transform = 'scale(' + s.toFixed(5) + ')'
}
window.addEventListener('resize', fit); window.addEventListener('orientationchange', fit)
```

  Call `fit()` once before the first draw and on resize. `scene.mount` handles
  DPR itself on resize; you do not need to tell it.
- **Compact (`vw < 760`):** `#viewport.compact` (set by `game.js fit()`) pins
  the stage to the **top** and centres it horizontally — CSS switches the
  transform origin to `top center` and `justify-content: center`, so a 390 px
  phone gets the full 390×219 stage at 16:9 (`x = 0, y = 0`), and a short
  landscape window gets the 16:9 stage centred with dark side bars.
- **The dock (`#mobile-note`, CSS only):** everything below the stage is
  filled by a compact-only plate that starts exactly at the stage's bottom edge
  (`top: min(56.25vw, 100dvh)` inside `#viewport.compact`) and runs to the
  bottom of the viewport:
  - a hairline cyan edge under the stage (stage `box-shadow`) and a 30 px rail
    reading `VOIDLANCE // DOCKED` (left, dim cyan) and `1280 × 720` (right,
    faint) over a hairline rule;
  - a dark teal pool with faint scanlines (the viewport's radial background
    shows through);
  - a centred notice block — cyan diamond mark, `NEEDS KEYBOARD + MOUSE`
    (ink, 16 px Departure Mono; the two halves are separate `nowrap` spans
    so it still wraps cleanly on very narrow phones), a hairline rule,
    `BEST ON DESKTOP` (gold, 14 px);
  - viewfinder corner brackets at the bottom-left/right of the dock.
  The plate is `overflow: hidden`, so in a short landscape window (where the
  stage already fills the height and the dock has zero height) it disappears
  completely. It is a static notice — `game.js` does not need to show, hide,
  fill or measure it, and it stays visible during a run (the game genuinely
  needs keyboard + mouse; touch controls are **out of scope** for wave 1).
- Tested widths/heights: 1280×720 (native), 1440×900 (letterboxed), 1920×1080
  (scaled ×1.5), 390×844 portrait compact, 600×900 portrait compact,
  740×360 landscape compact; `#stage` is crisp at DPR 2.

---

## 9. Reduced motion

- CSS: `@media (prefers-reduced-motion: reduce)` collapses all DOM animation
  and transition durations to 1 ms (title reveal, card lift on hover, low-hull
  blink). Every state change is still visible.
- `scene.js` re-reads the media query on mount and on change:
  - no screen shake, no shooting star, no star twinkle, no shimmer rotation
    (shield arcs, elite rings, boss brackets hold still), no i-frame blink
    (player instead dims to 0.8 alpha), no particle flicker;
  - flashes are 35 % as strong; the damage/level vignettes stay as tints
    (on player hit, low hull) but the low-hull pulse stops;
  - bullets, orbs, particles, rings, floats and the attract scene still render.
- `game.js`: check `matchMedia('(prefers-reduced-motion: reduce)').matches`
  before any DOM `.animate()` or scroll effects.

---

## 10. Gotchas / Lane C notes

- **Do not set `#game-canvas` width/height or its CSS size** — `scene.mount`
  owns the backing store, `style.css` owns the 1280×720 CSS box.
- **`data-mode` must be kept in sync.** If `#stage[data-mode]` stays `"0"`,
  the HUD stays hidden; if it never leaves `"0"`, the HUD stays hidden in runs.
- **`#hud-sector.boss`** is the only switch for the wave ↔ boss layout; the
  boss spans must already hold the new name/percentage when the class flips.
- **Offer `data-upg`** must be set together with name/effect/pips; it selects
  the sigil.
- **`#lu-pending.hidden`** must be managed explicitly (`pendingLevels > 1`).
- **`#summary-screen`** needs its `dead` / `victory` class toggled, not just
  the text.
- The score/credit numbers use `VL_CONTENT.fmt.commas` (thousands separators);
  clocks are `M:SS` with no leading zero on minutes.
- `index.html` does not contain `game.js`-style inline handlers, and nothing in
  Lane C sets timers or reads storage. `voidlance.save.v1` is Lane D's.
- Read the wave length from `constants.sectors[i].waveMs` for the HUD timer
  (`DESIGN.md` has the tuned values: 75 s / 85 s / 95 s; `CONTRACT.md`'s
  60/70/80 s are the untuned originals). If `constants` is unavailable, the
  code example above (`await adapter.ready` before `mount`) avoids needing a
  fallback at all.
- Stills in `web/screenshots/ui-*.png` were rendered through a throwaway stub
  with synthetic states to pin the visual design; the live page will differ in
  content, not in layout.
