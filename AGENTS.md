# VoidLance — project notes for agents

2D top-down twin-stick survivor roguelite. Blood 0.0.23 compiles the
deterministic integer core to a freestanding `wasm32-unknown-unknown` cdylib
(`web/voidlance.wasm`); a static canvas page renders it (Lanes C/D own the
page). No bundler, no runtime network requests.

Read `DESIGN.md` (tuned numbers, rules, bot battery, open TODOs),
`web/README.md` (ABI byte maps, command semantics, adapter seam),
`CONTRACT.md` (frozen ABI/design contract), and
`../GlyphForge/spike/NOTES.md` + `../BannerAndBlade/AGENTS.md` (shared
Blood→wasm template).

## Commands (from `VoidLance/`)

| What | Command |
|---|---|
| Build wasm → `web/voidlance.wasm` | `./build.sh` |
| Play locally (port 8140) | `./play.sh` |
| Sim tests (25: unit + bot battery + frame) | `blood test` |
| Battery printout | `blood test --show-output -k battery` |
| Types / lints | `blood check` · `blood lint` |
| wasm ABI verify (node, 413 checks) | `node tools/verify_wasm.mjs` |
| Browser UI verify (headless Chromium, 247 checks) | `cd web && node verify_ui.mjs` |

`blood` lives in `~/.blood/bin` (prepend to PATH if missing); `build.sh` falls
back to it. Serve the page over HTTP, not `file://`.

## Layout

- `src/` — pure deterministic sim, `caps: []`, no clock/stdio/floats:
  - `state.blood` — constants, tables (upgrades, meta upgrades, ships, enemies,
    sectors), entity structs, `State`, splitmix64 PRNG, Q10 direction /
    isqrt helpers, derived player stats.
  - `meta.blood` — credit scaling, meta purchase, ship unlock/select, run
    start meta bonuses, `bank_run`, rank-nibble validation.
  - `combat.blood` — tick simulation: player move/dash/fire, missiles, wave
    director, enemy AI + boss patterns, collisions, shield/i-frames, xp orbs,
    level-up offers/reroll/choose, boss death / sector transitions / victory /
    death / abandon / dismiss, `spawn_boss`, `resume_loaded`.
  - `save.blood` — 512-byte snapshot v1 writer + validated reader, LE helpers.
  - `frame.blood` — `Frame` box, `frame_*` helpers, `game_*` exports (8),
    1024-byte meta blob, entity/event packing.
  - `frame_tests.blood` — 11 ABI-level tests (meta layout, lifecycle, clock,
    commands, analog move + aim-relative thrust, snapshot
    layout/round-trip/rejects, entities, events, ABI determinism, meta/ship
    flow).
  - `voidlance_tests.blood` — 13 unit tests (incl. analog move extension) + the
    `battery` test (idle, naive, kiter and human-ish bots; prints per-run lines
    and a summary).
- `web/` — `voidlance.wasm` (Lane A); `index.html`, `style.css`, `content.js`,
  `scene.js`, `fonts/` (Lane C); `game.js`, `wasm_adapter.js`, `audio.js`,
  `verify_ui.mjs` (Lane D); `assets/` (Lane B). `web/README.md` = ABI reference.
  The page talks only to `window.VoidLanceAdapter` (`open/step/read/entities/
  events/constants/save/load/devScenario`); `game.js` owns pause (page clock),
  the `{ b64 }` save envelope under `voidlance.save.v1` and the overlays;
  `audio.js` is an 18-hook WebAudio SFX synth (no music, mute persisted under
  `voidlance.audio.v1`). `?dev=title|combat|levelup|boss|dead|victory` are
  driven by a kiter bot over the real wasm inside `devScenario` (seed 101,
  64 ms chunks, best-offer pick, no rerolls) and hand the sim clock back so
  the run stays live; `window.__voidlance` is the `verify_ui.mjs` test surface.
  `verify_ui.mjs` writes `web/screenshots/dev-*.png` and `mobile.png`.
  It also asserts the §6.6 reticle via `info().reticle` (pointer tracking, enemy
  lock/lockKind, fire kick, idle breathing, shieldDown on the low-hull save,
  pause/HUD-overlap hiding, hidden on title) and the cursor rule: computed
  cursor `none` on `#game-canvas` in mode 1, OS cursor on the title and over
  the HUD clusters (the aim-cue chevrons themselves are not exposed in `info()`).
