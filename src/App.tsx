import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Keyboard,
  Minus,
  Music,
  Pencil,
  Plus,
  Radio,
  RotateCcw,
  Save,
  Settings,
  Trash2,
  TriangleAlert,
  Volume2,
  X,
} from 'lucide-react';
import { KeyRound } from 'lucide-react';
import {
  LICENSE_TEXTS,
  LICENSE_WARNINGS,
  activateLicenseCode,
  deactivateLicense,
  loadSavedLicense,
} from './license';
import {
  BUILTIN_PRESETS,
  BuiltinPresetOverride,
  builtinPresetToScaleDef,
  cleanDuplicates,
  clearOldPresetStorageOnce,
  deduplicatePresetsByName,
  loadBuiltinOverrides,
  loadHiddenBuiltins,
  presetToIntervalArray,
  saveBuiltinOverrides,
  saveHiddenBuiltins,
} from './presets';
import { AppLang, TRANSLATIONS, loadLang, saveLang } from './utils/i18n';
import {
  BLACK_KEYS,
  DEFAULT_INTERVALS,
  DEFAULT_SCALES,
  HarmonyCalcMode,
  HarmonyEngineSettings,
  KEY_NAMES,
  KEY_TO_PC,
  SavedSlot,
  ScaleDef,
  ScaleTemplatePreset,
  SlotConfig,
  WHITE_KEYS,
  buildScaleIntervalsFromPreset,
  computeHarmony,
  derivePatternFromIntervals,
  extractScaleIntervals,
  formatMidiNote,
  loadCustomScales,
  loadSavedSlots,
  pitchClass,
  saveCustomScales,
  saveSlots,
} from './utils/tercaEngine';

interface MonitorItem {
  id: number;
  time: string;
  text: string;
  kind: 'in' | 'out' | 'sys';
}

interface SynthVoice {
  osc1: OscillatorNode;
  osc2: OscillatorNode;
  gain: GainNode;
  baseVol: number;
  isHarm: boolean;
}

interface SynthContextState {
  ctx: AudioContext;
  master: GainNode;
  voices: Map<string, SynthVoice>;
}

interface ActiveNoteEntry {
  harmonies: number[];
  harmChannel: number;
  origChannel: number;
  sentThru: boolean;
  source: 'midi' | 'screen';
}

type MaxNotesOption = '1' | '2' | '4' | '6' | '8' | 'unlimited';
type NotePriorityOption = 'last' | 'first';

interface MidiPortItem {
  id: string;
  name: string;
}

interface AndroidMidiBridgeApi {
  isSupported?: () => boolean;
  getDevicesJson?: () => string;
  selectInput?: (id: string) => void;
  selectOutput?: (id: string) => void;
  sendMidi?: (status: number, d1: number, d2: number) => void;
}

declare global {
  interface Window {
    AndroidMidi?: AndroidMidiBridgeApi;
    __onAndroidMidi?: (status: number, d1: number, d2: number) => void;
    __onAndroidMidiBatch?: (batch: [number, number, number][]) => void;
    __onAndroidMidiDevices?: () => void;
  }
}

const getWhiteKeyCountBefore = (keyName: string): number => {
  const idx = KEY_NAMES.indexOf(keyName as (typeof KEY_NAMES)[number]);
  return WHITE_KEYS.filter((wk) => KEY_NAMES.indexOf(wk) < idx).length;
};

// Smooth perceptual taper so 0%..100% increases gradually instead of jumping at low %
const harmonyGainCurve = (pct: number): number => {
  if (pct <= 0) return 0;
  const t = Math.max(0, Math.min(1, pct / 100));
  return Math.pow(t, 2.2);
};

const computeHarmonyVelocity = (
  playedVel: number,
  harmonyPct: number,
  sameVel: boolean
): number => {
  if (harmonyPct <= 0) return 0;
  const clampedPlayed = Math.max(1, Math.min(127, playedVel));
  if (sameVel) return clampedPlayed;
  const t = Math.max(0, Math.min(1, harmonyPct / 100));
  const curved = Math.pow(t, 2.0);
  return Math.max(1, Math.min(127, Math.round(clampedPlayed * curved)));
};

const harmonyCc11Value = (pct: number): number => {
  const t = Math.max(0, Math.min(1, pct / 100));
  return Math.round(Math.pow(t, 1.8) * 127);
};

