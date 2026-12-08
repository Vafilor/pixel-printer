import { type Artwork, type ArtworkLayout, type Block, colors, validate } from "./artwork.js";
import { type CellPosition, type Column, type LayerBlock, brushBounds, editLayer } from "./layers.js";

const defaultPalette = ["#202020", "#2B6555", "#79C49B", "#B7E3CA", "#F1D7A8"];
const defaultPaintColor = "#79C49B";
const cellKey = ({ x, y }: CellPosition) => `${x},${y}`;

type ColumnChange = { at: CellPosition; before: string[]; after: string[] };
type BrushStroke = {
  changes: ColumnChange[];
  visited: Set<string>;
  level: number;
  swatch: string | null;
  size: number;
  last: CellPosition | null;
  blocked?: LayerBlock;
};
type PrintSettings = { layout: ArtworkLayout; color: string };
type HistoryEntry =
  | { changes: ColumnChange[] }
  | { swatch: { id: string; before: string; after: string } }
  | { settings: { before: PrintSettings; after: PrintSettings } };

export class EditorDocument {
  readonly backingSwatch: string;
  private readonly columns = new Map<string, Column>();
  private readonly colors = new Map<string, string>();
  private readonly removedSwatches = new Set<string>();
  private readonly past: HistoryEntry[] = [];
  private readonly future: HistoryEntry[] = [];
  private nextSwatchNumber = 0;
  private paletteChanged = false;
  private activeSwatch: string;
  private stroke: BrushStroke | null = null;
  private currentLayout: ArtworkLayout;

  constructor(private readonly original: Artwork) {
    this.currentLayout = { canvas: original.canvas, block_mm: original.block_mm, backing: original.backing };
    const byHex = new Map<string, string>();
    for (const { id, color } of original.palette ?? []) {
      this.colors.set(id, color);
      const hex = color.toUpperCase();
      if (!byHex.has(hex)) byHex.set(hex, id);
    }
    const swatchFor = (color: string) => {
      const hex = color.toUpperCase();
      const existing = byHex.get(hex);
      if (existing !== undefined) return existing;
      const id = this.createSwatch(color);
      byHex.set(hex, id);
      return id;
    };
    this.backingSwatch = original.backing.swatch_id ?? swatchFor(original.backing.color);
    if (!original.palette) for (const preset of defaultPalette) swatchFor(preset);
    for (const block of original.blocks) {
      const key = cellKey(block);
      let column = this.columns.get(key);
      if (!column) {
        column = { x: block.x, y: block.y, layers: [] };
        this.columns.set(key, column);
      }
      column.layers[block.z] = block.swatch_id ?? swatchFor(block.color);
    }
    const designColors = colors(original);
    const preferred = designColors.includes(defaultPaintColor) ? defaultPaintColor : (designColors[1] ?? defaultPaintColor);
    this.activeSwatch = byHex.get(preferred) ?? this.backingSwatch;
  }

  get stacks(): Iterable<Column> { return this.columns.values(); }
  get layout(): ArtworkLayout { return this.currentLayout; }
  get swatches(): ReadonlyMap<string, string> { return this.colors; }
  get selectedSwatch(): string { return this.activeSwatch; }
  get strokeSize(): number | undefined { return this.stroke?.size; }
  get canUndo(): boolean { return !this.stroke && this.past.length > 0; }
  get canRedo(): boolean { return !this.stroke && this.future.length > 0; }
  get modified(): boolean {
    return this.paletteChanged || Boolean(this.stroke?.changes.length || this.past.length);
  }
  get layerCount(): number {
    let count = 0;
    for (const { layers } of this.stacks) count = Math.max(count, layers.length);
    return count;
  }

  layersAt(at: CellPosition): readonly string[] {
    return this.columns.get(cellKey(at))?.layers ?? [];
  }

  swatchAt(at: CellPosition, level: number): string | undefined {
    return this.layersAt(at)[level];
  }

  colorOf(id: string): string {
    return this.colors.get(id)!;
  }

  palette(): { ids: string[]; used: ReadonlySet<string> } {
    const used = new Set([this.backingSwatch]);
    for (const { layers } of this.stacks) {
      for (const id of layers) used.add(id);
    }
    return { ids: this.visibleSwatches(used), used };
  }

