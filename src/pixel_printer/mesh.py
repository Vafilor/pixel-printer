"""Make oriented, indexed, conforming boundaries from a labeled voxel grid."""

from dataclasses import dataclass, field
from itertools import product

from .artwork import Artwork, colors

Index = tuple[int, int, int]
Point = tuple[float, float, float]
OFFSETS = tuple(product((0, 1), repeat=3))


@dataclass
class Mesh:
    vertices: list[Point] = field(default_factory=list)
    triangles: list[Index] = field(default_factory=list)
    _indices: dict[Index, int] = field(default_factory=dict, repr=False)

    def face(self, corners: list[Index], planes: list[list[float]]) -> None:
        indices = []
        for corner in corners:
            if corner not in self._indices:
                self._indices[corner] = len(self.vertices)
                x, y, z = corner
                self.vertices.append((planes[0][x], planes[1][y], planes[2][z]))
            indices.append(self._indices[corner])
        a, b, c, d = indices
        self.triangles.extend(((a, b, c), (a, c, d)))


def _axis(count: int, pitch: float, backing: float, used: set[int]) -> tuple[list[float], dict[int, int]]:
    grid = sorted(used | {0, count})
    margin = (backing - count * pitch) / 2
    # Snap away a margin introduced solely by floating point rounding.
    if margin <= backing * 4.440892098500626e-16:
        if count > 0 and margin < 0:
            pitch = backing / count
        coordinates = [0.0, *(index * pitch for index in grid[1:-1]), backing]
        return coordinates, {original: index for index, original in enumerate(grid)}
    coordinates = [0.0, *(margin + index * pitch for index in grid), backing]
    return coordinates, {original: index + 1 for index, original in enumerate(grid)}


def _step(index: Index, axis: int, jump: int) -> Index:
    x, y, z = index
    return (x + jump, y, z) if axis == 0 else (x, y + jump, z) if axis == 1 else (x, y, z + jump)


def _disconnected(mask: set[int]) -> bool:
    if len(mask) < 2:
        return False
    remaining = set(mask)
    pending = [remaining.pop()]
    while pending:
        index = pending.pop()
        for bit in (1, 2, 4):
            neighbor = index ^ bit
            if neighbor in remaining:
                remaining.remove(neighbor)
                pending.append(neighbor)
    return bool(remaining)


def _pinched(labels: list[int]) -> bool:
    present = set(labels) - {0}
    for material in (*present, None):
        solid = {i for i, label in enumerate(labels) if label and (material is None or label == material)}
        if _disconnected(solid) or _disconnected(set(range(8)) - solid):
            # Boundary link at this lattice vertex has several loops.
            return True
    return False


def _alternating(labels: list[int]) -> bool:
    for values in (labels, [int(bool(label)) for label in labels]):
        a, b, c, d = values
        if (a and a == d and a not in (b, c)) or (b and b == c and b not in (a, d)):
            return True
    return False


def _regularize(cells: dict[Index, int], candidates: set[Index],
                planes: list[list[float]]) -> tuple[dict[Index, int], list[list[float]]]:
    # Exact edge/vertex-only contacts are non-manifold. Trim only the small
    # neighborhoods around those contacts, using the same cuts for every label.
    corners: set[Index] = set()
    edges: set[tuple[int, Index]] = set()
    for vertex in candidates:
        octants = [cells.get((vertex[0] + i - 1, vertex[1] + j - 1, vertex[2] + k - 1), 0)
                   for i, j, k in OFFSETS]
        if _pinched(octants):
            corners.add(vertex)
        for axis in range(3):
            around = [material for offset, material in zip(OFFSETS, octants) if offset[axis]]
            if _alternating(around):
                edges.add((axis, vertex))
                corners.update((vertex, _step(vertex, axis, 1)))
    if not corners:
        return cells, planes

    cuts = [{corner[axis] for corner in corners} for axis in range(3)]
    micro_planes: list[list[float]] = []
    subdivisions = []
    for values, cuts_on_axis in zip(planes, cuts):
        coordinates = [values[0]]
        intervals = []
        for index, (lo, hi) in enumerate(zip(values, values[1:])):
            trim = min(0.01, (hi - lo) / 100)
            segments = []
            if index in cuts_on_axis:
                segments.append((len(coordinates) - 1, index))
                coordinates.append(lo + trim)
            segments.append((len(coordinates) - 1, None))
            if index + 1 in cuts_on_axis:
                coordinates.append(hi - trim)
                segments.append((len(coordinates) - 1, index + 1))
            coordinates.append(hi)
            intervals.append(segments)
        micro_planes.append(coordinates)
        subdivisions.append(intervals)

    occupied = {}
    for (x, y, z), material in cells.items():
        for (i, a), (j, b), (k, c) in product(subdivisions[0][x], subdivisions[1][y], subdivisions[2][z]):
            if a is not None and b is not None and c is not None:
                if (a, b, c) in corners:
                    continue
            elif ((a is None and b is not None and c is not None and (0, (x, b, c)) in edges)
                  or (b is None and a is not None and c is not None and (1, (a, y, c)) in edges)
                  or (c is None and a is not None and b is not None and (2, (a, b, z)) in edges)):
                continue
            occupied[i, j, k] = material
    return occupied, micro_planes


def build_meshes(artwork: Artwork, *, by_color: bool) -> list[Mesh]:
    backing, size, blocks = artwork["backing"], artwork["block_mm"], artwork["blocks"]
    palette = colors(artwork) if by_color else [backing["color"].upper()]
    labels = {color: i + 1 for i, color in enumerate(palette)}
    x, x_indices = _axis(artwork["canvas"]["columns"], size["width"], backing["width_mm"],
                         {block["x"] + d for block in blocks for d in (0, 1)})
    y, y_indices = _axis(artwork["canvas"]["rows"], size["height"], backing["height_mm"],
                         {block["y"] + d for block in blocks for d in (0, 1)})
    levels = int(max((block["z"] + 1 for block in blocks), default=0))
    z = [0.0, *(backing["thickness_mm"] + level * size["depth"] for level in range(levels + 1))]
    cells = {(i, j, 0): 1 for i in range(len(x) - 1) for j in range(len(y) - 1)}
    candidates = set()
    for block in blocks:
        i, j, k = x_indices[block["x"]], y_indices[block["y"]], int(block["z"]) + 1
        cells[i, j, k] = labels[block["color"].upper()] if by_color else 1
        candidates.update((i + a, j + b, k + c) for a, b, c in OFFSETS)
    cells, planes = _regularize(cells, candidates, [x, y, z])
    for coordinates in planes:
        if any(hi <= lo for lo, hi in zip(coordinates, coordinates[1:])):
            raise ValueError("Model dimensions are too close together to represent at this scale")

    meshes = [Mesh() for color in palette]
    for cell, material in cells.items():
        mesh = meshes[material - 1]
        for axis in range(3):
            u, v = (axis + 1) % 3, (axis + 2) % 3
            for side in (-1, 1):
                if cells.get(_step(cell, axis, side)) == material:
                    continue
                a = _step(cell, axis, int(side > 0))
                b = _step(a, u, 1)
                c = _step(b, v, 1)
                d = _step(a, v, 1)
                mesh.face([a, b, c, d] if side > 0 else [a, d, c, b], planes)
    return meshes