export default function App() {
  const [lang, setLang] = useState<AppLang>(() => loadLang());
  const t = TRANSLATIONS[lang];
  const licText = LICENSE_TEXTS[lang];

  const [licensedCode, setLicensedCode] = useState<string | null>(() => loadSavedLicense());
  const [licenseInput, setLicenseInput] = useState<string>('');
  const [licenseError, setLicenseError] = useState<string>('');
  const [licenseDeactivatedNotice, setLicenseDeactivatedNotice] = useState<boolean>(false);
  const [confirmLicenseAction, setConfirmLicenseAction] = useState<'deactivate' | 'delete' | null>(null);

  const [keyName, setKeyName] = useState<string>('G');
  const [scaleId, setScaleId] = useState<string>('');
  const [intervalId, setIntervalId] = useState<string>('terca-gorna');
  const [mode] = useState<HarmonyCalcMode>('DIATONIC');
  const [harmonyOn, setHarmonyOn] = useState<boolean>(true);
  const [sameInstrument, setSameInstrument] = useState<boolean>(true);
  const [harmonyChannel, setHarmonyChannel] = useState<number>(0);
  const [midiChannel, setMidiChannel] = useState<number>(0);
  const [harmonyPct, setHarmonyPct] = useState<number>(65);
  const [sameVel, setSameVel] = useState<boolean>(false);
  const [transpose, setTranspose] = useState<number>(0);
  const [octaveShift, setOctaveShift] = useState<number>(0);
  const [synthOn, setSynthOn] = useState<boolean>(true);
  const [filterMidiChannel, setFilterMidiChannel] = useState<boolean>(true);
  const [midiThru, setMidiThru] = useState<boolean>(true);
  const [maxNotes, setMaxNotes] = useState<MaxNotesOption>(() => {
    try {
      const raw = localStorage.getItem('coceski-terca-max-notes-v2');
      if (raw === '1' || raw === '2' || raw === '4' || raw === '6' || raw === '8' || raw === 'unlimited') {
        return raw;
      }
    } catch {
      // ignore
    }
    return '1';
  });
  const [notePriority, setNotePriority] = useState<NotePriorityOption>(() => {
    try {
      const raw = localStorage.getItem('coceski-terca-note-priority');
      if (raw === 'last' || raw === 'first') return raw;
    } catch {
      // ignore
    }
    return 'first';
  });

  const [editOpen, setEditOpen] = useState<boolean>(false);
  const [guideOpen, setGuideOpen] = useState<boolean>(false);
  const [scaleCreatorOpen, setScaleCreatorOpen] = useState<boolean>(false);

  const [page, setPage] = useState<number>(1);
  const [editPage, setEditPage] = useState<number>(1);

  const [builtinOverrides, setBuiltinOverrides] = useState<Record<string, BuiltinPresetOverride>>(
    () => loadBuiltinOverrides()
  );
  const [hiddenBuiltins, setHiddenBuiltins] = useState<string[]>(() => loadHiddenBuiltins());
  const [customScales, setCustomScales] = useState<ScaleDef[]>([]);
  const [savedSlots, setSavedSlots] = useState<Record<number, SavedSlot>>({});

  const [newScaleName, setNewScaleName] = useState<string>('Moja skala 1');
  const [newScaleIntervals, setNewScaleIntervals] = useState<number[]>(() =>
    buildScaleIntervalsFromPreset('zero')
  );
  const [editingScaleRecordId, setEditingScaleRecordId] = useState<string | null>(null);
  const [livePreviewCustom, setLivePreviewCustom] = useState<boolean>(true);

  const [statusMsg, setStatusMsg] = useState<string>('');
  const [midiInputs, setMidiInputs] = useState<MidiPortItem[]>([]);
  const [midiOutputs, setMidiOutputs] = useState<MidiPortItem[]>([]);
  const [selectedInputId, setSelectedInputId] = useState<string>('');
  const [selectedOutputId, setSelectedOutputId] = useState<string>('');
  const [midiStatus, setMidiStatus] = useState<'checking' | 'ok' | 'ready' | 'no'>('checking');
  const [midiMessage, setMidiMessage] = useState<string>('');

  const [heldNotes, setHeldNotes] = useState<number[]>([]);
  const [activeHarmonies, setActiveHarmonies] = useState<number[]>([]);
  const [lastPlayed, setLastPlayed] = useState<number | null>(null);
  const [lastHarm, setLastHarm] = useState<number | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [monitorLogs, setMonitorLogs] = useState<MonitorItem[]>([]);
  const [holdingSlot, setHoldingSlot] = useState<number | null>(null);

  const builtinScales = useMemo<ScaleDef[]>(
    () =>
      BUILTIN_PRESETS.filter((p) => !hiddenBuiltins.includes(p.id)).map((preset) =>
        builtinPresetToScaleDef(preset, builtinOverrides[preset.id], t.correctionLabel)
      ),
    [hiddenBuiltins, builtinOverrides, t.correctionLabel]
  );

  const savedAllScales = useMemo(
    () => deduplicatePresetsByName([...DEFAULT_SCALES, ...builtinScales, ...customScales]),
    [builtinScales, customScales]
  );

  const draftPreviewScale = useMemo<ScaleDef>(
    () => ({
      id: '__draft_preview__',
      label: newScaleName.trim() || 'Nova skala',
      pattern: derivePatternFromIntervals(newScaleIntervals),
      intervals: newScaleIntervals,
      note: 'Korekcija',
      custom: true,
    }),
    [newScaleName, newScaleIntervals]
  );

  const effectiveAllScales = useMemo(
    () =>
      scaleCreatorOpen && livePreviewCustom
        ? [...savedAllScales, draftPreviewScale]
        : savedAllScales,
    [savedAllScales, scaleCreatorOpen, livePreviewCustom, draftPreviewScale]
  );

  const effectiveScaleId =
    scaleCreatorOpen && livePreviewCustom ? draftPreviewScale.id : scaleId;

  const allScales = savedAllScales;
  const allIntervals = DEFAULT_INTERVALS;
  const activeScale = useMemo<ScaleDef | null>(
    () =>
      effectiveAllScales.find((s) => s.id === effectiveScaleId) ??
      savedAllScales.find((s) => s.id === scaleId) ??
      savedAllScales[0] ??
      null,
    [effectiveAllScales, effectiveScaleId, savedAllScales, scaleId]
  );
  const activeInterval = useMemo(
    () => allIntervals.find((iv) => iv.id === intervalId) ?? DEFAULT_INTERVALS[0],
    [allIntervals, intervalId]
  );
  const scalePitchSet = useMemo(
    () =>
      activeScale
        ? new Set(activeScale.pattern.map((step) => ((KEY_TO_PC[keyName] ?? 0) + step) % 12))
        : new Set<number>(),
    [activeScale, keyName]
  );

  const hasMidiOut = Boolean(selectedOutputId);
  const effectiveSynthOn = synthOn && !hasMidiOut;
  const effectiveHarmonyChannel = sameInstrument ? midiChannel : harmonyChannel;

  const selectedOutputName = useMemo(
    () => midiOutputs.find((o) => o.id === selectedOutputId)?.name || '',
    [midiOutputs, selectedOutputId]
  );

  const targetInstrumentLabel = useMemo(() => {
    if (!selectedOutputName) return t.builtinSynthShort;
    const lower = selectedOutputName.toLowerCase();
    if (lower.includes('kontakt')) return selectedOutputName;
    if (lower.includes('loopmidi')) return 'Kontakt 8';
    return selectedOutputName;
  }, [selectedOutputName, t.builtinSynthShort]);

  const tercaStatusText = sameInstrument
    ? `${t.sameInstStatusPrefix} (CH ${midiChannel + 1}) - ${targetInstrumentLabel}`
    : `${t.separateChStatusPrefix} CH ${effectiveHarmonyChannel + 1} (${t.origShort} CH ${
        midiChannel + 1
      }) - ${targetInstrumentLabel}`;

  const settingsRef = useRef<HarmonyEngineSettings>({
    keyName,
    scaleId: effectiveScaleId,
    intervalId,
    mode,
    harmonyOn,
    harmonyChannel: effectiveHarmonyChannel,
    midiChannel,
    harmonyPct,
    sameVel,
    transpose,
    octaveShift,
    synthOn: effectiveSynthOn,
    allScales: effectiveAllScales,
    allIntervals,
  });

  useEffect(() => {
    settingsRef.current = {
      keyName,
      scaleId: effectiveScaleId,
      intervalId,
      mode,
      harmonyOn,
      harmonyChannel: effectiveHarmonyChannel,
      midiChannel,
      harmonyPct,
      sameVel,
      transpose,
      octaveShift,
      synthOn: effectiveSynthOn,
      allScales: effectiveAllScales,
      allIntervals,
    };
  }, [
    keyName,
    effectiveScaleId,
    intervalId,
    mode,
    harmonyOn,
    effectiveHarmonyChannel,
    midiChannel,
    harmonyPct,
    sameVel,
    transpose,
    octaveShift,
    effectiveSynthOn,
    effectiveAllScales,
    allIntervals,
  ]);

  const activeMidiOutRef = useRef<MIDIOutput | null>(null);
  const webMidiOutputsRef = useRef<MIDIOutput[]>([]);
  const activeNoteMapRef = useRef<Map<number, ActiveNoteEntry>>(new Map());
  const harmonyRefCountRef = useRef<Map<string, number>>(new Map());
  const harmonyOnAtRef = useRef<Map<string, number>>(new Map());
  const midiRxQueueRef = useRef<[number, number, number][]>([]);
  const midiRxDrainingRef = useRef<boolean>(false);
  const logCounterRef = useRef<number>(0);
  const synthRef = useRef<SynthContextState | null>(null);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdTriggeredRef = useRef<boolean>(false);
  const midiAccessRef = useRef<MIDIAccess | null>(null);
  const syncPortsRef = useRef<() => void>(() => {});
  const selectedInputRef = useRef<string>('');
  const selectedOutputRef = useRef<string>('');
  const filterMidiChannelRef = useRef<boolean>(true);
  const midiThruRef = useRef<boolean>(true);
  const maxNotesRef = useRef<MaxNotesOption>(maxNotes);
  const notePriorityRef = useRef<NotePriorityOption>(notePriority);
  const tRef = useRef(t);

  useEffect(() => {
    tRef.current = t;
    saveLang(lang);
  }, [lang, t]);

  useEffect(() => {
    maxNotesRef.current = maxNotes;
    try {
      localStorage.setItem('coceski-terca-max-notes-v2', maxNotes);
    } catch {
      // ignore
    }
  }, [maxNotes]);

  useEffect(() => {
    notePriorityRef.current = notePriority;
    try {
      localStorage.setItem('coceski-terca-note-priority', notePriority);
    } catch {
      // ignore
    }
  }, [notePriority]);

  useEffect(() => {
    filterMidiChannelRef.current = filterMidiChannel;
  }, [filterMidiChannel]);

  useEffect(() => {
    midiThruRef.current = midiThru;
  }, [midiThru]);

  useEffect(() => {
    selectedInputRef.current = selectedInputId;
    if (selectedInputId && window.AndroidMidi?.selectInput) {
      window.AndroidMidi.selectInput(selectedInputId);
    }
    syncPortsRef.current();
  }, [selectedInputId]);

  useEffect(() => {
    selectedOutputRef.current = selectedOutputId;
    if (selectedOutputId && window.AndroidMidi?.selectOutput) {
      window.AndroidMidi.selectOutput(selectedOutputId);
    }
    if (selectedOutputId && synthRef.current) {
      synthRef.current.voices.forEach((v) => {
        try {
          v.osc1.stop();
          v.osc2.stop();
        } catch {
          // ignore
        }
      });
      synthRef.current.voices.clear();
    }
  }, [selectedOutputId]);

  useEffect(() => {
    const inName = (midiInputs.find((i) => i.id === selectedInputId)?.name || '').toLowerCase();
    const outName = (midiOutputs.find((o) => o.id === selectedOutputId)?.name || '').toLowerCase();
    if (!outName) {
      midiThruRef.current = false;
      setMidiThru(false);
      return;
    }
    if (
      outName.includes('loopmidi') ||
      outName.includes('kontakt') ||
      outName.includes('vst') ||
      outName.includes('wavetable') ||
      outName.includes('virtual') ||
      outName.includes('iac')
    ) {
      midiThruRef.current = true;
      setMidiThru(true);
    } else if (inName && inName.slice(0, 6) === outName.slice(0, 6)) {
      midiThruRef.current = false;
      setMidiThru(false);
    } else if (inName) {
      midiThruRef.current = true;
      setMidiThru(true);
    }
  }, [selectedInputId, selectedOutputId, midiInputs, midiOutputs]);

  const appendLog = useCallback((text: string, kind: 'in' | 'out' | 'sys' = 'in') => {
    const id = ++logCounterRef.current;
    const time = new Date().toLocaleTimeString('mk-MK', { hour12: false });
    setMonitorLogs((prev) => [{ id, time, text, kind }, ...prev].slice(0, 20));
  }, []);

  const ensureSynth = useCallback((): SynthContextState | null => {
    if (synthRef.current) return synthRef.current;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    const master = ctx.createGain();
    master.gain.value = 0.55;
    master.connect(ctx.destination);
    const state: SynthContextState = { ctx, master, voices: new Map() };
    synthRef.current = state;
    return state;
  }, []);

  const synthNoteOn = useCallback(
    (midi: number, velocity: number, isHarm: boolean) => {
      const s = ensureSynth();
      if (!s) return;
      if (s.ctx.state === 'suspended') {
        void s.ctx.resume();
      }
      const freq = 440 * Math.pow(2, (midi - 69) / 12);
      const now = s.ctx.currentTime;
      const gain = s.ctx.createGain();
      const baseVol = (velocity / 127) * (isHarm ? 0.28 : 0.32);
      const scale = isHarm
        ? settingsRef.current.sameVel
          ? 1
          : harmonyGainCurve(settingsRef.current.harmonyPct)
        : 1;

      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(baseVol * scale, now + 0.012);
      gain.gain.setValueAtTime(baseVol * scale, now + 0.25);

      const osc1 = s.ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = freq;

      const osc2 = s.ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.value = freq;

      const filter = s.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 2400;
      filter.Q.value = 1.2;

      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(gain);
      gain.connect(s.master);

      osc1.start(now);
      osc2.start(now);
      s.voices.set(`${midi}:${isHarm ? 'h' : 'm'}`, { osc1, osc2, gain, baseVol, isHarm });
    },
    [ensureSynth]
  );

  const synthNoteOff = useCallback((midi: number, isHarm: boolean) => {
    const s = synthRef.current;
    if (!s) return;
    const key = `${midi}:${isHarm ? 'h' : 'm'}`;
    const v = s.voices.get(key);
    if (!v) return;
    const now = s.ctx.currentTime;
    try {
      v.gain.gain.cancelScheduledValues(now);
      v.gain.gain.setValueAtTime(v.gain.gain.value, now);
      v.gain.gain.linearRampToValueAtTime(0, now + 0.08);
      v.osc1.stop(now + 0.1);
      v.osc2.stop(now + 0.1);
    } catch {
      // ignore
    }
    s.voices.delete(key);
  }, []);

  const sendRawMidi = useCallback((bytes: number[]) => {
    const out = activeMidiOutRef.current;
    if (out) {
      try {
        out.send(bytes);
      } catch {
        // ignore
      }
      return;
    }
    if (window.AndroidMidi?.sendMidi && bytes.length >= 2) {
      try {
        window.AndroidMidi.sendMidi(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0);
      } catch {
        // ignore
      }
    }
  }, []);

  // Smoothly update live harmony gain on held synth notes and CC 11 on separate harmony MIDI channel
  useEffect(() => {
    const s = synthRef.current;
    if (s) {
      const now = s.ctx.currentTime;
      const scale = sameVel ? 1 : harmonyGainCurve(harmonyPct);
      s.voices.forEach((v) => {
        if (v.isHarm) {
          try {
            v.gain.gain.setTargetAtTime(v.baseVol * scale, now, 0.02);
          } catch {
            // ignore
          }
        }
      });
    }
    if (selectedOutputId && !sameInstrument && effectiveHarmonyChannel !== midiChannel) {
      sendRawMidi([0xb0 | effectiveHarmonyChannel, 11, harmonyCc11Value(harmonyPct)]);
    }
  }, [
    harmonyPct,
    sameVel,
    sameInstrument,
    effectiveHarmonyChannel,
    midiChannel,
    selectedOutputId,
    sendRawMidi,
  ]);

  const syncActiveHarmonyDisplay = useCallback(() => {
    const notes = new Set<number>();
    harmonyRefCountRef.current.forEach((count, key) => {
      if (count > 0) {
        const noteNum = Number(key.split(':')[1]);
        if (Number.isFinite(noteNum)) notes.add(noteNum);
      }
    });
    setActiveHarmonies(Array.from(notes));
  }, []);

  const releaseNoteVoices = useCallback(
    (midi: number, source: 'midi' | 'screen') => {
      const entry = activeNoteMapRef.current.get(midi);
      if (!entry && source === 'midi') {
        return [];
      }
      const harmonies = entry?.harmonies || [];
      const harmCh = entry?.harmChannel ?? settingsRef.current.harmonyChannel;
      const origCh = entry?.origChannel ?? settingsRef.current.midiChannel;
      const effSource = entry?.source ?? source;
      const shouldSendOrigOff = effSource === 'screen' || Boolean(entry?.sentThru);

      activeNoteMapRef.current.delete(midi);
      setHeldNotes(Array.from(activeNoteMapRef.current.keys()));

      if (shouldSendOrigOff) {
        const stillUsedByHarmOnSameCh =
          (harmonyRefCountRef.current.get(`${origCh}:${midi}`) ?? 0) > 0;
        if (!stillUsedByHarmOnSameCh) {
          sendRawMidi([128 + origCh, midi, 0]);
        }
      }

      const stoppedHarmonies: number[] = [];
      harmonies.forEach((h) => {
        const refKey = `${harmCh}:${h}`;
        const count = harmonyRefCountRef.current.get(refKey) ?? 0;
        if (count <= 1) {
          harmonyRefCountRef.current.delete(refKey);
          harmonyOnAtRef.current.delete(refKey);
          stoppedHarmonies.push(h);
          const origEntryForH = activeNoteMapRef.current.get(h);
          const stillHeldViaThruOnSameCh = Boolean(
            origEntryForH && origEntryForH.sentThru && origEntryForH.origChannel === harmCh
          );
          if (!stillHeldViaThruOnSameCh) {
            sendRawMidi([128 + harmCh, h, 0]);
          }
          synthNoteOff(h, true);
        } else {
          harmonyRefCountRef.current.set(refKey, count - 1);
        }
      });

      syncActiveHarmonyDisplay();
      synthNoteOff(midi, false);

      return stoppedHarmonies;
    },
    [sendRawMidi, syncActiveHarmonyDisplay, synthNoteOff]
  );

  const releaseHeldHarmoniesOnSustainUp = useCallback(() => {
    const toStop = new Map<string, { harmCh: number; h: number }>();

    activeNoteMapRef.current.forEach((entry) => {
      entry.harmonies.forEach((h) => {
        toStop.set(`${entry.harmChannel}:${h}`, { harmCh: entry.harmChannel, h });
      });
    });

    harmonyRefCountRef.current.forEach((_, refKey) => {
      const [chStr, noteStr] = refKey.split(':');
      const harmCh = Number(chStr);
      const h = Number(noteStr);
      if (Number.isFinite(harmCh) && Number.isFinite(h)) {
        toStop.set(refKey, { harmCh, h });
      }
    });

    harmonyOnAtRef.current.forEach((_, refKey) => {
      const [chStr, noteStr] = refKey.split(':');
      const harmCh = Number(chStr);
      const h = Number(noteStr);
      if (Number.isFinite(harmCh) && Number.isFinite(h)) {
        toStop.set(refKey, { harmCh, h });
      }
    });

    if (toStop.size === 0 && activeNoteMapRef.current.size === 0) return;

    toStop.forEach(({ harmCh, h }) => {
      sendRawMidi([128 + harmCh, h, 0]);
      synthNoteOff(h, true);
    });

    harmonyRefCountRef.current.clear();
    harmonyOnAtRef.current.clear();
    activeNoteMapRef.current.clear();
    setHeldNotes([]);
    syncActiveHarmonyDisplay();
    appendLog('CC 64 = 0 → All tercia notes OFF & map cleared', 'sys');
  }, [appendLog, sendRawMidi, syncActiveHarmonyDisplay, synthNoteOff]);

  const handleNoteOn = useCallback(
    (midi: number, velocity: number, source: 'midi' | 'screen') => {
      const start = performance.now();
      const cfg = settingsRef.current;

      if (activeNoteMapRef.current.has(midi)) {
        releaseNoteVoices(midi, source);
      }

      const maxLimit =
        maxNotesRef.current === 'unlimited' ? null : Number(maxNotesRef.current);
      if (maxLimit !== null && activeNoteMapRef.current.size >= maxLimit) {
        if (maxLimit === 1 || notePriorityRef.current === 'last') {
          while (activeNoteMapRef.current.size >= maxLimit) {
            const oldestNote = activeNoteMapRef.current.keys().next().value;
            if (oldestNote === undefined) break;
            const oldestSource = activeNoteMapRef.current.get(oldestNote)?.source ?? source;
            releaseNoteVoices(oldestNote, oldestSource);
          }
        } else {
          return;
        }
      }

      const rawHarmonies = computeHarmony(midi, cfg);
      const sendOrig = source === 'screen' || midiThruRef.current;
      const harmCh = cfg.harmonyChannel;
      const origCh = cfg.midiChannel;
      const harmVel = computeHarmonyVelocity(velocity, cfg.harmonyPct, cfg.sameVel);
      const playedHarmonies = harmVel > 0 ? rawHarmonies : [];

      activeNoteMapRef.current.set(midi, {
        harmonies: playedHarmonies,
        harmChannel: harmCh,
        origChannel: origCh,
        sentThru: midiThruRef.current,
        source,
      });
      setHeldNotes(Array.from(activeNoteMapRef.current.keys()));
      setLastPlayed(midi);
      setLastHarm(playedHarmonies[0] ?? null);

      if (sendOrig) {
        sendRawMidi([144 + origCh, midi, velocity]);
      }

      if (harmCh !== origCh && playedHarmonies.length > 0 && !cfg.sameVel) {
        sendRawMidi([0xb0 | harmCh, 11, harmonyCc11Value(cfg.harmonyPct)]);
      }

      playedHarmonies.forEach((h) => {
        const refKey = `${harmCh}:${h}`;
        const prevCount = harmonyRefCountRef.current.get(refKey) ?? 0;
        harmonyRefCountRef.current.set(refKey, prevCount + 1);
        harmonyOnAtRef.current.set(refKey, Date.now());
        sendRawMidi([144 + harmCh, h, harmVel]);
      });

      syncActiveHarmonyDisplay();

      if (cfg.synthOn) {
        synthNoteOn(midi, velocity, false);
        playedHarmonies.forEach((h) => {
          synthNoteOn(h, velocity, true);
        });
      }

      const elapsed = Math.round(performance.now() - start);
      setLatencyMs(elapsed);
      appendLog(
        `NOTE ON ${formatMidiNote(midi)} (${midi}) → ${
          playedHarmonies.map((h) => formatMidiNote(h)).join(', ') || '—'
        }`,
        'in'
      );
      if (playedHarmonies.length > 0) {
        appendLog(
          `OUT CH${harmCh + 1}: ${playedHarmonies
            .map((h) => formatMidiNote(h))
            .join(', ')} • ${elapsed} ms`,
          'out'
        );
      }
    },
    [appendLog, releaseNoteVoices, sendRawMidi, syncActiveHarmonyDisplay, synthNoteOn]
  );

  const handleNoteOff = useCallback(
    (midi: number, source: 'midi' | 'screen') => {
      const stoppedHarmonies = releaseNoteVoices(midi, source);
      appendLog(
        `NOTE OFF ${formatMidiNote(midi)} → off ${
          stoppedHarmonies.map((h) => formatMidiNote(h)).join(', ') || '—'
        }`,
        'in'
      );
    },
    [appendLog, releaseNoteVoices]
  );

  const handleIncomingMidiData = useCallback(
    (status: number, d1: number, d2: number) => {
      // Ignore System Common / Real-Time (MIDI Clock 0xF8, Active Sensing 0xFE, SysEx, etc.)
      if (status >= 0xf0) return;

      const cmd = status & 0xf0;
      const inCh = status & 0x0f;
      const cfg = settingsRef.current;

      if (inCh === 9) return;
      if (cfg.harmonyChannel !== cfg.midiChannel && inCh === cfg.harmonyChannel) return;
      if (filterMidiChannelRef.current && inCh !== cfg.midiChannel) return;

      // Only process Note ON (0x90), Note OFF (0x80), and CC 64 Sustain (0xB0 with d1 === 64).
      // Ignore Aftertouch (0xA0, 0xD0), Pitch Bend (0xE0), Program Change (0xC0), and other CCs.
      if (cmd === 0x90 && d2 > 0) {
        handleNoteOn(d1, d2, 'midi');
      } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
        handleNoteOff(d1, 'midi');
      } else if (cmd === 0xb0 && d1 === 64) {
        if (midiThruRef.current) {
          sendRawMidi([0xb0 | cfg.midiChannel, 64, d2]);
        }
        if (!midiThruRef.current || cfg.harmonyChannel !== cfg.midiChannel) {
          sendRawMidi([0xb0 | cfg.harmonyChannel, 64, d2]);
        }
        if (d2 === 0) {
          releaseHeldHarmoniesOnSustainUp();
        }
        appendLog(`CH${inCh + 1} CC 64 = ${d2}`, 'in');
      }
    },
    [appendLog, handleNoteOff, handleNoteOn, releaseHeldHarmoniesOnSustainUp, sendRawMidi]
  );

  const drainMidiQueue = useCallback(() => {
    if (midiRxDrainingRef.current) return;
    midiRxDrainingRef.current = true;
    try {
      while (midiRxQueueRef.current.length > 0) {
        const msg = midiRxQueueRef.current.shift();
        if (msg) {
          handleIncomingMidiData(msg[0], msg[1], msg[2]);
        }
      }
    } finally {
      midiRxDrainingRef.current = false;
    }
  }, [handleIncomingMidiData]);

  const enqueueMidiMessage = useCallback(
    (status: number, d1: number, d2: number) => {
      if (status >= 0xf0) return;
      const cmd = status & 0xf0;
      const keep = cmd === 0x90 || cmd === 0x80 || (cmd === 0xb0 && d1 === 64);
      if (!keep) return;

      midiRxQueueRef.current.push([status, d1, d2]);
      drainMidiQueue();
    },
    [drainMidiQueue]
  );

  const enqueueMidiBatch = useCallback(
    (batch: [number, number, number][]) => {
      if (!Array.isArray(batch) || batch.length === 0) return;
      for (let i = 0; i < batch.length; i++) {
        const msg = batch[i];
        if (!Array.isArray(msg) || msg.length < 2) continue;
        const status = msg[0] ?? 0;
        if (status >= 0xf0) continue;
        const d1 = msg[1] ?? 0;
        const d2 = msg[2] ?? 0;
        const cmd = status & 0xf0;
        if (cmd === 0x90 || cmd === 0x80 || (cmd === 0xb0 && d1 === 64)) {
          midiRxQueueRef.current.push([status, d1, d2]);
        }
      }
      drainMidiQueue();
    },
    [drainMidiQueue]
  );

  // 4-second Watchdog: auto-send Note OFF if any tercia note stays ON > 4 seconds without Note OFF
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      const expired: { refKey: string; harmCh: number; h: number }[] = [];

      harmonyOnAtRef.current.forEach((startedAt, refKey) => {
        if (now - startedAt > 4000) {
          const [chStr, noteStr] = refKey.split(':');
          const harmCh = Number(chStr);
          const h = Number(noteStr);
          if (Number.isFinite(harmCh) && Number.isFinite(h)) {
            expired.push({ refKey, harmCh, h });
          } else {
            harmonyOnAtRef.current.delete(refKey);
          }
        }
      });

      if (expired.length === 0) return;

      expired.forEach(({ refKey, harmCh, h }) => {
        harmonyOnAtRef.current.delete(refKey);
        harmonyRefCountRef.current.delete(refKey);
        sendRawMidi([128 + harmCh, h, 0]);
        synthNoteOff(h, true);
        activeNoteMapRef.current.forEach((entry) => {
          if (entry.harmChannel === harmCh && entry.harmonies.includes(h)) {
            entry.harmonies = entry.harmonies.filter((n) => n !== h);
          }
        });
        appendLog(`Watchdog OFF ${formatMidiNote(h)} (CH${harmCh + 1})`, 'sys');
      });

      syncActiveHarmonyDisplay();
    }, 400);

    return () => clearInterval(timer);
  }, [appendLog, sendRawMidi, syncActiveHarmonyDisplay, synthNoteOff]);

  // Keep Screen Awake while app is open (Screen Wake Lock API)
  useEffect(() => {
    let active = true;
    let sentinel: { release: () => Promise<void> } | null = null;

    const requestWakeLock = async () => {
      if (!active || document.visibilityState !== 'visible') return;
      try {
        const navWithWakeLock = navigator as unknown as {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (navWithWakeLock.wakeLock && !sentinel) {
          sentinel = await navWithWakeLock.wakeLock.request('screen');
        }
      } catch {
        // Ignore if browser/iframe restricts Wake Lock prior to user gesture
      }
    };

    const handleVisibilityOrGesture = () => {
      if (document.visibilityState === 'visible') {
        void requestWakeLock();
      } else {
        sentinel = null;
      }
    };

    void requestWakeLock();
    document.addEventListener('visibilitychange', handleVisibilityOrGesture);
    window.addEventListener('pointerdown', handleVisibilityOrGesture, { passive: true });

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleVisibilityOrGesture);
      window.removeEventListener('pointerdown', handleVisibilityOrGesture);
      if (sentinel) {
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, []);

  const connectMidi = useCallback(async () => {
    const androidMidi = window.AndroidMidi;
    const nav = navigator;

    if (!nav.requestMIDIAccess && androidMidi?.isSupported?.()) {
      setMidiStatus('checking');
      setMidiMessage('');

      const refreshAndroid = () => {
        try {
          const parsed = JSON.parse(androidMidi.getDevicesJson?.() || '{}') as {
            inputs?: MidiPortItem[];
            outputs?: MidiPortItem[];
          };
          const ins = Array.isArray(parsed.inputs) ? parsed.inputs : [];
          const outs = Array.isArray(parsed.outputs) ? parsed.outputs : [];
          setMidiInputs(ins);
          setMidiOutputs(outs);

          if (ins.length > 0 && !ins.some((i) => i.id === selectedInputRef.current)) {
            selectedInputRef.current = ins[0].id;
            setSelectedInputId(ins[0].id);
            androidMidi.selectInput?.(ins[0].id);
          }
          if (ins.length === 0) {
            selectedInputRef.current = '';
            setSelectedInputId('');
          }
          if (outs.length > 0 && !outs.some((o) => o.id === selectedOutputRef.current)) {
            selectedOutputRef.current = outs[0].id;
            setSelectedOutputId(outs[0].id);
            androidMidi.selectOutput?.(outs[0].id);
          }
          if (outs.length === 0) {
            selectedOutputRef.current = '';
            setSelectedOutputId('');
          }

          setMidiStatus(ins.length > 0 || outs.length > 0 ? 'ok' : 'ready');
          if (ins.length === 0 && outs.length === 0) {
            setMidiMessage(tRef.current.msgAndroidOtg);
          }
        } catch {
          setMidiStatus('ready');
        }
      };

      window.__onAndroidMidi = (status: number, d1: number, d2: number) => {
        enqueueMidiMessage(status, d1, d2);
      };
      window.__onAndroidMidiBatch = (batch: [number, number, number][]) => {
        enqueueMidiBatch(batch);
      };
      window.__onAndroidMidiDevices = refreshAndroid;
      syncPortsRef.current = refreshAndroid;
      refreshAndroid();
      appendLog('Android USB MIDI active', 'sys');
      return;
    }

    if (!nav.requestMIDIAccess) {
      setMidiStatus('no');
      setMidiMessage(tRef.current.msgWebMidiUnsupported);
      appendLog('Web MIDI unavailable', 'sys');
      return;
    }

    setMidiStatus('checking');
    setMidiMessage('');
    try {
      const access = await nav.requestMIDIAccess({ sysex: false });
      midiAccessRef.current = access;

      const refresh = () => {
        const ins = Array.from(access.inputs.values());
        const outs = Array.from(access.outputs.values());
        webMidiOutputsRef.current = outs;
        setMidiInputs(ins.map((i) => ({ id: i.id, name: i.name || 'MIDI IN' })));
        setMidiOutputs(outs.map((o) => ({ id: o.id, name: o.name || 'MIDI OUT' })));

        if (ins.length > 0 && !ins.some((i) => i.id === selectedInputRef.current)) {
          selectedInputRef.current = ins[0].id;
          setSelectedInputId(ins[0].id);
        }
        if (ins.length === 0 && selectedInputRef.current) {
          selectedInputRef.current = '';
          setSelectedInputId('');
        }
        if (outs.length > 0 && !outs.some((o) => o.id === selectedOutputRef.current)) {
          selectedOutputRef.current = outs[0].id;
          activeMidiOutRef.current = outs[0];
          setSelectedOutputId(outs[0].id);
        }
        if (outs.length === 0) {
          selectedOutputRef.current = '';
          setSelectedOutputId('');
          activeMidiOutRef.current = null;
        }

        const inName = (ins.find((i) => i.id === selectedInputRef.current)?.name || '').toLowerCase();
        const outName = (outs.find((o) => o.id === selectedOutputRef.current)?.name || '').toLowerCase();
        if (outName && (outName.includes('loopmidi') || outName.includes('vst') || outName.includes('wavetable'))) {
          midiThruRef.current = true;
          setMidiThru(true);
        } else if (inName && outName && inName.slice(0, 6) === outName.slice(0, 6)) {
          midiThruRef.current = false;
          setMidiThru(false);
        }

        ins.forEach((input) => {
          input.onmidimessage =
            input.id === selectedInputRef.current
              ? (ev: MIDIMessageEvent) => {
                  if (!ev.data || ev.data.length < 2) return;
                  enqueueMidiMessage(
                    ev.data[0],
                    ev.data[1],
                    ev.data.length > 2 ? ev.data[2] : 0
                  );
                }
              : null;
        });

        setMidiStatus(ins.length > 0 || outs.length > 0 ? 'ok' : 'ready');
        if (ins.length === 0 && outs.length === 0) {
          setMidiMessage(tRef.current.msgWebMidiPrompt);
        }
      };

      syncPortsRef.current = refresh;
      refresh();
      access.onstatechange = refresh;
      appendLog('MIDI access ready', 'sys');
    } catch {
      setMidiStatus('no');
      setMidiMessage(tRef.current.msgWebMidiDenied);
      appendLog('MIDI permission denied', 'sys');
    }
  }, [appendLog, enqueueMidiBatch, enqueueMidiMessage]);

  useEffect(() => {
    void connectMidi();
  }, [connectMidi]);

  useEffect(() => {
    return () => {
      const access = midiAccessRef.current;
      if (access) {
        access.onstatechange = null;
        access.inputs.forEach((i) => {
          i.onmidimessage = null;
        });
      }
      delete window.__onAndroidMidi;
      delete window.__onAndroidMidiBatch;
      delete window.__onAndroidMidiDevices;
    };
  }, []);

  useEffect(() => {
    activeMidiOutRef.current =
      webMidiOutputsRef.current.find((o) => o.id === selectedOutputId) || null;
  }, [selectedOutputId, midiOutputs]);

  useEffect(() => {
    clearOldPresetStorageOnce();
    setSavedSlots(loadSavedSlots());
    const cleanedScales = cleanDuplicates(loadCustomScales());
    setCustomScales(cleanedScales);
    const initialHidden = loadHiddenBuiltins();
    const firstBuiltin = BUILTIN_PRESETS.find((p) => !initialHidden.includes(p.id));
    if (firstBuiltin) {
      setScaleId(firstBuiltin.id);
    } else if (cleanedScales.length > 0) {
      setScaleId(cleanedScales[0].id);
    }
  }, []);

  const applySlotConfig = (cfg: SlotConfig) => {
    setKeyName(cfg.key);
    setScaleId(cfg.scale);
    setIntervalId(cfg.interval);
    setHarmonyChannel(cfg.harmonyChannel);
    setMidiChannel(cfg.midiChannel ?? 0);
    setTranspose(cfg.transpose ?? 0);
    setOctaveShift(cfg.octaveShift ?? 0);
    setHarmonyPct(cfg.harmonyPct ?? 65);
  };

  const currentSlotConfig = (): SlotConfig => ({
    key: keyName,
    scale: scaleId,
    interval: intervalId,
    mode,
    harmonyChannel,
    midiChannel,
    transpose,
    octaveShift,
    harmonyPct,
  });

  const saveSlot = (slotIdx: number) => {
    const next = {
      ...savedSlots,
      [slotIdx]: { id: crypto.randomUUID(), cfg: currentSlotConfig() },
    };
    saveSlots(next);
    setSavedSlots(next);
    setStatusMsg(
      `${t.msgSlotSaved} ${t.page} ${Math.floor(slotIdx / 4) + 1} • ${t.slotWord} ${(slotIdx % 4) + 1}`
    );
  };

  const recallSlot = (slotIdx: number) => {
    const slot = savedSlots[slotIdx];
    if (slot) {
      applySlotConfig(slot.cfg);
      const p = Math.floor(slotIdx / 4) + 1;
      setPage(p);
      setStatusMsg(
        `${t.page} ${p} • ${t.slotWord} ${(slotIdx % 4) + 1}: ${slot.cfg.key} • ${
          allScales.find((s) => s.id === slot.cfg.scale)?.label ?? slot.cfg.scale
        }`
      );
    } else {
      setStatusMsg(t.msgSlotEmpty);
    }
  };

  const deleteSlot = (slotIdx: number) => {
    if (!savedSlots[slotIdx]) return;
    const next = { ...savedSlots };
    delete next[slotIdx];
    saveSlots(next);
    setSavedSlots(next);
    setStatusMsg(t.msgSlotDeleted);
  };

  const handleSlotPointerDown = (slotIdx: number) => {
    setHoldingSlot(slotIdx);
    holdTriggeredRef.current = false;
    holdTimerRef.current = setTimeout(() => {
      holdTriggeredRef.current = true;
      setHoldingSlot(null);
      saveSlot(slotIdx);
    }, 1000);
  };

  const handleSlotPointerUp = (slotIdx: number) => {
    if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
    setHoldingSlot(null);
    if (!holdTriggeredRef.current) {
      recallSlot(slotIdx);
    }
  };

  const cyclePage = () => {
    const nextPage = (page % 4) + 1;
    setPage(nextPage);
    const firstSlot = savedSlots[(nextPage - 1) * 4];
    if (firstSlot) applySlotConfig(firstSlot.cfg);
  };

  const handlePanic = () => {
    midiRxQueueRef.current = [];
    for (let ch = 0; ch < 16; ch++) {
      sendRawMidi([176 + ch, 120, 0]);
      sendRawMidi([176 + ch, 123, 0]);
      sendRawMidi([176 + ch, 64, 0]);
      for (let n = 0; n < 128; n++) {
        sendRawMidi([128 + ch, n, 0]);
      }
    }
    activeNoteMapRef.current.clear();
    harmonyRefCountRef.current.clear();
    harmonyOnAtRef.current.clear();
    setHeldNotes([]);
    setActiveHarmonies([]);
    setLastPlayed(null);
    setLastHarm(null);
    const s = synthRef.current;
    if (s) {
      s.voices.forEach((v) => {
        try {
          v.osc1.stop();
          v.osc2.stop();
        } catch {
          // ignore
        }
      });
      s.voices.clear();
    }
    appendLog('PANIC — CC 120 + CC 123 All Sound/Notes Off', 'sys');
  };

  const openNewScaleCreator = () => {
    if (scaleCreatorOpen && !editingScaleRecordId) {
      setScaleCreatorOpen(false);
      return;
    }
    const baseScale = savedAllScales.find((s) => s.id === scaleId) ?? savedAllScales[0];
    setEditingScaleRecordId(null);
    setNewScaleName(`Moja skala ${customScales.length + 1}`);
    setNewScaleIntervals(
      baseScale
        ? extractScaleIntervals(baseScale, intervalId)
        : buildScaleIntervalsFromPreset('zero')
    );
    setLivePreviewCustom(true);
    setScaleCreatorOpen(true);
  };

  const openEditCustomScale = (scale: ScaleDef) => {
    setEditingScaleRecordId(scale.recordId ?? null);
    setNewScaleName(scale.label);
    setNewScaleIntervals(extractScaleIntervals(scale, 'terca-gorna'));
    setScaleId(scale.id);
    setLivePreviewCustom(true);
    setScaleCreatorOpen(true);
  };

  const adjustDraftInterval = (toneIdx: number, delta: number) => {
    setNewScaleIntervals((prev) =>
      prev.map((val, idx) =>
        idx === toneIdx ? Math.max(-12, Math.min(12, val + delta)) : val
      )
    );
  };

  const setDraftIntervalZero = (toneIdx: number) => {
    setNewScaleIntervals((prev) =>
      prev.map((val, idx) => (idx === toneIdx ? 0 : val))
    );
  };

  const applyCreatorPreset = (preset: ScaleTemplatePreset) => {
    setNewScaleIntervals(buildScaleIntervalsFromPreset(preset));
  };

  const handleSaveCustomScale = () => {
    const trimmed = newScaleName.trim();
    if (!trimmed) {
      setStatusMsg(t.msgEnterScaleName);
      return;
    }
    const cleanIntervals = newScaleIntervals.map((n) =>
      Math.max(-12, Math.min(12, Math.round(n)))
    );
    const hasActiveInterval = cleanIntervals.some((n) => n !== 0);
    if (!hasActiveInterval) {
      setStatusMsg(t.msgNeedOneInterval);
      return;
    }
    const pattern = derivePatternFromIntervals(cleanIntervals);

    if (editingScaleRecordId) {
      const builtinTarget = BUILTIN_PRESETS.find((p) => p.id === editingScaleRecordId);
      if (builtinTarget) {
        const nextOverrides = {
          ...builtinOverrides,
          [builtinTarget.id]: { label: trimmed, intervals: cleanIntervals },
        };
        saveBuiltinOverrides(nextOverrides);
        setBuiltinOverrides(nextOverrides);
        setScaleId(builtinTarget.id);
        setEditingScaleRecordId(null);
        setScaleCreatorOpen(false);
        if (intervalId === 'terca-dolna') setIntervalId('terca-gorna');
        setStatusMsg(`${t.msgScaleUpdated}: „${trimmed}“`);
        return;
      }

      let updatedId = scaleId;
      const next = customScales.map((s) => {
        if (s.recordId !== editingScaleRecordId) return s;
        updatedId = s.id;
        return {
          ...s,
          label: trimmed,
          pattern,
          intervals: cleanIntervals,
          note: t.correctionLabel,
        };
      });
      saveCustomScales(next);
      setCustomScales(next);
      setScaleId(updatedId);
      setEditingScaleRecordId(null);
      setScaleCreatorOpen(false);
      if (intervalId === 'terca-dolna') setIntervalId('terca-gorna');
      setStatusMsg(`${t.msgScaleUpdated}: „${trimmed}“`);
      return;
    }

    const matchingBuiltin = BUILTIN_PRESETS.find(
      (p) => p.name.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (matchingBuiltin) {
      const nextOverrides = {
        ...builtinOverrides,
        [matchingBuiltin.id]: { label: trimmed, intervals: cleanIntervals },
      };
      saveBuiltinOverrides(nextOverrides);
      setBuiltinOverrides(nextOverrides);
      if (hiddenBuiltins.includes(matchingBuiltin.id)) {
        const nextHidden = hiddenBuiltins.filter((id) => id !== matchingBuiltin.id);
        saveHiddenBuiltins(nextHidden);
        setHiddenBuiltins(nextHidden);
      }
      setScaleId(matchingBuiltin.id);
      setEditingScaleRecordId(null);
      setScaleCreatorOpen(false);
      if (intervalId === 'terca-dolna') setIntervalId('terca-gorna');
      setStatusMsg(`${t.msgScaleUpdated}: „${trimmed}“`);
      return;
    }

    const existingCustom = customScales.find(
      (s) => s.label.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (existingCustom) {
      const next = cleanDuplicates(
        customScales.map((s) =>
          s.recordId === existingCustom.recordId
            ? {
                ...s,
                label: trimmed,
                pattern,
                intervals: cleanIntervals,
                note: t.correctionLabel,
              }
            : s
        )
      );
      saveCustomScales(next);
      setCustomScales(next);
      setScaleId(existingCustom.id);
      setEditingScaleRecordId(null);
      setScaleCreatorOpen(false);
      if (intervalId === 'terca-dolna') setIntervalId('terca-gorna');
      setStatusMsg(`${t.msgScaleUpdated}: „${trimmed}“`);
      return;
    }

    const recordId = crypto.randomUUID();
    const newId = `custom-${recordId}`;
    const next = cleanDuplicates([
      ...customScales,
      {
        id: newId,
        label: trimmed,
        pattern,
        intervals: cleanIntervals,
        note: t.correctionLabel,
        custom: true,
        recordId,
      },
    ]);
    saveCustomScales(next);
    setCustomScales(next);
    setScaleId(newId);
    setEditingScaleRecordId(null);
    setScaleCreatorOpen(false);
    if (intervalId === 'terca-dolna') setIntervalId('terca-gorna');
    setStatusMsg(`${t.msgScaleSaved}: „${trimmed}“`);
  };

  const handleResetBuiltinPreset = (presetId: string) => {
    const preset = BUILTIN_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const nextOverrides = { ...builtinOverrides };
    delete nextOverrides[presetId];
    saveBuiltinOverrides(nextOverrides);
    setBuiltinOverrides(nextOverrides);

    if (hiddenBuiltins.includes(presetId)) {
      const nextHidden = hiddenBuiltins.filter((id) => id !== presetId);
      saveHiddenBuiltins(nextHidden);
      setHiddenBuiltins(nextHidden);
    }

    if (editingScaleRecordId === presetId) {
      setNewScaleName(preset.name);
      setNewScaleIntervals(presetToIntervalArray(preset.intervals));
    }
    setScaleId(presetId);
    setStatusMsg(`${t.msgPresetReset}: „${preset.name}“`);
  };

  const handleRestoreAllBuiltins = () => {
    saveHiddenBuiltins([]);
    setHiddenBuiltins([]);
    saveBuiltinOverrides({});
    setBuiltinOverrides({});
    if (editingScaleRecordId) {
      const preset = BUILTIN_PRESETS.find((p) => p.id === editingScaleRecordId);
      if (preset) {
        setNewScaleName(preset.name);
        setNewScaleIntervals(presetToIntervalArray(preset.intervals));
      }
    }
    if (!scaleId || !BUILTIN_PRESETS.some((p) => p.id === scaleId)) {
      setScaleId(BUILTIN_PRESETS[0].id);
    }
    setStatusMsg(t.msgPresetReset);
  };

  const handleDeleteCustomScale = (recordId?: string) => {
    if (!recordId) return;
    const isBuiltin = BUILTIN_PRESETS.some((p) => p.id === recordId);
    if (isBuiltin) {
      const nextHidden = hiddenBuiltins.includes(recordId)
        ? hiddenBuiltins
        : [...hiddenBuiltins, recordId];
      saveHiddenBuiltins(nextHidden);
      setHiddenBuiltins(nextHidden);

      if (builtinOverrides[recordId]) {
        const nextOverrides = { ...builtinOverrides };
        delete nextOverrides[recordId];
        saveBuiltinOverrides(nextOverrides);
        setBuiltinOverrides(nextOverrides);
      }

      if (editingScaleRecordId === recordId) {
        setEditingScaleRecordId(null);
        setScaleCreatorOpen(false);
      }
      if (scaleId === recordId) {
        const remainingBuiltin = BUILTIN_PRESETS.find((p) => !nextHidden.includes(p.id));
        setScaleId(remainingBuiltin?.id ?? customScales[0]?.id ?? '');
      }
      setStatusMsg(t.msgScaleDeleted);
      return;
    }

    const removed = customScales.find((s) => s.recordId === recordId);
    const next = customScales.filter((s) => s.recordId !== recordId);
    saveCustomScales(next);
    setCustomScales(next);
    if (editingScaleRecordId === recordId) {
      setEditingScaleRecordId(null);
      setScaleCreatorOpen(false);
    }
    if (removed?.id === scaleId) {
      setScaleId(builtinScales[0]?.id ?? next[0]?.id ?? '');
    }
    setStatusMsg(t.msgScaleDeleted);
  };

  const testKeys = useMemo(() => {
    const arr: number[] = [];
    for (let m = 60; m <= 83; m++) arr.push(m);
    return arr;
  }, []);

  const testWhiteKeys = useMemo(
    () => testKeys.filter((m) => ![1, 3, 6, 8, 10].includes(pitchClass(m))),
    [testKeys]
  );

  const getTestKeyStyle = (midi: number, isWhite: boolean) => {
    const inScale = scalePitchSet.has(pitchClass(midi));
    const isPlayed = heldNotes.includes(midi);
    const isHarm = activeHarmonies.includes(midi);

    let tone = isWhite ? 'bg-key-dark text-key-label' : 'bg-key-deep text-key-label';
    if (inScale && !isPlayed && !isHarm) {
      tone = isWhite ? 'bg-scale-light text-key-label' : 'bg-scale-dark text-key-label';
    }
    if (isHarm) tone = 'bg-harmony text-on-light';
    if (isPlayed) tone = 'bg-destructive text-foreground';
    return tone;
  };

  const [demoActive, setDemoActive] = useState<boolean>(() => {
    try {
      const start = Number(localStorage.getItem('coceski-terca-demo-start-v1') || 0);
      if (start && Date.now() - start < 300 * 1000) return true;
    } catch {}
    return false;
  });
  const [demoRemaining, setDemoRemaining] = useState<number>(() => {
    try {
      const start = Number(localStorage.getItem('coceski-terca-demo-start-v1') || 0);
      if (start) {
        const rem = 300 - Math.floor((Date.now() - start) / 1000);
        return Math.max(0, rem);
      }
    } catch {}
    return 300;
  });
  const [demoExpired, setDemoExpired] = useState<boolean>(() => {
    try {
      const start = Number(localStorage.getItem('coceski-terca-demo-start-v1') || 0);
      if (start && Date.now() - start >= 300 * 1000) return true;
    } catch {}
    return false;
  });
  const [showLicenseInput, setShowLicenseInput] = useState<boolean>(false);

  useEffect(() => {
    if (!demoActive) return;
    const timer = setInterval(() => {
      const start = Number(localStorage.getItem('coceski-terca-demo-start-v1') || 0);
      const elapsed = Math.floor((Date.now() - start) / 1000);
      const rem = Math.max(0, 300 - elapsed);
      setDemoRemaining(rem);
      if (rem <= 0) {
        setDemoExpired(true);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [demoActive]);

  const [demoNotice, setDemoNotice] = useState<string>('');

  const handleStartDemo = () => {
    const today = new Date().toISOString().slice(0, 10);
    try {
      const lastUsed = localStorage.getItem('terca-demo-last-used');
      if (lastUsed === today) {
        setDemoNotice(t.demoAlreadyUsedToday);
        return;
      }
      localStorage.setItem('terca-demo-last-used', today);
      localStorage.setItem('coceski-terca-demo-start-v1', String(Date.now()));
    } catch {}
    setDemoNotice('');
    setDemoActive(true);
    setDemoRemaining(300);
    setDemoExpired(false);
  };

  const handleActivateLicense = (e: React.FormEvent) => {
    e.preventDefault();
    const activated = activateLicenseCode(licenseInput);
    if (!activated) {
      setLicenseError(licText.invalidCode);
      return;
    }
    try {
      localStorage.removeItem('coceski-terca-demo-start-v1');
    } catch {}
    setDemoActive(false);
    setDemoExpired(false);
    setLicensedCode(activated);
    setLicenseError('');
    setLicenseDeactivatedNotice(false);
    setLicenseInput('');
  };

  const handleConfirmDeactivateLicense = () => {
    deactivateLicense();
    setConfirmLicenseAction(null);
    setEditOpen(false);
    setLicensedCode(null);
    setLicenseError('');
    setLicenseDeactivatedNotice(true);
  };

  if (demoExpired) {
    const handleResetDemo = () => {
      try {
        localStorage.removeItem('coceski-terca-demo-start-v1');
      } catch {}
      setDemoActive(false);
      setDemoExpired(false);
      setShowLicenseInput(true);
    };
    return (
      <div
        data-safe-area-inset-root="true"
        style={{
          boxSizing: 'border-box',
          paddingTop: 'var(--safe-area-inset-top)',
          minHeight: '100dvh',
          background: 'var(--bg)',
        }}
        className="flex items-center justify-center px-3 py-6"
      >
        <div className="w-full max-w-[600px] rounded-3xl bg-card border border-destructive p-5 sm:p-6 shadow-2xl text-center space-y-4">
          <div className="rounded-2xl border-2 border-destructive bg-destructive/25 p-5 text-destructive-soft font-black text-[18px] sm:text-[20px] leading-snug">
            {t.demoExpired}
          </div>
          <button
            type="button"
            onClick={handleResetDemo}
            className="w-full rounded-xl bg-primary hover:bg-primary-bright py-3.5 font-black text-[16px] text-foreground active:scale-[0.98]"
          >
            {licText.title} / {t.vnesiLicenseBtn}
          </button>
        </div>
      </div>
    );
  }

  if (!licensedCode && !demoActive) {
    return (
      <div
        data-safe-area-inset-root="true"
        style={{
          boxSizing: 'border-box',
          paddingTop: 'var(--safe-area-inset-top)',
          minHeight: '100dvh',
          background: 'var(--bg)',
        }}
        className="flex items-center justify-center px-3 py-6"
      >
        <div className="w-full max-w-[600px] rounded-3xl bg-card border border-light/15 p-5 sm:p-6 shadow-2xl">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2.5">
              <img
                src="./icon.png"
                alt="COCESKI-TERCA-MIDI"
                className="w-10 h-10 rounded-xl bg-black object-cover shrink-0 border border-light/15"
              />
              <p className="text-[12px] tracking-[0.22em] text-foreground/60 font-bold">
                COCESKI-TERCA-MIDI
              </p>
            </div>
            <div
              role="group"
              aria-label="Language"
              className="inline-flex items-center rounded-lg border border-light/15 bg-secondary/70 overflow-hidden"
            >
              {(['mk', 'sr', 'en'] as const).map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => {
                    setLang(code);
                    if (licenseError) {
                      setLicenseError(LICENSE_TEXTS[code].invalidCode);
                    }
                  }}
                  aria-pressed={lang === code}
                  className={`px-2.5 py-1 text-[11px] font-black uppercase tracking-wider transition ${
                    lang === code
                      ? 'bg-primary text-foreground'
                      : 'text-foreground/65 hover:text-foreground hover:bg-accent'
                  }`}
                >
                  {code === 'sr' ? 'SRB' : code.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          <h1 className="mt-4 text-[22px] sm:text-[24px] font-black flex items-center gap-2">
            <KeyRound size={22} className="text-primary-bright shrink-0" />
            {licText.title}
          </h1>

          {/* Big & Red License Warning in 3 languages above License input */}
          <div className="mt-4 rounded-2xl border-2 border-destructive bg-destructive/20 p-4 space-y-2.5 text-destructive-soft">
            <p className="text-[15px] sm:text-[17px] font-black leading-snug">
              {LICENSE_WARNINGS.mk}
            </p>
            <p className="text-[14px] sm:text-[15px] font-bold leading-snug border-t border-destructive/30 pt-2">
              {LICENSE_WARNINGS.sr}
            </p>
            <p className="text-[14px] sm:text-[15px] font-bold leading-snug border-t border-destructive/30 pt-2">
              {LICENSE_WARNINGS.en}
            </p>
          </div>

          <div className="mt-5 space-y-3">
            <button
              type="button"
              onClick={() => setShowLicenseInput((v) => !v)}
              className="w-full rounded-xl bg-secondary hover:bg-accent border border-light/15 py-3.5 font-black text-[15px] text-foreground active:scale-[0.98]"
            >
              {t.vnesiLicenseBtn}
            </button>
            <button
              type="button"
              onClick={handleStartDemo}
              className="w-full rounded-xl bg-harmony hover:bg-harmony-dark py-3.5 font-black text-[16px] text-on-light active:scale-[0.98] shadow-glow"
            >
              {t.demoBtn}
            </button>
          </div>

          {demoNotice && (
            <p className="mt-3 rounded-xl border border-destructive bg-destructive/20 px-3.5 py-2.5 text-[14px] font-black text-destructive-soft">
              {demoNotice}
            </p>
          )}

          {showLicenseInput && (
            <form onSubmit={handleActivateLicense} className="mt-4 space-y-3 pt-3 border-t border-light/10">
              <input
                type="text"
                value={licenseInput}
                onChange={(e) => {
                  setLicenseInput(e.target.value);
                  if (licenseError) setLicenseError('');
                }}
                placeholder={licText.placeholder}
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl bg-background border border-light/20 px-4 py-3 font-black mono text-[15px] tracking-wider uppercase text-foreground"
              />

              {licenseDeactivatedNotice && (
                <p className="rounded-xl border border-warning/60 bg-warning/15 px-3.5 py-2.5 text-[14px] font-black text-warning">
                  {licText.deactivatedMsg}
                </p>
              )}

              {licenseError && (
                <p className="rounded-xl border border-destructive bg-destructive/20 px-3.5 py-2.5 text-[14px] font-black text-destructive-soft">
                  {licenseError}
                </p>
              )}

              <button
                type="submit"
                className="w-full rounded-xl bg-primary hover:bg-primary-bright py-3.5 font-black text-[16px] text-foreground active:scale-[0.98]"
              >
                {licText.activateBtn}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-safe-area-inset-root="true"
      style={{
        boxSizing: 'border-box',
        paddingTop: 'var(--safe-area-inset-top)',
        minHeight: '100dvh',
        background: 'var(--bg)',
      }}
      className="overflow-x-clip"
    >
      {demoActive && (
        <div className="bg-harmony/20 border-b border-harmony/40 px-3 py-2 text-center text-[14px] font-black text-harmony-soft flex items-center justify-center gap-2">
          <span>⏱️ {t.demoTimer} {Math.floor(demoRemaining / 60)}:{String(demoRemaining % 60).padStart(2, '0')}</span>
        </div>
      )}
      <div className="mx-auto max-w-[1050px] px-3 sm:px-4 pb-4">
        <h1 className="sr-only">COCESKI-TERCA-MIDI</h1>

        {/* Top Bar */}
        <div className="flex items-center justify-between gap-2 pt-3 pb-2 flex-wrap">
          <div className="flex items-center gap-2.5">
            <img
              src="./icon.png"
              alt="COCESKI-TERCA-MIDI"
              className="w-10 h-10 rounded-xl bg-black object-cover shrink-0 border border-light/15"
            />
            <p className="text-[12px] tracking-[0.22em] text-foreground/55 font-bold">
              COCESKI-TERCA-MIDI
            </p>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3.5 flex-wrap justify-end">
            {/* Language Switcher: MK / SR / EN */}
            <div
              role="group"
              aria-label="Language"
              className="inline-flex items-center rounded-lg border border-light/15 bg-secondary/70 overflow-hidden"
            >
              {(['mk', 'sr', 'en'] as const).map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => setLang(code)}
                  aria-pressed={lang === code}
                  className={`px-2 py-1 text-[11px] font-black uppercase tracking-wider transition ${
                    lang === code
                      ? 'bg-primary text-foreground'
                      : 'text-foreground/65 hover:text-foreground hover:bg-accent'
                  }`}
                >
                  {code === 'sr' ? 'SRB' : code.toUpperCase()}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setGuideOpen((o) => !o)}
              className="text-[12px] font-bold text-foreground/60 hover:text-foreground inline-flex items-center gap-1"
            >
              <BookOpen size={14} /> {t.help}
            </button>
          </div>
        </div>

        {/* Status Banner */}
        {statusMsg && (
          <div className="mb-2 flex items-center justify-between rounded-xl border border-light/10 bg-card px-3 py-2 text-[13px] font-bold text-harmony-soft">
            <span>{statusMsg}</span>
            <button
              type="button"
              onClick={() => setStatusMsg('')}
              aria-label={t.close}
              className="text-foreground/60 hover:text-foreground"
            >
              <X size={15} />
            </button>
          </div>
        )}

        {/* Quick Help */}
        {guideOpen && (
          <section className="mb-3 rounded-2xl border border-light/10 bg-card p-4 text-[14px] leading-relaxed">
            <div className="flex justify-between gap-2">
              <h2 className="text-[16px] font-bold">{t.helpTitle}</h2>
              <button type="button" onClick={() => setGuideOpen(false)} aria-label={t.close}>
                <X size={18} />
              </button>
            </div>
            <ol className="mt-2 list-decimal pl-5 space-y-1 text-foreground/80">
              <li>{t.helpStep1}</li>
              <li>{t.helpStep2}</li>
              <li>{t.helpStep3}</li>
            </ol>
          </section>
        )}

        {/* Top 3 Big Buttons: Panic / Strana / Postavki */}
        <div className="grid grid-cols-[1fr_1.3fr_1fr] gap-2 sm:gap-3">
          <button
            type="button"
            onClick={handlePanic}
            className="rounded-2xl bg-destructive hover:bg-destructive-bright text-foreground font-black text-[18px] sm:text-[20px] py-4 tracking-wide shadow-lg active:scale-[0.98]"
          >
            {t.panic}
          </button>
          <button
            type="button"
            onClick={cyclePage}
            className="rounded-2xl bg-primary hover:bg-primary-bright text-foreground font-black text-[18px] sm:text-[20px] py-4 active:scale-[0.98]"
          >
            {t.page} {page}
          </button>
          <button
            type="button"
            onClick={() => {
              setEditPage(page);
              setEditOpen(true);
            }}
            className="rounded-2xl bg-secondary hover:bg-accent border border-light/15 text-foreground font-black text-[18px] sm:text-[20px] py-4 inline-flex items-center justify-center gap-2 active:scale-[0.98]"
          >
            <Settings size={18} /> {t.settings}
          </button>
        </div>

        {/* 1. Skala: Prazno mesto za kopcinja od skali po izbor na korisnikot */}
        <section className="mt-3 rounded-2xl bg-card border border-light/10 p-3 sm:p-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-[18px] sm:text-[20px] font-black flex items-center gap-2">
              <Music size={18} className="text-harmony" /> {t.scales}:{' '}
              <span className="text-harmony">
                {activeScale ? activeScale.label : t.addScalePlaceholder}
              </span>
            </h2>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={handleRestoreAllBuiltins}
                className="inline-flex items-center gap-1.5 rounded-xl bg-secondary hover:bg-accent border border-light/15 px-3 py-2 text-[12px] font-black text-foreground/85"
              >
                <RotateCcw size={14} /> {t.restoreBuiltins}
              </button>
              <button
                type="button"
                onClick={openNewScaleCreator}
                className="inline-flex items-center gap-1.5 rounded-xl bg-primary hover:bg-primary-bright px-3.5 py-2 text-[13px] font-black text-foreground"
              >
                <Plus size={15} />{' '}
                {scaleCreatorOpen && !editingScaleRecordId ? t.closeCreator : t.createScale}
              </button>
            </div>
          </div>

          {/* Prostor za poveke kopcinja od skali po tvoj izbor */}
          <div className="mt-3 min-h-[120px] rounded-xl border border-light/10 bg-background/40 p-2.5">
            {allScales.length === 0 ? (
              <div className="h-full min-h-[104px] flex flex-col items-center justify-center text-center gap-2.5 p-3">
                <p className="text-[14px] font-bold text-foreground/65">
                  {t.emptyScalesPrompt}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleRestoreAllBuiltins}
                    className="inline-flex items-center gap-2 rounded-xl bg-secondary hover:bg-accent border border-light/15 px-4 py-2.5 text-[14px] font-black text-foreground"
                  >
                    <RotateCcw size={16} /> {t.restoreBuiltins}
                  </button>
                  {!scaleCreatorOpen && (
                    <button
                      type="button"
                      onClick={openNewScaleCreator}
                      className="inline-flex items-center gap-2 rounded-xl bg-harmony hover:bg-harmony-dark px-5 py-2.5 text-[14px] font-black text-foreground"
                    >
                      <Plus size={16} /> {t.createFirstScale}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
                {allScales.map((s) => {
                  const active = scaleId === s.id && !(scaleCreatorOpen && livePreviewCustom);
                  const editingThis = scaleCreatorOpen && editingScaleRecordId === s.recordId;
                  const isBuiltin = BUILTIN_PRESETS.some((p) => p.id === s.id);
                  const isBuiltinEdited = isBuiltin && Boolean(builtinOverrides[s.id]);
                  return (
                    <div
                      key={s.id}
                      className={`rounded-xl border flex items-center transition ${
                        editingThis
                          ? 'bg-primary/25 text-foreground border-primary-bright'
                          : active
                          ? 'bg-harmony text-foreground border-light shadow-glow'
                          : 'bg-secondary text-foreground/90 border-light/10 hover:bg-accent'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setScaleId(s.id);
                          if (s.intervals && intervalId === 'terca-dolna') {
                            setIntervalId('terca-gorna');
                          }
                        }}
                        className="flex-1 py-3 px-3 text-left min-w-0"
                      >
                        <span className="font-black text-[15px] block truncate">{s.label}</span>
                        <span
                          className={`text-[11px] font-semibold block ${
                            active ? 'text-foreground/85' : 'text-foreground/50'
                          }`}
                        >
                          {s.intervals ? t.correctionLabel : `${s.note} • ${s.pattern.length} ${t.tonesUnit}`}
                        </span>
                      </button>

                      {s.custom && (
                        <div className="flex items-center gap-0.5 mr-1.5 shrink-0">
                          {isBuiltinEdited && (
                            <button
                              type="button"
                              onClick={() => handleResetBuiltinPreset(s.id)}
                              aria-label={`${t.resetLabel} ${s.label}`}
                              title={t.resetLabel}
                              className="rounded-lg px-1.5 py-1 text-[11px] font-black text-foreground/85 hover:bg-accent inline-flex items-center gap-0.5"
                            >
                              <RotateCcw size={13} /> {t.resetLabel}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditCustomScale(s)}
                            aria-label={`${t.editIntervalsTitle} ${s.label}`}
                            title={t.editIntervalsTitle}
                            className="rounded-lg p-1.5 text-foreground/75 hover:bg-primary hover:text-foreground"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteCustomScale(s.recordId)}
                            aria-label={`${t.deleteLabel} ${s.label}`}
                            title={t.deleteLabel}
                            className="rounded-lg p-1.5 text-foreground/75 hover:bg-destructive hover:text-foreground"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                {!scaleCreatorOpen && (
                  <button
                    type="button"
                    onClick={openNewScaleCreator}
                    className="rounded-xl border border-dashed border-light/20 bg-card/40 hover:bg-secondary/70 py-3 px-3 flex items-center justify-center gap-1.5 text-[13px] font-black text-foreground/70 hover:text-foreground transition"
                  >
                    <Plus size={15} /> {t.addScale}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Direct Custom Scale Creator with per-note +/- Interval Correction */}
          {scaleCreatorOpen && (
            <div className="mt-3 rounded-xl border border-primary/50 bg-background p-3 sm:p-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <label className="flex-1 min-w-[200px] text-[13px] font-bold">
                  {editingScaleRecordId ? t.editScaleName : t.newScaleName}
                  <input
                    value={newScaleName}
                    onChange={(e) => setNewScaleName(e.target.value)}
                    placeholder={t.scaleNamePlaceholder}
                    className="mt-1 w-full rounded-xl bg-card border border-light/15 px-3 py-2.5 font-bold text-[15px]"
                  />
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  {editingScaleRecordId &&
                    BUILTIN_PRESETS.some((p) => p.id === editingScaleRecordId) && (
                      <button
                        type="button"
                        onClick={() => handleResetBuiltinPreset(editingScaleRecordId)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-secondary hover:bg-accent border border-light/15 px-3.5 py-2.5 text-[13px] font-black text-foreground"
                      >
                        <RotateCcw size={15} /> {t.resetLabel}
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={handleSaveCustomScale}
                    className="inline-flex items-center gap-2 rounded-xl bg-harmony hover:bg-harmony-dark px-5 py-2.5 text-[14px] font-black text-foreground"
                  >
                    <Save size={16} />{' '}
                    {editingScaleRecordId ? t.saveChanges : t.saveScale}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setScaleCreatorOpen(false);
                      setEditingScaleRecordId(null);
                    }}
                    className="inline-flex items-center gap-1 rounded-xl bg-secondary hover:bg-accent border border-light/15 px-3.5 py-2.5 text-[13px] font-bold"
                  >
                    <X size={15} /> {t.cancel}
                  </button>
                </div>
              </div>

              {/* Quick Start Templates + Live Test Toggle */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[12px] font-bold text-foreground/60 mr-1">
                    {t.startFrom}
                  </span>
                  <button
                    type="button"
                    onClick={() => applyCreatorPreset('major-up')}
                    className="rounded-lg bg-secondary hover:bg-accent border border-light/10 px-2.5 py-1 text-[12px] font-bold"
                  >
                    {t.majorUp}
                  </button>
                  <button
                    type="button"
                    onClick={() => applyCreatorPreset('major-down')}
                    className="rounded-lg bg-secondary hover:bg-accent border border-light/10 px-2.5 py-1 text-[12px] font-bold"
                  >
                    {t.majorDown}
                  </button>
                  <button
                    type="button"
                    onClick={() => applyCreatorPreset('minor-up')}
                    className="rounded-lg bg-secondary hover:bg-accent border border-light/10 px-2.5 py-1 text-[12px] font-bold"
                  >
                    {t.minorUp}
                  </button>
                  <button
                    type="button"
                    onClick={() => applyCreatorPreset('minor-down')}
                    className="rounded-lg bg-secondary hover:bg-accent border border-light/10 px-2.5 py-1 text-[12px] font-bold"
                  >
                    {t.minorDown}
                  </button>
                  <button
                    type="button"
                    onClick={() => applyCreatorPreset('zero')}
                    className="rounded-lg bg-secondary hover:bg-accent border border-light/10 px-2.5 py-1 text-[12px] font-bold inline-flex items-center gap-1"
                  >
                    <RotateCcw size={12} /> {t.zeroReset}
                  </button>
                </div>

                <label className="inline-flex items-center gap-2 text-[12px] font-bold text-harmony-soft cursor-pointer">
                  <input
                    type="checkbox"
                    checked={livePreviewCustom}
                    onChange={(e) => setLivePreviewCustom(e.target.checked)}
                    className="w-4 h-4 accent-harmony"
                  />
                  {t.liveTestLabel}
                </label>
              </div>

              <p className="mt-2.5 text-[12px] text-foreground/65">
                {t.creatorHintPre} <b className="text-foreground">-</b> &amp; <b className="text-foreground">+</b> {t.creatorHintMid} <b>0</b> {t.creatorHintPost}
              </p>

              {/* 12 Tone Interval Correction Grid */}
              <div className="mt-2.5 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
                {Array.from({ length: 12 }, (_, idx) => {
                  const rootPc = KEY_TO_PC[keyName] ?? 0;
                  const notePc = (rootPc + idx) % 12;
                  const noteLabel = KEY_NAMES[notePc];
                  const offset = newScaleIntervals[idx] ?? 0;
                  const targetPc = ((notePc + offset) % 12 + 12) % 12;
                  const targetLabel = KEY_NAMES[targetPc];
                  const isCurrentlyHeld = heldNotes.some((n) => pitchClass(n) === notePc);
                  const isLastPlayedTone = lastPlayed != null && pitchClass(lastPlayed) === notePc;

                  return (
                    <div
                      key={idx}
                      className={`rounded-xl border p-2 transition ${
                        isCurrentlyHeld || isLastPlayedTone
                          ? 'bg-destructive/15 border-destructive-bright'
                          : offset > 0
                          ? 'bg-card border-harmony/45'
                          : offset < 0
                          ? 'bg-card border-primary/50'
                          : 'bg-card/60 border-light/10'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-black text-[15px]">
                          {noteLabel}
                          {idx === 0 && (
                            <span className="ml-1 text-[10px] font-bold text-primary-bright">
                              {t.rootShort}
                            </span>
                          )}
                        </span>
                        <span
                          className={`mono text-[11px] font-bold ${
                            offset > 0
                              ? 'text-harmony'
                              : offset < 0
                              ? 'text-primary-bright'
                              : 'text-foreground/40'
                          }`}
                        >
                          {offset === 0 ? t.offShort : `→ ${targetLabel}`}
                        </span>
                      </div>

                      <div className="mt-2 flex items-center justify-between gap-1">
                        <button
                          type="button"
                          onClick={() => adjustDraftInterval(idx, -1)}
                          aria-label={`-1 ${noteLabel}`}
                          className="w-8 h-8 rounded-lg bg-secondary hover:bg-accent border border-light/15 grid place-items-center active:scale-95"
                        >
                          <Minus size={14} />
                        </button>

                        <button
                          type="button"
                          onClick={() => setDraftIntervalZero(idx)}
                          title={t.clickResetZero}
                          className={`mono flex-1 py-1 rounded-md text-center font-black text-[15px] ${
                            offset > 0
                              ? 'text-harmony'
                              : offset < 0
                              ? 'text-primary-bright'
                              : 'text-foreground/40'
                          }`}
                        >
                          {offset > 0 ? `+${offset}` : offset}
                        </button>

                        <button
                          type="button"
                          onClick={() => adjustDraftInterval(idx, 1)}
                          aria-label={`+1 ${noteLabel}`}
                          className="w-8 h-8 rounded-lg bg-secondary hover:bg-accent border border-light/15 grid place-items-center active:scale-95"
                        >
                          <Plus size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Interval Buttons */}
          {activeScale && (
            activeScale.intervals ? (
              <div className="mt-3 pt-3 border-t border-light/10 grid grid-cols-2 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setIntervalId('terca-gorna')}
                  className={`rounded-xl py-3 px-3 text-center font-black text-[14px] border transition ${
                    intervalId !== 'dvojna'
                      ? 'bg-primary text-foreground border-primary-bright'
                      : 'bg-secondary text-foreground/85 border-light/10 hover:bg-accent'
                  }`}
                >
                  {t.customOrderBtn}
                </button>
                <button
                  type="button"
                  onClick={() => setIntervalId('dvojna')}
                  className={`rounded-xl py-3 px-3 text-center font-black text-[14px] border transition ${
                    intervalId === 'dvojna'
                      ? 'bg-primary text-foreground border-primary-bright'
                      : 'bg-secondary text-foreground/85 border-light/10 hover:bg-accent'
                  }`}
                >
                  {t.doubleCustomBtn}
                </button>
                {activeScale.custom && activeScale.recordId && (
                  <button
                    type="button"
                    onClick={() => openEditCustomScale(activeScale)}
                    className="col-span-2 sm:col-span-1 rounded-xl py-3 px-3 text-center font-black text-[14px] bg-secondary hover:bg-accent border border-light/15 inline-flex items-center justify-center gap-1.5"
                  >
                    <Pencil size={14} /> {t.editIntervalsBtn}
                  </button>
                )}
              </div>
            ) : (
              <div className="mt-3 pt-3 border-t border-light/10 grid grid-cols-3 gap-2">
                {allIntervals.map((iv) => {
                  const active = intervalId === iv.id;
                  const label =
                    iv.id === 'terca-gorna'
                      ? t.intervalUp
                      : iv.id === 'terca-dolna'
                      ? t.intervalDown
                      : t.intervalDouble;
                  return (
                    <button
                      key={iv.id}
                      type="button"
                      onClick={() => setIntervalId(iv.id)}
                      className={`rounded-xl py-3 px-2 text-center font-black text-[15px] border transition ${
                        active
                          ? 'bg-primary text-foreground border-primary-bright'
                          : 'bg-secondary text-foreground/85 border-light/10 hover:bg-accent'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )
          )}
        </section>

        {/* 2. Tonalitet Selector */}
        <section className="mt-3 rounded-2xl bg-card border border-light/10 p-3 sm:p-4">
          <div className="flex items-baseline justify-between gap-2 flex-wrap">
            <h2 className="text-[20px] font-black">
              {t.tonality}: <span className="text-primary-bright">{keyName}</span>
            </h2>
            <span className="text-[12px] text-foreground/55">
              {t.tonalityHint}
            </span>
          </div>

          <div className="mt-3 relative select-none" style={{ height: 86 }}>
            <div className="absolute inset-0 flex gap-[3px]">
              {WHITE_KEYS.map((wk) => (
                <button
                  key={wk}
                  type="button"
                  onClick={() => setKeyName(wk)}
                  aria-label={`Tonalitet ${wk}`}
                  className={`flex-1 rounded-b-xl rounded-t-md border text-[16px] font-black flex items-end justify-center pb-2 transition active:scale-[0.98] ${
                    keyName === wk
                      ? 'bg-primary text-foreground border-primary-bright'
                      : 'bg-key-light text-background border-key-border/20 hover:bg-light'
                  }`}
                >
                  {wk}
                </button>
              ))}
            </div>

            <div className="absolute inset-0 pointer-events-none">
              {BLACK_KEYS.map((bk) => {
                const leftPct = (getWhiteKeyCountBefore(bk) / 7) * 100;
                const unitPct = (1 / 7) * 100;
                const active = keyName === bk;
                return (
                  <button
                    key={bk}
                    type="button"
                    onClick={() => setKeyName(bk)}
                    aria-label={`Tonalitet ${bk}`}
                    className={`pointer-events-auto absolute top-0 rounded-b-lg border text-[13px] font-bold flex items-start justify-center pt-2 ${
                      active
                        ? 'bg-primary text-foreground border-primary-bright'
                        : 'bg-key-black text-foreground border-key-border'
                    }`}
                    style={{
                      left: `calc(${leftPct}% - ${unitPct * 0.3}%)`,
                      width: `${unitPct * 0.6}%`,
                      height: '62%',
                      zIndex: 2,
                    }}
                  >
                    {bk}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* 3. Oktava & Jacina & Sviris */}
        <section className="mt-3 rounded-2xl bg-card border border-light/10 p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
            <div className="flex items-center gap-3">
              <span className="text-[16px] font-bold">{t.octaveShift}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOctaveShift((o) => Math.max(-2, o - 1))}
                  aria-label="-1"
                  className="w-10 h-10 rounded-xl bg-secondary border border-light/15 grid place-items-center hover:bg-accent"
                >
                  <Minus size={18} />
                </button>
                <span className="mono w-9 text-center font-black text-[20px]">
                  {octaveShift > 0 ? `+${octaveShift}` : octaveShift}
                </span>
                <button
                  type="button"
                  onClick={() => setOctaveShift((o) => Math.min(2, o + 1))}
                  aria-label="+1"
                  className="w-10 h-10 rounded-xl bg-secondary border border-light/15 grid place-items-center hover:bg-accent"
                >
                  <Plus size={18} />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-3 flex-1 min-w-[200px]">
              <span className="text-[16px] font-bold whitespace-nowrap">{t.harmonyVolume}</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={harmonyPct}
                onChange={(e) => setHarmonyPct(Number(e.target.value))}
                aria-label={t.harmonyVolume}
                className="flex-1 min-w-[100px] accent-primary cursor-pointer"
              />
              <span className="mono font-black text-[17px] w-[58px] text-right">
                {harmonyPct} %
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setHarmonyOn((h) => !h)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-black border ${
                  harmonyOn
                    ? 'bg-harmony/20 text-harmony-soft border-harmony/50'
                    : 'bg-secondary text-foreground/60 border-light/10'
                }`}
              >
                <Volume2 size={15} /> {harmonyOn ? t.harmonyOn : t.harmonyOff}
              </button>

              <button
                type="button"
                onClick={handlePanic}
                title="PANIC (CC 120 + CC 123)"
                className="inline-flex items-center gap-1 rounded-xl bg-destructive hover:bg-destructive-bright text-foreground px-3 py-2 text-[12px] font-black tracking-wide active:scale-[0.97]"
              >
                <TriangleAlert size={14} /> PANIC
              </button>
            </div>
          </div>

          <div className="mt-3 pt-3 border-t border-light/10 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-[13px] font-black text-harmony-soft flex items-center gap-2 flex-wrap">
                <span>{tercaStatusText}</span>
                {hasMidiOut && (
                  <span className="rounded-md bg-secondary border border-light/10 px-2 py-0.5 text-[11px] font-bold text-foreground/75">
                    {t.webAudioOffBadge}
                  </span>
                )}
              </p>
              <p className="mt-1 text-[19px] sm:text-[22px] font-black">
                {lastPlayed == null ? (
                  <>
                    {t.playing}: <span className="text-foreground/40">—</span>
                  </>
                ) : (
                  <>
                    {t.playing}: <span className="text-foreground">{formatMidiNote(lastPlayed)}</span>
                    {lastHarm != null ? (
                      <>
                        {' + '}
                        <span className="text-harmony">{formatMidiNote(lastHarm)}</span>{' '}
                        <span className="text-foreground/55 font-bold text-[15px]">
                          ({lastHarm - lastPlayed > 0 ? `+${lastHarm - lastPlayed}` : lastHarm - lastPlayed}) •{' '}
                          {activeScale?.intervals && intervalId !== 'dvojna'
                            ? activeScale.label
                            : activeInterval.id === 'terca-gorna'
                            ? t.intervalUp
                            : activeInterval.id === 'terca-dolna'
                            ? t.intervalDown
                            : t.intervalDouble}
                        </span>
                      </>
                    ) : (
                      <span className="ml-2 text-foreground/45 font-bold text-[14px]">
                        — {t.noHarmony}
                      </span>
                    )}
                  </>
                )}
              </p>
            </div>
            <p className="text-[12px] text-foreground/50">
              {latencyMs != null ? `${latencyMs} ms • ` : ''}
              {t.held}: {heldNotes.length ? heldNotes.map((n) => formatMidiNote(n)).join(', ') : '—'}
            </p>
          </div>
        </section>

        {/* 4. Strana Preset Slots */}
        <section className="mt-3 rounded-2xl bg-card border border-light/10 p-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-[13px] font-bold text-foreground/70">
              {t.page} {page} — {t.quickSlots}{' '}
              <span className="text-foreground/40 font-semibold">
                ({t.quickSlotsHint})
              </span>
            </p>
          </div>

          <div className="mt-2 grid grid-cols-4 gap-2">
            {[0, 1, 2, 3].map((i) => {
              const slotIdx = (page - 1) * 4 + i;
              const saved = savedSlots[slotIdx];
              const isHolding = holdingSlot === slotIdx;
              return (
                <button
                  key={slotIdx}
                  type="button"
                  onPointerDown={() => handleSlotPointerDown(slotIdx)}
                  onPointerUp={() => handleSlotPointerUp(slotIdx)}
                  onPointerLeave={() => {
                    if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
                    setHoldingSlot(null);
                  }}
                  className={`rounded-xl py-2.5 px-1 text-center border transition ${
                    isHolding
                      ? 'bg-harmony text-foreground scale-[0.97]'
                      : 'bg-secondary border-light/10 hover:bg-accent'
                  }`}
                >
                  <span className="font-black text-[15px] block">{i + 1}</span>
                  <span className="text-[11px] leading-tight block truncate text-foreground/70">
                    {saved
                      ? `${saved.cfg.key} • ${
                          allScales.find((s) => s.id === saved.cfg.scale)?.label ?? saved.cfg.scale
                        }`
                      : t.emptySlot}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 5. MIDI IN / OUT Bar */}
        <section className="mt-3 rounded-2xl bg-card border border-light/10 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-bold border ${
                midiStatus === 'ok' || midiStatus === 'ready'
                  ? 'bg-harmony/15 text-harmony-soft border-harmony/40'
                  : 'bg-destructive/15 text-destructive-soft border-destructive/40'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  midiStatus === 'ok' || midiStatus === 'ready' ? 'bg-harmony' : 'bg-destructive'
                }`}
              />
              {midiStatus === 'ok'
                ? t.midiConnected
                : midiStatus === 'ready'
                ? t.midiSupported
                : midiStatus === 'checking'
                ? t.midiChecking
                : t.midiDisconnected}
            </span>

            <label className="flex-1 min-w-[160px] flex items-center gap-2 text-[13px] font-bold">
              <Radio size={14} className="shrink-0 text-foreground/60" /> MIDI IN
              <select
                value={selectedInputId}
                onChange={(e) => setSelectedInputId(e.target.value)}
                className="flex-1 min-w-0 rounded-lg bg-background border border-light/15 px-2 py-2 font-bold text-[13px]"
              >
                {midiInputs.length === 0 && <option value="">{t.noMidiIn}</option>}
                {midiInputs.map((inp) => (
                  <option key={inp.id} value={inp.id}>
                    {inp.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex-1 min-w-[160px] flex items-center gap-2 text-[13px] font-bold">
              <Activity size={14} className="shrink-0 text-foreground/60" /> MIDI OUT
              <select
                value={selectedOutputId}
                onChange={(e) => setSelectedOutputId(e.target.value)}
                className="flex-1 min-w-0 rounded-lg bg-background border border-light/15 px-2 py-2 font-bold text-[13px]"
              >
                <option value="">{t.noMidiOutSynth}</option>
                {midiOutputs.map((out) => (
                  <option key={out.id} value={out.id}>
                    {out.name}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => void connectMidi()}
              className="rounded-xl bg-primary hover:bg-primary-bright px-4 py-2 font-black text-[13px]"
            >
              {t.connect}
            </button>
          </div>
          {midiMessage && <p className="mt-2 text-[13px] text-warning">{midiMessage}</p>}
        </section>

        {/* 6. Test Klavijatura C4 - H5 */}
        <section className="mt-3 rounded-2xl bg-card border border-light/10 p-3">
          <div className="flex justify-between flex-wrap gap-2 items-center">
            <h2 className="font-bold text-[15px] flex gap-2 items-center">
              <Keyboard size={18} className="text-harmony" /> {t.testKeyboard}
            </h2>
            <span className="text-[12px] text-foreground/50">
              {t.testKeyboardHint}
            </span>
          </div>

          <div className="mt-3 relative select-none touch-none" style={{ height: 112 }}>
            <div className="absolute inset-0 flex gap-[2px]">
              {testWhiteKeys.map((midi) => {
                const tone = getTestKeyStyle(midi, true);
                return (
                  <button
                    key={midi}
                    type="button"
                    aria-label={formatMidiNote(midi)}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      try {
                        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
                      } catch {
                        // ignore
                      }
                      handleNoteOn(midi, 100, 'screen');
                    }}
                    onPointerUp={() => handleNoteOff(midi, 'screen')}
                    onPointerLeave={() => {
                      if (heldNotes.includes(midi)) handleNoteOff(midi, 'screen');
                    }}
                    className={`flex-1 border border-key-border/40 rounded-b-lg flex items-end justify-center pb-1.5 text-[10px] font-bold ${tone}`}
                  >
                    {formatMidiNote(midi)}
                  </button>
                );
              })}
            </div>

            <div className="absolute inset-0 pointer-events-none">
              {testKeys
                .filter((m) => [1, 3, 6, 8, 10].includes(pitchClass(m)))
                .map((midi) => {
                  const whitesBefore = testWhiteKeys.filter((wk) => wk < midi).length;
                  const totalWhites = testWhiteKeys.length;
                  const leftPct = (whitesBefore / totalWhites) * 100;
                  const unitPct = (1 / totalWhites) * 100;
                  const tone = getTestKeyStyle(midi, false);
                  return (
                    <button
                      key={midi}
                      type="button"
                      aria-label={formatMidiNote(midi)}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        handleNoteOn(midi, 100, 'screen');
                      }}
                      onPointerUp={() => handleNoteOff(midi, 'screen')}
                      className={`pointer-events-auto absolute top-0 rounded-b-md border border-key-border text-[9px] font-bold flex items-start justify-center pt-1.5 ${tone}`}
                      style={{
                        left: `calc(${leftPct}% - ${unitPct * 0.32}%)`,
                        width: `${unitPct * 0.64}%`,
                        height: '62%',
                        zIndex: 2,
                      }}
                    >
                      {formatMidiNote(midi)}
                    </button>
                  );
                })}
            </div>
          </div>

          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-foreground/60">
            <span>
              <i className="inline-block w-3 h-3 bg-scale-light align-middle mr-1 rounded-sm" />{' '}
              {t.inScale}
            </span>
            <span>
              <i className="inline-block w-3 h-3 bg-destructive align-middle mr-1 rounded-sm" />{' '}
              {t.playedNote}
            </span>
            <span>
              <i className="inline-block w-3 h-3 bg-harmony align-middle mr-1 rounded-sm" />{' '}
              {t.harmonyNote}
            </span>
          </div>
        </section>

        <footer className="mt-3 flex flex-wrap justify-between gap-2 text-[12px] text-foreground/40 pb-2">
          <span>Coceski TERCA MIDI • Windows &amp; Android</span>
          <span>Web MIDI + Web Audio</span>
        </footer>
      </div>

      {/* Simplified Postavki / Edit Modal */}
      {editOpen && (
        <div
          className="fixed inset-0 overflow-y-auto pt-[max(1rem,var(--safe-area-inset-top))] pb-6 bg-overlay/70 z-50"
          role="dialog"
          aria-modal="true"
          aria-label={t.settings}
        >
          <div className="min-h-full flex items-start sm:items-center justify-center p-2 sm:p-4">
            <div className="w-full max-w-[760px] rounded-3xl bg-card border border-light/15 p-4 sm:p-5 shadow-2xl">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[22px] font-black">{t.settings}</h2>
                <button
                  type="button"
                  onClick={() => setEditOpen(false)}
                  className="rounded-xl bg-primary hover:bg-primary-bright px-5 py-2.5 font-black text-[15px]"
                >
                  {t.back}
                </button>
              </div>

              {/* MIDI Kanali & Opcii */}
              <section className="mt-4 rounded-2xl border border-light/10 bg-background p-4">
                <div className="mb-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="rounded-xl bg-card border border-light/10 p-3 block">
                    <span className="text-[12px] font-bold text-foreground/60">
                      {t.maxNotesLabel}
                    </span>
                    <select
                      value={maxNotes}
                      onChange={(e) => setMaxNotes(e.target.value as MaxNotesOption)}
                      className="mt-1.5 w-full rounded-lg bg-background border border-light/15 px-3 py-2 font-bold text-[15px]"
                    >
                      <option value="1">1 (Mono)</option>
                      <option value="2">2</option>
                      <option value="4">4</option>
                      <option value="6">6</option>
                      <option value="8">8</option>
                      <option value="unlimited">{t.maxNotesUnlimited}</option>
                    </select>
                  </label>

                  <label className="rounded-xl bg-card border border-light/10 p-3 block">
                    <span className="text-[12px] font-bold text-foreground/60">
                      {t.notePriorityLabel}
                    </span>
                    <select
                      value={notePriority}
                      onChange={(e) => setNotePriority(e.target.value as NotePriorityOption)}
                      className="mt-1.5 w-full rounded-lg bg-background border border-light/15 px-3 py-2 font-bold text-[15px]"
                    >
                      <option value="last">{t.priorityLast}</option>
                      <option value="first">{t.priorityFirst}</option>
                    </select>
                  </label>
                </div>

                <button
                  type="button"
                  onClick={() => setSameInstrument((v) => !v)}
                  aria-pressed={sameInstrument}
                  className={`mb-3 w-full rounded-xl border px-4 py-3 text-left font-black text-[14px] flex items-center justify-between gap-2 transition ${
                    sameInstrument
                      ? 'bg-harmony/20 border-harmony text-harmony-soft'
                      : 'bg-secondary border-light/15 text-foreground/80'
                  }`}
                >
                  <span>{t.sameInstrumentToggle}</span>
                  <span
                    className={`rounded-lg px-2.5 py-1 text-[12px] font-black ${
                      sameInstrument ? 'bg-harmony text-foreground' : 'bg-card text-foreground/60'
                    }`}
                  >
                    {sameInstrument ? t.stateOn : t.stateOff}
                  </span>
                </button>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="rounded-xl bg-card border border-light/10 p-3 block">
                    <span className="text-[12px] font-bold text-foreground/60">
                      {t.midiChannelIn}
                    </span>
                    <select
                      value={midiChannel}
                      onChange={(e) => setMidiChannel(Number(e.target.value))}
                      className="mt-1 w-full rounded-lg bg-secondary border border-light/10 px-3 py-2 font-bold"
                    >
                      {Array.from({ length: 16 }, (_, idx) => (
                        <option key={idx} value={idx}>
                          CH {idx + 1}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="rounded-xl bg-card border border-light/10 p-3 block">
                    <span className="text-[12px] font-bold text-foreground/60">
                      {t.harmonyChannelOut}
                      {sameInstrument ? t.lockedSameChannel : ''}
                    </span>
                    <select
                      value={effectiveHarmonyChannel}
                      disabled={sameInstrument}
                      onChange={(e) => setHarmonyChannel(Number(e.target.value))}
                      className="mt-1 w-full rounded-lg bg-secondary border border-light/10 px-3 py-2 font-bold disabled:opacity-60"
                    >
                      {Array.from({ length: 16 }, (_, idx) => (
                        <option key={idx} value={idx}>
                          CH {idx + 1}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[14px] font-bold">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={filterMidiChannel}
                      onChange={(e) => setFilterMidiChannel(e.target.checked)}
                      className="w-4 h-4"
                    />
                    {t.listenOnlyCh} CH {midiChannel + 1}
                  </label>

                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={midiThru}
                      onChange={(e) => setMidiThru(e.target.checked)}
                      className="w-4 h-4"
                    />
                    {t.midiThruLabel}
                  </label>

                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={sameVel}
                      onChange={(e) => setSameVel(e.target.checked)}
                      className="w-4 h-4"
                    />
                    {t.sameVelocityLabel}
                  </label>

                  <label className={`flex items-center gap-2 ${hasMidiOut ? 'opacity-60' : ''}`}>
                    <input
                      type="checkbox"
                      checked={effectiveSynthOn}
                      disabled={hasMidiOut}
                      onChange={(e) => setSynthOn(e.target.checked)}
                      className="w-4 h-4"
                    />
                    {hasMidiOut ? t.synthDisabledByMidiOut : t.synthEnabledWithoutMidiOut}
                  </label>
                </div>

                <div className="mt-4">
                  <div className="flex justify-between text-[13px] font-bold">
                    <span>{t.transposeLabel}</span>
                    <span className="mono">{transpose > 0 ? `+${transpose}` : transpose}</span>
                  </div>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    value={transpose}
                    onChange={(e) => setTranspose(Number(e.target.value))}
                    className="w-full accent-primary"
                  />
                </div>

                <button
                  type="button"
                  onClick={handlePanic}
                  className="mt-4 w-full rounded-xl bg-destructive hover:bg-destructive-bright py-3 font-black flex items-center justify-center gap-2"
                >
                  <TriangleAlert size={16} /> {t.panicAllOff}
                </button>
              </section>

              {/* Preset strani - Strana 1-4 */}
              <section className="mt-4 rounded-2xl border border-light/10 bg-background p-4">
                <h3 className="font-black text-[16px] flex gap-2 items-center">
                  <Save size={16} className="text-warning" /> {t.presetPagesTitle}
                </h3>

                <div className="mt-3 grid grid-cols-4 gap-2">
                  {[1, 2, 3, 4].map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setEditPage(p)}
                      className={`rounded-xl py-2.5 font-black ${
                        editPage === p
                          ? 'bg-primary text-foreground'
                          : 'bg-secondary border border-light/10'
                      }`}
                    >
                      {t.page} {p}
                    </button>
                  ))}
                </div>

                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {[0, 1, 2, 3].map((i) => {
                    const slotIdx = (editPage - 1) * 4 + i;
                    const saved = savedSlots[slotIdx];
                    return (
                      <div key={slotIdx} className="rounded-xl bg-card border border-light/10 p-3">
                        <p className="font-black text-[14px]">
                          {t.slotWord} {i + 1}{' '}
                          <span className="text-[12px] font-semibold text-foreground/55">
                            —{' '}
                            {saved
                              ? `${saved.cfg.key} • ${
                                  allScales.find((s) => s.id === saved.cfg.scale)?.label ??
                                  saved.cfg.scale
                                }`
                              : t.emptySlot}
                          </span>
                        </p>
                        <div className="mt-2 flex gap-2">
                          <button
                            type="button"
                            onClick={() => recallSlot(slotIdx)}
                            className="flex-1 rounded-lg bg-secondary hover:bg-accent border border-light/10 py-2 text-[13px] font-black"
                          >
                            {t.recallBtn}
                          </button>
                          <button
                            type="button"
                            onClick={() => saveSlot(slotIdx)}
                            className="flex-1 rounded-lg bg-harmony hover:bg-harmony-dark py-2 text-[13px] font-black"
                          >
                            {t.saveHereBtn}
                          </button>
                          {saved && (
                            <button
                              type="button"
                              onClick={() => deleteSlot(slotIdx)}
                              aria-label={`${t.deleteLabel} ${t.slotWord} ${i + 1}`}
                              className="rounded-lg bg-secondary hover:bg-destructive px-3 py-2"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* MIDI Monitor */}
              <section className="mt-4 rounded-2xl border border-light/10 bg-background p-3">
                <div className="flex justify-between items-center">
                  <h3 className="font-black text-[15px]">{t.midiMonitorTitle}</h3>
                  <button
                    type="button"
                    onClick={() => setMonitorLogs([])}
                    className="text-[12px] font-bold text-foreground/60 hover:text-foreground"
                  >
                    {t.clearBtn}
                  </button>
                </div>
                <div className="mt-2 space-y-1 max-h-[140px] overflow-y-auto pr-1">
                  {monitorLogs.length === 0 && (
                    <p className="text-[13px] text-foreground/50">{t.noMidiMessages}</p>
                  )}
                  {monitorLogs.map((log) => (
                    <div key={log.id} className="flex gap-2 text-[12px] leading-snug">
                      <span className="mono text-foreground/40 shrink-0">{log.time}</span>
                      <span
                        className={`[overflow-wrap:anywhere] ${
                          log.kind === 'out'
                            ? 'text-harmony-soft'
                            : log.kind === 'sys'
                            ? 'text-warning'
                            : 'text-foreground/85'
                        }`}
                      >
                        {log.text}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              {/* License */}
              <section className="mt-4 rounded-2xl border border-light/10 bg-background p-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="font-black text-[15px] flex items-center gap-2">
                    <KeyRound size={16} className="text-primary-bright" />
                    {licText.sectionTitle}
                  </h3>
                  <span className="mono text-[12px] font-black text-harmony-soft">
                    {licText.activeLabel}: {licensedCode}
                  </span>
                </div>

                <div className="mt-3 rounded-xl border-2 border-destructive bg-destructive/20 p-3 space-y-2 text-destructive-soft">
                  <p className="text-[14px] sm:text-[15px] font-black leading-snug">
                    {LICENSE_WARNINGS.mk}
                  </p>
                  <p className="text-[13px] font-bold leading-snug border-t border-destructive/30 pt-1.5">
                    {LICENSE_WARNINGS.sr}
                  </p>
                  <p className="text-[13px] font-bold leading-snug border-t border-destructive/30 pt-1.5">
                    {LICENSE_WARNINGS.en}
                  </p>
                </div>

                {!confirmLicenseAction ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmLicenseAction('deactivate')}
                      className="flex-1 min-w-[170px] rounded-xl bg-secondary hover:bg-accent border border-light/15 px-3.5 py-2.5 text-[13px] font-black text-foreground"
                    >
                      {licText.deactivateBtn}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmLicenseAction('delete')}
                      className="flex-1 min-w-[170px] rounded-xl bg-destructive/80 hover:bg-destructive px-3.5 py-2.5 text-[13px] font-black text-foreground inline-flex items-center justify-center gap-1.5"
                    >
                      <Trash2 size={14} /> {licText.deleteBtn}
                    </button>
                  </div>
                ) : (
                  <div className="mt-3 rounded-xl border border-warning/60 bg-warning/10 p-3">
                    <p className="text-[14px] font-black text-foreground">
                      {licText.confirmQuestion}
                    </p>
                    <div className="mt-2.5 flex gap-2">
                      <button
                        type="button"
                        onClick={handleConfirmDeactivateLicense}
                        className="flex-1 rounded-xl bg-destructive hover:bg-destructive-bright py-2.5 text-[13px] font-black text-foreground"
                      >
                        {licText.confirmYes}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmLicenseAction(null)}
                        className="flex-1 rounded-xl bg-secondary hover:bg-accent border border-light/15 py-2.5 text-[13px] font-black text-foreground"
                      >
                        {licText.confirmNo}
                      </button>
                    </div>
                  </div>
                )}
              </section>

              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="mt-4 w-full rounded-2xl bg-primary hover:bg-primary-bright py-3.5 font-black text-[16px]"
              >
                {t.back}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
