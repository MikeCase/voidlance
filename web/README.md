# VoidLance wasm ABI — byte maps, commands, adapter seam

Everything in this file is implemented by `src/frame.blood` / `src/save.blood`
and checked by `tools/verify_wasm.mjs` (413 checks). The layouts are frozen by
`CONTRACT.md` §3; treat this as the field-by-field reference.

## Module

- File: `web/voidlance.wasm` (built by `./build.sh`, 67,196 bytes,
  sha256 `6dd65806249e51f8ec3ec7a8fa9af614ecc173a7abb8be568b9a1fa38280cbd0`).
- Imports: **none** (instantiate with `WebAssembly.instantiate(bytes, {})`).
- Exports: `memory`, `__wasm_call_ctors`, `blood_alloc`, `blood_free`,
  `__blood_last_trap_ptr`, plus the eight `game_*` entry points below.
  Call `__wasm_call_ctors?.()` once before anything else.
- JS conventions: `u64` arguments/returns are **BigInt** (`game_open` →
  `BigInt.asUintN(64, v)`); `u32` returns are Numbers (apply `>>> 0`); `[u8]`
  parameters are `(ptr, len)` scratch buffers from
  `blood_alloc(len, 16) >>> 0`; rebuild any `DataView`/typed array after a wasm
  call (memory can grow) and copy result bytes out before the next call.

## Exports

| export | signature | returns |
|---|---|---|
| `game_open` | `() -> u64` | non-zero box handle |
| `game_close` | `(h: u64) -> u32` | 1 if dropped, 0 for bad/stale/double close |
| `game_step` | `(h: u64, now_ms: u64, cmd: u32, a: u32, b: u32) -> u32` | bit0 = 1 when state changed; 0 for bad handle / no change |
| `game_read` | `(h: u64, out: [u8]) -> u32` | 512; 0 if `len < 512` or bad handle |
| `game_load` | `(h: u64, saved: [u8], elapsed_ms: u64) -> u32` | 1 accepted, 0 rejected (state untouched); `elapsed_ms` ignored |
| `game_meta` | `(out: [u8]) -> u32` | 1024; 0 if `len < 1024` |
| `game_entities` | `(h: u64, out: [u8]) -> u32` | `8 + count*16`; 0 if `len < 8` or `len < 8 + count*16` |
| `game_events` | `(h: u64, out: [u8]) -> u32` | `4 + count*12` (drains queue); 0 if `len < 4 + count*12` |

Bad/foreign/closed handles always answer 0 and never trap
(`try_box_take` + `defer box_put<Frame>`).

## Command semantics (`game_step`)

The first call on a handle after `game_open`/`game_load` only anchors
`last_ms = now_ms` (no ticks).

**`cmd = 0 CMD_INPUT`** — `a` = buttons bitmask (bit0 up, bit1 down, bit2 left,
bit3 right, bit4 dash edge); `b` = packed aim, low 16 bits = i16 dx, high 16
bits = i16 dy (player-relative, any scale; `(0,0)` keeps previous aim).

`a` bit layout (CONTRACT §3 amendment — analog move):

