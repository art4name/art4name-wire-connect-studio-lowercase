import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { PassphraseGate } from './components/PassphraseGate';
import { BackupBanner } from './components/BackupBanner';
import { WordComposerPreview } from './components/WordComposerPreview';
import { GlyphLibrary } from './components/GlyphLibrary';
import {
  CharAdjustment,
  DEFAULT_CAPITAL_HEIGHT_INCHES,
  DEFAULT_LAYOUT_SETTINGS,
  DEFAULT_NOTEBOOK_GUIDE_LINES,
  GlyphEntry,
  GlyphMap,
  LayoutSettings,
  LETTERS,
  LetterKey,
  MAX_CAPITAL_HEIGHT_INCHES,
  MIN_CAPITAL_HEIGHT_INCHES,
  NotebookGuideLines,
} from './types/glyph';
import {
  clearAllGlyphs,
  deleteGlyph,
  loadAllGlyphs,
  loadAppStateFromDualStorage,
  loadAppStateFromLocalStorage,
  parseFontBackupFile,
  saveAppState,
  saveGlyph,
  saveMultipleGlyphs,
} from './utils/glyphStorage';
import {
  autoCalibrateGuideLines,
  generateSampleGlyphs,
  normalizeGuideLines,
} from './utils/imageProcessing';
import {
  createPrintablePdfBlobUrl,
  exportWordToPdf,
  PrintablePdfResult,
} from './utils/pdfExporter';
import { computeWordLayout } from './utils/wordLayout';

const SESSION_UNLOCK_KEY = 'letter_join_unlocked_v1';
const SESSION_PRODUCER_KEY = 'letter_join_producer_v1';
const SETTINGS_STORAGE_KEY = 'letter_join_settings_v4';
const LAYER_MIGRATION_KEY = 'letter_join_restore_guides_v1';
const BASELINE_MIGRATION_KEY = 'letter_join_baseline_align_v2';
const FLUSH_OVERLAP_MIGRATION_KEY = 'letter_join_flush_overlap_v1';
const GENTLE_OVERLAP_MIGRATION_KEY = 'letter_join_gentle_overlap_v1';
const WIRE_OVERLAP_MIGRATION_KEY = 'letter_join_wire_overlap_v1';
const WORD_STORAGE_KEY = 'letter_join_word_v1';
const LETTER_SET = new Set<string>(LETTERS);

function sanitizeGuideLines(raw?: Partial<NotebookGuideLines> | null): NotebookGuideLines {
  return normalizeGuideLines(raw);
}

