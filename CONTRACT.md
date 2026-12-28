# VoidLance — build contract (wave 1)

2D top-down twin-stick survivor **roguelite** in **Blood 0.0.23** → wasm cdylib +
static canvas page. Same pipeline as `../BannerAndBlade` and `../GlyphForge`
(read those for the Blood→wasm ABI wrapper pattern, `std.hot` box handles,
`@export` one-liners, the Playwright verify harness).

Project root: `/home/splaq/1tbvolume/AICode/AI-Game/VoidLance/`

## 1. File ownership (no lane touches another lane's files)

| Owner | Files |
|---|---|
| **Lane A (core)** | `package.blood`, `build.sh`, `play.sh`, `.gitignore`, `src/**`, `tools/verify_wasm.mjs`, `DESIGN.md`, `AGENTS.md`, `web/README.md`, `web/voidlance.wasm` |
| **Lane B (assets)** | `tools/prep_assets.py`, `tools/ASSETS.md`, `tools/contact_sheets/**`, `web/assets/**` |
| **Lane C (design)** | `web/index.html`, `web/style.css`, `web/content.js`, `web/scene.js`, `web/fonts/**`, `web/UI-CONTRACT.md`, `web/screenshots/ui-*.png` (optional) |
| **Lane D (wiring, wave 2)** | `web/game.js`, `web/wasm_adapter.js`, `web/audio.js`, `web/verify_ui.mjs` |
| **Orchestrator** | `CONTRACT.md`, git init/commits, root `../AGENTS.md` |

`web/README.md` (Lane A) documents the ABI byte maps. `web/UI-CONTRACT.md` (Lane C)
documents the DOM ids, scene API and how `game.js` should drive it.

## 2. Game design (defaults; Lane A may tune numbers, must keep structure + document final numbers in DESIGN.md)

- World 1600×900 px. Canvas 1280×720 logical, camera follows player clamped to world.
- Fixed tick **16 ms**; ≤ 4 ticks per `game_step`; positions in **1/16 px** integer units.
- **Modes**: 0 title, 1 run, 2 level_up (paused, 3 offers), 3 dead, 4 victory.
- **Run**: 3 sectors. Sector wave phases 60 s / 70 s / 80 s with timed spawns ramping
  up; when the wave timer completes the **sector boss** spawns (regular spawns stop).
  Boss killed → next sector (small hull heal + 2 s lull) or, after sector 3, **victory**.
  Player death → dead. `abandon` banks credits and goes to dead.
- **Player**: hull/shield per ship + meta; shield regens after 2.4 s without damage;
  auto-fire at last aim; dash (140 ms burst, 260 ms i-frames, 2.2 s cooldown);
  contact/bullet hits: shield absorbs first, then hull; i-frames 650 ms after a hit.
- **Ships** (id 0..2): 0 **Interceptor** (free; hull 80, shield 40, speed 100%, dmg 100%,
  fire 100%, dash cd 2200 ms); 1 **Juggernaut** (unlock 250; hull 130, shield 60,
  speed 86%, dmg 120%, fire 100%); 2 **Phantom** (unlock 600; hull 65, shield 35,
  speed 124%, dmg 100%, fire 88%, dash cd 65%).
- **In-run upgrades** (id 0..9, max rank):
  0 Twin Cannon (4) +1 forward bolt lane per rank
  1 Spread Shot (4) +1 side pellet per rank (70 % dmg)
  2 Piercing Lance (3) +1 pierce and +12 % bolt dmg per rank
  3 Rapid Fire (5) fire interval ×0.88 per rank (floor 90 ms)
  4 Missile Rack (3) +1 homing missile per rank every 2400 ms (dmg 26, splash 36 px)
  5 Rear Turret (2) rank 1 one rear stream, rank 2 two (70 % dmg)
  6 Shield Capacitor (5) +12 shield max, +2/s regen per rank
  7 Hull Plating (5) +20 hull max and heal 20 on pick, per rank
  8 Thruster (4) +10 % move speed, dash cd ×0.88 per rank
  9 Tractor Beam (3) +28 % magnet radius, +10 % xp gain per rank
  Level-up: 3 distinct offers among upgrades with rank < max. Reroll allowed while
  rerolls > 0. Pending level-ups queue and open the next offer set after choosing.
