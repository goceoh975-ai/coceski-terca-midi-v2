export type AppLang = 'mk' | 'sr' | 'en';

const LANG_KEY = 'coceski-terca-lang-v1';

export function loadLang(): AppLang {
  try {
    const val = localStorage.getItem(LANG_KEY);
    if (val === 'mk' || val === 'sr' || val === 'en') return val;
  } catch {
    // ignore
  }
  return 'mk';
}

export function saveLang(lang: AppLang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // ignore
  }
}

export interface TranslationDict {
  help: string;
  helpTitle: string;
  helpStep1: string;
  helpStep2: string;
  helpStep3: string;
  close: string;
  panic: string;
  page: string;
  settings: string;
  back: string;
  scales: string;
  addScalePlaceholder: string;
  closeCreator: string;
  createScale: string;
  emptyScalesPrompt: string;
  createFirstScale: string;
  addScale: string;
  correctionLabel: string;
  tonesUnit: string;
  editIntervalsTitle: string;
  deleteLabel: string;
  resetLabel: string;
  restoreBuiltins: string;
  editScaleName: string;
  newScaleName: string;
  scaleNamePlaceholder: string;
  saveChanges: string;
  saveScale: string;
  cancel: string;
  startFrom: string;
  majorUp: string;
  majorDown: string;
  minorUp: string;
  minorDown: string;
  zeroReset: string;
  liveTestLabel: string;
  creatorHintPre: string;
  creatorHintMid: string;
  creatorHintPost: string;
  rootShort: string;
  offShort: string;
  clickResetZero: string;
  customOrderBtn: string;
  doubleCustomBtn: string;
  editIntervalsBtn: string;
  intervalUp: string;
  intervalDown: string;
  intervalDouble: string;
  tonality: string;
  tonalityHint: string;
  octaveShift: string;
  harmonyVolume: string;
  harmonyOn: string;
  harmonyOff: string;
  sameInstStatusPrefix: string;
  separateChStatusPrefix: string;
  origShort: string;
  noMidiOutShort: string;
  builtinSynthShort: string;
  webAudioOffBadge: string;
  playing: string;
  noHarmony: string;
  held: string;
  quickSlots: string;
  quickSlotsHint: string;
  emptySlot: string;
  midiConnected: string;
  midiSupported: string;
  midiChecking: string;
  midiDisconnected: string;
  noMidiIn: string;
  noMidiOutSynth: string;
  connect: string;
  testKeyboard: string;
  testKeyboardHint: string;
  inScale: string;
  playedNote: string;
  harmonyNote: string;
  sameInstrumentToggle: string;
  stateOn: string;
  stateOff: string;
  maxNotesLabel: string;
  maxNotesUnlimited: string;
  notePriorityLabel: string;
  priorityLast: string;
  priorityFirst: string;
  midiChannelIn: string;
  harmonyChannelOut: string;
  lockedSameChannel: string;
  listenOnlyCh: string;
  midiThruLabel: string;
  sameVelocityLabel: string;
  synthDisabledByMidiOut: string;
  synthEnabledWithoutMidiOut: string;
  transposeLabel: string;
  panicAllOff: string;
  presetPagesTitle: string;
  slotWord: string;
  recallBtn: string;
  saveHereBtn: string;
  midiMonitorTitle: string;
  clearBtn: string;
  noMidiMessages: string;
  msgEnterScaleName: string;
  msgNeedOneInterval: string;
  msgScaleUpdated: string;
  msgScaleSaved: string;
  msgScaleDeleted: string;
  msgPresetReset: string;
  msgSlotSaved: string;
  msgSlotEmpty: string;
  msgSlotDeleted: string;
  msgAndroidOtg: string;
  msgWebMidiUnsupported: string;
  msgWebMidiPrompt: string;
  msgWebMidiDenied: string;
  winModalTitle: string;
  winOpt1Title: string;
  winOpt1Desc: string;
  installedBadge: string;
  winInstallBtn: string;
  winInstallHint: string;
  winOpt2Title: string;
  winOpt2Desc: string;
  packingBtn: string;
  downloadedZipBtn: string;
  winDownloadBtn: string;
  andModalTitle: string;
  andOpt1Title: string;
  andOpt1Desc: string;
  andInstallBtn: string;
  andInstallHint: string;
  andOpt2Title: string;
  andOpt2Desc: string;
    andDownloadBtn: string;
    vnesiLicenseBtn: string;
    demoBtn: string;
    demoTimer: string;
    demoExpired: string;
    demoAlreadyUsedToday: string;
    monoPortamentoTip: string;
  }

