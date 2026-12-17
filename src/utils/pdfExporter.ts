import { jsPDF } from 'jspdf';
import {
  CharAdjustmentMap,
  DEFAULT_CAPITAL_HEIGHT_INCHES,
  GlyphMap,
  LayoutSettings,
  MAX_CAPITAL_HEIGHT_INCHES,
  MIN_CAPITAL_HEIGHT_INCHES,
} from '../types/glyph';
import { computeWordLayout, PlacedGlyphItem } from './wordLayout';
import { getTransparentWatermark, ProcessedWatermark } from './watermark';

const MM_PER_INCH = 25.4;
const LEFT_INK_MARGIN_MM = 12.7; // 0.5 in (~1.27 cm) clean print margin on Page 1
const RIGHT_SAFE_MARGIN_MM = 7.5; // ~0.3 in safe printable edge
const TILE_OVERLAP_MM = 10;

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load glyph image for export'));
    img.src = src;
  });
}

function drawGuideLinesOnPdfPage(
  doc: jsPDF,
  lineStartX: number,
  lineEndX: number,
  drawY: number,
  tileMmH: number,
  tileOffsetYInCanvasMm: number,
  topLineInCanvasMm: number,
  centerLineInCanvasMm: number,
  lowercaseBottomLineInCanvasMm: number,
  redLineInCanvasMm: number
): void {
  const topOffset = topLineInCanvasMm - tileOffsetYInCanvasMm;
  if (topOffset >= 0 && topOffset <= tileMmH) {
    const y = drawY + topOffset;
    doc.setDrawColor(51, 65, 85); // Slate-700
    doc.setLineWidth(0.35);
    doc.setLineDashPattern([], 0);
    doc.line(lineStartX, y, lineEndX, y);
  }

  const centerOffset = centerLineInCanvasMm - tileOffsetYInCanvasMm;
  if (centerOffset >= 0 && centerOffset <= tileMmH) {
    const y = drawY + centerOffset;
    doc.setDrawColor(148, 163, 184); // Slate-400
    doc.setLineWidth(0.25);
    doc.setLineDashPattern([1.0, 1.8], 0);
    doc.line(lineStartX, y, lineEndX, y);
  }

  const lowerBottomOffset = lowercaseBottomLineInCanvasMm - tileOffsetYInCanvasMm;
  if (lowerBottomOffset >= 0 && lowerBottomOffset <= tileMmH) {
    const y = drawY + lowerBottomOffset;
    doc.setDrawColor(148, 163, 184); // Slate-400
    doc.setLineWidth(0.25);
    doc.setLineDashPattern([1.0, 1.8], 0);
    doc.line(lineStartX, y, lineEndX, y);
  }

  const redOffset = redLineInCanvasMm - tileOffsetYInCanvasMm;
  if (redOffset >= 0 && redOffset <= tileMmH) {
    const y = drawY + redOffset;
    doc.setDrawColor(220, 38, 38); // Red-600
    doc.setLineWidth(0.45);
    doc.setLineDashPattern([], 0);
    doc.line(lineStartX, y, lineEndX, y);
  }

  doc.setLineDashPattern([], 0);
}

/**
 * Draws the transparent Art4Name watermark centered on the current PDF page
 * as the bottommost background layer.
 */
function drawWatermarkOnPdfPage(
  doc: jsPDF,
  pageW: number,
  pageH: number,
  watermark: ProcessedWatermark | null
): void {
  if (!watermark) return;
  const wmW = pageW * 0.78;
  const wmH = wmW / Math.max(0.1, watermark.aspect);
  const wmX = (pageW - wmW) / 2;
  const wmY = (pageH - wmH) / 2;
  doc.addImage(watermark.dataUrl, 'PNG', wmX, wmY, wmW, wmH, undefined, 'FAST');
}

/**
 * Draws the compact 2-column Capitals & Lowercase legend in the top-right margin
 * above the top guide line without overlapping letters, guides, or watermark.
 */
