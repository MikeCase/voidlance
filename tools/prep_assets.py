#!/usr/bin/env python3
"""VoidLance — Lane B asset preparation.

Rerunnable from any cwd (`python3 tools/prep_assets.py`). Reads the licensed
source assets under ~/storage/game-assets/ and (re)builds:

  web/assets/ships/      player_0..2_t1..5, enemy_0..2, boss_1..3  (CraftPix space kit, trimmed + downscaled)
  web/assets/lasers/     laser_01..66.png        (verbatim, Wenrexa CC0 1.0)
  web/assets/manifest.json
  tools/contact_sheets/  ships.png lasers.png picks.png

Anything else under web/assets/ (the removed missiles/, misc/, stars_bg.png)
is deleted on every run, so unlicensed leftovers cannot survive a rebuild.

Only stdlib + Pillow are required. Outputs are overwritten in place; nothing
outside of web/assets/ and tools/contact_sheets/ is touched.
"""

from __future__ import annotations

import json
import math
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:  # pragma: no cover
    sys.exit("Pillow is required: python3 -m pip install Pillow")

ROOT = Path(__file__).resolve().parent.parent
SRC = Path.home() / "storage" / "game-assets"
OUT = ROOT / "web" / "assets"
SHEETS = ROOT / "tools" / "contact_sheets"

# Source paths (relative to SRC) — recorded verbatim in the manifest.
SPACE_KIT = "craftpix.net/craftpix-981156-space-shooter-game-kit"
KIT_PLAYER_PNG = f"{SPACE_KIT}/Spaceship-2d-game-sprites/PNG"
KIT_ENEMY_PNG = f"{SPACE_KIT}/Enemy-spaceship-game-sprites/PNG/Ships"
KIT_UFO_PNG = f"{SPACE_KIT}/Ufo-spaceship-game-sprites/PNG/Ships"
KIT_PIRATE_PNG = f"{SPACE_KIT}/Pirate-spaceship-game-sprites/PNG/Ships"
KIT_BOSS_PNG = f"{SPACE_KIT}/Boss-spaceship-game-sprites/PNG"

SRC_LASERS = "sprites_-_lasers_bullets_1_66v2.5/Laser Sprites"

# ---- ship kit (craftpix space shooter game kit, id 981156) ----------------
PLAYER_MAX_DIM = 160
ENEMY_MAX_DIM = 128
CRUISER_MAX_DIM = 176
BOSS_MAX_DIM = 384
SHIP_SAFE_MARGIN = 0.02  # fraction of the trimmed max dim, kept on every side

# (prefix, class name, colour, source folder under Spaceship-2d-game-sprites/PNG)
PLAYER_CLASSES = [
    ("player_0", "Interceptor", "blue", "Ship_01"),
    ("player_1", "Juggernaut", "red", "Ship_02"),
    ("player_2", "Phantom", "gold", "Ship_03"),
]
PLAYER_TIERS = 5

# (output stem, role, source png relative to SRC, max dim, note)
ENEMY_SHIPS = [
    (
        "enemy_0",
        "scout",
        f"{KIT_ENEMY_PNG}/Ship_01.png",
        ENEMY_MAX_DIM,
        "crystal fleet: compact blue arrowhead, quick dart read",
    ),
    (
        "enemy_1",
        "fighter",
        f"{KIT_UFO_PNG}/Ship_03.png",
        ENEMY_MAX_DIM,
        "UFO fleet: slim organic fuselage with eye spots",
    ),
    (
        "enemy_2",
        "cruiser",
        f"{KIT_PIRATE_PNG}/Ship_06.png",
        CRUISER_MAX_DIM,
        "pirate fleet: broad armoured gunboat, heaviest silhouette",
    ),
]
BOSS_SHIPS = [
    (
        "boss_1",
        f"{KIT_BOSS_PNG}/Boss_01/Boss_Full.png",
        BOSS_MAX_DIM,
        "orange pirate-style mech",
    ),
    (
        "boss_2",
        f"{KIT_BOSS_PNG}/Boss_02/Boss_Full.png",
        BOSS_MAX_DIM,
        "blue crystal X-wing formation",
    ),
    (
        "boss_3",
        f"{KIT_BOSS_PNG}/Boss_03/Boss_Full.png",
        BOSS_MAX_DIM,
        "orange/gold organic UFO with green orbs",
    ),
]

