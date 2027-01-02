import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { inspectFileBytes, type FileBytesSafetyResult } from './fileSafety';

const NATIVE_BATCH_BYTES = 1024 * 1024; // ~1 MB base64 write batches on Android
export const QUARANTINE_ROOT_DIR = 'quarantine';
const OPFS_QUARANTINE_PREFIX = 'quarantine_';

export interface CompletedFile {
  id: string;
  name: string;
  safeName: string;
  size: number;
  mime: string;
  expectedSha256: string;
  computedSha256: string;
  intact: boolean;
  storage: 'native' | 'opfs' | 'memory';
  quarantinePath?: string;
  uri?: string;
  opfsName?: string;
  blob?: Blob;
  safety: FileBytesSafetyResult;
  saved?: boolean;
  savedPath?: string;
}

export interface StreamFileWriter {
  storage: CompletedFile['storage'];
  /**
   * Append a verified sequential block of raw bytes to quarantine storage.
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
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'docbeam-file';
  }
  return cleaned;
}

function sanitizeTransferId(transferId?: string): string {
  const raw = transferId || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return cleaned || Date.now().toString(36);
}

function createHeaderCollector() {
  const buf = new Uint8Array(16);
  let filled = 0;
  return {
    push(chunks: Uint8Array[]) {
      if (filled >= 16) return;
      for (const chunk of chunks) {
        if (filled >= 16 || chunk.byteLength === 0) continue;
        const copyLen = Math.min(16 - filled, chunk.byteLength);
        buf.set(chunk.subarray(0, copyLen), filled);
        filled += copyLen;
      }
    },
    bytes(): Uint8Array {
      return buf.slice(0, filled);
    },
  };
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

function makeDocumentsPath(safeName: string): string {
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

async function createNativeQuarantineWriter(
  safeName: string,
  transferId?: string
): Promise<StreamFileWriter> {
  const folder = `${QUARANTINE_ROOT_DIR}/${sanitizeTransferId(transferId)}`;
  const path = `${folder}/${safeName}`;
  const header = createHeaderCollector();
  let wroteFirstBatch = false;
  let fileUri = '';
  let aborted = false;

  const appendBatch = async (bytes: Uint8Array | null) => {
    if (aborted) return;
    const base64Data =
      bytes && bytes.byteLength > 0 ? await blobToBase64(new Blob([new Uint8Array(bytes)])) : '';

    if (!wroteFirstBatch) {
      // Strictly write to private Directory.Cache quarantine — NEVER Directory.Documents
      const res = await Filesystem.writeFile({
        path,
        data: base64Data,
        directory: Directory.Cache,
        recursive: true,
      });
      fileUri = res.uri;
      wroteFirstBatch = true;
    } else if (base64Data.length > 0) {
      await Filesystem.appendFile({
        path,
        data: base64Data,
        directory: Directory.Cache,
      });
    }
  };

  return {
    storage: 'native',
    async writeVerifiedBlock(chunks: Uint8Array[]) {
      if (aborted) return;
      header.push(chunks);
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
          const uriRes = await Filesystem.getUri({ path, directory: Directory.Cache });
          fileUri = uriRes.uri;
        } catch {
          // Leave uri empty if unavailable
        }
      }
      const safety = inspectFileBytes(meta.name, header.bytes());
      return {
        ...meta,
        safeName,
        intact: meta.expectedSha256.toLowerCase() === meta.computedSha256.toLowerCase(),
        storage: 'native',
        quarantinePath: path,
        uri: fileUri,
        safety,
      };
    },
    async abort() {
      aborted = true;
      if (wroteFirstBatch) {
        try {
          await Filesystem.deleteFile({ path, directory: Directory.Cache });
        } catch {
          // Ignore cleanup errors
        }
        try {
          await Filesystem.rmdir({ path: folder, directory: Directory.Cache, recursive: true });
        } catch {
          // Ignore cleanup errors
        }
      }
    },
  };
}

async function tryCreateOpfsQuarantineWriter(
  safeName: string,
  transferId?: string
): Promise<StreamFileWriter | null> {
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.storage ||
      typeof navigator.storage.getDirectory !== 'function'
    ) {
      return null;
    }

    const root = await navigator.storage.getDirectory();
    const opfsName = `${OPFS_QUARANTINE_PREFIX}${sanitizeTransferId(transferId)}_${safeName}`;
    const fileHandle = await root.getFileHandle(opfsName, { create: true });
    if (typeof fileHandle.createWritable !== 'function') {
      await root.removeEntry(opfsName).catch(() => {});
      return null;
    }

    const writable = await fileHandle.createWritable();
    const header = createHeaderCollector();
    let closed = false;

    return {
      storage: 'opfs',
      async writeVerifiedBlock(chunks: Uint8Array[]) {
        if (closed) return;
        header.push(chunks);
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
        const safety = inspectFileBytes(meta.name, header.bytes());
        return {
          ...meta,
          safeName,
          intact: meta.expectedSha256.toLowerCase() === meta.computedSha256.toLowerCase(),
          storage: 'opfs',
          opfsName,
          safety,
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

function createMemoryQuarantineWriter(safeName: string, mime: string): StreamFileWriter {
  const header = createHeaderCollector();
  let parts: BlobPart[] = [];
  let aborted = false;

  return {
    storage: 'memory',
    async writeVerifiedBlock(chunks: Uint8Array[]) {
      if (aborted) return;
      header.push(chunks);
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
      const safety = inspectFileBytes(meta.name, header.bytes());
      return {
        ...meta,
        safeName,
        intact: meta.expectedSha256.toLowerCase() === meta.computedSha256.toLowerCase(),
        storage: 'memory',
        blob,
        safety,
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
  transferId?: string
): Promise<StreamFileWriter> {
  const safeName = sanitizeFilename(name);

  if (Capacitor.isNativePlatform()) {
    return createNativeQuarantineWriter(safeName, transferId);
  }

  const opfsWriter = await tryCreateOpfsQuarantineWriter(safeName, transferId);
  if (opfsWriter) return opfsWriter;

  return createMemoryQuarantineWriter(safeName, mime);
}

/**
 * Silently wipe any leftover quarantined files on app launch.
 */
export async function wipeQuarantineCache(): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    try {
      await Filesystem.rmdir({
        path: QUARANTINE_ROOT_DIR,
        directory: Directory.Cache,
        recursive: true,
      });
    } catch {
      // Ignore if quarantine directory does not exist
    }
    return;
  }

  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.getDirectory === 'function'
    ) {
      const root = await navigator.storage.getDirectory();
      const entries: string[] = [];
      const iterable = root as unknown as { keys?: () => AsyncIterable<string> };
      if (typeof iterable.keys === 'function') {
        for await (const key of iterable.keys()) {
          if (key.startsWith(OPFS_QUARANTINE_PREFIX) || key.startsWith('docbeam_')) {
            entries.push(key);
          }
        }
      }
      for (const name of entries) {
        await root.removeEntry(name).catch(() => {});
      }
    }
  } catch {
    // Ignore OPFS errors on startup
  }
}

