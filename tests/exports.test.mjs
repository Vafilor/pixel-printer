import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { Box3, Vector3 } from "three";
import { colors, dimensions, validate } from "../dist/js/artwork.js";
import { bambu3mf, binaryStl, read3mfArtwork, readTemplate } from "../dist/js/export.js";
import { buildMeshes } from "../dist/js/mesh.js";
import { buildPreviewModel } from "../dist/js/preview.js";

const fixtures = JSON.parse(await readFile("tests/models.json", "utf8"));
const artwork = async name => validate(JSON.parse(await readFile(`examples/${name}.json`, "utf8")));
const template = slots => ({
  printer_settings_id: "Test printer",
  printable_area: ["0x0", "200x0", "200x200", "0x200"],
  filament_settings_id: Array(slots).fill("Test PLA"),
  filament_colour: Array(slots).fill("#FFFFFF"),
});

function close(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-5, `${value} vs ${expected[i]}`));
}

function bounds(vertices) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const vertex of vertices) {
    vertex.forEach((value, i) => {
      lo[i] = Math.min(lo[i], value);
      hi[i] = Math.max(hi[i], value);
    });
  }
  return [lo, hi];
}

function assertManifold({ vertices, triangles }) {
  assert.equal(new Set(vertices.map(point => point.join())).size, vertices.length);
  const edges = new Map();
  const fans = vertices.map(() => new Map());
  for (const [a, b, c] of triangles) {
    for (const [i, j, k] of [[a, b, c], [b, c, a], [c, a, b]]) {
      const edge = i < j ? `${i},${j}` : `${j},${i}`;
      const incident = edges.get(edge) ?? [];
      incident.push(i < j);
      edges.set(edge, incident);
      const fan = fans[i];
      if (!fan.has(j)) fan.set(j, new Set());
      if (!fan.has(k)) fan.set(k, new Set());
      fan.get(j).add(k);
      fan.get(k).add(j);
    }
  }
  for (const uses of edges.values()) assert.deepEqual(uses.sort(), [false, true]);
  for (const fan of fans) {
    const pending = [fan.keys().next().value];
    const seen = new Set();
    while (pending.length) {
      const next = pending.pop();
      if (seen.has(next)) continue;
      seen.add(next);
      for (const neighbor of fan.get(next)) pending.push(neighbor);
    }
    assert.equal(seen.size, fan.size);
  }
}