export const TRANSLATIONS: Record<AppLang, TranslationDict> = {
  mk: {
    help: 'Pomoš',
    helpTitle: 'Kako da povržeš MIDI klavijatura',
    helpStep1: 'Povrzi ja klavijaturata (Korg Pa5X ili MIDI kontroler) so USB kabel vo PC ili Android.',
    helpStep2: 'Izberi ja vo MIDI IN i MIDI OUT podole i klikni Povrzi.',
    helpStep3: 'Napravi svoi skali so + i - korekcija za sekoj ton, začuvaj gi i izberi tonalitet.',
    close: 'Zatvori',
    panic: 'Panic',
    page: 'Strana',
    settings: 'Postavki',
    back: 'Nazad',
    scales: 'Skali',
    addScalePlaceholder: 'Dodadi svoja skala',
    closeCreator: 'Zatvori kreator',
    createScale: 'Napravi svoja skala',
    emptyScalesPrompt: 'Prostorot e spremen — napravi i začuvaj svoi skali so + i - korekcija po tvoj izbor.',
    createFirstScale: 'Napravi prva skala',
    addScale: 'Dodadi skala',
    correctionLabel: 'Korekcija +/-',
    tonesUnit: 'toni',
    editIntervalsTitle: 'Uredi intervali',
    deleteLabel: 'Izbriši',
    resetLabel: 'Reset',
    restoreBuiltins: 'Vrati osnovni skali',
    editScaleName: 'Uredi ime na skalata',
    newScaleName: 'Ime na tvojata skala',
    scaleNamePlaceholder: 'Primer: Moja Makedonska',
    saveChanges: 'Začuvaj izmeni',
    saveScale: 'Začuvaj skala',
    cancel: 'Otkaži',
    startFrom: 'Počni od:',
    majorUp: 'Durska (+)',
    majorDown: 'Durska (-)',
    minorUp: 'Molska (+)',
    minorDown: 'Molska (-)',
    zeroReset: 'Nula (0)',
    liveTestLabel: 'Testiraj vo živo dodeka ureduvaš',
    creatorHintPre: 'So',
    creatorHintMid: 'pomesti go sekoj ton nagore (+1..+12) ili nadolu (-1..-12). Postavi',
    creatorHintPost: 'za ton bez terca.',
    rootShort: 'osn.',
    offShort: 'Iskl.',
    clickResetZero: 'Klikni za reset na 0',
    customOrderBtn: 'Po tvoja korekcija (+ / -)',
    doubleCustomBtn: 'Dvojna (+ i -)',
    editIntervalsBtn: 'Uredi intervali',
    intervalUp: 'Terca Gore',
    intervalDown: 'Terca Dole',
    intervalDouble: 'Dvojna Terca',
    tonality: 'Tonalitet',
    tonalityHint: 'Dopri ton za da go smeniš tonalitetot',
    octaveShift: 'Oktava terce',
    harmonyVolume: 'Jačina terce',
    harmonyOn: 'Harmonija ON',
    harmonyOff: 'Harmonija OFF',
    sameInstStatusPrefix: 'Terca -> Ist instrument',
    separateChStatusPrefix: 'Terca ->',
    origShort: 'Orig',
    noMidiOutShort: 'Nema MIDI OUT',
    builtinSynthShort: 'Vgraden synth',
    webAudioOffBadge: 'Web zvuk: ISKLUČEN',
    playing: 'Sviriš',
    noHarmony: 'bez terca',
    held: 'Drženi',
    quickSlots: 'brzi slotovi',
    quickSlotsHint: 'klik = povikaj • drži 1s = začuvaj',
    emptySlot: 'Prazen',
    midiConnected: 'MIDI POVRZAN',
    midiSupported: 'MIDI PODDRŽAN',
    midiChecking: 'PROVERKA...',
    midiDisconnected: 'MIDI NEPOVRZAN',
    noMidiIn: 'Nema MIDI IN',
    noMidiOutSynth: 'Nema MIDI OUT — vgraden synth',
    connect: 'Povrzi',
    testKeyboard: 'Test klavijatura',
    testKeyboardHint: 'C4 – H5 • Dopri za da sviriš bez hardver',
    inScale: 'Vo skala',
    playedNote: 'Svirena',
    harmonyNote: 'Harmonija',
    sameInstrumentToggle: 'ISTA BOJA ZA TERCA - ist instrument',
    stateOn: 'VKLUČENO',
    stateOff: 'ISKLUČENO',
    maxNotesLabel: 'Max noti zaedno',
    maxNotesUnlimited: 'Unlimited',
    notePriorityLabel: 'Prioritet',
    priorityLast: 'Last (posledna)',
    priorityFirst: 'First (prva)',
    midiChannelIn: 'MIDI Channel (IN)',
    harmonyChannelOut: 'Harmony Channel (OUT)',
    lockedSameChannel: ' — zaklučeno na ist kanal',
    listenOnlyCh: 'Slušaj samo',
    midiThruLabel: 'MIDI Thru (prati original nota)',
    sameVelocityLabel: 'Ista jačina kako svirena nota',
    synthDisabledByMidiOut: 'Vgraden synth (isklučen — sviri MIDI OUT)',
    synthEnabledWithoutMidiOut: 'Vgraden synth (zvuk bez MIDI OUT)',
    transposeLabel: 'Transpose (polutona)',
    panicAllOff: 'PANIC — All Notes Off',
    presetPagesTitle: 'Preset strani — Strana 1–4',
    slotWord: 'Slot',
    recallBtn: 'Povikaj',
    saveHereBtn: 'Začuvaj tuka',
    midiMonitorTitle: 'MIDI Monitor',
    clearBtn: 'Isčisti',
    noMidiMessages: 'Nema poraki — sviri nota.',
    msgEnterScaleName: 'Vnesi ime za skalata.',
    msgNeedOneInterval: 'Postavi barem eden ton so interval (+ ili -).',
    msgScaleUpdated: 'Izmenite se začuvani',
    msgScaleSaved: 'Skalata e začuvana i izbrana',
    msgScaleDeleted: 'Skalata e izbrišana.',
    msgPresetReset: 'Skalata e vratena na originalot.',
    msgSlotSaved: 'Začuvano vo',
    msgSlotEmpty: 'Slotot e prazen — drži 1 sekunda za da začuvaš.',
    msgSlotDeleted: 'Slot izbrišan.',
    msgAndroidOtg: 'Prikluči USB OTG MIDI kabel vo Android i pritisni Povrzi.',
    msgWebMidiUnsupported: 'Web MIDI ne e poddrzan. Koristi Chrome na Android/Windows.',
    msgWebMidiPrompt: 'Web MIDI e poddrzan. Prikluči MIDI ured i pritisni Povrzi.',
    msgWebMidiDenied: 'Dozvolata za MIDI e odbiena. Dozvoli MIDI vo Chrome/Edge.',
    winModalTitle: 'Windows Desktop Aplikacija (.EXE)',
    winOpt1Title: '1. Instaliraj kako Windows App (Offline)',
    winOpt1Desc: 'Ja dodava aplikacijata na Windows Desktop i Start Menu bez linija od pregleduvačot, so celosna Web MIDI i offline poddrška.',
    installedBadge: 'Instalirano',
    winInstallBtn: 'Instaliraj na Windows',
    winInstallHint: 'Vo Chrome/Edge klikni Install App gore desno',
    winOpt2Title: '2. Preuzmi Windows .EXE Builder Paket',
    winOpt2Desc: 'Sodrži Electron konfiguracija i skripta build-windows-exe.bat. Klikni dvapati na Windows za Setup .EXE i Portable .EXE.',
    packingBtn: 'Pakuvam...',
    downloadedZipBtn: 'Prezemeno (.ZIP)',
    winDownloadBtn: 'Preuzmi .EXE Paket',
    andModalTitle: 'Android Aplikacija (.APK)',
    andOpt1Title: '1. Instaliraj direktno na Android (Offline)',
    andOpt1Desc: 'Otvori go linkot vo Chrome na Android i instaliraj kako samostojna aplikacija so celosna poddrška za USB OTG MIDI kabel (Korg Pa5X).',
    andInstallBtn: 'Instaliraj na Android',
    andInstallHint: 'Vo Chrome na Android: ⋮ Meni → Install app',
    andOpt2Title: '2. Preuzmi Android .APK Proekt Paket',
    andOpt2Desc: 'Sodrži celosen Android Gradle proekt so vgraden USB OTG MIDI bridge za kompajliranje vo .APK preku Android Studio ili GitHub Actions.',
    andDownloadBtn: 'Preuzmi .APK Paket',
    vnesiLicenseBtn: 'Vnesi License Code',
    demoBtn: 'Probaj DEMO - 5 minuti besplatno',
    demoTimer: 'DEMO - ostanuvaat',
    demoExpired: 'DEMO završi - Kupi License za da prodolžiš - 29€ - Piši mi na Viber',
    demoAlreadyUsedToday: 'DEMO-to za denes e iskoristeno - Kupi License za da prodolžiš - 29€',
    monoPortamentoTip: 'Za mono instrument so portamento: iskluči ja opcijata pogore i stavi terca na poseben kanal (npr. CH 2). Legato, pitch bend i portamento se sinhroniziraat avtomatski.',
  },
  sr: {
    help: 'Pomoć',
    helpTitle: 'Kako da povežeš MIDI klavijaturu',
    helpStep1: 'Poveži klavijaturu (Korg Pa5X ili MIDI kontroler) USB kablom na PC ili Android.',
    helpStep2: 'Izaberi je u MIDI IN i MIDI OUT ispod i klikni Poveži.',
    helpStep3: 'Napravi svoje skale sa + i - korekcijom za svaki ton, sačuvaj ih i izaberi tonalitet.',
    close: 'Zatvori',
    panic: 'Panic',
    page: 'Strana',
    settings: 'Podešavanja',
    back: 'Nazad',
    scales: 'Skale',
    addScalePlaceholder: 'Dodaj svoju skalu',
    closeCreator: 'Zatvori kreator',
    createScale: 'Napravi svoju skalu',
    emptyScalesPrompt: 'Prostor je spreman — napravi i sačuvaj svoje skale sa + i - korekcijom po svom izboru.',
    createFirstScale: 'Napravi prvu skalu',
    addScale: 'Dodaj skalu',
    correctionLabel: 'Korekcija +/-',
    tonesUnit: 'tonova',
    editIntervalsTitle: 'Uredi intervale',
    deleteLabel: 'Obriši',
    resetLabel: 'Reset',
    restoreBuiltins: 'Vrati osnovne skale',
    editScaleName: 'Uredi naziv skale',
    newScaleName: 'Naziv tvoje skale',
    scaleNamePlaceholder: 'Primer: Moja Narodna',
    saveChanges: 'Sačuvaj izmene',
    saveScale: 'Sačuvaj skalu',
    cancel: 'Otkaži',
    startFrom: 'Počni od:',
    majorUp: 'Durska (+)',
    majorDown: 'Durska (-)',
    minorUp: 'Molska (+)',
    minorDown: 'Molska (-)',
    zeroReset: 'Nula (0)',
    liveTestLabel: 'Testiraj uživo dok uređuješ',
    creatorHintPre: 'Sa',
    creatorHintMid: 'pomeri svaki ton nagore (+1..+12) ili nadole (-1..-12). Postavi',
    creatorHintPost: 'za ton bez terce.',
    rootShort: 'osn.',
    offShort: 'Isklj.',
    clickResetZero: 'Klikni za reset na 0',
    customOrderBtn: 'Po tvojoj korekciji (+ / -)',
    doubleCustomBtn: 'Dvojna (+ i -)',
    editIntervalsBtn: 'Uredi intervale',
    intervalUp: 'Terca Gore',
    intervalDown: 'Terca Dole',
    intervalDouble: 'Dvojna Terca',
    tonality: 'Tonalitet',
    tonalityHint: 'Dodirni ton da promeniš tonalitet',
    octaveShift: 'Oktava terce',
    harmonyVolume: 'Jačina terce',
    harmonyOn: 'Harmonija ON',
    harmonyOff: 'Harmonija OFF',
    sameInstStatusPrefix: 'Terca -> Isti instrument',
    separateChStatusPrefix: 'Terca ->',
    origShort: 'Orig',
    noMidiOutShort: 'Nema MIDI OUT',
    builtinSynthShort: 'Ugrađeni synth',
    webAudioOffBadge: 'Web zvuk: ISKLJUČEN',
    playing: 'Sviraš',
    noHarmony: 'bez terce',
    held: 'Držano',
    quickSlots: 'brzi slotovi',
    quickSlotsHint: 'klik = pozovi • drži 1s = sačuvaj',
    emptySlot: 'Prazan',
    midiConnected: 'MIDI POVEZAN',
    midiSupported: 'MIDI PODRŽAN',
    midiChecking: 'PROVERA...',
    midiDisconnected: 'MIDI NIJE POVEZAN',
    noMidiIn: 'Nema MIDI IN',
    noMidiOutSynth: 'Nema MIDI OUT — ugrađeni synth',
    connect: 'Poveži',
    testKeyboard: 'Test klavijatura',
    testKeyboardHint: 'C4 – H5 • Dodirni da sviraš bez hardvera',
    inScale: 'U skali',
    playedNote: 'Odsvirana',
    harmonyNote: 'Harmonija',
    sameInstrumentToggle: 'ISTA BOJA ZA TERCU - isti instrument',
    stateOn: 'UKLJUČENO',
    stateOff: 'ISKLJUČENO',
    maxNotesLabel: 'Max nota zajedno',
    maxNotesUnlimited: 'Unlimited',
    notePriorityLabel: 'Prioritet',
    priorityLast: 'Last (poslednja)',
    priorityFirst: 'First (prva)',
    midiChannelIn: 'MIDI Kanal (IN)',
    harmonyChannelOut: 'Harmony Kanal (OUT)',
    lockedSameChannel: ' — zaključano na isti kanal',
    listenOnlyCh: 'Slušaj samo',
    midiThruLabel: 'MIDI Thru (pošalji original notu)',
    sameVelocityLabel: 'Ista jačina kao odsvirana nota',
    synthDisabledByMidiOut: 'Ugrađeni synth (isključen — svira MIDI OUT)',
    synthEnabledWithoutMidiOut: 'Ugrađeni synth (zvuk bez MIDI OUT)',
    transposeLabel: 'Transpozicija (polutonova)',
    panicAllOff: 'PANIC — All Notes Off',
    presetPagesTitle: 'Preset strane — Strana 1–4',
    slotWord: 'Slot',
    recallBtn: 'Pozovi',
    saveHereBtn: 'Sačuvaj ovde',
    midiMonitorTitle: 'MIDI Monitor',
    clearBtn: 'Očisti',
    noMidiMessages: 'Nema poruka — odsviraj notu.',
    msgEnterScaleName: 'Unesi naziv za skalu.',
    msgNeedOneInterval: 'Postavi bar jedan ton sa intervalom (+ ili -).',
    msgScaleUpdated: 'Izmene su sačuvane',
    msgScaleSaved: 'Skala je sačuvana i izabrana',
    msgScaleDeleted: 'Skala je obrisana.',
    msgPresetReset: 'Skala je vraćena na original.',
    msgSlotSaved: 'Sačuvano u',
    msgSlotEmpty: 'Slot je prazan — drži 1 sekundu da sačuvaš.',
    msgSlotDeleted: 'Slot obrisan.',
    msgAndroidOtg: 'Priključi USB OTG MIDI kabl na Android i pritisni Poveži.',
    msgWebMidiUnsupported: 'Web MIDI nije podržan. Koristi Chrome na Android/Windows.',
    msgWebMidiPrompt: 'Web MIDI je podržan. Priključi MIDI uređaj i pritisni Poveži.',
    msgWebMidiDenied: 'Dozvola za MIDI je odbijena. Dozvoli MIDI u Chrome/Edge.',
    winModalTitle: 'Windows Desktop Aplikacija (.EXE)',
    winOpt1Title: '1. Instaliraj kao Windows App (Offline)',
    winOpt1Desc: 'Dodaje aplikaciju na Windows Desktop i Start Meni bez linije pregledača, sa punom Web MIDI i offline podrškom.',
    installedBadge: 'Instalirano',
    winInstallBtn: 'Instaliraj na Windows',
    winInstallHint: 'U Chrome/Edge klikni Install App gore desno',
    winOpt2Title: '2. Preuzmi Windows .EXE Builder Paket',
    winOpt2Desc: 'Sadrži Electron konfiguraciju i skriptu build-windows-exe.bat. Klikni dvaput na Windows za Setup .EXE i Portable .EXE.',
    packingBtn: 'Pakujem...',
    downloadedZipBtn: 'Preuzeto (.ZIP)',
    winDownloadBtn: 'Preuzmi .EXE Paket',
    andModalTitle: 'Android Aplikacija (.APK)',
    andOpt1Title: '1. Instaliraj direktno na Android (Offline)',
    andOpt1Desc: 'Otvori link u Chrome na Androidu i instaliraj kao samostalnu aplikaciju sa punom podrškom za USB OTG MIDI kabl (Korg Pa5X).',
    andInstallBtn: 'Instaliraj na Android',
    andInstallHint: 'U Chrome na Androidu: ⋮ Meni → Install app',
    andOpt2Title: '2. Preuzmi Android .APK Projekt Paket',
    andOpt2Desc: 'Sadrži kompletan Android Gradle projekat sa ugrađenim USB OTG MIDI bridge-om za kompajliranje u .APK preko Android Studio ili GitHub Actions.',
    andDownloadBtn: 'Preuzmi .APK Paket',
    vnesiLicenseBtn: 'Unesi License Code',
    demoBtn: 'Probaj DEMO - 5 minuta besplatno',
    demoTimer: 'DEMO - preostaje',
    demoExpired: 'DEMO završi - Kupi License za da prodolžiš - 29€ - Piši mi na Viber',
    demoAlreadyUsedToday: 'DEMO za danas je iskorišćen - Kupi License za da produžiš - 29€',
    monoPortamentoTip: 'Za mono instrument sa portamentom: isključi opciju iznad i stavi tercu na poseban kanal (npr. CH 2). Legato, pitch bend i portamento se sinhronizuju automatski.',
  },
  en: {
    help: 'Help',
    helpTitle: 'How to connect a MIDI keyboard',
    helpStep1: 'Connect your keyboard (Korg Pa5X or MIDI controller) via USB cable to PC or Android.',
    helpStep2: 'Select it in MIDI IN and MIDI OUT below and click Connect.',
    helpStep3: 'Create your own scales with + and - per-note interval correction, save them, and choose a key.',
    close: 'Close',
    panic: 'Panic',
    page: 'Page',
    settings: 'Settings',
    back: 'Back',
    scales: 'Scales',
    addScalePlaceholder: 'Add your scale',
    closeCreator: 'Close creator',
    createScale: 'Create custom scale',
    emptyScalesPrompt: 'This space is ready — create and save custom scales with + and - interval correction.',
    createFirstScale: 'Create first scale',
    addScale: 'Add scale',
    correctionLabel: 'Offset +/-',
    tonesUnit: 'notes',
    editIntervalsTitle: 'Edit intervals',
    deleteLabel: 'Delete',
    resetLabel: 'Reset',
    restoreBuiltins: 'Restore defaults',
    editScaleName: 'Edit scale name',
    newScaleName: 'Your scale name',
    scaleNamePlaceholder: 'Example: Balkan Lead',
    saveChanges: 'Save changes',
    saveScale: 'Save scale',
    cancel: 'Cancel',
    startFrom: 'Start from:',
    majorUp: 'Major (+)',
    majorDown: 'Major (-)',
    minorUp: 'Minor (+)',
    minorDown: 'Minor (-)',
    zeroReset: 'Zero (0)',
    liveTestLabel: 'Live audition while editing',
    creatorHintPre: 'Use',
    creatorHintMid: 'to shift any note up (+1..+12) or down (-1..-12). Set',
    creatorHintPost: 'for no harmony on that note.',
    rootShort: 'root',
    offShort: 'Off',
    clickResetZero: 'Click to reset to 0',
    customOrderBtn: 'Custom (+ / -) map',
    doubleCustomBtn: 'Double (+ & -)',
    editIntervalsBtn: 'Edit intervals',
    intervalUp: '3rd Up',
    intervalDown: '3rd Down',
    intervalDouble: 'Double 3rd',
    tonality: 'Key',
    tonalityHint: 'Tap a note to change the key',
    octaveShift: 'Harmony octave',
    harmonyVolume: 'Harmony volume',
    harmonyOn: 'Harmony ON',
    harmonyOff: 'Harmony OFF',
    sameInstStatusPrefix: 'Harmony -> Same instrument',
    separateChStatusPrefix: 'Harmony ->',
    origShort: 'Orig',
    noMidiOutShort: 'No MIDI OUT',
    builtinSynthShort: 'Built-in synth',
    webAudioOffBadge: 'Web audio: MUTED',
    playing: 'Playing',
    noHarmony: 'no harmony',
    held: 'Held',
    quickSlots: 'quick slots',
    quickSlotsHint: 'click = recall • hold 1s = save',
    emptySlot: 'Empty',
    midiConnected: 'MIDI CONNECTED',
    midiSupported: 'MIDI READY',
    midiChecking: 'CHECKING...',
    midiDisconnected: 'NO MIDI',
    noMidiIn: 'No MIDI IN',
    noMidiOutSynth: 'No MIDI OUT — built-in synth',
    connect: 'Connect',
    testKeyboard: 'Test keyboard',
    testKeyboardHint: 'C4 – H5 • Tap to play without hardware',
    inScale: 'In scale',
    playedNote: 'Played',
    harmonyNote: 'Harmony',
    sameInstrumentToggle: 'SAME SOUND FOR HARMONY - same instrument',
    stateOn: 'ON',
    stateOff: 'OFF',
    maxNotesLabel: 'Max Notes Together',
    maxNotesUnlimited: 'Unlimited',
    notePriorityLabel: 'Priority',
    priorityLast: 'Last',
    priorityFirst: 'First',
    midiChannelIn: 'MIDI Channel (IN)',
    harmonyChannelOut: 'Harmony Channel (OUT)',
    lockedSameChannel: ' — locked to same channel',
    listenOnlyCh: 'Listen only',
    midiThruLabel: 'MIDI Thru (forward original note)',
    sameVelocityLabel: 'Match played note velocity',
    synthDisabledByMidiOut: 'Built-in synth (muted — MIDI OUT active)',
    synthEnabledWithoutMidiOut: 'Built-in synth (audio without MIDI OUT)',
    transposeLabel: 'Transpose (semitones)',
    panicAllOff: 'PANIC — All Notes Off',
    presetPagesTitle: 'Preset pages — Page 1–4',
    slotWord: 'Slot',
    recallBtn: 'Recall',
    saveHereBtn: 'Save here',
    midiMonitorTitle: 'MIDI Monitor',
    clearBtn: 'Clear',
    noMidiMessages: 'No messages — play a note.',
    msgEnterScaleName: 'Enter a scale name.',
    msgNeedOneInterval: 'Set at least one note interval (+ or -).',
    msgScaleUpdated: 'Changes saved',
    msgScaleSaved: 'Scale saved and selected',
    msgScaleDeleted: 'Scale deleted.',
    msgPresetReset: 'Preset restored to original values.',
    msgSlotSaved: 'Saved to',
    msgSlotEmpty: 'Slot is empty — hold 1 second to save.',
    msgSlotDeleted: 'Slot deleted.',
    msgAndroidOtg: 'Connect USB OTG MIDI cable to Android and tap Connect.',
    msgWebMidiUnsupported: 'Web MIDI is not supported. Use Chrome on Android/Windows.',
    msgWebMidiPrompt: 'Web MIDI is ready. Connect a MIDI device and click Connect.',
    msgWebMidiDenied: 'MIDI permission denied. Allow MIDI in Chrome/Edge.',
    winModalTitle: 'Windows Desktop App (.EXE)',
    winOpt1Title: '1. Install as Windows App (Offline)',
    winOpt1Desc: 'Installs the app to Windows Desktop and Start Menu without browser chrome, with full Web MIDI and offline support.',
    installedBadge: 'Installed',
    winInstallBtn: 'Install on Windows',
    winInstallHint: 'In Chrome/Edge click Install App at top-right',
    winOpt2Title: '2. Download Windows .EXE Builder Package',
    winOpt2Desc: 'Includes Electron setup and build-windows-exe.bat. Double-click on Windows to build Setup .EXE and Portable .EXE.',
    packingBtn: 'Packing...',
    downloadedZipBtn: 'Downloaded (.ZIP)',
    winDownloadBtn: 'Download .EXE Package',
    andModalTitle: 'Android App (.APK)',
    andOpt1Title: '1. Instaliraj direktno na Android (Offline)',
    andOpt1Desc: 'Open this URL in Chrome on Android and install as a standalone app with full USB OTG MIDI cable support (Korg Pa5X).',
    andInstallBtn: 'Install on Android',
    andInstallHint: 'In Android Chrome: ⋮ Menu → Install app',
    andOpt2Title: '2. Download Android .APK Project Package',
    andOpt2Desc: 'Includes a full Android Gradle project with built-in USB OTG MIDI bridge to compile into .APK via Android Studio or GitHub Actions.',
    andDownloadBtn: 'Download .APK Package',
    vnesiLicenseBtn: 'Enter License Code',
    demoBtn: 'Try DEMO - 5 minutes free',
    demoTimer: 'DEMO - remaining',
    demoExpired: 'DEMO finished - Buy License to continue - 29€ - Message me on Viber',
    demoAlreadyUsedToday: 'DEMO for today has been used - Buy License to continue - 29€',
    monoPortamentoTip: 'For mono instruments with portamento: turn this off and send harmony to a separate channel (e.g. CH 2). Legato, pitch bend, and portamento sync automatically.',
  },
};
