import copy
import io
import json
import struct
import unittest
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile

from pixel_printer.artwork import ArtworkError, colors, dimensions, load, validate
from pixel_printer.export import ARTWORK_PART, CORE, PROFILE_PART, bambu_3mf, binary_stl, read_3mf_artwork
from pixel_printer.mesh import Mesh, build_meshes

FIXTURES = json.loads(Path("tests/models.json").read_text(encoding="utf-8"))


def model(name):
    return load(Path("examples", f"{name}.json"))


def template(slots):
    return {
        "printer_settings_id": "Test printer",
        "printable_area": ["0x0", "200x0", "200x200", "0x200"],
        "filament_settings_id": ["Test PLA"] * slots,
        "filament_colour": ["#FFFFFF"] * slots,
        "filament_type": ["PLA"] * slots,
    }


class PipelineTests(unittest.TestCase):
    def assert_dimensions(self, actual, expected):
        for value, match in zip(actual, expected, strict=True):
            self.assertAlmostEqual(value, match, places=5)

    def assert_manifold(self, mesh):
        self.assertEqual(len(mesh.vertices), len(set(mesh.vertices)))
        edges = defaultdict(list)
        links = defaultdict(lambda: defaultdict(set))
        volume = 0
        for a, b, c in mesh.triangles:
            for i, j, k in ((a, b, c), (b, c, a), (c, a, b)):
                edges[min(i, j), max(i, j)].append(i < j)
                links[i][j].add(k)
                links[i][k].add(j)
            x, y, z = mesh.vertices[a]
            u, v, w = mesh.vertices[b]
            p, q, r = mesh.vertices[c]
            volume += (x * (v*r - w*q) + y * (w*p - u*r) + z * (u*q - v*p)) / 6
        for edge, uses in edges.items():
            self.assertEqual(sorted(uses), [False, True], f"edge {edge}")
        for vertex, fan in links.items():
            pending = [next(iter(fan))]
            seen = set()
            while pending:
                i = pending.pop()
                if i not in seen:
                    seen.add(i)
                    pending.extend(fan[i] - seen)
            self.assertEqual(len(seen), len(fan), f"vertex link {vertex}")
        self.assertGreater(volume, 0)
        return volume

    def test_validation_points_to_offending_field_or_cell(self):
        base = model("tile")
        cases = [
            (("schema_version",), True, r"schema_version"),
            (("canvas", "rows"), 0, r"canvas\.rows"),
            (("block_mm", "depth"), float("inf"), r"block_mm\.depth"),
            (("backing", "width_mm"), 2, r"exceeds backing\.width_mm"),
            (("backing", "color"), "#FFFFFF00", r"backing\.color"),
            (("blocks", 0, "x"), 9, r"blocks\[0\] \(9, 1, 0\)\.x"),
            (("blocks", 0, "y"), 1.2, r"blocks\[0\]\.y"),
            (("blocks", 0, "z"), -1, r"blocks\[0\]\.z"),
            (("blocks", 0, "z"), 2, r"column \(1, 1\).*z=0"),
            (("blocks", 0), base["blocks"][1], r"duplicates an occupied position"),
        ]
        for path, value, expected in cases:
            with self.subTest(path=path, value=value):
                data = copy.deepcopy(base)
                container = data
                for part in path[:-1]:
                    container = container[part]
                container[path[-1]] = value
                with self.assertRaisesRegex(ArtworkError, expected):
                    validate(data)

    def test_binary_stl_is_full_scale_and_manifold(self):
        for name, expected in FIXTURES.items():
            with self.subTest(name=name):
                artwork = model(name)
                self.assert_dimensions(dimensions(artwork), expected["artwork"])
                data = binary_stl(artwork)
                count, = struct.unpack_from("<I", data, 80)
                self.assertEqual(len(data), 84 + count * 50)
                vertices, triangles, indices = [], [], {}
                for triangle in struct.iter_unpack("<12fH", data[84:]):
                    self.assertAlmostEqual(sum(x*x for x in triangle[:3]), 1)
                    corners = []
                    for i in (3, 6, 9):
                        point = triangle[i:i+3]
                        if point not in indices:
                            indices[point] = len(vertices)
                            vertices.append(point)
                        corners.append(indices[point])
                    triangles.append(tuple(corners))
                self.assert_dimensions(map(min, zip(*vertices)), [0, 0, 0])
                self.assert_dimensions(map(max, zip(*vertices)), expected["model"])
                self.assert_manifold(Mesh(vertices, triangles))

    def test_bambu_slots_and_lossless_embedded_artwork(self):
        for name, expected in FIXTURES.items():
            with self.subTest(name=name):
                artwork = model(name)
                palette = expected["colors"]
                self.assertEqual(colors(artwork), palette)
                profile = template(len(palette) + 1)
                data = bambu_3mf(artwork, profile, "Relief & test")
                self.assertEqual(read_3mf_artwork(data), artwork)
                with ZipFile(io.BytesIO(data)) as archive:
                    self.assertIsNone(archive.testzip())
                    self.assertIn(f'Target="/{ARTWORK_PART}"', archive.read("_rels/.rels").decode())
                    self.assertIn("relationships/mustpreserve", archive.read("_rels/.rels").decode())
                    settings = json.loads(archive.read(PROFILE_PART))
                    self.assertEqual(settings["filament_colour"], [*palette, "#FFFFFF"])
                    self.assertEqual(settings["filament_type"], profile["filament_type"])
                    root = ET.fromstring(archive.read("3D/3dmodel.model"))
                    parts = ET.fromstring(archive.read("Metadata/model_settings.config")).findall("./object/part")
                np = {"m": CORE}
                self.assertEqual(root.get("unit"), "millimeter")
                self.assertEqual(len(root.findall("m:build/m:item", np)), 1)
                self.assertEqual(len(root.findall(".//m:component", np)), len(palette))
                all_vertices = []
                for i, (obj, part) in enumerate(zip(root.findall(".//m:object[@pid]", np), parts, strict=True)):
                    self.assertEqual(obj.get("id"), part.get("id"))
                    self.assertEqual(obj.get("pindex"), str(i))
                    self.assertEqual(part.find("metadata[@key='extruder']").get("value"), str(i + 1))
                    vertices = [tuple(float(v.get(k)) for k in "xyz") for v in obj.findall(".//m:vertex", np)]
                    triangles = [tuple(int(v.get(k)) for k in ("v1", "v2", "v3"))
                                 for v in obj.findall(".//m:triangle", np)]
                    all_vertices.extend(vertices)
                    self.assert_manifold(Mesh(vertices, triangles))
                self.assert_dimensions(map(max, zip(*all_vertices)), expected["model"])
                self.assert_dimensions(map(min, zip(*all_vertices)), [0, 0, 0])
                if "first_cell_corner" in expected:
                    self.assertTrue(any(all(abs(a-b) < 1e-9 for a,b in zip(vertex, expected["first_cell_corner"]))
                                        for vertex in all_vertices))
                with ZipFile(io.BytesIO(bambu_3mf(artwork, template(1)))) as archive:
                    settings = json.loads(archive.read(PROFILE_PART))
                    self.assertEqual(settings["filament_colour"], palette)
                    self.assertEqual(settings["filament_settings_id"], ["Test PLA"] * len(palette))

    def test_added_filaments_copy_first_slot_and_preserve_printer_settings(self):
        profile = json.loads(Path("tests/bambu-template.json").read_text(encoding="utf-8"))
        original = copy.deepcopy(profile)
        with ZipFile(io.BytesIO(bambu_3mf(model("moonrise"), profile))) as archive:
            expanded = json.loads(archive.read(PROFILE_PART))
        self.assertEqual(profile, original)
        self.assertEqual(expanded["filament_settings_id"], ["Custom PLA", "Custom PETG", *["Custom PLA"] * 3])
        self.assertEqual(expanded["filament_type"], ["PLA", "PETG", "PLA", "PLA", "PLA"])
        self.assertEqual(expanded["filament_self_index"], ["1", "1", "2", "3", "3", "4", "4", "5", "5"])
        self.assertEqual(expanded["nozzle_temperature"], ["210", "220", "240", *["210", "220"] * 3])
        self.assertEqual(expanded["hot_plate_temp"], ["55", "65", "55", "55", "55"])
        self.assertEqual(expanded["filament_colour_type"], ["1"] * 5)
        for field in ("nozzle_diameter", "flush_multiplier", "extruder_variant_list"):
            self.assertEqual(expanded[field], profile[field])
        self.assertEqual(expanded["filament_dev_ams_drying_time"], ["5", "6", "8", *["5", "6"] * 3])
        self.assertEqual(expanded["filament_dev_value_count"], ["filament_dev_ams_drying_time:2,1,2,2,2"])
        self.assertEqual(expanded["different_settings_to_system"], ["process", "pla", "petg", "pla", "pla", "pla", "printer"])
        self.assertEqual(expanded["flush_volumes_vector"], ["110", "130", "150", "170", *["110", "130"] * 3])
        purge = expanded["flush_volumes_matrix"]
        self.assertEqual(len(purge), 50)
        self.assertEqual(purge[:5], ["0", "17", "240", "240", "240"])
        self.assertEqual(purge[25:30], ["0", "71", "240", "240", "240"])
        self.assertEqual(purge[11:13], ["280", "0"])
        with self.assertRaisesRegex(ValueError, "matching filament profiles"):
            bambu_3mf(model("moonrise"), template(0))

    def test_same_color_backing_and_color_changes_across_layers(self):
        artwork = model("tile")
        artwork["blocks"] = [
            {"x": x, "y": y, "z": z, "color": ("#202020" if (x+y+z) % 2 == 0 else "#79c49b")}
            for x in range(2) for y in range(2) for z in range(3)
        ]
        mesh, = build_meshes(artwork, by_color=False)
        self.assertAlmostEqual(self.assert_manifold(mesh), 10*14*1.6 + 12*1.35*1.5*0.4)
        materials = build_meshes(artwork, by_color=True)
        self.assertEqual(len(materials), 2)
        for mesh in materials:
            self.assert_manifold(mesh)

    def test_matching_swatches_round_trip_and_share_a_filament(self):
        artwork = load(Path("tests/swatches.json"))
        data = bambu_3mf(artwork, template(2))
        self.assertEqual(read_3mf_artwork(data), artwork)
        with ZipFile(io.BytesIO(data)) as archive:
            settings = json.loads(archive.read(PROFILE_PART))
            self.assertEqual(settings["filament_colour"], ["#202020", "#000000"])
        artwork["blocks"][0]["swatch_id"] = "invalid"
        with self.assertRaisesRegex(ArtworkError, r"blocks\[0\].*swatch_id refers to unknown swatch invalid"):
            validate(artwork)
        artwork["blocks"][0]["swatch_id"] = "backing"
        with self.assertRaisesRegex(ArtworkError, r"blocks\[0\].*color must match swatch backing"):
            validate(artwork)
        artwork["palette"][0]["id"] = artwork["palette"][1]["id"]
        with self.assertRaisesRegex(ArtworkError, r"palette\[1\]\.id duplicates swatch ID left"):
            validate(artwork)

    def test_blank_design_has_a_closed_backing(self):
        artwork = model("tile")
        artwork["blocks"] = []
        mesh, = build_meshes(artwork, by_color=False)
        self.assertAlmostEqual(self.assert_manifold(mesh), 10*14*1.6)
