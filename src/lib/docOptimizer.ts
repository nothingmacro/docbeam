import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

export type FileKind = 'pdf' | 'docx' | 'other';
export type OptimizeMode = 'original' | 'compact';
export type PdfPreset = 'balanced' | 'light';

export interface PdfPresetConfig {
  label: string;
  dpi: number;
  jpegQuality: number;
  summary: string;
}

export const PDF_PRESETS: Record<PdfPreset, PdfPresetConfig> = {
  balanced: {
    label: 'Balanced',
    dpi: 150,
    jpegQuality: 0.75,
    summary: '150 DPI · JPEG 0.75',
  },
  light: {
    label: 'Light',
    dpi: 110,
    jpegQuality: 0.62,
    summary: '110 DPI · JPEG 0.62',
  },
};

export interface OptimizeProgress {
  phase: string;
  current: number;
  total: number;
  percent: number;
}

export interface OptimizeResult {
  fileId: string;
  blob: Blob;
  fileName: string;
  mimeType: string;
  originalSize: number;
  optimizedSize: number;
  savedBytes: number;
  savedPercent: number;
  usedOriginal: boolean;
  fallbackReason?: string;
  modeUsed: OptimizeMode;
  presetUsed?: PdfPreset;
  detailText?: string;
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF_MIME = 'application/pdf';
const MAX_DOCX_IMAGE_WIDTH = 1600;
const DOCX_JPEG_QUALITY = 0.72;
const MAX_PDF_CANVAS_SIDE = 3600;
const MIN_SAVINGS_RATIO = 0.05;

export function getFileKind(file: File): FileKind {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.pdf') || file.type === PDF_MIME) return 'pdf';
  if (lower.endsWith('.docx') || file.type === DOCX_MIME) return 'docx';
  return 'other';
}

function makeFileId(file: File, suffix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${file.name}-${file.size}-${suffix}-${rand}`;
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode embedded image.'));
    };
    img.src = url;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) resolve(result);
        else reject(new Error('Canvas encoding returned empty output.'));
      },
      mimeType,
      quality
    );
  });
}

function buildOriginalResult(
  file: File,
  modeUsed: OptimizeMode,
  presetUsed?: PdfPreset,
  fallbackReason?: string,
  detailText?: string
): OptimizeResult {
  const kind = getFileKind(file);
  const mimeType =
    file.type || (kind === 'pdf' ? PDF_MIME : kind === 'docx' ? DOCX_MIME : 'application/octet-stream');
  return {
    fileId: makeFileId(file, 'orig'),
    blob: file,
    fileName: file.name,
    mimeType,
    originalSize: file.size,
    optimizedSize: file.size,
    savedBytes: 0,
    savedPercent: 0,
    usedOriginal: true,
    fallbackReason,
    modeUsed,
    presetUsed,
    detailText,
  };
}

async function optimizeDocx(
  file: File,
  onProgress?: (progress: OptimizeProgress) => void
): Promise<OptimizeResult> {
  onProgress?.({
    phase: 'Reading DOCX package…',
    current: 0,
    total: 1,
    percent: 5,
  });

  const arrayBuffer = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(arrayBuffer);

  const mediaEntries: { path: string; isJpeg: boolean; entry: JSZip.JSZipObject }[] = [];
  zip.forEach((relativePath, entry) => {
    if (entry.dir) return;
    if (!/^word\/media\/.+/i.test(relativePath)) return;
    if (/\.(jpe?g)$/i.test(relativePath)) {
      mediaEntries.push({ path: relativePath, isJpeg: true, entry });
    } else if (/\.png$/i.test(relativePath)) {
      mediaEntries.push({ path: relativePath, isJpeg: false, entry });
    }
  });

  let replacedCount = 0;
  const totalImages = mediaEntries.length;

  for (let i = 0; i < totalImages; i++) {
    const item = mediaEntries[i];
    onProgress?.({
      phase: `Optimizing image ${i + 1} of ${totalImages}`,
      current: i + 1,
      total: totalImages,
      percent: Math.round(10 + ((i + 1) / Math.max(totalImages, 1)) * 70),
    });

    try {
      const originalBytes = await item.entry.async('uint8array');
      const sourceMime = item.isJpeg ? 'image/jpeg' : 'image/png';
      const img = await loadImageFromBlob(
        new Blob([new Uint8Array(originalBytes)], { type: sourceMime })
      );

      const scale = img.naturalWidth > MAX_DOCX_IMAGE_WIDTH ? MAX_DOCX_IMAGE_WIDTH / img.naturalWidth : 1;
      const targetWidth = Math.max(1, Math.round(img.naturalWidth * scale));
      const targetHeight = Math.max(1, Math.round(img.naturalHeight * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        canvas.width = 0;
        canvas.height = 0;
        continue;
      }

      if (item.isJpeg) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetWidth, targetHeight);
      }
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

      const encodedBlob = item.isJpeg
        ? await canvasToBlob(canvas, 'image/jpeg', DOCX_JPEG_QUALITY)
        : await canvasToBlob(canvas, 'image/png');

      canvas.width = 0;
      canvas.height = 0;

      if (encodedBlob.size > 0 && encodedBlob.size < originalBytes.byteLength) {
        const nextBytes = new Uint8Array(await encodedBlob.arrayBuffer());
        // Preserve exact path and extension so [Content_Types].xml and .rels remain intact
        zip.file(item.path, nextBytes, { binary: true });
        replacedCount += 1;
      }
    } catch {
      // Leave any unsupported or undecodable media item untouched
    }
  }

  onProgress?.({
    phase: 'Repacking DOCX (DEFLATE L9)…',
    current: totalImages,
    total: totalImages,
    percent: 90,
  });

  const optimizedBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
    mimeType: DOCX_MIME,
  });

  onProgress?.({
    phase: 'Done',
    current: totalImages,
    total: totalImages,
    percent: 100,
  });

  const savedBytes = file.size - optimizedBlob.size;
  const savingsRatio = file.size > 0 ? savedBytes / file.size : 0;

  if (savingsRatio < MIN_SAVINGS_RATIO) {
    return buildOriginalResult(
      file,
      'compact',
      undefined,
      'Savings under 5% — automatically kept the Original file.',
      totalImages > 0
        ? `Checked ${totalImages} embedded image${totalImages === 1 ? '' : 's'}.`
        : 'No compressible JPG/PNG images found inside document.'
    );
  }

  return {
    fileId: makeFileId(file, 'docx-compact'),
    blob: optimizedBlob,
    fileName: file.name,
    mimeType: DOCX_MIME,
    originalSize: file.size,
    optimizedSize: optimizedBlob.size,
    savedBytes,
    savedPercent: Math.round(savingsRatio * 1000) / 10,
    usedOriginal: false,
    modeUsed: 'compact',
    detailText:
      totalImages > 0
        ? `Optimized ${replacedCount}/${totalImages} image${totalImages === 1 ? '' : 's'} · XML untouched`
        : 'Repacked with DEFLATE level 9 · XML untouched',
  };
}

async function optimizePdf(
  file: File,
  preset: PdfPreset,
  onProgress?: (progress: OptimizeProgress) => void
): Promise<OptimizeResult> {
  const cfg = PDF_PRESETS[preset];
  onProgress?.({
    phase: 'Opening PDF…',
    current: 0,
    total: 1,
    percent: 3,
  });

  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data });
  const srcPdf = await loadingTask.promise;

  try {
    const numPages = srcPdf.numPages;
    const outPdf = await PDFDocument.create();

    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      onProgress?.({
        phase: `Compressing page ${pageNum} of ${numPages}`,
        current: pageNum,
        total: numPages,
        percent: Math.round(5 + ((pageNum - 1) / Math.max(numPages, 1)) * 85),
      });

      const page = await srcPdf.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      let renderScale = cfg.dpi / 72;

      const maxDim = Math.max(baseViewport.width * renderScale, baseViewport.height * renderScale);
      if (maxDim > MAX_PDF_CANVAS_SIDE) {
        renderScale = renderScale * (MAX_PDF_CANVAS_SIDE / maxDim);
      }

      const viewport = page.getViewport({ scale: renderScale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Could not initialize 2D canvas context for PDF rendering.');
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvas,
        canvasContext: ctx,
        viewport,
      }).promise;

      const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', cfg.jpegQuality);
      const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());

      // Release canvas backing buffer immediately to stay lean on mobile WebView
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();

      const embedded = await outPdf.embedJpg(jpegBytes);
      const outPage = outPdf.addPage([baseViewport.width, baseViewport.height]);
      outPage.drawImage(embedded, {
        x: 0,
        y: 0,
        width: baseViewport.width,
        height: baseViewport.height,
      });
    }

    onProgress?.({
      phase: 'Finalizing PDF…',
      current: numPages,
      total: numPages,
      percent: 95,
    });

    const outBytes = await outPdf.save({ useObjectStreams: true });
    const optimizedBlob = new Blob([new Uint8Array(outBytes)], { type: PDF_MIME });

    onProgress?.({
      phase: 'Done',
      current: numPages,
      total: numPages,
      percent: 100,
    });

    const savedBytes = file.size - optimizedBlob.size;
    const savingsRatio = file.size > 0 ? savedBytes / file.size : 0;

    if (savingsRatio < MIN_SAVINGS_RATIO) {
      return buildOriginalResult(
        file,
        'compact',
        preset,
        'Savings under 5% — automatically kept the Original PDF.',
        `Scanned ${numPages} page${numPages === 1 ? '' : 's'} at ${cfg.dpi} DPI.`
      );
    }

    return {
      fileId: makeFileId(file, `pdf-${preset}`),
      blob: optimizedBlob,
      fileName: file.name,
      mimeType: PDF_MIME,
      originalSize: file.size,
      optimizedSize: optimizedBlob.size,
      savedBytes,
      savedPercent: Math.round(savingsRatio * 1000) / 10,
      usedOriginal: false,
      modeUsed: 'compact',
      presetUsed: preset,
      detailText: `${numPages} page${numPages === 1 ? '' : 's'} · ${cfg.label} (${cfg.dpi} DPI)`,
    };
  } finally {
    await loadingTask.destroy();
  }
}

export async function prepareFileForTransfer(
  file: File,
  mode: OptimizeMode,
  pdfPreset: PdfPreset,
  onProgress?: (progress: OptimizeProgress) => void
): Promise<OptimizeResult> {
  const kind = getFileKind(file);
  if (mode === 'original' || kind === 'other') {
    return buildOriginalResult(file, 'original');
  }

  if (kind === 'docx') {
    return optimizeDocx(file, onProgress);
  }

  return optimizePdf(file, pdfPreset, onProgress);
}
