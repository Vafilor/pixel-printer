import assert from "node:assert/strict";
import test from "node:test";
import { dimensions, validate } from "../dist/js/artwork.js";
import { EditorDocument } from "../dist/js/editor-document.js";

const origin = { x: 0, y: 0 };
const right = { x: 1, y: 0 };

function artwork(overrides = {}) {
  return {
    schema_version: 1,
    canvas: { columns: 6, rows: 4 },
    block_mm: { width: 1, height: 1, depth: 0.4 },
    backing: { width_mm: 6, height_mm: 4, thickness_mm: 1, color: "#202020" },
    blocks: [],
    ...overrides,
  };
}

function stroke(design, at, { level = 0, size = 1, erase = false } = {}) {
  assert.equal(design.startStroke(level, size, erase), true);
  design.extendStroke(at);
  return design.finishStroke();
}

test("legacy artwork keeps its original order and color casing through a full undo", () => {
  const original = artwork({
    blocks: [
      { ...origin, z: 1, color: "#f1d7a8" },
      { ...right, z: 0, color: "#79c49b" },
      { ...origin, z: 0, color: "#79C49B" },
    ],
  });
  const design = new EditorDocument(validate(original));
  assert.deepEqual(design.snapshot(), original);
  assert.equal(design.layerCount, 2);
  assert.equal(design.swatchAt(origin, 0), design.swatchAt(right, 0));
  assert.equal(design.editSelectedColor("#123456"), true);
  assert.equal(validate(design.snapshot()).blocks.filter(block => block.color === "#123456").length, 2);
  assert.equal(design.undo(), true);
  assert.deepEqual(design.snapshot(), original);
  assert.equal(design.modified, false);
  assert.equal(design.redo(), true);
  assert.equal(design.colorOf(design.selectedSwatch), "#123456");
});

test("a fast drag fills intermediate cells and is undone as one stroke", () => {
  const original = artwork();
  const design = new EditorDocument(original);
  const end = { x: 3, y: 3 };
  assert.equal(design.startStroke(0, 1, false), true);
  design.extendStroke(origin);
  design.extendStroke(end);
  design.extendStroke(origin);
  assert.deepEqual(design.snapshot().blocks.map(({ x, y }) => [x, y]), [[0, 0], [1, 1], [2, 2], [3, 3]]);
  assert.equal(design.finishStroke().changed, true);
  const painted = design.snapshot();
  assert.equal(design.undo(), true);
  assert.deepEqual(design.snapshot(), original);
  assert.equal(design.canUndo, false);
  assert.equal(design.redo(), true);
  assert.deepEqual(design.snapshot(), painted);
});

test("leaving the canvas breaks brush interpolation", () => {
  const design = new EditorDocument(artwork());
  const farCorner = { x: 5, y: 3 };
  design.startStroke(0, 1, false);
  design.extendStroke(origin);
  design.extendStroke(null);
  design.extendStroke(farCorner);
  design.finishStroke();
  assert.deepEqual(design.snapshot().blocks.map(({ x, y }) => ({ x, y })), [origin, farCorner]);
});

test("a wide upper-layer stroke paints only supported pixels and preserves them during a blocked erase", () => {
  const design = new EditorDocument(artwork());
  const bottom = design.selectedSwatch;
  stroke(design, origin);
  design.addSwatch();
  const upper = design.selectedSwatch;
  assert.deepEqual(stroke(design, origin, { level: 1, size: 3 }), { changed: true, blocked: "needs-support" });
  assert.deepEqual(design.layersAt(origin), [bottom, upper]);
  assert.deepEqual(design.layersAt(right), []);
  assert.deepEqual(stroke(design, origin, { erase: true }), { changed: false, blocked: "supports-layer-above" });
  assert.deepEqual(design.layersAt(origin), [bottom, upper]);
  assert.equal(design.undo(), true);
  assert.deepEqual(design.layersAt(origin), [bottom]);
  assert.equal(design.layerCount, 1);
});

