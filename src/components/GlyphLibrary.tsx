import React, { useMemo, useRef, useState } from 'react';
import {
  Baseline,
  Sparkles,
  Trash2,
  Upload,
  X,
  Check,
  AlertCircle,
  Crosshair,
} from 'lucide-react';
import {
  AnchorPoint,
  DEFAULT_GLYPH_BASELINE_Y,
  GlyphEntry,
  GlyphMap,
  LETTERS,
  LOWER_LETTERS,
  LetterKey,
  NotebookGuideLines,
  UPPER_LETTERS,
} from '../types/glyph';
import {
  createFallbackMetrics,
  deriveDefaultGuidePlacement,
  detectLetterFromFilename,
  isPngFile,
  ParsedPngFile,
  readPngFile,
} from '../utils/imageProcessing';
import { GlyphAnchorEditor } from './GlyphAnchorEditor';
import { GuideLinesAdjuster } from './GuideLinesAdjuster';

interface UnassignedFileItem {
  id: string;
  parsed: ParsedPngFile;
}

type CaseFilter = 'all' | 'upper' | 'lower';

interface GlyphLibraryProps {
  glyphs: GlyphMap;
  activeLetters: Set<LetterKey>;
  guideLines: NotebookGuideLines;
  onGuideLinesChange: (next: NotebookGuideLines) => void;
  singleInputRef: React.RefObject<HTMLInputElement | null>;
  targetLetterForSingleRef: React.MutableRefObject<LetterKey | null>;
  onSaveGlyphs: (entries: GlyphEntry[]) => Promise<void>;
  onDeleteGlyph: (letter: LetterKey) => Promise<void>;
  onClearAll: () => Promise<void>;
  onLoadSamples: () => Promise<void>;
}

const UPPER_SET = new Set<LetterKey>(UPPER_LETTERS);

