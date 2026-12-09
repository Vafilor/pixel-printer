import { type Artwork, type ArtworkLayout, validate } from "./artwork.js";
import { GridView } from "./canvas.js";
import { EditorDocument } from "./editor-document.js";
import { type Template, bambu3mf, binaryStl, read3mfArtwork, readTemplate } from "./export.js";
import { type CellPosition } from "./layers.js";
import { type PreviewAngle, type ReliefPreview } from "./preview.js";

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing editor element ${id}`);
  return node as T;
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const initial: Artwork = {
  schema_version: 1,
  canvas: { columns: 42, rows: 49 },
  block_mm: { width: 1.35, height: 1.50, depth: 0.40 },
  backing: { width_mm: 63, height_mm: 82, thickness_mm: 1.60, color: "#202020" },
  blocks: [],
};
type Tool = "paint" | "erase" | "pick" | "inspect" | "pan";
type NamedTemplate = { name: string; settings: Template };

let design = new EditorDocument(initial);
let name = "Moonrise";
let generation = 0;
let activeTool: Tool = "paint";
let activeLayer = 0;
let layerCount = 0;
let selected: CellPosition | null = null;
let hover: CellPosition | null = null;
let spaceDown = false;
let importRequest = 0;
let template: NamedTemplate | null = null;
let templateCandidate: NamedTemplate | null = null;
let templateRequest = 0;
let exportAfterTemplate = false;
let previewVisible = false;
let preview: ReliefPreview | undefined;
let previewDirty = true;
let previewGeneration = -1;
const duplicateLabels = new Map<string, string>();

let brushPointer: number | null = null;
let drag: { id: number; x: number; y: number } | null = null;
let colorPick: { id: number; swatch: string | undefined } | null = null;

const canvas = element<HTMLCanvasElement>("artwork");
const view = new GridView(canvas, draw);
const brushSizeInput = element<HTMLInputElement>("brush-size");
brushSizeInput.max = String(Number.MAX_SAFE_INTEGER);
const palette = element("palette");
const addSwatch = element("add-swatch");
const removeColor = element<HTMLButtonElement>("remove-color");
const colorDialog = element<HTMLDialogElement>("edit-color-dialog");
const editColorPicker = element<HTMLInputElement>("edit-color-picker");
const editColorHex = element<HTMLInputElement>("edit-color-hex");
const settingsDialog = element<HTMLDialogElement>("settings-dialog");
const settingsForm = element<HTMLFormElement>("settings-form");
let editingSettings = false;
let newReliefFields = new FormData(settingsForm);
const templateDialog = element<HTMLDialogElement>("template-dialog");
const artworkFile = element<HTMLInputElement>("artwork-file");
const templateFile = element<HTMLInputElement>("template-file");
const renameButton = element<HTMLButtonElement>("rename-document");
const nameInput = element<HTMLInputElement>("document-name-input");
const notice = element("notice");
let noticeTimeout: number | undefined;

const number = (value: number) => value !== 0 && (Math.abs(value) < 0.0001 || Math.abs(value) >= 1e8)
  ? value.toExponential(3) : value.toLocaleString("en-US", { maximumFractionDigits: 4 });
const millimeters = (...values: number[]) => `${values.map(number).join(" × ")} mm`;
function brushSize(): number {
  const value = brushSizeInput.valueAsNumber;
  return Number.isFinite(value) ? Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(value))) : 1;
}

function showNotice(text: string, error = false): void {
  window.clearTimeout(noticeTimeout);
  notice.textContent = text;
  notice.classList.toggle("error", error);
  notice.hidden = false;
  noticeTimeout = window.setTimeout(() => { notice.hidden = true; }, error ? 9500 : 3300);
}

function draw(): void {
  if (previewVisible) return;
  view.draw(design.layout, design.stacks, {
    swatches: design.swatches, backingColor: design.colorOf(design.backingSwatch), selected,
    hover: activeTool === "pan" || drag ? null : hover,
    layer: activeLayer,
    brushSize: activeTool === "paint" || activeTool === "erase" ? (design.strokeSize ?? brushSize()) : 1,
  });
  element("zoom-level").textContent = `${Math.round(view.zoom * 100)}%`;
  element("coordinates").textContent = hover ? `X ${hover.x} · Y ${hover.y}` : "X — · Y —";
}
function updateMeasurements(): void {
  layerCount = design.layerCount;
  const { canvas, block_mm, backing } = design.layout;
  activeLayer = Math.min(activeLayer, layerCount);
  const fitsGrid = (at: CellPosition) => at.x < canvas.columns && at.y < canvas.rows;
  if (selected && !fitsGrid(selected)) selected = null;
  if (hover && !fitsGrid(hover)) hover = null;
  element("document-grid").textContent = `${canvas.columns} × ${canvas.rows} pixels`;
  element("artwork-size").textContent = millimeters(canvas.columns * block_mm.width, canvas.rows * block_mm.height);
  element("pixel-size").textContent = millimeters(block_mm.width, block_mm.height, block_mm.depth);
  element("backing-size").textContent = millimeters(backing.width_mm, backing.height_mm, backing.thickness_mm);
  element("relief-size").textContent = millimeters(layerCount * block_mm.depth);
}
function updateBrush(normalize = false): void {
  const size = brushSize();
  if (normalize) brushSizeInput.value = String(size);
  element<HTMLButtonElement>("brush-size-down").disabled = size <= 1;
  element<HTMLButtonElement>("brush-size-up").disabled = size >= Number.MAX_SAFE_INTEGER;
}

function updateLayerControls(): void {
  element<HTMLButtonElement>("layer-down").disabled = activeLayer === 0;
  element<HTMLButtonElement>("layer-up").disabled = activeLayer >= layerCount;
  const layerName = `Layer ${activeLayer + 1}`;
  const depth = design.layout.block_mm.depth;
  const layerDepth = `${number(activeLayer * depth)}–${number((activeLayer + 1) * depth)} mm above backing`;
  const status = element("active-layer");
  if (status.textContent !== layerName) status.textContent = layerName;
  element("layer-support").hidden = activeLayer === 0;
  element("canvas-detail").textContent = previewVisible ? "Drag to rotate · Scroll or pinch to zoom" : layerDepth;
  canvas.setAttribute("aria-label", `Artwork grid, ${layerName}. Use the arrow keys to select a cell and Enter to apply the selected tool.`);
}

function moveLayer(step: number): void {
  activeLayer = Math.max(0, Math.min(activeLayer + step, layerCount));
  updateLayerControls();
  renderStack();
  draw();
}

function renderPalette(): void {
  const existing = [...palette.querySelectorAll<HTMLButtonElement>(".swatch")];
  const { ids: visible, used } = design.palette();
  if (existing.length !== visible.length || existing.some((button, i) => button.value !== visible[i])) {
    for (const button of existing) button.remove();
    addSwatch.before(...visible.map(id => {
      const button = document.createElement("button");
      button.className = "swatch";
      button.value = id;
      button.addEventListener("click", () => selectPaintSwatch(id));
      return button;
    }));
  }
  const totals = new Map<string, number>();
  for (const id of visible) {
    const hex = design.colorOf(id).toUpperCase();
    totals.set(hex, (totals.get(hex) ?? 0) + 1);
  }
  const counts = new Map<string, number>();
  duplicateLabels.clear();
  let selectedSuffix = "";
  for (const button of palette.querySelectorAll<HTMLButtonElement>(".swatch")) {
    const hex = design.colorOf(button.value).toUpperCase();
    const index = (counts.get(hex) ?? 0) + 1;
    counts.set(hex, index);
    const total = totals.get(hex)!;
    const suffix = total > 1 ? `Swatch ${index} of ${total}` : "";
    if (suffix) {
      duplicateLabels.set(button.value, suffix);
      button.dataset.rank = String(index);
    } else {
      delete button.dataset.rank;
    }
    button.title = suffix ? `Paint with ${hex}, ${suffix}` : `Paint with ${hex}`;
    button.setAttribute("aria-label", button.title);
    button.style.setProperty("--swatch", hex);
    const selected = button.value === design.selectedSwatch;
    button.setAttribute("aria-pressed", String(selected));
    if (selected && suffix) selectedSuffix = ` · ${suffix}`;
  }
  const hex = design.colorOf(design.selectedSwatch).toUpperCase();
  element("color-chip").style.setProperty("--swatch", hex);
  element("color-label").textContent = hex;
  removeColor.disabled = used.has(design.selectedSwatch);
  const usage = design.selectedSwatch === design.backingSwatch
    ? "Backing color"
    : removeColor.disabled ? "Used in artwork" : "Unused color";
  element("color-usage").textContent = usage + selectedSuffix;
}

function selectPaintSwatch(id: string): void {
  design.selectSwatch(id);
  renderPalette();
}

function removeSelectedColor(): void {
  const removed = design.removeSelectedSwatch();
  if (removed === undefined) return;
  renderPalette();
  renderStack();
  palette.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
  showNotice(`Removed a ${design.colorOf(removed).toUpperCase()} swatch from the palette.`);
}

function renderStack(): void {
  element("stack-empty").hidden = Boolean(selected);
  element("stack-controls").hidden = !selected;
  if (!selected) return;
  const at = selected;
  const layers = design.layersAt(at);
  element("stack-coordinate").textContent = `X ${at.x} · Y ${at.y} · ${millimeters(layers.length * design.layout.block_mm.depth)} relief`;
  const rows = layers.map((id, index) => {
    const color = design.colorOf(id).toUpperCase();
    const duplicate = duplicateLabels.get(id);
    const labelColor = duplicate ? `${color} · ${duplicate}` : color;
    const item = document.createElement("li");
    item.setAttribute("aria-label", `Layer ${index + 1}, ${labelColor}`);
    if (index === activeLayer) item.setAttribute("aria-current", "true");
    const swatch = document.createElement("i");
    swatch.className = "stack-swatch";
    swatch.style.setProperty("--swatch", color);
    swatch.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = `${index + 1} · ${labelColor}`;
    const recolor = document.createElement("button");
    recolor.className = "button";
    recolor.textContent = "Recolor";
    recolor.title = `Recolor layer ${index + 1} with the active paint color`;
    recolor.addEventListener("click", () => {
      if (design.recolorLayer(at, index)) refresh();
    });
    const remove = document.createElement("button");
    remove.className = "square";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove layer ${index + 1}`);
    remove.addEventListener("click", () => {
      if (design.removeLayer(at, index)) refresh();
    });
    item.append(swatch, label, recolor, remove);
    return item;
  }).reverse();
  element("stack").replaceChildren(...rows);
}

