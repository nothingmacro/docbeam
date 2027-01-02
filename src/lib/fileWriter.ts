import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const NATIVE_BATCH_BYTES = 1024 * 1024; // ~1 MB base64 write batches on Android

export interface CompletedFile {
  id: string;
  name: string;
  size: number;
  mime: string;
  expectedSha256: string;
  computedSha256: string;
  intact: boolean;
  storage: 'native' | 'opfs' | 'memory';
  uri?: string;
  opfsName?: string;
  blob?: Blob;
}

export interface StreamFileWriter {
  storage: CompletedFile['storage'];
  /**
   * Append a verified sequential block of raw bytes to storage.
   * Writing only verified 4 MB blocks keeps partial-file resume 100% duplicate-free.
   */
  writeVerifiedBlock(chunks: Uint8Array[]): Promise<void>;
  finish(meta: {
    id: string;
    name: string;
    size: number;
    mime: string;
    expectedSha256: string;
    computedSha256: string;
  }): Promise<CompletedFile>;
  abort(): Promise<void>;
}

export function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'docbeam-file';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('Failed to encode batch as base64.'));
        return;
      }
      const commaIdx = reader.result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Invalid data URL while encoding batch.'));
        return;
      }
      resolve(reader.result.slice(commaIdx + 1));
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('FileReader failed while encoding batch.'));
    };
    reader.readAsDataURL(blob);
  });
}

function makeUniquePath(safeName: string): string {
  const dot = safeName.lastIndexOf('.');
  const stamp = Date.now().toString(36).slice(-4);
  if (dot > 0) {
    return `DocBeam/${safeName.slice(0, dot)}_${stamp}${safeName.slice(dot)}`;
  }
  return `DocBeam/${safeName}_${stamp}`;
}

function splitIntoBatches(chunks: Uint8Array[], maxBytes: number): Uint8Array[] {
  const batches: Uint8Array[] = [];
  let current: Uint8Array[] = [];
  let currentLen = 0;

  const flush = () => {
    if (currentLen === 0) return;
    const merged = new Uint8Array(currentLen);
    let offset = 0;
    for (const part of current) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    batches.push(merged);
    current = [];
    currentLen = 0;
  };

  for (const chunk of chunks) {
    if (chunk.byteLength === 0) continue;
    if (currentLen > 0 && currentLen + chunk.byteLength > maxBytes) {
      flush();
    }
    current.push(chunk);
    currentLen += chunk.byteLength;
  }
  flush();
  return batches;
}

async function createNativeWriter(safeName: string): Promise<StreamFileWriter> {
  const path = makeUniquePath(safeName);
  let directory: Directory = Directory.Documents;
  let wroteFirstBatch = false;
  let fileUri = '';
  let aborted = false;

  const appendBatch = async (bytes: Uint8Array | null) => {
    if (aborted) return;
    const base64Data =
      bytes && bytes.byteLength > 0 ? await blobToBase64(new Blob([new Uint8Array(bytes)])) : '';

    if (!wroteFirstBatch) {
      try {
        const res = await Filesystem.writeFile({
          path,
          data: base64Data,
          directory,
          recursive: true,
        });
        fileUri = res.uri;
        wroteFirstBatch = true;
      } catch {
        // Fallback to Directory.Cache if scoped storage blocks Documents
        directory = Directory.Cache;
        const res = await Filesystem.writeFile({
          path,
          data: base64Data,
          directory,
          recursive: true,
        });
        fileUri = res.uri;
        wroteFirstBatch = true;
      }
    } else if (base64Data.length > 0) {
      await Filesystem.appendFile({
        path,
        data: base64Data,
        directory,
      });
    }
  };

  return {
    storage: 'native',
    async writeVerifiedBlock(chunks: Uint8Array[]) {
      if (aborted) return;
      const batches = splitIntoBatches(chunks, NATIVE_BATCH_BYTES);
      for (const batch of batches) {
        if (aborted) return;
        await appendBatch(batch);
      }
    },
    async finish(meta) {
      if (!wroteFirstBatch) {
        await appendBatch(null);
      }
      if (!fileUri) {
        try {
          const uriRes = await Filesystem.getUri({ path, directory });
          fileUri = uriRes.uri;
        } catch {
          // Leave uri empty if unavailable
        }
      }
      return {
        ...meta,
        intact: meta.expectedSha256.toLowerCase() === meta.computedSha256.toLowerCase(),
        storage: 'native',
        uri: fileUri,
      };
    },
    async abort() {
      aborted = true;
      if (wroteFirstBatch) {
        try {
          await Filesystem.deleteFile({ path, directory });
        } catch {
          // Ignore cleanup errors
        }
      }
    },
  };
}

