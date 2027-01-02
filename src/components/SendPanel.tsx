import { useCallback, useEffect, useRef, useState } from 'react';
import Peer, { type DataConnection } from 'peerjs';
import QRCode from 'qrcode';
import {
  Check,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FilePlus2,
  FileText,
  FileVideo,
  Pause,
  Play,
  Send,
  Share2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { shareTextOrUrl } from '../lib/fileWriter';
import {
  buildShareUrl,
  formatBytes,
  formatDuration,
  generateRoomCode,
  getPeerOptions,
  isNativeApp,
  roomCodeToPeerId,
} from '../lib/p2pConfig';
import {
  CHUNK_SIZE,
  compressChunk,
  computeQueueProgress,
  createSha256Hasher,
  createWakeLockController,
  getTotalBlocks,
  isConnectionOpen,
  isProtocolMessage,
  probeLosslessCompression,
  safeSend,
  toExactArrayBuffer,
  waitForBackpressureDrain,
  type FileEndMessage,
  type FileStartMessage,
  type QueueMetaMessage,
  type TransferProgress,
  type TransferStatus,
} from '../lib/p2pTransfer';

interface QueuedFile {
  id: string;
  file: File;
}

interface SendPanelProps {
  active: boolean;
  publicUrl: string;
  onStatusChange: (status: TransferStatus) => void;
}

function renderFileIcon(file: File) {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  if (
    type === 'application/pdf' ||
    type.startsWith('text/') ||
    /\.(pdf|docx?|txt|rtf|odt|md|csv|xlsx?|pptx?)$/.test(name)
  ) {
    return <FileText className="h-4 w-4 shrink-0 text-[#B45309]" />;
  }
  if (type.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg|heic|bmp)$/.test(name)) {
    return <FileImage className="h-4 w-4 shrink-0 text-[#B45309]" />;
  }
  if (type.startsWith('video/') || /\.(mp4|mov|mkv|webm|avi)$/.test(name)) {
    return <FileVideo className="h-4 w-4 shrink-0 text-[#B45309]" />;
  }
  if (type.startsWith('audio/') || /\.(mp3|wav|m4a|flac|ogg|aac)$/.test(name)) {
    return <FileAudio className="h-4 w-4 shrink-0 text-[#B45309]" />;
  }
  if (/\.(zip|tar|gz|7z|rar)$/.test(name)) {
    return <FileArchive className="h-4 w-4 shrink-0 text-[#B45309]" />;
  }
  return <FileIcon className="h-4 w-4 shrink-0 text-[#78716C]" />;
}

