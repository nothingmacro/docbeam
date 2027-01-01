import { useCallback, useEffect, useRef, useState } from 'react';
import Peer, { type DataConnection } from 'peerjs';
import {
  AlertTriangle,
  ArrowDownToLine,
  HardDriveDownload,
  Link2,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  cleanupOpfsFile,
  createFileWriter,
  requestSaveFileHandle,
  saveAllCompletedFiles,
  saveOrOpenCompletedFile,
  supportsSaveFilePicker,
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
  ACK_INTERVAL_CHUNKS,
  computeQueueProgress,
  createSha256Hasher,
  decompressChunk,
  isProtocolMessage,
  normalizeIncomingBytes,
  safeSend,
  type AckMessage,
  type FileStartMessage,
  type ResumeFromMessage,
  type Sha256Hasher,
  type TransferProgress,
  type TransferStatus,
} from '../lib/p2pTransfer';
import { QrScannerPanel } from './QrScannerPanel';

interface ReceivePanelProps {
  initialCode?: string;
  onStatusChange: (status: TransferStatus) => void;
}

export function ReceivePanel({ initialCode = '', onStatusChange }: ReceivePanelProps) {
  const canPickDiskFile = supportsSaveFilePicker();

  const [codeInput, setCodeInput] = useState<string>(() =>
    initialCode ? formatRoomCode(initialCode) : ''
  );
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [status, setStatus] = useState<TransferStatus>('idle');
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [completedFiles, setCompletedFiles] = useState<CompletedFile[]>([]);
  const [canResume, setCanResume] = useState<boolean>(false);
  const [pickedHandleName, setPickedHandleName] = useState<string | null>(null);

  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const pickerHandleRef = useRef<FileSystemFileHandle | null>(null);

  const msgQueueRef = useRef<Promise<void>>(Promise.resolve());
  const queueIdRef = useRef<string>('');
  const totalFilesRef = useRef<number>(1);
  const totalQueueBytesRef = useRef<number>(0);
  const priorQueueBytesRef = useRef<number>(0);
  const activeFileRef = useRef<FileStartMessage | null>(null);
  const writerRef = useRef<StreamFileWriter | null>(null);
  const hasherRef = useRef<Sha256Hasher | null>(null);
  const nextChunkIndexRef = useRef<number>(0);
  const fileBytesReceivedRef = useRef<number>(0);
  const startedAtRef = useRef<number>(0);
  const startQueueBytesRef = useRef<number>(0);
  const rawBytesRef = useRef<number>(0);
  const wireBytesRef = useRef<number>(0);
  const lastEmitMsRef = useRef<number>(0);
  const cancelledRef = useRef<boolean>(false);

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
    nextChunkIndexRef.current = 0;
    fileBytesReceivedRef.current = 0;
  }, []);

  useEffect(() => {
    return () => {
      teardownPeer();
      void discardActiveWriter();
    };
  }, [discardActiveWriter, teardownPeer]);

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
      cancelledRef.current = false;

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
            setCanResume(false);
            setProgress(null);
            setNotice(raw.reason || 'Cancelled by sender');
            updateStatus('cancelled');
            void discardActiveWriter();
            teardownPeer();
            return;
          }

          // Serialize async disk writes & SHA-256 hashing to guarantee strict byte order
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
                  nextChunkIndexRef.current > 0;

                if (!sameActive) {
                  await discardActiveWriter();
                  activeFileRef.current = raw;
                  hasherRef.current = createSha256Hasher();
                  nextChunkIndexRef.current = 0;
                  fileBytesReceivedRef.current = 0;

                  const usePickerHandle = raw.fileIndex === 0 ? pickerHandleRef.current : null;
                  if (usePickerHandle) pickerHandleRef.current = null;
                  setPickedHandleName(null);

                  writerRef.current = await createFileWriter(raw.name, raw.mime, {
                    pickerHandle: usePickerHandle,
                  });
                }

                startedAtRef.current = Date.now();
                startQueueBytesRef.current = priorQueueBytesRef.current + fileBytesReceivedRef.current;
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
                  })
                );

                const resumeMsg: ResumeFromMessage = {
                  type: 'RESUME_FROM',
                  queueId: raw.queueId,
                  fileIndex: raw.fileIndex,
                  chunkIndex: nextChunkIndexRef.current,
                };
                safeSend(conn, resumeMsg);
                return;
              }

              if (raw.type === 'CHUNK') {
                const activeFile = activeFileRef.current;
                const writer = writerRef.current;
                const hasher = hasherRef.current;
                if (!activeFile || !writer || !hasher) return;
                if (raw.queueId !== activeFile.queueId || raw.fileIndex !== activeFile.fileIndex) return;
                if (raw.chunkIndex !== nextChunkIndexRef.current) return;

                const wireBytes = await normalizeIncomingBytes(raw.buffer);
                if (cancelledRef.current) return;

                const rawBytes =
                  activeFile.compressed && wireBytes.byteLength > 0
                    ? decompressChunk(wireBytes)
                    : wireBytes;

                hasher.update(rawBytes);
                if (rawBytes.byteLength > 0) {
                  await writer.writeChunk(rawBytes);
                }

                nextChunkIndexRef.current += 1;
                fileBytesReceivedRef.current += rawBytes.byteLength;
                rawBytesRef.current += rawBytes.byteLength;
                wireBytesRef.current += wireBytes.byteLength;

                const now = Date.now();
                if (
                  now - lastEmitMsRef.current >= 80 ||
                  nextChunkIndexRef.current === activeFile.totalChunks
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
                    })
                  );
                }

                if (
                  nextChunkIndexRef.current % ACK_INTERVAL_CHUNKS === 0 &&
                  nextChunkIndexRef.current < activeFile.totalChunks
                ) {
                  const ack: AckMessage = {
                    type: 'ACK',
                    queueId: activeFile.queueId,
                    fileIndex: activeFile.fileIndex,
                    lastChunkIndex: nextChunkIndexRef.current - 1,
                  };
                  safeSend(conn, ack);
                }
                return;
              }

              if (raw.type === 'FILE_END') {
                const activeFile = activeFileRef.current;
                const writer = writerRef.current;
                const hasher = hasherRef.current;
                if (!activeFile || !writer || !hasher) return;
                if (raw.queueId !== activeFile.queueId || raw.fileIndex !== activeFile.fileIndex) return;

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
                  setProgress(null);
                  setCanResume(false);
                  updateStatus('completed');
                }
              }
            })
            .catch((err) => {
              if (!cancelledRef.current) {
                setNotice(err instanceof Error ? err.message : 'Write error while receiving file.');
                updateStatus('error');
              }
            });
        });

        conn.on('close', () => {
          if (connRef.current !== conn) return;
          connRef.current = null;
          if (cancelledRef.current) return;

          if (activeFileRef.current && writerRef.current && nextChunkIndexRef.current > 0) {
            setCanResume(true);
            setNotice('Connection dropped — partial file kept ready to resume.');
            updateStatus('paused');
          } else {
            updateStatus('idle');
          }
        });

        conn.on('error', () => {
          if (connRef.current !== conn) return;
          if (activeFileRef.current && writerRef.current && nextChunkIndexRef.current > 0) {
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
        if (err.type === 'peer-unavailable') {
          setNotice('Room not found — confirm the sender screen is open.');
        } else {
          setNotice(err.message || 'Signaling error. Try again.');
        }
        if (activeFileRef.current && writerRef.current && nextChunkIndexRef.current > 0) {
          setCanResume(true);
          updateStatus('paused');
        } else {
          updateStatus('error');
        }
      });
    },
    [discardActiveWriter, teardownPeer, updateStatus]
  );

  const handleCancelReceiving = useCallback(() => {
    cancelledRef.current = true;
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

  const handlePickDiskLocation = useCallback(async () => {
    const handle = await requestSaveFileHandle();
    if (handle) {
      pickerHandleRef.current = handle;
      setPickedHandleName(handle.name);
    }
  }, []);

  const handleReset = useCallback(() => {
    for (const file of completedFiles) {
      void cleanupOpfsFile(file.opfsName);
    }
    cancelledRef.current = false;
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
    status === 'connecting' || status === 'connected' || status === 'transferring' || status === 'paused';

  return (
    <div className="space-y-4">
      {/* Active Receive / Progress View */}
      {isActiveView ? (
        <div className="space-y-3">
          <section className="rounded-2xl border border-[#E5E0D8] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="truncate text-sm font-semibold text-[#1C1917]">
                {progress
                  ? `Receiving ${progress.fileIndex + 1} of ${progress.totalFiles} • ${progress.fileName}`
                  : status === 'connecting'
                    ? 'Connecting…'
                    : 'Connected — waiting for files…'}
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
                    <div className="text-[10px] font-medium text-[#78716C] uppercase">Received</div>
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
                    Auto-unpacked losslessly · −{progress.wireSavedPercent}% bandwidth
                  </div>
                )}
              </>
            )}

            {notice && <p className="mt-3 text-xs text-[#78716C]">{notice}</p>}
          </section>

          {canResume && (
            <button
              type="button"
              onClick={() => connectToRoom(codeInput, true)}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 py-3.5 text-sm font-semibold text-white active:bg-[#92400E]"
            >
              <RefreshCw className="h-4 w-4" />
              Reconnect &amp; Resume
            </button>
          )}

          <button
            type="button"
            onClick={handleCancelReceiving}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3.5 text-sm font-semibold text-[#DC2626] transition active:bg-[#FEE2E2]"
          >
            <X className="h-4 w-4" />
            Cancel Receiving
          </button>
        </div>
      ) : (
        <>
          {/* Join / Scan Card */}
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
                  className="font-mono-tabular w-full rounded-xl border border-[#D6D0C5] bg-[#FAF9F6] px-4 py-3.5 text-center text-2xl font-bold tracking-[0.16em] text-[#1C1917] placeholder-[#A8A29E] outline-none focus:border-[#B45309] focus:bg-white"
                />

                <button
                  type="submit"
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#B45309] px-4 py-3.5 text-sm font-semibold text-white transition active:bg-[#92400E]"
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
                <QrScannerPanel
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
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-4 py-3 text-sm font-semibold text-[#1C1917] transition active:bg-[#EFEBE3]"
                >
                  <QrCode className="h-4 w-4 text-[#B45309]" />
                  Scan QR Code
                </button>
              )}

              {canPickDiskFile && (
                <button
                  type="button"
                  onClick={() => void handlePickDiskLocation()}
                  className="mt-3 flex w-full items-center justify-center gap-1.5 text-xs font-medium text-[#78716C] hover:text-[#1C1917]"
                >
                  <HardDriveDownload className="h-3.5 w-3.5" />
                  {pickedHandleName
                    ? `Streaming straight to: ${pickedHandleName}`
                    : 'Save straight to disk (desktop)'}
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

      {/* Completed Files List (Shown when finished or incrementally as files complete) */}
      {completedFiles.length > 0 && !isActiveView && (
        <section className="rounded-2xl border border-[#E5E0D8] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-semibold tracking-wider text-[#78716C] uppercase">
              Received ({completedFiles.length})
            </h2>
            {completedFiles.length > 1 && (
              <button
                type="button"
                onClick={() => void saveAllCompletedFiles(completedFiles)}
                className="inline-flex items-center gap-1 rounded-lg bg-[#B45309] px-3 py-1.5 text-xs font-semibold text-white active:bg-[#92400E]"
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
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#F0FDF4] px-2 py-0.5 text-[11px] font-semibold text-[#15803D]">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      100% Intact
                    </span>
                  ) : (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FEF2F2] px-2 py-0.5 text-[11px] font-semibold text-[#DC2626]">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Hash Mismatch
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void handleSaveOne(file)}
                  className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#E5E0D8] bg-white px-3 py-2 text-xs font-semibold text-[#1C1917] active:bg-[#F3EFE8]"
                >
                  <ArrowDownToLine className="h-3.5 w-3.5 text-[#B45309]" />
                  {file.storage === 'picker' ? 'Saved to Disk' : 'Save / Open'}
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={handleReset}
            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#E5E0D8] bg-[#FAF9F6] px-4 py-2.5 text-xs font-semibold text-[#57534E] active:bg-[#EFEBE3]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Receive More
          </button>
        </section>
      )}
    </div>
  );
}
