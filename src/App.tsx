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
  DEMO_CLOCK_DRIFT_LIMIT_MS,
  DEMO_CODE_MAX_ATTEMPTS,
  DEMO_SAVE_INTERVAL_MS,
  DEMO_TOTAL_MS,
  DemoTamperReason,
  fetchServerTimeMs,
  formatDemoClock,
  getDemoCodeLockState,
  hasSavedDemoCode,
  loadAndReconcileDemoState,
  loadDemoStateSync,
  recordDemoCodeFailure,
  saveDemoState,
  verifyAndSaveDemoCode,
} from './utils/demoStorage';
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
  filter: BiquadFilterNode;
  gain: GainNode;
  baseVol: number;
  isHarm: boolean;
  key: string;
  startedAt: number;
  stopped: boolean;
}

interface SynthContextState {
  ctx: AudioContext;
  master: GainNode;
  voices: Map<string, SynthVoice>;
}

interface ActiveNoteEntry {
  midi: number;
  gen: number;
  harmonies: number[];
  harmChannels: number[];
  origChannel: number;
  sentOrig: boolean;
  sentThru: boolean;
  source: 'midi' | 'screen';
  startedAt: number;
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
  sendPanic?: () => void;
}

const MAX_SYNTH_VOICES = 12;
const MAX_MIDI_QUEUE_SIZE = 512;
const STUCK_HARMONY_TIMEOUT_MS = 4000;
const STUCK_NOTE_TIMEOUT_MS = 6000;

const formatLogTime = (): string => {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
};

const stopAndDisconnectVoice = (v: SynthVoice) => {
  if (v.stopped) return;
  v.stopped = true;
  try {
    v.osc1.onended = null;
    v.osc1.stop();
  } catch {
    // ignore
  }
  try {
    v.osc2.stop();
  } catch {
    // ignore
  }
  try {
    v.osc1.disconnect();
    v.osc2.disconnect();
    v.filter.disconnect();
    v.gain.disconnect();
  } catch {
    // ignore
  }
};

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

// Smooth taper so 1%..100% increases gradually without jumping or staying silent at low values
const harmonyGainCurve = (pct: number): number => {
  if (pct <= 0) return 0;
  const t = Math.max(0, Math.min(1, pct / 100));
  return Math.pow(t, 1.4);
};

const DEFAULT_LISTEN_CH1: boolean[] = Array.from({ length: 16 }, (_, i) => i === 0);
const DEFAULT_OUTPUT_CH3: boolean[] = Array.from({ length: 16 }, (_, i) => i === 2);