test("undo cannot split an active stroke and no-op edits preserve redo", () => {
  const design = new EditorDocument(artwork());
  stroke(design, origin);
  assert.equal(design.canUndo, true);
  design.startStroke(0, 1, false);
  design.extendStroke(right);
  assert.equal(design.canUndo, false);
  assert.equal(design.undo(), false);
  assert.equal(design.startStroke(0, 2, true), false);
  assert.equal(design.finishStroke().changed, true);
  assert.equal(design.undo(), true);
  assert.deepEqual(design.layersAt(right), []);
  assert.equal(design.canRedo, true);
  assert.equal(stroke(design, origin).changed, false);
  assert.equal(design.editSelectedColor(design.colorOf(design.selectedSwatch).toLowerCase()), false);
  assert.equal(design.canRedo, true);
  design.startStroke(0, 1, false);
  assert.equal(design.canRedo, false);
  assert.equal(design.redo(), false);
  design.extendStroke({ x: 2, y: 0 });
  design.finishStroke();
  assert.equal(design.canRedo, false);
  assert.deepEqual(design.layersAt(right), []);
});

test("an eyedropper lookup returns the exact swatch ID on its layer even with duplicate hex colors", () => {
  const design = new EditorDocument(artwork({
    palette: [{ id: "swatch-1", color: "#202020" }],
  }));
  design.addSwatch();
  const first = design.selectedSwatch;
  stroke(design, origin);
  design.addSwatch();
  const second = design.selectedSwatch;
  stroke(design, origin, { level: 1 });
  assert.deepEqual(new Set([design.backingSwatch, first, second]).size, 3);
  assert.equal(design.colorOf(first), "#000000");
  assert.equal(design.colorOf(second), "#000000");
  assert.equal(design.swatchAt(origin, 0), first);
  assert.equal(design.swatchAt(origin, 1), second);
  assert.equal(design.swatchAt(origin, 2), undefined);
  assert.equal(design.swatchAt(right, 0), undefined);
  design.selectSwatch(first);
  design.editSelectedColor("#abcdef");
  assert.deepEqual(validate(design.snapshot()).blocks.map(({ color, swatch_id }) => [color, swatch_id]), [
    ["#ABCDEF", first], ["#000000", second],
  ]);
  design.undo();
  assert.equal(design.colorOf(first), "#000000");
  assert.equal(design.swatchAt(origin, 0), first);
});

test("editing the backing swatch updates its linked pixels but leaves equal-color swatches independent", () => {
  const original = artwork({
    backing: { ...artwork().backing, swatch_id: "base" },
    blocks: [
      { ...origin, z: 0, color: "#202020", swatch_id: "base" },
      { ...right, z: 0, color: "#202020", swatch_id: "independent" },
    ],
    palette: [{ id: "base", color: "#202020" }, { id: "independent", color: "#202020" }],
  });
  const design = new EditorDocument(validate(original));
  design.selectSwatch("base");
  assert.equal(design.removeSelectedSwatch(), undefined);
  assert.equal(design.editSelectedColor("#80A0B0"), true);
  const recolored = validate(design.snapshot());
  assert.equal(recolored.backing.color, "#80A0B0");
  assert.deepEqual(recolored.blocks.map(({ color }) => color), ["#80A0B0", "#202020"]);
  design.undo();
  assert.deepEqual(design.snapshot(), original);
  design.redo();
  assert.deepEqual(design.snapshot(), recolored);
});

test("an unused swatch can disappear and reappear with the pixels restored by history", () => {
  const design = new EditorDocument(artwork());
  design.addSwatch();
  const swatch = design.selectedSwatch;
  stroke(design, origin);
  assert.equal(design.removeSelectedSwatch(), undefined);
  stroke(design, origin, { erase: true });
  assert.equal(design.removeSelectedSwatch(), swatch);
  assert.equal(design.palette().ids.includes(swatch), false);
  assert.notEqual(design.selectedSwatch, swatch);
  design.undo();
  assert.equal(design.palette().used.has(swatch), true);
  assert.equal(design.swatchAt(origin, 0), swatch);
  validate(design.snapshot());
  design.selectSwatch(swatch);
  design.redo();
  assert.equal(design.palette().ids.includes(swatch), false);
  assert.equal(design.selectedSwatch, design.backingSwatch);
  assert.equal(design.snapshot().palette.some(({ id }) => id === swatch), false);
});

