import {
  AnchorPoint,
  DEFAULT_GLYPH_BASELINE_Y,
  DEFAULT_GLYPH_SCALE,
  DEFAULT_NOTEBOOK_GUIDE_LINES,
  DESCENDER_ROUND_LOWER_LETTERS,
  DESCENDER_TAIL_LOWER_LETTERS,
  GlyphEntry,
  GlyphMap,
  GlyphMetrics,
  LETTERS,
  LetterKey,
  NotebookGuideLines,
  TALL_LOWER_LETTERS,
  UPPER_LETTERS,
  X_HEIGHT_LOWER_LETTERS,
} from '../types/glyph';

const SILHOUETTE_BUCKETS = 64;
const ANALYSIS_HEIGHT = 128;
const ALPHA_THRESHOLD = 24;

export function isPngFile(file: File): boolean {
  return (
    file.type === 'image/png' ||
    file.name.toLowerCase().endsWith('.png')
  );
}

export function detectLetterFromFilename(fileName: string): LetterKey | null {
  const base = fileName.replace(/\.png$/i, '').trim();

  if (/^[a-zA-Z]$/.test(base)) {
    return base as LetterKey;
  }

  const hasLowerHint = /(?:^|[^a-zA-Z])(lower|small|lc|mini|komoji)(?:[^a-zA-Z]|$)|小文字/i.test(base);
  const hasUpperHint = /(?:^|[^a-zA-Z])(upper|cap|capital|uc|big|oomoji)(?:[^a-zA-Z]|$)|大文字/i.test(base);

  const tokens = base.split(/[^a-zA-Z]+/).filter(Boolean);
  const singleLetterTokens = tokens.filter((t) => /^[a-zA-Z]$/.test(t));

  if (singleLetterTokens.length >= 1) {
    const picked = singleLetterTokens[singleLetterTokens.length - 1];
    if (hasLowerHint && !hasUpperHint) {
      return picked.toLowerCase() as LetterKey;
    }
    if (hasUpperHint && !hasLowerHint) {
      return picked.toUpperCase() as LetterKey;
    }
    return picked as LetterKey;
  }

  return null;
}

export function createFallbackMetrics(): GlyphMetrics {
  return {
    inkLeft: 0,
    inkRight: 1,
    inkTop: 0,
    inkBottom: 1,
    leftEntryY: 0.5,
    rightExitY: 0.5,
    strokeRatioY: 0.14,
    rowLeft: new Array(SILHOUETTE_BUCKETS).fill(0),
    rowRight: new Array(SILHOUETTE_BUCKETS).fill(1),
  };
}

export function deriveDefaultAnchors(metrics: GlyphMetrics): {
  entryPoint: AnchorPoint;
  exitPoint: AnchorPoint;
} {
  const inkSpan = Math.max(0.05, metrics.inkRight - metrics.inkLeft);
  const tipInset = Math.min(0.006, inkSpan * 0.01);
  return {
    entryPoint: {
      x: Math.min(1, Math.max(0, Number((metrics.inkLeft + tipInset).toFixed(4)))),
      y: Math.min(1, Math.max(0, Number(metrics.leftEntryY.toFixed(4)))),
    },
    exitPoint: {
      x: Math.min(1, Math.max(0, Number((metrics.inkRight - tipInset).toFixed(4)))),
      y: Math.min(1, Math.max(0, Number(metrics.rightExitY.toFixed(4)))),
    },
  };
}

/**
 * Samples the horizontal ink edge (left or right) near a given normalized Y [0, 1]
 * using the 64-bucket silhouette, falling back to the nearest active row or inkLeft/inkRight.
 */
