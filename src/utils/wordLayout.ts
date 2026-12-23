import {
  AnchorPoint,
  BASE_PREVIEW_GLYPH_HEIGHT,
  CharAdjustmentMap,
  DEFAULT_GLYPH_BASELINE_Y,
  DEFAULT_NOTEBOOK_GUIDE_LINES,
  GlyphEntry,
  GlyphMap,
  GlyphMetrics,
  LETTERS,
  LayoutSettings,
  LetterKey,
  NotebookGuideLines,
} from '../types/glyph';
import {
  createFallbackMetrics,
  deriveDefaultGuidePlacement,
  getHorizontalEdgeAtY,
  getRightEdgeInYRange,
  normalizeGuideLines,
  resolveLowercaseBottomLineY,
} from './imageProcessing';

export interface PlacedGlyphItem {
  index: number;
  char: string;
  kind: 'glyph' | 'missing' | 'space';
  glyph?: GlyphEntry;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  canAdjustX: boolean;
  offsetX: number;
  offsetY: number;
  /** Normalized coordinates inside the glyph box */
  entryPoint: AnchorPoint;
  exitPoint: AnchorPoint;
  /** Suggested offsetY (%) to align this glyph's left entry point with the previous glyph's right exit point */
  suggestedAlignOffsetY: number | null;
}

export interface GuideLines {
  /** Top solid line (0% visual reference) in layout coordinates */
  capLineY: number;
  /** 1st middle dotted line (25% visual reference) in layout coordinates */
  firstMidLineY: number;
  /** 2nd middle dotted line (50% visual reference) in layout coordinates */
  secondMidLineY: number;
  /** 3rd middle dotted line (75% visual reference) in layout coordinates */
  thirdMidLineY: number;
  /** Bottom red solid baseline (100% visual reference) in layout coordinates */
  baselineY: number;
  /** Movable extra dotted line for lowercase bottom visual reference in layout coordinates */
  lowercaseBottomLineY: number;
}

export interface ComputedWordLayout {
  items: PlacedGlyphItem[];
  guides: GuideLines;
  notebookHeight: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  totalWidth: number;
  totalHeight: number;
  missingLetters: LetterKey[];
  unsupportedChars: string[];
  glyphCount: number;
}

const LETTER_SET = new Set<string>(LETTERS);
const SPECIAL_ENTRY_LETTERS = new Set<LetterKey>(['i', 'j', 't']);

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function getEffectiveMetrics(entry?: GlyphEntry): GlyphMetrics {
  if (entry?.metrics) {
    return entry.metrics;
  }
  return createFallbackMetrics();
}

function resolveGuideLines(settings: LayoutSettings): NotebookGuideLines {
  return normalizeGuideLines(settings.guideLines);
}

/**
 * Computes word layout where:
 * 1. Every registered PNG glyph is scaled by one single common multiplier
 *    applied identically to its actual PNG pixel width & height (zero per-letter or
 *    per-category height stretching).
 * 2. The 4 guide lines (top solid, upper middle dotted, lower middle dotted, bottom red baseline)
 *    are purely visual reference guides and never stretch, shrink, or move any glyph.
 * 3. Layer order places earlier (left) letters on top by default.
 */