export async function deleteQuarantinedFile(file: CompletedFile): Promise<void> {
  if (file.storage === 'native' && file.quarantinePath) {
    try {
      await Filesystem.deleteFile({
        path: file.quarantinePath,
        directory: Directory.Cache,
      });
    } catch {
      // Ignore if already deleted
    }
    const lastSlash = file.quarantinePath.lastIndexOf('/');
    if (lastSlash > QUARANTINE_ROOT_DIR.length) {
      const parentDir = file.quarantinePath.slice(0, lastSlash);
      try {
        await Filesystem.rmdir({
          path: parentDir,
          directory: Directory.Cache,
          recursive: true,
        });
      } catch {
        // Ignore if directory already removed or not empty
      }
    }
    return;
  }

  if (file.storage === 'opfs' && file.opfsName) {
    await cleanupOpfsFile(file.opfsName);
  }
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

/**
 * Explicitly approve and move/copy a quarantined file to device storage.
 * - Android APK: copies from Directory.Cache/quarantine/... to Directory.Documents/DocBeam/<safeName> + @capacitor/share.
 * - Web: triggers browser download from OPFS or Blob quarantine, then wipes quarantine.
 */
export async function saveQuarantinedFileToDevice(
  file: CompletedFile
): Promise<{ status: 'shared' | 'saved' | 'downloaded' | 'cancelled'; savedPath?: string; uri?: string }> {
  if (file.storage === 'native' && file.quarantinePath) {
    const destPath = makeDocumentsPath(file.safeName || sanitizeFilename(file.name));
    await Filesystem.mkdir({
      path: 'DocBeam',
      directory: Directory.Documents,
      recursive: true,
    }).catch(() => {});

    let destUri = '';
    try {
      await Filesystem.copy({
        from: file.quarantinePath,
        directory: Directory.Cache,
        to: destPath,
        toDirectory: Directory.Documents,
      });
      const uriRes = await Filesystem.getUri({
        path: destPath,
        directory: Directory.Documents,
      });
      destUri = uriRes.uri;
    } catch {
      // Fallback: read base64 from Cache and write to Documents
      const readRes = await Filesystem.readFile({
        path: file.quarantinePath,
        directory: Directory.Cache,
      });
      const writeRes = await Filesystem.writeFile({
        path: destPath,
        data: readRes.data,
        directory: Directory.Documents,
        recursive: true,
      });
      destUri = writeRes.uri;
    }

    await deleteQuarantinedFile(file);

    if (destUri) {
      try {
        await Share.share({
          title: file.name,
          files: [destUri],
          dialogTitle: 'Open or Save File',
        });
        return { status: 'shared', savedPath: destPath, uri: destUri };
      } catch (err) {
        const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
        if (msg.includes('cancel')) {
          return { status: 'saved', savedPath: destPath, uri: destUri };
        }
        return { status: 'saved', savedPath: destPath, uri: destUri };
      }
    }

    return { status: 'saved', savedPath: destPath };
  }

  if (file.storage === 'opfs' && file.opfsName) {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(file.opfsName);
    const diskFile = await handle.getFile();
    triggerBrowserDownload(diskFile, file.safeName || file.name);
    await cleanupOpfsFile(file.opfsName);
    return { status: 'downloaded' };
  }

  if (file.blob) {
    triggerBrowserDownload(file.blob, file.safeName || file.name);
    return { status: 'downloaded' };
  }

  throw new Error('File data is no longer available in quarantine.');
}

export async function saveOrOpenCompletedFile(
  file: CompletedFile
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const res = await saveQuarantinedFileToDevice(file);
  if (res.status === 'saved') return 'shared';
  return res.status;
}

export async function saveAllCompletedFiles(files: CompletedFile[]): Promise<CompletedFile[]> {
  const safeFiles = files.filter((f) => !f.saved && f.safety.level !== 'danger');
  const savedIds = new Set<string>();
  const savedPaths = new Map<string, { path?: string; uri?: string }>();

  for (let i = 0; i < safeFiles.length; i++) {
    const file = safeFiles[i];
    const res = await saveQuarantinedFileToDevice(file);
    savedIds.add(file.id);
    savedPaths.set(file.id, { path: res.savedPath, uri: res.uri });
    if (!Capacitor.isNativePlatform() && i < safeFiles.length - 1) {
      await new Promise((r) => window.setTimeout(r, 250));
    }
  }

  return files.map((f) =>
    savedIds.has(f.id)
      ? {
          ...f,
          saved: true,
          savedPath: savedPaths.get(f.id)?.path,
          uri: savedPaths.get(f.id)?.uri ?? f.uri,
        }
      : f
  );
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