export function getHorizontalEdgeAtY(
  metrics: GlyphMetrics,
  normalizedY: number,
  side: 'left' | 'right',
  options?: { exactRow?: boolean; preferDownward?: boolean }
): number {
  const rows = side === 'left' ? metrics.rowLeft : metrics.rowRight;
  const fallback = side === 'left' ? metrics.inkLeft : metrics.inkRight;
  if (!Array.isArray(rows) || rows.length === 0) {
    return fallback;
  }

  const clampedY = Math.min(1, Math.max(0, normalizedY));
  const centerIdx = Math.min(
    rows.length - 1,
    Math.max(0, Math.round(clampedY * (rows.length - 1)))
  );

  if (options?.exactRow) {
    if (rows[centerIdx] >= 0) {
      return rows[centerIdx];
    }
  } else {
    let found = false;
    let best = side === 'left' ? 1 : 0;
    const localRadius = 2;

    for (
      let idx = Math.max(0, centerIdx - localRadius);
      idx <= Math.min(rows.length - 1, centerIdx + localRadius);
      idx++
    ) {
      const val = rows[idx];
      if (val >= 0) {
        if (!found) {
          best = val;
          found = true;
        } else {
          best = side === 'left' ? Math.min(best, val) : Math.max(best, val);
        }
      }
    }

    if (found) {
      return best;
    }
  }

  const startOffset = options?.exactRow ? 1 : 3;
  for (let d = startOffset; d < rows.length; d++) {
    const up = centerIdx - d;
    const down = centerIdx + d;
    if (options?.preferDownward) {
      if (down < rows.length && rows[down] >= 0) {
        return rows[down];
      }
      if (up >= 0 && rows[up] >= 0) {
        return rows[up];
      }
    } else {
      if (up >= 0 && rows[up] >= 0) {
        return rows[up];
      }
      if (down < rows.length && rows[down] >= 0) {
        return rows[down];
      }
    }
  }

  return fallback;
}

/**
 * Finds the rightmost ink edge within a vertical band [startNormalizedY, endNormalizedY]
 * (e.g., from the 3rd-from-bottom guide line down to the baseline), ignoring wide upper
 * crossbars or top flourishes (such as on 'T' or 'F') while preserving lower exit tails
 * (such as on 'h', 'l', 'e', 'T').
 */
export function getRightEdgeInYRange(
  metrics: GlyphMetrics,
  startNormalizedY: number,
  endNormalizedY: number,
  fallbackY: number
): number {
  const rows = metrics.rowRight;
  if (!Array.isArray(rows) || rows.length === 0) {
    return metrics.inkRight;
  }

  const loY = Math.min(startNormalizedY, endNormalizedY);
  const hiY = Math.max(startNormalizedY, endNormalizedY);
  const startIdx = Math.min(
    rows.length - 1,
    Math.max(0, Math.floor(loY * (rows.length - 1)))
  );
  const endIdx = Math.min(
    rows.length - 1,
    Math.max(startIdx, Math.ceil(hiY * (rows.length - 1)))
  );

  let found = false;
  let maxRight = 0;
  for (let idx = startIdx; idx <= endIdx; idx++) {
    const val = rows[idx];
    if (val >= 0) {
      if (!found || val > maxRight) {
        maxRight = val;
        found = true;
      }
    }
  }

  if (found) {
    return maxRight;
  }

  return getHorizontalEdgeAtY(metrics, fallbackY, 'right');
}

export function getMainInkBand(metrics: GlyphMetrics): { top: number; bottom: number } {
  const rows = metrics.rowLeft;
  if (!Array.isArray(rows) || rows.length === 0) {
    return { top: metrics.inkTop, bottom: metrics.inkBottom };
  }

  let bestStart = -1;
  let bestEnd = -1;
  let bestLen = 0;
  let totalActive = 0;

  let curStart = -1;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i] >= 0) {
      totalActive++;
      if (curStart === -1) curStart = i;
    } else if (curStart !== -1) {
      const len = i - curStart;
      if (len > bestLen) {
        bestLen = len;
        bestStart = curStart;
        bestEnd = i - 1;
      }
      curStart = -1;
    }
  }
  if (curStart !== -1) {
    const len = rows.length - curStart;
    if (len > bestLen) {
      bestLen = len;
      bestStart = curStart;
      bestEnd = rows.length - 1;
    }
  }

  if (bestStart >= 0 && totalActive > 0 && bestLen / totalActive >= 0.55) {
    const bandTop = Math.max(metrics.inkTop, bestStart / rows.length);
    const bandBottom = Math.min(metrics.inkBottom, (bestEnd + 1) / rows.length);
    if (bandBottom > bandTop) {
      return { top: bandTop, bottom: bandBottom };
    }
  }

  return { top: metrics.inkTop, bottom: metrics.inkBottom };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

function roundGuideRatio(val: number): number {
  return Math.round(val * 10000) / 10000;
}