function drawLegendOnPdfPage(
  doc: jsPDF,
  pageW: number,
  topGuideYOnPageMm: number
): void {
  const rightX = pageW - RIGHT_SAFE_MARGIN_MM;
  const availableAboveGuideMm = Math.max(0, topGuideYOnPageMm - 2.0);
  const scaleFactor =
    availableAboveGuideMm >= 16
      ? 1
      : clamp((availableAboveGuideMm - 3.5) / 11.5, 0.62, 1);

  const headerFontPt = 7.0 * scaleFactor;
  const bodyFontPt = 7.8 * scaleFactor;
  const lineStepMm = 3.55 * scaleFactor;
  const colGapMm = 6.5 * scaleFactor;
  const startY = availableAboveGuideMm >= 16 ? 7.5 : Math.max(4.5, 7.5 * scaleFactor);

  const measurePair = (boldText: string, restText: string): number => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(bodyFontPt);
    const w1 = doc.getTextWidth(boldText);
    doc.setFont('helvetica', 'normal');
    const w2 = doc.getTextWidth(restText);
    return w1 + w2;
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(headerFontPt);
  const capHeaderW = doc.getTextWidth('Capitals:');
  const lowHeaderW = doc.getTextWidth('Lowercase:');

  const col1W = Math.max(
    capHeaderW,
    measurePair('front', ' = Wire to front'),
    measurePair('back', ' = Wire to back')
  );
  const col2W = Math.max(
    lowHeaderW,
    measurePair('number+f', ' = Wire to front'),
    measurePair('number+b', ' = Wire to back')
  );

  const col2X = rightX - col2W;
  const col1X = col2X - colGapMm - col1W;

  const drawEntry = (x: number, y: number, keyText: string, descText: string) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(bodyFontPt);
    doc.setTextColor(15, 23, 42); // Slate-900
    doc.text(keyText, x, y);
    const keyW = doc.getTextWidth(keyText);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 65, 85); // Slate-700
    doc.text(descText, x + keyW, y);
  };

  // Headers
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(headerFontPt);
  doc.setTextColor(100, 116, 139); // Slate-500
  doc.text('Capitals:', col1X, startY);
  doc.text('Lowercase:', col2X, startY);

  // Subtle vertical divider between columns
  const dividerX = col1X + col1W + colGapMm / 2;
  doc.setDrawColor(203, 213, 225); // Slate-300
  doc.setLineWidth(0.2);
  doc.setLineDashPattern([], 0);
  doc.line(
    dividerX,
    startY - 2.1 * scaleFactor,
    dividerX,
    startY + lineStepMm * 2 + 0.6 * scaleFactor
  );

  // Column 1 rows (Capitals)
  drawEntry(col1X, startY + lineStepMm, 'front', ' = Wire to front');
  drawEntry(col1X, startY + lineStepMm * 2, 'back', ' = Wire to back');

  // Column 2 rows (Lowercase)
  drawEntry(col2X, startY + lineStepMm, 'number+f', ' = Wire to front');
  drawEntry(col2X, startY + lineStepMm * 2, 'number+b', ' = Wire to back');

  doc.setFont('helvetica', 'normal');
}

/**
 * Scans rendered RGBA pixels on a transparent canvas to locate the exact tight
 * bounding box of visible ink (stripping all transparent PNG margins).
 */
function scanCanvasInkBounds(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): { left: number; top: number; right: number; bottom: number } | null {
  const data = ctx.getImageData(0, 0, width, height).data;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x * 4;
      if (
        data[idx + 3] > 10 &&
        (data[idx] < 248 || data[idx + 1] < 248 || data[idx + 2] < 248)
      ) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }

  if (right < left || bottom < top) return null;
  return { left, top, right, bottom };
}

/**
 * Computes horizontal tile pixel ranges [startX, endX] with a shared overlap band.
 * Page 1 starts at LEFT_INK_MARGIN_MM; subsequent pages use full printable width.
 * Prefers splitting near letter join seams when doing so does not add an extra page.
 */