export function SendPanel({ active, publicUrl, onStatusChange }: SendPanelProps) {
  const native = isNativeApp();

  const [roomCode, setRoomCode] = useState<string>(() => generateRoomCode());
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [status, setStatus] = useState<TransferStatus>('waiting');
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [doneSummary, setDoneSummary] = useState<{
    files: number;
    bytes: number;
    savedBytes: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const peerInitializedRef = useRef<boolean>(false);
  const wakeLockRef = useRef(createWakeLockController());

  const queueRef = useRef<QueuedFile[]>([]);
  const queueIdRef = useRef<string>('');
  const currentFileIndexRef = useRef<number>(0);
  const priorBytesRef = useRef<number>(0);
  const totalBytesRef = useRef<number>(0);
  const startedAtRef = useRef<number>(0);
  const startQueueBytesRef = useRef<number>(0);
  const rawBytesSentRef = useRef<number>(0);
  const wireBytesSentRef = useRef<number>(0);
  const verifiedBlocksRef = useRef<number>(0);
  const compressedMapRef = useRef<Map<number, boolean>>(new Map());
  const abortedRef = useRef<boolean>(false);
  const pausedRef = useRef<boolean>(false);
  const transferringRef = useRef<boolean>(false);
  const sendingFileLoopRef = useRef<boolean>(false);

  const shareUrl = buildShareUrl(roomCode, native ? publicUrl : undefined);

  const updateStatus = useCallback(
    (next: TransferStatus) => {
      setStatus(next);
      onStatusChange(next);
    },
    [onStatusChange]
  );

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  // Generate QR code whenever room code or public URL changes
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(shareUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#1C1917', light: '#FFFFFF' },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [shareUrl]);

  const waitWhilePaused = useCallback(async () => {
    while (pausedRef.current && !abortedRef.current) {
      await new Promise((r) => window.setTimeout(r, 120));
    }
  }, []);

  const sendFileStartForIndex = useCallback(async (conn: DataConnection, fileIndex: number) => {
    const items = queueRef.current;
    if (abortedRef.current || !conn.open || fileIndex >= items.length) return;

    const file = items[fileIndex].file;
    const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
    const totalBlocks = getTotalBlocks(totalChunks);

    let compressed = compressedMapRef.current.get(fileIndex);
    if (compressed === undefined) {
      compressed = await probeLosslessCompression(file);
      compressedMapRef.current.set(fileIndex, compressed);
    }

    if (abortedRef.current || !conn.open) return;

    currentFileIndexRef.current = fileIndex;
    verifiedBlocksRef.current = 0;

    const startMsg: FileStartMessage = {
      type: 'FILE_START',
      queueId: queueIdRef.current,
      fileIndex,
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
      totalChunks,
      totalBlocks,
      compressed,
    };
    safeSend(conn, startMsg);
  }, []);

  const beginQueueHandshake = useCallback(
    async (conn: DataConnection) => {
      const items = queueRef.current;
      if (!conn.open || items.length === 0) return;

      abortedRef.current = false;
      pausedRef.current = false;
      transferringRef.current = true;
      setIsPaused(false);
      setNotice(null);
      setDoneSummary(null);

      const newQueueId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      queueIdRef.current = newQueueId;
      currentFileIndexRef.current = 0;
      priorBytesRef.current = 0;
      totalBytesRef.current = items.reduce((sum, q) => sum + q.file.size, 0);
      startedAtRef.current = Date.now();
      startQueueBytesRef.current = 0;
      rawBytesSentRef.current = 0;
      wireBytesSentRef.current = 0;
      verifiedBlocksRef.current = 0;
      compressedMapRef.current.clear();

      updateStatus('transferring');
      void wakeLockRef.current.acquire();

      const queueMeta: QueueMetaMessage = {
        type: 'QUEUE_META',
        queueId: newQueueId,
        totalFiles: items.length,
        totalBytes: totalBytesRef.current,
      };
      safeSend(conn, queueMeta);

      await sendFileStartForIndex(conn, 0);
    },
    [sendFileStartForIndex, updateStatus]
  );

  const streamSingleFileFromChunk = useCallback(
    async (conn: DataConnection, fileIndex: number, startChunk: number) => {
      const items = queueRef.current;
      if (abortedRef.current || !conn.open || fileIndex >= items.length) return;
      if (sendingFileLoopRef.current) return;

      const file = items[fileIndex].file;
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      const totalBlocks = getTotalBlocks(totalChunks);
      const safeStart = Math.max(0, Math.min(startChunk, totalChunks));
      const compressed = compressedMapRef.current.get(fileIndex) ?? false;

      sendingFileLoopRef.current = true;
      try {
        // Compute exact full-file SHA-256 incrementally (including already-verified blocks on resume)
        const hasher = createSha256Hasher();
        if (safeStart > 0) {
          for (let i = 0; i < safeStart; i++) {
            if (abortedRef.current || !conn.open) return;
            const offset = i * CHUNK_SIZE;
            const end = Math.min(offset + CHUNK_SIZE, file.size);
            const rawSlice = new Uint8Array(await file.slice(offset, end).arrayBuffer());
            hasher.update(rawSlice);
          }
          startQueueBytesRef.current =
            priorBytesRef.current + Math.min(safeStart * CHUNK_SIZE, file.size);
          startedAtRef.current = Date.now();
        }

        let lastEmitMs = 0;
        let fileBytesSent = Math.min(safeStart * CHUNK_SIZE, file.size);

        if (file.size === 0 && safeStart === 0) {
          safeSend(conn, {
            type: 'CHUNK',
            queueId: queueIdRef.current,
            fileIndex,
            chunkIndex: 0,
            buffer: new ArrayBuffer(0),
          });
        } else {
          for (let chunkIndex = safeStart; chunkIndex < totalChunks; chunkIndex++) {
            await waitWhilePaused();
            if (abortedRef.current || !conn.open) return;

            await waitForBackpressureDrain(conn, () => abortedRef.current || pausedRef.current);
            if (pausedRef.current) {
              chunkIndex -= 1;
              continue;
            }
            if (abortedRef.current || !conn.open) return;

            const offset = chunkIndex * CHUNK_SIZE;
            const end = Math.min(offset + CHUNK_SIZE, file.size);
            const rawBytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());

            if (abortedRef.current || !conn.open) return;

            hasher.update(rawBytes);

            const wireBytes = compressed ? compressChunk(rawBytes) : rawBytes;
            rawBytesSentRef.current += rawBytes.byteLength;
            wireBytesSentRef.current += wireBytes.byteLength;

            safeSend(conn, {
              type: 'CHUNK',
              queueId: queueIdRef.current,
              fileIndex,
              chunkIndex,
              buffer: toExactArrayBuffer(wireBytes),
            });

            fileBytesSent = end;
            const now = Date.now();
            if (now - lastEmitMs >= 80 || chunkIndex === totalChunks - 1) {
              lastEmitMs = now;
              setProgress(
                computeQueueProgress({
                  fileIndex,
                  totalFiles: items.length,
                  fileName: file.name,
                  fileBytesDone: fileBytesSent,
                  fileTotalBytes: file.size,
                  priorQueueBytes: priorBytesRef.current,
                  queueTotalBytes: totalBytesRef.current,
                  startedAtMs: startedAtRef.current,
                  startQueueBytes: startQueueBytesRef.current,
                  compressed,
                  rawBytesProcessed: rawBytesSentRef.current,
                  wireBytesProcessed: wireBytesSentRef.current,
                  verifiedBlocks: verifiedBlocksRef.current,
                  totalBlocks,
                })
              );
            }
          }
        }

        if (abortedRef.current || !conn.open) return;

        const fileEnd: FileEndMessage = {
          type: 'FILE_END',
          queueId: queueIdRef.current,
          fileIndex,
          sha256: hasher.hex(),
        };
        safeSend(conn, fileEnd);
      } finally {
        sendingFileLoopRef.current = false;
      }
    },
    [waitWhilePaused]
  );

  // Manage PeerJS host room
  useEffect(() => {
    if (!active && !peerInitializedRef.current) return;
    peerInitializedRef.current = true;

    let disposed = false;
    setNotice(null);
    updateStatus('waiting');

    const peer = new Peer(roomCodeToPeerId(roomCode), getPeerOptions());
    peerRef.current = peer;

    peer.on('open', () => {
      if (disposed) return;
      if (!connRef.current?.open) {
        updateStatus('waiting');
      }
    });

    peer.on('connection', (conn) => {
      if (disposed) {
        conn.close();
        return;
      }

      if (connRef.current && connRef.current !== conn) {
        abortedRef.current = true;
        try {
          connRef.current.close();
        } catch {
          // Ignore
        }
      }

      connRef.current = conn;
      abortedRef.current = false;
      setNotice(null);
      updateStatus('connecting');

      conn.on('open', () => {
        if (disposed || connRef.current !== conn) return;
        updateStatus('connected');
        if (queueRef.current.length > 0 && !transferringRef.current) {
          void beginQueueHandshake(conn);
        } else if (queueRef.current.length > 0 && transferringRef.current) {
          pausedRef.current = false;
          setIsPaused(false);
          updateStatus('transferring');
          void wakeLockRef.current.acquire();
          void sendFileStartForIndex(conn, currentFileIndexRef.current);
        }
      });

      conn.on('data', (raw: unknown) => {
        if (disposed || connRef.current !== conn || !isProtocolMessage(raw)) return;

        if (raw.type === 'CANCEL') {
          abortedRef.current = true;
          pausedRef.current = false;
          transferringRef.current = false;
          setIsPaused(false);
          setProgress(null);
          setNotice(raw.reason || 'Cancelled by receiver');
          void wakeLockRef.current.release();
          updateStatus('cancelled');
          try {
            conn.close();
          } catch {
            // Ignore
          }
          connRef.current = null;
          return;
        }

        if (raw.type === 'BLOCK_ACK') {
          if (raw.queueId !== queueIdRef.current || raw.fileIndex !== currentFileIndexRef.current) {
            return;
          }
          verifiedBlocksRef.current = raw.verifiedBlocks;
          setProgress((prev) =>
            prev ? { ...prev, verifiedBlocks: raw.verifiedBlocks } : prev
          );
          return;
        }

        if (raw.type === 'RESUME_FROM') {
          if (raw.queueId !== queueIdRef.current) return;
          verifiedBlocksRef.current = raw.blockIndex;
          void streamSingleFileFromChunk(conn, raw.fileIndex, raw.chunkIndex);
          return;
        }

        if (raw.type === 'ACK') {
          if (raw.queueId !== queueIdRef.current) return;
          const items = queueRef.current;
          const fileItem = items[raw.fileIndex];
          if (!fileItem) return;
          const totalChunks = Math.max(1, Math.ceil(fileItem.file.size / CHUNK_SIZE));
          if (
            raw.lastChunkIndex >= totalChunks - 1 &&
            raw.fileIndex === currentFileIndexRef.current
          ) {
            priorBytesRef.current += fileItem.file.size;
            const nextIndex = raw.fileIndex + 1;
            if (nextIndex < items.length) {
              void sendFileStartForIndex(conn, nextIndex);
            } else {
              transferringRef.current = false;
              pausedRef.current = false;
              setIsPaused(false);
              setProgress(null);
              void wakeLockRef.current.release();
              setDoneSummary({
                files: items.length,
                bytes: totalBytesRef.current,
                savedBytes: Math.max(0, rawBytesSentRef.current - wireBytesSentRef.current),
              });
              updateStatus('completed');
            }
          }
        }
      });

      conn.on('close', () => {
        if (disposed || connRef.current !== conn) return;
        connRef.current = null;
        void wakeLockRef.current.release();
        if (transferringRef.current && !abortedRef.current) {
          abortedRef.current = true;
          updateStatus('paused');
          setNotice('Connection interrupted — waiting for receiver to resume.');
        } else if (!abortedRef.current) {
          updateStatus('waiting');
        }
      });

      conn.on('error', () => {
        if (disposed || connRef.current !== conn) return;
        abortedRef.current = true;
        void wakeLockRef.current.release();
        if (transferringRef.current) {
          updateStatus('paused');
          setNotice('Connection interrupted — waiting for receiver to resume.');
        } else {
          updateStatus('error');
          setNotice('Direct connection failed.');
        }
      });
    });

    peer.on('error', (err: { type?: string; message?: string }) => {
      if (disposed) return;
      if (err.type === 'unavailable-id') {
        setRoomCode(generateRoomCode());
        return;
      }
      setNotice(err.message || 'Signaling error. Try again.');
      updateStatus('error');
    });

    return () => {
      disposed = true;
      abortedRef.current = true;
      pausedRef.current = false;
      transferringRef.current = false;
      void wakeLockRef.current.release();
      try {
        connRef.current?.close();
      } catch {
        // Ignore
      }
      connRef.current = null;
      peer.destroy();
      peerRef.current = null;
    };
  }, [
    active,
    beginQueueHandshake,
    roomCode,
    sendFileStartForIndex,
    streamSingleFileFromChunk,
    updateStatus,
  ]);

  const handleAddFiles = useCallback((fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const additions: QueuedFile[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      additions.push({
        id: `${f.name}-${f.size}-${f.lastModified}-${Math.random().toString(36).slice(2, 6)}`,
        file: f,
      });
    }
    setQueue((prev) => [...prev, ...additions]);
    setDoneSummary(null);
    setNotice(null);
  }, []);

  const handleRemoveFile = useCallback((id: string) => {
    setQueue((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleTogglePause = useCallback(() => {
    const conn = connRef.current;
    if (!pausedRef.current) {
      pausedRef.current = true;
      setIsPaused(true);
      safeSend(conn, { type: 'PAUSE' });
      void wakeLockRef.current.release();
      updateStatus('paused');
    } else {
      pausedRef.current = false;
      setIsPaused(false);
      // Reset speed baseline so resumed throughput/ETA is accurate
      startedAtRef.current = Date.now();
      setProgress((prev) => {
        if (prev) startQueueBytesRef.current = prev.queueBytesDone;
        return prev;
      });
      safeSend(conn, { type: 'RESUME' });
      void wakeLockRef.current.acquire();
      updateStatus('transferring');
    }
  }, [updateStatus]);

  const handleCancelSending = useCallback(() => {
    abortedRef.current = true;
    pausedRef.current = false;
    transferringRef.current = false;
    setIsPaused(false);
    void wakeLockRef.current.release();
    const conn = connRef.current;
    if (conn && conn.open) {
      safeSend(conn, { type: 'CANCEL', reason: 'Cancelled by sender' });
      try {
        conn.close();
      } catch {
        // Ignore
      }
    }
    connRef.current = null;
    setProgress(null);
    setDoneSummary(null);
    setNotice('Transfer cancelled');
    updateStatus('cancelled');
  }, [updateStatus]);

  const handleStartManualSend = useCallback(() => {
    if (isConnectionOpen(connRef.current) && queueRef.current.length > 0) {
      void beginQueueHandshake(connRef.current);
    }
  }, [beginQueueHandshake]);

  const handleCopyOrShareLink = useCallback(async () => {
    const shared = await shareTextOrUrl(
      'DocBeam Transfer',
      `Receive my files directly with code ${roomCode}`,
      shareUrl
    );
    if (shared) return;

    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      const area = document.createElement('textarea');
      area.value = shareUrl;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
    }
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 1800);
  }, [roomCode, shareUrl]);

  const totalQueueBytes = queue.reduce((sum, item) => sum + item.file.size, 0);
  const isActivelyTransferring =
    status === 'transferring' || status === 'connecting' || status === 'paused';

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          handleAddFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Focused Active Transfer View — hides file picker & QR clutter */}
      {isActivelyTransferring ? (
        <div className="space-y-3">
          <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="truncate text-sm font-semibold text-[#1C1917]">
                {progress
                  ? `File ${progress.fileIndex + 1} of ${progress.totalFiles} • ${progress.fileName}`
                  : status === 'connecting'
                    ? 'Connecting to receiver…'
                    : 'Waiting to resume…'}
              </span>
              {progress && (
                <span className="font-mono-tabular shrink-0 text-sm font-bold text-[#B45309]">
                  {Math.round(progress.queuePercent)}%
                </span>
              )}
            </div>

            {progress && (
              <>
                {/* Current file progress */}
                <div className="mt-3 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                    <span>Current file</span>
                    <span className="font-mono-tabular">
                      {Math.round(progress.filePercent)}%
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[#ECE7DE]">
                    <div
                      className="h-full rounded-full bg-[#B45309] transition-all duration-150"
                      style={{ width: `${progress.filePercent}%` }}
                    />
                  </div>
                </div>

                {/* Overall queue progress when sending multiple files */}
                {progress.totalFiles > 1 && (
                  <div className="mt-2.5 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                      <span>Overall queue</span>
                      <span className="font-mono-tabular">
                        {formatBytes(progress.queueBytesDone)} / {formatBytes(progress.queueTotalBytes)}
                      </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[#ECE7DE]">
                      <div
                        className="h-full rounded-full bg-[#1C1917]/75 transition-all duration-150"
                        style={{ width: `${progress.queuePercent}%` }}
                      />
                    </div>
                  </div>
                )}

                <div className="mt-3.5 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-[#FAF9F6] px-2 py-2.5">
                    <div className="text-[10px] font-medium text-[#78716C] uppercase">Speed</div>
                    <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                      {isPaused
                        ? 'Paused'
                        : progress.speedBps > 0
                          ? `${(progress.speedBps / (1024 * 1024)).toFixed(2)} MB/s`
                          : '—'}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#FAF9F6] px-2 py-2.5">
                    <div className="text-[10px] font-medium text-[#78716C] uppercase">Blocks</div>
                    <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                      {progress.verifiedBlocks}/{progress.totalBlocks}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#FAF9F6] px-2 py-2.5">
                    <div className="text-[10px] font-medium text-[#78716C] uppercase">ETA</div>
                    <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                      {status === 'paused' ? 'Paused' : formatDuration(progress.etaSec)}
                    </div>
                  </div>
                </div>

                {progress.compressed && progress.wireSavedPercent > 0 && (
                  <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[#F0FDF4] px-2.5 py-1 text-[11px] font-semibold text-[#15803D]">
                    <Sparkles className="h-3.5 w-3.5" />
                    Auto-lossless · −{progress.wireSavedPercent}% data
                  </div>
                )}
              </>
            )}

            {notice && <p className="mt-3 text-xs text-[#78716C]">{notice}</p>}
          </section>

          {/* Side-by-side Pause/Resume + Cancel Sending */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={status === 'connecting' || !connRef.current?.open}
              onClick={handleTogglePause}
              className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-[#E5E0D8] bg-white px-4 text-sm font-semibold text-[#1C1917] transition active:bg-[#F3EFE8] disabled:opacity-45"
            >
              {isPaused ? (
                <>
                  <Play className="h-4 w-4 text-[#B45309]" />
                  Resume
                </>
              ) : (
                <>
                  <Pause className="h-4 w-4 text-[#B45309]" />
                  Pause
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleCancelSending}
              className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 text-sm font-semibold text-[#DC2626] transition active:bg-[#FEE2E2]"
            >
              <X className="h-4 w-4" />
              Cancel Sending
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* File Selection / Queue Card */}
          <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            {queue.length === 0 ? (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  handleAddFiles(e.dataTransfer.files);
                }}
                className={`flex min-h-36 w-full flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-9 text-center transition ${
                  isDragging
                    ? 'border-[#B45309] bg-[#FEF3C7]/35'
                    : 'border-[#D6D0C5] bg-[#FAF9F6] active:bg-[#F3EFE8]'
                }`}
              >
                <div className="mb-2.5 flex h-12 w-12 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
                  <FilePlus2 className="h-6 w-6" />
                </div>
                <span className="text-sm font-semibold text-[#1C1917]">
                  Documents, PDF, DOCX, or any files
                </span>
                <span className="mt-1 text-xs text-[#78716C]">
                  Tap to choose one or more files
                </span>
              </button>
            ) : (
              <div className="space-y-3">
                <div className="max-h-56 divide-y divide-[#F0ECE4] overflow-y-auto rounded-xl border border-[#E5E0D8]">
                  {queue.map((item) => (
                    <div
                      key={item.id}
                      className="flex min-h-11 items-center gap-2.5 bg-[#FAF9F6] px-3 py-2"
                    >
                      {renderFileIcon(item.file)}
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-[#1C1917]">
                        {item.file.name}
                      </span>
                      <span className="font-mono-tabular shrink-0 text-[11px] text-[#78716C]">
                        {formatBytes(item.file.size)}
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove ${item.file.name}`}
                        onClick={() => handleRemoveFile(item.id)}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#78716C] active:bg-[#E5E0D8] active:text-[#1C1917]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="font-mono-tabular text-xs font-medium text-[#78716C]">
                    {queue.length} file{queue.length === 1 ? '' : 's'} • {formatBytes(totalQueueBytes)}
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-[#E5E0D8] bg-[#FAF9F6] px-3 text-xs font-semibold text-[#1C1917] active:bg-[#EFEBE3]"
                  >
                    + Add files
                  </button>
                </div>

                <p className="flex items-center gap-1.5 text-[11px] text-[#78716C]">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#15803D]" />
                  100% intact • Direct P2P
                </p>

                {isConnectionOpen(connRef.current) && (
                  <button
                    type="button"
                    onClick={handleStartManualSend}
                    className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 text-sm font-semibold text-white active:bg-[#92400E]"
                  >
                    <Send className="h-4 w-4" />
                    {doneSummary
                      ? 'Send Again'
                      : `Send ${queue.length} File${queue.length === 1 ? '' : 's'}`}
                  </button>
                )}
              </div>
            )}
          </section>

          {/* Completed Summary */}
          {doneSummary && (
            <div className="flex items-center justify-between rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-2.5 text-xs text-[#15803D]">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <ShieldCheck className="h-4 w-4" />
                Sent {doneSummary.files} file{doneSummary.files === 1 ? '' : 's'} •{' '}
                {formatBytes(doneSummary.bytes)}
              </span>
              {doneSummary.savedBytes > 1024 && (
                <span className="font-mono-tabular text-[11px]">
                  −{formatBytes(doneSummary.savedBytes)} packed
                </span>
              )}
            </div>
          )}

          {/* Neutral Cancel / Status Notice */}
          {notice && (
            <div className="rounded-xl border border-[#E5E0D8] bg-white px-3.5 py-2.5 text-center text-xs font-medium text-[#57534E]">
              {notice}
            </div>
          )}

          {/* Pairing Card (shown once files are picked) */}
          {queue.length > 0 && (
            <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 text-center shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
              <div className="text-[11px] font-medium tracking-wider text-[#78716C] uppercase">
                Room Code
              </div>
              <div className="font-mono-tabular mt-1 text-3xl font-bold tracking-[0.16em] text-[#1C1917]">
                {roomCode}
              </div>

              <div className="mx-auto my-4 flex h-44 w-44 items-center justify-center overflow-hidden rounded-xl border border-[#E5E0D8] bg-white p-2">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`QR code for ${roomCode}`}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <span className="text-xs text-[#78716C]">QR…</span>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleCopyOrShareLink()}
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 text-sm font-semibold text-white transition active:bg-[#92400E]"
              >
                {copiedLink ? (
                  <>
                    <Check className="h-4 w-4" />
                    Link Copied
                  </>
                ) : (
                  <>
                    <Share2 className="h-4 w-4" />
                    Copy / Share Link
                  </>
                )}
              </button>
            </section>
          )}
        </>
      )}
    </div>
  );
}
