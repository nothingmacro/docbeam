import { unzlibSync, zlibSync } from 'fflate';
import { sha256 } from 'js-sha256';
import type { DataConnection } from 'peerjs';

export const CHUNK_SIZE = 64 * 1024; // 64 KB
export const MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MB
export const ACK_INTERVAL_CHUNKS = 8; // 512 KB

export type TransferStatus =
  | 'idle'
  | 'waiting'
  | 'connecting'
  | 'connected'
  | 'transferring'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface QueueMetaMessage {
  type: 'QUEUE_META';
  queueId: string;
  totalFiles: number;
  totalBytes: number;
}

export interface FileStartMessage {
  type: 'FILE_START';
  queueId: string;
  fileIndex: number;
  name: string;
  size: number;
  mime: string;
  totalChunks: number;
  compressed: boolean;
}

export interface ChunkMessage {
  type: 'CHUNK';
  queueId: string;
  fileIndex: number;
  chunkIndex: number;
  buffer: ArrayBuffer;
}

export interface AckMessage {
  type: 'ACK';
  queueId: string;
  fileIndex: number;
  lastChunkIndex: number;
}

export interface FileEndMessage {
  type: 'FILE_END';
  queueId: string;
  fileIndex: number;
  sha256: string;
}

export interface ResumeFromMessage {
  type: 'RESUME_FROM';
  queueId: string;
  fileIndex: number;
  chunkIndex: number;
}

export interface CancelMessage {
  type: 'CANCEL';
  reason?: string;
}

export type ProtocolMessage =
  | QueueMetaMessage
  | FileStartMessage
  | ChunkMessage
  | AckMessage
  | FileEndMessage
  | ResumeFromMessage
  | CancelMessage;

export interface TransferProgress {
  fileIndex: number;
  totalFiles: number;
  fileName: string;
  fileBytesDone: number;
  fileTotalBytes: number;
  queueBytesDone: number;
  queueTotalBytes: number;
  percent: number;
  speedBps: number;
  etaSec: number;
  compressed: boolean;
  wireSavedBytes: number;
  wireSavedPercent: number;
}

export type Sha256Hasher = ReturnType<typeof sha256.create>;

export function createSha256Hasher(): Sha256Hasher {
  return sha256.create();
}

export function isProtocolMessage(value: unknown): value is ProtocolMessage {
  if (!value || typeof value !== 'object') return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === 'QUEUE_META' ||
    type === 'FILE_START' ||
    type === 'CHUNK' ||
    type === 'ACK' ||
    type === 'FILE_END' ||
    type === 'RESUME_FROM' ||
    type === 'CANCEL'
  );
}

export function isConnectionOpen(conn: DataConnection | null): conn is DataConnection {
  return Boolean(conn && conn.open);
}

export function safeSend(conn: DataConnection | null, message: ProtocolMessage): boolean {
  if (!conn || !conn.open) return false;
  try {
    conn.send(message);
    return true;
  } catch {
    return false;
  }
}

export function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function normalizeIncomingBytes(
  data: ArrayBuffer | ArrayBufferView | Blob
): Promise<Uint8Array> {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(await data.arrayBuffer());
}

/**
 * Smart Auto-Lossless probe: test the first 64 KB with fflate zlibSync level 6.
 * Activate lossless chunk compression only if sample shrinks below 90%.
 */
export async function probeLosslessCompression(file: File): Promise<boolean> {
  if (file.size === 0) return false;
  const sampleSize = Math.min(file.size, CHUNK_SIZE);
  const sampleBytes = new Uint8Array(await file.slice(0, sampleSize).arrayBuffer());
  if (sampleBytes.byteLength === 0) return false;
  try {
    const packed = zlibSync(sampleBytes, { level: 6 });
    return packed.byteLength < sampleBytes.byteLength * 0.9;
  } catch {
    return false;
  }
}

export function compressChunk(raw: Uint8Array): Uint8Array {
  return zlibSync(raw, { level: 6 });
}

export function decompressChunk(packed: Uint8Array): Uint8Array {
  return unzlibSync(packed);
}

export function waitForBackpressureDrain(
  conn: DataConnection,
  shouldAbort: () => boolean
): Promise<void> {
  const dc = conn.dataChannel as RTCDataChannel | undefined;
  if (!dc || dc.bufferedAmount <= MAX_BUFFERED_AMOUNT) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let settled = false;
    let timerId = 0;

    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timerId);
      try {
        dc.removeEventListener('bufferedamountlow', onLow);
      } catch {
        // Ignore listener teardown on closed channel
      }
      resolve();
    };

    const onLow = () => {
      if (dc.bufferedAmount <= MAX_BUFFERED_AMOUNT || shouldAbort() || !conn.open) {
        finish();
      }
    };

    try {
      dc.bufferedAmountLowThreshold = Math.floor(MAX_BUFFERED_AMOUNT / 2);
      dc.addEventListener('bufferedamountlow', onLow);
    } catch {
      // Fall back to polling timeout on WebViews without bufferedamountlow
    }

    const poll = () => {
      if (shouldAbort() || !conn.open || dc.bufferedAmount <= MAX_BUFFERED_AMOUNT) {
        finish();
        return;
      }
      timerId = window.setTimeout(poll, 30);
    };
    timerId = window.setTimeout(poll, 30);
  });
}

export function computeQueueProgress(params: {
  fileIndex: number;
  totalFiles: number;
  fileName: string;
  fileBytesDone: number;
  fileTotalBytes: number;
  priorQueueBytes: number;
  queueTotalBytes: number;
  startedAtMs: number;
  startQueueBytes: number;
  compressed: boolean;
  rawBytesProcessed: number;
  wireBytesProcessed: number;
}): TransferProgress {
  const {
    fileIndex,
    totalFiles,
    fileName,
    fileBytesDone,
    fileTotalBytes,
    priorQueueBytes,
    queueTotalBytes,
    startedAtMs,
    startQueueBytes,
    compressed,
    rawBytesProcessed,
    wireBytesProcessed,
  } = params;

  const clampedFileBytes = Math.min(fileBytesDone, fileTotalBytes);
  const queueBytesDone = Math.min(priorQueueBytes + clampedFileBytes, queueTotalBytes);
  const elapsedSec = Math.max(0.001, (Date.now() - startedAtMs) / 1000);
  const sessionBytes = Math.max(0, queueBytesDone - startQueueBytes);
  const speedBps = sessionBytes / elapsedSec;
  const remaining = Math.max(0, queueTotalBytes - queueBytesDone);
  const etaSec = speedBps > 0 ? remaining / speedBps : -1;
  const percent = queueTotalBytes > 0 ? Math.min(100, (queueBytesDone / queueTotalBytes) * 100) : 100;
  const wireSavedBytes = Math.max(0, rawBytesProcessed - wireBytesProcessed);
  const wireSavedPercent =
    rawBytesProcessed > 0 ? Math.round((wireSavedBytes / rawBytesProcessed) * 100) : 0;

  return {
    fileIndex,
    totalFiles,
    fileName,
    fileBytesDone: clampedFileBytes,
    fileTotalBytes,
    queueBytesDone,
    queueTotalBytes,
    percent,
    speedBps,
    etaSec,
    compressed,
    wireSavedBytes,
    wireSavedPercent,
  };
}