function updateHistoryControls(): void {
  element<HTMLButtonElement>("undo").disabled = !design.canUndo;
  element<HTMLButtonElement>("redo").disabled = !design.canRedo;
}

function refresh(): void {
  updateHistoryControls();
  renderPalette();
  updateMeasurements();
  updateLayerControls();
  renderStack();
  updateBrush();
  draw();
  previewDirty = true;
  updatePreview();
}

function previewStatus(text: string): void {
  const status = element("preview-status");
  status.textContent = text;
  status.hidden = !text;
  element("preview-controls").hidden = Boolean(text);
}

function updatePreview(): void {
  if (!previewVisible || !preview || !previewDirty) return;
  try {
    preview.setArtwork(validate(design.snapshot()), previewGeneration !== generation);
    previewGeneration = generation;
    previewDirty = false;
    previewStatus("");
  } catch (error) {
    previewStatus(message(error));
  }
}

async function showPreview(show: boolean): Promise<void> {
  if (previewVisible === show) return;
  previewVisible = show;
  element("edit-view").setAttribute("aria-pressed", String(!show));
  element("preview-view").setAttribute("aria-pressed", String(show));
  for (const id of ["stage", "layer-navigation", "coordinates", "brush-panel", "stack-panel"]) {
    element(id).hidden = show;
  }
  element("preview-stage").hidden = !show;
  updateLayerControls();
  if (!show) {
    draw();
    return;
  }
  try {
    if (!preview) {
      previewStatus("Loading 3D preview…");
      const { ReliefPreview } = await import("./preview.js");
      if (!previewVisible) return;
      preview ??= new ReliefPreview(element<HTMLCanvasElement>("preview-canvas"));
    }
    updatePreview();
  } catch (error) {
    if (previewVisible) previewStatus(message(error));
  }
}

