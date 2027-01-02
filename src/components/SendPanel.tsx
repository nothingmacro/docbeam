import { useCallback, useEffect, useRef, useState } from 'react';
import Peer, { type DataConnection } from 'peerjs';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  Check,
  Copy,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FilePlus2,
  FileText,
  FileVideo,
  Pause,
  Play,
  RefreshCw,
  Send,
  Share2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { shareTextOrUrl } from '../lib/fileWriter';
import type { Strings } from '../lib/i18n';
import {
  buildShareUrl,
  formatBytes,
  formatDuration,
  formatRoomCode,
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
  t: Strings;
  publicUrl: string;
  onBack: () => void;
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

export function SendPanel({ t, publicUrl, onBack }: SendPanelProps) {
  const native = isNativeApp();

  const [roomCode, setRoomCode] = useState<string>(() => generateRoomCode());
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedTarget, setCopiedTarget] = useState<'code' | 'link' | null>(null);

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
  const tRef = useRef(t);
  tRef.current = t;

  const formattedCode = formatRoomCode(roomCode);
  const shareUrl = buildShareUrl(roomCode, native ? publicUrl : undefined);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  // Generate QR code immediately whenever room code or public URL changes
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

      setStatus('transferring');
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
    [sendFileStartForIndex]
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

  // Immediately initialize PeerJS sender room on mount
  useEffect(() => {
    let disposed = false;
    setNotice(null);
    setStatus('waiting');

    const peer = new Peer(roomCodeToPeerId(roomCode), getPeerOptions());
    peerRef.current = peer;

    peer.on('open', () => {
      if (disposed) return;
      if (!connRef.current?.open) {
        setStatus('waiting');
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
      setStatus('connecting');

      conn.on('open', () => {
        if (disposed || connRef.current !== conn) return;
        setStatus('connected');
        if (queueRef.current.length > 0 && !transferringRef.current) {
          void beginQueueHandshake(conn);
        } else if (queueRef.current.length > 0 && transferringRef.current) {
          pausedRef.current = false;
          setIsPaused(false);
          setStatus('transferring');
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
          setNotice(raw.reason || tRef.current.cancelledByReceiver);
          void wakeLockRef.current.release();
          setStatus('cancelled');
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
          setProgress((prev) => (prev ? { ...prev, verifiedBlocks: raw.verifiedBlocks } : prev));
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
              setStatus('completed');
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
          setStatus('paused');
          setNotice(tRef.current.connInterruptedWait);
        } else if (!abortedRef.current) {
          setStatus('waiting');
        }
      });

      conn.on('error', () => {
        if (disposed || connRef.current !== conn) return;
        abortedRef.current = true;
        void wakeLockRef.current.release();
        if (transferringRef.current) {
          setStatus('paused');
          setNotice(tRef.current.connInterruptedWait);
        } else {
          setStatus('error');
          setNotice(tRef.current.connFailed);
        }
      });
    });

    peer.on('error', (err: { type?: string; message?: string }) => {
      if (disposed) return;
      if (err.type === 'unavailable-id') {
        // Silently regenerate a fresh random 6-digit code and retry
        setRoomCode(generateRoomCode());
        return;
      }
      setNotice(err.message || tRef.current.signalingError);
      setStatus('error');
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
  }, [beginQueueHandshake, roomCode, sendFileStartForIndex, streamSingleFileFromChunk]);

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

  const handleRegenerateCode = useCallback(() => {
    if (transferringRef.current) return;
    setNotice(null);
    setRoomCode(generateRoomCode());
  }, []);

  const handleTogglePause = useCallback(() => {
    const conn = connRef.current;
    if (!pausedRef.current) {
      pausedRef.current = true;
      setIsPaused(true);
      safeSend(conn, { type: 'PAUSE' });
      void wakeLockRef.current.release();
      setStatus('paused');
    } else {
      pausedRef.current = false;
      setIsPaused(false);
      startedAtRef.current = Date.now();
      setProgress((prev) => {
        if (prev) startQueueBytesRef.current = prev.queueBytesDone;
        return prev;
      });
      safeSend(conn, { type: 'RESUME' });
      void wakeLockRef.current.acquire();
      setStatus('transferring');
    }
  }, []);

  const handleCancelSending = useCallback(() => {
    abortedRef.current = true;
    pausedRef.current = false;
    transferringRef.current = false;
    setIsPaused(false);
    void wakeLockRef.current.release();
    const conn = connRef.current;
    if (conn && conn.open) {
      safeSend(conn, { type: 'CANCEL', reason: t.cancelledBySender });
      try {
        conn.close();
      } catch {
        // Ignore
      }
    }
    connRef.current = null;
    setProgress(null);
    setDoneSummary(null);
    setNotice(t.transferCancelled);
    setStatus('cancelled');
  }, [t.cancelledBySender, t.transferCancelled]);

  const handleBackClick = useCallback(() => {
    const active = status === 'transferring' || status === 'paused' || status === 'connecting';
    if (active) {
      const ok = window.confirm(t.confirmCancelBack);
      if (!ok) return;
      handleCancelSending();
    }
    onBack();
  }, [handleCancelSending, onBack, status, t.confirmCancelBack]);

  const handleCopyText = useCallback(async (text: string, target: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
    }
    setCopiedTarget(target);
    window.setTimeout(() => setCopiedTarget(null), 1800);
  }, []);

  const handleShareLink = useCallback(async () => {
    const shared = await shareTextOrUrl(
      'DocBeam',
      `${t.sixDigitCode}: ${formattedCode}`,
      shareUrl
    );
    if (!shared) {
      await handleCopyText(shareUrl, 'link');
    }
  }, [formattedCode, handleCopyText, shareUrl, t.sixDigitCode]);

  const handleStartManualSend = useCallback(() => {
    if (isConnectionOpen(connRef.current) && queueRef.current.length > 0) {
      void beginQueueHandshake(connRef.current);
    }
  }, [beginQueueHandshake]);

  const statusPill: Record<TransferStatus, { label: string; dot: string; style: string }> = {
    idle: { label: t.statusWaitingReceiver, dot: 'bg-[#D97706]', style: 'bg-[#FEF3C7]/70 text-[#92400E]' },
    waiting: { label: t.statusWaitingReceiver, dot: 'bg-[#D97706]', style: 'bg-[#FEF3C7]/70 text-[#92400E]' },
    connecting: { label: t.statusConnecting, dot: 'bg-[#D97706] animate-pulse', style: 'bg-[#FEF3C7] text-[#92400E]' },
    connected: { label: t.statusConnected, dot: 'bg-[#15803D]', style: 'bg-[#F0FDF4] text-[#15803D]' },
    transferring: { label: t.statusSending, dot: 'bg-[#B45309] animate-pulse', style: 'bg-[#FEF3C7] text-[#92400E]' },
    paused: { label: t.statusPaused, dot: 'bg-[#D97706]', style: 'bg-[#FEF3C7]/80 text-[#92400E]' },
    completed: { label: t.statusComplete, dot: 'bg-[#15803D]', style: 'bg-[#F0FDF4] text-[#15803D]' },
    cancelled: { label: t.statusCancelled, dot: 'bg-[#78716C]', style: 'bg-[#EFECE6] text-[#57534E]' },
    error: { label: t.statusOffline, dot: 'bg-[#DC2626]', style: 'bg-[#FEF2F2] text-[#DC2626]' },
  };
  const pill = statusPill[status];

  const totalQueueBytes = queue.reduce((sum, item) => sum + item.file.size, 0);
  const isActivelyTransferring =
    status === 'transferring' || status === 'connecting' || status === 'paused';
  const receiverConnected = status === 'connected' && isConnectionOpen(connRef.current);

  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#1C1917]">
      <div className="pt-safe pb-safe mx-auto w-full max-w-md px-4">
        {/* Dedicated Sender Top Bar */}
        <header className="mb-4 flex items-center justify-between gap-2 pt-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleBackClick}
              aria-label={t.back}
              className="flex min-h-11 items-center gap-1 rounded-xl pr-2 pl-1 text-sm font-semibold text-[#57534E] transition active:bg-[#E5E0D8]/70 active:text-[#1C1917]"
            >
              <ArrowLeft className="h-5 w-5" />
              <span className="hidden sm:inline">{t.back}</span>
            </button>
            <h1 className="text-lg font-bold tracking-tight text-[#1C1917]">{t.sendTitle}</h1>
          </div>

          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${pill.style}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${pill.dot}`} />
            {pill.label}
          </span>
        </header>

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

        <main className="space-y-4">
          {/* Active Transfer View */}
          {isActivelyTransferring ? (
            <div className="space-y-3">
              <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-semibold text-[#1C1917]">
                    {progress
                      ? `${progress.fileIndex + 1} / ${progress.totalFiles} • ${progress.fileName}`
                      : status === 'connecting'
                        ? t.connectingReceiver
                        : t.waitingResume}
                  </span>
                  {progress && (
                    <span className="font-mono-tabular shrink-0 text-sm font-bold text-[#B45309]">
                      {Math.round(progress.queuePercent)}%
                    </span>
                  )}
                </div>

                {progress && (
                  <>
                    <div className="mt-3 space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                        <span>{t.currentFile}</span>
                        <span className="font-mono-tabular">{Math.round(progress.filePercent)}%</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-[#ECE7DE]">
                        <div
                          className="h-full rounded-full bg-[#B45309] transition-all duration-150"
                          style={{ width: `${progress.filePercent}%` }}
                        />
                      </div>
                    </div>

                    {progress.totalFiles > 1 && (
                      <div className="mt-2.5 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                          <span>{t.overallQueue}</span>
                          <span className="font-mono-tabular">
                            {formatBytes(progress.queueBytesDone)} /{' '}
                            {formatBytes(progress.queueTotalBytes)}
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
                        <div className="text-[10px] font-medium text-[#78716C] uppercase">
                          {t.speedLabel}
                        </div>
                        <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                          {isPaused
                            ? t.statusPaused
                            : progress.speedBps > 0
                              ? `${(progress.speedBps / (1024 * 1024)).toFixed(2)} MB/s`
                              : '—'}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#FAF9F6] px-2 py-2.5">
                        <div className="text-[10px] font-medium text-[#78716C] uppercase">
                          {t.blocksLabel}
                        </div>
                        <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                          {progress.verifiedBlocks}/{progress.totalBlocks}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#FAF9F6] px-2 py-2.5">
                        <div className="text-[10px] font-medium text-[#78716C] uppercase">
                          {t.etaLabel}
                        </div>
                        <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                          {status === 'paused' ? t.statusPaused : formatDuration(progress.etaSec)}
                        </div>
                      </div>
                    </div>

                    {progress.compressed && progress.wireSavedPercent > 0 && (
                      <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[#F0FDF4] px-2.5 py-1 text-[11px] font-semibold text-[#15803D]">
                        <Sparkles className="h-3.5 w-3.5" />
                        {t.autoLosslessBadge} · −{progress.wireSavedPercent}%
                      </div>
                    )}
                  </>
                )}

                {notice && <p className="mt-3 text-xs text-[#78716C]">{notice}</p>}
              </section>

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
                      {t.resume}
                    </>
                  ) : (
                    <>
                      <Pause className="h-4 w-4 text-[#B45309]" />
                      {t.pause}
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleCancelSending}
                  className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 text-sm font-semibold text-[#DC2626] transition active:bg-[#FEE2E2]"
                >
                  <X className="h-4 w-4" />
                  {t.cancelSending}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Receiver Connected Banner when no files selected yet */}
              {receiverConnected && queue.length === 0 && (
                <div className="flex items-center gap-2 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-3 text-xs font-semibold text-[#15803D]">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  {t.receiverConnectedBanner}
                </div>
              )}

              {/* Step 1: Document / File Selection Card (strictly above QR code) */}
              <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                <h2 className="mb-3 text-sm font-bold text-[#1C1917]">{t.stepChooseDocs}</h2>

                {queue.length === 0 ? (
                  <div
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
                    onClick={() => fileInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    className={`flex w-full cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition ${
                      isDragging
                        ? 'border-[#B45309] bg-[#FEF3C7]/35'
                        : 'border-[#D6D0C5] bg-[#FAF9F6] active:bg-[#F3EFE8]'
                    }`}
                  >
                    <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
                      <FilePlus2 className="h-5 w-5" />
                    </div>
                    <p className="text-sm font-semibold text-[#1C1917]">{t.pickFilesTitle}</p>
                    <p className="mt-1 text-xs text-[#78716C]">{t.pickFilesHint}</p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        fileInputRef.current?.click();
                      }}
                      className="mt-3.5 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#B45309] px-5 text-sm font-semibold text-white shadow-sm transition active:bg-[#92400E]"
                    >
                      <FilePlus2 className="h-4 w-4" />
                      {t.selectDocumentsBtn}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="max-h-52 divide-y divide-[#F0ECE4] overflow-y-auto rounded-xl border border-[#E5E0D8]">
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
                        {queue.length} {queue.length === 1 ? t.fileSingular : t.filePlural} •{' '}
                        {formatBytes(totalQueueBytes)}
                      </div>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex min-h-10 items-center rounded-lg border border-[#E5E0D8] bg-[#FAF9F6] px-3 text-xs font-semibold text-[#1C1917] active:bg-[#EFEBE3]"
                      >
                        {t.addFiles}
                      </button>
                    </div>

                    <p className="flex items-center gap-1.5 text-[11px] text-[#78716C]">
                      <ShieldCheck className="h-3.5 w-3.5 text-[#15803D]" />
                      {t.intactNote}
                    </p>

                    {receiverConnected && (
                      <button
                        type="button"
                        onClick={handleStartManualSend}
                        className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 text-sm font-semibold text-white active:bg-[#92400E]"
                      >
                        <Send className="h-4 w-4" />
                        {doneSummary ? t.sendAgainBtn : t.sendFilesBtn}
                      </button>
                    )}
                  </div>
                )}
              </section>

              {/* Step 2: Instant Pairing Card — always visible directly below document picker */}
              <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 text-center shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                <h2 className="mb-3.5 text-left text-sm font-bold text-[#1C1917]">
                  {t.stepSharePairing}
                </h2>

                <div className="mx-auto mb-3.5 flex h-44 w-44 items-center justify-center overflow-hidden rounded-xl border border-[#E5E0D8] bg-white p-2">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`QR ${formattedCode}`}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <span className="text-xs text-[#78716C]">QR…</span>
                  )}
                </div>

                <div className="text-[11px] font-medium tracking-wider text-[#78716C] uppercase">
                  {t.sixDigitCode}
                </div>

                <div className="mt-1 flex items-center justify-center gap-2">
                  <div className="font-mono-tabular text-3xl font-bold tracking-[0.12em] text-[#1C1917]">
                    {formattedCode}
                  </div>
                  <button
                    type="button"
                    aria-label={t.newCodeAria}
                    onClick={handleRegenerateCode}
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-[#78716C] transition active:bg-[#EFEBE3] active:text-[#1C1917]"
                  >
                    <RefreshCw className="h-4 w-4" />
                  </button>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyText(roomCode, 'code')}
                    className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-3 text-xs font-semibold text-[#1C1917] transition active:bg-[#EFEBE3]"
                  >
                    {copiedTarget === 'code' ? (
                      <>
                        <Check className="h-4 w-4 text-[#15803D]" />
                        {t.copied}
                      </>
                    ) : (
                      <>
                        <Copy className="h-4 w-4 text-[#78716C]" />
                        {t.copyCode}
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleShareLink()}
                    className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-[#B45309] px-3 text-xs font-semibold text-white transition active:bg-[#92400E]"
                  >
                    {copiedTarget === 'link' ? (
                      <>
                        <Check className="h-4 w-4" />
                        {t.linkCopied}
                      </>
                    ) : (
                      <>
                        <Share2 className="h-4 w-4" />
                        {t.shareLink}
                      </>
                    )}
                  </button>
                </div>
              </section>

              {doneSummary && (
                <div className="flex items-center justify-between rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-2.5 text-xs text-[#15803D]">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <ShieldCheck className="h-4 w-4" />
                    {t.sentSummary} {doneSummary.files}{' '}
                    {doneSummary.files === 1 ? t.fileSingular : t.filePlural} •{' '}
                    {formatBytes(doneSummary.bytes)}
                  </span>
                  {doneSummary.savedBytes > 1024 && (
                    <span className="font-mono-tabular text-[11px]">
                      −{formatBytes(doneSummary.savedBytes)} {t.packedLabel}
                    </span>
                  )}
                </div>
              )}

              {notice && (
                <div className="rounded-xl border border-[#E5E0D8] bg-white px-3.5 py-2.5 text-center text-xs font-medium text-[#57534E]">
                  {notice}
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
