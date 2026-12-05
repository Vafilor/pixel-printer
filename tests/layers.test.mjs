import assert from "node:assert/strict";
import test from "node:test";
import { brushBounds, editLayer } from "../dist/js/layers.js";

const mint = "#79C49B";
const sand = "#F1D7A8";
const black = "#202020";

test("square brush footprints use the requested size and clip at the grid boundaries", () => {
  const canvas = { columns: 8, rows: 6 };
  assert.deepEqual(brushBounds({ x: 2, y: 3 }, 1, canvas), { left: 2, right: 2, bottom: 3, top: 3 });
  assert.deepEqual(brushBounds({ x: 2, y: 3 }, 2, canvas), { left: 2, right: 3, bottom: 3, top: 4 });
  assert.deepEqual(brushBounds({ x: 2, y: 3 }, 3, canvas), { left: 1, right: 3, bottom: 2, top: 4 });
  assert.deepEqual(brushBounds({ x: 0, y: 5 }, 3, canvas), { left: 0, right: 1, bottom: 4, top: 5 });
  assert.deepEqual(brushBounds({ x: 0, y: 0 }, 32, canvas), { left: 0, right: 7, bottom: 0, top: 5 });
});

test("paint upward and revise a lower color without changing higher layers", () => {
  const bottom = editLayer([], 0, mint).layers;
  const stack = editLayer(bottom, 1, sand).layers;
  assert.deepEqual(bottom, [mint]);
  assert.deepEqual(editLayer(stack, 0, black), { layers: [black, sand] });
  assert.deepEqual(stack, [mint, sand]);
});

test("layer painting and erasing preserve solid support", () => {
  const stack = [mint, sand];
  assert.deepEqual(editLayer([], 1, sand), { blocked: "needs-support" });
  assert.deepEqual(editLayer(stack, 0, null), { blocked: "supports-layer-above" });
  assert.deepEqual(editLayer(stack, 2, null), { layers: stack });
  assert.deepEqual(editLayer(stack, 1, null), { layers: [mint] });
  assert.deepEqual(editLayer([mint], 0, null), { layers: [] });
});