- **Enemies** (kind 0..3; sector hp ×1.00/1.40/1.85, dmg ×1.00/1.15/1.30):
  0 Scout: hp 14, xp 3, r 11 px, contact 7, speed 135, melee chaser, credit 2
  1 Fighter: hp 32, xp 6, r 13 px, contact 9, speed 95, keeps 240–320 px range,
    aimed bolt every 1500 ms (dmg 8, 260 px/s), credit 4
  2 Cruiser: hp 115, xp 16, r 21 px, contact 11, speed 52, 8-way radial every 2400 ms
    (dmg 9, 180 px/s), credit 8
  3 Boss: hp 900/1900/3200 by sector, xp 70, r 38 px, contact 18, speed 46, credit 80.
    Patterns: 5-way aimed spread (1100 ms), 12-orb radial (2600 ms), 2 missiles
    (3400 ms). Phase 2 below 50 % hp: intervals ×0.72, radial → 16 orbs.
  Alive cap 70 regular enemies; spawn around arena edge ≥ 180 px from player.
- **XP / levels**: xp orbs drop at kill and magnet to the player. `xp_next` rises per
  level (Lane A tunes: target kiter bot reaches ~level 12–20 in a run).
- **Meta upgrades** (id 0..6; max rank; cost per rank):
  0 Reinforced Frame (5; 40,70,110,160,220) +10 starting hull/rank
  1 Shield Matrix (5; 40,70,110,160,220) +8 starting shield/rank
  2 Overcharged Guns (5; 60,100,150,210,280) +5 % dmg/rank
  3 Afterburner (5; 40,70,110,160,220) +4 % move speed/rank
  4 Scavenger (5; 50,90,140,200,270) +10 % credits/rank
  5 Reroll Module (3; 50,100,170) +1 starting reroll/rank (base 1)
  6 Head Start (4; 40,80,140,200) +8 % xp gain/rank
- **Credits**: kill credits + sector-clear bonus (35×sector) + boss bonus (60) + victory
  bonus (120), banked once at run end (death/victory/abandon) × Scavenger multiplier.
  Bank updates `runs`, `wins`, `best_sector`, `best_time_ms` (fastest victory),
  `total_kills`, `lifetime_credits`. Page passes a fresh random seed in `CMD_START`.

## 3. Wasm ABI (Lane A implements; frozen — Lane C/D code against it)

Manifest: `caps: []`, `ffi: Ffi { symbols: ["game_*"] }`. No `str` crosses.
Exports: `game_open() -> u64` (handle), `game_close(h) -> u32`, `game_step(h, now_ms: u64, cmd: u32, a: u32, b: u32) -> u32`,
`game_read(h, out, len) -> u32` (512), `game_load(h, saved, len, elapsed_ms: u64) -> u32` (1/0; no offline progress),
`game_meta(out, len) -> u32` (1024), `game_entities(h, out, len) -> u32`, `game_events(h, out, len) -> u32`.
All return 0 on bad handle / short buffer. Handle = `std.hot` box; `try_box_take` + `defer box_put`.
Plain `frame_*` helpers tested natively; `@export` fns are one-liners.

### Commands (`game_step`)
- `0 CMD_INPUT`: `a` = buttons bitmask (bit0 up, bit1 down, bit2 left, bit3 right,
  bit4 dash edge); `b` = packed aim: low 16 bits = i16 dx, high 16 bits = i16 dy
  (player-relative, any scale; 0,0 keeps previous aim). This call advances the
  clock: `acc += now - last`, run up to 4 ticks of 16 ms, keep remainder. Input
  latched for subsequent ticks (dash bit is edge-triggered: consumed on first tick).
  **Amendment (analog move):** bit24 of `a` = analog-move-present. When set,
  bits 8..15 = i8 move_x and bits 16..23 = i8 move_y (world-space thrust vector,
  any scale/magnitude; the core normalises the direction and moves at full move
  speed, ignoring bits 0..3). Bits 8..24 = 0 keeps the original 4-bit world-axis
  behaviour. Dash direction follows the active movement vector (analog when
  present, else dir bits, else aim). `b` is unchanged.
- `1 CHOOSE`: `a` = offer slot 0..2 (mode 2 only).
- `2 REROLL`: rerolls offers if rerolls > 0 (mode 2 only).
- `3 START`: `a` = ship id (must be unlocked, else ignored), `b` = seed u32 (0 → fixed
  default). From modes 0/3/4: new run, mode 1.