- `tools/verify_wasm.mjs` (Lane A); `tools/prep_assets.py`, `tools/ASSETS.md`,
  `tools/contact_sheets/` (Lane B). `CONTRACT.md` is the orchestrator's file.

## Rules that must not silently change

**ABI (frozen by CONTRACT.md §3):** export names, command codes 0..7, mode
numbers 0..4, event type numbers 0..18, snapshot offsets (512 B), meta blob
offsets (1024 B), entity record 16 B, event record 12 B, max 256 entities / 64
events. `tools/verify_wasm.mjs` asserts every one of these — if you retune
values, the meta blob carries them automatically, but the JS mirror constants
in `verify_wasm.mjs` (`UPGRADE_MAX`, `META_MAX`, `META_COSTS`, `SHIPS`,
`ENEMIES`, `SECTORS`, `XP_NEXT_1`) and the docs must be updated by hand.

**Tuning invariants (bot battery):** the `battery` test asserts idle dies ≤ 60 s,
naive dies before victory, and kiter wins on ≥ 3 seeds (checked on 5: 101, 202,
303, 404, 505) in 240–480 s with level ≥ 10. The **human-ish bot** (own local
PRNG seeded from the run seed; 176–240 ms reaction lag with short-range flinch,
±9° aim error, ±40° flee rotation + ±1500 noise, 85 % dash attempt, weighted
flawed upgrade picks — parameters in `DESIGN.md`) is the middle-skill anchor:
never dies in sector 1, every run > 90 s and longer than naive, wins ≥ 1 but
< kiter's 5/5, at least one death, wins at hull < 70 and slower than the
kiter's slowest win, and seed 101 re-runs byte-identically. Measured: 1 win /
5 (seed 101, hull 45, 327.4 s), deaths in sectors 2–3.
Current numbers: waves 75/85/95 s, boss HP 1400/3000/5000, spawn interval
1100→380 ms, xp curve `12 + 8(l-1) + 2(l-1)²`. Any retune must keep the
battery green, the `frame_tests` ABI kiter run winning, and `DESIGN.md` +
`web/README.md` tables in sync.

**Gameplay semantics to keep:** shield absorbs first then hull; 650 ms
i-frames after any hit; shield regen after 2400 ms without damage at
2 + 2/rank per second; dash 140 ms at 300% speed, 260 ms i-frames, cooldown
2200 ms (Phantom 1430) × 0.88^Thruster; there is no separate UNLOCK command —
`SELECT_SHIP` on a locked affordable ship buys the unlock;
CMD_INPUT `a` bit24 = analog move (i8 move_x bits 8..15, i8 move_y bits 16..23,
world space, normalised to full speed, dir bits 0..3 ignored; bit24 clear =
old 4-bit behaviour; dash follows analog → dir bits → aim);
**page controls (`game.js`): WASD/arrows are aim-relative thrust, not world
axes** — aim = mouse world − player (default facing right), forward `f =
normalize(aim)`, right `r = (-f.y, f.x)`, stick `lx = D−A`, `ly = W−S`, world
thrust `f*ly + r*lx` normalised to i8 and packed as `0x01000000 | mx<<8 |
my<<16 | dash<<4` (bit24 set every call, zero vector = idle); W always moves
toward the mouse aim and the dash follows that thrust vector;
auto-fire always runs at the last aim; level-up pauses the sim in mode 2; the
wave clock stops at the wave length once the boss spawns; boss death clears
hostiles and heals +15 hull; ABANDON emits DEATH with banked credits.