function showDocumentName(): void {
  element("document-name").textContent = name;
  renameButton.setAttribute("aria-label", `Rename ${name}`);
}

function finishRename(save: boolean, restoreFocus = false): void {
  if (nameInput.hidden) return;
  if (save) name = nameInput.value.trim() || name;
  nameInput.hidden = true;
  renameButton.hidden = false;
  showDocumentName();
  if (restoreFocus) renameButton.focus({ preventScroll: true });
}

function replaceDocument(next: Artwork, title: string): void {
  finishRename(false);
  if (colorDialog.open) colorDialog.close();
  if (settingsDialog.open && editingSettings) settingsDialog.close();
  generation += 1;
  design = new EditorDocument(next);
  name = title;
  selected = hover = null;
  brushPointer = drag = colorPick = null;
  activeLayer = 0;
  brushSizeInput.value = "1";
  showDocumentName();
  setTool("paint");
  view.fit();
  refresh();
}

function undo(): void {
  if (design.undo()) refresh();
}

function redo(): void {
  if (design.redo()) refresh();
}

function finishBrushStroke(): void {
  const { changed, blocked } = design.finishStroke();
  if (changed) refresh();
  else updateHistoryControls();
  if (blocked === "needs-support") {
    showNotice("Paint the layer below first at unsupported spots.", true);
  } else if (blocked === "supports-layer-above") {
    showNotice("Erase the pixels above any blocked spots first.", true);
  }
}