- `4 BUY_META`: `a` = meta upgrade id 0..6; spends credits if affordable & rank < max.
- `5 SELECT_SHIP`: `a` = ship id if unlocked.
- `6 ABANDON`: in run/level_up → bank run, mode 3.
- `7 DISMISS`: from dead/victory → mode 0.
- `8+` = no-op.
Non-INPUT calls: set `last_ms = max(last_ms, now_ms)`, clear `acc`, apply command,
no ticks. Any tick/command that changes state returns bit0 = 1, else 0.
First step after open/load anchors `last_ms = now_ms` with no ticks.

### State snapshot `game_read` — 512 bytes, little-endian
| off | type | field |
|---|---|---|
| 0 | u32 | version = 1 |
| 4 | u32 | mode (0 title,1 run,2 level_up,3 dead,4 victory) |
| 8 | u32 | sector (1..3) |
| 12 | u32 | ship_class (current run ship) |
| 16 | u64 | run_time_ms |
| 24 | u64 | sector_time_ms (wave elapsed; clamped at wave len once boss active) |
| 32 | u32 | kills |
| 36 | u32 | level (≥1) |
| 40 | u32 | xp |
| 44 | u32 | xp_next |
| 48 | u32 | credits_earned (this run, already × Scavenger) |
| 52 | u32 | pending_levels |
| 56 | u32 | rerolls |
| 60 | u32 | flags: bit0 boss_active |
| 64 | u64 | meta.credits |
| 72 | u32 | meta.ranks bitfield (4 bits per id: id*4) |
| 76 | u32 | meta.ships_unlocked bitmask (bit0 always 1) |
| 80 | u32 | meta.ship_selected |
| 84 | u32 | meta.runs |
| 88 | u32 | meta.wins |
| 92 | u32 | meta.best_sector |
| 96 | u32 | meta.bosses (total boss kills) |
| 100 | u32 | reserved |
| 104 | u64 | meta.best_time_ms (fastest victory, 0 = none) |
| 112 | u64 | meta.total_kills |
| 120 | u64 | meta.lifetime_credits |
| 128 | i32 | player.x (1/16 px) |
| 132 | i32 | player.y |
| 136 | i32 | player.hull |
| 140 | i32 | player.hull_max |
| 144 | i32 | player.shield |
| 148 | i32 | player.shield_max |
| 152 | u32 | player.dash_cd_ms (0 = ready) |
| 156 | u32 | player.dash_cd_max_ms |
| 160 | u32 | player.invuln_ms |
| 164 | u32 | player.fire_cd_ms |
| 168 | u32×10 | upgrade ranks (offset 168 + id*4) |
| 208 | u32 | offer slot 0: upgrade id + 1 (0 = none) |
| 212 | u32 | offer slot 1 |
| 216 | u32 | offer slot 2 |
| 220 | u32 | boss_hp (0 = none) |
| 224 | u32 | boss_max_hp |
| 228 | u32 | enemies_alive |
| 232 | u32 | seed (run seed) |
| 236 | u32 | run_ship |
| 240 | u32 | last_kills |
| 244 | u32 | last_sector |
| 248 | u32 | last_credits (banked) |
| 252 | u32 | last_victory (0/1) |
| 256 | u64 | last_time_ms |
| 264 | u32 | last_level |
| 268 | u32 | last_bosses |
| 272 | u32 | dash_charges (0 or 1) |
| 276..511 | — | zero |
`game_load`: validate version, mode ≤ 4, sector 1..3, ship ids, upgrade ranks ≤
max, meta rank nibbles ≤ max, ship mask bits, offers valid in mode 2, hull > 0
in run. Reject leaves state untouched. No offline time.

### Meta blob `game_meta` — 1024 bytes LE
Header (16 u32 at 0..64):
`0 version=1, 4 upgrade_count=10, 8 meta_upgrade_count=7, 12 ship_count=3, 16 enemy_count=4,
20 sector_count=3, 24 offer_count=3, 28 entity_record_bytes=16, 32 event_record_bytes=12,
36 snapshot_bytes=512, 40 max_entities=256, 44 max_events=64, 48 tick_ms=16,
52 max_catchup_ticks=4, 56 event_type_count=19, 60 meta_bytes=1024`.
- Upgrade table at 64: 10 × 16 B `{u32 id, u32 max_rank, u32 0, u32 0}`.
- Meta-upgrade table at 224: 7 × 32 B `{u32 id, u32 max_rank, u32 cost[5] (20 B), u32 0}`
  (unused cost slots = 0xFFFFFFFF).
