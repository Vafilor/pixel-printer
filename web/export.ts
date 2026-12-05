import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { type Artwork, colors, validate } from "./artwork.js";
import { expandFilaments } from "./bambu-settings.js";
import { buildMeshes, type Index, type Mesh } from "./mesh.js";

const ARTWORK_PART = "Metadata/artwork.json";
const PROFILE_PART = "Metadata/project_settings.config";
const CORE = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02";
const RELATIONSHIPS = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const MAX_JSON_BYTES = 64 * 1024 * 1024;

export interface Template extends Record<string, unknown> {
  printer_settings_id: string;
  printable_area: unknown[];
  filament_settings_id: string[];
  filament_colour: string[];
}

function jsonPart(bytes: Uint8Array, path: string): unknown {
  const files = unzipSync(bytes, { filter: entry => {
    if (entry.name !== path) return false;
    if (entry.originalSize > MAX_JSON_BYTES) throw new Error(`${path} exceeds the 64 MiB import limit`);
    return true;
  } });
  if (!files[path]) throw new Error(`3MF is missing ${path}`);
  return JSON.parse(strFromU8(files[path]).replace(/^\uFEFF/, ""));
}

function validateTemplate(value: unknown): Template {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Template must contain Bambu Studio project settings");
  }
  const settings = value as Record<string, unknown>;
  const { printer_settings_id: printer, printable_area: area,
    filament_settings_id: ids, filament_colour: palette } = settings;
  if (typeof printer !== "string" || !printer || !Array.isArray(area) || area.length < 3) {
    throw new Error("Template needs a Bambu Studio printer profile and printable area");
  }
  if (!Array.isArray(ids) || !Array.isArray(palette) || ids.length !== palette.length || !ids.length
      || [...ids, ...palette].some(value => typeof value !== "string" || !value)) {
    throw new Error("Template needs matching filament profiles and color slots");
  }
  return settings as Template;
}

export function readTemplate(bytes: Uint8Array): Template {
  return validateTemplate(jsonPart(bytes, PROFILE_PART));
}

export function read3mfArtwork(bytes: Uint8Array): Artwork {
  return validate(jsonPart(bytes, ARTWORK_PART));
}

export function binaryStl(artwork: Artwork): Uint8Array {
  const [mesh] = buildMeshes(artwork, false);
  const bytes = new Uint8Array(84 + mesh.triangles.length * 50);
  bytes.set(strToU8("Pixel Printer | Binary STL | Millimeters"));
  const view = new DataView(bytes.buffer);
  view.setUint32(80, mesh.triangles.length, true);
  const vertices = mesh.vertices.map(vertex => vertex.map(Math.fround) as Index);
  let offset = 84;
  for (const [i, j, k] of mesh.triangles) {
    const [a, b, c] = [vertices[i], vertices[j], vertices[k]];
    if ([...a, ...b, ...c].some(value => !Number.isFinite(value))) {
      throw new Error("Model dimensions exceed STL's coordinate range");
    }
    const [ux, uy, uz] = b.map((value, i) => value - a[i]);
    const [vx, vy, vz] = c.map((value, i) => value - a[i]);
    const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(...normal);
    if (!length) throw new Error("Model detail is too small for STL's coordinate precision");
    for (const value of [...normal.map(n => n / length), ...a, ...b, ...c]) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
    offset += 2;
  }
  return bytes;
}

function meshXml(mesh: Mesh): string {
  const vertices = mesh.vertices.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("");
  const triangles = mesh.triangles.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("");
  return `<mesh><vertices>${vertices}</vertices><triangles>${triangles}</triangles></mesh>`;
}

function xmlAttribute(value: string | number): string {
  return String(value).replace(/[\u0000-\u001f]/g, " ").replace(/[&<>"]/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
  })[char]!);
}

const metadata = (key: string, value: string | number) =>
  `<metadata key="${key}" value="${xmlAttribute(value)}"/>`;

export function bambu3mf(artwork: Artwork, template: Template, name = "Pixel Printer"): Uint8Array {
  const palette = colors(artwork);
  const slots = validateTemplate(template).filament_settings_id.length;
  const settings = expandFilaments(template, slots, palette.length);
  settings.filament_colour = [...palette, ...template.filament_colour.slice(palette.length)];
  const multi = settings.filament_multi_colour;
  if (Array.isArray(multi) && multi.length === Math.max(slots, palette.length)) {
    settings.filament_multi_colour = [...palette, ...multi.slice(palette.length)];
  }
  const types = settings.filament_colour_type;
  if (Array.isArray(types) && types.length === Math.max(slots, palette.length)) {
    settings.filament_colour_type = [...palette.map(() => "1"), ...types.slice(palette.length)];
  }
  const version = typeof settings.version === "string" && /^[0-9]+(?:\.[0-9]+){2,3}$/.test(settings.version)
    ? settings.version : "02.09.02.62";
  const meshes = buildMeshes(artwork, true);
  const assembly = palette.length + 2;
  const bases: string[] = [];
  const objects: string[] = [];
  const components: string[] = [];
  const parts: string[] = [];
  palette.forEach((color, i) => {
    const id = i + 2;
    const part = `${i === 0 ? "Backing" : "Relief"} ${color}`;
    bases.push(`<base name="${part}" displaycolor="${color}FF"/>`);
    objects.push(`<object id="${id}" type="model" name="${part}" pid="1" pindex="${i}">`
      + `${meshXml(meshes[i])}</object>`);
    components.push(`<component objectid="${id}"/>`);
    const roles = ["wall_filament", "sparse_infill_filament", "solid_infill_filament"];
    parts.push(`<part id="${id}" subtype="normal_part">${metadata("name", part)}`
      + `${metadata("extruder", i + 1)}${roles.map(role => metadata(role, 0)).join("")}</part>`);
  });

  const model = `${XML}<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}"`
    + ' xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">'
    + `<metadata name="Application">BambuStudio-${version}</metadata>`
    + '<metadata name="Description">Pixel Printer editable relief</metadata>'
    + '<metadata name="BambuStudio:3mfVersion">1</metadata><resources>'
    + `<basematerials id="1">${bases.join("")}</basematerials>${objects.join("")}`
    + `<object id="${assembly}" type="model" name="${xmlAttribute(name)}">`
    + `<components>${components.join("")}</components></object></resources>`
    + `<build><item objectid="${assembly}"/></build></model>`;
  const modelSettings = `${XML}<config><object id="${assembly}">${metadata("name", name)}`
    + `${metadata("extruder", 1)}${parts.join("")}</object>`
    + `<plate>${metadata("plater_id", 1)}<model_instance>`
    + `${metadata("object_id", assembly)}${metadata("instance_id", 0)}</model_instance></plate></config>`;
  const contentTypes = `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
    + '<Default Extension="config" ContentType="application/xml"/>'
    + '<Default Extension="json" ContentType="application/json"/>'
    + `<Override PartName="/${PROFILE_PART}" ContentType="application/json"/></Types>`;
  const relationships = `${XML}<Relationships xmlns="${RELATIONSHIPS}">`
    + '<Relationship Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"'
    + ' Target="/3D/3dmodel.model"/>'
    + `<Relationship Id="rel1" Type="${RELATIONSHIPS}/mustpreserve" Target="/${ARTWORK_PART}"/>`
    + '</Relationships>';

  return zipSync({
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(relationships),
    "3D/3dmodel.model": strToU8(model),
    "Metadata/model_settings.config": strToU8(modelSettings),
    [PROFILE_PART]: strToU8(JSON.stringify(settings)),
    [ARTWORK_PART]: strToU8(JSON.stringify(artwork)),
  }, { level: 6 });
}
