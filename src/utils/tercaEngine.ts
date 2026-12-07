export type HarmonyCalcMode = 'DIATONIC' | 'CHROMATIC';

export interface ScaleDef {
  id: string;
  label: string;
  pattern: number[];
  /** Per-semitone (0..11 relative to Tonalitet) interval offset (-12..+12). 0 = no harmony. */
  intervals?: number[];
  note: string;
  custom?: boolean;
  recordId?: string;
}

export interface IntervalDef {
  id: string;
  label: string;
  short: string;
  diatonic: number;
  chromatic: number;
  desc: string;
}

export interface SlotConfig {
  key: string;
  scale: string;
  interval: string;
  mode: HarmonyCalcMode;
  harmonyChannel: number;
  midiChannel: number;
  transpose: number;
  octaveShift: number;
  harmonyPct: number;
}

export interface SavedSlot {
  id: string;
  cfg: SlotConfig;
}

export const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'H'] as const;

export const KEY_TO_PC: Record<string, number> = {
  C: 0,
  'C#': 1,
  D: 2,
  'D#': 3,
  E: 4,
  F: 5,
  'F#': 6,
  G: 7,
  'G#': 8,
  A: 9,
  'A#': 10,
  H: 11,
};

export const WHITE_KEYS = ['C', 'D', 'E', 'F', 'G', 'A', 'H'] as const;
export const BLACK_KEYS = ['C#', 'D#', 'F#', 'G#', 'A#'] as const;

// Prazna lista — korisnikot sam si pravi i zacuvuva skali po negov izbor
export const DEFAULT_SCALES: ScaleDef[] = [];

export const DEFAULT_INTERVALS: IntervalDef[] = [
  { id: 'terca-gorna', label: 'Terca Gore', short: '3+', diatonic: 2, chromatic: 4, desc: 'Terca nagore' },
  { id: 'terca-dolna', label: 'Terca Dole', short: '3-', diatonic: -2, chromatic: -4, desc: 'Terca nadolu' },
  { id: 'dvojna', label: 'Dvojna Terca', short: '3±', diatonic: 2, chromatic: 4, desc: 'Gore + Dole' },
];

export type ScaleTemplatePreset = 'major-up' | 'major-down' | 'minor-up' | 'minor-down' | 'zero';

export function buildScaleIntervalsFromPreset(preset: ScaleTemplatePreset): number[] {
  switch (preset) {
    case 'major-up':
      return [4, 0, 3, 0, 3, 4, 0, 4, 0, 3, 0, 3];
    case 'major-down':
      return [-3, 0, -3, 0, -4, -3, 0, -3, 0, -4, 0, -4];
    case 'minor-up':
      return [3, 0, 3, 4, 0, 3, 0, 3, 4, 0, 4, 0];
    case 'minor-down':
      return [-4, 0, -4, -3, 0, -3, 0, -4, -3, 0, -3, 0];
    case 'zero':
    default:
      return Array(12).fill(0);
  }
}

export function extractScaleIntervals(scale: ScaleDef, intervalId: string): number[] {
  if (scale.intervals && scale.intervals.length === 12) {
    return scale.intervals.map((v) =>
      intervalId === 'terca-dolna' ? -v : v
    );
  }

  const pat = [...new Set(scale.pattern)].sort((a, b) => a - b);
  if (pat.length < 2) return Array(12).fill(0);

  const diatonicStep = intervalId === 'terca-dolna' ? -2 : 2;
  const result = Array(12).fill(0);

  for (let idx = 0; idx < pat.length; idx++) {
    const step = pat[idx];
    let targetIdx = idx + diatonicStep;
    let octaveOffset = 0;
    while (targetIdx < 0) {
      targetIdx += pat.length;
      octaveOffset -= 12;
    }
    while (targetIdx >= pat.length) {
      targetIdx -= pat.length;
      octaveOffset += 12;
    }
    result[step] = pat[targetIdx] + octaveOffset - step;
  }

  return result;
}

export function derivePatternFromIntervals(intervals: number[]): number[] {
  const active = intervals
    .map((val, idx) => (val !== 0 ? idx : -1))
    .filter((idx) => idx >= 0);
  return active.length > 0 ? active : [0];
}