**Snapshot is not a full save:** it carries no entities. `game_load` clears
the world/events, re-seeds the PRNG from `seed`, resets aim right and the
director timers, re-anchors the clock, and respawns the boss with the saved HP
if `flags` bit0 is set. Validation rejects any malformed snapshot and leaves
the frame untouched; every snapshot the sim writes must pass validation
(there are 50+ flip tests in `frame_tests.blood` / `verify_wasm.mjs`).

## Blood → wasm gotchas that bit this project

- No `let mut` (locals are mutable by default); `mut` only on params / call
  sites. `let` inside tests is the same.
- `@derive(Copy)` on big structs trips `large_copy_struct` lint — `State` and
  `Watch` derive only `Eq`; dirty detection compares a small `Watch` projection
  of snapshot fields, never a clone of State.
- **Velocity scale**: `dir_q10 * speed_px_s / 250` gives sub-units/tick
  (1/256 px units). Dividing by 4000 made everything 16× too slow and the
  kiter never killed anything — if a bot stalls, check this first.
- i16 aim packing: `(b & 0xFFFF).to_u16().to_i16().to_i32()` for sign extension;
  conversions wrap silently, clamp before narrowing (`clamp_i16`).
- `for i in 0..8` infers `i: u64` when used in a shift; `for i in 0..MAX`
  (u32 const) is u32. Index arrays with `.to_u64()`.
- Untyped literal tuples in `match` arms need a type on one arm (`(1024i32, 0i32)`).
- Event queue is a 64-slot ring that only drains via `game_events`; long
  native tests must `clear_events` if they assert on late events (overflow
  drops the newest).
- Entities/events are packed from internal 1/256 px sub-units to 1/16 px
  (`to_fp16` rounds half away from zero); the snapshot stores player x/y in
  1/16 px, so a load rounds the player to 1/16 px.
- `frame_read` after `frame_load` for an enemy-free snapshot is byte-identical;
  with live enemies only `enemies_alive` (228) differs (boss reload: 0 → 1).

## Publishing, licences and private assets

- Public repo: `MikeCase/voidlance` → Pages `https://mikecase.github.io/voidlance/`
  (`.github/workflows/pages.yml`, uploads `web/`).
- **CraftPix ship sprites are NOT in the public repo** (`web/assets/ships/` is
  gitignored). The CraftPix licence (Premium/paid) allows use in the game but
  not redistribution of the source files. The 21 PNGs live in the private repo
  `MikeCase/voidlance-assets` (plus a read-only deploy key registered there and
  the private key stored as the `ASSETS_DEPLOY_KEY` Actions secret on
  `voidlance`). The Pages workflow clones the private repo, copies
  `ships/*.png` into `web/assets/ships/`, asserts 21 files, then deploys.
- Locally `python3 tools/prep_assets.py` regenerates the ships from
  `~/storage/game-assets/craftpix.net/craftpix-981156-space-shooter-game-kit/`.
  Contact sheets (`tools/contact_sheets/`) render licensed sprites too and are
  gitignored.
- Permitted in the public repo: the 66 Wenrexa laser PNGs (CC0 1.0), the
  manifest, fonts (Departure Mono OFL 1.1 with licence; Elv Pixels by ElvGames
  with licence + credit), screenshots of gameplay.
- Removed for lack of licence: `shipz` ocean ships, `Mega projectile pack`
  missiles, `shootzy` misc, `Stars/StarsColored` (sticker sheet, not a
  starfield). Missiles are drawn from CC0 laser sprites; starfield is procedural.
- `THIRD-PARTY-NOTICES.md` at repo root and `web/THIRD-PARTY-NOTICES.md` (served
  on Pages) records every third-party term and credit. Keep the copy in `web/`
  in sync. The root `LICENSE` (MIT) covers only our code/docs.
- History note: the public git history was rewritten once to drop the
  unlicensed/CraftPix art. If re-adding assets, never commit `web/assets/ships/`
  or contact sheets.
