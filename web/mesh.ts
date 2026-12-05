// The Python CLI uses the same lattice and contact-handling rules.
import { type Artwork, colors } from "./artwork.js";

export type Index = [number, number, number];
export interface Mesh { vertices: Index[]; triangles: Index[] }
interface IndexedMesh extends Mesh { indices: Map<string, number> }
interface Cell { at: Index; material: number }

const OFFSETS: Index[] = [];
for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) {
  OFFSETS.push([i, j, k]);
}
const key = ([x, y, z]: Index) => `${x},${y},${z}`;
const step = (index: Index, axis: number, jump: number): Index => {
  const result: Index = [...index];
  result[axis] += jump;
  return result;
};

function addFace(mesh: IndexedMesh, corners: Index[], planes: number[][]): void {
  const [a, b, c, d] = corners.map(corner => {
    const id = key(corner);
    const existing = mesh.indices.get(id);
    if (existing !== undefined) return existing;
    const index = mesh.vertices.length;
    mesh.indices.set(id, index);
    mesh.vertices.push([planes[0][corner[0]], planes[1][corner[1]], planes[2][corner[2]]]);
    return index;
  });
  mesh.triangles.push([a, b, c], [a, c, d]);
}

function axis(count: number, pitch: number, backing: number, used: Set<number>) {
  used.add(0).add(count);
  const grid = [...used].sort((a, b) => a - b);
  const margin = (backing - count * pitch) / 2;
  if (margin <= backing * 2 * Number.EPSILON) {
    if (margin < 0) pitch = backing / count;
    return { planes: [0, ...grid.slice(1, -1).map(index => index * pitch), backing],
      indices: new Map(grid.map((original, index) => [original, index])) };
  }
  return { planes: [0, ...grid.map(index => margin + index * pitch), backing],
    indices: new Map(grid.map((original, index) => [original, index + 1])) };
}

function disconnected(mask: Set<number>): boolean {
  if (mask.size < 2) return false;
  const remaining = new Set(mask);
  const first = remaining.values().next().value!;
  remaining.delete(first);
  const pending = [first];
  while (pending.length) {
    const index = pending.pop()!;
    for (const bit of [1, 2, 4]) {
      const neighbor = index ^ bit;
      if (remaining.delete(neighbor)) pending.push(neighbor);
    }
  }
  return remaining.size > 0;
}

function pinched(labels: number[]): boolean {
  for (const material of new Set([0, ...labels])) {
    const solid = new Set<number>();
    const empty = new Set<number>();
    labels.forEach((label, i) => {
      (label && (!material || label === material) ? solid : empty).add(i);
    });
    if (disconnected(solid) || disconnected(empty)) return true;
  }
  return false;
}

function alternating(labels: number[]): boolean {
  for (const [a, b, c, d] of [labels, labels.map(label => Number(Boolean(label)))]) {
    if ((a && a === d && a !== b && a !== c) || (b && b === c && b !== a && b !== d)) {
      return true;
    }
  }
  return false;
}

