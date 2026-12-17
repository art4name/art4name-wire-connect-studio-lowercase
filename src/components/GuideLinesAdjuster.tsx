import React from 'react';
import { Equal, RotateCcw, X } from 'lucide-react';
import {
  DEFAULT_NOTEBOOK_GUIDE_LINES,
  GlyphMap,
  NotebookGuideLines,
} from '../types/glyph';
import {
  computeQuarteredGuideLines,
  resolveLowercaseBottomLineY,
} from '../utils/imageProcessing';

type ActiveGuideLineKey =
  | 'topLineY'
  | 'secondMidLineY'
  | 'lowercaseBottomLineY'
  | 'baselineY';

interface GuideLinesAdjusterProps {
  guideLines: NotebookGuideLines;
  glyphs: GlyphMap;
  onChange: (next: NotebookGuideLines) => void;
  onClose?: () => void;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function roundGuideRatio(val: number): number {
  return Math.round(val * 10000) / 10000;
}

export const GuideLinesAdjuster: React.FC<GuideLinesAdjusterProps> = ({
  guideLines,
  onChange,
  onClose,
}) => {
  const lowercaseBottomLineY = resolveLowercaseBottomLineY(guideLines);

  const updateLine = (key: ActiveGuideLineKey, rawRatio: number) => {
    const val = roundGuideRatio(rawRatio);

    if (key === 'topLineY') {
      const nextTop = clamp(val, 0.02, guideLines.baselineY - 0.12);
      onChange(
        computeQuarteredGuideLines(
          nextTop,
          guideLines.baselineY,
          lowercaseBottomLineY
        )
      );
      return;
    }

    if (key === 'baselineY') {
      const nextBase = clamp(val, guideLines.topLineY + 0.12, 0.96);
      onChange(
        computeQuarteredGuideLines(
          guideLines.topLineY,
          nextBase,
          lowercaseBottomLineY
        )
      );
      return;
    }

    if (key === 'lowercaseBottomLineY') {
      const nextLowerBottom = clamp(
        val,
        guideLines.topLineY + 0.04,
        guideLines.baselineY - 0.02
      );
      onChange({
        ...guideLines,
        lowercaseBottomLineY: roundGuideRatio(nextLowerBottom),
      });
      return;
    }

    const nextSecond = clamp(
      val,
      guideLines.topLineY + 0.05,
      guideLines.baselineY - 0.05
    );
    onChange({
      topLineY: guideLines.topLineY,
      firstMidLineY: roundGuideRatio((guideLines.topLineY + nextSecond) / 2),
      secondMidLineY: nextSecond,
      thirdMidLineY: roundGuideRatio((nextSecond + guideLines.baselineY) / 2),
      baselineY: guideLines.baselineY,
      lowercaseBottomLineY,
    });
  };

  return (
    <div className="bg-slate-50/90 border border-slate-200 rounded-lg p-4 space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-slate-900">
            Guide Line Positions
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Standard view shows the exact center line and your movable lowercase bottom guide. The blue connection reference line is shown only in adjustment mode.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              onChange(
                computeQuarteredGuideLines(
                  guideLines.topLineY,
                  guideLines.baselineY,
                  lowercaseBottomLineY
                )
              )
            }
            className="px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Equal className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Center Join Line</span>
          </button>

          <button
            type="button"
            onClick={() => onChange({ ...DEFAULT_NOTEBOOK_GUIDE_LINES })}
            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            <span>Reset Defaults</span>
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close guide adjustment"
              className="p-1.5 text-slate-500 hover:text-slate-900 bg-white border border-slate-200 rounded-md cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {/* 1. Top solid line (0%) */}
        <div className="bg-white border border-slate-200 rounded-md p-3 space-y-2">
          <div className="flex items-center justify-between gap-1.5">
            <label
              htmlFor="guide-top-line"
              className="text-xs font-semibold text-slate-800 flex items-center gap-1.5 whitespace-nowrap"
            >
              <span
                className="w-3 border-t-2 border-slate-800 inline-block"
                aria-hidden="true"
              />
              <span>Top Line (0%)</span>
            </label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                aria-label="Top line position %"
                min={2}
                max={Math.round((guideLines.baselineY - 0.12) * 100)}
                step={0.5}
                value={Number((guideLines.topLineY * 100).toFixed(1))}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) updateLine('topLineY', n / 100);
                }}
                className="w-14 px-1 py-1 text-xs font-mono-num text-right border border-slate-300 rounded"
              />
              <span className="text-[11px] text-slate-500">%</span>
            </div>
          </div>
          <input
            id="guide-top-line"
            type="range"
            min={0.02}
            max={Math.max(0.05, guideLines.baselineY - 0.12)}
            step={0.005}
            value={guideLines.topLineY}
            onChange={(e) => updateLine('topLineY', Number(e.target.value))}
            className="w-full accent-slate-800 cursor-pointer"
          />
          <p className="text-[10px] text-slate-400">
            Upper baseline (updates center automatically)
          </p>
        </div>

        {/* 2. Movable lowercase bottom dotted guide */}
        <div className="bg-white border border-slate-200 rounded-md p-3 space-y-2">
          <div className="flex items-center justify-between gap-1.5">
            <label
              htmlFor="guide-lowercase-bottom-line"
              className="text-xs font-semibold text-slate-800 flex items-center gap-1.5 whitespace-nowrap"
            >
              <span
                className="w-3 border-t border-dotted border-slate-600 inline-block"
                aria-hidden="true"
              />
              <span>Lowercase Guide</span>
            </label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                aria-label="Lowercase bottom guide position %"
                min={Math.round((guideLines.topLineY + 0.04) * 100)}
                max={Math.round((guideLines.baselineY - 0.02) * 100)}
                step={0.5}
                value={Number((lowercaseBottomLineY * 100).toFixed(1))}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) {
                    updateLine('lowercaseBottomLineY', n / 100);
                  }
                }}
                className="w-14 px-1 py-1 text-xs font-mono-num text-right border border-slate-300 rounded"
              />
              <span className="text-[11px] text-slate-500">%</span>
            </div>
          </div>
          <input
            id="guide-lowercase-bottom-line"
            type="range"
            min={guideLines.topLineY + 0.04}
            max={Math.max(
              guideLines.topLineY + 0.05,
              guideLines.baselineY - 0.02
            )}
            step={0.002}
            value={lowercaseBottomLineY}
            onChange={(e) =>
              updateLine('lowercaseBottomLineY', Number(e.target.value))
            }
            className="w-full accent-slate-700 cursor-pointer"
          />
          <p className="text-[10px] text-slate-400">
            Extra dotted guide for lowercase bottom height (shown on PDF)
          </p>
        </div>

        {/* 3. Connection reference line (visible in adjustment mode) */}
        <div className="bg-white border border-blue-200 rounded-md p-3 space-y-2">
          <div className="flex items-center justify-between gap-1.5">
            <label
              htmlFor="guide-second-mid-line"
              className="text-xs font-semibold text-blue-800 flex items-center gap-1.5 whitespace-nowrap"
            >
              <span
                className="w-3 border-t border-dashed border-blue-600 inline-block"
                aria-hidden="true"
              />
              <span>Connection Line</span>
            </label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                aria-label="Connection line position %"
                min={Math.round((guideLines.topLineY + 0.05) * 100)}
                max={Math.round((guideLines.baselineY - 0.05) * 100)}
                step={0.5}
                value={Number((guideLines.secondMidLineY * 100).toFixed(1))}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) updateLine('secondMidLineY', n / 100);
                }}
                className="w-14 px-1 py-1 text-xs font-mono-num text-right border border-slate-300 rounded"
              />
              <span className="text-[11px] text-slate-500">%</span>
            </div>
          </div>
          <input
            id="guide-second-mid-line"
            type="range"
            min={guideLines.topLineY + 0.05}
            max={Math.max(
              guideLines.topLineY + 0.06,
              guideLines.baselineY - 0.05
            )}
            step={0.002}
            value={guideLines.secondMidLineY}
            onChange={(e) => updateLine('secondMidLineY', Number(e.target.value))}
            className="w-full accent-blue-700 cursor-pointer"
          />
          <p className="text-[10px] text-slate-400">
            Height where letters join (shown in adjust mode only)
          </p>
        </div>

        {/* 4. Bottom red baseline (100%) */}
        <div className="bg-white border border-slate-200 rounded-md p-3 space-y-2">
          <div className="flex items-center justify-between gap-1.5">
            <label
              htmlFor="guide-base-line"
              className="text-xs font-semibold text-red-700 flex items-center gap-1.5 whitespace-nowrap"
            >
              <span
                className="w-3 border-t-2 border-red-600 inline-block"
                aria-hidden="true"
              />
              <span>Red Baseline (100%)</span>
            </label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                aria-label="Red baseline position %"
                min={Math.round((guideLines.topLineY + 0.12) * 100)}
                max={96}
                step={0.5}
                value={Number((guideLines.baselineY * 100).toFixed(1))}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) updateLine('baselineY', n / 100);
                }}
                className="w-14 px-1 py-1 text-xs font-mono-num text-right border border-slate-300 rounded"
              />
              <span className="text-[11px] text-slate-500">%</span>
            </div>
          </div>
          <input
            id="guide-base-line"
            type="range"
            min={Math.min(0.95, guideLines.topLineY + 0.12)}
            max={0.96}
            step={0.005}
            value={guideLines.baselineY}
            onChange={(e) => updateLine('baselineY', Number(e.target.value))}
            className="w-full accent-red-600 cursor-pointer"
          />
          <p className="text-[10px] text-slate-400">
            Lower baseline (updates center automatically)
          </p>
        </div>
      </div>
    </div>
  );
};
