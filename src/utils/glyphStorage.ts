import {
  AnchorPoint,
  GlyphEntry,
  GlyphMap,
  LayoutSettings,
  LETTERS,
  LetterKey,
} from '../types/glyph';
import {
  analyzeGlyphDataUrl,
  deriveDefaultAnchors,
  deriveDefaultGuidePlacement,
} from './imageProcessing';

const DB_NAME = 'letter_join_studio_db';
const DB_VERSION = 2;
const GLYPH_STORE = 'glyphs';
const APP_STATE_STORE = 'app_state';

const LS_GLYPH_PREFIX = 'letter_join_glyph_v1_';

const memoryFallback: GlyphMap = {};
const LETTER_SET = new Set<string>(LETTERS);

let persistRequested = false;

function isValidAnchorPoint(pt: unknown): pt is AnchorPoint {
  return (
    Boolean(pt) &&
    typeof pt === 'object' &&
    typeof (pt as AnchorPoint).x === 'number' &&
    Number.isFinite((pt as AnchorPoint).x) &&
    typeof (pt as AnchorPoint).y === 'number' &&
    Number.isFinite((pt as AnchorPoint).y)
  );
}

function normalizeAnchorPoint(pt: AnchorPoint): AnchorPoint {
  return {
    x: Math.min(1, Math.max(0, pt.x)),
    y: Math.min(1, Math.max(0, pt.y)),
  };
}

function isFiniteNumber(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val);
}

function clampBaselineY(val: number): number {
  return Math.min(1.8, Math.max(-0.5, val));
}

function clampNotebookScale(val: number): number {
  return Math.min(3.0, Math.max(0.2, val));
}

function clampGuideOffsetX(val: number): number {
  return Math.min(0.8, Math.max(-0.8, val));
}

function clampPreviewOffsetX(val: number): number {
  return Math.min(60, Math.max(-60, val));
}

function clampPreviewOffsetY(val: number): number {
  return Math.min(50, Math.max(-50, val));
}

export async function ensurePersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return false;
  }
  try {
    const alreadyPersisted = await navigator.storage.persisted?.();
    if (alreadyPersisted) return true;
    if (!persistRequested) {
      persistRequested = true;
      return await navigator.storage.persist();
    }
    return false;
  } catch {
    return false;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB is unavailable'));
      return;
    }
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(GLYPH_STORE)) {
        db.createObjectStore(GLYPH_STORE, { keyPath: 'letter' });
      }
      if (!db.objectStoreNames.contains(APP_STATE_STORE)) {
        db.createObjectStore(APP_STATE_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

// --- localStorage helpers for glyphs ---

interface CompactLsGlyph {
  letter: LetterKey;
  dataUrl: string;
  width: number;
  height: number;
  fileName: string;
  updatedAt: number;
  entryPoint?: AnchorPoint;
  exitPoint?: AnchorPoint;
  anchorsCustomized?: boolean;
  baselineY?: number;
  notebookScale?: number;
  guideOffsetX?: number;
  guideCustomized?: boolean;
  previewOffsetX?: number;
  previewOffsetY?: number;
}

function writeGlyphToLocalStorage(entry: GlyphEntry): void {
  if (typeof window === 'undefined') return;
  try {
    const compact: CompactLsGlyph = {
      letter: entry.letter,
      dataUrl: entry.dataUrl,
      width: entry.width,
      height: entry.height,
      fileName: entry.fileName,
      updatedAt: entry.updatedAt,
      entryPoint: entry.entryPoint,
      exitPoint: entry.exitPoint,
      anchorsCustomized: entry.anchorsCustomized,
      baselineY: entry.baselineY,
      notebookScale: entry.notebookScale,
      guideOffsetX: entry.guideOffsetX,
      guideCustomized: entry.guideCustomized,
      previewOffsetX: entry.previewOffsetX,
      previewOffsetY: entry.previewOffsetY,
    };
    window.localStorage.setItem(
      `${LS_GLYPH_PREFIX}${entry.letter}`,
      JSON.stringify(compact)
    );
  } catch {
    // Ignore localStorage quota errors; IndexedDB retains full copy
  }
}

function removeGlyphFromLocalStorage(letter: LetterKey): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`${LS_GLYPH_PREFIX}${letter}`);
  } catch {
    // Ignore storage errors
  }
}

function clearGlyphsFromLocalStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    for (const letter of LETTERS) {
      window.localStorage.removeItem(`${LS_GLYPH_PREFIX}${letter}`);
    }
  } catch {
    // Ignore storage errors
  }
}

function readGlyphsFromLocalStorage(): GlyphMap {
  const map: GlyphMap = {};
  if (typeof window === 'undefined') return map;
  for (const letter of LETTERS) {
    try {
      const raw = window.localStorage.getItem(`${LS_GLYPH_PREFIX}${letter}`);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<CompactLsGlyph>;
      if (
        parsed &&
        parsed.letter === letter &&
        typeof parsed.dataUrl === 'string' &&
        parsed.dataUrl.startsWith('data:image/')
      ) {
        map[letter] = {
          letter,
          dataUrl: parsed.dataUrl,
          width: typeof parsed.width === 'number' && parsed.width > 0 ? parsed.width : 200,
          height: typeof parsed.height === 'number' && parsed.height > 0 ? parsed.height : 200,
          fileName: typeof parsed.fileName === 'string' ? parsed.fileName : `${letter}.png`,
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
          entryPoint: isValidAnchorPoint(parsed.entryPoint)
            ? normalizeAnchorPoint(parsed.entryPoint)
            : undefined,
          exitPoint: isValidAnchorPoint(parsed.exitPoint)
            ? normalizeAnchorPoint(parsed.exitPoint)
            : undefined,
          anchorsCustomized: Boolean(parsed.anchorsCustomized),
          baselineY: isFiniteNumber(parsed.baselineY)
            ? clampBaselineY(parsed.baselineY)
            : undefined,
          notebookScale: isFiniteNumber(parsed.notebookScale)
            ? clampNotebookScale(parsed.notebookScale)
            : undefined,
          guideOffsetX: isFiniteNumber(parsed.guideOffsetX)
            ? clampGuideOffsetX(parsed.guideOffsetX)
            : undefined,
          guideCustomized: Boolean(parsed.guideCustomized),
          previewOffsetX: isFiniteNumber(parsed.previewOffsetX)
            ? clampPreviewOffsetX(parsed.previewOffsetX)
            : 0,
          previewOffsetY: isFiniteNumber(parsed.previewOffsetY)
            ? clampPreviewOffsetY(parsed.previewOffsetY)
            : 0,
        };
      }
    } catch {
      // Ignore malformed entry
    }
  }
  return map;
}

async function readGlyphsFromIndexedDB(): Promise<GlyphMap> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(GLYPH_STORE, 'readonly');
      const store = tx.objectStore(GLYPH_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const map: GlyphMap = {};
        for (const item of req.result as GlyphEntry[]) {
          if (item && LETTER_SET.has(item.letter)) {
            map[item.letter] = item;
          }
        }
        resolve(map);
      };
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error ?? new Error('Read transaction aborted'));
      tx.oncomplete = () => db.close();
    });
  } catch {
    return {};
  }
}

async function writeGlyphsToIndexedDB(entries: GlyphEntry[]): Promise<void> {
  if (entries.length === 0) return;
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(GLYPH_STORE, 'readwrite');
      const store = tx.objectStore(GLYPH_STORE);
      for (const entry of entries) {
        store.put(entry);
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('Batch save transaction aborted'));
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch {
    // Fallback already handled
  }
}