async function tryCreateOpfsWriter(safeName: string): Promise<StreamFileWriter | null> {
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.storage ||
      typeof navigator.storage.getDirectory !== 'function'
    ) {
      return null;
    }

    const root = await navigator.storage.getDirectory();
    const opfsName = `docbeam_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`;
    const fileHandle = await root.getFileHandle(opfsName, { create: true });
    if (typeof fileHandle.createWritable !== 'function') {
      await root.removeEntry(opfsName).catch(() => {});
      return null;
    }

    const writable = await fileHandle.createWritable();
    let closed = false;

    return {
      storage: 'opfs',
      async writeVerifiedBlock(chunks: Uint8Array[]) {
        if (closed) return;
        for (const chunk of chunks) {
          if (chunk.byteLength > 0) {
            await writable.write(new Uint8Array(chunk));
          }
        }
      },
      async finish(meta) {
        if (!closed) {
          closed = true;
          await writable.close();
        }
        return {
          ...meta,
          intact: meta.expectedSha256.toLowerCase() === meta.computedSha256.toLowerCase(),
          storage: 'opfs',
          opfsName,
        };
      },
      async abort() {
        if (!closed) {
          closed = true;
          try {
            await writable.abort();
          } catch {
            // Ignore
          }
        }
        try {
          await root.removeEntry(opfsName);
        } catch {
          // Ignore
        }
      },
    };
  } catch {
    return null;
  }
}

function createMemoryWriter(mime: string): StreamFileWriter {
  let parts: BlobPart[] = [];
  let aborted = false;

  return {
    storage: 'memory',
    async writeVerifiedBlock(chunks: Uint8Array[]) {
      if (aborted) return;
      for (const chunk of chunks) {
        if (chunk.byteLength > 0) {
          const copy = new Uint8Array(chunk.byteLength);
          copy.set(chunk);
          parts.push(copy);
        }
      }
    },
    async finish(meta) {
      const blob = new Blob(parts, { type: mime || 'application/octet-stream' });
      parts = [];
      return {
        ...meta,
        intact: meta.expectedSha256.toLowerCase() === meta.computedSha256.toLowerCase(),
        storage: 'memory',
        blob,
      };
    },
    async abort() {
      aborted = true;
      parts = [];
    },
  };
}

export async function createFileWriter(name: string, mime: string): Promise<StreamFileWriter> {
  const safeName = sanitizeFilename(name);

  if (Capacitor.isNativePlatform()) {
    return createNativeWriter(safeName);
  }

  const opfsWriter = await tryCreateOpfsWriter(safeName);
  if (opfsWriter) return opfsWriter;

  return createMemoryWriter(mime);
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = sanitizeFilename(filename);
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 15_000);
}

export async function saveOrOpenCompletedFile(
  file: CompletedFile
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  if (file.storage === 'native' && file.uri) {
    try {
      await Share.share({
        title: file.name,
        files: [file.uri],
        dialogTitle: 'Open or Save File',
      });
      return 'shared';
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      if (msg.includes('cancel')) return 'cancelled';
      throw err;
    }
  }

  if (file.storage === 'opfs' && file.opfsName) {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(file.opfsName);
    const diskFile = await handle.getFile();
    triggerBrowserDownload(diskFile, file.name);
    return 'downloaded';
  }

  if (file.blob) {
    triggerBrowserDownload(file.blob, file.name);
    return 'downloaded';
  }

  throw new Error('File data is no longer available.');
}

export async function saveAllCompletedFiles(files: CompletedFile[]): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    const uris = files.map((f) => f.uri).filter((u): u is string => Boolean(u));
    if (uris.length > 0) {
      try {
        await Share.share({
          title: `DocBeam (${uris.length} files)`,
          files: uris,
          dialogTitle: 'Open or Save Files',
        });
      } catch {
        // User dismissed share sheet
      }
    }
    return;
  }

  for (let i = 0; i < files.length; i++) {
    await saveOrOpenCompletedFile(files[i]);
    if (i < files.length - 1) {
      await new Promise((r) => window.setTimeout(r, 250));
    }
  }
}

export async function cleanupOpfsFile(opfsName?: string): Promise<void> {
  if (!opfsName) return;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(opfsName);
  } catch {
    // Ignore
  }
}

export async function shareTextOrUrl(title: string, text: string, url: string): Promise<boolean> {
  if (Capacitor.isNativePlatform()) {
    try {
      await Share.share({ title, text, url, dialogTitle: title });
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