test("inspector edits can recolor or remove a lower layer and are independently undoable", () => {
  const design = new EditorDocument(artwork());
  const bottom = design.selectedSwatch;
  stroke(design, origin);
  design.addSwatch();
  const upper = design.selectedSwatch;
  stroke(design, origin, { level: 1 });
  assert.equal(design.recolorLayer(origin, 0), true);
  assert.deepEqual(design.layersAt(origin), [upper, upper]);
  assert.equal(design.removeLayer(origin, 0), true);
  assert.deepEqual(design.layersAt(origin), [upper]);
  design.undo();
  design.undo();
  assert.deepEqual(design.layersAt(origin), [bottom, upper]);
});

test("print settings resize the model and update the backing swatch in a single undoable edit", () => {
  const original = validate(artwork({
    blocks: [
      { ...origin, z: 0, color: "#F1D7A8" },
      { ...origin, z: 1, color: "#202020" },
    ],
  }));
  const design = new EditorDocument(original);
  stroke(design, right);
  const painted = design.snapshot();
  const next = {
    canvas: { columns: 7, rows: 4 },
    block_mm: { width: 1.25, height: 1.5, depth: 0.6 },
    backing: { width_mm: 10, height_mm: 8, thickness_mm: 2 },
  };
  assert.equal(design.editPrintSettings(next, "#112233"), true);
  const resized = validate(design.snapshot());
  assert.deepEqual(dimensions(resized), { width: 8.75, height: 6, relief: 1.2 });
  assert.deepEqual(resized.backing, { ...next.backing, color: "#112233", swatch_id: design.backingSwatch });
  assert.deepEqual(resized.blocks, painted.blocks.map(block =>
    block.swatch_id === design.backingSwatch ? { ...block, color: "#112233" } : block));
  assert.equal(design.undo(), true);
  assert.deepEqual(design.snapshot(), painted);
  assert.equal(design.redo(), true);
  assert.deepEqual(design.snapshot(), resized);
  design.undo();
  design.undo();
  assert.deepEqual(design.snapshot(), original);
});

test("resizing rejects cropped pixels and a backing smaller than the full grid without changing the artwork", () => {
  const design = new EditorDocument(artwork());
  const corner = { x: 5, y: 3 };
  stroke(design, corner);
  const before = design.snapshot();
  const current = design.layout;
  const color = design.colorOf(design.backingSwatch);
  assert.throws(() => design.editPrintSettings({
    ...current, canvas: { columns: 5, rows: 4 },
  }, "#123456"), /cut off a painted pixel at X 5, Y 3/);
  assert.throws(() => design.editPrintSettings({
    ...current, canvas: { columns: 6, rows: 3 },
  }, color), /cut off a painted pixel/);
  assert.throws(() => design.editPrintSettings({
    ...current, backing: { ...current.backing, width_mm: 5 },
  }, color), /exceeds backing\.width_mm/);
  assert.deepEqual(design.snapshot(), before);
  assert.equal(design.undo(), true);
  assert.equal(design.modified, false);
});

test("brush bounds follow the resized grid and history restores the grid before restoring its pixels", () => {
  const design = new EditorDocument(artwork());
  const color = design.colorOf(design.backingSwatch);
  assert.equal(design.editPrintSettings(design.layout, color), false);
  assert.equal(design.editPrintSettings({
    ...design.layout,
    canvas: { columns: 7, rows: 4 },
    backing: { ...design.layout.backing, width_mm: 7 },
  }, color), true);
  const extra = { x: 6, y: 0 };
  assert.equal(stroke(design, extra).changed, true);
  assert.equal(design.swatchAt(extra, 0), design.selectedSwatch);
  design.undo();
  design.undo();
  assert.equal(design.layout.canvas.columns, 6);
  assert.deepEqual(design.layersAt(extra), []);
  design.redo();
  design.redo();
  assert.equal(design.layout.canvas.columns, 7);
  assert.equal(validate(design.snapshot()).blocks[0].x, 6);
});
