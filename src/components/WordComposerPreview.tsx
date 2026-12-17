import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Baseline,
  Crosshair,
  Download,
  Grid,
  GripHorizontal,
  Layers,
  Link2,
  Move,
  Printer,
  RotateCcw,
  Ruler,
  Upload,
} from 'lucide-react';
import {
  BASE_PREVIEW_GLYPH_HEIGHT,
  CharAdjustment,
  DEFAULT_CAPITAL_HEIGHT_INCHES,
  GlyphMap,
  LayoutSettings,
  LetterKey,
  MAX_CAPITAL_HEIGHT_INCHES,
  MIN_CAPITAL_HEIGHT_INCHES,
  NotebookGuideLines,
  PaperSize,
} from '../types/glyph';
import { computeWordLayout, PlacedGlyphItem } from '../utils/wordLayout';
import {
  computeQuarteredGuideLines,
  createFallbackMetrics,
  getMainInkBand,
  normalizeGuideLines,
  resolveLowercaseBottomLineY,
} from '../utils/imageProcessing';
import { GuideLinesAdjuster } from './GuideLinesAdjuster';
import {
  getTransparentWatermark,
  ProcessedWatermark,
} from '../utils/watermark';

type ActiveGuideLineKey =
  | 'topLineY'
  | 'secondMidLineY'
  | 'lowercaseBottomLineY'
  | 'baselineY';

interface WordComposerPreviewProps {
  isStudioMode: boolean;
  word: string;
  onWordChange: (value: string) => void;
  glyphs: GlyphMap;
  settings: LayoutSettings;
  onSettingsChange: (next: LayoutSettings) => void;
  onLetterOffsetChange: (letter: LetterKey, next: CharAdjustment) => void;
  onResetLetterOffset: (letter: LetterKey) => void;
  onResetAllLetterOffsets: () => void;
  onRequestUploadLetter: (letter: LetterKey) => void;
  onExportPdf: () => Promise<void>;
  onPrint: () => Promise<void>;
  onPrintOpened: () => void;
  printPdfUrl: string | null;
  readyPrintLinkUrl: string | null;
  isExporting: boolean;
  isPrinting: boolean;
  exportMessage: string | null;
  exportError: string | null;
}

const PREVIEW_GLYPH_HEIGHT = BASE_PREVIEW_GLYPH_HEIGHT;

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function roundHalf(val: number): number {
  return Math.round(val * 2) / 2;
}

function roundHalfPercent(val: number): number {
  return Math.round(val * 200) / 200;
}

function formatSignedPercent(val: number): string {
  const fixed = val.toFixed(1);
  if (val > 0) return `+${fixed}%`;
  return `${fixed}%`;
}

interface GlyphHitBox {
  item: PlacedGlyphItem;
  drawLeft: number;
  drawTop: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

function computeDisjointHitBoxes(
  items: PlacedGlyphItem[],
  minX: number,
  minY: number
): GlyphHitBox[] {
  const nonSpaceEntries: Array<{
    item: PlacedGlyphItem;
    drawLeft: number;
    drawTop: number;
    rawLeft: number;
    rawRight: number;
    rawTop: number;
    rawBottom: number;
    hadSpaceBefore: boolean;
  }> = [];

  let sawSpace = false;
  for (const item of items) {
    if (item.kind === 'space') {
      sawSpace = true;
      continue;
    }

    const drawLeft = item.x - minX;
    const drawTop = item.y - minY;

    let rawLeft = drawLeft;
    let rawRight = drawLeft + item.width;
    let rawTop = drawTop;
    let rawBottom = drawTop + item.height;

    if (item.kind === 'glyph') {
      const m = item.glyph?.metrics ?? createFallbackMetrics();
      const band = getMainInkBand(m);

      let inkMinX = m.inkLeft;
      let inkMaxX = m.inkRight;
      if (
        Array.isArray(m.rowLeft) &&
        Array.isArray(m.rowRight) &&
        m.rowLeft.length > 0
      ) {
        const startB = Math.max(0, Math.floor(band.top * m.rowLeft.length));
        const endB = Math.min(
          m.rowLeft.length - 1,
          Math.ceil(band.bottom * m.rowLeft.length) - 1
        );
        let minL = 1;
        let maxR = 0;
        let found = false;
        for (let b = startB; b <= endB; b++) {
          if (m.rowLeft[b] >= 0 && m.rowRight[b] >= 0) {
            if (m.rowLeft[b] < minL) minL = m.rowLeft[b];
            if (m.rowRight[b] > maxR) maxR = m.rowRight[b];
            found = true;
          }
        }
        if (found && maxR > minL) {
          inkMinX = minL;
          inkMaxX = maxR;
        }
      }

      rawLeft = drawLeft + inkMinX * item.width;
      rawRight = drawLeft + inkMaxX * item.width;
      rawTop = drawTop + band.top * item.height - 2;
      rawBottom = drawTop + band.bottom * item.height + 2;

      if (rawRight - rawLeft < 14) {
        const cx = (rawLeft + rawRight) / 2;
        rawLeft = cx - 7;
        rawRight = cx + 7;
      }
      if (rawBottom - rawTop < 18) {
        const cy = (rawTop + rawBottom) / 2;
        rawTop = cy - 9;
        rawBottom = cy + 9;
      }
    }

    nonSpaceEntries.push({
      item,
      drawLeft,
      drawTop,
      rawLeft,
      rawRight,
      rawTop,
      rawBottom,
      hadSpaceBefore: sawSpace,
    });
    sawSpace = false;
  }

  const lefts = nonSpaceEntries.map((e) => e.rawLeft);
  const rights = nonSpaceEntries.map((e) => e.rawRight);

  // Split any horizontal overlap between adjacent characters at their seam midpoint
  // so no two hit-boxes or selection borders can ever overlap each other.
  for (let i = 1; i < nonSpaceEntries.length; i++) {
    if (nonSpaceEntries[i].hadSpaceBefore) continue;

    const prev = nonSpaceEntries[i - 1];
    const curr = nonSpaceEntries[i];

    if (rights[i - 1] > lefts[i] - 1) {
      const prevCenter = (prev.rawLeft + prev.rawRight) / 2;
      const currCenter = (curr.rawLeft + curr.rawRight) / 2;
      const seamMid = (prev.rawRight + curr.rawLeft) / 2;
      const boundary =
        currCenter > prevCenter + 4
          ? clamp(seamMid, prevCenter + 2, currCenter - 2)
          : (prevCenter + currCenter) / 2;

      rights[i - 1] = Math.min(rights[i - 1], boundary - 0.5);
      lefts[i] = Math.max(lefts[i], boundary + 0.5);
    }
  }

  return nonSpaceEntries.map((entry, idx) => {
    const boxLeft = lefts[idx];
    const boxWidth = Math.max(6, rights[idx] - lefts[idx]);
    const boxTop = entry.rawTop;
    const boxHeight = Math.max(16, entry.rawBottom - entry.rawTop);
    return {
      item: entry.item,
      drawLeft: entry.drawLeft,
      drawTop: entry.drawTop,
      left: boxLeft,
      top: boxTop,
      width: boxWidth,
      height: boxHeight,
    };
  });
}

export const WordComposerPreview: React.FC<WordComposerPreviewProps> = ({
  isStudioMode,
  word,
  onWordChange,
  glyphs,
  settings,
  onSettingsChange,
  onLetterOffsetChange,
  onResetLetterOffset,
  onResetAllLetterOffsets,
  onRequestUploadLetter,
  onExportPdf,
  onPrint,
  onPrintOpened,
  printPdfUrl,
  readyPrintLinkUrl,
  isExporting,
  isPrinting,
  exportMessage,
  exportError,
}) => {
  const stageWrapperRef = useRef<HTMLDivElement>(null);
  const stageBodyRef = useRef<HTMLDivElement>(null);
  const canvasStageRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState(960);
  const [selectedLetter, setSelectedLetter] = useState<LetterKey | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [showGuideAdjuster, setShowGuideAdjuster] = useState(false);
  const [showAnchors, setShowAnchors] = useState(false);
  const [watermark, setWatermark] = useState<ProcessedWatermark | null>(null);
  const [draggingLine, setDraggingLine] = useState<{
    key: ActiveGuideLineKey;
    startClientY: number;
    initialLines: NotebookGuideLines;
  } | null>(null);
  const [dragState, setDragState] = useState<{
    index: number;
    letter: LetterKey;
    startClientX: number;
    startClientY: number;
    initialOffsetX: number;
    initialOffsetY: number;
    canAdjustX: boolean;
  } | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    let active = true;
    getTransparentWatermark()
      .then((processed) => {
        if (active) setWatermark(processed);
      })
      .catch(() => {
        // Non-fatal fallback if watermark image fails to load
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isStudioMode) {
      setShowGuideAdjuster(false);
      setShowAnchors(false);
      setDraggingLine(null);
      setDragState(null);
      setSelectedLetter(null);
      setSelectedIndex(null);
    }
  }, [isStudioMode]);

  const safeGuideLines: NotebookGuideLines = normalizeGuideLines(
    settings.guideLines
  );
  const lowercaseBottomLineY = resolveLowercaseBottomLineY(safeGuideLines);
  const defaultLowercaseBottomLineY =
    Math.round(
      (safeGuideLines.topLineY +
        (safeGuideLines.baselineY - safeGuideLines.topLineY) * 0.75) *
        10000
    ) / 10000;

  const layout = useMemo(
    () => computeWordLayout(word, glyphs, settings, 1),
    [word, glyphs, settings]
  );

