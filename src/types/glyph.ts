export const UPPER_LETTERS = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
] as const;

export const LOWER_LETTERS = [
  'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm',
  'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z',
] as const;

export const LETTERS = [...UPPER_LETTERS, ...LOWER_LETTERS] as const;

export type LetterKey = (typeof LETTERS)[number];

/** Tall lowercase letters whose top aligns with the top solid line */
export const TALL_LOWER_LETTERS = new Set<LetterKey>([
  'b', 'd', 'f', 'h', 'k', 'l', 't',
]);

/** Standard x-height lowercase letters without ascenders or descenders */
export const X_HEIGHT_LOWERCASE_LETTERS = [
  'a', 'c', 'e', 'm', 'n', 'o', 'r', 's', 'u', 'v', 'w', 'x', 'z',
] as const;
export const X_HEIGHT_LOWER_LETTERS = new Set<LetterKey>(
  X_HEIGHT_LOWERCASE_LETTERS
);

export function isXHeightLetter(ch: string): boolean {
  return X_HEIGHT_LOWER_LETTERS.has(ch as LetterKey);
}

/** Descender letters with a round body sitting on the baseline and tail below */
export const DESCENDER_ROUND_LOWER_LETTERS = new Set<LetterKey>([
  'g', 'p', 'q', 'y',
]);

export const DESCENDER_LETTERS = ['g', 'j', 'p', 'q', 'y'] as const;
export const DESCENDER_TAIL_LOWER_LETTERS = new Set<LetterKey>(
  DESCENDER_LETTERS
);

export function isDescenderLetter(ch: string): boolean {
  return DESCENDER_TAIL_LOWER_LETTERS.has(ch as LetterKey);
}

export interface AnchorPoint {
  /** Normalized horizontal coordinate [0, 1] inside the glyph image */
  x: number;
  /** Normalized vertical coordinate [0, 1] inside the glyph image */
  y: number;
}

export interface NotebookGuideLines {
  /** Top solid line ratio [0, 1] inside the notebook box (0% position) */
  topLineY: number;
  /** 1st middle dotted line ratio [0, 1] (default 25% between topLineY and baselineY) */
  firstMidLineY: number;
  /** 2nd middle dotted line ratio [0, 1] (default 50% between topLineY and baselineY) */
  secondMidLineY: number;
  /** 3rd middle dotted line ratio [0, 1] (default 75% between topLineY and baselineY) */
  thirdMidLineY: number;
  /** Bottom red solid baseline ratio [0, 1] inside the notebook box (100% position) */
  baselineY: number;
  /** Movable extra dotted guide line ratio [0, 1] for lowercase bottom reference */
  lowercaseBottomLineY?: number;
  /** Legacy 3-line / 4-line fields kept optional for migrating older saved settings */
  midLineY?: number;
  upperMidLineY?: number;
  lowerMidLineY?: number;
}

export const DEFAULT_GLYPH_SCALE = 1.0;
export const DEFAULT_GLYPH_BASELINE_Y = 0.7;

export const DEFAULT_NOTEBOOK_GUIDE_LINES: NotebookGuideLines = {
  topLineY: 0.31,
  firstMidLineY: 0.4075,
  secondMidLineY: 0.505,
  thirdMidLineY: 0.6025,
  baselineY: DEFAULT_GLYPH_BASELINE_Y,
  lowercaseBottomLineY: 0.645,
};

export interface GlyphMetrics {
  /** Tight non-transparent bounding box ratios [0, 1] */
  inkLeft: number;
  inkRight: number;
  inkTop: number;
  inkBottom: number;
  /** Normalized vertical center [0, 1] of ink at the leftmost edge */
  leftEntryY: number;
  /** Normalized vertical center [0, 1] of ink at the rightmost edge */
  rightExitY: number;
  /** Estimated stroke thickness as ratio of image height */
  strokeRatioY: number;
  /** 64-bucket vertical silhouette: [0, 1] minX & maxX per bucket, or -1 if empty */
  rowLeft: number[];
  rowRight: number[];
}

export interface GlyphEntry {
  letter: LetterKey;
  dataUrl: string;
  width: number;
  height: number;
  fileName: string;
  updatedAt: number;
  metrics?: GlyphMetrics;
  entryPoint?: AnchorPoint;
  exitPoint?: AnchorPoint;
  anchorsCustomized?: boolean;
  /** Normalized Y inside the glyph image that sits on DEFAULT_GLYPH_BASELINE_Y */
  baselineY?: number;
  /** Saved user scale relative to notebook box height (1.0 = 100%) */
  notebookScale?: number;
  /** Saved horizontal shift relative to notebook box height */
  guideOffsetX?: number;
  guideCustomized?: boolean;
  /** Default horizontal overlap offset (%) saved per letter from preview drag/sliders (-60 to +60) */
  previewOffsetX?: number;
  /** Default vertical offset (%) saved per letter from preview drag/sliders (-50 to +50) */
  previewOffsetY?: number;
}

export type GlyphMap = Partial<Record<LetterKey, GlyphEntry>>;

export interface CharAdjustment {
  /** Horizontal offset as percentage of base height (-60 to +60). Negative overlaps more to the left. */
  offsetX: number;
  /** Vertical offset as percentage of base height (-50 to +50). Negative moves up, positive moves down. */
  offsetY: number;
}

export type CharAdjustmentMap = Partial<Record<LetterKey, CharAdjustment>>;

export type LayerOrder = 'later-on-top' | 'earlier-on-top';

export type PaperSize = 'letter-landscape' | 'a4-landscape';

export interface LayoutSettings {
  /** Unified overlap in px applied identically to all uppercase and lowercase letters */
  normalOverlapPx: number;
  autoAlignVertical: boolean;
  showGuides: boolean;
  guideLines: NotebookGuideLines;
  guideLinesCustomized?: boolean;
  layerOrder: LayerOrder;
  wordGapPercent: number;
  paperSize: PaperSize;
  previewCheckerboard: boolean;
  /** Physical target height (in inches) from Top Guide Line to Red Baseline (default 5.0 in) */
  capitalHeightInches: number;
}

export const BASE_PREVIEW_GLYPH_HEIGHT = 176;
export const DEFAULT_CAPITAL_HEIGHT_INCHES = 5.0;
export const MIN_CAPITAL_HEIGHT_INCHES = 2.5;
export const MAX_CAPITAL_HEIGHT_INCHES = 7.1;

export const DEFAULT_LAYOUT_SETTINGS: LayoutSettings = {
  normalOverlapPx: 6,
  autoAlignVertical: false,
  showGuides: true,
  guideLines: { ...DEFAULT_NOTEBOOK_GUIDE_LINES },
  guideLinesCustomized: false,
  layerOrder: 'earlier-on-top',
  wordGapPercent: 45,
  paperSize: 'letter-landscape',
  previewCheckerboard: false,
  capitalHeightInches: DEFAULT_CAPITAL_HEIGHT_INCHES,
};
