# VoidLance — design, tuned numbers and verified battery

2D top-down twin-stick survivor roguelite. Deterministic integer core in Blood
0.0.23 compiled to a freestanding `wasm32-unknown-unknown` cdylib
(`web/voidlance.wasm`); a static canvas page drives it. No floats anywhere in
the simulation; no host imports (`imports: []`).

Read `CONTRACT.md` for the frozen ABI/byte layouts, `web/README.md` for the
byte maps and adapter seam, `AGENTS.md` for project notes.

## Units, clock, determinism

- Fixed tick **16 ms**. `CMD_INPUT` advances the clock: `acc += now - last`,
  run up to **4 ticks** (catch-up cap), keep sub-tick remainder (`acc %= 16`
  when the cap is hit), drop overflow. Non-INPUT commands set
  `last_ms = max(last_ms, now)`, clear `acc` and apply without ticking.
- First step after `open`/`load` only anchors `last_ms = now`.
- Positions are i32 **1/256 px sub-units** internally; the snapshot, entity and
  event records convert to **1/16 px** by round-to-nearest. Velocities are
  sub-units per tick: `dir_q10 * speed_px_s / 250` (Q10 direction: 1024 = 1.0).
- PRNG: splitmix64 (`@overflow(wrap)`), state seeded from the run seed
  (`seed_rng`); all draws go through `rng_u32`/`rng_range`. No other entropy.
- All integer math is checked by Blood; products are computed in i64 and kept
  well inside range (max squared distance ~ (409600)^2 << i64.MAX).

## Modes and commands

Modes: 0 title, 1 run, 2 level_up (paused), 3 dead, 4 victory.

| cmd | name | args | behaviour |
|---|---|---|---|
| 0 | INPUT | a=buttons (bit0 up, 1 down, 2 left, 3 right, 4 dash edge) + analog move (bit24 flag, i8 move_x bits 8..15, i8 move_y bits 16..23), b=packed i16 aim (low dx, high dy) | advances clock, latches input+aim; dash edge consumed on the first tick of the call |
| 1 | CHOOSE | a = slot 0..2 | mode 2 only; applies offer, resumes run when pending hits 0 |
| 2 | REROLL | — | mode 2 && rerolls > 0; re-rolls avoiding the current set when ≥3 others exist |
| 3 | START | a = ship (must be unlocked), b = seed u32 (0 → `0x564F4944`) | modes 0/3/4 → new run |
| 4 | BUY_META | a = meta id 0..6 | spends credits if rank < max and affordable |
| 5 | SELECT_SHIP | a = ship 0..2 | selects unlocked ship; if locked and credits ≥ unlock cost, buys it first |
| 6 | ABANDON | — | modes 1/2 → bank run, mode 3 (emits DEATH with banked credits) |
| 7 | DISMISS | — | modes 3/4 → mode 0 |
| 8+ | — | — | no-op |