  const adjustableItems = useMemo(
    () => layout.items.filter((item) => item.kind === 'glyph'),
    [layout.items]
  );

  const uniqueAdjustableLetters = useMemo(() => {
    const seen = new Set<LetterKey>();
    const list: LetterKey[] = [];
    for (const item of adjustableItems) {
      const ch = item.char as LetterKey;
      if (!seen.has(ch)) {
        seen.add(ch);
        list.push(ch);
      }
    }
    return list;
  }, [adjustableItems]);

  const hitBoxes = useMemo(
    () => computeDisjointHitBoxes(layout.items, layout.minX, layout.minY),
    [layout.items, layout.minX, layout.minY]
  );

  // Keep preview cleanly fitted within the frame across desktop & mobile resizes/orientations
  useEffect(() => {
    const el = stageBodyRef.current;
    if (!el) return;
    const updateWidth = () => {
      if (el.clientWidth > 0) {
        setStageWidth(el.clientWidth);
      }
    };
    updateWidth();
    window.addEventListener('resize', updateWidth);
    window.addEventListener('orientationchange', updateWidth);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', updateWidth);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateWidth);
      ro.observe(el);
    }
    return () => {
      window.removeEventListener('resize', updateWidth);
      window.removeEventListener('orientationchange', updateWidth);
      vv?.removeEventListener('resize', updateWidth);
      ro?.disconnect();
    };
  }, []);

  const capitalHeightInches = clamp(
    settings.capitalHeightInches ?? DEFAULT_CAPITAL_HEIGHT_INCHES,
    MIN_CAPITAL_HEIGHT_INCHES,
    MAX_CAPITAL_HEIGHT_INCHES
  );
  const capitalHeightCm = (capitalHeightInches * 2.54).toFixed(1);

  const tightInkBounds = useMemo(() => {
    const nonSpace = layout.items.filter((i) => i.kind !== 'space');
    if (nonSpace.length === 0) {
      return {
        inkMinX: layout.minX,
        inkMaxX: layout.maxX,
        inkMinY: layout.guides.capLineY,
        inkMaxY: layout.guides.baselineY,
      };
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const item of nonSpace) {
      const m = item.glyph?.metrics ?? createFallbackMetrics();
      const l = item.x + m.inkLeft * item.width;
      const r = item.x + m.inkRight * item.width;
      const t = item.y + m.inkTop * item.height;
      const b = item.y + m.inkBottom * item.height;
      if (l < minX) minX = l;
      if (r > maxX) maxX = r;
      if (t < minY) minY = t;
      if (b > maxY) maxY = b;
    }
    return { inkMinX: minX, inkMaxX: maxX, inkMinY: minY, inkMaxY: maxY };
  }, [layout]);

  const isA4Paper = settings.paperSize === 'a4-landscape';
  const paperWidthInches = isA4Paper ? 297 / 25.4 : 11.0;
  const paperHeightInches = isA4Paper ? 210 / 25.4 : 8.5;
  const leftMarginInches = 0.5;
  const rightSafeMarginInches = 7.5 / 25.4;
  const overlapInches = 10 / 25.4;

  const firstPagePrintableInches =
    paperWidthInches - leftMarginInches - rightSafeMarginInches;
  const subsequentStepInches = Math.max(
    1,
    paperWidthInches - rightSafeMarginInches * 2 - overlapInches
  );

  const guideSpanPx = Math.max(
    1,
    layout.guides.baselineY - layout.guides.capLineY
  );
  const pxPerInch = guideSpanPx / capitalHeightInches;

  const inkWidthPx = Math.max(0, tightInkBounds.inkMaxX - tightInkBounds.inkMinX);
  const wordWidthInches = inkWidthPx / pxPerInch;
  const paddedRightWordInches = wordWidthInches + 2 / 25.4;

  const pageCount =
    layout.glyphCount === 0
      ? 1
      : paddedRightWordInches <= firstPagePrintableInches
      ? 1
      : 1 +
        Math.ceil(
          (paddedRightWordInches - firstPagePrintableInches) /
            subsequentStepInches
        );

  const spreadWidthInches =
    pageCount === 1
      ? paperWidthInches
      : paperWidthInches + (pageCount - 1) * subsequentStepInches;

  // Canonical paper-space coordinates (100 units per physical inch) — completely independent of screen size
  const CANONICAL_PX_PER_INCH = 100;
  const canonicalPageW = paperWidthInches * CANONICAL_PX_PER_INCH;
  const canonicalSpreadW = spreadWidthInches * CANONICAL_PX_PER_INCH;
  const canonicalSpreadH = paperHeightInches * CANONICAL_PX_PER_INCH;
  const canonicalFirstPageBreak =
    (paperWidthInches - rightSafeMarginInches - overlapInches / 2) *
    CANONICAL_PX_PER_INCH;
  const canonicalSubsequentPageStep =
    subsequentStepInches * CANONICAL_PX_PER_INCH;
  const paperScale = CANONICAL_PX_PER_INCH / pxPerInch;

  // Left-align connected word starting at 0.5 in (~1.27 cm) from the left edge of Page 1
  const canonicalWordOffsetX =
    leftMarginInches * CANONICAL_PX_PER_INCH -
    (tightInkBounds.inkMinX - layout.minX) * paperScale;

  const vertCenterInLayout =
    (Math.min(layout.guides.capLineY, tightInkBounds.inkMinY) +
      Math.max(layout.guides.baselineY, tightInkBounds.inkMaxY)) /
    2;
  const canonicalWordOffsetY =
    canonicalSpreadH / 2 - (vertCenterInLayout - layout.minY) * paperScale;

  const exactCenterLineY =
    (layout.guides.capLineY + layout.guides.baselineY) / 2;
  const canonicalCapLineY =
    canonicalWordOffsetY + (layout.guides.capLineY - layout.minY) * paperScale;
  const canonicalExactCenterLineY =
    canonicalWordOffsetY + (exactCenterLineY - layout.minY) * paperScale;
  const canonicalLowercaseBottomLineY =
    canonicalWordOffsetY +
    (layout.guides.lowercaseBottomLineY - layout.minY) * paperScale;
  const canonicalSecondMidLineY =
    canonicalWordOffsetY +
    (layout.guides.secondMidLineY - layout.minY) * paperScale;
  const canonicalBaselineY =
    canonicalWordOffsetY + (layout.guides.baselineY - layout.minY) * paperScale;

  // Uniform viewport scaling of the canonical paper sheet (never distorts guide-to-letter ratios)
  const isCompactViewport = stageWidth < 540;
  const sheetAspect = spreadWidthInches / paperHeightInches;
  const matHorizontalPad =
    isStudioMode && settings.showGuides ? 88 : isCompactViewport ? 16 : 36;
  const maxAvailableSpreadW = Math.max(220, stageWidth - matHorizontalPad);

  const maxSingleSheetH = isCompactViewport ? 280 : 470;
  const maxMultiSheetH = isCompactViewport ? 220 : 410;
  const targetSheetH =
    pageCount === 1
      ? Math.min(maxSingleSheetH, maxAvailableSpreadW / sheetAspect)
      : pageCount === 2 && !isCompactViewport
      ? Math.min(maxMultiSheetH, maxAvailableSpreadW / sheetAspect)
      : isCompactViewport
      ? 220
      : 350;

  const sheetHeightPx = Math.max(150, Math.round(targetSheetH));
  const viewportScale = sheetHeightPx / canonicalSpreadH;
  const sheetWidthPx = Math.round(canonicalSpreadW * viewportScale);
  const firstPageBreakPx = canonicalFirstPageBreak * viewportScale;
  const subsequentPageStepPx = canonicalSubsequentPageStep * viewportScale;
  const fitScale = paperScale * viewportScale;

  const screenCapLineY = canonicalCapLineY * viewportScale;
  const screenExactCenterLineY = canonicalExactCenterLineY * viewportScale;
  const screenLowercaseBottomLineY =
    canonicalLowercaseBottomLineY * viewportScale;
  const screenSecondMidLineY = canonicalSecondMidLineY * viewportScale;
  const screenBaselineY = canonicalBaselineY * viewportScale;

  const topGuideYInSheetPx = screenCapLineY;
  const legendBaseScale = clamp(sheetHeightPx / 460, 0.5, 1);
  const legendTopPx = Math.max(4, Math.round(9 * legendBaseScale));
  const maxLegendHeightPx = Math.max(14, topGuideYInSheetPx - legendTopPx - 4);
  const legendScale = clamp(
    Math.min(legendBaseScale, maxLegendHeightPx / 38),
    0.38,
    1
  );

  // Keep selectedLetter & selectedIndex valid if word shrinks or changes
  useEffect(() => {
    if (selectedLetter === null) return;
    const matching = adjustableItems.filter(
      (item) => item.char === selectedLetter
    );
    if (matching.length === 0) {
      setSelectedLetter(null);
      setSelectedIndex(null);
      return;
    }
    if (
      selectedIndex === null ||
      !matching.some((item) => item.index === selectedIndex)
    ) {
      const preferred = matching.find((item) => item.canAdjustX) ?? matching[0];
      setSelectedIndex(preferred.index);
    }
  }, [adjustableItems, selectedLetter, selectedIndex]);

  const clearSelection = () => {
    setSelectedLetter(null);
    setSelectedIndex(null);
  };

  const selectLetterFromPanel = (letter: LetterKey) => {
    if (selectedLetter === letter) {
      clearSelection();
      return;
    }
    const preferred =
      adjustableItems.find(
        (item) => item.char === letter && item.canAdjustX
      ) ?? adjustableItems.find((item) => item.char === letter);
    setSelectedLetter(letter);
    setSelectedIndex(preferred ? preferred.index : null);
  };

  const registeredCount = Object.keys(glyphs).length;

  // Handle pointer dragging on preview glyphs (updates the letter's base offset)
  useEffect(() => {
    if (!dragState) return;

    const handlePointerMove = (e: PointerEvent) => {
      const pxPerUnit = (PREVIEW_GLYPH_HEIGHT / 100) * fitScale;
      if (pxPerUnit <= 0) return;

      const dx = e.clientX - dragState.startClientX;
      const dy = e.clientY - dragState.startClientY;

      const nextOffsetX = dragState.canAdjustX
        ? clamp(roundHalf(dragState.initialOffsetX + dx / pxPerUnit), -60, 60)
        : dragState.initialOffsetX;
      const nextOffsetY = clamp(
        roundHalf(dragState.initialOffsetY + dy / pxPerUnit),
        -50,
        50
      );

      onLetterOffsetChange(dragState.letter, {
        offsetX: nextOffsetX,
        offsetY: nextOffsetY,
      });
    };

    const handlePointerUp = () => {
      setDragState(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [dragState, fitScale, onLetterOffsetChange]);

  const startLineDrag = (
    key: ActiveGuideLineKey,
    e: React.PointerEvent
  ) => {
    e.stopPropagation();
    e.preventDefault();
    setDragState(null);
    clearSelection();
    setDraggingLine({
      key,
      startClientY: e.clientY,
      initialLines: { ...safeGuideLines },
    });
  };

  // Handle dragging the 5 guide lines directly on the preview stage.
  // Moving topLineY or baselineY keeps all 5 lines evenly spaced (0%, 25%, 50%, 75%, 100%).
  // Moving firstMidLineY, secondMidLineY, or thirdMidLineY allows individual fine-tuning.
  useEffect(() => {
    if (!draggingLine) return;

    const handlePointerMove = (e: PointerEvent) => {
      if (layout.notebookHeight <= 0 || fitScale <= 0) return;

      const initialRatio =
        draggingLine.key === 'lowercaseBottomLineY'
          ? resolveLowercaseBottomLineY(draggingLine.initialLines)
          : draggingLine.initialLines[draggingLine.key];
      const deltaRatio =
        (e.clientY - draggingLine.startClientY) /
        (layout.notebookHeight * fitScale);
      const rawRatio = roundHalfPercent(initialRatio + deltaRatio);

      let nextLines: NotebookGuideLines;

      if (draggingLine.key === 'topLineY') {
        const nextTop = clamp(
          rawRatio,
          0.02,
          draggingLine.initialLines.baselineY - 0.12
        );
        nextLines = computeQuarteredGuideLines(
          nextTop,
          draggingLine.initialLines.baselineY,
          draggingLine.initialLines.lowercaseBottomLineY
        );
      } else if (draggingLine.key === 'baselineY') {
        const nextBase = clamp(
          rawRatio,
          draggingLine.initialLines.topLineY + 0.12,
          0.96
        );
        nextLines = computeQuarteredGuideLines(
          draggingLine.initialLines.topLineY,
          nextBase,
          draggingLine.initialLines.lowercaseBottomLineY
        );
      } else if (draggingLine.key === 'lowercaseBottomLineY') {
        const nextLowerBottom = clamp(
          rawRatio,
          draggingLine.initialLines.topLineY + 0.04,
          draggingLine.initialLines.baselineY - 0.02
        );
        nextLines = {
          ...draggingLine.initialLines,
          lowercaseBottomLineY:
            Math.round(nextLowerBottom * 10000) / 10000,
        };
      } else {
        const nextSecond = clamp(
          rawRatio,
          draggingLine.initialLines.topLineY + 0.05,
          draggingLine.initialLines.baselineY - 0.05
        );
        const topY = draggingLine.initialLines.topLineY;
        const baseY = draggingLine.initialLines.baselineY;
        nextLines = {
          topLineY: topY,
          firstMidLineY: Math.round(((topY + nextSecond) / 2) * 10000) / 10000,
          secondMidLineY: nextSecond,
          thirdMidLineY: Math.round(((nextSecond + baseY) / 2) * 10000) / 10000,
          baselineY: baseY,
          lowercaseBottomLineY: draggingLine.initialLines.lowercaseBottomLineY,
        };
      }

      onSettingsChange({
        ...settingsRef.current,
        guideLines: nextLines,
        guideLinesCustomized: true,
      });
    };

    const handlePointerUp = () => {
      setDraggingLine(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [draggingLine, fitScale, layout.notebookHeight, onSettingsChange]);

  const selectedItem = useMemo(() => {
    if (!selectedLetter) return null;
    const exact =
      selectedIndex !== null
        ? adjustableItems.find(
            (item) =>
              item.index === selectedIndex && item.char === selectedLetter
          )
        : null;
    if (exact) return exact;
    return (
      adjustableItems.find(
        (item) => item.char === selectedLetter && item.canAdjustX
      ) ??
      adjustableItems.find((item) => item.char === selectedLetter) ??
      null
    );
  }, [adjustableItems, selectedIndex, selectedLetter]);

  const hasAnyAdjustments = useMemo(
    () =>
      Object.values(glyphs).some(
        (g) =>
          Boolean(g) &&
          ((g?.previewOffsetX ?? 0) !== 0 || (g?.previewOffsetY ?? 0) !== 0)
      ),
    [glyphs]
  );

  const nudgeSelected = (dx: number, dy: number) => {
    if (!selectedItem) return;
    const nextX = selectedItem.canAdjustX
      ? clamp(roundHalf(selectedItem.offsetX + dx), -60, 60)
      : selectedItem.offsetX;
    const nextY = clamp(roundHalf(selectedItem.offsetY + dy), -50, 50);
    onLetterOffsetChange(selectedItem.char as LetterKey, {
      offsetX: nextX,
      offsetY: nextY,
    });
  };

  const handleStageKeyDown = (e: React.KeyboardEvent) => {
    if (!selectedItem) return;
    const step = e.shiftKey ? 2 : 0.5;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (selectedItem.canAdjustX) nudgeSelected(-step, 0);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (selectedItem.canAdjustX) nudgeSelected(step, 0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      nudgeSelected(0, -step);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      nudgeSelected(0, step);
    } else if (e.key === 'Escape') {
      clearSelection();
    }
  };

  const canExport = layout.glyphCount > 0 && !isExporting && !isPrinting;
  const canPrint = layout.glyphCount > 0 && !isPrinting && !isExporting;

  const paperOptions: { value: PaperSize; label: string }[] = [
    { value: 'letter-landscape', label: 'US Letter (11×8.5 in)' },
    { value: 'a4-landscape', label: 'A4 Landscape' },
  ];

  const isGuideEditing = isStudioMode && showGuideAdjuster;
  const isAnchorDisplayActive = isStudioMode && showAnchors;

  return (
    <section
      id="composer"
      aria-labelledby="composer-heading"
      className="bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4 sm:space-y-5 print:border-0 print:p-0 print:space-y-0"
    >
      {/* Input row */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3 sm:gap-4 print:hidden">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 mb-2">
            <label
              id="composer-heading"
              htmlFor="word-input"
              className="text-sm sm:text-base font-semibold text-slate-900"
            >
              Enter Your Word or Name
            </label>
            <span className="text-[11px] sm:text-xs text-slate-500 font-mono-num">
              A–Z, a–z & spaces · {word.trim().length} chars
            </span>
          </div>
          <input
            id="word-input"
            type="text"
            value={word}
            onChange={(e) => onWordChange(e.target.value)}
            placeholder="e.g., Hello / family / Love"
            spellCheck={false}
            autoComplete="off"
            className="w-full h-12 sm:h-13 px-3.5 sm:px-4 text-lg sm:text-2xl font-semibold tracking-wide bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 placeholder:font-normal placeholder:text-sm sm:placeholder:text-base focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
          />
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {canPrint && printPdfUrl ? (
            <a
              href={printPdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onPrintOpened}
              className="flex-1 lg:flex-none h-11 sm:h-13 px-4 sm:px-5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 text-sm font-semibold rounded-lg inline-flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 focus-visible:ring-offset-2 whitespace-nowrap shrink-0"
            >
              <Printer className="w-4 h-4" aria-hidden="true" />
              <span>Print</span>
            </a>
          ) : (
            <button
              type="button"
              onClick={() => void onPrint()}
              disabled={!canPrint}
              className="flex-1 lg:flex-none h-11 sm:h-13 px-4 sm:px-5 bg-white hover:bg-slate-50 disabled:bg-slate-100 disabled:text-slate-400 text-slate-800 border border-slate-300 disabled:border-slate-200 text-sm font-semibold rounded-lg inline-flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 focus-visible:ring-offset-2 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              <Printer className="w-4 h-4" aria-hidden="true" />
              <span>{isPrinting ? 'Preparing...' : 'Print'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onExportPdf}
            disabled={!canExport}
            className="flex-1 lg:flex-none h-11 sm:h-13 px-5 sm:px-6 bg-blue-700 hover:bg-blue-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold rounded-lg inline-flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span>{isExporting ? 'Creating PDF...' : 'Save PDF'}</span>
          </button>
        </div>
      </div>

      {/* Warnings / Status feedback */}
      {(layout.missingLetters.length > 0 ||
        layout.unsupportedChars.length > 0 ||
        exportMessage ||
        exportError) && (
        <div className="space-y-2 print:hidden">
          {layout.missingLetters.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-4 py-2.5">
              <AlertTriangle
                className="w-4 h-4 text-amber-600 shrink-0"
                aria-hidden="true"
              />
              <span>
                {isStudioMode
                  ? 'Missing letter images (click to upload PNG):'
                  : 'Some letters are not yet available in this font:'}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {layout.missingLetters.map((letter) =>
                  isStudioMode ? (
                    <button
                      key={letter}
                      type="button"
                      onClick={() => onRequestUploadLetter(letter)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold font-mono-num bg-white border border-amber-300 rounded text-amber-900 hover:bg-amber-100 transition-colors cursor-pointer"
                    >
                      <Upload className="w-3 h-3" aria-hidden="true" />
                      <span>{letter}</span>
                    </button>
                  ) : (
                    <span
                      key={letter}
                      className="inline-flex items-center px-2 py-0.5 text-xs font-semibold font-mono-num bg-white border border-amber-300 rounded text-amber-900"
                    >
                      {letter}
                    </span>
                  )
                )}
              </div>
            </div>
          )}

          {layout.unsupportedChars.length > 0 && (
            <p className="text-xs text-slate-600">
              Characters other than A–Z, a–z, and spaces ({layout.unsupportedChars.join(' ')}) are omitted from the preview and PDF.
            </p>
          )}

          {exportError && (
            <p role="alert" className="text-sm text-red-700 font-medium">
              {exportError}
            </p>
          )}

          {exportMessage && (
            <p
              role="status"
              className="text-sm text-emerald-700 font-medium flex flex-wrap items-center gap-2"
            >
              <span>{exportMessage}</span>
              {readyPrintLinkUrl && (
                <a
                  href={readyPrintLinkUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-semibold text-blue-700 hover:text-blue-800"
                >
                  Open Print PDF
                </a>
              )}
            </p>
          )}
        </div>
      )}

      {/* Live Preview Stage (US Letter / A4 Landscape Sheet Proportion) */}
      <div
        ref={stageWrapperRef}
        tabIndex={isStudioMode ? 0 : undefined}
        onKeyDown={isStudioMode ? handleStageKeyDown : undefined}
        onClick={(e) => {
          if (isStudioMode && e.target === e.currentTarget) {
            clearSelection();
          }
        }}
        className="relative rounded-lg border border-slate-200 bg-slate-100/75 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 print:border-0 print:bg-white"
      >
        {/* Top toolbar inside preview */}
        <div className="bg-white rounded-t-lg flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 sm:py-2.5 border-b border-slate-200/80 print:hidden">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs text-slate-500">
            {isStudioMode ? (
              <>
                <Move
                  className="w-3.5 h-3.5 text-slate-400 shrink-0"
                  aria-hidden="true"
                />
                <span>
                  {isGuideEditing
                    ? 'Adjusting guides (drag lines vertically · letter selection paused)'
                    : `${isA4Paper ? 'A4 Landscape' : 'US Letter (11×8.5 in)'} · ${pageCount} ${pageCount === 1 ? 'Page' : 'Pages'} · Drag any letter to save its base position`}
                </span>
              </>
            ) : (
              <span>
                {isA4Paper ? 'A4 Landscape' : 'US Letter (11×8.5 in)'} · Cap Height:{' '}
                <strong className="font-semibold text-slate-700 font-mono-num">
                  {capitalHeightInches.toFixed(1)} in ({capitalHeightCm} cm)
                </strong>
                {layout.glyphCount > 0 && (
                  <>
                    {' '}
                    · Width:{' '}
                    <strong className="font-semibold text-slate-700 font-mono-num">
                      {wordWidthInches.toFixed(1)} in
                    </strong>{' '}
                    ·{' '}
                    <strong className="font-semibold text-slate-700 font-mono-num">
                      {pageCount} {pageCount === 1 ? 'Page' : 'Pages'}
                    </strong>
                  </>
                )}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onSettingsChange({
                  ...settings,
                  showGuides: !settings.showGuides,
                })
              }
              aria-pressed={settings.showGuides}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md border inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                settings.showGuides
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900 hover:border-slate-300'
              }`}
            >
              <Ruler className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Guides</span>
            </button>

            {isStudioMode && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setShowGuideAdjuster((prev) => {
                      const next = !prev;
                      if (next) {
                        clearSelection();
                        setDragState(null);
                        if (!settings.showGuides) {
                          onSettingsChange({ ...settings, showGuides: true });
                        }
                      }
                      return next;
                    });
                  }}
                  aria-pressed={isGuideEditing}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md border inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    isGuideEditing
                      ? 'bg-red-700 text-white border-red-700'
                      : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900 hover:border-slate-300'
                  }`}
                >
                  <Baseline className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{isGuideEditing ? 'Adjusting Guides' : 'Adjust Guides'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowAnchors((prev) => !prev)}
                  aria-pressed={isAnchorDisplayActive}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md border inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    isAnchorDisplayActive
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900 hover:border-slate-300'
                  }`}
                >
                  <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Show Anchors</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    onSettingsChange({
                      ...settings,
                      previewCheckerboard: !settings.previewCheckerboard,
                    })
                  }
                  aria-pressed={settings.previewCheckerboard}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md border inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    settings.previewCheckerboard
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900 hover:border-slate-300'
                  }`}
                >
                  <Grid className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Transparency</span>
                </button>
              </>
            )}
          </div>
        </div>

        <div
          ref={stageBodyRef}
          onClick={(e) => {
            if (
              isStudioMode &&
              (e.target === e.currentTarget ||
                e.target === canvasStageRef.current ||
                (e.target instanceof HTMLElement &&
                  e.target.dataset.stageBackground === 'true'))
            ) {
              clearSelection();
            }
          }}
          className="px-2 sm:px-4 py-3 sm:py-5 min-h-[200px] sm:min-h-[300px] flex items-center overflow-x-auto"
        >
          {layout.items.length === 0 ? (
            <div className="text-center max-w-md mx-auto py-8 px-4 bg-white border border-slate-200 rounded-md shadow-xs">
              <p className="text-sm font-medium text-slate-700">
                {registeredCount === 0
                  ? isStudioMode
                    ? 'Upload A–Z / a–z PNG images in the Letter Library below to get started.'
                    : 'Letter images are not configured yet.'
                  : 'Enter a word above to preview your connected custom lettering.'}
              </p>
            </div>
          ) : (
            <div
              className={
                isStudioMode && settings.showGuides
                  ? 'pl-14 sm:pl-20 shrink-0 mx-auto'
                  : 'shrink-0 mx-auto'
              }
            >
              <div
                ref={canvasStageRef}
                data-stage-background="true"
                style={{
                  width: sheetWidthPx,
                  height: sheetHeightPx,
                }}
                className="relative"
              >
                {/* Paper Sheet Surface (exact US Letter / A4 Landscape proportion) */}
                <div
                  data-stage-background="true"
                  className={`absolute inset-0 rounded-[3px] ring-1 ring-slate-300/90 shadow-sm overflow-hidden ${
                    isStudioMode && settings.previewCheckerboard
                      ? 'bg-checkerboard'
                      : 'bg-white'
                  }`}
                >
                  {/* Unified Paper-Coordinate Surface: watermark, letters, and guide lines share one fixed paper space */}
                  <div
                    data-stage-background="true"
                    style={{
                      width: canonicalSpreadW,
                      height: canonicalSpreadH,
                      transform: `scale(${viewportScale})`,
                      transformOrigin: 'top left',
                    }}
                    className="absolute top-0 left-0"
                  >
                    {/* Bottommost background layer: transparent Art4Name watermark centered on each page */}
                    {watermark && (
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 pointer-events-none select-none z-[1]"
                      >
                        {Array.from({ length: pageCount }).map((_, idx) => {
                          const slotStart =
                            idx === 0
                              ? 0
                              : canonicalFirstPageBreak +
                                (idx - 1) * canonicalSubsequentPageStep;
                          const slotEnd =
                            idx === pageCount - 1
                              ? canonicalSpreadW
                              : canonicalFirstPageBreak +
                                idx * canonicalSubsequentPageStep;
                          const slotCenterX = (slotStart + slotEnd) / 2;
                          const wmWidth =
                            Math.min(canonicalPageW, slotEnd - slotStart) * 0.78;
                          const wmHeight =
                            wmWidth / Math.max(0.1, watermark.aspect);

                          return (
                            <img
                              key={`watermark-page-${idx}`}
                              src={watermark.dataUrl}
                              alt=""
                              draggable={false}
                              style={{
                                left: slotCenterX,
                                top: '50%',
                                width: wmWidth,
                                height: wmHeight,
                              }}
                              className="absolute -translate-x-1/2 -translate-y-1/2 max-w-none"
                            />
                          );
                        })}
                      </div>
                    )}

                    {/* Guide lines drawn in canonical paper coordinates inside SVG */}
                    {settings.showGuides && (() => {
                      const showConnectionGuide =
                        isStudioMode &&
                        (isGuideEditing || draggingLine?.key === 'secondMidLineY');
                      const strokeScale = 1 / Math.max(0.1, viewportScale);

                      return (
                        <svg
                          aria-hidden="true"
                          viewBox={`0 0 ${canonicalSpreadW} ${canonicalSpreadH}`}
                          preserveAspectRatio="none"
                          className={`absolute inset-0 w-full h-full pointer-events-none overflow-visible ${
                            isGuideEditing || draggingLine ? 'z-40' : 'z-[25]'
                          }`}
                        >
                          {/* 1. Top solid line (0%) */}
                          <line
                            x1={0}
                            y1={canonicalCapLineY}
                            x2={canonicalSpreadW}
                            y2={canonicalCapLineY}
                            stroke={
                              draggingLine?.key === 'topLineY'
                                ? 'rgb(29, 78, 216)'
                                : 'rgba(30, 41, 59, 0.78)'
                            }
                            strokeWidth={
                              (draggingLine?.key === 'topLineY' ? 2 : 1.5) *
                              strokeScale
                            }
                          />

                          {/* 2. Exact center dotted reference line (50% midpoint for lowercase top height) */}
                          <line
                            x1={0}
                            y1={canonicalExactCenterLineY}
                            x2={canonicalSpreadW}
                            y2={canonicalExactCenterLineY}
                            stroke="rgba(100, 116, 139, 0.5)"
                            strokeWidth={1.1 * strokeScale}
                            strokeDasharray={`${2 * strokeScale} ${5 * strokeScale}`}
                          />

                          {/* 2b. Movable extra dotted line (lowercase bottom guide) */}
                          <line
                            x1={0}
                            y1={canonicalLowercaseBottomLineY}
                            x2={canonicalSpreadW}
                            y2={canonicalLowercaseBottomLineY}
                            stroke={
                              draggingLine?.key === 'lowercaseBottomLineY'
                                ? 'rgba(37, 99, 235, 0.92)'
                                : 'rgba(100, 116, 139, 0.58)'
                            }
                            strokeWidth={1.1 * strokeScale}
                            strokeDasharray={`${2 * strokeScale} ${5 * strokeScale}`}
                          />

                          {/* 3. Connection reference line (visible only in guide adjustment mode) */}
                          {showConnectionGuide && (
                            <line
                              x1={0}
                              y1={canonicalSecondMidLineY}
                              x2={canonicalSpreadW}
                              y2={canonicalSecondMidLineY}
                              stroke={
                                draggingLine?.key === 'secondMidLineY'
                                  ? 'rgba(29, 78, 216, 0.95)'
                                  : 'rgba(37, 99, 235, 0.68)'
                              }
                              strokeWidth={1.25 * strokeScale}
                              strokeDasharray={`${3 * strokeScale} ${4 * strokeScale}`}
                            />
                          )}

                          {/* 4. Bottom red solid baseline (100%) */}
                          <line
                            x1={0}
                            y1={canonicalBaselineY}
                            x2={canonicalSpreadW}
                            y2={canonicalBaselineY}
                            stroke={
                              draggingLine?.key === 'baselineY'
                                ? 'rgb(185, 28, 28)'
                                : 'rgba(220, 38, 38, 0.88)'
                            }
                            strokeWidth={
                              (draggingLine?.key === 'baselineY' ? 3 : 2) *
                              strokeScale
                            }
                          />
                        </svg>
                      );
                    })()}

                    {/* Tight-ink centered Word Container in the exact same canonical paper coordinate space */}
                    <div
                      data-stage-background="true"
                      style={{
                        left: canonicalWordOffsetX,
                        top: canonicalWordOffsetY,
                        width: Math.max(1, layout.totalWidth * paperScale),
                        height: Math.max(1, layout.totalHeight * paperScale),
                      }}
                      className="absolute"
                    >
                      {/* Layer 1: Visual Glyph Images */}
                      <div className="absolute inset-0 pointer-events-none isolate z-10">
                        {hitBoxes.map(({ item, drawLeft, drawTop }) => {
                          if (item.kind !== 'glyph' || !item.glyph) {
                            return null;
                          }
                          return (
                            <div
                              key={`visual-${item.index}-${item.char}`}
                              style={{
                                left: drawLeft * paperScale,
                                top: drawTop * paperScale,
                                width: item.width * paperScale,
                                height: item.height * paperScale,
                                zIndex: item.zIndex,
                              }}
                              className="absolute"
                            >
                              <img
                                src={item.glyph.dataUrl}
                                alt={item.char}
                                referrerPolicy="no-referrer"
                                draggable={false}
                                className="block w-full h-full max-w-none object-fill"
                              />
                            </div>
                          );
                        })}
                      </div>

                      {/* Layer 2: Optional Entry / Exit Anchor Pins Overlay (Studio Mode only) */}
                      {isAnchorDisplayActive && (
                        <div
                          aria-hidden="true"
                          className="absolute inset-0 pointer-events-none z-20"
                        >
                          {hitBoxes.map(({ item, drawLeft, drawTop }) => {
                            if (item.kind !== 'glyph') return null;
                            const invScale = 1 / Math.max(0.1, viewportScale);
                            return (
                              <React.Fragment
                                key={`anchors-${item.index}-${item.char}`}
                              >
                                <span
                                  style={{
                                    left:
                                      (drawLeft + item.entryPoint.x * item.width) *
                                      paperScale,
                                    top:
                                      (drawTop + item.entryPoint.y * item.height) *
                                      paperScale,
                                    transform: `translate(-50%, -50%) scale(${invScale})`,
                                  }}
                                  className="absolute w-3 h-3 rounded-full bg-emerald-600 border-2 border-white shadow"
                                />
                                <span
                                  style={{
                                    left:
                                      (drawLeft + item.exitPoint.x * item.width) *
                                      paperScale,
                                    top:
                                      (drawTop + item.exitPoint.y * item.height) *
                                      paperScale,
                                    transform: `translate(-50%, -50%) scale(${invScale})`,
                                  }}
                                  className="absolute w-3 h-3 rounded-full bg-orange-600 border-2 border-white shadow"
                                />
                              </React.Fragment>
                            );
                          })}
                        </div>
                      )}

                      {/* Layer 3: Strictly Disjoint Tight-Ink Hit & Selection Boxes (Studio Mode only) */}
                      {isStudioMode && (
                        <div
                          className={`absolute inset-0 pointer-events-none ${
                            isGuideEditing || draggingLine ? 'z-20' : 'z-30'
                          }`}
                        >
                          {hitBoxes.map((box) => {
                            const { item } = box;
                            const isPrimarySelected = selectedItem?.index === item.index;
                            const isSameLetterSelected =
                              !isPrimarySelected &&
                              selectedLetter !== null &&
                              item.char === selectedLetter;
                            const isGuideInteractionActive =
                              isGuideEditing || Boolean(draggingLine);
                            const invScale = 1 / Math.max(0.1, viewportScale);

                            if (item.kind === 'missing') {
                              return (
                                <button
                                  key={`hit-${item.index}-${item.char}`}
                                  type="button"
                                  onClick={(e) => {
                                    if (isGuideInteractionActive) return;
                                    e.stopPropagation();
                                    onRequestUploadLetter(item.char as LetterKey);
                                  }}
                                  title={`Upload PNG for ${item.char}`}
                                  style={{
                                    left: box.left * paperScale,
                                    top: box.top * paperScale,
                                    width: Math.max(
                                      24 * invScale,
                                      box.width * paperScale
                                    ),
                                    height: Math.max(
                                      28 * invScale,
                                      box.height * paperScale
                                    ),
                                  }}
                                  className={`${
                                    isGuideInteractionActive
                                      ? 'pointer-events-none opacity-60'
                                      : 'pointer-events-auto cursor-pointer'
                                  } absolute border-2 border-dashed border-amber-400 bg-amber-50/75 hover:bg-amber-100/90 rounded-lg flex flex-col items-center justify-center gap-0.5 text-amber-800 transition-colors`}
                                >
                                  <span className="text-xl font-bold font-mono-num">
                                    {item.char}
                                  </span>
                                  <span className="text-[10px] font-medium">Missing</span>
                                </button>
                              );
                            }

                            const letter = item.char as LetterKey;

                            return (
                              <div
                                key={`hit-${item.index}-${item.char}`}
                                role="button"
                                tabIndex={isGuideInteractionActive ? -1 : 0}
                                aria-label={`Select character ${item.index + 1} "${item.char}" to adjust base position`}
                                aria-pressed={isPrimarySelected || isSameLetterSelected}
                                onKeyDown={(e) => {
                                  if (isGuideInteractionActive) return;
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    if (isPrimarySelected) {
                                      clearSelection();
                                    } else {
                                      setSelectedLetter(letter);
                                      setSelectedIndex(item.index);
                                    }
                                  }
                                }}
                                onPointerDown={(e) => {
                                  if (isGuideInteractionActive) return;
                                  e.stopPropagation();
                                  e.preventDefault();
                                  setSelectedLetter(letter);
                                  setSelectedIndex(item.index);
                                  setDragState({
                                    index: item.index,
                                    letter,
                                    startClientX: e.clientX,
                                    startClientY: e.clientY,
                                    initialOffsetX: item.offsetX,
                                    initialOffsetY: item.offsetY,
                                    canAdjustX: item.canAdjustX,
                                  });
                                }}
                                style={{
                                  left: box.left * paperScale,
                                  top: box.top * paperScale,
                                  width: box.width * paperScale,
                                  height: box.height * paperScale,
                                }}
                                className={`${
                                  isGuideInteractionActive
                                    ? 'pointer-events-none'
                                    : 'pointer-events-auto'
                                } absolute select-none touch-none rounded transition-colors focus:outline-none ${
                                  dragState?.index === item.index
                                    ? 'cursor-grabbing'
                                    : isGuideInteractionActive
                                    ? 'cursor-default'
                                    : 'cursor-grab'
                                } ${
                                  isPrimarySelected
                                    ? 'ring-2 ring-blue-600 bg-blue-500/8'
                                    : isSameLetterSelected
                                    ? 'ring-1 ring-blue-400/80 bg-blue-500/5'
                                    : 'hover:ring-1 hover:ring-blue-400/75 hover:bg-blue-500/5'
                                }`}
                              />
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Top-right margin Legend (strictly above top guide line, non-overlapping) */}
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 pointer-events-none select-none z-[15]"
                  >
                    {Array.from({ length: pageCount }).map((_, idx) => {
                      const slotEnd =
                        idx === pageCount - 1
                          ? sheetWidthPx
                          : firstPageBreakPx + idx * subsequentPageStepPx;
                      const rightPadding = Math.max(
                        6,
                        Math.round(12 * legendScale)
                      );
                      const rightOffsetFromSheetRight =
                        sheetWidthPx - slotEnd + rightPadding;

                      return (
                        <div
                          key={`legend-page-${idx}`}
                          style={{
                            top: legendTopPx,
                            right: rightOffsetFromSheetRight,
                            transform: `scale(${legendScale})`,
                            transformOrigin: 'top right',
                          }}
                          className="absolute w-max flex items-start gap-3.5 text-slate-800 leading-[1.28]"
                        >
                          <div className="text-left whitespace-nowrap">
                            <div className="text-[9px] font-semibold text-slate-500 tracking-wide">
                              Capitals:
                            </div>
                            <div className="text-[10px] text-slate-700">
                              <span className="font-semibold text-slate-900">
                                front
                              </span>{' '}
                              = Wire to front
                            </div>
                            <div className="text-[10px] text-slate-700">
                              <span className="font-semibold text-slate-900">
                                back
                              </span>{' '}
                              = Wire to back
                            </div>
                          </div>

                          <div className="self-stretch w-px bg-slate-300/80 my-0.5" />

                          <div className="text-left whitespace-nowrap">
                            <div className="text-[9px] font-semibold text-slate-500 tracking-wide">
                              Lowercase:
                            </div>
                            <div className="text-[10px] text-slate-700">
                              <span className="font-semibold text-slate-900">
                                number+f
                              </span>{' '}
                              = Wire to front
                            </div>
                            <div className="text-[10px] text-slate-700">
                              <span className="font-semibold text-slate-900">
                                number+b
                              </span>{' '}
                              = Wire to back
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Multi-page seam dividers & corner page markers */}
                  {pageCount > 1 && (
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 pointer-events-none z-[5]"
                    >
                      {Array.from({ length: pageCount - 1 }).map((_, idx) => (
                        <div
                          key={`page-break-${idx}`}
                          style={{
                            left: firstPageBreakPx + idx * subsequentPageStepPx,
                          }}
                          className="absolute top-0 bottom-0 w-px border-l border-dashed border-blue-400/70"
                        />
                      ))}
                      {Array.from({ length: pageCount }).map((_, idx) => (
                        <span
                          key={`page-badge-${idx}`}
                          style={{
                            left:
                              idx === 0
                                ? 8
                                : firstPageBreakPx +
                                  (idx - 1) * subsequentPageStepPx +
                                  8,
                          }}
                          className="absolute top-1.5 text-[10px] font-mono-num text-slate-400 select-none"
                        >
                          Page {idx + 1}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Subtle paper size label on single sheet */}
                  {pageCount === 1 && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute right-2.5 bottom-1.5 text-[10px] font-mono-num text-slate-400 select-none z-[5]"
                    >
                      {isA4Paper ? 'A4 Landscape' : 'US Letter (11 × 8.5 in)'}
                    </span>
                  )}

                  {/* Screen-resolution interactive drag hit-areas for guide lines */}
                  {settings.showGuides && (() => {
                    const showConnectionGuide =
                      isStudioMode &&
                      (isGuideEditing || draggingLine?.key === 'secondMidLineY');

                    return (
                      <div
                        className={`absolute inset-0 pointer-events-none ${
                          isGuideEditing || draggingLine ? 'z-40' : 'z-[26]'
                        }`}
                      >
                        {isStudioMode && (
                          <div
                            role="slider"
                            aria-label="Drag top line vertically"
                            aria-valuemin={2}
                            aria-valuemax={Math.round((safeGuideLines.baselineY - 0.12) * 100)}
                            aria-valuenow={Math.round(safeGuideLines.topLineY * 100)}
                            onPointerDown={(e) => startLineDrag('topLineY', e)}
                            title="Drag vertically to adjust Top Line"
                            style={{ top: screenCapLineY }}
                            className={`pointer-events-auto touch-none absolute left-0 right-0 -translate-y-1/2 cursor-ns-resize ${
                              isGuideEditing ? 'h-5' : 'h-3'
                            }`}
                          />
                        )}

                        {isStudioMode && (
                          <div
                            style={{ top: screenLowercaseBottomLineY }}
                            className="group absolute left-0 right-0"
                          >
                            <div
                              role="slider"
                              aria-label="Drag lowercase bottom guide line vertically"
                              aria-valuemin={Math.round(
                                (safeGuideLines.topLineY + 0.04) * 100
                              )}
                              aria-valuemax={Math.round(
                                (safeGuideLines.baselineY - 0.02) * 100
                              )}
                              aria-valuenow={Math.round(lowercaseBottomLineY * 100)}
                              onPointerDown={(e) =>
                                startLineDrag('lowercaseBottomLineY', e)
                              }
                              title="Drag vertically to move the lowercase bottom guide"
                              className={`pointer-events-auto touch-none absolute left-0 right-0 -translate-y-1/2 cursor-ns-resize ${
                                isGuideEditing ? 'h-5' : 'h-4'
                              }`}
                            />
                            <span
                              className={`pointer-events-none absolute right-2 -translate-y-1/2 top-0 px-1.5 py-0.5 text-[9px] font-medium rounded border shadow-2xs transition-opacity select-none ${
                                draggingLine?.key === 'lowercaseBottomLineY'
                                  ? 'opacity-100 bg-blue-700 text-white border-blue-700'
                                  : 'opacity-0 group-hover:opacity-100 bg-white/95 text-slate-600 border-slate-300'
                              }`}
                            >
                              Lowercase Guide · Drag
                            </span>
                          </div>
                        )}

                        {showConnectionGuide && (
                          <div
                            role="slider"
                            aria-label="Drag connection line vertically"
                            aria-valuemin={Math.round((safeGuideLines.topLineY + 0.05) * 100)}
                            aria-valuemax={Math.round((safeGuideLines.baselineY - 0.05) * 100)}
                            aria-valuenow={Math.round(safeGuideLines.secondMidLineY * 100)}
                            onPointerDown={(e) => startLineDrag('secondMidLineY', e)}
                            title="Drag vertically to adjust the letter connection height"
                            style={{ top: screenSecondMidLineY }}
                            className="pointer-events-auto touch-none absolute left-0 right-0 -translate-y-1/2 cursor-ns-resize h-5"
                          />
                        )}

                        {isStudioMode && (
                          <div
                            role="slider"
                            aria-label="Drag red baseline vertically"
                            aria-valuemin={Math.round((safeGuideLines.topLineY + 0.12) * 100)}
                            aria-valuemax={96}
                            aria-valuenow={Math.round(safeGuideLines.baselineY * 100)}
                            onPointerDown={(e) => startLineDrag('baselineY', e)}
                            title="Drag vertically to adjust Red Baseline"
                            style={{ top: screenBaselineY }}
                            className={`pointer-events-auto touch-none absolute left-0 right-0 -translate-y-1/2 cursor-ns-resize ${
                              isGuideEditing ? 'h-5' : 'h-3'
                            }`}
                          />
                        )}
                      </div>
                    );
                  })()}
                </div>

                {/* Unclipped left-margin grip handles for Studio Mode */}
                {isStudioMode && settings.showGuides && (() => {
                  const showConnectionGuide =
                    isGuideEditing || draggingLine?.key === 'secondMidLineY';

                  return (
                    <div className="absolute inset-0 pointer-events-none z-40">
                      <button
                        type="button"
                        onPointerDown={(e) => startLineDrag('topLineY', e)}
                        title="Drag vertically to adjust Top Line"
                        style={{ top: screenCapLineY }}
                        className={`pointer-events-auto touch-none absolute -left-14 -translate-y-1/2 h-4 px-1.5 text-[9px] leading-none font-medium rounded border inline-flex items-center gap-1 shadow-xs cursor-ns-resize transition-colors select-none ${
                          draggingLine?.key === 'topLineY'
                            ? 'bg-slate-900 text-white border-slate-900'
                            : isGuideEditing
                            ? 'bg-white text-slate-800 border-slate-400 hover:bg-slate-100'
                            : 'bg-white/95 text-slate-600 border-slate-300/90 hover:bg-slate-100 hover:text-slate-900'
                        }`}
                      >
                        <GripHorizontal className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                        <span>Top</span>
                      </button>

                      <span
                        title="Exact center line between top and bottom (lowercase height guide)"
                        style={{ top: screenExactCenterLineY }}
                        className="absolute -left-14 -translate-y-1/2 h-4 px-1.5 text-[9px] leading-none font-medium rounded border inline-flex items-center bg-white/95 text-slate-500 border-slate-300/80 select-none"
                      >
                        <span>Center</span>
                      </span>

                      <button
                        type="button"
                        onPointerDown={(e) =>
                          startLineDrag('lowercaseBottomLineY', e)
                        }
                        title="Drag vertically to move the lowercase bottom dotted guide"
                        style={{ top: screenLowercaseBottomLineY }}
                        className={`pointer-events-auto touch-none absolute -left-14 -translate-y-1/2 h-4 px-1.5 text-[9px] leading-none font-medium rounded border inline-flex items-center gap-1 shadow-xs cursor-ns-resize transition-colors select-none ${
                          draggingLine?.key === 'lowercaseBottomLineY'
                            ? 'bg-blue-700 text-white border-blue-700'
                            : isGuideEditing
                            ? 'bg-white text-slate-800 border-slate-400 hover:bg-slate-100'
                            : 'bg-white/95 text-slate-600 border-slate-300/90 hover:bg-slate-100 hover:text-slate-900'
                        }`}
                      >
                        <GripHorizontal
                          className="w-2.5 h-2.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>Lower</span>
                      </button>

                      {showConnectionGuide && (
                        <button
                          type="button"
                          onPointerDown={(e) => startLineDrag('secondMidLineY', e)}
                          title="Drag vertically to adjust connection height (adjustment mode only)"
                          style={{ top: screenSecondMidLineY }}
                          className={`pointer-events-auto touch-none absolute -left-14 -translate-y-1/2 translate-x-10 h-4 px-1.5 text-[9px] leading-none font-medium rounded border inline-flex items-center gap-1 shadow-xs cursor-ns-resize transition-colors select-none ${
                            draggingLine?.key === 'secondMidLineY'
                              ? 'bg-blue-700 text-white border-blue-700'
                              : 'bg-white text-blue-700 border-blue-300 hover:bg-blue-50'
                          }`}
                        >
                          <GripHorizontal className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                          <span>Join</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onPointerDown={(e) => startLineDrag('baselineY', e)}
                        title="Drag vertically to adjust Red Baseline"
                        style={{ top: screenBaselineY }}
                        className={`pointer-events-auto touch-none absolute -left-14 -translate-y-1/2 h-4 px-1.5 text-[9px] leading-none font-semibold rounded border inline-flex items-center gap-1 shadow-xs cursor-ns-resize transition-colors select-none ${
                          draggingLine?.key === 'baselineY'
                            ? 'bg-red-700 text-white border-red-700'
                            : isGuideEditing
                            ? 'bg-white text-red-700 border-red-300 hover:bg-red-50'
                            : 'bg-white/95 text-red-700 border-red-200 hover:bg-red-50'
                        }`}
                      >
                        <GripHorizontal className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                        <span>Red</span>
                      </button>
                    </div>
                  );
                })()}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Guide Adjuster Panel (Studio Mode only) */}
      {isGuideEditing && (
        <GuideLinesAdjuster
          guideLines={safeGuideLines}
          glyphs={glyphs}
          onChange={(nextGuideLines) =>
            onSettingsChange({
              ...settings,
              guideLines: nextGuideLines,
              guideLinesCustomized: true,
            })
          }
          onClose={() => setShowGuideAdjuster(false)}
        />
      )}

      {/* Per-letter Fine Adjustment Panel (Studio Mode only) */}
      {isStudioMode && (uniqueAdjustableLetters.length > 0 || hasAnyAdjustments) && (
        <div className="bg-slate-50/80 border border-slate-200 rounded-lg p-4 space-y-4 print:hidden">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-700 mr-1">
                Per-Letter Base Position (applies to all matching letters):
              </span>
              {uniqueAdjustableLetters.map((letter) => {
                const isSelected = selectedLetter === letter;
                const entry = glyphs[letter];
                const isAdjusted =
                  (entry?.previewOffsetX ?? 0) !== 0 ||
                  (entry?.previewOffsetY ?? 0) !== 0;

                return (
                  <button
                    key={letter}
                    type="button"
                    onClick={() => selectLetterFromPanel(letter)}
                    className={`relative px-2.5 py-1 text-xs font-mono-num font-semibold rounded-md border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-blue-700 text-white border-blue-700'
                        : isAdjusted
                        ? 'bg-white text-blue-700 border-blue-300 hover:border-blue-500'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400'
                    }`}
                  >
                    <span>{letter}</span>
                    {isAdjusted && !isSelected && (
                      <span
                        aria-hidden="true"
                        className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-blue-600 align-middle"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {hasAnyAdjustments && (
              <button
                type="button"
                onClick={onResetAllLetterOffsets}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Reset All Adjustments</span>
              </button>
            )}
          </div>

          {selectedItem ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-3 border-t border-slate-200/80">
              {/* Horizontal per-letter overlap offset */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="char-offset-x"
                    className="text-xs font-semibold text-slate-700"
                  >
                    Horizontal Offset for "{selectedItem.char}"
                  </label>
                  <span className="text-xs font-mono-num text-slate-700 whitespace-nowrap">
                    {selectedItem.canAdjustX
                      ? formatSignedPercent(selectedItem.offsetX)
                      : selectedItem.offsetX !== 0
                      ? `First (when joined: ${formatSignedPercent(selectedItem.offsetX)})`
                      : 'First Letter'}
                  </span>
                </div>

                {selectedItem.canAdjustX ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => nudgeSelected(-1, 0)}
                      aria-label="Nudge left"
                      title="Nudge left (more overlap)"
                      className="w-8 h-8 rounded-md bg-white border border-slate-300 hover:bg-slate-100 flex items-center justify-center text-slate-700 shrink-0 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <input
                      id="char-offset-x"
                      type="range"
                      min={-60}
                      max={60}
                      step={0.5}
                      value={selectedItem.offsetX}
                      onChange={(e) =>
                        onLetterOffsetChange(selectedItem.char as LetterKey, {
                          offsetX: Number(e.target.value),
                          offsetY: selectedItem.offsetY,
                        })
                      }
                      className="flex-1 accent-blue-700 cursor-pointer"
                    />
                    <button
                      type="button"
                      onClick={() => nudgeSelected(1, 0)}
                      aria-label="Nudge right"
                      title="Nudge right"
                      className="w-8 h-8 rounded-md bg-white border border-slate-300 hover:bg-slate-100 flex items-center justify-center text-slate-700 shrink-0 cursor-pointer"
                    >
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 py-1.5">
                    Only vertical position applies to a leading letter. Place it after another letter to adjust horizontal overlap.
                  </p>
                )}
              </div>

              {/* Vertical per-letter offset */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="char-offset-y"
                    className="text-xs font-semibold text-slate-700"
                  >
                    Vertical Offset for "{selectedItem.char}"
                  </label>
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-mono-num text-slate-700">
                      {formatSignedPercent(selectedItem.offsetY)}
                    </span>
                    {selectedItem.suggestedAlignOffsetY !== null &&
                      Math.abs(
                        selectedItem.suggestedAlignOffsetY -
                          selectedItem.offsetY
                      ) >= 0.5 && (
                        <button
                          type="button"
                          onClick={() =>
                            onLetterOffsetChange(selectedItem.char as LetterKey, {
                              offsetX: selectedItem.offsetX,
                              offsetY: selectedItem.suggestedAlignOffsetY!,
                            })
                          }
                          className="text-[11px] font-medium text-blue-700 hover:underline cursor-pointer"
                        >
                          Snap to Previous Exit
                        </button>
                      )}
                    {(selectedItem.offsetX !== 0 ||
                      selectedItem.offsetY !== 0) && (
                      <button
                        type="button"
                        onClick={() =>
                          onResetLetterOffset(selectedItem.char as LetterKey)
                        }
                        className="text-[11px] font-medium text-slate-600 hover:underline cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => nudgeSelected(0, -1)}
                    aria-label="Nudge up"
                    title="Nudge up"
                    className="w-8 h-8 rounded-md bg-white border border-slate-300 hover:bg-slate-100 flex items-center justify-center text-slate-700 shrink-0 cursor-pointer"
                  >
                    <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <input
                    id="char-offset-y"
                    type="range"
                    min={-50}
                    max={50}
                    step={0.5}
                    value={selectedItem.offsetY}
                    onChange={(e) =>
                      onLetterOffsetChange(selectedItem.char as LetterKey, {
                        offsetX: selectedItem.offsetX,
                        offsetY: Number(e.target.value),
                      })
                    }
                    className="flex-1 accent-blue-700 cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => nudgeSelected(0, 1)}
                    aria-label="Nudge down"
                    title="Nudge down"
                    className="w-8 h-8 rounded-md bg-white border border-slate-300 hover:bg-slate-100 flex items-center justify-center text-slate-700 shrink-0 cursor-pointer"
                  >
                    <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Click a letter button above or drag a letter on the preview to save its base horizontal overlap and vertical height across all occurrences.
            </p>
          )}
        </div>
      )}

      {/* Global Layout & PDF controls */}
      {isStudioMode ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 pt-3 border-t border-slate-100 print:hidden">
          {/* 1. Unified overlap px across all letters */}
          <div className="sm:col-span-2 lg:col-span-2">
            <div className="flex items-center justify-between mb-2">
              <label
                htmlFor="unified-overlap-px"
                className="text-xs font-semibold text-slate-700"
              >
                Letter Overlap (px)
              </label>
              <input
                id="unified-overlap-px"
                type="number"
                min={-20}
                max={40}
                step={0.5}
                value={settings.normalOverlapPx}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) {
                    onSettingsChange({
                      ...settings,
                      normalOverlapPx: clamp(roundHalf(n), -20, 40),
                    });
                  }
                }}
                className="w-16 px-2 py-1 text-xs font-mono-num text-right border border-slate-300 rounded bg-white"
              />
            </div>
            <input
              type="range"
              aria-label="Letter overlap slider"
              min={-15}
              max={30}
              step={0.5}
              value={clamp(settings.normalOverlapPx, -15, 30)}
              onChange={(e) =>
                onSettingsChange({
                  ...settings,
                  normalOverlapPx: Number(e.target.value),
                })
              }
              className="w-full accent-blue-700 cursor-pointer"
            />
            <p className="text-[11px] text-slate-400 mt-1">
              Uniform overlap applied across all uppercase & lowercase letters (default 6px)
            </p>
          </div>

          {/* 3. Auto vertical junction align */}
          <div>
            <span className="block text-xs font-semibold text-slate-700 mb-2">
              Vertical Alignment
            </span>
            <button
              type="button"
              aria-pressed={settings.autoAlignVertical}
              onClick={() =>
                onSettingsChange({
                  ...settings,
                  autoAlignVertical: !settings.autoAlignVertical,
                })
              }
              className={`w-full px-3 py-1.5 text-xs font-medium rounded-lg border inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                settings.autoAlignVertical
                  ? 'bg-blue-700 text-white border-blue-700'
                  : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200/70'
              }`}
            >
              <Link2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                {settings.autoAlignVertical
                  ? 'Guide + Endpoint Snap ON'
                  : '3-Line Guide Alignment'}
              </span>
            </button>
            <p className="text-[11px] text-slate-400 mt-1.5 leading-snug">
              Aligns to guides while gently smoothing connection seams
            </p>
          </div>

          {/* 4. Capital Height (True-to-Scale PDF & Group Scale) */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <label
                htmlFor="studio-capital-height-slider"
                className="text-xs font-semibold text-slate-700"
              >
                Capital Height
              </label>
              <div className="flex items-center gap-2">
                {Math.abs(capitalHeightInches - DEFAULT_CAPITAL_HEIGHT_INCHES) >= 0.05 && (
                  <button
                    type="button"
                    onClick={() =>
                      onSettingsChange({
                        ...settings,
                        capitalHeightInches: DEFAULT_CAPITAL_HEIGHT_INCHES,
                      })
                    }
                    className="text-[11px] font-medium text-blue-700 hover:underline cursor-pointer"
                  >
                    Reset 5.0 in
                  </button>
                )}
                <span className="text-xs font-mono-num font-semibold text-slate-800">
                  {capitalHeightInches.toFixed(1)} in ({capitalHeightCm} cm)
                </span>
              </div>
            </div>
            <input
              id="studio-capital-height-slider"
              type="range"
              min={MIN_CAPITAL_HEIGHT_INCHES}
              max={MAX_CAPITAL_HEIGHT_INCHES}
              step={0.1}
              value={capitalHeightInches}
              onChange={(e) =>
                onSettingsChange({
                  ...settings,
                  capitalHeightInches: Number(e.target.value),
                })
              }
              className="w-full accent-blue-700 cursor-pointer"
            />
            <div className="flex justify-between text-[11px] text-slate-400 mt-1 font-mono-num">
              <span>{MIN_CAPITAL_HEIGHT_INCHES.toFixed(1)} in</span>
              <span>{DEFAULT_CAPITAL_HEIGHT_INCHES.toFixed(1)} in</span>
              <span>{MAX_CAPITAL_HEIGHT_INCHES.toFixed(1)} in</span>
            </div>
          </div>

          {/* 5. Layer order */}
          <div>
            <span className="block text-xs font-semibold text-slate-700 mb-2">
              Layer Order
            </span>
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() =>
                  onSettingsChange({ ...settings, layerOrder: 'earlier-on-top' })
                }
                className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer flex items-center justify-center gap-1 ${
                  settings.layerOrder === 'earlier-on-top'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Left on Top</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onSettingsChange({ ...settings, layerOrder: 'later-on-top' })
                }
                className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer flex items-center justify-center gap-1 ${
                  settings.layerOrder === 'later-on-top'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Right on Top</span>
              </button>
            </div>
          </div>

          {/* 6. Paper size */}
          <div>
            <span className="block text-xs font-semibold text-slate-700 mb-2">
              PDF Paper Size
            </span>
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
              {paperOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() =>
                    onSettingsChange({ ...settings, paperSize: opt.value })
                  }
                  className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    settings.paperSize === opt.value
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-400 mt-1.5 leading-snug">
              {settings.paperSize === 'a4-landscape'
                ? '100% actual size on A4 Landscape (auto-splits only if wider than 1 sheet)'
                : '100% actual size on US Letter 11×8.5 in (auto-splits only if wider than 1 sheet)'}
            </p>
          </div>

          {settings.showGuides && (
            <div className="sm:col-span-2 lg:col-span-3 pt-3 border-t border-slate-100">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="studio-lowercase-bottom-guide-slider"
                  className="text-xs font-semibold text-slate-700 flex items-center gap-2"
                >
                  <span
                    className="w-4 border-t border-dotted border-slate-500 inline-block"
                    aria-hidden="true"
                  />
                  <span>Lowercase Bottom Guide (Extra Dotted Line)</span>
                </label>
                <div className="flex items-center gap-2.5">
                  {Math.abs(lowercaseBottomLineY - defaultLowercaseBottomLineY) >= 0.005 && (
                    <button
                      type="button"
                      onClick={() =>
                        onSettingsChange({
                          ...settings,
                          guideLines: {
                            ...safeGuideLines,
                            lowercaseBottomLineY: defaultLowercaseBottomLineY,
                          },
                          guideLinesCustomized: true,
                        })
                      }
                      className="text-[11px] font-medium text-blue-700 hover:underline cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                  <span className="text-xs font-mono-num font-semibold text-slate-700">
                    {Math.round(
                      ((lowercaseBottomLineY - safeGuideLines.topLineY) /
                        Math.max(
                          0.01,
                          safeGuideLines.baselineY - safeGuideLines.topLineY
                        )) *
                        100
                    )}
                    %
                  </span>
                </div>
              </div>
              <input
                id="studio-lowercase-bottom-guide-slider"
                type="range"
                min={safeGuideLines.topLineY + 0.04}
                max={Math.max(
                  safeGuideLines.topLineY + 0.05,
                  safeGuideLines.baselineY - 0.02
                )}
                step={0.002}
                value={lowercaseBottomLineY}
                onChange={(e) =>
                  onSettingsChange({
                    ...settings,
                    guideLines: {
                      ...safeGuideLines,
                      lowercaseBottomLineY:
                        Math.round(Number(e.target.value) * 10000) / 10000,
                    },
                    guideLinesCustomized: true,
                  })
                }
                className="w-full accent-slate-700 cursor-pointer"
              />
              <p className="text-[11px] text-slate-500 mt-1">
                Drag the slider or drag the extra dotted line directly on the preview to set your lowercase bottom guide (reflected in Preview, Print & PDF).
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4 pt-4 border-t border-slate-100 print:hidden">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 sm:gap-6 items-start">
            {/* Customer-facing Capital Height (Size / Scale) Slider */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <label
                  htmlFor="capital-height-slider"
                  className="text-xs font-semibold text-slate-700"
                >
                  Capital Height (Size / Scale)
                </label>
                <div className="flex items-center gap-2">
                  {Math.abs(capitalHeightInches - DEFAULT_CAPITAL_HEIGHT_INCHES) >= 0.05 && (
                    <button
                      type="button"
                      onClick={() =>
                        onSettingsChange({
                          ...settings,
                          capitalHeightInches: DEFAULT_CAPITAL_HEIGHT_INCHES,
                        })
                      }
                      className="text-[11px] font-medium text-blue-700 hover:underline cursor-pointer"
                    >
                      Reset 5.0 in
                    </button>
                  )}
                  <span className="text-xs font-mono-num font-semibold text-slate-800">
                    {capitalHeightInches.toFixed(1)} in ({capitalHeightCm} cm)
                  </span>
                </div>
              </div>
              <input
                id="capital-height-slider"
                type="range"
                min={MIN_CAPITAL_HEIGHT_INCHES}
                max={MAX_CAPITAL_HEIGHT_INCHES}
                step={0.1}
                value={capitalHeightInches}
                onChange={(e) =>
                  onSettingsChange({
                    ...settings,
                    capitalHeightInches: Number(e.target.value),
                  })
                }
                className="w-full accent-blue-700 cursor-pointer"
              />
              <div className="flex justify-between text-[11px] text-slate-400 mt-1 font-mono-num">
                <span>{MIN_CAPITAL_HEIGHT_INCHES.toFixed(1)} in</span>
                <span>{DEFAULT_CAPITAL_HEIGHT_INCHES.toFixed(1)} in (Default)</span>
                <span>{MAX_CAPITAL_HEIGHT_INCHES.toFixed(1)} in (18 cm)</span>
              </div>
            </div>

            {/* Customer-facing PDF Paper Size */}
            <div>
              <span className="block text-xs font-semibold text-slate-700 mb-2">
                PDF Paper Size
              </span>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                {paperOptions.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      onSettingsChange({ ...settings, paperSize: opt.value })
                    }
                    className={`px-2 sm:px-3 py-2 sm:py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      settings.paperSize === opt.value
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5 leading-snug">
                {settings.paperSize === 'a4-landscape'
                  ? '100% actual size on A4 Landscape (auto-splits only if wider than 1 sheet).'
                  : '100% actual size on US Letter Landscape (11 × 8.5 in). Auto-splits only if wider than 1 sheet.'}
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