export function computeWordLayout(
  rawText: string,
  glyphs: GlyphMap,
  settings: LayoutSettings,
  renderScale = 1,
  adjustments: CharAdjustmentMap = {}
): ComputedWordLayout {
  const items: PlacedGlyphItem[] = [];
  const missingSet = new Set<LetterKey>();
  const unsupportedSet = new Set<string>();

  const notebookHeight = BASE_PREVIEW_GLYPH_HEIGHT * renderScale;
  const notebookGuides = resolveGuideLines(settings);

  // Visual-only 5 guide line Y positions (never used to resize glyphs)
  const capLineY = notebookGuides.topLineY * notebookHeight;
  const firstMidLineY = notebookGuides.firstMidLineY * notebookHeight;
  const secondMidLineY = notebookGuides.secondMidLineY * notebookHeight;
  const thirdMidLineY = notebookGuides.thirdMidLineY * notebookHeight;
  const baselineLineY = notebookGuides.baselineY * notebookHeight;
  const lowercaseBottomLineY =
    resolveLowercaseBottomLineY(notebookGuides) * notebookHeight;

  // Dynamic connection reference height: the current Y coordinate of the 3rd line from bottom (middle dotted line)
  const connectionLineY = secondMidLineY;

  // Fixed baseline coordinate for glyph placement (independent of guide line dragging)
  const wordBaselineY = DEFAULT_GLYPH_BASELINE_Y * notebookHeight;

  // One single common multiplier across all registered PNG images
  let maxRegisteredHeight = 0;
  for (const letter of LETTERS) {
    const g = glyphs[letter];
    if (g && g.height > maxRegisteredHeight) {
      maxRegisteredHeight = g.height;
    }
  }
  const referenceMaxHeight =
    maxRegisteredHeight > 0 ? maxRegisteredHeight : BASE_PREVIEW_GLYPH_HEIGHT;
  const commonScale = (notebookHeight * 0.78) / referenceMaxHeight;

  let cursorX = 0;
  let prevPlaced: {
    item: PlacedGlyphItem;
    baseY: number;
    exitPoint: AnchorPoint;
  } | null = null;
  let glyphCount = 0;

  const totalChars = rawText.length;

  for (let i = 0; i < totalChars; i++) {
    const ch = rawText[i];

    if (ch === ' ' || ch === '\u3000') {
      const gapWidth = Math.round(
        notebookHeight * 0.6 * 0.55 * (settings.wordGapPercent / 100)
      );
      items.push({
        index: i,
        char: ' ',
        kind: 'space',
        x: cursorX,
        y: notebookHeight * DEFAULT_NOTEBOOK_GUIDE_LINES.topLineY,
        width: gapWidth,
        height: notebookHeight * 0.6,
        zIndex: 0,
        canAdjustX: false,
        offsetX: 0,
        offsetY: 0,
        entryPoint: { x: 0, y: 0.5 },
        exitPoint: { x: 1, y: 0.5 },
        suggestedAlignOffsetY: null,
      });
      cursorX += gapWidth;
      prevPlaced = null;
      continue;
    }

    if (!LETTER_SET.has(ch)) {
      if (ch.trim() !== '') {
        unsupportedSet.add(ch);
      }
      continue;
    }

    const letter = ch as LetterKey;
    const entry = glyphs[letter];
    const currMetrics = getEffectiveMetrics(entry);

    const guideOffsetX = entry?.guideCustomized ? (entry.guideOffsetX ?? 0) : 0;

    let itemHeight: number;
    let itemWidth: number;
    let baseTopY: number;

    if (entry) {
      const rawW = entry.width > 0 ? entry.width : BASE_PREVIEW_GLYPH_HEIGHT;
      const rawH = entry.height > 0 ? entry.height : BASE_PREVIEW_GLYPH_HEIGHT;
      itemWidth = rawW * commonScale;
      itemHeight = rawH * commonScale;

      const baselineRatio =
  entry.guideCustomized && typeof entry.baselineY === 'number'
    ? entry.baselineY
    : deriveDefaultGuidePlacement(letter, currMetrics).baselineY;

      baseTopY = wordBaselineY - baselineRatio * itemHeight + itemHeight * 0.06;
    } else {
      itemHeight = notebookHeight * 0.52;
      itemWidth = Math.round(itemHeight * 0.72);
      baseTopY = wordBaselineY - itemHeight;
      missingSet.add(letter);
    }

    const adj = adjustments[letter];
    const canAdjustX = prevPlaced !== null;
    const offsetX = adj?.offsetX ?? entry?.previewOffsetX ?? 0;
    const offsetY = adj?.offsetY ?? entry?.previewOffsetY ?? 0;

    const baseGuideLocalY = clamp(
      (connectionLineY - baseTopY) / Math.max(1, itemHeight),
      0,
      1
    );

    // 1. Vertical placement:
    // Anchor at the fixed baseline; if autoAlignVertical is ON, apply a bounded
    // junction nudge so entry/exit seams meet smoothly without staircasing repeated letters.
    let baseY = baseTopY;
    let suggestedAlignOffsetY: number | null = null;

    if (prevPlaced) {
      const prevExitWorldY =
        prevPlaced.item.y + prevPlaced.exitPoint.y * prevPlaced.item.height;
      const anchorAlignedY = prevExitWorldY - baseGuideLocalY * itemHeight;

      if (settings.autoAlignVertical) {
        const refPrevY =
          prevPlaced.item.char === letter ? prevPlaced.baseY : prevPlaced.item.y;
        const refExitY = refPrevY + prevPlaced.exitPoint.y * prevPlaced.item.height;
        const refAlignedY = refExitY - baseGuideLocalY * itemHeight;
        const maxJunctionSnap = Math.max(4 * renderScale, itemHeight * 0.05);
        baseY =
          baseTopY +
          clamp(refAlignedY - baseTopY, -maxJunctionSnap, maxJunctionSnap);
      }

      const rawSuggested = ((anchorAlignedY - baseY) / notebookHeight) * 100;
      suggestedAlignOffsetY = clamp(Math.round(rawSuggested * 2) / 2, -50, 50);
    }

    const y = baseY + (offsetY / 100) * notebookHeight;

    // Detect exit right edge from the 3rd-from-bottom guide line (secondMidLineY) down to the baseline,
    // so wide upper crossbars/flourishes (e.g. 'T', 'F') are ignored while lower exit upturns (e.g. 'T', 'h', 'l', 'e')
    // are accurately captured.
    // Special rule for 'i', 'j', 't' when following another glyph: ignore wide top dots/crossbars or bottom loops
    // and anchor their left entry tip directly at the 3rd-from-bottom guide line height (secondMidLineY).
    const currGuideLocalY = clamp(
      (connectionLineY - y) / Math.max(1, itemHeight),
      0,
      1
    );
    const currBaselineLocalY = clamp(
      (baselineLineY - y) / Math.max(1, itemHeight) + 0.02,
      currGuideLocalY,
      1
    );
    const useGuideEntryEdge =
      Boolean(entry) && prevPlaced !== null && SPECIAL_ENTRY_LETTERS.has(letter);
    const entryX = useGuideEntryEdge
      ? getHorizontalEdgeAtY(currMetrics, currGuideLocalY, 'left', {
          exactRow: true,
          preferDownward: true,
        })
      : currMetrics.inkLeft;
    const exitX = entry
      ? getRightEdgeInYRange(
          currMetrics,
          currGuideLocalY,
          currBaselineLocalY,
          currGuideLocalY
        )
      : currMetrics.inkRight;
    const currEntryPoint: AnchorPoint = {
      x: entryX,
      y: currGuideLocalY,
    };
    const currExitPoint: AnchorPoint = {
      x: exitX,
      y: currGuideLocalY,
    };

    // 2. Horizontal placement:
    // Align visible left ink edge at word start / after spaces, and overlap all adjacent glyphs
    // uniformly along the live middle dotted guide line (secondMidLineY).
    const leadingInkX = entry ? currMetrics.inkLeft * itemWidth : 0;
    let x = cursorX - leadingInkX + guideOffsetX * notebookHeight;

    if (prevPlaced) {
      const prevExitWorldX =
        prevPlaced.item.x + prevPlaced.exitPoint.x * prevPlaced.item.width;
      const customShiftPx = (offsetX / 100) * notebookHeight;
      const unitToPx = 1 * renderScale;
      const extraLetterOverlapPx = letter === 'o' ? 4 * unitToPx : letter === 'j' ? -4 * unitToPx : letter === 't' ? -2 * unitToPx : 0;
      const overlapPx =
        entry && prevPlaced.item.kind === 'glyph'
          ? settings.normalOverlapPx * unitToPx + extraLetterOverlapPx
          : 0;

      x =
        prevExitWorldX -
        currEntryPoint.x * itemWidth +
        guideOffsetX * notebookHeight +
        customShiftPx -
        overlapPx;
    }

    const zIndex =
      settings.layerOrder === 'later-on-top' ? i + 1 : totalChars - i;

    const placedItem: PlacedGlyphItem = {
      index: i,
      char: letter,
      kind: entry ? 'glyph' : 'missing',
      glyph: entry,
      x,
      y,
      width: itemWidth,
      height: itemHeight,
      zIndex,
      canAdjustX,
      offsetX,
      offsetY,
      entryPoint: currEntryPoint,
      exitPoint: currExitPoint,
      suggestedAlignOffsetY,
    };

    items.push(placedItem);

    if (entry) {
      glyphCount++;
    }

    const trailingInkX = entry ? currMetrics.inkRight * itemWidth : itemWidth;
    cursorX = Math.max(cursorX, x + trailingInkX);
    prevPlaced = {
      item: placedItem,
      baseY,
      exitPoint: currExitPoint,
    };
  }

  const drawableGlyphs = items.filter((item) => item.kind !== 'space');

  const minX =
    drawableGlyphs.length > 0
      ? Math.min(
          ...drawableGlyphs.map(
            (i) =>
              i.x +
              (i.kind === 'glyph'
                ? getEffectiveMetrics(i.glyph).inkLeft * i.width
                : 0) -
              6 * renderScale
          )
        )
      : 0;
  const maxX =
    drawableGlyphs.length > 0
      ? Math.max(
          cursorX + 6 * renderScale,
          ...drawableGlyphs.map(
            (i) =>
              i.x +
              (i.kind === 'glyph'
                ? getEffectiveMetrics(i.glyph).inkRight * i.width
                : i.width) +
              6 * renderScale
          )
        )
      : 0;

  // Frame bounds tightly around the 3 guide lines and visible glyph ink (ignoring empty PNG padding)
  const minY =
    drawableGlyphs.length > 0
      ? Math.min(
          0,
          capLineY - 12 * renderScale,
          ...drawableGlyphs.map(
            (i) => i.y + getEffectiveMetrics(i.glyph).inkTop * i.height - 8 * renderScale
          )
        )
      : 0;
  const maxY =
    drawableGlyphs.length > 0
      ? Math.max(
          notebookHeight,
          baselineLineY + 14 * renderScale,
          ...drawableGlyphs.map(
            (i) => i.y + getEffectiveMetrics(i.glyph).inkBottom * i.height + 10 * renderScale
          )
        )
      : notebookHeight;

  return {
    items,
    guides: {
      capLineY,
      firstMidLineY,
      secondMidLineY,
      thirdMidLineY,
      baselineY: baselineLineY,
      lowercaseBottomLineY,
    },
    notebookHeight,
    minX,
    maxX,
    minY,
    maxY,
    totalWidth: Math.max(0, maxX - minX),
    totalHeight: Math.max(notebookHeight, maxY - minY),
    missingLetters: Array.from(missingSet),
    unsupportedChars: Array.from(unsupportedSet),
    glyphCount,
  };
}