| bits | meaning |
|---|---|
| 0..3 | dir bits: 0 up, 1 down, 2 left, 3 right (world-axis, used only when bit24 is clear) |
| 4 | dash edge (consumed on the first tick of the call) |
| 8..15 | analog move: i8 `move_x` (two's complement, world space, any magnitude) |
| 16..23 | analog move: i8 `move_y` (two's complement, world space, any magnitude) |
| 24 | analog-move-present flag (`0x01000000`) |
| 25..31 | ignored |

- **Analog move** (bit24 set): the core sign-extends the i8 `move_x`/`move_y`
  bytes, normalises them with the same integer `isqrt`/Q10 direction used for
  aim, and moves the player at full move speed along that world-space vector.
  A zero vector means "no movement". While bit24 is set, dir bits 0..3 are
  ignored entirely. **Bit24 clear** ignores bytes 8..23 and keeps the 4-bit
  world-axis behaviour unchanged.
- **Dash direction** follows the active movement vector: analog (bit24 set and
  vector non-zero), else dir bits, else aim.
- Pack example (JS): `a = 0x01000000 | ((mx & 0xff) << 8) | ((my & 0xff) << 16)`
  for `mx, my ∈ [-128, 127]`; e.g. `mx = -100` → byte `156`. An axis vector
  moves at full speed regardless of magnitude; diagonals normalise to
  `726/726` Q10 (≈ 0.707 per axis).
- Aim-relative controls are page-side: with aim `f` (Q10 unit, from `b`), right
  `r = (-fy, fx)`, and local stick `(lx, ly)` (local `+x` = strafe right,
  local `-y` = "W" = forward toward aim), world thrust is
  `f * (-ly) + r * lx`, packed into the analog bytes above. E.g. aim +y with
  W → `(0, 127)` moves toward +y; aim +x with W → `(127, 0)`.
- `if now_ms > last_ms { acc += now_ms - last_ms; last_ms = now_ms }`
  (delta clamped to 1,000,000 ms; `acc` clamped to 1,000,000 ms).
- Latches the whole `a` word (dir bits, dash edge, analog bytes/flag) and aim,
  then runs `while acc >= 16 && ticks < 4 { tick; acc -= 16 }`.
  If `acc >= 16` after 4 ticks it is reduced to `acc % 16` (the remainder).
  A sub-tick remainder is kept across INPUT calls.
- The dash bit is an edge consumed on the **first tick** of the call (if the
  call runs 0 ticks it stays latched for the next call).
- Ticks only advance the run in mode 1 (run); a tick in mode 2/3/4/0 is a no-op
  (paused/dead), so `game_step` returns 0 unless a command changed state.

**`cmd = 1 CHOOSE`** — `a` = offer slot 0..2. Mode 2 only. Applies the offered
upgrade (emits UPGRADE), decrements pending levels; if more pending, rolls a
new offer set and stays in mode 2, else clears offers and returns to mode 1.

**`cmd = 2 REROLL`** — mode 2 and `rerolls > 0`: decrements rerolls, re-rolls
the 3 offers avoiding the current set when ≥ 3 other upgrades are available
(emits REROLL, a = rerolls left).

**`cmd = 3 START`** — `a` = ship id (0..2, must be unlocked), `b` = seed u32
(0 → `0x564F4944`). From modes 0/3/4: resets the run (sector 1, level 1, base
stats + meta bonuses), seeds the PRNG, clears entities, emits RUN_START
(a = ship, c = seed) and enters mode 1. Ignored in modes 1/2 or for locked or
unknown ships.

**`cmd = 4 BUY_META`** — `a` = meta upgrade id 0..6. If rank < max and
`meta.credits >= cost`, deducts credits, bumps the 4-bit rank nibble, emits
BUY_META (a = id, b = new rank, c = cost). Allowed in any mode.

**`cmd = 5 SELECT_SHIP`** — `a` = ship 0..2. Unlocked: selects it (emits
SHIP_SELECT a = ship); selecting the already-selected ship is a no-op.
Locked: if `meta.credits >= unlock_cost` (250 / 600), deducts credits, sets the
unlock bit and selects it (emits SHIP_SELECT). Otherwise ignored. This is the
unlock path — there is no separate UNLOCK command.

**`cmd = 6 ABANDON`** — modes 1/2 → banks the run (victory 0), emits DEATH
(a = sector, c = credits banked), clears offers/pending, mode 3.

**`cmd = 7 DISMISS`** — modes 3/4 → clears offers/world, mode 0 (title).

`8+` = no-op.

**Non-INPUT commands** (1..7): `last_ms = max(last_ms, now_ms)`, `acc = 0`,
apply the command, no ticks. They work even on the very first call.

Dirty bit: bit0 = 1 iff any snapshot-facing field changed (mode, sector, run
counters, meta, player fields, upgrades, offers, boss fields, last-run
summary). Aim changes and entity-only motion never occur without a tick, and a
tick in a run always advances `run_time_ms`.

## Snapshot — `game_read`, 512 bytes, little-endian

| off | type | field |
|---|---|---|
| 0 | u32 | version = 1 |
| 4 | u32 | mode (0 title, 1 run, 2 level_up, 3 dead, 4 victory) |
| 8 | u32 | sector (1..3) |
| 12 | u32 | ship_class (ship of the current run) |
| 16 | u64 | run_time_ms |
| 24 | u64 | sector_time_ms (wave elapsed; clamped at wave length once boss active) |
| 32 | u32 | kills |
| 36 | u32 | level (≥ 1) |
| 40 | u32 | xp |
| 44 | u32 | xp_next |
| 48 | u32 | credits_earned (this run, already × Scavenger) |
| 52 | u32 | pending_levels |
| 56 | u32 | rerolls |
| 60 | u32 | flags: bit0 boss_active |
| 64 | u64 | meta.credits |
| 72 | u32 | meta.ranks (4 bits per id: id*4, bits 28..31 zero) |
| 76 | u32 | meta.ships_unlocked (bitmask, bit0 always 1) |
| 80 | u32 | meta.ship_selected |
| 84 | u32 | meta.runs |
| 88 | u32 | meta.wins |
| 92 | u32 | meta.best_sector |
| 96 | u32 | meta.bosses (lifetime boss kills) |
| 100 | u32 | reserved (0) |
| 104 | u64 | meta.best_time_ms (fastest victory, 0 = none) |
| 112 | u64 | meta.total_kills |
| 120 | u64 | meta.lifetime_credits |
| 128 | i32 | player.x (1/16 px) |
| 132 | i32 | player.y (1/16 px) |
| 136 | i32 | player.hull |
| 140 | i32 | player.hull_max |
| 144 | i32 | player.shield |
| 148 | i32 | player.shield_max |
| 152 | u32 | player.dash_cd_ms (0 = ready) |
| 156 | u32 | player.dash_cd_max_ms |
| 160 | u32 | player.invuln_ms |
| 164 | u32 | player.fire_cd_ms |
| 168 | u32×10 | upgrade ranks (168 + id*4) |
| 208 | u32 | offer slot 0: upgrade id + 1 (0 = none) |
| 212 | u32 | offer slot 1 |
| 216 | u32 | offer slot 2 |
| 220 | u32 | boss_hp (0 = none) |
| 224 | u32 | boss_max_hp |
| 228 | u32 | enemies_alive (count of live enemy entities at write time) |
| 232 | u32 | seed (run seed) |
| 236 | u32 | run_ship |
| 240 | u32 | last_kills |
| 244 | u32 | last_sector |
| 248 | u32 | last_credits (banked credits) |
| 252 | u32 | last_victory (0/1) |
| 256 | u64 | last_time_ms |
| 264 | u32 | last_level |
| 268 | u32 | last_bosses |
| 272 | u32 | dash_charges (0 or 1; 1 iff dash_cd_ms == 0 in run/level_up) |
| 276..511 | — | zero |

**Validation on `game_load`** (reject = return 0, frame untouched; short
buffers < 512 rejected): version 1; mode ≤ 4; sector 1..3; ship_class /
run_ship / ship_selected < 3; upgrade ranks ≤ max; meta nibbles ≤ max with
bits 28..31 zero; ship mask within bits 0..2 with bit0 set and the selected
ship unlocked; each offer v ≤ 10, distinct, pointing at a non-maxed upgrade;
mode 2 requires ≥ 1 offer and pending_levels ≥ 1; other modes require zero
offers and pending_levels == 0; flags only bit0; sector_time ≤ wave length;
hull_max ≥ 0, 0 ≤ hull ≤ hull_max (and hull ≥ 1, hull_max ≥ 1 in modes 1/2);
0 ≤ shield ≤ shield_max; level ≥ 1, xp_next ≥ 1, xp < xp_next; boss_active
requires boss_max_hp == sector boss hp and 1 ≤ boss_hp ≤ boss_max_hp, while
inactive requires boss_hp == boss_max_hp == 0; dash_cd ≤ dash_cd_max when max
> 0; dash_cd_max ≥ 1 and dash_charges == (dash_cd_ms == 0) in modes 1/2;
dash_charges ≤ 1.

**Load semantics** (important for the adapter): the snapshot does **not**
carry entities. A valid load clears all entities and events, re-seeds the PRNG
from `seed`, resets aim to right, resets spawn/lull/dash/i-frame timers and
re-anchors the clock (`last_ms` re-anchors on the next step). If `flags` bit0
is set, the boss entity is respawned on the arena edge with `boss_hp` /
`boss_max_hp` (so the next `game_read` reports `enemies_alive = 1`); otherwise
`enemies_alive` reads 0. All other snapshot fields round-trip byte-identically.
There is no offline progress: `elapsed_ms` is ignored.

## Meta blob — `game_meta`, 1024 bytes, little-endian

Zero the whole buffer first; bytes 720..1023 are zero.

Header (16 × u32 at 0..64):

| off | field | value |
|---|---|---|
| 0 | version | 1 |
| 4 | upgrade_count | 10 |
| 8 | meta_upgrade_count | 7 |
| 12 | ship_count | 3 |
| 16 | enemy_count | 4 |
| 20 | sector_count | 3 |
| 24 | offer_count | 3 |
| 28 | entity_record_bytes | 16 |
| 32 | event_record_bytes | 12 |
| 36 | snapshot_bytes | 512 |
| 40 | max_entities | 256 |
| 44 | max_events | 64 |
| 48 | tick_ms | 16 |
| 52 | max_catchup_ticks | 4 |
| 56 | event_type_count | 19 |
| 60 | meta_bytes | 1024 |

**Upgrade table** at 64: 10 × 16 B `{u32 id, u32 max_rank, u32 0, u32 0}`,
max ranks `[4,4,3,5,3,2,5,5,4,3]`.

**Meta-upgrade table** at 224: 7 × 32 B `{u32 id, u32 max_rank, u32 cost[5], u32 0}`
(unused cost slots = `0xFFFFFFFF`):

| id | max | costs |
|---|---|---|
| 0 Reinforced Frame | 5 | 40,70,110,160,220 |
| 1 Shield Matrix | 5 | 40,70,110,160,220 |
| 2 Overcharged Guns | 5 | 60,100,150,210,280 |
| 3 Afterburner | 5 | 40,70,110,160,220 |
| 4 Scavenger | 5 | 50,90,140,200,270 |
| 5 Reroll Module | 3 | 50,100,170,FFFFFFFF,FFFFFFFF |
| 6 Head Start | 4 | 40,80,140,200,FFFFFFFF |

**Ship table** at 448: 3 × 32 B `{u32 id, u32 unlock_cost, i32 hull, i32 shield, i32 speed_pct, i32 dmg_pct, i32 fire_pct, u32 flags}`
(flags always 0; dash cooldown is per-ship in code: 2200/2200/1430 ms):

| id | ship | unlock_cost | hull | shield | speed% | dmg% | fire% |
|---|---|---|---|---|---|---|---|
| 0 | Interceptor | 0 | 80 | 40 | 100 | 100 | 100 |
| 1 | Juggernaut | 250 | 130 | 60 | 86 | 120 | 100 |
| 2 | Phantom | 600 | 65 | 35 | 124 | 100 | 88 |

**Enemy table** at 544: 4 × 32 B `{u32 id, u32 hp, u32 xp, u32 radius_px, u32 contact_damage, u32 speed_px_s, u32 fire_interval_ms, u32 bullet_damage}`:

| id | hp | xp | r px | contact | speed | fire ms | bullet dmg |
|---|---|---|---|---|---|---|---|
| 0 Scout | 14 | 3 | 11 | 7 | 135 | 0 | 0 |
| 1 Fighter | 32 | 6 | 13 | 9 | 95 | 1500 | 8 |
| 2 Cruiser | 115 | 16 | 21 | 11 | 52 | 2400 | 9 |
| 3 Boss | 1400 (sector-1 HP) | 70 | 38 | 18 | 46 | 1100 | 10 |

**Sector table** at 672: 3 × 16 B `{u32 sector, u32 wave_ms, u32 boss_hp, u32 credits_bonus}`:

| sector | wave_ms | boss_hp | credits_bonus |
|---|---|---|---|
| 1 | 75000 | 1400 | 35 |
| 2 | 85000 | 3000 | 70 |
| 3 | 95000 | 5000 | 105 |

## Entities — `game_entities`

`u32 count, u32 cap (256)`, then `count × 16 B`:

| off | type | field |
|---|---|---|
| 0 | u8 | kind: 0 player, 1 player bullet, 2 enemy bullet, 3 enemy, 4 xp orb, 5 player missile |
| 1 | u8 | subtype: player = ship; pbullet 0 pulse / 1 spread / 2 rear; ebullet 0 laser / 1 radial / 2 missile / 3 boss orb; enemy 0 scout / 1 fighter / 2 cruiser / 3 boss; orb 0 small / 1 large; missile 0 |
| 2 | u8 | flags: player bit0 invuln or dashing; enemy bit0 hit flash, bit1 elite (unused), bit2 boss phase 2 |
| 3 | u8 | hp_pct 0..255 (player = shield %, enemy = hp/max_hp, others 255) |
| 4 | i16 | x (1/16 px; divide by 16 for px) |
| 6 | i16 | y (1/16 px) |
| 8 | i16 | vx (1/16 px per tick) |
| 10 | i16 | vy (1/16 px per tick) |
| 12 | i16 | hp (player hull, enemy hp, bullet/missile damage, orb 0) |
| 14 | i16 | max_hp (player hull_max, enemy max_hp, orb xp value, else 0) |

Packing order: **player (always first), enemies, player bullets, enemy
bullets, xp orbs, missiles**; the list is truncated at 256 records. Requires
`len >= 8` and `len >= 8 + count*16` (otherwise returns 0 without writing);
a 4,104-byte buffer always suffices.

## Events — `game_events`

`u32 count, then count × 12 B`:

| off | type | field |
|---|---|---|
| 0 | u8 | type (0..18) |
| 1 | u8 | a |
| 2 | u16 | b |
| 4 | i16 | x (1/16 px) |
| 6 | i16 | y (1/16 px) |
| 8 | u32 | c |

Reading **drains** the queue (ring of 64; overflow drops new events). Requires
`len >= 4 + count*12`, else returns 0 and does not drain. A 772-byte buffer
always suffices.

| type | name | a | b | x/y | c |
|---|---|---|---|---|---|
| 0 | SHOT | weapon 0 pulse / 1 spread / 2 rear / 3 missile | 0 | muzzle | 0 |
| 1 | HIT | target kind (3 enemy) | dmg | target | target subtype (enemy kind) |
| 2 | KILL | enemy kind 0..3 | xp | enemy pos | raw credit |
| 3 | PLAYER_HIT | 0 hull / 1 shield | dmg | player | 0 |
| 4 | DASH | 0 | 0 | player | 0 |
| 5 | PICKUP | 0 xp | amount | orb pos | new xp |
| 6 | LEVEL_UP | new level | pending levels | player | 0 |
| 7 | BOSS_SPAWN | sector | 0 | boss pos | hp |
| 8 | BOSS_DOWN | sector | 0 | boss pos | raw boss bonus (60) |
| 9 | SECTOR_CLEAR | sector | 0 | player | raw sector bonus (35×sector) |
| 10 | VICTORY | 0 | 0 | player | credits banked |
| 11 | DEATH | sector | 0 | player | credits banked |
| 12 | UPGRADE | upgrade id | new rank | player | 0 |
| 13 | REROLL | rerolls left | 0 | 0 | 0 |
| 14 | BUY_META | meta id | new rank | player | cost |
| 15 | SHIP_SELECT | ship id | 0 | 0 | 0 |
| 16 | RUN_START | ship id | 0 | player | seed |
| 17 | ENEMY_SHOT | bullet subtype 0..3 | 0 | shooter | 0 |
| 18 | SHIELD_BREAK | 0 | 0 | player | 0 |

SHOT is emitted once per weapon type per volley (pulse, spread, rear, missile),
not per bullet. ABANDON emits DEATH (a = sector, c = credits banked).
DEATH/VICTORY x/y = player position at that moment.

## Adapter seam (`window.VoidLanceAdapter`, implemented by Lane D)

The page talks only to the adapter; the adapter maps wasm bytes into the
contract's `State` shape (`CONTRACT.md` §4):

- `ready` — Promise resolving when wasm is instantiated; `open()`; `step(nowMs, cmd, a, b) -> number`;
  `read() -> State`; `entities() -> { count, list }` (px units: x/y/vx/vy divided
  by 16); `events() -> [{type, a, b, x, y, c}]` (px units); `constants() -> Meta`
  (camelCase parse of the 1024-byte meta blob); `save() -> Uint8Array(512)`;
  `load(bytes) -> boolean`; `devScenario(name)`.
- `read()` mapping notes: snapshot fields map 1:1 to `State`; `player.x/y` are
  `i32 / 16`; `meta.ranks` → 7 nibbles; `meta.ships_unlocked` → 3 booleans;
  `offers` → `[id|null, id|null, id|null]`; `flags.bossActive` = bit0; `boss`
  = `{hp, maxHp}`; `lastRun` = `{kills, sector, credits, victory, timeMs,
  level, bosses}`.
- Buffers: one 512-byte scratch for `game_read`/`game_load`, a 4,104-byte
  scratch for `game_entities`, a 772-byte scratch for `game_events`, a
  1,024-byte scratch for `game_meta`. Allocate once with `blood_alloc(n, 16)`,
  copy result bytes out before the next call.
- `devScenario` seeds (`title`, `combat`, `levelup`, `boss`, `dead`, `victory`)
  must be produced by driving the real wasm through commands/bot inputs and/or
  `game_load` with crafted snapshot bytes — not by synthesising fake state.
  A valid `levelup` snapshot can be built from the layout above (mode 2,
  pending ≥ 1, 3 distinct offers) or reached by playing; `victory`/`dead`
  snapshots load directly and `DISMISS` returns to title.
- Persistence: `localStorage` key `voidlance.save.v1` = `{ b64 }` holding the
  512-byte snapshot; `load()` restores it and returns false on rejected bytes
  (state untouched). Because the snapshot has no entities, a loaded mid-run
  save resumes with an empty field (boss respawned if it was active) — the
  page is free to warn or simply continue.
- Pause is page-owned: stop calling `step` while paused and subtract paused
  time from `nowMs` (the core has no pause concept; it only sees the clock).
- u64 fields (`run_time_ms`, `meta.*`, `last_time_ms`) arrive as BigInt; the
  page's `State` shape uses Numbers for ms values (well within 2^53).

### Lane D implementation notes (`wasm_adapter.js`, `game.js`, `audio.js`, `verify_ui.mjs`)

- **Buffers**: 512 B `read` scratch, 512 B `load` scratch, 4,104 B entity
  scratch (`8 + 256×16`), 772 B event scratch (`4 + 64×12`), 1,024 B meta
  scratch — all `blood_alloc(n, 16)`, result bytes copied out before the next
  call. `constants()` returns the parsed meta blob once: `header` (camelCase),
  `upgrades[{id,maxRank}]`, `metaUpgrades[{id,maxRank,costs[5]}]` (unused cost
  slots stay raw `0xFFFFFFFF`; callers only index `rank < maxRank`),
  `ships[...]`, `enemies[...]`, `sectors[...]`.
- **`devScenario(name)`** drives the real wasm — never synthetic bytes:
  `open()` → `START(ship 0, seed 101)` → a JS kiter bot stepped in 64 ms (4-tick)
  chunks via `CMD_INPUT` / `CMD_CHOOSE` (aim nearest enemy, flee enemies and
  10-tick-lead enemy bullets, wall/centre steering, dash inside 95 px of an
  enemy or 54 px of a bullet, upgrade choice by kiter priority, **never
  rerolls**). Scenarios: `title` (fresh open), `combat` (~25 s), `levelup`
  (until mode 2), `boss` (until `bossActive`), `dead` (until mode 3, else
  `ABANDON` after 20 s → banked dead summary), `victory` (full run, ≈ 316 s
  sim on seed 101 ≈ 0.3 s real). The event ring is drained every chunk except
  the last, so the page receives the final chunk's events (LEVEL_UP,
  BOSS_SPAWN, DEATH + banked credits, BOSS_DOWN + VICTORY …) and plays their
  hooks/effects.
- **Dev clock**: `devScenario` resolves `{ name, clock, mode, elapsed }` where
  `clock` is the last virtual timestamp fed to `game_step`. `game.js` sets
  `clockBase = clock - performance.now()` so the live loop continues the sim
  clock from there (otherwise the wasm's `last_ms` would sit in the future and
  the run would freeze).
- **Pause / clock**: page clock = `performance.now() + clockBase`, frozen at
  `pausedAt + clockBase` while paused; `resume()` shifts `clockBase` by the
  paused duration. While paused `game.js` skips `step`, keeps reading state,
  draws with `dtMs = 0`, keeps the HUD and shows `#pause-screen` (the level-up
  overlay is hidden while paused; it returns on resume). Hotkeys follow
  UI-CONTRACT §7.2; `visibilitychange` (hidden) auto-pauses and persists.
- **Input packing / aim-relative thrust (`game.js`)**: every frame `game.js`
  derives the aim vector from the mouse (`aimWorld - player`, camera clamped
  `0..320 × 0..180`; last aim kept when the mouse has not moved; JS default
  `(1, 0)` = the core's default facing) and sends it as `b`. WASD / arrows are
  thrust in that aim frame: `lx = D − A`, `ly = W − S` (W = forward toward the
  aim), right `r = (-f.y, f.x)` with `f = normalize(aim)`, world thrust
  `v = f*ly + r*lx`, normalised and quantised to i8 (`round(v*127)`, clamped
  ±127). `CMD_INPUT a = 0x01000000 | ((mx & 0xff) << 8) | ((my & 0xff) << 16)
  | (dashEdge ? 16 : 0) >>> 0` — bit24 is set on every call (zero vector = no
  movement, so the core falls back to the aim for a keyless dash). Examples:
  aim +x, W → `mx=127,my=0` (+x); aim −y, W → `my=-127 (0x81)`; aim +x, D →
  `my=127` (+y strafe); W+A at 45° → `(±90, ±90)`. Dash direction therefore
  follows the thrust vector (core: analog → dir bits → aim). `lastInput()` on
  `__voidlance` exposes `{ word, aim, aimVec }` for the verifier.
- **Save**: `localStorage['voidlance.save.v1']` = `{"b64":"<512 snapshot bytes>"}`
  (the single key `b64`; no meta wrapper, no audio state). Written on the 2 s
  autosave tick, ~150 ms after a state-changing command / mode transition, and
  on `pagehide` / `beforeunload` / tab hide. `?dev=` pages never persist and
  never read the save. Rejected payloads (short, non-JSON, invalid snapshot) →
  fresh frame. `game_load(..., 0n)`: no offline time.
- **Failure path**: if the wasm fetch/instantiate fails, `adapter.ready`
  rejects; `game.js` calls `fatal(err)` → `#vl-fatal[role=alert]` inline
  message, `document.documentElement.dataset.vlError`, `__voidlance.error()`
  non-empty, `ready()` false, no uncaught errors.
- **Test surface** (`window.__voidlance`): `adapter`, `scene`, `audio`,
  `ready()`, `error()`, `dev()`, `getState()`, `getConstants()`, `refresh()`,
  `dom()`, `rects()`, `sceneInfo()`, `audioEvents()`, `audioState()`,
  `envelope()`, `persist()`, `paused()`, `setPaused(v)`, `clock()`, `packAim()`,
  `lastInput()`.
- **`verify_ui.mjs`** (247 checks, headless Chromium via the cached Playwright
  loader + `python3 -m http.server`): kit inventory derived from
  `assets/manifest.json` + directory listings (exactly 21 craftpix ships +
  66 lasers on disk; the 13 removed missile/misc/stars/old-`ship_*` paths 404;
  every page request is tracked and any fetch of a removed asset fails
  `checkClean`), fresh boot (scene loads exactly the 30 sprites — 21 ships +
  `laser_02,03,07,10,14,15,37,43,64` — and the title requests no other asset),
  reskin (ship-card `player_{0,1,2}_t1.png` art decoded, `#title-colophon`
  text + placement, Departure Mono, `SHIPS.tierForState` / `playerSprite` /
  `enemySprite` thresholds, hull tier on the dev seeds: t1 combat, t2 boss,
  t4 victory), audio (18 hooks, throttle, mute, persistence), live play
  (start/HUD, aim-frame thrust for WASD/arrows in both aim directions + i8
  packing bytes + normalised diagonal + dash along the thrust vector, mouse
  aim + kills/pause freeze/abandon/retry/title), reticle & cursor (§6.6, on
  `?dev=combat` unless noted: `info().reticle` visible + x/y tracking ±2 px on
  clear canvas points, computed cursor `none` on the canvas in mode 1 vs OS
  cursor on `?dev=title` and over the HUD clusters, live-enemy hover lock
  `target`/`lock > 0.8`/`lockKind` matched against the enemy under the pointer's
  world position, lock release on empty space, fire kick `fired` sampled over
  auto-fire, `idle` after 1.5 s still, `shieldDown` true + visible on the
  low-hull/no-shield save and false with shield online, pause overlay hides it
  and it returns after resume + pointer move), title shop (meta buy, ship
  unlock/select, launch with selected ship, reload), `?dev=levelup` (click,
  keyboard, reroll key + button), `?dev=title|combat|boss|dead|victory`,
  autosave + mid-run reload + low-hull classes + bad envelopes, missing-wasm
  message, mobile 390×844 compact, reduced motion. Dash measurements poll for
  the dash start and re-measure a short window after the cooldown, so headless
  frame jitter cannot flake them. Screenshots written to `web/screenshots/`:
  `dev-title.png`, `dev-combat.png`, `dev-levelup.png`, `dev-boss.png`,
  `dev-dead.png`, `dev-victory.png`, `mobile.png`.