**Analog move (CONTRACT §3 amendment).** When `a` bit24 (`0x01000000`) is set,
bits 8..15 are an i8 world-space move_x and bits 16..23 an i8 world-space
move_y (two's complement, any magnitude; sign-extended by the core). The core
normalises the vector with the same integer `isqrt` + Q10 direction used for
aim and moves the player at **full move speed**; a zero vector means "no
movement". While bit24 is set the dir bits 0..3 are ignored entirely. With
bit24 clear, bytes 8..23 are ignored and the 4-bit world-axis behaviour is
unchanged. Dash direction follows the active movement vector: analog (when
bit24 is set and the vector is non-zero), else dir bits, else aim. The whole
`a` word is latched in `Frame` for the ticks of the call (the dash edge is
still consumed after the first tick). Aim-relative controls are page-side: with
aim `f` (Q10 unit) and right `r = (-fy, fx)`, a local stick `(lx, ly)` (local
+`x` = strafe right, local `-y` = "W" = forward toward aim) maps to world
`f * (-ly) + r * lx`, packed into the analog bytes.

`game_step` returns bit0 = 1 iff the snapshot-facing state changed. Tick work in
mode 1 always changes `run_time_ms`. Aim changes alone are not dirty.

SELECT_SHIP is also the unlock path: the contract has no separate UNLOCK
command and the ship table carries `unlock_cost` (0/250/600).

## World and player

- World 1600×900 px (camera is page-side); player radius 11 px, starts at centre.
- Base move speed **215 px/s** × ship speed% × (100 + 4×Afterburner meta) ×
  (100 + 10×Thruster)%.
- Auto-fire at the last Q10 aim (default right), always while in run.
  Fire interval = `floor(200 × ship fire% / 100 × 0.88^Rapid Fire)` with a
  90 ms floor. Damage, shield and hull are integers (floor, min 1).
- Dash: 140 ms at 300% speed along movement input (aim if none), 260 ms
  i-frames, cooldown `2200 ms` (Phantom 1430 = 65%) × `0.88^Thruster`.
  `dash_charges` = 1 when `dash_cd_ms == 0` else 0.
- Shield: regenerates after **2400 ms** without damage at `2 + 2×Shield
  Capacitor` points per second (accumulated in 1000 ms steps). Any damage resets
  the delay. Shield absorbs first; overflow hits hull. After any hit the player
  gets 650 ms of i-frames. Hull ≤ 0 → dead (banks run).

### Ships

| id | ship | unlock | hull | shield | speed% | dmg% | fire% | dash cd |
|---|---|---|---|---|---|---|---|---|
| 0 | Interceptor | free | 80 | 40 | 100 | 100 | 100 | 2200 ms |
| 1 | Juggernaut | 250 | 130 | 60 | 86 | 120 | 100 | 2200 ms |
| 2 | Phantom | 600 | 65 | 35 | 124 | 100 | 88 | 1430 ms |

Meta hull/shield bonuses are applied at START: `+10×Reinforced Frame` hull,
`+8×Shield Matrix` shield (full at start). Meta damage/speed/credits/xp
modifiers apply live (reading current meta ranks), so a mid-run purchase also
affects the current run.

## Weapons and in-run upgrades (ids 0..9)

Base pulse bolt: **10** damage, 560 px/s, 950 ms life, 4 px hit radius.
Bolt damage = `10 × ship dmg% × (100 + 5×Overcharged Guns) × (100 + 12×Pierce) / 100³`
(floor, min 1). Spread/rear bolts are 70% of that.

| id | upgrade | max | effect (per rank) |
|---|---|---|---|
| 0 | Twin Cannon | 4 | +1 forward pulse lane; lanes are parallel, 10 px apart (half-step offsets, symmetric) |
| 1 | Spread Shot | 4 | +1 side pellet alternating sides at 12°, 24°, 36°, 48°; 70% dmg, 500 px/s, 760 ms |
| 2 | Piercing Lance | 3 | +1 pierce (hits pierce+1 enemies), +12% bolt damage |
| 3 | Rapid Fire | 5 | fire interval ×0.88 (from base 200 ms × ship fire%; floor 90 ms) |
| 4 | Missile Rack | 3 | +1 homing missile per 2400 ms; dmg 26 × ship/meta dmg; 300 px/s; 4000 ms; splash 36 px (+ enemy radius); 20%/tick steering; spawns ±10° |
| 5 | Rear Turret | 2 | rank 1: one bolt straight back; rank 2: two bolts at ±12° around back; 70% dmg, 500 px/s |
| 6 | Shield Capacitor | 5 | +12 shield max (and +12 current on pick), +2 shield/s regen |
| 7 | Hull Plating | 5 | +20 hull max and heal 20 on pick |
| 8 | Thruster | 4 | +10% move speed, dash cooldown ×0.88 |
| 9 | Tractor Beam | 3 | +28% magnet radius (base 60 px), +10% xp gain |

Max ranks: `[4,4,3,5,3,2,5,5,4,3]` (38 ranks total).

Level-up: xp orbs magnet inside the magnet radius (260 px/s) and are picked up
within 20 px. Pickup xp = `floor(orb.xp × xpGain%)`, `xpGain% = 100 + 10×Tractor
+ 8×Head Start`. `xp_next(level) = 12 + 8(l-1) + 2(l-1)²` (12, 22, 36, 50, 68,
90, 116, 146, 180, 218, 260, 306, 356, 410, 468, ...). Each level adds one
pending level-up; when the tick ends with pending > 0 the mode becomes 2 and
3 distinct offers are rolled from upgrades below max rank (partial Fisher-Yates
with the run PRNG; fewer than 3 available fills the remaining slots with 0).
Rerolls start at `1 + 1×Reroll Module` per run and never refresh. Choosing
applies the upgrade, emits UPGRADE, and either re-rolls offers (pending still
> 0) or resumes mode 1.

## Enemies

| id | kind | hp | xp | r px | contact | speed px/s | fire ms | bullet dmg | credit |
|---|---|---|---|---|---|---|---|---|---|
| 0 | Scout | 14 | 3 | 11 | 7 | 135 | — | — | 2 |
| 1 | Fighter | 32 | 6 | 13 | 9 | 95 | 1500 | 8 | 4 |
| 2 | Cruiser | 115 | 16 | 21 | 11 | 52 | 2400 | 9 | 8 |
| 3 | Boss | 1400 / 3000 / 5000 by sector | 70 | 38 | 18 | 46 | 1100 (spread) | 10 | 80 |

Sector scaling: hp ×1.00 / 1.40 / 1.85 (floor), contact & bullet damage ×1.00
/ 1.15 / 1.30 (floor). Boss HP comes from the sector table (not scaled again);
boss contact/bullets use the sector damage scaling. Regular alive cap is 70;
80 enemy slots. Enemies clamp inside the arena (radius margin) and push apart
pairwise (half overlap each) after moving.

- **Scout**: chases at 135 px/s.
- **Fighter**: keeps 240–320 px: closes above 320, backs off below 240, strafes
  perpendicular inside the band (side alternates by slot index). Fires an
  aimed laser (260 px/s, 4000 ms life) every 1500 ms (+0..400 ms initial).
- **Cruiser**: chases at 52 px/s; every 2400 ms fires 8 radial plasma orbs at
  45° steps (180 px/s, 5200 ms life). Initial delay 400..2400 ms.
- **Boss**: chases at 46 px/s. Timers: 5-way aimed spread (±10°, ±20°, 240
  px/s, 5200 ms) every 1100 ms; radial orbs every 2600 ms (12 orbs at 30°
  steps, 190 px/s, 6000 ms); 2 homing missiles at ±10° every 3400 ms (150 px/s,
  6000 ms, dmg 16×sector scale, 12.5%/tick steering). Phase 2 below 50% hp
  (`hp*2 < max_hp`): spread/radial/missile intervals ×0.72 (792 / 1872 / 2448
  ms), radial becomes 16 orbs at 22.5° steps. Entity flags bit2 marks phase 2.

Enemy shots emit ENEMY_SHOT (a = bullet subtype: 0 laser, 1 radial, 2 missile,
3 boss orb).

## Sectors, wave director, progression

| sector | wave | boss hp | clear bonus | hp scale | dmg scale |
|---|---|---|---|---|---|
| 1 | 75 s | 1400 | 35 | 100% | 100% |
| 2 | 85 s | 3000 | 70 | 140% | 115% |
| 3 | 95 s | 5000 | 105 | 185% | 130% |

Director (only while no boss is active): the sector wave clock clamps at the
wave length. Spawn interval drops linearly from 1100 ms to 380 ms over the
wave. Spawn group size: sector 1 = 1; sector 2 = 1, then 2 from 20 s; sector 3 =
2, then 3 from 30 s, 4 from 60 s. Composition weights (rng 0..99):

- sector 1: <12 s scouts; <38 s 72% scout / 28% fighter; else 60/28/12 scout/fighter/cruiser.
- sector 2: <12 s 60/40 scout/fighter; else 46/36/18 scout/fighter/cruiser.
- sector 3: <12 s 50/40/10; else 40/35/25 scout/fighter/cruiser.

Spawn points are on an arena edge (24 px margin) at least 180 px from the
player (8 attempts, farthest fallback). When the wave clock reaches the wave
length the **boss** spawns (boss_active flag, BOSS_SPAWN), regular spawns stop,
and `sector_time_ms` stays clamped at the wave length.

Boss killed → BOSS_DOWN, +60 raw credit; sector-clear bonus 35×sector (raw)
paid; SECTOR_CLEAR event:
- sectors 1–2: sector += 1, `sector_time_ms = 0`, 2 s lull (spawn timer = 2000
  ms), +15 hull heal capped at hull_max, remaining enemies and enemy bullets
  cleared (xp orbs, player bullets and missiles in flight survive).
- sector 3: +120 raw victory bonus, run banked (victory = 1), VICTORY event,
  mode 4, world cleared.

Player death (hull ≤ 0): bank (victory = 0), DEATH event, mode 3, world cleared.
ABANDON: bank (victory = 0), DEATH event, mode 3.

### Credits and banking

Every credit gain is scaled immediately by Scavenger
(`credits_earned` is already × Scavenger; floor, min 1): kill credit
2/4/8/80, boss bonus 60, sector-clear bonus 35×sector, victory bonus 120.
`bank_run` adds `credits_earned` to `meta.credits` and
`meta.lifetime_credits`, increments `runs`, `wins` (victory only),
`total_kills`, updates `best_sector = max`, `best_time_ms` (fastest victory
only, 0 = none), `meta.bosses` (total boss kills, incremented at boss death),
and fills `last_kills/last_sector/last_credits/last_victory/last_time_ms/
last_level/last_bosses`.

### Meta upgrades (ids 0..6)

| id | name | max | costs | effect per rank |
|---|---|---|---|---|
| 0 | Reinforced Frame | 5 | 40,70,110,160,220 | +10 starting hull |
| 1 | Shield Matrix | 5 | 40,70,110,160,220 | +8 starting shield |
| 2 | Overcharged Guns | 5 | 60,100,150,210,280 | +5% damage |
| 3 | Afterburner | 5 | 40,70,110,160,220 | +4% move speed |
| 4 | Scavenger | 5 | 50,90,140,200,270 | +10% credits |
| 5 | Reroll Module | 3 | 50,100,170 | +1 starting reroll (base 1) |
| 6 | Head Start | 4 | 40,80,140,200 | +8% xp gain |

Ranks are stored 4 bits per id in `meta.ranks` (bits 28..31 must be 0).

## Snapshot validation (`game_load`)

Rejects (returns 0, leaves the frame untouched) when the buffer is shorter than
512 bytes or any of: version ≠ 1; mode > 4; sector outside 1..3; ship_class /
run_ship / ship_selected ≥ 3; any upgrade rank > max; any meta nibble > max or
bits 28..31 set; ship mask has bits above 0..2, bit0 clear, or selected ship
not unlocked; offers longer than id+1 = 10, duplicated, pointing at a maxed
upgrade, all-zero in mode 2, or any nonzero outside mode 2; `pending_levels`
zero in mode 2 or nonzero elsewhere; flags bits other than bit0; sector_time >
wave length; hull_max < 0, hull outside 0..hull_max, hull ≤ 0 in run/level_up;
shield outside 0..shield_max; level < 1, xp_next < 1, xp ≥ xp_next; boss flag
with boss_max_hp ≠ sector boss hp or boss_hp outside 1..max, or boss fields
nonzero without the flag; dash_cd > dash_cd_max (when max > 0), dash_cd_max 0
in run/level_up, dash_charges > 1, dash_charges inconsistent with
`dash_cd_ms == 0` in run/level_up.

Loading is not a full save-game: the snapshot carries no entities. On load the
world is cleared, PRNG re-seeded from the stored seed, aim reset to right,
timers (spawn/lull/dash/i-frame) reset, event queue cleared, and if the boss
flag is set the boss entity is respawned on the arena edge with the saved HP.
`elapsed_ms` is ignored (no offline progress).

## Bot battery (measured 2026-12-28, `blood test --show-output -k battery`)

Bots drive real `tick`s through `apply_aim_packed` and the real offer
commands at 16 ms input steps.

- **idle**: no input at all.
- **naive**: walks straight at the nearest enemy and shoots; no dash, first offer.
- **kiter** (perfect reference): aims the nearest enemy, flees enemies within
  220 px + radius and enemy bullets (130 px, 6-tick lead) every tick, stays off
  the walls, pulls gently to center, dashes when an enemy is within 95 px or a
  bullet within 46 px and dash is ready; upgrade priority Twin 100, Rapid 95,
  Pierce 80, Missile 75, Spread 70, Shield 62, Rear 55, Hull 52, Thruster 46,
  Tractor 30, rerolls a set whose best offer scores < 70 while rerolls last.
- **human** (middle-skill calibration, see the model below): imperfect.

| bot | seed | result | time | sector | level | kills | credits | hull |
|---|---|---|---|---|---|---|---|---|
| idle | 101 | dead | 26.8 s | 1 | 3 | 19 | — | 0 |
| idle | 202 | dead | 28.7 s | 1 | 3 | 20 | — | 0 |
| idle | 303 | dead | 28.8 s | 1 | 3 | 20 | — | 0 |
| naive | 101 | dead | 57.1 s | 1 | 5 | 58 | — | 0 |
| naive | 202 | dead | 77.6 s | 1 | 6 | 103 | — | 0 |
| naive | 303 | dead | 63.4 s | 1 | 5 | 68 | — | 0 |
| kiter | 101 | **victory** | 303.3 s (5.06 min) | 3 | 15 | 754 | 3668 | 80 |
| kiter | 202 | **victory** | 292.9 s (4.88 min) | 3 | 13 | 778 | 3780 | 80 |
| kiter | 303 | **victory** | 298.1 s (4.97 min) | 3 | 14 | 762 | 3644 | 75 |
| kiter | 404 | **victory** | 302.1 s (5.03 min) | 3 | 13 | 769 | 3608 | 80 |
| kiter | 505 | **victory** | 292.9 s (4.88 min) | 3 | 12 | 786 | 3730 | 80 |
| human | 101 | **victory** | 327.4 s (5.46 min) | 3 | 17 | 719 | 3516 | 45 |
| human | 202 | dead | 307.2 s (5.12 min) | 3 | 13 | 410 | 1785 | 0 |
| human | 303 | dead | 278.7 s (4.65 min) | 3 | 15 | 517 | 2181 | 0 |
| human | 404 | dead | 323.2 s (5.39 min) | 3 | 17 | 749 | 3213 | 0 |
| human | 505 | dead | 194.2 s (3.24 min) | 2 | 12 | 323 | 1267 | 0 |

### Human-ish bot model (`BOT_HUMAN`)

Competent-but-imperfect player; tuned over the five battery seeds. All bot
randomness comes from its own local splitmix64 state seeded from the run seed
(`rng_mix((seed << 32) ^ 0xC0FFEE1234567)`), never from the sim PRNG.

| dimension | parameter | value |
|---|---|---|
| reaction lag | decision refresh (aim, move, dash held in between, enemy positions read only at refresh) | every 11–15 ticks = **176–240 ms** (hold 10–14 ticks, +0..4 jitter) |
| flinch | early re-refresh when an enemy is within 34 px or a bullet arrives in ≤ 3 ticks | 32 px bullet radius, 34 px enemy margin |
| aim error | held aim rotated by uniform random error per refresh | **±9°** (Q10 cos/sin table, no lead) |
| kiting radius | enemies (centre-to-centre incl. radius) / bullets (lead 5 ticks) | 220 px (+radius) / 130 px |
| kiting error | flee vector rotated by random angle per refresh | **±40°** (steps of 5°) |
| aim/move noise | uniform force added per axis per refresh | **±1500** (vs 600 button threshold) |
| dash | on refresh when enemy ≤ 85 px or bullet ≤ 50 px (lead 8 ticks) and dash ready | **85 %** attempt, 15 % stumble/delay to next refresh |
| wall avoidance / centre pull | same walls as kiter, weaker centre pull (÷12 vs ÷8) | — |
| upgrades | weighted random pick: Twin 100, Rapid 81, Spread 64, Missile 56, Shield 42, Rear 36, Hull 30, **Pierce 20** (underrated), Thruster 16, Tractor 9 | reroll only a weak set (best < 37) and only 50 % of the time |

Outcome: **1 win / 5** (seed 101, hull 45, 327.4 s — slower than every kiter
win and 30+ hull lower), 4 deaths all in sectors 2–3 (three deep in sector 3
at 279–323 s, one in sector 2 at 194 s), never a sector-1 death, every run
longer than the naive bot. That reads like a competent middle-skill player:
the imperfect aim, sparse upgrade picks and 15 % dash stumbles almost always
cost the run late in sector 3, while the flinch and 176–240 ms reaction keep
it comfortably past sector 1. Implication for difficulty: a solid human who
tracks threats continuously (no lag) should clear the run with moderate hull
to spare; the current tuning is fair rather than brutal, and the gap between
kiter (75–80 hull) and human (45 or dead) is mostly the aim error + upgrade
picks, not raw damage.

Assertions in `src/voidlance_tests.blood` (`test "battery"`):
- idle: dead on all 3 seeds, ≤ 60 s.
- naive: dead (never victory) on all 3 seeds, < 240 s.
- kiter: victory on ≥ 3 seeds (checked on 5: 101, 202, 303, 404, 505), each
  240–480 s (4–8 min), sector 3 reached, level ≥ 10 (target band ~12–20).
- human (all 5 seeds): never dies in sector 1 (`max_sector >= 2`), every run
  > 90 s and longer than the naive max, wins ≥ 1 and `< kiter_wins`, at least
  one death, every win's final hull < 70 (kiter finishes at 75–80), fastest
  win > kiter's slowest win (292.9–303.3 s → human 327.4 s).
- human determinism: seed 101 is re-run from a fresh state and must reproduce
  the identical `BotResult` and byte-identical snapshot.

The ABI-level test in `src/frame_tests.blood` also drives a full kiter run
through `game_step` (events drained every step) and asserts victory, those
event types and bank consistency.

## Wasm ABI summary

- Build: `blood build voidlance --cdylib --target wasm32-unknown-unknown -o web/voidlance.wasm`.
  Final size/hash: see `web/README.md` / `AGENTS.md` (regenerated by `./build.sh`).
- Exports: `game_open() -> u64`, `game_close(h) -> u32`, `game_step(h, now_ms, cmd, a, b) -> u32`,
  `game_read(h, out, len) -> u32`, `game_load(h, saved, len, elapsed_ms) -> u32`,
  `game_meta(out, len) -> u32`, `game_entities(h, out, len) -> u32`,
  `game_events(h, out, len) -> u32`. Imports: `[]`.
- Handle = `std.hot` box holding `Frame { s: State, last_ms, acc_ms, input, anchored }`;
  every export does `try_box_take` + `defer box_put`.
- Byte maps (snapshot 512 B, meta 1024 B, entities `8 + count×16`, events
  `4 + count×12`) are in `web/README.md` and asserted by `tools/verify_wasm.mjs`.

## Verification status

- `blood test`: 25 tests (13 core unit + bot battery + 11 frame/ABI tests).
- `blood check`, `blood lint`: clean (0 findings).
- `node tools/verify_wasm.mjs`: 413 checks.
- `./build.sh`: 67,196 bytes, sha256 `6dd65806249e51f8ec3ec7a8fa9af614ecc173a7abb8be568b9a1fa38280cbd0`.

## Open TODOs / known limits

- Elite enemies (entity flag bit1) are wired in the record layout but nothing
  spawns them yet; `flags` on ships is always 0 (dash cooldown is per-ship in
  code because the meta ship table has no field for it).
- Possessed/beam/other weapon archetypes are not implemented (only the 10
  contract upgrades).
- Loading a mid-run save restores no enemies (snapshot has no entity block) and
  resets the director timers to first-spawn defaults; the boss is respawned.
- `game_events` overflow drops newest events silently (cap 64, contract).
- No offline progress; `elapsed_ms` is accepted and ignored.
- Tuning: the human-ish bot (1 win / 5, rest dying in sectors 2–3, win at
  hull 45) is the middle-skill calibration anchor; it is deterministic, so any
  retune of numbers should re-check its outcome band in the battery.
- Analog move: the core only consumes a world-space analog vector; the
  aim-relative mapping (local stick -> world vector) lives in the wiring lane
  and is exercised by the `aim_relative_a` tests in both test files plus
  `tools/verify_wasm.mjs` (W with aim +y moves +y; W with aim +x moves +x).
