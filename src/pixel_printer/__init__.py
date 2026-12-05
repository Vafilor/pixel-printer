"""Command-line interface for Pixel Printer."""

import argparse
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

from .artwork import colors, dimensions, load
from .export import bambu_3mf, binary_stl, load_template


def _write_output(path: Path, data: bytes) -> None:
    with NamedTemporaryFile(dir=path.parent, prefix=".pixel-printer-", delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(data)
            stream.close()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(prog="pixel-printer", description="Export pixel art as a printable relief.")
    commands = parser.add_subparsers(dest="command", required=True)
    validate = commands.add_parser("validate", help="check a versioned artwork JSON file")
    validate.add_argument("input", type=Path)
    export = commands.add_parser("export", help="export binary STL or an editable Bambu Studio 3MF")
    export.add_argument("input", type=Path)
    export.add_argument("-o", "--output", type=Path, required=True)
    export.add_argument("--template", type=Path, help="Bambu Studio project with the chosen printer and filament slots")
    args = parser.parse_args()

    try:
        artwork = load(args.input)
        if args.command == "validate":
            x, y, relief = dimensions(artwork)
            backing = artwork["backing"]
            print(f"{args.input}: valid ({len(artwork['blocks'])} blocks, {len(colors(artwork))} colors)")
            print(f"Artwork {x:g} × {y:g} mm, relief {relief:g} mm; "
                  f"backing {backing['width_mm']:g} × {backing['height_mm']:g} × {backing['thickness_mm']:g} mm")
            return

        if args.output.resolve() == args.input.resolve():
            parser.error("the output path must differ from the artwork")
        suffix = args.output.suffix.lower()
        if suffix == ".stl":
            if args.template:
                parser.error("--template is only used for .3mf export")
            data = binary_stl(artwork)
        elif suffix == ".3mf":
            if not args.template:
                parser.error(".3mf export requires --template with a Bambu Studio project")
            if args.output.resolve() == args.template.resolve():
                parser.error("the output path must differ from the template")
            data = bambu_3mf(artwork, load_template(args.template), args.input.stem)
        else:
            parser.error("output extension must be .stl or .3mf")
        _write_output(args.output, data)
        print(f"Wrote {args.output}")
    except (OSError, ValueError, RuntimeError) as exc:
        parser.exit(1, f"pixel-printer: {exc}\n")
