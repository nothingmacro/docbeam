import { useCallback, useEffect, useRef, useState } from 'react';
import Peer, { type DataConnection } from 'peerjs';
import {
  AlertTriangle,
  ArrowDownToLine,
  Camera,
  Link2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  cleanupOpfsFile,
  createFileWriter,
  saveAllCompletedFiles,
  saveOrOpenCompletedFile,
  type CompletedFile,
  type StreamFileWriter,
} from '../lib/fileWriter';
import {
  formatBytes,
  formatDuration,
  formatRoomCode,
  getPeerOptions,
  normalizeRoomCode,
  roomCodeToPeerId,
} from '../lib/p2pConfig';
import {
  CHUNKS_PER_BLOCK,
  computeQueueProgress,
  countVerifiedBlocks,
  createSha256Hasher,
  createWakeLockController,
  decompressChunk,
  findFirstUnverifiedBlock,
  isProtocolMessage,
  normalizeIncomingBytes,
  safeSend,
  type AckMessage,
  type BlockAckMessage,
  type FileStartMessage,
  type ResumeFromMessage,
  type Sha256Hasher,
  type TransferProgress,
  type TransferStatus,
} from '../lib/p2pTransfer';
import { QrScanner } from './QrScanner';

interface ReceivePanelProps {
  initialCode?: string;
  onStatusChange: (status: TransferStatus) => void;
}