function computeHorizontalTileRanges(
  canvasWidth: number,
  firstTileMaxPx: number,
  nextTileMaxPx: number,
  overlapPx: number,
  seamCandidatesPx: number[]
): Array<{ startX: number; endX: number }> {
  const ranges: Array<{ startX: number; endX: number }> = [];
  const safeOverlap = Math.min(overlapPx, Math.floor(nextTileMaxPx * 0.25));
  const stepPx = Math.max(1, nextTileMaxPx - safeOverlap);
  let startX = 0;
  let isFirst = true;

  while (startX < canvasWidth) {
    const maxForThisTile = isFirst ? firstTileMaxPx : nextTileMaxPx;
    isFirst = false;

    if (startX + maxForThisTile >= canvasWidth) {
      ranges.push({ startX, endX: canvasWidth });
      break;
    }

    const rawEnd = startX + maxForThisTile;
    const rawRemaining = Math.max(0, canvasWidth - (rawEnd - safeOverlap));
    const minRemainingPagesFromRaw = Math.ceil(rawRemaining / stepPx);

    const minSmartEnd =
      startX + Math.max(safeOverlap + 40, Math.floor(maxForThisTile * 0.72));
    const maxSmartEnd = rawEnd - 4;

    let chosenEnd = rawEnd;
    for (let i = seamCandidatesPx.length - 1; i >= 0; i--) {
      const seamX = seamCandidatesPx[i];
      if (seamX >= minSmartEnd && seamX <= maxSmartEnd) {
        const seamRemaining = Math.max(0, canvasWidth - (seamX - safeOverlap));
        const pagesWithSeam = Math.ceil(seamRemaining / stepPx);
        if (pagesWithSeam <= minRemainingPagesFromRaw) {
          chosenEnd = seamX;
          break;
        }
      }
    }

    ranges.push({ startX, endX: chosenEnd });
    startX = Math.max(startX + 1, chosenEnd - safeOverlap);
  }

  return ranges;
}

/**
 * Computes vertical tile pixel ranges [startY, endY] with a shared overlap band.
 */
function computeVerticalTileRanges(
  canvasHeight: number,
  maxTilePx: number,
  overlapPx: number
): Array<{ startY: number; endY: number }> {
  const ranges: Array<{ startY: number; endY: number }> = [];
  const safeOverlap = Math.min(overlapPx, Math.floor(maxTilePx * 0.25));
  let startY = 0;

  while (startY < canvasHeight) {
    if (startY + maxTilePx >= canvasHeight) {
      ranges.push({ startY, endY: canvasHeight });
      break;
    }

    const endY = startY + maxTilePx;
    ranges.push({ startY, endY });
    startY = Math.max(startY + 1, endY - safeOverlap);
  }

  return ranges;
}

export interface PreparedPatternPage {
  pageNumber: number;
  totalPages: number;
  row: number;
  col: number;
  rows: number;
  cols: number;
  pageW: number;
  pageH: number;
  drawX: number;
  drawY: number;
  tileMmW: number;
  tileMmH: number;
  tilePngDataUrl: string;
  tileOffsetYInCanvasMm: number;
  topLineInCanvasMm: number;
  centerLineInCanvasMm: number;
  lowercaseBottomLineInCanvasMm: number;
  redLineInCanvasMm: number;
  guideStartX: number;
  guideEndX: number;
  isSinglePageFit: boolean;
  hasOverlapLeft: boolean;
  hasOverlapRight: boolean;
  hasOverlapTop: boolean;
  overlapMm: number;
  leftInkMarginMm: number;
  rightSafeMarginMm: number;
  watermark: ProcessedWatermark | null;
  scaleLabel: string;
  showGuides: boolean;
}

export interface PreparedPatternExport {
  paperFormat: 'a4' | 'letter';
  paperSize: LayoutSettings['paperSize'];
  capitalHeightInches: number;
  fileName: string;
  pages: PreparedPatternPage[];
}