function clampGuide(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function resolveLowercaseBottomLineY(
  guideLines: Pick<NotebookGuideLines, 'topLineY' | 'baselineY' | 'lowercaseBottomLineY'>
): number {
  const safeTop = clampGuide(guideLines.topLineY, 0.02, 0.84);
  const safeBase = clampGuide(guideLines.baselineY, safeTop + 0.12, 0.96);
  const fallback = roundGuideRatio(safeTop + (safeBase - safeTop) * 0.75);
  if (
    typeof guideLines.lowercaseBottomLineY === 'number' &&
    Number.isFinite(guideLines.lowercaseBottomLineY)
  ) {
    return roundGuideRatio(
      clampGuide(guideLines.lowercaseBottomLineY, safeTop + 0.04, safeBase - 0.02)
    );
  }
  return fallback;
}

export function computeQuarteredGuideLines(
  topLineY: number,
  baselineY: number,
  lowercaseBottomLineY?: number
): NotebookGuideLines {
  const safeTop = clampGuide(topLineY, 0.02, 0.84);
  const safeBase = clampGuide(baselineY, safeTop + 0.12, 0.96);
  const span = safeBase - safeTop;
  return {
    topLineY: roundGuideRatio(safeTop),
    firstMidLineY: roundGuideRatio(safeTop + span * 0.25),
    secondMidLineY: roundGuideRatio(safeTop + span * 0.5),
    thirdMidLineY: roundGuideRatio(safeTop + span * 0.75),
    baselineY: roundGuideRatio(safeBase),
    lowercaseBottomLineY: resolveLowercaseBottomLineY({
      topLineY: safeTop,
      baselineY: safeBase,
      lowercaseBottomLineY,
    }),
  };
}

export function normalizeGuideLines(
  raw?: Partial<NotebookGuideLines> | null
): NotebookGuideLines {
  if (
    !raw ||
    typeof raw.topLineY !== 'number' ||
    !Number.isFinite(raw.topLineY) ||
    typeof raw.baselineY !== 'number' ||
    !Number.isFinite(raw.baselineY)
  ) {
    return { ...DEFAULT_NOTEBOOK_GUIDE_LINES };
  }

  const topLineY = clampGuide(raw.topLineY, 0.02, 0.84);
  const baselineY = clampGuide(raw.baselineY, topLineY + 0.12, 0.96);
  const lowercaseBottomLineY = resolveLowercaseBottomLineY({
    topLineY,
    baselineY,
    lowercaseBottomLineY: raw.lowercaseBottomLineY,
  });

  if (
    typeof raw.firstMidLineY === 'number' &&
    Number.isFinite(raw.firstMidLineY) &&
    typeof raw.secondMidLineY === 'number' &&
    Number.isFinite(raw.secondMidLineY) &&
    typeof raw.thirdMidLineY === 'number' &&
    Number.isFinite(raw.thirdMidLineY)
  ) {
    const firstMidLineY = clampGuide(
      raw.firstMidLineY,
      topLineY + 0.025,
      baselineY - 0.075
    );
    const secondMidLineY = clampGuide(
      raw.secondMidLineY,
      firstMidLineY + 0.025,
      baselineY - 0.05
    );
    const thirdMidLineY = clampGuide(
      raw.thirdMidLineY,
      secondMidLineY + 0.025,
      baselineY - 0.025
    );
    return {
      topLineY: roundGuideRatio(topLineY),
      firstMidLineY: roundGuideRatio(firstMidLineY),
      secondMidLineY: roundGuideRatio(secondMidLineY),
      thirdMidLineY: roundGuideRatio(thirdMidLineY),
      baselineY: roundGuideRatio(baselineY),
      lowercaseBottomLineY,
    };
  }

  return computeQuarteredGuideLines(topLineY, baselineY, lowercaseBottomLineY);
}

const UPPER_SET = new Set<LetterKey>(UPPER_LETTERS);

export function estimateLibraryXHeightRatio(
  glyphs: GlyphMap,
  fallbackRatio = 0.54
): number {
  const capHeights: number[] = [];
  const xHeights: number[] = [];

  for (const letter of LETTERS) {
    const entry = glyphs[letter];
    if (!entry || !entry.metrics || entry.height <= 0) continue;
    const band = getMainInkBand(entry.metrics);
    const inkPx = (band.bottom - band.top) * entry.height;
    if (inkPx <= 4) continue;

    if (UPPER_SET.has(letter) || TALL_LOWER_LETTERS.has(letter)) {
      capHeights.push(inkPx);
    } else if (X_HEIGHT_LOWER_LETTERS.has(letter)) {
      xHeights.push(inkPx);
    }
  }

  if (capHeights.length > 0 && xHeights.length > 0) {
    const medCap = median(capHeights);
    const medX = median(xHeights);
    if (medCap > 0) {
      const ratio = medX / medCap;
      if (ratio >= 0.35 && ratio <= 0.78) {
        return ratio;
      }
    }
  }
  return fallbackRatio;
}

export function deriveDefaultGuidePlacement(
  letter?: LetterKey,
  metrics?: GlyphMetrics,
  xHeightToCapRatio = 0.54
): {
  baselineY: number;
  notebookScale: number;
  guideOffsetX: number;
} {
  if (!letter || !metrics) {
    return {
      baselineY: DEFAULT_GLYPH_BASELINE_Y,
      notebookScale: DEFAULT_GLYPH_SCALE,
      guideOffsetX: 0,
    };
  }

  const band = getMainInkBand(metrics);
  if (DESCENDER_ROUND_LOWER_LETTERS.has(letter)) {
    // Round descender body sits on baseline while tail drops below
    const estBodyBottom = Math.min(
      band.bottom,
      band.top + (band.bottom - band.top) * 0.68
    );
    return {
      baselineY: estBodyBottom,
      notebookScale: DEFAULT_GLYPH_SCALE,
      guideOffsetX: 0,
    };
  }

  if (letter === 'j') {
    const estBodyBottom = Math.min(
      band.bottom,
      band.top + (band.bottom - band.top) * 0.72
    );
    return {
      baselineY: estBodyBottom,
      notebookScale: DEFAULT_GLYPH_SCALE,
      guideOffsetX: 0,
    };
  }
  const isUpper = typeof letter === 'string' && /^[A-Z]$/.test(letter);
  const isLower = typeof letter === 'string' && /^[a-z]$/.test(letter);
  if (isUpper) {
    return {
      baselineY: 1,
      notebookScale: DEFAULT_GLYPH_SCALE,
      guideOffsetX: 0,
    };
  }
  if (isLower) {
    return {
      baselineY: Math.min(band.bottom, 0.88),
      notebookScale: DEFAULT_GLYPH_SCALE,
      guideOffsetX: 0,
    };
  }
  void xHeightToCapRatio;
  return {
    baselineY: band.bottom,
    notebookScale: DEFAULT_GLYPH_SCALE,
    guideOffsetX: 0,
  };
}

/**
 * Calibrate the guide lines from the actual registered glyph ink bounds so Top Line,
 * exact center dotted line, movable lowercase guide, and Red Baseline match the font.
 */
export function autoCalibrateGuideLines(glyphs: GlyphMap): NotebookGuideLines {
  let maxRegisteredHeight = 0;
  for (const letter of LETTERS) {
    const g = glyphs[letter];
    if (g && g.height > maxRegisteredHeight) {
      maxRegisteredHeight = g.height;
    }
  }
  const referenceMaxHeight =
    maxRegisteredHeight > 0 ? maxRegisteredHeight : 176;

  const upperTops: number[] = [];
  const tallLowerTops: number[] = [];
  const baselines: number[] = [];

  for (const letter of LETTERS) {
    const entry = glyphs[letter];
    if (!entry) continue;
    const metrics = entry.metrics ?? createFallbackMetrics();
    const rawH = entry.height > 0 ? entry.height : 176;
    const itemHRatio = (rawH / referenceMaxHeight) * 0.78;
    const baselineRatio =
      entry.guideCustomized && typeof entry.baselineY === 'number'
        ? entry.baselineY
        : deriveDefaultGuidePlacement(letter, metrics).baselineY;
    const offsetRatioY = (entry.previewOffsetY ?? 0) / 100;
    const glyphTopRatio =
      DEFAULT_GLYPH_BASELINE_Y - baselineRatio * itemHRatio + offsetRatioY;

    const band = getMainInkBand(metrics);
    const inkTopRatio = glyphTopRatio + metrics.inkTop * itemHRatio;
    const mainBottomRatio = glyphTopRatio + band.bottom * itemHRatio;

    if (UPPER_SET.has(letter)) {
      upperTops.push(inkTopRatio);
      baselines.push(mainBottomRatio);
    } else if (TALL_LOWER_LETTERS.has(letter)) {
      tallLowerTops.push(inkTopRatio);
    } else if (X_HEIGHT_LOWER_LETTERS.has(letter)) {
      baselines.push(mainBottomRatio);
    }
  }

  const topCandidates = upperTops.length > 0 ? upperTops : tallLowerTops;
  if (topCandidates.length === 0 || baselines.length === 0) {
    return computeQuarteredGuideLines(
      DEFAULT_NOTEBOOK_GUIDE_LINES.topLineY,
      DEFAULT_NOTEBOOK_GUIDE_LINES.baselineY
    );
  }

  const calibratedTop = clampGuide(median(topCandidates), 0.02, 0.84);
  const calibratedBase = clampGuide(
    median(baselines),
    calibratedTop + 0.12,
    0.96
  );

  return computeQuarteredGuideLines(calibratedTop, calibratedBase);
}

export function analyzeImageElement(img: HTMLImageElement): GlyphMetrics {
  const natW = Math.max(1, img.naturalWidth || img.width || 128);
  const natH = Math.max(1, img.naturalHeight || img.height || 128);

  const analysisH = ANALYSIS_HEIGHT;
  const analysisW = Math.max(16, Math.min(512, Math.round((natW / natH) * analysisH)));

  const canvas = document.createElement('canvas');
  canvas.width = analysisW;
  canvas.height = analysisH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return createFallbackMetrics();
  }

  ctx.clearRect(0, 0, analysisW, analysisH);
  ctx.drawImage(img, 0, 0, analysisW, analysisH);
  const { data } = ctx.getImageData(0, 0, analysisW, analysisH);

  const rowLeft = new Array<number>(SILHOUETTE_BUCKETS).fill(-1);
  const rowRight = new Array<number>(SILHOUETTE_BUCKETS).fill(-1);

  let minX = analysisW;
  let maxX = -1;
  let minY = analysisH;
  let maxY = -1;

  for (let y = 0; y < analysisH; y++) {
    const bucket = Math.min(
      SILHOUETTE_BUCKETS - 1,
      Math.floor((y * SILHOUETTE_BUCKETS) / analysisH)
    );
    const rowOffset = y * analysisW * 4;

    for (let x = 0; x < analysisW; x++) {
      const alpha = data[rowOffset + x * 4 + 3];
      if (alpha >= ALPHA_THRESHOLD) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        const leftRatio = x / analysisW;
        const rightRatio = (x + 1) / analysisW;
        if (rowLeft[bucket] < 0 || leftRatio < rowLeft[bucket]) {
          rowLeft[bucket] = leftRatio;
        }
        if (rowRight[bucket] < 0 || rightRatio > rowRight[bucket]) {
          rowRight[bucket] = rightRatio;
        }
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return createFallbackMetrics();
  }

  const inkSpanX = maxX - minX + 1;
  const edgeSlice = Math.max(2, Math.round(inkSpanX * 0.06));
  const leftEdgeMaxX = Math.min(maxX, minX + edgeSlice);
  const rightEdgeMinX = Math.max(minX, maxX - edgeSlice);

  let leftYSum = 0;
  let leftYCount = 0;
  let rightYSum = 0;
  let rightYCount = 0;

  const runLengths: number[] = [];

  for (let x = minX; x <= maxX; x++) {
    let currentRun = 0;
    for (let y = minY; y <= maxY; y++) {
      const alpha = data[(y * analysisW + x) * 4 + 3];
      if (alpha >= ALPHA_THRESHOLD) {
        currentRun++;
        if (x <= leftEdgeMaxX) {
          leftYSum += y;
          leftYCount++;
        }
        if (x >= rightEdgeMinX) {
          rightYSum += y;
          rightYCount++;
        }
      } else if (currentRun > 0) {
        runLengths.push(currentRun);
        currentRun = 0;
      }
    }
    if (currentRun > 0) {
      runLengths.push(currentRun);
    }
  }

  let strokeRatioY = 0.14;
  if (runLengths.length > 0) {
    runLengths.sort((a, b) => a - b);
    const medianRun = runLengths[Math.floor(runLengths.length * 0.5)];
    strokeRatioY = Math.min(0.28, Math.max(0.06, medianRun / analysisH));
  }

  return {
    inkLeft: minX / analysisW,
    inkRight: (maxX + 1) / analysisW,
    inkTop: minY / analysisH,
    inkBottom: (maxY + 1) / analysisH,
    leftEntryY: leftYCount > 0 ? leftYSum / leftYCount / analysisH : (minY + maxY) / 2 / analysisH,
    rightExitY: rightYCount > 0 ? rightYSum / rightYCount / analysisH : (minY + maxY) / 2 / analysisH,
    strokeRatioY,
    rowLeft,
    rowRight,
  };
}

export function analyzeGlyphDataUrl(dataUrl: string): Promise<GlyphMetrics> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(analyzeImageElement(img));
    img.onerror = () => resolve(createFallbackMetrics());
    img.src = dataUrl;
  });
}

