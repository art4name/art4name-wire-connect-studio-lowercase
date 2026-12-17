import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Download,
  FolderUp,
  HardDrive,
  X,
} from 'lucide-react';
import {
  GlyphEntry,
  GlyphMap,
  LayoutSettings,
  LOWER_LETTERS,
  UPPER_LETTERS,
} from '../types/glyph';
import {
  exportFontBackupFile,
  parseFontBackupFile,
} from '../utils/glyphStorage';

interface BackupBannerProps {
  glyphs: GlyphMap;
  settings: LayoutSettings;
  isLoading: boolean;
  onRestoreBackup: (
    entries: GlyphEntry[],
    restoredSettings?: Partial<LayoutSettings> | null
  ) => Promise<void>;
}

export const BackupBanner: React.FC<BackupBannerProps> = ({
  glyphs,
  settings,
  isLoading,
  onRestoreBackup,
}) => {
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const upperCount = UPPER_LETTERS.filter((l) => Boolean(glyphs[l])).length;
  const lowerCount = LOWER_LETTERS.filter((l) => Boolean(glyphs[l])).length;
  const registeredCount = upperCount + lowerCount;
  const isEmpty = !isLoading && registeredCount === 0;

  const handleExport = () => {
    try {
      const fileName = exportFontBackupFile(glyphs, settings);
      setNotice({
        type: 'success',
        text: `Exported all font data (${registeredCount} letters) to "${fileName}".`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to export font backup.',
      });
    }
  };

  const handleRestore = async (file: File) => {
    setIsRestoring(true);
    try {
      const { entries, settings: restoredSettings } =
        await parseFontBackupFile(file);
      await onRestoreBackup(entries, restoredSettings);
      setNotice({
        type: 'success',
        text: `Restored ${entries.length} letters from backup and saved to browser storage.`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to restore from backup.',
      });
    } finally {
      setIsRestoring(false);
    }
  };

  return (
    <section
      aria-label="Font Data Storage & Backup"
      className={`rounded-xl border p-5 space-y-3 transition-colors ${
        isEmpty
          ? 'bg-amber-50 border-amber-300'
          : 'bg-white border-slate-200'
      }`}
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div
            className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
              isEmpty
                ? 'bg-white border-amber-300 text-amber-700'
                : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            {isEmpty ? (
              <AlertTriangle className="w-5 h-5" aria-hidden="true" />
            ) : (
              <HardDrive className="w-5 h-5" aria-hidden="true" />
            )}
          </div>

          <div>
            {isLoading ? (
              <p className="text-sm font-semibold text-slate-800">
                Loading saved letter data...
              </p>
            ) : isEmpty ? (
              <>
                <p className="text-sm font-bold text-amber-950">
                  No letter images are registered yet (0 / 52)
                </p>
                <p className="text-xs text-amber-900 mt-0.5">
                  If you have a font backup file, click "Import JSON" to restore your letters right away.
                </p>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold text-slate-900 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-mono-num">
                    Saved Font: {registeredCount} / 52 letters
                  </span>
                  <span className="text-slate-300" aria-hidden="true">·</span>
                  <span className="text-xs font-normal text-slate-600 font-mono-num">
                    Uppercase {upperCount}/26 · Lowercase {lowerCount}/26
                  </span>
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Auto-saved to IndexedDB & localStorage (persists across reloads)
                </p>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <input
            ref={backupInputRef}
            type="file"
            accept=".json,application/json,text/plain"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void handleRestore(file);
              }
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={() => backupInputRef.current?.click()}
            disabled={isRestoring}
            className={`px-4 py-2.5 text-sm font-semibold rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
              isEmpty
                ? 'bg-blue-700 hover:bg-blue-800 text-white'
                : 'bg-slate-900 hover:bg-slate-800 text-white'
            }`}
          >
            <FolderUp className="w-4 h-4" aria-hidden="true" />
            <span>
              {isRestoring ? 'Importing...' : 'Import JSON'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleExport}
            disabled={registeredCount === 0}
            className="px-4 py-2.5 text-sm font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span>Export JSON</span>
          </button>
        </div>
      </div>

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
    </section>
  );
};
