import fields from "./bambu-filament-fields.js";

type Settings = Record<string, unknown>;
const profileGroups = ["compatible_machine_expression_group", "different_settings_to_system", "inherits_group"];
const MAX_PHYSICAL_FILAMENTS = 32;
const MAX_FILAMENTS = 96;

function extendPurge(settings: Settings, template: Settings, slots: number, target: number): void {
  // Bambu stores an unload/load pair per filament and one square matrix per nozzle.
  const oldVector = Array.isArray(template.flush_volumes_vector) ? template.flush_volumes_vector : [];
  const vector = Array.from({ length: target * 2 }, (_, index) => {
    const original = oldVector[index < slots * 2 ? index : index % 2];
    const volume = typeof original === "number" || (typeof original === "string" && original.trim())
      ? Number(original) : NaN;
    return Number.isFinite(volume) && volume >= 0 ? volume : 140;
  });
  settings.flush_volumes_vector = vector.map(String);

  const oldMatrix = Array.isArray(template.flush_volumes_matrix) ? template.flush_volumes_matrix : [];
  const oldArea = slots * slots;
  const { flush_multiplier: multipliers, nozzle_diameter: nozzleDiameters } = template;
  const nozzles = Array.isArray(multipliers) && multipliers.length ? multipliers.length
    : (Array.isArray(nozzleDiameters) && nozzleDiameters.length ? nozzleDiameters.length : 1);
  if (nozzles > MAX_PHYSICAL_FILAMENTS) {
    throw new Error("Template has too many nozzle entries for a Bambu Studio purge matrix");
  }
  const hasMatrix = oldMatrix.length === nozzles * oldArea;
  const matrix = [];
  for (let nozzle = 0; nozzle < nozzles; nozzle++) {
    for (let row = 0; row < target; row++) {
      for (let col = 0; col < target; col++) {
        if (hasMatrix && row < slots && col < slots) {
          matrix.push(oldMatrix[nozzle * oldArea + row * slots + col]);
        } else {
          matrix.push(row === col ? "0" : String(vector[2 * row] + vector[2 * col + 1]));
        }
      }
    }
  }
  settings.flush_volumes_matrix = matrix;
}

function extendDevelopmentOptions(settings: Settings, template: Settings, slots: number, extra: number): void {
  // Some drying profiles save a variable number of values per filament.
  const counts = template.filament_dev_value_count;
  const entries = Array.isArray(counts) ? [...counts] : [];
  for (const key of fields.development) {
    const values = template[key];
    if (!Array.isArray(values) || !values.length) continue;
    const match = entries.findIndex(entry => typeof entry === "string" && entry.startsWith(key + ":"));
    if (match < 0) {
      if (values.length % slots === 0) {
        settings[key] = [...values, ...Array.from({ length: extra }, () => values.slice(0, values.length / slots)).flat()];
      }
      continue;
    }
    const sizes: string[] = entries[match].slice(key.length + 1).split(",");
    if (sizes.length === slots && sizes.every(size => /^[0-9]{1,12}$/.test(size) && Number(size) > 0)
        && sizes.reduce((total, size) => total + Number(size), 0) === values.length) {
      settings[key] = [...values, ...Array.from({ length: extra }, () => values.slice(0, Number(sizes[0]))).flat()];
      entries[match] = key + ":" + [...sizes, ...Array<string>(extra).fill(sizes[0])].join(",");
    }
  }
  if (entries.length) settings.filament_dev_value_count = entries;
}

export function expandFilaments(template: Settings, slots: number, target: number): Settings {
  const settings = { ...template };
  if (target <= slots) return settings;

  const extra = target - slots;
  const mixed = template.filament_is_mixed;
  const mixedSlots = Array.isArray(mixed)
    ? mixed.slice(0, slots).filter(value => [true, 1, "1", "true"].includes(value)).length : 0;
  if (target > MAX_FILAMENTS || target - mixedSlots > MAX_PHYSICAL_FILAMENTS) {
    throw new Error(`Bambu Studio supports up to ${MAX_PHYSICAL_FILAMENTS} physical filament slots`);
  }

  const indices = Array.isArray(template.filament_self_index) ? template.filament_self_index : [];
  const firstRows = indices.flatMap((value, index) => String(value) === "1" ? [index] : []);
  for (const key of fields.slot) {
    const values = template[key];
    if (!Array.isArray(values) || values.length !== slots) continue;
    let source = values[0];
    if (["filament_is_mixed", "filament_mixed_gradient", "filament_mixed_gradient_per_part"].includes(key)) {
      source = "0";
    } else if (key.startsWith("filament_mixed_")) {
      source = "";
    }
    settings[key] = [...values, ...Array(extra).fill(source)];
  }
  for (const key of fields.variant) {
    const values = template[key];
    if (!Array.isArray(values) || !values.length) continue;
    if (firstRows.length && values.length === indices.length) {
      const source = firstRows.map(index => values[index]);
      settings[key] = [...values, ...Array.from({ length: extra }, () => source).flat()];
    } else if (values.length === slots) {
      settings[key] = [...values, ...Array(extra).fill(values[0])];
    }
  }
  if (firstRows.length) {
    const addedIndices = Array.from({ length: extra }, (_, offset) =>
      firstRows.map(() => String(slots + offset + 1))).flat();
    settings.filament_self_index = [...indices, ...addedIndices];
  }

  for (const key of profileGroups) {
    // Preserve the process and printer entries that surround the filament presets.
    const values = template[key];
    if (Array.isArray(values) && values.length === slots + 2) {
      settings[key] = [...values.slice(0, -1), ...Array(extra).fill(values[1]), values.at(-1)];
    }
  }
  extendDevelopmentOptions(settings, template, slots, extra);
  extendPurge(settings, template, slots, target);
  return settings;
}
