import { unzlibSync, zlibSync } from 'fflate';
import { sha256 } from 'js-sha256';
import {
  getRelaySockets,
  joinRoom,
  type MessageAction,
  type Room,
} from '@trystero-p2p/mqtt';
import {
  APP_ID,
  MQTT_RELAY_URLS,
  getRoomId,
  resolveIceServers,
} from './p2pConfig';

export const CHUNK_SIZE = 64 * 1024; // 64 KB logical chunk size
export const WIRE_SLICE_SIZE = 16000; // Fits inside Trystero's 16 KB inline frame (zero RTT handshake)
export const BLOCK_SIZE = 4 * 1024 * 1024; // 4 MB logical block
export const CHUNKS_PER_BLOCK = BLOCK_SIZE / CHUNK_SIZE; // 64 chunks per block
export const SLOW_SPEED_THRESHOLD_BPS = 250 * 1024; // 250 KB/s
export const SLOW_SPEED_DURATION_MS = 10_000; // 10 continuous seconds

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
  totalBlocks: number;
  compressed: boolean;
}

export interface BlockAckMessage {
  type: 'BLOCK_ACK';
  queueId: string;
  fileIndex: number;
  blockIndex: number;
  verifiedBlocks: number;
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
  blockIndex: number;
  chunkIndex: number;
}

export interface PauseMessage {
  type: 'PAUSE';
}

export interface ResumeMessage {
  type: 'RESUME';
}

export interface CancelMessage {
  type: 'CANCEL';
  reason?: string;
}

export interface PeerInfoMessage {
  type: 'PEER_INFO';
  id: string;
  name: string;
}

export type ControlMessage =
  | QueueMetaMessage
  | FileStartMessage
  | BlockAckMessage
  | AckMessage
  | FileEndMessage
  | ResumeFromMessage
  | PauseMessage
  | ResumeMessage
  | CancelMessage
  | PeerInfoMessage;

export interface ChunkSliceMeta {
  q: string; // queueId
  f: number; // fileIndex
  c: number; // chunkIndex
  p: number; // slice part index
  n: number; // total slice parts for this chunk
}

export interface TransferProgress {
  fileIndex: number;
  totalFiles: number;
  fileName: string;
  fileBytesDone: number;
  fileTotalBytes: number;
  filePercent: number;
  queueBytesDone: number;
  queueTotalBytes: number;
  queuePercent: number;
  speedBps: number;
  etaSec: number;
  compressed: boolean;
  wireSavedBytes: number;
  wireSavedPercent: number;
  verifiedBlocks: number;
  totalBlocks: number;
}

export interface DocBeamSession {
  room: Room;
  ctrlAction: MessageAction<ControlMessage>;
  chunkAction: MessageAction<Uint8Array>;
  leave: () => void;
}

export async function openDocBeamRoom(roomCode: string): Promise<DocBeamSession> {
  const iceServers = await resolveIceServers();
  const room = joinRoom(
    {
      appId: APP_ID,
      password: roomCode,
      maxUsers: 2,
      identity: 'none',
      rtcConfig: {
        iceTransportPolicy: 'all',
        iceServers,
      },
      relayConfig: {
        urls: MQTT_RELAY_URLS,
        redundancy: MQTT_RELAY_URLS.length,
        warnOnRelayFailure: false,
      },
    },
    getRoomId(roomCode)
  );

  const ctrlAction = room.makeAction<ControlMessage>('ctrl');
  const chunkAction = room.makeAction<Uint8Array>('chunk');

  let left = false;
  const leave = () => {
    if (left) return;
    left = true;
    try {
      void room.leave();
    } catch {
      // Ignore teardown errors
    }
  };

  return { room, ctrlAction, chunkAction, leave };
}

/**
 * Checks whether at least one MQTT signaling WebSocket is currently open or connecting.
 */
export function hasLiveRelaySocket(): boolean {
  try {
    const sockets = Object.values(getRelaySockets());
    if (sockets.length === 0) return false;
    return sockets.some(
      (ws) => ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)
    );
  } catch {
    return false;
  }
}

export function isControlMessage(value: unknown): value is ControlMessage {
  if (!value || typeof value !== 'object') return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === 'QUEUE_META' ||
    type === 'FILE_START' ||
    type === 'BLOCK_ACK' ||
    type === 'ACK' ||
    type === 'FILE_END' ||
    type === 'RESUME_FROM' ||
    type === 'PAUSE' ||
    type === 'RESUME' ||
    type === 'CANCEL' ||
    type === 'PEER_INFO'
  );
}