# Recommended on-canvas max dimension at 1280x720 logical (documented, not enforced).
DISPLAY_MAX_DIM = {
    "player": 64,
    "enemy_0": 48,
    "enemy_1": 64,
    "enemy_2": 92,
    "boss_1": 150,
    "boss_2": 150,
    "boss_3": 150,
}

# Visual palette for contact sheets (dark, neutral-cool).
BG = (10, 14, 26, 255)
CELL_BG = (16, 22, 40, 255)
CELL_BORDER = (36, 48, 78, 255)
TEXT = (203, 213, 225, 255)
TEXT_DIM = (120, 136, 166, 255)
ACCENT = (94, 234, 212, 255)
TITLE_BG = (13, 18, 33, 255)

FONT_CANDIDATES_REGULAR = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
]
FONT_CANDIDATES_MONO = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
]
FONT_CANDIDATES_BOLD = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------


def fail(msg: str) -> "NoReturn":
    raise SystemExit(f"[prep_assets] ERROR: {msg}")


def require(path: Path) -> Path:
    if not path.exists():
        fail(f"missing source: {path}")
    return path


def ensure_clean_dir(path: Path) -> None:
    """Recreate an output directory so stale files never linger."""
    if path.exists():
        shutil.rmtree(path)
    path.mkdir(parents=True, exist_ok=True)


def copy_verbatim(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)


def premultiplied_resize(
    im: Image.Image, size: tuple[int, int], resample=Image.Resampling.LANCZOS
) -> Image.Image:
    """RGBA resize that avoids dark halos from RGB under alpha=0 pixels."""
    if im.mode != "RGBA":
        return im.resize(size, resample)
    import numpy as np
    from PIL import ImageChops

    r, g, b, a = im.split()
    # premultiply: c' = c * a / 255
    chans = [ImageChops.multiply(ch, a) for ch in (r, g, b)]
    pre = Image.merge("RGBA", (*chans, a)).resize(size, resample)
    arr = np.asarray(pre).astype(np.float32)
    alpha = arr[..., 3:4]
    rgb = arr[..., :3]
    safe = np.where(alpha > 0, 255.0 / np.maximum(alpha, 1e-6), 0.0)
    rgb_out = np.clip(rgb * safe, 0, 255)
    out_arr = np.concatenate([rgb_out, alpha], axis=-1).astype(np.uint8)
    return Image.fromarray(out_arr, "RGBA")


def fit_box(
    im: Image.Image, box_w: int, box_h: int, upscale: bool = True
) -> Image.Image:
    w, h = im.size
    scale = min(box_w / w, box_h / h)
    if not upscale:
        scale = min(scale, 1.0)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    if (nw, nh) == (w, h):
        return im
    # nearest keeps tiny pixel art crisp when magnified a lot, otherwise lanczos
    resample = Image.Resampling.NEAREST if scale >= 3 else Image.Resampling.LANCZOS
    if im.mode == "RGBA":
        return premultiplied_resize(im, (nw, nh), resample)
    return im.resize((nw, nh), resample)


def scale_to_max(im: Image.Image, max_dim: int) -> Image.Image:
    """Scale so the longer side is max_dim (never upscales)."""
    w, h = im.size
    scale = min(max_dim / max(w, h), 1.0)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    if (nw, nh) == (w, h):
        return im
    return premultiplied_resize(im, (nw, nh), Image.Resampling.LANCZOS)


# --------------------------------------------------------------------------
# Fonts for contact sheets
# --------------------------------------------------------------------------


def load_font(candidates: list[str], size: int) -> ImageFont.ImageFont:
    for c in candidates:
        if Path(c).exists():
            try:
                return ImageFont.truetype(c, size=size)
            except OSError:
                continue
    return ImageFont.load_default()


def font_regular(size: int) -> ImageFont.ImageFont:
    return load_font(FONT_CANDIDATES_REGULAR, size)


def font_bold(size: int) -> ImageFont.ImageFont:
    return load_font(FONT_CANDIDATES_BOLD, size)


def font_mono(size: int) -> ImageFont.ImageFont:
    return load_font(FONT_CANDIDATES_MONO, size)


