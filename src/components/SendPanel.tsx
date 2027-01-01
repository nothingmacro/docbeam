import { useCallback, useEffect, useRef, useState } from 'react';
import Peer, { type DataConnection } from 'peerjs';
import QRCode from 'qrcode';
import {
  Check,
  FilePlus2,
  FileText,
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

export function SendPanel({ active, publicUrl, onStatusChange }: SendPanelProps) {
  const native = isNativeApp();

  const [roomCode, setRoomCode] = useState<string>(() => generateRoomCode());
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [status, setStatus] = useState<TransferStatus>('waiting');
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

  const queueRef = useRef<QueuedFile[]>([]);
  const queueIdRef = useRef<string>('');
  const currentFileIndexRef = useRef<number>(0);
  const priorBytesRef = useRef<number>(0);
  const totalBytesRef = useRef<number>(0);
  const startedAtRef = useRef<number>(0);
  const startQueueBytesRef = useRef<number>(0);
  const rawBytesSentRef = useRef<number>(0);
  const wireBytesSentRef = useRef<number>(0);
  const compressedMapRef = useRef<Map<number, boolean>>(new Map());
  const abortedRef = useRef<boolean>(false);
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

  const sendFileStartForIndex = useCallback(async (conn: DataConnection, fileIndex: number) => {
    const items = queueRef.current;
    if (abortedRef.current || !conn.open || fileIndex >= items.length) return;

    const item = items[fileIndex];
    const file = item.file;
    const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));

    let compressed = compressedMapRef.current.get(fileIndex);
    if (compressed === undefined) {
      compressed = await probeLosslessCompression(file);
      compressedMapRef.current.set(fileIndex, compressed);
    }

    if (abortedRef.current || !conn.open) return;

    currentFileIndexRef.current = fileIndex;
    const startMsg: FileStartMessage = {
      type: 'FILE_START',
      queueId: queueIdRef.current,
      fileIndex,
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
      totalChunks,
      compressed,
    };
    safeSend(conn, startMsg);
  }, []);

  const beginQueueHandshake = useCallback(
    async (conn: DataConnection) => {
      const items = queueRef.current;
      if (!conn.open || items.length === 0) return;

      abortedRef.current = false;
      transferringRef.current = true;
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
      compressedMapRef.current.clear();

      updateStatus('transferring');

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
      const safeStart = Math.max(0, Math.min(startChunk, totalChunks));
      const compressed = compressedMapRef.current.get(fileIndex) ?? false;

      sendingFileLoopRef.current = true;
      try {
        // Compute exact full-file SHA-256 incrementally (including already-sent chunks on resume)
        const hasher = createSha256Hasher();
        if (safeStart > 0) {
          for (let i = 0; i < safeStart; i++) {
            if (abortedRef.current || !conn.open) return;
            const offset = i * CHUNK_SIZE;
            const end = Math.min(offset + CHUNK_SIZE, file.size);
            const rawSlice = new Uint8Array(await file.slice(offset, end).arrayBuffer());
            hasher.update(rawSlice);
          }
          startQueueBytesRef.current = priorBytesRef.current + Math.min(safeStart * CHUNK_SIZE, file.size);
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
          fileBytesSent = 0;
        } else {
          for (let chunkIndex = safeStart; chunkIndex < totalChunks; chunkIndex++) {
            if (abortedRef.current || !conn.open) return;

            await waitForBackpressureDrain(conn, () => abortedRef.current);
            if (abortedRef.current || !conn.open) return;

            const offset = chunkIndex * CHUNK_SIZE;
            const end = Math.min(offset + CHUNK_SIZE, file.size);
            const rawBytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());

            if (abortedRef.current || !conn.open) return;

            // Hash raw bytes before optional lossless compression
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
    []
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
          // Resume handshake if receiver reconnected mid-queue
          void sendFileStartForIndex(conn, currentFileIndexRef.current);
        }
      });

      conn.on('data', (raw: unknown) => {
        if (disposed || connRef.current !== conn || !isProtocolMessage(raw)) return;

        if (raw.type === 'CANCEL') {
          abortedRef.current = true;
          transferringRef.current = false;
          setProgress(null);
          setNotice(raw.reason || 'Cancelled by receiver');
          updateStatus('cancelled');
          try {
            conn.close();
          } catch {
            // Ignore
          }
          connRef.current = null;
          return;
        }

        if (raw.type === 'RESUME_FROM') {
          if (raw.queueId !== queueIdRef.current) return;
          void streamSingleFileFromChunk(conn, raw.fileIndex, raw.chunkIndex);
          return;
        }

        if (raw.type === 'ACK') {
          if (raw.queueId !== queueIdRef.current) return;
          const items = queueRef.current;
          const fileItem = items[raw.fileIndex];
          if (!fileItem) return;
          const totalChunks = Math.max(1, Math.ceil(fileItem.file.size / CHUNK_SIZE));
          if (raw.lastChunkIndex >= totalChunks - 1 && raw.fileIndex === currentFileIndexRef.current) {
            priorBytesRef.current += fileItem.file.size;
            const nextIndex = raw.fileIndex + 1;
            if (nextIndex < items.length) {
              void sendFileStartForIndex(conn, nextIndex);
            } else {
              transferringRef.current = false;
              setProgress(null);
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
        if (transferringRef.current && !abortedRef.current) {
          abortedRef.current = true;
          updateStatus('paused');
          setNotice('Connection paused — waiting for receiver to reconnect.');
        } else if (!abortedRef.current) {
          updateStatus('waiting');
        }
      });

      conn.on('error', () => {
        if (disposed || connRef.current !== conn) return;
        abortedRef.current = true;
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
      transferringRef.current = false;
      try {
        connRef.current?.close();
      } catch {
        // Ignore
      }
      connRef.current = null;
      peer.destroy();
      peerRef.current = null;
    };
  }, [active, beginQueueHandshake, roomCode, sendFileStartForIndex, streamSingleFileFromChunk, updateStatus]);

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

  const handleCancelSending = useCallback(() => {
    abortedRef.current = true;
    transferringRef.current = false;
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
    // Reset to waiting shortly after showing neutral feedback so sender is ready again
    window.setTimeout(() => {
      if (!connRef.current?.open && !transferringRef.current) {
        updateStatus('waiting');
      }
    }, 1500);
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

      {/* Focused Progress View while Transferring */}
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
                  {Math.round(progress.percent)}%
                </span>
              )}
            </div>

            {progress && (
              <>
                <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-[#ECE7DE]">
                  <div
                    className="h-full rounded-full bg-[#B45309] transition-all duration-150"
                    style={{ width: `${progress.percent}%` }}
                  />
                </div>

                <div className="mt-3.5 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-[#FAF9F6] px-2 py-2.5">
                    <div className="text-[10px] font-medium text-[#78716C] uppercase">Speed</div>
                    <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                      {progress.speedBps > 0
                        ? `${(progress.speedBps / (1024 * 1024)).toFixed(2)} MB/s`
                        : '—'}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#FAF9F6] px-2 py-2.5">
                    <div className="text-[10px] font-medium text-[#78716C] uppercase">Sent</div>
                    <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                      {formatBytes(progress.queueBytesDone)}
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
                    Auto-packed losslessly · −{progress.wireSavedPercent}% bandwidth
                  </div>
                )}
              </>
            )}

            {notice && <p className="mt-3 text-xs text-[#78716C]">{notice}</p>}
          </section>

          <button
            type="button"
            onClick={handleCancelSending}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3.5 text-sm font-semibold text-[#DC2626] transition active:bg-[#FEE2E2]"
          >
            <X className="h-4 w-4" />
            Cancel Sending
          </button>
        </div>
      ) : (
        <>
          {/* File Queue Card */}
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
                className={`flex w-full flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-9 text-center transition ${
                  isDragging
                    ? 'border-[#B45309] bg-[#FEF3C7]/35'
                    : 'border-[#D6D0C5] bg-[#FAF9F6] active:bg-[#F3EFE8]'
                }`}
              >
                <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
                  <FilePlus2 className="h-5 w-5" />
                </div>
                <span className="text-sm font-semibold text-[#1C1917]">
                  Select one or more files
                </span>
                <span className="mt-1 text-[11px] text-[#78716C]">
                  100% intact • Direct P2P • SHA-256 verified
                </span>
              </button>
            ) : (
              <div className="space-y-3">
                <div className="max-h-56 divide-y divide-[#F0ECE4] overflow-y-auto rounded-xl border border-[#E5E0D8]">
                  {queue.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center gap-2.5 bg-[#FAF9F6] px-3 py-2.5"
                    >
                      <FileText className="h-4 w-4 shrink-0 text-[#B45309]" />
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
                        className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#78716C] active:bg-[#E5E0D8] active:text-[#1C1917]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="font-mono-tabular text-xs text-[#78716C]">
                    {queue.length} file{queue.length === 1 ? '' : 's'} · {formatBytes(totalQueueBytes)}
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5E0D8] bg-[#FAF9F6] px-2.5 py-1.5 text-xs font-semibold text-[#1C1917] active:bg-[#EFEBE3]"
                  >
                    + Add files
                  </button>
                </div>

                <p className="flex items-center gap-1.5 text-[11px] text-[#78716C]">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#15803D]" />
                  100% intact • Direct P2P • SHA-256 verified
                </p>

                {isConnectionOpen(connRef.current) && (
                  <button
                    type="button"
                    onClick={handleStartManualSend}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 py-3 text-sm font-semibold text-white active:bg-[#92400E]"
                  >
                    <Send className="h-4 w-4" />
                    {doneSummary ? 'Send Again' : `Send ${queue.length} File${queue.length === 1 ? '' : 's'}`}
                  </button>
                )}
              </div>
            )}
          </section>

          {/* Completed Confirmation */}
          {doneSummary && (
            <div className="flex items-center justify-between rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-2.5 text-xs text-[#15803D]">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <ShieldCheck className="h-4 w-4" />
                Sent {doneSummary.files} file{doneSummary.files === 1 ? '' : 's'} ({formatBytes(doneSummary.bytes)})
              </span>
              {doneSummary.savedBytes > 1024 && (
                <span className="font-mono-tabular text-[11px]">
                  −{formatBytes(doneSummary.savedBytes)} packed
                </span>
              )}
            </div>
          )}

          {/* Neutral Cancel / Error Notice */}
          {notice && (
            <div className="rounded-xl border border-[#E5E0D8] bg-white px-3.5 py-2.5 text-center text-xs font-medium text-[#57534E]">
              {notice}
            </div>
          )}

          {/* Pairing Card */}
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
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 py-3 text-sm font-semibold text-white transition active:bg-[#92400E]"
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
        </>
      )}
    </div>
  );
}
