import { KEY_NAMES, ScaleDef, derivePatternFromIntervals, saveCustomScales } from './utils/tercaEngine';

export type PresetNoteKey = (typeof KEY_NAMES)[number];
export type PresetIntervalsMap = Record<PresetNoteKey, number>;

export interface BuiltInPreset {
  id: string;
  name: string;
  intervals: PresetIntervalsMap;
}

export interface BuiltinPresetOverride {
  label: string;
  intervals: number[];
}

export const BUILTIN_PRESETS: readonly BuiltInPreset[] = [
  {
    id: 'builtin-durska-i-molska',
    name: 'Durska i Molska',
    intervals: {
      C: 4,
      'C#': 3,
      D: 3,
      'D#': 4,
      E: 3,
      F: 4,
      'F#': 3,
      G: 4,
      'G#': 3,
      A: 3,
      'A#': 4,
      H: 3,
    },
  },
  {
    id: 'builtin-harmonska',
    name: 'Harmonska',
    intervals: {
      C: 4,
      'C#': 4,
      D: 3,
      'D#': 4,
      E: 3,
      F: 3,
      'F#': 3,
      G: 3,
      'G#': 4,
      A: 3,
      'A#': 3,
      H: 3,
    },
  },
  {
    id: 'builtin-srbski',
    name: 'Srpski',
    intervals: {
      C: -5,
      'C#': -3,
      D: -3,
      'D#': -3,
      E: -4,
      F: -3,
      'F#': -3,
      G: -3,
      'G#': -3,
      A: -4,
      'A#': -3,
      H: -4,
    },
  },
];

export function presetToIntervalArray(intervals: PresetIntervalsMap): number[] {
  return KEY_NAMES.map((note) => intervals[note] ?? 0);
}

export function builtinPresetToScaleDef(
  preset: BuiltInPreset,
  override?: BuiltinPresetOverride,
  noteLabel = 'Korekcija +/-'
): ScaleDef {
  const intervalArr = override?.intervals?.length === 12
    ? [...override.intervals]
    : presetToIntervalArray(preset.intervals);

  return {
    id: preset.id,
    label: override?.label?.trim() || preset.name,
    pattern: derivePatternFromIntervals(intervalArr),
    intervals: intervalArr,
    note: noteLabel,
    custom: true,
    recordId: preset.id,
  };
}

export function deduplicatePresetsByName(presets: ScaleDef[]): ScaleDef[] {
  const nonEmpty = presets.filter((p) => typeof p.label === 'string' && p.label.trim().length > 0);
  const byName = new Map<string, ScaleDef>();
  nonEmpty.forEach((p) => {
    const key = p.label.trim().toLowerCase();
    if (!byName.has(key)) {
      byName.set(key, p);
    }
  });
  return Array.from(byName.values());
}

export function cleanDuplicates(customScales: ScaleDef[]): ScaleDef[] {
  const builtinNames = new Set(BUILTIN_PRESETS.map((p) => p.name.trim().toLowerCase()));
  const filtered = customScales.filter((p) => {
    const name = typeof p.label === 'string' ? p.label.trim().toLowerCase() : '';
    return name.length > 0 && !builtinNames.has(name);
  });
  const cleaned = deduplicatePresetsByName(filtered);
  if (cleaned.length !== customScales.length) {
    saveCustomScales(cleaned);
  }
  return cleaned;
}

const BUILTIN_OVERRIDES_KEY = 'coceski-terca-builtin-overrides-v3';
const HIDDEN_BUILTINS_KEY = 'coceski-terca-hidden-builtins-v3';
const PRESETS_RESET_MIGRATION_KEY = 'coceski-terca-presets-reset-v5';

export function clearOldPresetStorageOnce(): void {
  try {
    if (localStorage.getItem(PRESETS_RESET_MIGRATION_KEY) === '1') return;
    [
      'coceski-terca-custom-scales-v1',
      'coceski-terca-custom-scales-v2',
      'coceski-terca-builtin-overrides-v1',
      'coceski-terca-builtin-overrides-v2',
      'coceski-terca-builtin-overrides-v3',
      'coceski-terca-hidden-builtins-v1',
      'coceski-terca-hidden-builtins-v2',
      'coceski-terca-hidden-builtins-v3',
      'coceski-terca-presets-reset-v4',
    ].forEach((key) => {
      localStorage.removeItem(key);
    });
    localStorage.setItem(PRESETS_RESET_MIGRATION_KEY, '1');
  } catch {
    // ignore
  }
}

export function loadBuiltinOverrides(): Record<string, BuiltinPresetOverride> {
  clearOldPresetStorageOnce();
  try {
    const raw = localStorage.getItem(BUILTIN_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, BuiltinPresetOverride> = {};
    Object.entries(parsed).forEach(([k, val]) => {
      if (!val || typeof val !== 'object') return;
      const item = val as Record<string, unknown>;
      if (
        typeof item.label === 'string' &&
        item.label.trim().length > 0 &&
        Array.isArray(item.intervals) &&
        item.intervals.length === 12 &&
        item.intervals.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= -12 && n <= 12)
      ) {
        clean[k] = { label: item.label.trim(), intervals: item.intervals };
      }
    });
    const harmonskaA3Key = 'coceski-terca-harmonska-a3-v1';
    if (localStorage.getItem(harmonskaA3Key) !== '1') {
      const hm = clean['builtin-harmonska'];
      if (hm && hm.intervals[9] === 4) {
        const nextIntervals = [...hm.intervals];
        nextIntervals[9] = 3;
        clean['builtin-harmonska'] = { label: hm.label, intervals: nextIntervals };
        localStorage.setItem(BUILTIN_OVERRIDES_KEY, JSON.stringify(clean));
      }
      localStorage.setItem(harmonskaA3Key, '1');
    }
    const srpskiLabelKey = 'coceski-terca-srpski-label-v1';
    if (localStorage.getItem(srpskiLabelKey) !== '1') {
      const sr = clean['builtin-srbski'];
      if (sr && sr.label.toLowerCase() === 'srbski') {
        clean['builtin-srbski'] = { label: 'Srpski', intervals: sr.intervals };
        localStorage.setItem(BUILTIN_OVERRIDES_KEY, JSON.stringify(clean));
      }
      localStorage.setItem(srpskiLabelKey, '1');
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveBuiltinOverrides(overrides: Record<string, BuiltinPresetOverride>): void {
  try {
    localStorage.setItem(BUILTIN_OVERRIDES_KEY, JSON.stringify(overrides));
  } catch {
    // ignore
  }
}

export function loadHiddenBuiltins(): string[] {
  clearOldPresetStorageOnce();
  try {
    const raw = localStorage.getItem(HIDDEN_BUILTINS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveHiddenBuiltins(ids: string[]): void {
  try {
    localStorage.setItem(HIDDEN_BUILTINS_KEY, JSON.stringify(ids));
  } catch {
    // ignore
  }
}
