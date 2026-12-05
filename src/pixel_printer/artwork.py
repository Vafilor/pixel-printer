"""Load and validate the artwork document shared by both editors."""

import json
import math
import re
from pathlib import Path
from sys import float_info
from typing import NotRequired, TypedDict, cast

MAX_INTEGER = 2**53 - 1
HEX_COLOR = re.compile(r"#[0-9a-fA-F]{6}")
SWATCH_ID = re.compile(r"[A-Za-z0-9._-]+")


class Canvas(TypedDict):
    columns: int
    rows: int


class BlockSize(TypedDict):
    width: float
    height: float
    depth: float


class Backing(TypedDict):
    width_mm: float
    height_mm: float
    thickness_mm: float
    color: str
    swatch_id: NotRequired[str]


class Block(TypedDict):
    x: int
    y: int
    z: int
    color: str
    swatch_id: NotRequired[str]


class Swatch(TypedDict):
    id: str
    color: str


class Artwork(TypedDict):
    schema_version: int
    canvas: Canvas
    block_mm: BlockSize
    backing: Backing
    blocks: list[Block]
    palette: NotRequired[list[Swatch]]


class ArtworkError(ValueError):
    pass


def _object(value: object, name: str) -> dict:
    if not isinstance(value, dict):
        raise ArtworkError(f"{name} must be an object")
    return value


def _integer(value: object, name: str, minimum: int) -> int:
    if (type(value) not in (int, float) or not minimum <= value <= MAX_INTEGER
            or value % 1 != 0):
        requirement = "a positive" if minimum else "a nonnegative"
        raise ArtworkError(f"{name} must be {requirement} safe integer")
    return int(value)


def _dimension(value: object, name: str) -> float:
    if type(value) not in (int, float) or not 0 < value <= float_info.max:
        raise ArtworkError(f"{name} must be a finite positive number")
    return float(value)


def _color(value: object, name: str) -> str:
    if not isinstance(value, str) or not HEX_COLOR.fullmatch(value):
        raise ArtworkError(f"{name} must be an opaque #RRGGBB color")
    return value


def _swatch_id(value: object, name: str) -> str:
    if not isinstance(value, str) or not SWATCH_ID.fullmatch(value):
        raise ArtworkError(f"{name} must be a nonempty ID using letters, digits, dots, underscores, or hyphens")
    return value


def _read_palette(value: object) -> dict[str, str]:
    if not isinstance(value, list):
        raise ArtworkError("palette must be an array")
    swatches = {}
    for index, entry in enumerate(value):
        name = f"palette[{index}]"
        swatch = _object(entry, name)
        swatch_id = _swatch_id(swatch.get("id"), f"{name}.id")
        if swatch_id in swatches:
            raise ArtworkError(f"{name}.id duplicates swatch ID {swatch_id}")
        swatches[swatch_id] = _color(swatch.get("color"), f"{name}.color").upper()
    return swatches


def _validate_swatch(entry: dict, name: str, palette: dict[str, str]) -> None:
    color = _color(entry.get("color"), f"{name}.color")
    if "swatch_id" not in entry:
        return
    swatch_id = _swatch_id(entry["swatch_id"], f"{name}.swatch_id")
    expected = palette.get(swatch_id)
    if expected is None:
        raise ArtworkError(f"{name}.swatch_id refers to unknown swatch {swatch_id}")
    if color.upper() != expected:
        raise ArtworkError(f"{name}.color must match swatch {swatch_id} ({expected})")


def _exceeds(canvas: float, backing: float) -> bool:
    # Account for one rounded multiplication and comparison at an exact fit.
    return not math.isfinite(canvas) or canvas - backing > backing * (2 * math.ulp(1.0))


def validate(value: object) -> Artwork:
    artwork = _object(value, "artwork")
    if type(artwork.get("schema_version")) not in (float, int) or artwork["schema_version"] != 1:
        raise ArtworkError("schema_version must be 1")
    palette = _read_palette(artwork["palette"]) if "palette" in artwork else {}
    canvas = _object(artwork.get("canvas"), "canvas")
    columns = _integer(canvas.get("columns"), "canvas.columns", 1)
    rows = _integer(canvas.get("rows"), "canvas.rows", 1)
    size = _object(artwork.get("block_mm"), "block_mm")
    width = _dimension(size.get("width"), "block_mm.width")
    height = _dimension(size.get("height"), "block_mm.height")
    depth = _dimension(size.get("depth"), "block_mm.depth")
    backing = _object(artwork.get("backing"), "backing")
    backing_width = _dimension(backing.get("width_mm"), "backing.width_mm")
    backing_height = _dimension(backing.get("height_mm"), "backing.height_mm")
    thickness = _dimension(backing.get("thickness_mm"), "backing.thickness_mm")
    _validate_swatch(backing, "backing", palette)
    if _exceeds(columns * width, backing_width):
        raise ArtworkError("canvas width (canvas.columns × block_mm.width) exceeds backing.width_mm")
    if _exceeds(rows * height, backing_height):
        raise ArtworkError("canvas height (canvas.rows × block_mm.height) exceeds backing.height_mm")

    blocks = artwork.get("blocks")
    if not isinstance(blocks, list):
        raise ArtworkError("blocks must be an array")
    stacks: dict[tuple[int, int], set[int]] = {}
    for index, value in enumerate(blocks):
        name = f"blocks[{index}]"
        block = _object(value, name)
        x = _integer(block.get("x"), f"{name}.x", 0)
        y = _integer(block.get("y"), f"{name}.y", 0)
        z = _integer(block.get("z"), f"{name}.z", 0)
        name += f" ({x}, {y}, {z})"
        _validate_swatch(block, name, palette)
        if x >= columns:
            raise ArtworkError(f"{name}.x must be less than canvas.columns ({columns})")
        if y >= rows:
            raise ArtworkError(f"{name}.y must be less than canvas.rows ({rows})")
        levels = stacks.setdefault((x, y), set())
        if z in levels:
            raise ArtworkError(f"{name} duplicates an occupied position")
        if not math.isfinite(thickness + (z + 1) * depth):
            raise ArtworkError(f"{name}.z makes the model height non-finite")
        levels.add(z)
    for (x, y), levels in stacks.items():
        for expected, actual in enumerate(sorted(levels)):
            if expected != actual:
                raise ArtworkError(f"column ({x}, {y}) is missing a block at z={expected}")
    return cast(Artwork, artwork)


def decode(text: str) -> Artwork:
    def invalid_constant(token: str) -> None:
        raise ArtworkError(f"invalid JSON number {token}")

    try:
        return validate(json.loads(text, parse_constant=invalid_constant))
    except json.JSONDecodeError as exc:
        raise ArtworkError(f"invalid JSON at line {exc.lineno}, column {exc.colno}: {exc.msg}") from exc


def load(path: Path) -> Artwork:
    return decode(path.read_text(encoding="utf-8-sig"))


def dimensions(artwork: Artwork) -> tuple[float, float, float]:
    canvas, size = artwork["canvas"], artwork["block_mm"]
    layers = max((block["z"] + 1 for block in artwork["blocks"]), default=0)
    return canvas["columns"] * size["width"], canvas["rows"] * size["height"], layers * size["depth"]


def colors(artwork: Artwork) -> list[str]:
    backing = artwork["backing"]["color"].upper()
    return [backing, *sorted({block["color"].upper() for block in artwork["blocks"]} - {backing})]
