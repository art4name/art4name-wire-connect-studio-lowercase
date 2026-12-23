export interface ProcessedWatermark {
  dataUrl: string;
  width: number;
  height: number;
  aspect: number;
}

export const WATERMARK_ASSET_PATH = `${import.meta.env.BASE_URL}assets/aistudio/A4_size_Christmas_-_7_683726fd.png`;

let cachedPromise: Promise<ProcessedWatermark> | null = null;

function loadWatermarkImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error('Failed to load watermark asset image.'));
    img.src = src;
  });
}

/**
 * Loads the Art4Name watermark image, removes its solid white background
 * into clean transparency (preserving the light gray fill & thin gray outline),
 * and crops tightly to the logo bounding box.
 */
export function getTransparentWatermark(): Promise<ProcessedWatermark> {
  if (cachedPromise) return cachedPromise;

  cachedPromise = (async () => {
    const img = await loadWatermarkImage(WATERMARK_ASSET_PATH);
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;

    const work = document.createElement('canvas');
    work.width = srcW;
    work.height = srcH;
    const wCtx = work.getContext('2d');
    if (!wCtx) {
      throw new Error('Failed to initialize watermark canvas.');
    }

    wCtx.drawImage(img, 0, 0, srcW, srcH);
    const imgData = wCtx.getImageData(0, 0, srcW, srcH);
    const data = imgData.data;

    let minX = srcW;
    let minY = srcH;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < srcH; y++) {
      const rowOffset = y * srcW * 4;
      for (let x = 0; x < srcW; x++) {
        const idx = rowOffset + x * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const origA = data[idx + 3];
        const minChannel = Math.min(r, g, b);

        let newA = origA;
        if (minChannel >= 251) {
          newA = 0;
        } else if (minChannel >= 237) {
          const factor = (251 - minChannel) / 14;
          newA = Math.round(origA * factor);
        }

        data[idx + 3] = newA;

        if (newA > 4) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    wCtx.putImageData(imgData, 0, 0);

    if (maxX < minX || maxY < minY) {
      return {
        dataUrl: work.toDataURL('image/png'),
        width: srcW,
        height: srcH,
        aspect: srcW / Math.max(1, srcH),
      };
    }

    const pad = 4;
    const cropX = Math.max(0, minX - pad);
    const cropY = Math.max(0, minY - pad);
    const cropW = Math.min(srcW - cropX, maxX - minX + 1 + pad * 2);
    const cropH = Math.min(srcH - cropY, maxY - minY + 1 + pad * 2);

    const out = document.createElement('canvas');
    out.width = cropW;
    out.height = cropH;
    const oCtx = out.getContext('2d');
    if (!oCtx) {
      throw new Error('Failed to initialize cropped watermark canvas.');
    }

    oCtx.drawImage(work, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

    return {
      dataUrl: out.toDataURL('image/png'),
      width: cropW,
      height: cropH,
      aspect: cropW / Math.max(1, cropH),
    };
  })().catch((err) => {
    cachedPromise = null;
    throw err;
  });

  return cachedPromise;
}