async function ensureGlyphEnriched(entry: GlyphEntry): Promise<{
  enriched: GlyphEntry;
  changed: boolean;
}> {
  let changed = false;
  let metrics = entry.metrics;
  if (!metrics) {
    metrics = await analyzeGlyphDataUrl(entry.dataUrl);
    changed = true;
  }

  const defaults = deriveDefaultAnchors(metrics);
  let entryPoint = entry.entryPoint;
  let exitPoint = entry.exitPoint;

  if (!entry.anchorsCustomized) {
    if (
      !isValidAnchorPoint(entryPoint) ||
      Math.abs(entryPoint.x - defaults.entryPoint.x) > 0.0005 ||
      Math.abs(entryPoint.y - defaults.entryPoint.y) > 0.0005
    ) {
      entryPoint = defaults.entryPoint;
      changed = true;
    }
    if (
      !isValidAnchorPoint(exitPoint) ||
      Math.abs(exitPoint.x - defaults.exitPoint.x) > 0.0005 ||
      Math.abs(exitPoint.y - defaults.exitPoint.y) > 0.0005
    ) {
      exitPoint = defaults.exitPoint;
      changed = true;
    }
  } else if (!isValidAnchorPoint(entryPoint) || !isValidAnchorPoint(exitPoint)) {
    if (!isValidAnchorPoint(entryPoint)) {
      entryPoint = defaults.entryPoint;
      changed = true;
    }
    if (!isValidAnchorPoint(exitPoint)) {
      exitPoint = defaults.exitPoint;
      changed = true;
    }
  }

  const guideDefaults = deriveDefaultGuidePlacement(entry.letter, metrics);
  let baselineY = entry.baselineY;
  let notebookScale = entry.notebookScale;
  let guideOffsetX = entry.guideOffsetX;

  if (!entry.guideCustomized) {
    if (
      !isFiniteNumber(baselineY) ||
      Math.abs(baselineY - guideDefaults.baselineY) > 0.0005
    ) {
      baselineY = guideDefaults.baselineY;
      changed = true;
    }
    if (
      !isFiniteNumber(notebookScale) ||
      Math.abs(notebookScale - guideDefaults.notebookScale) > 0.0005
    ) {
      notebookScale = guideDefaults.notebookScale;
      changed = true;
    }
    if (
      !isFiniteNumber(guideOffsetX) ||
      Math.abs(guideOffsetX - guideDefaults.guideOffsetX) > 0.0005
    ) {
      guideOffsetX = guideDefaults.guideOffsetX;
      changed = true;
    }
  } else {
    if (!isFiniteNumber(baselineY)) {
      baselineY = guideDefaults.baselineY;
      changed = true;
    }
    if (!isFiniteNumber(notebookScale)) {
      notebookScale = guideDefaults.notebookScale;
      changed = true;
    }
    if (!isFiniteNumber(guideOffsetX)) {
      guideOffsetX = guideDefaults.guideOffsetX;
      changed = true;
    }
  }

  const previewOffsetX = isFiniteNumber(entry.previewOffsetX)
    ? clampPreviewOffsetX(entry.previewOffsetX)
    : 0;
  const previewOffsetY = isFiniteNumber(entry.previewOffsetY)
    ? clampPreviewOffsetY(entry.previewOffsetY)
    : 0;

  return {
    enriched: {
      ...entry,
      metrics,
      entryPoint: normalizeAnchorPoint(entryPoint),
      exitPoint: normalizeAnchorPoint(exitPoint),
      baselineY: clampBaselineY(baselineY),
      notebookScale: clampNotebookScale(notebookScale),
      guideOffsetX: clampGuideOffsetX(guideOffsetX),
      previewOffsetX,
      previewOffsetY,
    },
    changed,
  };
}

/**
 * Dual-layer load & automatic cross-repair between IndexedDB and localStorage.
 */
export async function loadAllGlyphs(): Promise<GlyphMap> {
  const [idbMap, lsMap] = await Promise.all([
    readGlyphsFromIndexedDB(),
    Promise.resolve(readGlyphsFromLocalStorage()),
  ]);

  const merged: GlyphMap = {};
  const toSyncToIdb: GlyphEntry[] = [];
  const toSyncToLs: GlyphEntry[] = [];

  for (const letter of LETTERS) {
    const idbEntry = idbMap[letter];
    const lsEntry = lsMap[letter];

    if (idbEntry && lsEntry) {
      if (lsEntry.updatedAt > idbEntry.updatedAt) {
        const { enriched } = await ensureGlyphEnriched(lsEntry);
        merged[letter] = enriched;
        toSyncToIdb.push(enriched);
      } else {
        const { enriched, changed } = await ensureGlyphEnriched(idbEntry);
        merged[letter] = enriched;
        if (changed) {
          toSyncToIdb.push(enriched);
          toSyncToLs.push(enriched);
        } else if (
          !isValidAnchorPoint(lsEntry.entryPoint) ||
          !isValidAnchorPoint(lsEntry.exitPoint) ||
          !isFiniteNumber(lsEntry.baselineY) ||
          !isFiniteNumber(lsEntry.notebookScale) ||
          !isFiniteNumber(lsEntry.guideOffsetX)
        ) {
          toSyncToLs.push(enriched);
        }
      }
    } else if (idbEntry) {
      const { enriched, changed } = await ensureGlyphEnriched(idbEntry);
      merged[letter] = enriched;
      toSyncToLs.push(enriched);
      if (changed) {
        toSyncToIdb.push(enriched);
      }
    } else if (lsEntry) {
      const { enriched } = await ensureGlyphEnriched(lsEntry);
      merged[letter] = enriched;
      toSyncToIdb.push(enriched);
    } else if (memoryFallback[letter]) {
      merged[letter] = memoryFallback[letter];
    }

    if (merged[letter]) {
      memoryFallback[letter] = merged[letter];
    }
  }

  for (const item of toSyncToLs) {
    writeGlyphToLocalStorage(item);
  }
  if (toSyncToIdb.length > 0) {
    void writeGlyphsToIndexedDB(toSyncToIdb);
  }
  if (Object.keys(merged).length > 0) {
    void ensurePersistentStorage();
  }

  return merged;
}

