import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Move,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import {
  AnchorPoint,
  DEFAULT_GLYPH_BASELINE_Y,
  DEFAULT_GLYPH_SCALE,
  DESCENDER_ROUND_LOWER_LETTERS,
  GlyphEntry,
  LetterKey,
  NotebookGuideLines,
  TALL_LOWER_LETTERS,
  UPPER_LETTERS,
} from '../types/glyph';
import {
  computeQuarteredGuideLines,
  createFallbackMetrics,
  deriveDefaultAnchors,
  deriveDefaultGuidePlacement,
} from '../utils/imageProcessing';

type ActiveEditorMode = 'position' | 'entry' | 'exit';
type PinType = 'entry' | 'exit';
type GuideLineKey = 'topLineY' | 'secondMidLineY' | 'baselineY';

interface GlyphAnchorEditorProps {
  entry: GlyphEntry;
  guideLines: NotebookGuideLines;
  hasPrev: boolean;
  hasNext: boolean;
  onSelectPrev: () => void;
  onSelectNext: () => void;
  onUpdateAnchors: (
    letter: LetterKey,
    entryPoint: AnchorPoint,
    exitPoint: AnchorPoint,
    customized: boolean
  ) => void;
  onUpdateGuidePlacement: (
    letter: LetterKey,
    baselineY: number,
    notebookScale: number,
    guideOffsetX: number,
    customized: boolean
  ) => void;
  onGuideLinesChange: (next: NotebookGuideLines) => void;
  onReplacePng: (letter: LetterKey) => void;
  onClose: () => void;
}

const UPPER_SET = new Set<LetterKey>(UPPER_LETTERS);
const NOTEBOOK_ASPECT_W = 360;
const NOTEBOOK_ASPECT_H = 260;