export async function preparePatternPages(
  word: string,
  glyphs: GlyphMap,
  settings: LayoutSettings,
  adjustments: CharAdjustmentMap = {}
): Promise<PreparedPatternExport> {
  const renderScale = 3;
  const layout = computeWordLayout(
    word,
    glyphs,
    settings,
    renderScale,
    adjustments
  );

  const drawableItems = layout.items.filter(
    (item): item is PlacedGlyphItem & { glyph: NonNullable<PlacedGlyphItem['glyph']> } =>
      item.kind === 'glyph' && Boolean(item.glyph)
  );

  if (drawableItems.length === 0) {
    throw new Error('No registered letter images are available to export.');
  }

  const capitalHeightInches = clamp(
    settings.capitalHeightInches ?? DEFAULT_CAPITAL_HEIGHT_INCHES,
    MIN_CAPITAL_HEIGHT_INCHES,
    MAX_CAPITAL_HEIGHT_INCHES
  );
  const capitalHeightMm = capitalHeightInches * MM_PER_INCH;
  const capitalHeightCm = (capitalHeightMm / 10).toFixed(1);

  const capLineY = layout.guides.capLineY;
  const baselineY = layout.guides.baselineY;
  const exactCenterLineY = (capLineY + baselineY) / 2;
  const lowercaseBottomLineY = layout.guides.lowercaseBottomLineY;
  const guideSpanPx = Math.max(1, baselineY - capLineY);

  // Exact physical millimeter-per-layout-pixel scale so Top Guide -> Red Baseline === capitalHeightInches
  const mmPerLayoutPx = capitalHeightMm / guideSpanPx;

  const rawMinX = Math.min(...drawableItems.map((i) => i.x));
  const rawMaxX = Math.max(...drawableItems.map((i) => i.x + i.width));
  const rawMinY = Math.min(capLineY, ...drawableItems.map((i) => i.y));
  const rawMaxY = Math.max(baselineY, ...drawableItems.map((i) => i.y + i.height));

  const workPad = 12;
  const workCanvas = document.createElement('canvas');
  workCanvas.width = Math.max(1, Math.ceil(rawMaxX - rawMinX) + workPad * 2);
  workCanvas.height = Math.max(1, Math.ceil(rawMaxY - rawMinY) + workPad * 2);
  const workCtx = workCanvas.getContext('2d');
  if (!workCtx) {
    throw new Error('Failed to initialize the export canvas context.');
  }

  workCtx.clearRect(0, 0, workCanvas.width, workCanvas.height);

  const ordered = [...drawableItems].sort((a, b) => a.zIndex - b.zIndex);
  const uniqueSources = Array.from(new Set(ordered.map((item) => item.glyph.dataUrl)));
  const imageCache = new Map<string, HTMLImageElement>();
  const [, watermark] = await Promise.all([
    Promise.all(
      uniqueSources.map(async (src) => {
        const img = await loadImage(src);
        imageCache.set(src, img);
      })
    ),
    getTransparentWatermark().catch(() => null),
  ]);

  for (const item of ordered) {
    const img = imageCache.get(item.glyph.dataUrl);
    if (!img) continue;
    workCtx.drawImage(
      img,
      item.x - rawMinX + workPad,
      item.y - rawMinY + workPad,
      item.width,
      item.height
    );
  }

  // Scan actual visible ink pixels so zero empty PNG padding is ever printed
  const inkBounds = scanCanvasInkBounds(
    workCtx,
    workCanvas.width,
    workCanvas.height
  );

  const capLineWorkY = capLineY - rawMinY + workPad;
  const centerLineWorkY = exactCenterLineY - rawMinY + workPad;
  const lowercaseBottomLineWorkY = lowercaseBottomLineY - rawMinY + workPad;
  const redLineWorkY = baselineY - rawMinY + workPad;

  const padXLeft = Math.max(2, Math.round(1.5 / mmPerLayoutPx));
  const padXRight = Math.max(2, Math.round(2.0 / mmPerLayoutPx));
  const padY = Math.max(2, Math.round(2.5 / mmPerLayoutPx));

  const cropLeft = inkBounds ? Math.max(0, inkBounds.left - padXLeft) : 0;
  const cropRight = inkBounds
    ? Math.min(workCanvas.width, inkBounds.right + 1 + padXRight)
    : workCanvas.width;
  const cropTop = settings.showGuides
    ? Math.max(
        0,
        Math.min(inkBounds ? inkBounds.top : capLineWorkY, Math.floor(capLineWorkY)) - padY
      )
    : Math.max(0, (inkBounds ? inkBounds.top : 0) - padY);
  const cropBottom = settings.showGuides
    ? Math.min(
        workCanvas.height,
        Math.max(inkBounds ? inkBounds.bottom + 1 : redLineWorkY, Math.ceil(redLineWorkY)) + padY
      )
    : Math.min(workCanvas.height, (inkBounds ? inkBounds.bottom + 1 : workCanvas.height) + padY);

  const cropW = Math.max(1, cropRight - cropLeft);
  const cropH = Math.max(1, cropBottom - cropTop);

  const canvas = document.createElement('canvas');
  canvas.width = cropW;
  canvas.height = cropH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to initialize the cropped export canvas.');
  }
  ctx.drawImage(workCanvas, cropLeft, cropTop, cropW, cropH, 0, 0, cropW, cropH);

  const canvasMmW = canvas.width * mmPerLayoutPx;
  const canvasMmH = canvas.height * mmPerLayoutPx;

  const inkStartOffsetInCanvasMm = inkBounds
    ? (inkBounds.left - cropLeft) * mmPerLayoutPx
    : 0;
  const page1DrawX = Math.max(
    RIGHT_SAFE_MARGIN_MM,
    LEFT_INK_MARGIN_MM - inkStartOffsetInCanvasMm
  );

  const topLineInCanvasMm = (capLineWorkY - cropTop) * mmPerLayoutPx;
  const centerLineInCanvasMm = (centerLineWorkY - cropTop) * mmPerLayoutPx;
  const lowercaseBottomLineInCanvasMm =
    (lowercaseBottomLineWorkY - cropTop) * mmPerLayoutPx;
  const redLineInCanvasMm = (redLineWorkY - cropTop) * mmPerLayoutPx;

  const useA4 = settings.paperSize === 'a4-landscape';
  const paperFormat: 'a4' | 'letter' = useA4 ? 'a4' : 'letter';
  const pageW = useA4 ? 297 : 11 * MM_PER_INCH;
  const pageH = useA4 ? 210 : 8.5 * MM_PER_INCH;
  const paperName = useA4 ? 'A4 Landscape' : 'US Letter (11×8.5 in)';
  const scaleLabel = `Capital Height: ${capitalHeightInches.toFixed(1)} in (${capitalHeightCm} cm) · ${paperName} · Print at 100% Actual Size`;

  const firstPagePrintableW = pageW - RIGHT_SAFE_MARGIN_MM - page1DrawX;
  const verticalMarginMm = canvasMmH <= pageH - 12 ? 6 : 4.5;
  const printableH = pageH - verticalMarginMm * 2;

  const pages: PreparedPatternPage[] = [];

  if (canvasMmW <= firstPagePrintableW && canvasMmH <= printableH) {
    const drawX = page1DrawX;
    const drawY = (pageH - canvasMmH) / 2;
    const compositePng = canvas.toDataURL('image/png');
    pages.push({
      pageNumber: 1,
      totalPages: 1,
      row: 0,
      col: 0,
      rows: 1,
      cols: 1,
      pageW,
      pageH,
      drawX,
      drawY,
      tileMmW: canvasMmW,
      tileMmH: canvasMmH,
      tilePngDataUrl: compositePng,
      tileOffsetYInCanvasMm: 0,
      topLineInCanvasMm,
      centerLineInCanvasMm,
      lowercaseBottomLineInCanvasMm,
      redLineInCanvasMm,
      guideStartX: RIGHT_SAFE_MARGIN_MM,
      guideEndX: pageW - RIGHT_SAFE_MARGIN_MM,
      isSinglePageFit: true,
      hasOverlapLeft: false,
      hasOverlapRight: false,
      hasOverlapTop: false,
      overlapMm: TILE_OVERLAP_MM,
      leftInkMarginMm: LEFT_INK_MARGIN_MM,
      rightSafeMarginMm: RIGHT_SAFE_MARGIN_MM,
      watermark,
      scaleLabel,
      showGuides: settings.showGuides,
    });
  } else {
    const tileMarginV = canvasMmH <= pageH - 15 ? 7.5 : 5.5;
    const tilePrintableH = pageH - tileMarginV * 2;
    const nextPagePrintableW = pageW - RIGHT_SAFE_MARGIN_MM * 2;

    const firstTileMaxPxW = Math.max(40, Math.floor(firstPagePrintableW / mmPerLayoutPx));
    const nextTileMaxPxW = Math.max(40, Math.floor(nextPagePrintableW / mmPerLayoutPx));
    const maxTilePxH = Math.max(40, Math.floor(tilePrintableH / mmPerLayoutPx));
    const overlapPx = Math.round(TILE_OVERLAP_MM / mmPerLayoutPx);

    const seamCandidatesPx: number[] = [];
    for (let i = 1; i < layout.items.length; i++) {
      const curr = layout.items[i];
      if (curr.kind === 'space') {
        seamCandidatesPx.push(
          Math.round(curr.x + curr.width / 2 - rawMinX + workPad - cropLeft)
        );
      } else if (curr.kind === 'glyph') {
        seamCandidatesPx.push(
          Math.round(curr.x + curr.entryPoint.x * curr.width - rawMinX + workPad - cropLeft)
        );
      }
    }
    seamCandidatesPx.sort((a, b) => a - b);

    const colRanges = computeHorizontalTileRanges(
      canvas.width,
      firstTileMaxPxW,
      nextTileMaxPxW,
      overlapPx,
      seamCandidatesPx
    );
    const rowRanges = computeVerticalTileRanges(
      canvas.height,
      maxTilePxH,
      overlapPx
    );

    const cols = colRanges.length;
    const rows = rowRanges.length;
    const totalPages = cols * rows;

    const tileCanvas = document.createElement('canvas');
    const tileCtx = tileCanvas.getContext('2d');
    if (!tileCtx) {
      throw new Error('Failed to initialize the tile export canvas context.');
    }

    let pageNumber = 0;
    for (let row = 0; row < rows; row++) {
      const { startY, endY } = rowRanges[row];
      const srcH = Math.max(1, endY - startY);
      const tileMmH = srcH * mmPerLayoutPx;
      const tileOffsetYInCanvasMm = startY * mmPerLayoutPx;

      for (let col = 0; col < cols; col++) {
        const { startX, endX } = colRanges[col];
        const srcW = Math.max(1, endX - startX);
        const tileMmW = srcW * mmPerLayoutPx;

        pageNumber++;

        tileCanvas.width = srcW;
        tileCanvas.height = srcH;
        tileCtx.clearRect(0, 0, srcW, srcH);
        tileCtx.drawImage(canvas, startX, startY, srcW, srcH, 0, 0, srcW, srcH);

        const drawX = col === 0 ? page1DrawX : RIGHT_SAFE_MARGIN_MM;
        const drawY = rows === 1 ? (pageH - tileMmH) / 2 : tileMarginV;
        const tilePng = tileCanvas.toDataURL('image/png');

        pages.push({
          pageNumber,
          totalPages,
          row,
          col,
          rows,
          cols,
          pageW,
          pageH,
          drawX,
          drawY,
          tileMmW,
          tileMmH,
          tilePngDataUrl: tilePng,
          tileOffsetYInCanvasMm,
          topLineInCanvasMm,
          centerLineInCanvasMm,
          lowercaseBottomLineInCanvasMm,
          redLineInCanvasMm,
          guideStartX: drawX,
          guideEndX: drawX + tileMmW,
          isSinglePageFit: false,
          hasOverlapLeft: col > 0,
          hasOverlapRight: col < cols - 1,
          hasOverlapTop: row > 0,
          overlapMm: TILE_OVERLAP_MM,
          leftInkMarginMm: LEFT_INK_MARGIN_MM,
          rightSafeMarginMm: RIGHT_SAFE_MARGIN_MM,
          watermark,
          scaleLabel,
          showGuides: settings.showGuides,
        });
      }
    }
  }

  const sanitizedWord = word
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const fileName = `${sanitizedWord || 'letter-join'}-${capitalHeightInches.toFixed(1)}in.pdf`;

  return {
    paperFormat,
    paperSize: settings.paperSize,
    capitalHeightInches,
    fileName,
    pages,
  };
}