export async function saveGlyph(entry: GlyphEntry): Promise<void> {
  memoryFallback[entry.letter] = entry;
  writeGlyphToLocalStorage(entry);
  void ensurePersistentStorage();
  await writeGlyphsToIndexedDB([entry]);
}

export async function saveMultipleGlyphs(entries: GlyphEntry[]): Promise<void> {
  if (entries.length === 0) return;
  for (const entry of entries) {
    memoryFallback[entry.letter] = entry;
    writeGlyphToLocalStorage(entry);
  }
  void ensurePersistentStorage();
  await writeGlyphsToIndexedDB(entries);
}

export async function deleteGlyph(letter: LetterKey): Promise<void> {
  delete memoryFallback[letter];
  removeGlyphFromLocalStorage(letter);
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(GLYPH_STORE, 'readwrite');
      tx.objectStore(GLYPH_STORE).delete(letter);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('Delete transaction aborted'));
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch {
    // Fallback already updated
  }
}

export async function clearAllGlyphs(): Promise<void> {
  for (const key of Object.keys(memoryFallback) as LetterKey[]) {
    delete memoryFallback[key];
  }
  clearGlyphsFromLocalStorage();
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(GLYPH_STORE, 'readwrite');
      tx.objectStore(GLYPH_STORE).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('Clear transaction aborted'));
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch {
    // Fallback already cleared
  }
}

// --- Dual-layer persistence for App State (settings, word, adjustments) ---

export async function saveAppState<T>(key: string, value: T): Promise<void> {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore quota error
    }
  }
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(APP_STATE_STORE, 'readwrite');
      tx.objectStore(APP_STATE_STORE).put({ key, value, updatedAt: Date.now() });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('AppState save aborted'));
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch {
    // localStorage copy still persisted
  }
}

export function loadAppStateFromLocalStorage<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function loadAppStateFromDualStorage<T>(
  key: string,
  fallback: T
): Promise<T> {
  const lsValue = loadAppStateFromLocalStorage<T>(key);

  let idbValue: T | null = null;
  try {
    const db = await openDatabase();
    idbValue = await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(APP_STATE_STORE, 'readonly');
      const req = tx.objectStore(APP_STATE_STORE).get(key);
      req.onsuccess = () => {
        const record = req.result as { key: string; value: T } | undefined;
        resolve(record ? record.value : null);
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    idbValue = null;
  }

  if (lsValue !== null && idbValue === null) {
    void saveAppState(key, lsValue);
    return lsValue;
  }
  if (idbValue !== null && lsValue === null) {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(key, JSON.stringify(idbValue));
      } catch {
        // Ignore
      }
    }
    return idbValue;
  }
  if (lsValue !== null) {
    return lsValue;
  }
  if (idbValue !== null) {
    return idbValue;
  }
  return fallback;
}

// --- Full Font Backup Export / Restore ---

export interface FontBackupPayload {
  format: 'letter-join-font-backup';
  version: 2 | 3;
  exportedAt: string;
  glyphCount: number;
  glyphs: GlyphEntry[];
  settings?: Partial<LayoutSettings>;
}

export interface ParsedFontBackup {
  entries: GlyphEntry[];
  settings: Partial<LayoutSettings> | null;
}

export function exportFontBackupFile(
  glyphs: GlyphMap,
  settings?: LayoutSettings
): string {
  const entries = LETTERS.map((letter) => glyphs[letter]).filter(
    (item): item is GlyphEntry => Boolean(item)
  );

  if (entries.length === 0) {
    throw new Error('No registered letter images are available to export.');
  }

  const payload: FontBackupPayload = {
    format: 'letter-join-font-backup',
    version: settings ? 3 : 2,
    exportedAt: new Date().toISOString(),
    glyphCount: entries.length,
    glyphs: entries,
    ...(settings ? { settings } : {}),
  };

  const jsonString = JSON.stringify(payload);
  const blob = new Blob([jsonString], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const fileName = `icord-font-backup-${yyyy}-${mm}-${dd}.json`;

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 10000);

  return fileName;
}