export const GlyphLibrary: React.FC<GlyphLibraryProps> = ({
  glyphs,
  activeLetters,
  guideLines,
  onGuideLinesChange,
  singleInputRef,
  targetLetterForSingleRef,
  onSaveGlyphs,
  onDeleteGlyph,
  onClearAll,
  onLoadSamples,
}) => {
  const bulkInputRef = useRef<HTMLInputElement>(null);
  const [caseFilter, setCaseFilter] = useState<CaseFilter>('all');
  const [editingLetter, setEditingLetter] = useState<LetterKey | null>(null);
  const [showGuideAdjuster, setShowGuideAdjuster] = useState(false);
  const [isDraggingBulk, setIsDraggingBulk] = useState(false);
  const [dragOverLetter, setDragOverLetter] = useState<LetterKey | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [unassignedQueue, setUnassignedQueue] = useState<UnassignedFileItem[]>([]);

  const upperCount = UPPER_LETTERS.filter((l) => Boolean(glyphs[l])).length;
  const lowerCount = LOWER_LETTERS.filter((l) => Boolean(glyphs[l])).length;
  const registeredCount = upperCount + lowerCount;
  const customizedCount = LETTERS.filter(
    (l) => Boolean(glyphs[l]?.anchorsCustomized)
  ).length;

  const registeredOrderedLetters = useMemo(
    () => LETTERS.filter((l) => Boolean(glyphs[l])),
    [glyphs]
  );

  const maxRegisteredHeight = useMemo(() => {
    let maxH = 0;
    for (const l of LETTERS) {
      const g = glyphs[l];
      if (g && g.height > maxH) {
        maxH = g.height;
      }
    }
    return maxH > 0 ? maxH : 200;
  }, [glyphs]);

  const editingEntry = editingLetter ? glyphs[editingLetter] ?? null : null;
  const editingPos = editingEntry
    ? registeredOrderedLetters.indexOf(editingEntry.letter)
    : -1;

  const handleBulkFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;

    const files = Array.from(fileList);
    const matchedEntries: GlyphEntry[] = [];
    const unmatched: UnassignedFileItem[] = [];
    const errors: string[] = [];

    for (const file of files) {
      if (!isPngFile(file)) {
        errors.push(`${file.name} (PNG only)`);
        continue;
      }

      try {
        const parsed = await readPngFile(file);
        const letter = detectLetterFromFilename(file.name);
        if (letter) {
          const existing = glyphs[letter];
          const guideDefaults = deriveDefaultGuidePlacement(
            letter,
            parsed.metrics
          );
          matchedEntries.push({
            letter,
            dataUrl: parsed.dataUrl,
            width: parsed.width,
            height: parsed.height,
            fileName: parsed.fileName,
            updatedAt: Date.now(),
            metrics: parsed.metrics,
            entryPoint: existing?.anchorsCustomized
              ? existing.entryPoint
              : parsed.entryPoint,
            exitPoint: existing?.anchorsCustomized
              ? existing.exitPoint
              : parsed.exitPoint,
            anchorsCustomized: existing?.anchorsCustomized ?? false,
            baselineY: existing?.guideCustomized
              ? existing.baselineY
              : guideDefaults.baselineY,
            notebookScale: existing?.guideCustomized
              ? existing.notebookScale
              : guideDefaults.notebookScale,
            guideOffsetX: existing?.guideCustomized
              ? existing.guideOffsetX
              : guideDefaults.guideOffsetX,
            guideCustomized: existing?.guideCustomized ?? false,
            previewOffsetX: existing?.previewOffsetX ?? 0,
            previewOffsetY: existing?.previewOffsetY ?? 0,
          });
        } else {
          unmatched.push({
            id: `${file.name}-${Date.now()}-${Math.random()}`,
            parsed,
          });
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : file.name);
      }
    }

    if (matchedEntries.length > 0) {
      await onSaveGlyphs(matchedEntries);
    }

    if (unmatched.length > 0) {
      setUnassignedQueue((prev) => [...prev, ...unmatched]);
    }

    if (errors.length > 0) {
      setNotice({
        type: 'error',
        text: `Some files could not be loaded: ${errors.join(', ')}`,
      });
    } else if (matchedEntries.length > 0) {
      setNotice({
        type: 'success',
        text: `Registered ${matchedEntries.length} PNG image(s) automatically.`,
      });
    } else if (unmatched.length > 0) {
      setNotice({
        type: 'error',
        text: `Some files could not be auto-matched from their filenames. Please assign each image to A–Z or a–z below.`,
      });
    }
  };

  const handleSingleFileSelected = async (file: File, letter: LetterKey) => {
    try {
      const parsed = await readPngFile(file);
      const existing = glyphs[letter];
      const guideDefaults = deriveDefaultGuidePlacement(letter, parsed.metrics);
      await onSaveGlyphs([
        {
          letter,
          dataUrl: parsed.dataUrl,
          width: parsed.width,
          height: parsed.height,
          fileName: parsed.fileName,
          updatedAt: Date.now(),
          metrics: parsed.metrics,
          entryPoint: existing?.anchorsCustomized
            ? existing.entryPoint
            : parsed.entryPoint,
          exitPoint: existing?.anchorsCustomized
            ? existing.exitPoint
            : parsed.exitPoint,
          anchorsCustomized: existing?.anchorsCustomized ?? false,
          baselineY: existing?.guideCustomized
            ? existing.baselineY
            : guideDefaults.baselineY,
          notebookScale: existing?.guideCustomized
            ? existing.notebookScale
            : guideDefaults.notebookScale,
          guideOffsetX: existing?.guideCustomized
            ? existing.guideOffsetX
            : guideDefaults.guideOffsetX,
          guideCustomized: existing?.guideCustomized ?? false,
          previewOffsetX: existing?.previewOffsetX ?? 0,
          previewOffsetY: existing?.previewOffsetY ?? 0,
        },
      ]);
      setEditingLetter(letter);
      setNotice({
        type: 'success',
        text: `Registered ${file.name} for "${letter}".`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to load the PNG file.',
      });
    }
  };

  const triggerLetterPicker = (letter: LetterKey) => {
    targetLetterForSingleRef.current = letter;
    singleInputRef.current?.click();
  };

  const assignQueuedItem = async (itemId: string, letter: LetterKey) => {
    const target = unassignedQueue.find((q) => q.id === itemId);
    if (!target) return;

    const guideDefaults = deriveDefaultGuidePlacement(
      letter,
      target.parsed.metrics
    );

    await onSaveGlyphs([
      {
        letter,
        dataUrl: target.parsed.dataUrl,
        width: target.parsed.width,
        height: target.parsed.height,
        fileName: target.parsed.fileName,
        updatedAt: Date.now(),
        metrics: target.parsed.metrics,
        entryPoint: target.parsed.entryPoint,
        exitPoint: target.parsed.exitPoint,
        anchorsCustomized: false,
        baselineY: guideDefaults.baselineY,
        notebookScale: guideDefaults.notebookScale,
        guideOffsetX: guideDefaults.guideOffsetX,
        guideCustomized: false,
        previewOffsetX: 0,
        previewOffsetY: 0,
      },
    ]);
    setUnassignedQueue((prev) => prev.filter((q) => q.id !== itemId));
    setEditingLetter(letter);
    setNotice({
      type: 'success',
      text: `Registered ${target.parsed.fileName} for "${letter}".`,
    });
  };

  const handleUpdateAnchors = (
    letter: LetterKey,
    entryPoint: AnchorPoint,
    exitPoint: AnchorPoint,
    customized: boolean
  ) => {
    const current = glyphs[letter];
    if (!current) return;
    void onSaveGlyphs([
      {
        ...current,
        entryPoint,
        exitPoint,
        anchorsCustomized: customized,
        updatedAt: Date.now(),
      },
    ]);
  };

  const handleUpdateGuidePlacement = (
    letter: LetterKey,
    baselineY: number,
    notebookScale: number,
    guideOffsetX: number,
    customized: boolean
  ) => {
    const current = glyphs[letter];
    if (!current) return;
    void onSaveGlyphs([
      {
        ...current,
        baselineY,
        notebookScale,
        guideOffsetX,
        guideCustomized: customized,
        updatedAt: Date.now(),
      },
    ]);
  };

  const renderLetterGrid = (
    letters: readonly LetterKey[],
    title: string,
    count: number
  ) => (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
        <span className="text-xs font-mono-num text-slate-500">
          {count} / 26 letters
        </span>
      </div>

      <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-9 lg:grid-cols-[repeat(13,minmax(0,1fr))] gap-2.5">
        {letters.map((letter) => {
          const entry = glyphs[letter];
          const isActiveInWord = activeLetters.has(letter);
          const isEditing = editingLetter === letter;
          const isDragTarget = dragOverLetter === letter;

          return (
            <div
              key={letter}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverLetter(letter);
              }}
              onDragLeave={() => setDragOverLetter(null)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverLetter(null);
                const file = e.dataTransfer.files?.[0];
                if (file) {
                  void handleSingleFileSelected(file, letter);
                }
              }}
              className={`group relative rounded-lg border transition-colors ${
                isDragTarget
                  ? 'border-blue-600 bg-blue-50'
                  : isEditing
                  ? 'border-blue-700 ring-2 ring-blue-600/25 bg-white'
                  : isActiveInWord && entry
                  ? 'border-blue-600 bg-white'
                  : isActiveInWord && !entry
                  ? 'border-amber-400 bg-amber-50/40'
                  : entry
                  ? 'border-slate-200 bg-white hover:border-slate-300'
                  : 'border-slate-200 bg-slate-50/70 hover:border-slate-300'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  if (entry) {
                    setEditingLetter(isEditing ? null : letter);
                  } else {
                    triggerLetterPicker(letter);
                  }
                }}
                aria-label={
                  entry
                    ? `Configure guides and anchors for ${letter}`
                    : `Upload PNG image for ${letter}`
                }
                className="w-full p-2 flex flex-col items-center gap-1.5 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-lg"
              >
                <div className="w-full flex items-center justify-between">
                  <span
                    className={`text-xs font-mono-num font-semibold ${
                      isEditing || (isActiveInWord && entry)
                        ? 'text-blue-700'
                        : isActiveInWord && !entry
                        ? 'text-amber-700'
                        : 'text-slate-600'
                    }`}
                  >
                    {letter}
                  </span>
                  {entry?.anchorsCustomized && (
                    <Crosshair
                      className="w-3 h-3 text-emerald-600"
                      aria-label="Custom anchors set"
                    />
                  )}
                </div>

                <div
                  className={`relative w-full aspect-square rounded flex items-center justify-center overflow-hidden ${
                    entry
                      ? 'bg-checkerboard'
                      : 'border border-dashed border-slate-200 bg-white/70'
                  }`}
                >
                  {entry ? (
                    (() => {
                      const m = entry.metrics ?? createFallbackMetrics();
                      const commonTileScale = 0.78 / maxRegisteredHeight;
                      const rawW = entry.width > 0 ? entry.width : 200;
                      const rawH = entry.height > 0 ? entry.height : 200;
                      const tileHeightPct = rawH * commonTileScale * 100;
                      const tileWidthPct = rawW * commonTileScale * 100;
                      const baselineRatio =
                        entry.guideCustomized && typeof entry.baselineY === 'number'
                          ? entry.baselineY
                          : deriveDefaultGuidePlacement(letter, m).baselineY;
                      const tileTop =
                        DEFAULT_GLYPH_BASELINE_Y -
                        baselineRatio * (rawH * commonTileScale) +
                        (entry.previewOffsetY ?? 0) / 100;
                      const tileLeftPct =
                        (100 - tileWidthPct) / 2 + (entry.guideOffsetX ?? 0) * 100;

                      return (
                        <>
                          {/* Mini notebook guides: exact midpoint always shown; connection line only during adjustment */}
                          <div
                            aria-hidden="true"
                            style={{ top: `${guideLines.topLineY * 100}%` }}
                            className="absolute left-0 right-0 border-t border-slate-400/55 pointer-events-none z-10"
                          />
                          <div
                            aria-hidden="true"
                            style={{
                              top: `${((guideLines.topLineY + guideLines.baselineY) / 2) * 100}%`,
                            }}
                            className="absolute left-0 right-0 h-px bg-[repeating-linear-gradient(to_right,rgba(100,116,139,0.4)_0_2px,transparent_2px_6px)] pointer-events-none z-10"
                          />
                          {(showGuideAdjuster || Boolean(editingLetter)) && (
                            <div
                              aria-hidden="true"
                              style={{ top: `${guideLines.secondMidLineY * 100}%` }}
                              className="absolute left-0 right-0 h-px bg-[repeating-linear-gradient(to_right,rgba(37,99,235,0.55)_0_2px,transparent_2px_6px)] pointer-events-none z-10"
                            />
                          )}
                          <div
                            aria-hidden="true"
                            style={{ top: `${guideLines.baselineY * 100}%` }}
                            className="absolute left-0 right-0 border-t border-red-500/70 pointer-events-none z-10"
                          />

                          <img
                            src={entry.dataUrl}
                            alt={letter}
                            referrerPolicy="no-referrer"
                            style={{
                              left: `${tileLeftPct}%`,
                              top: `${tileTop * 100}%`,
                              width: `${tileWidthPct}%`,
                              height: `${tileHeightPct}%`,
                            }}
                            className="absolute block max-w-none object-fill pointer-events-none"
                          />
                        </>
                      );
                    })()
                  ) : (
                    <Upload
                      className="w-4 h-4 text-slate-300 group-hover:text-slate-500 transition-colors"
                      aria-hidden="true"
                    />
                  )}
                </div>
              </button>

              {entry && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (editingLetter === letter) {
                      setEditingLetter(null);
                    }
                    void onDeleteGlyph(letter);
                  }}
                  aria-label={`Delete ${letter}`}
                  title={`Delete ${letter}`}
                  className="absolute top-1.5 right-1.5 w-5 h-5 rounded bg-white/90 border border-slate-200 text-slate-400 hover:text-red-600 hover:border-red-200 flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <section
      id="library"
      aria-labelledby="library-heading"
      className="bg-white border border-slate-200 rounded-xl p-6 space-y-6"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2
            id="library-heading"
            className="text-base font-semibold text-slate-900"
          >
            Letter Library & Connection Settings (A–Z, a–z)
          </h2>
          <p className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-2">
            <span className="font-mono-num">
              Registered {registeredCount} / 52
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">Custom anchors {customizedCount}</span>
            <span aria-hidden="true">·</span>
            <span>Click a registered tile to adjust guides or anchors</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg">
            {(
              [
                { value: 'all', label: 'All' },
                { value: 'upper', label: 'Uppercase A–Z' },
                { value: 'lower', label: 'Lowercase a–z' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.value}
                type="button"
                onClick={() => setCaseFilter(tab.value)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  caseFilter === tab.value
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowGuideAdjuster((prev) => !prev)}
            aria-pressed={showGuideAdjuster}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg border inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
              showGuideAdjuster
                ? 'bg-red-700 text-white border-red-700'
                : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'
            }`}
          >
            <Baseline className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Adjust Guides</span>
          </button>

          <button
            type="button"
            onClick={async () => {
              await onLoadSamples();
              setNotice({
                type: 'success',
                text: 'Loaded sample PNG images for all 52 letters (A–Z, a–z).',
              });
            }}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
            <span>Load Samples</span>
          </button>

          {registeredCount > 0 && !confirmClear && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="px-3.5 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:border-red-300 hover:text-red-700 rounded-lg inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Delete All</span>
            </button>
          )}

          {confirmClear && (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  setEditingLetter(null);
                  await onClearAll();
                  setConfirmClear(false);
                  setNotice({
                    type: 'success',
                    text: 'Deleted all registered letter images.',
                  });
                }}
                className="px-3 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                Confirm Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-3 py-2 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 3-line Guide Position & Spacing Adjuster */}
      {showGuideAdjuster && (
        <GuideLinesAdjuster
          guideLines={guideLines}
          glyphs={glyphs}
          onChange={onGuideLinesChange}
          onClose={() => setShowGuideAdjuster(false)}
        />
      )}

      {/* Interactive 3-line Guide & Entry/Exit Editor for Selected Letter */}
      {editingEntry && (
        <GlyphAnchorEditor
          entry={editingEntry}
          guideLines={guideLines}
          hasPrev={editingPos > 0}
          hasNext={
            editingPos >= 0 && editingPos < registeredOrderedLetters.length - 1
          }
          onSelectPrev={() => {
            if (editingPos > 0) {
              setEditingLetter(registeredOrderedLetters[editingPos - 1]);
            }
          }}
          onSelectNext={() => {
            if (
              editingPos >= 0 &&
              editingPos < registeredOrderedLetters.length - 1
            ) {
              setEditingLetter(registeredOrderedLetters[editingPos + 1]);
            }
          }}
          onUpdateAnchors={handleUpdateAnchors}
          onUpdateGuidePlacement={handleUpdateGuidePlacement}
          onGuideLinesChange={onGuideLinesChange}
          onReplacePng={triggerLetterPicker}
          onClose={() => setEditingLetter(null)}
        />
      )}

      {/* Bulk Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingBulk(true);
        }}
        onDragLeave={() => setIsDraggingBulk(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingBulk(false);
          void handleBulkFiles(e.dataTransfer.files);
        }}
        className={`rounded-lg border-2 border-dashed p-5 transition-colors flex flex-col sm:flex-row items-center justify-between gap-4 ${
          isDraggingBulk
            ? 'border-blue-600 bg-blue-50/70'
            : 'border-slate-300 bg-slate-50/60 hover:border-slate-400'
        }`}
      >
        <div className="flex items-center gap-3.5 text-center sm:text-left">
          <div className="w-10 h-10 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-slate-600 shrink-0 hidden sm:flex">
            <Upload className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <p className="text-sm font-medium text-slate-800">
              Drop A–Z / a–z PNG images here
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Filenames like A.png, a.png, upper_A.png, or lower_a.png are auto-assigned
            </p>
          </div>
        </div>

        <input
          ref={bulkInputRef}
          type="file"
          accept="image/png,.png"
          multiple
          className="hidden"
          onChange={(e) => {
            void handleBulkFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <button
          type="button"
          onClick={() => bulkInputRef.current?.click()}
          className="px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Select PNG Files
        </button>
      </div>

      {/* Hidden single-letter file input */}
      <input
        ref={singleInputRef}
        type="file"
        accept="image/png,.png"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const target = targetLetterForSingleRef.current;
          if (file && target) {
            void handleSingleFileSelected(file, target);
          }
          e.target.value = '';
        }}
      />

      {/* Feedback notice */}
      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 text-xs px-3.5 py-2.5 rounded-lg border ${
            notice.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Close notification"
            className="text-current opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Unassigned files manual mapping */}
      {unassignedQueue.length > 0 && (
        <div className="border border-amber-200 bg-amber-50/70 rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-amber-900">
              Select the target letter for unmatched files ({unassignedQueue.length})
            </p>
            <button
              type="button"
              onClick={() => setUnassignedQueue([])}
              className="text-xs text-amber-800 hover:underline cursor-pointer"
            >
              Dismiss All
            </button>
          </div>

          <div className="space-y-2.5">
            {unassignedQueue.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-2.5 bg-white border border-amber-200 rounded-lg p-3"
              >
                <div className="flex items-center gap-2.5">
                  <img
                    src={item.parsed.dataUrl}
                    alt={item.parsed.fileName}
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 object-contain bg-checkerboard rounded border border-slate-200"
                  />
                  <span className="text-xs font-medium text-slate-700 truncate">
                    {item.parsed.fileName}
                  </span>
                </div>
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[11px] font-medium text-slate-500 w-10">
                      Upper
                    </span>
                    {UPPER_LETTERS.map((letter) => (
                      <button
                        key={letter}
                        type="button"
                        onClick={() => void assignQueuedItem(item.id, letter)}
                        className="w-6 h-6 text-[11px] font-mono-num font-semibold rounded border border-slate-200 hover:border-blue-600 hover:bg-blue-50 hover:text-blue-700 text-slate-700 transition-colors cursor-pointer"
                      >
                        {letter}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[11px] font-medium text-slate-500 w-10">
                      Lower
                    </span>
                    {LOWER_LETTERS.map((letter) => (
                      <button
                        key={letter}
                        type="button"
                        onClick={() => void assignQueuedItem(item.id, letter)}
                        className="w-6 h-6 text-[11px] font-mono-num font-semibold rounded border border-slate-200 hover:border-blue-600 hover:bg-blue-50 hover:text-blue-700 text-slate-700 transition-colors cursor-pointer"
                      >
                        {letter}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Uppercase & Lowercase Grids */}
      <div className="space-y-6">
        {(caseFilter === 'all' || caseFilter === 'upper') &&
          renderLetterGrid(UPPER_LETTERS, 'Uppercase (A–Z)', upperCount)}

        {(caseFilter === 'all' || caseFilter === 'lower') &&
          renderLetterGrid(LOWER_LETTERS, 'Lowercase (a–z)', lowerCount)}
      </div>
    </section>
  );
};