for (const [name, expected] of Object.entries(fixtures)) {
  test(`${name} STL geometry and scale`, async () => {
    const design = await artwork(name);
    const { width, height, relief } = dimensions(design);
    close([width, height, relief], expected.artwork);
    const mesh = buildMeshes(design, false)[0];
    assertManifold(mesh);
    const stl = binaryStl(design);
    const view = new DataView(stl.buffer);
    const count = view.getUint32(80, true);
    assert.equal(count, mesh.triangles.length);
    assert.equal(stl.byteLength, 84 + count * 50);
    const vertices = [];
    for (let offset = 84; offset < stl.length; offset += 50) {
      const tuple = i => [0, 1, 2].map(axis => view.getFloat32(offset + (i + axis) * 4, true));
      assert.equal(Math.hypot(...tuple(0)), 1);
      vertices.push(tuple(3), tuple(6), tuple(9));
    }
    const [min, max] = bounds(vertices);
    close(min, [0, 0, 0]);
    close(max, expected.model);
    if (expected.first_cell_corner) {
      assert.ok(vertices.some(v => v.every((axis, i) => Math.abs(axis - expected.first_cell_corner[i]) < 1e-5)));
    }
  });

  test(`${name} editable 3MF and stable filament assignments`, async () => {
    const design = await artwork(name);
    const palette = expected.colors;
    assert.deepEqual(colors(design), palette);
    const profile = template(palette.length + 1);
    const bytes = bambu3mf(design, profile, "Relief & test");
    assert.deepEqual(read3mfArtwork(bytes), design);
    const files = unzipSync(bytes);
    const decode = name => strFromU8(files[name]);
    const settings = readTemplate(bytes);
    assert.deepEqual(settings.filament_colour, [...palette, "#FFFFFF"]);
    assert.deepEqual(settings.filament_settings_id, profile.filament_settings_id);
    assert.match(decode("_rels/.rels"), /relationships\/mustpreserve" Target="\/Metadata\/artwork\.json"/);
    const model = decode("3D/3dmodel.model");
    assert.match(model, /unit="millimeter"/);
    assert.match(model, /Relief &amp; test/);
    assert.equal([...model.matchAll(/<component objectid=/g)].length, palette.length);
    const config = decode("Metadata/model_settings.config");
    assert.deepEqual([...config.matchAll(/<part .*?<metadata key="extruder" value="(\d+)"/g)]
      .map(match => Number(match[1])), palette.map((_, i) => i + 1));
    for (const material of buildMeshes(design, true)) assertManifold(material);
    const fromOne = readTemplate(bambu3mf(design, template(1)));
    assert.deepEqual(fromOne.filament_colour, palette);
    assert.deepEqual(fromOne.filament_settings_id, Array(palette.length).fill("Test PLA"));
  });
}

test("additional filaments copy slot one and leave printer and prior purge settings intact", async () => {
  const design = await artwork("moonrise");
  const profile = JSON.parse(await readFile("tests/bambu-template.json", "utf8"));
  const original = structuredClone(profile);
  const expanded = readTemplate(bambu3mf(design, profile));
  assert.deepEqual(profile, original);
  assert.deepEqual(expanded.filament_settings_id, ["Custom PLA", "Custom PETG", "Custom PLA", "Custom PLA", "Custom PLA"]);
  assert.deepEqual(expanded.filament_type, ["PLA", "PETG", "PLA", "PLA", "PLA"]);
  assert.deepEqual(expanded.filament_self_index, ["1", "1", "2", "3", "3", "4", "4", "5", "5"]);
  assert.deepEqual(expanded.nozzle_temperature, ["210", "220", "240", "210", "220", "210", "220", "210", "220"]);
  assert.deepEqual(expanded.hot_plate_temp, ["55", "65", "55", "55", "55"]);
  assert.deepEqual(expanded.filament_colour_type, Array(5).fill("1"));
  assert.deepEqual(expanded.nozzle_diameter, original.nozzle_diameter);
  assert.deepEqual(expanded.flush_multiplier, original.flush_multiplier);
  assert.deepEqual(expanded.extruder_variant_list, original.extruder_variant_list);
  assert.deepEqual(expanded.different_settings_to_system, ["process", "pla", "petg", "pla", "pla", "pla", "printer"]);
  assert.deepEqual(expanded.filament_dev_ams_drying_time, ["5", "6", "8", "5", "6", "5", "6", "5", "6"]);
  assert.deepEqual(expanded.filament_dev_value_count, ["filament_dev_ams_drying_time:2,1,2,2,2"]);
  assert.deepEqual(expanded.flush_volumes_vector, ["110", "130", "150", "170", "110", "130", "110", "130", "110", "130"]);
  const purge = expanded.flush_volumes_matrix;
  assert.equal(purge.length, 50);
  assert.deepEqual(purge.slice(0, 5), ["0", "17", "240", "240", "240"]);
  assert.deepEqual(purge.slice(25, 30), ["0", "71", "240", "240", "240"]);
  assert.equal(purge[11], "280");
  assert.equal(purge[12], "0");
  assert.throws(() => bambu3mf(design, template(0)), /matching filament profiles/);
});

test("reuse the same single-filament template as a design gains colors", async () => {
  const profile = template(1);
  const design = await artwork("tile");
  assert.equal(readTemplate(bambu3mf(design, profile)).filament_settings_id.length, 2);
  design.blocks[0].color = "#ABCDEF";
  const updated = readTemplate(bambu3mf(design, profile));
  assert.deepEqual(updated.filament_colour, ["#202020", "#79C49B", "#ABCDEF"]);
  assert.deepEqual(updated.filament_settings_id, ["Test PLA", "Test PLA", "Test PLA"]);
  assert.equal(profile.filament_settings_id.length, 1);
});

test("the 3D preview shows the exported colors and preserves relief proportions", async () => {
  const design = await artwork("moonrise");
  const { group } = buildPreviewModel(design);
  const partColors = group.children.map(part => `#${part.material.color.getHexString().toUpperCase()}`);
  assert.deepEqual(partColors, fixtures.moonrise.colors);
  const meshTriangleCounts = buildMeshes(design, true).map(mesh => mesh.triangles.length);
  assert.deepEqual(group.children.map(part => part.geometry.index.count / 3), meshTriangleCounts);
  const [width, height, depth] = fixtures.moonrise.model;
  close(new Box3().setFromObject(group).getSize(new Vector3()).toArray(), [width / height, 1, depth / height]);
});

test("rejects malformed artwork before import", async () => {
  const design = await artwork("tile");
  const bad = structuredClone(design);
  bad.blocks[0].z = 3;
  assert.throws(() => validate(bad), /column \(1, 1\).*z=0/);
  bad.blocks[0].z = 0;
  bad.blocks[0].x = 6;
  assert.throws(() => validate(bad), /blocks\[0\] \(6, 1, 0\)\.x/);
  bad.blocks[0].x = 1;
  bad.backing.color = "#20202080";
  assert.throws(() => validate(bad), /backing\.color/);
  assert.throws(() => read3mfArtwork(zipSync({})), /is missing Metadata\/artwork.json/);
});

test("duplicate hex swatches round-trip with separate IDs and one shared print color", async () => {
  const design = validate(JSON.parse(await readFile("tests/swatches.json", "utf8")));
  const project = bambu3mf(design, template(2));
  assert.deepEqual(read3mfArtwork(project), design);
  assert.deepEqual(readTemplate(project).filament_colour, ["#202020", "#000000"]);
  const changed = structuredClone(design);
  changed.blocks[0].swatch_id = "invalid";
  assert.throws(() => validate(changed), /blocks\[0\].*swatch_id refers to unknown swatch invalid/);
  changed.blocks[0].swatch_id = "backing";
  assert.throws(() => validate(changed), /blocks\[0\].*color must match swatch backing/);
  changed.palette[0].id = changed.palette[1].id;
  assert.throws(() => validate(changed), /palette\[1\]\.id duplicates swatch ID left/);
});

test("diagonal material contacts across layers remain manifold", async () => {
  const design = await artwork("tile");
  design.blocks = [];
  for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1, 2]) {
    const color = (x + y + z) % 2 ? "#79c49b" : "#202020";
    design.blocks.push({ x, y, z, color });
  }
  assert.equal(colors(design).length, 2);
  for (const material of buildMeshes(validate(design), true)) assertManifold(material);
});
