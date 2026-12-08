import { type ArtworkLayout } from "./artwork.js";
import { type CellPosition, type Column, brushBounds } from "./layers.js";

interface Point { x: number; y: number }
interface GridDisplay {
  swatches: ReadonlyMap<string, string>;
  backingColor: string;
  hover: CellPosition | null;
  selected: CellPosition | null;
  layer: number;
  brushSize: number;
}

export class GridView {
  private readonly context: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private scaleFactor = 1;
  private pan: Point = { x: 0, y: 0 };

  constructor(private canvas: HTMLCanvasElement, private redraw: () => void) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not start the 2D canvas");
    this.context = context;
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  private resize(): void {
    const bounds = this.canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    this.width = bounds.width;
    this.height = bounds.height;
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.redraw();
  }

  get zoom() { return this.scaleFactor; }

  fit(): void {
    this.scaleFactor = 1;
    this.pan = { x: 0, y: 0 };
    this.redraw();
  }

  translate(dx: number, dy: number): void {
    this.pan.x += dx;
    this.pan.y += dy;
    this.redraw();
  }

  zoomBy(factor: number, anchor?: Point): void {
    const next = Math.min(16, Math.max(0.3, this.scaleFactor * factor));
    if (anchor) {
      const { x, y } = this.center;
      const change = next / this.scaleFactor;
      this.pan = { x: anchor.x - x - (anchor.x - x - this.pan.x) * change,
        y: anchor.y - y - (anchor.y - y - this.pan.y) * change };
    }
    this.scaleFactor = next;
    this.redraw();
  }

  get center(): Point {
    return { x: this.width / 2 + (this.width < 520 ? 17 : 0), y: this.height / 2 - 12 };
  }

  point(event: MouseEvent): Point {
    const bounds = this.canvas.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  private model(artwork: ArtworkLayout) {
    const { canvas, block_mm: block, backing } = artwork;
    const baseScale = Math.min(
      Math.max(this.width - (this.width < 520 ? 95 : 146), 1) / backing.width_mm,
      Math.max(this.height - 98, 1) / backing.height_mm,
    );
    const scale = baseScale * this.scaleFactor;
    const plateWidth = backing.width_mm * scale;
    const plateHeight = backing.height_mm * scale;
    const { x, y } = this.center;
    const plateX = x + this.pan.x - plateWidth / 2;
    const plateY = y + this.pan.y - plateHeight / 2;
    const cellWidth = block.width * scale;
    const cellHeight = block.height * scale;
    const gridWidth = canvas.columns * cellWidth;
    const gridHeight = canvas.rows * cellHeight;
    return { plateX, plateY, plateWidth, plateHeight, cellWidth, cellHeight, gridWidth, gridHeight,
      gridX: plateX + (plateWidth - gridWidth) / 2,
      gridY: plateY + (plateHeight - gridHeight) / 2 };
  }

  position(artwork: ArtworkLayout, point: Point): CellPosition | null {
    if (point.x < 0 || point.y < 0 || point.x >= this.width || point.y >= this.height) return null;
    const view = this.model(artwork);
    const x = Math.floor((point.x - view.gridX) / view.cellWidth);
    const y = artwork.canvas.rows - 1 - Math.floor((point.y - view.gridY) / view.cellHeight);
    return x >= 0 && y >= 0 && x < artwork.canvas.columns && y < artwork.canvas.rows ? { x, y } : null;
  }

  draw(artwork: ArtworkLayout, columns: Iterable<Column>, display: GridDisplay): void {
    const { swatches, backingColor, hover, selected, layer, brushSize } = display;
    const context = this.context;
    const { plateX, plateY, plateWidth, plateHeight, cellWidth, cellHeight, gridWidth, gridHeight,
      gridX, gridY } = this.model(artwork);
    context.clearRect(0, 0, this.width, this.height);
    if (!Number.isFinite(gridWidth + gridHeight)) return;
    const rect = ({ x, y }: CellPosition): [number, number, number, number] =>
      [gridX + x * cellWidth, gridY + (artwork.canvas.rows - 1 - y) * cellHeight,
        cellWidth, cellHeight];

    context.fillStyle = backingColor;
    context.save();
    context.shadowBlur = 32;
    context.shadowColor = "#0009";
    context.shadowOffsetY = 8;
    context.fillRect(plateX, plateY, plateWidth, plateHeight);
    context.restore();
    context.strokeStyle = "#657168";
    context.strokeRect(plateX, plateY, plateWidth, plateHeight);

    for (const column of columns) {
      const id = column.layers[layer];
      if (id !== undefined) context.fillStyle = swatches.get(id)!;
      else if (layer === column.layers.length) context.fillStyle = "#8dbbac48";
      else continue;
      context.fillRect(...rect(column));
    }
    if (Math.min(cellWidth, cellHeight) >= 4) {
      context.beginPath();
      const minX = Math.max(0, Math.ceil(-gridX / cellWidth));
      const maxX = Math.min(artwork.canvas.columns, Math.floor((this.width - gridX) / cellWidth));
      const minY = Math.max(0, Math.ceil(-gridY / cellHeight));
      const maxY = Math.min(artwork.canvas.rows, Math.floor((this.height - gridY) / cellHeight));
      for (let i = minX; i <= maxX; i++) {
        const x = gridX + i * cellWidth;
        context.moveTo(x, gridY);
        context.lineTo(x, gridY + gridHeight);
      }
      for (let i = minY; i <= maxY; i++) {
        const y = gridY + i * cellHeight;
        context.moveTo(gridX, y);
        context.lineTo(gridX + gridWidth, y);
      }
      context.strokeStyle = "#a9bdbb26";
      context.lineWidth = 0.7;
      context.stroke();
    }
    context.lineWidth = 1;
    context.strokeStyle = "#9eb7ae55";
    context.strokeRect(gridX, gridY, gridWidth, gridHeight);
    if (selected) {
      context.strokeStyle = "#9de0ba";
      context.lineWidth = 2;
      context.strokeRect(...rect(selected));
    }
    if (hover) {
      const { left, right, bottom, top } = brushBounds(hover, brushSize, artwork.canvas);
      const [x, y] = rect({ x: left, y: top });
      const width = (right - left + 1) * cellWidth;
      const height = (top - bottom + 1) * cellHeight;
      context.fillStyle = "#ffffff27";
      context.fillRect(x, y, width, height);
      context.strokeStyle = "#ffffffaa";
      context.lineWidth = 1;
      context.strokeRect(x, y, width, height);
    }
  }
}