function setTool(tool: Tool): void {
  activeTool = tool;
  for (const button of document.querySelectorAll<HTMLButtonElement>(".tool")) {
    button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
  }
  canvas.dataset.pan = tool === "pan" || spaceDown ? "ready" : "";
  draw();
}

function sampleColor(at: CellPosition | null): string | undefined {
  const id = at ? design.swatchAt(at, activeLayer) : undefined;
  if (id !== undefined && id !== design.selectedSwatch) selectPaintSwatch(id);
  return id;
}

function announceColorPick(id: string | undefined): void {
  if (id === undefined) {
    showNotice(`No pixel on Layer ${activeLayer + 1} at this spot.`);
    return;
  }
  const duplicate = duplicateLabels.get(id);
  const color = design.colorOf(id).toUpperCase();
  showNotice(duplicate ? `Picked ${color} · ${duplicate}` : `Picked ${color}`);
}

function useCellTool(at: CellPosition): boolean {
  if (activeTool === "inspect") {
    selected = at;
    renderStack();
    draw();
    return true;
  }
  if (activeTool !== "pick") return false;

  const id = sampleColor(at);
  if (id === undefined) draw();
  else setTool("paint");
  announceColorPick(id);
  return true;
}

canvas.addEventListener("pointerdown", event => {
  if (!event.isPrimary || (event.button !== 0 && event.button !== 1) || brushPointer !== null || drag || colorPick) return;
  const point = view.point(event);
  if (spaceDown || activeTool === "pan" || event.button === 1) {
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, ...point };
    canvas.dataset.pan = "active";
    return;
  }
  canvas.focus({ preventScroll: true });
  const at = view.position(design.layout, point);
  hover = at;
  if (activeTool === "pick") {
    canvas.setPointerCapture(event.pointerId);
    colorPick = { id: event.pointerId, swatch: sampleColor(at) };
    draw();
    return;
  }
  if (!at) return;
  if (useCellTool(at)) return;
  canvas.setPointerCapture(event.pointerId);
  design.startStroke(activeLayer, brushSize(), activeTool === "erase");
  brushPointer = event.pointerId;
  design.extendStroke(at);
  updateHistoryControls();
  draw();
});
canvas.addEventListener("pointermove", event => {
  if (!event.isPrimary) return;
  const point = view.point(event);
  if (drag?.id === event.pointerId) {
    view.translate(point.x - drag.x, point.y - drag.y);
    drag = { id: drag.id, ...point };
    return;
  }
  const at = view.position(design.layout, point);
  hover = at;
  if (colorPick?.id === event.pointerId) {
    colorPick.swatch = sampleColor(at) ?? colorPick.swatch;
  } else if (brushPointer === event.pointerId) {
    design.extendStroke(at);
  }
  draw();
});
function endPointer(event: PointerEvent): void {
  if (colorPick?.id === event.pointerId) {
    const { swatch } = colorPick;
    colorPick = null;
    if (event.type === "pointerup") {
      hover = view.position(design.layout, view.point(event));
      const id = sampleColor(hover) ?? swatch;
      if (activeTool === "pick") setTool("paint");
      announceColorPick(id);
    }
    return;
  }
  if (brushPointer === event.pointerId) {
    brushPointer = null;
    finishBrushStroke();
  }
  if (drag?.id === event.pointerId) {
    drag = null;
    canvas.dataset.pan = spaceDown || activeTool === "pan" ? "ready" : "";
  }
}
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);
canvas.addEventListener("lostpointercapture", endPointer);
canvas.addEventListener("pointerleave", () => { hover = null; draw(); });
canvas.addEventListener("wheel", event => {
  event.preventDefault();
  view.zoomBy(Math.exp(-Math.max(-110, Math.min(110, event.deltaY)) * 0.003), view.point(event));
}, { passive: false });