# --------------------------------------------------------------------------
# Contact sheet helpers
# --------------------------------------------------------------------------


def _clip_text(draw: ImageDraw.ImageDraw, text: str, font, maxw: float) -> str:
    if draw.textlength(text, font=font) <= maxw:
        return text
    t = text
    while len(t) > 4 and draw.textlength(t + "…", font=font) > maxw:
        t = t[:-1]
    return t + "…"


def draw_cell(
    sheet: Image.Image,
    draw: ImageDraw.ImageDraw,
    x0: int,
    y0: int,
    cw: int,
    ch: int,
    img: Image.Image,
    box_w: int,
    box_h: int,
    label: str,
    sub: str = "",
    label_size: int = 13,
    sub_size: int = 11,
) -> None:
    """One dark cell with a centered sprite and up to two centered labels."""
    f_label = font_mono(label_size)
    f_sub = font_mono(sub_size)
    draw.rectangle(
        [x0 + 3, y0 + 3, x0 + cw - 3, y0 + ch - 3], fill=CELL_BG, outline=CELL_BORDER
    )
    area_h = ch - 46
    fitted = fit_box(img, box_w, box_h)
    fx = x0 + (cw - fitted.width) // 2
    fy = y0 + 4 + (area_h - fitted.height) // 2
    sheet.alpha_composite(
        fitted, (max(x0 + 6, min(fx, x0 + cw - 6 - fitted.width)), max(y0 + 5, fy))
    )
    maxw = cw - 14
    lab = _clip_text(draw, label, f_label, maxw)
    lw = draw.textlength(lab, font=f_label)
    ly = y0 + ch - 38
    draw.text((x0 + (cw - lw) // 2, ly), lab, font=f_label, fill=TEXT)
    if sub:
        s = _clip_text(draw, sub, f_sub, maxw)
        sw = draw.textlength(s, font=f_sub)
        draw.text((x0 + (cw - sw) // 2, ly + 17), s, font=f_sub, fill=TEXT_DIM)


def build_sheet(
    out_path: Path,
    title: str,
    subtitle: str,
    items: list[tuple[Image.Image, str, str]],
    cols: int,
    cell_w: int,
    cell_h: int,
    box_w: int,
    box_h: int,
    label_size: int = 13,
    sub_label_size: int = 11,
    pad: int = 16,
) -> None:
    """items: list of (rgba image, primary label, secondary label)."""
    header_h = 74
    rows = math.ceil(len(items) / cols)
    width = pad * 2 + cols * cell_w
    height = header_h + pad + rows * cell_h + pad

    sheet = Image.new("RGBA", (width, height), BG)
    draw = ImageDraw.Draw(sheet)

    f_title = font_bold(22)
    f_sub = font_regular(12)

    draw.rectangle([0, 0, width, header_h - 8], fill=TITLE_BG)
    draw.text((pad, 12), title, font=f_title, fill=TEXT)
    draw.text((pad, 44), subtitle, font=f_sub, fill=TEXT_DIM)
    tw = draw.textlength(title, font=f_title)
    draw.text((pad + tw + 12, 20), f"{len(items)} sprites", font=f_sub, fill=ACCENT)
    draw.line([0, header_h - 8, width, header_h - 8], fill=CELL_BORDER, width=1)

    for idx, (im, label, sub) in enumerate(items):
        r, c = divmod(idx, cols)
        x0 = pad + c * cell_w
        y0 = header_h + pad // 2 + r * cell_h
        draw_cell(
            sheet,
            draw,
            x0,
            y0,
            cell_w,
            cell_h,
            im,
            box_w,
            box_h,
            label,
            sub,
            label_size,
            sub_label_size,
        )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.convert("RGB").save(out_path, optimize=True)


def new_header_sheet(width: int, height: int, title: str, subtitle: str, pad: int = 16):
    sheet = Image.new("RGBA", (width, height), BG)
    draw = ImageDraw.Draw(sheet)
    f_title = font_bold(22)
    f_sub = font_regular(12)
    draw.rectangle([0, 0, width, 66], fill=TITLE_BG)
    draw.text((pad, 12), title, font=f_title, fill=TEXT)
    draw.text((pad, 44), subtitle, font=f_sub, fill=TEXT_DIM)
    draw.line([0, 66, width, 66], fill=CELL_BORDER, width=1)
    return sheet, draw


def draw_section_title(draw: ImageDraw.ImageDraw, x: int, y: int, text: str) -> int:
    draw.text((x, y), text, font=font_bold(15), fill=ACCENT)
    return y + 28


# --------------------------------------------------------------------------
# Asset prep steps
# --------------------------------------------------------------------------


def _trim_and_fit(src: Path, max_dim: int) -> tuple[Image.Image, dict]:
    """Trim transparent margins (keep a small safe margin), fit max_dim."""
    with Image.open(src) as im:
        src_w, src_h = im.size
        rgba = im.convert("RGBA")
    bbox = rgba.getbbox()  # alpha-based
    if bbox is None:
        fail(f"empty sprite (fully transparent): {src}")
    left, top, right, bottom = bbox
    tw, th = right - left, bottom - top
    margin = int(round(max(tw, th) * SHIP_SAFE_MARGIN))
    left = max(0, left - margin)
    top = max(0, top - margin)
    right = min(rgba.width, right + margin)
    bottom = min(rgba.height, bottom + margin)
    crop = (left, top, right, bottom)
    cropped = rgba.crop(crop)
    cw, ch = cropped.size
    scale = max_dim / max(cw, ch)
    out_w = min(max_dim, max(1, int(math.floor(cw * scale + 0.5))))
    out_h = min(max_dim, max(1, int(math.floor(ch * scale + 0.5))))
    out = premultiplied_resize(cropped, (out_w, out_h), Image.Resampling.LANCZOS)
    meta = {
        "src_w": src_w,
        "src_h": src_h,
        "crop": list(crop),
        "w": out_w,
        "h": out_h,
    }
    return out, meta


def prep_ships() -> tuple[dict, dict, list[dict], list[str]]:
    out_dir = OUT / "ships"
    # wipe first: removes any stale sprites from earlier kits (e.g. old ocean ship_*.png)
    ensure_clean_dir(out_dir)

    ships_manifest: dict[str, dict] = {}
    entries: list[dict] = []
    roles_players: list[list[str]] = []
    use_sources: list[str] = []

    def emit(stem: str, src_rel: str, max_dim: int, extra: dict, sub_src: str) -> dict:
        src = require(SRC / src_rel)
        img, meta = _trim_and_fit(src, max_dim)
        dst = out_dir / f"{stem}.png"
        img.save(dst, optimize=True)
        rec = {
            "w": meta["w"],
            "h": meta["h"],
            "file": f"{stem}.png",
            **extra,
        }
        ships_manifest[stem] = rec
        entries.append(
            {
                "stem": stem,
                "group": extra["group"],
                "role": extra.get("role", ""),
                "note": extra.get("note", ""),
                "img": img,
                "w": meta["w"],
                "h": meta["h"],
                "sub": f"{meta['w']}×{meta['h']} ← {sub_src}",
                "source": src_rel,
                "src_dims": [meta["src_w"], meta["src_h"]],
                "crop": meta["crop"],
            }
        )
        return meta

    # --- player ships: 3 classes × 5 tiers ---
    for prefix, class_name, colour, folder in PLAYER_CLASSES:
        rel_dir = f"{KIT_PLAYER_PNG}/{folder}"
        use_sources.append(f"{rel_dir}/Ship_LVL_{{1..{PLAYER_TIERS}}}.png")
        row: list[str] = []
        for tier in range(1, PLAYER_TIERS + 1):
            stem = f"{prefix}_t{tier}"
            src_rel = f"{rel_dir}/Ship_LVL_{tier}.png"
            emit(
                stem,
                src_rel,
                PLAYER_MAX_DIM,
                {
                    "group": "player",
                    "role": class_name,
                    "class": class_name,
                    "class_id": int(prefix.split("_")[1]),
                    "tier": tier,
                },
                f"{folder}/Ship_LVL_{tier}",
            )
            row.append(stem)
        roles_players.append(row)

    # --- enemies ---
    roles_enemies: list[str] = []
    for stem, role, src_rel, max_dim, note in ENEMY_SHIPS:
        emit(
            stem,
            src_rel,
            max_dim,
            {"group": "enemy", "role": role, "note": note},
            f"{Path(src_rel).parent.name}/{Path(src_rel).name}",
        )
        roles_enemies.append(stem)
        use_sources.append(src_rel)

    # --- bosses ---
    roles_bosses: list[str] = []
    for stem, src_rel, max_dim, note in BOSS_SHIPS:
        emit(
            stem,
            src_rel,
            max_dim,
            {"group": "boss", "role": stem, "note": note},
            f"{Path(src_rel).parent.name}/{Path(src_rel).name}",
        )
        roles_bosses.append(stem)
        use_sources.append(src_rel)

    roles = {
        "players": roles_players,
        "enemies": roles_enemies,
        "bosses": roles_bosses,
    }
    print(
        f"ships: {len(entries)} sprites (15 player tiers, 3 enemies, 3 bosses) -> web/assets/ships/"
    )
    return ships_manifest, roles, entries, use_sources


def prep_lasers() -> tuple[list[dict], list[tuple[Image.Image, str, str]]]:
    src_dir = require(SRC / SRC_LASERS)
    out_dir = OUT / "lasers"
    ensure_clean_dir(out_dir)

    files = sorted(src_dir.glob("*.png"))
    if not files:
        fail(f"no laser PNGs in {src_dir}")

    lasers_manifest: list[dict] = []
    items: list[tuple[Image.Image, str, str]] = []
    for p in files:
        # keep original numbering: 01.png -> laser_01.png (zero-padded 2 digits)
        try:
            num = int(p.stem)
        except ValueError:
            fail(f"unexpected laser filename (not numeric): {p.name}")
        dst_name = f"laser_{num:02d}.png"
        copy_verbatim(p, out_dir / dst_name)
        with Image.open(p) as im:
            w, h = im.size
            rgba = im.convert("RGBA")
        lasers_manifest.append(
            {"name": f"laser_{num:02d}", "file": dst_name, "w": w, "h": h}
        )
        items.append((rgba, f"laser_{num:02d}", f"{w}×{h}"))

    nums = sorted(int(p.stem) for p in files)
    expected = list(range(1, 67))
    if nums != expected:
        missing = sorted(set(expected) - set(nums))
        extra = sorted(set(nums) - set(expected))
        print(f"  ! laser set is not exactly 01..66 (missing={missing}, extra={extra})")

    print(
        f"lasers: {len(files)} sprites -> web/assets/lasers/laser_01..{max(nums):02d}.png"
    )
    return lasers_manifest, items


# --------------------------------------------------------------------------
# Contact sheets
# --------------------------------------------------------------------------


def write_ships_sheet(entries: list[dict]) -> None:
    """ships.png — every new space-kit sprite, grouped and labelled."""
    pad = 16
    width = pad * 2 + 5 * 300  # 1532

    players = [e for e in entries if e["group"] == "player"]
    enemies = [e for e in entries if e["group"] == "enemy"]
    bosses = [e for e in entries if e["group"] == "boss"]

    player_rows = math.ceil(len(players) / 5)
    height = 74 + 30 + player_rows * 212 + 30 + 282 + 30 + 404 + pad
    sheet, draw = new_header_sheet(
        width,
        height,
        "VoidLance — ships (craftpix 981156 space shooter kit)",
        "source: craftpix.net/craftpix-981156-space-shooter-game-kit/  •  label = output file stem  •  sub = output px size ← source sprite  •  all ships face UP",
    )
    y = 76

    # players: 5 tiers per row, 3 rows (one per class)
    y = draw_section_title(
        draw,
        pad,
        y,
        "Player ships — 15 tiers (blue Interceptor / red Juggernaut / gold Phantom), trimmed + fitted to 160 px max dim",
    )
    for i, e in enumerate(players):
        r, c = divmod(i, 5)
        draw_cell(
            sheet,
            draw,
            pad + c * 300,
            y + r * 212,
            300,
            212,
            e["img"],
            276,
            158,
            e["stem"],
            e["sub"],
            12,
            11,
        )
    y += player_rows * 212 + 4

    # enemies: 3 across
    y = draw_section_title(
        draw,
        pad,
        y,
        "Enemy ships — one per fleet (scout = crystal, fighter = UFO, cruiser = pirate)  •  max dim 128 px, cruiser 176 px",
    )
    ecw = (width - pad * 2) // 3
    for i, e in enumerate(enemies):
        draw_cell(
            sheet,
            draw,
            pad + i * ecw,
            y,
            ecw,
            282,
            e["img"],
            ecw - 40,
            226,
            f"{e['stem']}  ({e['role']})",
            e["sub"],
            13,
            11,
        )
    y += 282 + 4

    # bosses: 3 across, bigger cells
    y = draw_section_title(
        draw,
        pad,
        y,
        "Bosses — Boss_01 / Boss_02 / Boss_03 Boss_Full.png  •  trimmed + fitted to 384 px max dim",
    )
    for i, e in enumerate(bosses):
        draw_cell(
            sheet,
            draw,
            pad + i * ecw,
            y,
            ecw,
            404,
            e["img"],
            ecw - 40,
            344,
            e["stem"],
            e["sub"],
            13,
            11,
        )

    sheet.convert("RGB").save(SHEETS / "ships.png", optimize=True)


def write_laser_sheet(laser_items: list[tuple[Image.Image, str, str]]) -> None:
    build_sheet(
        SHEETS / "lasers.png",
        "VoidLance — lasers (Laser Sprites 01..66, Wenrexa CC0 1.0)",
        "source: sprites_-_lasers_bullets_1_66v2.5/Laser Sprites/NN.png  •  label = output name  •  sub = native px size  •  drawn at native px",
        laser_items,
        cols=8,
        cell_w=252,
        cell_h=206,
        box_w=212,
        box_h=140,
        label_size=13,
        sub_label_size=11,
    )


# --------------------------------------------------------------------------
# Recommended picks (documented in tools/ASSETS.md; sheet = picks.png)
# --------------------------------------------------------------------------

# (slot, primary laser, fallback, note)  — laser picks for the game's bullet kinds.
LASER_PICKS: list[tuple[str, str, str, str]] = [
    ("a. player pulse bolt", "laser_15", "laser_11", "cyan comet"),
    ("b. spread pellet", "laser_10", "laser_07", "yellow orb"),
    ("player rear bolt", "laser_07", "laser_10", "cyan orb"),
    ("c. enemy laser", "laser_14", "laser_64", "red comet"),
    ("enemy radial plasma", "laser_02", "laser_28", "red orb"),
    ("d. boss radial orb", "laser_03", "laser_04", "magenta orb"),
    ("boss 5-way spread", "laser_42", "laser_41", "pink/red fat comet"),
    ("e. missile body/trail", "laser_37", "laser_33", "orange flame streak"),
]


def write_picks_sheet(entries: list[dict]) -> None:
    """picks.png — chosen space-kit mapping at 2× game scale + laser picks."""
    pad = 16
    width = 1600
    inner = width - pad * 2  # 1568

    players = [e for e in entries if e["group"] == "player"]
    enemies = [e for e in entries if e["group"] == "enemy"]
    bosses = [e for e in entries if e["group"] == "boss"]

    p_cell_w = inner // 5  # 313
    p_cell_h = 178
    e_cell_w = inner // 3  # 522
    e_cell_h = 252
    b_cell_h = 352
    l_cell_w = inner // 8  # 196
    l_cell_h = 238

    height = (
        72 + 30 + 3 * p_cell_h + 30 + e_cell_h + 30 + b_cell_h + 30 + l_cell_h + pad
    )
    sheet, draw = new_header_sheet(
        width,
        height,
        "VoidLance — recommended picks (see tools/ASSETS.md)",
        "Space-kit mapping shown at 2× the recommended canvas size (1280×720 logical)  •  stored PNGs are ~2.5× the suggested draw size  •  lasers shown at native px",
    )
    y = 74

    # ---- players at 2× (display max dim 64 -> 128 on sheet) ----
    y = draw_section_title(
        draw,
        pad,
        y,
        "Player ships — draw at max dim ≈ 64 px (shown at 2×)  •  rows: Interceptor (player_0, blue), Juggernaut (player_1, red), Phantom (player_2, gold)",
    )
    for i, e in enumerate(players):
        r, c = divmod(i, 5)
        img2 = scale_to_max(e["img"], DISPLAY_MAX_DIM["player"] * 2)
        draw_cell(
            sheet,
            draw,
            pad + c * p_cell_w,
            y + r * p_cell_h,
            p_cell_w,
            p_cell_h,
            img2,
            p_cell_w - 24,
            122,
            e["stem"],
            f"{E_CLASS(e)} · {e['w']}×{e['h']}",
            12,
            11,
        )
    y += 3 * p_cell_h + 2

    # ---- enemies at 2× (48 / 64 / 92 -> 96 / 128 / 184) ----
    y = draw_section_title(
        draw,
        pad,
        y,
        "Enemy ships — one per fleet; draw at max dim 48 / 64 / 92 px (shown at 2×)  •  scout = crystal Ship_01, fighter = UFO Ship_03, cruiser = pirate Ship_06",
    )
    for i, e in enumerate(enemies):
        img2 = scale_to_max(e["img"], DISPLAY_MAX_DIM[e["stem"]] * 2)
        draw_cell(
            sheet,
            draw,
            pad + i * e_cell_w,
            y,
            e_cell_w,
            e_cell_h,
            img2,
            e_cell_w - 40,
            192,
            f"{e['stem']}  ({e['role']})",
            f"{e['sub']}  •  draw max {DISPLAY_MAX_DIM[e['stem']]} px",
            14,
            11,
        )
    y += e_cell_h + 2

    # ---- bosses at 2× (150 -> 300) ----
    y = draw_section_title(
        draw,
        pad,
        y,
        "Bosses — draw at max dim ≈ 150 px (shown at 2×)  •  boss_1..3 = Boss_01..03 Boss_Full.png",
    )
    for i, e in enumerate(bosses):
        img2 = scale_to_max(e["img"], DISPLAY_MAX_DIM[e["stem"]] * 2)
        draw_cell(
            sheet,
            draw,
            pad + i * e_cell_w,
            y,
            e_cell_w,
            b_cell_h,
            img2,
            e_cell_w - 40,
            292,
            f"{e['stem']}  ({e['note']})",
            f"{e['sub']}  •  draw max {DISPLAY_MAX_DIM[e['stem']]} px",
            13,
            11,
        )
    y += b_cell_h + 2

    # ---- laser picks ----
    y = draw_section_title(
        draw,
        pad,
        y,
        "Laser picks (primary; fallback in parentheses) — native sprite sizes  •  in-game missiles are drawn from these laser sprites",
    )
    f_label = font_mono(13)
    f_sub_label = font_mono(11)
    for i, (slot, primary, fallback, note) in enumerate(LASER_PICKS):
        x0 = pad + i * l_cell_w
        d_ = draw
        d_.rectangle(
            [x0 + 3, y, x0 + l_cell_w - 3, y + l_cell_h - 6],
            fill=CELL_BG,
            outline=CELL_BORDER,
        )
        with Image.open(OUT / "lasers" / f"{primary}.png") as im:
            spr = im.convert("RGBA")
        sw, sh = spr.size
        s = min((l_cell_w - 20) / sw, 116 / sh)
        disp = premultiplied_resize(
            spr,
            (max(1, round(sw * s)), max(1, round(sh * s))),
            Image.Resampling.LANCZOS,
        )
        sheet.alpha_composite(
            disp,
            (
                x0 + (l_cell_w - disp.width) // 2,
                y + 8 + (116 - disp.height) // 2,
            ),
        )
        for li, text_ in enumerate(
            (slot, f"{primary} ({fallback})", f"{note} · {sw}×{sh}")
        ):
            fnt = f_label if li == 0 else f_sub_label
            col = TEXT if li == 0 else TEXT_DIM
            maxw = l_cell_w - 12
            if d_.textlength(text_, font=fnt) > maxw:
                fs = 13 if li == 0 else 11
                while fs > 8 and d_.textlength(text_, font=font_mono(fs)) > maxw:
                    fs -= 1
                fnt = font_mono(fs)
            tw = d_.textlength(text_, font=fnt)
            d_.text(
                (x0 + (l_cell_w - tw) // 2, y + 134 + li * 20),
                text_,
                font=fnt,
                fill=col,
            )

    sheet.convert("RGB").save(SHEETS / "picks.png", optimize=True)


def E_CLASS(e: dict) -> str:
    return str(e.get("role") or "")


# --------------------------------------------------------------------------
# Manifest
# --------------------------------------------------------------------------


def dir_bytes(path: Path) -> tuple[int, int]:
    files = [p for p in path.rglob("*") if p.is_file()]
    return len(files), sum(p.stat().st_size for p in files)


def write_manifest(ships, roles, lasers, sources, kit_sources) -> dict:
    ship_files = [p for p in (OUT / "ships").glob("*") if p.is_file()]
    laser_files = [p for p in (OUT / "lasers").glob("*") if p.is_file()]

    counts = {
        "ships": len(ships),
        "lasers": len(lasers),
        "files": len(ship_files) + len(laser_files) + 1,
    }

    manifest = {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "counts": counts,
        "roles": roles,
        "display_max_dim": DISPLAY_MAX_DIM,
        "ships": ships,
        "lasers": lasers,
        "sources": sources,
        "licenses": {
            "ships": {
                "source": "CraftPix.net — Space Shooter Game Kit (craftpix-981156)",
                "license": "CraftPix Premium/paid licence",
                "url": "https://craftpix.net/file-licenses/",
                "note": "Use in games allowed; source files may not be redistributed; no attribution required (courtesy credit: \"Space Shooter Game Kit by CraftPix.net\").",
            },
            "lasers": {
                "source": "Wenrexa — Laser bullets (sprites_-_lasers_bullets_1_66v2.5)",
                "license": "CC0 1.0 Universal",
                "url": "https://wenrexa.itch.io/laser2020",
                "note": "Optional credit: \"Laser bullets by Wenrexa (CC0 1.0)\". Missiles in-game are drawn from these laser sprites.",
            },
        },
    }
    dst = OUT / "manifest.json"
    dst.write_text(
        json.dumps(manifest, indent=2, sort_keys=False) + "\n", encoding="utf-8"
    )
    return manifest


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------


def main() -> int:
    if not SRC.is_dir():
        fail(f"source directory not found: {SRC}")

    OUT.mkdir(parents=True, exist_ok=True)
    SHEETS.mkdir(parents=True, exist_ok=True)

    # purge removed/unlicensed outputs from earlier kit versions
    for stale_dir in ("missiles", "misc"):
        d = OUT / stale_dir
        if d.exists():
            shutil.rmtree(d)
    for stale_file in ("stars_bg.png",):
        f = OUT / stale_file
        if f.exists():
            f.unlink()
    # wipe generated sheets so deleted sheets cannot linger
    for stale in SHEETS.glob("*.png"):
        stale.unlink()

    ships, roles, ship_entries, kit_sources = prep_ships()
    lasers, laser_items = prep_lasers()

    write_ships_sheet(ship_entries)
    write_laser_sheet(laser_items)
    write_picks_sheet(ship_entries)
    print(f"contact sheets: {', '.join(p.name for p in sorted(SHEETS.glob('*.png')))}")

    sources = [
        *kit_sources,
        f"{SRC_LASERS}/*.png",
    ]
    manifest = write_manifest(ships, roles, lasers, sources, kit_sources)

    # summary
    unexpected = sorted(
        str(p.relative_to(OUT)) for p in OUT.iterdir()
        if p.name not in {"ships", "lasers", "manifest.json"}
    )
    total_bytes = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
    print("--- summary ---")
    print(f"assets root : {OUT}")
    print(f"manifest    : counts={json.dumps(manifest['counts'])}")
    for group in ("ships", "lasers"):
        n, b = dir_bytes(OUT / group)
        print(f"  {group:9s} {n:3d} files  {b / 1024:8.1f} KB")
    print(
        f"  {'manifest':9s}   1 file   {(OUT / 'manifest.json').stat().st_size / 1024:8.1f} KB"
    )
    print(
        f"total web/assets: {total_bytes / 1024:.1f} KB ({total_bytes / (1024 * 1024):.2f} MB)"
    )
    if unexpected:
        print(f"  ! unexpected entries in web/assets: {unexpected}")
    n_sheets, b_sheets = dir_bytes(SHEETS)
    print(f"contact sheets: {n_sheets} files, {b_sheets / 1024:.1f} KB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
