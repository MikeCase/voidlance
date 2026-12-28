#!/usr/bin/env python3
"""VoidLance — Lane B asset preparation.

Rerunnable from any cwd (`python3 tools/prep_assets.py`). Reads the source
archives under ~/storage/game-assets/ and (re)builds:

  web/assets/ships/      ship_*.png              (verbatim)
  web/assets/lasers/     laser_01..66.png        (verbatim)
  web/assets/stars_bg.png                        (downscaled to 2500 px wide)
  web/assets/missiles/   missile_*.png           (downscaled to 96 px wide)
  web/assets/misc/       shootzy_*.png           (verbatim)
  web/assets/manifest.json
  tools/contact_sheets/  ships.png lasers.png missiles.png misc.png stars.png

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
SRC_SHIPS_DIRS = ["shipz/images", "shipz/images/sprites"]
SRC_LASERS = "sprites_-_lasers_bullets_1_66v2.5/Laser Sprites"
SRC_STARS = "Stars/StarsColored/GameStarsColored.png"
SRC_MISSILES = "Mega projectile pack/pngs/misiles"
SRC_MISC = "shootzy"

STARS_TARGET_W = 2500
MISSILE_TARGET_W = 96

# Destination name -> source path (relative to SRC) for the missile set.
# Frame sets are (glob-ish frame files); icons are single files.
MISSILE_SETS = [
    (
        "green",
        "misile_one/green",
        "01_misile_1_green.png",
        "02_misile_1_green.png",
        "03_misile_1_green.png",
    ),
    (
        "red",
        "misile_one/red_white",
        "01_misile_1_red_white.png",
        "02_misile_1_red_white.png",
        "03_misile_1_red_white.png",
    ),
    (
        "yellow",
        "misile_one/yellow_white",
        "01_misile_1_yellow_white.png",
        "02_misile_1_yellow_white.png",
        "03_misile_1_yellow_white.png",
    ),
]
MISSILE_ICONS = [
    ("missile_green_icon.png", "misile_one/misile_icon_green.png"),
    ("missile_red_icon.png", "misile_one/misile_icon_red_white.png"),
]
MISC_FILES = [
    ("shootzy_sprite.png", "Sprite-0001.png"),
    ("shootzy_bullet.png", "bullet01.png"),
    ("shootzy_weapon.png", "weapon01.png"),
]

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
    from PIL import ImageChops

    r, g, b, a = im.split()
    # premultiply: c' = round(c * a / 255)
    a_f = a
    chans = []
    for ch in (r, g, b):
        chans.append(ImageChops.multiply(ch, a_f))
    pre = Image.merge("RGBA", (*chans, a_f)).resize(size, resample)
    pr, pg, pb, pa = pre.split()
    out = []
    # unpremultiply: c = round(c' * 255 / a), guard a == 0
    import numpy as np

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
# Contact sheet builder
# --------------------------------------------------------------------------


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
    f_label = font_mono(label_size)
    f_sub_label = font_mono(sub_label_size)

    # header bar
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

        # cell
        draw.rectangle(
            [x0 + 3, y0 + 3, x0 + cell_w - 3, y0 + cell_h - 3],
            fill=CELL_BG,
            outline=CELL_BORDER,
        )

        # image centered in the fit box area (top part of the cell)
        area_h = cell_h - 44
        fitted = fit_box(im, box_w, box_h)
        fx = x0 + (cell_w - fitted.width) // 2
        fy = y0 + (area_h - fitted.height) // 2 + 2
        sheet.alpha_composite(fitted, (max(x0 + 4, fx), max(y0 + 4, fy)))

        # labels (centered, truncated to cell width)
        def clip(text: str, font) -> str:
            maxw = cell_w - 12
            if draw.textlength(text, font=font) <= maxw:
                return text
            t = text
            while len(t) > 4 and draw.textlength(t + "…", font=font) > maxw:
                t = t[:-1]
            return t + "…"

        lw = draw.textlength(clip(label, f_label), font=f_label)
        ly = y0 + cell_h - 38
        draw.text(
            (x0 + (cell_w - lw) // 2, ly), clip(label, f_label), font=f_label, fill=TEXT
        )
        if sub:
            sw = draw.textlength(clip(sub, f_sub_label), font=f_sub_label)
            draw.text(
                (x0 + (cell_w - sw) // 2, ly + 17),
                clip(sub, f_sub_label),
                font=f_sub_label,
                fill=TEXT_DIM,
            )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.convert("RGB").save(out_path, optimize=True)


# --------------------------------------------------------------------------
# Asset prep steps
# --------------------------------------------------------------------------


def prep_ships() -> tuple[dict, list[tuple[Image.Image, str, str]], list[str]]:
    out_dir = OUT / "ships"
    ensure_clean_dir(out_dir)
    # collect ship_*.png from both source dirs; they are byte-identical duplicates
    by_name: dict[str, Path] = {}
    seen_sources: dict[str, list[str]] = {}
    for rel in SRC_SHIPS_DIRS:
        d = require(SRC / rel)
        for p in sorted(d.glob("ship_*.png")):
            seen_sources.setdefault(p.name, []).append(f"{rel}/{p.name}")
            by_name.setdefault(p.name, p)

    if not by_name:
        fail(f"no ship_*.png found under {SRC / 'shipz/images'}")

    ships_manifest: dict[str, dict] = {}
    items: list[tuple[Image.Image, str, str]] = []
    total_src_files = sum(len(v) for v in seen_sources.values())

    # detect whether duplicate dirs really are identical
    for name, paths in seen_sources.items():
        ref = (SRC / paths[0]).read_bytes()
        for other in paths[1:]:
            if (SRC / other).read_bytes() != ref:
                print(
                    f"  ! ship duplicate differs: {other} vs {paths[0]} — keeping top-level copy"
                )

    for name in sorted(by_name):
        src = by_name[name]
        copy_verbatim(src, out_dir / name)
        with Image.open(src) as im:
            w, h = im.size
            rgba = im.convert("RGBA")
        stem = Path(name).stem
        ships_manifest[stem] = {"w": w, "h": h, "file": name}
        items.append((rgba, stem, f"{w}×{h}"))

    print(
        f"ships: {total_src_files} source files ({len(by_name)} unique) -> {len(ships_manifest)} copied to web/assets/ships/"
    )
    return ships_manifest, items, [f"{r}/ship_*.png" for r in SRC_SHIPS_DIRS]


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


def prep_stars() -> dict:
    src = require(SRC / SRC_STARS)
    with Image.open(src) as im:
        src_w, src_h = im.size
        rgba = im.convert("RGBA")
    target_w = STARS_TARGET_W
    target_h = int(math.floor(src_h * target_w / src_w + 0.5))
    resized = premultiplied_resize(rgba, (target_w, target_h), Image.Resampling.LANCZOS)
    dst = OUT / "stars_bg.png"
    resized.save(dst, optimize=True)
    print(
        f"stars: {src_w}x{src_h} -> {target_w}x{target_h} ({dst.name}, {dst.stat().st_size // 1024} KB)"
    )
    return {
        "file": "stars_bg.png",
        "w": target_w,
        "h": target_h,
        "source": SRC_STARS,
        "source_w": src_w,
        "source_h": src_h,
        "source_bytes": src.stat().st_size,
    }


def prep_missiles() -> tuple[list[dict], list[tuple[Image.Image, str, str]]]:
    base = require(SRC / SRC_MISSILES)
    out_dir = OUT / "missiles"
    ensure_clean_dir(out_dir)

    missiles_manifest: list[dict] = []
    items: list[tuple[Image.Image, str, str]] = []

    for color, rel_dir, f1, f2, f3 in MISSILE_SETS:
        frame_paths = [base / rel_dir / f for f in (f1, f2, f3)]
        for fp in frame_paths:
            require(fp)
        frames = []
        for fp in frame_paths:
            with Image.open(fp) as im:
                frames.append(im.convert("RGBA"))

        # Union of non-transparent pixels across all frames of the set, so the
        # canvas stays identical per frame (alignment preserved) while padding
        # is trimmed.
        left = top = 10**9
        right = bottom = 0
        for fr in frames:
            bbox = fr.getbbox()  # alpha-based
            if bbox is None:
                continue
            left = min(left, bbox[0])
            top = min(top, bbox[1])
            right = max(right, bbox[2])
            bottom = max(bottom, bbox[3])
        if right <= left or bottom <= top:
            fail(f"missile set {color} has empty frames")
        crop = (left, top, right, bottom)
        cw, ch = right - left, bottom - top
        out_h = int(math.floor(ch * MISSILE_TARGET_W / cw + 0.5))

        for i, fr in enumerate(frames, start=1):
            cropped = fr.crop(crop)
            resized = premultiplied_resize(
                cropped, (MISSILE_TARGET_W, out_h), Image.Resampling.LANCZOS
            )
            dst_name = f"missile_{color}_{i:02d}.png"
            resized.save(out_dir / dst_name, optimize=True)
            missiles_manifest.append(
                {
                    "file": dst_name,
                    "name": dst_name[:-4],
                    "w": MISSILE_TARGET_W,
                    "h": out_h,
                    "source": f"{SRC_MISSILES}/{rel_dir}/{frame_paths[i - 1].name}",
                    "crop": list(crop),
                }
            )
            items.append((resized, dst_name[:-4], f"{MISSILE_TARGET_W}×{out_h}"))

    for dst_name, rel_src in MISSILE_ICONS:
        fp = require(base / rel_src)
        with Image.open(fp) as im:
            rgba = im.convert("RGBA")
            sw, sh = im.size
        out_h = int(math.floor(sh * MISSILE_TARGET_W / sw + 0.5))
        resized = premultiplied_resize(
            rgba, (MISSILE_TARGET_W, out_h), Image.Resampling.LANCZOS
        )
        resized.save(out_dir / dst_name, optimize=True)
        missiles_manifest.append(
            {
                "file": dst_name,
                "name": dst_name[:-4],
                "w": MISSILE_TARGET_W,
                "h": out_h,
                "source": f"{SRC_MISSILES}/{rel_src}",
            }
        )
        items.append((resized, dst_name[:-4], f"{MISSILE_TARGET_W}×{out_h}"))

    print(f"missiles: {len(missiles_manifest)} files -> web/assets/missiles/")
    return missiles_manifest, items


def prep_misc() -> tuple[list[dict], list[tuple[Image.Image, str, str]]]:
    src_dir = require(SRC / SRC_MISC)
    out_dir = OUT / "misc"
    ensure_clean_dir(out_dir)

    misc_manifest: list[dict] = []
    items: list[tuple[Image.Image, str, str]] = []
    for dst_name, src_name in MISC_FILES:
        fp = require(src_dir / src_name)
        copy_verbatim(fp, out_dir / dst_name)
        with Image.open(fp) as im:
            w, h = im.size
            rgba = im.convert("RGBA")
        misc_manifest.append(
            {
                "file": dst_name,
                "name": dst_name[:-4],
                "w": w,
                "h": h,
                "source": f"{SRC_MISC}/{src_name}",
            }
        )
        items.append((rgba, dst_name[:-4], f"{w}×{h}  ← {src_name}"))

    print(f"misc: {len(misc_manifest)} files -> web/assets/misc/")
    return misc_manifest, items


# --------------------------------------------------------------------------
# Contact sheets
# --------------------------------------------------------------------------


def write_sheets(
    ships_items, laser_items, missile_items, misc_items, stars_manifest
) -> None:
    SHEETS.mkdir(parents=True, exist_ok=True)

    build_sheet(
        SHEETS / "ships.png",
        "VoidLance — ships (shipz)",
        "source: shipz/images/ship_*.png (identical copies in shipz/images/sprites/)  •  label = filename stem  •  sub = native px size  •  hulls face UP; gun barrels point DOWN in source (rotate guns 180° to aim forward)",
        ships_items,
        cols=8,
        cell_w=220,
        cell_h=232,
        box_w=170,
        box_h=160,
        label_size=11,
        sub_label_size=11,
    )
    build_sheet(
        SHEETS / "lasers.png",
        "VoidLance — lasers (Laser Sprites 01..66)",
        "source: sprites_-_lasers_bullets_1_66v2.5/Laser Sprites/NN.png  •  label = output name  •  sub = native px size",
        laser_items,
        cols=8,
        cell_w=252,
        cell_h=206,
        box_w=212,
        box_h=140,
        label_size=13,
        sub_label_size=11,
    )
    build_sheet(
        SHEETS / "missiles.png",
        "VoidLance — missiles (Mega projectile pack, misile_one)",
        "source: pngs/misiles/misile_one/{green,red_white,yellow_white} + icons  •  shown at output size 96 px wide  •  sub = output px size",
        missile_items,
        cols=4,
        cell_w=300,
        cell_h=160,
        box_w=276,
        box_h=100,
        label_size=14,
        sub_label_size=11,
    )
    build_sheet(
        SHEETS / "misc.png",
        "VoidLance — misc (shootzy)",
        "source: shootzy/{Sprite-0001,bullet01,weapon01}.png  •  shown at 4×  •  sub = native px size + source",
        misc_items,
        cols=3,
        cell_w=220,
        cell_h=250,
        box_w=150,
        box_h=150,
        label_size=13,
        sub_label_size=11,
    )

    # stars preview: the downscaled asset composited over the dark sheet bg
    stars_path = OUT / "stars_bg.png"
    with Image.open(stars_path) as im:
        rgba = im.convert("RGBA")
    sw, sh = rgba.size
    prev_w = 1000
    prev_h = round(sh * prev_w / sw)
    preview = premultiplied_resize(rgba, (prev_w, prev_h), Image.Resampling.LANCZOS)
    pad = 16
    header_h = 74
    sheet = Image.new("RGBA", (prev_w + pad * 2, header_h + prev_h + pad * 2), BG)
    d = ImageDraw.Draw(sheet)
    d.rectangle([0, 0, prev_w + pad * 2, header_h - 8], fill=TITLE_BG)
    d.text(
        (pad, 12),
        "VoidLance — stars_bg.png (warning: source is a sticker sheet, not a starfield)",
        font=font_bold(20),
        fill=TEXT,
    )
    d.text(
        (pad, 44),
        f"Stars/StarsColored/GameStarsColored.png  {stars_manifest['source_w']}×{stars_manifest['source_h']} → output {sw}×{sh}  •  RGBA (alpha kept)  •  preview on dark bg, 1000 px wide",
        font=font_regular(12),
        fill=TEXT_DIM,
    )
    d.line([0, header_h - 8, prev_w + pad * 2, header_h - 8], fill=CELL_BORDER, width=1)
    # checker/dark cell behind preview
    d.rectangle(
        [pad, header_h + pad // 2, pad + prev_w, header_h + pad // 2 + prev_h],
        fill=(8, 10, 20, 255),
    )
    sheet.alpha_composite(preview, (pad, header_h + pad // 2))

    # Rule of thirds-ish guides? No. Keep the preview clean.
    (SHEETS / "stars.png").parent.mkdir(parents=True, exist_ok=True)
    sheet.convert("RGB").save(SHEETS / "stars.png", optimize=True)


# --------------------------------------------------------------------------
# Recommended picks (documented in tools/ASSETS.md; sheet = picks.png)
# --------------------------------------------------------------------------

# (role, hull sprite stem, [(gun sprite stem, x_frac, y_frac), ...], enemy_tint)
# x_frac/y_frac = gun centre as a fraction of hull width/height.
# Guns are rotated 180° so their barrels point up (forward) like the hulls.
SHIP_PICKS: list[tuple[str, str, list[tuple[str, float, float]], bool]] = [
    ("Interceptor (player)", "ship_small_body", [("ship_gun_green", 0.5, 0.36)], False),
    ("Phantom (player)", "ship_small_b_body", [("ship_gun_gray", 0.5, 0.35)], False),
    (
        "Juggernaut (player)",
        "ship_medium_body",
        [("ship_gun_huge", 0.5, 0.30), ("ship_gun_dual_gray", 0.5, 0.52)],
        False,
    ),
    ("Scout (enemy)", "ship_small_body", [], True),
    ("Fighter (enemy)", "ship_medium_body_b", [("ship_gun_red", 0.5, 0.34)], True),
    (
        "Cruiser (enemy)",
        "ship_medium_body",
        [("ship_gun_dual_green", 0.5, 0.32), ("ship_gun_red", 0.5, 0.56)],
        True,
    ),
    (
        "Boss (enemy)",
        "ship_large_body",
        [
            ("ship_gun_huge", 0.5, 0.28),
            ("ship_big_gun_dual", 0.5, 0.50),
            ("ship_gun_dual_gray", 0.5, 0.76),
        ],
        True,
    ),
]

# (slot, primary laser, fallback, note)  — laser picks for the game's bullet kinds.
LASER_PICKS: list[tuple[str, str, str, str]] = [
    ("a. player pulse bolt", "laser_15", "laser_11", "cyan comet"),
    ("b. spread pellet", "laser_10", "laser_07", "yellow orb"),
    ("player rear bolt", "laser_07", "laser_10", "cyan orb"),
    ("c. enemy laser", "laser_14", "laser_64", "red comet"),
    ("enemy radial plasma", "laser_02", "laser_28", "red orb"),
    ("d. boss radial orb", "laser_03", "laser_04", "magenta orb"),
    ("boss 5-way spread", "laser_42", "laser_41", "pink/red fat comet"),
    ("e. missile trail", "laser_37", "laser_33", "orange flame streak"),
]


def compose_ship_pick(
    hull: str, guns: list[tuple[str, float, float]], enemy: bool, scale: int = 3
) -> Image.Image:
    """Composite one hull with its gun sprites at 3× (for the picks sheet)."""
    import numpy as np

    base = Image.open(OUT / "ships" / f"{hull}.png").convert("RGBA")
    w, h = base.width * scale, base.height * scale
    canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    canvas.alpha_composite(base.resize((w, h), Image.Resampling.LANCZOS))
    for gname, fx, fy in guns:
        g = Image.open(OUT / "ships" / f"{gname}.png").convert("RGBA").rotate(180)
        gw, gh = g.width * scale, g.height * scale
        g = g.resize((gw, gh), Image.Resampling.LANCZOS)
        canvas.alpha_composite(g, (int(w * fx - gw / 2), int(h * fy - gh / 2)))
    if enemy:
        # rough simulation of the crimson enemy tint (multiply-ish channel shift)
        arr = np.asarray(canvas).astype(np.float32)
        arr[..., 0] *= 1.15
        arr[..., 1] *= 0.55
        arr[..., 2] *= 0.50
        canvas = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")
    return canvas


def write_picks_sheet() -> None:
    pad = 16
    header_h = 74

    # ---- section 1: ship compositions -----------------------------------
    ship_cells: list[tuple[str, str, Image.Image]] = []
    for role, hull, guns, enemy in SHIP_PICKS:
        comp = compose_ship_pick(hull, guns, enemy)
        parts = " + ".join([hull] + [g[0] for g in guns])
        ship_cells.append((role, parts, comp))

    ship_cols = len(ship_cells)
    ship_cell_w = 300
    ship_img_h = 400
    ship_cell_h = ship_img_h + 78
    width = pad * 2 + ship_cols * ship_cell_w
    laser_cols = 8
    laser_cell_w = (width - pad * 2) // laser_cols
    laser_cell_h = 250

    height = header_h + pad + ship_cell_h + pad + 62 + laser_cell_h + pad
    sheet = Image.new("RGBA", (width, height), BG)
    d = ImageDraw.Draw(sheet)
    f_title = font_bold(22)
    f_sub = font_regular(12)
    f_head = font_bold(15)
    f_label = font_mono(13)
    f_sub_label = font_mono(11)

    # header
    d.rectangle([0, 0, width, header_h - 8], fill=TITLE_BG)
    d.text(
        (pad, 12),
        "VoidLance — recommended picks (see tools/ASSETS.md)",
        font=f_title,
        fill=TEXT,
    )
    d.text(
        (pad, 44),
        "Ship grid: hull + gun sprites, guns rotated 180° so barrels point forward; enemy rows show a simulated crimson tint (R×1.15, G×0.55, B×0.5) — source sprites are untouched.",
        font=f_sub,
        fill=TEXT_DIM,
    )
    d.line([0, header_h - 8, width, header_h - 8], fill=CELL_BORDER, width=1)

    # ship cells
    y0 = header_h + 6
    for i, (role, parts, comp) in enumerate(ship_cells):
        x0 = pad + i * ship_cell_w
        d.rectangle(
            [x0 + 3, y0, x0 + ship_cell_w - 3, y0 + ship_cell_h - 6],
            fill=CELL_BG,
            outline=CELL_BORDER,
        )
        # scale composite to fit 270 x 375
        s = min(270 / comp.width, 375 / comp.height)
        est = comp.resize(
            (max(1, round(comp.width * s)), max(1, round(comp.height * s))),
            Image.Resampling.LANCZOS,
        )
        sheet.alpha_composite(
            est, (x0 + (ship_cell_w - est.width) // 2, y0 + 6 + (375 - est.height) // 2)
        )
        lw = d.textlength(role, font=f_label)
        d.text(
            (x0 + (ship_cell_w - lw) // 2, y0 + ship_cell_h - 74),
            role,
            font=f_label,
            fill=TEXT,
        )
        # parts line, wrapped onto two lines if long
        words = parts.split(" + ")
        line1 = words[0]
        rest = words[1:]
        lines = [line1]
        line2 = ""
        for w_ in rest:
            cand = (line2 + " + " + w_) if line2 else w_
            if d.textlength(cand, font=f_sub_label) > ship_cell_w - 18:
                lines.append(line2)
                line2 = w_
            else:
                line2 = cand
        if line2:
            lines.append(line2)
        for li, line in enumerate(lines[:3]):
            lw2 = d.textlength(line, font=f_sub_label)
            d.text(
                (x0 + (ship_cell_w - lw2) // 2, y0 + ship_cell_h - 56 + li * 14),
                line,
                font=f_sub_label,
                fill=TEXT_DIM,
            )

    # ---- section 2: laser picks -----------------------------------------
    y2 = y0 + ship_cell_h + 12
    d.text(
        (pad, y2),
        "Laser picks (primary; fallback in parentheses)",
        font=f_head,
        fill=ACCENT,
    )
    y2 += 30
    for i, (slot, primary, fallback, note) in enumerate(LASER_PICKS):
        x0 = pad + i * laser_cell_w
        d.rectangle(
            [x0 + 3, y2, x0 + laser_cell_w - 3, y2 + laser_cell_h - 6],
            fill=CELL_BG,
            outline=CELL_BORDER,
        )
        with Image.open(OUT / "lasers" / f"{primary}.png") as im:
            spr = im.convert("RGBA")
        sw, sh = spr.size
        s = min((laser_cell_w - 24) / sw, 150 / sh)
        disp = spr.resize(
            (max(1, round(sw * s)), max(1, round(sh * s))), Image.Resampling.LANCZOS
        )
        sheet.alpha_composite(
            disp,
            (x0 + (laser_cell_w - disp.width) // 2, y2 + 6 + (150 - disp.height) // 2),
        )
        for li, text_ in enumerate(
            (slot, f"{primary} ({fallback})", f"{note} · {sw}×{sh}")
        ):
            fnt = f_label if li == 0 else f_sub_label
            col = TEXT if li == 0 else TEXT_DIM
            maxw = laser_cell_w - 14
            t = text_
            if d.textlength(t, font=fnt) > maxw:
                # shrink label font if needed
                fs = 13 if li == 0 else 11
                while fs > 8 and d.textlength(t, font=font_mono(fs)) > maxw:
                    fs -= 1
                fnt = font_mono(fs)
            tw = d.textlength(t, font=fnt)
            d.text(
                (x0 + (laser_cell_w - tw) // 2, y2 + 164 + li * 20),
                t,
                font=fnt,
                fill=col,
            )

    (SHEETS / "picks.png").parent.mkdir(parents=True, exist_ok=True)
    sheet.convert("RGB").save(SHEETS / "picks.png", optimize=True)


# --------------------------------------------------------------------------
# Manifest
# --------------------------------------------------------------------------


def dir_bytes(path: Path) -> tuple[int, int]:
    files = [p for p in path.rglob("*") if p.is_file()]
    return len(files), sum(p.stat().st_size for p in files)


def write_manifest(ships, lasers, stars, missiles, misc, sources) -> dict:
    ship_files = [p for p in (OUT / "ships").glob("*") if p.is_file()]
    laser_files = [p for p in (OUT / "lasers").glob("*") if p.is_file()]
    missile_files = [p for p in (OUT / "missiles").glob("*") if p.is_file()]
    misc_files = [p for p in (OUT / "misc").glob("*") if p.is_file()]

    counts = {
        "ships": len(ships),
        "lasers": len(lasers),
        "stars": 1,
        "missiles": len(missiles),
        "misc": len(misc),
        "files": len(ship_files)
        + len(laser_files)
        + 1
        + len(missile_files)
        + len(misc_files)
        + 1,
    }

    manifest = {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "counts": counts,
        "ships": ships,
        "lasers": lasers,
        "stars": stars,
        "missiles": missiles,
        "misc": misc,
        "sources": sources,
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

    ships, ship_items, ship_sources = prep_ships()
    lasers, laser_items = prep_lasers()
    stars = prep_stars()
    missiles, missile_items = prep_missiles()
    misc, misc_items = prep_misc()

    write_sheets(ship_items, laser_items, missile_items, misc_items, stars)
    write_picks_sheet()
    print(f"contact sheets: {', '.join(p.name for p in sorted(SHEETS.glob('*.png')))}")

    sources = [
        *ship_sources,
        f"{SRC_LASERS}/*.png",
        SRC_STARS,
        f"{SRC_MISSILES}/misile_one/{{green,red_white,yellow_white}}/0{{1,2,3}}_misile_1_*.png",
        f"{SRC_MISSILES}/misile_one/misile_icon_green.png",
        f"{SRC_MISSILES}/misile_one/misile_icon_red_white.png",
        *[f"{SRC_MISC}/{s}" for _, s in MISC_FILES],
    ]
    manifest = write_manifest(ships, lasers, stars, missiles, misc, sources)

    # summary
    total_bytes = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
    print("--- summary ---")
    print(f"assets root : {OUT}")
    print(f"manifest    : counts={json.dumps(manifest['counts'])}")
    for group in ("ships", "lasers", "missiles", "misc"):
        n, b = dir_bytes(OUT / group)
        print(f"  {group:9s} {n:3d} files  {b / 1024:8.1f} KB")
    print(
        f"  {'stars':9s}   1 file   {(OUT / 'stars_bg.png').stat().st_size / 1024:8.1f} KB   {stars['w']}x{stars['h']}"
    )
    print(
        f"  {'manifest':9s}   1 file   {(OUT / 'manifest.json').stat().st_size / 1024:8.1f} KB"
    )
    print(
        f"total web/assets: {total_bytes / 1024:.1f} KB ({total_bytes / (1024 * 1024):.2f} MB)"
    )
    n_sheets, b_sheets = dir_bytes(SHEETS)
    print(f"contact sheets: {n_sheets} files, {b_sheets / 1024:.1f} KB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
