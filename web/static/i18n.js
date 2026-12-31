// Separate UI/menu localization (`en` | `pl`), anatomical nomenclature cycling
// (`la` | `pl` | `en`), and persistent browser preferences (`localStorage`).

export const PREFS_STORAGE_KEY = "av.prefs.v1";

export const DEFAULT_PREFS = Object.freeze({
  uiLang: "en", // "en" | "pl" (interface menus & settings)
  anatLang: "en", // "la" | "pl" | "en" (anatomical nomenclature)
  environment: "studio", // "studio" | "theatrum" | "lab"
  lod: "lod1", // "lod1" | "lod0"
  lighting: "realistic",
  palette: "realistic", // "realistic" | "atlas" | "system"
  showLabels: true, // VR 3D callout labels on/off
  handOcclusion: true, // Depth-only real hand occlusion in MR passthrough
  envOcclusionMode: "depth", // "depth" | "mesh" | "hands" | "off"
  heightPreset: "1.75", // "1.65" | "1.75" | "1.85" | "raw"
});

const VALID_UI_LANGS = new Set(["en", "pl"]);
const VALID_ANAT_LANGS = new Set(["la", "pl", "en"]);
const VALID_ENVS = new Set(["studio", "theatrum", "lab"]);
const VALID_LODS = new Set(["lod1", "lod0"]);
const VALID_PALETTES = new Set(["realistic", "atlas", "system"]);
const VALID_ENV_OCCL = new Set(["depth", "mesh", "hands", "off"]);
const VALID_HEIGHTS = new Set(["1.65", "1.75", "1.85", "raw"]);

export const ANAT_LANG_CYCLE = ["la", "pl", "en"];

export function nextAnatLang(current) {
  const idx = ANAT_LANG_CYCLE.indexOf(current);
  return ANAT_LANG_CYCLE[(idx + 1) % ANAT_LANG_CYCLE.length];
}

export function sanitizePrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    uiLang: VALID_UI_LANGS.has(src.uiLang) ? src.uiLang : DEFAULT_PREFS.uiLang,
    anatLang: VALID_ANAT_LANGS.has(src.anatLang) ? src.anatLang : DEFAULT_PREFS.anatLang,
    environment: VALID_ENVS.has(src.environment) ? src.environment : DEFAULT_PREFS.environment,
    lod: VALID_LODS.has(src.lod) ? src.lod : DEFAULT_PREFS.lod,
    lighting: src.lighting === "bright" ? "bright" : DEFAULT_PREFS.lighting,
    palette: VALID_PALETTES.has(src.palette) ? src.palette : DEFAULT_PREFS.palette,
    showLabels: typeof src.showLabels === "boolean" ? src.showLabels : DEFAULT_PREFS.showLabels,
    handOcclusion:
      typeof src.handOcclusion === "boolean" ? src.handOcclusion : DEFAULT_PREFS.handOcclusion,
    envOcclusionMode: VALID_ENV_OCCL.has(src.envOcclusionMode)
      ? src.envOcclusionMode
      : DEFAULT_PREFS.envOcclusionMode,
    heightPreset: VALID_HEIGHTS.has(String(src.heightPreset))
      ? String(src.heightPreset)
      : DEFAULT_PREFS.heightPreset,
  };
}

