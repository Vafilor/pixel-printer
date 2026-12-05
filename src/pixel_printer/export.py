"""Binary STL and editable Bambu Studio project exporters."""

import io
import json
import re
import struct
from math import hypot
from pathlib import Path
from xml.sax.saxutils import quoteattr
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile

from .artwork import Artwork, colors, decode
from .bambu_settings import expand_filaments
from .mesh import Mesh, build_meshes

ARTWORK_PART = "Metadata/artwork.json"
PROFILE_PART = "Metadata/project_settings.config"
CORE = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
BAMBU = "http://schemas.bambulab.com/package/2021"
RELATIONSHIPS = "http://schemas.openxmlformats.org/package/2006/relationships"
XML = '<?xml version="1.0" encoding="UTF-8"?>'
MAX_JSON_BYTES = 64 * 1024 * 1024


def _json_part(data: Path | bytes, part: str) -> str:
    with ZipFile(io.BytesIO(data) if isinstance(data, bytes) else data) as archive:
        try:
            entry = archive.getinfo(part)
        except KeyError as exc:
            raise ValueError(f"3MF is missing {part}") from exc
        if entry.file_size > MAX_JSON_BYTES:
            raise ValueError(f"{part} exceeds the 64 MiB import limit")
        return archive.read(entry).decode("utf-8-sig")


def load_template(path: Path) -> dict:
    try:
        settings = json.loads(_json_part(path, PROFILE_PART))
    except (BadZipFile, json.JSONDecodeError) as exc:
        raise ValueError(f"{path.name} must be a Bambu Studio project .3mf with valid settings") from exc
    _slot_count(settings)
    return settings


def read_3mf_artwork(data: Path | bytes) -> Artwork:
    return decode(_json_part(data, ARTWORK_PART))


def _slot_count(settings: object) -> int:
    if not isinstance(settings, dict):
        raise ValueError("Template must contain Bambu Studio project settings")
    printer = settings.get("printer_settings_id")
    area = settings.get("printable_area")
    if not isinstance(printer, str) or not printer or not isinstance(area, list) or len(area) < 3:
        raise ValueError("Template needs a Bambu Studio printer profile and printable area")
    ids, palette = settings.get("filament_settings_id"), settings.get("filament_colour")
    if (not isinstance(ids, list) or not isinstance(palette, list) or len(ids) != len(palette)
            or not ids or any(not isinstance(value, str) or not value for value in [*ids, *palette])):
        raise ValueError("Template needs matching filament profiles and color slots")
    return len(ids)


def binary_stl(artwork: Artwork) -> bytes:
    mesh, = build_meshes(artwork, by_color=False)
    stream = io.BytesIO()
    stream.write(b"Pixel Printer | Binary STL | Millimeters".ljust(80, b"\0"))
    stream.write(struct.pack("<I", len(mesh.triangles)))
    try:
        vertices = [struct.unpack("<3f", struct.pack("<3f", *vertex)) for vertex in mesh.vertices]
        for triangle in mesh.triangles:
            a, b, c = (vertices[index] for index in triangle)
            ux, uy, uz = (b[i] - a[i] for i in range(3))
            vx, vy, vz = (c[i] - a[i] for i in range(3))
            x, y, z = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
            length = hypot(x, y, z)
            if not length:
                raise ValueError("Model detail is too small for STL's coordinate precision")
            stream.write(struct.pack("<12fH", x / length, y / length, z / length, *a, *b, *c, 0))
    except OverflowError as exc:
        raise ValueError("Model dimensions exceed STL's coordinate range") from exc
    return stream.getvalue()


def _mesh_xml(mesh: Mesh) -> str:
    vertices = "".join(f'<vertex x="{x}" y="{y}" z="{z}"/>' for x, y, z in mesh.vertices)
    triangles = "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in mesh.triangles)
    return f"<mesh><vertices>{vertices}</vertices><triangles>{triangles}</triangles></mesh>"


def _metadata(key: str, value: str | int) -> str:
    return f'<metadata key="{key}" value={quoteattr(str(value))}/>'