- Ship table at 448: 3 × 32 B `{u32 id, u32 unlock_cost, i32 hull, i32 shield,
  i32 speed_pct, i32 dmg_pct, i32 fire_pct, u32 flags}` (speed/dmg/fire in percent,
  100 = base; Interceptor = 100/100/100).
- Enemy table at 544: 4 × 32 B `{u32 id, u32 hp, u32 xp, u32 radius_px,
  u32 contact_damage, u32 speed_px_s, u32 fire_interval_ms, u32 bullet_damage}`.
- Sector table at 672: 3 × 16 B `{u32 sector, u32 wave_ms, u32 boss_hp, u32 credits_bonus}`.
- Remaining bytes zero.

### Entities `game_entities` — `u32 count, u32 cap(256)`, then count × 16 B
`0 u8 kind, 1 u8 subtype, 2 u8 flags, 3 u8 hp_pct(0..255), 4 i16 x, 6 i16 y,
8 i16 vx, 10 i16 vy, 12 i16 hp, 14 i16 max_hp` (x/y/vx/vy in 1/16 px and
1/16 px per tick; coordinates stay within ±2047 px).
Kinds: 0 player (subtype = ship; flags bit0 = invuln or dashing; hp_pct = shield %),
1 player bullet (subtype 0 pulse, 1 spread pellet, 2 rear bolt), 2 enemy bullet
(subtype 0 laser, 1 radial plasma, 2 enemy missile, 3 boss orb),
3 enemy (subtype 0 scout, 1 fighter, 2 cruiser, 3 boss; flags bit0 hit flash,
bit1 elite, bit2 boss phase 2; hp/max_hp real), 4 xp orb (subtype 0 small, 1 large;
max_hp field = xp value), 5 player missile (subtype 0). Return bytes written
(8 + count*16) or 0 if `len < 8 + 256*16`? No: require `len >= 8 + count*16`, if
`len < 8` return 0. Fill in order player, enemies, player bullets, enemy bullets,
xp orbs, missiles.

### Events `game_events` — `u32 count, then count × 12 B`
`0 u8 type, 1 u8 a, 2 u16 b, 4 i16 x, 6 i16 y, 8 u32 c` (x/y in 1/16 px).
Reading drains the queue (cap 64; overflow drops new events). Returns bytes
written (4 + count*12) or 0 if `len < 4 + count*12`.
Types: 0 SHOT (a weapon 0 pulse/1 spread/2 rear/3 missile, x/y muzzle),
1 HIT (a target kind, b dmg, x/y, c target subtype), 2 KILL (a enemy kind, b xp,
x/y, c raw credit), 3 PLAYER_HIT (a 0 hull/1 shield, b dmg, x/y),
4 DASH (x/y), 5 PICKUP (a 0 xp, b amount, x/y, c new xp), 6 LEVEL_UP (a level,
b pending, x/y), 7 BOSS_SPAWN (a sector, x/y, c hp), 8 BOSS_DOWN (a sector, x/y,
c raw credit), 9 SECTOR_CLEAR (a sector, x/y player, c bonus), 10 VICTORY
(c credits banked), 11 DEATH (a sector, x/y, c credits banked), 12 UPGRADE
(a upgrade id, b new rank, x/y player), 13 REROLL (a rerolls left),
14 BUY_META (a meta id, b new rank, x/y), 15 SHIP_SELECT (a ship),
16 RUN_START (a ship, c seed), 17 ENEMY_SHOT (a bullet subtype, x/y),
18 SHIELD_BREAK (x/y).

## 4. JS adapter seam (Lane D implements `web/wasm_adapter.js`; Lane C designs DOM/scene against the `read()` shape)