  selectSwatch(id: string): void {
    if (this.colors.has(id) && (!this.removedSwatches.has(id) || this.palette().used.has(id))) {
      this.activeSwatch = id;
    }
  }

  addSwatch(): boolean {
    if (this.stroke) return false;
    this.activeSwatch = this.createSwatch("#000000");
    this.paletteChanged = true;
    return true;
  }

  removeSelectedSwatch(): string | undefined {
    if (this.stroke) return;
    const id = this.activeSwatch;
    const { ids, used } = this.palette();
    if (used.has(id)) return;
    // History can bring pixels back after their swatch has been removed.
    this.removedSwatches.add(id);
    this.paletteChanged = true;
    const index = ids.indexOf(id);
    this.activeSwatch = ids[index + 1] ?? ids[index - 1];
    return id;
  }

  editSelectedColor(value: string): boolean {
    const id = this.activeSwatch;
    const before = this.colorOf(id);
    const after = value.toUpperCase();
    if (this.stroke || before.toUpperCase() === after) return false;
    this.colors.set(id, after);
    this.record({ swatch: { id, before, after } });
    return true;
  }

  editPrintSettings(layout: ArtworkLayout, value: string): boolean {
    if (this.stroke) return false;
    const current = this.currentLayout;
    const { canvas, block_mm, backing } = layout;
    const currentColor = this.colorOf(this.backingSwatch);
    const color = value.toUpperCase() === currentColor.toUpperCase() ? currentColor : value.toUpperCase();
    if (canvas.columns === current.canvas.columns && canvas.rows === current.canvas.rows
      && block_mm.width === current.block_mm.width && block_mm.height === current.block_mm.height
      && block_mm.depth === current.block_mm.depth && backing.width_mm === current.backing.width_mm
      && backing.height_mm === current.backing.height_mm && backing.thickness_mm === current.backing.thickness_mm
      && color === currentColor) return false;

    for (const { x, y } of this.stacks) {
      if (x >= canvas.columns || y >= canvas.rows) {
        throw new Error(`The grid would cut off a painted pixel at X ${x}, Y ${y}. Increase the grid size.`);
      }
    }
    const { width_mm, height_mm, thickness_mm } = backing;
    // Check the new dimensions and color before changing the linked swatch.
    validate({ ...this.snapshot(), canvas, block_mm, backing: { width_mm, height_mm, thickness_mm, color } });
    this.currentLayout = {
      canvas: { ...canvas },
      block_mm: { ...block_mm },
      backing: { width_mm, height_mm, thickness_mm },
    };
    this.colors.set(this.backingSwatch, color);
    this.record({ settings: { before: { layout: current, color: currentColor }, after: { layout: this.layout, color } } });
    return true;
  }

  recolorLayer(at: CellPosition, index: number): boolean {
    return this.editColumn(at, this.layersAt(at).map((id, i) => i === index ? this.activeSwatch : id));
  }

  removeLayer(at: CellPosition, index: number): boolean {
    return this.editColumn(at, this.layersAt(at).filter((_, i) => i !== index));
  }

  startStroke(level: number, size: number, erase: boolean): boolean {
    if (this.stroke) return false;
    this.stroke = {
      changes: [], visited: new Set(), level, size,
      swatch: erase ? null : this.activeSwatch, last: null,
    };
    return true;
  }

  extendStroke(at: CellPosition | null): void {
    const stroke = this.stroke;
    if (!stroke) return;
    const from = stroke.last;
    stroke.last = at;
    if (!at) return;

    // Interpolate pointer samples so a fast drag paints a continuous stroke.
    let { x, y } = from ?? at;
    const dx = Math.abs(at.x - x);
    const dy = -Math.abs(at.y - y);
    const sx = x < at.x ? 1 : -1;
    const sy = y < at.y ? 1 : -1;
    let error = dx + dy;
    while (true) {
      this.stamp(stroke, { x, y });
      if (x === at.x && y === at.y) break;
      const doubled = 2 * error;
      if (doubled >= dy) { error += dy; x += sx; }
      if (doubled <= dx) { error += dx; y += sy; }
    }
  }

