# Artwork JSON, version 1

Save a UTF-8 JSON object with these fields. [`examples/tile.json`](examples/tile.json) is a small hand-editable file.

| Field | Meaning |
| --- | --- |
| `schema_version` | Integer `1`. |
| `canvas.columns`, `canvas.rows` | Positive integer grid counts. |
| `block_mm.width`, `block_mm.height`, `block_mm.depth` | Positive finite pixel dimensions in millimeters. |
| `backing.width_mm`, `backing.height_mm`, `backing.thickness_mm` | Positive finite backing dimensions in millimeters. The backing must contain the entire grid. |
| `backing.color` | Opaque `#RRGGBB` color. |
| `blocks` | Array of occupied positions, each with integer `x`, `y`, `z` and its own opaque `#RRGGBB` color. An empty array exports just the backing. |
| `palette` | Optional array of swatches. Each swatch has a unique `id` and an opaque `#RRGGBB` `color`. Swatches may share a color or be unused. |
| `backing.swatch_id`, `blocks[].swatch_id` | Optional reference to a swatch in `palette`. The corresponding `color` field is required and must match the referenced swatch, ignoring hex letter case. |

From the artwork side, `(0, 0)` is the lower-left cell. X increases rightward, Y upward, and Z outward. The grid is centered on the backing. In the model, the lower-left underside of the backing is at `(0, 0, 0)`. The bottom of a block at level `z` is at `backing.thickness_mm + z × block_mm.depth`.

List blocks in any order. Each occupied column must start at Z index zero with consecutive levels, and a position may appear only once. Swatch IDs are case-sensitive and use letters, digits, dots, underscores, or hyphens. For artwork without IDs, the browser groups pixels by their hex values on import. Once assigned, swatch IDs keep edits independent even if the swatches have matching hex values. A print uses one filament slot per distinct hex color present in the model.

Export meshes trim up to 0.01 mm into neighboring cells around edge- and vertex-only contacts so the boundaries stay manifold. Shared faces between materials align, and the backing and relief retain their overall dimensions.

A Pixel Printer 3MF uses `Metadata/artwork.json` for its artwork. The [3MF MustPreserve relationship](https://github.com/3MFConsortium/spec_core/blob/master/3MF%20Core%20Specification.md#215-mustpreserve-relationship) associates that part with the package. Reopen the original export when you want to edit the relief grid.