canvas.addEventListener("keydown", event => {
  const deltas: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0],
    ArrowUp: [0, 1], ArrowDown: [0, -1] };
  const delta = deltas[event.key];
  if (delta) {
    event.preventDefault();
    if (activeTool === "pan" || spaceDown) {
      view.translate(-delta[0] * 25, delta[1] * 25);
      return;
    }
    const at = hover ?? selected ?? { x: 0, y: 0 };
    const { columns, rows } = design.layout.canvas;
    hover = { x: Math.min(columns - 1, Math.max(0, at.x + delta[0])),
      y: Math.min(rows - 1, Math.max(0, at.y + delta[1])) };
    draw();
  }
  if (event.key === "Enter" && activeTool !== "pan" && brushPointer === null && !colorPick) {
    event.preventDefault();
    const at = hover ?? selected ?? { x: 0, y: 0 };
    hover = at;
    if (useCellTool(at)) return;
    design.startStroke(activeLayer, brushSize(), activeTool === "erase");
    design.extendStroke(at);
    finishBrushStroke();
  }
});

for (const button of document.querySelectorAll<HTMLButtonElement>(".tool")) {
  button.addEventListener("click", () => setTool(button.dataset.tool as Tool));
}

document.addEventListener("keydown", event => {
  if (event.target instanceof HTMLInputElement || settingsDialog.open || templateDialog.open || colorDialog.open) return;
  const key = event.key.toLowerCase();
  if (key === "z" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
  } else if (key === "y" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    redo();
  } else if (!previewVisible && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (key === " " && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      spaceDown = true;
      if (!drag) canvas.dataset.pan = "ready";
    } else if (key === "p") setTool("paint");
    else if (key === "e") setTool("erase");
    else if (key === "c") setTool("pick");
    else if (key === "i") setTool("inspect");
    else if (key === "[" || key === "]") {
      event.preventDefault();
      moveLayer(key === "[" ? -1 : 1);
    }
  }
});
function stopSpace(): void {
  spaceDown = false;
  if (!drag) canvas.dataset.pan = activeTool === "pan" ? "ready" : "";
}
document.addEventListener("keyup", event => { if (event.key === " ") stopSpace(); });
window.addEventListener("blur", stopSpace);

renameButton.addEventListener("click", () => {
  nameInput.value = name;
  renameButton.hidden = true;
  nameInput.hidden = false;
  nameInput.focus({ preventScroll: true });
  nameInput.select();
});
nameInput.addEventListener("blur", () => finishRename(true));
nameInput.addEventListener("keydown", event => {
  if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
  event.preventDefault();
  finishRename(event.key === "Enter", true);
});

