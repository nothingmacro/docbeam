import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const NATIVE_FLUSH_BYTES = 1024 * 1024; // Flush ~1 MB batches to Android disk

export interface CompletedFile {
  id: string;
  name: string;
  size: number;
  mime: string;
  expectedSha256: string;
  computedSha256: string;
  intact: boolean;
  storage: 'native' | 'opfs' | 'picker' | 'memory';
  uri?: string;
  opfsName?: string;
  blob?: Blob;
}

export interface StreamFileWriter {
  storage: CompletedFile['storage'];
  writeChunk(chunk: Uint8Array): Promise<void>;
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
        reject(new Error('Failed to encode chunk batch as base64.'));
        return;
      }
      const commaIdx = reader.result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Invalid data URL while encoding chunk batch.'));
        return;
      }
      resolve(reader.result.slice(commaIdx + 1));
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('FileReader failed while encoding chunk batch.'));
    };
    reader.readAsDataURL(blob);
  });
}

function concatUint8Arrays(parts: Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function makeUniquePath(safeName: string): string {
  const dot = safeName.lastIndexOf('.');
  const stamp = Date.now().toString(36).slice(-4);
  if (dot > 0) {
    return `DocBeam/${safeName.slice(0, dot)}_${stamp}${safeName.slice(dot)}`;
  }
  return `DocBeam/${safeName}_${stamp}`;
}

export function supportsSaveFilePicker(): boolean {
  return (
    !Capacitor.isNativePlatform() &&
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function'
  );
}

export async function requestSaveFileHandle(
  suggestedName?: string
): Promise<FileSystemFileHandle | null> {
  if (!supportsSaveFilePicker()) return null;
  const picker = (
    window as unknown as {
      showSaveFilePicker: (opts?: { suggestedName?: string }) => Promise<FileSystemFileHandle>;
    }
  ).showSaveFilePicker;
  try {
    return await picker(suggestedName ? { suggestedName } : undefined);
  } catch {
    return null;
  }
}

async function createNativeWriter(safeName: string): Promise<StreamFileWriter> {
  const path = makeUniquePath(safeName);
  let directory: Directory = Directory.Documents;
  let wroteFirstBatch = false;
  let fileUri = '';
  let bufferedParts: Uint8Array[] = [];
  let bufferedBytes = 0;
  let aborted = false;

  const flushBatch = async (forceEmpty = false) => {
    if (aborted) return;
    if (bufferedBytes === 0 && !forceEmpty) return;

    const merged = concatUint8Arrays(bufferedParts, bufferedBytes);
    bufferedParts = [];
    bufferedBytes = 0;

    const base64Data = merged.byteLength > 0 ? await blobToBase64(new Blob([new Uint8Array(merged)])) : '';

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
    } else {
      await Filesystem.appendFile({
        path,
        data: base64Data,
        directory,
      });
    }
  };

  return {
    storage: 'native',
    async writeChunk(chunk: Uint8Array) {
      if (aborted) return;
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      bufferedParts.push(copy);
      bufferedBytes += copy.byteLength;
      if (bufferedBytes >= NATIVE_FLUSH_BYTES) {
        await flushBatch();
      }
    },
    async finish(meta) {
      await flushBatch(!wroteFirstBatch);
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
      bufferedParts = [];
      bufferedBytes = 0;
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

async function createPickerWriter(handle: FileSystemFileHandle): Promise<StreamFileWriter> {
  const writable = await handle.createWritable();
  let closed = false;

  return {
    storage: 'picker',
    async writeChunk(chunk: Uint8Array) {
      if (closed) return;
      await writable.write(new Uint8Array(chunk));
    },
    async finish(meta) {
      if (!closed) {
        closed = true;
        await writable.close();
      }
      return {
        ...meta,
        intact: meta.expectedSha256.toLowerCase() === meta.computedSha256.toLowerCase(),
        storage: 'picker',
      };
    },
    async abort() {
      if (!closed) {
        closed = true;
        try {
          await writable.abort();
        } catch {
          // Ignore abort errors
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
      async writeChunk(chunk: Uint8Array) {
        if (closed) return;
        await writable.write(new Uint8Array(chunk));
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
    async writeChunk(chunk: Uint8Array) {
      if (aborted) return;
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      parts.push(copy);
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

export async function createFileWriter(
  name: string,
  mime: string,
  options?: { pickerHandle?: FileSystemFileHandle | null }
): Promise<StreamFileWriter> {
  const safeName = sanitizeFilename(name);

  if (options?.pickerHandle) {
    try {
      return await createPickerWriter(options.pickerHandle);
    } catch {
      // Fall through to standard writer if handle is invalidated
    }
  }

  if (Capacitor.isNativePlatform()) {
    return createNativeWriter(safeName);
  }

  const opfsWriter = await tryCreateOpfsWriter(safeName);
  if (opfsWriter) {
    return opfsWriter;
  }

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
): Promise<'shared' | 'downloaded' | 'saved' | 'cancelled'> {
  if (file.storage === 'picker') {
    return 'saved';
  }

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
      if (msg.includes('cancel')) {
        return 'cancelled';
      }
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
    const file = files[i];
    if (file.storage === 'picker') continue;
    await saveOrOpenCompletedFile(file);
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