function clamp01(val: number): number {
  return Math.min(1, Math.max(0, val));
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function round4(val: number): number {
  return Math.round(val * 10000) / 10000;
}

function getGuideHintForLetter(letter: LetterKey): string {
  if (UPPER_SET.has(letter) || TALL_LOWER_LETTERS.has(letter)) {
    return `"${letter}" guide: check alignment with the Top Line and Bottom Red Line.`;
  }
  if (DESCENDER_ROUND_LOWER_LETTERS.has(letter)) {
    return `"${letter}" guide: align the round body between the Center Line and Red Line.`;
  }
  if (letter === 'i') {
    return `"i" guide: check the stem base and dot height against the Center Line and Red Line.`;
  }
  if (letter === 'j') {
    return `"j" guide: check the body height against the Center Line and Red Line.`;
  }
  return `"${letter}" guide: check the top and bottom alignment against the Center Line and Red Line.`;
}

export const GlyphAnchorEditor: React.FC<GlyphAnchorEditorProps> = ({
  entry,
  guideLines,
  hasPrev,
  hasNext,
  onSelectPrev,
  onSelectNext,
  onUpdateAnchors,
  onUpdateGuidePlacement,
  onGuideLinesChange,
  onReplacePng,
  onClose,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const glyphBoxRef = useRef<HTMLDivElement>(null);
  const [activeMode, setActiveMode] = useState<ActiveEditorMode>('position');
  const [draggingPin, setDraggingPin] = useState<PinType | null>(null);
  const [draggingLine, setDraggingLine] = useState<GuideLineKey | null>(null);
  const [glyphDrag, setGlyphDrag] = useState<{
    startClientX: number;
    startClientY: number;
    initialBaselineY: number;
    initialGuideOffsetX: number;
  } | null>(null);

  const metrics = entry.metrics ?? createFallbackMetrics();
  const defaultAnchors = deriveDefaultAnchors(metrics);
  const entryPoint =
    entry.anchorsCustomized && entry.entryPoint
      ? entry.entryPoint
      : defaultAnchors.entryPoint;
  const exitPoint =
    entry.anchorsCustomized && entry.exitPoint
      ? entry.exitPoint
      : defaultAnchors.exitPoint;

  const guideDefaults = deriveDefaultGuidePlacement(entry.letter, metrics);
  const baselineY =
    entry.guideCustomized && typeof entry.baselineY === 'number'
      ? entry.baselineY
      : guideDefaults.baselineY;
  const notebookScale =
    entry.guideCustomized && typeof entry.notebookScale === 'number'
      ? entry.notebookScale
      : guideDefaults.notebookScale;
  const guideOffsetX =
    entry.guideCustomized && typeof entry.guideOffsetX === 'number'
      ? entry.guideOffsetX
      : guideDefaults.guideOffsetX;

  const aspect =
    entry.width > 0 && entry.height > 0 ? entry.width / entry.height : 1;
  const boxHeightPct = notebookScale * 100;
  const boxWidthPct =
    (NOTEBOOK_ASPECT_H / NOTEBOOK_ASPECT_W) * boxHeightPct * aspect;
  const boxTopPct =
    (guideLines.baselineY - baselineY * notebookScale) * 100;
  const boxLeftPct = (100 - boxWidthPct) / 2 + guideOffsetX * 100;

  // Handle pin dragging
  useEffect(() => {
    if (!draggingPin) return;
    const handlePointerMove = (e: PointerEvent) => {
      const rect = glyphBoxRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const nx = round4(clamp01((e.clientX - rect.left) / rect.width));
      const ny = round4(clamp01((e.clientY - rect.top) / rect.height));
      if (draggingPin === 'entry') {
        onUpdateAnchors(entry.letter, { x: nx, y: ny }, exitPoint, true);
      } else {
        onUpdateAnchors(entry.letter, entryPoint, { x: nx, y: ny }, true);
      }
    };
    const handlePointerUp = () => setDraggingPin(null);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [draggingPin, entry.letter, entryPoint, exitPoint, onUpdateAnchors]);

  // Handle guide line dragging (moving topLineY or baselineY preserves equal 4-zone quartering across all 5 lines)
  useEffect(() => {
    if (!draggingLine) return;
    const handlePointerMove = (e: PointerEvent) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect || rect.height <= 0) return;
      const ratio = Math.round(clamp01((e.clientY - rect.top) / rect.height) * 200) / 200;

      if (draggingLine === 'topLineY') {
        const nextTop = clamp(ratio, 0.02, guideLines.baselineY - 0.12);
        onGuideLinesChange(
          computeQuarteredGuideLines(
            nextTop,
            guideLines.baselineY,
            guideLines.lowercaseBottomLineY
          )
        );
        return;
      }

      if (draggingLine === 'baselineY') {
        const nextBase = clamp(ratio, guideLines.topLineY + 0.12, 0.96);
        onGuideLinesChange(
          computeQuarteredGuideLines(
            guideLines.topLineY,
            nextBase,
            guideLines.lowercaseBottomLineY
          )
        );
        return;
      }

      const nextSecond = clamp(
        ratio,
        guideLines.topLineY + 0.05,
        guideLines.baselineY - 0.05
      );
      onGuideLinesChange({
        topLineY: guideLines.topLineY,
        firstMidLineY: Math.round(((guideLines.topLineY + nextSecond) / 2) * 10000) / 10000,
        secondMidLineY: nextSecond,
        thirdMidLineY: Math.round(((nextSecond + guideLines.baselineY) / 2) * 10000) / 10000,
        baselineY: guideLines.baselineY,
        lowercaseBottomLineY: guideLines.lowercaseBottomLineY,
      });
    };
    const handlePointerUp = () => setDraggingLine(null);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [draggingLine, guideLines, onGuideLinesChange]);

  // Handle glyph drag inside notebook box
  useEffect(() => {
    if (!glyphDrag) return;
    const handlePointerMove = (e: PointerEvent) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect || rect.height <= 0 || rect.width <= 0) return;
      const dy = (e.clientY - glyphDrag.startClientY) / rect.height;
      const dx = (e.clientX - glyphDrag.startClientX) / rect.width;
      const nextBaselineY = round4(
        clamp(glyphDrag.initialBaselineY - dy / Math.max(0.2, notebookScale), -0.5, 1.8)
      );
      const nextOffsetX = round4(
        clamp(glyphDrag.initialGuideOffsetX + dx, -0.8, 0.8)
      );
      onUpdateGuidePlacement(
        entry.letter,
        nextBaselineY,
        notebookScale,
        nextOffsetX,
        true
      );
    };
    const handlePointerUp = () => setGlyphDrag(null);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [glyphDrag, entry.letter, notebookScale, onUpdateGuidePlacement]);

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-lg bg-blue-700 text-white font-mono-num font-bold flex items-center justify-center">
            {entry.letter}
          </span>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Guides & Anchors for "{entry.letter}"
            </h3>
            <p className="text-xs text-slate-500">
              {getGuideHintForLetter(entry.letter)}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!hasPrev}
            onClick={onSelectPrev}
            className="p-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            aria-label="Previous registered letter"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!hasNext}
            onClick={onSelectNext}
            className="p-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            aria-label="Next registered letter"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onReplacePng(entry.letter)}
            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md inline-flex items-center gap-1 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Replace PNG</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close editor"
            className="p-1.5 rounded-md border border-slate-300 bg-white text-slate-500 hover:text-slate-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-5 items-start">
        {/* Stage */}
        <div
          ref={stageRef}
          style={{ width: '100%', maxWidth: NOTEBOOK_ASPECT_W, aspectRatio: `${NOTEBOOK_ASPECT_W} / ${NOTEBOOK_ASPECT_H}` }}
          className="relative bg-checkerboard border border-slate-300 rounded-lg overflow-hidden select-none mx-auto"
        >
          {/* Guide Lines: top solid, exact midpoint dotted, connection dashed (adjustment mode), bottom red baseline */}
          <div
            style={{ top: `${guideLines.topLineY * 100}%` }}
            onPointerDown={(e) => {
              e.stopPropagation();
              setDraggingLine('topLineY');
            }}
            className="absolute left-0 right-0 border-t-[1.5px] border-slate-800/80 z-20 cursor-ns-resize"
          />
          <div
            aria-hidden="true"
            style={{
              top: `${((guideLines.topLineY + guideLines.baselineY) / 2) * 100}%`,
            }}
            className="absolute left-0 right-0 h-px bg-[repeating-linear-gradient(to_right,rgba(100,116,139,0.5)_0_2px,transparent_2px_7px)] pointer-events-none z-20"
          />
          <div
            style={{ top: `${guideLines.secondMidLineY * 100}%` }}
            onPointerDown={(e) => {
              e.stopPropagation();
              setDraggingLine('secondMidLineY');
            }}
            title="Drag vertically to adjust the connection line"
            className="absolute left-0 right-0 h-3 -translate-y-1/2 flex items-center z-20 cursor-ns-resize"
          >
            <div className="w-full h-px bg-[repeating-linear-gradient(to_right,rgba(37,99,235,0.65)_0_3px,transparent_3px_7px)]" />
          </div>
          <div
            style={{ top: `${guideLines.baselineY * 100}%` }}
            onPointerDown={(e) => {
              e.stopPropagation();
              setDraggingLine('baselineY');
            }}
            className="absolute left-0 right-0 border-t-2 border-red-600/85 z-20 cursor-ns-resize"
          />

          {/* Glyph */}
          <div
            ref={glyphBoxRef}
            onPointerDown={(e) => {
              if (activeMode !== 'position') return;
              e.stopPropagation();
              e.preventDefault();
              setGlyphDrag({
                startClientX: e.clientX,
                startClientY: e.clientY,
                initialBaselineY: baselineY,
                initialGuideOffsetX: guideOffsetX,
              });
            }}
            style={{
              left: `${boxLeftPct}%`,
              top: `${boxTopPct}%`,
              width: `${boxWidthPct}%`,
              height: `${boxHeightPct}%`,
            }}
            className={`absolute z-10 ${
              activeMode === 'position' ? 'cursor-move' : 'cursor-crosshair'
            }`}
          >
            <img
              src={entry.dataUrl}
              alt={entry.letter}
              referrerPolicy="no-referrer"
              draggable={false}
              className="block w-full h-full max-w-none object-fill pointer-events-none"
            />

            {/* Entry pin */}
            <button
              type="button"
              onPointerDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                setActiveMode('entry');
                setDraggingPin('entry');
              }}
              style={{
                left: `${entryPoint.x * 100}%`,
                top: `${entryPoint.y * 100}%`,
              }}
              title="Drag to adjust entry point"
              className="absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-emerald-600 border-2 border-white shadow cursor-grab active:cursor-grabbing z-30"
            />

            {/* Exit pin */}
            <button
              type="button"
              onPointerDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                setActiveMode('exit');
                setDraggingPin('exit');
              }}
              style={{
                left: `${exitPoint.x * 100}%`,
                top: `${exitPoint.y * 100}%`,
              }}
              title="Drag to adjust exit point"
              className="absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-orange-600 border-2 border-white shadow cursor-grab active:cursor-grabbing z-30"
            />
          </div>
        </div>

        {/* Controls */}
        <div className="space-y-4 bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'position', label: 'Position & Size' },
                { id: 'entry', label: 'Entry Pin (Green)' },
                { id: 'exit', label: 'Exit Pin (Orange)' },
              ] as const
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setActiveMode(mode.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                  activeMode === mode.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          <div className="space-y-3">
            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-medium text-slate-700 flex items-center gap-1">
                  <Move className="w-3.5 h-3.5 text-slate-400" />
                  <span>Scale (Individual)</span>
                </span>
                <span className="font-mono-num text-slate-600">
                  {Math.round(notebookScale * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.3}
                max={2.2}
                step={0.02}
                value={notebookScale}
                onChange={(e) =>
                  onUpdateGuidePlacement(
                    entry.letter,
                    baselineY,
                    Number(e.target.value),
                    guideOffsetX,
                    true
                  )
                }
                className="w-full accent-blue-700 cursor-pointer"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() =>
                  onUpdateGuidePlacement(
                    entry.letter,
                    DEFAULT_GLYPH_BASELINE_Y,
                    DEFAULT_GLYPH_SCALE,
                    0,
                    false
                  )
                }
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Reset Placement</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateAnchors(
                    entry.letter,
                    defaultAnchors.entryPoint,
                    defaultAnchors.exitPoint,
                    false
                  )
                }
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Auto-Detect Anchors</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