element("undo").addEventListener("click", undo);
element("redo").addEventListener("click", redo);
element("edit-view").addEventListener("click", () => { void showPreview(false); });
element("preview-view").addEventListener("click", () => { void showPreview(true); });
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-preview-angle]")) {
  button.addEventListener("click", () => preview?.lookFrom(button.dataset.previewAngle as PreviewAngle));
}
element("preview-zoom-in").addEventListener("click", () => preview?.zoomBy(1.25));
element("preview-zoom-out").addEventListener("click", () => preview?.zoomBy(0.8));
element("layer-down").addEventListener("click", () => moveLayer(-1));
element("layer-up").addEventListener("click", () => moveLayer(1));
element("zoom-in").addEventListener("click", () => view.zoomBy(1.25));
element("zoom-out").addEventListener("click", () => view.zoomBy(0.8));
element("fit").addEventListener("click", () => view.fit());
for (const [id, step] of [["brush-size-down", -1], ["brush-size-up", 1]] as const) {
  element(id).addEventListener("click", () => {
    brushSizeInput.value = String(brushSize() + step);
    updateBrush(true);
    draw();
  });
}
brushSizeInput.addEventListener("input", () => { updateBrush(); draw(); });
for (const event of ["change", "blur"]) {
  brushSizeInput.addEventListener(event, () => { updateBrush(true); draw(); });
}
addSwatch.addEventListener("click", () => {
  if (!design.addSwatch()) return;
  renderPalette();
  renderStack();
});
removeColor.addEventListener("click", removeSelectedColor);
element("edit-color").addEventListener("click", () => {
  const color = design.colorOf(design.selectedSwatch);
  editColorHex.value = color.toUpperCase();
  editColorPicker.value = color.toLowerCase();
  const scope = element("edit-color-scope");
  scope.hidden = !design.palette().used.has(design.selectedSwatch);
  scope.textContent = design.selectedSwatch === design.backingSwatch
    ? "Applies to the backing and any pixels painted with this swatch."
    : "Applies to every pixel painted with this swatch.";
  colorDialog.showModal();
  editColorHex.select();
});
editColorPicker.addEventListener("input", () => { editColorHex.value = editColorPicker.value.toUpperCase(); });
editColorHex.addEventListener("input", () => {
  if (editColorHex.validity.valid) editColorPicker.value = editColorHex.value.toLowerCase();
});
element("edit-color-form").addEventListener("submit", event => {
  event.preventDefault();
  if (design.editSelectedColor(editColorHex.value)) refresh();
  colorDialog.close();
});
function settingsField(name: string): HTMLInputElement {
  return settingsForm.elements.namedItem(name) as HTMLInputElement;
}

function openSettings(edit: boolean): void {
  if (brushPointer !== null) return;
  if (edit) {
    if (!editingSettings) newReliefFields = new FormData(settingsForm);
    const { canvas, block_mm, backing } = design.layout;
    const fields = {
      columns: canvas.columns, rows: canvas.rows,
      pixelWidth: block_mm.width, pixelHeight: block_mm.height, pixelDepth: block_mm.depth,
      backingWidth: backing.width_mm, backingHeight: backing.height_mm, thickness: backing.thickness_mm,
      backingColor: design.colorOf(design.backingSwatch).toLowerCase(),
    };
    for (const [name, value] of Object.entries(fields)) settingsField(name).value = String(value);
  } else if (editingSettings) {
    for (const [name, value] of newReliefFields) settingsField(name).value = String(value);
  }
  editingSettings = edit;
  settingsField("name").disabled = edit;
  element("settings-name").hidden = edit;
  element("settings-help").hidden = !edit;
  element("settings-title").textContent = edit ? "Edit print settings" : "New relief";
  element("apply-settings").textContent = edit ? "Apply changes" : "Create relief";
  element("settings-error").textContent = "";
  settingsDialog.showModal();
  settingsField(edit ? "columns" : "name").focus();
}

element("new").addEventListener("click", () => openSettings(false));
element("edit-settings").addEventListener("click", () => openSettings(true));
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-close]")) {
  button.addEventListener("click", () => element<HTMLDialogElement>(button.dataset.close!).close());
}
settingsForm.addEventListener("submit", event => {
  event.preventDefault();
  const value = (key: string) => settingsField(key).valueAsNumber;
  const layout: ArtworkLayout = {
    canvas: { columns: value("columns"), rows: value("rows") },
    block_mm: { width: value("pixelWidth"), height: value("pixelHeight"), depth: value("pixelDepth") },
    backing: { width_mm: value("backingWidth"), height_mm: value("backingHeight"), thickness_mm: value("thickness") },
  };
  const color = settingsField("backingColor").value;
  try {
    if (editingSettings) {
      if (design.editPrintSettings(layout, color)) refresh();
    } else {
      const next = validate({ ...layout, schema_version: 1, backing: { ...layout.backing, color }, blocks: [] });
      replaceDocument(next, settingsField("name").value.trim() || "Untitled");
    }
    settingsDialog.close();
  } catch (error) {
    element("settings-error").textContent = message(error);
  }
});