`window.VoidLanceAdapter`:
- `ready` — Promise resolving once wasm is instantiated; `open()`; `step(nowMs, cmd, a, b) -> number`;
  `read() -> State`; `entities() -> { count, list: [{kind, subtype, flags, hpPct, x, y, vx, vy, hp, maxHp}] }` (px units);
  `events() -> [{type, a, b, x, y, c}]` (px units); `constants() -> Meta` (parsed meta blob as camelCase:
  `{ header:{...}, upgrades:[{id,maxRank}], metaUpgrades:[{id,maxRank,costs:[..]}],
     ships:[{id,unlockCost,hull,shield,speedPct,dmgPct,firePct,flags}],
     enemies:[{id,hp,xp,radiusPx,contactDamage,speedPxS,fireIntervalMs,bulletDamage}],
     sectors:[{sector,waveMs,bossHp,creditsBonus}] }`);
  `save() -> Uint8Array(512)`; `load(bytes) -> boolean`; `devScenario(name) -> void|Promise`.
- `State` shape:
```
{ version, mode, sector, shipClass, runTimeMs, sectorTimeMs, kills, level, xp, xpNext,
  creditsEarned, pendingLevels, rerolls, flags:{bossActive},
  meta:{ credits, ranks:[7], shipsUnlocked:[3 bools], shipSelected, runs, wins,
         bestSector, bosses, bestTimeMs, totalKills, lifetimeCredits },
  player:{ x, y, hull, hullMax, shield, shieldMax, dashCdMs, dashCdMaxMs, invulnMs, fireCdMs, dashCharges },
  upgrades:[10], offers:[upgradeId|null, upgradeId|null, upgradeId|null],
  boss:{ hp, maxHp }, enemiesAlive, seed, runShip,
  lastRun:{ kills, sector, credits, victory, timeMs, level, bosses } }
```
- `devScenario` seeds: `title`, `combat`, `levelup`, `boss`, `dead`, `victory`
  (drive the real wasm via scripted bot inputs — no synthetic snapshot bytes).
- Save envelope in `localStorage` key `voidlance.save.v1` = `{ b64 }` like BannerAndBlade.
- Pause: page-owned (stop feeding clock while paused, subtract paused time).

## 5. Asset kit (Lane B produces; names are the contract)

From `~/storage/game-assets/`:
- `web/assets/ships/<basename>.png` — every `shipz/images/ship_*.png` copied verbatim
  (80 files, RGBA, small). `web/assets/ships/ship_*.png` names unchanged.
- `web/assets/lasers/laser_NN.png` — all 66 laser sprites from
  `sprites_-_lasers_bullets_1_66v2.5/Laser Sprites/` (number preserved, e.g. `laser_01.png`).
- `web/assets/stars_bg.png` — `Stars/StarsColored/GameStarsColored.png` downscaled to
  2500 px wide (PNG, keep aspect).
- `web/assets/missiles/` — downscaled (≈ 96 px wide, frames aligned) copies of the
  `Mega projectile pack/pngs/misiles`: `missile_green_01..03.png`, `missile_red_01..03.png`,
  `missile_yellow_01..03.png`, `missile_green_icon.png`, `missile_red_icon.png`.
- `web/assets/misc/` — the 3 `shootzy/*.png` copied: `shootzy_sprite.png`,
  `shootzy_bullet.png`, `shootzy_weapon.png`.
- `web/assets/manifest.json` — `{ generated, counts, ships:{name:{w,h}}, lasers:[{name,w,h}],
  stars:{file,w,h,source}, missiles:{file,w,h}, misc:{file,w,h}, sources:[...] }`.
- `tools/contact_sheets/ships.png`, `lasers.png`, `missiles.png` (labeled montages for
  review) and `tools/ASSETS.md` (source, licensing notes: no licence files found in
  those archives — state that plainly, naming map, suggested picks).

## 6. Verification (final gate)

From `VoidLance/`:
- `blood test` (unit + bot battery), `blood check`, `blood lint`
- `./build.sh` → `web/voidlance.wasm`
- `node tools/verify_wasm.mjs` (module shape, meta map, snapshot validation,
  commands, determinism, events/entities buffers, meta purchase/credits)
- `cd web && node verify_ui.mjs` (headless Chromium via the cached Playwright loader
  approach copied from `../BannerAndBlade/web/verify_ui.mjs`; screenshots to `web/screenshots/`)
- Review seeds `?dev=title|combat|levelup|boss|dead|victory`; play via `./play.sh` port **8140**.
