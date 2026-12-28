# VoidLance

> **Status: early alpha.** It plays start to finish — three sectors, three bosses,
> meta-progression, saves — but it's a first pass. Balance is tuned against bots,
> not people. Expect rough edges.

**Play in the browser:** https://mikecase.github.io/voidlance/

A 2D top-down twin-stick survivor roguelite. You're one ship in a 1600×900 pocket
of vacuum with auto-fire and a mouse. Three sectors of timed waves, a boss at the
end of each, and a stack of upgrades you draft on level-up. Die and whatever
credits you dragged in stay banked — spend them in the drydock on permanent
upgrades and two more hulls.

Ten in-run upgrades (Twin Cannon, Spread Shot, Piercing Lance, Rapid Fire, Missile
Rack, Rear Turret, Shield Capacitor, Hull Plating, Thruster, Tractor Beam), three
ships (Interceptor, Juggernaut, Phantom), seven permanent upgrades, seven levels of
XP per run if you're doing well. A run is five minutes or so when it goes right.

The rules live in a deterministic integer core written in
[Blood](https://github.com/anomalyco/blood) and compiled to WebAssembly
(`web/voidlance.wasm`, 67 KB, no imports). A hand-written static canvas page
renders it — no bundler, no framework, no runtime network requests, saves in
`localStorage`.

![Title screen](web/screenshots/dev-title.png)
![Combat](web/screenshots/dev-combat.png)
![Level up](web/screenshots/dev-levelup.png)
![Boss](web/screenshots/dev-boss.png)

## Controls

| Input | Action |
|---|---|
| `WASD` / arrows | move |
| mouse | aim (auto-fire is always on) |
| `Space` | dash (brief i-frames) |
| `1` `2` `3` | take an upgrade card |
| `R` | reroll the offered cards |
| `P` / `Esc` | pause |
| `M` | mute |
| `Enter` | start / retry |

Keyboard and mouse only — on a phone you get a docked "best on desktop" notice.

## Review seeds

`index.html?dev=title|combat|levelup|boss|dead|victory` jumps straight to a state.
They're driven through the real wasm by a scripted kiter bot, not fake snapshots.

## Run it locally

```bash
python3 tools/prep_assets.py   # rebuilds web/assets/ (incl. the ships, which are gitignored)
./play.sh                      # http://127.0.0.1:8140/index.html
```

The CraftPix ship sprites are **not committed to this public repo** (their
licence forbids redistributing the source files). `prep_assets.py` regenerates
them from the local asset library; the Pages workflow pulls them from the
private `MikeCase/voidlance-assets` repo at deploy time, as part of the game.
Everything else in `web/assets/` (CC0 lasers, manifest) is public.

## Build and verify

| What | Command |
|---|---|
| Build wasm → `web/voidlance.wasm` | `./build.sh` |
| Sim tests (25: unit + bots) | `blood test` |
| Bot battery printout | `blood test --show-output -k battery` |
| Types / lints | `blood check` · `blood lint` |
| wasm ABI checks (413) | `node tools/verify_wasm.mjs` |
| Headless Chromium UI checks (234) | `cd web && node verify_ui.mjs` |
| Rebuild sprite kit + contact sheets | `python3 tools/prep_assets.py` |

Needs Blood 0.0.23 (`~/.blood/bin`), Node 22+, Python 3 + Pillow for the asset
script, and a cached Playwright Chromium for `verify_ui.mjs`.

Bot battery, for the curious: an idle bot dies in ~28 s, a naive one lasts under a
minute, and the kiter wins every seed in 290–305 s at level 12–15. A human who
actually dodges will find sector 1 light — that's the main thing alpha testing
needs to answer.

## Layout

| Path | What |
|---|---|
| `src/` | deterministic Blood sim: `state.blood`, `combat.blood`, `meta.blood`, `save.blood`, `frame.blood` (+ tests) |
| `web/` | static page: `index.html`, `style.css`, `content.js`, `scene.js`, `game.js`, `wasm_adapter.js`, `audio.js`, `assets/`, `fonts/` |
| `tools/` | `verify_wasm.mjs`, `prep_assets.py`, `ASSETS.md`, `contact_sheets/` |
| `DESIGN.md` | tuned numbers, rules, bot battery, open TODOs |
| `web/README.md` | ABI byte maps and adapter seam |
| `web/UI-CONTRACT.md` | DOM ids, scene API, overlay/state rules |
| `AGENTS.md`, `CONTRACT.md` | agent notes and the frozen build contract |

## Alpha caveats

- **No music.** Synth SFX only.
- **Balance is bot-tuned.** Humans dodge better than the bot in some places and
  worse in others; expect the difficulty curve to move.
- **Small content pool.** 10 upgrades, 3 ships, 7 permanent upgrades, 4 enemy
  types, 3 bosses. That's the whole game right now.
- **Desktop only in practice.** Portrait phones get a notice, not a layout.
- **Third-party art and fonts carry their own terms.** Ships come from the
  paid CraftPix space shooter kit (use in games OK, source-file redistribution
  not); lasers from Wenrexa (CC0); UI font Departure Mono (OFL 1.1); display
  font Elv Pixels by ElvGames (credit required). Full details, credits and
  exclusions in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md); what came
  from where is in `tools/ASSETS.md`.

## Licence

MIT covers VoidLance's own source code and documentation — see `LICENSE`.
Bundled third-party art, fonts and the Blood runtime keep their own terms: see
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).

Credit where it's due: ships from the CraftPix space shooter kit (courtesy
credit — not required), laser sprites by Wenrexa (CC0 1.0), UI font Departure
Mono by Helena Zhang (SIL OFL 1.1), display font Elv Pixels by ElvGames, and
the wasm core built with Blood (MIT, © Anomaly).
