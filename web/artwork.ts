export interface Swatch { id: string; color: string }
export interface Block { x: number; y: number; z: number; color: string; swatch_id?: string }
export interface Artwork {
  schema_version: 1;
  canvas: { columns: number; rows: number };
  block_mm: { width: number; height: number; depth: number };
  backing: { width_mm: number; height_mm: number; thickness_mm: number; color: string; swatch_id?: string };
  blocks: Block[];
  palette?: Swatch[];
}

export type ArtworkLayout = Pick<Artwork, "canvas" | "block_mm"> & {
  backing: Pick<Artwork["backing"], "width_mm" | "height_mm" | "thickness_mm">;
};

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function integer(value: unknown, name: string, minimum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${name} must be a ${minimum ? "positive" : "nonnegative"} safe integer`);
  }
  return value;
}

function dimension(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a finite positive number`);
  }
  return value;
}

function color(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length !== 7 || !/^#[0-9a-f]{6}$/i.test(value)) {
    throw new Error(`${name} must be an opaque #RRGGBB color`);
  }
  return value;
}

function swatchId(value: unknown, name: string): string {
  if (typeof value !== "string" || !value || /[^A-Za-z0-9._-]/.test(value)) {
    throw new Error(`${name} must be a nonempty ID using letters, digits, dots, underscores, or hyphens`);
  }
  return value;
}

function readPalette(value: unknown): Map<string, string> {
  if (!Array.isArray(value)) throw new Error("palette must be an array");
  const swatches = new Map<string, string>();
  value.forEach((value, index) => {
    const field = `palette[${index}]`;
    const entry = object(value, field);
    const id = swatchId(entry.id, `${field}.id`);
    if (swatches.has(id)) throw new Error(`${field}.id duplicates swatch ID ${id}`);
    swatches.set(id, color(entry.color, `${field}.color`).toUpperCase());
  });
  return swatches;
}

function validateSwatch(entry: Record<string, unknown>, name: string, palette: Map<string, string>): void {
  const hex = color(entry.color, `${name}.color`);
  if (!("swatch_id" in entry)) return;
  const id = swatchId(entry.swatch_id, `${name}.swatch_id`);
  const expected = palette.get(id);
  if (expected === undefined) throw new Error(`${name}.swatch_id refers to unknown swatch ${id}`);
  if (hex.toUpperCase() !== expected) throw new Error(`${name}.color must match swatch ${id} (${expected})`);
}

function exceeds(canvas: number, backing: number): boolean {
  return !Number.isFinite(canvas) || canvas - backing > backing * (2 * Number.EPSILON);
}

export function validate(value: unknown): Artwork {
  const artwork = object(value, "artwork");
  if (artwork.schema_version !== 1) throw new Error("schema_version must be 1");
  const palette = "palette" in artwork ? readPalette(artwork.palette) : new Map<string, string>();
  const canvas = object(artwork.canvas, "canvas");
  const columns = integer(canvas.columns, "canvas.columns", 1);
  const rows = integer(canvas.rows, "canvas.rows", 1);
  const size = object(artwork.block_mm, "block_mm");
  const width = dimension(size.width, "block_mm.width");
  const height = dimension(size.height, "block_mm.height");
  const depth = dimension(size.depth, "block_mm.depth");
  const backing = object(artwork.backing, "backing");
  const backingWidth = dimension(backing.width_mm, "backing.width_mm");
  const backingHeight = dimension(backing.height_mm, "backing.height_mm");
  const thickness = dimension(backing.thickness_mm, "backing.thickness_mm");
  validateSwatch(backing, "backing", palette);
  if (exceeds(columns * width, backingWidth)) {
    throw new Error("canvas width (canvas.columns × block_mm.width) exceeds backing.width_mm");
  }
  if (exceeds(rows * height, backingHeight)) {
    throw new Error("canvas height (canvas.rows × block_mm.height) exceeds backing.height_mm");
  }
  if (!Array.isArray(artwork.blocks)) throw new Error("blocks must be an array");

  const stacks = new Map<string, Set<number>>();
  artwork.blocks.forEach((value, index) => {
    let name = `blocks[${index}]`;
    const block = object(value, name);
    const x = integer(block.x, `${name}.x`, 0);
    const y = integer(block.y, `${name}.y`, 0);
    const z = integer(block.z, `${name}.z`, 0);
    name += ` (${x}, ${y}, ${z})`;
    validateSwatch(block, name, palette);
    if (x >= columns) throw new Error(`${name}.x must be less than canvas.columns (${columns})`);
    if (y >= rows) throw new Error(`${name}.y must be less than canvas.rows (${rows})`);
    const key = `${x}, ${y}`;
    let levels = stacks.get(key);
    if (!levels) stacks.set(key, levels = new Set());
    if (levels.has(z)) throw new Error(`${name} duplicates an occupied position`);
    if (!Number.isFinite(thickness + (z + 1) * depth)) {
      throw new Error(`${name}.z makes the model height non-finite`);
    }
    levels.add(z);
  });
  for (const [key, levels] of stacks) {
    const sorted = [...levels].sort((a, b) => a - b);
    const missing = sorted.findIndex((actual, expected) => actual !== expected);
    if (missing >= 0) throw new Error(`column (${key}) is missing a block at z=${missing}`);
  }
  return artwork as unknown as Artwork;
}

export function dimensions(artwork: Artwork) {
  const { canvas, block_mm: size } = artwork;
  const layers = artwork.blocks.reduce((max, block) => Math.max(max, block.z + 1), 0);
  return { width: canvas.columns * size.width, height: canvas.rows * size.height,
    relief: layers * size.depth };
}

export function colors(artwork: Artwork): string[] {
  const backing = artwork.backing.color.toUpperCase();
  const palette = new Set(artwork.blocks.map(block => block.color.toUpperCase()));
  palette.delete(backing);
  return [backing, ...[...palette].sort()];
}