  finishStroke(): { changed: boolean; blocked?: LayerBlock } {
    const stroke = this.stroke;
    this.stroke = null;
    if (!stroke) return { changed: false };
    const changed = stroke.changes.length > 0;
    if (changed) this.record({ changes: stroke.changes });
    return { changed, blocked: stroke.blocked };
  }

  undo(): boolean {
    if (!this.canUndo) return false;
    const edit = this.past.pop()!;
    this.apply(edit, "before");
    this.future.push(edit);
    return true;
  }

  redo(): boolean {
    if (!this.canRedo) return false;
    const edit = this.future.pop()!;
    this.apply(edit, "after");
    this.past.push(edit);
    return true;
  }

  snapshot(): Artwork {
    if (!this.modified) return this.original;
    const blocks: Block[] = [];
    for (const { x, y, layers } of this.stacks) {
      layers.forEach((id, z) => blocks.push({ x, y, z, color: this.colorOf(id), swatch_id: id }));
    }
    const palette = this.palette().ids.map(id => ({ id, color: this.colorOf(id) }));
    const { canvas, block_mm, backing } = this.layout;
    return {
      ...this.original,
      canvas: { ...this.original.canvas, ...canvas },
      block_mm: { ...this.original.block_mm, ...block_mm },
      backing: { ...this.original.backing, ...backing, color: this.colorOf(this.backingSwatch), swatch_id: this.backingSwatch },
      blocks,
      palette,
    };
  }

  private createSwatch(color: string): string {
    let id: string;
    do {
      id = `swatch-${++this.nextSwatchNumber}`;
    } while (this.colors.has(id));
    this.colors.set(id, color);
    return id;
  }

  private visibleSwatches(used: ReadonlySet<string>): string[] {
    const ids = [...this.colors.keys()].filter(id =>
      id !== this.backingSwatch && (!this.removedSwatches.has(id) || used.has(id)));
    return [this.backingSwatch, ...ids];
  }

  private writeColumn(at: CellPosition, layers: string[]): void {
    if (layers.length) this.columns.set(cellKey(at), { ...at, layers });
    else this.columns.delete(cellKey(at));
  }

  private changeColumn(at: CellPosition, before: string[], after: string[]): ColumnChange | undefined {
    if (before.length === after.length && before.every((id, i) => id === after[i])) return;
    this.writeColumn(at, after);
    return { at, before, after };
  }

  private editColumn(at: CellPosition, layers: string[]): boolean {
    if (this.stroke) return false;
    const change = this.changeColumn(at, this.columns.get(cellKey(at))?.layers ?? [], layers);
    if (!change) return false;
    this.record({ changes: [change] });
    return true;
  }

  private stamp(stroke: BrushStroke, at: CellPosition): void {
    const { left, right, bottom, top } = brushBounds(at, stroke.size, this.layout.canvas);
    for (let y = bottom; y <= top; y++) {
      for (let x = left; x <= right; x++) {
        const cell = { x, y };
        const key = cellKey(cell);
        if (stroke.visited.has(key)) continue;
        stroke.visited.add(key);
        const before = this.columns.get(key)?.layers ?? [];
        const result = editLayer(before, stroke.level, stroke.swatch);
        if ("blocked" in result) {
          stroke.blocked = result.blocked;
          continue;
        }
        const change = this.changeColumn(cell, before, result.layers);
        if (change) stroke.changes.push(change);
      }
    }
  }

  private record(edit: HistoryEntry): void {
    this.past.push(edit);
    this.future.length = 0;
    this.keepSelectionVisible();
  }

  private apply(edit: HistoryEntry, state: "before" | "after"): void {
    if ("changes" in edit) {
      for (const change of edit.changes) this.writeColumn(change.at, change[state]);
    } else if ("swatch" in edit) {
      this.colors.set(edit.swatch.id, edit.swatch[state]);
    } else {
      const { layout, color } = edit.settings[state];
      this.currentLayout = layout;
      this.colors.set(this.backingSwatch, color);
    }
    this.keepSelectionVisible();
  }

  private keepSelectionVisible(): void {
    if (this.removedSwatches.has(this.activeSwatch) && !this.palette().used.has(this.activeSwatch)) {
      this.activeSwatch = this.backingSwatch;
    }
  }
}