export function loadPrefs(storage = globalThis.localStorage) {
  try {
    if (!storage) return { ...DEFAULT_PREFS };
    const raw = storage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    return sanitizePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(prefs, storage = globalThis.localStorage) {
  const clean = sanitizePrefs(prefs);
  try {
    storage?.setItem(PREFS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota/private-mode errors cleanly.
  }
  return clean;
}

export function resetPrefs(storage = globalThis.localStorage) {
  try {
    storage?.removeItem(PREFS_STORAGE_KEY);
  } catch {
    // Ignore cleanly.
  }
  return { ...DEFAULT_PREFS };
}

/**
 * Localized "Full Body" regional preset label keyed by anatomical nomenclature language.
 */
export function bodyPresetLabel(anatLang) {
  if (anatLang === "la") return "Corpus";
  if (anatLang === "pl") return "Ciało";
  return "Body";
}

export const UI_STRINGS = {
  en: {
    mobileControls: "Controls",
    mobileDissect: "Dissect",
    mobileSystems: "Systems",
    mobileView: "View",
    mobileMore: "More",
    mobileLess: "Less",
    mobileAll: "All",
    mobileNone: "None",
    mobileCamera: "Camera presets",
    mobilePeel: "Peel",
    mobileGhost: "Ghost",
    mobileOrbit: "2 fingers to orbit",
    mobileEnterAr: "Enter AR",
    mobileEnterVr: "Enter VR",
    mobileSelected: "Selected structure",
    viewFront: "Front",
    viewBack: "Back",
    viewLeft: "Left",
    viewRight: "Right",
    viewTop: "Top",
    viewBottom: "Bottom",
    viewFit: "Fit",
    sectionLab: "Section lab",
    studyTools: "Study tools",
    reference: "Registered reference",
    preparations: "My preparations",
    technicalSettings: "Technical settings",
    instructor: "Instructor session",
    clipSagittal: "Sagittal",
    clipAxial: "Axial",
    clipCoronal: "Coronal",
    namesOnly: "Names only",
    languageShort: "Menu + voice",
    btnTheatrum: "Theatrum",
    btnMr: "MR",
    btnHide: "Hide",
    btnShow: "Show",
    lblEnvironment: "Environment",
    lblLighting: "Lighting",
    lightBright: "All sides",
    lightRealistic: "Realistic",
    envStudio: "Studio",
    envTheatrum: "Theatrum",
    envMr: "MR",
    lblNomenclature: "Anatomical names only",
    lblSearch: "Search Structures",
    searchPlaceholder: "e.g. sternum, kość udowa, aorta…",
    searchLeft: "Left",
    searchRight: "Right",
    searchCheckSide: "Check source side",
    identityConflict: "The source identity is uncertain. This name comes from the mesh ID. The structure is excluded from quizzes.",
    rawSourceLabel: "Original HRA label",
    lblDissection: "Dissection Mode",
    modeAssembled: "Assembled",
    modeExplode: "Explode",
    modeSpread: "Spread",
    modeLocal: "Local",
    spreadGallery: "Gallery",
    spreadCarousel: "Carousel",
    lblLayers: "Anatomical Layers",
    lblDissectionTools: "Dissection Tools",
    lblPeel: "Peel (P)",
    peelSingle: "Single",
    peelWindow: "Window",
    peelBrush: "Brush",
    btnUndo: "Undo",
    btnRedo: "Redo",
    btnReturnAll: "Return All",
    lblPose: "Body Pose",
    poseStanding: "Standing",
    poseSupine: "Supine",
    poseProne: "Prone",
    btnPullOut: "Pull Out",
    btnReturn: "Return",
    btnLocalExplode: "Local Explode",
    btnLock: "Lock",
    btnUnlock: "Unlock",
    examHiddenNotice: "Exam mode active — hover labels and inspector details are hidden to prevent spoilers.",
    lblGeometry: "Geometry Detail",
    lod1: "LOD1 (Quest)",
    lod0: "LOD0 (High)",
    lblPalette: "Tissue Palette",
    palRealistic: "Realistic",
    palAtlas: "Atlas",
    palSystem: "Systems",
    temporalAA: "Idle anti-aliasing · 8 samples",
    skinView: "Skin view",
    maleAtlas: "Male · Z-Anatomy",
    femaleAtlas: "Female · HRA",
    fittedAtlas: "Female · reconstruction",
    fitNotice: "Experimental reconstruction. Some structures are fitted from a male atlas. Alignment is approximate.",
    fitDonor: "Fitted from a male atlas",
    fitDenver: "Denver · approximate fit",
    fitReference: "HRA · reference",
    lblCutaneous: "Cutaneous nerves",
    lblFascia: "Fascia",
    lblSystems: "Anatomical Systems",
    lblRegions: "Regional Presets",
    lblClipping: "Clipping Plane",
    clipOff: "Off",
    clipFlip: "Flip",
    lblQuiz: "3D Pin Quiz",
    quizIdentify: "Identify Pin (5Q)",
    quizFind: "Find 3D (5Q)",
    quizAllSystems: "All Systems",
    lblSse: "Remote Session (SSE)",
    ssePlaceholder: "Room code (e.g. MED1)",
    sseJoin: "Join",
    sseLeave: "Leave",
    ssePushPin: "Push Pin",
    sseSyncExplode: "Sync Explode",
    sseClearPin: "Clear Pin",
    btnSettings: "Settings",
    watchMode: "The red thread · Presentation",
    watchText: "Text only",
    watchBoth: "Text and voice",
    watchVoice: "Voice only",
    watchPreview: "Test voice",
    watchNoVoice: "English voice unavailable. Check your speech settings.",
    watchNote: "Automatic motion · Esc or Stop to exit",
    watchLoading: "Preparing high detail…",
    watchPause: "Pause",
    watchResume: "Resume",
    watchStop: "Stop",
    watchBusy: "Finish the current activity and wait for the atlas to load.",
    watchAudio: "Some narration was unavailable.",
    watchEnd: "Playback ended",
    practice: "Practice · Find the arch",
    watchSaving: "Saving captures…",
    watchSaved: "Scenes saved",
    watchRetry: "Retry saving",
    watchMissing: "Missing",
    watchLocal: "Server storage unavailable",
    watchFail: "Demo unavailable",
    inspectorTitle: "INSPECTOR",
    inspectorSub: "TA2 · LA/PL/EN",
    inspectorEmpty:
      "Click any structure on the 3D model or search above to inspect its TA2 nomenclature, anatomical hierarchy, and dissection actions.",
    controlsHint:
      "Drag: Orbit · Right/Shift+Drag: Pan · Wheel: Zoom · Alt+Wheel: Depth Pick · P: Peel · H: Hide · Shift+H: Hide Group · I: Isolate · Ctrl+Z/Y: Undo/Redo · L: LA/PL/EN",
    btnResetView: "Reset View & Visibility",
    disclaimerFull:
      "Educational 3D anatomy viewer (Z-Anatomy, CC BY-SA 4.0 · HRA United Female, CC BY 4.0). Not a certified clinical or diagnostic device.",
    disclaimerShort: "Educational visual exploration tool, not a clinical or diagnostic device.",
    lblVisibilityFocus: "Visibility & Focus",
    btnIsolate: "Isolate",
    btnHidePart: "Hide",
    btnHideBranch: "Hide Branch",
    btnHideRegionLayer: "Hide Region L",
    btnNextBehind: "Next Behind",
    btnGhost: "Ghost Others",
    btnDrilldown: "Drill-down",
    btnExitDrill: "Exit Drill",
    btnFocus: "Focus",
    btnReset: "Reset",
    lblHierarchy: "Hierarchy",
    lblProvenance: "Provenance & License",
    lblDebug: "Telemetry & Debug",
    settingsTitle: "SETTINGS",
    settingsClose: "Close",
    settingsMenuLang: "Interface, captions and voice",
    settingsAnatLang: "Anatomical Nomenclature (L / VR Stick Click)",
    settingsEnv: "Default Environment",
    settingsLod: "Default Geometry Detail",
    settingsReset: "Reset Saved Preferences",
    settingsSavedNote: "Preferences are stored locally in your browser.",
    quizDoneTitle: "Pin Quiz Complete",
    quizDoneBtn: "Done",
    quizIdentifyHead: "Identify the Pin",
    quizFindHead: "Find in 3D",
    quizScore: "Score",
    quizClickPrompt: "Click the structure in 3D.",
    quizHint: "Hint",
    quizEnd: "End Quiz",
    quizLast: "Last",
    quizCorrect: "CORRECT",
    quizMissed: "MISSED",
    partsUnit: "parts",
  },
  pl: {
    mobileControls: "Sterowanie",
    lblLighting: "Oświetlenie",
    lightBright: "Z każdej strony",
    lightRealistic: "Realistyczne",
    mobileDissect: "Sekcja",
    mobileSystems: "Układy",
    mobileView: "Widok",
    mobileMore: "Więcej",
    mobileLess: "Mniej",
    mobileAll: "Wszystkie",
    mobileNone: "Żaden",
    mobileCamera: "Widoki kamery",
    mobilePeel: "Zdejmuj",
    mobileGhost: "Prześwietl",
    mobileOrbit: "Obrót dwoma palcami",
    mobileEnterAr: "Włącz AR",
    mobileEnterVr: "Włącz VR",
    mobileSelected: "Wybrana struktura",
    viewFront: "Przód",
    viewBack: "Tył",
    viewLeft: "Lewa",
    viewRight: "Prawa",
    viewTop: "Góra",
    viewBottom: "Dół",
    viewFit: "Dopasuj",
    sectionLab: "Przekroje",
    studyTools: "Narzędzia do nauki",
    reference: "Materiał odniesienia",
    preparations: "Moje preparaty",
    technicalSettings: "Ustawienia techniczne",
    instructor: "Sesja instruktora",
    clipSagittal: "Strzałkowa",
    clipAxial: "Poprzeczna",
    clipCoronal: "Czołowa",
    namesOnly: "Tylko nazwy",
    languageShort: "Menu i lektor",
    btnTheatrum: "Theatrum",
    btnMr: "MR",
    btnHide: "Ukryj",
    btnShow: "Pokaż",
    lblEnvironment: "Otoczenie",
    envStudio: "Studio",
    envTheatrum: "Theatrum",
    envMr: "MR",
    lblNomenclature: "Tylko nazwy anatomiczne",
    lblSearch: "Szukaj struktur",
    searchPlaceholder: "np. mostek, kość udowa, aorta…",
    searchLeft: "Lewa strona",
    searchRight: "Prawa strona",
    searchCheckSide: "Sprawdź stronę w źródle",
    identityConflict: "Niepewna identyfikacja w źródle. Nazwa pochodzi z identyfikatora siatki. Struktura jest wyłączona z quizów.",
    rawSourceLabel: "Oryginalna etykieta HRA",
    lblDissection: "Tryb sekcji",
    modeAssembled: "Całość",
    modeExplode: "Eksplozja",
    modeSpread: "Układy",
    modeLocal: "Lokalnie",
    spreadGallery: "Galeria",
    spreadCarousel: "Karuzela",
    lblLayers: "Warstwy anatomiczne",
    lblDissectionTools: "Narzędzia sekcji",
    lblPeel: "Zdejmuj (P)",
    peelSingle: "1 część",
    peelWindow: "Okno",
    peelBrush: "Pędzel",
    btnUndo: "Cofnij",
    btnRedo: "Ponów",
    btnReturnAll: "Odłóż narządy",
    lblPose: "Pozycja ciała",
    poseStanding: "Stojąca",
    poseSupine: "Na plecach",
    poseProne: "Na brzuchu",
    btnPullOut: "Wyciągnij",
    btnReturn: "Odłóż",
    btnLocalExplode: "Eksplozja lokalna",
    btnLock: "Zablokuj",
    btnUnlock: "Odblokuj",
    examHiddenNotice: "Tryb egzaminu — etykiety i inspektor są ukryte, aby nie zdradzać odpowiedzi.",
    lblGeometry: "Jakość siatki",
    lod1: "LOD1 (Quest)",
    lod0: "LOD0 (Wysoka)",
    lblPalette: "Paleta tkanek",
    palRealistic: "Realistyczna",
    palAtlas: "Atlas",
    palSystem: "Układy",
    temporalAA: "Wygładzanie w bezruchu · 8 próbek",
    skinView: "Widok skóry",
    maleAtlas: "Mężczyzna · Z-Anatomy",
    femaleAtlas: "Kobieta · HRA",
    fittedAtlas: "Kobieta · rekonstrukcja",
    fitNotice: "Rekonstrukcja eksperymentalna. Część struktur pochodzi z atlasu mężczyzny. Dopasowanie jest przybliżone.",
    fitDonor: "Dopasowano z atlasu mężczyzny",
    fitDenver: "Denver · dopasowanie przybliżone",
    fitReference: "HRA · dane źródłowe",
    lblCutaneous: "Nerwy skórne",
    lblFascia: "Powięzie",
    lblSystems: "Układy anatomiczne",
    lblRegions: "Regiony ciała",
    lblClipping: "Płaszczyzna przekroju",
    clipOff: "Wył.",
    clipFlip: "Odwróć",
    lblQuiz: "Egzamin szpilkowy 3D",
    quizIdentify: "Rozpoznaj szpilkę (5)",
    quizFind: "Wskaż w 3D (5)",
    quizAllSystems: "Wszystkie układy",
    lblSse: "Sesja instruktora (SSE)",
    ssePlaceholder: "Kod pokoju (np. MED1)",
    sseJoin: "Połącz",
    sseLeave: "Rozłącz",
    ssePushPin: "Wbij szpilkę",
    sseSyncExplode: "Sync eksplozji",
    sseClearPin: "Usuń szpilkę",
    btnSettings: "Ustawienia",
    watchMode: "Czerwona nić · Prezentacja",
    watchText: "Tylko tekst",
    watchBoth: "Tekst i głos",
    watchVoice: "Tylko głos",
    watchPreview: "Sprawdź głos",
    watchNoVoice: "Brak polskiego głosu. Sprawdź ustawienia syntezy mowy.",
    watchNote: "Automatyczny ruch · Esc lub Stop kończy pokaz",
    watchLoading: "Przygotowanie detali…",
    watchPause: "Pauza",
    watchResume: "Wznów",
    watchStop: "Zatrzymaj",
    watchBusy: "Zakończ bieżącą czynność i poczekaj na załadowanie atlasu.",
    watchAudio: "Część narracji była niedostępna.",
    watchEnd: "Koniec pokazu",
    practice: "Ćwiczenia · Znajdź łuk",
    watchSaving: "Zapisywanie ujęć…",
    watchSaved: "Zapisane sceny",
    watchRetry: "Ponów zapis",
    watchMissing: "Brakujące sceny",
    watchLocal: "Zapis na serwerze niedostępny",
    watchFail: "Pokaz niedostępny",
    inspectorTitle: "INSPEKTOR",
    inspectorSub: "TA2 · LA/PL/EN",
    inspectorEmpty:
      "Kliknij dowolną strukturę na modelu 3D lub wyszukaj powyżej, aby sprawdzić mianownictwo TA2, hierarchię anatomiczną i opcje sekcji.",
    controlsHint:
      "LPM: Obrót · PPM/Shift: Przesuw · Kółko: Zoom · Alt+Kółko: W głąb · P: Zdejmowanie · H: Ukryj · Shift+H: Ukryj grupę · I: Izoluj · Ctrl+Z/Y: Cofnij · L: LA/PL/EN",
    btnResetView: "Resetuj widok i widoczność",
    disclaimerFull:
      "Edukacyjny atlas anatomii 3D (Z-Anatomy, CC BY-SA 4.0 · HRA United Female, CC BY 4.0). Nie jest certyfikowanym wyrobem medycznym ani diagnostycznym.",
    disclaimerShort:
      "Narzędzie edukacyjne do wizualizacji anatomii, nie jest urządzeniem diagnostycznym.",
    lblVisibilityFocus: "Widoczność i zbliżenie",
    btnIsolate: "Izoluj",
    btnHidePart: "Ukryj",
    btnHideBranch: "Ukryj gałąź",
    btnHideRegionLayer: "Ukryj warstwę W",
    btnNextBehind: "Następny głębiej",
    btnGhost: "Prześwituj resztę",
    btnDrilldown: "Zbliż grupę",
    btnExitDrill: "Wyjdź ze zbliżenia",
    btnFocus: "Centruj",
    btnReset: "Reset",
    lblHierarchy: "Hierarchia",
    lblProvenance: "Pochodzenie i licencja",
    lblDebug: "Telemetria i debug",
    settingsTitle: "USTAWIENIA",
    settingsClose: "Zamknij",
    settingsMenuLang: "Język interfejsu, napisów i lektora",
    settingsAnatLang: "Mianownictwo anatomiczne (klawisz L / klik drążka VR)",
    settingsEnv: "Domyślne otoczenie",
    settingsLod: "Domyślna jakość siatki",
    settingsReset: "Przywróć domyślne ustawienia",
    settingsSavedNote: "Ustawienia są zapisywane lokalnie w przeglądarce.",
    quizDoneTitle: "Quiz zakończony",
    quizDoneBtn: "Gotowe",
    quizIdentifyHead: "Rozpoznaj szpilkę",
    quizFindHead: "Wskaż w 3D",
    quizScore: "Wynik",
    quizClickPrompt: "Kliknij strukturę na modelu 3D.",
    quizHint: "Podpowiedź",
    quizEnd: "Zakończ",
    quizLast: "Poprzednie",
    quizCorrect: "POPRAWNIE",
    quizMissed: "BŁĄD",
    partsUnit: "struktur",
  },
};

export function tUi(uiLang, key) {
  const dict = UI_STRINGS[uiLang] || UI_STRINGS.en;
  return dict[key] ?? UI_STRINGS.en[key] ?? key;
}