export interface PrintablePdfResult {
  blobUrl: string;
  fileName: string;
  pageCount: number;
  paperLabel: string;
  capitalHeightInches: number;
}

async function buildWordPdfDocument(
  word: string,
  glyphs: GlyphMap,
  settings: LayoutSettings,
  adjustments: CharAdjustmentMap = {},
  options?: { autoPrint?: boolean }
): Promise<{ doc: jsPDF; prepared: PreparedPatternExport }> {
  const prepared = await preparePatternPages(word, glyphs, settings, adjustments);

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: prepared.paperFormat,
  });

  for (let i = 0; i < prepared.pages.length; i++) {
    const page = prepared.pages[i];
    if (i > 0) {
      doc.addPage(prepared.paperFormat, 'landscape');
    }

    drawWatermarkOnPdfPage(doc, page.pageW, page.pageH, page.watermark);
    doc.addImage(
      page.tilePngDataUrl,
      'PNG',
      page.drawX,
      page.drawY,
      page.tileMmW,
      page.tileMmH,
      undefined,
      'FAST'
    );

    if (page.showGuides) {
      drawGuideLinesOnPdfPage(
        doc,
        page.guideStartX,
        page.guideEndX,
        page.drawY,
        page.tileMmH,
        page.tileOffsetYInCanvasMm,
        page.topLineInCanvasMm,
        page.centerLineInCanvasMm,
        page.lowercaseBottomLineInCanvasMm,
        page.redLineInCanvasMm
      );
    }

    if (!page.isSinglePageFit) {
      // Subtle outer tile cut guide
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.2);
      doc.setLineDashPattern([1.5, 1.5], 0);
      doc.rect(page.drawX, page.drawY, page.tileMmW, page.tileMmH);

      // Clean 10 mm alignment marks across multi-page seams
      if (page.hasOverlapLeft) {
        const joinX = page.drawX + page.overlapMm;
        doc.setDrawColor(37, 99, 235);
        doc.setLineWidth(0.22);
        doc.setLineDashPattern([1.2, 1.8], 0);
        doc.line(joinX, page.drawY, joinX, page.drawY + page.tileMmH);
        doc.setLineDashPattern([], 0);
        doc.line(joinX - 2, page.drawY, joinX + 2, page.drawY);
        doc.line(
          joinX - 2,
          page.drawY + page.tileMmH,
          joinX + 2,
          page.drawY + page.tileMmH
        );
      }
      if (page.hasOverlapRight) {
        const nextEdgeX = page.drawX + page.tileMmW - page.overlapMm;
        doc.setDrawColor(100, 116, 139);
        doc.setLineWidth(0.22);
        doc.setLineDashPattern([], 0);
        doc.line(nextEdgeX, page.drawY - 2, nextEdgeX, page.drawY + 2);
        doc.line(
          nextEdgeX,
          page.drawY + page.tileMmH - 2,
          nextEdgeX,
          page.drawY + page.tileMmH + 2
        );
      }
      if (page.hasOverlapTop) {
        const joinY = page.drawY + page.overlapMm;
        doc.setDrawColor(37, 99, 235);
        doc.setLineWidth(0.22);
        doc.setLineDashPattern([1.2, 1.8], 0);
        doc.line(page.drawX, joinY, page.drawX + page.tileMmW, joinY);
      }
    }

    if (page.row === 0) {
      drawLegendOnPdfPage(doc, page.pageW, page.drawY + page.topLineInCanvasMm);
    }

    doc.setLineDashPattern([], 0);
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    if (page.isSinglePageFit) {
      doc.text(page.scaleLabel, page.leftInkMarginMm, page.pageH - 3.0);
    } else {
      doc.text(
        `Page ${page.pageNumber}/${page.totalPages} · ${page.overlapMm} mm overlap · ${page.scaleLabel}`,
        page.col === 0 ? page.leftInkMarginMm : page.rightSafeMarginMm,
        4.8
      );
    }
  }

  if (options?.autoPrint) {
    doc.autoPrint({ variant: 'non-conform' });
  }

  return { doc, prepared };
}

export async function exportWordToPdf(
  word: string,
  glyphs: GlyphMap,
  settings: LayoutSettings,
  adjustments: CharAdjustmentMap = {}
): Promise<string> {
  const { doc, prepared } = await buildWordPdfDocument(
    word,
    glyphs,
    settings,
    adjustments
  );
  doc.save(prepared.fileName);
  return prepared.fileName;
}

export async function createPrintablePdfBlobUrl(
  word: string,
  glyphs: GlyphMap,
  settings: LayoutSettings,
  adjustments: CharAdjustmentMap = {}
): Promise<PrintablePdfResult> {
  const { doc, prepared } = await buildWordPdfDocument(
    word,
    glyphs,
    settings,
    adjustments,
    { autoPrint: true }
  );
  const blob = doc.output('blob');
  const blobUrl = URL.createObjectURL(blob);
  const paperLabel =
    prepared.paperSize === 'a4-landscape'
      ? 'A4 Landscape'
      : 'US Letter (11×8.5 in)';

  return {
    blobUrl,
    fileName: prepared.fileName,
    pageCount: prepared.pages.length,
    paperLabel,
    capitalHeightInches: prepared.capitalHeightInches,
  };
}