export function formatMidiNote(midi: number): string {
  return `${KEY_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

export function pitchClass(midi: number): number {
  return ((midi % 12) + 12) % 12;
}

export interface HarmonyEngineSettings {
  keyName: string;
  scaleId: string;
  intervalId: string;
  mode: HarmonyCalcMode;
  harmonyOn: boolean;
  harmonyChannel: number;
  midiChannel: number;
  harmonyPct: number;
  sameVel: boolean;
  transpose: number;
  octaveShift: number;
  synthOn: boolean;
  allScales: ScaleDef[];
  allIntervals: IntervalDef[];
}

export function computeHarmony(midiNote: number, cfg: HarmonyEngineSettings): number[] {
  if (!cfg.harmonyOn) return [];

  const scale = cfg.allScales.find((s) => s.id === cfg.scaleId) ?? cfg.allScales[0];
  if (!scale) return [];
  const rootPc = KEY_TO_PC[cfg.keyName] ?? 0;
  const shift = cfg.transpose + cfg.octaveShift * 12;
  const iv = cfg.allIntervals.find((item) => item.id === cfg.intervalId);

  let raw: (number | undefined)[];

  if (scale.intervals && scale.intervals.length === 12) {
    const relPc = (((midiNote - rootPc) % 12) + 12) % 12;
    const corr = scale.intervals[relPc] ?? 0;
    if (corr === 0) {
      raw = [];
    } else if (cfg.intervalId === 'dvojna') {
      raw = [midiNote + corr, midiNote - corr];
    } else {
      raw = [midiNote + corr];
    }
  } else if (cfg.mode === 'CHROMATIC') {
    const chrom = iv?.chromatic ?? 4;
    raw = cfg.intervalId === 'dvojna' ? [midiNote + 4, midiNote - 4] : [midiNote + chrom];
  } else {
    const scaleNotes: number[] = [];
    for (let oct = -1; oct <= 10; oct += 1) {
      for (const step of scale.pattern) {
        scaleNotes.push(rootPc + oct * 12 + step);
      }
    }

    const exactIdx = scaleNotes.indexOf(midiNote);

    const resolveStep = (diatonicSteps: number, fallbackChromatic: number): number => {
      if (exactIdx !== -1) {
        const target = scaleNotes[exactIdx + diatonicSteps];
        if (typeof target === 'number') return target;
      }

      if (diatonicSteps === 0) return midiNote;
      const minGap = Math.abs(diatonicSteps) === 2 ? 3 : 1;
      const desired = midiNote + fallbackChromatic;

      let bestNote = desired;
      let bestScore = Infinity;
      for (const candidate of scaleNotes) {
        const diff = candidate - midiNote;
        if (diatonicSteps > 0 && diff < minGap) continue;
        if (diatonicSteps < 0 && diff > -minGap) continue;
        const score = Math.abs(candidate - desired);
        if (score < bestScore) {
          bestScore = score;
          bestNote = candidate;
        }
      }
      return bestNote;
    };

    if (cfg.intervalId === 'dvojna') {
      raw = [resolveStep(2, 4), resolveStep(-2, -4)];
    } else {
      const diatonic = iv?.diatonic ?? 2;
      const chromatic = iv?.chromatic ?? 4;
      raw = [resolveStep(diatonic, chromatic)];
    }
  }

  return raw
    .filter((n): n is number => typeof n === 'number')
    .map((n) => Math.max(0, Math.min(127, n + shift)))
    .filter((n) => n !== midiNote);
}

const PRESETS_KEY = 'coceski-terca-presets-v2';
const SCALES_KEY = 'coceski-terca-custom-scales-v2';

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, val: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore storage errors
  }
}

function isValidSlotConfig(v: unknown): v is SlotConfig {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.key === 'string' &&
    typeof c.scale === 'string' &&
    typeof c.interval === 'string' &&
    (c.mode === 'DIATONIC' || c.mode === 'CHROMATIC') &&
    typeof c.harmonyChannel === 'number' &&
    typeof c.midiChannel === 'number' &&
    typeof c.transpose === 'number' &&
    typeof c.octaveShift === 'number' &&
    typeof c.harmonyPct === 'number'
  );
}

export function loadSavedSlots(): Record<number, SavedSlot> {
  const data = readJson(PRESETS_KEY);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const result: Record<number, SavedSlot> = {};
  Object.entries(data as Record<string, unknown>).forEach(([k, val]) => {
    if (!val || typeof val !== 'object') return;
    const item = val as Record<string, unknown>;
    const idx = Number(k);
    if (
      Number.isInteger(idx) &&
      idx >= 0 &&
      idx < 16 &&
      typeof item.id === 'string' &&
      isValidSlotConfig(item.cfg)
    ) {
      result[idx] = { id: item.id, cfg: item.cfg };
    }
  });
  return result;
}

export function saveSlots(slots: Record<number, SavedSlot>): void {
  writeJson(PRESETS_KEY, slots);
}

function isValidIntervals(v: unknown): v is number[] {
  return (
    Array.isArray(v) &&
    v.length === 12 &&
    v.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= -12 && n <= 12)
  );
}

function isValidScale(v: unknown): v is ScaleDef {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  const hasValidIntervals = s.intervals === undefined || isValidIntervals(s.intervals);
  return (
    typeof s.id === 'string' &&
    typeof s.label === 'string' &&
    typeof s.note === 'string' &&
    hasValidIntervals &&
    Array.isArray(s.pattern) &&
    s.pattern.length >= 1 &&
    s.pattern.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 11)
  );
}

export function loadCustomScales(): ScaleDef[] {
  const data = readJson(SCALES_KEY);
  return Array.isArray(data) ? data.filter(isValidScale) : [];
}

export function saveCustomScales(scales: ScaleDef[]): void {
  writeJson(SCALES_KEY, scales);
}
