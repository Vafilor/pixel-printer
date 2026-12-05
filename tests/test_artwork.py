import json
import unittest

from pixel_printer.artwork import ArtworkError, colors, decode, dimensions, validate


def small_artwork():
    return {
        "schema_version": 1,
        "canvas": {"columns": 3, "rows": 2},
        "block_mm": {"width": 0.1, "height": 0.5, "depth": 0.4},
        "backing": {"width_mm": 0.3, "height_mm": 1, "thickness_mm": 1, "color": "#123456"},
        "blocks": [],
    }


class ArtworkTests(unittest.TestCase):
    def test_exact_fit_allows_binary_rounding_but_rejects_an_oversized_grid(self):
        artwork = small_artwork()
        width, height, relief = dimensions(validate(artwork))
        self.assertAlmostEqual(width, 0.3)
        self.assertEqual((height, relief), (1, 0))
        artwork["backing"]["width_mm"] = 0.299999
        with self.assertRaisesRegex(ArtworkError, r"exceeds backing\.width_mm"):
            validate(artwork)

    def test_out_of_order_layers_keep_their_order_and_determine_relief_height(self):
        artwork = small_artwork()
        artwork["blocks"] = [
            {"x": 0, "y": 0, "z": 1, "color": "#ABCDEF"},
            {"x": 0, "y": 0, "z": 0, "color": "#fedcba"},
        ]
        result = decode(json.dumps(artwork))
        self.assertEqual(result, artwork)
        self.assertEqual(dimensions(result)[2], 0.8)

    def test_only_used_colors_count_as_filaments_and_matching_hexes_share_a_slot(self):
        artwork = small_artwork()
        artwork["palette"] = [
            {"id": "unused", "color": "#0F0F0F"},
            {"id": "base", "color": "#123456"},
            {"id": "base-twin", "color": "#123456"},
            {"id": "highlight", "color": "#abcdef"},
        ]
        artwork["backing"]["swatch_id"] = "base"
        artwork["blocks"] = [
            {"x": 0, "y": 0, "z": 0, "color": "#123456", "swatch_id": "base-twin"},
            {"x": 1, "y": 0, "z": 0, "color": "#ABCDEF", "swatch_id": "highlight"},
        ]
        self.assertEqual(colors(validate(artwork)), ["#123456", "#ABCDEF"])

    def test_palette_references_require_a_unique_id_and_matching_hex(self):
        for swatches, swatch_id, error in [
            ([{"id": "base", "color": "#123456"}] * 2, "base", "duplicates swatch ID base"),
            ([{"id": "base", "color": "#123456"}], "missing", "unknown swatch missing"),
            ([{"id": "base", "color": "#ABCDEF"}], "base", "must match swatch base"),
        ]:
            with self.subTest(error=error):
                artwork = small_artwork()
                artwork["palette"] = swatches
                artwork["backing"]["swatch_id"] = swatch_id
                with self.assertRaisesRegex(ArtworkError, error):
                    validate(artwork)

    def test_decoder_rejects_nonstandard_numbers_and_reports_syntax_location(self):
        for token in ("NaN", "Infinity", "-Infinity"):
            with self.subTest(token=token):
                with self.assertRaisesRegex(ArtworkError, f"invalid JSON number {token}"):
                    decode('{"schema_version": ' + token + "}")
        with self.assertRaisesRegex(ArtworkError, r"invalid JSON at line 2, column 1"):
            decode("{\n]")
