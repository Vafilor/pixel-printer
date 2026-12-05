import { type Artwork } from "./artwork.js";

export interface CellPosition { x: number; y: number }
export interface Column extends CellPosition { layers: string[] }
export type LayerBlock = "needs-support" | "supports-layer-above";
type LayerEdit = { layers: string[] } | { blocked: LayerBlock };

export function brushBounds(at: CellPosition, size: number, canvas: Artwork["canvas"]) {
  const before = Math.floor((size - 1) / 2);
  const after = size - 1 - before;
  return {
    left: Math.max(0, at.x - before),
    right: Math.min(canvas.columns - 1, at.x + after),
    bottom: Math.max(0, at.y - before),
    top: Math.min(canvas.rows - 1, at.y + after),
  };
}

export function editLayer(layers: string[], index: number, swatch: string | null): LayerEdit {
  if (swatch === null) {
    if (index >= layers.length) return { layers };
    if (index < layers.length - 1) return { blocked: "supports-layer-above" };
    return { layers: layers.slice(0, index) };
  }
  if (index > layers.length) return { blocked: "needs-support" };
  const edited = layers.slice();
  edited[index] = swatch;
  return { layers: edited };
}