function applySettingsMigration(raw: Partial<LayoutSettings> | null): LayoutSettings {
  const rawHeight = raw?.capitalHeightInches;
  const clampedHeight =
    typeof rawHeight === 'number' && Number.isFinite(rawHeight)
      ? Math.round(
          Math.min(
            MAX_CAPITAL_HEIGHT_INCHES,
            Math.max(MIN_CAPITAL_HEIGHT_INCHES, rawHeight)
          ) * 10
        ) / 10
      : DEFAULT_CAPITAL_HEIGHT_INCHES;
  const normalizedPaperSize =
    raw?.paperSize === 'a4-landscape' ? 'a4-landscape' : 'letter-landscape';
  const merged: LayoutSettings = raw
    ? {
        ...DEFAULT_LAYOUT_SETTINGS,
        ...raw,
        paperSize: normalizedPaperSize,
        capitalHeightInches: clampedHeight,
        guideLines: sanitizeGuideLines(raw.guideLines),
      }
    : {
        ...DEFAULT_LAYOUT_SETTINGS,
        paperSize: 'letter-landscape',
        capitalHeightInches: DEFAULT_CAPITAL_HEIGHT_INCHES,
        guideLines: { ...DEFAULT_NOTEBOOK_GUIDE_LINES },
      };
  try {
    if (!localStorage.getItem(LAYER_MIGRATION_KEY)) {
      merged.layerOrder = 'earlier-on-top';
      merged.showGuides = true;
    }
    if (!localStorage.getItem(BASELINE_MIGRATION_KEY)) {
      merged.autoAlignVertical = false;
      merged.showGuides = true;
    }
    if (!localStorage.getItem(FLUSH_OVERLAP_MIGRATION_KEY)) {
      if (merged.normalOverlapPx === 5) {
        merged.normalOverlapPx = DEFAULT_LAYOUT_SETTINGS.normalOverlapPx;
      }
    }
    if (!localStorage.getItem(GENTLE_OVERLAP_MIGRATION_KEY)) {
      if (merged.normalOverlapPx === 5 || merged.normalOverlapPx === 6) {
        merged.normalOverlapPx = DEFAULT_LAYOUT_SETTINGS.normalOverlapPx;
      }
    }
    if (!localStorage.getItem(WIRE_OVERLAP_MIGRATION_KEY)) {
      if (merged.normalOverlapPx === 3) {
        merged.normalOverlapPx = DEFAULT_LAYOUT_SETTINGS.normalOverlapPx;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return merged;
}

export default function App() {
  const [isUnlocked, setIsUnlocked] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(SESSION_UNLOCK_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [canUseStudioMode, setCanUseStudioMode] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(SESSION_PRODUCER_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const [glyphs, setGlyphs] = useState<GlyphMap>({});
  const [isLoadingGlyphs, setIsLoadingGlyphs] = useState(true);
  const [hasHydratedState, setHasHydratedState] = useState(false);
  const [isStudioMode, setIsStudioMode] = useState<boolean>(false);

  const [word, setWord] = useState<string>(() => {
    return loadAppStateFromLocalStorage<string>(WORD_STORAGE_KEY) ?? 'Hello';
  });

  const [settings, setSettings] = useState<LayoutSettings>(() => {
    const saved = loadAppStateFromLocalStorage<Partial<LayoutSettings>>(
      SETTINGS_STORAGE_KEY
    );
    return applySettingsMigration(saved);
  });

  const [isExporting, setIsExporting] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [readyPrintEntry, setReadyPrintEntry] = useState<{
    word: string;
    glyphs: GlyphMap;
    settings: LayoutSettings;
    result: PrintablePdfResult;
  } | null>(null);
  const [readyPrintLinkUrl, setReadyPrintLinkUrl] = useState<string | null>(
    null
  );
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const blobCleanupTimersRef = useRef<number[]>([]);
  const trackedBlobUrlsRef = useRef<Set<string>>(new Set());
  const printBuildSeqRef = useRef(0);

  const singleInputRef = useRef<HTMLInputElement>(null);
  const targetLetterForSingleRef = useRef<LetterKey | null>(null);
  const glyphsRef = useRef<GlyphMap>(glyphs);
  glyphsRef.current = glyphs;
  const persistTimersRef = useRef<Partial<Record<LetterKey, number>>>({});

  const flushPendingGlyphSaves = useCallback(() => {
    const timers = persistTimersRef.current;
    const toFlush: GlyphEntry[] = [];
    for (const key of Object.keys(timers) as LetterKey[]) {
      const timerId = timers[key];
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        delete timers[key];
        const latest = glyphsRef.current[key];
        if (latest) {
          toFlush.push(latest);
        }
      }
    }
    if (toFlush.length === 1) {
      void saveGlyph(toFlush[0]);
    } else if (toFlush.length > 1) {
      void saveMultipleGlyphs(toFlush);
    }
  }, []);

  // Startup dual-layer auto-restore from IndexedDB + localStorage
  useEffect(() => {
    let active = true;
    setIsLoadingGlyphs(true);

    Promise.all([
      loadAllGlyphs(),
      loadAppStateFromDualStorage<string>(WORD_STORAGE_KEY, 'Hello'),
      loadAppStateFromDualStorage<Partial<LayoutSettings>>(
        SETTINGS_STORAGE_KEY,
        DEFAULT_LAYOUT_SETTINGS
      ),
    ])
        .then(async ([initialGlyphs, loadedWord, loadedSettings]) => {
        if (!active) return;
        let loadedGlyphs = initialGlyphs;
        let settingsSource: Partial<LayoutSettings> = loadedSettings;
        if (Object.keys(loadedGlyphs).length === 0) {
          try {
            const res = await fetch('/default-font.json');
            if (res.ok) {
              const text = await res.text();
              const parsed = await parseFontBackupFile(
                new File([text], 'default-font.json')
              );
              await saveMultipleGlyphs(parsed.entries);
              const map: GlyphMap = {};
              for (const entry of parsed.entries) {
                map[entry.letter] = entry;
              }
              loadedGlyphs = map;
              if (parsed.settings) {
  settingsSource = {
    ...loadedSettings,
    ...parsed.settings,
    guideLines: DEFAULT_NOTEBOOK_GUIDE_LINES,
  };
}
            }
          } catch {
            // No default font available; continue with an empty set
          }
        }
        if (!active) return;
        const migratedSettings = applySettingsMigration(settingsSource);
        if (
          !migratedSettings.guideLinesCustomized &&
          Object.keys(loadedGlyphs).length > 0
        ) {
          migratedSettings.guideLines = autoCalibrateGuideLines(loadedGlyphs);
        }
        try {
          localStorage.setItem(LAYER_MIGRATION_KEY, '1');
          localStorage.setItem(BASELINE_MIGRATION_KEY, '1');
          localStorage.setItem(FLUSH_OVERLAP_MIGRATION_KEY, '1');
          localStorage.setItem(GENTLE_OVERLAP_MIGRATION_KEY, '1');
          localStorage.setItem(WIRE_OVERLAP_MIGRATION_KEY, '1');
        } catch {
          // Ignore storage errors
        }
        glyphsRef.current = loadedGlyphs;
        setGlyphs(loadedGlyphs);
        setWord(loadedWord);
        setSettings(migratedSettings);
        setHasHydratedState(true);
      })
      .finally(() => {
        if (active) {
          setIsLoadingGlyphs(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const handleFlush = () => flushPendingGlyphSaves();
    window.addEventListener('pagehide', handleFlush);
    return () => {
      window.removeEventListener('pagehide', handleFlush);
      flushPendingGlyphSaves();
    };
  }, [flushPendingGlyphSaves]);

  const scheduleBlobUrlRevoke = useCallback((url: string | null | undefined) => {
    if (!url) return;
    const timerId = window.setTimeout(() => {
      URL.revokeObjectURL(url);
      trackedBlobUrlsRef.current.delete(url);
      blobCleanupTimersRef.current = blobCleanupTimersRef.current.filter(
        (id) => id !== timerId
      );
    }, 15000);
    blobCleanupTimersRef.current.push(timerId);
  }, []);

  useEffect(() => {
    const timers = blobCleanupTimersRef.current;
    const urls = trackedBlobUrlsRef.current;
    return () => {
      for (const id of timers) {
        window.clearTimeout(id);
      }
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);
  useEffect(() => {
    if (!hasHydratedState || isLoadingGlyphs) return;
    if (Object.keys(glyphs || {}).length > 0) return;

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}default-font.json`);
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        if (data && typeof data === 'object') {
          if (Array.isArray(data.glyphs)) {
            const map: Record<string, unknown> = {};
            for (const item of data.glyphs) {
              if (item && typeof item.letter === 'string') {
                map[item.letter] = item;
              }
            }
            setGlyphs(map as never);
          } else if (data.glyphs && typeof data.glyphs === 'object') {
            setGlyphs(data.glyphs as never);
          }
        }
      } catch {
        // Ignore auto-load errors and keep manual import fallback
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [hasHydratedState, isLoadingGlyphs, glyphs]);
  // Dual-layer auto-save for settings and word
  useEffect(() => {
    if (!hasHydratedState) return;
    void saveAppState(SETTINGS_STORAGE_KEY, settings);
  }, [settings, hasHydratedState]);

  useEffect(() => {
    if (!hasHydratedState) return;
    void saveAppState(WORD_STORAGE_KEY, word);
  }, [word, hasHydratedState]);

  const activeLetters = useMemo(() => {
    const set = new Set<LetterKey>();
    for (const ch of word) {
      if (LETTER_SET.has(ch)) {
        set.add(ch as LetterKey);
      }
    }
    return set;
  }, [word]);

  const layoutSummary = useMemo(
    () => computeWordLayout(word, glyphs, settings, 1),
    [word, glyphs, settings]
  );

  const handleUnlock = (isProducer: boolean) => {
    try {
      sessionStorage.setItem(SESSION_UNLOCK_KEY, 'true');
      sessionStorage.setItem(SESSION_PRODUCER_KEY, isProducer ? 'true' : 'false');
    } catch {
      // Ignore storage errors
    }
    setCanUseStudioMode(isProducer);
    if (!isProducer) {
      setIsStudioMode(false);
    }
    setIsUnlocked(true);
  };

  const handleSaveGlyphs = async (entries: GlyphEntry[]) => {
    for (const entry of entries) {
      const timerId = persistTimersRef.current[entry.letter];
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        delete persistTimersRef.current[entry.letter];
      }
    }
    if (entries.length === 1) {
      await saveGlyph(entries[0]);
    } else {
      await saveMultipleGlyphs(entries);
    }
    const nextGlyphs: GlyphMap = { ...glyphsRef.current };
    for (const entry of entries) {
      nextGlyphs[entry.letter] = entry;
    }
    glyphsRef.current = nextGlyphs;
    setGlyphs(nextGlyphs);
    const hasNewOrUncustomized = entries.some(
      (entry) => !entry.guideCustomized && !entry.anchorsCustomized
    );
    if (
      hasNewOrUncustomized &&
      !settings.guideLinesCustomized &&
      Object.keys(nextGlyphs).length > 0
    ) {
      const calibrated = autoCalibrateGuideLines(nextGlyphs);
      setSettings((prev) => ({
        ...prev,
        guideLines: calibrated,
      }));
    }
    setExportError(null);
  };

  const handleRestoreBackup = async (
    entries: GlyphEntry[],
    restoredSettings?: Partial<LayoutSettings> | null
  ) => {
    for (const entry of entries) {
      const timerId = persistTimersRef.current[entry.letter];
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        delete persistTimersRef.current[entry.letter];
      }
    }
    if (entries.length === 1) {
      await saveGlyph(entries[0]);
    } else {
      await saveMultipleGlyphs(entries);
    }
    const nextGlyphs: GlyphMap = { ...glyphsRef.current };
    for (const entry of entries) {
      nextGlyphs[entry.letter] = entry;
    }
    glyphsRef.current = nextGlyphs;
    setGlyphs(nextGlyphs);

    if (restoredSettings) {
      const migrated = applySettingsMigration(restoredSettings);
      if (restoredSettings.guideLines) {
        migrated.guideLinesCustomized = true;
      } else {
        migrated.guideLines = autoCalibrateGuideLines(nextGlyphs);
      }
      setSettings(migrated);
    } else if (Object.keys(nextGlyphs).length > 0) {
      const calibrated = autoCalibrateGuideLines(nextGlyphs);
      setSettings((prev) => ({
        ...prev,
        guideLines: calibrated,
        guideLinesCustomized: false,
      }));
    }

    setExportError(null);
  };

  const handleDeleteGlyph = async (letter: LetterKey) => {
    const timerId = persistTimersRef.current[letter];
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
      delete persistTimersRef.current[letter];
    }
    await deleteGlyph(letter);
    const next = { ...glyphsRef.current };
    delete next[letter];
    glyphsRef.current = next;
    setGlyphs(next);
  };

  const handleClearAll = async () => {
    const timers = persistTimersRef.current;
    for (const key of Object.keys(timers) as LetterKey[]) {
      const timerId = timers[key];
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        delete timers[key];
      }
    }
    await clearAllGlyphs();
    glyphsRef.current = {};
    setGlyphs({});
  };

  const handleLoadSamples = async () => {
    const samples = await generateSampleGlyphs();
    for (const entry of samples) {
      const timerId = persistTimersRef.current[entry.letter];
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        delete persistTimersRef.current[entry.letter];
      }
    }
    await saveMultipleGlyphs(samples);
    const nextGlyphs: GlyphMap = { ...glyphsRef.current };
    for (const entry of samples) {
      nextGlyphs[entry.letter] = entry;
    }
    glyphsRef.current = nextGlyphs;
    setGlyphs(nextGlyphs);
    if (!settings.guideLinesCustomized) {
      const calibrated = autoCalibrateGuideLines(nextGlyphs);
      setSettings((prev) => ({
        ...prev,
        guideLines: calibrated,
      }));
    }
    setExportError(null);
  };

  const handleRequestUploadLetter = (letter: LetterKey) => {
    targetLetterForSingleRef.current = letter;
    singleInputRef.current?.click();
  };

  const handleGuideLinesChange = useCallback(
    (nextGuideLines: NotebookGuideLines) => {
      setSettings((prev) => ({
        ...prev,
        guideLines: nextGuideLines,
        guideLinesCustomized: true,
      }));
    },
    []
  );

  const handleLetterOffsetChange = useCallback(
    (letter: LetterKey, next: CharAdjustment) => {
      const current = glyphsRef.current[letter];
      if (!current) return;

      const updated: GlyphEntry = {
        ...current,
        previewOffsetX: next.offsetX,
        previewOffsetY: next.offsetY,
        updatedAt: Date.now(),
      };
      const nextMap: GlyphMap = { ...glyphsRef.current, [letter]: updated };
      glyphsRef.current = nextMap;
      setGlyphs(nextMap);

      const existingTimer = persistTimersRef.current[letter];
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      persistTimersRef.current[letter] = window.setTimeout(() => {
        delete persistTimersRef.current[letter];
        const latest = glyphsRef.current[letter];
        if (latest) {
          void saveGlyph(latest);
        }
      }, 150);
    },
    []
  );

  const handleResetLetterOffset = useCallback((letter: LetterKey) => {
    const existingTimer = persistTimersRef.current[letter];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      delete persistTimersRef.current[letter];
    }

    const current = glyphsRef.current[letter];
    if (!current) return;

    const updated: GlyphEntry = {
      ...current,
      previewOffsetX: 0,
      previewOffsetY: 0,
      updatedAt: Date.now(),
    };
    const nextMap: GlyphMap = { ...glyphsRef.current, [letter]: updated };
    glyphsRef.current = nextMap;
    setGlyphs(nextMap);
    void saveGlyph(updated);
  }, []);

  const handleResetAllLetterOffsets = useCallback(() => {
    const timers = persistTimersRef.current;
    for (const key of Object.keys(timers) as LetterKey[]) {
      const timerId = timers[key];
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        delete timers[key];
      }
    }

    const currentMap = glyphsRef.current;
    const nextMap: GlyphMap = { ...currentMap };
    const changedEntries: GlyphEntry[] = [];
    const now = Date.now();

    for (const letter of LETTERS) {
      const entry = currentMap[letter];
      if (
        entry &&
        ((entry.previewOffsetX ?? 0) !== 0 || (entry.previewOffsetY ?? 0) !== 0)
      ) {
        const updated: GlyphEntry = {
          ...entry,
          previewOffsetX: 0,
          previewOffsetY: 0,
          updatedAt: now,
        };
        nextMap[letter] = updated;
        changedEntries.push(updated);
      }
    }

    if (changedEntries.length === 0) return;
    glyphsRef.current = nextMap;
    setGlyphs(nextMap);
    void saveMultipleGlyphs(changedEntries);
  }, []);

  const handleExportPdf = async () => {
    setIsExporting(true);
    setExportMessage(null);
    setExportError(null);
    try {
      const savedFileName = await exportWordToPdf(
        word,
        glyphsRef.current,
        settings
      );
      setExportMessage(`Saved "${savedFileName}".`);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Failed to export PDF.'
      );
    } finally {
      setIsExporting(false);
    }
  };

  useEffect(() => {
    if (!hasHydratedState || layoutSummary.glyphCount === 0) {
      return;
    }

    const seq = ++printBuildSeqRef.current;
    const timerId = window.setTimeout(() => {
      void createPrintablePdfBlobUrl(word, glyphs, settings)
        .then((result) => {
          if (printBuildSeqRef.current !== seq) {
            URL.revokeObjectURL(result.blobUrl);
            return;
          }
          trackedBlobUrlsRef.current.add(result.blobUrl);
          setReadyPrintEntry((prev) => {
            if (prev?.result.blobUrl && prev.result.blobUrl !== result.blobUrl) {
              scheduleBlobUrlRevoke(prev.result.blobUrl);
            }
            return { word, glyphs, settings, result };
          });
        })
        .catch(() => {
          // Non-fatal: clicking Print will run on-demand fallback
        });
    }, 280);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [
    hasHydratedState,
    layoutSummary.glyphCount,
    word,
    glyphs,
    settings,
    scheduleBlobUrlRevoke,
  ]);

  const isReadyPrintCurrent =
    readyPrintEntry !== null &&
    readyPrintEntry.word === word &&
    readyPrintEntry.glyphs === glyphs &&
    readyPrintEntry.settings === settings;
  const readyPrintPdfUrl = isReadyPrintCurrent
    ? readyPrintEntry.result.blobUrl
    : null;

  const handlePrintOpened = useCallback(() => {
    if (!readyPrintEntry) return;
    const { pageCount, capitalHeightInches, blobUrl } = readyPrintEntry.result;
    setExportError(null);
    setReadyPrintLinkUrl(blobUrl);
    setExportMessage(
      `Opened print-ready PDF (${pageCount} ${
        pageCount === 1 ? 'Page' : 'Pages'
      } · ${capitalHeightInches.toFixed(1)} in). Print at 100% Actual Size.`
    );
  }, [readyPrintEntry]);

  const handlePrint = async () => {
    if (isPrinting || isExporting) return;
    setIsPrinting(true);
    setExportMessage(null);
    setReadyPrintLinkUrl(null);
    setExportError(null);
    try {
      const result = await createPrintablePdfBlobUrl(
        word,
        glyphsRef.current,
        settings
      );
      trackedBlobUrlsRef.current.add(result.blobUrl);
      setReadyPrintEntry((prev) => {
        if (prev?.result.blobUrl && prev.result.blobUrl !== result.blobUrl) {
          scheduleBlobUrlRevoke(prev.result.blobUrl);
        }
        return {
          word,
          glyphs: glyphsRef.current,
          settings,
          result,
        };
      });

      const link = document.createElement('a');
      link.href = result.blobUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      setReadyPrintLinkUrl(result.blobUrl);
      setExportMessage(
        `Print-ready PDF (${result.pageCount} ${
          result.pageCount === 1 ? 'Page' : 'Pages'
        } · ${result.capitalHeightInches.toFixed(1)} in) ready — print at 100% Actual Size.`
      );
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Failed to prepare print PDF.'
      );
    } finally {
      setIsPrinting(false);
    }
  };

  if (!isUnlocked) {
    return <PassphraseGate onUnlock={handleUnlock} />;
  }

  const hasGlyphs = Object.keys(glyphs).length > 0;
  const activeStudioMode = canUseStudioMode && isStudioMode;

  return (
    <div className="min-h-screen bg-[#F6F7F9] text-slate-900 flex flex-col">
      {/* 3-Zone Top Bar */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30 print:hidden">
        <div className="max-w-[1280px] mx-auto px-3.5 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-8">
          <a
            href="#composer"
            className="text-[15px] sm:text-lg font-bold tracking-[0.01em] [word-spacing:0.1em] text-slate-900 whitespace-nowrap min-w-0 truncate"
          >
            Art4name Wire Connect Studio
          </a>

          <nav
            aria-label="Page navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600"
          >
            {activeStudioMode && (
              <a
                href="#library"
                className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
              >
                Letter Library
              </a>
            )}
            <a
              href="#guide"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              How It Works
            </a>
          </nav>

          {canUseStudioMode && (
            <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setIsStudioMode((prev) => !prev)}
                aria-pressed={activeStudioMode}
                className={`px-2.5 sm:px-3 py-2 text-xs font-medium rounded-lg border inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeStudioMode
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900'
                }`}
                title="Toggle Studio Mode to manage letter PNGs, guide lines, and JSON backups"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">
                  {activeStudioMode ? 'Exit Studio' : 'Studio Mode'}
                </span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1280px] mx-auto px-2.5 sm:px-6 py-3.5 sm:py-6 space-y-4 sm:space-y-6 print:p-0 print:max-w-none">
        {/* Studio Mode Only: Top Backup & Auto-Save Status Bar */}
        {activeStudioMode && (
          <div className="print:hidden">
            <BackupBanner
              glyphs={glyphs}
              settings={settings}
              isLoading={isLoadingGlyphs}
              onRestoreBackup={handleRestoreBackup}
            />
          </div>
        )}

        {/* Friendly empty-state prompt when no font is loaded yet */}
        {!activeStudioMode && !isLoadingGlyphs && !hasGlyphs && (
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-4 flex flex-wrap items-center justify-between gap-4 print:hidden">
            <div>
              <p className="text-sm font-semibold text-slate-900">
                No letter set is loaded in this browser yet
              </p>
              {canUseStudioMode && (
                <p className="text-xs text-slate-500 mt-0.5">
                  Open Studio Mode to import your saved JSON font backup or register letter images.
                </p>
              )}
            </div>
            {canUseStudioMode && (
              <button
                type="button"
                onClick={() => setIsStudioMode(true)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                Open Studio Mode
              </button>
            )}
          </div>
        )}

        <WordComposerPreview
          word={word}
          onWordChange={(val) => {
            setWord(val);
            if (exportMessage) setExportMessage(null);
            if (readyPrintLinkUrl) setReadyPrintLinkUrl(null);
            if (exportError) setExportError(null);
          }}
          glyphs={glyphs}
          settings={settings}
          onSettingsChange={(next) => {
            setSettings(next);
            if (readyPrintLinkUrl) setReadyPrintLinkUrl(null);
          }}
          onLetterOffsetChange={handleLetterOffsetChange}
          onResetLetterOffset={handleResetLetterOffset}
          onResetAllLetterOffsets={handleResetAllLetterOffsets}
          onRequestUploadLetter={handleRequestUploadLetter}
          onExportPdf={handleExportPdf}
          onPrint={handlePrint}
          onPrintOpened={handlePrintOpened}
          printPdfUrl={readyPrintPdfUrl}
          readyPrintLinkUrl={readyPrintLinkUrl}
          isExporting={isExporting}
          isPrinting={isPrinting}
          exportMessage={exportMessage}
          exportError={exportError}
          isStudioMode={activeStudioMode}
        />

        {activeStudioMode && (
          <div className="print:hidden">
            {isLoadingGlyphs ? (
              <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                <div className="h-5 w-48 bg-slate-100 rounded animate-pulse" />
                <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-9 lg:grid-cols-[repeat(13,minmax(0,1fr))] gap-2.5">
                  {LETTERS.slice(0, 26).map((l) => (
                    <div
                      key={l}
                      className="aspect-square bg-slate-100 rounded-lg animate-pulse"
                    />
                  ))}
                </div>
              </div>
            ) : (
              <GlyphLibrary
                glyphs={glyphs}
                activeLetters={activeLetters}
                guideLines={settings.guideLines}
                onGuideLinesChange={handleGuideLinesChange}
                singleInputRef={singleInputRef}
                targetLetterForSingleRef={targetLetterForSingleRef}
                onSaveGlyphs={handleSaveGlyphs}
                onDeleteGlyph={handleDeleteGlyph}
                onClearAll={handleClearAll}
                onLoadSamples={handleLoadSamples}
              />
            )}
          </div>
        )}

        {/* Concise Usage Guide */}
        <section
          id="guide"
          aria-labelledby="guide-heading"
          className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 print:hidden"
        >
          <h2
            id="guide-heading"
            className="text-base font-semibold text-slate-900 mb-4"
          >
            How It Works
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 text-sm">
            <div>
              <p className="font-semibold text-slate-900 mb-1">
                01. Enter Your Word or Name
              </p>
              <p className="text-slate-600 leading-relaxed">
                Type your word or name in the input field above. (Note: Uppercase letters do not connect to each other—please use lowercase letters to connect words, e.g., &quot;Art&quot; instead of &quot;ART&quot;.)
              </p>
            </div>
            <div>
              <p className="font-semibold text-slate-900 mb-1">
                02. Adjust the Size
              </p>
              <p className="text-slate-600 leading-relaxed">
                The default capital height is set to 5.0 in, and you can freely adjust the size using the Capital Height slider below. (Note: The smallest size, 2.5 in, is too small for i-cord—please use it for bare aluminum wire designs only.)
              </p>
            </div>
            <div>
              <p className="font-semibold text-slate-900 mb-1">
                03. Print or Save PDF
              </p>
              <p className="text-slate-600 leading-relaxed">
                Click Print to print directly at 100% actual size, or Save PDF to save your pattern for later.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white print:hidden">
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
          <span>Art4name Wire Connect Studio</span>
          {canUseStudioMode && (
            <div className="flex items-center gap-4 md:hidden">
              <button
                type="button"
                onClick={() => setIsStudioMode((prev) => !prev)}
                className="text-slate-600 hover:text-slate-900 underline cursor-pointer"
              >
                {activeStudioMode ? 'Exit Studio Mode' : 'Studio Mode'}
              </button>
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}