export async function parseFontBackupFile(file: File): Promise<ParsedFontBackup> {
  let raw: unknown;
  try {
    const text = await file.text();
    raw = JSON.parse(text);
  } catch {
    throw new Error('Could not read the backup file (invalid JSON format).');
  }

  const rawList: unknown[] =
    raw &&
    typeof raw === 'object' &&
    'glyphs' in raw &&
    Array.isArray((raw as { glyphs: unknown }).glyphs)
      ? (raw as { glyphs: unknown[] }).glyphs
      : Array.isArray(raw)
      ? raw
      : [];

  const rawSettings =
    raw &&
    typeof raw === 'object' &&
    'settings' in raw &&
    (raw as { settings: unknown }).settings &&
    typeof (raw as { settings: unknown }).settings === 'object'
      ? ((raw as { settings: Partial<LayoutSettings> }).settings)
      : null;

  if (rawList.length === 0) {
    throw new Error('No restorable letter data was found in the backup file.');
  }

  const validEntries: GlyphEntry[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<GlyphEntry>;
    if (
      typeof candidate.letter !== 'string' ||
      !LETTER_SET.has(candidate.letter) ||
      typeof candidate.dataUrl !== 'string' ||
      !candidate.dataUrl.startsWith('data:image/')
    ) {
      continue;
    }

    const metrics =
      candidate.metrics ?? (await analyzeGlyphDataUrl(candidate.dataUrl));
    const defaults = deriveDefaultAnchors(metrics);
    const guideDefaults = deriveDefaultGuidePlacement(
      candidate.letter as LetterKey,
      metrics
    );

    const entryPoint = isValidAnchorPoint(candidate.entryPoint)
      ? normalizeAnchorPoint(candidate.entryPoint)
      : defaults.entryPoint;
    const exitPoint = isValidAnchorPoint(candidate.exitPoint)
      ? normalizeAnchorPoint(candidate.exitPoint)
      : defaults.exitPoint;
    const isGuideCustomized = Boolean(candidate.guideCustomized);
    const baselineY =
      isGuideCustomized && isFiniteNumber(candidate.baselineY)
        ? clampBaselineY(candidate.baselineY)
        : guideDefaults.baselineY;
    const notebookScale =
      isGuideCustomized && isFiniteNumber(candidate.notebookScale)
        ? clampNotebookScale(candidate.notebookScale)
        : guideDefaults.notebookScale;
    const guideOffsetX =
      isGuideCustomized && isFiniteNumber(candidate.guideOffsetX)
        ? clampGuideOffsetX(candidate.guideOffsetX)
        : guideDefaults.guideOffsetX;
    const previewOffsetX = isFiniteNumber(candidate.previewOffsetX)
      ? clampPreviewOffsetX(candidate.previewOffsetX)
      : 0;
    const previewOffsetY = isFiniteNumber(candidate.previewOffsetY)
      ? clampPreviewOffsetY(candidate.previewOffsetY)
      : 0;

    validEntries.push({
      letter: candidate.letter as LetterKey,
      dataUrl: candidate.dataUrl,
      width: typeof candidate.width === 'number' && candidate.width > 0 ? candidate.width : 200,
      height: typeof candidate.height === 'number' && candidate.height > 0 ? candidate.height : 200,
      fileName:
        typeof candidate.fileName === 'string' && candidate.fileName
          ? candidate.fileName
          : `${candidate.letter}.png`,
      updatedAt:
        typeof candidate.updatedAt === 'number'
          ? candidate.updatedAt
          : Date.now(),
      metrics,
      entryPoint,
      exitPoint,
      anchorsCustomized: Boolean(candidate.anchorsCustomized),
      baselineY,
      notebookScale,
      guideOffsetX,
      guideCustomized: isGuideCustomized,
      previewOffsetX,
      previewOffsetY,
    });
  }

  if (validEntries.length === 0) {
    throw new Error('No valid A–Z / a–z letter image entries were found.');
  }

  return {
    entries: validEntries,
    settings: rawSettings,
  };
}