const loadChannelMask = (storageKey: string, fallbackMask: boolean[]): boolean[] => {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (
        Array.isArray(parsed) &&
        parsed.length === 16 &&
        parsed.every((v) => typeof v === 'boolean')
      ) {
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return [...fallbackMask];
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
  const [sameInstrument, setSameInstrument] = useState<boolean>(false);
  const [harmonyChannel, setHarmonyChannel] = useState<number>(2);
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
  const [listenChannels, setListenChannels] = useState<boolean[]>(() =>
    loadChannelMask('coceski-terca-listen-channels-v2', DEFAULT_LISTEN_CH1)
  );
  const [outputChannels, setOutputChannels] = useState<boolean[]>(() =>
    loadChannelMask('coceski-terca-output-channels-v2', DEFAULT_OUTPUT_CH3)
  );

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
  const [lastMidiEvent, setLastMidiEvent] = useState<string>('');
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [monitorLogs, setMonitorLogs] = useState<MonitorItem[]>([]);
  const [holdingSlot, setHoldingSlot] = useState<number | null>(null);
  const [panicFlash, setPanicFlash] = useState<boolean>(false);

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

  const effectiveSynthOn = synthOn;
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

  const activeOutputChList = useMemo(() => {
    const list: number[] = [];
    for (let i = 0; i < 16; i++) {
      if (outputChannels[i]) list.push(i);
    }
    return list;
  }, [outputChannels]);

  const tercaStatusText = sameInstrument
    ? `${t.sameInstStatusPrefix} (CH ${midiChannel + 1}) - ${targetInstrumentLabel}`
    : `${t.separateChStatusPrefix} CH ${
        activeOutputChList.length > 0
          ? activeOutputChList.map((c) => c + 1).join(', ')
          : effectiveHarmonyChannel + 1
      } (${t.origShort} CH ${midiChannel + 1}) - ${targetInstrumentLabel}`;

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
  const activeNoteMapRef = useRef<Map<string, ActiveNoteEntry>>(new Map());
  const harmonyRefCountRef = useRef<Map<string, number>>(new Map());
  const harmonyOnAtRef = useRef<Map<string, number>>(new Map());
  const noteGenerationRef = useRef<number>(0);
  const lastInputActivityAtRef = useRef<number>(Date.now());
  const idleSinceRef = useRef<number | null>(null);
  const screenPointerNotesRef = useRef<Map<number, { midi: number; ch: number }>>(new Map());
  const midiRxQueueRef = useRef<[number, number, number][]>([]);
  const midiRxDrainingRef = useRef<boolean>(false);
  const logCounterRef = useRef<number>(0);
  const monitorLogsRef = useRef<MonitorItem[]>([]);
  const synthRef = useRef<SynthContextState | null>(null);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdTriggeredRef = useRef<boolean>(false);
  const midiAccessRef = useRef<MIDIAccess | null>(null);
  const syncPortsRef = useRef<() => void>(() => {});
  const selectedInputRef = useRef<string>('');
  const selectedOutputRef = useRef<string>('');
  const androidSelectedInputRef = useRef<string>('');
  const androidSelectedOutputRef = useRef<string>('');
  const filterMidiChannelRef = useRef<boolean>(true);
  const sameInstrumentRef = useRef<boolean>(sameInstrument);
  const listenChannelsRef = useRef<boolean[]>(listenChannels);
  const outputChannelsRef = useRef<boolean[]>(outputChannels);
  const hasEditedOutputChannelsRef = useRef<boolean>(false);
  const recentHarmEchoUntilRef = useRef<Map<string, number>>(new Map());
  const recentCtrlEchoRef = useRef<Map<string, { val: number; at: number }>>(new Map());
  const midiThruRef = useRef<boolean>(true);
  const demoLockedRef = useRef<boolean>(false);
  const sustainDownByChRef = useRef<Set<number>>(new Set());
  const sustainedNotesRef = useRef<Set<string>>(new Set());
  const sentNotesRef = useRef<Set<string>>(new Set());
  const usedChannelsRef = useRef<Set<number>>(new Set([0, 1, 2]));
  const panicSweepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panicFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxNotesRef = useRef<MaxNotesOption>(maxNotes);
  const notePriorityRef = useRef<NotePriorityOption>(notePriority);
  const editOpenRef = useRef<boolean>(editOpen);
  const lastPlayedRef = useRef<number | null>(null);
  const lastHarmRef = useRef<number | null>(null);
  const lastMidiEventRef = useRef<string>('');
  const latencyMsRef = useRef<number | null>(null);
  const uiFlushRafRef = useRef<number | null>(null);
  const uiDirtyRef = useRef<{
    held: boolean;
    harm: boolean;
    last: boolean;
    logs: boolean;
  }>({ held: false, harm: false, last: false, logs: false });
  const tRef = useRef(t);

  useEffect(() => {
    editOpenRef.current = editOpen;
    if (editOpen) {
      setMonitorLogs([...monitorLogsRef.current]);
    }
  }, [editOpen]);

  const scheduleUiFlush = useCallback(() => {
    if (uiFlushRafRef.current !== null) return;
    uiFlushRafRef.current = requestAnimationFrame(() => {
      uiFlushRafRef.current = null;
      const dirty = uiDirtyRef.current;
      if (dirty.held) {
        dirty.held = false;
        const heldSet = new Set<number>();
        activeNoteMapRef.current.forEach((entry) => heldSet.add(entry.midi));
        setHeldNotes(Array.from(heldSet));
      }
      if (dirty.harm) {
        dirty.harm = false;
        const notes = new Set<number>();
        harmonyRefCountRef.current.forEach((count, key) => {
          if (count > 0) {
            const noteNum = Number(key.split(':')[1]);
            if (Number.isFinite(noteNum)) notes.add(noteNum);
          }
        });
        setActiveHarmonies(Array.from(notes));
      }
      if (dirty.last) {
        dirty.last = false;
        setLastPlayed(lastPlayedRef.current);
        setLastHarm(lastHarmRef.current);
        setLastMidiEvent(lastMidiEventRef.current);
        setLatencyMs(latencyMsRef.current);
      }
      if (dirty.logs) {
        dirty.logs = false;
        if (editOpenRef.current) {
          setMonitorLogs([...monitorLogsRef.current]);
        }
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (uiFlushRafRef.current !== null) {
        cancelAnimationFrame(uiFlushRafRef.current);
        uiFlushRafRef.current = null;
      }
    };
  }, []);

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
    sameInstrumentRef.current = sameInstrument;
  }, [sameInstrument]);

  useEffect(() => {
    midiThruRef.current = midiThru;
  }, [midiThru]);

  useEffect(() => {
    listenChannelsRef.current = listenChannels;
    try {
      localStorage.setItem('coceski-terca-listen-channels-v2', JSON.stringify(listenChannels));
    } catch {
      // ignore
    }
  }, [listenChannels]);

  useEffect(() => {
    outputChannelsRef.current = outputChannels;
    try {
      localStorage.setItem('coceski-terca-output-channels-v2', JSON.stringify(outputChannels));
    } catch {
      // ignore
    }
  }, [outputChannels]);

  useEffect(() => {
    selectedInputRef.current = selectedInputId;
    if (window.AndroidMidi?.selectInput && selectedInputId !== androidSelectedInputRef.current) {
      androidSelectedInputRef.current = selectedInputId;
      if (selectedInputId) {
        window.AndroidMidi.selectInput(selectedInputId);
      }
    } else if (!window.AndroidMidi) {
      syncPortsRef.current();
    }
  }, [selectedInputId]);

  useEffect(() => {
    selectedOutputRef.current = selectedOutputId;
    if (window.AndroidMidi?.selectOutput && selectedOutputId !== androidSelectedOutputRef.current) {
      androidSelectedOutputRef.current = selectedOutputId;
      if (selectedOutputId) {
        window.AndroidMidi.selectOutput(selectedOutputId);
      }
    }
  }, [selectedOutputId]);

  useEffect(() => {
    if (!synthOn && synthRef.current) {
      synthRef.current.voices.forEach((v) => stopAndDisconnectVoice(v));
      synthRef.current.voices.clear();
      try {
        if (synthRef.current.ctx.state === 'running') {
          void synthRef.current.ctx.suspend();
        }
      } catch {
        // ignore
      }
    }
  }, [synthOn]);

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

  const appendLog = useCallback(
    (text: string, kind: 'in' | 'out' | 'sys' = 'in') => {
      const id = ++logCounterRef.current;
      const time = formatLogTime();
      const next = [{ id, time, text, kind }, ...monitorLogsRef.current];
      if (next.length > 20) next.length = 20;
      monitorLogsRef.current = next;
      if (editOpenRef.current) {
        uiDirtyRef.current.logs = true;
        scheduleUiFlush();
      }
    },
    [scheduleUiFlush]
  );

  const ensureSynth = useCallback((): SynthContextState | null => {
    if (synthRef.current) {
      if (synthRef.current.ctx.state === 'closed') {
        synthRef.current = null;
      } else {
        return synthRef.current;
      }
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      const ctx = new AudioCtx();
      const master = ctx.createGain();
      master.gain.value = 0.55;
      master.connect(ctx.destination);
      const state: SynthContextState = { ctx, master, voices: new Map() };
      synthRef.current = state;
      return state;
    } catch {
      return null;
    }
  }, []);

  const synthNoteOn = useCallback(
    (midi: number, velocity: number, isHarm: boolean) => {
      if (!Number.isFinite(midi) || midi < 0 || midi > 127) return;
      const s = ensureSynth();
      if (!s || s.ctx.state === 'closed') return;
      if (s.ctx.state === 'suspended') {
        void s.ctx.resume().catch(() => {});
      }
      const key = `${midi}:${isHarm ? 'h' : 'm'}`;
      const existing = s.voices.get(key);
      if (existing) {
        stopAndDisconnectVoice(existing);
        s.voices.delete(key);
      }

      while (s.voices.size >= MAX_SYNTH_VOICES) {
        let oldestKey: string | null = null;
        let oldestAt = Infinity;
        s.voices.forEach((voice, k) => {
          if (voice.startedAt < oldestAt) {
            oldestAt = voice.startedAt;
            oldestKey = k;
          }
        });
        if (!oldestKey) break;
        const oldestVoice = s.voices.get(oldestKey);
        if (oldestVoice) stopAndDisconnectVoice(oldestVoice);
        s.voices.delete(oldestKey);
      }

      try {
        const freq = 440 * Math.pow(2, (midi - 69) / 12);
        const now = s.ctx.currentTime;
        const gain = s.ctx.createGain();
        const baseVol = (Math.max(0, Math.min(127, velocity)) / 127) * 0.32;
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

        const voice: SynthVoice = {
          osc1,
          osc2,
          filter,
          gain,
          baseVol,
          isHarm,
          key,
          startedAt: Date.now(),
          stopped: false,
        };

        osc1.onended = () => {
          voice.stopped = true;
          try {
            osc1.disconnect();
            osc2.disconnect();
            filter.disconnect();
            gain.disconnect();
          } catch {
            // ignore
          }
          if (s.voices.get(key) === voice) {
            s.voices.delete(key);
          }
        };

        osc1.start(now);
        osc2.start(now);
        s.voices.set(key, voice);
      } catch {
        // ignore audio scheduling errors on overloaded devices
      }
    },
    [ensureSynth]
  );

  const synthNoteOff = useCallback((midi: number, isHarm: boolean) => {
    const s = synthRef.current;
    if (!s || s.ctx.state === 'closed') return;
    const key = `${midi}:${isHarm ? 'h' : 'm'}`;
    const v = s.voices.get(key);
    if (!v) return;
    s.voices.delete(key);
    if (v.stopped) return;
    v.stopped = true;
    const now = s.ctx.currentTime;
    try {
      v.gain.gain.cancelScheduledValues(now);
      v.gain.gain.setValueAtTime(Math.max(0.0001, v.gain.gain.value), now);
      v.gain.gain.linearRampToValueAtTime(0, now + 0.05);
      v.osc1.stop(now + 0.06);
      v.osc2.stop(now + 0.06);
    } catch {
      stopAndDisconnectVoice(v);
      return;
    }
    if (s.ctx.state !== 'running') {
      stopAndDisconnectVoice(v);
    }
  }, []);

  const sendRawMidi = useCallback((bytes: number[]) => {
    if (!bytes || bytes.length < 2) return;
    const b0 = (bytes[0] ?? 0) & 0xff;
    const b1 = (bytes[1] ?? 0) & 0x7f;
    const b2 = (bytes[2] ?? 0) & 0x7f;
    const cmd = b0 & 0xf0;
    const ch = b0 & 0x0f;
    if (cmd === 0x90 && b2 > 0) {
      sentNotesRef.current.add(`${ch}:${b1}`);
      usedChannelsRef.current.add(ch);
    } else if (cmd === 0x80 || (cmd === 0x90 && b2 === 0)) {
      sentNotesRef.current.delete(`${ch}:${b1}`);
    }
    const out = activeMidiOutRef.current;
    if (out) {
      try {
        out.send(bytes.length === 2 ? [b0, b1] : [b0, b1, b2]);
      } catch {
        // ignore
      }
      return;
    }
    if (window.AndroidMidi?.sendMidi) {
      try {
        window.AndroidMidi.sendMidi(b0, b1, b2);
      } catch {
        // ignore
      }
    }
  }, []);

  // Smoothly update live harmony gain on held internal Web Audio synth notes
  useEffect(() => {
    const s = synthRef.current;
    if (s && s.ctx.state !== 'closed') {
      const now = s.ctx.currentTime;
      const scale = sameVel ? 1 : harmonyGainCurve(harmonyPct);
      s.voices.forEach((v) => {
        if (v.isHarm && !v.stopped) {
          try {
            v.gain.gain.setTargetAtTime(v.baseVol * scale, now, 0.02);
          } catch {
            // ignore
          }
        }
      });
    }
  }, [harmonyPct, sameVel]);

  const syncActiveHarmonyDisplay = useCallback(() => {
    uiDirtyRef.current.harm = true;
    scheduleUiFlush();
  }, [scheduleUiFlush]);

  const isHarmonyNoteActiveAnywhere = useCallback((h: number): boolean => {
    for (const [refKey, count] of harmonyRefCountRef.current.entries()) {
      if (count > 0 && Number(refKey.split(':')[1]) === h) {
        return true;
      }
    }
    return false;
  }, []);

  const isOrigNoteActiveAnywhere = useCallback((midi: number): boolean => {
    for (const entry of activeNoteMapRef.current.values()) {
      if (entry.midi === midi) return true;
    }
    return false;
  }, []);

  const releaseNoteVoices = useCallback(
    (midi: number, source: 'midi' | 'screen', channel?: number, expectedGen?: number) => {
      const ch = Math.max(0, Math.min(15, channel ?? settingsRef.current.midiChannel));
      const noteKey = `${ch}:${midi}`;
      const entry = activeNoteMapRef.current.get(noteKey);
      if (expectedGen !== undefined && entry && entry.gen !== expectedGen) {
        return [];
      }
      if (!entry && source === 'midi') {
        sustainedNotesRef.current.delete(noteKey);
        return [];
      }
      sustainedNotesRef.current.delete(noteKey);
      const harmonies = entry?.harmonies || [];
      const harmChannels = entry?.harmChannels || [];
      const origCh = entry?.origChannel ?? ch;
      const effSource = entry?.source ?? source;
      const shouldSendOrigOff = effSource === 'screen' || Boolean(entry?.sentOrig);

      activeNoteMapRef.current.delete(noteKey);
      uiDirtyRef.current.held = true;

      if (shouldSendOrigOff) {
        const stillUsedByHarmOnSameCh =
          Math.max(0, harmonyRefCountRef.current.get(`${origCh}:${midi}`) ?? 0) > 0;
        if (!stillUsedByHarmOnSameCh) {
          sendRawMidi([0x80 + origCh, midi, 0]);
        }
      }

      const stoppedHarmoniesSet = new Set<number>();
      harmChannels.forEach((harmCh) => {
        harmonies.forEach((h) => {
          const refKey = `${harmCh}:${h}`;
          const rawCount = harmonyRefCountRef.current.get(refKey) ?? 0;
          const nextCount = Math.max(0, rawCount - 1);
          if (nextCount === 0) {
            harmonyRefCountRef.current.delete(refKey);
            harmonyOnAtRef.current.delete(refKey);
            const origEntryForH = activeNoteMapRef.current.get(`${harmCh}:${h}`);
            const stillHeldOrigOnSameCh = Boolean(origEntryForH && origEntryForH.sentOrig);
            if (!stillHeldOrigOnSameCh) {
              if (harmCh !== origCh) {
                recentHarmEchoUntilRef.current.set(`${harmCh}:${h}`, Date.now() + 120);
              }
              sendRawMidi([0x80 + harmCh, h, 0]);
            }
            if (!isHarmonyNoteActiveAnywhere(h)) {
              stoppedHarmoniesSet.add(h);
              synthNoteOff(h, true);
            }
          } else {
            harmonyRefCountRef.current.set(refKey, nextCount);
          }
        });
      });

      syncActiveHarmonyDisplay();
      if (!isOrigNoteActiveAnywhere(midi)) {
        synthNoteOff(midi, false);
      }
      scheduleUiFlush();

      return Array.from(stoppedHarmoniesSet);
    },
    [
      isHarmonyNoteActiveAnywhere,
      isOrigNoteActiveAnywhere,
      scheduleUiFlush,
      sendRawMidi,
      syncActiveHarmonyDisplay,
      synthNoteOff,
    ]
  );

  const releaseHeldHarmoniesOnSustainUp = useCallback(
    (sustainCh: number) => {
      const waitingKeys = Array.from(sustainedNotesRef.current).filter((k) =>
        k.startsWith(`${sustainCh}:`)
      );
      waitingKeys.forEach((noteKey) => {
        sustainedNotesRef.current.delete(noteKey);
        const [chStr, midiStr] = noteKey.split(':');
        const ch = Number(chStr);
        const midi = Number(midiStr);
        const entry = activeNoteMapRef.current.get(noteKey);
        if (entry) {
          releaseNoteVoices(entry.midi, entry.source, entry.origChannel);
        } else if (Number.isFinite(ch) && Number.isFinite(midi)) {
          sendRawMidi([0x80 + ch, midi, 0]);
        }
      });

      // Extra safety net: if no keys are held on any channel, clear any orphaned terca notes
      if (activeNoteMapRef.current.size === 0) {
        const toStop = new Map<string, { harmCh: number; h: number }>();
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
        toStop.forEach(({ harmCh, h }) => {
          sendRawMidi([0x80 + harmCh, h, 0]);
          synthNoteOff(h, true);
        });
        harmonyRefCountRef.current.clear();
        harmonyOnAtRef.current.clear();
        const leftover = Array.from(sentNotesRef.current);
        sentNotesRef.current.clear();
        leftover.forEach((key) => {
          const [chStr, noteStr] = key.split(':');
          const ch = Number(chStr);
          const n = Number(noteStr);
          if (Number.isFinite(ch) && Number.isFinite(n)) {
            sendRawMidi([0x80 + ch, n, 0]);
          }
        });
        screenPointerNotesRef.current.clear();
      }

      uiDirtyRef.current.held = true;
      syncActiveHarmonyDisplay();
      scheduleUiFlush();
      appendLog(`CH${sustainCh + 1} CC 64 = 0 → ${waitingKeys.length} sustained note(s) OFF`, 'sys');
    },
    [appendLog, releaseNoteVoices, scheduleUiFlush, sendRawMidi, syncActiveHarmonyDisplay, synthNoteOff]
  );

  const handleNoteOn = useCallback(
    (midi: number, velocity: number, source: 'midi' | 'screen', channel?: number) => {
      if (!Number.isFinite(midi) || midi < 0 || midi > 127) return;
      if (demoLockedRef.current) return;
      const start = performance.now();
      const cfg = settingsRef.current;
      const origCh = Math.max(0, Math.min(15, channel ?? cfg.midiChannel));
      const noteKey = `${origCh}:${midi}`;

      // Anti-loop: ignore incoming Note ON if it is an active terca note we just sent on this same channel
      if (
        source === 'midi' &&
        (harmonyRefCountRef.current.get(`${origCh}:${midi}`) ?? 0) > 0 &&
        !activeNoteMapRef.current.has(noteKey)
      ) {
        return;
      }

      const nowMs = Date.now();
      lastInputActivityAtRef.current = nowMs;
      idleSinceRef.current = null;

      // Re-pressing the same note on the same channel before Note OFF: turn off old generation FIRST
      const prevEntry = activeNoteMapRef.current.get(noteKey);
      if (sustainedNotesRef.current.has(noteKey) || prevEntry) {
        sustainedNotesRef.current.delete(noteKey);
        releaseNoteVoices(midi, source, origCh, prevEntry?.gen);
      }

      const maxLimit =
        maxNotesRef.current === 'unlimited' ? null : Number(maxNotesRef.current);
      if (maxLimit !== null) {
        const sameChEntries: ActiveNoteEntry[] = [];
        activeNoteMapRef.current.forEach((e) => {
          if (e.origChannel === origCh) sameChEntries.push(e);
        });
        if (sameChEntries.length >= maxLimit) {
          if (maxLimit === 1) {
            // Mono mode (per channel): FIRST turn off previous terca on this channel, THEN turn on new
            for (let i = 0; i < sameChEntries.length; i++) {
              releaseNoteVoices(
                sameChEntries[i].midi,
                sameChEntries[i].source,
                origCh,
                sameChEntries[i].gen
              );
            }
          } else if (notePriorityRef.current === 'last') {
            const needToEvict = sameChEntries.length - maxLimit + 1;
            for (let i = 0; i < needToEvict && i < sameChEntries.length; i++) {
              releaseNoteVoices(
                sameChEntries[i].midi,
                sameChEntries[i].source,
                origCh,
                sameChEntries[i].gen
              );
            }
          } else {
            return;
          }
        }
      }

      const rawHarmonies = Array.from(new Set(computeHarmony(midi, cfg)));
      const sendOrig = source === 'screen' || midiThruRef.current;
      const targetHarmChannels: number[] = [];
      if (cfg.harmonyPct > 0) {
        if (sameInstrumentRef.current) {
          if (outputChannelsRef.current[origCh]) {
            targetHarmChannels.push(origCh);
          }
        } else {
          for (let ch = 0; ch < 16; ch++) {
            if (outputChannelsRef.current[ch]) {
              targetHarmChannels.push(ch);
            }
          }
        }
      }
      const shouldSendTerca = targetHarmChannels.length > 0;
      const playedHarmonies = shouldSendTerca ? rawHarmonies : [];
      const activeHarmChannels = playedHarmonies.length > 0 ? targetHarmChannels : [];
      const clampedVel = Math.max(1, Math.min(127, velocity));
      const lizgac = Math.max(0, Math.min(100, cfg.harmonyPct));
      const tercaVelocity = cfg.sameVel
        ? clampedVel
        : Math.max(1, Math.min(127, Math.round(clampedVel * Math.pow(lizgac / 100, 1.4))));
      const gen = ++noteGenerationRef.current;

      activeNoteMapRef.current.set(noteKey, {
        midi,
        gen,
        harmonies: playedHarmonies,
        harmChannels: activeHarmChannels,
        origChannel: origCh,
        sentThru: midiThruRef.current,
        sentOrig: sendOrig,
        source,
        startedAt: nowMs,
      });
      lastPlayedRef.current = midi;
      lastHarmRef.current = playedHarmonies[0] ?? null;
      lastMidiEventRef.current =
        playedHarmonies.length > 0 && activeHarmChannels.length > 0
          ? `IN CH${origCh + 1} note ${midi} -> OUT CH${activeHarmChannels
              .map((c) => c + 1)
              .join(',')} note ${playedHarmonies.join(',')}`
          : `IN CH${origCh + 1} note ${midi} -> OUT —`;
      uiDirtyRef.current.held = true;
      uiDirtyRef.current.last = true;

      if (sendOrig) {
        sendRawMidi([0x90 + origCh, midi, clampedVel]);
      }

      const synthHarmToStartSet = new Set<number>();
      if (playedHarmonies.length > 0 && activeHarmChannels.length > 0) {
        activeHarmChannels.forEach((harmCh) => {
          playedHarmonies.forEach((h) => {
            const refKey = `${harmCh}:${h}`;
            const prevCount = Math.max(0, harmonyRefCountRef.current.get(refKey) ?? 0);
            const wasActiveAnywhere = isHarmonyNoteActiveAnywhere(h);
            harmonyRefCountRef.current.set(refKey, prevCount + 1);
            harmonyOnAtRef.current.set(refKey, nowMs);
            if (prevCount > 0) {
              // Retriggering the same terca on the same channel: ALWAYS send Note OFF BEFORE Note ON
              sendRawMidi([0x80 + harmCh, h, 0]);
            }
            sendRawMidi([0x90 + harmCh, h, tercaVelocity]);
            if (!wasActiveAnywhere || !synthRef.current?.voices.has(`${h}:h`)) {
              synthHarmToStartSet.add(h);
            }
          });
        });
      }

      if (cfg.synthOn) {
        synthNoteOn(midi, clampedVel, false);
        synthHarmToStartSet.forEach((h) => {
          synthNoteOn(h, clampedVel, true);
        });
      }

      syncActiveHarmonyDisplay();

      const elapsed = Math.round(performance.now() - start);
      latencyMsRef.current = elapsed;
      scheduleUiFlush();
      if (editOpenRef.current) {
        appendLog(
          `CH${origCh + 1} ON ${formatMidiNote(midi)} (${midi}) → ${
            playedHarmonies.map((h) => formatMidiNote(h)).join(', ') || '—'
          }`,
          'in'
        );
        if (playedHarmonies.length > 0 && activeHarmChannels.length > 0) {
          appendLog(
            `OUT CH${activeHarmChannels.map((c) => c + 1).join(',')}: ${playedHarmonies
              .map((h) => formatMidiNote(h))
              .join(', ')} • vel=${tercaVelocity} • ${elapsed} ms`,
            'out'
          );
        }
      }
    },
    [
      appendLog,
      isHarmonyNoteActiveAnywhere,
      releaseNoteVoices,
      scheduleUiFlush,
      sendRawMidi,
      syncActiveHarmonyDisplay,
      synthNoteOn,
    ]
  );

  const handleNoteOff = useCallback(
    (midi: number, source: 'midi' | 'screen', channel?: number) => {
      if (!Number.isFinite(midi) || midi < 0 || midi > 127) return;
      const ch = Math.max(0, Math.min(15, channel ?? settingsRef.current.midiChannel));
      const noteKey = `${ch}:${midi}`;

      // Sustain pedal down on this channel: retain evidence so CC 64 = 0 releases waiting terca notes cleanly
      if (source === 'midi' && sustainDownByChRef.current.has(ch)) {
        if (activeNoteMapRef.current.has(noteKey)) {
          sustainedNotesRef.current.add(noteKey);
          return;
        }
      }

      lastInputActivityAtRef.current = Date.now();
      const existingEntry = activeNoteMapRef.current.get(noteKey);
      const hadEntry = Boolean(existingEntry);
      const savedHarmonies = existingEntry?.harmonies ? [...existingEntry.harmonies] : [];
      const savedHarmChannels = existingEntry?.harmChannels ? [...existingEntry.harmChannels] : [];
      const stoppedHarmonies = releaseNoteVoices(midi, source, ch, existingEntry?.gen);
      if (hadEntry) {
        lastMidiEventRef.current =
          savedHarmonies.length > 0 && savedHarmChannels.length > 0
            ? `IN CH${ch + 1} note ${midi} OFF -> OUT CH${savedHarmChannels
                .map((c) => c + 1)
                .join(',')} note ${savedHarmonies.join(',')} OFF`
            : `IN CH${ch + 1} note ${midi} OFF -> OUT —`;
        uiDirtyRef.current.last = true;
        scheduleUiFlush();
      }

      // Extra safety net: if no keys are held on any channel, force-silence any orphaned harmonies/voices
      if (activeNoteMapRef.current.size === 0) {
        if (harmonyRefCountRef.current.size > 0 || harmonyOnAtRef.current.size > 0) {
          harmonyRefCountRef.current.forEach((_, refKey) => {
            const [chStr, noteStr] = refKey.split(':');
            const offCh = Number(chStr);
            const h = Number(noteStr);
            if (Number.isFinite(offCh) && Number.isFinite(h)) {
              sendRawMidi([0x80 + offCh, h, 0]);
              synthNoteOff(h, true);
            }
          });
          harmonyRefCountRef.current.clear();
          harmonyOnAtRef.current.clear();
          syncActiveHarmonyDisplay();
        }
        if (sentNotesRef.current.size > 0) {
          const leftover = Array.from(sentNotesRef.current);
          sentNotesRef.current.clear();
          leftover.forEach((key) => {
            const [chStr, noteStr] = key.split(':');
            const offCh = Number(chStr);
            const n = Number(noteStr);
            if (Number.isFinite(offCh) && Number.isFinite(n)) {
              sendRawMidi([0x80 + offCh, n, 0]);
            }
          });
        }
        const s = synthRef.current;
        if (s && s.voices.size > 0) {
          s.voices.forEach((v) => stopAndDisconnectVoice(v));
          s.voices.clear();
        }
      } else if (
        !hadEntry &&
        (source === 'screen' || midiThruRef.current) &&
        (harmonyRefCountRef.current.get(`${ch}:${midi}`) ?? 0) === 0
      ) {
        sendRawMidi([0x80 + ch, midi, 0]);
      }

      if (editOpenRef.current) {
        appendLog(
          `CH${ch + 1} OFF ${formatMidiNote(midi)} → off ${
            stoppedHarmonies.map((h) => formatMidiNote(h)).join(', ') || '—'
          }`,
          'in'
        );
      }
    },
    [appendLog, releaseNoteVoices, scheduleUiFlush, sendRawMidi, syncActiveHarmonyDisplay, synthNoteOff]
  );

  const handleIncomingMidiData = useCallback(
    (status: number, d1: number, d2: number) => {
      // Ignore System Common / Real-Time (MIDI Clock 0xF8, Active Sensing 0xFE, SysEx, etc.)
      if (status >= 0xf0) return;

      const cmd = status & 0xf0;
      const inCh = status & 0x0f;
      const note = d1 & 0x7f;
      const vel = d2 & 0x7f;

      if (inCh === 9) return;
      const isNoteOff = cmd === 0x80 || (cmd === 0x90 && vel === 0);
      const noteKey = `${inCh}:${note}`;
      const isTrackedOrig = activeNoteMapRef.current.has(noteKey);

      // Listen only to checked input channels (except Note OFF for an already-tracked note)
      if (!listenChannelsRef.current[inCh]) {
        if (!(isNoteOff && isTrackedOrig)) return;
      }

      // Anti-loop: ignore echoed Note ON/OFF for an active or just-released terca note that we sent on this channel
      const recentEchoUntil = recentHarmEchoUntilRef.current.get(noteKey) ?? 0;
      const isRecentEcho = recentEchoUntil > Date.now();
      if (recentEchoUntil > 0 && !isRecentEcho) {
        recentHarmEchoUntilRef.current.delete(noteKey);
      }
      if (
        !isTrackedOrig &&
        ((harmonyRefCountRef.current.get(noteKey) ?? 0) > 0 || isRecentEcho)
      ) {
        if (cmd === 0x90 || cmd === 0x80) return;
      }

      const getControllerDestChannels = (): number[] => {
        const dest = new Set<number>();
        if (sameInstrumentRef.current) {
          if (outputChannelsRef.current[inCh]) dest.add(inCh);
        } else {
          for (let ch = 0; ch < 16; ch++) {
            if (outputChannelsRef.current[ch]) dest.add(ch);
          }
        }
        if (midiThruRef.current) {
          dest.add(inCh);
        }
        return Array.from(dest);
      };

      const isEchoedController = (): boolean => {
        const rec = recentCtrlEchoRef.current.get(`${inCh}:${cmd}:${note}`);
        if (!rec) return false;
        const now = Date.now();
        if (now - rec.at > 40) {
          recentCtrlEchoRef.current.delete(`${inCh}:${cmd}:${note}`);
          return false;
        }
        return rec.val === vel;
      };

      const forwardController = (ccStatusBase: number, d1Val: number, d2Val: number) => {
        const now = Date.now();
        const dests = getControllerDestChannels();
        dests.forEach((outCh) => {
          recentCtrlEchoRef.current.set(`${outCh}:${ccStatusBase}:${d1Val}`, {
            val: d2Val,
            at: now,
          });
          sendRawMidi([ccStatusBase + outCh, d1Val, d2Val]);
        });
      };

      if (cmd === 0x90 && vel > 0) {
        handleNoteOn(note, vel, 'midi', inCh);
      } else if (isNoteOff) {
        handleNoteOff(note, 'midi', inCh);
      } else if (cmd === 0xb0 && note === 64) {
        if (isEchoedController()) return;
        lastInputActivityAtRef.current = Date.now();
        forwardController(0xb0, 64, vel);
        if (vel >= 64) {
          sustainDownByChRef.current.add(inCh);
          idleSinceRef.current = null;
        } else {
          sustainDownByChRef.current.delete(inCh);
          releaseHeldHarmoniesOnSustainUp(inCh);
        }
        if (editOpenRef.current) {
          appendLog(`CH${inCh + 1} CC 64 = ${vel}`, 'in');
        }
      } else if (cmd === 0xe0) {
        if (isEchoedController()) return;
        // Forward Pitch Bend from input channel to harmony output channel(s)
        forwardController(0xe0, note, vel);
      } else if (
        cmd === 0xb0 &&
        (note === 11 || note === 1 || note === 5 || note === 65 || note === 68)
      ) {
        if (isEchoedController()) return;
        // Forward CC11 Expression, CC1 Modulation, CC5 Portamento Time, CC65 Portamento ON/OFF, CC68 Legato
        forwardController(0xb0, note, vel);
      }
    },
    [appendLog, handleNoteOff, handleNoteOn, releaseHeldHarmoniesOnSustainUp, sendRawMidi]
  );

  const drainMidiQueue = useCallback(() => {
    if (midiRxDrainingRef.current) return;
    midiRxDrainingRef.current = true;
    try {
      const queue = midiRxQueueRef.current;
      let head = 0;
      while (head < queue.length) {
        const msg = queue[head++];
        if (msg) {
          handleIncomingMidiData(msg[0], msg[1], msg[2]);
        }
      }
      queue.length = 0;
    } finally {
      midiRxDrainingRef.current = false;
    }
  }, [handleIncomingMidiData]);

  const enqueueMidiMessage = useCallback(
    (status: number, d1: number, d2: number) => {
      if (status >= 0xf0) return;
      const cmd = status & 0xf0;
      const note = d1 & 0x7f;
      const vel = d2 & 0x7f;
      const keep =
        cmd === 0x90 ||
        cmd === 0x80 ||
        cmd === 0xe0 ||
        (cmd === 0xb0 &&
          (note === 64 || note === 11 || note === 1 || note === 5 || note === 65 || note === 68));
      if (!keep) return;

      const isUrgent =
        cmd === 0x80 || (cmd === 0x90 && vel === 0) || (cmd === 0xb0 && note === 64 && vel === 0);
      if (midiRxQueueRef.current.length >= MAX_MIDI_QUEUE_SIZE && !isUrgent) {
        return;
      }
      midiRxQueueRef.current.push([status & 0xff, note, vel]);
      drainMidiQueue();
    },
    [drainMidiQueue]
  );

  const enqueueMidiBatch = useCallback(
    (batch: [number, number, number][]) => {
      if (!Array.isArray(batch) || batch.length === 0) return;
      // Strict FIFO order: enqueue and process every MIDI message in exact arrival sequence
      for (let i = 0; i < batch.length; i++) {
        const msg = batch[i];
        if (!Array.isArray(msg) || msg.length < 2) continue;
        const status = (msg[0] ?? 0) & 0xff;
        if (status >= 0xf0) continue;
        const note = (msg[1] ?? 0) & 0x7f;
        const vel = (msg[2] ?? 0) & 0x7f;
        const cmd = status & 0xf0;
        const keep =
          cmd === 0x90 ||
          cmd === 0x80 ||
          cmd === 0xe0 ||
          (cmd === 0xb0 &&
            (note === 64 || note === 11 || note === 1 || note === 5 || note === 65 || note === 68));
        if (!keep) continue;
        const isUrgent =
          cmd === 0x80 || (cmd === 0x90 && vel === 0) || (cmd === 0xb0 && note === 64 && vel === 0);
        if (midiRxQueueRef.current.length >= MAX_MIDI_QUEUE_SIZE && !isUrgent) {
          continue;
        }
        midiRxQueueRef.current.push([status, note, vel]);
      }
      drainMidiQueue();
    },
    [drainMidiQueue]
  );

  // Watchdog (every 300ms): clear lingering stuck terca notes after 500ms with no input note & no sustain pedal,
  // safely reconcile refCounts (never < 0, never stuck at 1), and clean expired notes/synth voices.
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      let changed = false;

      const noActiveInput = activeNoteMapRef.current.size === 0;
      const noSustainPedal = sustainDownByChRef.current.size === 0;
      if (noActiveInput && noSustainPedal) {
        if (idleSinceRef.current === null) {
          idleSinceRef.current = now;
        }
        const idleForMs = now - idleSinceRef.current;
        const quietForMs = now - lastInputActivityAtRef.current;
        const hasLingeringTerca =
          harmonyRefCountRef.current.size > 0 ||
          harmonyOnAtRef.current.size > 0 ||
          sentNotesRef.current.size > 0;

        if (hasLingeringTerca && idleForMs >= 500 && quietForMs >= 500) {
          changed = true;
          const offSet = new Set<string>();
          harmonyRefCountRef.current.forEach((_, refKey) => offSet.add(refKey));
          harmonyOnAtRef.current.forEach((_, refKey) => offSet.add(refKey));
          sentNotesRef.current.forEach((key) => offSet.add(key));

          offSet.forEach((key) => {
            const [chStr, noteStr] = key.split(':');
            const ch = Number(chStr);
            const note = Number(noteStr);
            if (Number.isFinite(ch) && Number.isFinite(note)) {
              sendRawMidi([0x80 + (ch & 0x0f), note & 0x7f, 0]);
              synthNoteOff(note, true);
            }
          });
          harmonyRefCountRef.current.clear();
          harmonyOnAtRef.current.clear();
          sentNotesRef.current.clear();
          sustainedNotesRef.current.clear();

          const s = synthRef.current;
          if (s && s.voices.size > 0) {
            s.voices.forEach((v) => stopAndDisconnectVoice(v));
            s.voices.clear();
          }
          appendLog('Watchdog OFF (500ms idle) — cleared stuck notes', 'sys');
        }
      } else {
        idleSinceRef.current = null;
      }

      // 1) Safely reconcile harmonyRefCountRef against activeNoteMapRef so counts can never go < 0 or leak
      const expectedRefCounts = new Map<string, number>();
      activeNoteMapRef.current.forEach((entry) => {
        entry.harmChannels.forEach((harmCh) => {
          entry.harmonies.forEach((h) => {
            const refKey = `${harmCh}:${h}`;
            expectedRefCounts.set(refKey, (expectedRefCounts.get(refKey) ?? 0) + 1);
          });
        });
      });

      // Remove any non-positive refCounts immediately
      harmonyRefCountRef.current.forEach((count, refKey) => {
        if (!Number.isFinite(count) || count <= 0) {
          harmonyRefCountRef.current.delete(refKey);
          harmonyOnAtRef.current.delete(refKey);
        }
      });

      // Only force-release orphaned refCounts when either holding notes or idle >= 500ms
      const allowOrphanCleanup =
        !noActiveInput ||
        (idleSinceRef.current !== null &&
          now - idleSinceRef.current >= 500 &&
          now - lastInputActivityAtRef.current >= 500);
      if (allowOrphanCleanup) {
        const driftedKeys: string[] = [];
        harmonyRefCountRef.current.forEach((_, refKey) => {
          if (!expectedRefCounts.has(refKey)) {
            driftedKeys.push(refKey);
          }
        });
        if (driftedKeys.length > 0) {
          changed = true;
          driftedKeys.forEach((refKey) => {
            const [chStr, noteStr] = refKey.split(':');
            const harmCh = Number(chStr);
            const h = Number(noteStr);
            harmonyRefCountRef.current.delete(refKey);
            harmonyOnAtRef.current.delete(refKey);
            if (Number.isFinite(harmCh) && Number.isFinite(h)) {
              sendRawMidi([0x80 + (harmCh & 0x0f), h & 0x7f, 0]);
              if (!isHarmonyNoteActiveAnywhere(h)) {
                synthNoteOff(h, true);
              }
            }
          });
        }
        expectedRefCounts.forEach((expectedCount, refKey) => {
          const safeCount = Math.max(0, expectedCount);
          if (safeCount === 0) {
            harmonyRefCountRef.current.delete(refKey);
          } else if (harmonyRefCountRef.current.get(refKey) !== safeCount) {
            harmonyRefCountRef.current.set(refKey, safeCount);
          }
        });
      }

      // 2) Auto-release harmony notes held past safety timeout
      const expiredHarmonies: { refKey: string; harmCh: number; h: number }[] = [];
      harmonyOnAtRef.current.forEach((startedAt, refKey) => {
        if (now - startedAt > STUCK_HARMONY_TIMEOUT_MS) {
          const [chStr, noteStr] = refKey.split(':');
          const harmCh = Number(chStr);
          const h = Number(noteStr);
          if (Number.isFinite(harmCh) && Number.isFinite(h)) {
            expiredHarmonies.push({ refKey, harmCh, h });
          } else {
            harmonyOnAtRef.current.delete(refKey);
          }
        }
      });

      if (expiredHarmonies.length > 0) {
        changed = true;
        expiredHarmonies.forEach(({ refKey, harmCh, h }) => {
          harmonyOnAtRef.current.delete(refKey);
          harmonyRefCountRef.current.delete(refKey);
          sendRawMidi([0x80 + (harmCh & 0x0f), h & 0x7f, 0]);
          if (!isHarmonyNoteActiveAnywhere(h)) {
            synthNoteOff(h, true);
          }
          activeNoteMapRef.current.forEach((entry) => {
            if (entry.harmChannels.includes(harmCh) && entry.harmonies.includes(h)) {
              const anyStillOn = entry.harmChannels.some(
                (ch) => Math.max(0, harmonyRefCountRef.current.get(`${ch}:${h}`) ?? 0) > 0
              );
              if (!anyStillOn) {
                entry.harmonies = entry.harmonies.filter((n) => n !== h);
              }
            }
          });
          appendLog(`Watchdog OFF ${formatMidiNote(h)} (CH${harmCh + 1})`, 'sys');
        });
      }

      // 3) Auto-release original notes held past safety timeout
      const expiredOrig: { midi: number; source: 'midi' | 'screen'; ch: number; gen: number }[] = [];
      activeNoteMapRef.current.forEach((entry) => {
        if (now - entry.startedAt > STUCK_NOTE_TIMEOUT_MS) {
          expiredOrig.push({
            midi: entry.midi,
            source: entry.source,
            ch: entry.origChannel,
            gen: entry.gen,
          });
        }
      });

      if (expiredOrig.length > 0) {
        changed = true;
        expiredOrig.forEach(({ midi, source, ch, gen }) => {
          releaseNoteVoices(midi, source, ch, gen);
          appendLog(`Watchdog note OFF CH${ch + 1} ${formatMidiNote(midi)}`, 'sys');
        });
      }

      // 4) Kill orphaned or expired Web Audio synth voices
      const s = synthRef.current;
      if (s && s.voices.size > 0) {
        const orphaned: string[] = [];
        s.voices.forEach((voice, key) => {
          if (now - voice.startedAt > STUCK_NOTE_TIMEOUT_MS) {
            orphaned.push(key);
            return;
          }
          if (voice.isHarm) {
            const noteNum = Number(key.split(':')[0]);
            let stillActive = false;
            harmonyRefCountRef.current.forEach((count, refKey) => {
              if (count > 0 && Number(refKey.split(':')[1]) === noteNum) {
                stillActive = true;
              }
            });
            if (!stillActive) orphaned.push(key);
          } else {
            const noteNum = Number(key.split(':')[0]);
            let stillHeld = false;
            activeNoteMapRef.current.forEach((entry) => {
              if (entry.midi === noteNum) stillHeld = true;
            });
            if (!stillHeld) {
              orphaned.push(key);
            }
          }
        });
        orphaned.forEach((key) => {
          const v = s.voices.get(key);
          if (v) stopAndDisconnectVoice(v);
          s.voices.delete(key);
        });
      }

      if (changed) {
        uiDirtyRef.current.held = true;
        syncActiveHarmonyDisplay();
        scheduleUiFlush();
      }
    }, 300);

    return () => clearInterval(timer);
  }, [
    appendLog,
    isHarmonyNoteActiveAnywhere,
    releaseNoteVoices,
    scheduleUiFlush,
    sendRawMidi,
    syncActiveHarmonyDisplay,
    synthNoteOff,
  ]);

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
            androidSelectedInputRef.current = ins[0].id;
            setSelectedInputId(ins[0].id);
            androidMidi.selectInput?.(ins[0].id);
          }
          if (ins.length === 0) {
            selectedInputRef.current = '';
            androidSelectedInputRef.current = '';
            setSelectedInputId('');
          }
          if (outs.length > 0 && !outs.some((o) => o.id === selectedOutputRef.current)) {
            selectedOutputRef.current = outs[0].id;
            androidSelectedOutputRef.current = outs[0].id;
            setSelectedOutputId(outs[0].id);
            androidMidi.selectOutput?.(outs[0].id);
          }
          if (outs.length === 0) {
            selectedOutputRef.current = '';
            androidSelectedOutputRef.current = '';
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

  const releaseAllActiveNotes = useCallback(
    (logMessage?: string) => {
      midiRxQueueRef.current.length = 0;

      const sentOff = new Set<string>();
      const sendOffOnce = (ch: number, note: number) => {
        const key = `${ch & 0x0f}:${note & 0x7f}`;
        if (sentOff.has(key)) return;
        sentOff.add(key);
        sendRawMidi([128 + (ch & 0x0f), note & 0x7f, 0]);
      };

      activeNoteMapRef.current.forEach((entry) => {
        if (entry.source === 'screen' || entry.sentOrig) {
          sendOffOnce(entry.origChannel, entry.midi);
        }
        entry.harmChannels.forEach((harmCh) => {
          entry.harmonies.forEach((h) => sendOffOnce(harmCh, h));
        });
      });
      harmonyRefCountRef.current.forEach((_, refKey) => {
        const [chStr, noteStr] = refKey.split(':');
        const ch = Number(chStr);
        const note = Number(noteStr);
        if (Number.isFinite(ch) && Number.isFinite(note)) {
          sendOffOnce(ch, note);
        }
      });
      sentNotesRef.current.forEach((key) => {
        const [chStr, noteStr] = key.split(':');
        const ch = Number(chStr);
        const note = Number(noteStr);
        if (Number.isFinite(ch) && Number.isFinite(note)) {
          sendOffOnce(ch, note);
        }
      });

      sustainDownByChRef.current.forEach((ch) => {
        sendRawMidi([0xb0 + (ch & 0x0f), 64, 0]);
      });
      // Always send CC 123 (All Notes Off) and CC 120 (All Sound Off) on ALL channels 1–16
      for (let ch = 0; ch < 16; ch++) {
        sendRawMidi([0xb0 + ch, 123, 0]);
        sendRawMidi([0xb0 + ch, 120, 0]);
      }
      sustainDownByChRef.current.clear();
      sustainedNotesRef.current.clear();
      activeNoteMapRef.current.clear();
      harmonyRefCountRef.current.clear();
      harmonyOnAtRef.current.clear();
      sentNotesRef.current.clear();
      screenPointerNotesRef.current.clear();
      lastPlayedRef.current = null;
      lastHarmRef.current = null;
      uiDirtyRef.current.held = false;
      uiDirtyRef.current.harm = false;
      uiDirtyRef.current.last = false;
      setHeldNotes([]);
      setActiveHarmonies([]);
      setLastPlayed(null);
      setLastHarm(null);

      const s = synthRef.current;
      if (s) {
        s.voices.forEach((v) => stopAndDisconnectVoice(v));
        s.voices.clear();
        try {
          if (s.ctx.state !== 'closed') {
            const now = s.ctx.currentTime;
            s.master.gain.cancelScheduledValues(now);
            s.master.gain.setValueAtTime(0, now);
            s.master.gain.setValueAtTime(0.55, now + 0.04);
          }
        } catch {
          // ignore
        }
      }
      if (logMessage) {
        appendLog(logMessage, 'sys');
      }
    },
    [appendLog, sendRawMidi]
  );

  const handlePanic = useCallback(() => {
    if (panicSweepTimerRef.current) {
      clearTimeout(panicSweepTimerRef.current);
      panicSweepTimerRef.current = null;
    }

    const channels = new Set<number>([
      0,
      1,
      2,
      settingsRef.current.midiChannel & 0x0f,
      settingsRef.current.harmonyChannel & 0x0f,
    ]);
    for (let ch = 0; ch < 16; ch++) {
      if (outputChannelsRef.current[ch] || listenChannelsRef.current[ch]) {
        channels.add(ch);
      }
    }
    usedChannelsRef.current.forEach((ch) => channels.add(ch & 0x0f));
    const channelList = Array.from(channels);

    releaseAllActiveNotes();

    const webOutputs: MIDIOutput[] = [];
    if (midiAccessRef.current) {
      midiAccessRef.current.outputs.forEach((out) => webOutputs.push(out));
    } else if (activeMidiOutRef.current) {
      webOutputs.push(activeMidiOutRef.current);
    }

    const sendToAllWebOutputs = (bytes: number[]) => {
      for (let i = 0; i < webOutputs.length; i++) {
        try {
          webOutputs[i].send(bytes);
        } catch {
          // ignore
        }
      }
    };

    if (webOutputs.length > 0) {
      [1, 2, 3].forEach((ch) => {
        sendToAllWebOutputs([0xb0 + (ch - 1), 11, 127]);
        sendToAllWebOutputs([0xb0 + (ch - 1), 7, 127]);
      });
      for (let ch = 0; ch < 16; ch++) {
        sendToAllWebOutputs([0xb0 | ch, 64, 0]);
        sendToAllWebOutputs([0xb0 | ch, 120, 0]);
        sendToAllWebOutputs([0xb0 | ch, 123, 0]);
        sendToAllWebOutputs([0xe0 | ch, 0, 64]);
      }
      // Paced Note OFF sweep on active channels so synths ignoring CC 120/123 stop cleanly
      let note = 0;
      const runSweep = () => {
        const end = Math.min(128, note + 16);
        for (; note < end; note++) {
          for (let ci = 0; ci < channelList.length; ci++) {
            sendToAllWebOutputs([0x80 | channelList[ci], note, 0]);
          }
        }
        if (note < 128) {
          panicSweepTimerRef.current = setTimeout(runSweep, 2);
        } else {
          panicSweepTimerRef.current = null;
        }
      };
      runSweep();
    } else if (window.AndroidMidi) {
      [1, 2, 3].forEach((ch) => {
        sendRawMidi([0xb0 + (ch - 1), 11, 127]);
        sendRawMidi([0xb0 + (ch - 1), 7, 127]);
      });
      if (window.AndroidMidi.sendPanic) {
        try {
          window.AndroidMidi.sendPanic();
        } catch {
          // ignore
        }
      } else {
        for (let ch = 0; ch < 16; ch++) {
          sendRawMidi([0xb0 | ch, 64, 0]);
          sendRawMidi([0xb0 | ch, 120, 0]);
          sendRawMidi([0xb0 | ch, 123, 0]);
          sendRawMidi([0xe0 | ch, 0, 64]);
        }
      }
      // Also run a lightweight paced Note OFF sweep on active channels for older APKs / stubborn synths
      let note = 0;
      const runAndroidSweep = () => {
        const end = Math.min(128, note + 16);
        for (; note < end; note++) {
          for (let ci = 0; ci < channelList.length; ci++) {
            try {
              window.AndroidMidi?.sendMidi?.(0x80 | channelList[ci], note, 0);
            } catch {
              // ignore
            }
          }
        }
        if (note < 128) {
          panicSweepTimerRef.current = setTimeout(runAndroidSweep, 2);
        } else {
          panicSweepTimerRef.current = null;
        }
      };
      runAndroidSweep();
    }

    setPanicFlash(true);
    if (panicFlashTimerRef.current) clearTimeout(panicFlashTimerRef.current);
    panicFlashTimerRef.current = setTimeout(() => setPanicFlash(false), 600);
    appendLog('PANIC — All Sound/Notes Off', 'sys');
  }, [appendLog, releaseAllActiveNotes, sendRawMidi]);

  useEffect(() => {
    return () => {
      if (panicSweepTimerRef.current) clearTimeout(panicSweepTimerRef.current);
      if (panicFlashTimerRef.current) clearTimeout(panicFlashTimerRef.current);
    };
  }, []);

  // Safety release when app loses focus, goes to background, or any screen touch ends unexpectedly
  useEffect(() => {
    const handleBlur = () => {
      releaseAllActiveNotes();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        releaseAllActiveNotes();
      }
    };
    const handleGlobalPointerEnd = (e: PointerEvent) => {
      const held = screenPointerNotesRef.current.get(e.pointerId);
      if (held !== undefined) {
        screenPointerNotesRef.current.delete(e.pointerId);
        handleNoteOff(held.midi, 'screen', held.ch);
      }
    };
    window.addEventListener('blur', handleBlur);
    window.addEventListener('pointerup', handleGlobalPointerEnd);
    window.addEventListener('pointercancel', handleGlobalPointerEnd);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('pointerup', handleGlobalPointerEnd);
      window.removeEventListener('pointercancel', handleGlobalPointerEnd);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [handleNoteOff, releaseAllActiveNotes]);

  // Clear active note tracking when MIDI output changes or disconnects; restore CC 11 = 127 and CC 7 = 127 on CH1-CH3 on connect
  useEffect(() => {
    if (selectedOutputId) {
      [1, 2, 3].forEach((ch) => {
        sendRawMidi([0xb0 + (ch - 1), 11, 127]);
        sendRawMidi([0xb0 + (ch - 1), 7, 127]);
      });
    }
    if (
      activeNoteMapRef.current.size > 0 ||
      harmonyRefCountRef.current.size > 0 ||
      sentNotesRef.current.size > 0 ||
      sustainedNotesRef.current.size > 0
    ) {
      releaseAllActiveNotes();
    }
  }, [selectedOutputId, releaseAllActiveNotes, sendRawMidi]);

  // Release held notes when MIDI routing/channel/preset/scale/correction/mono switches to avoid stuck tones
  useEffect(() => {
    if (
      activeNoteMapRef.current.size > 0 ||
      harmonyRefCountRef.current.size > 0 ||
      sustainedNotesRef.current.size > 0
    ) {
      releaseAllActiveNotes();
    }
  }, [
    midiChannel,
    harmonyChannel,
    sameInstrument,
    harmonyOn,
    midiThru,
    listenChannels,
    outputChannels,
    scaleId,
    effectiveScaleId,
    keyName,
    intervalId,
    transpose,
    octaveShift,
    maxNotes,
    notePriority,
    newScaleIntervals,
    releaseAllActiveNotes,
  ]);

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

  const initialDemoStateRef = useRef(loadDemoStateSync());
  const [demoCodeVerified, setDemoCodeVerified] = useState<boolean>(() => hasSavedDemoCode());
  const [demoCodeInput, setDemoCodeInput] = useState<string>('');
  const [demoCodeError, setDemoCodeError] = useState<string>('');
  const [demoCodeChecking, setDemoCodeChecking] = useState<boolean>(false);
  const [demoLockUntilMs, setDemoLockUntilMs] = useState<number>(
    () => getDemoCodeLockState().lockUntilMs
  );
  const [demoLockRemainingSec, setDemoLockRemainingSec] = useState<number>(() => {
    const until = getDemoCodeLockState().lockUntilMs;
    return until > Date.now() ? Math.ceil((until - Date.now()) / 1000) : 0;
  });
  const [demoActive, setDemoActive] = useState<boolean>(() => {
    if (licensedCode) return false;
    const st = initialDemoStateRef.current;
    return hasSavedDemoCode() && !st.tampered && st.usedMs < DEMO_TOTAL_MS;
  });
  const [demoRemainingMs, setDemoRemainingMs] = useState<number>(() => {
    const st = initialDemoStateRef.current;
    return st.tampered ? 0 : Math.max(0, DEMO_TOTAL_MS - st.usedMs);
  });
  const [demoExpired, setDemoExpired] = useState<boolean>(() => {
    if (licensedCode) return false;
    const st = initialDemoStateRef.current;
    return st.tampered || st.usedMs >= DEMO_TOTAL_MS;
  });
  const [demoTamperReason, setDemoTamperReason] = useState<DemoTamperReason | undefined>(
    () => initialDemoStateRef.current.tamperReason
  );
  const [showLicenseInput, setShowLicenseInput] = useState<boolean>(false);

  const demoUsedMsRef = useRef<number>(initialDemoStateRef.current.usedMs);
  const demoLastSeenRef = useRef<number>(initialDemoStateRef.current.lastSeenTimestamp);
  const demoTamperedRef = useRef<boolean>(initialDemoStateRef.current.tampered);
  const demoTamperReasonRef = useRef<DemoTamperReason | undefined>(
    initialDemoStateRef.current.tamperReason
  );
  const demoAnchorWallRef = useRef<number>(Date.now());
  const demoAnchorPerfRef = useRef<number>(performance.now());
  const demoServerBaseRef = useRef<{ serverMs: number; perfMs: number } | null>(null);
  const demoLastTickPerfRef = useRef<number | null>(null);
  const demoLastSavePerfRef = useRef<number>(performance.now());
  const demoHasUnsavedTickRef = useRef<boolean>(false);

  const getTrustedNowMs = useCallback((): number => {
    const sb = demoServerBaseRef.current;
    if (sb) {
      return sb.serverMs + Math.max(0, performance.now() - sb.perfMs);
    }
    return Date.now();
  }, []);

  const persistDemoProgress = useCallback(
    (forceUpdateSeen = true) => {
      if (licensedCode) return;
      const trustedNow = getTrustedNowMs();
      const nextSeen =
        forceUpdateSeen && !demoTamperedRef.current
          ? Math.max(demoLastSeenRef.current, trustedNow)
          : demoLastSeenRef.current;
      demoLastSeenRef.current = nextSeen;
      saveDemoState({
        usedMs: Math.max(0, Math.min(DEMO_TOTAL_MS, Math.round(demoUsedMsRef.current))),
        lastSeenTimestamp: nextSeen,
        tampered: demoTamperedRef.current,
        ...(demoTamperReasonRef.current ? { tamperReason: demoTamperReasonRef.current } : {}),
        version: 2,
      });
      demoLastSavePerfRef.current = performance.now();
      demoHasUnsavedTickRef.current = false;
    },
    [getTrustedNowMs, licensedCode]
  );

  const lockDemoImmediately = useCallback(
    (reason: 'expired' | 'clock' | 'hash') => {
      // Stop all sounding notes on CH1, CH2, CH3 FIRST before locking terca
      demoLockedRef.current = true;
      handlePanic();

      if (reason === 'expired') {
        demoUsedMsRef.current = DEMO_TOTAL_MS;
        demoTamperedRef.current = false;
        demoTamperReasonRef.current = undefined;
        setDemoRemainingMs(0);
        setDemoTamperReason(undefined);
        persistDemoProgress(true);
      } else if (reason === 'clock') {
        // Save spent time and permanently lock demo due to clock manipulation
        demoTamperedRef.current = true;
        demoTamperReasonRef.current = 'clock';
        setDemoTamperReason('clock');
        persistDemoProgress(false);
      } else {
        demoUsedMsRef.current = DEMO_TOTAL_MS;
        demoTamperedRef.current = true;
        demoTamperReasonRef.current = 'hash';
        setDemoRemainingMs(0);
        setDemoTamperReason('hash');
        persistDemoProgress(false);
      }

      demoLastTickPerfRef.current = null;
      setDemoActive(false);
      setDemoExpired(true);
      setShowLicenseInput(true);
    },
    [handlePanic, persistDemoProgress]
  );

  // Sync demoLockedRef with license / expiry state
  useEffect(() => {
    demoLockedRef.current = !licensedCode && (demoExpired || demoTamperedRef.current);
  }, [licensedCode, demoExpired]);

  // Reconcile localStorage + IndexedDB + online HTTP Date header on startup
  useEffect(() => {
    if (licensedCode) return;
    let cancelled = false;

    const verifyDemoStorage = async () => {
      const serverMs = await fetchServerTimeMs();
      if (cancelled) return;
      if (serverMs !== null) {
        demoServerBaseRef.current = { serverMs, perfMs: performance.now() };
      }

      const reconciled = await loadAndReconcileDemoState(serverMs ?? undefined);
      if (cancelled) return;

      const mergedUsed = Math.max(demoUsedMsRef.current, reconciled.usedMs);
      const mergedSeen = Math.max(demoLastSeenRef.current, reconciled.lastSeenTimestamp);
      demoUsedMsRef.current = Math.min(DEMO_TOTAL_MS, mergedUsed);
      demoLastSeenRef.current = mergedSeen;

      if (reconciled.tampered) {
        lockDemoImmediately(reconciled.tamperReason ?? 'hash');
        return;
      }
      if (demoUsedMsRef.current >= DEMO_TOTAL_MS) {
        lockDemoImmediately('expired');
        return;
      }
      setDemoRemainingMs(Math.max(0, DEMO_TOTAL_MS - demoUsedMsRef.current));
    };

    void verifyDemoStorage();
    return () => {
      cancelled = true;
    };
  }, [licensedCode, lockDemoImmediately]);

  // Active demo timer: ticks ONLY when MIDI is connected, terca is ON, and app is visible
  const isMidiConnectedForDemo = Boolean(selectedInputId) || Boolean(selectedOutputId);
  const isTercaEnabledForDemo = harmonyOn;

  useEffect(() => {
    if (licensedCode || !demoActive || demoExpired) {
      demoLastTickPerfRef.current = null;
      return;
    }

    const timer = setInterval(() => {
      const nowPerf = performance.now();

      // 1) Detect runtime device clock jump (> 2 minutes drift vs monotonic performance.now())
      const expectedDeviceWall =
        demoAnchorWallRef.current + (nowPerf - demoAnchorPerfRef.current);
      if (Math.abs(Date.now() - expectedDeviceWall) > DEMO_CLOCK_DRIFT_LIMIT_MS) {
        lockDemoImmediately('clock');
        return;
      }

      // 2) Detect clock rollback below highest timestamp ever seen
      const trustedNow = getTrustedNowMs();
      if (demoLastSeenRef.current > 0 && trustedNow + 5000 < demoLastSeenRef.current) {
        lockDemoImmediately('clock');
        return;
      }
      if (trustedNow > demoLastSeenRef.current) {
        demoLastSeenRef.current = trustedNow;
      }

      const shouldTick =
        isMidiConnectedForDemo &&
        isTercaEnabledForDemo &&
        document.visibilityState === 'visible';

      if (shouldTick) {
        if (demoLastTickPerfRef.current === null) {
          demoLastTickPerfRef.current = nowPerf;
        } else {
          const delta = Math.max(0, Math.min(2000, nowPerf - demoLastTickPerfRef.current));
          demoLastTickPerfRef.current = nowPerf;
          demoUsedMsRef.current = Math.min(DEMO_TOTAL_MS, demoUsedMsRef.current + delta);
          demoHasUnsavedTickRef.current = true;
          const rem = Math.max(0, DEMO_TOTAL_MS - demoUsedMsRef.current);
          setDemoRemainingMs(rem);

          if (rem <= 0) {
            lockDemoImmediately('expired');
            return;
          }
          if (nowPerf - demoLastSavePerfRef.current >= DEMO_SAVE_INTERVAL_MS) {
            persistDemoProgress(true);
          }
        }
      } else {
        demoLastTickPerfRef.current = null;
        if (demoHasUnsavedTickRef.current) {
          persistDemoProgress(true);
        }
      }
    }, 500);

    return () => {
      clearInterval(timer);
      demoLastTickPerfRef.current = null;
      if (demoHasUnsavedTickRef.current && !licensedCode && !demoExpired) {
        persistDemoProgress(true);
      }
    };
  }, [
    licensedCode,
    demoActive,
    demoExpired,
    isMidiConnectedForDemo,
    isTercaEnabledForDemo,
    getTrustedNowMs,
    lockDemoImmediately,
    persistDemoProgress,
  ]);

  // Flush demo usage immediately on tab hide, blur, or unload; re-check clock on resume
  useEffect(() => {
    if (licensedCode) return;

    const handlePersist = () => {
      if (demoHasUnsavedTickRef.current && !demoTamperedRef.current) {
        persistDemoProgress(true);
      }
    };
    const handleVisibilityDemo = () => {
      if (document.visibilityState === 'hidden') {
        demoLastTickPerfRef.current = null;
        handlePersist();
      } else {
        const trustedNow = getTrustedNowMs();
        if (demoLastSeenRef.current > 0 && trustedNow + 5000 < demoLastSeenRef.current) {
          lockDemoImmediately('clock');
          return;
        }
        // Re-anchor monotonic drift check only after confirming clock did not move backward
        demoAnchorWallRef.current = Date.now();
        demoAnchorPerfRef.current = performance.now();
        demoLastTickPerfRef.current = null;
      }
    };

    window.addEventListener('blur', handlePersist);
    window.addEventListener('pagehide', handlePersist);
    window.addEventListener('beforeunload', handlePersist);
    document.addEventListener('visibilitychange', handleVisibilityDemo);
    return () => {
      window.removeEventListener('blur', handlePersist);
      window.removeEventListener('pagehide', handlePersist);
      window.removeEventListener('beforeunload', handlePersist);
      document.removeEventListener('visibilitychange', handleVisibilityDemo);
    };
  }, [licensedCode, getTrustedNowMs, lockDemoImmediately, persistDemoProgress]);

  const [demoNotice, setDemoNotice] = useState<string>('');

  const handleStartDemo = async () => {
    const syncSt = loadDemoStateSync();
    if (syncSt.tampered) {
      lockDemoImmediately(syncSt.tamperReason ?? 'hash');
      return;
    }
    const serverMs = await fetchServerTimeMs();
    if (serverMs !== null) {
      demoServerBaseRef.current = { serverMs, perfMs: performance.now() };
    }
    const st = await loadAndReconcileDemoState(serverMs ?? undefined);
    demoUsedMsRef.current = Math.max(demoUsedMsRef.current, st.usedMs);
    demoLastSeenRef.current = Math.max(demoLastSeenRef.current, st.lastSeenTimestamp);

    if (st.tampered) {
      lockDemoImmediately(st.tamperReason ?? 'hash');
      return;
    }
    if (demoUsedMsRef.current >= DEMO_TOTAL_MS) {
      lockDemoImmediately('expired');
      return;
    }

    demoAnchorWallRef.current = Date.now();
    demoAnchorPerfRef.current = performance.now();
    demoLastTickPerfRef.current = null;
    demoLastSavePerfRef.current = performance.now();
    demoLockedRef.current = false;
    setDemoRemainingMs(Math.max(0, DEMO_TOTAL_MS - demoUsedMsRef.current));
    setDemoNotice('');
    setDemoExpired(false);
    setDemoActive(true);
  };

  useEffect(() => {
    if (licensedCode || demoLockUntilMs <= Date.now()) {
      setDemoLockRemainingSec(0);
      return;
    }
    const update = () => {
      const remMs = demoLockUntilMs - Date.now();
      if (remMs <= 0) {
        setDemoLockRemainingSec(0);
        setDemoLockUntilMs(0);
        setDemoCodeError('');
      } else {
        setDemoLockRemainingSec(Math.ceil(remMs / 1000));
      }
    };
    update();
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, [demoLockUntilMs, licensedCode]);

  const handleSubmitDemoCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (demoCodeChecking) return;

    const currentLock = getDemoCodeLockState();
    if (currentLock.lockUntilMs > Date.now()) {
      setDemoLockUntilMs(currentLock.lockUntilMs);
      setDemoLockRemainingSec(Math.ceil((currentLock.lockUntilMs - Date.now()) / 1000));
      return;
    }

    if (!demoCodeInput.trim()) {
      setDemoCodeError('Vnesi DEMO kod za 30 minuti test');
      return;
    }

    setDemoCodeChecking(true);
    try {
      const ok = await verifyAndSaveDemoCode(demoCodeInput);
      if (!ok) {
        const res = recordDemoCodeFailure();
        if (res.lockedNow) {
          setDemoLockUntilMs(res.lockUntilMs);
          setDemoLockRemainingSec(Math.ceil((res.lockUntilMs - Date.now()) / 1000));
          setDemoCodeError('');
        } else {
          setDemoCodeError(
            `Pogresen DEMO kod (${res.attempts}/${DEMO_CODE_MAX_ATTEMPTS}). Obidi se povtorno.`
          );
        }
        return;
      }

      setDemoCodeError('');
      setDemoCodeInput('');
      setDemoLockUntilMs(0);
      setDemoLockRemainingSec(0);
      setDemoCodeVerified(true);
      await handleStartDemo();
    } finally {
      setDemoCodeChecking(false);
    }
  };

  const handleActivateLicense = (e: React.FormEvent) => {
    e.preventDefault();
    const activated = activateLicenseCode(licenseInput);
    if (!activated) {
      setLicenseError(licText.invalidCode);
      return;
    }
    // Keep used demo record intact so the 30-min demo stays strictly one-time
    demoLockedRef.current = false;
    setDemoActive(false);
    setDemoExpired(false);
    setLicensedCode(activated);
    setLicenseError('');
    setLicenseDeactivatedNotice(false);
    setLicenseInput('');
    setShowLicenseInput(false);
  };

  const handleConfirmDeactivateLicense = () => {
    deactivateLicense();
    setConfirmLicenseAction(null);
    setEditOpen(false);
    setLicensedCode(null);
    setLicenseError('');
    setLicenseDeactivatedNotice(true);
    const savedDemoOk = hasSavedDemoCode();
    setDemoCodeVerified(savedDemoOk);
    const st = loadDemoStateSync();
    demoUsedMsRef.current = Math.max(demoUsedMsRef.current, st.usedMs);
    demoLastSeenRef.current = Math.max(demoLastSeenRef.current, st.lastSeenTimestamp);
    if (st.tampered || demoUsedMsRef.current >= DEMO_TOTAL_MS) {
      demoTamperedRef.current = st.tampered;
      demoTamperReasonRef.current = st.tamperReason;
      setDemoTamperReason(st.tamperReason);
      setDemoExpired(true);
      setDemoActive(false);
      demoLockedRef.current = true;
    } else {
      setDemoExpired(false);
      setDemoActive(savedDemoOk);
      setDemoRemainingMs(Math.max(0, DEMO_TOTAL_MS - demoUsedMsRef.current));
    }
  };

  if (!licensedCode && demoExpired) {
    const expiredMessage =
      demoTamperReason === 'clock'
        ? 'Detektirano e menuvanje na vreme.'
        : 'Demo e zavrseno, aktiviraj LICENSE kod za prodolzuvanje';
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
            {expiredMessage}
          </div>
          <form onSubmit={handleActivateLicense} className="space-y-3 text-left">
            <input
              type="password"
              value={licenseInput}
              onChange={(e) => {
                setLicenseInput(e.target.value);
                if (licenseError) setLicenseError('');
              }}
              placeholder={licText.placeholder}
              autoComplete="new-password"
              spellCheck={false}
              className="w-full rounded-xl bg-background border border-light/20 px-4 py-3 font-black mono text-[15px] tracking-wider text-foreground"
            />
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
            <div className="flex items-center gap-3">
              <img
                src="./icon.png"
                alt="COCESKI-TERCA-MIDI"
                className="w-12 h-12 rounded-xl bg-black object-cover shrink-0 border border-light/15"
              />
              <p className="text-[15px] sm:text-[16px] tracking-[0.18em] text-foreground/75 font-extrabold">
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
            {showLicenseInput ? licText.title : 'COCESKI TERCA DEMO'}
          </h1>

          {!showLicenseInput ? (
            <div className="mt-4 space-y-3">
              {demoCodeVerified ? (
                <button
                  type="button"
                  onClick={() => void handleStartDemo()}
                  className="w-full rounded-xl bg-harmony hover:bg-harmony-dark py-3.5 font-black text-[16px] text-on-light active:scale-[0.98] shadow-glow"
                >
                  {demoRemainingMs < DEMO_TOTAL_MS
                    ? `Demo uste ${formatDemoClock(demoRemainingMs)}`
                    : t.demoBtn}
                </button>
              ) : (
                <form onSubmit={(e) => void handleSubmitDemoCode(e)} className="space-y-3">
                  <label className="block space-y-2">
                    <span className="block text-[14px] font-bold text-foreground/85">
                      Vnesi DEMO kod za 30 minuti test
                    </span>
                    <input
                      type="text"
                      value={demoCodeInput}
                      onChange={(e) => {
                        setDemoCodeInput(e.target.value);
                        if (demoCodeError) setDemoCodeError('');
                      }}
                      disabled={demoLockRemainingSec > 0 || demoCodeChecking}
                      placeholder="Vnesi DEMO kod za 30 minuti test"
                      autoComplete="off"
                      spellCheck={false}
                      className="w-full rounded-xl bg-background border border-light/20 px-4 py-3 font-black mono text-[15px] tracking-wider text-foreground uppercase disabled:opacity-50"
                    />
                  </label>

                  {demoLockRemainingSec > 0 && (
                    <p className="rounded-xl border border-destructive bg-destructive/20 px-3.5 py-2.5 text-[14px] font-black text-destructive-soft">
                      Pogresen kod 3 pati. Vnesuvanjeto e zakluceno uste {demoLockRemainingSec} sekundi.
                    </p>
                  )}

                  {demoCodeError && demoLockRemainingSec <= 0 && (
                    <p className="rounded-xl border border-destructive bg-destructive/20 px-3.5 py-2.5 text-[14px] font-black text-destructive-soft">
                      {demoCodeError}
                    </p>
                  )}

                  {demoNotice && (
                    <p className="rounded-xl border border-destructive bg-destructive/20 px-3.5 py-2.5 text-[14px] font-black text-destructive-soft">
                      {demoNotice}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={demoLockRemainingSec > 0 || demoCodeChecking}
                    className="w-full rounded-xl bg-harmony hover:bg-harmony-dark py-3.5 font-black text-[16px] text-on-light active:scale-[0.98] shadow-glow disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {demoLockRemainingSec > 0
                      ? `Zakluceno (${demoLockRemainingSec}s)`
                      : 'Pocni DEMO (30 min)'}
                  </button>
                </form>
              )}

              <button
                type="button"
                onClick={() => {
                  setShowLicenseInput(true);
                  setDemoCodeError('');
                }}
                className="w-full rounded-xl bg-secondary hover:bg-accent border border-light/15 py-3.5 font-black text-[15px] text-foreground active:scale-[0.98]"
              >
                Imam LICENSE kod
              </button>
            </div>
          ) : (
            <>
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

              <form onSubmit={handleActivateLicense} className="mt-4 space-y-3 pt-3 border-t border-light/10">
                <input
                  type="password"
                  value={licenseInput}
                  onChange={(e) => {
                    setLicenseInput(e.target.value);
                    if (licenseError) setLicenseError('');
                  }}
                  placeholder={licText.placeholder}
                  autoComplete="new-password"
                  spellCheck={false}
                  className="w-full rounded-xl bg-background border border-light/20 px-4 py-3 font-black mono text-[15px] tracking-wider text-foreground"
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

              <button
                type="button"
                onClick={() => {
                  setShowLicenseInput(false);
                  setLicenseError('');
                }}
                className="mt-3 w-full rounded-xl bg-secondary hover:bg-accent border border-light/15 py-3 font-black text-[14px] text-foreground active:scale-[0.98]"
              >
                Nazad na DEMO kod
              </button>
            </>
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
        background: '#131417',
      }}
      className="overflow-x-clip flex flex-col"
    >
      {!licensedCode && demoActive && (
        <div className="bg-harmony/20 border-b border-harmony/40 px-3 py-1.5 text-center text-[13px] font-black text-harmony-soft flex items-center justify-center gap-2 shrink-0">
          <span>Demo uste {formatDemoClock(demoRemainingMs)}</span>
        </div>
      )}

      {statusMsg && (
        <div className="mx-auto w-full max-w-[960px] px-3 sm:px-6 pt-2 shrink-0">
          <div className="flex items-center justify-between rounded-xl border border-light/10 bg-card px-3 py-2 text-[13px] font-bold text-harmony-soft">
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
        </div>
      )}

      {/* Compact Main Performance Surface (matches reference layout) */}
      <div className="flex-1 flex flex-col justify-center w-full">
        <main className="w-full max-w-[950px] mx-auto p-[12px] flex flex-col gap-[10px]">
          {/* Top Bar: Logo, COCESKI-TERCA-MIDI, MK / SRB / EN, Help */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-3">
              <img
                src="./icon.png"
                alt="COCESKI-TERCA-MIDI"
                className="w-12 h-12 rounded-xl bg-black object-cover shrink-0 border border-light/15"
              />
              <h1 className="text-[15px] sm:text-[17px] tracking-[0.18em] text-foreground/75 font-extrabold">
                COCESKI-TERCA-MIDI
              </h1>
            </div>

            <div className="flex items-center gap-2.5 sm:gap-3.5 flex-wrap justify-end">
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
                    className={`px-2.5 py-1.5 text-[11px] font-black uppercase tracking-wider transition ${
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
                className="text-[12px] font-bold text-foreground/65 hover:text-foreground inline-flex items-center gap-1"
              >
                <BookOpen size={14} /> {t.help}
              </button>
            </div>
          </div>

          {guideOpen && (
            <section className="rounded-2xl border border-light/10 bg-card p-3.5 text-[13px] leading-relaxed">
              <div className="flex justify-between gap-2">
                <h2 className="text-[15px] font-bold">{t.helpTitle}</h2>
                <button type="button" onClick={() => setGuideOpen(false)} aria-label={t.close}>
                  <X size={16} />
                </button>
              </div>
              <ol className="mt-1.5 list-decimal pl-5 space-y-1 text-foreground/80">
                <li>{t.helpStep1}</li>
                <li>{t.helpStep2}</li>
                <li>{t.helpStep3}</li>
              </ol>
            </section>
          )}

          {/* Row 1: Panic / Strana {page} / Podesuvanje */}
          <div className="grid grid-cols-[1fr_1.3fr_1fr] gap-2 sm:gap-3">
            <button
              type="button"
              onClick={handlePanic}
              className={`rounded-2xl font-black text-[16px] sm:text-[18px] py-3.5 sm:py-4 tracking-wide shadow-lg active:scale-[0.98] transition ${
                panicFlash
                  ? 'bg-warning text-on-light'
                  : 'bg-destructive hover:bg-destructive-bright text-foreground'
              }`}
            >
              {t.panic}
            </button>

            <button
              type="button"
              onClick={cyclePage}
              className="rounded-2xl bg-primary hover:bg-primary-bright text-foreground font-black text-[16px] sm:text-[18px] py-3.5 sm:py-4 active:scale-[0.98] transition"
            >
              {t.page} {page}
            </button>

            <button
              type="button"
              onClick={() => {
                setEditPage(page);
                setEditOpen(true);
              }}
              aria-label={t.settings}
              className="rounded-2xl bg-secondary hover:bg-accent border border-light/15 text-foreground font-black text-[16px] sm:text-[18px] py-3.5 sm:py-4 inline-flex items-center justify-center gap-2 active:scale-[0.98] transition"
            >
              <Settings size={18} /> {t.settings}
            </button>
          </div>

          {/* Row 2: Scale / Preset Buttons */}
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-stretch gap-[10px]">
            {allScales.length === 0 ? (
              <button
                type="button"
                onClick={() => {
                  setEditPage(page);
                  setEditOpen(true);
                  openNewScaleCreator();
                }}
                className="col-span-2 sm:flex-1 min-h-[52px] sm:min-h-[56px] rounded-[11px] hw-btn text-white/80 font-bold text-[14px] flex items-center justify-center gap-2 px-4 active:scale-[0.98] transition"
              >
                <Plus size={16} /> {t.createScale}
              </button>
            ) : (
              allScales.map((s) => {
                const active = scaleId === s.id && !(scaleCreatorOpen && livePreviewCustom);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setScaleId(s.id);
                      if (s.intervals && intervalId === 'terca-dolna') {
                        setIntervalId('terca-gorna');
                      }
                    }}
                    aria-pressed={active}
                    className={`relative sm:flex-1 min-w-0 sm:min-w-[110px] min-h-[52px] sm:min-h-[56px] rounded-[11px] px-3 font-bold text-[14px] sm:text-[15px] text-white flex items-center justify-center active:scale-[0.98] transition ${
                      active ? 'hw-btn-active-blue' : 'hw-btn text-white/90'
                    }`}
                  >
                    <span
                      className={`absolute top-2 right-2 w-1.5 h-1.5 rounded-full ${
                        active
                          ? 'bg-white shadow-[0_0_6px_rgba(255,255,255,0.95)]'
                          : 'bg-white/25'
                      }`}
                    />
                    <span className="truncate">{s.label}</span>
                  </button>
                );
              })
            )}
          </div>

          {/* Row 3: Tonalitet + Single-Octave Piano */}
          <section className="mt-4 sm:mt-6 flex flex-col sm:flex-row sm:items-center gap-[10px] sm:gap-4">
            <div className="shrink-0 sm:min-w-[114px] text-[15px] sm:text-[16px] font-semibold text-white/95">
              {t.tonality}: <span className="font-bold">{keyName}</span>
            </div>

            <div className="flex-1 relative select-none h-[84px] sm:h-[104px]">
              <div className="absolute inset-0 flex gap-[3px]">
                {WHITE_KEYS.map((wk) => {
                  const active = keyName === wk;
                  return (
                    <button
                      key={wk}
                      type="button"
                      onClick={() => setKeyName(wk)}
                      aria-label={`Tonalitet ${wk}`}
                      aria-pressed={active}
                      className={`flex-1 rounded-b-[6px] rounded-t-[3px] border text-[14px] font-bold flex items-end justify-center pb-2 transition active:scale-[0.98] ${
                        active
                          ? 'bg-gradient-to-b from-[#6ca8ff] to-[#2e74e4] text-white border-[#8bc0ff]'
                          : 'bg-gradient-to-b from-[#f4f5f7] to-[#dadde3] text-[#17191c] border-black/40 hover:from-white hover:to-[#e7e9ee]'
                      }`}
                    >
                      {wk}
                    </button>
                  );
                })}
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
                      aria-pressed={active}
                      className={`pointer-events-auto absolute top-0 rounded-b-[5px] border text-[11px] sm:text-[12px] font-bold flex items-end justify-center pb-1.5 transition active:scale-[0.97] ${
                        active
                          ? 'bg-gradient-to-b from-[#5596fa] to-[#235ec4] text-white border-[#93c5fd]'
                          : 'bg-gradient-to-b from-[#50545b] via-[#2b2e33] to-[#16171a] text-white border-[#0c0d0f] shadow-[0_3px_6px_rgba(0,0,0,0.65)]'
                      }`}
                      style={{
                        left: `calc(${leftPct}% - ${unitPct * 0.28}%)`,
                        width: `${unitPct * 0.56}%`,
                        height: '58%',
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

          {/* Row 4: Oktava terce & Jacina terce */}
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-[10px]">
            <div className="flex items-center gap-3">
              <span className="text-[15px] font-medium text-white/90">{t.octaveShift}</span>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setOctaveShift((o) => Math.max(-2, o - 1))}
                  aria-label="-1"
                  className="min-w-[52px] h-[44px] rounded-[10px] hw-btn text-white grid place-items-center active:scale-95 transition"
                >
                  <Minus size={16} />
                </button>
                <span className="mono w-7 text-center font-bold text-[18px] text-white">
                  {octaveShift > 0 ? `+${octaveShift}` : octaveShift}
                </span>
                <button
                  type="button"
                  onClick={() => setOctaveShift((o) => Math.min(2, o + 1))}
                  aria-label="+1"
                  className="min-w-[52px] h-[44px] rounded-[10px] hw-btn text-white grid place-items-center active:scale-95 transition"
                >
                  <Plus size={16} />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-3 flex-1 min-w-[240px]">
              <span className="text-[15px] font-medium text-white/90 whitespace-nowrap">
                {t.harmonyVolume}
              </span>
              <div className="relative flex-1 min-w-[110px] flex items-center h-8">
                <div className="absolute inset-x-0 h-[5px] rounded-full bg-[#2c3037] overflow-hidden pointer-events-none">
                  <div
                    className="h-full bg-[#22c55e]"
                    style={{ width: `${harmonyPct}%` }}
                  />
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={harmonyPct}
                  onChange={(e) => {
                    const nextPct = Math.max(0, Math.min(100, Number(e.target.value)));
                    settingsRef.current = { ...settingsRef.current, harmonyPct: nextPct };
                    setHarmonyPct(nextPct);
                  }}
                  aria-label={t.harmonyVolume}
                  className="terca-green-slider relative z-10 w-full bg-transparent"
                />
              </div>
              <span className="mono font-semibold text-[15px] text-white/90 w-[52px] text-right">
                {harmonyPct} %
              </span>
            </div>
          </div>
        </main>
      </div>

      {/* Podesuvanje / Edit Modal (contains all hidden options & advanced controls) */}
      {editOpen && (
        <div
          className="fixed inset-0 overflow-y-auto pt-[max(1rem,var(--safe-area-inset-top))] pb-6 bg-overlay/75 z-50"
          role="dialog"
          aria-modal="true"
          aria-label={t.settings}
        >
          <div className="min-h-full flex items-start sm:items-center justify-center p-2 sm:p-4">
            <div className="w-full max-w-[880px] rounded-3xl bg-card border border-light/15 p-4 sm:p-5 shadow-2xl">
              {/* Modal Top Bar: Branding, Language, Help, Back */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-3">
                  <img
                    src="./icon.png"
                    alt="COCESKI-TERCA-MIDI"
                    className="w-11 h-11 rounded-xl bg-black object-cover shrink-0 border border-light/15"
                  />
                  <div>
                    <h2 className="text-[20px] sm:text-[22px] font-black leading-tight">
                      {t.settings}
                    </h2>
                    <p className="text-[13px] tracking-[0.16em] text-foreground/65 font-bold">
                      COCESKI-TERCA-MIDI
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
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
                        className={`px-2.5 py-1.5 text-[11px] font-black uppercase tracking-wider transition ${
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
                    className="rounded-xl bg-secondary hover:bg-accent border border-light/15 px-3 py-2 text-[12px] font-bold text-foreground/80 inline-flex items-center gap-1.5"
                  >
                    <BookOpen size={14} /> {t.help}
                  </button>

                  <button
                    type="button"
                    onClick={() => setEditOpen(false)}
                    className="rounded-xl bg-primary hover:bg-primary-bright px-5 py-2 font-black text-[14px]"
                  >
                    {t.back}
                  </button>
                </div>
              </div>

              {/* Quick Help */}
              {guideOpen && (
                <section className="mt-3 rounded-2xl border border-light/10 bg-background p-4 text-[14px] leading-relaxed">
                  <div className="flex justify-between gap-2">
                    <h3 className="text-[16px] font-bold">{t.helpTitle}</h3>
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

              {/* MIDI IN / OUT & Live Routing Status */}
              <section className="mt-4 rounded-2xl bg-background border border-light/10 p-3 sm:p-4">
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
                        midiStatus === 'ok' || midiStatus === 'ready'
                          ? 'bg-harmony'
                          : 'bg-destructive'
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
                      className="flex-1 min-w-0 rounded-lg bg-card border border-light/15 px-2 py-2 font-bold text-[13px]"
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
                      className="flex-1 min-w-0 rounded-lg bg-card border border-light/15 px-2 py-2 font-bold text-[13px]"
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

                {/* Live Routing & Playing Status */}
                <div className="mt-3 pt-3 border-t border-light/10 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[13px] font-black text-harmony-soft flex items-center gap-2 flex-wrap">
                      <span>{tercaStatusText}</span>
                      <button
                        type="button"
                        onClick={() => setHarmonyOn((h) => !h)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-black border ${
                          harmonyOn
                            ? 'bg-harmony/20 text-harmony-soft border-harmony/45'
                            : 'bg-secondary text-foreground/60 border-light/15'
                        }`}
                      >
                        {harmonyOn ? t.harmonyOn : t.harmonyOff}
                      </button>
                      {!effectiveSynthOn && (
                        <span className="rounded-md bg-secondary border border-light/10 px-2 py-0.5 text-[11px] font-bold text-foreground/75">
                          {t.webAudioOffBadge}
                        </span>
                      )}
                    </p>
                    <p className="mt-1 text-[17px] font-black">
                      {lastPlayed == null ? (
                        <>
                          {t.playing}: <span className="text-foreground/40">—</span>
                        </>
                      ) : (
                        <>
                          {t.playing}:{' '}
                          <span className="text-foreground">{formatMidiNote(lastPlayed)}</span>
                          {lastHarm != null ? (
                            <>
                              {' + '}
                              <span className="text-harmony">{formatMidiNote(lastHarm)}</span>{' '}
                              <span className="text-foreground/55 font-bold text-[13px]">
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
                            <span className="ml-2 text-foreground/45 font-bold text-[13px]">
                              — {t.noHarmony}
                            </span>
                          )}
                        </>
                      )}
                    </p>
                  </div>

                  <div className="text-right">
                    <p className="text-[12px] text-foreground/55">
                      {latencyMs != null ? `${latencyMs} ms • ` : ''}
                      {t.held}:{' '}
                      {heldNotes.length ? heldNotes.map((n) => formatMidiNote(n)).join(', ') : '—'}
                    </p>
                    <p className="mt-0.5 text-[11px] mono text-foreground/55">
                      {lastMidiEvent || 'IN — -> OUT —'}
                    </p>
                  </div>
                </div>
              </section>

              {/* Skali, Custom Creator & Interval Direction */}
              <section className="mt-4 rounded-2xl bg-background border border-light/10 p-3 sm:p-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="text-[16px] font-black flex items-center gap-2">
                    <Music size={17} className="text-harmony" /> {t.scales}:{' '}
                    <span className="text-harmony">
                      {activeScale ? activeScale.label : t.addScalePlaceholder}
                    </span>
                  </h3>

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

                <div className="mt-3 rounded-xl border border-light/10 bg-card/40 p-2.5">
                  {allScales.length === 0 ? (
                    <div className="py-4 flex flex-col items-center justify-center text-center gap-2.5">
                      <p className="text-[14px] font-bold text-foreground/65">
                        {t.emptyScalesPrompt}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={handleRestoreAllBuiltins}
                          className="inline-flex items-center gap-2 rounded-xl bg-secondary hover:bg-accent border border-light/15 px-4 py-2 text-[13px] font-black text-foreground"
                        >
                          <RotateCcw size={15} /> {t.restoreBuiltins}
                        </button>
                        {!scaleCreatorOpen && (
                          <button
                            type="button"
                            onClick={openNewScaleCreator}
                            className="inline-flex items-center gap-2 rounded-xl bg-harmony hover:bg-harmony-dark px-4 py-2 text-[13px] font-black text-foreground"
                          >
                            <Plus size={15} /> {t.createFirstScale}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                      {allScales.map((s) => {
                        const active = scaleId === s.id && !(scaleCreatorOpen && livePreviewCustom);
                        const editingThis =
                          scaleCreatorOpen && editingScaleRecordId === s.recordId;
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
                              className="flex-1 py-2.5 px-3 text-left min-w-0"
                            >
                              <span className="font-black text-[14px] block truncate">
                                {s.label}
                              </span>
                              <span
                                className={`text-[11px] font-semibold block ${
                                  active ? 'text-foreground/85' : 'text-foreground/50'
                                }`}
                              >
                                {s.intervals
                                  ? t.correctionLabel
                                  : `${s.note} • ${s.pattern.length} ${t.tonesUnit}`}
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
                    </div>
                  )}
                </div>

                {/* Custom Scale Creator */}
                {scaleCreatorOpen && (
                  <div className="mt-3 rounded-xl border border-primary/50 bg-card p-3 sm:p-4">
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <label className="flex-1 min-w-[200px] text-[13px] font-bold">
                        {editingScaleRecordId ? t.editScaleName : t.newScaleName}
                        <input
                          value={newScaleName}
                          onChange={(e) => setNewScaleName(e.target.value)}
                          placeholder={t.scaleNamePlaceholder}
                          className="mt-1 w-full rounded-xl bg-background border border-light/15 px-3 py-2.5 font-bold text-[15px]"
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
                      {t.creatorHintPre} <b className="text-foreground">-</b> &amp;{' '}
                      <b className="text-foreground">+</b> {t.creatorHintMid} <b>0</b>{' '}
                      {t.creatorHintPost}
                    </p>

                    <div className="mt-2.5 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
                      {Array.from({ length: 12 }, (_, idx) => {
                        const rootPc = KEY_TO_PC[keyName] ?? 0;
                        const notePc = (rootPc + idx) % 12;
                        const noteLabel = KEY_NAMES[notePc];
                        const offset = newScaleIntervals[idx] ?? 0;
                        const targetPc = ((notePc + offset) % 12 + 12) % 12;
                        const targetLabel = KEY_NAMES[targetPc];
                        const isCurrentlyHeld = heldNotes.some((n) => pitchClass(n) === notePc);
                        const isLastPlayedTone =
                          lastPlayed != null && pitchClass(lastPlayed) === notePc;

                        return (
                          <div
                            key={idx}
                            className={`rounded-xl border p-2 transition ${
                              isCurrentlyHeld || isLastPlayedTone
                                ? 'bg-destructive/15 border-destructive-bright'
                                : offset > 0
                                ? 'bg-background border-harmony/45'
                                : offset < 0
                                ? 'bg-background border-primary/50'
                                : 'bg-background/60 border-light/10'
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

                {/* Interval Mode Buttons */}
                {activeScale && (
                  activeScale.intervals ? (
                    <div className="mt-3 pt-3 border-t border-light/10 grid grid-cols-2 sm:grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => setIntervalId('terca-gorna')}
                        className={`rounded-xl py-2.5 px-3 text-center font-black text-[13px] border transition ${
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
                        className={`rounded-xl py-2.5 px-3 text-center font-black text-[13px] border transition ${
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
                          className="col-span-2 sm:col-span-1 rounded-xl py-2.5 px-3 text-center font-black text-[13px] bg-secondary hover:bg-accent border border-light/15 inline-flex items-center justify-center gap-1.5"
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
                            className={`rounded-xl py-2.5 px-2 text-center font-black text-[14px] border transition ${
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
                  onClick={() => {
                    const nextSame = !sameInstrument;
                    setSameInstrument(nextSame);
                    const isDefault123 =
                      outputChannels[0] &&
                      outputChannels[1] &&
                      outputChannels[2] &&
                      outputChannels.slice(3).every((v) => !v);
                    if (!nextSame && !hasEditedOutputChannelsRef.current && isDefault123) {
                      setOutputChannels(
                        Array.from({ length: 16 }, (_, i) => i === harmonyChannel)
                      );
                    } else if (nextSame && !outputChannels[midiChannel]) {
                      setOutputChannels((prev) =>
                        prev.map((v, i) => (i === midiChannel ? true : v))
                      );
                    }
                  }}
                  aria-pressed={sameInstrument}
                  className={`${sameInstrument ? 'mb-1.5' : 'mb-3'} w-full rounded-xl border px-4 py-3 text-left font-black text-[14px] flex items-center justify-between gap-2 transition ${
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
                {sameInstrument && (
                  <p className="mb-3 px-1 text-[12px] leading-snug text-foreground/60">
                    {t.monoPortamentoTip}
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="rounded-xl bg-card border border-light/10 p-3 block">
                    <span className="text-[12px] font-bold text-foreground/60">
                      {t.midiChannelIn}
                    </span>
                    <select
                      value={midiChannel}
                      onChange={(e) => {
                        const nextIn = Number(e.target.value);
                        setMidiChannel(nextIn);
                        setListenChannels((prev) =>
                          prev[nextIn] ? prev : prev.map((v, i) => (i === nextIn ? true : v))
                        );
                      }}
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
                      onChange={(e) => {
                        const nextOut = Number(e.target.value);
                        hasEditedOutputChannelsRef.current = true;
                        setHarmonyChannel(nextOut);
                        setOutputChannels(Array.from({ length: 16 }, (_, i) => i === nextOut));
                      }}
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

                {/* Slusaj kanali (vlez) 1-16 */}
                <div className="mt-3 rounded-xl bg-card border border-light/10 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <span className="text-[13px] font-black text-foreground">
                      Slusaj kanali (vlez)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setListenChannels(Array.from({ length: 16 }, (_, i) => i === 0))
                        }
                        className="rounded-lg bg-secondary hover:bg-accent border border-light/15 px-2.5 py-1 text-[11px] font-black"
                      >
                        Samo CH1
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setListenChannels(Array.from({ length: 16 }, (_, i) => i < 3))
                        }
                        className="rounded-lg bg-secondary hover:bg-accent border border-light/15 px-2.5 py-1 text-[11px] font-black"
                      >
                        CH1+CH2+CH3
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
                    {Array.from({ length: 16 }, (_, idx) => {
                      const checked = listenChannels[idx];
                      return (
                        <label
                          key={idx}
                          className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[12px] font-black cursor-pointer select-none ${
                            checked
                              ? 'bg-primary text-foreground border-primary-bright'
                              : 'bg-secondary text-foreground/60 border-light/10'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setListenChannels((prev) =>
                                prev.map((v, i) => (i === idx ? !v : v))
                              )
                            }
                            className="w-3.5 h-3.5 accent-primary"
                          />
                          {idx + 1}
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Prakjaj terca na kanali (izlez) 1-16 */}
                <div className="mt-3 rounded-xl bg-card border border-light/10 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <span className="text-[13px] font-black text-foreground">
                      Prakjaj terca na kanali (izlez)
                    </span>
                  </div>
                  <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
                    {Array.from({ length: 16 }, (_, idx) => {
                      const checked = outputChannels[idx];
                      return (
                        <label
                          key={idx}
                          className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[12px] font-black cursor-pointer select-none ${
                            checked
                              ? 'bg-harmony text-foreground border-light'
                              : 'bg-secondary text-foreground/60 border-light/10'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              hasEditedOutputChannelsRef.current = true;
                              setOutputChannels((prev) => {
                                const next = prev.map((v, i) => (i === idx ? !v : v));
                                const firstActive = next.findIndex(Boolean);
                                if (firstActive >= 0 && !next[harmonyChannel]) {
                                  setHarmonyChannel(firstActive);
                                }
                                if (sameInstrument && firstActive >= 0 && !next[midiChannel]) {
                                  setSameInstrument(false);
                                }
                                return next;
                              });
                            }}
                            className="w-3.5 h-3.5 accent-harmony"
                          />
                          {idx + 1}
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[14px] font-bold">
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

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={effectiveSynthOn}
                      onChange={(e) => setSynthOn(e.target.checked)}
                      className="w-4 h-4"
                    />
                    {effectiveSynthOn ? t.synthEnabledWithoutMidiOut : t.synthDisabledByMidiOut}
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
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="font-black text-[16px] flex gap-2 items-center">
                    <Save size={16} className="text-warning" /> {t.presetPagesTitle}
                  </h3>
                  <span className="text-[11px] text-foreground/45 font-semibold">
                    {t.quickSlotsHint}
                  </span>
                </div>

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

                <div className="mt-3 grid grid-cols-4 gap-2">
                  {[0, 1, 2, 3].map((i) => {
                    const slotIdx = (editPage - 1) * 4 + i;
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
                        className={`rounded-xl py-2 px-1 text-center border transition ${
                          isHolding
                            ? 'bg-harmony text-foreground scale-[0.97]'
                            : 'bg-secondary border-light/10 hover:bg-accent'
                        }`}
                      >
                        <span className="font-black text-[14px] block">{i + 1}</span>
                        <span className="text-[11px] leading-tight block truncate text-foreground/70">
                          {saved
                            ? `${saved.cfg.key} • ${
                                allScales.find((s) => s.id === saved.cfg.scale)?.label ??
                                saved.cfg.scale
                              }`
                            : t.emptySlot}
                        </span>
                      </button>
                    );
                  })}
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

              {/* Test Klavijatura C4 - H5 */}
              <section className="mt-4 rounded-2xl bg-background border border-light/10 p-3 sm:p-4">
                <div className="flex justify-between flex-wrap gap-2 items-center">
                  <h3 className="font-black text-[15px] flex gap-2 items-center">
                    <Keyboard size={18} className="text-harmony" /> {t.testKeyboard}
                  </h3>
                  <span className="text-[12px] text-foreground/50">{t.testKeyboardHint}</span>
                </div>

                <div className="mt-3 relative select-none touch-none" style={{ height: 112 }}>
                  <div className="absolute inset-0 flex gap-[2px]">
                    {testWhiteKeys.map((midi) => {
                      const tone = getTestKeyStyle(midi, true);
                      const releaseScreenKey = (pointerId: number) => {
                        const held = screenPointerNotesRef.current.get(pointerId);
                        if (held !== undefined) {
                          screenPointerNotesRef.current.delete(pointerId);
                          handleNoteOff(held.midi, 'screen', held.ch);
                        } else if (
                          activeNoteMapRef.current.get(`${settingsRef.current.midiChannel}:${midi}`)
                            ?.source === 'screen'
                        ) {
                          handleNoteOff(midi, 'screen', settingsRef.current.midiChannel);
                        }
                      };
                      return (
                        <button
                          key={midi}
                          type="button"
                          aria-label={formatMidiNote(midi)}
                          onPointerDown={(e) => {
                            e.preventDefault();
                            try {
                              e.currentTarget.setPointerCapture?.(e.pointerId);
                            } catch {
                              // ignore
                            }
                            const ch = settingsRef.current.midiChannel;
                            screenPointerNotesRef.current.set(e.pointerId, { midi, ch });
                            handleNoteOn(midi, 100, 'screen', ch);
                          }}
                          onPointerUp={(e) => releaseScreenKey(e.pointerId)}
                          onPointerCancel={(e) => releaseScreenKey(e.pointerId)}
                          onLostPointerCapture={(e) => releaseScreenKey(e.pointerId)}
                          onPointerLeave={(e) => {
                            if (!e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                              const held = screenPointerNotesRef.current.get(e.pointerId);
                              if (held !== undefined) {
                                screenPointerNotesRef.current.delete(e.pointerId);
                                handleNoteOff(held.midi, 'screen', held.ch);
                              }
                            }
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
                        const releaseScreenKey = (pointerId: number) => {
                          const held = screenPointerNotesRef.current.get(pointerId);
                          if (held !== undefined) {
                            screenPointerNotesRef.current.delete(pointerId);
                            handleNoteOff(held.midi, 'screen', held.ch);
                          } else if (
                            activeNoteMapRef.current.get(
                              `${settingsRef.current.midiChannel}:${midi}`
                            )?.source === 'screen'
                          ) {
                            handleNoteOff(midi, 'screen', settingsRef.current.midiChannel);
                          }
                        };
                        return (
                          <button
                            key={midi}
                            type="button"
                            aria-label={formatMidiNote(midi)}
                            onPointerDown={(e) => {
                              e.preventDefault();
                              try {
                                e.currentTarget.setPointerCapture?.(e.pointerId);
                              } catch {
                                // ignore
                              }
                              const ch = settingsRef.current.midiChannel;
                              screenPointerNotesRef.current.set(e.pointerId, { midi, ch });
                              handleNoteOn(midi, 100, 'screen', ch);
                            }}
                            onPointerUp={(e) => releaseScreenKey(e.pointerId)}
                            onPointerCancel={(e) => releaseScreenKey(e.pointerId)}
                            onLostPointerCapture={(e) => releaseScreenKey(e.pointerId)}
                            onPointerLeave={(e) => {
                              if (!e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                                const held = screenPointerNotesRef.current.get(e.pointerId);
                                if (held !== undefined) {
                                  screenPointerNotesRef.current.delete(e.pointerId);
                                  handleNoteOff(held.midi, 'screen', held.ch);
                                }
                              }
                            }}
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

              {/* MIDI Monitor */}
              <section className="mt-4 rounded-2xl border border-light/10 bg-background p-3">
                <div className="flex justify-between items-center">
                  <h3 className="font-black text-[15px]">{t.midiMonitorTitle}</h3>
                  <button
                    type="button"
                    onClick={() => {
                      monitorLogsRef.current = [];
                      setMonitorLogs([]);
                    }}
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
                  {licensedCode && (
                    <span className="text-[12px] font-black text-harmony-soft">
                      {licText.activeLabel}
                    </span>
                  )}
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

              <footer className="mt-4 flex flex-wrap justify-between gap-2 text-[12px] text-foreground/40">
                <span>Coceski TERCA MIDI • Windows &amp; Android</span>
                <span>Web MIDI + Web Audio</span>
              </footer>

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