element("import").addEventListener("click", () => artworkFile.click());
artworkFile.addEventListener("change", async () => {
  const file = artworkFile.files?.[0];
  artworkFile.value = "";
  if (!file) return;
  const request = ++importRequest;
  const started = generation;
  try {
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (extension !== "3mf" && extension !== "json") throw new Error("Choose a JSON or Pixel Printer 3MF file");
    const next = extension === "3mf" ? read3mfArtwork(new Uint8Array(await file.arrayBuffer())) :
      validate(JSON.parse(await file.text()));
    if (request !== importRequest || started !== generation) return;
    replaceDocument(next, file.name.replace(/\.[^.]+$/, "") || "Untitled");
    showNotice(`Opened ${file.name}`);
  } catch (error) {
    if (request === importRequest && started === generation) showNotice(`Could not import ${file.name}. ${message(error)}`, true);
  }
});

function download(contents: string | Uint8Array, extension: string, mime: string): void {
  const filename = `${name.replace(/[^\p{L}\p{N} ._-]+/gu, "-") || "relief"}.${extension}`;
  const url = URL.createObjectURL(new Blob([contents], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  showNotice(`Downloaded ${filename}`);
}

function openTemplate(thenExport: boolean): void {
  exportAfterTemplate = thenExport;
  templateCandidate = null;
  templateRequest += 1;
  templateFile.value = "";
  element("template-error").textContent = "";
  const use = element<HTMLButtonElement>("use-template");
  use.disabled = true;
  use.textContent = thenExport ? "Save 3MF" : "Use template";
  templateDialog.showModal();
}
function save3mf(): void {
  if (!template) {
    openTemplate(true);
    return;
  }
  try {
    download(bambu3mf(validate(design.snapshot()), template.settings, name), "3mf", "model/3mf");
  } catch (error) {
    showNotice(`Could not save 3MF. ${message(error)}`, true);
  }
}
element("choose-template").addEventListener("click", () => openTemplate(false));
templateFile.addEventListener("change", async () => {
  const file = templateFile.files?.[0];
  const request = ++templateRequest;
  const use = element<HTMLButtonElement>("use-template");
  use.disabled = true;
  templateCandidate = null;
  element("template-error").textContent = "";
  if (!file) return;
  try {
    const settings = readTemplate(new Uint8Array(await file.arrayBuffer()));
    if (request !== templateRequest || !templateDialog.open) return;
    templateCandidate = { name: file.name, settings };
    use.disabled = false;
  } catch (error) {
    if (request === templateRequest) element("template-error").textContent = message(error);
  }
});
element("use-template").addEventListener("click", () => {
  if (!templateCandidate) return;
  template = templateCandidate;
  const slots = template.settings.filament_settings_id.length;
  element("template-info").textContent = `${template.name} · ${slots} template ${slots === 1 ? "slot" : "slots"}`;
  element("choose-template").textContent = "Change template";
  templateDialog.close();
  if (exportAfterTemplate) save3mf();
});
element("save-3mf").addEventListener("click", save3mf);
element("save-json").addEventListener("click", () => {
  try {
    const artwork = validate(design.snapshot());
    download(JSON.stringify(artwork), "json", "application/json");
  } catch (error) {
    showNotice(`Could not save JSON. ${message(error)}`, true);
  }
});
element("save-stl").addEventListener("click", () => {
  try {
    download(binaryStl(validate(design.snapshot())), "stl", "model/stl");
  } catch (error) {
    showNotice(`Could not save STL. ${message(error)}`, true);
  }
});

replaceDocument(initial, "Moonrise");
try {
  const response = await fetch("./examples/moonrise.json");
  if (!response.ok) throw new Error("Example file is unavailable");
  const example = validate(await response.json());
  if (generation === 1 && !design.modified && brushPointer === null && !importRequest) replaceDocument(example, name);
} catch (error) {
  showNotice(`Could not open the example. ${message(error)}`, true);
}