export function ReceivePanel({ initialCode = '', onStatusChange }: ReceivePanelProps) {
  const [codeInput, setCodeInput] = useState<string>(() =>
    initialCode ? formatRoomCode(initialCode) : ''
  );
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [status, setStatus] = useState<TransferStatus>('idle');
  const [senderPaused, setSenderPaused] = useState<boolean>(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [completedFiles, setCompletedFiles] = useState<CompletedFile[]>([]);
  const [canResume, setCanResume] = useState<boolean>(false);

  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const wakeLockRef = useRef(createWakeLockController());

  const msgQueueRef = useRef<Promise<void>>(Promise.resolve());
  const queueIdRef = useRef<string>('');
  const totalFilesRef = useRef<number>(1);
  const totalQueueBytesRef = useRef<number>(0);
  const priorQueueBytesRef = useRef<number>(0);
  const activeFileRef = useRef<FileStartMessage | null>(null);
  const writerRef = useRef<StreamFileWriter | null>(null);
  const hasherRef = useRef<Sha256Hasher | null>(null);
  const blockBitmapRef = useRef<Uint8Array>(new Uint8Array(0));
  const pendingBlockChunksRef = useRef<Uint8Array[]>([]);
  const pendingBlockStartChunkRef = useRef<number>(0);
  const nextChunkIndexRef = useRef<number>(0);
  const fileBytesReceivedRef = useRef<number>(0);
  const startedAtRef = useRef<number>(0);
  const startQueueBytesRef = useRef<number>(0);
  const rawBytesRef = useRef<number>(0);
  const wireBytesRef = useRef<number>(0);
  const lastEmitMsRef = useRef<number>(0);
  const cancelledRef = useRef<boolean>(false);
  const autoReconnectCodeRef = useRef<string>('');
  const autoReconnectTimerRef = useRef<number>(0);

  const updateStatus = useCallback(
    (next: TransferStatus) => {
      setStatus(next);
      onStatusChange(next);
    },
    [onStatusChange]
  );

  useEffect(() => {
    if (initialCode) {
      setCodeInput(formatRoomCode(initialCode));
    }
  }, [initialCode]);

  const teardownPeer = useCallback(() => {
    if (autoReconnectTimerRef.current) {
      window.clearTimeout(autoReconnectTimerRef.current);
      autoReconnectTimerRef.current = 0;
    }
    try {
      connRef.current?.close();
    } catch {
      // Ignore
    }
    connRef.current = null;
    try {
      peerRef.current?.destroy();
    } catch {
      // Ignore
    }
    peerRef.current = null;
  }, []);

  const discardActiveWriter = useCallback(async () => {
    const w = writerRef.current;
    writerRef.current = null;
    if (w) {
      await w.abort();
    }
    activeFileRef.current = null;
    hasherRef.current = null;
    blockBitmapRef.current = new Uint8Array(0);
    pendingBlockChunksRef.current = [];
    pendingBlockStartChunkRef.current = 0;
    nextChunkIndexRef.current = 0;
    fileBytesReceivedRef.current = 0;
  }, []);

  useEffect(() => {
    return () => {
      teardownPeer();
      void wakeLockRef.current.release();
      void discardActiveWriter();
    };
  }, [discardActiveWriter, teardownPeer]);

  const flushPendingBlock = useCallback(
    async (conn: DataConnection, activeFile: FileStartMessage, blockIndex: number) => {
      const writer = writerRef.current;
      const hasher = hasherRef.current;
      if (!writer || !hasher) return;

      const chunks = pendingBlockChunksRef.current;
      pendingBlockChunksRef.current = [];
      pendingBlockStartChunkRef.current = (blockIndex + 1) * CHUNKS_PER_BLOCK;

      for (const raw of chunks) {
        hasher.update(raw);
      }

      if (chunks.length > 0) {
        await writer.writeVerifiedBlock(chunks);
      }

      if (blockIndex < blockBitmapRef.current.length) {
        blockBitmapRef.current[blockIndex] = 1;
      }

      const verifiedCount = countVerifiedBlocks(blockBitmapRef.current);
      const blockAck: BlockAckMessage = {
        type: 'BLOCK_ACK',
        queueId: activeFile.queueId,
        fileIndex: activeFile.fileIndex,
        blockIndex,
        verifiedBlocks: verifiedCount,
      };
      safeSend(conn, blockAck);
    },
    []
  );

  const connectToRoom = useCallback(
    (rawCode: string, preserveActiveFile: boolean) => {
      const normalized = normalizeRoomCode(rawCode);
      if (normalized.length < 4) {
        setNotice('Enter a valid room code (e.g. DB-7K9P).');
        return;
      }

      const formatted = formatRoomCode(normalized);
      setCodeInput(formatted);
      setScannerOpen(false);
      setNotice(null);
      setSenderPaused(false);
      cancelledRef.current = false;
      autoReconnectCodeRef.current = formatted;

      if (!preserveActiveFile) {
        void discardActiveWriter();
        queueIdRef.current = '';
        totalFilesRef.current = 1;
        totalQueueBytesRef.current = 0;
        priorQueueBytesRef.current = 0;
        rawBytesRef.current = 0;
        wireBytesRef.current = 0;
        setProgress(null);
        setCanResume(false);
      }

      teardownPeer();
      updateStatus('connecting');

      const peer = new Peer(getPeerOptions());
      peerRef.current = peer;

      const targetPeerId = roomCodeToPeerId(normalized);

      peer.on('open', () => {
        if (peerRef.current !== peer) return;

        const conn = peer.connect(targetPeerId, {
          serialization: 'binary',
          reliable: true,
        });
        connRef.current = conn;

        conn.on('open', () => {
          if (connRef.current !== conn) return;
          setNotice(null);
          setCanResume(false);
          updateStatus('connected');
        });

        conn.on('data', (raw: unknown) => {
          if (connRef.current !== conn || !isProtocolMessage(raw)) return;

          if (raw.type === 'CANCEL') {
            cancelledRef.current = true;
            autoReconnectCodeRef.current = '';
            setCanResume(false);
            setSenderPaused(false);
            setProgress(null);
            setNotice(raw.reason || 'Cancelled by sender');
            void wakeLockRef.current.release();
            updateStatus('cancelled');
            void discardActiveWriter();
            teardownPeer();
            return;
          }

          if (raw.type === 'PAUSE') {
            setSenderPaused(true);
            void wakeLockRef.current.release();
            updateStatus('paused');
            return;
          }

          if (raw.type === 'RESUME') {
            setSenderPaused(false);
            startedAtRef.current = Date.now();
            startQueueBytesRef.current = priorQueueBytesRef.current + fileBytesReceivedRef.current;
            void wakeLockRef.current.acquire();
            updateStatus('transferring');
            return;
          }

          // Serialize async disk writes & block verification in strict FIFO order
          msgQueueRef.current = msgQueueRef.current
            .then(async () => {
              if (cancelledRef.current || connRef.current !== conn) return;

              if (raw.type === 'QUEUE_META') {
                if (raw.queueId !== queueIdRef.current) {
                  queueIdRef.current = raw.queueId;
                  totalFilesRef.current = raw.totalFiles;
                  totalQueueBytesRef.current = raw.totalBytes;
                  priorQueueBytesRef.current = 0;
                  rawBytesRef.current = 0;
                  wireBytesRef.current = 0;
                  setCompletedFiles([]);
                }
                return;
              }

              if (raw.type === 'FILE_START') {
                const sameActive =
                  activeFileRef.current &&
                  activeFileRef.current.queueId === raw.queueId &&
                  activeFileRef.current.fileIndex === raw.fileIndex &&
                  writerRef.current !== null &&
                  blockBitmapRef.current.length === raw.totalBlocks;

                let resumeBlockIndex = 0;
                if (sameActive) {
                  resumeBlockIndex = findFirstUnverifiedBlock(blockBitmapRef.current);
                  // Drop only the incomplete in-flight block so bytes & SHA-256 stay duplicate-free
                  pendingBlockChunksRef.current = [];
                  pendingBlockStartChunkRef.current = resumeBlockIndex * CHUNKS_PER_BLOCK;
                  nextChunkIndexRef.current = resumeBlockIndex * CHUNKS_PER_BLOCK;
                  fileBytesReceivedRef.current = Math.min(
                    nextChunkIndexRef.current * (64 * 1024),
                    raw.size
                  );
                } else {
                  await discardActiveWriter();
                  activeFileRef.current = raw;
                  hasherRef.current = createSha256Hasher();
                  blockBitmapRef.current = new Uint8Array(raw.totalBlocks);
                  pendingBlockChunksRef.current = [];
                  pendingBlockStartChunkRef.current = 0;
                  nextChunkIndexRef.current = 0;
                  fileBytesReceivedRef.current = 0;
                  writerRef.current = await createFileWriter(raw.name, raw.mime);
                }

                startedAtRef.current = Date.now();
                startQueueBytesRef.current =
                  priorQueueBytesRef.current + fileBytesReceivedRef.current;
                setSenderPaused(false);
                void wakeLockRef.current.acquire();
                updateStatus('transferring');

                setProgress(
                  computeQueueProgress({
                    fileIndex: raw.fileIndex,
                    totalFiles: totalFilesRef.current,
                    fileName: raw.name,
                    fileBytesDone: fileBytesReceivedRef.current,
                    fileTotalBytes: raw.size,
                    priorQueueBytes: priorQueueBytesRef.current,
                    queueTotalBytes: totalQueueBytesRef.current || raw.size,
                    startedAtMs: startedAtRef.current,
                    startQueueBytes: startQueueBytesRef.current,
                    compressed: raw.compressed,
                    rawBytesProcessed: rawBytesRef.current,
                    wireBytesProcessed: wireBytesRef.current,
                    verifiedBlocks: resumeBlockIndex,
                    totalBlocks: raw.totalBlocks,
                  })
                );

                const resumeMsg: ResumeFromMessage = {
                  type: 'RESUME_FROM',
                  queueId: raw.queueId,
                  fileIndex: raw.fileIndex,
                  blockIndex: resumeBlockIndex,
                  chunkIndex: resumeBlockIndex * CHUNKS_PER_BLOCK,
                };
                safeSend(conn, resumeMsg);
                return;
              }

              if (raw.type === 'CHUNK') {
                const activeFile = activeFileRef.current;
                if (!activeFile) return;
                if (
                  raw.queueId !== activeFile.queueId ||
                  raw.fileIndex !== activeFile.fileIndex
                ) {
                  return;
                }
                if (raw.chunkIndex !== nextChunkIndexRef.current) return;

                const wireBytes = await normalizeIncomingBytes(raw.buffer);
                if (cancelledRef.current) return;

                const rawBytes =
                  activeFile.compressed && wireBytes.byteLength > 0
                    ? decompressChunk(wireBytes)
                    : wireBytes;

                // Keep copy inside the current 4 MB block buffer until block is complete
                const chunkCopy = new Uint8Array(rawBytes.byteLength);
                chunkCopy.set(rawBytes);
                pendingBlockChunksRef.current.push(chunkCopy);

                nextChunkIndexRef.current += 1;
                fileBytesReceivedRef.current += chunkCopy.byteLength;
                rawBytesRef.current += chunkCopy.byteLength;
                wireBytesRef.current += wireBytes.byteLength;

                const blockIndex = Math.floor(raw.chunkIndex / CHUNKS_PER_BLOCK);
                const isLastChunkInBlock =
                  (raw.chunkIndex + 1) % CHUNKS_PER_BLOCK === 0 ||
                  nextChunkIndexRef.current === activeFile.totalChunks;

                if (isLastChunkInBlock) {
                  await flushPendingBlock(conn, activeFile, blockIndex);
                }

                const now = Date.now();
                if (
                  now - lastEmitMsRef.current >= 80 ||
                  isLastChunkInBlock
                ) {
                  lastEmitMsRef.current = now;
                  setProgress(
                    computeQueueProgress({
                      fileIndex: activeFile.fileIndex,
                      totalFiles: totalFilesRef.current,
                      fileName: activeFile.name,
                      fileBytesDone: fileBytesReceivedRef.current,
                      fileTotalBytes: activeFile.size,
                      priorQueueBytes: priorQueueBytesRef.current,
                      queueTotalBytes: totalQueueBytesRef.current || activeFile.size,
                      startedAtMs: startedAtRef.current,
                      startQueueBytes: startQueueBytesRef.current,
                      compressed: activeFile.compressed,
                      rawBytesProcessed: rawBytesRef.current,
                      wireBytesProcessed: wireBytesRef.current,
                      verifiedBlocks: countVerifiedBlocks(blockBitmapRef.current),
                      totalBlocks: activeFile.totalBlocks,
                    })
                  );
                }
                return;
              }

              if (raw.type === 'FILE_END') {
                const activeFile = activeFileRef.current;
                const writer = writerRef.current;
                const hasher = hasherRef.current;
                if (!activeFile || !writer || !hasher) return;
                if (
                  raw.queueId !== activeFile.queueId ||
                  raw.fileIndex !== activeFile.fileIndex
                ) {
                  return;
                }

                // Flush any remaining partial block (safety guard for 0-byte or edge files)
                if (pendingBlockChunksRef.current.length > 0) {
                  const lastBlock = Math.floor(
                    pendingBlockStartChunkRef.current / CHUNKS_PER_BLOCK
                  );
                  await flushPendingBlock(conn, activeFile, lastBlock);
                }

                const computedDigest = hasher.hex();
                const completed = await writer.finish({
                  id: `${activeFile.queueId}-${activeFile.fileIndex}`,
                  name: activeFile.name,
                  size: activeFile.size,
                  mime: activeFile.mime,
                  expectedSha256: raw.sha256,
                  computedSha256: computedDigest,
                });

                writerRef.current = null;
                activeFileRef.current = null;
                hasherRef.current = null;
                blockBitmapRef.current = new Uint8Array(0);
                pendingBlockChunksRef.current = [];
                priorQueueBytesRef.current += completed.size;
                nextChunkIndexRef.current = 0;
                fileBytesReceivedRef.current = 0;

                setCompletedFiles((prev) => [...prev, completed]);

                const finalAck: AckMessage = {
                  type: 'ACK',
                  queueId: raw.queueId,
                  fileIndex: raw.fileIndex,
                  lastChunkIndex: Math.max(0, activeFile.totalChunks - 1),
                };
                safeSend(conn, finalAck);

                if (raw.fileIndex + 1 >= totalFilesRef.current) {
                  autoReconnectCodeRef.current = '';
                  setProgress(null);
                  setCanResume(false);
                  void wakeLockRef.current.release();
                  updateStatus('completed');
                }
              }
            })
            .catch((err) => {
              if (!cancelledRef.current) {
                void wakeLockRef.current.release();
                setNotice(err instanceof Error ? err.message : 'Write error while receiving file.');
                updateStatus('error');
              }
            });
        });

        conn.on('close', () => {
          if (connRef.current !== conn) return;
          connRef.current = null;
          void wakeLockRef.current.release();
          if (cancelledRef.current) return;

          if (activeFileRef.current && writerRef.current) {
            setCanResume(true);
            setNotice('Connection dropped — verified blocks saved. Ready to resume.');
            updateStatus('paused');
          } else {
            updateStatus('idle');
          }
        });

        conn.on('error', () => {
          if (connRef.current !== conn) return;
          void wakeLockRef.current.release();
          if (activeFileRef.current && writerRef.current) {
            setCanResume(true);
            setNotice('Connection interrupted — tap Reconnect & Resume.');
            updateStatus('paused');
          } else {
            setNotice('Could not connect to room.');
            updateStatus('error');
          }
        });
      });

      peer.on('error', (err: { type?: string; message?: string }) => {
        if (peerRef.current !== peer) return;
        void wakeLockRef.current.release();
        if (err.type === 'peer-unavailable') {
          setNotice('Room not found — confirm the sender screen is open.');
        } else {
          setNotice(err.message || 'Signaling error. Try again.');
        }
        if (activeFileRef.current && writerRef.current) {
          setCanResume(true);
          updateStatus('paused');
        } else {
          updateStatus('error');
        }
      });
    },
    [discardActiveWriter, flushPendingBlock, teardownPeer, updateStatus]
  );

  // Auto-attempt PeerJS reconnect when device comes back online mid-transfer
  useEffect(() => {
    const onOnline = () => {
      if (
        cancelledRef.current ||
        !activeFileRef.current ||
        !writerRef.current ||
        !autoReconnectCodeRef.current
      ) {
        return;
      }
      if (connRef.current?.open) return;

      if (autoReconnectTimerRef.current) {
        window.clearTimeout(autoReconnectTimerRef.current);
      }
      autoReconnectTimerRef.current = window.setTimeout(() => {
        if (!cancelledRef.current && activeFileRef.current && writerRef.current) {
          connectToRoom(autoReconnectCodeRef.current, true);
        }
      }, 600);
    };

    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
      if (autoReconnectTimerRef.current) {
        window.clearTimeout(autoReconnectTimerRef.current);
      }
    };
  }, [connectToRoom]);

  const handleCancelReceiving = useCallback(() => {
    cancelledRef.current = true;
    autoReconnectCodeRef.current = '';
    setSenderPaused(false);
    void wakeLockRef.current.release();
    const conn = connRef.current;
    if (conn && conn.open) {
      safeSend(conn, { type: 'CANCEL', reason: 'Cancelled by receiver' });
    }
    teardownPeer();
    void discardActiveWriter();
    setProgress(null);
    setCanResume(false);
    setNotice('Transfer cancelled');
    updateStatus('cancelled');
  }, [discardActiveWriter, teardownPeer, updateStatus]);

  const handleReset = useCallback(() => {
    for (const file of completedFiles) {
      void cleanupOpfsFile(file.opfsName);
    }
    cancelledRef.current = false;
    autoReconnectCodeRef.current = '';
    setSenderPaused(false);
    void wakeLockRef.current.release();
    teardownPeer();
    void discardActiveWriter();
    setCompletedFiles([]);
    setProgress(null);
    setCanResume(false);
    setNotice(null);
    updateStatus('idle');
  }, [completedFiles, discardActiveWriter, teardownPeer, updateStatus]);

  const handleSaveOne = useCallback(async (file: CompletedFile) => {
    try {
      await saveOrOpenCompletedFile(file);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not open file.');
    }
  }, []);

  const isActiveView =
    status === 'connecting' ||
    status === 'connected' ||
    status === 'transferring' ||
    status === 'paused';

  return (
    <div className="space-y-4">
      {isActiveView ? (
        <div className="space-y-3">
          <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="truncate text-sm font-semibold text-[#1C1917]">
                {progress
                  ? `File ${progress.fileIndex + 1} of ${progress.totalFiles} • ${progress.fileName}`
                  : status === 'connecting'
                    ? 'Connecting…'
                    : 'Connected — waiting for files…'}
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

                {progress.totalFiles > 1 && (
                  <div className="mt-2.5 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                      <span>Overall queue</span>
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
                    <div className="text-[10px] font-medium text-[#78716C] uppercase">Speed</div>
                    <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-[#1C1917]">
                      {senderPaused || status === 'paused'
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
                      {senderPaused || status === 'paused'
                        ? 'Paused'
                        : formatDuration(progress.etaSec)}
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

            {senderPaused && (
              <p className="mt-3 text-xs text-[#92400E]">Paused by sender.</p>
            )}
            {notice && <p className="mt-3 text-xs text-[#78716C]">{notice}</p>}
          </section>

          {canResume && (
            <button
              type="button"
              onClick={() => connectToRoom(codeInput, true)}
              className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 text-sm font-semibold text-white active:bg-[#92400E]"
            >
              <RefreshCw className="h-4 w-4" />
              Reconnect &amp; Resume
            </button>
          )}

          <button
            type="button"
            onClick={handleCancelReceiving}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 text-sm font-semibold text-[#DC2626] transition active:bg-[#FEE2E2]"
          >
            <X className="h-4 w-4" />
            Cancel Receiving
          </button>
        </div>
      ) : (
        <>
          {completedFiles.length === 0 && (
            <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  connectToRoom(codeInput, false);
                }}
                className="space-y-3"
              >
                <input
                  type="text"
                  value={codeInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCodeInput(val.includes('code=') ? formatRoomCode(val) : val.toUpperCase());
                    setNotice(null);
                  }}
                  placeholder="DB-____"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  className="font-mono-tabular min-h-14 w-full rounded-xl border border-[#D6D0C5] bg-[#FAF9F6] px-4 text-center text-2xl font-bold tracking-[0.16em] text-[#1C1917] placeholder-[#A8A29E] outline-none focus:border-[#B45309] focus:bg-white"
                />

                <button
                  type="submit"
                  className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 text-sm font-semibold text-white transition active:bg-[#92400E]"
                >
                  <Link2 className="h-4 w-4" />
                  Connect
                </button>
              </form>

              <div className="my-4 flex items-center gap-3 text-[11px] font-medium text-[#A8A29E]">
                <span className="h-px flex-1 bg-[#E5E0D8]" />
                or
                <span className="h-px flex-1 bg-[#E5E0D8]" />
              </div>

              {scannerOpen ? (
                <QrScanner
                  onDetected={(raw) => {
                    connectToRoom(raw, false);
                  }}
                  onClose={() => setScannerOpen(false)}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setNotice(null);
                    setScannerOpen(true);
                  }}
                  className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-4 text-sm font-semibold text-[#1C1917] transition active:bg-[#EFEBE3]"
                >
                  <Camera className="h-4 w-4 text-[#B45309]" />
                  Scan QR Code
                </button>
              )}
            </section>
          )}

          {notice && (
            <div className="rounded-xl border border-[#E5E0D8] bg-white px-3.5 py-2.5 text-center text-xs font-medium text-[#57534E]">
              {notice}
            </div>
          )}
        </>
      )}

      {completedFiles.length > 0 && !isActiveView && (
        <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold tracking-wider text-[#78716C] uppercase">
              Received ({completedFiles.length})
            </h2>
            {completedFiles.length > 1 && (
              <button
                type="button"
                onClick={() => void saveAllCompletedFiles(completedFiles)}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#B45309] px-3 text-xs font-semibold text-white active:bg-[#92400E]"
              >
                <ArrowDownToLine className="h-3.5 w-3.5" />
                Save All
              </button>
            )}
          </div>

          <div className="space-y-2.5">
            {completedFiles.map((file) => (
              <div
                key={file.id}
                className="rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-[#1C1917]">{file.name}</p>
                    <p className="font-mono-tabular mt-0.5 text-[11px] text-[#78716C]">
                      {formatBytes(file.size)}
                    </p>
                  </div>

                  {file.intact ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#F0FDF4] px-2.5 py-0.5 text-[11px] font-semibold text-[#15803D]">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      100% Intact
                    </span>
                  ) : (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FEF2F2] px-2.5 py-0.5 text-[11px] font-semibold text-[#DC2626]">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Hash Mismatch
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void handleSaveOne(file)}
                  className="mt-2.5 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg border border-[#E5E0D8] bg-white px-3 text-xs font-semibold text-[#1C1917] active:bg-[#F3EFE8]"
                >
                  <ArrowDownToLine className="h-4 w-4 text-[#B45309]" />
                  Open / Save
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={handleReset}
            className="mt-3 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-4 text-xs font-semibold text-[#57534E] active:bg-[#EFEBE3]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Receive More
          </button>
        </section>
      )}
    </div>
  );
}