def bambu_3mf(artwork: Artwork, template: dict, name: str = "Pixel Printer") -> bytes:
    palette = colors(artwork)
    slots = _slot_count(template)
    settings = expand_filaments(template, slots, len(palette))
    settings["filament_colour"] = [*palette, *template["filament_colour"][len(palette):]]
    # Any gradient saved in a template should not override the part's solid color.
    multi_colors = settings.get("filament_multi_colour")
    if isinstance(multi_colors, list) and len(multi_colors) == len(settings["filament_colour"]):
        settings["filament_multi_colour"] = [*palette, *multi_colors[len(palette):]]
    color_types = settings.get("filament_colour_type")
    if isinstance(color_types, list) and len(color_types) == len(settings["filament_colour"]):
        settings["filament_colour_type"] = [*(["1"] * len(palette)), *color_types[len(palette):]]
    version = settings.get("version")
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2,3}", version):
        version = "02.09.02.62"
    meshes = build_meshes(artwork, by_color=True)
    assembly = len(palette) + 2
    bases, objects, components, parts = [], [], [], []
    for i, (color, mesh) in enumerate(zip(palette, meshes)):
        part_id = i + 2
        part = f"{'Backing' if i == 0 else 'Relief'} {color}"
        bases.append(f'<base name="{part}" displaycolor="{color}FF"/>')
        objects.append(f'<object id="{part_id}" type="model" name="{part}" pid="1" pindex="{i}">'
                       f'{_mesh_xml(mesh)}</object>')
        components.append(f'<component objectid="{part_id}"/>')
        part_settings = _metadata("name", part) + _metadata("extruder", i + 1)
        for role in ("wall_filament", "sparse_infill_filament", "solid_infill_filament"):
            part_settings += _metadata(role, 0)
        parts.append(f'<part id="{part_id}" subtype="normal_part">{part_settings}</part>')

    model = (
        f'{XML}<model unit="millimeter" xml:lang="en-US" xmlns="{CORE}" xmlns:BambuStudio="{BAMBU}">'
        f'<metadata name="Application">BambuStudio-{version}</metadata>'
        '<metadata name="Description">Pixel Printer editable relief</metadata>'
        f'<metadata name="BambuStudio:3mfVersion">1</metadata><resources>'
        f'<basematerials id="1">{"".join(bases)}</basematerials>{"".join(objects)}'
        f'<object id="{assembly}" type="model" name={quoteattr(name)}>'
        f'<components>{"".join(components)}</components></object></resources>'
        f'<build><item objectid="{assembly}"/></build></model>'
    )
    model_settings = (
        f'{XML}<config><object id="{assembly}">{_metadata("name", name)}{_metadata("extruder", 1)}'
        f'{"".join(parts)}</object><plate>{_metadata("plater_id", 1)}<model_instance>'
        f'{_metadata("object_id", assembly)}{_metadata("instance_id", 0)}'
        '</model_instance></plate></config>'
    )
    content_types = (
        f'{XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
        '<Default Extension="config" ContentType="application/xml"/>'
        '<Default Extension="json" ContentType="application/json"/>'
        f'<Override PartName="/{PROFILE_PART}" ContentType="application/json"/></Types>'
    )
    relationships = (
        f'{XML}<Relationships xmlns="{RELATIONSHIPS}">'
        '<Relationship Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"'
        ' Target="/3D/3dmodel.model"/>'
        f'<Relationship Id="rel1" Type="{RELATIONSHIPS}/mustpreserve" Target="/{ARTWORK_PART}"/>'
        '</Relationships>'
    )
    stream = io.BytesIO()
    with ZipFile(stream, "w", compression=ZIP_DEFLATED) as archive:
        for path, content in {
            "[Content_Types].xml": content_types,
            "_rels/.rels": relationships,
            "3D/3dmodel.model": model,
            "Metadata/model_settings.config": model_settings,
            PROFILE_PART: json.dumps(settings, allow_nan=False),
            ARTWORK_PART: json.dumps(artwork, ensure_ascii=False, allow_nan=False),
        }.items():
            archive.writestr(path, content)
    return stream.getvalue()
