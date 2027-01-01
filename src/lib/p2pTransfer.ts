import type { DataConnection } from 'peerjs';

export const CHUNK_SIZE = 64 * 1024; // 64 KB
export const MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MB
export const ACK_INTERVAL_CHUNKS = 8; // Acknowledge every 512 KB

export type TransferStatus =
  | 'idle'
  | 'waiting'
  | 'connecting'
  | 'connected'
  | 'transferring'
  | 'paused'
  | 'completed'
  | 'saved'
  | 'error';

export interface FileMetadataMessage {
  type: 'METADATA';
  fileId: string;
  name: string;
  size: number;
  mime: string;
  totalChunks: number;
}

export interface ChunkMessage {
  type: 'CHUNK';
  fileId: string;
  index: number;
  buffer: ArrayBuffer;
}

export interface AckMessage {
  type: 'ACK';
  fileId: string;
  lastReceivedIndex: number;
}

export interface ResumeFromMessage {
  type: 'RESUME_FROM';
  fileId: string;
  chunkIndex: number;
}

export type ProtocolMessage =
  | FileMetadataMessage
  | ChunkMessage
  | AckMessage
  | ResumeFromMessage;

export interface TransferMetrics {
  percent: number;
  bytesTransferred: number;
  totalBytes: number;
  speedBps: number;
  elapsedSec: number;
  etaSec: number;
  chunksDone: number;
  totalChunks: number;
  lastAckedIndex: number;
}

export function computeMetrics(
  chunksDone: number,
  totalChunks: number,
  bytesTransferred: number,
  totalBytes: number,
  startedAtMs: number,
  startBytes: number,
  lastAckedIndex: number
): TransferMetrics {
  const clampedBytes = Math.min(bytesTransferred, totalBytes);
  const elapsedSec = Math.max(0.001, (Date.now() - startedAtMs) / 1000);
  const sessionBytes = Math.max(0, clampedBytes - startBytes);
  const speedBps = sessionBytes / elapsedSec;
  const remainingBytes = Math.max(0, totalBytes - clampedBytes);
  const etaSec = speedBps > 0 ? remainingBytes / speedBps : -1;
  const percent = totalBytes > 0 ? Math.min(100, (clampedBytes / totalBytes) * 100) : 100;

  return {
    percent,
    bytesTransferred: clampedBytes,
    totalBytes,
    speedBps,
    elapsedSec,
    etaSec,
    chunksDone,
    totalChunks,
    lastAckedIndex,
  };
}

export function isConnectionOpen(conn: DataConnection | null): conn is DataConnection {
  if (!conn) return false;
  return Boolean(conn.open);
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
        // Ignore listener removal errors on closed channels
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
      // Fall back to polling timeout if WebView doesn't expose bufferedamountlow
    }

    const poll = () => {
      if (shouldAbort() || !conn.open || dc.bufferedAmount <= MAX_BUFFERED_AMOUNT) {
        finish();
        return;
      }
      timerId = window.setTimeout(poll, 35);
    };
    timerId = window.setTimeout(poll, 35);
  });
}

export interface SendLoopOptions {
  conn: DataConnection;
  fileId: string;
  blob: Blob;
  startChunk: number;
  shouldAbort: () => boolean;
  onProgress: (metrics: TransferMetrics) => void;
  onFinish: () => void;
}

export async function sendFileChunks(options: SendLoopOptions): Promise<void> {
  const { conn, fileId, blob, startChunk, shouldAbort, onProgress, onFinish } = options;
  const totalBytes = blob.size;
  const totalChunks = Math.max(1, Math.ceil(totalBytes / CHUNK_SIZE));
  const safeStart = Math.max(0, Math.min(startChunk, totalChunks));

  const startedAtMs = Date.now();
  const startBytes = Math.min(safeStart * CHUNK_SIZE, totalBytes);
  let bytesSent = startBytes;
  let lastProgressEmit = 0;

  if (totalBytes === 0 && safeStart === 0) {
    conn.send({
      type: 'CHUNK',
      fileId,
      index: 0,
      buffer: new ArrayBuffer(0),
    } satisfies ChunkMessage);
    onProgress(computeMetrics(1, 1, 0, 0, startedAtMs, 0, 0));
    onFinish();
    return;
  }

  for (let index = safeStart; index < totalChunks; index++) {
    if (shouldAbort() || !conn.open) {
      return;
    }

    await waitForBackpressureDrain(conn, shouldAbort);

    if (shouldAbort() || !conn.open) {
      return;
    }

    const offset = index * CHUNK_SIZE;
    const end = Math.min(offset + CHUNK_SIZE, totalBytes);
    const buffer = await blob.slice(offset, end).arrayBuffer();

    if (shouldAbort() || !conn.open) {
      return;
    }

    conn.send({
      type: 'CHUNK',
      fileId,
      index,
      buffer,
    } satisfies ChunkMessage);

    bytesSent = end;
    const now = Date.now();
    if (now - lastProgressEmit >= 80 || index === totalChunks - 1) {
      lastProgressEmit = now;
      onProgress(
        computeMetrics(index + 1, totalChunks, bytesSent, totalBytes, startedAtMs, startBytes, -1)
      );
    }
  }

  onFinish();
}

export function normalizeIncomingBuffer(data: ArrayBuffer | ArrayBufferView | Blob): Promise<ArrayBuffer> {
  if (data instanceof ArrayBuffer) {
    return Promise.resolve(data);
  }
  if (ArrayBuffer.isView(data)) {
    const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return Promise.resolve(copy.buffer);
  }
  return data.arrayBuffer();
}

export function isProtocolMessage(value: unknown): value is ProtocolMessage {
  if (!value || typeof value !== 'object') return false;
  const type = (value as { type?: unknown }).type;
  return type === 'METADATA' || type === 'CHUNK' || type === 'ACK' || type === 'RESUME_FROM';
}

export function findContiguousReceivedCount(chunks: (ArrayBuffer | null)[]): number {
  let count = 0;
  while (count < chunks.length && chunks[count] !== null) {
    count += 1;
  }
  return count;
}