export interface ParsedPngFile {
  dataUrl: string;
  width: number;
  height: number;
  fileName: string;
  metrics: GlyphMetrics;
  entryPoint: AnchorPoint;
  exitPoint: AnchorPoint;
}

export function readPngFile(file: File): Promise<ParsedPngFile> {
  return new Promise((resolve, reject) => {
    if (!isPngFile(file)) {
      reject(new Error(`${file.name} is not a PNG file.`));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}.`));
    reader.onload = () => {
      const dataUrl = reader.result as string;
      const img = new Image();
      img.onload = () => {
        const metrics = analyzeImageElement(img);
        const { entryPoint, exitPoint } = deriveDefaultAnchors(metrics);
        resolve({
          dataUrl,
          width: img.naturalWidth || 200,
          height: img.naturalHeight || 200,
          fileName: file.name,
          metrics,
          entryPoint,
          exitPoint,
        });
      };
      img.onerror = () => reject(new Error(`Could not load ${file.name} as an image.`));
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

const SAMPLE_COLORS = [
  '#1E3A8A',
  '#0F766E',
  '#B45309',
  '#BE123C',
  '#4338CA',
  '#0369A1',
];

export async function generateSampleGlyphs(): Promise<GlyphEntry[]> {
  const entries: GlyphEntry[] = [];
  const canvasHeight = 200;

  for (let idx = 0; idx < LETTERS.length; idx++) {
    const letter = LETTERS[idx];
    const isLower = letter >= 'a' && letter <= 'z';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    const fontSpec = isLower
      ? 'italic 700 132px Georgia, "Times New Roman", serif'
      : 'italic 700 144px Georgia, "Times New Roman", serif';

    canvas.width = 240;
    canvas.height = canvasHeight;
    ctx.font = fontSpec;
    const metrics = ctx.measureText(letter);
    const glyphWidth = Math.max(72, Math.ceil(metrics.width + 44));

    canvas.width = glyphWidth;
    canvas.height = canvasHeight;
    ctx.clearRect(0, 0, glyphWidth, canvasHeight);

    ctx.font = fontSpec;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    const sampleBaselinePx = 148;
    const fill = SAMPLE_COLORS[idx % SAMPLE_COLORS.length];

    ctx.lineJoin = 'round';
    ctx.lineWidth = 14;
    ctx.strokeStyle = '#FFFFFF';
    ctx.strokeText(letter, glyphWidth / 2, sampleBaselinePx);

    ctx.lineWidth = 4;
    ctx.strokeStyle = '#0F172A';
    ctx.strokeText(letter, glyphWidth / 2, sampleBaselinePx);

    ctx.fillStyle = fill;
    ctx.fillText(letter, glyphWidth / 2, sampleBaselinePx);

    const dataUrl = canvas.toDataURL('image/png');
    const analyzedMetrics = await analyzeGlyphDataUrl(dataUrl);
    const { entryPoint, exitPoint } = deriveDefaultAnchors(analyzedMetrics);
    const { baselineY, notebookScale, guideOffsetX } =
      deriveDefaultGuidePlacement(letter, analyzedMetrics);

    entries.push({
      letter,
      dataUrl,
      width: glyphWidth,
      height: canvasHeight,
      fileName: `sample_${isLower ? 'lower_' : 'upper_'}${letter}.png`,
      updatedAt: Date.now(),
      metrics: analyzedMetrics,
      entryPoint,
      exitPoint,
      anchorsCustomized: false,
      baselineY,
      notebookScale,
      guideOffsetX,
      guideCustomized: false,
    });
  }

  return entries;
}
