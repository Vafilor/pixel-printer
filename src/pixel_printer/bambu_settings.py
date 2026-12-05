"""Expand a Bambu Studio project while keeping the original printer and presets."""

import json
import math
from importlib.resources import files

# Slot and variant fields follow Bambu Studio's Preset.cpp and PrintConfig.cpp.
_FIELDS = json.loads(files(__package__).joinpath("bambu_filament_fields.json").read_text(encoding="utf-8"))
_PROFILE_GROUPS = ("compatible_machine_expression_group", "different_settings_to_system", "inherits_group")
_MAX_PHYSICAL_FILAMENTS = 32
_MAX_FILAMENTS = 96


def _extend_purge(settings: dict, template: dict, slots: int, target: int) -> None:
    # Bambu stores an unload/load pair per filament and one square matrix per nozzle.
    old_vector = template.get("flush_volumes_vector")
    vector = []
    for index in range(slots * 2):
        value = old_vector[index] if isinstance(old_vector, list) and index < len(old_vector) else "140"
        try:
            volume = float(value)
        except (TypeError, ValueError, OverflowError):
            volume = 140
        vector.append(volume if math.isfinite(volume) and volume >= 0 else 140)
    vector.extend(vector[:2] * (target - slots))
    settings["flush_volumes_vector"] = [format(value, ".15g") for value in vector]

    old_matrix = template.get("flush_volumes_matrix")
    old_area = slots * slots
    multipliers = template.get("flush_multiplier")
    nozzle_diameters = template.get("nozzle_diameter")
    nozzles = len(multipliers) if isinstance(multipliers, list) and multipliers else (
        len(nozzle_diameters) if isinstance(nozzle_diameters, list) and nozzle_diameters else 1)
    if nozzles > _MAX_PHYSICAL_FILAMENTS:
        raise ValueError("Template has too many nozzle entries for a Bambu Studio purge matrix")
    has_matrix = isinstance(old_matrix, list) and len(old_matrix) == nozzles * old_area
    matrix = []
    for nozzle in range(nozzles):
        for row in range(target):
            for col in range(target):
                if has_matrix and row < slots and col < slots:
                    volume = old_matrix[nozzle * old_area + row * slots + col]
                else:
                    volume = "0" if row == col else format(vector[2 * row] + vector[2 * col + 1], ".15g")
                matrix.append(volume)
    settings["flush_volumes_matrix"] = matrix


def _extend_development_options(settings: dict, template: dict, slots: int, extra: int) -> None:
    # Some drying profiles save a variable number of values per filament.
    counts = template.get("filament_dev_value_count")
    entries = counts.copy() if isinstance(counts, list) else []
    for key in _FIELDS["development"]:
        values = template.get(key)
        if not isinstance(values, list) or not values:
            continue
        match = next((index for index, entry in enumerate(entries)
                      if isinstance(entry, str) and entry.startswith(key + ":")), None)
        if match is None:
            if len(values) % slots == 0:
                settings[key] = [*values, *(values[:len(values) // slots] * extra)]
            continue
        sizes = entries[match].split(":", 1)[1].split(",")
        if (len(sizes) == slots and all(size.isascii() and size.isdecimal() and len(size) <= 12 for size in sizes)
                and all(int(size) > 0 for size in sizes) and sum(map(int, sizes)) == len(values)):
            settings[key] = [*values, *(values[:int(sizes[0])] * extra)]
            entries[match] = key + ":" + ",".join([*sizes, *([sizes[0]] * extra)])
    if entries:
        settings["filament_dev_value_count"] = entries


def expand_filaments(template: dict, slots: int, target: int) -> dict:
    """Copy the first filament into each added slot, preserving existing slots."""
    settings = dict(template)
    if target <= slots:
        return settings

    extra = target - slots
    mixed = template.get("filament_is_mixed")
    mixed_slots = sum(value in (True, 1, "1", "true") for value in mixed[:slots]) if isinstance(mixed, list) else 0
    if target > _MAX_FILAMENTS or target - mixed_slots > _MAX_PHYSICAL_FILAMENTS:
        raise ValueError(f"Bambu Studio supports up to {_MAX_PHYSICAL_FILAMENTS} physical filament slots")

    indices = template.get("filament_self_index")
    first_rows = [index for index, value in enumerate(indices) if str(value) == "1"] if isinstance(indices, list) else []
    for key in _FIELDS["slot"]:
        values = template.get(key)
        if isinstance(values, list) and len(values) == slots:
            source = values[0]
            if key in ("filament_is_mixed", "filament_mixed_gradient", "filament_mixed_gradient_per_part"):
                source = "0"
            elif key.startswith("filament_mixed_"):
                source = ""
            settings[key] = [*values, *([source] * extra)]

    for key in _FIELDS["variant"]:
        values = template.get(key)
        if not isinstance(values, list) or not values:
            continue
        if first_rows and len(values) == len(indices):
            settings[key] = [*values, *([values[index] for index in first_rows] * extra)]
        elif len(values) == slots:
            settings[key] = [*values, *([values[0]] * extra)]
    if first_rows:
        settings["filament_self_index"] = [*indices, *(str(slot)
            for slot in range(slots + 1, target + 1) for _ in first_rows)]

    for key in _PROFILE_GROUPS:
        # Preserve the process and printer entries that surround the filament presets.
        values = template.get(key)
        if isinstance(values, list) and len(values) == slots + 2:
            settings[key] = [*values[:-1], *([values[1]] * extra), values[-1]]

    _extend_development_options(settings, template, slots, extra)
    _extend_purge(settings, template, slots, target)
    return settings
