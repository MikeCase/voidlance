# Third-party notices

VoidLance's original source code and documentation are MIT licensed (see
`LICENSE`). The items below are **not** MIT — they remain under their own
terms, which apply to the copies bundled in this repository and on the live
page (`web/`).

## Fonts

### Departure Mono

- Copyright 2022–2024 Helena Zhang (helenazhang.com).
- Licensed under the **SIL Open Font License, Version 1.1**.
- Files: `web/fonts/departure-mono-regular.woff2`, `web/fonts/departure-mono-regular.otf`.
- Licence text: `web/fonts/departure-mono-LICENSE.txt` (shipped alongside the
  font files). The `.woff2` is a format-converted copy of the original; no
  Reserved Font Name is declared.
- Source: https://github.com/rektdeckard/departure-mono

### Elv Pixels

- **Elv Pixels font by ElvGames** — https://elvgames.itch.io/
- ElvGames custom asset terms: free to use in personal and commercial
  projects, **credit to ElvGames required**; not for crypto/NFT projects; the
  asset pack may not be sold, even modified; the font may not be claimed as
  your own. Used unmodified, as part of the game.
- Files: `web/fonts/elv-pixels-10.ttf`, `web/fonts/elv-pixels-12.ttf`,
  `web/fonts/elv-pixels-14.ttf`.
- Terms: `web/fonts/elv-pixels-LICENSE.txt`, full terms at
  https://elvgames.itch.io/terms

## Sprite art

### Space shooter kit (ships, bosses)

- **Space Shooter Game Kit** by CraftPix.net — https://craftpix.net/product/space-shooter-game-kit/
- Used under the **CraftPix File License** (Premium/paid products):
  https://craftpix.net/file-licenses/ — use, modification and distribution as
  part of the game are permitted; distribution of the source files is not.
  No attribution is required; courtesy credit: *Space Shooter Game Kit by
  CraftPix.net*.
- The 21 trimmed/downscaled ship PNGs are **not stored in this public
  repository**. They live in the private assets repo `MikeCase/voidlance-assets`
  and are injected into the deployed page at build time as part of the game;
  locally they are regenerated from the asset library by
  `tools/prep_assets.py` (see `tools/ASSETS.md`).

### Laser sprites

- **Assets Free Laser Bullets Pack 2020** by Wenrexa — https://wenrexa.itch.io/laser2020
- **CC0 1.0 Universal** (public domain dedication). No attribution required;
  courtesy credit: *Laser bullets by Wenrexa (CC0 1.0)*.
- Files: `web/assets/lasers/laser_01.png` … `laser_66.png`.

### Not included

The earlier prototype bundled assets from `Mega projectile pack`, `shootzy`
and `Stars/StarsColored` (no licence could be identified for any of them).
They have been removed from `web/assets/`. The starfield is drawn procedurally
in canvas, and in-game missiles are drawn from the CC0 laser sprites.

## Runtime

### Blood compiler and runtime

VoidLance's core (`src/*.blood`) is compiled by the Blood compiler to
`web/voidlance.wasm`, which embeds Blood's freestanding WebAssembly runtime.

- Blood — Copyright (c) 2026 Anomaly — **MIT License** —
  https://github.com/anomalyco/blood
- Full third-party notices for the Blood project:
  https://github.com/anomalyco/blood/blob/dev/THIRD-PARTY-NOTICES.md

```
MIT License

Copyright (c) 2026 Anomaly

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
