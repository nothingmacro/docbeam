import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'docbeam-file';
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('Failed to read file data as base64.'));
        return;
      }
      const commaIndex = reader.result.indexOf(',');
      if (commaIndex === -1) {
        reject(new Error('Unexpected data URL format.'));
        return;
      }
      resolve(reader.result.slice(commaIndex + 1));
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('FileReader failed while encoding file.'));
    };
    reader.readAsDataURL(blob);
  });
}

export type SaveOutcome = 'shared' | 'downloaded' | 'cancelled';

export async function saveReceivedFile(blob: Blob, filename: string): Promise<SaveOutcome> {
  const safeName = sanitizeFilename(filename);

  if (Capacitor.isNativePlatform()) {
    const base64Data = await blobToBase64(blob);
    const writeResult = await Filesystem.writeFile({
      path: `received/${safeName}`,
      data: base64Data,
      directory: Directory.Cache,
      recursive: true,
    });

    try {
      await Share.share({
        title: safeName,
        files: [writeResult.uri],
        dialogTitle: 'Open or Save File',
      });
      return 'shared';
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      if (msg.includes('cancel')) {
        return 'cancelled';
      }
      throw err;
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = safeName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  // Give mobile browsers enough time to start reading the blob URL before revoking
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 15_000);

  return 'downloaded';
}

export async function shareTextOrUrl(title: string, text: string, url: string): Promise<boolean> {
  if (Capacitor.isNativePlatform()) {
    try {
      await Share.share({
        title,
        text,
        url,
        dialogTitle: title,
      });
      return true;
    } catch {
      return false;
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text, url });
      return true;
    } catch {
      return false;
    }
  }

  return false;
}