function regularize(cells: Map<string, Cell>, candidates: Map<string, Index>, planes: number[][]) {
  // Trim edge/vertex-only contacts, applying identical cuts to every material.
  const corners = new Map<string, Index>();
  const edges = [new Set<string>(), new Set<string>(), new Set<string>()];
  for (const [id, at] of candidates) {
    const [x, y, z] = at;
    const octants = OFFSETS.map(([i, j, k]) =>
      cells.get(key([x + i - 1, y + j - 1, z + k - 1]))?.material ?? 0);
    if (pinched(octants)) corners.set(id, at);
    for (const axis of [0, 1, 2]) {
      if (alternating(octants.filter((_, index) => OFFSETS[index][axis]))) {
        edges[axis].add(id);
        const end = step(at, axis, 1);
        corners.set(id, at).set(key(end), end);
      }
    }
  }
  if (corners.size === 0) return { cells, planes };

  const cuts = [0, 1, 2].map(axis => new Set([...corners.values()].map(at => at[axis])));
  const microPlanes: number[][] = [];
  const subdivisions = planes.map((values, axis) => {
    const coordinates = [values[0]];
    microPlanes.push(coordinates);
    return values.slice(1).map((hi, index) => {
      const lo = values[index];
      const trim = Math.min(0.01, (hi - lo) / 100);
      const segments: [number, number | null][] = [];
      if (cuts[axis].has(index)) {
        segments.push([coordinates.length - 1, index]);
        coordinates.push(lo + trim);
      }
      segments.push([coordinates.length - 1, null]);
      if (cuts[axis].has(index + 1)) {
        coordinates.push(hi - trim);
        segments.push([coordinates.length - 1, index + 1]);
      }
      coordinates.push(hi);
      return segments;
    });
  });

  const occupied = new Map<string, Cell>();
  for (const { at: [x, y, z], material } of cells.values()) {
    for (const [i, a] of subdivisions[0][x]) {
      for (const [j, b] of subdivisions[1][y]) {
        for (const [k, c] of subdivisions[2][z]) {
          if (a !== null && b !== null && c !== null) {
            if (corners.has(key([a, b, c]))) continue;
          } else if ((a === null && b !== null && c !== null && edges[0].has(key([x, b, c])))
                  || (b === null && a !== null && c !== null && edges[1].has(key([a, y, c])))
                  || (c === null && a !== null && b !== null && edges[2].has(key([a, b, z])))) {
            continue;
          }
          const at: Index = [i, j, k];
          occupied.set(key(at), { at, material });
        }
      }
    }
  }
  return { cells: occupied, planes: microPlanes };
}

export function buildMeshes(artwork: Artwork, byColor: boolean): Mesh[] {
  const { backing, block_mm: size, blocks, canvas } = artwork;
  const palette = byColor ? colors(artwork) : [backing.color.toUpperCase()];
  const labels = new Map(palette.map((color, i) => [color, i + 1]));
  const usedX = new Set<number>();
  const usedY = new Set<number>();
  let levels = 0;
  for (const block of blocks) {
    usedX.add(block.x).add(block.x + 1);
    usedY.add(block.y).add(block.y + 1);
    levels = Math.max(levels, block.z + 1);
  }
  const x = axis(canvas.columns, size.width, backing.width_mm, usedX);
  const y = axis(canvas.rows, size.height, backing.height_mm, usedY);
  const z = [0, ...Array.from({ length: levels + 1 }, (_, i) => backing.thickness_mm + i * size.depth)];
  const cells = new Map<string, Cell>();
  for (let i = 0; i < x.planes.length - 1; i++) {
    for (let j = 0; j < y.planes.length - 1; j++) {
      const at: Index = [i, j, 0];
      cells.set(key(at), { at, material: 1 });
    }
  }
  const candidates = new Map<string, Index>();
  for (const block of blocks) {
    const i = x.indices.get(block.x)!;
    const j = y.indices.get(block.y)!;
    const k = block.z + 1;
    const at: Index = [i, j, k];
    const material = byColor ? labels.get(block.color.toUpperCase())! : 1;
    cells.set(key(at), { at, material });
    for (const [a, b, c] of OFFSETS) {
      const vertex: Index = [i + a, j + b, k + c];
      candidates.set(key(vertex), vertex);
    }
  }
  const model = regularize(cells, candidates, [x.planes, y.planes, z]);
  for (const coordinates of model.planes) {
    if (coordinates.some((hi, i) => i > 0 && hi <= coordinates[i - 1])) {
      throw new Error("Model dimensions are too close together to represent at this scale");
    }
  }
  const meshes: IndexedMesh[] = palette.map(() => ({ vertices: [], triangles: [], indices: new Map() }));
  for (const { at, material } of model.cells.values()) {
    const mesh = meshes[material - 1];
    for (const direction of [0, 1, 2]) {
      const u = (direction + 1) % 3;
      const v = (direction + 2) % 3;
      for (const side of [-1, 1]) {
        if (model.cells.get(key(step(at, direction, side)))?.material === material) continue;
        const a = step(at, direction, Number(side > 0));
        const b = step(a, u, 1);
        const c = step(b, v, 1);
        const d = step(a, v, 1);
        addFace(mesh, side > 0 ? [a, b, c, d] : [a, d, c, b], model.planes);
      }
    }
  }
  return meshes;
}