export function isChunkSliceMeta(value: unknown): value is ChunkSliceMeta {
  if (!value || typeof value !== 'object') return false;
  const m = value as Partial<ChunkSliceMeta>;
  return (
    typeof m.q === 'string' &&
    typeof m.f === 'number' &&
    typeof m.c === 'number' &&
    typeof m.p === 'number' &&
    typeof m.n === 'number' &&
    m.n >= 1 &&
    m.p >= 0 &&
    m.p < m.n
  );
}

export async function safeSendControl(
  session: DocBeamSession | null,
  peerId: string | null,
  message: ControlMessage
): Promise<boolean> {
  if (!session || !peerId) return false;
  try {
    await session.ctrlAction.send(message, { target: peerId });
    return true;
  } catch {
    return false;
  }
}

export async function sendChunkSlices(
  session: DocBeamSession,
  peerId: string,
  queueId: string,
  fileIndex: number,
  chunkIndex: number,
  wireBytes: Uint8Array,
  shouldAbort: () => boolean
): Promise<boolean> {
  const totalSlices = Math.max(1, Math.ceil(wireBytes.byteLength / WIRE_SLICE_SIZE));
  for (let p = 0; p < totalSlices; p++) {
    if (shouldAbort()) return false;
    const start = p * WIRE_SLICE_SIZE;
    const end = Math.min(start + WIRE_SLICE_SIZE, wireBytes.byteLength);
    const slice = wireBytes.subarray(start, end);
    const metadata: ChunkSliceMeta = {
      q: queueId,
      f: fileIndex,
      c: chunkIndex,
      p,
      n: totalSlices,
    };
    try {
      await session.chunkAction.send(slice, {
        target: peerId,
        metadata: metadata as unknown as Record<string, string | number>,
      });
    } catch {
      return false;
    }
  }
  return true;
}

export interface AsyncSha256Hasher {
  update(bytes: Uint8Array): void;
  digest(): Promise<string>;
  dispose(): void;
}

/**
 * Creates an incremental SHA-256 hasher backed by a Vite Web Worker,
 * with automatic fallback to main-thread js-sha256 if Workers are unavailable.
 */
export function createAsyncSha256Hasher(): AsyncSha256Hasher {
  let worker: Worker | null = null;
  let fallback = sha256.create();
  let useFallback = false;
  let fedWorker = false;
  let workerFailed = false;
  let nextReqId = 1;
  const waiters = new Map<
    number,
    { resolve: (hex: string) => void; reject: (err: Error) => void }
  >();

  const handleWorkerFailure = () => {
    workerFailed = true;
    if (worker) {
      try {
        worker.terminate();
      } catch {
        // Ignore termination errors
      }
      worker = null;
    }
    if (!fedWorker) {
      useFallback = true;
      fallback = sha256.create();
      for (const [id, waiter] of waiters) {
        waiters.delete(id);
        waiter.resolve(fallback.hex());
      }
      return;
    }
    const err = new Error('SHA-256 worker failed mid-file');
    for (const [id, waiter] of waiters) {
      waiters.delete(id);
      waiter.reject(err);
    }
  };

  if (typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('./hashWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (
        event: MessageEvent<{ type?: string; reqId?: number; hex?: string }>
      ) => {
        const msg = event.data;
        if (
          msg?.type === 'digest' &&
          typeof msg.reqId === 'number' &&
          typeof msg.hex === 'string'
        ) {
          const waiter = waiters.get(msg.reqId);
          if (waiter) {
            waiters.delete(msg.reqId);
            waiter.resolve(msg.hex);
          }
        }
      };
      worker.onerror = () => {
        handleWorkerFailure();
      };
      worker.postMessage({ type: 'init' });
    } catch {
      handleWorkerFailure();
    }
  } else {
    useFallback = true;
  }

  return {
    update(bytes: Uint8Array) {
      if (bytes.byteLength === 0) return;
      if (useFallback || (!worker && !workerFailed)) {
        fallback.update(bytes);
        return;
      }
      if (!worker) return;
      try {
        worker.postMessage({ type: 'update', data: bytes });
        fedWorker = true;
      } catch {
        handleWorkerFailure();
        if (useFallback) {
          fallback.update(bytes);
        }
      }
    },
    digest(): Promise<string> {
      if (useFallback) {
        return Promise.resolve(fallback.hex());
      }
      if (!worker) {
        return Promise.reject(new Error('SHA-256 worker unavailable'));
      }
      const reqId = nextReqId++;
      return new Promise<string>((resolve, reject) => {
        waiters.set(reqId, { resolve, reject });
        try {
          worker!.postMessage({ type: 'digest', reqId });
        } catch {
          waiters.delete(reqId);
          handleWorkerFailure();
          if (useFallback) {
            resolve(fallback.hex());
          } else {
            reject(new Error('SHA-256 worker failed mid-file'));
          }
        }
      });
    },
    dispose() {
      waiters.clear();
      if (worker) {
        try {
          worker.terminate();
        } catch {
          // Ignore termination errors
        }
        worker = null;
      }
    },
  };
}

export function getTotalBlocks(totalChunks: number): number {
  return Math.max(1, Math.ceil(totalChunks / CHUNKS_PER_BLOCK));
}

export function findFirstUnverifiedBlock(bitmap: Uint8Array): number {
  for (let i = 0; i < bitmap.length; i++) {
    if (bitmap[i] === 0) return i;
  }
  return bitmap.length;
}

export function countVerifiedBlocks(bitmap: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < bitmap.length; i++) {
    if (bitmap[i] === 1) count += 1;
  }
  return count;
}

export function normalizeIncomingBytes(
  data: ArrayBuffer | ArrayBufferView | Uint8Array
): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/**
 * Smart Auto-Lossless probe: test the first 64 KB with fflate zlibSync (level 6).
 * Enable per-chunk lossless compression only if sample shrinks by more than 10%.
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
  verifiedBlocks: number;
  totalBlocks: number;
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
    verifiedBlocks,
    totalBlocks,
  } = params;

  const clampedFileBytes = Math.min(fileBytesDone, fileTotalBytes);
  const filePercent =
    fileTotalBytes > 0 ? Math.min(100, (clampedFileBytes / fileTotalBytes) * 100) : 100;
  const queueBytesDone = Math.min(priorQueueBytes + clampedFileBytes, queueTotalBytes);
  const queuePercent =
    queueTotalBytes > 0 ? Math.min(100, (queueBytesDone / queueTotalBytes) * 100) : 100;
  const elapsedSec = Math.max(0.001, (Date.now() - startedAtMs) / 1000);
  const sessionBytes = Math.max(0, queueBytesDone - startQueueBytes);
  const speedBps = sessionBytes / elapsedSec;
  const remaining = Math.max(0, queueTotalBytes - queueBytesDone);
  const etaSec = speedBps > 0 ? remaining / speedBps : -1;
  const wireSavedBytes = Math.max(0, rawBytesProcessed - wireBytesProcessed);
  const wireSavedPercent =
    rawBytesProcessed > 0 ? Math.round((wireSavedBytes / rawBytesProcessed) * 100) : 0;

  return {
    fileIndex,
    totalFiles,
    fileName,
    fileBytesDone: clampedFileBytes,
    fileTotalBytes,
    filePercent,
    queueBytesDone,
    queueTotalBytes,
    queuePercent,
    speedBps,
    etaSec,
    compressed,
    wireSavedBytes,
    wireSavedPercent,
    verifiedBlocks,
    totalBlocks,
  };
}

/**
 * Screen Wake Lock controller: keeps display awake while actively transferring.
 */
interface WakeLockSentinelLike {
  release(): Promise<void>;
  released?: boolean;
}

export interface WakeLockController {
  acquire(): Promise<void>;
  release(): Promise<void>;
}

export function createWakeLockController(): WakeLockController {
  let sentinel: WakeLockSentinelLike | null = null;
  let requesting = false;

  return {
    async acquire() {
      if (sentinel && !sentinel.released) return;
      if (requesting) return;
      const wl = (
        navigator as Navigator & {
          wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
        }
      ).wakeLock;
      if (!wl || typeof wl.request !== 'function') return;

      requesting = true;
      try {
        sentinel = await wl.request('screen');
      } catch {
        sentinel = null;
      } finally {
        requesting = false;
      }
    },
    async release() {
      const current = sentinel;
      sentinel = null;
      if (!current) return;
      try {
        await current.release();
      } catch {
        // Ignore wake lock release errors
      }
    },
  };
}
